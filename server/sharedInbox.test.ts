/**
 * One inbox, several workspaces that send from it (owner, 2026-12-31: "give me
 * the ability to share Mailboxes with any workspace"). services/sharedInbox:
 * Velocity reads the lender's inbox once and files each answer with the
 * workspace that sent the email it answers, also after the share has ended.
 *
 * The real poller on an in-memory mailbox, the real procedures to lend and take
 * back, and the SQL-evaluating fake.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, mailbox: [] as Array<{ uid: number; source: string }>, fetched: [] as number[] };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, hasPermission: async () => true, checkPermission: async () => {} }));
vi.mock("./routers/are/execution", async (a) => ({ ...(await a<typeof import("./routers/are/execution")>()), processSignal: async () => {} }));
vi.mock("imapflow", () => ({
  ImapFlow: class {
    mailbox = { uidValidity: 7 };
    async connect() {}
    async getMailboxLock() { return { release() {} }; }
    async search() { return h.mailbox.length ? h.mailbox.map((m) => m.uid) : false; }
    async *fetch(range: string) {
      const uids = range.split(",").map(Number);
      h.fetched.push(...uids);
      for (const m of h.mailbox) if (uids.includes(m.uid)) yield { uid: m.uid, flags: new Set(), source: Buffer.from(m.source) };
    }
    async logout() {}
  },
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { pollImapAccount } from "./inboundReplyPoller";
import { forgetMailboxShares } from "./services/lentMailboxes";

const LENDER = 2, BORROWER = 7, THIRD = 5;
const OWNER = 10, REP = 11;
let uid = 0, box = 0;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const caller = (ws: number) => appRouter.createCaller({
  user: { id: OWNER, openId: "u10", email: "u10@example.com", name: "U10", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(), mfaTotpEnabledAt: null },
  req: { protocol: "https", headers: { "x-workspace-id": String(ws) } }, res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const lend = async (to: number) => {
  await caller(LENDER).workspaceSharing.shareMailboxes({ accountIds: [box], targetWorkspaceId: to });
  return rows("sending_accounts").find((r) => r.workspaceId === to).id as number;
};
const takeBack = (from: number) => caller(LENDER).workspaceSharing.unshareMailboxes({ accountIds: [box], targetWorkspaceId: from });
/** An email that went out, as the send log has it. */
const sent = (workspaceId: number, sendingAccountId: number, toEmail: string, more: object = {}) =>
  rows("email_log").push({ id: rows("email_log").length + 1, workspaceId, sendingAccountId, toEmail, status: "sent", sentAt: new Date(), rfcMessageId: `<sent-${workspaceId}-${toEmail}>`, messageId: null, draftId: null, prospectQueueId: null, campaignId: null, cc: null, bcc: null, ...more });
const arrives = (from: string, more: { answers?: string; subject?: string; body?: string; headers?: string } = {}) => {
  h.mailbox.push({ uid: ++uid, source: [
    `From: ${from}`, "To: hello@lender.example", `Subject: ${more.subject ?? "Re: Hello"}`, `Message-ID: <in-${uid}@school.example>`,
    ...(more.answers ? [`In-Reply-To: ${more.answers}`] : []), ...(more.headers ? [more.headers] : []), `Date: ${new Date().toUTCString()}`, "", more.body ?? "Yes, tell me more.",
  ].join("\r\n") });
};
const poll = () => pollImapAccount(rows("sending_accounts").find((r) => r.id === box));
/** What was filed: which workspace, under which of its mailboxes, from whom. */
const filed = () => rows("email_replies").map((r) => [r.workspaceId, r.sendingAccountId, r.fromEmail]);

beforeEach(() => {
  h.db = makeSqlFakeDb({ realMembers: true });
  h.mailbox = []; h.fetched = [];
  // A mailbox of its own for every test: the poller remembers what it skipped, by mailbox.
  box = 100 + uid * 10;
  forgetMailboxShares();
  const user = (id: number) => ({ id, openId: `u${id}`, email: `u${id}@example.com`, name: `U${id}`, loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(), mfaTotpEnabledAt: null });
  rows("users").push(user(OWNER), user(REP));
  [[LENDER, "Lender Co"], [BORROWER, "Borrower Org"], [THIRD, "Third Media"]].forEach(([id, name], i) => {
    rows("workspaces").push({ id, name, slug: `ws${id}`, ownerUserId: OWNER, archivedAt: null, plan: "trial" });
    rows("workspace_members").push({ id: i + 1, workspaceId: id, userId: OWNER, role: "super_admin", deactivatedAt: null, inviteToken: null, lastActiveAt: new Date(), createdAt: new Date() });
    rows("workspace_settings").push({ workspaceId: id, enforce2fa: false, timezone: "UTC", outboundPausedAt: null, sendgridInboundDomain: null, sendgridInboundToken: null });
  });
  rows("workspace_members").push({ id: 9, workspaceId: LENDER, userId: REP, role: "rep", deactivatedAt: null, inviteToken: null, lastActiveAt: new Date(), createdAt: new Date() });
  rows("sending_accounts").push({
    id: box, workspaceId: LENDER, userId: REP, name: "Hello", provider: "generic_smtp", fromEmail: "hello@lender.example", fromName: "Pat", replyTo: null, signature: null, signatureCompleted: true,
    sendingLimitsCompleted: true, optOutCompleted: true, optOutEnabled: true, optOutMessage: null, dailySendLimit: 50, hourlySendLimit: 6, enabled: true, isDefault: false,
    warmupStatus: "not_started", warmupStartedAt: null, connectionStatus: "connected", sendgridApiKeyEnc: null, unipileAccountId: null,
    imapHost: "imap.lender.example", imapPort: 993, imapSecure: true, imapUsername: "hello", imapPassword: "plain", smtpHost: "smtp.lender.example", createdAt: new Date(),
  });
});

