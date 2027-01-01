/**
 * The questions an If / then step asks about the person (rough-edges review
 * 2026-12-09, item 15; the rule for where the answer leads is in
 * @shared/sequenceBranch). Read by processEnrollments when an enrolment
 * reaches a condition step.
 *
 *   opened          their last SENT email from this enrolment has a person's
 *                   open (openCount; opens that look like mail scanners and
 *                   image prefetchers go to machineOpenCount, see
 *                   emailTracking.ts, and do not count)
 *   clicked         the same email has a person's click (a scanner's visit to
 *                   a link is kept as an event, and does not count)
 *   booked_meeting  a meeting with them, booked or held since they enrolled
 *                   (matched by the person's record or their email address)
 *
 * Any other value, or no email sent yet, answers No: a question that cannot
 * be answered must not send someone down the Yes path.
 */
import { and, desc, eq, gte, inArray, or } from "drizzle-orm";
import { contacts, emailDrafts, enrollments, leads, meetings, prospects, sequences } from "../drizzle/schema";
import type { getDb } from "./db";
import { BOOKED_MEETING_STATUSES } from "@shared/meetingStatus";
import { BOOKED_EXIT_REASON, GONE_EXIT_REASON, stopsOnBooking } from "@shared/sequenceBookingStop";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

export type ConditionEnrollment = {
  id: number;
  workspaceId: number;
  contactId: number | null;
  leadId: number | null;
  prospectId: number | null;
  startedAt: Date | string;
};

async function personEmail(db: Db, e: ConditionEnrollment): Promise<string | null> {
  const ws = e.workspaceId;
  if (e.contactId) {
    const [r] = await db.select({ email: contacts.email }).from(contacts).where(and(eq(contacts.id, e.contactId), eq(contacts.workspaceId, ws))).limit(1);
    return r?.email ?? null;
  }
  if (e.leadId) {
    const [r] = await db.select({ email: leads.email }).from(leads).where(and(eq(leads.id, e.leadId), eq(leads.workspaceId, ws))).limit(1);
    return r?.email ?? null;
  }
  if (e.prospectId) {
    const [r] = await db.select({ email: prospects.email }).from(prospects).where(and(eq(prospects.id, e.prospectId), eq(prospects.workspaceId, ws))).limit(1);
    return r?.email ?? null;
  }
  return null;
}

/** Yes or No for this enrolment, now. */
export async function conditionMet(db: Db, e: ConditionEnrollment, check: unknown): Promise<boolean> {
  if (check === "opened" || check === "clicked") {
    const [last] = await db
      .select({ openCount: emailDrafts.openCount, clickCount: emailDrafts.clickCount })
      .from(emailDrafts)
      .where(and(eq(emailDrafts.workspaceId, e.workspaceId), eq(emailDrafts.enrollmentId, e.id), eq(emailDrafts.status, "sent")))
      .orderBy(desc(emailDrafts.sentAt), desc(emailDrafts.id))
      .limit(1);
    if (!last) return false;
    return check === "opened" ? Number(last.openCount ?? 0) > 0 : Number(last.clickCount ?? 0) > 0;
  }
  if (check === "booked_meeting") {
    const kind = e.contactId ? "contact" : e.leadId ? "lead" : e.prospectId ? "prospect" : null;
    const id = e.contactId ?? e.leadId ?? e.prospectId;
    const email = (await personEmail(db, e))?.trim() || null;
    const who = [
      kind && id ? and(eq(meetings.relatedType, kind), eq(meetings.relatedId, id)) : undefined,
      email ? eq(meetings.contactEmail, email) : undefined,
    ].filter((x): x is NonNullable<typeof x> => !!x);
    if (who.length === 0) return false;
    const since = new Date(e.startedAt);
    const [m] = await db
      .select({ id: meetings.id })
      .from(meetings)
      .where(and(
        eq(meetings.workspaceId, e.workspaceId),
        // Booked: scheduled, rescheduled, completed or no-show (@shared/meetingStatus);
        // proposed, invited and cancelled meetings were not booked.
        inArray(meetings.status, [...BOOKED_MEETING_STATUSES]),
        or(...who),
        or(gte(meetings.createdAt, since), gte(meetings.scheduledAt, since)),
      ))
      .limit(1);
    return !!m;
  }
  return false;
}

/**
 * Ends the enrolment, with the reason "booked_meeting", when its sequence
 * stops people who book (@shared/sequenceBookingStop) and this person has
 * booked since they enrolled. True when it ended them. Asked the moment a
 * meeting is booked (stopSequencesForBooking, below), by the engine before
 * each step and by the sender before a sequence draft goes, so a draft
 * written before they booked is not the thing that reaches them after.
 *
 * The write names the row as it was read (still active, and on the same step
 * when one is given), so a row someone else moved on is left alone.
 */
