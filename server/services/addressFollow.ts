/**
 * addressFollow.ts — when a person's email address changes or stops being
 * theirs, every copy of it follows.
 *
 * 🔴 WHY (2026-12-25). One person can have a People row, the contact and the
 * lead made from it, and a campaign's row, each with its own copy of the
 * address. Correcting one left the others writing to the wrong one, and a
 * person LinkedIn showed at a new company kept their old work address marked
 * valid, so sequences and campaigns went on writing to it.
 *
 *   carryCorrectedAddress  a person typed a new address on one record: each
 *                          linked record still holding the OLD one takes it,
 *                          with the old one's verdict and "has left" note gone
 *                          and an opt-out kept by the old address alone goes with
 *                          them
 *   carryCorrectedDetails  the same for a name, a job title and a phone number
 *   shareFoundAddress      Velocity found the person a new address itself: the
 *                          contact made from them takes it, when it has none
 *                          or still holds the old one, and so does the lead
 *                          still holding the old one
 *   retireOldWorkAddress   LinkedIn shows a new employer: an address at the
 *                          old one is marked invalid and set aside, on every
 *                          record that holds it. Nothing is looked up or paid
 *                          for; a new address, or someone verifying this one
 *                          again, puts the person back in use
 *
 * A record with a different address of its own is never touched.
 */
import { and, eq, inArray, ne, or } from "drizzle-orm";
import { accounts, activities, areSuppressionList, contacts, emailSuppressions, leads, prospectLinkedinEnrichments, prospectQueue, prospects } from "../../drizzle/schema";
import { isGenericInboxEmail } from "../../shared/genericEmail";
import { recordAudit } from "../audit";
import type { getDb } from "../db";
import { normalizeSuppressionEmail } from "../unsubscribe";
import { withIdentityRekey } from "./are/queueIdentity";
import { businessDomainFromEmail, nameSimilarity, nameVouchesForDomain, normalizeCompanyName, normalizeDomain } from "./company/normalize";
import { CONFIDENCE } from "./enrichment/fieldMerge";
import { namesakes } from "./formerAddresses";
import type { DetectedChange } from "./linkedinEnrichment/snapshot";
import { suppressionBlockingNewEmail } from "./suppression";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

const sameAddress = (a: string | null | undefined, b: string | null | undefined) =>
  !!a?.trim() && a.trim().toLowerCase() === (b ?? "").trim().toLowerCase();

/** Who noted "has left the company": this file, or a person's reply (referralHandler), which only a new address undoes. */
const JOB_CHANGE = "LinkedIn job change";

/** Campaign rows still being worked. A finished one keeps the address it was sent to. */
export const LIVE_QUEUE = ["pending", "approved", "enrolled", "paused", "sourcing"] as const;

export type AddressVerdict = { status: string; at: Date };

/**
 * `from` was replaced by `to` on one record of this person. `on` is that
 * record, already saved by the caller. `verdict` is what a check of the new
 * address said, when one was made. Returns how many copies followed.
 */
