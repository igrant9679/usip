/**
 * What research needs to know about a recipient: their title and industry
 * (and the ARE campaign, for a queue row). Writers that hold only a contact,
 * lead, prospect or queue id use this to fill a ResearchUse. Every lookup is
 * scoped to the workspace; a missing row just means less to match on.
 */
import { and, desc, eq, isNotNull, isNull, type SQL } from "drizzle-orm";
import { accounts, areCampaigns, chatAgents, chatSessions, contacts, enrollments, forms, formSubmissions, landingPages, landingPageSubmissions, leads, proposals, prospectQueue, prospects, sequences } from "../../../drizzle/schema";
import { getDb } from "../../db";
import type { ResearchSurface, ResearchUse } from "./context";

export type RecipientRef = {
  contactId?: number | null;
  leadId?: number | null;
  prospectId?: number | null;
  prospectQueueId?: number | null;
  accountId?: number | null;
  /** The sequence this very message belongs to: what it sells is what the message is about. */
  sequenceId?: number | null;
};

/**
 * The campaign a person is in: the newest campaign row that names their
 * People record or their address, and that the campaign did not reject. A plain sequence, a meeting invite or a workflow draft holds a
 * contact, lead or person, never a campaign row, so before 2026-11-14 the
 * sector a campaign was given on purpose reached only the campaign's own
 * writers and the mailbox (which finds the row by address).
 */
async function campaignOfPerson(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  workspaceId: number,
  who: { prospectId?: number | null; email?: string | null },
): Promise<number | null> {
  // One lookup per key, each on its own index (ix_pq_person, ix_pq_email): an
  // OR across the two would read every campaign row in the workspace, and
  // this runs once per message written.
  const newest = (key: SQL) =>
    db
      .select({ id: prospectQueue.id, campaignId: prospectQueue.campaignId })
      .from(prospectQueue)
      .where(and(eq(prospectQueue.workspaceId, workspaceId), isNull(prospectQueue.rejectedAt), key))
      .orderBy(desc(prospectQueue.id))
      .limit(1);
  const e = String(who.email ?? "").trim().toLowerCase();
  const [byPerson, byEmail] = await Promise.all([
    who.prospectId ? newest(eq(prospectQueue.personProspectId, who.prospectId)) : [],
    e.includes("@") ? newest(eq(prospectQueue.email, e)) : [],
  ]);
  const rows = [...byPerson, ...byEmail].sort((x, y) => y.id - x.id);
  return rows[0]?.campaignId ?? null;
}

/**
 * What the newest sequence they were put in sells (owner, 2027-01-01), for a
 * reply or a message of its own. One lookup per key, each on its own index
 * (ix_enr_prospect, ix_enr_contact, ix_enr_lead).
 */
async function sequenceProductOfPerson(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  workspaceId: number,
  who: { prospectId?: number | null; contactId?: number | null; leadId?: number | null },
): Promise<number | null> {
  const newest = (key: SQL) =>
    db
      .select({ id: enrollments.id, productId: sequences.productId })
      .from(enrollments)
      .innerJoin(sequences, and(eq(sequences.id, enrollments.sequenceId), eq(sequences.workspaceId, enrollments.workspaceId)))
      .where(and(eq(enrollments.workspaceId, workspaceId), isNotNull(sequences.productId), key))
      .orderBy(desc(enrollments.id))
      .limit(1);
  // Somebody is put in a sequence from People or as a contact: one person, whichever of the two is asked about.
  let { prospectId, contactId } = who;
  if (!prospectId !== !contactId) {
    const [same] = await db.select({ contactId: contacts.id, prospectId: contacts.personProspectId }).from(contacts)
      .where(and(eq(contacts.workspaceId, workspaceId), contactId ? eq(contacts.id, contactId) : eq(contacts.personProspectId, prospectId!))).orderBy(desc(contacts.id)).limit(1);
    prospectId ??= same?.prospectId;
    contactId ??= same?.contactId;
  }
  const found = await Promise.all([
    prospectId ? newest(eq(enrollments.prospectId, prospectId)) : [],
    contactId ? newest(eq(enrollments.contactId, contactId)) : [],
    who.leadId ? newest(eq(enrollments.leadId, who.leadId)) : [],
  ]);
  return found.flat().sort((x, y) => y.id - x.id)[0]?.productId ?? null;
}

