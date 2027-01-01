/**
 * Promoting a cleaned prospect into the CRM.
 *
 * THE MISSING LINK in the import → clean → enrol chain. CSV import writes
 * `contacts`; the enrichment sweeper only ever reads `prospects` and
 * `prospect_queue`; segment→sequence rules only ever read `contacts`. So an
 * imported list was never cleaned, and a cleaned prospect never became
 * something a campaign could enrol.
 *
 * `promoteProspectToCrm` (routers/are/execution.ts) does not fit: it takes a
 * `prospectQueueId` + `campaignId`, reads `prospect_queue`, and is triggered by
 * a POSITIVE REPLY — a deliberate product rule from 2026-07-18. This is the
 * other direction: a row in the People list that now has a verified address.
 * The two share their account/contact matching (services/crmMatching) rather
 * than their trigger, because identity is the part that must not drift.
 *
 * PROMOTE ON A VERIFIED EMAIL ONLY (owner's decision, 2026-08-02). That single
 * rule also answers "may an unverified row reach a campaign?" — it cannot,
 * because only promoted rows become contacts and only contacts are enrolled.
 */
import { and, eq } from "drizzle-orm";
import { contacts, prospects } from "../../drizzle/schema";
import { getDb } from "../db";
import { findContactByEmail, findOrCreateAccount, firstLiveAccount } from "./crmMatching";

/**
 * Reoon's verdict, as stored on `prospects.emailStatus`.
 *
 * Only `valid` promotes. `accept_all` is a domain that accepts everything —
 * it tells you nothing about whether the person exists — and `risky` covers
 * role accounts, disposables and full inboxes. Mailing either is how a warmed
 * domain gets burned, and this list feeds campaigns that send automatically.
 *
 * One definition, exported, so widening it later is a decision made once and
 * not a condition quietly copied with an extra status bolted on.
 */
export const PROMOTABLE_EMAIL_STATUSES = ["valid"] as const;

export function isPromotableEmailStatus(status: string | null | undefined): boolean {
  return !!status && (PROMOTABLE_EMAIL_STATUSES as readonly string[]).includes(status);
}

export type PromotionOutcome =
  | { promoted: true; contactId: number; accountId: number; alreadyLinked: boolean }
  | { promoted: false; reason: "not_found" | "no_email" | "not_verified" | "no_company" | "db_unavailable" };

/**
 * Promote one `prospects` row to an account + contact.
 *
 * THE ONE PROMOTION. `prospects.promoteToContact` used to carry its own copy —
 * I wrote this without noticing it (a case-sensitive grep for "toContact"
 * never matches "ToContact"), which is precisely the duplication this repo
 * keeps sweeping out. They were not identical, so consolidating took the best
 * of both: the verified-email gate and account linking from here, the
 * stale-link recovery from there. That router procedure now delegates.
 *
 * IDEMPOTENT. A prospect already carrying `linkedContactId` returns that
 * contact and creates nothing — the sweeper may reach the same row again on a
 * later pass, and a promotion that ran twice would put the same person in the
 * CRM twice and then into a campaign twice.
 *
 * NO record_created fire in here, deliberately: enrichmentSweeper drives this
 * on a cron over every unpromoted prospect in the workspace, so a fire at this
 * level is a bulk fan-out. The HUMAN door — prospects.promoteToContact —
 * announces the contact itself, once, on the gesture that caused it.
 */
