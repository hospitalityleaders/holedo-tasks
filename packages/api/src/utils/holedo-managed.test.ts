import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as memberRepo from "@kan/db/repository/member.repo";
import * as permissionRepo from "@kan/db/repository/permission.repo";
import * as workspaceRepo from "@kan/db/repository/workspace.repo";

import { memberRouter } from "../routers/member";
import { workspaceRouter } from "../routers/workspace";
import { createCallerFactory } from "../trpc";

vi.mock("@kan/auth/server", () => ({
  initAuth: vi.fn(),
  recheckHoledoCompany: vi.fn(),
}));
vi.mock("@kan/db/repository/member.repo");
vi.mock("@kan/db/repository/permission.repo");
vi.mock("@kan/db/repository/workspace.repo");

const workspacePublicId = "workspace-01";
const memberPublicId = "member-00001";
const context = {
  user: { id: "admin-1", email: "admin@example.com" },
  db: {},
  auth: {},
  headers: new Headers(),
  transport: "trpc",
  requestId: "test",
} as unknown as Parameters<ReturnType<typeof createCallerFactory>>[0];
const members = createCallerFactory(memberRouter)(context as never);
const workspaces = createCallerFactory(workspaceRouter)(context as never);

const setMemberRole = (role: "admin" | "member" | "guest") =>
  vi
    .mocked(memberRepo.getByPublicId)
    .mockResolvedValue({ id: 2, workspaceId: 1, role } as never);

beforeEach(() => {
  vi.stubEnv("HOLEDO_API_URL", "https://holedo.test");
  vi.mocked(workspaceRepo.getByPublicId).mockResolvedValue({
    id: 1,
    publicId: workspacePublicId,
    name: "Grand Hotel",
    kind: "company",
  } as never);
  vi.mocked(permissionRepo.getMemberWithRole).mockResolvedValue({
    id: 1,
    role: "admin",
    roleId: null,
  } as never);
  vi.mocked(memberRepo.getById).mockResolvedValue({ role: "member" } as never);
  setMemberRole("member");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("companies managed by Holedo", () => {
  it.each([
    ["create a workspace", () => workspaces.create({ name: "Another" })],
    ["delete it", () => workspaces.delete({ workspacePublicId })],
    [
      "rename it",
      () => workspaces.update({ workspacePublicId, name: "Another" }),
    ],
    [
      "invite someone",
      () => members.invite({ workspacePublicId, email: "new@example.com" }),
    ],
    [
      "create an invite link",
      () => members.createInviteLink({ workspacePublicId }),
    ],
    [
      "accept an invite link",
      () => members.acceptInviteLink({ inviteCode: "invite-00001" }),
    ],
    [
      "remove someone",
      () => members.delete({ workspacePublicId, memberPublicId }),
    ],
    [
      "make someone administrator",
      () =>
        members.updateRole({
          workspacePublicId,
          memberPublicId,
          role: "admin",
        }),
    ],
  ])("does not let an administrator %s here", async (_action, call) => {
    await expect(call()).rejects.toMatchObject({
      code: "FORBIDDEN",
      message:
        "Companies and their members are managed in the Holedo company account",
    });
  });

  it("does not let an administrator demote another administrator", async () => {
    setMemberRole("admin");
    await expect(
      members.updateRole({ workspacePublicId, memberPublicId, role: "guest" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(memberRepo.updateRole).not.toHaveBeenCalled();
  });

  it("lets an administrator make a member view-only", async () => {
    await members.updateRole({
      workspacePublicId,
      memberPublicId,
      role: "guest",
    });
    expect(memberRepo.updateRole).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ memberId: 2, role: "guest" }),
    );
  });

  it("changes nothing without the Holedo API", async () => {
    vi.stubEnv("HOLEDO_API_URL", "");
    vi.mocked(memberRepo.softDelete).mockResolvedValue({ id: 2 } as never);
    await expect(
      members.delete({ workspacePublicId, memberPublicId }),
    ).resolves.toEqual({ success: true });
  });
});
