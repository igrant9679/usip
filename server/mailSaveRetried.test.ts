/**
 * An email whose save fails is tried again (2026-12-31). The mail service is
 * told "ok" first, so it never sends the email a second time. Runs the real
 * webhook and the real save on a fake database that refuses the first writes.
 * What follows from a saved email (follow-ups stopping, somebody being told)
 * is tried again by itself, because a second try stops at the saved row.
 * The emails and messages are made up.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "c".repeat(64);
  delete process.env.UNIPILE_WEBHOOK_SECRET;
  return { db: null as any, wsId: 2, refusals: 0, down: 0, refuse: {} as Record<string, number>, read: 0, signals: 0 };
});
vi.mock("./db", async (a) => ({
  ...(await a<typeof import("./db")>()),
  getDb: async () => { if (h.down > 0) { h.down--; throw new Error("connect ECONNREFUSED"); } return h.db; },
}));
vi.mock("./_core/activeMembers", async (a) => ({
  ...(await a<typeof import("./_core/activeMembers")>()),
  activeOwnerOrNull: async (_ws: number, u: number | null | undefined) => u ?? null,
  workspaceNotifyUserId: async () => 1,
}));
vi.mock("./campaignCounters", async (a) => ({ ...(await a<typeof import("./campaignCounters")>()), bumpCampaignCounter: async () => {} }));
vi.mock("./routers/are/execution", async (a) => ({ ...(await a<typeof import("./routers/are/execution")>()), processSignal: async () => { h.signals++; } }));
vi.mock("./services/replyScope", async (a) => ({
  ...(await a<typeof import("./services/replyScope")>()),
  resolveSocialOutreachScope: async () => ({ tier: "chat", linkedContactId: 40, linkedLeadId: null }),
}));
vi.mock("./services/replyClassifier", async (a) => ({ ...(await a<typeof import("./services/replyClassifier")>()), classifyAndHandleSocialMessage: async () => { h.read++; throw new Error("the model is away"); } }));
vi.mock("./_core/workspaceArchive", async (a) => ({ ...(await a<typeof import("./_core/workspaceArchive")>()), archivedWorkspaceIds: async () => new Set<number>() }));

import { Readable } from "node:stream";
import { getTableName } from "drizzle-orm";
import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { RETRY_AFTER_MS, handledOrRetried } from "./services/handledOrRetried";
import { registerSendGridInboundRoute } from "./sendgridInbound";
import { registerUnipileWebhookRoutes } from "./unipileWebhook";
import { arrivedAt } from "./inboundReplyPoller";
import { replyAccountFor } from "./services/introductions";

const rows = (t: string) => h.db.rowsOf(t) as any[];
const routes = new Map<string, (req: any, res: any) => Promise<void>>();
const app = { post: (p: string, f: any) => { routes.set(p, f); }, get: () => {} } as any;
registerUnipileWebhookRoutes(app);
registerSendGridInboundRoute(app);

const hook = async (path: string, body: unknown) => {
  const answered: number[] = [];
  const res: any = { status: (c: number) => { answered.push(c); return res; }, json: () => res };
  await routes.get(path)!({ headers: {}, query: {}, body }, res);
  return answered;
};
const arrives = (over: Record<string, unknown> = {}) => hook("/api/unipile/mail-webhook", {
    event: "mail_received", email_id: "e1", account_id: "acc1", message_id: "<m1@pike.example>", subject: "Re: Hello", date: new Date().toISOString(),
    from_attendee: { identifier: "pat@pike.example", display_name: "Pat Pike" }, to_attendees: [], body: "<p>Tuesday works.</p>", body_plain: "", ...over,
});
/** A LinkedIn message from the same person. */
const writes = () => hook("/api/unipile/messaging-webhook", { account_id: "acc1", message: { id: "msg1", chat_id: "chat1", text: "Tuesday works.", sender_id: "pat-li" } });
/** A reply posted by SendGrid to the address with this code; what it was answered. */
const posted = async (token: string, headers = "Message-ID: <m2@pike.example>") => {
  const fields = { to: `r-${token}@in.example`, from: "Pat Pike <pat@pike.example>", subject: "Re: Hello", text: "Tuesday works.", headers };
  const form = Object.entries(fields).map(([k, v]) => `--x\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`).join("") + "--x--\r\n";
  const req: any = Readable.from([Buffer.from(form)]);
  req.headers = { "content-type": "multipart/form-data; boundary=x" };
  const answered: unknown[] = [];
  const res: any = { status: (c: number) => { answered.push(c); return res; }, send: (t: string) => { answered.push(t); return res; } };
  await routes.get("/api/sendgrid/inbound")!(req, res);
  return answered;
};
const replies = () => rows("email_replies").map((r) => r.bodyText);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.spyOn(console, "error").mockImplementation(() => {});
  h.refusals = 0; h.down = 0; h.refuse = {}; h.read = 0; h.signals = 0;
  const refused = (what: string) => { if ((h.refuse[what] ?? 0) > 0) { h.refuse[what]--; throw new Error(`refused ${what}`); } };
  const real = makeSqlFakeDb({ roles: { 2: "admin" }, wsId: () => h.wsId });
  h.db = new Proxy(real, { get(t: any, k) {
    if (k === "update") return (table: any) => { refused(`update ${getTableName(table)}`); return t.update(table); };
    if (k !== "insert") return typeof t[k] === "function" ? t[k].bind(t) : t[k];
    return (table: any) => {
      refused(`insert ${getTableName(table)}`);
      if (getTableName(table) === "email_replies" && h.refusals > 0) { h.refusals--; throw Object.assign(new Error("Lock wait timeout exceeded"), { errno: 1205 }); }
      return t.insert(table);
    };
  } });
  rows("unipile_accounts").push({ id: 1, workspaceId: 2, userId: 1, unipileAccountId: "acc1" });
  rows("sending_accounts").push({ id: 11, workspaceId: 2, unipileAccountId: "acc1", fromEmail: "sam@lsi.example", enabled: true });
  rows("contacts").push({ id: 40, workspaceId: 2, firstName: "Pat", lastName: "Pike", email: "pat@pike.example", accountId: null });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("an arriving email whose save fails", () => {
  it("is saved a few seconds later, once, with its one notification", async () => {
    h.refusals = 1;
    expect(await arrives()).toEqual([200]);
    expect(replies()).toEqual([]);
    await vi.advanceTimersByTimeAsync(RETRY_AFTER_MS[0]);
    expect(replies()).toEqual(["Tuesday works."]);
    expect(rows("notifications")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(replies()).toHaveLength(1);
  });
  it("also when the database can't be reached at all, up to three more times", async () => {
    h.down = 3;
    await arrives();
    await vi.advanceTimersByTimeAsync(RETRY_AFTER_MS[0] + RETRY_AFTER_MS[1]);
    expect(replies()).toEqual([]);
    await vi.advanceTimersByTimeAsync(RETRY_AFTER_MS[2]);
    expect(replies()).toEqual(["Tuesday works."]);
  });
  it("mail that comes in through SendGrid too, still answered ok, as an unknown code is", async () => {
    rows("workspace_settings").push({ id: 1, workspaceId: 2, sendgridInboundToken: "a1b2c3d4e5f6a7b8", sendgridInboundDomain: "in.example" });
    h.refusals = 1;
    expect([await posted("a1b2c3d4e5f6a7b8"), replies()]).toEqual([[200, "ok"], []]);
    expect(await posted("ffffffffffffffff")).toEqual([200, "ok"]);
    await vi.advanceTimersByTimeAsync(RETRY_AFTER_MS[0]);
    expect(replies()).toEqual(["Tuesday works."]);
  });
  it("the log says why, without the email", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    await handledOrRetried("x", async () => { throw new Error("Failed query: insert\nparams: 2,Tuesday works."); }, RETRY_AFTER_MS.length);
    expect(said.mock.calls).toEqual([["x failed 4 times; given up: Failed query: insert"]]);
  });
  it("stops after that", async () => {
    h.refusals = 99;
    await arrives();
    await vi.advanceTimersByTimeAsync(24 * 3_600_000);
    expect(99 - h.refusals).toBe(1 + RETRY_AFTER_MS.length);
  });
  it("an email that is saved the first time is handled once", async () => {
    await arrives();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(replies()).toHaveLength(1);
    expect(rows("notifications")).toHaveLength(1);
  });
});

