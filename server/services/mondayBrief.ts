/**
 * The Monday brief (MissionForge review section 5, step 6): last week's
 * numbers, relationships going quiet, this week's deadlines and each
 * person's top three. Worked out from the records without AI. It is put in
 * the email drafts for review, addressed to the person it is for, and never
 * sent by itself: the dial's Draft setting is the only automatic step.
 */
import { and, asc, eq, gte, inArray, isNull, lt, lte, or } from "drizzle-orm";
import { activities, agreements, emailDrafts, meetings, opportunities, tasks, users, workspaceMembers, workspaceSettings } from "../../drizzle/schema";
import { getDb } from "../db";
import { insertIdOf } from "../_core/insertId";
import { affectedRowsOf } from "../_core/claim";
import { workspaceNotifyUserId } from "../_core/activeMembers";
import { archivedWorkspaceIds } from "../_core/workspaceArchive";
import { getRevenueSettings } from "./workspaceRevenue";
import { closedIn, loadMetricDeals } from "./dealMetrics";
import { checkInsAway } from "./checkInHolds";
import { accountsWithOpenDeals, healthForAccounts } from "./relationshipHealth";
import { activeTaskStatuses } from "@shared/taskStatus";
import { heldMeetingStatuses } from "@shared/meetingStatus";
import { formatCalendarDate } from "@shared/calendarDate";
import { formatAmount } from "@shared/money";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
const DAY = 86_400_000;

export type MondayBrief = {
  weekOf: string;
  numbers: { wonCount: number; wonValue: number; newDeals: number; meetingsHeld: number; activities: number };
  quiet: Array<{ accountId: number; name: string; daysSinceTouch: number | null; dealName: string | null }>;
  deadlines: Array<{ kind: "task" | "deal" | "agreement"; id: number; title: string; due: Date }>;
  topThree: Array<{ userId: number; name: string; items: Array<{ taskId: number; title: string; due: Date | null }> }>;
};

const PRIORITY_RANK: Record<string, number> = { urgent: 0, high: 1, normal: 2, low: 3 };

