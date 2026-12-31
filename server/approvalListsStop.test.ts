/**
 * Lists waiting for approval stop growing (2026-12-31).
 *
 * On Approve the Meeting Autopilot added ten proposals every midnight, and the
 * Task Autopilot up to 25 drafts a day, whether or not anyone had answered the
 * last ones. One workspace reached 61 proposals and another held 120 drafts,
 * each of them a model call. Both now stop at two days' worth and say so.
 * These run the two nightly jobs for real against the fake database.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, asked: 0, roles: {} as Record<number, string> };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./_core/llm", async (a) => ({
  ...(await a<typeof import("./_core/llm")>()),
  invokeLLM: async () => {
    h.asked++;
    return { choices: [{ message: { content: JSON.stringify({ type: "call", title: "Quick intro", inviteMessage: "Hello, would a short call help?", message: "Hello", priority: "normal", dueInDays: 1, reasoning: "Warm", confidence: 70 }) } }] };
  },
}));

import { approvalHold, approvalHoldLine, approvalQueueLimit, approvalRoom } from "@shared/approvalQueue";
import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { runMeetingAutopilotAllWorkspaces } from "./services/meetingScheduler";
import { runTaskAutopilotAllWorkspaces } from "./services/taskAutopilot";

const WS = 2, FOREIGN = 9, ME = 1;
const DAY = 86_400_000;
const ago = (d: number) => new Date(Date.now() - d * DAY);
const rows = (t: string) => h.db.rowsOf(t) as any[];
const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const api = () => {
  h.roles[WS] = "rep";
  return appRouter.createCaller({
    user: { id: ME, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
    req: { protocol: "https", headers: { "x-workspace-id": String(WS) } },
    res: { clearCookie: () => {} },
  } as unknown as TrpcContext);
};
const settings = (o: Record<string, unknown>) => rows("workspace_settings").push({
  id: 1, workspaceId: WS, timezone: "America/New_York", meetingAutopilotMode: "off", meetingAutopilotDailyCap: 3, meetingAutopilotLastRunAt: null, meetingProposalOwnerUserId: null,
  taskAutopilotMode: "off", taskAutopilotDailyCap: 3, taskAutopilotLastRunAt: null, autoTaskDailyCap: 25, ...o,
});
const setting = () => rows("workspace_settings")[0];
const people = (n: number) => { for (let i = 1; i <= n; i++) rows("prospects").push({
  id: i, workspaceId: WS, firstName: `P${i}`, lastName: "Sample", email: `p${i}@example.com`, emailStatus: "valid", title: "Director", company: "Sample Co", confidenceScore: 100 - i, verificationStatus: null, createdAt: ago(90), updatedAt: ago(90),
}); };
/** Old rows, so none counts toward today's cap. */
const proposal = (id: number, o: Record<string, unknown> = {}) => rows("meetings").push({
  id, workspaceId: WS, status: "proposed", source: "ai", relatedType: "prospect", relatedId: 1000 + id, contactEmail: `w${id}@example.com`, scheduledAt: null, proposedTimes: [], createdAt: ago(5), updatedAt: ago(5), ...o,
});
const draft = (id: number, o: Record<string, unknown> = {}) => rows("tasks").push({
  id, workspaceId: WS, title: `T${id}`, status: "draft", source: "ai", relatedType: "prospect", relatedId: 1000 + id, ownerUserId: null, dueAt: null, createdAt: ago(5), updatedAt: ago(5), ...o,
});
const fresh = (t: string) => rows(t).filter((r) => r.source === "ai" && r.relatedId < 1000).length;

beforeEach(() => {
  h.roles = {}; h.asked = 0;
  h.db = makeSqlFakeDb({ roles: h.roles, wsId: () => WS });
});

describe("the rule", () => {
  it("is two days' worth, on Approve only", () => {
    expect(approvalQueueLimit(10)).toBe(20);
    expect([0, 19, 20, 61].map((n) => approvalRoom(10, n))).toEqual([20, 1, 0, 0]);
    expect(approvalHold("approval", 10, 19)).toBeNull();
    expect(approvalHold("approval", 10, 20)).toEqual({ waiting: 20, limit: 20 });
    expect(approvalHold("auto", 10, 500)).toBeNull();
    expect(approvalHold("off", 10, 500)).toBeNull();
    expect(approvalHoldLine("proposals", { waiting: 61, limit: 20 })).toBe("61 proposals are waiting for an answer, so no more are added until fewer than 20 are left.");
  });
});

