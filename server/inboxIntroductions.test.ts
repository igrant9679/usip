/**
 * Step 3 (MissionForge review E1, E2, I1-I3): mail from known people and
 * companies is logged where it belongs, "Waiting on you" lists what needs an
 * answer, and introductions are spotted, confirmed and answered. Nothing in
 * any of it sends an email by itself.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "c".repeat(64);
  return { db: null as any, wsId: 2, llm: [] as any[], replies: [] as unknown[] };
});

vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
// Who is told is _core/activeMembers' rule, tested on its own; here the mailbox owner is active.
vi.mock("./_core/activeMembers", async (a) => ({
  ...(await a<typeof import("./_core/activeMembers")>()),
  activeOwnerOrNull: async (_ws: number, u: number | null | undefined) => u ?? null,
  workspaceNotifyUserId: async () => 1,
}));
vi.mock("./campaignCounters", async (a) => ({ ...(await a<typeof import("./campaignCounters")>()), bumpCampaignCounter: async () => {} }));
vi.mock("./routers/are/execution", async (a) => ({ ...(await a<typeof import("./routers/are/execution")>()), processSignal: async () => {} }));
vi.mock("./services/meetingScheduler", async (a) => ({
  ...(await a<typeof import("./services/meetingScheduler")>()),
  openSlotsForOwner: async () => ({ slots: ["2027-01-05T15:00:00.000Z", "2027-01-06T19:30:00.000Z"], durationMin: 30, timezone: "America/New_York" }),
}));
vi.mock("./_core/llm", async (a) => {
  const actual = await a<typeof import("./_core/llm")>();
  return {
    ...actual,
    invokeLLM: async (params: any) => {
      h.llm.push(params);
      const next = h.replies.shift();
      return { choices: [{ message: { content: typeof next === "string" ? next : JSON.stringify(next ?? {}) } }] };
    },
  };
});

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { processInboundReply } from "./inboundReplyPoller";
import { detectIntroduction, slotLabel } from "./services/introductions";
import { waitingOnYou } from "./services/waitingOnYou";

const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];
const ME = 1;
const TEAMMATE = 7;
function caller(ws: number, user = ME) {
  h.wsId = ws;
  return appRouter.createCaller({
    user: { id: user, openId: `u${user}`, email: `u${user}@lsi.example`, name: "Sam Rep", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
    req: { protocol: "https", headers: { "x-workspace-id": String(ws) } },
    res: { clearCookie: () => {} },
  } as unknown as TrpcContext);
}
async function refusal(p: Promise<unknown>) {
  try { await p; } catch (e) { return e as { code: string; message: string }; }
  throw new Error("expected a refusal");
}
const mail = (over: Partial<Parameters<typeof processInboundReply>[0]> = {}) => processInboundReply({
  workspaceId: 2, sendingAccountId: 11, userId: ME, fromEmail: "pat@pike.example", fromName: "Pat Pike",
  subject: "Question", bodyText: "Can we talk next week?", bodyHtml: "", messageId: `<m${Math.random()}@pike>`,
  inReplyTo: "", references: "", receivedAt: new Date(), ...over,
});

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { 2: "admin", 4: "rep" }, wsId: () => h.wsId });
  h.llm = [];
  h.replies = [];
  const db = h.db;
  rows("workspaces").push({ id: 2, name: "LSI Media" }, { id: 4, name: "CommunityForce" });
  rows("users").push({ id: ME, name: "Sam Rep", email: "sam@lsi.example" }, { id: TEAMMATE, name: "Tea Mate", email: "tea@lsi.example" });
  rows("sending_accounts").push(
    { id: 11, workspaceId: 2, name: "Sam", fromEmail: "sam@lsi.example", enabled: true },
    { id: 12, workspaceId: 4, name: "Theirs", fromEmail: "x@cf.example", enabled: true },
  );
  rows("accounts").push(
    { id: 30, workspaceId: 2, name: "Pike Co", domain: "pike.example", normalizedDomain: "pike.example" },
    { id: 31, workspaceId: 4, name: "Pike elsewhere", domain: "pike.example", normalizedDomain: "pike.example" },
  );
  rows("contacts").push(
    { id: 40, workspaceId: 2, firstName: "Pat", lastName: "Pike", email: "pat@pike.example", title: "COO", accountId: 30 },
    { id: 41, workspaceId: 4, firstName: "Pat", lastName: "Elsewhere", email: "pat@pike.example", accountId: 31 },
  );
  rows("opportunities").push(
    { id: 60, workspaceId: 2, accountId: 30, name: "Pike site", stage: "proposal" },
    { id: 61, workspaceId: 2, accountId: 30, name: "Old Pike", stage: "won" },
    { id: 62, workspaceId: 4, accountId: 31, name: "Theirs", stage: "proposal" },
  );
  rows("opportunity_contact_roles").push({ id: 1, workspaceId: 2, opportunityId: 60, contactId: 40 });
  rows("crm_pipeline_stages").push(
    { id: 1, workspaceId: 2, key: "proposal", isWon: false, isLost: false },
    { id: 2, workspaceId: 2, key: "won", isWon: true, isLost: false },
  );
});

describe("E1: mail from known people and companies", () => {
  it("someone new at a known company is logged on the company and its open deals, as an email, not a reply", async () => {
    await mail({ fromEmail: "new.person@pike.example", fromName: "New Person", subject: "Hello" });
    const reply = rows("email_replies").at(-1);
    expect(reply).toMatchObject({ workspaceId: 2, accountId: 30, contactId: undefined, draftId: null, campaignId: null });
    const acts = rows("activities").filter((a) => a.workspaceId === 2);
    expect(acts.map((a) => [a.relatedType, a.relatedId])).toEqual([["account", 30], ["opportunity", 60]]);
    expect(acts[0].subject).toBe("Email received: Hello (from New Person)");
    expect(rows("activities").some((a) => a.workspaceId === 4)).toBe(false);
  });
  it("only this workspace's companies match", async () => {
    rows("accounts").push({ id: 33, workspaceId: 4, name: "Only theirs", domain: "only4.example", normalizedDomain: "only4.example" });
    await mail({ fromEmail: "someone@only4.example" });
    expect(rows("email_replies").at(-1).accountId).toBeUndefined();
    expect(rows("activities")).toHaveLength(0);
  });
  it("free mail never matches a company", async () => {
    rows("accounts").push({ id: 32, workspaceId: 2, name: "Gmail?", domain: "gmail.com", normalizedDomain: "gmail.com" });
    await mail({ fromEmail: "someone@gmail.com" });
    expect(rows("email_replies").at(-1).accountId).toBeUndefined();
    expect(rows("activities")).toHaveLength(0);
  });
  it("a known person's email that answers nothing we sent says Email received; a reply to our send says reply", async () => {
    await mail({ subject: "New thread" });
    expect(rows("activities").map((a) => a.subject)).toContain("Email received: New thread");
    rows("email_drafts").push({ id: 90, workspaceId: 2, toEmail: "pat@pike.example", status: "sent", sentAt: new Date(Date.now() - 3600_000), messageId: "<ours-1@lsi>", subject: "Hi", body: "b" });
    await mail({ subject: "Re: Hi", inReplyTo: "<ours-1@lsi>" });
    expect(rows("activities").map((a) => a.subject)).toContain("Email reply received: Re: Hi");
  });
});

describe("I2: spotting an introduction", () => {
  const own = ["sam@lsi.example"];
  const from = { name: "Ivy Introducer", email: "ivy@partner.example" };
  it("needs the words and another outside person on the email", () => {
    const base = { subject: "Intro: Sam <> Dana", bodyText: "", from, to: [{ name: "Sam", email: "sam@lsi.example" }], cc: [{ name: "Dana Doe", email: "Dana@Acme.example" }], ownEmails: own };
    expect(detectIntroduction(base)).toEqual([{ name: "Dana Doe", email: "dana@acme.example" }]);
    expect(detectIntroduction({ ...base, subject: "Lunch", bodyText: "I'd like to introduce you to Dana." })).toHaveLength(1);
    expect(detectIntroduction({ ...base, subject: "Lunch", bodyText: "See you Friday." })).toBeNull();
    expect(detectIntroduction({ ...base, cc: [] })).toBeNull();
    // Our own people and robots are never "introduced".
    expect(detectIntroduction({ ...base, cc: [{ name: "Tea", email: "tea@lsi.example" }, { name: "", email: "noreply@acme.example" }] })).toBeNull();
    const many = Array.from({ length: 6 }, (_, i) => ({ name: `P${i}`, email: `p${i}@acme.example` }));
    expect(detectIntroduction({ ...base, cc: many })).toHaveLength(3);
  });

  it("the inbox records it as suggested, once in 45 days, and tells the mailbox owner", async () => {
    const intro = { fromEmail: "ivy@partner.example", fromName: "Ivy Introducer", subject: "Introduction: Sam meet Dana",
      bodyText: "I'd like to introduce you to Dana.", to: [{ name: "Sam", email: "sam@lsi.example" }], cc: [{ name: "Dana Doe", email: "dana@acme.example" }] };
    await mail(intro);
    await mail({ ...intro, subject: "Re: Introduction: Sam meet Dana" });
    const recorded = rows("introductions");
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ workspaceId: 2, status: "suggested", source: "inbox", introducerEmail: "ivy@partner.example", introducedEmail: "dana@acme.example" });
    expect(recorded[0].emailReplyId).toBeTruthy();
    expect(rows("notifications").some((n) => n.title.startsWith("Introduction from Ivy Introducer: Dana Doe") && n.userId === ME)).toBe(true);
  });
});

describe("E2: waiting on you", () => {
  const at = (h: number) => new Date(Date.now() - h * 3600_000);
  function inbox() {
    rows("email_replies").push(
      { id: 1, workspaceId: 2, sendingAccountId: 11, userId: ME, fromEmail: "pat@pike.example", fromName: "Pat", subject: "Older", bodyText: "old", contactId: 40, accountId: 30, receivedAt: at(30), messageId: "<a>" },
      { id: 2, workspaceId: 2, sendingAccountId: 11, userId: ME, fromEmail: "pat@pike.example", fromName: "Pat", subject: "Newest", bodyText: "Can you send the plan?", contactId: 40, accountId: 30, receivedAt: at(2), messageId: "<b>" },
      { id: 3, workspaceId: 2, sendingAccountId: 11, userId: ME, fromEmail: "stranger@nowhere.example", fromName: "S", subject: "Pitch", bodyText: "", receivedAt: at(1) },
      { id: 4, workspaceId: 2, sendingAccountId: 11, userId: ME, fromEmail: "ooo@pike.example", subject: "Away", accountId: 30, replyClass: "out_of_office", receivedAt: at(1) },
      { id: 5, workspaceId: 2, sendingAccountId: 11, userId: ME, fromEmail: "noreply@pike.example", subject: "Receipt", accountId: 30, receivedAt: at(1) },
      { id: 6, workspaceId: 2, sendingAccountId: 11, userId: TEAMMATE, fromEmail: "lee@pike.example", subject: "For Tea", accountId: 30, receivedAt: at(3) },
      { id: 7, workspaceId: 2, sendingAccountId: 11, userId: ME, fromEmail: "done@pike.example", subject: "Handled", accountId: 30, receivedAt: at(3), handledAt: new Date() },
      { id: 8, workspaceId: 2, sendingAccountId: 11, userId: ME, fromEmail: "answered@pike.example", subject: "Answered", accountId: 30, receivedAt: at(5) },
      { id: 9, workspaceId: 2, sendingAccountId: 11, userId: ME, fromEmail: "ancient@pike.example", subject: "Old", accountId: 30, receivedAt: at(24 * 20) },
      { id: 10, workspaceId: 4, sendingAccountId: 12, userId: ME, fromEmail: "pat@pike.example", subject: "Other ws", contactId: 41, accountId: 31, receivedAt: at(1) },
    );
    rows("email_log").push({ id: 1, workspaceId: 2, source: "mailbox", toEmail: "answered@pike.example", status: "sent", sentAt: at(4) });
  }
  it("lists known people whose last word is theirs, newest email per person, mine by default", async () => {
    inbox();
    const mine = await waitingOnYou(h.db, 2, { userId: ME });
    expect(mine.map((r) => r.id)).toEqual([2]);
    expect(mine[0]).toMatchObject({ contactName: "Pat Pike", accountName: "Pike Co", deal: { id: 60, stage: "proposal" }, preview: "Can you send the plan?" });
    const everyone = await waitingOnYou(h.db, 2, {});
    expect(everyone.map((r) => r.id).sort()).toEqual([2, 6]);
    expect((await caller(2).conversations.waitingOnYou()).map((r: any) => r.id)).toEqual([2]);
    expect((await caller(4).conversations.waitingOnYou({ all: true })).map((r: any) => r.id)).toEqual([10]);
  });
  it("reads no email's text or HTML but the few it is about to list", async () => {
    inbox();
    const reads: string[][] = [];
    const db = new Proxy(h.db, {
      get(t: any, k: string) {
        if (k === "select") return (f?: Record<string, any>) => { reads.push(f ? Object.values(f).map((c) => String(c?.name)) : ["*"]); return t.select(f); };
        return typeof t[k] === "function" ? t[k].bind(t) : t[k];
      },
    });
    const listed = await waitingOnYou(db as any, 2, { userId: ME });
    expect(listed.map((r) => [r.id, r.preview])).toEqual([[2, "Can you send the plan?"]]);
    expect(reads[0]).toContain("fromEmail");
    // The read of everything has neither; one more read, by id, has both (a mass
    // mailing shows in its HTML: server/whoReallyWrote.test.ts).
    expect(reads[0].filter((c) => c.startsWith("body"))).toEqual([]);
    expect(reads.filter((r) => r.some((c) => c.startsWith("body")))).toEqual([["id", "bodyText", "bodyHtml"]]);
    expect(reads.flat()).not.toContain("*");
  });
  it("a reply we send clears it", async () => {
    inbox();
    rows("email_drafts").push({ id: 91, workspaceId: 2, toEmail: "pat@pike.example", status: "sent", sentAt: at(1), subject: "s", body: "b" });
    expect(await waitingOnYou(h.db, 2, { userId: ME })).toEqual([]);
  });
  it("Draft reply writes from the email, the deal and open times, and saves or sends nothing", async () => {
    inbox();
    h.replies.push("Hi Pat,\n\nHere is the plan.\n\nSam");
    const d = await caller(2).conversations.draftWaitingReply({ id: 2 });
    expect(d).toMatchObject({ to: "pat@pike.example", subject: "Re: Newest", accountId: 11, inReplyTo: "<b>", threadId: "<b>" });
    expect(d.times).toEqual([slotLabel("2027-01-05T15:00:00.000Z", "America/New_York"), slotLabel("2027-01-06T19:30:00.000Z", "America/New_York")]);
    const prompt = h.llm[0].messages[1].content;
    expect(prompt).toContain("Can you send the plan?");
    expect(prompt).toContain('stage="proposal"');
    expect(prompt).toContain("<open_times>");
    expect(h.llm[0].sendersBrand).toBe(true);
    expect(rows("email_drafts")).toHaveLength(0);
    expect(rows("email_log")).toHaveLength(1);
    expect((await refusal(caller(4).conversations.draftWaitingReply({ id: 2 }))).code).toBe("NOT_FOUND");
  });
});

describe("I1 and I3: the introductions record", () => {
  it("confirm adds the person as a contact at their company; a known person isn't added twice", async () => {
    rows("introductions").push(
      { id: 1, workspaceId: 2, introducerName: "Ivy", introducerEmail: "ivy@partner.example", introducedName: "Dana Doe", introducedEmail: "dana@pike.example", accountId: 30, status: "suggested", introducedAt: new Date() },
      { id: 2, workspaceId: 2, introducerName: "Ivy", introducerEmail: "ivy@partner.example", introducedName: "Pat", introducedEmail: "pat@pike.example", status: "suggested", introducedAt: new Date() },
      { id: 3, workspaceId: 4, introducerName: "X", introducedEmail: "x@y.example", status: "suggested", introducedAt: new Date() },
    );
    const before = rows("contacts").length;
    const { contactId } = await caller(2).introductions.confirm({ id: 1, introducedTitle: "CTO" });
    const dana = rows("contacts").find((c) => c.id === contactId);
    expect(dana).toMatchObject({ workspaceId: 2, firstName: "Dana", lastName: "Doe", email: "dana@pike.example", title: "CTO", accountId: 30, ownerUserId: ME });
    expect(rows("introductions").find((i) => i.id === 1)).toMatchObject({ status: "open", introducedContactId: contactId });
    expect((await caller(2).introductions.confirm({ id: 2 })).contactId).toBe(40);
    expect(rows("contacts")).toHaveLength(before + 1);
    expect((await refusal(caller(2).introductions.confirm({ id: 3 }))).code).toBe("NOT_FOUND");
    expect((await refusal(caller(2).introductions.dismiss({ id: 3 }))).code).toBe("NOT_FOUND");
    expect((await caller(2).introductions.list()).map((i: any) => i.id).sort()).toEqual([1, 2]);
  });

  it("a pasted introduction is read, checked by a person and recorded open", async () => {
    h.replies.push({ introducer: { name: "Ivy", email: "IVY@partner.example" }, introduced: [{ name: "Dana", email: "not-an-email", title: null, company: "Acme" }, { name: null, email: "sam@lsi.example", title: null, company: null }], subject: "Intro", summary: "Both in fintech." });
    const r = await caller(2).introductions.readPasted({ text: "From: Ivy <ivy@partner.example>\nTo: Sam\nCc: Dana\n\nMeet Dana." });
    expect(r.introducer.email).toBe("ivy@partner.example");
    // A made-up address is dropped, and we are never the person introduced.
    expect(r.introduced).toEqual([{ name: "Dana", email: null, title: null, company: "Acme" }]);
    const { ids } = await caller(2).introductions.create({ introducer: { name: "Ivy", email: "ivy@partner.example" }, introduced: [{ name: "Dana", email: "dana@pike.example", company: "Acme" }], source: "pasted" });
    expect(rows("introductions").find((i) => i.id === ids[0])).toMatchObject({ workspaceId: 2, status: "open", source: "pasted", accountId: 30, createdBy: ME });
  });

  it("confirmed, they are in People and at their company at once, one record each", async () => {
    rows("introductions").push({ id: 1, workspaceId: 2, introducerName: "Ivy", introducedName: "Dana Doe", introducedEmail: "dana@maple.example", introducedCompany: "Maple Library", status: "suggested", source: "inbox", introducedAt: new Date() });
    // Another workspace knows her too: that is no contact of ours.
    rows("contacts").push({ id: 77, workspaceId: 4, firstName: "Dana", lastName: "Doe", email: "dana@maple.example", accountId: null });
    const r = await caller(2).introductions.confirm({ id: 1 });
    expect(r.contactId).not.toBe(77);
    const person = rows("prospects").find((p) => p.email === "dana@maple.example");
    const company = rows("accounts").find((a) => a.name === "Maple Library");
    expect(r).toEqual({ contactId: rows("contacts").find((c) => c.workspaceId === 2 && c.email === "dana@maple.example").id, isNew: true });
    expect(rows("contacts").find((c) => c.id === r.contactId)).toMatchObject({ workspaceId: 2, firstName: "Dana", lastName: "Doe", accountId: company.id, personProspectId: person.id, ownerUserId: ME });
    // The company is on the introduction too, so the deal it led to can be named.
    expect(rows("introductions")[0]).toMatchObject({ status: "open", introducedContactId: r.contactId, accountId: company.id });
    await caller(2).introductions.confirm({ id: 1 });
    expect(rows("prospects")).toHaveLength(1);
    expect(rows("contacts").filter((c) => c.workspaceId === 2 && c.email === "dana@maple.example")).toHaveLength(1);
  });

  it("somebody in People without an address, by that name at that company, gets it: not a second person", async () => {
    rows("prospects").push({ id: 300, workspaceId: 2, firstName: "Dana", lastName: "Doe", company: "Pike Co", companyDomain: "pike.example", accountId: 30, email: null });
    rows("introductions").push({ id: 1, workspaceId: 2, introducedName: "Dana Doe", introducedEmail: "dana@pike.example", accountId: 30, status: "suggested", source: "inbox", introducedAt: new Date() });
    const { contactId } = await caller(2).introductions.confirm({ id: 1 });
    expect(rows("prospects")).toHaveLength(1);
    expect(rows("prospects")[0].email).toBe("dana@pike.example");
    expect(rows("contacts").find((c) => c.id === contactId)).toMatchObject({ personProspectId: 300, accountId: 30 });
  });

  it("what was missing is added while confirming, and an address found later still makes them a contact", async () => {
    rows("introductions").push({ id: 1, workspaceId: 2, introducedName: "Dana", introducedEmail: null, status: "suggested", source: "inbox", introducedAt: new Date() });
    expect(await caller(2).introductions.confirm({ id: 1, introducedName: "Dana Doe", introducedEmail: "" })).toEqual({ contactId: null, isNew: false });
    expect(rows("introductions")[0]).toMatchObject({ status: "open", introducedName: "Dana Doe", introducedContactId: null });
    expect(rows("prospects")).toHaveLength(0);
    const r = await caller(2).introductions.confirm({ id: 1, introducedEmail: "Dana@Pike.example", introducedTitle: "COO" });
    expect(r.isNew).toBe(true);
    expect(rows("contacts").find((c) => c.id === r.contactId)).toMatchObject({ email: "dana@pike.example", accountId: 30, title: "COO" });
    expect(rows("introductions")[0]).toMatchObject({ status: "open", introducedEmail: "dana@pike.example", accountId: 30 });
    // Read from the wrong address: the company of the one typed, not of the one it was.
    rows("accounts").push({ id: 36, workspaceId: 2, name: "Wrong Co", domain: "wrong.example", normalizedDomain: "wrong.example" });
    rows("introductions").push({ id: 2, workspaceId: 2, introducedName: "Max Roe", introducedEmail: "max@wrong.example", accountId: 36, status: "suggested", source: "inbox", introducedAt: new Date() });
    const max = await caller(2).introductions.confirm({ id: 2, introducedEmail: "max@pike.example" });
    expect([rows("contacts").find((c) => c.id === max.contactId).accountId, rows("introductions")[1].accountId]).toEqual([30, 30]);
    // Corrected to somebody who is a contact: that one, and nobody new.
    expect(await caller(2).introductions.confirm({ id: 1, introducedEmail: "pat@pike.example" })).toEqual({ contactId: 40, isNew: false });
  });

  it("with no company known anywhere they are a contact all the same", async () => {
    rows("introductions").push({ id: 1, workspaceId: 2, introducedName: "Lee Moss", introducedEmail: "lee.moss@unlisted.example", status: "suggested", source: "inbox", introducedAt: new Date() });
    const r = await caller(2).introductions.confirm({ id: 1 });
    expect(rows("contacts").find((c) => c.id === r.contactId)).toMatchObject({ firstName: "Lee", lastName: "Moss", ownerUserId: ME, personProspectId: rows("prospects")[0].id });
  });

  it("one pasted in joins at once; one dismissed comes back as it was", async () => {
    const { ids } = await caller(2).introductions.create({ introducer: { name: "Ivy" }, introduced: [{ name: "Dana Doe", email: "dana@pike.example" }, { name: "No Address" }], source: "pasted" });
    const [dana, bare] = ids.map((id: number) => rows("introductions").find((i) => i.id === id));
    expect(rows("contacts").find((c) => c.id === dana.introducedContactId)).toMatchObject({ email: "dana@pike.example", accountId: 30 });
    expect(bare.introducedContactId).toBeNull();
    rows("introductions").push(
      { id: 90, workspaceId: 2, introducedEmail: "a@b.example", status: "dismissed", source: "inbox", introducedAt: new Date() },
      { id: 91, workspaceId: 2, introducedEmail: "a@b.example", status: "replied", source: "inbox", introducedAt: new Date() },
    );
    for (const id of [90, 91]) await caller(2).introductions.restore({ id });
    expect([90, 91].map((id) => rows("introductions").find((i) => i.id === id).status)).toEqual(["suggested", "replied"]);
    await caller(2).introductions.dismiss({ id: dana.id });
    await caller(2).introductions.restore({ id: dana.id });
    expect(dana.status).toBe("open");
    expect((await refusal(caller(4).introductions.restore({ id: 90 }))).code).toBe("NOT_FOUND");
  });

  it("the help and Elsie name every tab of the Inbox", async () => {
    const { INBOX_TABS } = await import("../client/src/lib/inboxTabs");
    const help = read("server/seedHelpContent.ts"), manual = read("server/seedHelpOperatorManual.ts"), digest = read("server/productKnowledge.ts");
    const article = help.slice(help.indexOf('slug: "unified-inbox"'), help.indexOf('slug: "email-drafts-sending"'));
    expect(article).toContain("It has seven tabs");
    expect(INBOX_TABS).toHaveLength(7);
    for (const t of INBOX_TABS) {
      expect(article).toContain(`**${t.label}**`);
      if (t.key === "replies") continue;
      expect(manual).toContain(`**${t.label}** (?tab=${t.key})`);
      expect(digest.slice(digest.indexOf("Inbox /v2/inbox (Replies; ?tab="), digest.indexOf("Tasks /v2/tasks"))).toContain(t.key);
    }
  });

  it("the page asks before they join, and says what happened", async () => {
    const panel = read("client/src/components/usip/IntroductionsPanel.tsx");
    expect(panel).toContain("<ConfirmIntroduced row={checking} onClose={() => setChecking(null)} />");
    expect(panel.split("onClick={() => setChecking(r)}").length).toBe(4);
    expect(panel).toContain('{r.status === "dismissed" && (');
    const { joinedSaid } = await import("../client/src/lib/introduced");
    expect(joinedSaid({ contactId: null, isNew: false })).toContain("Add their email");
    expect(joinedSaid({ contactId: 1, isNew: true })).toContain("added to your people");
    expect(joinedSaid({ contactId: 1, isNew: false })).toContain("already");
  });

  it("the reply thanks the introducer, copies them, offers open times, and is sent by no one", async () => {
    rows("email_replies").push({ id: 20, workspaceId: 2, sendingAccountId: 11, userId: ME, fromEmail: "ivy@partner.example", subject: "Introduction: Sam meet Dana", bodyText: "Dana runs ops.", messageId: "<intro@partner>", receivedAt: new Date() });
    rows("introductions").push({ id: 5, workspaceId: 2, introducerName: "Ivy", introducerEmail: "ivy@partner.example", introducedName: "Dana Doe", introducedEmail: "dana@pike.example", emailReplyId: 20, status: "open", introducedAt: new Date() });
    h.replies.push("Thanks Ivy!\n\nDana, would one of these work?\n\nSam");
    const d = await caller(2).introductions.draftReply({ id: 5 });
    expect(d).toMatchObject({ to: "dana@pike.example", cc: "ivy@partner.example", subject: "Re: Introduction: Sam meet Dana", accountId: 11, inReplyTo: "<intro@partner>" });
    expect(d.times).toHaveLength(2);
    expect(h.llm[0].messages[1].content).toContain("<open_times>");
    expect(h.llm[0].messages[0].content).toMatch(/never invent/);
    expect(rows("email_drafts")).toHaveLength(0);
    await caller(2).introductions.markReplied({ id: 5 });
    expect(rows("introductions").find((i) => i.id === 5).status).toBe("replied");
  });

  it("a deal is linked only from the same workspace", async () => {
    rows("introductions").push({ id: 6, workspaceId: 2, introducedEmail: "d@pike.example", status: "open", introducedAt: new Date() });
    expect((await refusal(caller(2).introductions.linkDeal({ id: 6, opportunityId: 62 }))).code).toBe("NOT_FOUND");
    await caller(2).introductions.linkDeal({ id: 6, opportunityId: 60 });
    expect(rows("introductions").find((i) => i.id === 6).opportunityId).toBe(60);
  });
});

describe("the screens", () => {
  const composer = read("client/src/components/usip/ReplyComposer.tsx");
  it("a drafted reply goes only through the mailbox's own send, and not while a [CONFIRM] is left", () => {
    expect(composer).toContain("trpc.mailbox.sendReply.useMutation(");
    expect(composer).toContain("confirmsLeft > 0}");
    expect(composer).not.toMatch(/sendNew|emailDrafts|draftSend/);
  });
  it("the reply's text is escaped before it becomes HTML", async () => {
    const { replyBodyHtml } = await import("../client/src/components/usip/ReplyComposer");
    expect(replyBodyHtml("Hi <b>Pat</b>\n\nA & B\nC")).toBe("<p>Hi &lt;b&gt;Pat&lt;/b&gt;</p><p>A &amp; B<br>C</p>");
  });
  it("the Inbox has the two tabs", () => {
    const page = read("client/src/pages/usip/InboxWorkspace.tsx");
    expect(page).toContain('{tab === "waiting" && <WaitingOnYouPanel />}');
    expect(page).toContain('{tab === "introductions" && <IntroductionsPanel />}');
  });
});
