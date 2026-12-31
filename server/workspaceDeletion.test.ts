/**
 * Deleting a workspace whose membership ended (Terms, section 17; owner,
 * 2026-12-29). Held here:
 *   1. only the platform owner, only after 30 days AND seven days after the
 *      warning email went out, only with the name typed, and never the
 *      platform's own, a live, renewed or hand-archived workspace, or one
 *      whose membership others still share;
 *   2. nothing deletes by itself;
 *   3. every table and stored file of it is emptied, and nothing of another
 *      workspace's is touched;
 *   4. one that stops half way is closed to everyone, says why, and carries on;
 *   5. the owner is emailed once, last, and the address is then forgotten;
 *   6. a renewal cannot reopen it, and the person can start again.
 *
 * Real services and routers against the SQL-evaluating fake.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTableColumns, getTableName } from "drizzle-orm";
import type { MySqlColumn, MySqlTable } from "drizzle-orm/mysql-core";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  process.env.VITE_APP_ID = process.env.VITE_APP_ID || "workspace-deletion-test-app";
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "e".repeat(64);
  return {
    db: null as any,
    mails: [] as Array<{ to: string; subject: string; text: string }>,
    mailOk: true,
    erased: [] as string[],
    eraseFails: null as string | null,
    disconnected: [] as string[],
    unipileSays: null as string | null,
    beforeDelete: null as ((t: string) => void) | null,
  };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./seedHelpContent", async (a) => ({ ...(await a<typeof import("./seedHelpContent")>()), seedHelpContent: async () => {} }));
vi.mock("./emailDelivery", async (a) => ({
  ...(await a<typeof import("./emailDelivery")>()),
  sendSystemEmail: async (_from: number, o: any) => {
    if (!h.mailOk) return { ok: false, reason: "the provider said no" };
    h.mails.push({ to: o.to, subject: o.subject, text: o.text });
    return { ok: true, delivered: 1 };
  },
}));
vi.mock("./storage", async (a) => ({
  ...(await a<typeof import("./storage")>()),
  storageErase: async (k: string) => { if (h.eraseFails === k) throw new Error("the store said no"); h.erased.push(k); },
}));
vi.mock("./lib/unipile", async (a) => ({
  ...(await a<typeof import("./lib/unipile")>()),
  deleteUnipileAccount: async (id: string) => { if (h.unipileSays) throw new Error(h.unipileSays); h.disconnected.push(id); },
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { invalidateArchivedWorkspaceCache } from "./_core/workspaceArchive";
import { invalidatePoolCache } from "./services/prospectPool";
import { membershipState, provisionMembership, updateMembership } from "./services/membership";
import { sweepMembershipNotices } from "./services/membershipNotices";
import { beginDeletion, deletedMail, deletionList, deletionPreview, runDeletion, sendDeletionEmails } from "./services/workspaceDeletion";
import { CHILD_TABLES, WORKSPACE_TABLES } from "./services/workspaceTables";
import { parseProvision } from "@shared/membership";

const rows = (t: string) => h.db.rowsOf(t) as any[];
const LSI = 2, OWNER = 1, MEMBER = 5, STRANGER = 6;
const START = new Date("2027-01-01T09:00:00Z");
const daysLater = (d: number) => vi.setSystemTime(new Date(START.getTime() + d * 86_400_000));
const user = (id: number, over: Record<string, unknown> = {}) => ({
  id, openId: `local:${id}`, name: `User ${id}`, email: `user${id}@example.com`, loginMethod: "password", role: "user",
  passwordHash: "$2a$12$fixturehashfixturehashfixturehashfixturehashfixturehash", mfaTotpSecret: null, mfaTotpEnabledAt: null,
  sessionVersion: 0, emailVerifiedAt: new Date("2026-11-01T00:00:00Z"), emailVerifyTokenHash: null, ...over,
});
function caller(userId: number, ws: number) {
  return appRouter.createCaller({
    user: rows("users").find((x) => x.id === userId),
    req: { protocol: "https", headers: { "x-workspace-id": String(ws) }, socket: { remoteAddress: "127.0.0.1" } },
    res: { clearCookie: () => {} },
  } as unknown as TrpcContext);
}
async function why(p: Promise<unknown>): Promise<string> {
  try { await p; } catch (e: any) { return e.message; }
  throw new Error("expected a refusal, but it resolved");
}
const workspace = (id: number) => rows("workspaces").find((w) => w.id === id);
async function buy(externalId = "sub-1", workspaceName = "Acme") {
  const p = parseProvision({ externalId, email: `user${MEMBER}@example.com`, plan: "contributor", workspaceName });
  if (!p.ok) throw new Error(p.error);
  return (await provisionMembership(p.value)).workspaceId;
}
const site = (status: "ended" | "active", externalId = "sub-1") => updateMembership({ externalId, plan: null, status } as never);
const begin = (workspaceId: number, typedName = "Acme") => beginDeletion({ workspaceId, typedName, userId: OWNER });
/** Bought, ended on day 0, warned on day 23, and now day 31. */
async function due() {
  const ws = await buy();
  await site("ended");
  daysLater(23.1); await sweepMembershipNotices();
  daysLater(31);
  h.mails = [];
  return ws;
}
const quietly = async <T>(f: () => Promise<T>) => {
  const spy = vi.spyOn(console, "error").mockImplementation(() => {});
  try { return await f(); } finally { spy.mockRestore(); }
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
  h.beforeDelete = null;
  h.db = makeSqlFakeDb({ realMembers: true, beforeDelete: (t) => h.beforeDelete?.(t) });
  Object.assign(h, { mails: [], mailOk: true, erased: [], eraseFails: null, disconnected: [], unipileSays: null });
  invalidateArchivedWorkspaceCache();
  invalidatePoolCache();
  rows("workspaces").push({ id: LSI, name: "LSI Media", slug: "lsi", ownerUserId: OWNER, archivedAt: null, plan: "trial", logoUrl: null });
  rows("users").push(user(OWNER, { role: "admin" }), user(MEMBER), user(STRANGER));
  rows("workspace_members").push({ id: 500, workspaceId: LSI, userId: OWNER, role: "super_admin", deactivatedAt: null, inviteToken: null, inviteExpiresAt: null, title: null, createdAt: new Date() });
  rows("workspace_settings").push({ workspaceId: LSI, membershipPlan: null });
});
afterEach(() => { vi.useRealTimers(); });

