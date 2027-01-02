/**
 * CompanyAssociationService — the heart of the feature.
 *
 * On prospect/contact ingestion, extracts company identity, matches or creates
 * a workspace account (+ a shared global organization), links the person, and
 * records a contact_account_link. Never throws into the ingestion path: company
 * association is best-effort metadata and must not block prospect creation.
 *
 * Auto-link policy: exact/high → link existing · possible (no conflict) → link
 * as needs_review · conflict → leave unlinked (needs_review) · no_match → create
 * new account. Prospects with no usable company identity are marked "missing".
 */
import { and, eq, inArray, isNull, ne, or } from "drizzle-orm";
import { getDb } from "../../db";
import {
  accounts, contacts, prospects, contactAccountLinks, prospectLinkedinEnrichments,
  globalOrganizations, organizationDomains, accountDomains, activities, leads, prospectQueue,
} from "../../../drizzle/schema";
import {
  normalizeCompanyName, normalizeDomain, normalizeWebsite, businessDomainFromEmail, nameSimilarity, nameVouchesForDomain,
} from "./normalize";
import {
  findWorkspaceAccountMatch, findGlobalOrganizationMatch, shouldAutoLink,
  type CompanyInput,
} from "./matchingService";
import { cleanScrapedField, usableDomainOrNull } from "../../../shared/fieldHygiene";
import { companyDomainFromUrl, companyFromUrl, looksLikeUrl } from "./nameRepair";
import { routeNewCompany } from "../companyRouting";
import { follows, LIVE_QUEUE } from "../addressFollow";
import { withIdentityRekey } from "../are/queueIdentity";

const insertId = (res: unknown): number => Number((res as { insertId?: number }[])[0]?.insertId ?? 0);

export interface AssociationResult {
  accountId: number | null;
  globalOrganizationId: number | null;
  created: boolean;
  status: "linked" | "needs_review" | "conflict" | "missing";
  score: number;
  /** What the decision was made from — filled on dry runs so a plan can be
   *  read without a database. `viaLinkedIn` says the company came from the
   *  person's LinkedIn profile rather than the record's own fields. */
  input?: { name: string | null; domain: string | null; emailDomain: string | null; viaLinkedIn: boolean; read: RecordCompanyRead };
  reasons?: string[];
  /** On a conflict: the account the person was held off. */
  conflictAccountId?: number | null;
}

/** How the record's own company fields were read — reported by dry runs. */
export interface RecordCompanyRead {
  /** The stored companyDomain was set aside because it equals the person's
   *  mailbox domain and nothing vouches for it (see below). */
  domainDemotedToMailbox: boolean;
  /** The stored companyDomain equals the mailbox domain but was KEPT because
   *  the company name vouches for it ("Marquette University" ↔ marquette.edu). */
  domainKeptByName: boolean;
  /** The stored company name was a placeholder ("<unknown>", "n/a"…). */
  namePlaceholder: boolean;
  /** The stored company name was a URL and was read as one. */
  nameWasUrl: boolean;
}

/**
 * Build a CompanyInput from a prospect-like row.
 *
 * LinkedIn first (owner directive 2026-08-13: "you must fall back on the
 * person's LinkedIn for their attached company record"). Their LinkedIn
 * profile states where they actually work; their mailbox does not. A parent,
 * board member or partner carries dc.gov, ftc.gov or a spouse's employer, and
 * treating that as their company is what split one org into six accounts.
 *
 * The record's own fields are read with three cautions, each learned from a
 * live dry run on 2026-08-17:
 *
 *  - `companyDomain` is NOT always a company source. Two enrichment paths
 *    fill a blank one from the person's mailbox (comprehensivePass §1b, the
 *    People-list read-repair; both ledger `email_domain`), and discovery's
 *    extraction has done the same without a ledger — "Oxford Memorial
 *    Library" arrived with stny.rr.com, "Holy Cross Academy" with bluefrog.com.
 *    When the stored domain EQUALS the mailbox domain we cannot tell
 *    agreement from copying, and a blank beats a plausible wrong one; it is
 *    demoted to mailbox status (recognition only, +35) unless LinkedIn wrote
 *    it or the company NAME vouches for it (nameVouchesForDomain: "Marquette
 *    University" ↔ marquette.edu keeps; "Holy Cross Academy" ↔ bluefrog.com
 *    does not). When it differs it cannot have been copied and is kept.
 *  - `company` can be a placeholder token ("<unknown>") — truthy garbage
 *    that would mint an account named "<unknown>". shared/fieldHygiene is
 *    the one cleaner for that vocabulary.
 *  - `company` can be a URL ("https://facebook.com/acxiomcorp", "carrier.com").
 *    Read the way the account-name repair reads it: slug as the name, the
 *    host as a website candidate only when it is the company's own site.
 */
