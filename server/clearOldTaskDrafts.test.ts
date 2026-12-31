/**
 * Clearing old AI-drafted tasks, and what a dismissal means (2026-12-31).
 *
 * The Tasks page held 111 drafts more than 90 days old in one workspace and 120
 * in another. "Approve all" would have put every one in the queue as overdue,
 * and dismissing went one at a time. Worse, the Task Autopilot skipped only
 * people with a live task, so a dismissed suggestion was made again on the next
 * run, for one more AI call. Now one press dismisses the drafts older than 30
 * days, with an Undo, and a dismissed suggestion is left alone for 90. The Deal
 * Autopilot had the same fault: there a dismissal holds until something new
 * happens on the deal.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, asked: [] as string[], roles: {} as Record<number, string> };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./_core/llm", async (a) => ({
  ...(await a<typeof import("./_core/llm")>()),
  invokeLLM: async (p: any) => {
    h.asked.push(String(p.messages[0].content).match(/(?:Prospect|Deal): (\w+)/)![1]);
    return { choices: [{ message: { content: JSON.stringify({ type: "call", title: "Call them", nextStep: "Send the price", winProb: 40, risk: "", priority: "normal", dueInDays: 1, reasoning: "Warm", confidence: 70 }) } }] };
  },
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { runDealAutopilotForWorkspace } from "./services/dealAutopilot";
import { generateTasksForWorkspace } from "./services/taskAutopilot";
import { DISMISSED_SUGGESTION_DAYS } from "@shared/taskStatus";

const WS = 2, FOREIGN = 9, ME = 1;
const DAY = 86_400_000;
const ago = (d: number) => new Date(Date.now() - d * DAY);
const rows = (t: string) => h.db.rowsOf(t) as any[];
const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const tasksApi = (role = "rep") => {
  h.roles[WS] = role;
  return appRouter.createCaller({
    user: { id: ME, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
    req: { protocol: "https", headers: { "x-workspace-id": String(WS) } },
    res: { clearCookie: () => {} },
  } as unknown as TrpcContext).tasks;
};
const task = (id: number, o: Record<string, unknown> = {}) => rows("tasks").push({
  id, workspaceId: WS, title: `T${id}`, type: "social_touch", status: "draft", source: "ai", relatedType: "prospect", relatedId: id,
  ownerUserId: null, dueAt: ago(80), createdAt: ago(95), updatedAt: ago(95), ...o,
});
const statusOf = (id: number) => rows("tasks").find((t) => t.id === id).status;

beforeEach(() => {
  h.roles = {}; h.asked = [];
  h.db = makeSqlFakeDb({ roles: h.roles, wsId: () => WS });
});

describe("dismissing the old drafts", () => {
  it("takes the drafts older than 30 days, and nothing else", async () => {
    task(1); task(2, { createdAt: ago(31) });
    task(3, { createdAt: ago(29) });          // still recent
    task(4, { status: "open" });              // somebody's task
    task(5, { workspaceId: FOREIGN });
    task(6, { status: "done" });
    expect(await tasksApi().dismissOldDrafts()).toEqual({ ids: [1, 2] });
    expect([1, 2, 3, 4, 5, 6].map(statusOf)).toEqual(["cancelled", "cancelled", "draft", "open", "draft", "done"]);
    expect(await tasksApi().dismissOldDrafts()).toEqual({ ids: [] });
  });

  it("Undo puts them back for review, and touches nothing that was not a dismissed AI draft here", async () => {
    task(1); task(2);
    task(3, { status: "cancelled", source: "manual" });     // a person's own cancelled task
    task(4, { status: "cancelled", workspaceId: FOREIGN });
    task(5, { status: "open" });
    const { ids } = await tasksApi().dismissOldDrafts();
    rows("tasks").find((t) => t.id === 2).status = "open"; // reopened by a colleague meanwhile
    expect(await tasksApi().restoreDrafts({ ids: [...ids, 3, 4, 5] })).toEqual({ restored: 1 });
    expect([1, 2, 3, 4, 5].map(statusOf)).toEqual(["draft", "open", "cancelled", "cancelled", "open"]);
  });

  it("is not for someone who can only view", async () => {
    task(1);
    await expect(tasksApi("viewer").dismissOldDrafts()).rejects.toThrow();
    await expect(tasksApi("viewer").restoreDrafts({ ids: [1] })).rejects.toThrow();
    expect(statusOf(1)).toBe("draft");
  });
});

describe("the autopilot after a dismissal", () => {
  const person = (id: number, firstName: string) => rows("prospects").push({
    id, workspaceId: WS, firstName, lastName: "Test", title: "Director", company: "Example", verificationStatus: null, confidenceScore: 90 - id, updatedAt: new Date(),
  });

  it("leaves that person alone for 90 days, then may suggest again", async () => {
    person(1, "Dismissed"); person(2, "Longago"); person(3, "Done"); person(4, "Manual"); person(5, "Fresh");
    task(11, { relatedId: 1, status: "cancelled", updatedAt: ago(DISMISSED_SUGGESTION_DAYS - 1) });
    task(12, { relatedId: 2, status: "cancelled", updatedAt: ago(DISMISSED_SUGGESTION_DAYS + 1) });
    task(13, { relatedId: 3, status: "done", updatedAt: ago(1) });                        // done is not a no
    task(14, { relatedId: 4, status: "cancelled", source: "manual", updatedAt: ago(1) }); // their own task, not a suggestion
    const r = await generateTasksForWorkspace(WS, { mode: "approval", limit: 10 });
    expect(h.asked).toEqual(["Longago", "Done", "Manual", "Fresh"]);
    expect(r).toMatchObject({ created: 4, skipped: 1 });
  });

  it("so clearing old drafts asks the AI for nothing", async () => {
    for (let i = 1; i <= 5; i++) { person(i, `P${i}`); task(100 + i, { relatedId: i }); }
    // As MySQL does: a changed row's updatedAt is the moment of the change.
    const { ids } = await tasksApi().dismissOldDrafts();
    for (const t of rows("tasks")) if (ids.includes(t.id)) t.updatedAt = new Date();
    expect(await generateTasksForWorkspace(WS, { mode: "auto", limit: 25 })).toMatchObject({ created: 0, skipped: 5 });
    expect(h.asked).toEqual([]);
  });

  it("a live task still keeps the autopilot away, another workspace's does not", async () => {
    person(1, "Busy"); person(2, "Free");
    task(21, { relatedId: 1, status: "snoozed" });
    task(22, { relatedId: 2, status: "open", workspaceId: FOREIGN });
    await generateTasksForWorkspace(WS, { mode: "approval", limit: 10 });
    expect(h.asked).toEqual(["Free"]);
  });
});

describe("the Deal Autopilot after a dismissal", () => {
  const deal = (id: number, name: string, touchedDaysAgo: number | null = 60) => rows("opportunities").push({
    id, workspaceId: WS, name, stage: "discovery", value: "100", winProb: 20, nextStep: "Old step", lastActivityAt: touchedDaysAgo == null ? null : ago(touchedDaysAgo), updatedAt: ago(9), ownerUserId: ME,
  });
  const dismissedDraft = (id: number, relatedId: number, days: number, o: Record<string, unknown> = {}) =>
    task(id, { relatedType: "opportunity", relatedId, status: "cancelled", updatedAt: ago(days), ...o });

  it("on Approve, leaves the deal until something happens on it or 90 days pass", async () => {
    deal(1, "Quiet"); dismissedDraft(11, 1, 5);
    deal(2, "Moved"); dismissedDraft(12, 2, 5);
    rows("activities").push({ id: 1, workspaceId: WS, type: "call", relatedType: "opportunity", relatedId: 2, occurredAt: ago(2) });
    deal(3, "Longago", null); dismissedDraft(13, 3, DISMISSED_SUGGESTION_DAYS + 1);
    deal(4, "Nevertouched", null); dismissedDraft(14, 4, 5);
    deal(5, "Manual"); dismissedDraft(15, 5, 5, { source: "manual" });
    deal(6, "Elsewhere"); dismissedDraft(16, 6, 5, { workspaceId: FOREIGN });
    await runDealAutopilotForWorkspace(WS, "approval", 10);
    expect([...h.asked].sort()).toEqual(["Elsewhere", "Longago", "Manual", "Moved"]);
  });

  it("and a dismissed deal does not keep another one off the list", async () => {
    deal(1, "Quiet", 60); dismissedDraft(11, 1, 5);
    deal(2, "Next", 30);
    expect(await runDealAutopilotForWorkspace(WS, "approval", 1)).toEqual({ analyzed: 1, tasksCreated: 1 });
    expect(h.asked).toEqual(["Next"]);
  });

  it("on Auto, keeps the deal's own odds current but files no new task", async () => {
    deal(1, "Quiet"); dismissedDraft(11, 1, 5);
    deal(2, "Other");
    expect(await runDealAutopilotForWorkspace(WS, "auto", 10)).toEqual({ analyzed: 2, tasksCreated: 1 });
    expect(rows("opportunities")[0]).toMatchObject({ nextStep: "Send the price", winProb: 40 });
    expect(rows("tasks").filter((t) => t.status === "open").map((t) => t.relatedId)).toEqual([2]);
  });
});

describe("the page", () => {
  const page = read("client/src/pages/usip/TasksV2.tsx");
  const section = page.slice(page.indexOf("{/* AI drafts to review */}"), page.indexOf("{/* Queue */}"));

  it("offers it only when there are old ones, asks first, and says where they go", () => {
    expect(section).toContain("{oldDrafts > 0 && (");
    expect(section).toContain("}, () => dismissOld.mutate())}>");
    expect(section).toContain("Nothing is sent. They are kept as dismissed in the All view");
    expect(section).toContain("flex flex-wrap items-center justify-between gap-2"); // two buttons wrap on a phone
    // The All view lists every status; Done lists only finished ones.
    expect(page).toContain('scoped.filter((t) => t.status === "done")');
    expect(page).toContain("const allRows = useMemo(() => [...scoped].sort(byDue), [scoped]);");
  });

  it("can be undone from the message", () => {
    expect(page).toContain('action: { label: "Undo", onClick: () => restoreDrafts.mutate({ ids: r.ids }) }');
  });
});
