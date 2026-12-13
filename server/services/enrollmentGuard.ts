/**
 * enrollmentGuard.ts — may an AUTOMATION add this person to a sequence?
 *
 * Enrolling by hand, in bulk and from a segment rule all screen the person
 * first (routers/sequences.screenEnrollmentCandidates). Two automations did
 * not: the workflow action "Enrol in a sequence" and a sequence's own
 * enrolment triggers. They put in people who had opted out (each send then
 * refused them, so they sat Active in a sequence that could never reach them)
 * and addresses the workspace had said to keep out of sequences
 * (sweep 2026-12-12, "Block invalid emails from sequences").
 */
import { and, eq } from "drizzle-orm";
import { contacts, prospects, workspaceSettings } from "../../drizzle/schema";
import type { getDb } from "../db";
import { describeSuppression, findSuppression, recordSuppressionTarget } from "./suppression";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

/**
 * People.emailStatus values that mean the address is no good. "invalid" is
 * what every verifier writes; "unavailable" is what the block looked for, and
 * nothing has written it since Discovery v1, so the setting let every People
 * row marked invalid through.
 */
export const BAD_PEOPLE_EMAIL_STATUSES: readonly string[] = ["invalid", "unavailable"];

export function isBadPeopleEmail(status: string | null | undefined): boolean {
  return BAD_PEOPLE_EMAIL_STATUSES.includes(String(status ?? "").trim().toLowerCase());
}

/** Why this person is not enrolled, for the run's log, or null when they may be. */
export async function automaticEnrolmentRefusal(
  db: Db,
  workspaceId: number,
  who: { contactId?: number | null; leadId?: number | null; prospectId?: number | null },
): Promise<string | null> {
  const relatedType = who.contactId ? "contact" : who.prospectId ? "prospect" : who.leadId ? "lead" : null;
  const relatedId = who.contactId ?? who.prospectId ?? who.leadId ?? null;
  if (!relatedType || !relatedId) return null;
  const target = await recordSuppressionTarget(workspaceId, { relatedType, relatedId });
  // "any": a bounce alone doesn't stop enrolment, as when a rep enrols someone; it stops the email steps.
  const hit = await findSuppression(workspaceId, target, "any");
  if (hit) return `this person's ${describeSuppression(hit)}`;

  if (relatedType === "lead") return null; // leads carry no email status
  const [settings] = await db.select({ block: workspaceSettings.blockInvalidEmailsFromSequences }).from(workspaceSettings)
    .where(eq(workspaceSettings.workspaceId, workspaceId)).limit(1);
  if (!settings?.block) return null;
  const [row] = relatedType === "contact"
    ? await db.select({ status: contacts.emailVerificationStatus }).from(contacts)
        .where(and(eq(contacts.id, relatedId), eq(contacts.workspaceId, workspaceId))).limit(1)
    : await db.select({ status: prospects.emailStatus }).from(prospects)
        .where(and(eq(prospects.id, relatedId), eq(prospects.workspaceId, workspaceId))).limit(1);
  const bad = relatedType === "contact" ? row?.status === "invalid" : isBadPeopleEmail(row?.status);
  return bad ? "their email address is invalid, and this workspace keeps those out of sequences" : null;
}