describe("an answer to the workspace's reply address", () => {
  const CODE = "a1b2c3d4e5f6a7b8";
  const box = (id: number, over: object = {}) => ({ id, workspaceId: 2, provider: "sendgrid", fromEmail: `box${id}@lsi.example`, enabled: true, ...over });
  const filedUnder = () => rows("email_replies").map((r) => [r.bodyText, r.sendingAccountId]);
  beforeEach(() => {
    rows("workspace_settings").push({ id: 1, workspaceId: 2, sendgridInboundToken: CODE, sendgridInboundDomain: "in.example" });
  });

  it("is filed under the mailbox the email it answers left from", async () => {
    rows("sending_accounts").push(box(12), box(13));
    rows("email_log").push({ id: 1, workspaceId: 2, sendingAccountId: 13, rfcMessageId: "<sent1@lsi.example>", messageId: "x", toEmail: "pat@pike.example", status: "sent" });
    await posted(CODE, "Message-ID: <m2@pike.example>\r\nIn-Reply-To: <sent1@lsi.example>");
    expect(filedUnder()).toEqual([["Tuesday works.", 13]]);
  });
  it("is kept when every mailbox is switched off, and when none is left", async () => {
    rows("sending_accounts").length = 0;
    rows("sending_accounts").push(box(12, { enabled: false }));
    await posted(CODE);
    expect(filedUnder()).toEqual([["Tuesday works.", 12]]);
    rows("sending_accounts").length = 0;
    await posted(CODE, "Message-ID: <m3@pike.example>");
    expect(filedUnder()).toEqual([["Tuesday works.", 12], ["Tuesday works.", 0]]);
  });
  it("goes to a SendGrid mailbox that is on when nothing says which", async () => {
    rows("sending_accounts").push(box(12, { enabled: false }), box(13));
    await posted(CODE);
    expect(filedUnder()).toEqual([["Tuesday works.", 13]]);
  });
  it("an introduction is answered from a mailbox that can still send", async () => {
    rows("sending_accounts").push(box(12, { enabled: false }), box(13));
    const got = (id: number, sendingAccountId: number, day: number) => ({ id, workspaceId: 2, userId: 1, sendingAccountId, receivedAt: new Date(2026, 11, day) });
    rows("email_replies").push(got(1, 12, 3), got(2, 99, 2), got(3, 13, 1));
    for (const id of [1, 2, 3, null]) expect(await replyAccountFor(h.db, 2, 1, id)).toBe(13);
    rows("sending_accounts").length = 0;
    expect(await replyAccountFor(h.db, 2, 1, 1)).toBeNull();
  });
});