/** The one product a campaign sells, if it does: it sourced its people for that, so nothing below overrules it. */
async function campaignProduct(db: NonNullable<Awaited<ReturnType<typeof getDb>>>, workspaceId: number, campaignId: number | null | undefined): Promise<number | null> {
  if (campaignId == null) return null;
  const [c] = await db.select({ productId: areCampaigns.productId }).from(areCampaigns)
    .where(and(eq(areCampaigns.id, campaignId), eq(areCampaigns.workspaceId, workspaceId))).limit(1);
  return c?.productId ?? null;
}

/**
 * What they came to us about (owner, 2027-01-01): what the form, the page or
 * the website chat they last used sells. For whoever no campaign and no
 * sequence says it of. One lookup per table, each on its own index (0493).
 */
async function enquiryProductOfLead(db: NonNullable<Awaited<ReturnType<typeof getDb>>>, workspaceId: number, leadId: number): Promise<number | null> {
  const found = await Promise.all([
    db.select({ at: formSubmissions.createdAt, productId: forms.productId }).from(formSubmissions)
      .innerJoin(forms, and(eq(forms.id, formSubmissions.formId), eq(forms.workspaceId, formSubmissions.workspaceId)))
      .where(and(eq(formSubmissions.workspaceId, workspaceId), eq(formSubmissions.leadId, leadId), isNotNull(forms.productId)))
      .orderBy(desc(formSubmissions.id)).limit(1),
    db.select({ at: landingPageSubmissions.createdAt, productId: landingPages.productId }).from(landingPageSubmissions)
      .innerJoin(landingPages, and(eq(landingPages.id, landingPageSubmissions.pageId), eq(landingPages.workspaceId, landingPageSubmissions.workspaceId)))
      .where(and(eq(landingPageSubmissions.workspaceId, workspaceId), eq(landingPageSubmissions.leadId, leadId), isNotNull(landingPages.productId)))
      .orderBy(desc(landingPageSubmissions.id)).limit(1),
    db.select({ at: chatSessions.createdAt, productId: chatAgents.productId }).from(chatSessions)
      .innerJoin(chatAgents, and(eq(chatAgents.id, chatSessions.agentId), eq(chatAgents.workspaceId, chatSessions.workspaceId)))
      .where(and(eq(chatSessions.workspaceId, workspaceId), eq(chatSessions.leadId, leadId), isNotNull(chatAgents.productId)))
      .orderBy(desc(chatSessions.id)).limit(1),
  ]);
  return found.flat().sort((x, y) => y.at.getTime() - x.at.getTime())[0]?.productId ?? null;
}

/** The lead a person came in as, found by their address: a contact or a person in People holds no lead's id. */
async function leadWithEmail(db: NonNullable<Awaited<ReturnType<typeof getDb>>>, workspaceId: number, email: string | null): Promise<number | null> {
  const e = String(email ?? "").trim().toLowerCase();
  if (!e.includes("@")) return null;
  const [l] = await db.select({ id: leads.id }).from(leads)
    .where(and(eq(leads.workspaceId, workspaceId), eq(leads.email, e))).orderBy(desc(leads.id)).limit(1);
  return l?.id ?? null;
}

