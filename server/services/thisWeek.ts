/**
 * This week (owner, 2027-01-01: "I also like the This Week view"): one
 * person's week, or everybody's, in one answer. What needs them by day
 * (tasks, deals that should close, agreements that run out, customer
 * reviews), the meetings, the meetings nobody has said anything about since,
 * what was done and what moved in the pipeline. Worked out from the records,
 * without AI; nothing here changes one.
 *
 * Days are the workspace's (getWorkspaceTimezone), Monday first. A deal's
 * close date and an agreement's end are days on the calendar and are never
 * moved by a time zone (shared/calendarDate).
 */
import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, lt, ne, or } from "drizzle-orm";
import { accounts, activities, agreements, customers, meetings, opportunities, opportunityStageHistory, qbrs, tasks } from "../../drizzle/schema";
import type { MySqlColumn } from "drizzle-orm/mysql-core";
import type { getDb } from "../db";
import { startOfCalendarDay } from "./calendarDeadline";
import { loadMetricDeals } from "./dealMetrics";
import { withTaskRecords } from "./taskRecords";
import { getWorkspaceTimezone } from "./workspaceTimezone";
import { zonedDayKey } from "@shared/availability";
import { storedToCalendarDate } from "@shared/calendarDate";
import { calendarMeetingStatuses, confirmedMeetingStatuses, DISMISSED_PROPOSAL, type MeetingStatus } from "@shared/meetingStatus";
import { OVER_AFTER_MS } from "@shared/pastMeetings";
import { taskDueState, WORKABLE_TASK_STATUSES } from "@shared/taskRules";
import { addDays, weekOf, type Week } from "@shared/week";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
const DAY = 86_400_000;

/** Of what slipped, the latest: a list from months ago would bury this week. The rest is counted. */
export const LATE_SHOWN = 50;
/** How long a meeting asks how it went, and for its notes. */
export const AFTER_MEETING_DAYS = 14;
const IN_A_WEEK = 400;
const MOVES_SHOWN = 12;

export type WeekItem = {
  kind: "task" | "deal" | "agreement" | "review";
  id: number;
  title: string;
  /** The day it is for ("2027-01-04"). */
  day: string;
  late: boolean;
  ownerUserId: number | null;
  /** Where it opens; a task's own record opens by `task`. */
  href: string | null;
  /** A task's own: what it is, how urgent, and its hour when it has one. */
  task: { type: string; priority: string; dueAt: Date; snoozed: boolean; relatedType: string | null; relatedId: number | null; recordName: string | null; recordGone: boolean; source: string; /** What filed it: a question's task names the reply. */ autoSource: string | null } | null;
};

export type WeekView = {
  week: Week;
  today: string;
  current: boolean;
  timeZone: string;
  /** Whose: one person's, or null for everybody's. */
  userId: number | null;
  items: WeekItem[];
  /** All the late tasks there are, of which `items` holds the latest. */
  lateTasks: number;
  undated: { count: number; tasks: Array<{ id: number; title: string; type: string; priority: string; ownerUserId: number | null; relatedType: string | null; relatedId: number | null; recordName: string | null; recordGone: boolean }> };
  meetings: Array<{ id: number; title: string; who: string | null; company: string | null; status: MeetingStatus; at: Date; day: string; minutes: number; url: string | null; ownerUserId: number | null }>;
  /** Gone by: `went` when nobody has said whether it took place, `notes` when it did and nothing was written down. */
  after: Array<{ id: number; title: string; who: string | null; at: Date; ask: "went" | "notes" }>;
  done: { tasks: number; calls: number; meetings: number; notes: number };
  pipeline: {
    opened: number; won: number; lost: number;
    moves: Array<{ id: number; name: string; pipelineId: number | null; from: string | null; to: string; at: Date }>;
    more: number;
  };
};