export function companyInputFromProspect(
  p: {
    company?: string | null; companyDomain?: string | null; email?: string | null;
    city?: string | null; state?: string | null; country?: string | null;
    fieldProvenance?: unknown;
  },
  linkedin?: { companyName?: string | null; companyDomain?: string | null } | null,
  read?: RecordCompanyRead,
): CompanyInput {
  const emailDomain = businessDomainFromEmail(p.email) || null;

  // The record's name, cleaned.
  const rawName = cleanScrapedField(p.company, 200) ?? null;
  const namePlaceholder = !!(p.company && String(p.company).trim()) && !rawName;
  const nameWasUrl = looksLikeUrl(rawName);
  const recName = nameWasUrl ? companyFromUrl(rawName) : rawName;
  const hostFromName = nameWasUrl ? companyDomainFromUrl(rawName) : null; // null for social hosts

  // The record's domain, with the mailbox caution. companyDomainFromUrl also
  // drops social hosts ("facebook.com" is nobody's company domain).
  const storedDomain = companyDomainFromUrl(usableDomainOrNull(p.companyDomain));
  const prov = (p.fieldProvenance as { companyDomain?: { source?: string } } | null | undefined)?.companyDomain?.source;
  const equalsMailbox = !!storedDomain && !!emailDomain && normalizeDomain(storedDomain) === normalizeDomain(emailDomain);
  const vouched = equalsMailbox && nameVouchesForDomain(recName, storedDomain);
  const demote = equalsMailbox && prov !== "linkedin" && !vouched;
  const recDomain = demote ? null : storedDomain;

  const liName = linkedin?.companyName?.trim() || null;
  const liDomain = linkedin?.companyDomain?.trim() || null;
  if (read) {
    // Reported only when it changed the outcome — a LinkedIn domain
    // supersedes the record's either way.
    read.domainDemotedToMailbox = demote && !liDomain;
    read.domainKeptByName = vouched && prov !== "linkedin" && !liDomain;
    read.namePlaceholder = namePlaceholder;
    read.nameWasUrl = nameWasUrl;
  }
  return {
    name: liName ?? recName,
    domain: liDomain ?? recDomain,
    website: liDomain ?? recDomain ?? hostFromName,
    // Kept ONLY so matching can recognise an existing account that already
    // owns this domain. It is never allowed to name or create a company —
    // see createWorkspaceAccount and hasUsableIdentity.
    emailDomain,
    hqCity: p.city ?? null, hqState: p.state ?? null, hqCountry: p.country ?? null,
  };
}

/**
 * A mailbox domain alone is NOT a company identity. If it were, every person
 * whose employer we don't know would mint a company named after their mail
 * host — which is exactly how the 2026-08-13 run produced hundreds of
 * accounts. Identity means a name, or a domain we believe is the company's.
 */
function hasUsableIdentity(input: CompanyInput): boolean {
  return !!(normalizeCompanyName(input.name) || normalizeDomain(input.domain) || normalizeDomain(input.website));
}

async function emitCompanyActivity(ws: number, accountId: number, subject: string, actorUserId?: number | null) {
  const db = await getDb();
  if (!db) return;
  try {
    await db.insert(activities).values({
      workspaceId: ws, type: "system", relatedType: "account", relatedId: accountId,
      subject: subject.slice(0, 240), actorUserId: actorUserId ?? null,
    } as never);
  } catch { /* best-effort */ }
}

export interface LinkedInCompanyFacts {
  companyName?: string | null;
  companyDomain?: string | null;
}

/**
 * The company each person's LinkedIn profile says they work for, batched.
 * This is the source of truth for "who does this person work for" — a mailbox
 * domain is not (owner directive 2026-08-13).
 */
export async function linkedInCompanyFactsFor(
  workspaceId: number, prospectIds: number[],
): Promise<Map<number, LinkedInCompanyFacts>> {
  const out = new Map<number, LinkedInCompanyFacts>();
  if (prospectIds.length === 0) return out;
  const db = await getDb();
  if (!db) return out;
  for (let i = 0; i < prospectIds.length; i += 500) {
    const chunk = prospectIds.slice(i, i + 500);
    const rows = await db
      .select({
        prospectId: prospectLinkedinEnrichments.prospectId,
        companyName: prospectLinkedinEnrichments.currentCompanyName,
        companyDomain: prospectLinkedinEnrichments.currentCompanyDomain,
      })
      .from(prospectLinkedinEnrichments)
      .where(and(
        eq(prospectLinkedinEnrichments.workspaceId, workspaceId),
        inArray(prospectLinkedinEnrichments.prospectId, chunk),
      ));
    for (const r of rows) {
      if (!r.companyName && !r.companyDomain) continue;
      if (!out.has(r.prospectId)) out.set(r.prospectId, { companyName: r.companyName, companyDomain: r.companyDomain });
    }
  }
  return out;
}

