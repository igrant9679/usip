/**
 * A person or a company somebody types in (2027-01-01). Both came only by an
 * import, a search, a form or a reply: whoever was handed a business card had
 * to make a spreadsheet of one row, and the New deal box said "Add a company
 * first" and led to a page that couldn't.
 *
 * One record each. An address or a LinkedIn profile that is in People is that
 * person, whatever name was typed, and a website that is in Companies is that
 * company: they are named, and nothing is written. The same name alone may be
 * somebody else, so that is asked ("anotherOne" is the answer).
 */
import { TRPCError } from "@trpc/server";
import { and, eq, isNull } from "drizzle-orm";
import { printableName, usableEmailOrNull } from "@shared/fieldHygiene";
import { accounts, prospects } from "../../drizzle/schema";
import type { getDb } from "../db";
import { userPinProvenance } from "./company/accountProvenance";
import { associateProspectToCompany, listAtCompany } from "./company/associationService";
import { findWorkspaceAccountMatch, shouldAutoLink } from "./company/matchingService";
import { businessDomainFromEmail, isConsumerDomain, normalizeDomain } from "./company/normalize";
import { CONFIDENCE } from "./enrichment/fieldMerge";
import { extractLinkedInIdentifier } from "./linkedinLookup";
import { findPersonForRow, upsertPersonForRow } from "./personLink";
import { ARCHIVED_PERSON } from "./personStanding";
import { findSuppression } from "./suppression";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
const SOURCE = "added_by_hand";
const refuse = (message: string) => new TRPCError({ code: "BAD_REQUEST", message });

export type PersonByHand = {
  firstName: string; lastName?: string | null; email?: string | null; phone?: string | null; title?: string | null;
  linkedinUrl?: string | null;
  /** The company they are at: one that is here, or the name of one. */
  accountId?: number | null; company?: string | null;
  /** Somebody by this name is here, and this is another person. */
  anotherOne?: boolean;
};
export type AddedPerson = {
  id: number; name: string;
  /** They were here: nothing was written. `sure` when it is their address or profile, not their name alone. */
  existed: boolean; sure: boolean; archived: boolean;
  /** Their address is on a list that stops every email to them. */
  doNotEmail: boolean;
};

export async function addPersonByHand(db: Db, workspaceId: number, input: PersonByHand): Promise<AddedPerson> {
  const email = emailTyped(input.email), linkedinUrl = profileTyped(input.linkedinUrl);
  const company = await companyOf(db, workspaceId, input, email);

  const row = {
    id: 0, campaignId: 0, sourceType: SOURCE,
    firstName: input.firstName.trim(), lastName: input.lastName?.trim() || null, email, linkedinUrl,
    phone: input.phone?.trim() || null, title: input.title?.trim() || null,
    companyName: company?.name ?? (input.company?.trim() || null), companyDomain: company?.domain ?? null,
  };
  const { person, tier } = await findPersonForRow(workspaceId, row);
  const sure = tier === "email" || tier === "linkedin";
  if (person && (sure || !input.anotherOne)) {
    return {
      id: person.id, name: printableName(person.firstName, person.lastName) || person.email || "This person",
      existed: true, sure, archived: person.verificationStatus === ARCHIVED_PERSON, doNotEmail: false,
    };
  }

  const made = await upsertPersonForRow(workspaceId, row, { source: "user", confidence: CONFIDENCE.user }, { allowNameOnly: true, notByName: input.anotherOne });
  if (!made) throw refuse("Type their first name.");
  if (company) {
    await db.update(prospects).set({ accountId: company.id, globalOrganizationId: company.globalOrganizationId, companyMatchStatus: "linked" })
      .where(and(eq(prospects.workspaceId, workspaceId), eq(prospects.id, made.personId)));
    await listAtCompany(workspaceId, made.personId, company.id, SOURCE, row.title);
  } else if (row.companyName) {
    await associateProspectToCompany({ id: made.personId, workspaceId, company: row.companyName, companyDomain: null, email, title: row.title }, { sourceType: SOURCE, linkedin: null });
  }
  const stopped = email ? await findSuppression(workspaceId, { email, linkedinUrl }, "email") : null;
  return { id: made.personId, name: printableName(row.firstName, row.lastName) || email || "This person", existed: false, sure: false, archived: false, doNotEmail: !!stopped };
}

