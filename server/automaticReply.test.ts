/**
 * A machine's answer is not a person's (2027-01-02).
 *
 * One that said "I have a new address" was sorted as a question:
 * the person's page said that they had answered, and a task asked somebody to
 * answer them. An automatic reply is known by its subject now, whatever the
 * model makes of its words. The real classifier, reports and lists run on the
 * SQL fake, the model is mocked, and the people are made up.
 */
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "d".repeat(64);
  return { db: null as any, cls: {} as any, fail: false, asked: 0 };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./campaignCounters", async (a) => ({ ...(await a<typeof import("./campaignCounters")>()), bumpCampaignCounter: async () => {} }));
vi.mock("./_core/llm", async (a) => ({
  ...(await a<typeof import("./_core/llm")>()),
  invokeLLM: async () => { h.asked++; if (h.fail) throw new Error("no AI today"); return { choices: [{ message: { content: JSON.stringify(h.cls) } }] }; },
}));
vi.mock("./services/research/recipient", async (a) => ({ ...(await a<typeof import("./services/research/recipient")>()), researchUseFor: async () => undefined }));

import { AUTOMATIC_SUBJECT, isAutomaticReply } from "@shared/automaticReply";
import { applyLabelFor, nextActionFor } from "../client/src/lib/replyNextAction";
import { taskReply } from "../client/src/lib/taskRecord";
import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { processSignal } from "./routers/are/execution";
import { stopWhoeverAnswered } from "./services/are/stepHold";
import { filedAsAutomatic } from "./services/automaticReply";
import { newAddressIn } from "./services/namedInReply";
import { applyReplyAction, classifyReply } from "./services/replyClassifier";
import { autoReplyOnlyPeople, notAnAutoReply } from "./services/replyScope";
import { outcomeOf } from "./services/research/results";
import { suggestStageFromEmail } from "./services/stageSuggestions";
import { waitingOnYou } from "./services/waitingOnYou";

const WS = 2, OTHER = 5, DAY = 86_400_000;
const OLD = "ann.lee@pine.example", NEW = "ann.lee@home.example";
const rows = (t: string) => h.db.rowsOf(t) as any[];
const row = (t: string, id: number) => rows(t).find((r) => r.id === id);
const ago = (d: number) => new Date(Date.now() - d * DAY);
const says = (replyClass: string, over: Record<string, unknown> = {}) => { h.cls = { replyClass, sentiment: "positive", confidence: 80, reasoning: "They ask something.", suggestedReply: "Happy to help.", returnsAt: "", ...over }; };
const api = () => appRouter.createCaller({
  user: { id: 1, openId: "u", email: "a@ourfirm.example", name: "A", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS), host: "app.example" } }, res: { clearCookie: () => {} },
} as unknown as TrpcContext);

