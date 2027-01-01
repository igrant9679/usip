/**
 * recordGone.ts: what goes when a record is deleted (2027-01-01).
 *
 * Tasks and sequence enrolments only name their record, so a deletion left
 * both behind. The tasks stayed on somebody's list with nobody to call. The
 * enrolment stayed active: its emails and LinkedIn steps were skipped for want
 * of an address, and each of its task steps filed another "Follow up" about
 * nobody. So both end with the record, whichever way it is deleted. Campaigns
 * keep their own copy of a person and ask for themselves (services/suppression,
 * `deleted`).
 */
import { and, eq, inArray } from "drizzle-orm";
import { enrollments, tasks } from "../../drizzle/schema";
import type { LetGo } from "@shared/recordDelete";
import { GONE_EXIT_REASON } from "@shared/sequenceBookingStop";
import { activeTaskStatuses } from "@shared/taskStatus";
import { recordAudit } from "../audit";
import type { getDb } from "../db";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
export type GoneRecords = Partial<Record<"account" | "opportunity" | "proposal" | "contact" | "lead" | "prospect", number[]>>;

/** MySQL reads the whole table when one list is much longer. */
const AT_ONCE = 150;
const inParts = (ids: number[]): number[][] => Array.from({ length: Math.ceil(ids.length / AT_ONCE) }, (_, i) => ids.slice(i * AT_ONCE, (i + 1) * AT_ONCE));

/**
 * The open tasks about these records are cancelled, kept in the history as
 * Cancel task keeps them, and the people among them leave their sequences.
 * Asked after the deletion, so a failure here is logged and not thrown: the
 * record is gone either way, and the engine ends what is left of a sequence
 * (sequenceConditions, endIfRecordGone).
 */
export async function letGoOf(db: Db, who: { workspaceId: number; actorUserId: number | null }, gone: GoneRecords): Promise<LetGo> {
  const done: LetGo = { tasksCancelled: 0, sequencesStopped: 0 };
  try {
    const open = and(eq(tasks.workspaceId, who.workspaceId), inArray(tasks.status, activeTaskStatuses()));
    const taskIds: number[] = [];
    for (const [type, records] of Object.entries(gone)) {
      for (const part of inParts(records)) {
        const rows = await db.select({ id: tasks.id }).from(tasks).where(and(open, eq(tasks.relatedType, type), inArray(tasks.relatedId, part)));
        taskIds.push(...rows.map((r) => r.id));
      }
    }
    for (const part of inParts(taskIds)) await db.update(tasks).set({ status: "cancelled", completedAt: null }).where(and(open, inArray(tasks.id, part)));
    done.tasksCancelled = taskIds.length;

    const running = and(eq(enrollments.workspaceId, who.workspaceId), inArray(enrollments.status, ["active", "paused"]));
    const ended: Array<{ id: number; sequenceId: number }> = [];
    for (const [column, records] of [[enrollments.contactId, gone.contact], [enrollments.leadId, gone.lead], [enrollments.prospectId, gone.prospect]] as const) {
      for (const part of inParts(records ?? [])) {
        ended.push(...await db.select({ id: enrollments.id, sequenceId: enrollments.sequenceId }).from(enrollments).where(and(running, inArray(column, part))));
      }
    }
    for (const part of inParts(ended.map((e) => e.id))) {
      await db.update(enrollments).set({ status: "exited", exitReason: GONE_EXIT_REASON, resumeAt: null }).where(and(running, inArray(enrollments.id, part)));
    }
    done.sequencesStopped = new Set(ended.map((e) => e.sequenceId)).size;

    if (taskIds.length || ended.length) {
      await recordAudit({
        workspaceId: who.workspaceId, actorUserId: who.actorUserId, action: "update", entityType: "record_gone", entityId: 0,
        after: { records: gone, tasksCancelled: taskIds, enrollmentsEnded: ended.map((e) => e.id) },
      });
    }
  } catch (e) {
    console.error(`[recordGone] not everything about the records deleted in workspace ${who.workspaceId} was let go of:`, e);
  }
  return done;
}
