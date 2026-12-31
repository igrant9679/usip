/**
 * "Declined: Intro call" is an answer, and is read as one (2026-12-31). On the
 * live data every reply one workspace had waiting was a declined invite, and
 * each of those meetings still said "invited"; a yes was read as "wants to
 * meet", which led to a second proposal. A yes books the meeting (owner,
 * 2026-12-31), as when the calendar reports it. The real arrival, classifier,
 * settling, reminders and router run on the SQL fake. People are made up.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => ({ db: null as any, asked: 0, cls: {} as any, archived: new Set<number>(), mailed: [] as any[], proposed: 0 }));
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./_core/llm", async (a) => ({
  ...(await a<typeof import("./_core/llm")>()),
  invokeLLM: async () => { h.asked++; return { choices: [{ message: { content: JSON.stringify(h.cls) } }] }; },
}));
vi.mock("./services/research/recipient", async (a) => ({ ...(await a<typeof import("./services/research/recipient")>()), researchUseFor: async () => undefined }));
vi.mock("./_core/workspaceArchive", async (a) => ({ ...(await a<typeof import("./_core/workspaceArchive")>()), archivedWorkspaceIds: async () => h.archived }));
vi.mock("./services/sendWindow", async (a) => ({ ...(await a<typeof import("./services/sendWindow")>()), inSendWindow: async () => true }));
vi.mock("./emailDelivery", async (a) => ({ ...(await a<typeof import("./emailDelivery")>()), sendWorkspaceEmail: async (_ws: number, m: unknown) => { h.mailed.push(m); return { ok: true }; } }));
vi.mock("./services/meetingScheduler", async (a) => ({ ...(await a<typeof import("./services/meetingScheduler")>()), createMeetingProposal: async () => { h.proposed++; return 900; } }));
vi.mock("./campaignCounters", async (a) => ({ ...(await a<typeof import("./campaignCounters")>()), bumpCampaignCounter: async () => {} }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { applyLabelFor, nextActionFor } from "../client/src/lib/replyNextAction";
import { inviteStep } from "../shared/inviteAnswer";
import { processInboundReply } from "./inboundReplyPoller";
import { appRouter } from "./routers";
import { answerNote, answersMeeting, settleEmailedAnswers } from "./services/inviteAnswers";
import { sendDueMeetingReminders } from "./services/meetingReminders";
import { applyReplyAction, classifyReply } from "./services/replyClassifier";

const WS = 2, OTHER = 3, HOUR = 3_600_000, DAY = 24 * HOUR;
const ANN = "ann@hillside.example", TITLE = "Intro call: Our Firm + Hillside";
const rows = (t: string) => h.db.rowsOf(t) as any[];
const row = (t: string, id: number) => rows(t).find((r) => r.id === id);
const from = (ms: number) => new Date(Date.now() + ms);
/** The email Google sends for the invitee: its line, then our own invite back. */
const google = (did: string, note = "") => `${TITLE}\nAnn Hill has ${did} this invitation${note ? ` with a note:\n"${note}"` : "."}\n\nHi Ann, would any of these times work for a quick call?\n\nTo stop these emails, unsubscribe here.`;
const caller = (ws = WS) => appRouter.createCaller({
  user: { id: 1, openId: "u", email: "a@ourfirm.example", name: "A", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(ws), host: "app.example" } }, res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const meeting = (id: number, over: Record<string, unknown> = {}) => rows("meetings").push({
  id, workspaceId: WS, ownerUserId: 1, contactEmail: ANN, contactName: "Ann Hill", title: TITLE, status: "invited", inviteSent: true, scheduledAt: from(3 * DAY),
  attendeeResponse: "none", attendeeRespondedAt: null, reminderSentAt: null, relatedType: null, relatedId: null, meetingUrl: null, disposition: null, createdAt: from(-5 * DAY), updatedAt: from(-4 * DAY), ...over,
});
const mail = (id: number, subject: string, over: Record<string, unknown> = {}) => rows("email_replies").push({
  id, workspaceId: WS, draftId: 10, campaignId: null, prospectQueueId: null, sendingAccountId: 1, userId: 1, fromEmail: ANN, fromName: "Ann Hill", subject, bodyText: google("declined"), bodyHtml: null,
  receivedAt: from(-HOUR), prospectId: null, contactId: null, leadId: null, accountId: null, replyClass: null, classifiedAt: null, handledAt: null, copyOf: null, pausedEnrollmentIds: null, oooReturnsAt: null, autoActionTaken: null, ...over,
});
const NO = `Declined: ${TITLE} @ Thu Oct 8, 2026 3pm - 3:30pm (CDT) (A Rep)`, YES = NO.replace("Declined", "Accepted");

beforeEach(() => {
  h.db = makeSqlFakeDb({ realMembers: true });
  Object.assign(h, { asked: 0, archived: new Set(), mailed: [], proposed: 0, cls: { replyClass: "follow_up_question", sentiment: "neutral", confidence: 80, reasoning: "", suggestedReply: "", returnsAt: "" } });
  rows("workspaces").push({ id: WS, name: "Our Firm", slug: "f", ownerUserId: 1, archivedAt: null });
  rows("users").push({ id: 1, name: "A", email: "a@ourfirm.example" });
  rows("workspace_members").push({ id: 1, workspaceId: WS, userId: 1, role: "rep", deactivatedAt: null });
  rows("sending_accounts").push({ id: 1, workspaceId: WS, name: "Box", fromEmail: "a@ourfirm.example", enabled: true, provider: "smtp" });
  rows("email_drafts").push({ id: 10, workspaceId: WS, toEmail: ANN, status: "sent", sentAt: from(-5 * DAY), subject: "Hello" });
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("what they wrote with it", () => {
  it("finds a note, and never our own invite", () => {
    expect(answerNote(google("declined"))).toBeNull();
    expect(answerNote(google("declined", "Could we do November?"))).toBe("Could we do November?");
    expect(answerNote(google("accepted", "See you \"there\"\nAnn"))).toBe("See you \"there\" Ann");
    expect(answerNote(`${TITLE}\nAnn Hill has declined this invitation with a note:\nNot this year.\n\nHi Ann, would any`)).toBe("Not this year.");
    expect(answerNote(`${TITLE}\nAnn Hill has replied "Maybe" to this invitation.\n\nHi Ann`)).toBeNull();
  });

  it("Outlook: what was typed, without the legal text under it", () => {
    const legal = "This electronic message is intended only for the use of the individual to whom it is addressed.";
    expect(answerNote(legal)).toBeNull();
    expect(answerNote("")).toBeNull();
    expect(answerNote(`We chose another vendor.\n\n${legal}`)).toBe("We chose another vendor.");
    expect(answerNote("Please send this message to my colleague instead.")).toBe("Please send this message to my colleague instead.");
  });

  it("which meeting it is about", () => {
    expect(answersMeeting(NO, TITLE)).toBe(true);
    expect(answersMeeting(`Declined: ${TITLE}`, TITLE)).toBe(true);
    expect(answersMeeting(`Tentatively Accepted: Invitation: ${TITLE.toUpperCase()} @ Thu`, TITLE)).toBe(true);
    expect(answersMeeting(`Declined: ${TITLE} with finance @ Thu`, TITLE)).toBe(false);
    expect(answersMeeting("Declined: Board meeting", TITLE)).toBe(false);
    expect(answersMeeting("Declined: ", "")).toBe(false);
  });
});

describe("a yes books the meeting", () => {
  it("at the moment they said so, with what a booking sets off", async () => {
    meeting(1, { relatedType: "prospect", relatedId: 70 }); mail(1, YES);
    rows("prospect_queue").push({ id: 5, workspaceId: WS, campaignId: 9, email: ANN, sequenceStatus: "active" });
    rows("are_campaigns").push({ id: 9, workspaceId: WS, name: "Spring" });
    rows("sequences").push({ id: 4, workspaceId: WS, name: "Hello", status: "active", settings: null });
    rows("enrollments").push({ id: 3, workspaceId: WS, sequenceId: 4, prospectId: 70, status: "active", currentStep: 1, startedAt: from(-6 * DAY) });
    expect(await settleEmailedAnswers()).toBe(1);
    expect(row("meetings", 1)).toMatchObject({ status: "scheduled", attendeeResponse: "accepted", attendeeRespondedAt: row("email_replies", 1).receivedAt });
    expect(rows("are_signal_log")).toMatchObject([{ workspaceId: WS, prospectQueueId: 5, signalType: "meeting_booked" }]);
    expect(row("enrollments", 3)).toMatchObject({ status: "exited", exitReason: "booked_meeting" });
    expect(await settleEmailedAnswers()).toBe(0);
    expect(rows("are_signal_log")).toHaveLength(1);
  });

  it("the newest answer counts, either way round", async () => {
    meeting(1); mail(1, NO); mail(2, YES, { receivedAt: from(-HOUR / 2) });
    meeting(2, { contactEmail: "bo@hillside.example" });
    mail(3, YES, { fromEmail: "bo@hillside.example" }); mail(4, NO, { fromEmail: "bo@hillside.example", receivedAt: from(-HOUR / 2) });
    expect(await settleEmailedAnswers()).toBe(2);
    expect(row("meetings", 1).status).toBe("scheduled");
    expect(row("meetings", 2).status).toBe("cancelled");
  });

  it("and is reminded the day before; an invite nobody answered isn't", async () => {
    meeting(1, { scheduledAt: from(5 * HOUR) }); meeting(2, { scheduledAt: from(5 * HOUR), contactEmail: "bo@hillside.example" });
    mail(1, YES);
    await sendDueMeetingReminders();
    expect(h.mailed.map((m) => m.to)).toEqual([ANN]);
    await sendDueMeetingReminders();
    expect(h.mailed).toHaveLength(1);
  });

  it("counts on the Meetings page, and leaves the invites still waiting", async () => {
    meeting(1); mail(1, YES);
    await settleEmailedAnswers();
    const [m] = await caller().meetings.list({ statuses: ["invited", "scheduled"] });
    expect(m).toMatchObject({ id: 1, status: "scheduled", attendeeResponse: "accepted" });
  });
});

describe("a decline settles the meeting", () => {
  it("one still ahead is marked declined at the moment they said so", async () => {
    meeting(1); mail(1, NO);
    expect(await settleEmailedAnswers()).toBe(1);
    expect(row("meetings", 1)).toMatchObject({ status: "cancelled", attendeeResponse: "declined", attendeeRespondedAt: row("email_replies", 1).receivedAt });
    expect(rows("notifications")).toEqual([]);
    expect(await settleEmailedAnswers()).toBe(0);
  });

  it("a booked one too, and its owner is told", async () => {
    meeting(1, { status: "scheduled", attendeeResponse: "accepted", scheduledAt: from(6 * HOUR) }); mail(1, NO);
    expect(await settleEmailedAnswers()).toBe(1);
    expect(rows("notifications")).toMatchObject([{ workspaceId: WS, userId: 1, title: "Meeting declined: Ann Hill" }]);
  });

  it.each<[string, () => void]>([
    ["they answered maybe after declining", () => { meeting(1); mail(1, NO); mail(2, NO.replace("Declined", "Tentative"), { receivedAt: from(-HOUR / 2) }); }],
    ["the meeting was changed after they declined", () => { meeting(1, { status: "rescheduled", updatedAt: from(-HOUR / 2) }); meeting(2, { title: "An older one" }); mail(1, NO); }],
    ["the answer is about another meeting", () => { meeting(1); mail(1, "Declined: Board meeting @ Thu"); }],
    ["the answer is somebody else's", () => { meeting(1); mail(1, NO, { fromEmail: "bo@hillside.example" }); }],
    ["the answer is in another workspace", () => { meeting(1); mail(1, NO, { workspaceId: OTHER }); }],
    ["two meetings ahead have that title", () => { meeting(1); meeting(2); mail(1, NO); }],
    ["the meeting has been and gone", () => { meeting(1, { scheduledAt: from(-2 * DAY) }); mail(1, NO); }],
    ["it was never sent", () => { meeting(1, { status: "proposed", inviteSent: false }); mail(1, NO); }],
    ["the workspace is archived", () => { h.archived = new Set([WS]); meeting(1); mail(1, NO); }],
    ["it is booked already and they accept", () => { meeting(1, { status: "scheduled", attendeeResponse: "accepted" }); mail(1, YES); }],
    ["they only said maybe", () => { meeting(1); mail(1, NO.replace("Declined", "Tentative")); }],
    ["they accepted a time that has since been moved", () => { meeting(1, { updatedAt: from(-HOUR / 2) }); mail(1, YES); }],
    ["they accepted, and two meetings ahead have that title", () => { meeting(1); meeting(2); mail(1, YES); }],
    ["they accepted in another workspace", () => { meeting(1); mail(1, YES, { workspaceId: OTHER }); }],
    ["they accepted what was never sent", () => { meeting(1, { status: "proposed", inviteSent: false }); mail(1, YES); }],
  ])("not when %s", async (_why, set) => {
    set();
    const before = JSON.stringify(rows("meetings"));
    expect(await settleEmailedAnswers()).toBe(0);
    expect(JSON.stringify(rows("meetings"))).toBe(before);
  });

  it("an answer a machine sent within seconds counts", async () => {
    meeting(1, { updatedAt: from(-HOUR) }); mail(1, NO, { receivedAt: from(-HOUR - 40_000) });
    expect(await settleEmailedAnswers()).toBe(1);
  });

  it("before the reminder goes out", async () => {
    meeting(1, { status: "scheduled", scheduledAt: from(5 * HOUR) }); meeting(2, { status: "scheduled", scheduledAt: from(5 * HOUR), contactEmail: "bo@hillside.example" });
    mail(1, NO);
    await sendDueMeetingReminders();
    expect(h.mailed.map((m) => m.to)).toEqual(["bo@hillside.example"]);
  });
});

describe("in the Inbox", () => {
  const arrives = (subject: string, bodyText: string, over: Record<string, unknown> = {}) => processInboundReply({
    workspaceId: WS, sendingAccountId: 1, userId: 1, fromEmail: ANN, fromName: "Ann Hill", subject, bodyText, bodyHtml: "", messageId: `<${subject.slice(0, 5)}@x>`, inReplyTo: "", receivedAt: new Date(), ...over,
  } as never);

  it("a bare answer is no reply to answer, and the bell says what they did", async () => {
    await arrives(NO, google("declined"));
    expect(rows("email_replies")[0]).toMatchObject({ handledBy: "system", autoActionTaken: "invite_declined" });
    expect(rows("email_replies")[0].handledAt).toBeInstanceOf(Date);
    expect(rows("notifications")).toMatchObject([{ title: "Ann Hill declined the invite", kind: "email_reply" }]);
    expect(await caller().conversations.stats()).toMatchObject({ total: 1, unhandled: 0 });
  });

  it("one with a note waits for somebody to read it", async () => {
    await arrives(NO, google("declined", "Could we do November?"));
    expect(rows("email_replies")[0].handledAt ?? null).toBeNull();
    expect(await caller().conversations.stats()).toMatchObject({ unhandled: 1 });
  });

  it("any other reply arrives as before", async () => {
    await arrives("Re: Hello", "Tell me more.");
    expect(rows("email_replies")[0].handledAt ?? null).toBeNull();
    expect(rows("notifications")).toMatchObject([{ title: "Reply from Ann Hill" }]);
  });

  it("the list says which meeting, with their note", async () => {
    meeting(1, { scheduledAt: from(-2 * DAY) }); meeting(2, { workspaceId: OTHER, createdAt: from(-DAY) });
    mail(1, NO); mail(2, YES, { bodyText: google("accepted", "Looking forward to it") }); mail(3, "Re: Hello", { bodyText: "Tell me more." }); mail(4, "Declined: Board meeting");
    const list = await caller().conversations.list({});
    const of = (id: number) => list.find((r) => r.id === id)!.invite;
    expect(of(1)).toMatchObject({ kind: "declined", note: null, meeting: { id: 1, title: TITLE, status: "invited" } });
    expect(of(2)).toMatchObject({ kind: "accepted", note: "Looking forward to it", meeting: { id: 1 } });
    expect(of(3)).toBeNull();
    expect(of(4)).toMatchObject({ kind: "declined", meeting: null });
    expect((await caller().conversations.get({ id: 1 }))!.invite).toEqual(of(1));
  });
});

describe("the label and what it leads to", () => {
  const bare = (kind: "accepted" | "declined" | "tentative") => ({ kind, note: null });
  const noted = (kind: "accepted" | "declined" | "tentative") => ({ kind, note: "A few words" });

  it("a bare answer is labelled without asking the model, which read our invite as theirs", async () => {
    mail(1, NO); mail(2, YES, { bodyText: google("accepted") }); mail(3, NO, { bodyText: google("declined", "What does it cost?") });
    expect(await classifyReply(WS, row("email_replies", 1))).toMatchObject({ replyClass: "not_interested" });
    expect(await classifyReply(WS, row("email_replies", 2))).toMatchObject({ replyClass: "willing_to_meet" });
    expect(h.asked).toBe(0);
    expect(row("email_replies", 1).classifiedAt).toBeInstanceOf(Date);
    expect(await classifyReply(WS, row("email_replies", 3))).toMatchObject({ replyClass: "follow_up_question" });
    expect(h.asked).toBe(1);
  });

  it("a yes never gets a second proposal, nor a booking link", async () => {
    mail(1, YES, { bodyText: google("accepted"), replyClass: "willing_to_meet" });
    expect(await applyReplyAction(WS, row("email_replies", 1), false)).toBe("invite_accepted");
    mail(2, YES, { bodyText: google("accepted", "Looking forward to it"), replyClass: "willing_to_meet" });
    expect(await applyReplyAction(WS, row("email_replies", 2), false)).toBe("task_created");
    expect(h.proposed).toBe(0);
    expect(h.mailed).toEqual([]);
    expect(rows("tasks")).toMatchObject([{ title: "Read Ann Hill's note on the invite (accepted)", description: "Looking forward to it" }]);
    expect(row("email_replies", 1)).toMatchObject({ handledBy: "ai", autoActionTaken: "invite_accepted" });
  });

  it("a no that asks for another time still gets one", async () => {
    mail(1, NO, { bodyText: google("declined", "Could we do November?"), replyClass: "willing_to_meet" });
    await applyReplyAction(WS, row("email_replies", 1), true);
    expect(h.proposed).toBe(1);
  });

  it("somebody who asks us to stop is always stopped", async () => {
    expect(inviteStep(bare("declined"), "unsubscribe")).toBeNull();
    mail(1, NO, { replyClass: "unsubscribe" });
    expect(await applyReplyAction(WS, row("email_replies", 1), true)).toBe("suppressed");
    expect(rows("email_suppressions")).toMatchObject([{ email: ANN, reason: "unsubscribe" }]);
  });

  it("the page's words follow the same rule", () => {
    const of = (invite: any, replyClass: string | null) => { const r = { invite, replyClass, classifiedAt: replyClass ? new Date() : null }; return [nextActionFor(r), applyLabelFor(r)]; };
    expect(of(bare("declined"), "not_interested")).toEqual(["Nothing to answer", null]);
    expect(of(bare("accepted"), "willing_to_meet")).toEqual(["Nothing to answer", null]);
    expect(of(noted("declined"), "not_interested")).toEqual(["Read their note", null]);
    expect(of(noted("accepted"), "willing_to_meet")).toEqual(["Read their note", null]);
    expect(of(noted("declined"), "willing_to_meet")).toEqual(["Propose a meeting", "Propose meeting"]);
    expect(of(noted("declined"), "follow_up_question")).toEqual(["Answer their question", "Create a task to answer"]);
    expect(of(bare("declined"), "unsubscribe")).toEqual(["Suppress their address", "Stop emailing them"]);
    expect(of(null, "not_interested")).toEqual(["Mark not interested", "Mark not interested"]);
  });
});