const MOVED = `From now on, use my new address, ${NEW}.`;
const reply = (id: number, over: Record<string, unknown> = {}) => {
  const r = {
    id, workspaceId: WS, draftId: null, campaignId: 7, prospectQueueId: null, answersLogId: null, sendingAccountId: 5, userId: 1, fromEmail: OLD, fromName: "Ann Lee",
    subject: "Automatic reply: A hand with your spring fair", bodyText: "Thank you for your email.", bodyHtml: null, receivedAt: ago(1), prospectId: null, contactId: null, leadId: null, accountId: null,
    replyClass: null, classifiedAt: null, handledAt: null, copyOf: null, pausedEnrollmentIds: null, oooReturnsAt: null, autoActionTaken: null, ...over,
  };
  rows("email_replies").push(r);
  return r;
};
const person = (id = 100, over: Record<string, unknown> = {}) => rows("prospects").push({
  id, workspaceId: WS, firstName: "Ann", lastName: "Lee", title: "Clerk", company: "Pine County", email: OLD, linkedinUrl: null, emailStatus: "valid", linkedLeadId: null, linkedContactId: null, accountId: null, fieldProvenance: null, ...over });

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { [WS]: "admin" }, wsId: () => WS });
  h.fail = false; h.asked = 0;
  says("follow_up_question");
  rows("workspaces").push({ id: WS, name: "Our Firm", slug: "f", ownerUserId: 1, archivedAt: null });
  rows("users").push({ id: 1, name: "A", email: "a@ourfirm.example" });
  rows("are_campaigns").push({ id: 7, workspaceId: WS, name: "Spring", ownerUserId: 1 });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("known by its subject", () => {
  it.each([
    "Automatic reply: A hand with your fair", "AUTOMATIC REPLY: Hi", "Automatic  reply : Hi", "[EXTERNAL] Automatic reply: Hi", "[External Mail] [Ext] Automatic reply: Hi", "EXTERNAL: Automatic reply: Hi",
    "Automatic reply", "Auto-Reply: Hi", "Autoreply: Hi", "Auto reply from Dana Reyes", "Automated response: Hi", "Out of Office: Hi", "Out of the office", "Out of Office Re: Hi", "Out of office - Dana",
    "Out of Office AutoReply: Hi", "OOO: Hi", "AUTO: Dana Reyes is out of the office (returning 01/11/2027)", "Réponse automatique : Bonjour", "Re\u0301ponse automatique: Bonjour", "Respuesta automática: Hola", "Automatische Antwort: Hallo",
  ])("%s", (subject) => expect(isAutomaticReply(subject)).toBe(true));

  it.each([
    "Re: Automatic reply: Hi", "Fwd: Out of office: Hi", "Re: Hi", "Auto insurance quote: yes", "Auto: a new car", "Automatic replies in your product", "Automatic reply settings", "Out of office furniture quote",
    "Declined: Intro call", "Our office: out of paper", "Automation: reply", "Spring break Re: Hi", "", null, undefined,
  ])("a person's, or not sure: %s", (subject) => expect(isAutomaticReply(subject)).toBe(false));

  it("is written so that MySQL reads it as we do", () => {
    // ICU takes "[:" for a named class and knows \b differently; an accent is one letter or two.
    expect(AUTOMATIC_SUBJECT).toBe(AUTOMATIC_SUBJECT.toLowerCase());
    expect(AUTOMATIC_SUBJECT).toMatch(/^[\x20-\x7e]+$/);
    expect(AUTOMATIC_SUBJECT).not.toMatch(/\\[a-z]|\[:|\(\?/);
  });
});

describe("filed as what it is", () => {
  const filed = async (said: string, over: Record<string, unknown> = {}) => {
    says(said);
    const r = reply(1, over);
    const cls = await classifyReply(WS, r);
    expect(row("email_replies", 1).replyClass, "stored as told").toBe(cls!.replyClass);
    return cls!.replyClass;
  };

  it.each(["follow_up_question", "willing_to_meet", "not_interested", "none_of_the_above", "out_of_office"])("%s becomes an away note", async (said) => {
    expect(await filed(said)).toBe("out_of_office");
  });

  it("with no answer drafted for a machine, and a reason that says so", async () => {
    await filed("follow_up_question");
    expect(row("email_replies", 1)).toMatchObject({ sentiment: "neutral", suggestedReply: null, classConfidence: 100, classReasoning: "Their mail program sent this by itself. Nobody has answered yet." });
  });

  it("also when the AI fails", async () => {
    h.fail = true;
    expect(await filed("follow_up_question")).toBe("out_of_office");
  });

  it("the day they return is kept", async () => {
    says("follow_up_question", { returnsAt: "2027-02-01" });
    await classifyReply(WS, reply(1));
    expect(row("email_replies", 1)).toMatchObject({ replyClass: "out_of_office", oooReturnsAt: new Date("2027-02-01T09:00:00Z") });
  });

  it("what a person wrote stays as it was read (control)", async () => {
    for (const subject of ["Re: A hand with your spring fair", "Re: Automatic reply: A hand with your spring fair"]) {
      rows("email_replies").length = 0;
      expect(await filed("follow_up_question", { subject })).toBe("follow_up_question");
      expect(row("email_replies", 1).suggestedReply).toBe("Happy to help.");
    }
  });

  it("\"I have left\" is that, whatever the model called it", async () => {
    expect(await filed("follow_up_question", { bodyText: "I am no longer with Pine County." })).toBe("already_left_company_or_not_right_person");
  });

  it.each([
    ["already_left_company_or_not_right_person", "This mailbox belongs to nobody now.", "already_left_company_or_not_right_person"],
    ["unsubscribe", "Remove this address from your list.", "unsubscribe"],
    ["person_referral", "Ann Lee is no longer with the county. Please write to Dana Reyes at dreyes@pine.example.", "person_referral"],
    ["person_referral", "This mailbox is closed. Dana Reyes will get back to you: dreyes@pine.example.", "person_referral"],
    // A stand-in for a week is not who to write to from now on.
    ["person_referral", "I am out of the office until Monday. For anything urgent write to Dana Reyes at dreyes@pine.example.", "out_of_office"],
    ["person_referral", "I'm on parental leave. Dana Reyes (dreyes@pine.example) can help.", "out_of_office"],
    ["person_referral", "I will return in March. Meanwhile, dreyes@pine.example.", "out_of_office"],
  ])("%s, %s → %s", (said, bodyText, is) => {
    expect(filedAsAutomatic({ replyClass: said, sentiment: "neutral", confidence: 70, reasoning: "", suggestedReply: "", returnsAt: "" }, { fromName: "Ann Lee", bodyText, bodyHtml: null }).replyClass).toBe(is);
  });

  it("nobody is asked to answer it, and their return still wakes what it stopped", async () => {
    rows("enrollments").push({ id: 70, workspaceId: WS, status: "paused", resumeAt: null });
    const r = reply(1, { pausedEnrollmentIds: [70] });
    await classifyReply(WS, r);
    expect(await applyReplyAction(WS, row("email_replies", 1), true)).toBe("ooo_snoozed");
    expect(rows("tasks")).toEqual([]);
    expect(row("enrollments", 70).resumeAt).toBeInstanceOf(Date);
  });
});

describe("one that gives a new address", () => {
  const given = (bodyText: string, fromName = "Ann Lee", fromEmail = OLD) => newAddressIn({ fromEmail, fromName, bodyText, bodyHtml: null });

  it.each([
    [MOVED, NEW],
    ["My email address has changed. Please use ann@home.example from now on.", "ann@home.example"],
    ["Please update your records: my address is now changed to a.lee@home.example", "a.lee@home.example"],
    ["Hello!\n\nahl77@home.example is my new email address.", "ahl77@home.example"],
    ["I have a new address, so please write to me at ahl77@home.example.", "ahl77@home.example"],
    ["Pine County has a new address for everybody: ann.lee@pinecounty.example", "ann.lee@pinecounty.example"],
    [`Old: ${OLD}. New email: ${NEW}`, NEW],
  ])("%s", (text, is) => expect(given(text)).toBe(is));

  it.each([
    "I am away until Monday.\n\nAnn Lee, Clerk\nann@pine.example",
    "Please write to my colleague Dana Reyes at dreyes@pine.example.",
    "We have a new clerk. Her new email is dreyes@pine.example.",
    "Dana Reyes has a new email: dreyes@pine.example. Please do not write to me.",
    `My new email works from March. Until then write to ${OLD}.`,
    "Our new address is info@pine.example.",
    "My new address is office@pine.example.",
    "Please do not write to me. Dana Reyes has a new email: dreyes@pine.example.",
    `I am away.\n\nOn Mon, Jan 4, 2027 at 9:00 AM Sam <sam@ourfirm.example> wrote:\n> write to me at my new email sam@ourfirm.example`,
    "",
  ])("not somebody else's, nor a signature: %s", (text) => expect(given(text)).toBeNull());

  const moved = (over: Record<string, unknown> = {}) => {
    rows("enrollments").push({ id: 70, workspaceId: WS, status: "paused", resumeAt: null });
    return reply(1, { bodyText: MOVED, replyClass: "out_of_office", classifiedAt: new Date(), pausedEnrollmentIds: [70], prospectId: 100, ...over });
  };

  it("nothing more goes to the old one: a task asks somebody to put it right", async () => {
    person();
    expect(await applyReplyAction(WS, moved(), true)).toBe("address_task");
    expect(row("enrollments", 70)).toMatchObject({ status: "paused", resumeAt: null });
    expect(row("email_replies", 1)).toMatchObject({ autoActionTaken: "address_task", handledBy: "user" });
    expect(rows("tasks")).toMatchObject([{ title: "Change Ann Lee's email address: their automatic reply gives a new one", type: "crm_update", priority: "normal", status: "open", autoSource: "address:1" }]);
    expect(rows("tasks")[0].description).toContain(NEW);
  });

  it("nor on the day an earlier away note gave", async () => {
    person();
    rows("enrollments").push({ id: 71, workspaceId: WS, prospectId: 100, contactId: null, leadId: null, status: "paused", resumeAt: new Date(Date.now() + 3 * DAY) });
    await applyReplyAction(WS, moved(), true);
    expect(row("enrollments", 71).resumeAt).toBeNull();
  });

  it("a very long name still fits the task's title", async () => {
    await applyReplyAction(WS, moved({ fromName: `Ann ${"L".repeat(190)}` }), true);
    expect(rows("tasks")[0].title.length).toBeLessThanOrEqual(240);
  });

  it("asked once, however often they answer", async () => {
    person();
    await applyReplyAction(WS, moved(), true);
    await applyReplyAction(WS, reply(2, { bodyText: MOVED, replyClass: "out_of_office", classifiedAt: new Date(), prospectId: 100 }), true);
    expect(rows("tasks")).toHaveLength(1);
    // Done and not changed: the next one asks again.
    rows("tasks")[0].status = "done";
    await applyReplyAction(WS, reply(3, { bodyText: MOVED, replyClass: "out_of_office", classifiedAt: new Date(), prospectId: 100 }), true);
    expect(rows("tasks")).toHaveLength(2);
  });

  it("put right already, in People or on the contact: an away note like any other", async () => {
    person(100, { email: "Ann.Lee@Home.example" });
    expect(await applyReplyAction(WS, moved(), true)).toBe("ooo_snoozed");
    rows("contacts").push({ id: 60, workspaceId: WS, email: NEW, firstName: "Ann", lastName: "Lee" });
    expect(await applyReplyAction(WS, reply(2, { bodyText: MOVED, replyClass: "out_of_office", classifiedAt: new Date(), contactId: 60 }), true)).toBe("ooo_noted");
    expect(rows("tasks")).toEqual([]);
  });

  it("another workspace's record with that address settles nothing", async () => {
    person(100, { workspaceId: OTHER, email: NEW });
    expect(await applyReplyAction(WS, moved(), true)).toBe("address_task");
  });

  it("the Inbox shows it, and one press for all tells them apart", async () => {
    person();
    moved();
    reply(2, { bodyText: "I am away.", fromEmail: "bo@pine.example", fromName: "Bo Ash", replyClass: "out_of_office", classifiedAt: new Date() });
    const list = await api().conversations.list({});
    expect(list.map((r) => [r.id, r.newAddress]).sort()).toEqual([[1, NEW], [2, null]]);
    expect(await api().conversations.get({ id: 1 })).toMatchObject({ newAddress: NEW });
    expect(await api().conversations.resumeAway()).toEqual({ resumed: 0, left: 0, moved: 1, noted: 1, failed: 0 });
  });

  it("the button and the next step say what it does", () => {
    const note = { replyClass: "out_of_office", classifiedAt: new Date(), newAddress: NEW };
    expect([nextActionFor(note), applyLabelFor(note)]).toEqual(["Change their email address", "Create a task to change it"]);
    expect([nextActionFor({ ...note, newAddress: null }), applyLabelFor({ ...note, newAddress: null })]).toEqual(["Resume when they're back", "Resume when they're back"]);
    expect(nextActionFor({ ...note, handledAt: new Date() })).toBe("Handled");
    expect(applyLabelFor({ ...note, replyClass: "follow_up_question" })).toBe("Create a task to answer");
    expect(taskReply({ autoSource: "address:31" })).toEqual({ href: "/v2/inbox?reply=31", label: "Open their reply" });
  });

  it("the open reply shows it beside their page", () => {
    const src = readFileSync(join(__dirname, "../client/src/pages/usip/ConversationsV2.tsx"), "utf8");
    const card = src.slice(src.indexOf("{reply.newAddress && ("), src.indexOf("(reply.named ?? []).map((n) => <NamedPerson"));
    expect(card).toContain("They have a new email address");
    expect(card).toContain("<Link href={recordHref(reply)!}");
  });
});

describe("no answer of theirs, in any count", () => {
  const where = async () => (await api().prospects.outreach({ id: 100 }))!.answeredAt;
  const listed = async () => (await api().prospects.matchingIds({ filter: { outreach: ["answered"] } })).ids;

  it.each([[null], ["follow_up_question"], ["person_referral"], ["already_left_company_or_not_right_person"]])("their page and People's filter, sorted as %s", async (replyClass) => {
    person();
    reply(1, { replyClass });
    expect([await where(), await listed()]).toEqual([null, []]);
    // The same words from a person, or a reply without any subject, count.
    const own = reply(2, { replyClass, subject: "Re: A hand with your spring fair" });
    expect([await where(), await listed()]).toEqual([own.receivedAt, [100]]);
    row("email_replies", 2).subject = null;
    expect([await where(), await listed()]).toEqual([own.receivedAt, [100]]);
  });

  it("a reply without a subject is a person's: NULL is neither like nor unlike in MySQL", () => {
    expect(new MySqlDialect().sqlToQuery(notAnAutoReply()).sql).toMatch(/`subject` is null or lower\(`email_replies`\.`subject`\) not regexp \?/);
  });

  it("the campaign people whose every reply was automatic", async () => {
    reply(1, { prospectQueueId: 501, replyClass: "person_referral" });
    reply(2, { prospectQueueId: 502, replyClass: "out_of_office", subject: "Spring break Re: Hi" });
    reply(3, { prospectQueueId: 503, replyClass: null });
    reply(4, { prospectQueueId: 503, subject: "Re: Hi", replyClass: null });
    reply(5, { prospectQueueId: 504, subject: null, replyClass: "person_referral" });
    expect((await autoReplyOnlyPeople(h.db, WS, 7)).sort()).toEqual([501, 502]);
  });

  it("the research results", () => {
    const sent = [{ stepIndex: 0, messageContent: null, executedAt: ago(2) }], signal = [{ signalType: "email_reply", sentiment: "neutral", processedAt: ago(1) }];
    expect(outcomeOf(sent, signal, [{ replyClass: "person_referral", subject: "Automatic reply: Hi" }]).replied).toBe(false);
    expect(outcomeOf(sent, signal, [{ replyClass: "person_referral", subject: "Re: Hi" }]).replied).toBe(true);
    expect(outcomeOf(sent, signal, [{ replyClass: null, subject: "Automatic reply: Hi" }, { replyClass: null, subject: null }]).replied).toBe(true);
  });
});

describe("what still has to be done stays on the list", () => {
  it("an automatic referral waits for somebody, as it did", async () => {
    reply(1, { replyClass: "person_referral", classifiedAt: new Date() });
    expect((await api().conversations.list({ filter: "unhandled" })).map((r) => r.id)).toEqual([1]);
    expect(await api().conversations.stats()).toMatchObject({ total: 1, unhandled: 1, awayNotes: 0 });
  });

  it("nobody is written to again because of it: an automatic \"I have left\" stops a campaign", async () => {
    rows("prospect_queue").push({ id: 501, workspaceId: WS, campaignId: 7, email: OLD, sequenceStatus: "enrolled", approvedByUserId: null, approvedAt: null });
    reply(1, { prospectQueueId: 501, replyClass: "already_left_company_or_not_right_person" });
    expect(await stopWhoeverAnswered(h.db, WS)).toMatchObject([{ campaignId: 7, stopped: 1 }]);
    expect(row("prospect_queue", 501).sequenceStatus).toBe("replied");
  });

  it("nor does an older away note wake what a later one ended", async () => {
    rows("enrollments").push({ id: 70, workspaceId: WS, status: "paused", resumeAt: null });
    reply(2, { receivedAt: ago(1), replyClass: "already_left_company_or_not_right_person" });
    expect(await applyReplyAction(WS, reply(1, { receivedAt: ago(3), replyClass: "out_of_office", pausedEnrollmentIds: [70] }), true)).toBe("ooo_noted");
    expect(row("enrollments", 70).resumeAt).toBeNull();
  });
});

describe("where nobody has sorted it", () => {
  it("\"Waiting on you\" lists people, not their mail programs", async () => {
    rows("contacts").push({ id: 60, workspaceId: WS, email: OLD, firstName: "Ann", lastName: "Lee" });
    reply(1, { contactId: 60, campaignId: null, messageId: "<1@x>" });
    expect(await waitingOnYou(h.db, WS)).toEqual([]);
    reply(2, { contactId: 60, campaignId: null, subject: "Re: Hi", bodyText: "Can you call me?" });
    expect((await waitingOnYou(h.db, WS)).map((w) => w.id)).toEqual([2]);
  });

  it("it moves no deal, and no model reads it for that", async () => {
    rows("workspace_settings").push({ id: 1, workspaceId: WS, stageMoveAutopilotMode: "approval" });
    rows("contacts").push({ id: 60, workspaceId: WS, email: OLD });
    reply(1, { contactId: 60 });
    expect(await suggestStageFromEmail(h.db, WS, 1)).toBe("skipped");
    expect(h.asked).toBe(0);
  });

  it("the campaign doesn't call it a positive reply, and makes nobody a contact", async () => {
    rows("prospect_queue").push({ id: 501, workspaceId: WS, campaignId: 7, email: OLD, firstName: "Ann", lastName: "Lee", companyName: "Pine County", sequenceStatus: "enrolled" });
    h.cls = { sentiment: "positive", reason: "Friendly.", recommendedAction: "create_opportunity", urgency: "high" };
    await processSignal(WS, 501, 7, "email_reply", { body: MOVED, subject: "Automatic reply: Hi", fromEmail: OLD });
    expect([rows("contacts"), rows("notifications")]).toEqual([[], []]);
    expect(rows("are_signal_log")).toMatchObject([{ signalType: "email_reply", sentiment: "neutral" }]);
    expect(row("prospect_queue", 501).sequenceStatus).toBe("replied");
  });

  it("the same from a person does (control)", async () => {
    rows("prospect_queue").push({ id: 501, workspaceId: WS, campaignId: 7, email: OLD, firstName: "Ann", lastName: "Lee", companyName: "Pine County", sequenceStatus: "enrolled" });
    h.cls = { sentiment: "positive", reason: "Friendly.", recommendedAction: "create_opportunity", urgency: "high" };
    await processSignal(WS, 501, 7, "email_reply", { body: "Yes, call me.", subject: "Re: Hi", fromEmail: OLD });
    expect(rows("contacts")).toHaveLength(1);
    expect(rows("are_signal_log")).toMatchObject([{ sentiment: "positive" }]);
  });
});
