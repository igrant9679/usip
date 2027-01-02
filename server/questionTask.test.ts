/**
 * A question stays open until it has its answer (2027-01-02).
 *
 * The step that files the task "Answer X's question" marked the reply handled
 * as well, so it left "Need an answer" unanswered and its draft was gone. Run
 * through the real routers and the reply Autopilot against the SQL-evaluating
 * fake; the model and the mail adapter are mocked, and the people are made up.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, cls: "follow_up_question", sent: [] as any[], dms: [] as any[] };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./_core/llm", async (a) => ({ ...(await a<typeof import("./_core/llm")>()), invokeLLM: async () => ({ choices: [{ message: { content: JSON.stringify({ replyClass: h.cls, sentiment: "neutral", confidence: 90, reasoning: "r", suggestedReply: "It costs ten a month.", returnsAt: "" }) } }] }) }));
vi.mock("./emailAdapter", async (a) => ({
  ...(await a<typeof import("./emailAdapter")>()),
  createEmailAdapter: () => ({ sendEmail: async (m: unknown) => { h.sent.push(m); return { messageId: "m1" }; } }),
}));
vi.mock("./sendLimits", async (a) => ({ ...(await a<typeof import("./sendLimits")>()), assertSendAllowed: async () => {} }));
vi.mock("./lib/unipile", async (a) => ({ ...(await a<typeof import("./lib/unipile")>()), sendMessage: async (m: unknown) => { h.dms.push(m); return { id: `d${h.dms.length}`, chatId: "c1" }; } }));
vi.mock("./services/linkedin/activityGate", async (a) => ({
  ...(await a<typeof import("./services/linkedin/activityGate")>()),
  checkLinkedInAction: async () => ({ allowed: true, reason: null, message: "ok" }), recordLinkedInAction: async () => {},
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { classifyAndHandleSocialMessage, runConversationAutopilotForWorkspace } from "./services/replyClassifier";
import { invalidateSendWindowCache } from "./services/sendWindow";
import { applyLabelFor, nextActionFor } from "../client/src/lib/replyNextAction";
import { taskReply } from "../client/src/lib/taskRecord";

const WS = 2, OTHER = 5, ME = 1;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const row = (t: string, id: number) => rows(t).find((r) => r.id === id);
const api = () => appRouter.createCaller({
  user: { id: ME, openId: "u", email: "ada@lender.example", name: "Ada Hill", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS), host: "app.example" } }, res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const read = (f: string) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");
const ask = (id: number, over: Record<string, unknown> = {}) => rows("email_replies").push({
  id, workspaceId: WS, sendingAccountId: 12, userId: ME, campaignId: 8, draftId: null, answersLogId: null, prospectId: null, prospectQueueId: null, contactId: null, leadId: null, accountId: null,
  fromEmail: "pat@pine.example", fromName: "Pat Moss", subject: "Our library", bodyText: "What does it cost?", messageId: `<r${id}@pine.example>`, inReplyTo: null, pausedEnrollmentIds: null, copyOf: null,
  replyClass: null, classifiedAt: null, suggestedReply: null, autoActionTaken: null, oooReturnsAt: null, receivedAt: new Date(Date.now() - 3_600_000), readAt: null, handledAt: null, handledBy: null, ...over,
});
const waits = (id: number) => row("email_replies", id).handledAt == null;
const waiting = async () => (await api().conversations.list({ filter: "unhandled" })).map((r: any) => r.id);
const auto = () => runConversationAutopilotForWorkspace(WS, "auto", 25);
const answerPat = () => api().mailbox.sendReply({ accountId: 12, threadId: "", to: "pat@pine.example", subject: "Re: Our library", bodyHtml: "<p>Ten a month.</p>", bodyText: "Ten a month." });

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { [WS]: "rep" }, wsId: () => WS });
  h.cls = "follow_up_question"; h.sent = []; h.dms = [];
  invalidateSendWindowCache();
  rows("users").push({ id: ME, name: "Ada Hill", email: "ada@lender.example", emailSignature: null });
  rows("sending_accounts").push({ id: 12, workspaceId: WS, name: "team", fromEmail: "team@lender.example", provider: "smtp", unipileAccountId: null, enabled: true, isDefault: true });
});

describe("a question by email", () => {
  it("on Auto gets its task, and goes on waiting with its draft", async () => {
    ask(1);
    expect(await auto()).toEqual({ classified: 1, actioned: 1 });
    expect(rows("tasks")).toMatchObject([{ title: "Answer Pat Moss's question", status: "open", priority: "high", source: "ai", autoSource: "reply:1" }]);
    expect(row("email_replies", 1)).toMatchObject({ replyClass: "follow_up_question", autoActionTaken: "task_created", suggestedReply: "It costs ten a month." });
    expect(waits(1)).toBe(true);
    expect(row("email_replies", 1).handledBy ?? null).toBeNull();
    expect(await waiting()).toEqual([1]);
    // The next run finds nothing left to sort, and files nothing twice.
    expect(await auto()).toEqual({ classified: 0, actioned: 0 });
    expect(rows("tasks")).toHaveLength(1);
  });

  it("the same when somebody presses the button, and once only", async () => {
    ask(1, { replyClass: "follow_up_question", classifiedAt: new Date() });
    expect(await api().conversations.applyAction({ id: 1 })).toEqual({ action: "task_created" });
    await api().conversations.applyAction({ id: 1 });
    expect(rows("tasks")).toHaveLength(1);
    expect(waits(1)).toBe(true);
  });

  it("a second question of theirs gets a task of its own", async () => {
    ask(1); ask(2, { subject: "One more thing" });
    await auto();
    expect(rows("tasks").map((t) => t.autoSource).sort()).toEqual(["reply:1", "reply:2"]);
  });

  it("what is dealt with by its step is still marked handled", async () => {
    for (const [i, cls] of ["not_interested", "unsubscribe", "person_referral"].entries()) {
      h.cls = cls;
      ask(i + 1, { fromEmail: `p${i}@pine.example` });
      await auto();
      expect(row("email_replies", i + 1), cls).toMatchObject({ handledBy: "ai" });
      expect(waits(i + 1), cls).toBe(false);
    }
  });
});

describe("the reply and its task close together", () => {
  beforeEach(async () => { ask(1); ask(2, { fromEmail: "kim@oak.example", fromName: "Kim Vale" }); await auto(); });
  const task = (reply: number) => rows("tasks").find((t) => t.autoSource === `reply:${reply}`);

  it("sending the answer finishes both, for them and nobody else", async () => {
    rows("tasks").push({ id: 90, workspaceId: OTHER, title: "Theirs", status: "open", source: "ai", autoSource: "reply:1" });
    await answerPat();
    expect(h.sent).toHaveLength(1);
    expect(waits(1)).toBe(false);
    expect(task(1)).toMatchObject({ status: "done" });
    expect(task(1).completedAt).toBeInstanceOf(Date);
    expect(waits(2)).toBe(true);
    expect(task(2).status).toBe("open");
    expect(row("tasks", 90).status).toBe("open");
  });

  it("so does marking it handled, also where the task was put off", async () => {
    task(1).status = "snoozed";
    await api().conversations.markHandled({ id: 1 });
    expect(task(1).status).toBe("done");
    expect(task(2).status).toBe("open");
  });

  it("a task somebody cancelled stays cancelled", async () => {
    task(1).status = "cancelled";
    await answerPat();
    expect(task(1).status).toBe("cancelled");
  });

  it("ticking the task off takes the reply from the list, on either button", async () => {
    await api().tasks.complete({ id: task(1).id });
    expect(row("email_replies", 1)).toMatchObject({ handledBy: "user" });
    expect(waits(1)).toBe(false);
    expect(waits(2)).toBe(true);
    await api().tasks.setStatus({ id: task(2).id, status: "done" });
    expect(waits(2)).toBe(false);
  });

  it("ticked by mistake and opened again, the question waits again", async () => {
    await api().tasks.complete({ id: task(1).id });
    await api().tasks.setStatus({ id: task(1).id, status: "open" });
    expect(waits(1)).toBe(true);
    expect(await waiting()).toContain(1);
  });

  it("a cancelled task leaves its question waiting, and reopening one brings back nothing that was answered", async () => {
    await api().tasks.setStatus({ id: task(1).id, status: "cancelled" });
    expect(waits(1)).toBe(true);
    await api().conversations.markHandled({ id: 1 });
    await api().tasks.setStatus({ id: task(1).id, status: "open" });
    expect(waits(1)).toBe(false);
  });

  it("a task never reaches a reply of another workspace", async () => {
    ask(7, { workspaceId: OTHER });
    rows("tasks").push({ id: 91, workspaceId: WS, title: "Odd", status: "open", source: "ai", autoSource: "reply:7" });
    await api().tasks.complete({ id: 91 });
    expect(row("tasks", 91).status).toBe("done");
    expect(waits(7)).toBe(true);
  });

  it("any other task changes no reply", async () => {
    rows("tasks").push({ id: 92, workspaceId: WS, title: "Call them", status: "open", source: "manual", autoSource: null, relatedId: 1 });
    await api().tasks.complete({ id: 92 });
    expect(waits(1) && waits(2)).toBe(true);
  });
});

describe("a question on LinkedIn", () => {
  const msg = (id: number, over: Record<string, unknown> = {}) => {
    const m = { id, workspaceId: WS, unipileAccountId: "acct-1", provider: "LINKEDIN", chatId: "c1", messageId: `x${id}`, direction: "inbound", senderName: "Pat Moss", senderProviderId: "p1", linkedContactId: null, linkedLeadId: null, text: "What does it cost?", replyClass: null, handledAt: null, readAt: null, ...over };
    rows("unipile_messages").push(m);
    return m;
  };
  beforeEach(() => { rows("unipile_accounts").push({ id: 1, workspaceId: WS, userId: ME, unipileAccountId: "acct-1", provider: "LINKEDIN", status: "OK" }); });
  const sort = (m: any) => classifyAndHandleSocialMessage(WS, m, ME, "auto", "chat");
  const open = (id: number) => row("unipile_messages", id).handledAt == null;

  it("waits beside its task, until somebody writes in that chat", async () => {
    await sort(msg(1)); await sort(msg(2, { chatId: "c2" }));
    expect(rows("tasks").map((t) => [t.title, t.autoSource])).toEqual([["Answer Pat Moss's LINKEDIN question", "message:1"], ["Answer Pat Moss's LINKEDIN question", "message:2"]]);
    expect(row("unipile_messages", 1)).toMatchObject({ autoActionTaken: "task_created" });
    expect(open(1) && open(2)).toBe(true);
    await api().unipile.sendMessage({ unipileAccountId: "acct-1", chatId: "c1", text: "Ten a month." });
    expect(h.dms).toHaveLength(1);
    expect([open(1), open(2)]).toEqual([false, true]);
    expect(rows("tasks").map((t) => t.status)).toEqual(["done", "open"]);
  });

  it("is dealt with by Mark handled, or by its task", async () => {
    await sort(msg(1)); await sort(msg(2));
    await api().conversations.markSocialHandled({ id: 1 });
    expect(rows("tasks").map((t) => t.status)).toEqual(["done", "open"]);
    await api().tasks.complete({ id: rows("tasks")[1].id });
    expect(open(2)).toBe(false);
    await api().tasks.setStatus({ id: rows("tasks")[1].id, status: "open" });
    expect(open(2)).toBe(true);
  });

  it("any other message is handled by its step, as before", async () => {
    h.cls = "not_interested";
    await sort(msg(1));
    expect(open(1)).toBe(false);
  });
});

describe("what the pages say", () => {
  const filed = { replyClass: "follow_up_question", classifiedAt: new Date(), handledAt: null, autoActionTaken: "task_created" };

  it("the next step is still to answer, and the task isn't offered twice", () => {
    expect(nextActionFor(filed)).toBe("Answer their question");
    expect(applyLabelFor(filed)).toBeNull();
    expect(applyLabelFor({ ...filed, autoActionTaken: null })).toBe("Create a task to answer");
    expect(nextActionFor({ ...filed, handledAt: new Date() })).toBe("Handled");
    expect(nextActionFor({ ...filed, replyClass: "person_referral" })).toBe("Done: task created");
  });

  it("the task opens the question, in Tasks and in This week", () => {
    expect(taskReply({ autoSource: "reply:31" })).toEqual({ href: "/v2/inbox?reply=31", label: "Open their question" });
    for (const other of ["message:31", "deal_autopilot", "reply:", "xreply:3", null, undefined]) expect(taskReply({ autoSource: other })).toBeNull();
    for (const f of ["client/src/pages/usip/TasksV2.tsx", "client/src/components/usip/home/ThisWeekView.tsx"]) {
      expect(read(f), f).toContain("<Link href={reply.href} className=");
      expect(read(f), f).toContain("{reply.label}</Link>");
    }
  });

  it("what moves with it is read again", () => {
    const cache = read("client/src/lib/entityCache.ts");
    const body = (fn: string) => cache.slice(cache.indexOf(`export function ${fn}(`)).split("\n}\n")[0];
    expect(body("invalidateSentEmailReads")).toContain("utils.tasks.invalidate()");
    expect(body("invalidateTaskReads")).toContain("utils.conversations.invalidate()");
    expect(read("client/src/pages/usip/ConversationsV2.tsx").match(/void invalidateTaskReads\(utils\)/g)).toHaveLength(3);
  });
});
