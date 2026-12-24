/**
 * What arrives, and what the reports make of it (sweep 2026-12-24, part C).
 *
 *   I1  A person's own words cancel the wake-up an earlier out-of-office set,
 *       whichever message paused them, by email or on LinkedIn.
 *   I4  An open reported by a connected mailbox is judged by the same rule as
 *       our own pixel's.
 *   I7  A colleague's mail and warm-up mail are not replies, on any path in.
 *   I8  An out-of-office is not a reply in any rate, score or funnel.
 *
 * The real poller, classifier, webhook and reports run on the SQL fake; the
 * model is mocked. Nothing is sent.
 */
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ db: null as any, bumps: [] as any[], cls: {} as any }));
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./campaignCounters", async (a) => ({
  ...(await a<typeof import("./campaignCounters")>()),
  bumpCampaignCounter: async (...args: unknown[]) => { h.bumps.push(args); },
}));
vi.mock("./_core/llm", async (a) => ({
  ...(await a<typeof import("./_core/llm")>()),
  invokeLLM: async () => ({ choices: [{ message: { content: JSON.stringify(h.cls) } }] }),
}));
vi.mock("./services/research/recipient", async (a) => ({ ...(await a<typeof import("./services/research/recipient")>()), researchUseFor: async () => undefined }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { processInboundReply } from "./inboundReplyPoller";
import { applyReplyAction, classifyReply } from "./services/replyClassifier";
import { pauseEnrollmentsForSocialReply } from "./sequenceEngine";
import { getAreStepStats, getRepPerformance, getReplyMix, getRevenueFunnel, getSequenceAbVariantStats, getSequenceStepStats, getStepFunnel } from "./services/performanceMetrics";
import { autoReplyOnlyPeople, notAnAutoReply } from "./services/replyScope";
import { classifyOpen } from "@shared/openTracking";

const WS = 2;
const OTHER = 4;
const ANN = "ann@acme.example";
const DAY = 86_400_000;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const row = (t: string, id: number) => rows(t).find((r) => r.id === id);
const ago = (d: number) => new Date(Date.now() - d * DAY);
const said = (replyClass: string, returnsAt = "") => { h.cls = { replyClass, sentiment: "neutral", confidence: 90, reasoning: "", suggestedReply: "", returnsAt }; };

beforeEach(() => {
  h.db = makeSqlFakeDb({ realMembers: true });
  h.bumps = [];
  said("none_of_the_above");
  rows("workspaces").push({ id: WS, name: "LSI", slug: "lsi", ownerUserId: 1, archivedAt: null });
  rows("users").push({ id: 1, name: "Rep", email: "rep@lsi.example" });
  rows("workspace_members").push({ id: 1, workspaceId: WS, userId: 1, role: "admin", deactivatedAt: null });
  rows("sending_accounts").push(
    { id: 1, workspaceId: WS, name: "Rep box", fromEmail: "rep@lsi.example", enabled: true, provider: "smtp", unipileAccountId: "acc-1" },
    { id: 2, workspaceId: WS, name: "Second box", fromEmail: "second@lsi.example", enabled: true, provider: "smtp" },
    { id: 3, workspaceId: OTHER, name: "Theirs", fromEmail: "sam@other.example", enabled: true, provider: "smtp" },
  );
  rows("are_campaigns").push({ id: 7, workspaceId: WS, name: "Autumn", ownerUserId: 1 });
});

/* ─── I1 ────────────────────────────────────────────────────────────────── */

describe("I1: a real reply cancels an out-of-office wake-up", () => {
  const wake = new Date(Date.now() + 5 * DAY);
  const reply = (id: number, over: Record<string, unknown> = {}) => {
    const r = {
      id, workspaceId: WS, fromEmail: ANN, fromName: "Ann", subject: "Re: Hello", bodyText: "Let's talk in March.", bodyHtml: "",
      receivedAt: ago(1), replyClass: null, draftId: null, prospectQueueId: null, campaignId: null, contactId: 60, leadId: null,
      prospectId: null, accountId: null, pausedEnrollmentIds: [], oooReturnsAt: null, handledAt: null, ...over,
    };
    rows("email_replies").push(r);
    return r;
  };
  beforeEach(() => {
    rows("contacts").push({ id: 60, workspaceId: WS, email: ANN, firstName: "Ann", lastName: "Lee" });
    rows("contacts").push({ id: 61, workspaceId: WS, email: "bob@acme.example", firstName: "Bob", lastName: "Ng" });
    rows("contacts").push({ id: 62, workspaceId: OTHER, email: ANN, firstName: "Ann", lastName: "Lee" });
    rows("sequences").push({ id: 8, workspaceId: WS, name: "Autumn", settings: {} });
    rows("enrollments").push(
      { id: 70, workspaceId: WS, sequenceId: 8, contactId: 60, leadId: null, prospectId: null, status: "paused", resumeAt: wake },
      { id: 71, workspaceId: WS, sequenceId: 8, contactId: 61, leadId: null, prospectId: null, status: "paused", resumeAt: wake },
      { id: 72, workspaceId: OTHER, sequenceId: 9, contactId: 62, leadId: null, prospectId: null, status: "paused", resumeAt: wake },
      { id: 73, workspaceId: WS, sequenceId: 8, contactId: null, leadId: null, prospectId: 88, status: "paused", resumeAt: wake },
      { id: 74, workspaceId: OTHER, sequenceId: 9, contactId: 60, leadId: null, prospectId: null, status: "paused", resumeAt: wake },
    );
  });

  it("though that reply paused nothing itself, and nobody presses Apply", async () => {
    await classifyReply(WS, reply(1));
    expect(row("enrollments", 70)).toMatchObject({ status: "paused", resumeAt: null });
    // Another person's, and the same address in another workspace, still wake.
    expect(row("enrollments", 71).resumeAt).toEqual(wake);
    expect(row("enrollments", 72).resumeAt).toEqual(wake);
    expect(row("enrollments", 74).resumeAt).toEqual(wake);
  });

  it("including the enrolment behind the email they answered", async () => {
    rows("email_drafts").push({ id: 30, workspaceId: WS, enrollmentId: 73 });
    await classifyReply(WS, reply(1, { draftId: 30 }));
    expect(row("enrollments", 73).resumeAt).toBeNull();
  });

  it("another out-of-office leaves the wake-up standing (control)", async () => {
    said("out_of_office", "2027-01-10");
    await classifyReply(WS, reply(1));
    expect(row("enrollments", 70).resumeAt).toEqual(wake);
  });

  it("an older out-of-office read after their own reply restarts nothing", async () => {
    rows("enrollments").splice(0, 99, { id: 70, workspaceId: WS, sequenceId: 8, contactId: 60, leadId: null, prospectId: null, status: "paused", resumeAt: null });
    reply(2, { receivedAt: ago(1), replyClass: "not_now", classifiedAt: ago(1), draftId: 30 });
    const away = reply(1, { receivedAt: ago(3), replyClass: "out_of_office", pausedEnrollmentIds: [70] });
    expect(await applyReplyAction(WS, away, false)).toBe("ooo_noted");
    expect(row("enrollments", 70).resumeAt).toBeNull();
  });

  it("one with nothing after it still sets the wake-up (control)", async () => {
    rows("enrollments").splice(0, 99, { id: 70, workspaceId: WS, sequenceId: 8, contactId: 60, leadId: null, prospectId: null, status: "paused", resumeAt: null });
    // Their words came BEFORE the notice, or were somebody else's.
    reply(2, { receivedAt: ago(5), replyClass: "not_now", draftId: 30 });
    reply(3, { receivedAt: ago(1), replyClass: "not_now", draftId: 31, fromEmail: "bob@acme.example" });
    const away = reply(1, { receivedAt: ago(3), replyClass: "out_of_office", pausedEnrollmentIds: [70] });
    expect(await applyReplyAction(WS, away, false)).toBe("ooo_snoozed");
    expect(row("enrollments", 70).resumeAt).toBeInstanceOf(Date);
  });

  it("an answer on LinkedIn cancels it too", async () => {
    await pauseEnrollmentsForSocialReply({ workspaceId: WS, chatId: "c1", senderProviderId: null, linkedContactId: 60, linkedLeadId: null });
    expect(row("enrollments", 70)).toMatchObject({ status: "paused", resumeAt: null });
    expect(row("enrollments", 71).resumeAt).toEqual(wake);
  });

  it("the poller still pauses every active enrolment of whoever wrote", async () => {
    row("enrollments", 70).status = "active";
    row("enrollments", 71).status = "active";
    await processInboundReply({
      workspaceId: WS, sendingAccountId: 1, userId: 1, fromEmail: ANN, fromName: "Ann", subject: "Re: Hello", bodyText: "Yes", bodyHtml: "",
      messageId: "<r1@acme.example>", inReplyTo: "", references: "", receivedAt: new Date(),
    } as any);
    expect(row("enrollments", 70).status).toBe("paused");
    expect(row("enrollments", 71).status).toBe("active");
  });
});

/* ─── I7 ────────────────────────────────────────────────────────────────── */

describe("I7: mail from our own mailboxes is not a reply", () => {
  const inbound = (over: Record<string, unknown> = {}) => processInboundReply({
    workspaceId: WS, sendingAccountId: 1, userId: 1, fromEmail: "second@lsi.example", fromName: "Second", subject: "Quick question", bodyText: "Hi",
    bodyHtml: "", messageId: `<m${Math.random()}@lsi.example>`, inReplyTo: "", references: "", receivedAt: new Date(), ...over,
  } as any);

  it("a colleague's email, or warm-up mail, records and tells nobody anything", async () => {
    await inbound({ fromEmail: "Second@LSI.example" });
    expect(rows("email_replies")).toEqual([]);
    expect(rows("notifications")).toEqual([]);
  });
  it("one that answers an email we sent still counts", async () => {
    rows("email_drafts").push({ id: 30, workspaceId: WS, enrollmentId: null, sequenceId: null, toEmail: "second@lsi.example", subject: "Hello", status: "sent", messageId: "<send-2@lsi.example>", sentAt: ago(1), createdByUserId: 1 });
    rows("email_log").push({ id: 1, workspaceId: WS, source: "sequence", toEmail: "second@lsi.example", status: "sent", draftId: 30, prospectQueueId: null, campaignId: null, executionQueueId: null, messageId: "<send-2@lsi.example>", rfcMessageId: "<send-2@lsi.example>", sentAt: ago(1) });
    await inbound({ inReplyTo: "<send-2@lsi.example>" });
    expect(rows("email_replies")).toHaveLength(1);
  });
  it("anyone else's is a reply, another workspace's mailbox included (control)", async () => {
    await inbound({ fromEmail: ANN });
    await inbound({ fromEmail: "sam@other.example" });
    expect(rows("email_replies").map((r) => r.fromEmail)).toEqual([ANN, "sam@other.example"]);
  });
});

/* ─── The connected mailbox's webhooks (I4, I7) ─────────────────────────── */

async function hook(path: string, body: unknown) {
  const routes: Record<string, any> = {};
  const add = (p: string, ...f: any[]) => { routes[p] = f[f.length - 1]; };
  const { registerUnipileWebhookRoutes } = await import("./unipileWebhook");
  registerUnipileWebhookRoutes({ post: add, get: add, use: () => {} } as any);
  const res: any = { status: () => res, json: () => res, send: () => res };
  await routes[path]({ body, headers: {}, query: {} }, res);
}

describe("I4: an open a connected mailbox reports", () => {
  const TRACK = "/api/unipile/email-tracking-webhook";
  const sentAt = ago(1);
  const open = (over: Record<string, unknown> = {}) => hook(TRACK, { type: "mail_opened", tracking_id: "trk-1", date: new Date(sentAt.getTime() + 3_600_000).toISOString(), ...over });
  beforeEach(() => {
    rows("email_drafts").push({ id: 30, workspaceId: WS, sequenceId: 8, trackingToken: "trk-1", status: "sent", sentAt, lastOpenedAt: null, openCount: 0, machineOpenCount: 0, toLeadId: null });
  });
  const draft = () => row("email_drafts", 30);

  it("a mail scanner's fetch is kept apart from opens", async () => {
    await open({ user_agent: "Mozilla/5.0 (compatible; Barracuda Link Protection)" });
    expect(draft()).toMatchObject({ openCount: 0, machineOpenCount: 1, lastOpenedAt: null });
    expect(rows("email_tracking_events")).toMatchObject([{ draftId: 30, type: "open", isMachine: true }]);
    expect(h.bumps).toEqual([]);
  });
  it("a fetch the moment it was delivered is not an open either", async () => {
    await open({ date: new Date(sentAt.getTime() + 500).toISOString() });
    expect(draft()).toMatchObject({ openCount: 0, machineOpenCount: 1 });
  });
  it("a person's is, with or without the client named (control)", async () => {
    await open();
    expect(draft()).toMatchObject({ openCount: 1, machineOpenCount: 0, lastOpenedAt: new Date(sentAt.getTime() + 3_600_000) });
    await open({ user_agent: "Mozilla/5.0 (Windows NT 10.0) Outlook", date: new Date(sentAt.getTime() + 7_200_000).toISOString() });
    expect(draft().openCount).toBe(2);
    expect(h.bumps.map((b) => b[2])).toEqual(["totalOpened", "totalOpened"]);
  });
  it("our own pixel, which always sees the client, still reads a missing one as a machine", () => {
    expect(classifyOpen({ userAgent: null, msSinceSend: DAY })).toEqual({ machine: true, reason: "no_user_agent" });
    expect(classifyOpen({ userAgent: null, userAgentReported: false, msSinceSend: DAY }).machine).toBe(false);
  });
});

/* ─── I8 ────────────────────────────────────────────────────────────────── */

describe("I8: an out-of-office is not a reply in a number", () => {
  let n = 0;
  const reply = (over: Record<string, unknown>) => rows("email_replies").push({
    id: ++n, workspaceId: WS, draftId: null, campaignId: null, prospectQueueId: null, leadId: null, replyClass: null, receivedAt: ago(1), ...over,
  });
  const answered = (pq: number, replyClass: string | null) => {
    reply({ campaignId: 7, prospectQueueId: pq, replyClass });
    rows("are_signal_log").push({ id: rows("are_signal_log").length + 1, workspaceId: WS, campaignId: 7, prospectQueueId: pq, signalType: "email_reply", sentiment: "neutral", processedAt: ago(1) });
  };
  beforeEach(() => {
    n = 0;
    for (const pq of [501, 502, 503, 504]) {
      rows("prospect_queue").push({ id: pq, workspaceId: WS, campaignId: 7, email: `p${pq}@acme.example`, sourceType: "manual", sequenceStatus: "enrolled" });
      rows("are_execution_queue").push({ id: pq, workspaceId: WS, campaignId: 7, prospectQueueId: pq, stepIndex: 0, channel: "email", status: "sent", executedAt: ago(2), trackingToken: "t", openedAt: null });
    }
    answered(501, "out_of_office");
    answered(502, "willing_to_meet");
    // Away first, then wrote themselves.
    answered(503, "out_of_office");
    answered(503, "question");
    // Not read by the classifier yet: counted until something says otherwise.
    answered(504, null);
    for (const id of [30, 31, 32, 33]) {
      rows("email_drafts").push({ id, workspaceId: WS, sequenceId: 8, sequenceStepId: 1, stepIndex: 0, abVariantId: 90, status: "sent", createdByUserId: 1, openCount: 0, firstReplyAt: id === 32 ? null : ago(1), sentAt: ago(2) });
    }
    reply({ draftId: 30, replyClass: "out_of_office" });
    reply({ draftId: 31, replyClass: "question" });
    reply({ draftId: 33, replyClass: null });
  });

  it("only the people whose every reply was automatic are set aside", async () => {
    expect(await autoReplyOnlyPeople(h.db, WS, 7)).toEqual([501]);
    expect(await autoReplyOnlyPeople(h.db, OTHER)).toEqual([]);
  });
  it("one the classifier hasn't read yet counts: NULL <> 'x' is not true in MySQL", () => {
    // The fake calls it true, so this reads the condition itself.
    expect(new MySqlDialect().sqlToQuery(notAnAutoReply()).sql).toMatch(/`replyClass` is null or .*`replyClass` <> \?/);
  });
  it("campaign steps, the reply mix and the flow count three of the four", async () => {
    expect((await getAreStepStats(WS, { campaignId: 7 })).reduce((a, s) => a + s.replies, 0)).toBe(3);
    const flow = await getStepFunnel(WS, 7);
    const people = Object.entries(flow.members.nodes).filter(([k]) => /repl/i.test(k)).flatMap(([, v]) => v);
    expect(new Set(people)).toEqual(new Set([502, 503, 504]));
    expect((await getReplyMix(WS, { campaignId: 7 })).attributed).toBe(3);
  });
  it("a sequence's steps, its A/B test and the rep's rate count two of the three", async () => {
    expect((await getSequenceStepStats(WS, { sequenceId: 8 })).reduce((a, s) => a + s.replies, 0)).toBe(2);
    expect((await getSequenceAbVariantStats(WS, 8)).get(90)).toMatchObject({ sent: 4, replies: 2 });
    expect((await getRepPerformance(WS))[0]).toMatchObject({ userId: 1, sent: 4, replies: 2 });
  });
  it("the campaign's funnel leaves the auto-responder out", async () => {
    const { stages } = await getRevenueFunnel(WS, { campaignId: 7 });
    expect(stages.map((s) => [s.key, s.value]).slice(0, 3)).toEqual([["sourced", 4], ["contacted", 4], ["replied", 3]]);
  });
});