export async function buildMondayBrief(db: Db, workspaceId: number, now = new Date()): Promise<MondayBrief> {
  const t = now.getTime();
  const lastWeek = { start: new Date(t - 7 * DAY), end: now };
  const nextWeek = new Date(t + 7 * DAY);

  const deals = await loadMetricDeals(db, workspaceId);
  const won = closedIn(deals, "won", lastWeek);
  const [newDeals, held, acts] = await Promise.all([
    db.select({ id: opportunities.id }).from(opportunities).where(and(eq(opportunities.workspaceId, workspaceId), gte(opportunities.createdAt, lastWeek.start), lt(opportunities.createdAt, lastWeek.end))),
    db.select({ id: meetings.id }).from(meetings).where(and(eq(meetings.workspaceId, workspaceId), inArray(meetings.status, heldMeetingStatuses()), gte(meetings.scheduledAt, lastWeek.start), lt(meetings.scheduledAt, lastWeek.end))),
    db.select({ id: activities.id }).from(activities).where(and(eq(activities.workspaceId, workspaceId), gte(activities.createdAt, lastWeek.start), lt(activities.createdAt, lastWeek.end))),
  ]);

  const health = await healthForAccounts(db, workspaceId, await accountsWithOpenDeals(db, workspaceId), t);
  const away = await checkInsAway(db, workspaceId, health, t);
  const quiet = health.filter((h) => h.quiet && !away.has(h.accountId))
    .sort((a, b) => (b.daysSinceTouch ?? 9999) - (a.daysSinceTouch ?? 9999))
    .slice(0, 8)
    .map((h) => ({ accountId: h.accountId, name: h.accountName, daysSinceTouch: h.daysSinceTouch, dealName: h.deal?.name ?? null }));

  const [dueTasks, closing, ending] = await Promise.all([
    db.select({ id: tasks.id, title: tasks.title, dueAt: tasks.dueAt }).from(tasks)
      .where(and(eq(tasks.workspaceId, workspaceId), inArray(tasks.status, activeTaskStatuses()), gte(tasks.dueAt, now), lt(tasks.dueAt, nextWeek))).orderBy(asc(tasks.dueAt)).limit(15),
    Promise.resolve(deals.filter((d) => d.status === "open" && d.closeDate && d.closeDate >= now && d.closeDate < nextWeek)),
    db.select({ id: agreements.id, title: agreements.title, endDate: agreements.endDate }).from(agreements)
      .where(and(eq(agreements.workspaceId, workspaceId), eq(agreements.status, "signed"), gte(agreements.endDate, now), lte(agreements.endDate, nextWeek))),
  ]);
  const deadlines: MondayBrief["deadlines"] = [
    ...dueTasks.map((r) => ({ kind: "task" as const, id: r.id, title: String(r.title ?? ""), due: new Date(r.dueAt as Date) })),
    ...closing.map((d) => ({ kind: "deal" as const, id: d.id, title: d.name, due: d.closeDate as Date })),
    ...ending.map((a) => ({ kind: "agreement" as const, id: a.id, title: String(a.title ?? ""), due: new Date(a.endDate as Date) })),
  ].sort((a, b) => a.due.getTime() - b.due.getTime());

  const memberRows = await db.select({ userId: workspaceMembers.userId }).from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), isNull(workspaceMembers.deactivatedAt)));
  const memberIds = [...new Set(memberRows.map((m) => m.userId))];
  const people = memberIds.length ? await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, memberIds)) : [];
  const members = memberIds.map((userId) => {
    const u = people.find((p) => p.id === userId);
    return { userId, name: u?.name ?? null, email: u?.email ?? null };
  });
  const open = memberIds.length
    ? await db.select({ id: tasks.id, title: tasks.title, dueAt: tasks.dueAt, priority: tasks.priority, ownerUserId: tasks.ownerUserId }).from(tasks)
        .where(and(eq(tasks.workspaceId, workspaceId), inArray(tasks.status, activeTaskStatuses()), inArray(tasks.ownerUserId, memberIds))).limit(2000)
    : [];
  const rank = (r: (typeof open)[number]) => [PRIORITY_RANK[String(r.priority)] ?? 2, r.dueAt ? new Date(r.dueAt).getTime() : Number.MAX_SAFE_INTEGER, r.id];
  const byRank = (a: (typeof open)[number], b: (typeof open)[number]) => {
    const x = rank(a), y = rank(b);
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
  };
  const topThree = members.map((m) => ({
    userId: m.userId, name: m.name || m.email || `Member ${m.userId}`,
    items: open.filter((r) => r.ownerUserId === m.userId).sort(byRank).slice(0, 3)
      .map((r) => ({ taskId: r.id, title: String(r.title ?? ""), due: r.dueAt ? new Date(r.dueAt) : null })),
  })).filter((p) => p.items.length);

  return {
    weekOf: new Date(t - 7 * DAY).toISOString().slice(0, 10),
    numbers: { wonCount: won.count, wonValue: won.value, newDeals: newDeals.length, meetingsHeld: held.length, activities: acts.length },
    quiet, deadlines, topThree,
  };
}

const day = (d: Date) => d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

