import { and, eq, exists, isNull, lt, or, sql } from "drizzle-orm";

import type { dbClient } from "@kan/db/client";
import type { MemberRole } from "@kan/db/schema";
import { account, users, workspaceMembers, workspaces } from "@kan/db/schema";
import { generateUID } from "@kan/shared";

import * as boardRepo from "./board.repo";
import * as listRepo from "./list.repo";
import * as permissionRepo from "./permission.repo";
import * as workspaceRepo from "./workspace.repo";

export interface HoledoCompany {
  id: number;
  name: string;
  role: "admin" | "member";
}

/** Claims the next check of a member, so that only one request does it. */
export const claimCheck = async (
  db: dbClient,
  userId: string,
  checkedBefore: Date,
) => {
  const [due] = await db
    .update(users)
    .set({ holedoCheckedAt: new Date() })
    .where(
      and(
        eq(users.id, userId),
        or(
          isNull(users.holedoCheckedAt),
          lt(users.holedoCheckedAt, checkedBefore),
        ),
        exists(
          db
            .select({ id: account.id })
            .from(account)
            .where(
              and(eq(account.userId, userId), eq(account.providerId, "oidc")),
            ),
        ),
      ),
    )
    .returning({ confirmedAt: users.holedoConfirmedAt });

  return due;
};

/** The access token Holedo issued at the member's latest sign-in or refresh. */
export const getAccessToken = async (db: dbClient, userId: string) => {
  const [result] = await db
    .select({ accessToken: account.accessToken })
    .from(account)
    .where(and(eq(account.userId, userId), eq(account.providerId, "oidc")))
    .limit(1);

  return result?.accessToken ?? null;
};

export const markConfirmed = async (db: dbClient, userId: string) => {
  const now = new Date();
  await db
    .update(users)
    .set({ holedoCheckedAt: now, holedoConfirmedAt: now })
    .where(eq(users.id, userId));
};

export const connectWorkspace = async (
  db: dbClient,
  workspacePublicId: string,
  holedoWorkspaceId: number,
) => {
  const [result] = await db
    .update(workspaces)
    .set({ holedoWorkspaceId, updatedAt: new Date() })
    .where(
      and(
        eq(workspaces.publicId, workspacePublicId),
        eq(workspaces.kind, "company"),
        isNull(workspaces.holedoWorkspaceId),
        isNull(workspaces.deletedAt),
      ),
    )
    .returning({ publicId: workspaces.publicId });

  return result;
};

export const isWorkspaceConnected = async (
  db: dbClient,
  holedoWorkspaceId: number,
) => {
  const result = await db.query.workspaces.findFirst({
    columns: { id: true },
    where: eq(workspaces.holedoWorkspaceId, holedoWorkspaceId),
  });

  return result !== undefined;
};

const findOrCreateWorkspace = async (
  db: dbClient,
  user: { id: string; email: string },
  company: HoledoCompany,
) => {
  const columns = { id: true, name: true, publicId: true } as const;
  const where = eq(workspaces.holedoWorkspaceId, company.id);
  const existing = await db.query.workspaces.findFirst({ columns, where });
  if (existing) {
    if (existing.name !== company.name)
      await workspaceRepo.update(db, existing.publicId, { name: company.name });
    return existing.id;
  }

  const publicId = generateUID();
  await workspaceRepo.create(db, {
    publicId,
    name: company.name,
    slug: publicId,
    createdBy: user.id,
    createdByEmail: user.email,
    kind: "company",
    holedoWorkspaceId: company.id,
  });
  const created = await db.query.workspaces.findFirst({ columns, where });
  if (!created) throw new Error("Company workspace could not be created");

  const board = await boardRepo.create(db, {
    name: `${company.name} Tasks`.slice(0, 255),
    slug: "tasks",
    createdBy: user.id,
    workspaceId: created.id,
  });
  if (!board) throw new Error("Company task board could not be created");
  await listRepo.bulkCreate(
    db,
    ["Capture", "Next", "Waiting", "Done"].map((name, index) => ({
      publicId: generateUID(),
      name,
      boardId: board.id,
      createdBy: user.id,
      index,
    })),
  );

  return created.id;
};

/** Makes the member's company membership match Holedo. Null: they belong to no company. */
export const applyCompany = (
  db: dbClient,
  user: { id: string; email: string },
  company: HoledoCompany | null,
) =>
  db.transaction(async (transaction) => {
    const tx = transaction as unknown as dbClient;
    // Colleagues signing in at the same moment must not both create the workspace.
    if (company)
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext('holedo-company'), ${company.id}::int)`,
      );

    const memberships = await tx
      .select({
        id: workspaceMembers.id,
        holedoWorkspaceId: workspaces.holedoWorkspaceId,
      })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
      .where(
        and(
          eq(workspaceMembers.userId, user.id),
          eq(workspaces.kind, "company"),
          isNull(workspaceMembers.deletedAt),
        ),
      );
    const now = new Date();
    for (const membership of memberships) {
      if (company && membership.holedoWorkspaceId === company.id) continue;
      await tx
        .update(workspaceMembers)
        .set({ deletedAt: now, deletedBy: user.id })
        .where(eq(workspaceMembers.id, membership.id));
    }
    if (!company) return;

    const workspaceId = await findOrCreateWorkspace(tx, user, company);
    // Someone who comes back keeps their earlier membership, and the cards assigned to it.
    const member = await tx.query.workspaceMembers.findFirst({
      columns: { id: true, role: true },
      where: and(
        eq(workspaceMembers.workspaceId, workspaceId),
        eq(workspaceMembers.userId, user.id),
      ),
      orderBy: (table, { desc }) => [
        sql`${table.deletedAt} IS NOT NULL`,
        desc(table.id),
      ],
    });
    // Holedo knows administrators and members; whether a member may edit or only view is decided here.
    const role: MemberRole =
      company.role === "admin"
        ? "admin"
        : member?.role === "guest"
          ? "guest"
          : "member";
    const workspaceRole = await permissionRepo.getRoleByWorkspaceIdAndName(
      tx,
      workspaceId,
      role,
    );
    const values = {
      role,
      roleId: workspaceRole?.id ?? null,
      status: "active" as const,
      deletedAt: null,
      deletedBy: null,
    };
    if (member) {
      await tx
        .update(workspaceMembers)
        .set({ ...values, updatedAt: now })
        .where(eq(workspaceMembers.id, member.id));
    } else {
      await tx.insert(workspaceMembers).values({
        ...values,
        publicId: generateUID(),
        userId: user.id,
        email: user.email,
        workspaceId,
        createdBy: user.id,
      });
    }
  });
