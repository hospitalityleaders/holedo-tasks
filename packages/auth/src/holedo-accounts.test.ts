import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { dbClient } from "@kan/db/client";
import { pgliteExtensions } from "@kan/db/client";
import * as holedoRepo from "@kan/db/repository/holedo.repo";
import * as workspaceRepo from "@kan/db/repository/workspace.repo";
import * as schema from "@kan/db/schema";

import { recheckHoledoCompany, syncHoledoCompany } from "./holedo-accounts";

interface Answer {
  status?: number;
  company?: { id: number; name: string; role: string } | null;
}

const grandHotel = { id: 7, name: "Grand Hotel", role: "member" };
const answers = new Map<string, Answer>();
let db: dbClient;
let client: PGlite;

const addUser = async (name: string) => {
  const now = new Date();
  const [user] = await db
    .insert(schema.users)
    .values({ name, email: `${name}@example.com`, emailVerified: true })
    .returning();
  if (!user) throw new Error("User was not created");
  await db.insert(schema.account).values({
    accountId: name,
    providerId: "oidc",
    userId: user.id,
    accessToken: name,
    createdAt: now,
    updatedAt: now,
  });
  return user;
};

const companiesOf = async (userId: string) =>
  (await workspaceRepo.getAllByUserId(db, userId))
    .filter(({ workspace }) => workspace.kind === "company")
    .map(({ role, workspace }) => [workspace.name, role]);

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
const recheck = (user: { id: string; email: string; name: string | null }) =>
  recheckHoledoCompany(db, user, () => Promise.resolve(user.name));
const makeDue = (userId: string, confirmedAt = daysAgo(1)) =>
  db
    .update(schema.users)
    .set({ holedoCheckedAt: daysAgo(1), holedoConfirmedAt: confirmedAt })
    .where(eq(schema.users.id, userId));

beforeEach(async () => {
  vi.stubEnv("HOLEDO_API_URL", "https://holedo.test/");
  vi.stubGlobal(
    "fetch",
    (_url: string, init: { headers: { AuthApi: string } }) => {
      const answer = answers.get(init.headers.AuthApi.replace("Bearer ", ""));
      if (!answer) return Promise.reject(new Error("connection refused"));
      const { status = 200, company } = answer;
      return Promise.resolve(
        Response.json(
          { success: status === 200, data: { company } },
          { status },
        ),
      );
    },
  );
  answers.clear();
  client = new PGlite({ extensions: pgliteExtensions });
  const memory = drizzle(client, { schema });
  await migrate(memory, { migrationsFolder: "../db/migrations" });
  db = memory as unknown as dbClient;
}, 30_000);

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await client.close();
});

describe("Holedo company accounts", () => {
  it("puts colleagues in one workspace with the roles Holedo gives them", async () => {
    const [ann, bob] = [await addUser("ann"), await addUser("bob")];
    answers.set("bob", { company: grandHotel });
    answers.set("ann", { company: { ...grandHotel, role: "admin" } });

    await Promise.all([syncHoledoCompany(db, bob), syncHoledoCompany(db, ann)]);

    expect(await companiesOf(ann.id)).toEqual([["Grand Hotel", "admin"]]);
    expect(await companiesOf(bob.id)).toEqual([["Grand Hotel", "member"]]);
    expect(await workspaceRepo.getAllCompanyWorkspaces(db)).toHaveLength(1);
    expect(await db.query.lists.findMany()).toHaveLength(4);
  });

  it("keeps a guest view-only, and follows a new name or administrator in Holedo", async () => {
    const bob = await addUser("bob");
    answers.set("bob", { company: grandHotel });
    await syncHoledoCompany(db, bob);
    await db.update(schema.workspaceMembers).set({ role: "guest" });

    answers.set("bob", { company: { ...grandHotel, name: "Grander Hotel" } });
    await syncHoledoCompany(db, bob);
    expect(await companiesOf(bob.id)).toEqual([["Grander Hotel", "guest"]]);

    answers.set("bob", { company: { ...grandHotel, role: "admin" } });
    await syncHoledoCompany(db, bob);
    expect(await companiesOf(bob.id)).toEqual([["Grand Hotel", "admin"]]);
  });

  it("ends the access of someone who left, and restores the same membership", async () => {
    const bob = await addUser("bob");
    answers.set("bob", { company: grandHotel });
    await syncHoledoCompany(db, bob);
    const [before] = await db.query.workspaceMembers.findMany();

    answers.set("bob", { company: null });
    await recheck(bob);
    expect(await companiesOf(bob.id)).toHaveLength(1);
    await makeDue(bob.id);
    await recheck(bob);
    expect(await companiesOf(bob.id)).toEqual([]);

    answers.set("bob", { company: grandHotel });
    await syncHoledoCompany(db, bob);
    const members = await db.query.workspaceMembers.findMany();
    expect(members.map(({ id }) => id)).toEqual([before?.id]);
    expect(await companiesOf(bob.id)).toHaveLength(1);
  });

  it("moves a member to another company", async () => {
    const bob = await addUser("bob");
    answers.set("bob", { company: grandHotel });
    await syncHoledoCompany(db, bob);
    answers.set("bob", {
      company: { id: 8, name: "Beach Club", role: "admin" },
    });
    await syncHoledoCompany(db, bob);
    expect(await companiesOf(bob.id)).toEqual([["Beach Club", "admin"]]);
  });

  it("keeps the access without an answer, for at most seven days", async () => {
    const bob = await addUser("bob");
    answers.set("bob", { company: grandHotel });
    await syncHoledoCompany(db, bob);

    for (const answer of [undefined, { status: 500 }, { company: undefined }]) {
      answers.clear();
      if (answer) answers.set("bob", answer);
      await makeDue(bob.id, daysAgo(6));
      await recheck(bob);
      expect(await companiesOf(bob.id)).toHaveLength(1);
    }
    await makeDue(bob.id, daysAgo(8));
    await recheck(bob);
    expect(await companiesOf(bob.id)).toEqual([]);
  });

  it("connects an earlier workspace once", async () => {
    const bob = await addUser("bob");
    const old = await workspaceRepo.create(db, {
      name: "Old name",
      slug: "old-name",
      createdBy: bob.id,
      createdByEmail: bob.email,
      kind: "company",
    });
    const connect = (id: number) =>
      holedoRepo.connectWorkspace(db, old.publicId ?? "", id);
    expect(await connect(grandHotel.id)).toBeDefined();
    expect(await connect(9)).toBeUndefined();
    expect(await holedoRepo.isWorkspaceConnected(db, grandHotel.id)).toBe(true);

    answers.set("bob", { company: grandHotel });
    await syncHoledoCompany(db, bob);
    expect(await companiesOf(bob.id)).toEqual([["Grand Hotel", "member"]]);
    expect(await workspaceRepo.getAllCompanyWorkspaces(db)).toHaveLength(1);
  });

  it("does nothing without the Holedo API", async () => {
    vi.stubEnv("HOLEDO_API_URL", "");
    const bob = await addUser("bob");
    answers.set("bob", { company: grandHotel });
    await syncHoledoCompany(db, bob);
    await recheck(bob);
    expect(await companiesOf(bob.id)).toEqual([]);
  });
});