/** The brief as a plain-text email. */
export function briefText(b: MondayBrief, currency = "USD"): { subject: string; body: string } {
  const lines: string[] = [];
  lines.push("Last week");
  lines.push(`- Won: ${b.numbers.wonCount} ${b.numbers.wonCount === 1 ? "deal" : "deals"}, ${formatAmount(b.numbers.wonValue, { currency })}`);
  lines.push(`- New deals: ${b.numbers.newDeals}`);
  lines.push(`- Meetings held: ${b.numbers.meetingsHeld}`);
  lines.push(`- Activities logged: ${b.numbers.activities}`);
  lines.push("");
  lines.push("Going quiet");
  if (!b.quiet.length) lines.push("- Nothing going quiet.");
  for (const q of b.quiet) lines.push(`- ${q.name}${q.dealName ? ` (${q.dealName})` : ""}: ${q.daysSinceTouch == null ? "no contact on record" : `${q.daysSinceTouch} days since the last contact`}`);
  lines.push("");
  lines.push("This week's deadlines");
  if (!b.deadlines.length) lines.push("- None.");
  for (const d of b.deadlines) lines.push(`- ${day(d.due)}: ${d.kind === "deal" ? "Deal closes: " : d.kind === "agreement" ? "Agreement ends: " : ""}${d.title}`);
  lines.push("");
  lines.push("Top three each");
  if (!b.topThree.length) lines.push("- No open tasks.");
  for (const p of b.topThree) {
    lines.push(`${p.name}`);
    for (const i of p.items) lines.push(`  - ${i.title}${i.due ? ` (due ${day(i.due)})` : ""}`);
  }
  return { subject: `Monday brief: week of ${formatCalendarDate(b.weekOf, "en-US")}`, body: lines.join("\n") };
}

/** Put the brief in the email drafts, to this person, for review. Never sends. */
export async function draftBriefTo(db: Db, workspaceId: number, userId: number, now = new Date(), currency = "USD"): Promise<number | null> {
  const [u] = await db.select({ email: users.email }).from(users).where(eq(users.id, userId)).limit(1);
  if (!u?.email) return null;
  const { subject, body } = briefText(await buildMondayBrief(db, workspaceId, now), currency);
  const ins = await db.insert(emailDrafts).values({
    workspaceId, subject, body, toEmail: u.email, status: "pending_review",
    aiGenerated: false, aiPrompt: "monday_brief", tone: "internal", createdByUserId: userId,
  } as never);
  return insertIdOf(ins);
}

/** Monday at 7am or later, in the workspace's own time zone. */
export function isMondayMorning(now: Date, timeZone: string): boolean {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", hour: "numeric", hourCycle: "h23" }).formatToParts(now);
  } catch {
    parts = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", hour: "numeric", hourCycle: "h23" }).formatToParts(now);
  }
  const wd = parts.find((p) => p.type === "weekday")?.value;
  const hour = Number(parts.find((p) => p.type === "hour")?.value);
  return wd === "Mon" && hour >= 7;
}

/**
 * The hourly run: each workspace whose brief is on Draft gets one on Monday
 * morning, to its owner (or its standing recipient if the owner has left),
 * claimed once a week so two processes never draft it twice.
 */
export async function runMondayBriefsAllWorkspaces(now = new Date()): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const rows = await db.select({ workspaceId: workspaceSettings.workspaceId }).from(workspaceSettings).where(eq(workspaceSettings.mondayBriefMode, "draft"));
  const archivedWs = await archivedWorkspaceIds();
  let drafted = 0;
  for (const { workspaceId } of rows) {
    if (archivedWs.has(workspaceId)) continue;
    const rs = await getRevenueSettings(workspaceId, now.getTime());
    if (!isMondayMorning(now, rs.timezone)) continue;
    const res = await db.update(workspaceSettings).set({ mondayBriefLastAt: now } as never).where(and(
      eq(workspaceSettings.workspaceId, workspaceId), eq(workspaceSettings.mondayBriefMode, "draft"),
      or(isNull(workspaceSettings.mondayBriefLastAt), lt(workspaceSettings.mondayBriefLastAt, new Date(now.getTime() - 6 * DAY))),
    ));
    if (affectedRowsOf(res) !== 1) continue;
    const to = await workspaceNotifyUserId(workspaceId);
    if (to == null) continue;
    if (await draftBriefTo(db, workspaceId, to, now, rs.currency).catch(() => null)) drafted++;
  }
  return drafted;
}
