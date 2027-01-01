/**
 * replierEnrollments.ts — which sequence enrolments belong to whoever wrote in.
 *
 * One answer for the two things a reply does to them: the poller pauses the
 * active ones, and a person's own words cancel the wake-up an earlier
 * out-of-office set (migration 0181).
 *
 * 🔴 The second one looked only at the enrolments that very reply had paused.
 * A reply from someone their auto-responder had already paused pauses nothing,
 * so its list was empty, the wake-up stood, and the sequence wrote into a live
 * conversation on the return date.
 */
import { and, eq, inArray, isNotNull, or, type SQL } from "drizzle-orm";
import { contacts, emailDrafts, enrollments, leads, prospects } from "../../drizzle/schema";
import type { getDb } from "../db";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

/** One OR over the ways an enrolment can be this person's, or null when there are none. */
export function anyOf(who: SQL[]): SQL | null {
  return who.length === 0 ? null : who.length === 1 ? who[0] : or(...who)!;
}

/**
 * EVERY enrolment of the person at this address (audit 2026-10-20, O5): the
 * one behind the email they answered, and every contact, lead and People
 * record carrying the address. Null when nobody here has it.
 */
export async function enrollmentsOfSender(
  db: Db,
  workspaceId: number,
  /** `writtenTo`: the address the email they answer went to, when it is another of theirs. */
  sender: { email: string; writtenTo?: string; enrollmentId?: number | null },
): Promise<SQL | null> {
  const addresses = [sender.email, ...(sender.writtenTo ? [sender.writtenTo] : [])];
  const sameAddress = async (tbl: typeof contacts | typeof leads | typeof prospects): Promise<number[]> =>
    (await db.select({ id: tbl.id }).from(tbl)
      .where(and(eq(tbl.workspaceId, workspaceId), inArray(tbl.email, addresses)))).map((r) => r.id);
  const [contactIds, leadIds, prospectIds] = await Promise.all([sameAddress(contacts), sameAddress(leads), sameAddress(prospects)]);
  return anyOf([
    ...(sender.enrollmentId ? [eq(enrollments.id, sender.enrollmentId)] : []),
    ...(contactIds.length ? [inArray(enrollments.contactId, contactIds)] : []),
    ...(leadIds.length ? [inArray(enrollments.leadId, leadIds)] : []),
    ...(prospectIds.length ? [inArray(enrollments.prospectId, prospectIds)] : []),
  ]);
}

/** These paused enrolments stay paused: the return date an out-of-office gave no longer wakes them. */
export async function cancelWake(db: Db, workspaceId: number, who: SQL | null): Promise<void> {
  if (!who) return;
  await db.update(enrollments).set({ resumeAt: null }).where(and(
    eq(enrollments.workspaceId, workspaceId),
    eq(enrollments.status, "paused"),
    isNotNull(enrollments.resumeAt),
    who,
  ));
}

/** The same, for whoever sent this stored reply. Never throws: a label must not be lost over it. */
export async function cancelWakeForReply(
  db: Db,
  workspaceId: number,
  reply: { id?: number; fromEmail?: string | null; draftId?: number | null },
): Promise<void> {
  if (!reply.fromEmail) return;
  try {
    const [draft] = reply.draftId
      ? await db.select({ enrollmentId: emailDrafts.enrollmentId }).from(emailDrafts)
          .where(and(eq(emailDrafts.id, reply.draftId), eq(emailDrafts.workspaceId, workspaceId))).limit(1)
      : [];
    await cancelWake(db, workspaceId, await enrollmentsOfSender(db, workspaceId, { email: reply.fromEmail, enrollmentId: draft?.enrollmentId }));
  } catch (e) {
    console.error(`[ReplierEnrollments] could not cancel the wake-up for reply ${reply.id}:`, (e as Error)?.message ?? e);
  }
}
