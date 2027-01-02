/**
 * Home's This week (owner, 2027-01-01: "I also like the This Week view").
 *
 *   1. the days: Monday first, and a task typed with its day in it
 *   2. what needs somebody, on the workspace's day it is for
 *   3. one person's, or everybody's for who may look at everybody's tasks
 *   4. meetings, and the ones nobody has said anything about since
 *   5. what was done and what moved
 *   6. the page: groups by day, the words of each week, and who sees whose
 *   7. where it opens from, and that it follows what is done to a task
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Router } from "wouter";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, screen: { role: "rep", week: undefined as any, asked: [] as any[], waiting: [] as any[], quiet: [] as any[] } };
});
/** The page's reads, as it is given them; every other one is idle. */
vi.mock("@/lib/trpc", () => {
  const idle: any = new Proxy(() => idle, { get: (_t, k) => (k === "useQuery" ? () => ({ data: undefined }) : k === "useMutation" ? () => ({ mutate: () => {}, isPending: false }) : k === "useUtils" ? () => idle : idle) });
  const given = (data: () => unknown) => ({ useQuery: (input: any) => { h.screen.asked.push(input); return { data: data(), isError: false }; } });
  const reads: Record<string, any> = {
    week: { get: given(() => h.screen.week) },
    team: { list: { useQuery: () => ({ data: [{ userId: 20, name: "Ada Example" }, { userId: 21, name: "Bo Books" }, { userId: 22, name: "Gone Now", deactivatedAt: "2026-01-01" }] }) } },
    conversations: { waitingOnYou: given(() => h.screen.waiting) },
    relationshipHealth: { goingQuiet: given(() => h.screen.quiet), putAwayCheckIn: idle, bringBackCheckIn: idle },
  };
  return { trpc: new Proxy({}, { get: (_t, k) => reads[k as string] ?? idle[k as string] }) };
});
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: 20, name: "Ada Example" } }) }));
vi.mock("@/hooks/useWorkspaceRole", () => ({ useWorkspaceRole: () => ({ isManager: h.screen.role !== "rep", isAdmin: false }) }));
vi.mock("@/lib/stageLabels", () => ({ useStageLabel: () => (k: string) => `<${k}>` }));
vi.mock("@/components/usip/Shell", () => ({
  QueryError: ({ message }: any) => createElement("p", null, message),
  StatCard: ({ label, value, hint, tone }: any) => createElement("dl", { "data-tone": tone }, `${label}: ${value} (${hint})`),
}));
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { buildWeek, LATE_SHOWN } from "./services/thisWeek";
import { groupsOf, ThisWeekView } from "../client/src/components/usip/home/ThisWeekView";
import { HOME_CHOICES, resolveHomeView } from "../client/src/lib/homeChoice";
import { addDays, readQuickTask, weekdayOf, weekLabel, weekOf, weekTitle } from "@shared/week";

