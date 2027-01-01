/**
 * dealWith.ts — the company and the person a deal is with (2027-01-01).
 *
 * One answer for the page that offers a deal and for the deal it makes. They
 * asked in two ways: somebody who was a contact already, but had no address in
 * People, was offered "Start a deal" and then refused for the missing address;
 * and a company written another way in People was made a second time, while the
 * one they were linked to stood there.
 *
 * People is the master: where a person and their contact name two companies,
 * the person's counts, which is the one their page shows.
 */
import { TRPCError } from "@trpc/server";
import { and, asc, eq, or } from "drizzle-orm";
import { contacts, prospects } from "../../drizzle/schema";
import type { getDb } from "../db";
import { insertIdOf } from "../_core/insertId";
import { findAccount, findContactByEmail, findOrCreateAccount, firstLiveAccount } from "./crmMatching";
import { promoteProspectRow } from "./prospectPromotion";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
export type DealWith = { accountId: number; contactId: number | null };

const no = (message: string): never => { throw new TRPCError({ code: "BAD_REQUEST", message }); };
const NO_COMPANY = "They have no company yet. Add one on their page, then start the deal.";

/** Somebody in People as a deal sees them: their contacts, and their company where there is one. READ ONLY. */
export async function personForADeal(db: Db, workspaceId: number, personId: number) {
  const [p] = await db.select({ id: prospects.id, email: prospects.email, accountId: prospects.accountId, linkedContactId: prospects.linkedContactId, company: prospects.company, domain: prospects.companyDomain })
    .from(prospects).where(and(eq(prospects.workspaceId, workspaceId), eq(prospects.id, personId))).limit(1);
  if (!p) return null;
  const known = await db.select({ id: contacts.id, accountId: contacts.accountId }).from(contacts)
    .where(and(eq(contacts.workspaceId, workspaceId), p.linkedContactId ? or(eq(contacts.personProspectId, personId), eq(contacts.id, p.linkedContactId)) : eq(contacts.personProspectId, personId)))
    .orderBy(asc(contacts.id));
  // The one they were saved as comes first, where there are two.
  const theirs = [...known.filter((c) => c.id === p.linkedContactId), ...known.filter((c) => c.id !== p.linkedContactId)];
  const named = (p.company ?? "").trim() || p.domain || null;
  let company = await firstLiveAccount(db, workspaceId, [p.accountId, ...theirs.map((c) => c.accountId)]);
  if (!company && named) {
    const id = await findAccount(db, workspaceId, { companyName: named, companyDomain: p.domain });
    company = await firstLiveAccount(db, workspaceId, [id]);
  }
  return {
    person: p, contacts: theirs, company, named,
    /** What has to be added before a deal can name them. */
    lacks: [...(!theirs.length && !p.email ? ["email address" as const] : []), ...(!company && !named ? ["company" as const] : [])],
  };
}

/** Their contact stands at the company the deal is with: one that had none, or was left at the company before this one, joins it. */
async function standAt(db: Db, workspaceId: number, contactId: number, accountId: number): Promise<DealWith> {
  await db.update(contacts).set({ accountId }).where(and(eq(contacts.workspaceId, workspaceId), eq(contacts.id, contactId)));
  return { accountId, contactId };
}

/**
 * Somebody in People, as a contact at their company. Made one where they
 * aren't yet: somebody we do business with needs no verified address, that rule
 * is for the sweep nobody watches. `at` is the company whose page picked them,
 * `orAt` one named by hand, for somebody who has none.
 */
export async function withPerson(db: Db, workspaceId: number, userId: number, personId: number, where: { at?: number; orAt?: string } = {}): Promise<DealWith> {
  const who = await personForADeal(db, workspaceId, personId);
  if (!who) return no("This person isn't in People any more, so there is nobody to start a deal with.");
  // Refused before anything is made.
  if (who.lacks.includes("email address")) no("They have no email address yet. Add one on their page in People, then start the deal.");
  const named = who.named ?? where.orAt?.trim();
  if (!who.company && !named) no(NO_COMPANY);
  const theirs = [who.person.accountId, ...who.contacts.map((c) => c.accountId), who.company?.id];
  if (where.at && !theirs.includes(where.at)) no("That person is at another company in your contacts. Start the deal from their own page, or leave the person empty.");
  const accountId = where.at ?? who.company?.id
    ?? await findOrCreateAccount(db, workspaceId, { companyName: named!, companyDomain: who.person.domain, ownerUserId: userId });
  const there = who.contacts.find((c) => c.accountId === accountId) ?? who.contacts[0];
  if (there) return there.accountId === accountId ? { accountId, contactId: there.id } : standAt(db, workspaceId, there.id, accountId);
  const made = await promoteProspectRow(workspaceId, personId, { requireVerified: false, ownerUserId: userId, accountId });
  if (!made.promoted) return no("They couldn't be added to your contacts. Try again in a moment.");
  // It may have found a contact with their address, at another company.
  return standAt(db, workspaceId, made.contactId, accountId);
}