export async function researchUseFor(workspaceId: number, surface: ResearchSurface, ref: RecipientRef): Promise<ResearchUse> {
  const use: ResearchUse = { surface };
  try {
    const db = await getDb();
    if (!db) return use;
    let accountId = ref.accountId ?? null;
    let email: string | null = null;
    if (ref.prospectQueueId) {
      const [q] = await db
        .select({ title: prospectQueue.title, industry: prospectQueue.industry, campaignId: prospectQueue.campaignId, rejectedAt: prospectQueue.rejectedAt, email: prospectQueue.email })
        .from(prospectQueue)
        .where(and(eq(prospectQueue.id, ref.prospectQueueId), eq(prospectQueue.workspaceId, workspaceId)))
        .limit(1);
      if (q) {
        use.prospectTitle = q.title;
        use.industry = q.industry;
        // A campaign that turned someone down does not lend them its sector:
        // "not a fit" is the opposite of "write to them as this market".
        if (!q.rejectedAt) use.campaignId = q.campaignId;
        email ??= q.email;
      }
    }
    if (!use.prospectTitle && ref.prospectId) {
      const [p] = await db
        .select({ title: prospects.title, industry: prospects.industry, accountId: prospects.accountId, email: prospects.email })
        .from(prospects)
        .where(and(eq(prospects.id, ref.prospectId), eq(prospects.workspaceId, workspaceId)))
        .limit(1);
      if (p) { use.prospectTitle = p.title; use.industry ??= p.industry; accountId ??= p.accountId; email ??= p.email; }
    }
    if (!use.prospectTitle && ref.contactId) {
      const [c] = await db
        .select({ title: contacts.title, accountId: contacts.accountId, email: contacts.email })
        .from(contacts)
        .where(and(eq(contacts.id, ref.contactId), eq(contacts.workspaceId, workspaceId)))
        .limit(1);
      if (c) { use.prospectTitle = c.title; accountId ??= c.accountId; email ??= c.email; }
    }
    if (!use.prospectTitle && ref.leadId) {
      const [l] = await db
        .select({ title: leads.title, email: leads.email })
        .from(leads)
        .where(and(eq(leads.id, ref.leadId), eq(leads.workspaceId, workspaceId)))
        .limit(1);
      if (l) { use.prospectTitle = l.title; email ??= l.email; }
    }
    if (accountId) {
      const [a] = await db
        .select({ industry: accounts.industry, sectorId: accounts.researchSectorId })
        .from(accounts)
        .where(and(eq(accounts.id, accountId), eq(accounts.workspaceId, workspaceId)))
        .limit(1);
      if (a) {
        if (!use.industry) use.industry = a.industry;
        // The sector the company was put in (import, approval): the composer
        // uses it only if it is still Researched or Verified.
        if (a.sectorId != null) use.accountSectorId = a.sectorId;
      }
    }
    // Also after a rejected campaign row: they may be in another campaign that kept them.
    if (use.campaignId == null) {
      const campaignId = await campaignOfPerson(db, workspaceId, { prospectId: ref.prospectId, email });
      if (campaignId != null) use.campaignId = campaignId;
    }
    if (ref.sequenceId) {
      const [s] = await db.select({ productId: sequences.productId }).from(sequences)
        .where(and(eq(sequences.id, ref.sequenceId), eq(sequences.workspaceId, workspaceId))).limit(1);
      if (s?.productId != null) use.productId = s.productId;
    }
    if (use.productId == null && (await campaignProduct(db, workspaceId, use.campaignId)) == null) {
      const leadId = ref.leadId ?? (await leadWithEmail(db, workspaceId, email));
      const productId = (await sequenceProductOfPerson(db, workspaceId, { ...ref, leadId }))
        ?? (leadId == null ? null : await enquiryProductOfLead(db, workspaceId, leadId));
      if (productId != null) use.productId = productId;
    }
  } catch {
    // Less to match on, never a failed writer.
  }
  return use;
}

/** The product somebody is being sold, by the same rule as what is written to them. Null when nothing says. */
export async function soldTo(workspaceId: number, ref: RecipientRef): Promise<number | null> {
  const use = await researchUseFor(workspaceId, "research", ref);
  const db = use.productId == null && use.campaignId != null ? await getDb() : null;
  return use.productId ?? (db ? campaignProduct(db, workspaceId, use.campaignId) : null);
}

/** A record named by type and id (meetings, workflows, calls) as a recipient reference. */
export function refFromRelated(type: string | null | undefined, id: number | null | undefined): RecipientRef {
  if (id == null) return {};
  switch (type) {
    case "contact": return { contactId: id };
    case "lead": return { leadId: id };
    case "prospect": return { prospectId: id };
    case "account": return { accountId: id };
    default: return {};
  }
}

/* ── By email address (the mailbox, the composer, proposals) ────────────── */