export async function carryCorrectedAddress(
  db: Db,
  workspaceId: number,
  input: { on: { personId?: number; contactId?: number; leadId?: number }; from: string | null | undefined; to: string | null | undefined; actorUserId: number | null; verdict?: AddressVerdict },
): Promise<{ people: number; contacts: number; leads: number; campaigns: number }> {
  const out = { people: 0, contacts: 0, leads: 0, campaigns: 0 };
  const to = input.to?.trim();
  if (!to || !input.from?.trim() || sameAddress(input.from, to)) return out;

  const personId = await personOf(db, workspaceId, input.on);
  await carryOptOut(db, workspaceId, { personId, contactId: input.on.contactId ?? null }, input.from, to, input.actorUserId);
  if (!personId) return out;
  const [person] = await db.select({
    id: prospects.id, email: prospects.email, linkedContactId: prospects.linkedContactId, linkedLeadId: prospects.linkedLeadId, fieldProvenance: prospects.fieldProvenance,
  }).from(prospects).where(and(eq(prospects.id, personId), eq(prospects.workspaceId, workspaceId))).limit(1);
  if (!person) return out;

  const audit = (entityType: string, entityId: number, before: string | null) =>
    recordAudit({ workspaceId, actorUserId: input.actorUserId, action: "update", entityType, entityId, before: { email: before }, after: { email: to, reason: "address corrected on a linked record" } });

  if (person.id !== input.on.personId && sameAddress(person.email, input.from)) {
    const ledger = {
      ...((person.fieldProvenance ?? {}) as Record<string, unknown>),
      email: { source: "user", confidence: CONFIDENCE.user, at: new Date().toISOString(), ...(input.verdict ? { verification: input.verdict.status } : {}) },
    };
    await db.update(prospects)
      .set({ email: to, emailStatus: input.verdict?.status ?? null, emailVerifiedAt: input.verdict?.at ?? null, fieldProvenance: ledger } as never)
      .where(and(eq(prospects.id, person.id), eq(prospects.workspaceId, workspaceId)));
    await audit("prospect", person.id, person.email);
    out.people++;
  }

  for (const c of await linkedContacts(db, workspaceId, person)) {
    if (c.id === input.on.contactId || !sameAddress(c.email, input.from)) continue;
    await db.update(contacts).set({
      email: to, emailVerificationStatus: input.verdict?.status ?? null, emailVerifiedAt: input.verdict?.at ?? null, ...clearDeparted(c.customFields),
    } as never).where(and(eq(contacts.id, c.id), eq(contacts.workspaceId, workspaceId)));
    await audit("contact", c.id, c.email);
    out.contacts++;
  }

  if (person.linkedLeadId && person.linkedLeadId !== input.on.leadId) {
    const [l] = await db.select({ id: leads.id, email: leads.email, customFields: leads.customFields }).from(leads)
      .where(and(eq(leads.id, person.linkedLeadId), eq(leads.workspaceId, workspaceId))).limit(1);
    if (l && sameAddress(l.email, input.from)) {
      await db.update(leads).set({ email: to, ...clearDeparted(l.customFields) } as never).where(and(eq(leads.id, l.id), eq(leads.workspaceId, workspaceId)));
      await audit("lead", l.id, l.email);
      out.leads++;
    }
  }

  const queued = await db.select({ id: prospectQueue.id, email: prospectQueue.email, linkedinUrl: prospectQueue.linkedinUrl, companyDomain: prospectQueue.companyDomain, personProspectId: prospectQueue.personProspectId })
    .from(prospectQueue)
    .where(and(eq(prospectQueue.workspaceId, workspaceId), eq(prospectQueue.personProspectId, person.id), inArray(prospectQueue.sequenceStatus, [...LIVE_QUEUE])));
  for (const q of queued) {
    if (!sameAddress(q.email, input.from)) continue;
    // As a campaign adopting an address from People does (are/emailGate): not
    // for someone who opted out, and not into a second copy of one sequence.
    if (await suppressionBlockingNewEmail(workspaceId, q)) continue;
    const [twin] = await db.select({ id: prospectQueue.id }).from(prospectQueue)
      .where(and(eq(prospectQueue.workspaceId, workspaceId), ne(prospectQueue.id, q.id), eq(prospectQueue.email, to), inArray(prospectQueue.sequenceStatus, ["enrolled", "paused"]))).limit(1);
    if (twin) continue;
    await db.update(prospectQueue).set(withIdentityRekey({ email: to.slice(0, 320) }) as never)
      .where(and(eq(prospectQueue.id, q.id), eq(prospectQueue.workspaceId, workspaceId)));
    out.campaigns++;
  }
  return out;
}

/**
 * Whoever asked to be left alone asked it at every address (2027-01-02). An
 * opt-out names the person when they were in People then, and stops them
 * whatever address they have. One kept by the address alone (on the list before
 * they were added), or naming their other row, stopped nothing once the address
 * was put right, so the new one goes on the list as well, as a merge does it
 * (contactMerge). A bounce stays with the address it is about, and so does an
 * opt-out that is somebody else's.
 */