/** Find or create the shared global organization for a company identity. */
export async function upsertGlobalOrganization(input: CompanyInput): Promise<number | null> {
  const db = await getDb();
  if (!db) return null;
  if (!hasUsableIdentity(input)) return null;

  const match = await findGlobalOrganizationMatch(input);
  if (match.organizationId && (match.confidence === "exact_match" || match.confidence === "high_confidence")) {
    return match.organizationId;
  }
  // No emailDomain fallback: a company's domain must come from a company
  // source (LinkedIn, or the record's own companyDomain), never from where
  // one person happens to collect mail. A blank domain is honest and the
  // brand/adopt path fills it later; a mailbox domain is a wrong answer that
  // then poisons matching, linking and email-pattern enrichment.
  const domain = normalizeDomain(input.domain) || normalizeDomain(input.website) || null;
  // A domain-only identity is named by its label ("70facesmedia"), the way
  // the URL-name repair would name it — never by the URL-shaped domain string.
  const name = (input.name && input.name.trim()) || companyFromUrl(domain) || domain || "Unknown company";
  const res = await db.insert(globalOrganizations).values({
    name: name.slice(0, 200), normalizedName: normalizeCompanyName(name) || name.toLowerCase(),
    domain, normalizedDomain: domain, websiteUrl: normalizeWebsite(input.website) || (domain ? `https://${domain}` : null),
    linkedinCompanyUrl: input.linkedinCompanyUrl ?? null,
    headquartersCity: input.hqCity ?? null, headquartersState: input.hqState ?? null, headquartersCountry: input.hqCountry ?? null,
    dataStatus: "partial",
  } as never);
  const orgId = insertId(res);
  if (domain) {
    await db.insert(organizationDomains).values({
      globalOrganizationId: orgId, domain, normalizedDomain: domain, isPrimary: true, sourceType: "prospect_import",
    } as never);
  }
  return orgId;
}

/** Create a workspace account from a company identity. */
export async function createWorkspaceAccount(ws: number, input: CompanyInput, sourceType: string): Promise<number> {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  // No emailDomain fallback: a company's domain must come from a company
  // source (LinkedIn, or the record's own companyDomain), never from where
  // one person happens to collect mail. A blank domain is honest and the
  // brand/adopt path fills it later; a mailbox domain is a wrong answer that
  // then poisons matching, linking and email-pattern enrichment.
  const domain = normalizeDomain(input.domain) || normalizeDomain(input.website) || null;
  // A domain-only identity is named by its label ("70facesmedia"), the way
  // the URL-name repair would name it — never by the URL-shaped domain string.
  const name = (input.name && input.name.trim()) || companyFromUrl(domain) || domain || "Unknown company";
  const orgId = await upsertGlobalOrganization(input);
  const res = await db.insert(accounts).values({
    workspaceId: ws, name: name.slice(0, 200), domain,
    normalizedName: normalizeCompanyName(name) || name.toLowerCase(), normalizedDomain: domain,
    websiteUrl: normalizeWebsite(input.website) || (domain ? `https://${domain}` : null),
    linkedinCompanyUrl: input.linkedinCompanyUrl ?? null,
    globalOrganizationId: orgId,
    hqCity: input.hqCity ?? null, hqState: input.hqState ?? null, hqCountry: input.hqCountry ?? null,
    sourceType, dataStatus: "partial", logoStatus: "unknown", crmSyncStatus: "not_synced",
    ...(await routeNewCompany(db, ws, { name, hqState: input.hqState, hqCountry: input.hqCountry })),
  } as never);
  const accountId = insertId(res);
  if (domain) {
    await db.insert(accountDomains).values({
      workspaceId: ws, accountId, domain, normalizedDomain: domain, isPrimary: true, sourceType,
    } as never);
  }
  await emitCompanyActivity(ws, accountId, `Company created from prospect: ${name}`);
  return accountId;
}

async function linkPerson(opts: {
  ws: number; personType: "prospect" | "contact"; personId: number; accountId: number;
  globalOrganizationId: number | null; relationshipType: string; sourceType: string;
  confidence: number; titleAtCompany?: string | null;
}) {
  const db = await getDb();
  if (!db) return;
  const { ws, personType, personId, accountId } = opts;
  // De-dupe: skip if a current link to this account already exists.
  const [existing] = await db.select({ id: contactAccountLinks.id }).from(contactAccountLinks)
    .where(and(eq(contactAccountLinks.workspaceId, ws), eq(contactAccountLinks.personType, personType),
      eq(contactAccountLinks.personId, personId), eq(contactAccountLinks.accountId, accountId))).limit(1);
  if (existing) await db.update(contactAccountLinks).set({ isCurrent: true } as never).where(and(eq(contactAccountLinks.workspaceId, ws), eq(contactAccountLinks.id, existing.id)));
  else {
    await db.insert(contactAccountLinks).values({
      workspaceId: ws, personType, personId, accountId, globalOrganizationId: opts.globalOrganizationId,
      relationshipType: opts.relationshipType, sourceType: opts.sourceType,
      confidence: String(opts.confidence), titleAtCompany: opts.titleAtCompany ?? null, isCurrent: true,
    } as never);
  }
}

/**
 * Associate one prospect to a company. Returns the resolution. Never throws.
 *
 * `dryRun` makes the same decision and writes nothing — no account, no link,
 * no status — and returns it with the input and reasons attached, so a whole
 * run can be planned and read before it moves anything.
 */