describe("what follows from a saved email", () => {
  const enrolled = () => {
    rows("sequences").push({ id: 5, workspaceId: 2, name: "Hello", settings: null });
    rows("enrollments").push({ id: 50, workspaceId: 2, sequenceId: 5, contactId: 40, status: "active" }, { id: 51, workspaceId: 2, sequenceId: 5, contactId: 40, status: "active" });
    rows("prospect_queue").push({ id: 70, workspaceId: 2, campaignId: 9, email: "pat@pike.example", sequenceStatus: "enrolled", companyDomain: "pike.example" });
  };
  const statuses = () => rows("enrollments").map((e) => e.status);

  it("their sequences and the campaign stop, even when the first try is refused", async () => {
    enrolled();
    h.refuse = { "update enrollments": 1, "update prospect_queue": 1 };
    await arrives();
    expect([replies().length, statuses(), rows("prospect_queue")[0].sequenceStatus]).toEqual([1, ["active", "active"], "enrolled"]);
    await vi.advanceTimersByTimeAsync(RETRY_AFTER_MS[0]);
    expect([replies().length, statuses(), rows("prospect_queue")[0].sequenceStatus]).toEqual([1, ["paused", "paused"], "replied"]);
    // The link an auto-reply uses to start them again.
    expect(rows("email_replies")[0].pausedEnrollmentIds).toEqual([50, 51]);
  });
  it("a try that got half way still links every sequence it stopped", async () => {
    enrolled();
    h.refuse = { "update email_replies": 1 };
    await arrives();
    expect(statuses()).toEqual(["paused", "paused"]);
    await vi.advanceTimersByTimeAsync(RETRY_AFTER_MS[0]);
    expect(rows("email_replies")[0].pausedEnrollmentIds).toEqual([50, 51]);
  });
  it("somebody is told, once, even when the first try is refused", async () => {
    h.refuse = { "insert notifications": 1 };
    await arrives();
    expect(rows("notifications")).toEqual([]);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(rows("notifications").map((r) => r.title)).toEqual(["Email from Pat Pike"]);
  });
  it("one part failing stops none of the others", async () => {
    enrolled();
    h.refuse = { "insert notifications": 99, "insert activities": 99, "update email_drafts": 99 };
    await arrives();
    expect([replies().length, statuses(), rows("prospect_queue")[0].sequenceStatus, h.signals]).toEqual([1, ["paused", "paused"], "replied", 1]);
  });
  it("the mailbox's own copy failing never costs the reply, and a long email fits it", async () => {
    h.refuse = { "insert unipile_emails_cache": 1 };
    await arrives({ body: `<p>Tuesday works.</p>${"<i>x</i>".repeat(20_000)}` });
    expect(replies()).toHaveLength(1);
    await arrives({ event: "mail_moved", body: `<p>Tuesday works.</p>${"<i>x</i>".repeat(20_000)}` });
    expect(Buffer.byteLength(rows("unipile_emails_cache")[0].bodyHtml)).toBeLessThanOrEqual(65_535);
  });
  it("an unreadable date or an endless Message-ID doesn't stop it", async () => {
    await arrives({ date: "not a date", message_id: `<${"m".repeat(700)}@pike.example>` });
    const [r] = rows("email_replies");
    expect([Math.abs(Date.now() - new Date(r.receivedAt).getTime()) < 60_000, r.messageId.length]).toEqual([true, 500]);
    const now = Date.UTC(2026, 11, 31);
    const at = (d: Date | null) => arrivedAt(d, now).getTime();
    expect([at(new Date("x")), at(null), at(new Date(now + 9e9)), at(new Date(0)), at(new Date(now - 5000))]).toEqual([now, now, now, now, now - 5000]);
  });
});

describe("a LinkedIn message", () => {
  const messages = () => rows("unipile_messages").map((r) => r.text);
  it("whose save fails is saved a few seconds later, once", async () => {
    h.refuse = { "insert unipile_messages": 1 };
    expect(await writes()).toEqual([200]);
    expect(messages()).toEqual([]);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(messages()).toEqual(["Tuesday works."]);
    await writes();
    expect(messages()).toHaveLength(1);
  });
  it("stops their sequences even when the first try is refused, and is read once only: reading it can send", async () => {
    rows("workspace_settings").push({ id: 1, workspaceId: 2, conversationAutopilotMode: "auto" });
    rows("sequences").push({ id: 5, workspaceId: 2, name: "Hello", settings: null });
    rows("enrollments").push({ id: 50, workspaceId: 2, sequenceId: 5, contactId: 40, status: "active", resumeAt: null });
    // The first is the wake-up being cancelled, which may fail by itself.
    h.refuse = { "update enrollments": 2 };
    await writes();
    expect([rows("enrollments")[0].status, h.read]).toEqual(["active", 1]);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect([rows("enrollments")[0].status, h.read, messages().length]).toEqual(["paused", 1, 1]);
  });
});