/** A workspace of its own, so the remembered time zone is this file's. */
const WS = 8123, OTHER = 8124, ME = 20, BO = 21;
/** Wednesday, January 6, 2027, 10:30 in New York. */
const NOW = new Date("2027-01-06T15:30:00Z");
const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];
const caller = (userId = ME) => appRouter.createCaller({
  user: { id: userId, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const fresh = (role: string) => { h.db = makeSqlFakeDb({ roles: { [WS]: role }, wsId: () => WS }); rows("workspace_settings").push({ workspaceId: WS, timezone: "America/New_York" }); };

let nextId = 100;
const task = (title: string, dueAt: string | null, over: Record<string, unknown> = {}) => rows("tasks").push({
  id: nextId++, workspaceId: WS, title, type: "todo", priority: "normal", status: "open", dueAt: dueAt ? new Date(dueAt) : null, snoozedUntil: null, completedAt: null,
  ownerUserId: ME, relatedType: null, relatedId: null, createdAt: new Date("2026-12-01T00:00:00Z"), ...over,
});
const meeting = (title: string, at: string, over: Record<string, unknown> = {}) => rows("meetings").push({
  id: nextId++, workspaceId: WS, ownerUserId: ME, title, contactName: title, contactEmail: null, company: null, status: "scheduled", disposition: null, scheduledAt: new Date(at),
  durationMin: 30, meetingUrl: null, minutes: null, transcript: null, ...over,
});
const deal = (id: number, name: string, over: Record<string, unknown> = {}) => rows("opportunities").push({
  id, workspaceId: WS, name, ownerUserId: ME, pipelineId: null, stage: "discovery", value: "10.00", winProb: 20, forecastCategory: null, closeDate: null, stageEnteredAt: null, wonAt: null, lostAt: null,
  createdAt: new Date("2026-11-01T00:00:00Z"), updatedAt: new Date("2026-11-01T00:00:00Z"), ...over,
});
const week = (offset = 0, userId: number | null = ME) => buildWeek(h.db, WS, { offset, userId, now: NOW });
const list = (w: Awaited<ReturnType<typeof week>>) => w.items.map((i) => `${i.day}${i.late ? " late" : ""} ${i.kind}: ${i.title}`);

beforeEach(() => { nextId = 100; fresh("rep"); h.screen = { role: "rep", week: undefined, asked: [], waiting: [], quiet: [] }; });

describe("the days", () => {
  it("a week runs from Monday to Sunday, over a year's end too", () => {
    expect(weekOf("2027-01-01")).toMatchObject({ start: "2026-12-28", end: "2027-01-03" });
    expect(weekOf("2027-01-03").start).toBe("2026-12-28");
    expect(weekOf("2027-01-04").start).toBe("2027-01-04");
    expect(weekOf("2027-01-06", -1)).toMatchObject({ start: "2026-12-28", end: "2027-01-03" });
    expect(weekOf("2027-01-06", 1).days).toEqual(["2027-01-11", "2027-01-12", "2027-01-13", "2027-01-14", "2027-01-15", "2027-01-16", "2027-01-17"]);
    expect([weekdayOf("2027-01-04"), weekdayOf("2027-01-10")]).toEqual([0, 6]);
    // The days the clocks change are days like any other.
    expect(addDays("2027-03-13", 2)).toBe("2027-03-15");
    expect([weekTitle(0), weekTitle(1), weekTitle(-1), weekTitle(3), weekTitle(-2)]).toEqual(["This week", "Next week", "Last week", "In 3 weeks", "2 weeks ago"]);
    expect(weekLabel(weekOf("2027-01-01"), "2027-01-01")).toBe("Dec 28 – Jan 3");
    expect(weekLabel(weekOf("2026-06-10"), "2027-01-06")).toBe("Jun 8, 2026 – Jun 14, 2026");
  });

  it("a task is typed with its day at the end", () => {
    const say = (typed: string) => { const q = readQuickTask(typed, "2027-01-06"); return q && `${q.title} | ${q.day} | ${q.type}`; };
    expect(say("Call the bank friday")).toBe("Call the bank | 2027-01-08 | call");
    expect(say("Send the quote by tomorrow")).toBe("Send the quote | 2027-01-07 | todo");
    expect(say("email Pat on next monday")).toBe("email Pat | 2027-01-11 | email");
    expect(say("Water the plants wednesday")).toBe("Water the plants | 2027-01-06 | todo");
    expect(say("Check in next wednesday")).toBe("Check in | 2027-01-13 | todo");
    expect(say("Check in next week")).toBe("Check in | 2027-01-11 | todo");
    expect(say("Check in in 3 days")).toBe("Check in | 2027-01-09 | todo");
    expect(say("Renewal note, feb 28")).toBe("Renewal note | 2027-02-28 | todo");
    // A day that has gone by this year is next year's.
    expect(say("Renewal note 1/5")).toBe("Renewal note | 2028-01-05 | todo");
    expect(say("Prepare the county meeting today")).toBe("Prepare the county meeting | 2027-01-06 | meeting_prep");
  });

  it("without a day at its end it is what was typed, with no date", () => {
    const say = (typed: string) => readQuickTask(typed, "2027-01-06");
    expect(say("  ")).toBeNull();
    expect(say("Friday")).toMatchObject({ title: "Friday", day: null });
    expect(say("Move the friday call")).toMatchObject({ title: "Move the friday call", day: null });
    expect(say("Order 2/30")).toMatchObject({ title: "Order 2/30", day: null });
    expect(say("Ask whether they may")).toMatchObject({ title: "Ask whether they may", day: null });
  });
});

describe("what needs somebody", () => {
  it("is on the workspace's day it is for, with what slipped first", async () => {
    task("Slipped last week", "2027-01-01T04:59:59Z");
    task("Slipped on Monday", "2027-01-05T04:59:59Z");
    task("Due tonight", "2027-01-07T04:59:59Z", { relatedType: "account", relatedId: 5 });
    task("Friday morning", "2027-01-08T14:00:00Z", { priority: "high", type: "call" });
    // 11:59 PM on Sunday in New York is already Monday in UTC.
    task("Sunday night", "2027-01-11T04:59:59Z");
    task("Next Monday", "2027-01-12T04:59:59Z");
    task("Done already", "2027-01-07T04:59:59Z", { status: "done", completedAt: new Date("2027-01-05T15:00:00Z") });
    task("A draft", "2027-01-07T04:59:59Z", { status: "draft" });
    rows("accounts").push({ id: 5, workspaceId: WS, name: "Hillside High" });
    const w = await week();
    expect(list(w)).toEqual([
      "2026-12-31 late task: Slipped last week", "2027-01-04 late task: Slipped on Monday", "2027-01-06 task: Due tonight", "2027-01-08 task: Friday morning", "2027-01-10 task: Sunday night",
    ]);
    expect(w).toMatchObject({ today: "2027-01-06", current: true, timeZone: "America/New_York", userId: ME, lateTasks: 2 });
    expect(w.items[2]!.task).toMatchObject({ recordName: "Hillside High", recordGone: false, snoozed: false });
    expect(w.items[3]!.task).toMatchObject({ type: "call", priority: "high" });
    // Each is in one week: Sunday night's isn't in the next one too.
    expect(list(await week(1))).toEqual(["2027-01-11 task: Next Monday"]);
  });

  it("a snoozed one is for the day it comes back", async () => {
    task("Asleep until Thursday", "2027-01-05T04:59:59Z", { status: "snoozed", snoozedUntil: new Date("2027-01-07T14:00:00Z") });
    task("Asleep until next week", "2027-01-07T04:59:59Z", { status: "snoozed", snoozedUntil: new Date("2027-01-13T14:00:00Z") });
    const w = await week();
    expect(list(w)).toEqual(["2027-01-07 task: Asleep until Thursday"]);
    expect(w.items[0]!.task!.snoozed).toBe(true);
    expect(w.lateTasks).toBe(0);
    expect(list(await week(1))).toEqual(["2027-01-13 task: Asleep until next week"]);
  });

  it("another week holds only its own days: nothing late from before, and nothing undated", async () => {
    task("Slipped long ago", "2026-11-01T15:00:00Z");
    task("No date", null);
    task("Next Monday", "2027-01-12T04:59:59Z");
    const next = await week(1);
    expect(list(next)).toEqual(["2027-01-11 task: Next Monday"]);
    expect(next).toMatchObject({ current: false, lateTasks: 0, undated: { count: 0, tasks: [] }, after: [] });
    expect((await week()).undated).toMatchObject({ count: 1, tasks: [{ title: "No date" }] });
  });

  it("of a long list of late ones it shows the latest and counts them all", async () => {
    for (let i = 0; i < LATE_SHOWN + 12; i++) task(`Old ${i}`, new Date(Date.UTC(2026, 9, 1 + i, 15)).toISOString());
    const w = await week();
    expect(w.items).toHaveLength(LATE_SHOWN);
    expect(w.items[0]!.title).toBe("Old 12");
    expect(w.lateTasks).toBe(LATE_SHOWN + 12);
  });

  it("an open deal's close date, a signed agreement's end and a customer's review stand with the tasks", async () => {
    deal(1, "Library order", { closeDate: new Date("2027-01-08T00:00:00Z") });
    deal(2, "Should have closed", { closeDate: new Date("2026-12-30T00:00:00Z") });
    deal(3, "Forgotten", { closeDate: new Date("2026-10-01T00:00:00Z") });
    deal(4, "Won", { stage: "won", closeDate: new Date("2027-01-08T00:00:00Z"), wonAt: new Date("2027-01-05T15:00:00Z") });
    rows("agreements").push(
      { id: 31, workspaceId: WS, title: "Support terms", status: "signed", endDate: new Date("2027-01-10T00:00:00Z"), ownerUserId: ME, opportunityId: 1, accountId: 5 },
      { id: 32, workspaceId: WS, title: "Only a draft", status: "draft", endDate: new Date("2027-01-10T00:00:00Z"), ownerUserId: ME, opportunityId: null, accountId: 5 },
      // Its day is the day on the calendar, in every time zone: the Monday after.
      { id: 33, workspaceId: WS, title: "Ends next Monday", status: "signed", endDate: new Date("2027-01-11T00:00:00Z"), ownerUserId: ME, opportunityId: null, accountId: 5 },
    );
    rows("accounts").push({ id: 5, workspaceId: WS, name: "Hillside High" });
    rows("customers").push({ id: 7, workspaceId: WS, accountId: 5, cmUserId: ME });
    rows("qbrs").push({ id: 71, workspaceId: WS, customerId: 7, status: "scheduled", scheduledAt: new Date("2027-01-07T00:00:00Z") });
    const w = await week();
    expect(list(w)).toEqual([
      "2026-12-30 late deal: Should have closed", "2027-01-07 review: Hillside High", "2027-01-08 deal: Library order", "2027-01-10 agreement: Support terms",
    ]);
    expect(w.items.map((i) => i.href)).toEqual(["/opportunities/2", "/qbrs", "/opportunities/1", "/opportunities/1"]);
    expect((await week(1)).items.map((i) => i.href)).toEqual(["/accounts/5"]);
  });

  it("another workspace's are never there", async () => {
    task("Theirs", "2027-01-07T04:59:59Z", { workspaceId: OTHER });
    meeting("Their meeting", "2027-01-07T15:00:00Z", { workspaceId: OTHER });
    deal(1, "Their deal", { workspaceId: OTHER, closeDate: new Date("2027-01-08T00:00:00Z") });
    rows("activities").push({ id: 1, workspaceId: OTHER, type: "call", actorUserId: ME, occurredAt: new Date("2027-01-05T15:00:00Z") });
    const w = await week(0, null);
    expect([w.items, w.meetings, w.done.calls]).toEqual([[], [], 0]);
  });
});

describe("whose week", () => {
  beforeEach(() => {
    const today = new Date();
    task("Mine", null);
    task("Bo's", null, { ownerUserId: BO });
    task("Nobody's", null, { ownerUserId: null });
    task("Asleep too long", null, { status: "snoozed", snoozedUntil: new Date(today.getTime() - 3_600_000) });
  });
  const titles = async (who: number | null, userId = ME) => (await caller(userId).week.get({ offset: 0, who })).undated.tasks.map((t) => t.title).sort();

  it("a rep gets their own, whoever the address names", async () => {
    expect(await titles(null)).toEqual(["Asleep too long", "Mine"]);
    expect(await titles(BO)).toEqual(["Asleep too long", "Mine"]);
    expect(await titles(0)).toEqual(["Asleep too long", "Mine"]);
  });

  it("a manager gets their own unless they name somebody, or everybody", async () => {
    const before = rows("tasks");
    fresh("manager");
    rows("tasks").push(...before);
    expect(await titles(null)).toEqual(["Asleep too long", "Mine"]);
    expect(await titles(BO)).toEqual(["Bo's"]);
    expect(await titles(0)).toEqual(["Asleep too long", "Bo's", "Mine", "Nobody's"]);
  });

  it("a year each way, and no further", async () => {
    await expect(caller().week.get({ offset: 53 })).rejects.toThrow();
    expect((await caller().week.get({ offset: -52 })).current).toBe(false);
  });

  it("a snoozed task given another day is for that day", async () => {
    task("Later, then tomorrow", "2027-01-20T15:00:00Z", { status: "snoozed", snoozedUntil: new Date(Date.now() + 9 * 86_400_000) });
    const id = rows("tasks").at(-1).id;
    await caller().tasks.update({ id, patch: { title: "Only renamed" } });
    expect(rows("tasks").at(-1).status).toBe("snoozed");
    await caller().tasks.update({ id, patch: { dueAt: "2027-01-08" } });
    expect(rows("tasks").at(-1)).toMatchObject({ status: "open", snoozedUntil: null });
  });
});

describe("the meetings", () => {
  it("the week's, without one turned down or only proposed", async () => {
    meeting("Thursday call", "2027-01-07T19:00:00Z", { company: "Lakeside", meetingUrl: "https://meet.example/a" });
    meeting("Invited", "2027-01-08T19:00:00Z", { status: "invited" });
    meeting("Only proposed", "2027-01-08T19:00:00Z", { status: "proposed" });
    meeting("Cancelled", "2027-01-08T19:00:00Z", { status: "cancelled" });
    meeting("Dismissed", "2027-01-08T19:00:00Z", { disposition: "dismissed" });
    meeting("Bo's", "2027-01-08T19:00:00Z", { ownerUserId: BO });
    const w = await week();
    expect(w.meetings.map((m) => `${m.day} ${m.title}`)).toEqual(["2027-01-07 Thursday call", "2027-01-08 Invited"]);
    expect(w.meetings[0]).toMatchObject({ who: "Thursday call", company: "Lakeside", url: "https://meet.example/a" });
    expect((await week(0, null)).meetings).toHaveLength(3);
  });

  it("one gone by asks whether it took place, then for its notes, for two weeks", async () => {
    meeting("Nobody said", "2027-01-05T19:00:00Z");
    meeting("Took place", "2027-01-04T19:00:00Z", { status: "completed" });
    meeting("Written up", "2027-01-04T20:00:00Z", { status: "completed", minutes: "They liked it." });
    meeting("Still going on", "2027-01-06T15:00:00Z");
    meeting("A month ago", "2026-12-05T19:00:00Z");
    expect((await week()).after.map((m) => `${m.title}: ${m.ask}`)).toEqual(["Nobody said: went", "Took place: notes"]);
  });
});

describe("what was done and what moved", () => {
  it("counts the week's own, each to who did it", async () => {
    const did = (type: string, at: string, actorUserId: number | null = ME) => rows("activities").push({ id: nextId++, workspaceId: WS, type, actorUserId, occurredAt: new Date(at) });
    task("Finished", "2027-01-05T15:00:00Z", { status: "done", completedAt: new Date("2027-01-05T15:00:00Z") });
    task("Finished last week", "2026-12-30T15:00:00Z", { status: "done", completedAt: new Date("2026-12-30T15:00:00Z") });
    did("call", "2027-01-05T15:00:00Z"); did("call", "2027-01-06T15:00:00Z"); did("note", "2027-01-05T15:00:00Z"); did("call", "2027-01-05T15:00:00Z", BO);
    // Written by a machine, or last week: not theirs to count.
    did("call", "2027-01-05T15:00:00Z", null); did("meeting", "2027-01-01T15:00:00Z"); did("email", "2027-01-05T15:00:00Z");
    expect((await week()).done).toEqual({ tasks: 1, calls: 2, meetings: 0, notes: 1 });
    expect((await week(0, null)).done.calls).toBe(3);
  });

  it("says a deal that moved three times once, from where it stood to where it is", async () => {
    deal(1, "Moved on", { createdAt: new Date("2027-01-04T15:00:00Z") });
    deal(2, "There and back");
    deal(3, "Bo's", { ownerUserId: BO });
    deal(4, "Lost it", { stage: "lost", lostAt: new Date("2027-01-05T15:00:00Z") });
    const step = (opportunityId: number, fromStage: string | null, toStage: string, at: string) => rows("opportunity_stage_history").push({ id: nextId++, workspaceId: WS, opportunityId, fromStage, toStage, createdAt: new Date(at) });
    step(1, "discovery", "qualified", "2027-01-04T15:00:00Z"); step(1, "qualified", "proposal", "2027-01-05T15:00:00Z"); step(1, "proposal", "negotiation", "2027-01-06T15:00:00Z");
    step(2, "discovery", "qualified", "2027-01-04T15:00:00Z"); step(2, "qualified", "discovery", "2027-01-05T15:00:00Z");
    step(3, "discovery", "qualified", "2027-01-05T15:00:00Z");
    const { pipeline } = await week();
    expect(pipeline.moves.map((m) => `${m.name}: ${m.from} to ${m.to}`)).toEqual(["Moved on: discovery to negotiation"]);
    expect(pipeline).toMatchObject({ opened: 1, won: 0, lost: 1, more: 0 });
    expect((await week(0, null)).pipeline.moves.map((m) => m.name)).toEqual(["Moved on", "Bo's"]);
  });
});

describe("the page", () => {
  const show = (search = "") => renderToStaticMarkup(createElement(Router, { ssrPath: "/v2/home", ssrSearch: search } as any, createElement(ThisWeekView)));
  const words = (html: string) => html.replace(/<svg.*?<\/svg>/gs, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");

  it("groups this week by what to do first: the latest slip, today, tomorrow, later", async () => {
    for (const [t, d] of [["Old", "2026-12-20T15:00:00Z"], ["Yesterday", "2027-01-05T15:00:00Z"], ["Tonight", "2027-01-07T04:59:59Z"], ["Thursday", "2027-01-08T04:59:59Z"], ["Saturday", "2027-01-09T15:00:00Z"]] as const) task(t, d);
    const w = await week();
    expect(groupsOf(w.items, w).map((g) => `${g.label}: ${g.items.map((i) => i.title).join(", ")}`)).toEqual(["Overdue: Yesterday, Old", "Today: Tonight", "Tomorrow: Thursday", "Later this week: Saturday"]);
    const last = await week(-1);
    expect(groupsOf(last.items, last)).toEqual([]);
    expect(groupsOf([...w.items].filter((i) => !i.late), { ...w, current: false }).map((g) => g.label)).toEqual(["Wednesday, Jan 6", "Thursday, Jan 7", "Saturday, Jan 9"]);
  });

  it("shows the week: each thing with its day, its record and its buttons", async () => {
    task("Send the quote", "2027-01-05T15:00:00Z", { relatedType: "account", relatedId: 5, priority: "urgent" });
    task("Call the office", "2027-01-07T15:00:00Z");
    task("Someday", null);
    rows("accounts").push({ id: 5, workspaceId: WS, name: "Hillside High" });
    deal(1, "Library order", { closeDate: new Date("2027-01-08T00:00:00Z") });
    meeting("Spring order", "2027-01-08T19:00:00Z", { meetingUrl: "https://meet.example/a" });
    meeting("Bad link", "2027-01-08T20:00:00Z", { meetingUrl: "javascript:alert(1)" });
    h.screen.week = await week();
    h.screen.waiting = [{ id: 1, contactName: "Pat Example", subject: "Prices", accountName: "Lakeside" }];
    h.screen.quiet = [{ accountId: 9, accountName: "Riverbend", daysSinceTouch: 24, deal: { ownerUserId: ME } }, { accountId: 10, accountName: "Bo's company", daysSinceTouch: 30, deal: { ownerUserId: BO } }];
    const html = show();
    const text = words(html);
    expect(text).toContain("Overdue: 1 (past their day)");
    expect(text).toContain("To do this week: 2 (from today on)");
    expect(text).toMatch(/Send the quote Hillside High Was for Jan 5 Urgent/);
    expect(text).toMatch(/Call the office 10:00 AM/);
    expect(text).toMatch(/Library order Deal should close Friday/);
    expect(text).toMatch(/No date 1 Someday Do it today Done/);
    expect(html).toContain('aria-label="Mark “Send the quote” done"');
    expect(html).toContain('aria-label="Snooze, hand on or delete “Send the quote”"');
    expect(html).toContain('href="https://meet.example/a"');
    expect(html).not.toContain("javascript:");
    expect(text).toContain("Pat Example · Lakeside · Prices");
    expect(text).toContain("Riverbend · 24 days since the last contact");
    expect(html).toContain('aria-label="Snooze or delete the check-in with Riverbend"');
    // Somebody else's quiet company is theirs to write to.
    expect(text).not.toContain("Bo's company");
    expect(html).toContain('aria-label="Friday, Jan 8: 2 meetings, 1 thing to do"');
    // A deal isn't ticked off here; it opens.
    expect(html).not.toContain("Mark “Library order” done");
  });

  it("only who may look at everybody's tasks chooses whose week, and the address can't ask for it", async () => {
    h.screen.week = await week();
    expect(show("?who=21")).not.toContain("Whose week");
    expect(h.screen.asked[0]).toEqual({ offset: 0, who: null });
    h.screen = { ...h.screen, role: "manager", asked: [] };
    const html = show("?who=21&week=-1");
    expect(h.screen.asked[0]).toEqual({ offset: -1, who: BO });
    expect(words(html)).toContain("Mine Everybody's Bo Books");
    expect(html).not.toContain("Gone Now");
  });

  it("an address that makes no sense is this week", () => {
    for (const bad of ["?week=abc", "?week=99", "?week=1.5", "?who=me"]) { h.screen.asked = []; h.screen.role = "manager"; show(bad); expect(h.screen.asked[0]).toEqual({ offset: 0, who: null }); }
  });

  it("an empty week says so, and a week gone by says that", async () => {
    h.screen.week = await week();
    expect(words(show())).toContain("Nothing waiting this week.");
    h.screen.week = await week(-1);
    const text = words(show("?week=-1"));
    expect(text).toContain("Nothing was left open from that week.");
    expect(text).toContain("Nothing moved that week.");
    expect(text).not.toContain("Waiting for an answer");
  });

  it("late today names the hour, and a date with no hour is only its day", async () => {
    task("Nine o'clock", "2027-01-06T14:00:00Z");
    task("Some time today", "2027-01-07T04:59:59Z");
    h.screen.week = await week();
    const text = words(show());
    expect(text).toMatch(/Nine o'clock Was for 9:00 AM today/);
    expect(text).toMatch(/Some time today Today/);
  });
});

describe("where it opens from", () => {
  it("is Home's second view, which can be the one Velocity opens on", () => {
    expect(HOME_CHOICES.map((c) => c.tab)).toEqual(["Today", "This week", "Pipeline"]);
    expect(resolveHomeView("?view=week", null)).toBe("week");
    expect(resolveHomeView("", "week")).toBe("week");
    const home = read("client/src/pages/usip/Home.tsx");
    expect(home).toContain('const ThisWeekView = lazyChunk(() => import("@/components/usip/home/ThisWeekView")');
    expect(home.split('view === "week" ? (')[1]!.slice(0, 700)).toContain("<ThisWeekView />");
  });

  it("follows every change to a task", () => {
    const cache = read("client/src/lib/entityCache.ts");
    expect(cache.slice(cache.indexOf("export function invalidateTaskReads("), cache.indexOf("export function invalidateTaskReads(") + 260)).toContain("utils.week.invalidate(),");
    const page = read("client/src/components/usip/home/ThisWeekView.tsx");
    for (const done of ["tasks.complete", "tasks.setStatus", "tasks.update", "tasks.create"]) expect(page.split(`trpc.${done}.useMutation({`)[1]!.slice(0, 220), done).toContain("refresh()");
  });
});