export async function associateProspectToCompany(prospect: {
  id: number; workspaceId: number; company?: string | null; companyDomain?: string | null;
  email?: string | null; title?: string | null; city?: string | null; state?: string | null; country?: string | null;
  fieldProvenance?: unknown;
}, opts?: { sourceType?: string; linkedin?: LinkedInCompanyFacts | null; dryRun?: boolean }): Promise<AssociationResult> {
  const sourceType = opts?.sourceType ?? "prospect_import";
  const dryRun = opts?.dryRun === true;
  const db = await getDb();
  if (!db) return { accountId: null, globalOrganizationId: null, created: false, status: "missing", score: 0 };

  try {
    // The caller may pass LinkedIn facts it already batched; otherwise read
    // them here. Either way LinkedIn is what says where this person works.
    const linkedin = opts?.linkedin !== undefined
      ? opts.linkedin
      : (await linkedInCompanyFactsFor(prospect.workspaceId, [prospect.id])).get(prospect.id) ?? null;
    const read: RecordCompanyRead = { domainDemotedToMailbox: false, domainKeptByName: false, namePlaceholder: false, nameWasUrl: false };
    const input = companyInputFromProspect(prospect, linkedin, read);
    const viaLinkedIn = !!(linkedin?.companyName?.trim() || linkedin?.companyDomain?.trim());
    const planInput = {
      name: input.name ?? null, domain: input.domain ?? null, emailDomain: input.emailDomain ?? null, viaLinkedIn, read,
    };
    if (!hasUsableIdentity(input)) {
      if (!dryRun) {
        await db.update(prospects).set({ companyMatchStatus: "missing" } as never)
          .where(and(eq(prospects.workspaceId, prospect.workspaceId), eq(prospects.id, prospect.id)));
      }
      return { accountId: null, globalOrganizationId: null, created: false, status: "missing", score: 0, input: planInput, reasons: [] };
    }

    const match = await findWorkspaceAccountMatch(prospect.workspaceId, input);
    let accountId: number | null = null;
    let created = false;
    let status: AssociationResult["status"] = "linked";

    if (match.accountId && shouldAutoLink(match.confidence)) {
      accountId = match.accountId;
    } else if (match.accountId && match.confidence === "possible_match" && !match.conflict) {
      accountId = match.accountId; status = "needs_review";
    } else if (match.confidence === "conflict") {
      // Do not auto-link on conflicting identifiers — flag for review.
      if (!dryRun) {
        await db.update(prospects).set({ companyMatchStatus: "conflict" } as never)
          .where(and(eq(prospects.workspaceId, prospect.workspaceId), eq(prospects.id, prospect.id)));
      }
      return { accountId: null, globalOrganizationId: null, created: false, status: "conflict", score: match.score, input: planInput, reasons: match.reasons, conflictAccountId: match.accountId };
    } else if (dryRun) {
      // Would create. Nothing to point at yet.
      return { accountId: null, globalOrganizationId: null, created: true, status: "linked", score: match.score, input: planInput, reasons: match.reasons };
    } else {
      accountId = await createWorkspaceAccount(prospect.workspaceId, input, sourceType);
      created = true;
    }

    if (dryRun) {
      return { accountId, globalOrganizationId: match.globalOrganizationId, created: false, status, score: match.score, input: planInput, reasons: match.reasons };
    }

    // Resolve global org for the account.
    const [acct] = await db.select({ orgId: accounts.globalOrganizationId }).from(accounts)
      .where(and(eq(accounts.workspaceId, prospect.workspaceId), eq(accounts.id, accountId!))).limit(1);
    let orgId = acct?.orgId ?? null;
    if (!orgId) {
      orgId = await upsertGlobalOrganization(input);
      if (orgId) await db.update(accounts).set({ globalOrganizationId: orgId } as never)
        .where(and(eq(accounts.workspaceId, prospect.workspaceId), eq(accounts.id, accountId!)));
    }

    await db.update(prospects).set({
      accountId, globalOrganizationId: orgId, companyMatchStatus: status,
    } as never).where(and(eq(prospects.workspaceId, prospect.workspaceId), eq(prospects.id, prospect.id)));

    await linkPerson({
      ws: prospect.workspaceId, personType: "prospect", personId: prospect.id, accountId: accountId!,
      globalOrganizationId: orgId, relationshipType: created ? "imported_company" : "current_employer",
      sourceType, confidence: match.score, titleAtCompany: prospect.title ?? null,
    });
    await leaveOthers(prospect.workspaceId, prospect.id, accountId!);
    if (!created) await emitCompanyActivity(prospect.workspaceId, accountId!, "Prospect linked to company");

    return { accountId, globalOrganizationId: orgId, created, status, score: match.score, input: planInput, reasons: match.reasons };
  } catch (e) {
    console.error(`[company] associate prospect ${prospect.id} failed:`, (e as Error).message);
    return { accountId: null, globalOrganizationId: null, created: false, status: "missing", score: 0 };
  }
}

/**
 * A person's company was edited: they are linked to the one it names now
 * (2027-01-01). The link stayed on the old one, so their page showed the new
 * name and opened the old company, whose own page still listed them.
 *
 * What the person typed decides, not their LinkedIn profile; and a web address
 * left standing beside a name unlike the old one, and that the new one doesn't
 * speak for, belongs to the old company. It makes way for the new one's: the
 * next campaign they are approved in would take them back by it.
 * Their contact goes along, as it does with a corrected address: it is where a
 * company's deals look for who to name.
 */
export async function followCompanyEdit(before: EditedPerson, after: EditedPerson): Promise<void> {
  const companyDomain = await moveToCompany(before, after);
  await copiesFollow(after.workspaceId, [{ was: before, company: after.company ?? null, companyDomain }]);
}

