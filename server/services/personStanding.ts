/**
 * personStanding.ts — what the workspace already knows about a person that
 * should keep automatic outreach away from them, beyond the stop lists.
 *
 * App-wide review, 2026-12-24. Three facts were recorded and then not asked
 * by some or all of the senders:
 *
 *   1. An address marked invalid. The verdict lives on the People row and on
 *      the contact, and each check read only its own record's copy: a lead has
 *      none, and a contact whose People row said "invalid" went in. The rule
 *      was asked at enrolment only, so an address found bad while someone was
 *      in a sequence kept being mailed.
 *   2. "Archive" in People (verificationStatus = 'rejected'). Search, lists
 *      and discovery leave archived people out; the sequence and campaign
 *      engines never asked, so someone archived halfway kept hearing from us.
 *   3. "They have left the company", noted on the contact when someone replies
 *      that they are the wrong person (services/referralHandler). Nothing read
 *      it, so the next sequence wrote to the same dead address. Since
 *      2026-12-25 a LinkedIn job change notes it too, on the contact, the lead
 *      and the People row (services/addressFollow).
 */
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { contacts, leads, prospects, workspaceSettings } from "../../drizzle/schema";
import type { getDb } from "../db";
import { normalizeSuppressionEmail } from "../unsubscribe";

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

/** Settings: "Block invalid emails from sequences". */
export async function blocksInvalidEmails(db: Db, workspaceId: number): Promise<boolean> {
  const [s] = await db.select({ block: workspaceSettings.blockInvalidEmailsFromSequences }).from(workspaceSettings)
    .where(eq(workspaceSettings.workspaceId, workspaceId)).limit(1);
  return !!s?.block;
}

/** People "Archive": the review status that takes someone out of use. */
export const ARCHIVED_PERSON = "rejected" as const;

/** The contact was marked as having left when a reply said so. Cleared when their address changes (contacts.update). */
export function markedDeparted(customFields: unknown): boolean {
  return (customFields as { departed?: unknown } | null | undefined)?.departed === true;
}

/**
 * The same on a People row: its address belongs to a company they have left.
 * Kept with the address in the ledger, so a new address drops it, and so does
 * someone verifying this one again (prospects.verifyEmail).
 */
function addressLeftBehind(fieldProvenance: unknown): boolean {
  return !!(fieldProvenance as { email?: { leftCompany?: unknown } } | null | undefined)?.email?.leftCompany;
}

const chunked = <T,>(xs: T[], n = 1000): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
};

/** Two checks of one address at the same moment, or neither dated: the more careful one stands. */
const severity = (status: string): number => (isBadPeopleEmail(status) ? 2 : status === "valid" ? 0 : 1);

/**
 * What the last check of each address said ("valid", "accept_all", "risky",
 * "invalid"), from People and contacts alike. The newest verdict wins,
 * whichever record holds the older one. "unknown" is no verdict: an address
 * with none is not in the map.
 */
export async function newestEmailVerdicts(db: Db, workspaceId: number, emails: Array<string | null | undefined>): Promise<Map<string, string>> {
  const addrs = Array.from(new Set(emails.map((e) => normalizeSuppressionEmail(e)).filter(Boolean)));
  const newest = new Map<string, { at: number; status: string }>();
  const note = (r: { email: string | null; status: string | null; at: Date | string | null }) => {
    const key = normalizeSuppressionEmail(r.email);
    const status = String(r.status ?? "").trim().toLowerCase();
    if (!key || !status || status === "unknown") return;
    const at = r.at ? new Date(r.at).getTime() || 0 : 0;
    const prior = newest.get(key);
    if (!prior || at > prior.at || (at === prior.at && severity(status) > severity(prior.status))) newest.set(key, { at, status });
  };
  for (const part of chunked(addrs)) {
    const [people, crm] = await Promise.all([
      db.select({ email: prospects.email, status: prospects.emailStatus, at: prospects.emailVerifiedAt }).from(prospects)
        .where(and(eq(prospects.workspaceId, workspaceId), inArray(prospects.email, part))),
      db.select({ email: contacts.email, status: contacts.emailVerificationStatus, at: contacts.emailVerifiedAt }).from(contacts)
        .where(and(eq(contacts.workspaceId, workspaceId), inArray(contacts.email, part))),
    ]);
    people.forEach(note);
    crm.forEach(note);
  }
  return new Map(Array.from(newest, ([k, v]) => [k, v.status]));
}

/**
 * Which of these addresses the workspace last found to be no good. An address
 * re-checked and passed is usable again. The caller asks
 * blockInvalidEmailsFromSequences first: whether a sequence may mail such an
 * address is the workspace's setting.
 */