/** The company picked; or, with none named, the one whose website their address is at. */
async function companyOf(db: Db, workspaceId: number, input: PersonByHand, email: string | null) {
  const cols = { id: accounts.id, name: accounts.name, domain: accounts.domain, globalOrganizationId: accounts.globalOrganizationId };
  const live = and(eq(accounts.workspaceId, workspaceId), isNull(accounts.archivedAt));
  if (input.accountId) {
    const [a] = await db.select(cols).from(accounts).where(and(live, eq(accounts.id, input.accountId))).limit(1);
    if (!a) throw refuse("That company is no longer here. Choose another.");
    return a;
  }
  const domain = input.company?.trim() ? "" : businessDomainFromEmail(email);
  if (!domain) return null;
  const at = await db.select(cols).from(accounts).where(and(live, eq(accounts.normalizedDomain, domain))).limit(2);
  return at.length === 1 ? at[0] : null;
}

/** What was typed as somebody's email address. Blank is none; half an address is refused. */
export function emailTyped(raw: string | null | undefined): string | null {
  const email = usableEmailOrNull(raw);
  if (raw?.trim() && !email) throw refuse("That isn't a whole email address.");
  return email;
}

/** What was typed as somebody's LinkedIn profile, as a link that opens: "linkedin.com/in/…" alone led nowhere. */
export function profileTyped(raw: string | null | undefined): string | null {
  if (!raw?.trim()) return null;
  const slug = extractLinkedInIdentifier(raw);
  if (!slug) throw refuse("That isn't the address of a LinkedIn profile. It looks like linkedin.com/in/their-name.");
  return `https://www.linkedin.com/in/${slug}`;
}

/** What was typed as a company's website, as its domain. Blank is none; anything else that isn't one is refused. */
export function websiteTyped(raw: string | null | undefined): string | null {
  if (!raw?.trim()) return null;
  const domain = normalizeDomain(raw);
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) throw refuse("That isn't a website. It looks like example.org.");
  if (isConsumerDomain(domain)) throw refuse(`${domain} is where people have their own mail, not a company's website.`);
  return domain;
}

/** Its web address is that of its website and no page of its own: it follows a new one. */
export function isItsSite(url: string | null | undefined, domain: string | null | undefined): boolean {
  return !url || (/^(https?:\/\/)?[^/]+\/?$/i.test(url.trim()) && (!domain || normalizeDomain(url) === normalizeDomain(domain)));
}

/** The company that is here already: surely (its website or LinkedIn page), or by its name alone. */
export async function companyHere(workspaceId: number, typed: { name: string; domain: string | null; linkedinCompanyUrl?: string | null }): Promise<{ id: number; sure: boolean } | null> {
  const m = await findWorkspaceAccountMatch(workspaceId, typed);
  if (!m.accountId || m.conflict) return null;
  if (shouldAutoLink(m.confidence)) return { id: m.accountId, sure: true };
  return m.confidence === "possible_match" ? { id: m.accountId, sure: false } : null;
}

/** A name or a website somebody typed is theirs: no nightly lookup changes it back (the account ledger, roadmap P2.1). */
export function typedByHand(ledger: unknown, typed: { name?: string; domain?: string | null }): Record<string, unknown> {
  const out = { ...((ledger ?? {}) as Record<string, unknown>) }, pin = userPinProvenance(new Date().toISOString());
  if (typed.name !== undefined) out.name = pin;
  if (typed.domain) out.domain = pin; else if (typed.domain === null) delete out.domain;
  return out;
}