/** The company itself: their link, their contact, and the web address they have now. */
async function moveToCompany(before: EditedPerson, after: EditedPerson): Promise<string | null> {
  const typed = after.companyDomain || null;
  const was = normalizeCompanyName(before.company), is = normalizeCompanyName(after.company);
  const sameSite = normalizeDomain(before.companyDomain) === normalizeDomain(after.companyDomain);
  if (was === is && sameSite) return typed;
  const db = await getDb();
  if (!db) return typed;
  const oldSite = sameSite && !!is && nameSimilarity(was, is) < 0.6 && !nameVouchesForDomain(after.company, after.companyDomain);
  const r = await associateProspectToCompany({ ...after, companyDomain: oldSite ? null : after.companyDomain }, { sourceType: "person_edit", linkedin: null });
  if (r.accountId === before.accountId) return typed;
  // No company any more, or one that only a person can tell apart: not the old one.
  if (!r.accountId) {
    await db.update(prospects).set({ accountId: null }).where(and(eq(prospects.workspaceId, after.workspaceId), eq(prospects.id, after.id)));
    await leaveOthers(after.workspaceId, after.id, null);
    return typed;
  }
  let companyDomain = typed;
  if (oldSite && companyDomain) {
    const [now] = await db.select({ domain: accounts.domain }).from(accounts).where(and(eq(accounts.workspaceId, after.workspaceId), eq(accounts.id, r.accountId))).limit(1);
    companyDomain = now?.domain || null;
    await db.update(prospects).set({ companyDomain }).where(and(eq(prospects.workspaceId, after.workspaceId), eq(prospects.id, after.id)));
  }
  const theirs = after.linkedContactId ? or(eq(contacts.personProspectId, after.id), eq(contacts.id, after.linkedContactId)) : eq(contacts.personProspectId, after.id);
  await db.update(contacts).set({ accountId: r.accountId, companyName: after.company || null, companyDomain })
    .where(and(eq(contacts.workspaceId, after.workspaceId), theirs, before.accountId ? or(isNull(contacts.accountId), eq(contacts.accountId, before.accountId)) : isNull(contacts.accountId)));
  return companyDomain;
}
type EditedPerson = Parameters<typeof associateProspectToCompany>[0] & Copied & { accountId?: number | null };
/** A person as their company stood on them before the change. */
type Copied = { id: number; company?: string | null; companyDomain?: string | null; linkedContactId?: number | null; linkedLeadId?: number | null };

/**
 * A corrected company reaches every copy of it (2027-01-01). A campaign's row
 * keeps its own, and its emails are filled from that: whoever's company was
 * put right, or whose company was renamed, was written to under the old name.
 * So did their lead. By the rule of a corrected name: a copy that says
 * something else by itself stays. Never throws: what was typed is saved.
 */
async function copiesFollow(ws: number, moves: Array<{ was: Copied; company?: string | null; companyDomain?: string | null }>): Promise<void> {
  const by = new Map(moves.map((m) => [m.was.id, m]));
  const patchFor = (m: { was: Copied; company?: string | null; companyDomain?: string | null } | undefined, copy: { company: string | null; companyDomain?: string | null }) => ({
    ...(m?.company !== undefined && follows(copy.company, m.was.company, m.company) ? { company: m.company } : {}),
    ...(m?.companyDomain !== undefined && copy.companyDomain !== undefined && follows(copy.companyDomain, m.was.companyDomain, m.companyDomain) ? { companyDomain: m.companyDomain } : {}),
  });
  /** One write for all that change alike. */
  const write = async (patches: Array<{ id: number; patch: { company?: string | null; companyDomain?: string | null } }>, set: (ids: number[], patch: { company?: string | null; companyDomain?: string | null }) => Promise<unknown>) => {
    const alike = new Map<string, number[]>();
    for (const { id, patch } of patches) if (Object.keys(patch).length) { const k = JSON.stringify(patch); alike.set(k, [...(alike.get(k) ?? []), id]); }
    for (const [k, ids] of Array.from(alike)) for (const part of inParts(ids)) await set(part, JSON.parse(k));
  };
  const named = ({ company, ...rest }: { company?: string | null; companyDomain?: string | null }) => (company === undefined ? rest : { ...rest, companyName: company });
  try {
    const db = await getDb();
    if (!db) return;
    for (const ids of inParts(Array.from(by.keys()))) {
      const people = ids.map((id) => by.get(id)!);
      const leadOf = new Map(people.filter((m) => m.was.linkedLeadId).map((m) => [m.was.linkedLeadId!, m]));
      const contactOf = new Map(people.filter((m) => m.was.linkedContactId).map((m) => [m.was.linkedContactId!, m]));
      const [rows, theirLeads, theirContacts] = await Promise.all([
        db.select({ id: prospectQueue.id, personId: prospectQueue.personProspectId, company: prospectQueue.companyName, companyDomain: prospectQueue.companyDomain }).from(prospectQueue)
          .where(and(eq(prospectQueue.workspaceId, ws), inArray(prospectQueue.personProspectId, ids), inArray(prospectQueue.sequenceStatus, [...LIVE_QUEUE]))),
        leadOf.size ? db.select({ id: leads.id, company: leads.company }).from(leads).where(and(eq(leads.workspaceId, ws), inArray(leads.id, Array.from(leadOf.keys())))) : [],
        db.select({ id: contacts.id, personId: contacts.personProspectId, company: contacts.companyName, companyDomain: contacts.companyDomain }).from(contacts)
          .where(and(eq(contacts.workspaceId, ws), contactOf.size ? or(inArray(contacts.personProspectId, ids), inArray(contacts.id, Array.from(contactOf.keys()))) : inArray(contacts.personProspectId, ids))),
      ]);
      await write(rows.map((q) => ({ id: q.id, patch: patchFor(by.get(q.personId!), q) })), (of, patch) =>
        db.update(prospectQueue).set(withIdentityRekey(named(patch))).where(and(eq(prospectQueue.workspaceId, ws), inArray(prospectQueue.id, of))));
      await write(theirLeads.map((l) => ({ id: l.id, patch: patchFor(leadOf.get(l.id), l) })), (of, patch) =>
        db.update(leads).set(patch).where(and(eq(leads.workspaceId, ws), inArray(leads.id, of))));
      await write(theirContacts.map((c) => ({ id: c.id, patch: patchFor(by.get(c.personId ?? 0) ?? contactOf.get(c.id), c) })), (of, patch) =>
        db.update(contacts).set(named(patch)).where(and(eq(contacts.workspaceId, ws), inArray(contacts.id, of))));
    }
  } catch (e) {
    console.error("[association] a corrected company did not reach every copy:", (e as Error)?.message ?? e);
  }
}
/** A list of ids too long is read row by row: 150 at a time. */
const inParts = (ids: number[]) => Array.from({ length: Math.ceil(ids.length / 150) }, (_, i) => ids.slice(i * 150, i * 150 + 150));