export async function knownInvalidEmails(db: Db, workspaceId: number, emails: Array<string | null | undefined>): Promise<Set<string>> {
  return new Set(Array.from(await newestEmailVerdicts(db, workspaceId, emails)).filter(([, status]) => isBadPeopleEmail(status)).map(([k]) => k));
}

/**
 * Of these records, the ones set aside: archived in People, or noted as having
 * left the company this address belongs to. A lead is its People row's
 * (prospects.linkedLeadId), as a contact is (personProspectId).
 */
export async function setAsidePeople(
  db: Db,
  workspaceId: number,
  ids: { contactIds?: number[]; leadIds?: number[]; prospectIds?: number[] },
): Promise<{ contactIds: Set<number>; leadIds: Set<number>; prospectIds: Set<number> }> {
  const out = { contactIds: new Set<number>(), leadIds: new Set<number>(), prospectIds: new Set<number>() };
  const archived = async (personIds: number[]): Promise<Set<number>> => {
    const hit = new Set<number>();
    for (const part of chunked(Array.from(new Set(personIds)))) {
      const rows = await db.select({ id: prospects.id }).from(prospects)
        .where(and(eq(prospects.workspaceId, workspaceId), inArray(prospects.id, part), eq(prospects.verificationStatus, ARCHIVED_PERSON)));
      for (const r of rows) hit.add(r.id);
    }
    return hit;
  };

  for (const part of chunked(ids.contactIds ?? [])) {
    const rows = await db.select({ id: contacts.id, person: contacts.personProspectId, customFields: contacts.customFields }).from(contacts)
      .where(and(eq(contacts.workspaceId, workspaceId), inArray(contacts.id, part)));
    const gone = await archived(rows.map((r) => Number(r.person)).filter((n) => n > 0));
    for (const r of rows) if (markedDeparted(r.customFields) || (r.person && gone.has(Number(r.person)))) out.contactIds.add(r.id);
  }

  for (const part of chunked(ids.leadIds ?? [])) {
    const rows = await db.select({ leadId: prospects.linkedLeadId, status: prospects.verificationStatus }).from(prospects)
      .where(and(eq(prospects.workspaceId, workspaceId), inArray(prospects.linkedLeadId, part)));
    // Two People rows can name one lead; it is set aside only when both are.
    const inUse = new Set(rows.filter((r) => r.status !== ARCHIVED_PERSON).map((r) => Number(r.leadId)));
    for (const r of rows) if (!inUse.has(Number(r.leadId))) out.leadIds.add(Number(r.leadId));
    const own = await db.select({ id: leads.id, customFields: leads.customFields }).from(leads)
      .where(and(eq(leads.workspaceId, workspaceId), inArray(leads.id, part)));
    for (const l of own) if (markedDeparted(l.customFields)) out.leadIds.add(l.id);
  }

  for (const part of chunked(ids.prospectIds ?? [])) {
    const people = await db.select({ id: prospects.id, status: prospects.verificationStatus, fieldProvenance: prospects.fieldProvenance }).from(prospects)
      .where(and(eq(prospects.workspaceId, workspaceId), inArray(prospects.id, part)));
    for (const p of people) if (p.status === ARCHIVED_PERSON || addressLeftBehind(p.fieldProvenance)) out.prospectIds.add(p.id);
    // The contact made from this person was told they had left, and People
    // still holds the address they left behind.
    const rows = await db.select({ person: contacts.personProspectId, customFields: contacts.customFields, contactEmail: contacts.email, email: prospects.email })
      .from(contacts)
      .innerJoin(prospects, eq(prospects.id, contacts.personProspectId))
      .where(and(eq(contacts.workspaceId, workspaceId), eq(prospects.workspaceId, workspaceId), inArray(contacts.personProspectId, part), isNotNull(contacts.email)));
    for (const r of rows) {
      if (markedDeparted(r.customFields) && normalizeSuppressionEmail(r.contactEmail) === normalizeSuppressionEmail(r.email)) out.prospectIds.add(Number(r.person));
    }
  }
  return out;
}

/** Why one record is set aside, in words, or null when it isn't. */
export async function setAsideReason(
  db: Db,
  workspaceId: number,
  who: { contactId?: number | null; leadId?: number | null; prospectId?: number | null },
): Promise<string | null> {
  const aside = await setAsidePeople(db, workspaceId, {
    contactIds: who.contactId ? [who.contactId] : [],
    leadIds: who.leadId ? [who.leadId] : [],
    prospectIds: who.prospectId ? [who.prospectId] : [],
  });
  const hit = (who.contactId && aside.contactIds.has(who.contactId)) || (who.leadId && aside.leadIds.has(who.leadId)) || (who.prospectId && aside.prospectIds.has(who.prospectId));
  return hit ? "this person is archived in People, or marked as having left the company" : null;
}
