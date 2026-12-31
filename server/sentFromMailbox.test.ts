/**
 * What a connected mailbox sent, read from its Sent folder (2026-12-31).
 * "Waiting on you" kept people who had been answered from Outlook: the mail
 * service never announces sent mail unless asked. Runs the real reader on a
 * fake mail service. The people are made up.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "c".repeat(64);
  process.env.UNIPILE_API_KEY = "test";
  return { db: null as any, asked: [] as any[], box: {} as Record<string, any[]>, archived: new Set<number>() };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db }));
vi.mock("./_core/workspaceArchive", async (a) => ({ ...(await a<typeof import("./_core/workspaceArchive")>()), archivedWorkspaceIds: async () => h.archived }));
vi.mock("./lib/unipile", async (a) => ({
  ...(await a<typeof import("./lib/unipile")>()),
  listEmails: async (q: any) => {
    h.asked.push(q);
    const all = h.box[q.accountId];
    if (!all) throw new Error("Unipile GET /emails → 401");
    const from = Number(q.cursor ?? 0);
    const items = all.filter((m) => !q.after || m.date > q.after).sort((a, b) => (a.date < b.date ? 1 : -1));
    return { items: items.slice(from, from + q.limit), cursor: from + q.limit < items.length ? String(from + q.limit) : null };
  },
}));

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { sentFromMailboxes, syncSentMail } from "./services/sentFromMailbox";
import { UnipileMailAdapter } from "./unipileMailAdapter";

const NOW = Date.UTC(2026, 11, 31, 12);
const HOUR = 3_600_000;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const mail = (id: string, hoursAgo: number, over: Record<string, unknown> = {}) => ({
  id, date: new Date(NOW - hoursAgo * HOUR).toISOString(), subject: "Re: Lunch", message_id: `<${id}@lsi.example>`,
  from_attendee: { identifier: "sam@lsi.example", display_name: "Sam" }, to_attendees: [{ identifier: "pat@pike.example" }], body: "secret words", body_plain: "secret words", ...over,
});
const kept = () => rows("unipile_emails_cache").map((r) => r.emailId).sort();

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  h.db = makeSqlFakeDb({ roles: { 2: "admin" }, wsId: () => 2 });
  h.asked = []; h.archived = new Set();
  h.box = { acc1: [mail("a", 3), mail("b", 30)] };
  rows("unipile_accounts").push({ id: 1, workspaceId: 2, userId: 1, unipileAccountId: "acc1", status: "OK" });
  rows("sending_accounts").push({ id: 11, workspaceId: 2, unipileAccountId: "acc1", fromEmail: "sam@lsi.example" }, { id: 12, workspaceId: 2, unipileAccountId: null, fromEmail: "imap@lsi.example" });
});

describe("the Sent folder of a connected mailbox", () => {
  it("is kept as to whom and when, without the subject or the text", async () => {
    expect(await syncSentMail(NOW)).toEqual({ mailboxes: 1, added: 2, failed: 0 });
    expect(h.asked[0]).toMatchObject({ accountId: "acc1", role: "sent", metaOnly: true, after: new Date(NOW - 60 * 24 * HOUR).toISOString() });
    const a = rows("unipile_emails_cache").find((r) => r.emailId === "a");
    expect(a).toMatchObject({ workspaceId: 2, unipileAccountId: "acc1", role: "sent", toJson: [{ identifier: "pat@pike.example" }] });
    expect(JSON.stringify(rows("unipile_emails_cache"))).not.toMatch(/secret words|Lunch/);
    expect((await sentFromMailboxes(h.db, 2, ["Pat@pike.example"], new Date(NOW - 24 * HOUR))).map((s) => s.to)).toEqual(["pat@pike.example"]);
  });
  it("is read from where it left off, a little earlier, and keeps nothing twice", async () => {
    await syncSentMail(NOW);
    h.box.acc1.push(mail("late", 5), mail("new", 1));
    expect((await syncSentMail(NOW)).added).toBe(2);
    expect(h.asked[1].after).toBe(new Date(NOW - 9 * HOUR).toISOString());
    expect(kept()).toEqual(["a", "b", "late", "new"]);
    expect((await syncSentMail(NOW)).added).toBe(0);
  });
  it("of a busy mailbox is read page by page, up to the newest thousand", async () => {
    h.box.acc1 = Array.from({ length: 1_050 }, (_, i) => mail(`m${i}`, 1 + i / 10));
    expect((await syncSentMail(NOW)).added).toBe(1_000);
    expect(h.asked).toHaveLength(10);
  });
  it("keeps only what is sent, whatever else the mail service hands over", async () => {
    h.box.acc1 = [mail("sent", 3), { ...mail("theirs", 2), role: "inbox" }];
    await syncSentMail(NOW);
    expect(kept()).toEqual(["sent"]);
  });
  it("a draft that was already here becomes the email it was sent as", async () => {
    rows("unipile_emails_cache").push({ id: 5, workspaceId: 2, unipileAccountId: "acc1", emailId: "a", role: "drafts", toJson: null, emailDate: new Date(NOW - 4 * HOUR) });
    await syncSentMail(NOW);
    expect(rows("unipile_emails_cache").filter((r) => r.emailId === "a")).toEqual([expect.objectContaining({ id: 5, role: "sent", toJson: [{ identifier: "pat@pike.example" }] })]);
  });
  it("one mailbox failing stops no other; a disconnected one and a closed workspace's are left alone", async () => {
    rows("unipile_accounts").unshift({ id: 2, workspaceId: 2, userId: 1, unipileAccountId: "gone", status: "OK" }, { id: 3, workspaceId: 2, userId: 1, unipileAccountId: "off", status: "CREDENTIALS" }, { id: 4, workspaceId: 7, userId: 1, unipileAccountId: "old", status: "OK" });
    rows("sending_accounts").unshift({ id: 13, workspaceId: 2, unipileAccountId: "gone" }, { id: 14, workspaceId: 2, unipileAccountId: "off" }, { id: 15, workspaceId: 7, unipileAccountId: "old" });
    h.archived = new Set([7]);
    expect(await syncSentMail(NOW)).toEqual({ mailboxes: 1, added: 2, failed: 1 });
    expect(h.asked.map((q) => q.accountId).sort()).toEqual(["acc1", "gone"]);
  });
  it("gives an email Velocity sent through it the Message-ID a reply quotes; an unreadable date is left out", async () => {
    rows("email_drafts").push({ id: 7, workspaceId: 2, trackingToken: "trk-7", messageId: null });
    rows("email_log").push({ id: 8, workspaceId: 2, messageId: "trk-7", rfcMessageId: null });
    h.box.acc1 = [mail("a", 3, { tracking_id: "trk-7" }), { ...mail("bad", 1), date: "zzz" }];
    expect((await syncSentMail(NOW)).added).toBe(1);
    expect([rows("email_drafts")[0].messageId, rows("email_log")[0].rfcMessageId]).toEqual(["<a@lsi.example>", "<a@lsi.example>"]);
  });
  it("an automatic reply answered nobody", async () => {
    h.box.acc1 = [mail("a", 3, { subject: "Automatic reply: Lunch" })];
    expect((await syncSentMail(NOW)).added).toBe(0);
  });
  it("never shows in the mailbox as an email without words", async () => {
    await syncSentMail(NOW);
    rows("unipile_emails_cache").push({ id: 90, workspaceId: 2, unipileAccountId: "acc1", emailId: "real", threadId: null, subject: "Your invoice", bodyPlain: "Hello", role: "sent", lastEvent: "mail_sent", emailDate: new Date(NOW - 40 * HOUR) },
      { id: 91, workspaceId: 2, unipileAccountId: "acc1", emailId: "older", threadId: null, subject: "Hi", bodyPlain: "Hello", role: "sent", lastEvent: null, emailDate: new Date(NOW - 41 * HOUR) });
    h.box.acc1 = [];
    const box = new UnipileMailAdapter({ id: 11, workspaceId: 2, unipileAccountId: "acc1" } as never);
    expect((await box.listThreads("sent", 5)).threads.map((t) => t.threadId)).toEqual(["real", "older"]);
    expect((await box.searchThreads("sam@lsi.example")).threads).toEqual([]);
  });
  it("runs on the clock, never twice at once", () => {
    expect(readFileSync(join(__dirname, "_core/index.ts"), "utf8")).toMatch(/guardOverlap\("SentMail"[\s\S]{0,400}setInterval\(runSentMail, 10 \* 60 \* 1000\)/);
  });
});
