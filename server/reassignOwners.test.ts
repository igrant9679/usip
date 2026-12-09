/**
 * Assign owners from Missing basics (follow-up to MissionForge step 6): one
 * person or shared out evenly, only to active members who accepted their
 * invite, only rows that still have no owner, managers and admins only, and
 * never another workspace's records.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => ({ db: null as any, wsId: 2, audits: [] as any[] }));

vi.mock("./db", async (importActual) => ({
  ...(await importActual<typeof import("./db")>()),
  getDb: async () => h.db,
}));
vi.mock("./audit", () => ({ recordAudit: async (a: unknown) => { h.audits.push(a); } }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { REASSIGN_CAP, ownerlessIds, reassignOwners, shareOut } from "./services/reassignOwners";
import { splitCounts } from "../client/src/components/usip/AssignOwnersDialog";

const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];
const ownerOf = (t: string, id: number) => rows(t).find((r) => r.id === id).ownerUserId;

function caller(ws: number, userId = 1) {
  h.wsId = ws;
  return appRouter.createCaller({
    user: { id: userId, openId: `u${userId}`, email: `${userId}@x.example`, name: "U", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
    req: { protocol: "https", headers: { "x-workspace-id": String(ws) } },
    res: { clearCookie: () => {} },
  } as unknown as TrpcContext);
}

beforeEach(() => {
  h.audits = [];
  h.db = makeSqlFakeDb({ realMembers: true });
  rows("workspaces").push({ id: 2, name: "LSI Media", ownerUserId: 1 }, { id: 4, name: "CommunityForce", ownerUserId: 9 });
  rows("users").push(
    { id: 1, name: "Ada Admin" }, { id: 6, name: "Max Manager" }, { id: 7, name: "Rae Rep" }, { id: 8, name: "Gone" },
    { id: 5, name: "Invited" }, { id: 9, name: "Other workspace" },
  );
  const member = (id: number, workspaceId: number, userId: number, role: string, extra: Record<string, unknown> = {}) =>
    ({ id, workspaceId, userId, role, deactivatedAt: null, inviteToken: null, lastActiveAt: new Date(), ...extra });
  rows("workspace_members").push(
    member(1, 2, 1, "admin"), member(2, 2, 6, "manager"), member(3, 2, 7, "rep"),
    member(4, 2, 8, "rep", { deactivatedAt: new Date() }), member(5, 2, 5, "rep", { inviteToken: "pending" }),
    member(6, 4, 9, "admin"),
  );
  rows("pipeline_stages").push(
    { id: 1, workspaceId: 2, pipelineId: null, key: "proposal", label: "Proposal", isWon: false, isLost: false, sortOrder: 1 },
    { id: 2, workspaceId: 2, pipelineId: null, key: "won", label: "Won", isWon: true, isLost: false, sortOrder: 2 },
  );
  rows("accounts").push(
    { id: 10, workspaceId: 2, name: "No owner A", ownerUserId: null, archivedAt: null },
    { id: 11, workspaceId: 2, name: "No owner B", ownerUserId: null, archivedAt: null },
    { id: 12, workspaceId: 2, name: "Owner left", ownerUserId: 8, archivedAt: null },
    { id: 13, workspaceId: 2, name: "Owned", ownerUserId: 7, archivedAt: null },
    { id: 14, workspaceId: 2, name: "Archived", ownerUserId: null, archivedAt: new Date() },
    { id: 15, workspaceId: 2, name: "No owner C", ownerUserId: null, archivedAt: null },
    { id: 40, workspaceId: 4, name: "Theirs", ownerUserId: null, archivedAt: null },
  );
  rows("opportunities").push(
    { id: 20, workspaceId: 2, name: "Open, no owner", stage: "proposal", ownerUserId: null },
    { id: 21, workspaceId: 2, name: "Open, owner left", stage: "proposal", ownerUserId: 8 },
    { id: 22, workspaceId: 2, name: "Won, no owner", stage: "won", ownerUserId: null },
    { id: 23, workspaceId: 2, name: "Open, owned", stage: "proposal", ownerUserId: 6 },
    { id: 41, workspaceId: 4, name: "Theirs", stage: "proposal", ownerUserId: null },
  );
});

describe("sharing out", () => {
  it("goes round in turn, and the dialog's preview makes the same split", () => {
    expect([...shareOut([1, 2, 3, 4, 5], [7, 6])]).toEqual([[7, [1, 3, 5]], [6, [2, 4]]]);
    expect([...shareOut([1, 2], [7, 6, 1])]).toEqual([[7, [1]], [6, [2]], [1, []]]);
    expect(splitCounts(5, 2)).toEqual([3, 2]);
    expect(splitCounts(3449, 3)).toEqual([1150, 1150, 1149]);
    expect(splitCounts(2, 3)).toEqual([1, 1, 0]);
    expect(splitCounts(REASSIGN_CAP + 10, 1)).toEqual([REASSIGN_CAP]);
    expect(splitCounts(4, 0)).toEqual([]);
  });

  it("the list is what Missing basics counts: no owner or one who left; live companies, open deals", async () => {
    expect((await ownerlessIds(h.db, 2, "companies")).ids).toEqual([10, 11, 12, 15]);
    expect((await ownerlessIds(h.db, 2, "deals")).ids).toEqual([20, 21]);
    const mb = await caller(2).dataHealth.missingBasics();
    expect(mb.companiesNoOwner.count).toBe(4);
    expect(mb.dealsNoOwner.count).toBe(2);
  });
});

describe("assigning", () => {
  it("one person takes every company on the list, and nothing else changes", async () => {
    const r = await caller(2).dataHealth.reassignOwners({ kind: "companies", userIds: [7] });
    expect(r).toMatchObject({ assigned: 4, perPerson: { 7: 4 }, left: 0, skipped: 0 });
    for (const id of [10, 11, 12, 15]) expect(ownerOf("accounts", id)).toBe(7);
    expect(ownerOf("accounts", 13)).toBe(7);
    expect(ownerOf("accounts", 14)).toBeNull();
    expect(ownerOf("accounts", 40)).toBeNull();
    expect((await caller(2).dataHealth.missingBasics()).companiesNoOwner.count).toBe(0);
  });

  it("shared evenly, in turn, oldest first", async () => {
    const r = await caller(2).dataHealth.reassignOwners({ kind: "companies", userIds: [7, 6] });
    expect(r.perPerson).toEqual({ 7: 2, 6: 2 });
    expect([10, 11, 12, 15].map((id) => ownerOf("accounts", id))).toEqual([7, 6, 7, 6]);
  });

  it("deals: open ones only, never a closed deal or another workspace's", async () => {
    const r = await caller(2).dataHealth.reassignOwners({ kind: "deals", userIds: [6] });
    expect(r.assigned).toBe(2);
    expect([20, 21, 22, 23, 41].map((id) => ownerOf("opportunities", id))).toEqual([6, 6, null, 6, null]);
  });

  it("a record someone claimed since the list was read keeps its owner", async () => {
    // Ada claims company 11 after the list is read and before the first write.
    const realUpdate = h.db.update.bind(h.db);
    let claimed = false;
    h.db.update = (...a: unknown[]) => {
      if (!claimed) { claimed = true; rows("accounts").find((x) => x.id === 11).ownerUserId = 1; }
      return realUpdate(...a);
    };
    const r = await reassignOwners(h.db, 2, "companies", [7]);
    expect(claimed).toBe(true);
    expect(ownerOf("accounts", 11)).toBe(1);
    expect(r).toMatchObject({ assigned: 3, skipped: 1, perPerson: { 7: 3 } });
  });

  it("the write itself is scoped to the workspace, not only the list it read", async () => {
    const realUpdate = h.db.update.bind(h.db);
    let moved = false;
    h.db.update = (...a: unknown[]) => {
      if (!moved) { moved = true; rows("accounts").find((x) => x.id === 10).workspaceId = 4; }
      return realUpdate(...a);
    };
    const r = await reassignOwners(h.db, 2, "companies", [7]);
    expect(moved).toBe(true);
    expect(ownerOf("accounts", 10)).toBeNull();
    expect(r.skipped).toBe(1);
  });

  it("only to active members who accepted their invite, in this workspace", async () => {
    for (const bad of [[8], [5], [9], [7, 9], [999]]) {
      await expect(caller(2).dataHealth.reassignOwners({ kind: "companies", userIds: bad }), String(bad)).rejects.toThrow(/active member/);
    }
    expect(ownerOf("accounts", 10)).toBeNull();
    await expect(caller(2).dataHealth.reassignOwners({ kind: "companies", userIds: [] })).rejects.toThrow();
  });

  it("managers and admins only", async () => {
    await expect(caller(2, 7).dataHealth.reassignOwners({ kind: "companies", userIds: [7] })).rejects.toThrow();
    expect(ownerOf("accounts", 10)).toBeNull();
    await expect(caller(2, 6).dataHealth.reassignOwners({ kind: "companies", userIds: [6] })).resolves.toMatchObject({ assigned: 4 });
  });

  it("one audit entry per run, with who got how many", async () => {
    await caller(2).dataHealth.reassignOwners({ kind: "deals", userIds: [7, 6] });
    expect(h.audits).toEqual([expect.objectContaining({ workspaceId: 2, actorUserId: 1, action: "update", entityType: "opportunity_bulk", after: { ownerAssigned: { 7: 1, 6: 1 }, assigned: 2, skipped: 0 } })]);
  });

  it("a duplicate in the chosen people counts once", async () => {
    const r = await caller(2).dataHealth.reassignOwners({ kind: "companies", userIds: [7, 7, 6] });
    expect(r.perPerson).toEqual({ 7: 2, 6: 2 });
  });
});

describe("wiring", () => {
  it("the button shows on the two no-owner lists for managers and admins only", () => {
    const src = read("client/src/components/usip/MissingBasicsSection.tsx");
    expect(src).toContain("const canAssign = rankOf(current?.role) >= ROLE_RANK.manager;");
    expect(src).toContain('group={data.companiesNoOwner} href={(id) => `/v2/companies/${id}`} onAssign={canAssign ? () => setAssigning("companies") : undefined} />');
    expect(src).toContain('group={data.dealsNoOwner} href={(id) => `/opportunities/${id}`} onAssign={canAssign ? () => setAssigning("deals") : undefined} />');
    expect(read("server/routers/dataHealth.ts")).toContain("  reassignOwners: managerProcedure");
  });
});