/**
 * The records an email address belongs to in this workspace: the newest
 * campaign prospect (which carries its campaign), the person, the contact and
 * the lead. Empty when it belongs to none.
 */
export async function recipientRefByEmail(workspaceId: number, email: string | null | undefined): Promise<RecipientRef> {
  const e = String(email ?? "").trim().toLowerCase();
  if (!e.includes("@")) return {};
  try {
    const db = await getDb();
    if (!db) return {};
    const [[q], [p], [c], [l]] = await Promise.all([
      db.select({ id: prospectQueue.id }).from(prospectQueue).where(and(eq(prospectQueue.workspaceId, workspaceId), eq(prospectQueue.email, e))).orderBy(desc(prospectQueue.id)).limit(1),
      db.select({ id: prospects.id }).from(prospects).where(and(eq(prospects.workspaceId, workspaceId), eq(prospects.email, e))).limit(1),
      db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.workspaceId, workspaceId), eq(contacts.email, e))).limit(1),
      db.select({ id: leads.id }).from(leads).where(and(eq(leads.workspaceId, workspaceId), eq(leads.email, e))).limit(1),
    ]);
    const ref: RecipientRef = {};
    if (q) ref.prospectQueueId = q.id;
    if (p) ref.prospectId = p.id;
    if (c) ref.contactId = c.id;
    if (l) ref.leadId = l.id;
    return ref;
  } catch {
    return {};
  }
}

const isEmpty = (ref: RecipientRef) => !Object.values(ref).some((v) => v != null);
const knowsSomething = (use: ResearchUse) => !!(use.prospectTitle || use.industry || use.campaignId != null || use.productId != null || use.accountSectorId != null || use.sectorId != null || use.personaId != null);

/**
 * Research for a recipient: the records named first, then the first of the
 * email addresses that belongs to a record. Nothing found is a bare use,
 * which the composer matches to nothing, so the writer behaves as before.
 */
export async function researchUseForRecipient(
  workspaceId: number,
  surface: ResearchSurface,
  ref: RecipientRef,
  emails: (string | null | undefined)[] = [],
): Promise<ResearchUse> {
  if (!isEmpty(ref)) {
    const use = await researchUseFor(workspaceId, surface, ref);
    if (knowsSomething(use)) return use;
  }
  for (const email of emails) {
    const byEmail = await recipientRefByEmail(workspaceId, email);
    if (isEmpty(byEmail)) continue;
    const use = await researchUseFor(workspaceId, surface, byEmail);
    if (knowsSomething(use)) return use;
  }
  return { surface };
}

/**
 * The other party in a mail thread: whoever last wrote that is not the
 * mailbox itself, else whom the mailbox last wrote to.
 */
export function threadCounterparty(messages: { fromEmail: string; toEmail?: string | null }[], ownEmail: string | null | undefined): string | null {
  const own = String(ownEmail ?? "").trim().toLowerCase();
  const notOwn = (e: string | null | undefined) => !!e && e.trim().toLowerCase() !== own;
  for (let i = messages.length - 1; i >= 0; i--) if (notOwn(messages[i].fromEmail)) return messages[i].fromEmail.trim();
  for (let i = messages.length - 1; i >= 0; i--) if (notOwn(messages[i].toEmail)) return messages[i].toEmail!.trim();
  return null;
}

/** A proposal's client: its linked contact and account, else its client email. Proposals read the "research" view. */
export async function researchUseForProposal(workspaceId: number, proposalId: number): Promise<ResearchUse> {
  try {
    const db = await getDb();
    if (!db) return { surface: "research" };
    const [p] = await db
      .select({ contactId: proposals.contactId, accountId: proposals.accountId, clientEmail: proposals.clientEmail })
      .from(proposals)
      .where(and(eq(proposals.id, proposalId), eq(proposals.workspaceId, workspaceId)))
      .limit(1);
    if (!p) return { surface: "research" };
    return researchUseForRecipient(workspaceId, "research", { contactId: p.contactId, accountId: p.accountId }, [p.clientEmail]);
  } catch {
    return { surface: "research" };
  }
}