async function carryOptOut(db: Db, workspaceId: number, who: { personId: number | null; contactId: number | null }, from: string, to: string, actorUserId: number | null): Promise<void> {
  const was = normalizeSuppressionEmail(from), email = normalizeSuppressionEmail(to);
  const [site, engine] = await Promise.all([
    db.select({ reason: emailSuppressions.reason, personId: emailSuppressions.prospectId }).from(emailSuppressions)
      .where(and(eq(emailSuppressions.workspaceId, workspaceId), eq(emailSuppressions.email, was), ne(emailSuppressions.reason, "bounce"))),
    db.select({ reason: areSuppressionList.reason, personId: areSuppressionList.prospectId }).from(areSuppressionList)
      .where(and(eq(areSuppressionList.workspaceId, workspaceId), eq(areSuppressionList.email, was), ne(areSuppressionList.reason, "bounce"))),
  ]);
  const named = [...site, ...engine].map((r) => r.personId).filter((id): id is number => !!id);
  const people = who.personId && named.length ? await db.select({ id: prospects.id, firstName: prospects.firstName, lastName: prospects.lastName }).from(prospects)
    .where(and(eq(prospects.workspaceId, workspaceId), inArray(prospects.id, [...named, who.personId]))) : [];
  const me = people.find((p) => p.id === who.personId);
  const goesAlong = (r: { personId: number | null }) => !r.personId
    || (r.personId !== who.personId && !!me && people.some((p) => p.id === r.personId && namesakes(p, me)));

  const bySite = site.find(goesAlong), byEngine = engine.find(goesAlong);
  if (bySite) {
    const [there] = await db.select({ id: emailSuppressions.id }).from(emailSuppressions)
      .where(and(eq(emailSuppressions.workspaceId, workspaceId), eq(emailSuppressions.email, email), eq(emailSuppressions.reason, bySite.reason))).limit(1);
    if (!there) await db.insert(emailSuppressions).values({
      workspaceId, email, reason: bySite.reason, source: "correction", contactId: who.contactId, prospectId: who.personId, notes: `Carried from ${was} when their address was corrected.`,
    });
  }
  if (byEngine) {
    const [there] = await db.select({ id: areSuppressionList.id }).from(areSuppressionList)
      .where(and(eq(areSuppressionList.workspaceId, workspaceId), eq(areSuppressionList.email, email), ne(areSuppressionList.reason, "bounce"))).limit(1);
    if (!there) await db.insert(areSuppressionList).values({ workspaceId, email, reason: byEngine.reason, addedByUserId: actorUserId, prospectId: who.personId });
  }
}

type On = { personId?: number; contactId?: number; leadId?: number };

/** Whose record this is: the person in People it was made from. */
async function personOf(db: Db, workspaceId: number, on: On): Promise<number | null> {
  if (on.personId) return on.personId;
  if (on.contactId) {
    const [c] = await db.select({ person: contacts.personProspectId }).from(contacts)
      .where(and(eq(contacts.id, on.contactId), eq(contacts.workspaceId, workspaceId))).limit(1);
    if (c?.person) return c.person;
    const [p] = await db.select({ id: prospects.id }).from(prospects)
      .where(and(eq(prospects.workspaceId, workspaceId), eq(prospects.linkedContactId, on.contactId))).limit(1);
    if (p) return p.id;
  }
  if (!on.leadId) return null;
  const [p] = await db.select({ id: prospects.id }).from(prospects)
    .where(and(eq(prospects.workspaceId, workspaceId), eq(prospects.linkedLeadId, on.leadId))).limit(1);
  return p?.id ?? null;
}