/** The company put right on a lead is the person's too, where theirs said the same. */
export async function followLeadsCompany(ws: number, leadId: number, was: string | null, now: string | null | undefined): Promise<void> {
  const db = now?.trim() ? await getDb() : null;
  if (!db) return;
  const [p] = await db.select().from(prospects).where(and(eq(prospects.workspaceId, ws), eq(prospects.linkedLeadId, leadId))).limit(1);
  if (!p || !follows(p.company, was, now)) return;
  await db.update(prospects).set({ company: now }).where(and(eq(prospects.workspaceId, ws), eq(prospects.id, p.id)));
  await followCompanyEdit(p, { ...p, company: now! });
}

/**
 * A company's own name or website was changed: its people carry both in words
 * of their own, and the People list shows those (owner report 2026-08-26). By
 * the link to the company, or by its website for somebody linked to none; never
 * by a name alone, which may be another company's. A new website takes the
 * place of the old one only; one of a person's own stays. Nobody's address
 * changes.
 */
export async function carryCompanyEdit(workspaceId: number, accountId: number, to: { name?: string; domain?: { from: string | null; to: string } }): Promise<void> {
  const db = await getDb();
  if (!db || (!to.name && !to.domain)) return;
  const cols = { id: prospects.id, company: prospects.company, companyDomain: prospects.companyDomain, linkedContactId: prospects.linkedContactId, linkedLeadId: prospects.linkedLeadId };
  const [acct] = await db.select({ normalizedDomain: accounts.normalizedDomain }).from(accounts)
    .where(and(eq(accounts.workspaceId, workspaceId), eq(accounts.id, accountId))).limit(1);
  const atIt = (domain?: string | null) => domain ? or(eq(prospects.accountId, accountId), and(isNull(prospects.accountId), eq(prospects.companyDomain, domain))) : eq(prospects.accountId, accountId);
  const people = await db.select({ ...cols, accountId: prospects.accountId }).from(prospects).where(and(eq(prospects.workspaceId, workspaceId), atIt(acct?.normalizedDomain)));
  if (to.domain) {
    const { from, to: domain } = to.domain;
    const old = (col: typeof prospects.companyDomain | typeof contacts.companyDomain) => (from ? or(isNull(col), eq(col, from)) : isNull(col));
    await db.update(prospects).set({ companyDomain: domain }).where(and(eq(prospects.workspaceId, workspaceId), eq(prospects.accountId, accountId), old(prospects.companyDomain)));
    await db.update(contacts).set({ companyDomain: domain }).where(and(eq(contacts.workspaceId, workspaceId), eq(contacts.accountId, accountId), old(contacts.companyDomain)));
  }
  if (to.name) {
    await db.update(prospects).set({ company: to.name }).where(and(eq(prospects.workspaceId, workspaceId), atIt(acct?.normalizedDomain)));
    await db.update(contacts).set({ companyName: to.name }).where(and(eq(contacts.workspaceId, workspaceId), eq(contacts.accountId, accountId)));
  }
  const moved = (p: (typeof people)[number]) => to.domain && p.accountId === accountId && (!p.companyDomain || p.companyDomain === to.domain.from) ? { companyDomain: to.domain.to } : {};
  await copiesFollow(workspaceId, people.map((was) => ({ was, ...(to.name ? { company: to.name } : {}), ...moved(was) })));
}

/**
 * The company a person is at is on their row; this writes the link its page
 * lists them by (2027-01-01). Without it they were at a company that didn't
 * show them.
 */
