/**
 * A workspace lends its email senders to another (owner, 2026-12-31:
 * CommunityForce shares its settings, "including email senders", with
 * FundMyOrg). services/lentMailboxes; what these pin:
 *   - a link, not a copy: the borrower holds no key, a new key works at once,
 *     and a mailbox switched off, deleted or in an archived workspace stops
 *   - the lender's address, limits, warmup and on/off; the borrower's own name,
 *     signature, opt-out line and Reply-To
 *   - one address to the outside: the limits count everybody's email, and
 *     somebody who said stop to one workspace is left alone by the other
 *   - only an admin of both can lend; either side can end it
 *
 * Through the real procedures, on the SQL-evaluating fake with real members.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  delete process.env.SENDGRID_API_KEY;
  return { db: null as any, posts: [] as Array<{ key: string; body: any }> };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, hasPermission: async () => true, checkPermission: async () => {} }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { encryptSecret } from "./_core/crypto";
import { createEmailAdapter } from "./emailAdapter";
import { accountsSentToday, getAccountSentLastHour } from "./sendLimits";
import { describeSuppression, findSuppression } from "./services/suppression";
import { mailboxFaultOf, resetMailboxRests } from "./services/mailboxHealth";
import { setWorkspaceSendgridKey } from "./services/sendgridKey";
import { asLent, endSharesOf, forgetMailboxShares, keepAllInStep } from "./services/lentMailboxes";

const CF = 4, FMO = 7, LSI = 2, GONE = 9;
const OWNER = 10; // admin of CF, FMO and LSI
const ADMIN_CF = 11; // admin of CF, a rep in FMO
const REP = 12; // a rep in CF, admin of FMO
const BOX = 35, INBOX = 36, WS_KEY_BOX = 37;
const KEY = "SG.lender-key-AAAA1111";

const rows = (t: string) => h.db.rowsOf(t) as any[];
const box = (id: number) => rows("sending_accounts").find((r) => r.id === id);
const settings = (ws: number) => rows("workspace_settings").find((r) => r.workspaceId === ws);
const caller = (userId: number, ws: number) => appRouter.createCaller({
  user: { id: userId, openId: `u${userId}`, email: `u${userId}@example.com`, name: `U${userId}`, loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(), mfaTotpEnabledAt: null },
  req: { protocol: "https", headers: { "x-workspace-id": String(ws) } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const code = async (p: Promise<unknown>) => { try { await p; } catch (e: any) { return e.code as string; } return "OK"; };
const said = async (p: Promise<unknown>) => { try { await p; } catch (e: any) { return e.message as string; } return "OK"; };
const lend = async (id = BOX) => { await caller(OWNER, CF).workspaceSharing.shareMailboxes({ accountIds: [id], targetWorkspaceId: FMO }); return rows("workspace_mailbox_shares").at(-1)?.targetAccountId as number; };
const send = (id: number, to = "person@school.example") => createEmailAdapter(box(id)).sendEmail({ to, subject: "Hello", bodyHtml: "<p>Hi</p>" });

beforeEach(() => {
  h.db = makeSqlFakeDb({ realMembers: true });
  h.posts = [];
  forgetMailboxShares();
  resetMailboxRests();
  vi.stubGlobal("fetch", async (_u: string, init: any) => {
    h.posts.push({ key: String(init?.headers?.Authorization ?? "").replace("Bearer ", ""), body: init?.body ? JSON.parse(init.body) : null });
    return new Response(null, { status: 202, headers: { "x-message-id": `m${h.posts.length}` } });
  });
  const user = (id: number) => ({ id, openId: `u${id}`, email: `u${id}@example.com`, name: `U${id}`, loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(), mfaTotpEnabledAt: null });
  rows("users").push(user(OWNER), user(ADMIN_CF), user(REP));
  const ws = (id: number, name: string, archivedAt: Date | null = null) => ({ id, name, slug: `ws${id}`, ownerUserId: OWNER, archivedAt, plan: "trial" });
  rows("workspaces").push(ws(CF, "Lender Co"), ws(FMO, "Borrower Org"), ws(LSI, "Third Media"), ws(GONE, "Old", new Date("2026-01-01T00:00:00Z")));
  let mid = 0;
  const member = (workspaceId: number, userId: number, role: string) => ({ id: ++mid, workspaceId, userId, role, deactivatedAt: null, inviteToken: null, lastActiveAt: new Date() });
  rows("workspace_members").push(
    member(CF, OWNER, "super_admin"), member(FMO, OWNER, "super_admin"), member(LSI, OWNER, "admin"), member(GONE, OWNER, "super_admin"),
    member(CF, ADMIN_CF, "admin"), member(FMO, ADMIN_CF, "rep"), member(CF, REP, "rep"), member(FMO, REP, "admin"),
  );
  const set = (workspaceId: number, more: object = {}) => ({ workspaceId, enforce2fa: false, timezone: "America/New_York", outboundPausedAt: null, sendgridInboundDomain: null, sendgridInboundToken: null, ...more });
  rows("workspace_settings").push(set(CF, { outboundPausedAt: new Date(), sendgridInboundDomain: "reply.lender.example", sendgridInboundToken: "a".repeat(32) }), set(FMO), set(LSI));
  const mailbox = (id: number, fromEmail: string, more: object = {}) => ({
    id, workspaceId: CF, name: fromEmail, provider: "sendgrid", fromEmail, fromName: "Pat of Lender", replyTo: "pat@lender.example", signature: "<p>Pat</p>", signatureCompleted: true,
    sendingLimitsCompleted: true, optOutCompleted: true, optOutEnabled: true, optOutMessage: "Stop <%here%>.", dailySendLimit: 50, hourlySendLimit: 6, enabled: true, isDefault: false,
    warmupStatus: "not_started", warmupStartedAt: null, warmupSentToday: 0, warmupTodayDate: null, connectionStatus: "connected", lastTestedAt: null, lastTestError: null,
    sendgridApiKeyEnc: encryptSecret(KEY), unipileAccountId: null, imapHost: null, smtpHost: null, createdAt: new Date(), ...more,
  });
  rows("sending_accounts").push(mailbox(BOX, "hello@lender.example"), mailbox(INBOX, "in@lender.example", { provider: "generic_smtp", imapHost: "imap.lender.example" }), mailbox(WS_KEY_BOX, "ws@lender.example", { sendgridApiKeyEnc: null, replyTo: null }));
});

describe("lending", () => {
  it("gives the borrower a mailbox of its own that holds no key", async () => {
    const id = await lend();
    const b = box(id);
    expect(b).toMatchObject({ workspaceId: FMO, provider: "sendgrid", fromEmail: "hello@lender.example", dailySendLimit: 50, hourlySendLimit: 6, enabled: true, signature: "<p>Pat</p>", replyTo: "pat@lender.example", optOutMessage: "Stop <%here%>." });
    expect(JSON.stringify(b)).not.toContain(box(BOX).sendgridApiKeyEnc);
    expect(b.sendgridApiKeyEnc ?? null).toBeNull();
    const list = await caller(OWNER, FMO).sendingAccounts.list();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ sharedBy: "Lender Co", sharedWith: [], hasSendgridKey: true });
    expect((await caller(OWNER, CF).sendingAccounts.list()).find((a) => a.id === BOX)).toMatchObject({ sharedBy: null, sharedWith: ["Borrower Org"] });
    expect(JSON.stringify([list, await caller(OWNER, FMO).workspaceSharing.mailboxes(), await caller(OWNER, CF).workspaceSharing.mailboxes()])).not.toMatch(/Enc"|SG\./);
  });

  it("is written in both workspaces' logs, and twice is once", async () => {
    await lend();
    expect(await caller(OWNER, CF).workspaceSharing.shareMailboxes({ accountIds: [BOX, BOX], targetWorkspaceId: FMO })).toEqual({ shared: [], refused: [] });
    expect(rows("workspace_mailbox_shares")).toHaveLength(1);
    expect(rows("sending_accounts").filter((r) => r.workspaceId === FMO)).toHaveLength(1);
    expect(rows("audit_log").filter((r) => r.entityType === "mailbox_share").map((r) => r.workspaceId).sort()).toEqual([CF, FMO]);
  });

  it("takes an admin of both workspaces", async () => {
    const ask = (who: number, from: number, to: number) => code(caller(who, from).workspaceSharing.shareMailboxes({ accountIds: [BOX], targetWorkspaceId: to }));
    expect(await ask(REP, CF, FMO)).toBe("FORBIDDEN");
    expect(await ask(ADMIN_CF, CF, FMO)).toBe("FORBIDDEN");
    expect(await ask(OWNER, CF, GONE)).toBe("FORBIDDEN");
    expect(await ask(OWNER, CF, CF)).toBe("BAD_REQUEST");
    expect(await code(caller(REP, CF).workspaceSharing.mailboxes())).toBe("FORBIDDEN");
    expect((await caller(ADMIN_CF, CF).workspaceSharing.mailboxes()).workspaces).toEqual([]);
    expect(rows("workspace_mailbox_shares")).toHaveLength(0);
  });

  it("refuses somebody's own connected mailbox, one of another workspace, a borrowed one, and an address the other already has", async () => {
    const ask = async (id: number, from = CF, to = FMO) => (await caller(OWNER, from).workspaceSharing.shareMailboxes({ accountIds: [id], targetWorkspaceId: to })).refused[0];
    rows("sending_accounts").push({ ...box(BOX), id: 91, provider: "outlook_oauth", fromEmail: "sam@lender.example" }, { ...box(BOX), id: 92, unipileAccountId: 5, fromEmail: "kim@lender.example" });
    for (const own of [91, 92]) expect(await ask(own)).toMatch(/can't be shared. Somebody's own mailbox/);
    expect(await ask(BOX, LSI)).toMatch(/not in this workspace/);
    const id = await lend();
    expect(await ask(id, FMO, LSI)).toMatch(/can't be passed on/);
    rows("sending_accounts").push({ ...box(WS_KEY_BOX), id: 90, workspaceId: FMO });
    expect(await ask(WS_KEY_BOX)).toMatch(/already has a mailbox for ws@lender.example/);
    expect(rows("workspace_mailbox_shares")).toHaveLength(1);
  });

  it("says who is paused, where answers go, and what cannot be shared", async () => {
    const o = await caller(OWNER, CF).workspaceSharing.mailboxes();
    expect(o.pausedHere).toBe(true);
    expect(o.workspaces).toEqual([{ id: FMO, name: "Borrower Org", paused: false }, { id: LSI, name: "Third Media", paused: false }]);
    expect(o.own.find((m) => m.id === BOX)).toMatchObject({ answers: { to: "address", address: "pat@lender.example", orInbox: true }, cannot: null });
    expect(o.own.find((m) => m.id === WS_KEY_BOX)).toMatchObject({ answers: { to: "inbox" } });
    // Answers come into the mailbox itself, where Velocity reads them and files each with whoever sent what it answers.
    box(INBOX).replyTo = "In@Lender.example";
    rows("sending_accounts").push({ ...box(INBOX), id: 93, fromEmail: "send-only@lender.example", replyTo: null, imapHost: null }, { ...box(BOX), id: 91, provider: "outlook_oauth", fromEmail: "sam@lender.example" });
    const own = (await caller(OWNER, CF).workspaceSharing.mailboxes()).own;
    expect(own.find((m) => m.id === INBOX)).toMatchObject({ answers: { to: "inbox" }, cannot: null });
    expect(own.find((m) => m.id === 93)).toMatchObject({ answers: { to: "itself" }, cannot: null });
    expect(own.find((m) => m.id === 91)!.cannot).toMatch(/Somebody's own mailbox/);
    // A SendGrid mailbox that names itself: nobody reads it, so its answers do not come to an Inbox,
    // whatever the reply domain. What the page says is what the email carries.
    box(BOX).replyTo = box(BOX).fromEmail;
    const says = async () => (await caller(OWNER, CF).workspaceSharing.mailboxes()).own.find((m) => m.id === BOX)!.answers;
    expect(await says()).toEqual({ to: "address", address: box(BOX).fromEmail, orInbox: true });
    await send(await lend());
    expect(h.posts[0]!.body.reply_to.email).toBe(box(BOX).fromEmail);
    box(BOX).imapHost = "imap.lender.example";
    expect(await says()).toEqual({ to: "inbox" });
  });
});

describe("sending from a borrowed mailbox", () => {
  it("uses the lender's key as it is now, from its address, and is the borrower's email in the log", async () => {
    const id = await lend();
    await send(id);
    expect(h.posts[0]!.key).toBe(KEY);
    expect(h.posts[0]!.body.from.email).toBe("hello@lender.example");
    expect(rows("email_log").at(-1)).toMatchObject({ workspaceId: FMO, sendingAccountId: id, status: "sent" });
    box(BOX).sendgridApiKeyEnc = encryptSecret("SG.new-key-BBBB2222");
    await send(id);
    expect(h.posts[1]!.key).toBe("SG.new-key-BBBB2222");
  });

  it("uses the lender's one key for a mailbox without its own, never the borrower's", async () => {
    const id = await lend(WS_KEY_BOX);
    await setWorkspaceSendgridKey(FMO, "SG.borrowers-own-key");
    expect(await said(send(id))).toMatch(/No SendGrid API key is saved in Lender Co/);
    await setWorkspaceSendgridKey(CF, "SG.lender-workspace-key");
    await send(id);
    expect(h.posts.map((p) => p.key)).toEqual(["SG.lender-workspace-key"]);
  });

  it("stops when the lender switches it off, archives itself or no longer has it, and the borrower's row follows", async () => {
    const id = await lend();
    box(BOX).enabled = false;
    const off = await said(send(id));
    expect(off).toBe("Not sent: Lender Co has switched this mailbox off.");
    // A fault of the mailbox's, so a campaign tries another one instead of giving the person up.
    expect(mailboxFaultOf(new Error(off))).toBe("server");
    expect(box(id).enabled).toBe(false);
    box(BOX).enabled = true;
    rows("workspaces").find((w) => w.id === CF).archivedAt = new Date();
    expect(await said(send(id))).toBe("Not sent: Lender Co no longer shares this mailbox.");
    expect(h.posts).toHaveLength(0);
    rows("workspaces").find((w) => w.id === CF).archivedAt = null;
    await keepAllInStep();
    expect(box(id).enabled).toBe(true);
    rows("sending_accounts").splice(rows("sending_accounts").findIndex((r) => r.id === BOX), 1);
    expect(await said(send(id))).toBe("Not sent: Lender Co no longer shares this mailbox.");
    expect(box(id)).toBeUndefined();
    expect(rows("workspace_mailbox_shares")).toHaveLength(0);
  });

  it("a mailbox of the workspace's own is untouched by all this", async () => {
    await lend();
    expect(await asLent(box(BOX))).toBeNull();
    await send(BOX);
    expect(h.posts[0]!.key).toBe(KEY);
    expect(rows("email_log").at(-1)).toMatchObject({ workspaceId: CF, sendingAccountId: BOX });
  });

  it("the limits count what every workspace sent through it", async () => {
    const id = await lend();
    for (let i = 0; i < 3; i++) await send(BOX);
    for (let i = 0; i < 2; i++) await send(id);
    expect((await accountsSentToday(FMO, [id])).get(id)).toBe(5);
    expect((await accountsSentToday(CF, [BOX, WS_KEY_BOX]))).toEqual(new Map([[BOX, 5], [WS_KEY_BOX, 0]]));
    expect(await getAccountSentLastHour(id, FMO)).toBe(5);
    expect(await getAccountSentLastHour(BOX, CF)).toBe(5);
    expect((await caller(OWNER, FMO).sendingAccounts.list())[0]).toMatchObject({ sentToday: 5, remainingToday: 45 });
  });
});

describe("who changes what", () => {
  it("the lender's limits, address and switch follow at once; its name and signature do not", async () => {
    const id = await lend();
    await caller(OWNER, CF).sendingAccounts.update({ id: BOX, dailySendLimit: 30, hourlySendLimit: 4, fromName: "New name", signature: "<p>New</p>" });
    expect(box(id)).toMatchObject({ dailySendLimit: 30, hourlySendLimit: 4, fromName: "Pat of Lender", signature: "<p>Pat</p>" });
    await caller(OWNER, CF).sendingAccounts.toggleEnabled({ id: BOX, enabled: false });
    expect(box(id).enabled).toBe(false);
    expect(await said(caller(OWNER, FMO).sendingAccounts.toggleEnabled({ id, enabled: true }))).toBe("Lender Co has switched this mailbox off.");
    await caller(OWNER, CF).sendingAccounts.toggleEnabled({ id: BOX, enabled: true });
    expect(box(id).enabled).toBe(true);
  });

  it("the borrower's own switch stays off when the lender changes something", async () => {
    const id = await lend();
    await caller(OWNER, FMO).sendingAccounts.toggleEnabled({ id, enabled: false });
    expect(box(BOX).enabled).toBe(true);
    await caller(OWNER, CF).sendingAccounts.update({ id: BOX, dailySendLimit: 40 });
    expect(box(id)).toMatchObject({ dailySendLimit: 40, enabled: false });
    await caller(OWNER, FMO).sendingAccounts.toggleEnabled({ id, enabled: true });
    expect(box(id).enabled).toBe(true);
  });

  it("the borrower sets its own name, signature, opt-out line and Reply-To, and nothing of the lender's", async () => {
    const id = await lend();
    const b = caller(OWNER, FMO).sendingAccounts;
    await b.update({ id, fromName: "Sam of Borrower", replyTo: null, signature: "<p>Sam</p>", optOutMessage: "Bye <%here%>.", dailySendLimit: 50, provider: "sendgrid", smtpHost: undefined });
    expect(box(id)).toMatchObject({ fromName: "Sam of Borrower", replyTo: null, signature: "<p>Sam</p>", optOutMessage: "Bye <%here%>." });
    expect(box(BOX)).toMatchObject({ fromName: "Pat of Lender", replyTo: "pat@lender.example" });
    for (const change of [{ dailySendLimit: 500 }, { hourlySendLimit: 60 }, { fromEmail: "other@lender.example" }, { sendgridApiKey: "SG.x" }, { warmupStatus: "in_progress" as const }]) {
      expect(await said(b.update({ id, ...change })), JSON.stringify(change)).toMatch(/^Lender Co shares this mailbox/);
    }
    expect(box(id)).toMatchObject({ dailySendLimit: 50, hourlySendLimit: 6, fromEmail: "hello@lender.example" });
  });

  it("either side ends it: the borrower's row and its place in a pool go, the lender's stays", async () => {
    const id = await lend();
    rows("sender_pool_members").push({ id: 1, workspaceId: FMO, poolId: 1, accountId: id }, { id: 2, workspaceId: CF, poolId: 2, accountId: BOX });
    await caller(OWNER, FMO).sendingAccounts.delete({ id });
    expect(box(id)).toBeUndefined();
    expect(box(BOX)).toBeTruthy();
    expect(rows("sender_pool_members").map((r) => r.id)).toEqual([2]);
    expect(rows("workspace_mailbox_shares")).toHaveLength(0);
    const again = await lend();
    expect(await caller(OWNER, CF).workspaceSharing.unshareMailboxes({ accountIds: [BOX], targetWorkspaceId: FMO })).toEqual({ removed: 1 });
    expect(box(again)).toBeUndefined();
    expect(await caller(OWNER, CF).workspaceSharing.unshareMailboxes({ accountIds: [BOX], targetWorkspaceId: FMO })).toEqual({ removed: 0 });
  });

  it("goes to any workspace its admin runs, several at once, and all of them come back in one go", async () => {
    const cf = caller(OWNER, CF).workspaceSharing;
    for (const to of [FMO, LSI]) expect((await cf.shareMailboxes({ accountIds: [BOX, INBOX, WS_KEY_BOX], targetWorkspaceId: to })).shared).toHaveLength(3);
    expect((await cf.mailboxes()).own.map((m) => m.sharedWith.map((s) => s.name))).toEqual(Array(3).fill(["Borrower Org", "Third Media"]));
    expect(await cf.unshareMailboxes({ accountIds: [BOX, INBOX], targetWorkspaceId: FMO })).toEqual({ removed: 2 });
    expect(rows("sending_accounts").filter((r) => r.workspaceId === FMO).map((r) => r.fromEmail)).toEqual(["ws@lender.example"]);
    expect(rows("sending_accounts").filter((r) => r.workspaceId === LSI)).toHaveLength(3);
    const stopped = rows("audit_log").map((r) => ({ ws: r.workspaceId, after: typeof r.after === "string" ? JSON.parse(r.after) : r.after })).filter((r) => r.after?.stopped);
    expect(stopped).toEqual([{ ws: CF, after: { mailboxIds: [BOX, INBOX], sharedWithWorkspaceId: FMO, stopped: true } }, { ws: FMO, after: { sharedFromWorkspaceId: CF, mailboxes: 2, stopped: true } }]);
  });

  it("the borrower never holds the sign-in to the inbox", async () => {
    Object.assign(box(INBOX), { imapUsername: "in", imapPassword: encryptSecret("inbox-secret"), smtpHost: "smtp.lender.example", smtpPassword: encryptSecret("smtp-secret") });
    const b = box(await lend(INBOX));
    for (const k of ["imapHost", "imapUsername", "imapPassword", "smtpHost", "smtpPassword"]) expect(b[k] ?? null, k).toBeNull();
  });

  it("a third workspace can neither end nor switch it", async () => {
    const id = await lend();
    expect(await code(caller(OWNER, LSI).sendingAccounts.delete({ id }))).toBe("NOT_FOUND");
    expect(await code(caller(OWNER, LSI).sendingAccounts.toggleEnabled({ id, enabled: false }))).toBe("NOT_FOUND");
    expect(await caller(OWNER, LSI).workspaceSharing.unshareMailboxes({ accountIds: [BOX], targetWorkspaceId: FMO })).toEqual({ removed: 0 });
    expect(box(id).enabled).toBe(true);
  });

  it("the lender removing the mailbox, or itself, takes it from everyone who borrowed it", async () => {
    const id = await lend();
    await caller(OWNER, CF).sendingAccounts.delete({ id: BOX });
    expect(box(id)).toBeUndefined();
    const other = await lend(WS_KEY_BOX);
    expect(await endSharesOf(CF)).toBe(1);
    expect(box(other)).toBeUndefined();
    expect(rows("sending_accounts").some((r) => r.workspaceId === FMO)).toBe(false);
  });

  it("a connection test uses the lender's sign-in and marks only the borrower's row", async () => {
    const id = await lend();
    box(id).connectionStatus = "untested";
    box(BOX).connectionStatus = "untested";
    await caller(OWNER, FMO).sendingAccounts.testConnection({ id }).catch(() => {});
    expect(h.posts.every((p) => p.key === KEY)).toBe(true);
    expect(h.posts.length).toBeGreaterThan(0);
    expect(box(id).connectionStatus).not.toBe("untested");
    expect(box(BOX).connectionStatus).toBe("untested");
  });
});

describe("answers", () => {
  it("come to the borrower's own Inbox when the mailbox names no address, and the domain goes back with the last mailbox", async () => {
    rows("sending_accounts").push({ ...box(WS_KEY_BOX), id: 38, fromEmail: "two@lender.example", replyTo: `r-${"a".repeat(32)}@reply.lender.example` });
    await lend(WS_KEY_BOX);
    const two = await lend(38);
    expect(settings(FMO).sendgridInboundDomain).toBe("reply.lender.example");
    expect(settings(FMO).sendgridInboundToken).toMatch(/^[0-9a-f]{32}$/);
    expect(settings(FMO).sendgridInboundToken).not.toBe(settings(CF).sendgridInboundToken);
    // The lender's own reply address is not passed on: its answers are filed with the lender.
    expect(box(two).replyTo).toBeNull();
    await caller(OWNER, CF).workspaceSharing.unshareMailboxes({ accountIds: [WS_KEY_BOX], targetWorkspaceId: FMO });
    expect(settings(FMO).sendgridInboundDomain).toBe("reply.lender.example");
    await caller(OWNER, CF).sendingAccounts.setInboundReplyDomain({ domain: "answers.lender.example" });
    expect(settings(FMO).sendgridInboundDomain).toBe("answers.lender.example");
    await caller(OWNER, CF).workspaceSharing.unshareMailboxes({ accountIds: [38], targetWorkspaceId: FMO });
    expect(settings(FMO).sendgridInboundDomain).toBeNull();
  });

  it("go to the address the mailbox names until the borrower empties it, and then to the borrower's own Inbox", async () => {
    const id = await lend();
    await send(id);
    expect(h.posts[0]!.body.reply_to.email).toBe("pat@lender.example");
    await caller(OWNER, FMO).sendingAccounts.update({ id, replyTo: null });
    await send(id);
    expect(h.posts[1]!.body.reply_to.email).toBe(`r-${settings(FMO).sendgridInboundToken}@reply.lender.example`);
    expect(settings(FMO).sendgridInboundToken).not.toBe(settings(CF).sendgridInboundToken);
  });

  it("a domain the borrower chose itself is never given, changed or taken", async () => {
    settings(FMO).sendgridInboundDomain = "reply.borrower.example";
    await lend(WS_KEY_BOX);
    await caller(OWNER, CF).sendingAccounts.setInboundReplyDomain({ domain: "answers.lender.example" });
    await endSharesOf(CF);
    expect(settings(FMO).sendgridInboundDomain).toBe("reply.borrower.example");
    settings(FMO).sendgridInboundDomain = null;
    await lend(WS_KEY_BOX);
    await caller(OWNER, FMO).sendingAccounts.setInboundReplyDomain({ domain: "mine.borrower.example" });
    await keepAllInStep();
    await endSharesOf(CF);
    expect(settings(FMO).sendgridInboundDomain).toBe("mine.borrower.example");
  });
});

describe("somebody who said stop", () => {
  const no = (workspaceId: number, email: string, reason: string) => rows("email_suppressions").push({ id: rows("email_suppressions").length + 1, workspaceId, email, reason });
  const onList = (workspaceId: number, email: string, reason: string) => rows("are_suppression_list").push({ id: rows("are_suppression_list").length + 1, workspaceId, email, reason, linkedinUrl: null, companyDomain: null, prospectId: null });

  it("to one workspace is left alone by the other, both ways, only while they share a mailbox", async () => {
    no(CF, "one@school.example", "unsubscribe");
    onList(FMO, "two@school.example", "do_not_contact");
    expect(await findSuppression(FMO, { email: "one@school.example" }, "email")).toBeNull();
    await lend();
    const hit = await findSuppression(FMO, { email: " One@School.example " }, "email");
    expect(hit).toMatchObject({ list: "email_suppressions", matched: "email", reason: "unsubscribe", sharedMailbox: true });
    expect(describeSuppression(hit!)).toMatch(/of a workspace that shares a mailbox with this one/);
    expect(await findSuppression(CF, { email: "two@school.example" }, "email")).toMatchObject({ list: "are_suppression_list", sharedMailbox: true });
    expect(await findSuppression(LSI, { email: "one@school.example" }, "email")).toBeNull();
    await endSharesOf(CF);
    expect(await findSuppression(FMO, { email: "one@school.example" }, "email")).toBeNull();
  });

  it("a bounce stops email only, and nothing here reaches LinkedIn", async () => {
    no(CF, "gone@school.example", "bounce");
    no(CF, "stop@school.example", "unsubscribe");
    await lend();
    expect(await findSuppression(FMO, { email: "gone@school.example" }, "email")).toMatchObject({ reason: "bounce" });
    expect(await findSuppression(FMO, { email: "gone@school.example" }, "any")).toBeNull();
    expect(await findSuppression(FMO, { email: "stop@school.example" }, "any")).toMatchObject({ reason: "unsubscribe" });
    expect(await findSuppression(FMO, { email: "stop@school.example" }, "linkedin")).toBeNull();
  });

  it("a company one workspace keeps off its own list says nothing to the other", async () => {
    onList(CF, "client@school.example", "existing_customer");
    onList(CF, "rival@school.example", "competitor");
    await lend();
    expect(await findSuppression(FMO, { email: "client@school.example" }, "email")).toBeNull();
    expect(await findSuppression(FMO, { email: "rival@school.example" }, "email")).toBeNull();
  });
});