export async function endIfBooked(
  db: Db,
  e: ConditionEnrollment & { currentStep?: number },
  sequenceSettings: unknown,
): Promise<boolean> {
  if (!stopsOnBooking(sequenceSettings)) return false;
  if (!(await conditionMet(db, e, "booked_meeting"))) return false;
  await db.update(enrollments).set({ status: "exited", exitReason: BOOKED_EXIT_REASON, resumeAt: null }).where(and(
    eq(enrollments.id, e.id),
    eq(enrollments.workspaceId, e.workspaceId),
    eq(enrollments.status, "active"),
    e.currentStep === undefined ? undefined : eq(enrollments.currentStep, e.currentStep),
  ));
  return true;
}

/**
 * Ends an enrolment whose contact, lead or People record was deleted. True
 * when it ended it. A deletion ends them itself (services/recordGone); this
 * stands behind it, and behind the deletions before 2027-01-01: such a row
 * had no address to write to, and each of its task steps filed another task
 * about nobody. A row that names no record at all is left to the steps.
 */
export async function endIfRecordGone(db: Db, e: ConditionEnrollment & { currentStep: number }): Promise<boolean> {
  const t = e.contactId ? contacts : e.leadId ? leads : prospects;
  const id = e.contactId ?? e.leadId ?? e.prospectId;
  if (!id) return false;
  const [there] = await db.select({ id: t.id }).from(t).where(and(eq(t.id, id), eq(t.workspaceId, e.workspaceId))).limit(1);
  if (there) return false;
  await db.update(enrollments).set({ status: "exited", exitReason: GONE_EXIT_REASON, resumeAt: null }).where(and(
    eq(enrollments.id, e.id),
    eq(enrollments.workspaceId, e.workspaceId),
    eq(enrollments.status, "active"),
    eq(enrollments.currentStep, e.currentStep),
  ));
  return true;
}

/**
 * Ends the person's running sequences as soon as their meeting is booked
 * (owner ask 2026-12-12), rather than when their next step comes due. Called
 * by every path that writes a booked status (scheduled, rescheduled,
 * completed, no-show) onto a meeting; sequenceBookingNow.test.ts reads the
 * server for one that doesn't.
 *
 * It finds the enrolments the meeting could be about, by the meeting's record
 * and by the email address on it, and asks endIfBooked about each: the one
 * rule, so nobody is ended here whom the next step would not have ended. Only
 * active enrolments of active sequences, as the engine reads them: a paused
 * sequence holds its people, and a paused person stays as the rep left them.
 * Both are asked again at their next step if they run on.
 *
 * Returns how many ended. Never throws: a booking that has happened is not
 * undone by this, and the step check still stands behind it.
 */
export async function stopSequencesForBooking(db: Db, workspaceId: number, meetingId: number): Promise<number> {
  try {
    const [m] = await db
      .select({ status: meetings.status, relatedType: meetings.relatedType, relatedId: meetings.relatedId, contactEmail: meetings.contactEmail })
      .from(meetings)
      .where(and(eq(meetings.id, meetingId), eq(meetings.workspaceId, workspaceId)))
      .limit(1);
    if (!m || !BOOKED_MEETING_STATUSES.includes(m.status)) return 0;

    const people = { contact: new Set<number>(), lead: new Set<number>(), prospect: new Set<number>() };
    if (m.relatedId && (m.relatedType === "contact" || m.relatedType === "lead" || m.relatedType === "prospect")) {
      people[m.relatedType].add(m.relatedId);
    }
    const email = m.contactEmail?.trim();
    if (email) {
      const byContact = await db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.workspaceId, workspaceId), eq(contacts.email, email)));
      const byLead = await db.select({ id: leads.id }).from(leads).where(and(eq(leads.workspaceId, workspaceId), eq(leads.email, email)));
      const byProspect = await db.select({ id: prospects.id }).from(prospects).where(and(eq(prospects.workspaceId, workspaceId), eq(prospects.email, email)));
      for (const r of byContact) people.contact.add(r.id);
      for (const r of byLead) people.lead.add(r.id);
      for (const r of byProspect) people.prospect.add(r.id);
    }
    const who = [
      people.contact.size ? inArray(enrollments.contactId, Array.from(people.contact)) : undefined,
      people.lead.size ? inArray(enrollments.leadId, Array.from(people.lead)) : undefined,
      people.prospect.size ? inArray(enrollments.prospectId, Array.from(people.prospect)) : undefined,
    ].filter((x): x is NonNullable<typeof x> => !!x);
    if (who.length === 0) return 0;

    const running = await db
      .select({ enrollment: enrollments, settings: sequences.settings })
      .from(enrollments)
      .innerJoin(sequences, and(eq(sequences.id, enrollments.sequenceId), eq(sequences.workspaceId, enrollments.workspaceId)))
      .where(and(
        eq(enrollments.workspaceId, workspaceId),
        eq(enrollments.status, "active"),
        eq(sequences.status, "active"),
        or(...who),
      ));
    let ended = 0;
    for (const r of running) if (await endIfBooked(db, r.enrollment, r.settings)) ended++;
    return ended;
  } catch (e) {
    console.error(`[Sequences] meeting ${meetingId} is booked, but its sequences were not stopped at once (the next step will):`, e instanceof Error ? e.message : e);
    return 0;
  }
}
