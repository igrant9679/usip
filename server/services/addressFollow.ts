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
import { accounts, activities, contacts, leads, prospectLinkedinEnrichments, prospectQueue, prospects } from "../../drizzle/schema";
import { isGenericInboxEmail } from "../../shared/genericEmail";
import { recordAudit } from "../audit";
import type { getDb } from "../db";
import { withIdentityRekey } from "./are/queueIdentity";
import { businessDomainFromEmail, nameSimilarity, nameVouchesForDomain, normalizeCompanyName, normalizeDomain } from "./company/normalize";
import { CONFIDENCE } from "./enrichment/fieldMerge";
import type { DetectedChange } from "./linkedinEnrichment/snapshot";
import { suppressionBlockingNewEmail } from "./suppression";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

const sameAddress = (a: string | null | undefined, b: string | null | undefined) =>
  !!a?.trim() && a.trim().toLowerCase() === (b ?? "").trim().toLowerCase();

/** Who noted "has left the company": this file, or a person's reply (referralHandler), which only a new address undoes. */
const JOB_CHANGE = "LinkedIn job change";

/** Campaign rows still being worked. A finished one keeps the address it was sent to. */
const LIVE_QUEUE = ["pending", "approved", "enrolled", "paused", "sourcing"] as const;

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

  let personId = input.on.personId ?? null;
  if (!personId && input.on.contactId) {
    const [c] = await db.select({ person: contacts.personProspectId }).from(contacts)
      .where(and(eq(contacts.id, input.on.contactId), eq(contacts.workspaceId, workspaceId))).limit(1);
    const [p] = c?.person ? [] : await db.select({ id: prospects.id }).from(prospects)
      .where(and(eq(prospects.workspaceId, workspaceId), eq(prospects.linkedContactId, input.on.contactId))).limit(1);
    personId = c?.person ?? p?.id ?? null;
  }
  if (!personId && input.on.leadId) {
    const [p] = await db.select({ id: prospects.id }).from(prospects)
      .where(and(eq(prospects.workspaceId, workspaceId), eq(prospects.linkedLeadId, input.on.leadId))).limit(1);
    personId = p?.id ?? null;
  }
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
  db.select({ id: contacts.id, email: contacts.email, customFields: contacts.customFields, emailVerificationStatus: contacts.emailVerificationStatus }).from(contacts)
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