/** What a person is called and does, as each record made from them keeps it. */
export type Details = { firstName?: string | null; lastName?: string | null; title?: string | null; phone?: string | null };
const same = (a: string | null | undefined, b: string | null | undefined) => (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();

/** A copy follows a change when it still says what was there, or nothing. */
export function follows(copy: string | null | undefined, was: string | null | undefined, now: string | null | undefined): boolean {
  return (now ?? "") !== (was ?? "") && (copy ?? "") !== (now ?? "") && (same(copy, was) || !copy?.trim());
}

/** What of `copy` follows: what it still holds as it was, or has blank. A name is one thing, both halves of it. */
export function detailsThatFollow(copy: Details, before: Details, after: Details): { firstName?: string; lastName?: string; title?: string | null; phone?: string | null } {
  const out: ReturnType<typeof detailsThatFollow> = {};
  const first = after.firstName ?? before.firstName, last = after.lastName ?? before.lastName;
  const renamed = (first ?? "") !== (before.firstName ?? "") || (last ?? "") !== (before.lastName ?? "");
  if (renamed && first && same(copy.firstName, before.firstName) && same(copy.lastName, before.lastName)) Object.assign(out, { firstName: first, lastName: last ?? "" });
  for (const k of ["title", "phone"] as const) {
    if (after[k] !== undefined && follows(copy[k], before[k], after[k])) out[k] = after[k];
  }
  return out;
}

/**
 * Somebody corrected a person's name, job title or phone number on one record
 * (2027-01-01). Their contact kept the old one for good: no page edits a
 * contact by itself, so their deals, their company and every sequence went on
 * with the name that had been put right. A record that says something else by
 * itself keeps it. Never throws: what was typed is saved either way.
 */
export async function carryCorrectedDetails(db: Db, workspaceId: number, input: { on: On; before: Details; after: Details; actorUserId: number | null }): Promise<number> {
  const follow = (copy: Details) => { const p = detailsThatFollow(copy, input.before, input.after); return Object.keys(p).length ? p : null; };
  if (!follow(input.before)) return 0;
  let followed = 0;
  try {
    const personId = await personOf(db, workspaceId, input.on);
    const [person] = personId ? await db.select({
      id: prospects.id, firstName: prospects.firstName, lastName: prospects.lastName, title: prospects.title, phone: prospects.phone,
      linkedContactId: prospects.linkedContactId, linkedLeadId: prospects.linkedLeadId,
    }).from(prospects).where(and(eq(prospects.id, personId), eq(prospects.workspaceId, workspaceId))).limit(1) : [];
    if (!person) return 0;
    const took = async (entityType: string, copy: Details & { id: number }, patch: object) => {
      const before = Object.fromEntries(Object.keys(patch).map((k) => [k, copy[k as keyof Details] ?? null]));
      await recordAudit({ workspaceId, actorUserId: input.actorUserId, action: "update", entityType, entityId: copy.id, before, after: { ...patch, reason: "corrected on a linked record" } });
      followed++;
    };

    if (person.id !== input.on.personId) {
      const patch = follow(person);
      if (patch) { await db.update(prospects).set(patch).where(and(eq(prospects.id, person.id), eq(prospects.workspaceId, workspaceId))); await took("prospect", person, patch); }
    }
    for (const c of await linkedContacts(db, workspaceId, person)) {
      const patch = c.id === input.on.contactId ? null : follow(c);
      if (patch) { await db.update(contacts).set(patch).where(and(eq(contacts.id, c.id), eq(contacts.workspaceId, workspaceId))); await took("contact", c, patch); }
    }
    if (person.linkedLeadId && person.linkedLeadId !== input.on.leadId) {
      const [l] = await db.select({ id: leads.id, firstName: leads.firstName, lastName: leads.lastName, title: leads.title, phone: leads.phone }).from(leads)
        .where(and(eq(leads.id, person.linkedLeadId), eq(leads.workspaceId, workspaceId))).limit(1);
      const patch = l && follow(l);
      if (patch) { await db.update(leads).set(patch).where(and(eq(leads.id, l.id), eq(leads.workspaceId, workspaceId))); await took("lead", l, patch); }
    }
    const queued = await db.select({ id: prospectQueue.id, firstName: prospectQueue.firstName, lastName: prospectQueue.lastName, title: prospectQueue.title, phone: prospectQueue.phone })
      .from(prospectQueue).where(and(eq(prospectQueue.workspaceId, workspaceId), eq(prospectQueue.personProspectId, person.id), inArray(prospectQueue.sequenceStatus, [...LIVE_QUEUE])));
    for (const q of queued) {
      const patch = follow(q);
      if (patch) { await db.update(prospectQueue).set(withIdentityRekey(patch)).where(and(eq(prospectQueue.id, q.id), eq(prospectQueue.workspaceId, workspaceId))); followed++; }
    }
  } catch (e) {
    console.error("[addressFollow] a corrected detail did not reach every record:", (e as Error)?.message ?? e);
  }
  return followed;
}

/**
 * An address Velocity found itself, now saved on the People row, reaches the
 * person's other records (2026-12-26). It stopped at People, so a contact with
 * no address stayed without one, and a contact whose address had been replaced
 * as dead kept it.
 *
 * Found by a program, so more careful than a correction someone typed:
 *   • a contact's own checked address gives way only to a checked one;
 *   • "has left the company" goes only when the new address is somewhere else:
 *     a second one at the company they left changes nothing;
 *   • not for someone who opted out, and not an address another contact has.
 * Campaigns take a found address by their own rule (are/emailGate).
 *
 * `person` is the row as it was before the save. Never throws: the address is
 * saved on the person either way.
 */
export async function shareFoundAddress(
  db: Db,
  workspaceId: number,
  person: { id: number; email: string | null; linkedinUrl: string | null; companyDomain: string | null; linkedContactId: number | null; linkedLeadId: number | null },
  found: { email: string | null | undefined; status?: string | null; at?: Date | null },
): Promise<{ contacts: number; leads: number }> {
  const out = { contacts: 0, leads: 0 };
  const to = found.email?.trim().slice(0, 320);
  const from = person.email?.trim() || null;
  if (!to || sameAddress(from, to)) return out;
  try {
    const status = found.status ?? null;
    const elsewhere = !!from && domainOf(from) !== domainOf(to);
    // Asked once, and only when a record would change.
    let refused: boolean | null = null;
    const optedOut = async () => (refused ??= !!(await suppressionBlockingNewEmail(workspaceId, {
      email: from, linkedinUrl: person.linkedinUrl, companyDomain: person.companyDomain, personProspectId: person.id,
    })));

    for (const c of await linkedContacts(db, workspaceId, person)) {
      const blank = !c.email?.trim();
      if (!blank && !sameAddress(c.email, from)) continue;
      if (!blank && c.emailVerificationStatus === "valid" && status !== "valid") continue;
      if (await optedOut()) return out;
      const [twin] = await db.select({ id: contacts.id }).from(contacts)
        .where(and(eq(contacts.workspaceId, workspaceId), eq(contacts.email, to), ne(contacts.id, c.id))).limit(1);
      if (twin) continue;
      await db.update(contacts).set({
        email: to, emailVerificationStatus: status, emailVerifiedAt: status ? found.at ?? new Date() : null, ...(elsewhere ? clearDeparted(c.customFields) : {}),
      } as never).where(and(eq(contacts.id, c.id), eq(contacts.workspaceId, workspaceId)));
      out.contacts++;
    }

    if (from && person.linkedLeadId) {
      const [l] = await db.select({ id: leads.id, email: leads.email, customFields: leads.customFields }).from(leads)
        .where(and(eq(leads.id, person.linkedLeadId), eq(leads.workspaceId, workspaceId))).limit(1);
      if (l && sameAddress(l.email, from) && !(await optedOut())) {
        await db.update(leads).set({ email: to, ...(elsewhere ? clearDeparted(l.customFields) : {}) } as never)
          .where(and(eq(leads.id, l.id), eq(leads.workspaceId, workspaceId)));
        out.leads++;
      }
    }

    // On the person, so an address that changed by itself says why. Not on the
    // contact or lead: a note there would read as someone being in touch.
    const where = [out.contacts ? "contact" : "", out.leads ? "lead" : ""].filter(Boolean).join(" and ");
    if (where) await db.insert(activities).values({
      workspaceId, type: "system", relatedType: "prospect", relatedId: person.id, actorUserId: null, occurredAt: new Date(),
      subject: "New email address shared",
      body: `Velocity found ${to}${from ? `, which replaces ${from},` : ""} and put it on this person's ${where} as well.`,
    } as never);
  } catch (e) {
    console.error(`[addressFollow] found address not shared for person ${person.id}:`, (e as Error)?.message ?? e);
  }
  return out;
}

const domainOf = (email: string) => email.slice(email.lastIndexOf("@") + 1).trim().toLowerCase();

const linkedContacts = (db: Db, workspaceId: number, person: { id: number; linkedContactId: number | null }) =>
  db.select({
    id: contacts.id, email: contacts.email, customFields: contacts.customFields, emailVerificationStatus: contacts.emailVerificationStatus,
    firstName: contacts.firstName, lastName: contacts.lastName, title: contacts.title, phone: contacts.phone,
  }).from(contacts)
    .where(and(eq(contacts.workspaceId, workspaceId), person.linkedContactId
      ? or(eq(contacts.personProspectId, person.id), eq(contacts.id, person.linkedContactId))
      : eq(contacts.personProspectId, person.id)));

const clearDeparted = (cf: unknown) =>
  (cf as { departed?: unknown } | null)?.departed === true ? { customFields: { ...(cf as Record<string, unknown>), departed: false } } : {};

/** One employer under two spellings ("Acme" and "Acme Inc.", "Acme Health" and "Acme Health Partners"). */
export function sameEmployer(a: string, b: string): boolean {
  const x = normalizeCompanyName(a), y = normalizeCompanyName(b);
  if (!x || !y) return x === y;
  return x === y || ` ${x} `.includes(` ${y} `) || ` ${y} `.includes(` ${x} `) || nameSimilarity(a, b) >= 0.5;
}

/**
 * The person moved from one company to another: their address at the old one is
 * no longer theirs. Only when it plainly is the old company's: its web address
 * as LinkedIn or a company on file gives it, or as the name itself says. A
 * free mailbox, an address at the new company, and someone LinkedIn still
 * shows working at the old one as well are left alone.
 */
export async function retireOldWorkAddress(db: Db, workspaceId: number, personId: number, changes: DetectedChange[], now = new Date()): Promise<boolean> {
  const move = changes.find((c) => c.changeType === "company_changed" && c.fieldName === "current_company_name" && !c.firstObservation);
  const was = move?.oldValue?.trim() ?? "", is = move?.newValue?.trim() ?? "";
  if (!was || !is || sameEmployer(was, is)) return false;

  const [person] = await db.select({ id: prospects.id, email: prospects.email, linkedContactId: prospects.linkedContactId, linkedLeadId: prospects.linkedLeadId, fieldProvenance: prospects.fieldProvenance })
    .from(prospects).where(and(eq(prospects.id, personId), eq(prospects.workspaceId, workspaceId))).limit(1);
  const domain = businessDomainFromEmail(person?.email);
  if (!person?.email || !domain) return false;

  const site = changes.find((c) => c.fieldName === "current_company_domain");
  if (normalizeDomain(site?.newValue) === domain || nameVouchesForDomain(is, domain)) return false;
  let theirs = normalizeDomain(site?.oldValue) === domain || nameVouchesForDomain(was, domain);
  if (!theirs) {
    const named = await db.select({ domain: accounts.domain }).from(accounts)
      .where(and(eq(accounts.workspaceId, workspaceId), eq(accounts.normalizedName, normalizeCompanyName(was))));
    theirs = named.some((a) => normalizeDomain(a.domain) === domain);
  }
  if (!theirs) return false;

  const [profile] = await db.select({ jobs: prospectLinkedinEnrichments.experienceHistoryJson }).from(prospectLinkedinEnrichments)
    .where(and(eq(prospectLinkedinEnrichments.workspaceId, workspaceId), eq(prospectLinkedinEnrichments.prospectId, personId))).limit(1);
  const jobs = (Array.isArray(profile?.jobs) ? profile.jobs : []) as Array<{ company?: string | null; current?: boolean | null }>;
  if (jobs.some((j) => j.current && j.company && sameEmployer(j.company, was))) return false;

  await setWorkAddressAside(db, workspaceId, { ...person, email: person.email }, {
    company: was, source: JOB_CHANGE, now,
    because: `LinkedIn shows a move from ${was} to ${is}, so ${person.email} is marked invalid and no sequence or campaign writes to it.`,
  });
  return true;
}

/**
 * A person's reply says they have left (services/referralHandler): the address
 * they wrote from is set aside on every People row that holds it: with two, only
 * the one the reply is filed under was, and the other went on being written to
 * (2026-12-31). A shared inbox outlives the one who left it, so there it is only
 * that person's. False when no row has that address, or all are set aside already.
 */
export async function retireAddressOfLeaver(db: Db, workspaceId: number, reply: { id: number; fromEmail: string; prospectId?: number | null }, company: string | null, now = new Date()): Promise<boolean> {
  const rows = await db.select({ id: prospects.id, email: prospects.email, linkedContactId: prospects.linkedContactId, linkedLeadId: prospects.linkedLeadId, fieldProvenance: prospects.fieldProvenance })
    .from(prospects).where(and(eq(prospects.workspaceId, workspaceId), eq(prospects.email, reply.fromEmail.trim().toLowerCase()))).limit(50);
  const theirs = isGenericInboxEmail(reply.fromEmail) && rows.length > 1 ? rows.filter((p) => p.id === reply.prospectId) : rows;
  let done = false;
  for (const person of theirs) {
    if (!person.email || (person.fieldProvenance as { email?: { leftCompany?: unknown } } | null)?.email?.leftCompany) continue;
    await setWorkAddressAside(db, workspaceId, { ...person, email: person.email }, {
      company: company || businessDomainFromEmail(person.email) || "their company", source: `reply #${reply.id}`, now,
      because: `They wrote that they have left, so ${person.email} is marked invalid and no sequence or campaign writes to it.`,
    });
    done = true;
  }
  return done;
}

/** Mark one work address as left behind: on the person, on their contacts and lead that hold the same one, and on their timeline. */
async function setWorkAddressAside(
  db: Db, workspaceId: number,
  person: { id: number; email: string; linkedContactId: number | null; linkedLeadId: number | null; fieldProvenance: unknown },
  why: { company: string; source: string; because: string; now: Date },
): Promise<void> {
  const old = person.email, personId = person.id, now = why.now;
  const ledger = (person.fieldProvenance ?? {}) as Record<string, Record<string, unknown> | undefined>;
  await db.update(prospects).set({
    emailStatus: "invalid", emailVerifiedAt: now,
    fieldProvenance: { ...ledger, email: { ...(ledger.email ?? { source: "preexisting" }), confidence: 0, verification: "invalid", at: now.toISOString(), leftCompany: why.company.slice(0, 200) } },
  } as never).where(and(eq(prospects.id, personId), eq(prospects.workspaceId, workspaceId)));

  const left = (cf: unknown) => ({ ...((cf && typeof cf === "object" ? cf : {}) as Record<string, unknown>), departed: true, departedNotedAt: now.toISOString(), departedSource: why.source });
  for (const c of await linkedContacts(db, workspaceId, person)) {
    if (!sameAddress(c.email, old)) continue;
    await db.update(contacts).set({ emailVerificationStatus: "invalid", emailVerifiedAt: now, customFields: left(c.customFields) } as never)
      .where(and(eq(contacts.id, c.id), eq(contacts.workspaceId, workspaceId)));
  }
  if (person.linkedLeadId) {
    const [l] = await db.select({ id: leads.id, email: leads.email, customFields: leads.customFields }).from(leads)
      .where(and(eq(leads.id, person.linkedLeadId), eq(leads.workspaceId, workspaceId))).limit(1);
    if (l && sameAddress(l.email, old)) {
      await db.update(leads).set({ customFields: left(l.customFields) } as never).where(and(eq(leads.id, l.id), eq(leads.workspaceId, workspaceId)));
    }
  }
  await db.insert(activities).values({
    workspaceId, type: "system", relatedType: "prospect", relatedId: personId, actorUserId: null, occurredAt: now,
    subject: "Old work address set aside",
    body: `${why.because} Add their new address, or verify this one again if they still use it.`,
  } as never);
}

/**
 * What a check's verdict makes of a People row: the columns to write, and
 * whether an address set aside because they left is theirs again. It stays set
 * aside until it is replaced, or a check passes it.
 */
export function afterVerdict(provenance: unknown, verdict: AddressVerdict, replaced = false) {
  const ledger = { ...((provenance ?? {}) as Record<string, unknown>) } as Record<string, { source?: string; confidence?: number; leftCompany?: string } | undefined>;
  const { status } = verdict, was = ledger.email;
  const confidence = status === "valid" ? (replaced ? CONFIDENCE.user : Math.max(was?.confidence ?? 0, CONFIDENCE.patternReoonValid))
    : status === "accept_all" ? CONFIDENCE.emailAcceptAll
    : status === "risky" ? CONFIDENCE.emailRisky
    : status === "invalid" ? 0
    : CONFIDENCE.emailUnknown;
  const left = was?.leftCompany, stillLeft = !!left && !replaced && status !== "valid";
  const email = {
    source: replaced ? "user" : (was?.source ?? "user_verify"), confidence, verification: status, at: verdict.at.toISOString(), ...(stillLeft ? { leftCompany: left } : {}),
  };
  return { patch: { emailStatus: status, emailVerifiedAt: verdict.at, fieldProvenance: { ...ledger, email } }, confidence, returned: !!left && !replaced && !stillLeft };
}

/**
 * The verdict is the address's, so the workspace's other People rows with it
 * get it too, and nobody pays to check it again. A check that settled nothing
 * takes no verdict away, and somebody set aside because they left stays so: to
 * bring them back is a decision about them. Returns whose rows were written.
 */
export async function shareVerdict(db: Db, workspaceId: number, checked: { id: number; email: string }, verdict: AddressVerdict): Promise<number[]> {
  const others = await db.select({ id: prospects.id, emailStatus: prospects.emailStatus, fieldProvenance: prospects.fieldProvenance }).from(prospects)
    .where(and(eq(prospects.workspaceId, workspaceId), eq(prospects.email, checked.email), ne(prospects.id, checked.id))).limit(50);
  const written: number[] = [];
  for (const o of others) {
    if (verdict.status === "unknown" && o.emailStatus && o.emailStatus !== "unknown") continue;
    if ((o.fieldProvenance as { email?: { leftCompany?: unknown } } | null)?.email?.leftCompany) continue;
    await db.update(prospects).set(afterVerdict(o.fieldProvenance, verdict).patch as never).where(and(eq(prospects.id, o.id), eq(prospects.workspaceId, workspaceId)));
    written.push(o.id);
  }
  return written;
}

/** Someone verified the old work address again and it passed: the notes this file made about it go. */
export async function returnOldWorkAddress(db: Db, workspaceId: number, personId: number, verdict: AddressVerdict): Promise<void> {
  const [person] = await db.select({ id: prospects.id, email: prospects.email, linkedContactId: prospects.linkedContactId, linkedLeadId: prospects.linkedLeadId })
    .from(prospects).where(and(eq(prospects.id, personId), eq(prospects.workspaceId, workspaceId))).limit(1);
  if (!person) return;
  const ours = (cf: unknown) => (cf as { departedSource?: unknown } | null)?.departedSource === JOB_CHANGE;
  for (const c of await linkedContacts(db, workspaceId, person)) {
    if (!sameAddress(c.email, person.email) || !ours(c.customFields)) continue;
    await db.update(contacts).set({ emailVerificationStatus: verdict.status, emailVerifiedAt: verdict.at, ...clearDeparted(c.customFields) } as never)
      .where(and(eq(contacts.id, c.id), eq(contacts.workspaceId, workspaceId)));
  }
  if (person.linkedLeadId) {
    const [l] = await db.select({ id: leads.id, email: leads.email, customFields: leads.customFields }).from(leads)
      .where(and(eq(leads.id, person.linkedLeadId), eq(leads.workspaceId, workspaceId))).limit(1);
    if (l && sameAddress(l.email, person.email) && ours(l.customFields)) {
      await db.update(leads).set(clearDeparted(l.customFields) as never).where(and(eq(leads.id, l.id), eq(leads.workspaceId, workspaceId)));
    }
  }
}