export async function listAtCompany(ws: number, personId: number, accountId: number, sourceType: string, title?: string | null): Promise<void> {
  await linkPerson({ ws, personType: "prospect", personId, accountId, globalOrganizationId: null, relationshipType: "current_employer", sourceType, confidence: 100, titleAtCompany: title });
  await leaveOthers(ws, personId, accountId);
}

/** Somebody made from a contact is at the contact's company, unless they have one. */
export async function joinContactsCompany(ws: number, personId: number, contactId: number): Promise<void> {
  const db = await getDb();
  if (!db) return;
  const [[p], [c]] = await Promise.all([
    db.select({ accountId: prospects.accountId, title: prospects.title }).from(prospects).where(and(eq(prospects.workspaceId, ws), eq(prospects.id, personId))).limit(1),
    db.select({ accountId: contacts.accountId }).from(contacts).where(and(eq(contacts.workspaceId, ws), eq(contacts.id, contactId))).limit(1),
  ]);
  if (!p || p.accountId || !c?.accountId) return;
  await db.update(prospects).set({ accountId: c.accountId }).where(and(eq(prospects.workspaceId, ws), eq(prospects.id, personId), isNull(prospects.accountId)));
  await listAtCompany(ws, personId, c.accountId, "crm_contact", p.title);
}

/** They are at one company: their links to any other, and those of their contact, say where they were. */
async function leaveOthers(ws: number, prospectId: number, accountId: number | null) {
  const db = await getDb();
  if (!db) return;
  const as = await db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.workspaceId, ws), eq(contacts.personProspectId, prospectId)));
  const theirs = (type: "prospect" | "contact", ids: number[]) => and(eq(contactAccountLinks.personType, type), inArray(contactAccountLinks.personId, ids));
  await db.update(contactAccountLinks).set({ isCurrent: false } as never)
    .where(and(eq(contactAccountLinks.workspaceId, ws),
      as.length ? or(theirs("prospect", [prospectId]), theirs("contact", as.map((c) => c.id))) : theirs("prospect", [prospectId]),
      ...(accountId ? [ne(contactAccountLinks.accountId, accountId)] : [])));
}

export interface AssociationRunStats {
  processed: number;
  /** Auto-linked to an existing account (exact/high) — plus, on a real run,
   *  people linked to an account the same run created. */
  linked: number;
  /** New accounts created (a real run) / people who would create one (dry). */
  created: number;
  needsReview: number;
  conflict: number;
  missing: number;
  /** People whose company came from their LinkedIn profile. */
  viaLinkedIn: number;
  /** People whose stored companyDomain equalled their mailbox domain and was
   *  read as a mailbox (recognition only), not as the company's domain. */
  domainDemotedToMailbox: number;
  /** People whose stored companyDomain equalled their mailbox domain and was
   *  KEPT because the company name vouches for it. */
  domainKeptByName: number;
  /** People whose stored company name was a placeholder / a URL. */
  namePlaceholders: number;
  nameUrls: number;
}

/** What a dry run would do, grouped so it can be read. Estimates: in a real
 *  run the first person at a new company creates it and the rest link to it,
 *  which is why `wouldCreateAccounts` groups people by name. */
export interface AssociationPlan extends AssociationRunStats {
  dryRun: true;
  /** Distinct new accounts (grouped by normalized name). */
  wouldCreateAccounts: number;
  /** New accounts that would carry a domain from a company source. */
  wouldCreateWithDomain: number;
  /** New names that ALSO exist as a live account in the workspace — a same-
   *  name duplicate in the making. Should be zero; if not, the matcher has a
   *  gap. (Exact name with no conflict links as needs_review by design.) */
  nameCollisions: Array<{ name: string; people: number }>;
  /** Names where different people supply different domains: in a real run
   *  the first creates the account and the rest hit a domain conflict. */
  domainVariants: Array<{ name: string; domains: string[]; people: number }>;
  /** Largest would-be creations, for eyeballing what is about to exist. */
  createSample: Array<{ name: string; domain: string | null; people: number; viaLinkedIn: number }>;
  /** Some of the conflicts, with the matcher's reasons and the account the
   *  person was held off (its domain, and whether that domain is verified or
   *  human-pinned — an unverified one no longer vetoes; see matchingService). */
  conflictSample: Array<{
    prospectId: number; name: string | null; domain: string | null; emailDomain: string | null; reasons: string[];
    against: { accountId: number; name: string; domain: string | null; verified: boolean; overridden: boolean } | null;
  }>;
}

/**
 * Associate every prospect in the workspace that isn't linked yet (account_id
 * IS NULL) and has usable company data. Serves both post-import sweeps and the
 * one-time backfill. Idempotent — already-linked prospects are skipped.
 *
 * `dryRun` plans the same run without writing and returns an AssociationPlan.
 */