describe("1. who, what and when", () => {
  it("not during the 30 days, and not without its name", async () => {
    const ws = await buy();
    expect(await why(begin(ws))).toMatch(/membership has not ended/);
    await site("ended");
    daysLater(29);
    expect(await why(begin(ws))).toMatch(/read-only until 31 January 2027/);
    daysLater(23.1); await sweepMembershipNotices();
    daysLater(31);
    expect(await why(begin(ws, "acme"))).toMatch(/not the workspace's name/);
    expect(await why(begin(ws, ""))).toMatch(/not the workspace's name/);
    expect(workspace(ws)).toBeTruthy();
    expect(rows("workspace_deletions")).toEqual([]);
    await begin(ws, " Acme ");
    expect(rows("workspace_deletions")).toHaveLength(1);
  });

  it("not before the warning email has gone out, and not for seven days after a late one", async () => {
    const ws = await buy();
    await site("ended");
    daysLater(40);
    expect(await why(begin(ws))).toMatch(/has not had the 7-day warning/);
    await sweepMembershipNotices();
    expect(h.mails).toHaveLength(1);
    expect(h.mails[0].subject).toBe("Your Velocity workspace will be due for deletion on 17 February 2027");
    expect(h.mails[0].text).toContain("open to read and export until 17 February 2027");
    daysLater(46);
    expect(await why(begin(ws))).toMatch(/warned on 10 February 2027.*from 17 February 2027/);
    daysLater(47.1);
    await begin(ws);
    expect(rows("workspace_deletions")).toHaveLength(1);
  });

  it("an owner with no address to warn does not hold it up", async () => {
    const ws = await buy();
    await site("ended");
    rows("users").find((u) => u.id === MEMBER).email = "gone@nowhere.invalid";
    daysLater(31);
    await begin(ws);
    await runDeletion(ws);
    expect(h.mails).toEqual([]);
    expect((await deletionList())[0]).toMatchObject({ emailedAt: null, emailWaiting: false });
  });

  it("only the platform owner may ask, see or continue", async () => {
    const ws = await due();
    const them = caller(MEMBER, ws).spend;
    for (const p of [them.deleteWorkspace({ workspaceId: ws, typedName: "Acme" }), them.deletionPreview({ workspaceId: ws }), them.continueDeletion({ workspaceId: ws }), them.deletions()]) {
      expect(await why(p)).toMatch(/permission/i);
    }
    expect(workspace(ws)).toBeTruthy();
    await caller(OWNER, LSI).spend.deleteWorkspace({ workspaceId: ws, typedName: "Acme" });
    await vi.waitFor(() => expect(rows("workspace_deletions")[0].emailedAt).toBeTruthy());
    expect(workspace(ws)).toBeUndefined();
  });

  it("never one an admin archived by hand, one with no membership, or the platform's own", async () => {
    const ws = await buy();
    workspace(ws).archivedAt = new Date();
    daysLater(100);
    expect(await why(begin(ws))).toMatch(/membership has not ended/);
    rows("workspaces").push({ id: 90, name: "Old", slug: "old", ownerUserId: STRANGER, archivedAt: START });
    expect(await why(begin(90, "Old"))).toMatch(/membership has not ended/);
    workspace(LSI).archivedAt = START;
    expect(await why(begin(LSI, "LSI Media"))).toMatch(/platform's own/);
    expect(await why(begin(4242, "Nothing"))).toMatch(/no such workspace/);
  });

  it("not once it was renewed or reopened by hand, even a moment before", async () => {
    const ws = await due();
    workspace(ws).archivedAt = null;
    expect(await why(begin(ws))).toMatch(/reopened/);
    workspace(ws).archivedAt = START;
    const tx = h.db.transaction;
    h.db.transaction = async (f: any) => { await site("active"); return tx(f); };
    expect(await why(begin(ws))).toMatch(/renewed just now/);
    expect(rows("workspace_deletions")).toEqual([]);
    expect(rows("workspace_members").some((m) => m.workspaceId === ws)).toBe(true);
  });

  it("the workspaces sharing its membership go first, each by its own name", async () => {
    const first = await buy();
    const extra = (await caller(MEMBER, first).workspace.create({ name: "Client Co" })).id;
    await site("ended");
    daysLater(23.1); await sweepMembershipNotices();
    daysLater(31);
    expect(await why(begin(first))).toBe("Other workspaces share its membership: Client Co. Delete those first.");
    expect((await deletionPreview(first)).blocked).toMatch(/Client Co/);
    await begin(extra, "Client Co"); await runDeletion(extra);
    expect(workspace(first)).toBeTruthy();
    await begin(first); await runDeletion(first);
    expect(rows("workspaces").map((w) => w.id)).toEqual([LSI]);
  });

  it("says what goes before it is asked for", async () => {
    const ws = await due();
    rows("prospects").push({ id: 1, workspaceId: ws }, { id: 2, workspaceId: ws }, { id: 3, workspaceId: LSI });
    rows("attachments").push({ id: 1, workspaceId: ws, fileKey: `ws-${ws}/a.pdf`, fileName: "a.pdf" });
    rows("unipile_accounts").push({ id: 1, workspaceId: ws, unipileAccountId: "a1" });
    rows("workspace_key_shares").push({ id: 1, ownerWorkspaceId: ws, targetWorkspaceId: LSI }, { id: 2, ownerWorkspaceId: LSI, targetWorkspaceId: ws });
    const p = await caller(OWNER, LSI).spend.deletionPreview({ workspaceId: ws });
    expect(p).toEqual({ blocked: null, emails: ["user5@example.com"], usingItsKeys: [workspace(LSI).name], holds: { people: 2, companies: 0, deals: 0, files: 1, connections: 1 } });
  });

  it("names nobody who loses nothing: a mailbox share that ended, settings that stay with whoever follows them", async () => {
    const ws = await due();
    const between = { ownerWorkspaceId: ws, targetWorkspaceId: LSI };
    rows("workspace_mailbox_past_shares").push({ id: 1, ...between, ownerAccountId: 1, targetAccountId: 2 });
    rows("workspace_setting_shares").push({ id: 1, ...between, settingGroup: "brand", before: null });
    expect((await deletionPreview(ws)).usingItsKeys).toEqual([]);
    rows("workspace_mailbox_shares").push({ id: 1, ...between, ownerAccountId: 1, targetAccountId: 2 });
    expect((await deletionPreview(ws)).usingItsKeys).toEqual([workspace(LSI).name]);
  });
});

it("2. nothing deletes by itself: the hourly sweep only writes", async () => {
  const ws = await due();
  for (const d of [32, 60, 400]) { daysLater(d); await sweepMembershipNotices(); await sendDeletionEmails(); }
  expect(await runDeletion(ws)).toBe(false); // never begun, so nothing to carry on
  expect(workspace(ws)).toBeTruthy();
  expect(h.mails).toEqual([]);
});

describe("3. everything of it, and nothing of anybody else's", () => {
  const keyOf = (t: MySqlTable, c: MySqlColumn) => Object.entries(getTableColumns(t)).find(([, x]) => x === c)![0];

  it("empties every table and file, and leaves another workspace as it was", async () => {
    const ws = await due();
    for (const t of WORKSPACE_TABLES) {
      const n = getTableName(t);
      if (["workspace_members", "workspace_settings", "membership_links", "workspace_shared_allowance", "membership_notices"].includes(n)) continue;
      for (const [id, w] of [[9001, ws], [9002, LSI]]) {
        const row: any = { workspaceId: w };
        if ("id" in getTableColumns(t)) row.id = id;
        if (n === "attachments") Object.assign(row, { fileKey: `ws-${w}/a.pdf`, fileName: "a.pdf" });
        if (n === "quotes") Object.assign(row, { pdfFileKey: `ws-${w}/q.pdf`, quoteNumber: "Q1" });
        if (n === "account_briefs") row.pdfUrl = `/manus-storage/ws-${w}/b.pdf`;
        if (n === "unipile_accounts") row.unipileAccountId = `acct-${w}`;
        rows(n).push(row);
      }
    }
    for (const c of CHILD_TABLES) rows(getTableName(c.table)).push({ id: 1, [keyOf(c.table, c.column)]: 9001 }, { id: 2, [keyOf(c.table, c.column)]: 9002 });
    rows("workspace_key_shares").push({ id: 1, ownerWorkspaceId: LSI, targetWorkspaceId: ws }, { id: 2, ownerWorkspaceId: ws, targetWorkspaceId: 77 }, { id: 3, ownerWorkspaceId: LSI, targetWorkspaceId: 77 });
    rows("linkedin_daily_usage").push({ unipileAccountId: `acct-${ws}`, count: 1 }, { unipileAccountId: `acct-${LSI}`, count: 1 });
    const lsiRows = () => JSON.stringify([...h.db.tables].map(([n, rs]: any) => [n, rs.filter((r: any) => r.workspaceId === LSI)]).filter(([, rs]: any) => rs.length));
    const theirs = lsiRows();

    await begin(ws);
    expect(await runDeletion(ws)).toBe(true);

    for (const t of WORKSPACE_TABLES) expect(rows(getTableName(t)).filter((r) => r.workspaceId === ws), getTableName(t)).toEqual([]);
    for (const c of CHILD_TABLES) expect(rows(getTableName(c.table)).map((r) => r.id), getTableName(c.table)).toEqual([2]);
    expect(rows("workspace_key_shares").map((r) => r.id)).toEqual([3]);
    expect(rows("linkedin_daily_usage").map((r) => r.unipileAccountId)).toEqual([`acct-${LSI}`]);
    expect(rows("workspaces").map((w) => w.id)).toEqual([LSI]);
    expect(h.erased.sort()).toEqual([`ws-${ws}/a.pdf`, `ws-${ws}/b.pdf`, `ws-${ws}/q.pdf`]);
    expect(h.disconnected).toEqual([`acct-${ws}`]);
    expect(lsiRows()).toBe(theirs);
    expect(rows("users").map((u) => u.id)).toEqual([OWNER, MEMBER, STRANGER]); // people keep their sign-in
    expect(rows("workspace_deletions")[0]).toMatchObject({ workspaceId: ws, workspaceName: "Acme", requestedByUserId: OWNER, filesErased: 3, lastError: null });
  });

  it("a connected account another workspace uses too stays connected there", async () => {
    const ws = await due();
    rows("unipile_accounts").push({ id: 1, workspaceId: ws, unipileAccountId: "shared" }, { id: 2, workspaceId: LSI, unipileAccountId: "shared" });
    rows("linkedin_daily_usage").push({ unipileAccountId: "shared", count: 4 });
    await begin(ws); await runDeletion(ws);
    expect(h.disconnected).toEqual([]);
    expect(rows("unipile_accounts").map((r) => r.id)).toEqual([2]);
    expect(rows("linkedin_daily_usage")).toHaveLength(1);
  });

  it("deletes more rows than one batch, and one that arrives late", async () => {
    const ws = await due();
    for (let i = 1; i <= 2500; i++) rows("tasks").push({ id: i, workspaceId: ws });
    let late = false;
    // A webhook writes into a table that was already done.
    h.beforeDelete = (t) => { if (t === "website_visits" && !late) { late = true; rows("activities").push({ id: 1, workspaceId: ws }); } };
    await begin(ws);
    expect(await runDeletion(ws)).toBe(true);
    expect(late).toBe(true);
    expect(rows("tasks")).toEqual([]);
    expect(rows("activities")).toEqual([]);
  });
});

describe("4. one that stops half way", () => {
  it("is closed to everyone, says why, emails nobody, and carries on", async () => {
    const ws = await due();
    rows("tasks").push({ id: 1, workspaceId: ws });
    rows("attachments").push({ id: 1, workspaceId: ws, fileKey: `ws-${ws}/a.pdf`, fileName: "a" }, { id: 2, workspaceId: ws, fileKey: `ws-${ws}/b.pdf`, fileName: "b" });
    h.eraseFails = `ws-${ws}/b.pdf`;
    await begin(ws);
    expect(await quietly(() => runDeletion(ws))).toBe(false);
    expect(rows("tasks")).toHaveLength(1); // files first: we still know where the other one is
    expect(await why(caller(MEMBER, ws).tasks.list())).toBeTruthy();
    expect(h.mails).toEqual([]);
    expect((await caller(OWNER, LSI).spend.deletions())[0]).toMatchObject({ name: "Acme", working: false, finishedAt: null, filesErased: 1, problem: "A stored file could not be erased. the store said no" });

    h.eraseFails = null;
    await caller(OWNER, LSI).spend.continueDeletion({ workspaceId: ws });
    await vi.waitFor(() => expect(rows("workspace_deletions")[0].emailedAt).toBeTruthy());
    expect(h.erased).toEqual([`ws-${ws}/a.pdf`, `ws-${ws}/b.pdf`]);
    expect(rows("tasks")).toEqual([]);
    expect(rows("workspace_deletions")[0]).toMatchObject({ filesErased: 2, lastError: null, workingAt: null });
  });

  it("a file kept somewhere unexpected stops it, before any record goes", async () => {
    const ws = await due();
    rows("attachments").push({ id: 1, workspaceId: ws, fileKey: `ws-${LSI}/theirs.pdf`, fileName: "t" });
    await begin(ws);
    expect(await quietly(() => runDeletion(ws))).toBe(false);
    expect(h.erased).toEqual([]);
    expect((await deletionList())[0].problem).toMatch(/attachment 1 is not stored under this workspace/);
  });

  it("an account already gone from the connection is fine; any other answer stops it", async () => {
    const ws = await due();
    rows("unipile_accounts").push({ id: 1, workspaceId: ws, unipileAccountId: "a1" });
    h.unipileSays = "Unipile DELETE /accounts/a1 → 500: later";
    await begin(ws);
    expect(await quietly(() => runDeletion(ws))).toBe(false);
    h.unipileSays = "Unipile DELETE /accounts/a1 → 404: not found";
    expect(await runDeletion(ws)).toBe(true);
  });

  it("a server that died is taken over after ten minutes, and not before", async () => {
    const ws = await due();
    await begin(ws);
    rows("workspace_deletions")[0].workingAt = new Date();
    expect(await runDeletion(ws)).toBe(false);
    expect((await deletionList())[0].working).toBe(true);
    vi.setSystemTime(Date.now() + 11 * 60_000);
    expect((await deletionList())[0].working).toBe(false);
    expect(await runDeletion(ws)).toBe(true);
  });

  it("asked for twice, it is begun once", async () => {
    const ws = await due();
    await begin(ws);
    expect(await why(begin(ws))).toBeTruthy();
    expect(rows("workspace_deletions")).toHaveLength(1);
  });

  // Both found on a real MySQL (endedMembership.mysql.test.ts): the other request lands between the look and the write.
  const linksGoAt = (what: "transaction" | "update") => {
    const real = h.db[what].bind(h.db);
    h.db[what] = (...args: unknown[]) => {
      if (what === "transaction" || getTableName(args[0] as MySqlTable) === "membership_links") rows("membership_links").splice(0);
      return real(...args);
    };
  };

  it("a second press at the same moment is told so, not that the membership was renewed", async () => {
    const ws = await due();
    linksGoAt("transaction");
    expect(await why(begin(ws))).toBe("It is already being deleted.");
  });

  it("a renewal at the same moment is answered as gone, never as active", async () => {
    await due();
    linksGoAt("update");
    expect(await why(site("active"))).toMatch(/No workspace was made for this membership/);
  });
});

describe("5. telling its owner", () => {
  it("once, last, and then forgets the address", async () => {
    const ws = await due();
    await begin(ws);
    expect(rows("workspace_deletions")[0].notifyTo).toEqual([{ email: "user5@example.com", name: "User 5" }]);
    expect(h.mails).toEqual([]);
    await runDeletion(ws);
    expect(h.mails).toEqual([expect.objectContaining({ to: "user5@example.com", subject: 'Your Velocity workspace "Acme" has been deleted' })]);
    expect(h.mails[0].text).toContain("was deleted on 1 February 2027");
    expect(rows("workspace_deletions")[0].notifyTo).toBeNull();
    await sendDeletionEmails();
    expect(h.mails).toHaveLength(1);
  });

  it("tried again until it goes out", async () => {
    const ws = await due();
    h.mailOk = false;
    await begin(ws);
    await quietly(() => runDeletion(ws));
    expect((await deletionList())[0]).toMatchObject({ emailWaiting: true, emailedAt: null });
    h.mailOk = true;
    expect(await sendDeletionEmails()).toEqual({ sent: 1, failed: 0 });
    expect((await deletionList())[0]).toMatchObject({ emailWaiting: false });
  });

  it("a workspace's name cannot put markup in the email", () => {
    expect(deletedMail({ name: null, workspaceName: "<img src=x>", day: "1 May 2027" }).html).not.toContain("<img");
  });
});

it("6. a renewal finds nothing to reopen, and buying again starts a new, empty workspace", async () => {
  const ws = await due();
  await begin(ws);
  expect(await why(site("active"))).toBeTruthy(); // begun: already too late
  await runDeletion(ws);
  expect(await why(membershipState("sub-1"))).toBeTruthy();
  const next = await buy();
  expect(next).not.toBe(ws);
  expect(rows("tasks").filter((t) => t.workspaceId === next && t.title === "Acme")).toEqual([]);
  expect(await caller(MEMBER, next).workspace.current()).toMatchObject({ readOnly: null });
});
