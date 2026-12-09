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
 *   clicked         the same email has a click
 *   booked_meeting  a meeting with them, booked or held since they enrolled
 *                   (matched by the person's record or their email address)
 *
 * Any other value, or no email sent yet, answers No: a question that cannot
 * be answered must not send someone down the Yes path.
 */
import { and, desc, eq, gte, inArray, or } from "drizzle-orm";
import { contacts, emailDrafts, leads, meetings, prospects } from "../drizzle/schema";
import type { getDb } from "./db";
import { BOOKED_MEETING_STATUSES } from "@shared/meetingStatus";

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