export async function associateUnlinkedProspects(
  workspaceId: number, limit = 3000, sourceType = "prospect_import",
  opts?: { dryRun?: boolean },
): Promise<AssociationRunStats | AssociationPlan> {
  const db = await getDb();
  const dryRun = opts?.dryRun === true;
  const stats: AssociationRunStats = { processed: 0, linked: 0, created: 0, needsReview: 0, conflict: 0, missing: 0, viaLinkedIn: 0, domainDemotedToMailbox: 0, domainKeptByName: 0, namePlaceholders: 0, nameUrls: 0 };
  if (!db) return stats;
  const rows = await db.select().from(prospects)
    .where(and(eq(prospects.workspaceId, workspaceId), isNull(prospects.accountId))).limit(limit);
  // One batched read instead of a LinkedIn lookup per prospect.
  const linkedin = await linkedInCompanyFactsFor(workspaceId, rows.map((p) => p.id));

  const creates = new Map<string, { name: string; domains: Map<string, number>; people: number; viaLinkedIn: number }>();
  const conflicts: Array<Omit<AssociationPlan["conflictSample"][number], "against"> & { accountId: number | null }> = [];

  for (const p of rows) {
    const r = await associateProspectToCompany(p as never, { sourceType, linkedin: linkedin.get(p.id) ?? null, dryRun });
    stats.processed++;
    if (r.input?.viaLinkedIn) stats.viaLinkedIn++;
    if (r.input?.read.domainDemotedToMailbox) stats.domainDemotedToMailbox++;
    if (r.input?.read.domainKeptByName) stats.domainKeptByName++;
    if (r.input?.read.namePlaceholder) stats.namePlaceholders++;
    if (r.input?.read.nameWasUrl) stats.nameUrls++;
    if (r.created) stats.created++;
    // A real run's creations also link the person (kept for the UI's toast);
    // a dry run's "would create" is not a link to anything yet.
    if (r.status === "linked" && (!r.created || !dryRun)) stats.linked++;
    else if (r.status === "needs_review") stats.needsReview++;
    else if (r.status === "conflict") stats.conflict++;
    else if (r.status === "missing") stats.missing++;

    if (!dryRun) continue;
    if (r.created && r.input) {
      const key = normalizeCompanyName(r.input.name) || normalizeDomain(r.input.domain) || "?";
      const g = creates.get(key) ?? { name: r.input.name ?? r.input.domain ?? "?", domains: new Map(), people: 0, viaLinkedIn: 0 };
      g.people++;
      if (r.input.viaLinkedIn) g.viaLinkedIn++;
      const d = normalizeDomain(r.input.domain);
      if (d) g.domains.set(d, (g.domains.get(d) ?? 0) + 1);
      creates.set(key, g);
    } else if (r.status === "conflict" && conflicts.length < 100 && r.input) {
      conflicts.push({ prospectId: p.id, name: r.input.name, domain: r.input.domain, emailDomain: r.input.emailDomain, reasons: r.reasons ?? [], accountId: r.conflictAccountId ?? null });
    }
  }
  if (!dryRun) return stats;

  // Which of the would-be names already exist live in this workspace?
  const names = Array.from(creates.keys()).filter((k) => k !== "?");
  const existing = new Set<string>();
  for (let i = 0; i < names.length; i += 500) {
    const chunk = names.slice(i, i + 500);
    const found = await db.select({ n: accounts.normalizedName }).from(accounts)
      .where(and(eq(accounts.workspaceId, workspaceId), isNull(accounts.archivedAt), inArray(accounts.normalizedName, chunk)));
    for (const f of found) if (f.n) existing.add(f.n);
  }

  // The accounts the conflicts were held off, so the plan explains itself.
  const againstIds = Array.from(new Set(conflicts.map((c) => c.accountId).filter((x): x is number => !!x)));
  const against = new Map<number, AssociationPlan["conflictSample"][number]["against"]>();
  for (let i = 0; i < againstIds.length; i += 500) {
    const chunk = againstIds.slice(i, i + 500);
    const rows = await db.select({ id: accounts.id, name: accounts.name, domain: accounts.domain, brandVerifiedAt: accounts.brandVerifiedAt, brandOverride: accounts.brandOverride })
      .from(accounts).where(and(eq(accounts.workspaceId, workspaceId), inArray(accounts.id, chunk)));
    for (const a of rows) {
      against.set(a.id, { accountId: a.id, name: a.name, domain: a.domain, verified: !!a.brandVerifiedAt, overridden: !!(a.brandOverride as { domain?: unknown } | null)?.domain });
    }
  }

  const groups = Array.from(creates.entries());
  const plan: AssociationPlan = {
    ...stats, dryRun: true,
    wouldCreateAccounts: groups.length,
    wouldCreateWithDomain: groups.filter(([, g]) => g.domains.size > 0).length,
    nameCollisions: groups.filter(([k]) => existing.has(k)).map(([, g]) => ({ name: g.name, people: g.people })),
    domainVariants: groups.filter(([, g]) => g.domains.size > 1)
      .map(([, g]) => ({ name: g.name, domains: Array.from(g.domains.keys()), people: g.people })),
    createSample: groups.sort((a, b) => b[1].people - a[1].people).slice(0, 40).map(([, g]) => ({
      name: g.name,
      domain: g.domains.size ? Array.from(g.domains.entries()).sort((a, b) => b[1] - a[1])[0][0] : null,
      people: g.people, viaLinkedIn: g.viaLinkedIn,
    })),
    conflictSample: conflicts.map(({ accountId, ...c }) => ({ ...c, against: (accountId && against.get(accountId)) || null })),
  };
  return plan;
}