export async function promoteProspectRow(
  workspaceId: number,
  prospectId: number,
  opts: { requireVerified?: boolean; ownerUserId?: number; /** The company they are at, where the caller has settled that. */ accountId?: number } = {},
): Promise<PromotionOutcome> {
  /**
   * Defaults to TRUE — the safe direction. The unattended sweeper promotes
   * hundreds of rows nobody is looking at, so the gate has to be on unless a
   * caller deliberately turns it off. A human clicking Promote on one prospect
   * they are looking at is the case that opts out.
   */
  const requireVerified = opts.requireVerified ?? true;

  const db = await getDb();
  if (!db) return { promoted: false, reason: "db_unavailable" };

  const [p] = await db
    .select()
    .from(prospects)
    .where(and(eq(prospects.id, prospectId), eq(prospects.workspaceId, workspaceId)))
    .limit(1);
  if (!p) return { promoted: false, reason: "not_found" };

  /**
   * Already promoted — but only if the contact still EXISTS.
   *
   * Contacts can be deleted out from under a prospect (a bulk purge), leaving
   * a stale linkedContactId. Trusting it blindly makes promotion a silent,
   * permanent no-op for that row. This check came from the existing
   * `prospects.promoteToContact`, which had it and which this function
   * absorbed; the first version of this file did not, and would have returned
   * a contactId pointing at nothing.
   */
  if (p.linkedContactId) {
    const [stillThere] = await db
      .select({ id: contacts.id })
      .from(contacts)
      .where(and(eq(contacts.id, p.linkedContactId), eq(contacts.workspaceId, workspaceId)))
      .limit(1);
    if (stillThere) {
      return { promoted: true, contactId: p.linkedContactId, accountId: p.accountId ?? 0, alreadyLinked: true };
    }
    await db
      .update(prospects)
      .set({ linkedContactId: null })
      .where(and(eq(prospects.id, prospectId), eq(prospects.workspaceId, workspaceId)));
  }

  if (!p.email) return { promoted: false, reason: "no_email" };
  if (requireVerified && !isPromotableEmailStatus(p.emailStatus)) {
    return { promoted: false, reason: "not_verified" };
  }

  /**
   * A contact with no company is a row nobody can route, score or enrol
   * against an account. The sweeper's own candidate query requires a
   * companyDomain, so in the intended flow this never trips — it is here so a
   * hand-made call cannot create orphans.
   */
  const companyName = (p.company ?? "").trim();
  // The company they are linked to already (2027-01-01). By its name alone one
  // written another way was made a second time, and they were moved to it.
  const own = opts.accountId ?? (await firstLiveAccount(db, workspaceId, [p.accountId]))?.id;
  if (!own && !companyName && !p.companyDomain) return { promoted: false, reason: "no_company" };

  const accountId = own ?? await findOrCreateAccount(db, workspaceId, {
    companyName: companyName || p.companyDomain!,
    companyDomain: p.companyDomain,
    industry: p.industry,
    ownerUserId: opts.ownerUserId,
  });

  // Match an existing contact before creating one: the same person may already
  // be in the CRM from an earlier import or a reply. The person-link column
  // is checked FIRST — a contact folded into People (0160) points at this
  // person without the prospect carrying linkedContactId (fold-in is
  // one-directional so "Saved" keeps meaning a deliberate save), and
  // creating a second contact for it would be the duplicate the email
  // match alone cannot see for the email-less import base.
  let contactId: number | undefined;
  {
    const [byPerson] = await db.select({ id: contacts.id }).from(contacts)
      .where(and(eq(contacts.workspaceId, workspaceId), eq(contacts.personProspectId, prospectId)))
      .limit(1);
    contactId = byPerson?.id;
  }
  if (!contactId) contactId = (await findContactByEmail(db, workspaceId, p.email)) ?? undefined;
  if (!contactId) {
    const [created] = await db
      .insert(contacts)
      .values({
        workspaceId,
        accountId,
        firstName: p.firstName ?? "Unknown",
        lastName: p.lastName ?? "Prospect",
        title: p.title ?? undefined,
        email: p.email,
        phone: p.phone ?? undefined,
        linkedinUrl: p.linkedinUrl ?? undefined,
        city: p.city ?? undefined,
        seniority: p.seniority ?? undefined,
        companyName: companyName || undefined,
        companyDomain: p.companyDomain ?? undefined,
        ownerUserId: opts.ownerUserId,
      })
      .$returningId();
    contactId = created.id;
  }

  // Write the link back BEFORE returning, so a crash between here and the
  // caller cannot leave a contact that no prospect points at — which would
  // promote the same person again on the next sweep.
  await db
    .update(prospects)
    .set({ linkedContactId: contactId, accountId })
    .where(and(eq(prospects.id, prospectId), eq(prospects.workspaceId, workspaceId)));

  // People-as-master (0160): in promotion the person is KNOWN — it is the
  // prospect being promoted — so the contact's link column is a direct
  // write, no matching. Best-effort: the pair above is the load-bearing one.
  await db
    .update(contacts)
    .set({ personProspectId: prospectId })
    .where(and(eq(contacts.id, contactId), eq(contacts.workspaceId, workspaceId)))
    .catch((e: unknown) => console.error(`[promotion] person link for contact ${contactId} failed:`, (e as Error).message));

  // The employment edge (contact_account_links) — CompanyProfile's people
  // list reads these rows, and promotion created the contact+account pair
  // without one, so promoted people were missing from their own company page
  // (audit 2026-09-20). Best-effort, same rule as the person link above.
  try {
    const { contactAccountLinks } = await import("../../drizzle/schema");
    const [dup] = await db.select({ id: contactAccountLinks.id }).from(contactAccountLinks)
      .where(and(
        eq(contactAccountLinks.workspaceId, workspaceId),
        eq(contactAccountLinks.personType, "contact"),
        eq(contactAccountLinks.personId, contactId),
        eq(contactAccountLinks.accountId, accountId),
      )).limit(1);
    if (!dup) {
      await db.insert(contactAccountLinks).values({
        workspaceId,
        personType: "contact",
        personId: contactId,
        accountId,
        relationshipType: "current_employer",
        titleAtCompany: p.title ?? null,
        sourceType: "prospect_promotion",
      } as never);
    }
    const { listAtCompany } = await import("./company/associationService");
    await listAtCompany(workspaceId, prospectId, accountId, "prospect_promotion", p.title);
  } catch (e) {
    console.error(`[promotion] account link for contact ${contactId} failed:`, (e as Error).message);
  }

  return { promoted: true, contactId, accountId, alreadyLinked: false };
}
