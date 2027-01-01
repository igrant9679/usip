/**
 * An answer to an email written by hand comes back to its writer (2027-01-01).
 *
 * Only campaign and sequence emails had a record their answers were matched
 * to. One somebody here wrote from a shared mailbox rang as "Email from", for
 * whoever watches that mailbox, and never stood under Replies. Run through the
 * real arrival code and routers against the SQL-evaluating fake. Nothing is
 * sent, the AI is mocked, and the people are made up.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import type { TrpcContext } from "./_core/context";

const LEFT = 99;
const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "c".repeat(64);
  return { db: null as any, cls: "follow_up_question", bells: [] as any[], booked: 0 };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./_core/activeMembers", async (a) => ({
  ...(await a<typeof import("./_core/activeMembers")>()),
  activeOwnerOrNull: async (_ws: number, u: number | null | undefined) => (u && u !== 99 ? u : null),
  workspaceNotifyUserId: async () => 3,
}));
vi.mock("./services/policyNotify", async (a) => ({ ...(await a<typeof import("./services/policyNotify")>()), notifyOrThrow: async (n: unknown) => { h.bells.push(n); } }));
vi.mock("./campaignCounters", async (a) => ({ ...(await a<typeof import("./campaignCounters")>()), bumpCampaignCounter: async () => {} }));
vi.mock("./routers/are/execution", async (a) => ({ ...(await a<typeof import("./routers/are/execution")>()), processSignal: async () => {} }));
vi.mock("./_core/llm", async (a) => ({
  ...(await a<typeof import("./_core/llm")>()),
  invokeLLM: async () => ({ choices: [{ message: { content: JSON.stringify({ replyClass: h.cls, sentiment: "neutral", confidence: 90, reasoning: "", suggestedReply: "Hi", returnsAt: "" }) } }] }),
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { processInboundReply } from "./inboundReplyPoller";
import { runConversationAutopilotForWorkspace } from "./services/replyClassifier";

const WS = 2, OTHER = 5, ADA = 1, BO = 9, DESK = 3, SHARED = 12, BOS_OWN = 14;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const api = (id = ADA) => appRouter.createCaller({
  user: { id, openId: `u${id}`, email: "ada@lender.example", name: "Ada Hill", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS), host: "app.example" } }, res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const read = (f: string) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");
const sent = (id: number, over: Record<string, unknown> = {}) => rows("email_log").push({
  id, workspaceId: WS, source: "mailbox", userId: BO, toEmail: "pat@pine.example", fromEmail: "team@lender.example", sendingAccountId: SHARED, draftId: null, campaignId: null, prospectQueueId: null,
  subject: "Our library", status: "sent", rfcMessageId: `<out${id}@lender.example>`, messageId: null, sentAt: new Date("2026-12-10T15:00:00Z"), ...over,
});
let n = 0;
const arrives = async (over: Partial<Parameters<typeof processInboundReply>[0]> = {}) => {
  await processInboundReply({
    workspaceId: WS, sendingAccountId: SHARED, userId: undefined, fromEmail: "pat@pine.example", fromName: "Pat Moss", subject: "Re: Our library",
    bodyText: "Yes, tell me more.", bodyHtml: "", messageId: `<in${++n}@pine.example>`, inReplyTo: "<out1@lender.example>", references: "", receivedAt: new Date("2026-12-11T15:00:00Z"), ...over,
  } as Parameters<typeof processInboundReply>[0]);
  return rows("email_replies").at(-1);
};
const listed = async (input: Record<string, unknown> = {}, who = ADA) => (await api(who).conversations.list(input as never)) as any[];

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { [WS]: "rep" }, wsId: () => WS, realMembers: true });
  h.cls = "follow_up_question";
  h.bells = [];
  n = 0;
  rows("workspaces").push({ id: WS, name: "Lender", ownerUserId: ADA, archivedAt: null });
  rows("users").push({ id: ADA, name: "Ada Hill", email: "ada@lender.example" }, { id: BO, name: "Bo Reed", email: "bo@lender.example" });
  rows("workspace_members").push({ id: 900, workspaceId: WS, userId: ADA, role: "rep", deactivatedAt: null, notifEmail: null }, { id: 901, workspaceId: WS, userId: BO, role: "rep", deactivatedAt: null, notifEmail: "bo.reed@home.example" });
  rows("sending_accounts").push(
    { id: SHARED, workspaceId: WS, name: "Team", fromEmail: "team@lender.example", enabled: true, unipileAccountId: null },
    { id: BOS_OWN, workspaceId: WS, name: "Bo", fromEmail: "bo@lender.example", enabled: true, unipileAccountId: "U9" },
  );
});

describe("an answer to an email somebody here wrote by hand", () => {
  it("stands under Replies, says whose email it answers, and waits for an answer", async () => {
    sent(1);
    const r = await arrives();
    expect(r).toMatchObject({ answersLogId: 1, userId: BO, campaignId: null, draftId: null });
    const [row] = await listed();
    expect(row).toMatchObject({ id: r.id, writtenBy: { userId: BO, name: "Bo Reed" } });
    expect(await api().conversations.stats()).toMatchObject({ total: 1, unhandled: 1 });
    expect(await api().conversations.get({ id: r.id })).toMatchObject({ id: r.id });
    expect(await api().conversations.answering({ id: r.id })).toMatchObject({ to: "pat@pine.example", instead: null });
  });

  it("rings for its writer, as a reply; once the writer has left, for whoever did before", async () => {
    sent(1);
    sent(2, { userId: LEFT });
    await arrives();
    expect(h.bells).toMatchObject([{ userId: BO, event: "emailReply", title: "Reply from Pat Moss" }]);
    const r = await arrives({ inReplyTo: "<out2@lender.example>" });
    expect(h.bells[1]).toMatchObject({ userId: DESK, event: "emailReply" });
    expect(r.answersLogId).toBe(2);
    expect(r.userId ?? null).toBeNull();
  });

  it("is under Mine for its writer alone", async () => {
    sent(1);
    await arrives();
    expect(await listed({ mine: true }, BO)).toHaveLength(1);
    expect(await listed({ mine: true }, ADA)).toHaveLength(0);
  });

  it("the same for a proposal's email and a meeting's; not for a notice to a member, a test, or one from another workspace", async () => {
    for (const [i, source] of ["proposal", "meeting_proposal", "meeting_confirmation", "crm", "transactional", "test", "other"].entries()) sent(i + 1, { source });
    sent(20, { workspaceId: OTHER });
    for (const id of [1, 2, 3, 4, 5, 6, 7, 20]) await arrives({ inReplyTo: `<out${id}@lender.example>` });
    expect(rows("email_replies").map((r) => r.answersLogId ?? null)).toEqual([1, 2, 3, 4, null, null, null, null]);
    expect(h.bells.map((b) => b.event)).toEqual([...Array(4).fill("emailReply"), ...Array(4).fill("emailFromOthers")]);
  });

  it("an answer to somebody's own mailbox stays theirs: a reply on their bell, and on no list", async () => {
    sent(1, { sendingAccountId: BOS_OWN, fromEmail: "bo@lender.example" });
    const r = await arrives({ sendingAccountId: BOS_OWN, userId: BO });
    expect(r).toMatchObject({ answersLogId: null, userId: BO });
    expect(h.bells).toMatchObject([{ userId: BO, event: "emailReply", title: "Reply from Pat Moss" }]);
    expect(await listed()).toHaveLength(0);
  });

  it("a colleague's answer is no reply, from their work or their private address", async () => {
    sent(1);
    await arrives({ fromEmail: " Bo.Reed@Home.example" });
    expect(rows("email_replies").map((r) => r.answersLogId ?? null)).toEqual([null]);
    expect(h.bells.map((b) => b.event)).not.toContain("emailReply");
    expect(await listed()).toHaveLength(0);
  });

  it("isn't counted for an older sequence email to the same person", async () => {
    sent(1);
    rows("email_drafts").push({ id: 50, workspaceId: WS, toEmail: "pat@pine.example", status: "sent", sentAt: new Date("2026-11-01T15:00:00Z"), sequenceId: 4, enrollmentId: null, firstReplyAt: null, messageId: "<seq@lender.example>", trackingToken: null });
    expect(await arrives()).toMatchObject({ draftId: null, answersLogId: 1 });
    expect(rows("email_drafts")[0].firstReplyAt).toBeNull();
    // One that names nothing we sent still goes to the newest email to them.
    expect(await arrives({ inReplyTo: "" })).toMatchObject({ draftId: 50, answersLogId: null });
  });

  it("still stops the campaign they are in, and its writer is the one told", async () => {
    sent(1);
    rows("prospect_queue").push({ id: 70, workspaceId: WS, campaignId: 8, email: "pat@pine.example", sequenceStatus: "enrolled" });
    expect(await arrives()).toMatchObject({ campaignId: 8, prospectQueueId: 70, answersLogId: 1, userId: BO });
    expect(h.bells).toMatchObject([{ userId: BO, event: "emailReply" }]);
  });
});

describe("an answer from another address than the one we wrote to", () => {
  const inCampaign = () => rows("prospect_queue").push({ id: 70, workspaceId: WS, campaignId: 8, email: "pat@pine.example", sequenceStatus: "enrolled" });
  const inSequence = () => {
    rows("contacts").push({ id: 40, workspaceId: WS, firstName: "Pat", lastName: "Moss", email: "pat@pine.example" });
    rows("sequences").push({ id: 4, workspaceId: WS, name: "Hello", status: "active", exitConditions: null });
    rows("enrollments").push({ id: 60, workspaceId: WS, sequenceId: 4, contactId: 40, leadId: null, prospectId: null, status: "active", resumeAt: null });
  };

  it("stops the campaign and the sequence the first one is in", async () => {
    sent(1, { toEmail: " Pat@Pine.example " });
    inCampaign(); inSequence();
    // And what the address they answered from is in, as ever.
    rows("contacts").push({ id: 41, workspaceId: WS, firstName: "Pat", lastName: "Moss", email: "p.moss@home.example" });
    rows("enrollments").push({ id: 61, workspaceId: WS, sequenceId: 4, contactId: 41, leadId: null, prospectId: null, status: "active", resumeAt: null });
    expect(await arrives({ fromEmail: "p.moss@home.example" })).toMatchObject({ campaignId: 8, prospectQueueId: 70, answersLogId: 1 });
    expect(rows("prospect_queue")[0].sequenceStatus).toBe("replied");
    expect(rows("enrollments").map((e) => e.status)).toEqual(["paused", "paused"]);
  });

  it("not when it answers nothing we sent, nor for a colleague's answer", async () => {
    sent(1);
    inCampaign(); inSequence();
    await arrives({ fromEmail: "someone@home.example", inReplyTo: "" });
    await arrives({ fromEmail: "bo.reed@home.example" }); // a colleague, from home
    expect(rows("prospect_queue")[0].sequenceStatus).toBe("enrolled");
    expect(rows("enrollments")[0].status).toBe("active");
  });
});

describe("the reply autopilot", () => {
  const run = () => runConversationAutopilotForWorkspace(WS, "auto", 25);

  it("names what such an answer is, and leaves it to the person who is writing with them", async () => {
    sent(1);
    await arrives();
    expect(await run()).toEqual({ classified: 1, actioned: 0 });
    expect(rows("email_replies")[0]).toMatchObject({ replyClass: "follow_up_question", autoActionTaken: null });
    expect(rows("email_replies")[0].handledAt ?? null).toBeNull();
    expect(rows("tasks")).toHaveLength(0);
  });

  it("does carry out a request to be left alone", async () => {
    sent(1);
    await arrives();
    h.cls = "unsubscribe";
    expect(await run()).toEqual({ classified: 1, actioned: 1 });
    expect(rows("email_suppressions")).toMatchObject([{ email: "pat@pine.example", reason: "unsubscribe" }]);
  });

  it("does bring their sequence back when the answer is an away note", async () => {
    sent(1);
    rows("email_drafts").push({ id: 50, workspaceId: WS, toEmail: "pat@pine.example", status: "sent", sentAt: new Date("2026-11-01T15:00:00Z"), sequenceId: 4, enrollmentId: 60, messageId: "<seq@lender.example>", trackingToken: null });
    rows("contacts").push({ id: 40, workspaceId: WS, firstName: "Pat", lastName: "Moss", email: "pat@pine.example" });
    rows("sequences").push({ id: 4, workspaceId: WS, name: "Hello", status: "active", exitConditions: null });
    rows("enrollments").push({ id: 60, workspaceId: WS, sequenceId: 4, contactId: 40, leadId: null, prospectId: null, status: "active", resumeAt: null });
    await arrives();
    expect(rows("enrollments")[0].status).toBe("paused");
    h.cls = "out_of_office";
    expect(await run()).toEqual({ classified: 1, actioned: 1 });
    expect(rows("email_replies")[0]).toMatchObject({ answersLogId: 1, draftId: null, autoActionTaken: "ooo_snoozed" });
    expect(rows("enrollments")[0].resumeAt).toBeInstanceOf(Date);
  });

  it("acts on a campaign's reply as before", async () => {
    rows("prospect_queue").push({ id: 70, workspaceId: WS, campaignId: 8, email: "pat@pine.example", sequenceStatus: "enrolled" });
    await arrives({ inReplyTo: "" });
    expect(await run()).toEqual({ classified: 1, actioned: 1 });
  });
});

describe("the list", () => {
  it("says whose email it was on the row, one's own by name of \"your\"", () => {
    expect(read("client/src/pages/usip/ConversationsV2.tsx")).toContain("{r.writtenBy.userId === user?.id ? \"To your email\" : r.writtenBy.name ? `To ${r.writtenBy.name}'s email` : \"To an email from here\"}");
  });
});
