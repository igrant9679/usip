/**
 * outsideHours.ts — switch sending outside business hours on and off, and say
 * what it would let go (see @shared/outsideHours for what it lifts).
 *
 * A sequence step that came due outside the sequence's hours is put off to
 * their next opening, so on a Saturday every due step says Monday. Switching
 * this on brings exactly those forward: the engine marks such a step with the
 * moment it chose (enrollments.heldForHoursUntil), and only while nextActionAt
 * is still that moment is it the hour that holds it. A wait somebody wrote
 * into the sequence carries no mark and keeps its day.
 */
import { and, count, eq, gt, lte } from "drizzle-orm";
import { areCampaigns, areExecutionQueue, enrollments, sequences, workspaceSettings } from "../../drizzle/schema";
import { getDb } from "../db";
import { recordAudit } from "../audit";
import { nextSendWindowOpening, isWithinSendWindow } from "@shared/sendWindow";
import type { OutsideHoursChoice } from "@shared/outsideHours";
import { getWorkspaceSendWindow, invalidateSendWindowCache, outsideHoursOn } from "./sendWindow";

const heldByTheHour = (workspaceId: number, now: Date) => and(
  eq(enrollments.workspaceId, workspaceId),
  eq(enrollments.status, "active"),
  gt(enrollments.nextActionAt, now),
  eq(enrollments.nextActionAt, enrollments.heldForHoursUntil),
);

export async function readOutsideHours(workspaceId: number, now: Date = new Date()) {
  // Fresh: this is what a person looks at right after changing it.
  invalidateSendWindowCache(workspaceId);
  const sw = await getWorkspaceSendWindow(workspaceId, now.getTime());
  const inHours = isWithinSendWindow(now.getTime(), sw.timezone, sw.window);
  const opens = inHours ? null : nextSendWindowOpening(now.getTime(), sw.timezone, sw.window);
  return {
    /** ISO time it ends, or null while it is off. */
    until: outsideHoursOn(sw, now.getTime()) ? new Date(sw.outsideHoursUntil!).toISOString() : null,
    inHours,
    opensAt: opens === null ? null : new Date(opens).toISOString(),
    paused: sw.paused,
    timezone: sw.timezone,
  };
}

/** What is due and held only by the hour, for the confirm. */
export async function waitingForHours(workspaceId: number, now: Date = new Date()): Promise<{ campaignSteps: number; sequencePeople: number }> {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  const [[steps], [people]] = await Promise.all([
    db.select({ n: count() }).from(areExecutionQueue)
      .innerJoin(areCampaigns, and(eq(areCampaigns.id, areExecutionQueue.campaignId), eq(areCampaigns.workspaceId, areExecutionQueue.workspaceId)))
      .where(and(
        eq(areExecutionQueue.workspaceId, workspaceId),
        eq(areExecutionQueue.status, "scheduled"),
        lte(areExecutionQueue.scheduledAt, now),
        eq(areCampaigns.status, "active"),
      )),
    db.select({ n: count() }).from(enrollments)
      .innerJoin(sequences, and(eq(sequences.id, enrollments.sequenceId), eq(sequences.workspaceId, enrollments.workspaceId)))
      .where(and(heldByTheHour(workspaceId, now), eq(sequences.status, "active"))),
  ]);
  return { campaignSteps: Number(steps?.n ?? 0), sequencePeople: Number(people?.n ?? 0) };
}

/** On for `hours` from now; chosen again while on, it starts over from now. */
export async function startOutsideHours(workspaceId: number, hours: OutsideHoursChoice, actorUserId: number | null, now: Date = new Date()): Promise<Date> {
  const until = new Date(now.getTime() + hours * 3_600_000);
  await write(workspaceId, until, actorUserId);
  const db = await getDb();
  await db!.update(enrollments).set({ nextActionAt: now }).where(heldByTheHour(workspaceId, now));
  return until;
}

/** Off. A step already brought forward and not yet sent is held again when the engine next looks at it. */
export async function stopOutsideHours(workspaceId: number, actorUserId: number | null): Promise<void> {
  await write(workspaceId, null, actorUserId);
}

async function write(workspaceId: number, until: Date | null, actorUserId: number | null): Promise<void> {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  const [row] = await db.select({ was: workspaceSettings.outsideHoursUntil }).from(workspaceSettings)
    .where(eq(workspaceSettings.workspaceId, workspaceId)).limit(1);
  if (!row) await db.insert(workspaceSettings).values({ workspaceId });
  await db.update(workspaceSettings).set({ outsideHoursUntil: until }).where(eq(workspaceSettings.workspaceId, workspaceId));
  // The engines cache the window for a minute.
  invalidateSendWindowCache(workspaceId);
  await recordAudit({
    workspaceId, actorUserId, action: "update", entityType: "outside_hours", entityId: workspaceId,
    before: { until: row?.was ?? null }, after: { until },
  });
}