describe("meeting proposals", () => {
  it("a full list gets nothing new, asks the AI for nothing, and the run is still recorded", async () => {
    settings({ meetingAutopilotMode: "approval" }); people(8);
    for (let i = 1; i <= 6; i++) proposal(100 + i);
    expect(await runMeetingAutopilotAllWorkspaces()).toMatchObject({ proposed: 0 });
    expect(h.asked).toBe(0);
    expect(rows("meetings")).toHaveLength(6);
    expect(setting().meetingAutopilotLastRunAt).toBeInstanceOf(Date);
  });

  it("fills only the room that is left, and never more than a day's worth", async () => {
    settings({ meetingAutopilotMode: "approval" }); people(8);
    for (let i = 1; i <= 5; i++) proposal(100 + i);
    expect(await runMeetingAutopilotAllWorkspaces()).toMatchObject({ proposed: 1 });
    expect(fresh("meetings")).toBe(1);
  });

  it("an empty list gets the daily amount", async () => {
    settings({ meetingAutopilotMode: "approval" }); people(8);
    expect(await runMeetingAutopilotAllWorkspaces()).toMatchObject({ proposed: 3 });
  });

  it("only its own unanswered proposals count", async () => {
    settings({ meetingAutopilotMode: "approval" }); people(8);
    // A full list's worth of each, so counting any one of them would hold the run.
    const others: Record<string, unknown>[] = [{ status: "cancelled" }, { status: "invited" }, { source: "manual" }, { scheduledAt: new Date(Date.now() + DAY) }, { workspaceId: FOREIGN }];
    others.forEach((o, k) => { for (let i = 1; i <= 6; i++) proposal(100 + k * 10 + i, o); });
    expect(await runMeetingAutopilotAllWorkspaces()).toMatchObject({ proposed: 3 });
  });
});

describe("drafted tasks", () => {
  it("a full list gets nothing new and asks the AI for nothing", async () => {
    settings({ taskAutopilotMode: "approval" }); people(8);
    for (let i = 1; i <= 6; i++) draft(100 + i);
    expect(await runTaskAutopilotAllWorkspaces()).toMatchObject({ created: 0 });
    expect(h.asked).toBe(0);
    expect(setting().taskAutopilotLastRunAt).toBeInstanceOf(Date);
  });

  it("fills the room left, then carries on once some are answered", async () => {
    settings({ taskAutopilotMode: "approval" }); people(8);
    for (let i = 1; i <= 4; i++) draft(100 + i);
    expect(await runTaskAutopilotAllWorkspaces()).toMatchObject({ created: 2 });
    for (const t of rows("tasks")) { t.status = "open"; t.createdAt = ago(2); }
    expect(await runTaskAutopilotAllWorkspaces()).toMatchObject({ created: 3 });
  });

  it("Autonomous is not held by old drafts, and its own tasks are not drafts", async () => {
    settings({ taskAutopilotMode: "auto" }); people(8);
    for (let i = 1; i <= 30; i++) draft(100 + i);
    expect(await runTaskAutopilotAllWorkspaces()).toMatchObject({ created: 3 });
    expect(rows("tasks").filter((t) => t.relatedId < 1000).map((t) => t.status)).toEqual(["open", "open", "open"]);
  });
});

describe("the pages say so", () => {
  it("both settings reads carry the hold on Approve, and none otherwise", async () => {
    settings({ meetingAutopilotMode: "approval", taskAutopilotMode: "approval" });
    expect((await api().meetings.getAutopilotSettings()).hold).toBeNull();
    for (let i = 1; i <= 7; i++) { proposal(100 + i); draft(100 + i); }
    expect((await api().meetings.getAutopilotSettings()).hold).toEqual({ waiting: 7, limit: 6 });
    expect((await api().tasks.getAutopilotSettings()).hold).toEqual({ waiting: 7, limit: 6 });
    Object.assign(setting(), { meetingAutopilotMode: "auto", taskAutopilotMode: "off" });
    expect((await api().meetings.getAutopilotSettings()).hold).toBeNull();
    expect((await api().tasks.getAutopilotSettings()).hold).toBeNull();
  });

  it("Meetings, Tasks and the Autopilots page each show the line", () => {
    expect(read("client/src/pages/usip/MeetingsV2.tsx")).toContain('approvalHoldLine("proposals", autopilot.data.hold)');
    expect(read("client/src/pages/usip/TasksV2.tsx")).toContain('approvalHoldLine("drafts", autopilot.data.hold)');
    const page = read("client/src/pages/usip/WorkflowsV2.tsx");
    expect(page).toContain('approvalHoldLine("drafts", taskAp.data.hold)');
    expect(page).toContain('approvalHoldLine("proposals", meetAp.data.hold)');
    expect(page).toContain('{"hold" in a && a.hold && <div');
  });

  it("the buttons a person presses are not held", () => {
    const m = read("server/routers/meetings.ts"), t = read("server/routers/activities.ts");
    const find = m.slice(m.indexOf("generateProposals: repProcedure"), m.indexOf("updateProposal: repProcedure"));
    expect(find.length).toBeGreaterThan(300);
    expect(find).not.toMatch(/approvalRoom|proposalsWaiting|approvalHold/);
    expect(t).not.toContain("approvalRoom");
  });
});
