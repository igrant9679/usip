/**
 * Every new task belongs to somebody (2026-12-31).
 *
 * A rep sees only their own tasks (R72), and most automatic tasks were filed
 * with no owner: 476 of one workspace's 480 open AI tasks. A sequence's "call
 * them" step reached nobody's list, and a rep who approved an AI draft watched
 * it vanish. Now a task goes to whoever looks after the person or the sequence,
 * a draft nobody has becomes its approver's, and a task can be handed on.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./_core/workspaceArchive", async (a) => ({ ...(await a<typeof import("./_core/workspaceArchive")>()), archivedWorkspaceIds: async () => new Set<number>() }));
vi.mock("./services/sendWindow", async (a) => ({ ...(await a<typeof import("./services/sendWindow")>()), inSendWindow: async () => true }));
vi.mock("./services/outboundPause", async (a) => ({ ...(await a<typeof import("./services/outboundPause")>()), isOutboundPaused: async () => false, assertOutboundNotPaused: async () => {} }));
vi.mock("./_core/llm", async (a) => ({
  ...(await a<typeof import("./_core/llm")>()),
  invokeLLM: async () => ({ choices: [{ message: { content: JSON.stringify({ type: "call", title: "Call them", nextStep: "Send the price", winProb: 40, risk: "", priority: "normal", dueInDays: 1, reasoning: "Warm", confidence: 70 }) } }] }),
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { runDealAutopilotForWorkspace } from "./services/dealAutopilot";
import { maybeCreateJobChangeReengagement } from "./services/linkedinEnrichment/jobChangeReengagement";
import { prospectOwners } from "./services/prospectOwners";
import { generateTasksForWorkspace } from "./services/taskAutopilot";
import { pauseOnReply, processEnrollments } from "./sequenceEngine";

const WS = 2, FOREIGN = 9;
const OWNER = 20, REP = 21, REP2 = 22, GONE = 23;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const task = (id: number) => rows("tasks").find((t) => t.id === id);
const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");

const as = (userId: number) => appRouter.createCaller({
  user: rows("users").find((u) => u.id === userId),
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) }, socket: { remoteAddress: "127.0.0.1" } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);

const addTask = (id: number, o: Record<string, unknown> = {}) => rows("tasks").push({
  id, workspaceId: WS, title: `T${id}`, type: "follow_up", status: "draft", source: "ai", relatedType: "prospect", relatedId: id,
  ownerUserId: null, dueAt: new Date(), snoozedUntil: null, createdAt: new Date(), updatedAt: new Date(), ...o,
});
const addPerson = (id: number, o: Record<string, unknown> = {}) => rows("prospects").push({
  id, workspaceId: WS, firstName: `P${id}`, lastName: "Test", title: "Director", company: "Example", email: `p${id}@example.com`,
  verificationStatus: null, confidenceScore: 90 - id, linkedContactId: null, linkedLeadId: null, updatedAt: new Date(), ...o,
});

beforeEach(() => {
  h.db = makeSqlFakeDb({ realMembers: true });
  rows("workspaces").push(
    { id: WS, name: "Example", slug: "ex", ownerUserId: OWNER, archivedAt: null, plan: "trial" },
    { id: FOREIGN, name: "Other", slug: "ot", ownerUserId: 90, archivedAt: null, plan: "trial" },
  );
  for (const [i, [id, role, left]] of ([[OWNER, "admin"], [REP, "rep"], [REP2, "rep"], [GONE, "rep", true]] as [number, string, boolean?][]).entries()) {
    rows("users").push({ id, openId: `local:${id}`, name: `User ${id}`, email: `u${id}@example.com`, loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() });
    rows("workspace_members").push({ id: i + 1, workspaceId: WS, userId: id, role, deactivatedAt: left ? new Date() : null, lastActiveAt: new Date(), createdAt: new Date() });
  }
  rows("workspace_settings").push({ id: 1, workspaceId: WS, timezone: "UTC", jobChangeAutopilotMode: "approval", jobChangeAutopilotDailyCap: 25 });
});

describe("approving a draft", () => {
  it("gives one nobody has to the approver, so it stays in their list", async () => {
    addTask(1);
    await as(REP).tasks.approveDraft({ id: 1 });
    expect(task(1)).toMatchObject({ status: "open", ownerUserId: REP });
    expect((await as(REP).tasks.list({ mine: true })).map((t: any) => t.id)).toEqual([1]);
    expect(await as(REP2).tasks.list({ mine: true })).toEqual([]);
  });

  it("leaves one that has an owner with them", async () => {
    addTask(1, { ownerUserId: REP2 });
    await as(REP).tasks.approveDraft({ id: 1 });
    expect(task(1)).toMatchObject({ status: "open", ownerUserId: REP2 });
  });

  it("does the same for all of them at once, and touches only this workspace's drafts", async () => {
    addTask(1); addTask(2, { ownerUserId: REP2 }); addTask(3, { status: "open" }); addTask(4, { workspaceId: FOREIGN });
    expect(await as(REP).tasks.approveAllDrafts()).toEqual({ approved: 2 });
    expect([1, 2, 3, 4].map((id) => [task(id).status, task(id).ownerUserId])).toEqual([["open", REP], ["open", REP2], ["open", null], ["draft", null]]);
  });
});

describe("whose a new task is", () => {
  const contact = (id: number, ownerUserId: number | null, workspaceId = WS) => rows("contacts").push({ id, workspaceId, ownerUserId });
  const lead = (id: number, ownerUserId: number | null) => rows("leads").push({ id, workspaceId: WS, ownerUserId });
  const people = () => {
    contact(51, REP); contact(52, GONE); contact(53, null); contact(54, REP, FOREIGN);
    lead(61, REP2);
    addPerson(1, { linkedContactId: 51, linkedLeadId: 61 }); // the contact's owner first
    addPerson(2, { linkedLeadId: 61 });
    addPerson(3, { linkedContactId: 52, linkedLeadId: 61 }); // whoever had the contact has left
    addPerson(4, { linkedContactId: 52 });
    addPerson(5, { linkedContactId: 53 });
    addPerson(6, { linkedContactId: 54 });                   // another workspace's contact
    addPerson(7);
  };
  const byPerson = () => Object.fromEntries(rows("tasks").map((t) => [t.relatedId, t.ownerUserId]));

  it("the person's contact's owner, else their lead's, and only while they work here", async () => {
    people();
    expect([...(await prospectOwners(h.db, WS, rows("prospects"))).entries()]).toEqual([[1, REP], [2, REP2], [3, REP2]]);
    expect((await prospectOwners(h.db, WS, [])).size).toBe(0);
  });

  it("the nightly autopilot on Approve leaves the rest to the approver", async () => {
    people();
    await generateTasksForWorkspace(WS, { mode: "approval", limit: 10 });
    expect(byPerson()).toEqual({ 1: REP, 2: REP2, 3: REP2, 4: null, 5: null, 6: null, 7: null });
  });

  it("on Autonomous, where nobody approves, the rest go to the workspace's owner", async () => {
    people();
    await generateTasksForWorkspace(WS, { mode: "auto", limit: 10 });
    expect(byPerson()).toEqual({ 1: REP, 2: REP2, 3: REP2, 4: OWNER, 5: OWNER, 6: OWNER, 7: OWNER });
  });

  it("whoever presses Generate gets what they asked for", async () => {
    people();
    await as(REP2).tasks.generateDrafts({ limit: 10 });
    expect(new Set(Object.values(byPerson()))).toEqual(new Set([REP2]));
  });

  it("a deal's task follows the deal", async () => {
    const deal = (id: number, ownerUserId: number | null) => rows("opportunities").push({ id, workspaceId: WS, name: `D${id}`, stage: "discovery", value: "100", winProb: 20, nextStep: "x", lastActivityAt: null, updatedAt: new Date(), ownerUserId });
    deal(1, REP); deal(2, GONE); deal(3, null);
    await runDealAutopilotForWorkspace(WS, "approval", 10);
    expect(byPerson()).toEqual({ 1: REP, 2: null, 3: null });
    rows("tasks").length = 0;
    await runDealAutopilotForWorkspace(WS, "auto", 10);
    expect(byPerson()).toEqual({ 1: REP, 2: OWNER, 3: OWNER });
  });

  it("a job change goes to whoever looks after the person, or whoever pressed Re-engage", async () => {
    people();
    const moved = [{ fieldName: "current_company_name", changeType: "company_changed", priority: "high", label: "Company changed", oldValue: "OldCo", newValue: "NewCo" }] as any;
    await maybeCreateJobChangeReengagement(WS, 1, moved);
    await maybeCreateJobChangeReengagement(WS, 7, moved);
    expect(byPerson()).toEqual({ 1: REP, 7: null });
    rows("workspace_settings")[0].jobChangeAutopilotMode = "auto";
    await maybeCreateJobChangeReengagement(WS, 5, moved);
    expect(byPerson()[5]).toBe(OWNER);
    rows("prospect_linkedin_field_changes").push({ id: 1, workspaceId: WS, prospectId: 2, enrichmentId: 1, fieldName: "current_company_name", changeType: "company_changed", oldValue: "OldCo", newValue: "NewCo", detectedAt: new Date(), acknowledgedAt: null });
    await as(REP).linkedinEnrichment.reengage({ prospectId: 2 });
    expect(byPerson()[2]).toBe(REP);
  });
});

describe("a sequence's own tasks", () => {
  const sequence = (id: number, o: Record<string, unknown>) => {
    rows("sequences").push({
      id, workspaceId: WS, name: `S${id}`, status: "active", steps: [{ type: "task", taskTitle: "Call them" }], settings: { sendWindowStart: "00:00", sendWindowEnd: "23:59", skipWeekends: false },
      dailyCap: null, ownerUserId: null, assignedToUserId: null, createdAt: new Date(), updatedAt: new Date(), ...o,
    });
    rows("contacts").push({ id: 100 + id, workspaceId: WS, ownerUserId: null });
    rows("enrollments").push({ id, workspaceId: WS, sequenceId: id, contactId: 100 + id, leadId: null, prospectId: null, status: "active", currentStep: 0, startedAt: new Date(), nextActionAt: new Date(Date.now() - 60_000), resumeAt: null });
  };
  const bySequence = () => Object.fromEntries(rows("tasks").map((t) => [t.relatedId - 100, t.ownerUserId]));

  it("go to the rep it is assigned to, else its owner, else the workspace's owner", async () => {
    sequence(1, { ownerUserId: REP, assignedToUserId: REP2 });
    sequence(2, { ownerUserId: REP });
    sequence(3, { ownerUserId: GONE });
    sequence(4, {});
    await processEnrollments();
    expect(rows("tasks").map((t) => t.title)).toEqual(Array(4).fill("Call them"));
    expect(bySequence()).toEqual({ 1: REP2, 2: REP, 3: OWNER, 4: OWNER });
  });

  it("and so does the review task a reply files", async () => {
    sequence(1, { ownerUserId: REP, assignedToUserId: REP2 });
    sequence(2, {});
    await pauseOnReply(1, WS);
    await pauseOnReply(2, WS);
    expect(bySequence()).toEqual({ 1: REP2, 2: OWNER });
    expect(rows("enrollments").map((e) => e.status)).toEqual(["paused", "paused"]);
  });
});

describe("handing a task on", () => {
  const told = () => rows("notifications").map((n) => [n.userId, n.kind, n.title, n.relatedId]);

  it("moves it and tells its new owner", async () => {
    addTask(1, { status: "open", ownerUserId: REP });
    await as(REP).tasks.update({ id: 1, patch: { ownerUserId: REP2 } });
    expect(task(1).ownerUserId).toBe(REP2);
    expect(told()).toEqual([[REP2, "task_assigned", "Task assigned: T1", 1]]);
  });

  it("tells nobody when you take it yourself, when it was theirs already, or when something else changed", async () => {
    addTask(1, { status: "open" }); addTask(2, { status: "open", ownerUserId: REP2 });
    await as(REP).tasks.update({ id: 1, patch: { ownerUserId: REP } });
    await as(REP).tasks.update({ id: 2, patch: { ownerUserId: REP2, priority: "high" } });
    await as(REP).tasks.update({ id: 2, patch: { title: "New name" } });
    expect(task(2)).toMatchObject({ priority: "high", title: "New name", ownerUserId: REP2 });
    expect(told()).toEqual([]);
  });

  it("not to somebody who has left, and not another workspace's task", async () => {
    addTask(1, { status: "open", ownerUserId: REP }); addTask(2, { status: "open", workspaceId: FOREIGN });
    await expect(as(REP).tasks.update({ id: 1, patch: { ownerUserId: GONE } })).rejects.toThrow();
    await as(REP).tasks.update({ id: 2, patch: { ownerUserId: REP2 } });
    expect([task(1).ownerUserId, task(2).ownerUserId]).toEqual([REP, null]);
    expect(told()).toEqual([]);
  });
});

describe("several tasks at once", () => {
  const told = () => rows("notifications").map((n) => [n.userId, n.title]);
  const states = (...ids: number[]) => ids.map((id) => [task(id).status, task(id).ownerUserId]);
  const HOUR = 3_600_000;

  it("gives the ones still to do to one person, who is told once", async () => {
    addTask(1, { status: "open" }); addTask(2, { status: "snoozed", ownerUserId: REP, snoozedUntil: new Date(Date.now() + HOUR) });
    addTask(3, { status: "done", ownerUserId: REP }); addTask(4, { status: "draft" });
    addTask(5, { status: "open", workspaceId: FOREIGN }); addTask(6, { status: "open" });
    expect(await as(OWNER).tasks.giveMany({ ids: [1, 2, 3, 4, 5], ownerUserId: REP2 })).toEqual({ given: 2 });
    expect(states(1, 2, 3, 4, 5, 6)).toEqual([["open", REP2], ["snoozed", REP2], ["done", REP], ["draft", null], ["open", null], ["open", null]]);
    expect(told()).toEqual([[REP2, "2 tasks assigned to you"]]);
  });

  it("counts only the ones that change hands, names a single one, and never tells you about yourself", async () => {
    addTask(1, { status: "open", ownerUserId: REP2 }); addTask(2, { status: "open" });
    expect(await as(OWNER).tasks.giveMany({ ids: [1, 2], ownerUserId: REP2 })).toEqual({ given: 1 });
    expect(told()).toEqual([[REP2, "Task assigned: T2"]]);
    expect(await as(OWNER).tasks.giveMany({ ids: [1, 2], ownerUserId: REP2 })).toEqual({ given: 0 });
    expect(await as(OWNER).tasks.giveMany({ ids: [1, 2], ownerUserId: OWNER })).toEqual({ given: 2 });
    expect(told()).toHaveLength(1);
    await expect(as(OWNER).tasks.giveMany({ ids: [1], ownerUserId: GONE })).rejects.toThrow();
  });

  it("a rep hands on, closes and reopens only their own, as their list shows", async () => {
    addTask(1, { status: "open", ownerUserId: REP }); addTask(2, { status: "open", ownerUserId: REP2 }); addTask(3, { status: "open" });
    expect(await as(REP).tasks.cancelMany({ ids: [1, 2, 3] })).toEqual({ ids: [1] });
    expect(await as(REP2).tasks.reopenMany({ ids: [1] })).toEqual({ reopened: 0 });
    expect(await as(REP).tasks.reopenMany({ ids: [1] })).toEqual({ reopened: 1 });
    expect(await as(REP).tasks.giveMany({ ids: [1, 2, 3], ownerUserId: REP2 })).toEqual({ given: 1 });
    expect(states(1, 2, 3)).toEqual([["open", REP2], ["open", REP2], ["open", null]]);
  });

  it("cancels the ones still to do, and Undo puts each back as it was", async () => {
    addTask(1, { status: "open" }); addTask(2, { status: "snoozed", snoozedUntil: new Date(Date.now() + HOUR) });
    addTask(3, { status: "done" }); addTask(4, { status: "draft" }); addTask(5, { status: "open", workspaceId: FOREIGN }); addTask(6, { status: "cancelled" });
    addTask(7, { status: "cancelled", workspaceId: FOREIGN });
    const { ids } = await as(OWNER).tasks.cancelMany({ ids: [1, 2, 3, 4, 5, 6] });
    expect(ids).toEqual([1, 2]);
    expect([1, 2, 3, 4, 5].map((id) => task(id).status)).toEqual(["cancelled", "cancelled", "done", "draft", "open"]);
    expect(await as(OWNER).tasks.reopenMany({ ids: [...ids, 3, 5, 7] })).toEqual({ reopened: 2 });
    expect([1, 2, 3, 5, 6, 7].map((id) => task(id).status)).toEqual(["open", "snoozed", "done", "open", "cancelled", "cancelled"]);
    expect(await as(OWNER).tasks.cancelMany({ ids: [3] })).toEqual({ ids: [] });
  });
});

describe("the page", () => {
  const page = read("client/src/pages/usip/TasksV2.tsx");

  it("offers Give to in the task's menu, without the person who has it", () => {
    const menu = page.slice(page.indexOf('aria-label="Task actions"'), page.indexOf("Cancel task</DropdownMenuItem>"));
    expect(menu).toContain("Give to</DropdownMenuSubTrigger>");
    expect(menu).toContain("memberOpts.filter((m) => m.userId !== t.ownerUserId)");
    expect(menu).toContain("assign.mutate({ id: t.id, patch: { ownerUserId: m.userId } })");
  });

  it("acts on several at once only after a confirm, and Cancel can be undone", () => {
    const give = page.slice(page.indexOf("const askGive ="), page.indexOf("const askCancel ="));
    expect(give).toMatch(/confirmAction\(\{[\s\S]*\}, \(\) => giveMany\.mutate\(/);
    const cancel = page.slice(page.indexOf("const askCancel ="), page.indexOf("const askCancel =") + 900);
    expect(cancel).toMatch(/confirmAction\(\{[\s\S]*\}, \(\) => cancelMany\.mutate\(/);
    expect(page.split("giveMany.mutate(")).toHaveLength(2);
    // The ticked ones, and the ones whose record was deleted: both ask (2027-01-01).
    const gone = page.slice(page.indexOf("const askCancelGone ="), page.indexOf("const draftRows ="));
    expect(gone).toMatch(/confirmAction\(\{[\s\S]*\}, \(\) => \{\s+cancelMany\.mutate\(/);
    expect(page.split("cancelMany.mutate(")).toHaveLength(3);
    expect(page.slice(page.indexOf("const cancelMany ="), page.indexOf("const reopenMany ="))).toContain('{ label: "Undo", onClick: () => reopenMany.mutate({ ids: r.ids }) }');
  });

  it("ticks what the view and its filters list, never a closed task", () => {
    const tickable = page.slice(page.indexOf("const tickable ="), page.indexOf("const sel ="));
    expect(tickable).toContain('listed.filter((t) => t.status !== "done" && t.status !== "cancelled")');
    expect(tickable).toContain("[selecting, activeTasks, approvalIds, view, assigneeFilter, relTypeFilter, timezone]");
    // Called rather than mounted: a component declared in the page is remade on every render.
    expect(page).toContain("const queueRow = (t: Task) => {");
    expect(page).not.toContain("<QueueRow");
  });

  it("can take back a dismissed draft, since the autopilot then leaves the person alone for months", () => {
    const dismiss = page.slice(page.indexOf("const dismissDraft ="), page.indexOf("const restoreDrafts ="));
    expect(dismiss).toContain('action: { label: "Undo", onClick: () => restoreDrafts.mutate({ ids: [v.id] }) }');
  });

  it("says whose the approved drafts become", () => {
    expect(page).toContain("the ones nobody has yet become yours. Nothing is sent to anyone.");
  });
});
