/**
 * Searching the Mailbox looks through every email (2026-12-31). Words were
 * looked for in the newest 30 only, and further back just when none of those
 * had them, so older emails went missing from the results. Runs the real
 * adapter on a fake mail service. The people are made up.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "e".repeat(64);
  return { db: null as any, box: [] as any[], asked: [] as any[], refuse: (_q: any) => false };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db }));
vi.mock("./lib/unipile", async (a) => ({
  ...(await a<typeof import("./lib/unipile")>()),
  listFolders: async () => ({ items: [] }),
  listEmails: async (q: any) => {
    h.asked.push(q);
    if (h.refuse(q)) throw new Error("Unipile GET /emails → 400: invalid_request");
    if (q.search && q.any_email) throw new Error("Unipile GET /emails → 400: invalid_request");
    const has = (v: unknown, w: string) => String(v ?? "").toLowerCase().includes(w.toLowerCase());
    return { items: h.box.filter((m) => (!q.role || m.role === q.role) && (!q.threadId || m.thread_id === q.threadId) && (!q.search || has(m.subject, q.search) || has(m.text, q.search)) && (!q.any_email || q.any_email.split(",").some((a: string) => a === m.from_attendee.identifier || m.to_attendees.some((t: any) => t.identifier === a))))
      .sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, q.limit) };
  },
  getEmail: async (id: string) => h.box.find((m) => m.id === id) ?? null,
}));
vi.mock("imapflow", () => ({
  ImapFlow: class {
    async connect() {}
    async logout() {}
    async getMailboxLock() { return { release() {} }; }
    async search() { return [3, 5, 8, 9]; }
    // Servers answer in their own order, not the one asked for.
    async *fetch(range: string) { for (const uid of range.split(",").map(Number).sort((a, b) => a - b)) yield { uid, flags: new Set<string>(), envelope: { subject: `m${uid}`, date: new Date(2026, 0, uid), from: [{ address: "pat@pike.example" }] } }; }
  },
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { encryptSecret } from "./_core/crypto";
import { ImapSmtpAdapter } from "./emailAdapter";
import { UnipileMailAdapter } from "./unipileMailAdapter";

const rows = (t: string) => h.db.rowsOf(t) as any[];
const mail = (id: string, daysAgo: number, subject: string, over: Record<string, unknown> = {}) => ({
  id, thread_id: `t-${id}`, message_id: `<${id}@x.example>`, role: "inbox", subject, text: "", date: new Date(Date.UTC(2026, 11, 31) - daysAgo * 864e5).toISOString(),
  from_attendee: { identifier: "pat@pike.example", display_name: "Pat Pike" }, to_attendees: [], read_date: null, ...over,
});
const box = () => new UnipileMailAdapter({ id: 11, workspaceId: 2, unipileAccountId: "acc1", fromEmail: "Sam@lsi.example" } as never);
const search = async (q: string, folder = "INBOX", n = 30) => (await box().searchThreads(q, folder, n)).threads.map((t) => t.threadId);

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { 2: "admin" }, wsId: () => 2 });
  h.asked = []; h.refuse = () => false;
  h.box = Array.from({ length: 40 }, (_, i) => mail(`n${i}`, i / 10, `News ${i}`));
});

describe("a word", () => {
  it("is found in an old email although a new one has it too", async () => {
    h.box.push(mail("new", 0, "Invoice 12"), mail("old", 200, "Invoice 1"), mail("text", 90, "For you", { text: "the invoice is attached" }));
    expect(await search("invoice")).toEqual(["t-new", "t-text", "t-old"]);
  });
  it("is found in what you sent and in your other folders; deleted mail, junk and drafts only from their own", async () => {
    h.box.push(mail("sent", 3, "Invoice", { role: "sent" }), mail("filed", 4, "Invoice", { role: "unknown" }), mail("gone", 5, "Invoice", { role: "trash" }), mail("junk", 6, "Invoice", { role: "spam" }), mail("draft", 7, "Invoice", { role: "drafts" }));
    expect(await search("invoice")).toEqual(["t-sent", "t-filed"]);
    expect(await search("invoice", "trash")).toEqual(["t-sent", "t-filed", "t-gone"]);
  });
  it("lists a conversation once, named after its newest email", async () => {
    h.box.push(mail("a", 5, "Invoice", { thread_id: "t" }), mail("b", 2, "Re: Invoice", { thread_id: "t", role: "sent" }), mail("c", 9, "Invoice 9", { role: "sent" }));
    expect((await box().searchThreads("invoice", "INBOX")).threads.map((t) => [t.threadId, t.subject, t.messageCount])).toEqual([["t", "Re: Invoice", 2], ["t-c", "Invoice 9", 1]]);
  });
  it("may be the sender's name", async () => {
    h.box.push(mail("kim", 3, "Hello", { from_attendee: { identifier: "kim@oak.example", display_name: "Kim Oak" } }));
    expect(await search("kim o")).toEqual(["t-kim"]);
  });
  it("still finds what the folder has when the whole mailbox can't be searched at once", async () => {
    h.refuse = (q) => q.search && !q.role;
    h.box.push(mail("old", 200, "Invoice 1"));
    expect(await search("invoice")).toEqual(["t-old"]);
  });
});

describe("someone's name", () => {
  const KIM = { from_attendee: { identifier: "kim@oak.example", display_name: "Kim Oak" } };
  const kept = (id: number, over: Record<string, unknown>) => ({ id, workspaceId: 2, unipileAccountId: "acc1", emailId: `k${id}`, subject: "Hello", fromName: "Kim Oak", fromEmail: "kim@oak.example", lastEvent: "mail_received", role: "inbox", emailDate: new Date(Date.UTC(2026, 5, id)), ...over });
  beforeEach(() => { h.box.push(...Array.from({ length: 80 }, (_, i) => mail(`more${i}`, 5 + i / 10, "News"))); });
  it("finds what they sent long ago and what you sent them, by the address the kept copies have for it", async () => {
    h.box.push(mail("kim", 300, "Hello", KIM), mail("tokim", 299, "Plans", { role: "sent", to_attendees: [{ identifier: "kim@oak.example" }] }), mail("kimgone", 298, "Old", { ...KIM, role: "trash" }));
    expect(await search("kim oak")).toEqual([]);
    rows("unipile_emails_cache").push(kept(1, {}), kept(2, { fromEmail: "Kim@Oak.example" }), kept(3, { fromEmail: "kim.oak@elm.example" }), kept(4, { fromEmail: "sam@lsi.example" }));
    expect(await search("kim oak")).toEqual(["t-tokim", "t-kim"]);
    expect(h.asked.at(-1).any_email).toBe("kim.oak@elm.example,kim@oak.example"); // each once, last heard from first, never your own
  });
  it("of two letters asks for nobody, and another mailbox's people are not looked at", async () => {
    rows("unipile_emails_cache").push(kept(1, {}), kept(2, { workspaceId: 4, fromEmail: "other@oak.example" }));
    h.asked = []; await search("ki");
    expect(h.asked.some((q) => q.any_email)).toBe(false);
    await search("kim");
    expect(h.asked.at(-1).any_email).toBe("kim@oak.example");
  });
});

describe("too many matches", () => {
  it("says there are older ones; when these are all, it doesn't", async () => {
    h.box.push(...Array.from({ length: 12 }, (_, i) => mail(`inv${i}`, 200 + i, "Invoice")));
    const all = await box().searchThreads("invoice", "INBOX", 30), some = await box().searchThreads("invoice", "INBOX", 10);
    expect([all.threads.length, all.more, some.threads.length, some.more]).toEqual([12, false, 10, true]);
  });
  it("also when they are one long conversation, or come partly from the word and partly from the name", async () => {
    h.box.push(...Array.from({ length: 12 }, (_, i) => mail(`long${i}`, 200 + i, "Budget", { thread_id: "long" })));
    const long = await box().searchThreads("budget", "INBOX", 10);
    expect([long.threads.length, long.more]).toEqual([1, true]);
    h.box.push(...Array.from({ length: 6 }, (_, i) => mail(`w${i}`, 200 + i, "The oak table")), ...Array.from({ length: 6 }, (_, i) => mail(`o${i}`, 210 + i, "Hello", { from_attendee: { identifier: "kim@elm.example", display_name: "Kim Oak" } })));
    rows("unipile_emails_cache").push({ id: 1, workspaceId: 2, unipileAccountId: "acc1", emailId: "k1", fromName: "Kim Oak", fromEmail: "kim@elm.example", lastEvent: null, role: "inbox", emailDate: new Date() });
    const both = await box().searchThreads("oak", "INBOX", 10);
    expect([both.threads.length, both.more]).toEqual([10, true]);
  });
});

describe("a mailbox read over IMAP", () => {
  it("lists its matches newest first too, and says when there are older ones", async () => {
    const imap = new ImapSmtpAdapter({ id: 7, imapHost: "imap.example", imapUsername: "u", imapPassword: encryptSecret("p") } as never);
    const r = await imap.searchThreads("invoice", "INBOX", 3);
    expect([r.threads.map((t) => t.threadId), r.more]).toEqual([["9", "8", "5"], true]);
    expect((await imap.searchThreads("invoice", "INBOX", 4)).more).toBe(false);
  });
});

describe("an address", () => {
  it("is asked for as one, never as a word", async () => {
    h.box.push(mail("kim", 300, "Hello", { from_attendee: { identifier: "kim@oak.example", display_name: "Kim Oak" } }));
    expect(await search(" kim@oak.example ")).toEqual(["t-kim"]);
    expect(h.asked.every((q) => q.any_email === "kim@oak.example" && !q.search)).toBe(true);
    await search("@oak.example"); // part of one is a word
    expect(h.asked.at(-2)).toMatchObject({ search: "@oak.example" });
  });
});

describe("when the mail service has nothing", () => {
  const kept = (over: Record<string, unknown>) => ({ workspaceId: 2, unipileAccountId: "acc1", threadId: null, subject: "Hello", bodyPlain: "Hi", fromName: "Lee_Ash", fromEmail: "lee@ash.example", lastEvent: "mail_received", role: "inbox", emailDate: new Date(Date.UTC(2026, 5, 1)), ...over });
  it("the kept copies are searched, without deleted mail and with the word as typed", async () => {
    rows("unipile_emails_cache").push(kept({ id: 1, emailId: "k1" }), kept({ id: 2, emailId: "k2", role: "trash" }), kept({ id: 3, emailId: "k3", fromName: "LeeXAsh" }));
    expect(await search("lee_ash")).toEqual(["k1"]);
  });
  it("only this mailbox's in this workspace are looked at", async () => {
    rows("unipile_emails_cache").push(kept({ id: 1, emailId: "k1" }), kept({ id: 2, emailId: "k2", workspaceId: 4 }), kept({ id: 3, emailId: "k3", unipileAccountId: "acc2" }));
    expect(await search("hello")).toEqual(["k1"]);
    h.box = [];
    expect((await box().listThreads("INBOX", undefined, 30)).threads.map((t) => t.threadId)).toEqual(["k1"]);
    expect(await box().getThread("k2", "INBOX")).toEqual([]);
  });
  it("and one of them opens as its whole conversation", async () => {
    h.box.push(mail("k1", 100, "Hello", { thread_id: "tk" }), mail("mine", 99, "Re: Hello", { thread_id: "tk", role: "sent" }));
    h.refuse = (q) => q.threadId === "k1";
    expect((await box().getThread("k1", "INBOX")).map((m) => m.messageId)).toEqual(["k1", "mine"]);
  });
  it("a search that failed says so instead of finding nothing", async () => {
    h.refuse = () => true;
    await expect(search("invoice")).rejects.toThrow("400");
  });
});

describe("a result from another folder", () => {
  it("opens, with your answers beside it", async () => {
    h.box.push(mail("ask", 9, "Hello", { thread_id: "f", role: "unknown" }), mail("mine", 8, "Re: Hello", { thread_id: "f", role: "sent" }), mail("gone", 7, "Hello", { thread_id: "f", role: "trash" }), mail("only", 6, "Note", { thread_id: "s", role: "sent" }));
    expect((await box().getThread("f", "INBOX")).map((m) => [m.messageId, !!m.elsewhere])).toEqual([["ask", false], ["mine", true]]);
    expect((await box().getThread("s", "INBOX")).map((m) => [m.messageId, !!m.elsewhere])).toEqual([["only", false]]);
  });
});
