/**
 * suppression.ts — THE suppression check, for every engine and every channel.
 *
 * 🔴 THE BUG (audit 2026-10-20, A8). There are two lists, and each path read
 * a different slice of them:
 *
 *   email_suppressions      unsubscribes, bounces, spam complaints, manual —
 *                           keyed by email address
 *   are_suppression_list    the Revenue Engine's do-not-contact list — an
 *                           email, a LinkedIn profile URL OR a company domain
 *
 * The sequence engine and the draft senders read only the first. ARE's
 * enrolment read only the second, LinkedIn steps read neither, and nothing
 * anywhere read the LinkedIn-URL or domain columns — so "never contact anyone
 * at acme.com" and "never contact this LinkedIn profile" were rows that
 * stopped nobody.
 *
 * Now there is one question, asked the same way at discovery, enrolment and
 * every dispatch: is this PERSON suppressed for this CHANNEL?
 *
 * Channels. A bounce says an address does not work, not that the person asked
 * to be left alone, so a bounce stops email only. Everything else —
 * unsubscribe, spam complaint, manual, do-not-contact, competitor, existing
 * customer — is the person (or the workspace) saying no, and stops every
 * channel: someone who unsubscribed from a sales email should not get the
 * LinkedIn DM instead.
 *
 * Matching. Addresses compare trimmed and lower-cased (normalizeSuppressionEmail).
 * LinkedIn URLs compare by profile path ("in/jane-doe"), domains by bare host
 * ("acme.com"): the company domain a person carries, and their email's own
 * (the second was asked only when they carried none, so an address at a listed
 * company got through when its People row named another site). New rows are written normalised (normaliseAreSuppression);
 * older rows were stored as typed, so the read also matches the common
 * spellings of the same URL or domain.
 *
 * By person (audit 2026-10-20, F7). A suppression also carries the People row
 * it is about, where that is known (prospectId), and a caller that knows whose
 * address it is asks with `personId`: an opt-out then follows the person to a
 * new address, a merge or an enrichment, instead of stopping only the address
 * it arrived from. Bounces are never matched by person, by the rule above.
 *
 * Archived in People (2026-12-24). The engines, and every door into them, also
 * pass `archived: true`: someone set aside in People is not enrolled and gets
 * no further automatic step. A person's own one-off email or message doesn't
 * ask it: whoever writes to them has just decided to.
 *
 * Deleted from People (2027-01-01). A campaign keeps its own copy of the name
 * and the address, so a person deleted halfway went on hearing from it. The
 * campaigns also pass `deleted: true`: a row whose person is gone is stopped,
 * unless somebody in People holds the same address (a duplicate was deleted,
 * or they were added again). A contact's sequence doesn't ask it: the contact
 * is a record of its own, and still there.
 *
 * Through a shared mailbox (2026-12-31). Workspaces that send from the same
 * mailbox are one sender to the person, so an address that said no to one of
 * them, or bounced there, gets no email from the others either.
 */
import { and, eq, inArray, or, type SQL } from "drizzle-orm";
import { areSuppressionList, contacts, emailSuppressions, leads, prospectQueue, prospects } from "../../drizzle/schema";
import { getDb } from "../db";
import { normalizeSuppressionEmail } from "../unsubscribe";
import { ARCHIVED_PERSON } from "./personStanding";

export type SuppressionChannel = "email" | "linkedin" | "any";

export type SuppressionHit = {
  list: "email_suppressions" | "are_suppression_list" | "people";
  matched: "email" | "linkedin" | "domain" | "person";
  reason: string;
  /** The person said no to another workspace that sends from the same mailbox. */
  sharedMailbox?: true;
};

export type SuppressionTarget = {
  email?: string | null;
  linkedinUrl?: string | null;
  companyDomain?: string | null;
  /** The People row this is, when the caller knows it (F7). */
  personId?: number | null;
};

