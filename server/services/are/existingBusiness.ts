/**
 * existingBusiness.ts — the people a campaign must not find on its own:
 * customers, and anyone at a company with a deal still open.
 *
 * 🔴 WHY (2026-12-25). Only the CRM source left them out (audit 2026-10-20,
 * A77). A web search, a paid people database, Campaign Routing or a campaign
 * proposal could still bring in the same person at the same customer, and the
 * campaign wrote to them as a stranger.
 *
 * Asked at every automatic way in: the engine's discovery, a scrape run from
 * the campaign page, routing, proposals and a campaign launch. Someone a
 * person adds by hand is their choice and is not checked.
 *
 * Who is matched: the company (its account, else its web address, else its
 * name when either side has no web address to compare), and by email or
 * LinkedIn profile anyone named on an open deal, wherever they work.
 *
 * A failed read throws. Not knowing who the customers are is no reason to
 * write to them, so the caller adds nobody.
 */
import { and, eq, inArray, notInArray } from "drizzle-orm";
import { accounts, contacts, customers, opportunities, opportunityContactRoles } from "../../../drizzle/schema";
import { stageIndexFor } from "../../_core/stageSemantics";
import type { getDb } from "../../db";
import { businessDomainFromEmail, isConsumerDomain, normalizeCompanyName, normalizeDomain } from "../company/normalize";
import { extractLinkedInIdentifier } from "../linkedinLookup";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

export type BusinessKind = "customer" | "open_deal";

/** Said of someone left out, on the campaign's log and in a skipped list. */
export const EXISTING_BUSINESS_REASON: Record<BusinessKind, string> = {
  customer: "Works at a customer",
  open_deal: "Has a deal open, or works at a company that does",
};

export type ExistingBusiness = {
  accounts: Map<number, BusinessKind>;
  /** Everyone named on an open deal, by contact id. */
  contacts: Set<number>;
  domains: Map<string, BusinessKind>;
  /** Company name → what it is, and whether its web address is known. */
  names: Map<string, { kind: BusinessKind; hasDomain: boolean }>;
  emails: Set<string>;
  profiles: Set<string>;
};

const PAGE = 1000;
const lower = (v: unknown) => String(v ?? "").trim().toLowerCase();
const profileKey = (v: unknown) => { const s = String(v ?? "").trim(); return s ? extractLinkedInIdentifier(s)?.toLowerCase() ?? "" : ""; };
const domainKey = (v: unknown) => { const d = normalizeDomain(String(v ?? "")); return d && !isConsumerDomain(d) ? d : ""; };

export async function loadExistingBusiness(db: Db, workspaceId: number): Promise<ExistingBusiness> {
  const out = { accounts: new Map<number, BusinessKind>(), contacts: new Set<number>() };
  const closed = (await stageIndexFor(db, workspaceId)).closedKeys();
  const openDeal = and(eq(opportunities.workspaceId, workspaceId), closed.length > 0 ? notInArray(opportunities.stage, closed) : undefined);
  const [customerRows, dealRows, roleRows] = await Promise.all([
    db.select({ id: customers.accountId }).from(customers).where(eq(customers.workspaceId, workspaceId)),
    db.select({ id: opportunities.accountId }).from(opportunities).where(openDeal),
    db.select({ id: opportunityContactRoles.contactId }).from(opportunityContactRoles)
      .innerJoin(opportunities, eq(opportunities.id, opportunityContactRoles.opportunityId))
      .where(and(eq(opportunityContactRoles.workspaceId, workspaceId), openDeal)),
  ]);
  for (const r of dealRows) if (Number(r.id) > 0) out.accounts.set(Number(r.id), "open_deal");
  // A customer with a deal open is said to be a customer.
  for (const r of customerRows) if (Number(r.id) > 0) out.accounts.set(Number(r.id), "customer");
  for (const r of roleRows) if (Number(r.id) > 0) out.contacts.add(Number(r.id));
  return businessOf(db, workspaceId, out);
}

/** These companies and contacts, with everything a person can be known to belong to them by. */
export async function businessOf(db: Db, workspaceId: number, who: Pick<ExistingBusiness, "accounts" | "contacts">): Promise<ExistingBusiness> {
  const out: ExistingBusiness = { ...who, domains: new Map(), names: new Map(), emails: new Set(), profiles: new Set() };
  const accountIds = Array.from(out.accounts.keys());
  for (let i = 0; i < accountIds.length; i += PAGE) {
    const rows = await db.select({ id: accounts.id, name: accounts.name, domain: accounts.domain }).from(accounts)
      .where(and(eq(accounts.workspaceId, workspaceId), inArray(accounts.id, accountIds.slice(i, i + PAGE))));
    for (const a of rows) {
      const kind = out.accounts.get(a.id)!;
      const domain = domainKey(a.domain);
      if (domain && out.domains.get(domain) !== "customer") out.domains.set(domain, kind);
      const name = normalizeCompanyName(a.name);
      const prior = name ? out.names.get(name) : undefined;
      // Two companies of one name: with an address missing from either, the name alone has to do.
      if (name) out.names.set(name, { kind: prior?.kind === "customer" ? "customer" : kind, hasDomain: !!domain && (prior?.hasDomain ?? true) });
    }
  }
  const contactIds = Array.from(out.contacts);
  for (let i = 0; i < contactIds.length; i += PAGE) {
    const rows = await db.select({ email: contacts.email, linkedinUrl: contacts.linkedinUrl }).from(contacts)
      .where(and(eq(contacts.workspaceId, workspaceId), inArray(contacts.id, contactIds.slice(i, i + PAGE))));
    for (const c of rows) {
      if (lower(c.email)) out.emails.add(lower(c.email));
      const profile = profileKey(c.linkedinUrl);
      if (profile) out.profiles.add(profile);
    }
  }
  return out;
}

export type BusinessPerson = {
  accountId?: number | null;
  linkedContactId?: number | null;
  email?: unknown;
  linkedinUrl?: unknown;
  companyName?: unknown;
  companyDomain?: unknown;
};

/** What this person is to the workspace already, or null when nothing on record says. */
export function existingBusinessKind(b: ExistingBusiness, p: BusinessPerson): BusinessKind | null {
  if (p.linkedContactId && b.contacts.has(Number(p.linkedContactId))) return "open_deal";
  if (lower(p.email) && b.emails.has(lower(p.email))) return "open_deal";
  const profile = profileKey(p.linkedinUrl);
  if (profile && b.profiles.has(profile)) return "open_deal";

  const own = p.accountId ? b.accounts.get(Number(p.accountId)) : undefined;
  if (own) return own;
  const domains = [domainKey(p.companyDomain), businessDomainFromEmail(lower(p.email))].filter(Boolean);
  for (const d of domains) {
    const kind = b.domains.get(d);
    if (kind) return kind;
  }
  const named = b.names.get(normalizeCompanyName(String(p.companyName ?? "")));
  // Both web addresses known, and different: another company of the same name.
  return named && !(named.hasDomain && domains.length > 0) ? named.kind : null;
}