export async function buildWeek(db: Db, workspaceId: number, opts: { offset: number; userId: number | null; now?: Date }): Promise<WeekView> {
  const now = opts.now ?? new Date();
  const t = now.getTime();
  const { userId } = opts;
  const timeZone = await getWorkspaceTimezone(workspaceId, t);
  const today = zonedDayKey(timeZone, t);
  const week = weekOf(today, opts.offset);
  const current = opts.offset === 0;
  const from = startOfCalendarDay(week.start, timeZone)!;
  const to = startOfCalendarDay(addDays(week.end, 1), timeZone)!;
  const inWeek = new Set(week.days);
  const own = (col: MySqlColumn) => (userId == null ? undefined : eq(col, userId));

  const about = {
    id: tasks.id, title: tasks.title, type: tasks.type, priority: tasks.priority, status: tasks.status, dueAt: tasks.dueAt, snoozedUntil: tasks.snoozedUntil,
    ownerUserId: tasks.ownerUserId, relatedType: tasks.relatedType, relatedId: tasks.relatedId, source: tasks.source, autoSource: tasks.autoSource,
  };
  const mineTasks = and(eq(tasks.workspaceId, workspaceId), own(tasks.ownerUserId));
  const workable = inArray(tasks.status, [...WORKABLE_TASK_STATUSES]);
  // Snoozed, it is for the day it comes back, whatever day it was due.
  const falls = or(
    and(workable, gte(tasks.dueAt, from), lt(tasks.dueAt, to)),
    and(eq(tasks.status, "snoozed"), gte(tasks.snoozedUntil, from), lt(tasks.snoozedUntil, to)),
  );
  const slipped = and(mineTasks, workable, lt(tasks.dueAt, from));
  const undated = and(mineTasks, workable, isNull(tasks.dueAt));
  const mineMeetings = and(eq(meetings.workspaceId, workspaceId), own(meetings.ownerUserId), or(isNull(meetings.disposition), ne(meetings.disposition, DISMISSED_PROPOSAL)));
  const meetingCols = { id: meetings.id, title: meetings.title, contactName: meetings.contactName, contactEmail: meetings.contactEmail, company: meetings.company, status: meetings.status, scheduledAt: meetings.scheduledAt, durationMin: meetings.durationMin, meetingUrl: meetings.meetingUrl, ownerUserId: meetings.ownerUserId };
  const since = new Date(t - AFTER_MEETING_DAYS * DAY);

  const [due, late, [lateCount], noDay, [noDayCount], [doneTasks], booked, toSay, toWrite, logged, deals, ending, reviews, moved] = await Promise.all([
    db.select(about).from(tasks).where(and(mineTasks, falls)).orderBy(asc(tasks.dueAt), asc(tasks.id)).limit(IN_A_WEEK),
    current ? db.select(about).from(tasks).where(slipped).orderBy(desc(tasks.dueAt), desc(tasks.id)).limit(LATE_SHOWN) : [],
    current ? db.select({ n: count() }).from(tasks).where(slipped) : [{ n: 0 }],
    current ? db.select(about).from(tasks).where(undated).orderBy(desc(tasks.id)).limit(10) : [],
    current ? db.select({ n: count() }).from(tasks).where(undated) : [{ n: 0 }],
    db.select({ n: count() }).from(tasks).where(and(mineTasks, eq(tasks.status, "done"), gte(tasks.completedAt, from), lt(tasks.completedAt, to))),
    db.select(meetingCols).from(meetings)
      .where(and(mineMeetings, inArray(meetings.status, calendarMeetingStatuses()), gte(meetings.scheduledAt, from), lt(meetings.scheduledAt, to)))
      .orderBy(asc(meetings.scheduledAt)).limit(100),
    current ? db.select(meetingCols).from(meetings)
      .where(and(mineMeetings, inArray(meetings.status, confirmedMeetingStatuses()), gte(meetings.scheduledAt, since), lt(meetings.scheduledAt, new Date(t - OVER_AFTER_MS))))
      .orderBy(desc(meetings.scheduledAt)).limit(10) : [],
    current ? db.select(meetingCols).from(meetings)
      .where(and(mineMeetings, eq(meetings.status, "completed"), isNull(meetings.minutes), isNull(meetings.transcript), gte(meetings.scheduledAt, since), lt(meetings.scheduledAt, now)))
      .orderBy(desc(meetings.scheduledAt)).limit(10) : [],
    db.select({ type: activities.type, n: count() }).from(activities)
      .where(and(eq(activities.workspaceId, workspaceId), userId == null ? isNotNull(activities.actorUserId) : eq(activities.actorUserId, userId), inArray(activities.type, ["call", "meeting", "note"]), gte(activities.occurredAt, from), lt(activities.occurredAt, to)))
      .groupBy(activities.type),
    loadMetricDeals(db, workspaceId, { ownerUserId: userId }),
    db.select({ id: agreements.id, title: agreements.title, endDate: agreements.endDate, ownerUserId: agreements.ownerUserId, opportunityId: agreements.opportunityId, accountId: agreements.accountId }).from(agreements)
      .where(and(eq(agreements.workspaceId, workspaceId), eq(agreements.status, "signed"), own(agreements.ownerUserId), gte(agreements.endDate, new Date(from.getTime() - DAY)), lt(agreements.endDate, new Date(to.getTime() + DAY)))).limit(50),
    db.select({ id: qbrs.id, customerId: qbrs.customerId, scheduledAt: qbrs.scheduledAt, ownerUserId: customers.cmUserId, name: accounts.name }).from(qbrs)
      .innerJoin(customers, and(eq(customers.id, qbrs.customerId), eq(customers.workspaceId, workspaceId)))
      .innerJoin(accounts, and(eq(accounts.id, customers.accountId), eq(accounts.workspaceId, workspaceId)))
      .where(and(eq(qbrs.workspaceId, workspaceId), eq(qbrs.status, "scheduled"), own(customers.cmUserId), gte(qbrs.scheduledAt, new Date(from.getTime() - DAY)), lt(qbrs.scheduledAt, new Date(to.getTime() + DAY)))).limit(50),
    db.select({ id: opportunityStageHistory.id, dealId: opportunityStageHistory.opportunityId, from: opportunityStageHistory.fromStage, to: opportunityStageHistory.toStage, at: opportunityStageHistory.createdAt })
      .from(opportunityStageHistory)
      .where(and(eq(opportunityStageHistory.workspaceId, workspaceId), gte(opportunityStageHistory.createdAt, from), lt(opportunityStageHistory.createdAt, to)))
      .orderBy(asc(opportunityStageHistory.createdAt), asc(opportunityStageHistory.id)).limit(1000),
  ]);

  const named = await withTaskRecords(db, workspaceId, [...due, ...late]);
  const loose = await withTaskRecords(db, workspaceId, noDay);
  const items: WeekItem[] = named.flatMap((r) => {
    const snoozed = r.status === "snoozed";
    const when = snoozed ? r.snoozedUntil ?? r.dueAt : r.dueAt;
    if (!when) return [];
    return [{
      kind: "task" as const, id: r.id, title: r.title, day: zonedDayKey(timeZone, new Date(when).getTime()), ownerUserId: r.ownerUserId, href: null,
      late: !snoozed && taskDueState(r.dueAt, t, timeZone) === "overdue",
      task: { type: r.type, priority: r.priority, dueAt: new Date(when), snoozed, relatedType: r.relatedType, relatedId: r.relatedId, recordName: r.recordName, recordGone: r.recordGone, source: r.source, autoSource: r.autoSource },
    }];
  });
  for (const d of deals) {
    const day = d.status === "open" ? storedToCalendarDate(d.closeDate) : null;
    // A close date that has gone by is this week's question, for the two weeks it is news.
    if (day && (inWeek.has(day) || (current && day < week.start && day >= addDays(today, -AFTER_MEETING_DAYS)))) {
      items.push({ kind: "deal", id: d.id, title: d.name, day, late: day < today, ownerUserId: d.ownerUserId, href: `/opportunities/${d.id}`, task: null });
    }
  }
  for (const a of ending) {
    const day = storedToCalendarDate(a.endDate);
    if (day && inWeek.has(day)) items.push({ kind: "agreement", id: a.id, title: a.title, day, late: day < today, ownerUserId: a.ownerUserId, href: a.opportunityId ? `/opportunities/${a.opportunityId}` : a.accountId ? `/accounts/${a.accountId}` : null, task: null });
  }
  for (const q of reviews) {
    const day = storedToCalendarDate(q.scheduledAt);
    if (day && inWeek.has(day)) items.push({ kind: "review", id: q.id, title: q.name ?? "A customer", day, late: day < today, ownerUserId: q.ownerUserId, href: "/qbrs", task: null });
  }
  items.sort((a, b) => a.day.localeCompare(b.day) || (a.task?.dueAt.getTime() ?? 0) - (b.task?.dueAt.getTime() ?? 0) || a.id - b.id);

  const byId = new Map(deals.map((d) => [d.id, d]));
  // A deal that moved three times is said once: from where it stood to where it is.
  const moves = new Map<number, WeekView["pipeline"]["moves"][number]>();
  for (const m of moved) {
    const d = byId.get(m.dealId);
    if (!d) continue;
    const first = moves.get(d.id);
    moves.delete(d.id);
    moves.set(d.id, { id: d.id, name: d.name, pipelineId: d.pipelineId, from: first ? first.from : m.from, to: m.to, at: m.at });
  }
  const real = [...moves.values()].filter((m) => m.from !== m.to).reverse();
  const between = (d: Date | null) => !!d && d >= from && d < to;
  const n = (type: string) => Number(logged.find((l) => l.type === type)?.n ?? 0);
  const who = (m: { contactName: string | null; contactEmail: string | null }) => m.contactName?.trim() || m.contactEmail?.trim() || null;

  return {
    week, today, current, timeZone, userId, items,
    lateTasks: Number(lateCount?.n ?? 0) + items.filter((i) => i.kind === "task" && i.late && inWeek.has(i.day)).length,
    undated: {
      count: Number(noDayCount?.n ?? 0),
      tasks: loose.map((r) => ({ id: r.id, title: r.title, type: r.type, priority: r.priority, ownerUserId: r.ownerUserId, relatedType: r.relatedType, relatedId: r.relatedId, recordName: r.recordName, recordGone: r.recordGone })),
    },
    meetings: booked.map((m) => ({
      id: m.id, title: m.title, who: who(m), company: m.company, status: m.status as MeetingStatus, at: m.scheduledAt!, day: zonedDayKey(timeZone, m.scheduledAt!.getTime()),
      minutes: m.durationMin, url: m.meetingUrl, ownerUserId: m.ownerUserId,
    })),
    after: [
      ...toSay.map((m) => ({ id: m.id, title: m.title, who: who(m), at: m.scheduledAt!, ask: "went" as const })),
      ...toWrite.map((m) => ({ id: m.id, title: m.title, who: who(m), at: m.scheduledAt!, ask: "notes" as const })),
    ],
    done: { tasks: Number(doneTasks?.n ?? 0), calls: n("call"), meetings: n("meeting"), notes: n("note") },
    pipeline: {
      opened: deals.filter((d) => between(d.createdAt)).length,
      won: deals.filter((d) => d.status === "won" && between(d.wonAt)).length,
      lost: deals.filter((d) => d.status === "lost" && between(d.lostAt)).length,
      moves: real.slice(0, MOVES_SHOWN), more: Math.max(0, real.length - MOVES_SHOWN),
    },
  };
}