/** "https://www.linkedin.com/in/Jane-Doe/?trk=x" → "in/jane-doe"; a bare slug → "in/<slug>". */
export function normalizeLinkedinUrl(url: string | null | undefined): string | null {
  const raw = (url ?? "").trim().toLowerCase();
  if (!raw) return null;
  const m = raw.match(/linkedin\.com\/(.+)$/);
  let path = m
    ? m[1]
    : /^(in|pub|company|sales)\//.test(raw)
      ? raw
      : raw.includes("/") || raw.includes(".") ? "" : `in/${raw}`;
  path = path.split(/[?#]/)[0].replace(/\/+$/, "");
  return path || null;
}

/** "https://www.Acme.com/about" → "acme.com". */
export function normalizeDomain(domain: string | null | undefined): string | null {
  const raw = (domain ?? "").trim().toLowerCase();
  if (!raw) return null;
  const host = raw.replace(/^[a-z]+:\/\//, "").split(/[/?#]/)[0].replace(/:\d+$/, "").replace(/^www\./, "");
  return host.includes(".") ? host : null;
}

export function emailDomain(email: string | null | undefined): string | null {
  const e = normalizeSuppressionEmail(email);
  const at = e.lastIndexOf("@");
  return at > 0 ? normalizeDomain(e.slice(at + 1)) : null;
}

/** Every common spelling of one LinkedIn profile URL, for matching rows stored as typed. */
export function linkedinUrlVariants(url: string): string[] {
  const key = normalizeLinkedinUrl(url);
  return key ? linkedinVariants(key, url) : [];
}

/** The ways an older, un-normalised row may have stored the same profile. */
function linkedinVariants(key: string, raw: string): string[] {
  const out = new Set<string>([raw.trim()]);
  for (const scheme of ["https://www.", "http://www.", "https://", "http://", "www.", ""]) {
    out.add(`${scheme}linkedin.com/${key}`);
    out.add(`${scheme}linkedin.com/${key}/`);
  }
  return Array.from(out).filter(Boolean);
}

function domainVariants(host: string): string[] {
  const out = new Set<string>();
  for (const scheme of ["", "http://", "https://"]) {
    for (const www of ["", "www."]) {
      out.add(`${scheme}${www}${host}`);
      out.add(`${scheme}${www}${host}/`);
    }
  }
  return Array.from(out);
}

/** A row about to be written to are_suppression_list, in the form the read matches. */
export function normaliseAreSuppression<T extends SuppressionTarget>(row: T): T {
  const email = normalizeSuppressionEmail(row.email);
  const li = normalizeLinkedinUrl(row.linkedinUrl);
  const domain = normalizeDomain(row.companyDomain);
  return {
    ...row,
    email: email || null,
    linkedinUrl: li ? `https://www.linkedin.com/${li}` : null,
    companyDomain: domain,
  };
}

/**
 * Who a CRM record is, as findSuppression wants it: the address about to be
 * used, plus the LinkedIn profile and People row read from the record.
 *
 * Both lists can name a person without naming the address in hand: someone who
 * told a campaign to stop is on the do-not-contact list by their LinkedIn
 * profile or People row. The one-off senders (a contact's or lead's email, a
 * meeting proposal, a chat follow-up, an approved task) asked the older
 * isSuppressed instead, which reads email_suppressions by address only, so
 * that person still got them (sweep 2026-12-12).
 */
export async function recordSuppressionTarget(
  workspaceId: number,
  rec: { relatedType?: string | null; relatedId?: number | null; email?: string | null },
): Promise<SuppressionTarget> {
  const out: SuppressionTarget = { email: rec.email ?? null };
  const id = Number(rec.relatedId);
  if (!rec.relatedType || !(id > 0)) return out;
  const db = await getDb();
  if (!db) throw new Error("Database unavailable — suppression could not be checked");
  if (rec.relatedType === "contact") {
    const [c] = await db.select({ email: contacts.email, linkedinUrl: contacts.linkedinUrl, companyDomain: contacts.companyDomain, person: contacts.personProspectId })
      .from(contacts).where(and(eq(contacts.id, id), eq(contacts.workspaceId, workspaceId))).limit(1);
    if (c) return { email: rec.email ?? c.email, linkedinUrl: c.linkedinUrl, companyDomain: c.companyDomain, personId: c.person ?? null };
  } else if (rec.relatedType === "lead") {
    const [l] = await db.select({ email: leads.email, customFields: leads.customFields })
      .from(leads).where(and(eq(leads.id, id), eq(leads.workspaceId, workspaceId))).limit(1);
    if (l) return { email: rec.email ?? l.email, linkedinUrl: leadLinkedinUrl(l.customFields), personId: await personIdForLead(workspaceId, id) };
  } else if (rec.relatedType === "prospect") {
    const [p] = await db.select({ email: prospects.email, linkedinUrl: prospects.linkedinUrl, companyDomain: prospects.companyDomain })
      .from(prospects).where(and(eq(prospects.id, id), eq(prospects.workspaceId, workspaceId))).limit(1);
    if (p) return { email: rec.email ?? p.email, linkedinUrl: p.linkedinUrl, companyDomain: p.companyDomain, personId: id };
  }
  return out;
}

/**
 * The People row behind a lead, or null. The link is on the People side
 * (prospects.linkedLeadId), so a lead read on its own never carried a person,
 * and an opt-out that had followed the person to a new address did not stop
 * mail to the lead (app-wide review 2026-12-24).
 */
export async function personIdForLead(workspaceId: number, leadId: number): Promise<number | null> {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable — suppression could not be checked");
  const rows = await db.select({ id: prospects.id }).from(prospects)
    .where(and(eq(prospects.workspaceId, workspaceId), eq(prospects.linkedLeadId, leadId)));
  const ids = rows.map((r) => Number(r.id)).filter((n) => n > 0).sort((a, b) => a - b);
  return ids[0] ?? null;
}

/** A lead's LinkedIn profile: kept in its custom fields, not a column. */
export function leadLinkedinUrl(customFields: unknown): string | null {
  const v = (customFields as { linkedinUrl?: unknown } | null | undefined)?.linkedinUrl;
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/** Bounces stop email only; every other reason stops every channel. */
function stops(reason: string, channel: SuppressionChannel): boolean {
  return channel === "email" || reason !== "bounce";
}

/**
 * The first suppression that stops contacting this person on this channel, or
 * null. Throws if the database is unreachable: a sender that cannot ask must
 * not assume the answer is no.
 *
 * `domain: false` asks about the person only, not their company. A rep
 * writing from their own mailbox (My Mailbox, O34) must not be refused an
 * email to an existing customer because the customer's domain is on the
 * Revenue Engine's do-not-prospect list; the address itself still counts.
 *
 * `archived: true` also stops someone archived in People: automatic outreach only.
 * `deleted: true` also stops someone whose People row was deleted: campaigns only.
 */
export async function findSuppression(
  workspaceId: number,
  target: SuppressionTarget,
  channel: SuppressionChannel,
  opts: { domain?: boolean; archived?: boolean; deleted?: boolean } = {},
): Promise<SuppressionHit | null> {
  return (await suppressionHere(workspaceId, target, channel, opts)) ?? (channel === "linkedin" ? null : await suppressionThroughASharedMailbox(workspaceId, target.email, channel));
}

/** On the Revenue Engine's list: the person's own no, or an address that doesn't work. A company another workspace doesn't prospect says nothing here. */
const SAID_NO = new Set(["unsubscribe", "do_not_contact", "bounce"]);

/**
 * Workspaces that share a mailbox write from the same address (owner,
 * 2026-12-31), so somebody who told one of them to stop is left alone by the
 * others as well: to that person it is one sender. By address only, and only
 * what the person said or their mail server did.
 */
async function suppressionThroughASharedMailbox(workspaceId: number, address: string | null | undefined, channel: SuppressionChannel): Promise<SuppressionHit | null> {
  const email = normalizeSuppressionEmail(address);
  if (!email) return null;
  const { workspacesSharingWith } = await import("./lentMailboxes");
  const others = await workspacesSharingWith(workspaceId);
  if (others.length === 0) return null;
  const db = await getDb();
  if (!db) throw new Error("Database unavailable — suppression could not be checked");
  const byAddress = (await db.select({ reason: emailSuppressions.reason }).from(emailSuppressions)
    .where(and(inArray(emailSuppressions.workspaceId, others), eq(emailSuppressions.email, email)))).find((r) => stops(String(r.reason), channel));
  if (byAddress) return { list: "email_suppressions", matched: "email", reason: String(byAddress.reason), sharedMailbox: true };
  const listed = (await db.select({ reason: areSuppressionList.reason }).from(areSuppressionList)
    .where(and(inArray(areSuppressionList.workspaceId, others), eq(areSuppressionList.email, email)))).find((r) => SAID_NO.has(String(r.reason)) && stops(String(r.reason), channel));
  return listed ? { list: "are_suppression_list", matched: "email", reason: String(listed.reason), sharedMailbox: true } : null;
}

async function suppressionHere(
  workspaceId: number,
  target: SuppressionTarget,
  channel: SuppressionChannel,
  opts: { domain?: boolean; archived?: boolean; deleted?: boolean },
): Promise<SuppressionHit | null> {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable — suppression could not be checked");

  const email = normalizeSuppressionEmail(target.email);
  const liKey = normalizeLinkedinUrl(target.linkedinUrl);
  const domains = opts.domain === false ? [] : Array.from(new Set([normalizeDomain(target.companyDomain), emailDomain(email)])).filter((d): d is string => !!d);
  const personId = Number(target.personId) > 0 ? Number(target.personId) : null;
  /** A person match (F7): never a bounce, which is about an address. */
  const personMatch = (r: { prospectId?: unknown; reason: unknown }) =>
    personId !== null && Number(r.prospectId) === personId && String(r.reason) !== "bounce";

  if (email || personId) {
    const keys = [];
    if (email) keys.push(eq(emailSuppressions.email, email));
    if (personId) keys.push(eq(emailSuppressions.prospectId, personId));
    const rows = await db
      .select({ email: emailSuppressions.email, reason: emailSuppressions.reason, prospectId: emailSuppressions.prospectId })
      .from(emailSuppressions)
      .where(and(eq(emailSuppressions.workspaceId, workspaceId), keys.length === 1 ? keys[0] : or(...keys)));
    const byAddress = rows.find((r) => !!email && normalizeSuppressionEmail(r.email) === email && stops(String(r.reason), channel));
    if (byAddress) return { list: "email_suppressions", matched: "email", reason: String(byAddress.reason) };
    const byPerson = rows.find((r) => personMatch(r) && stops(String(r.reason), channel));
    if (byPerson) return { list: "email_suppressions", matched: "person", reason: String(byPerson.reason) };
  }

  if (opts.archived && (personId || email)) {
    const held = (by: SQL) => db
      .select({ id: prospects.id, status: prospects.verificationStatus })
      .from(prospects)
      .where(and(eq(prospects.workspaceId, workspaceId), by));
    let people = await held(personId ? eq(prospects.id, personId) : eq(prospects.email, email));
    if (opts.deleted && personId && people.length === 0) {
      people = email ? await held(eq(prospects.email, email)) : [];
      if (people.length === 0) return { list: "people", matched: "person", reason: "deleted" };
    }
    // By address, two People rows can hold it: archived only when every one is.
    if (people.length > 0 && people.every((p) => p.status === ARCHIVED_PERSON)) return { list: "people", matched: "person", reason: "archived" };
  }

  const any = [];
  if (email) any.push(eq(areSuppressionList.email, email));
  if (liKey) any.push(inArray(areSuppressionList.linkedinUrl, linkedinVariants(liKey, target.linkedinUrl ?? "")));
  if (domains.length) any.push(inArray(areSuppressionList.companyDomain, domains.flatMap(domainVariants)));
  if (personId) any.push(eq(areSuppressionList.prospectId, personId));
  if (any.length === 0) return null;
  const rows = await db
    .select({
      email: areSuppressionList.email,
      linkedinUrl: areSuppressionList.linkedinUrl,
      companyDomain: areSuppressionList.companyDomain,
      reason: areSuppressionList.reason,
      prospectId: areSuppressionList.prospectId,
    })
    .from(areSuppressionList)
    .where(and(eq(areSuppressionList.workspaceId, workspaceId), any.length === 1 ? any[0] : or(...any)));
  for (const r of rows) {
    if (!stops(String(r.reason), channel)) continue;
    const reason = String(r.reason);
    if (email && normalizeSuppressionEmail(r.email) === email) return { list: "are_suppression_list", matched: "email", reason };
    if (liKey && normalizeLinkedinUrl(r.linkedinUrl) === liKey) return { list: "are_suppression_list", matched: "linkedin", reason };
    if (domains.includes(normalizeDomain(r.companyDomain) ?? "")) return { list: "are_suppression_list", matched: "domain", reason };
    if (personMatch(r)) return { list: "are_suppression_list", matched: "person", reason };
  }
  return null;
}

/**
 * The People row a suppression being written is about, or null (F7). Tried
 * in order: a People id the writer already has (checked against the
 * workspace), a campaign row's People link, a contact's People link, then the
 * People row with that address (the lowest id). Null for a bounce, which is
 * about an address. Best effort: a failed lookup writes the suppression by
 * address, as before, and never stops it being written.
 */
export async function suppressionPersonId(
  workspaceId: number,
  hint: { reason?: string | null; prospectId?: number | null; prospectQueueId?: number | null; contactId?: number | null; email?: string | null },
): Promise<number | null> {
  if (hint.reason === "bounce") return null;
  try {
    const db = await getDb();
    if (!db) return null;
    if (hint.prospectId) {
      const [p] = await db.select({ id: prospects.id }).from(prospects)
        .where(and(eq(prospects.id, hint.prospectId), eq(prospects.workspaceId, workspaceId))).limit(1);
      if (p) return p.id;
    }
    if (hint.prospectQueueId) {
      const [q] = await db.select({ person: prospectQueue.personProspectId }).from(prospectQueue)
        .where(and(eq(prospectQueue.id, hint.prospectQueueId), eq(prospectQueue.workspaceId, workspaceId))).limit(1);
      if (q?.person) return Number(q.person);
    }
    if (hint.contactId) {
      const [c] = await db.select({ person: contacts.personProspectId }).from(contacts)
        .where(and(eq(contacts.id, hint.contactId), eq(contacts.workspaceId, workspaceId))).limit(1);
      if (c?.person) return Number(c.person);
    }
    const email = normalizeSuppressionEmail(hint.email);
    if (email) {
      const found = await db.select({ id: prospects.id }).from(prospects)
        .where(and(eq(prospects.workspaceId, workspaceId), eq(prospects.email, email)));
      const ids = found.map((r: { id: number }) => Number(r.id)).filter((n: number) => n > 0).sort((a: number, b: number) => a - b);
      if (ids.length) return ids[0];
    }
  } catch (e) {
    console.warn("[suppression] person lookup failed:", (e as Error)?.message ?? e);
  }
  return null;
}

export async function isPersonSuppressed(
  workspaceId: number,
  target: SuppressionTarget,
  channel: SuppressionChannel,
): Promise<boolean> {
  return (await findSuppression(workspaceId, target, channel)) !== null;
}

/**
 * May enrichment give this person a new address? Null means yes.
 *
 * Suppression is keyed by what was suppressed (an address, a LinkedIn profile,
 * a domain), and every send checks the address it is about to use. So a pass
 * that REPLACES an unsubscribed address with a newly found one made the person
 * mailable again: the new address is on no list (audit 2026-10-20, P86). Every
 * writer of a person's email asks this first, before it spends anything, with
 * every identity it knows: the address on file, the LinkedIn profile, the
 * domain, and for a campaign row its People row's.
 *
 * Bounces don't count, by the same rule the senders use: a bounce says the
 * address doesn't work, not that the person said no, and finding one that
 * works is what enrichment is for.
 */
export async function suppressionBlockingNewEmail(
  workspaceId: number,
  person: SuppressionTarget & { personProspectId?: number | null },
): Promise<SuppressionHit | null> {
  const targets: SuppressionTarget[] = [person];
  if (person.personProspectId) {
    const db = await getDb();
    if (!db) throw new Error("Database unavailable — suppression could not be checked");
    const [p] = await db
      .select({ email: prospects.email, linkedinUrl: prospects.linkedinUrl, companyDomain: prospects.companyDomain })
      .from(prospects)
      .where(and(eq(prospects.workspaceId, workspaceId), eq(prospects.id, person.personProspectId)))
      .limit(1);
    if (p) targets.push(p);
  }
  // The person themselves (F7): an opt-out recorded against their People row
  // stops a new address even when every address on file is clean.
  const personId = person.personProspectId ?? person.personId ?? null;
  for (const t of targets) {
    if (!t.email?.trim() && !t.linkedinUrl?.trim() && !t.companyDomain?.trim() && !personId) continue;
    const hit = await findSuppression(workspaceId, { ...t, personId }, "any");
    if (hit) return hit;
  }
  return null;
}

/** What a campaign writes down when People itself is the reason. Null for the lists. */
export function setAsideInPeople(hit: SuppressionHit): string | null {
  return hit.list !== "people" ? null : hit.reason === "deleted" ? "Deleted from People" : "Archived in People";
}

/** For logs and skip reasons. */
export function describeSuppression(hit: SuppressionHit): string {
  if (hit.list === "people") return hit.reason === "deleted" ? "record was deleted from People" : "record is archived in People";
  const what = hit.matched === "email" ? "address" : hit.matched === "linkedin" ? "LinkedIn profile" : hit.matched === "person" ? "person" : "company domain";
  const list = hit.list === "email_suppressions" ? "email suppression list" : "do-not-contact list";
  return `${what} is on the ${list}${hit.sharedMailbox ? " of a workspace that shares a mailbox with this one" : ""} (${hit.reason})`;
}
