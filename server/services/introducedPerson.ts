/**
 * Somebody you were introduced to joins your people (2027-01-01): in People,
 * among the contacts, and at their company. Confirming one made a bare
 * contact: it was in People only after the nightly match, without a company
 * whenever its website wasn't known here, and one pasted in never joined at
 * all though the page called it confirmed.
 *
 * One record each, as for a person typed in (services/addedByHand.ts): an
 * address that is here is that person, and nothing of theirs is changed.
 */
import { and, eq } from "drizzle-orm";
import { usableEmailOrNull } from "@shared/fieldHygiene";
import { contacts, prospects } from "../../drizzle/schema";
import type { getDb } from "../db";
import { insertIdOf } from "../_core/insertId";
import { addPersonByHand } from "./addedByHand";
import { CONFIDENCE } from "./enrichment/fieldMerge";
import { upsertPersonForRow } from "./personLink";
import { promoteProspectRow } from "./prospectPromotion";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
const SOURCE = "introduction";
export type Introduced = { name: string | null; email: string | null; title: string | null; company: string | null; accountId: number | null };
/** `isNew`: they weren't among the contacts. Nobody joins without an address: there is no telling who they are. */
export type Joined = { contactId: number | null; accountId: number | null; isNew: boolean };

export async function joinIntroduced(db: Db, workspaceId: number, userId: number, who: Introduced): Promise<Joined> {
  const email = usableEmailOrNull(who.email);
  if (!email) return { contactId: null, accountId: null, isNew: false };
  const known = await contactAt(db, workspaceId, eq(contacts.email, email));
  if (known) return { contactId: known.id, accountId: known.accountId, isNew: false };

  const [firstName, ...rest] = (who.name?.trim() || email.split("@")[0]).split(/\s+/);
  const lastName = rest.join(" ").slice(0, 80), title = who.title?.trim() || null;
  const person = await addPersonByHand(db, workspaceId, {
    firstName: firstName.slice(0, 80), lastName, email, title, accountId: who.accountId, company: who.company,
  });
  // Here by their name at that company, with no address on file: this is it.
  if (person.existed && !person.sure) await giveAddress(db, workspaceId, person.id, email);
  const made = await promoteProspectRow(workspaceId, person.id, { requireVerified: false, ownerUserId: userId });
  // With no company known anywhere they are still a contact, as a confirmed introduction always was.
  const contactId = made.promoted ? made.contactId
    : insertIdOf(await db.insert(contacts).values({ workspaceId, firstName: firstName.slice(0, 80), lastName, email, title, ownerUserId: userId, personProspectId: person.id })) || null;
  if (!contactId) return { contactId: null, accountId: null, isNew: false };
  return { contactId, accountId: (await contactAt(db, workspaceId, eq(contacts.id, contactId)))?.accountId ?? null, isNew: true };
}

/** Through the one merge, which leaves somebody who asked for no email as they are. */
async function giveAddress(db: Db, workspaceId: number, personId: number, email: string) {
  const [p] = await db.select({ firstName: prospects.firstName, lastName: prospects.lastName, companyName: prospects.company, companyDomain: prospects.companyDomain })
    .from(prospects).where(and(eq(prospects.workspaceId, workspaceId), eq(prospects.id, personId))).limit(1);
  if (p) await upsertPersonForRow(workspaceId, { id: 0, campaignId: 0, sourceType: SOURCE, ...p, email, linkedinUrl: null, phone: null, title: null }, { source: SOURCE, confidence: CONFIDENCE.user });
}

async function contactAt(db: Db, workspaceId: number, which: ReturnType<typeof eq>) {
  const [c] = await db.select({ id: contacts.id, accountId: contacts.accountId }).from(contacts)
    .where(and(eq(contacts.workspaceId, workspaceId), which)).limit(1);
  return c ?? null;
}
