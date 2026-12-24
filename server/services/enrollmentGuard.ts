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
 *
 * And three more a rep is stopped by or warned of, that these two were not
 * (app-wide review 2026-12-24): someone set aside (archived in People, or
 * marked as having left), someone a campaign is already working, and someone
 * at a company research says not to contact now.
 */
import type { getDb } from "../db";
import { activeCampaignsForProspects } from "./crossEngineEnrollment";
import { doNotContactCompaniesFor } from "./doNotContactCompanies";
import { blocksInvalidEmails, knownInvalidEmails, setAsideReason } from "./personStanding";
import { describeSuppression, findSuppression, recordSuppressionTarget } from "./suppression";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

export { BAD_PEOPLE_EMAIL_STATUSES, isBadPeopleEmail } from "./personStanding";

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

  const aside = await setAsideReason(db, workspaceId, who);
  if (aside) return aside;

  if (target.personId) {
    const [campaign] = (await activeCampaignsForProspects(workspaceId, [target.personId])).get(target.personId) ?? [];
    if (campaign) return `the campaign "${campaign.campaignName}" is already working them`;
  }

  const [company] = (await doNotContactCompaniesFor(workspaceId, { [`${relatedType}Ids`]: [relatedId] })).companies;
  if (company) return `research on ${company.name} says not to contact it now`;
  if (!(await blocksInvalidEmails(db, workspaceId))) return null;
  const bad = (await knownInvalidEmails(db, workspaceId, [target.email])).size > 0;
  return bad ? "their email address is invalid, and this workspace keeps those out of sequences" : null;
}
