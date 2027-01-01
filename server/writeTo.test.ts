/**
 * Writing to a person from their page (2027-01-01).
 *
 * An address there was a `mailto:` link: the computer's own mail program
 * opened, and Velocity never heard of the email. Run through the real router
 * against the SQL-evaluating fake; the mail adapter is mocked, so nothing is
 * sent, and the people are made up.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, sent: [] as any[] };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./emailAdapter", async (a) => ({
  ...(await a<typeof import("./emailAdapter")>()),
  createEmailAdapter: () => ({ sendEmail: async (input: unknown) => { h.sent.push(input); return { messageId: "m1" }; } }),
}));
vi.mock("./sendLimits", async (a) => ({ ...(await a<typeof import("./sendLimits")>()), assertSendAllowed: async () => {} }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { invalidateSendWindowCache } from "./services/sendWindow";
import { emailKey } from "@shared/mailCompose";
import { asksForBooking, bestMailboxFirst, fillFields, openFields } from "@shared/letterFields";

const WS = 2, OTHER = 5, ME = 1, COLLEAGUE = 9;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const api = () => appRouter.createCaller({
  user: { id: ME, openId: "u", email: "ada@lender.example", name: "Ada Hill", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS), host: "app.example" } }, res: { clearCookie: () => {} },
} as unknown as TrpcContext).mailbox;
const read = (f: string) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");
const mailbox = (id: number, fromEmail: string, over: Record<string, unknown> = {}) => rows("sending_accounts").push({ id, workspaceId: WS, name: fromEmail, fromEmail, provider: "smtp", unipileAccountId: null, enabled: true, isDefault: false, ...over });
const day = (iso: string) => new Date(`${iso}T15:00:00Z`);
const wrote = (id: number, over: Record<string, unknown> = {}) => rows("email_log").push({ id, workspaceId: WS, source: "campaign", toEmail: "pat@pine.example", fromEmail: "team@lender.example", sendingAccountId: 12, subject: "S", status: "sent", sentAt: day("2026-12-09"), ...over });
const saidNo = (email: string, over: Record<string, unknown> = {}) => rows("email_suppressions").push({ id: 1, workspaceId: WS, email, reason: "unsubscribe", prospectId: null, createdAt: day("2026-12-01"), ...over });

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { [WS]: "rep" }, wsId: () => WS });
  h.sent = [];
  invalidateSendWindowCache();
  rows("users").push({ id: ME, name: "Ada Hill", email: "ada@lender.example", emailSignature: null });
  rows("prospects").push({ id: 100, workspaceId: WS, firstName: "Pat", lastName: "Moss", title: "Director", company: "Pine & Co", email: "pat@pine.example", linkedinUrl: null, city: "Troy" });
  mailbox(11, "hello@lender.example", { isDefault: true });
  mailbox(12, "team@lender.example");
  mailbox(13, "ada@lender.example", { provider: "outlook_oauth", unipileAccountId: "U1" });
  mailbox(14, "bo@lender.example", { provider: "outlook_oauth", unipileAccountId: "U9" });
  rows("unipile_accounts").push({ id: 1, workspaceId: WS, userId: ME, unipileAccountId: "U1", provider: "OUTLOOK" }, { id: 2, workspaceId: WS, userId: COLLEAGUE, unipileAccountId: "U9", provider: "OUTLOOK" });
});

describe("before writing", () => {
  const from = async (email = "pat@pine.example") => (await api().beforeWriting({ email })).mailboxes.map((m) => [m.email, m.own]);

  it("the writer's own mailbox comes first, then the workspace's; a colleague's and one switched off are not offered", async () => {
    mailbox(15, "off@lender.example", { enabled: false });
    expect(await from()).toEqual([["ada@lender.example", true], ["hello@lender.example", false], ["team@lender.example", false]]);
  });

  it("the mailbox that wrote last comes first among its kind, never ahead of the writer's own", async () => {
    wrote(1, { sendingAccountId: 11, sentAt: day("2026-12-01") });
    wrote(2);
    expect(await from()).toEqual([["ada@lender.example", true], ["team@lender.example", false], ["hello@lender.example", false]]);
  });

  it("says when Velocity last wrote to them and from where; not a send that failed, or another workspace's", async () => {
    expect((await api().beforeWriting({ email: "pat@pine.example" })).last).toBeNull();
    wrote(1);
    wrote(2, { status: "failed", sentAt: day("2026-12-20") });
    wrote(3, { workspaceId: OTHER, sentAt: day("2026-12-21") });
    expect((await api().beforeWriting({ email: " Pat@Pine.example " })).last).toEqual({ at: day("2026-12-09"), from: "team@lender.example" });
  });

  it("says that their own email still waits for an answer: the newest one, and where to answer it", async () => {
    const wroteUs = (id: number, over: Record<string, unknown> = {}) => rows("email_replies").push({ id, workspaceId: WS, campaignId: 8, fromEmail: "pat@pine.example", subject: `Question ${id}`, replyClass: "follow_up_question", receivedAt: day("2026-12-10"), handledAt: null, ...over });
    const waiting = async () => (await api().beforeWriting({ email: "Pat@Pine.example" })).waiting;
    wroteUs(1, { handledAt: day("2026-12-11") });
    wroteUs(2, { replyClass: "out_of_office" });
    wroteUs(3, { campaignId: null });
    wroteUs(4, { workspaceId: OTHER });
    wroteUs(5, { fromEmail: "sam@pine.example" });
    expect(await waiting()).toBeNull();
    wroteUs(6);
    wroteUs(7, { receivedAt: day("2026-12-12") });
    wroteUs(8);
    expect(await waiting()).toEqual({ id: 7, subject: "Question 7", at: day("2026-12-12") });
    expect(read("client/src/pages/usip/Mailbox.tsx")).toContain("<Link href={`/v2/inbox?reply=${before.waiting.id}`} onClick={close}");
  });

  it("nobody in the way: nothing refused. An opt-out is said before the email is written", async () => {
    expect((await api().beforeWriting({ email: "pat@pine.example" })).refused).toBeNull();
    saidNo("pat@pine.example");
    expect((await api().beforeWriting({ email: "pat@pine.example" })).refused).toMatch(/^Velocity won't send to pat@pine\.example: the .+ \(unsubscribe\)\.$/);
  });

  it("so is an opt-out the same person gave under an older address", async () => {
    saidNo("old@pine.example", { prospectId: 100 });
    expect((await api().beforeWriting({ email: "pat@pine.example" })).refused).toContain("won't send");
  });

  it("and a workspace whose sending is paused", async () => {
    rows("workspace_settings").push({ id: 1, workspaceId: WS, outboundPausedAt: new Date() });
    expect((await api().beforeWriting({ email: "pat@pine.example" })).refused).toMatch(/paused/i);
  });
});

describe("sending", () => {
  const email = { accountId: 12, to: "pat@pine.example", subject: "Hello", bodyHtml: "<p>Hi</p>", bodyText: "Hi" };

  it("leaves from the workspace mailbox that was chosen, and is logged as written by hand", async () => {
    await api().sendNew(email);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatchObject({ fromEmail: "team@lender.example", to: "pat@pine.example", logMeta: { source: "mailbox", userId: ME } });
  });

  it("is refused for somebody who opted out under another address; an answer to them still goes", async () => {
    saidNo("old@pine.example", { prospectId: 100 });
    await expect(api().sendNew(email)).rejects.toThrow(/^Not sent: pat@pine\.example/);
    expect(h.sent).toEqual([]);
    await api().sendReply({ ...email, inReplyTo: "<m0@pine.example>", threadId: "t1" } as any);
    expect(h.sent).toHaveLength(1);
  });

  it("neither goes to an address that opted out itself", async () => {
    saidNo("pat@pine.example");
    await expect(api().sendNew(email)).rejects.toThrow(/^Not sent/);
    await expect(api().sendReply({ ...email, inReplyTo: "<m0@pine.example>", threadId: "t1" } as any)).rejects.toThrow(/^Not sent/);
  });
});

describe("a template's fields", () => {
  const fields = (email = "pat@pine.example", booking = false) => api().letterFields({ email, booking });

  it("are the person's and the writer's; what isn't known is left out", async () => {
    const f = await fields("PAT@pine.example");
    expect(f).toMatchObject({ firstName: "Pat", lastName: "Moss", fullName: "Pat Moss", title: "Director", company: "Pine & Co", city: "Troy", senderName: "Ada Hill", senderFirstName: "Ada", senderEmail: "ada@lender.example" });
    expect(Object.keys(f)).not.toContain("phone");
    expect(Object.keys(f)).not.toContain("bookingLink");
    expect(Object.values(f)).not.toContain("");
  });

  it("come from a contact or a lead when People doesn't know the address, and never from another workspace", async () => {
    rows("leads").push({ id: 7, workspaceId: WS, firstName: "Lee", lastName: "Ash", email: "lee@ash.example", company: "Ash Trust", phone: "555-0100" });
    rows("prospects").push({ id: 200, workspaceId: OTHER, firstName: "Not", lastName: "Ours", email: "no@ours.example" });
    expect(await fields("lee@ash.example")).toMatchObject({ firstName: "Lee", company: "Ash Trust", phone: "555-0100" });
    expect(Object.keys(await fields("no@ours.example"))).not.toContain("firstName");
  });

  it("no booking link is made unless the template asks for one", async () => {
    await fields();
    expect(rows("booking_links") ?? []).toEqual([]);
    expect([asksForBooking("See {{bookingLink}}"), asksForBooking("Pick a time: {{ booking_link }}"), asksForBooking("Hi {{firstName}}", "x")]).toEqual([true, true, false]);
  });

  it("are filled in however they are written; the unknown keep their braces, a fallback stands in, the signature goes", () => {
    const f = { firstName: "Pat", company: "Pine & Co" };
    expect(fillFields("Hi {{firstName}} at {{ company }}, hiring a {{openRole}}?", f)).toBe("Hi Pat at Pine & Co, hiring a {{openRole}}?");
    expect(fillFields("Hi {{first_name}}", f)).toBe("Hi Pat");
    expect(fillFields("Hi {{title|there}}", f)).toBe("Hi there");
    expect(fillFields("Bye\n\n{{signature}}", f)).toBe("Bye");
    expect(fillFields("<p>At {{company}}</p>", f)).toBe("<p>At Pine &amp; Co</p>");
  });

  it("still open are listed once each, as they are written", () => {
    expect(openFields("{{a}} and {{b}}", "{{a}} {{ c }}")).toEqual(["{{a}}", "{{b}}", "{{ c }}"]);
    expect(openFields("No { braces } here", "")).toEqual([]);
  });
});

describe("the mailbox that comes first", () => {
  const m = (id: number, own: boolean) => ({ id, email: `${id}@x.example`, own });
  it("own, then the one that wrote last, then as they were", () => {
    const all = [m(1, false), m(2, false), m(3, true), m(4, true)];
    expect(bestMailboxFirst(all, 4).map((x) => x.id)).toEqual([4, 3, 1, 2]);
    expect(bestMailboxFirst(all, 2).map((x) => x.id)).toEqual([3, 4, 2, 1]);
    expect(bestMailboxFirst(all, null).map((x) => x.id)).toEqual([3, 4, 1, 2]);
  });
});

describe("the unfinished email", () => {
  it("is kept for the person, whichever mailbox it leaves from", () => {
    const to = (email: string, accountId: number) => emailKey({ mode: "new", accountId, person: { email } });
    expect(to("Pat@Pine.example", 11)).toBe(to("pat@pine.example ", 12));
    expect(to("pat@pine.example", 11)).not.toBe(to("lee@ash.example", 11));
    expect(to("pat@pine.example", 11)).not.toBe(emailKey({ mode: "new", accountId: 11 }));
  });
});

describe("in the pages", () => {
  const files = execSync("git ls-files --cached --others --exclude-standard client/src", { encoding: "utf8" }).split("\n").filter((f) => /\.tsx$/.test(f));

  it("no address opens the computer's mail program any more, except where Velocity can't write", () => {
    expect(files.length).toBeGreaterThan(200);
    expect(files.filter((f) => read(f).includes("mailto:")).map((f) => f.split("/").pop()).sort()).toEqual(["WriteEmail.tsx", "WriteEmailBox.tsx"]);
  });

  it("the box is in the app once, and asks the server again each time it opens", () => {
    expect(read("client/src/App.tsx").match(/<WriteEmailHost \/>/g)).toHaveLength(1);
    expect(read("client/src/components/usip/WriteEmailBox.tsx")).toContain("trpc.mailbox.beforeWriting.useQuery({ email: person.email }, { staleTime: 0");
  });

  it("Send asks when a field is still open, and is off while a send would be refused", () => {
    const box = read("client/src/pages/usip/Mailbox.tsx");
    expect(box).toContain("if (open.length === 0) { send(); return; }");
    expect(box).toMatch(/title: `Send it with \$\{openWords\} in it\?`[\s\S]{0,220}destructive: false,\n    \}, send\);/);
    expect(box).toContain("disabled={isLoading || aiLoading || filling || accountOff || !!refused}");
    expect(box).toContain("accountId: fromId, to,");
  });

  it("what the person wrote comes back whole after a template; a second template doesn't pass for their words", () => {
    const box = read("client/src/pages/usip/Mailbox.tsx");
    const apply = box.slice(box.indexOf("async function applyTemplate"), box.indexOf("async function fillOpen"));
    expect(apply).toContain('ownWriting(written.body, fromTemplate.current.body, "")');
    expect(apply).toContain('if (ownBody || ownSubject) setMine({ ...written, by: "template" });');
    expect(box).toContain("setBody(mine.body); if (mine.subject !== undefined) setSubject(mine.subject); setMine(null);");
  });
});