describe("an answer in a shared mailbox", () => {
  it("goes to the workspace that sent the email it names, also when the other wrote to that person last", async () => {
    const b = await lend(BORROWER);
    sent(BORROWER, b, "ann@school.example");
    sent(LENDER, box, "ann@school.example");
    arrives("Ann <ann@school.example>", { answers: `<sent-${BORROWER}-ann@school.example>` });
    arrives("Ann <ann@school.example>", { answers: `<sent-${LENDER}-ann@school.example>` });
    await poll();
    expect(filed()).toEqual([[BORROWER, b, "ann@school.example"], [LENDER, box, "ann@school.example"]]);
    // The lender's person is told of the lender's answers only.
    expect(rows("email_replies").map((r) => r.userId ?? null)).toEqual([null, REP]);
  });

  it("from a colleague who was passed it on still goes there, by what it names", async () => {
    const b = await lend(BORROWER);
    sent(BORROWER, b, "ann@school.example");
    arrives("Dee <dee@school.example>", { answers: `<sent-${BORROWER}-ann@school.example>` });
    await poll();
    expect(filed()).toEqual([[BORROWER, b, "dee@school.example"]]);
  });

  it("that names nothing goes to whoever wrote to that person last from this mailbox, and anybody else's to the lender", async () => {
    const b = await lend(BORROWER), t = await lend(THIRD);
    sent(LENDER, box, "ann@school.example"); sent(BORROWER, b, "ann@school.example");
    sent(THIRD, t, "bo@school.example"); sent(LENDER, box, "bo@school.example");
    sent(BORROWER, b, "old@school.example", { sentAt: new Date(Date.now() - 200 * 86_400_000) });
    sent(BORROWER, b, "failed@school.example", { status: "failed" });
    sent(BORROWER, 999, "elsewhere@school.example");
    for (const who of ["ann", "bo", "old", "failed", "elsewhere", "stranger"]) arrives(`X <${who}@school.example>`, { subject: "A new email" });
    await poll();
    expect(filed().map(([ws, , from]) => [ws, String(from).split("@")[0]])).toEqual([[BORROWER, "ann"], [LENDER, "bo"], [LENDER, "old"], [LENDER, "failed"], [LENDER, "elsewhere"], [LENDER, "stranger"]]);
  });

  it("a delivery failure goes to whoever wrote to the address it names, and stops email to it there", async () => {
    const b = await lend(BORROWER);
    sent(BORROWER, b, "gone@school.example");
    arrives("Mail Delivery System <mailer-daemon@mail.example>", { subject: "Undelivered Mail Returned to Sender", body: "Final-Recipient: rfc822; gone@school.example\r\nAction: failed\r\nStatus: 5.1.1\r\n" });
    await poll();
    expect(filed()).toEqual([[BORROWER, b, "mailer-daemon@mail.example"]]);
    expect(rows("email_suppressions").map((r) => [r.workspaceId, r.email])).toEqual([[BORROWER, "gone@school.example"]]);
  });

  it("is filed once, however often the inbox is read", async () => {
    const b = await lend(BORROWER);
    sent(BORROWER, b, "ann@school.example");
    arrives("Ann <ann@school.example>");
    await poll(); await poll();
    expect(filed()).toHaveLength(1);
    expect(h.fetched).toHaveLength(1);
  });

  it("one that nobody else sends from is read as before", async () => {
    arrives("Ann <ann@school.example>");
    await poll();
    expect(filed()).toEqual([[LENDER, box, "ann@school.example"]]);
  });
});

describe("after the share has ended", () => {
  it("what the borrower sent is still answered to the borrower, and nothing is filed twice", async () => {
    const b = await lend(BORROWER);
    sent(BORROWER, b, "ann@school.example"); sent(BORROWER, b, "bo@school.example");
    arrives("Ann <ann@school.example>", { answers: `<sent-${BORROWER}-ann@school.example>` });
    await poll();
    await takeBack(BORROWER);
    expect(rows("sending_accounts").some((r) => r.workspaceId === BORROWER)).toBe(false);
    arrives("Bo <bo@school.example>", { answers: `<sent-${BORROWER}-bo@school.example>` });
    arrives("New <new@school.example>");
    await poll();
    expect(filed().map(([ws, , from]) => [ws, from])).toEqual([[BORROWER, "ann@school.example"], [BORROWER, "bo@school.example"], [LENDER, "new@school.example"]]);
  });

  it("shared again, its answers come under the mailbox it has now", async () => {
    const first = await lend(BORROWER);
    sent(BORROWER, first, "ann@school.example");
    await takeBack(BORROWER);
    const again = await lend(BORROWER);
    expect(again).not.toBe(first);
    arrives("Ann <ann@school.example>", { answers: `<sent-${BORROWER}-ann@school.example>` });
    await poll();
    expect(filed()).toEqual([[BORROWER, again, "ann@school.example"]]);
  });

  it("a mailbox whose inbox nobody reads leaves nothing to remember", async () => {
    rows("sending_accounts")[0].imapHost = null;
    await lend(BORROWER); await takeBack(BORROWER);
    expect(rows("workspace_mailbox_past_shares")).toEqual([]);
  });
});