/** A contact: as the person they are in People, else at the company on their own record. */
export async function withContact(db: Db, workspaceId: number, userId: number, contactId: number, where: { at?: number; orAt?: string } = {}): Promise<DealWith> {
  const [c] = await db.select({ accountId: contacts.accountId, personId: contacts.personProspectId }).from(contacts).where(and(eq(contacts.workspaceId, workspaceId), eq(contacts.id, contactId))).limit(1);
  if (!c) return no("This person isn't among your contacts any more.");
  if (c.personId && await personForADeal(db, workspaceId, c.personId)) return withPerson(db, workspaceId, userId, c.personId, where);
  const company = await firstLiveAccount(db, workspaceId, [c.accountId]);
  if (where.at && company?.id !== where.at) no("That person is at another company in your contacts. Start the deal from their own page, or leave the person empty.");
  if (company) return { accountId: company.id, contactId };
  const orAt = where.orAt?.trim() || no(NO_COMPANY);
  return standAt(db, workspaceId, contactId, await findOrCreateAccount(db, workspaceId, { companyName: orAt, companyDomain: null, ownerUserId: userId }));
}

/** Who has this address, as `withNamed` finds them: a contact, or else somebody in People. READ ONLY. */
async function whoHas(db: Db, workspaceId: number, address: string): Promise<{ contactId: number | null; personId: number | null }> {
  const contactId = address ? await findContactByEmail(db, workspaceId, address) : null;
  if (contactId) return { contactId, personId: null };
  const [p] = address ? await db.select({ id: prospects.id }).from(prospects).where(and(eq(prospects.workspaceId, workspaceId), eq(prospects.email, address.toLowerCase()))).orderBy(asc(prospects.id)).limit(1) : [];
  return { contactId: null, personId: p?.id ?? null };
}

/** The person in People behind a contact or an address. READ ONLY. */
export async function personBehind(db: Db, workspaceId: number, by: { contactId?: number | null; address?: string }): Promise<number | null> {
  const has = by.contactId ? { contactId: by.contactId, personId: null } : await whoHas(db, workspaceId, (by.address ?? "").trim());
  if (!has.contactId) return has.personId;
  const [c] = await db.select({ personId: contacts.personProspectId }).from(contacts).where(and(eq(contacts.workspaceId, workspaceId), eq(contacts.id, has.contactId))).limit(1);
  return c?.personId ?? null;
}

/** The company on the contact's own record: all there is to go by for one who isn't in People yet (that match runs nightly). READ ONLY. */
export async function companyBehind(db: Db, workspaceId: number, by: { contactId?: number | null; address?: string }): Promise<{ id: number; name: string } | null> {
  const contactId = by.contactId ?? (await whoHas(db, workspaceId, (by.address ?? "").trim())).contactId;
  if (!contactId) return null;
  const [c] = await db.select({ accountId: contacts.accountId }).from(contacts).where(and(eq(contacts.workspaceId, workspaceId), eq(contacts.id, contactId))).limit(1);
  return firstLiveAccount(db, workspaceId, [c?.accountId]);
}

/** Who a meeting typed in by hand names: by the address, among the contacts and then in People, else somebody new at the company named with it. */
export async function withNamed(db: Db, workspaceId: number, userId: number, m: { contactEmail: string | null; contactName: string | null }, company: string): Promise<DealWith> {
  const email = (m.contactEmail ?? "").trim(), orAt = company.trim();
  const has = await whoHas(db, workspaceId, email);
  if (has.contactId) return withContact(db, workspaceId, userId, has.contactId, { orAt });
  if (has.personId) return withPerson(db, workspaceId, userId, has.personId, { orAt });
  if (!orAt) no("Name the company this deal is with.");
  const accountId = await findOrCreateAccount(db, workspaceId, { companyName: orAt, companyDomain: null, ownerUserId: userId });
  const [firstName, ...rest] = (m.contactName ?? "").trim().split(/\s+/);
  // A deal may be with a company alone, where the meeting names nobody.
  if (!firstName) return { accountId, contactId: null };
  const lastName = rest.join(" ");
  const id = insertIdOf(await db.insert(contacts).values({ workspaceId, accountId, firstName, lastName, email: email || null, ownerUserId: userId }));
  // Everybody among the contacts is in People too; the daily backfill heals a miss.
  if (id) void import("./personLink")
    .then((l) => l.upsertPersonForContact(workspaceId, { id, firstName, lastName, email: email || null, phone: null, title: null, linkedinUrl: null, companyName: orAt, companyDomain: null }))
    .catch((e) => console.error("[personLink] a meeting's contact:", (e as Error).message));
  return { accountId, contactId: id || null };
}
