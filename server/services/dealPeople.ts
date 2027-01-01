/**
 * dealPeople.ts — the person a new deal is with (2027-01-01).
 *
 * A deal made from a lead, a proposal or a campaign's meeting knew its company
 * and not the person, though the person was right there. So their replies were
 * not the deal's, its page read "No contacts on this deal", and a campaign
 * could still write to somebody we were already doing business with.
 */
import { and, eq } from "drizzle-orm";
import { contacts, opportunityContactRoles } from "../../drizzle/schema";
import type { getDb } from "../db";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
/** A transaction reads and writes the same way. */
type DbOrTx = Pick<Db, "select" | "insert">;

/**
 * Put this person on the deal as its main contact, unless they are on it. Their
 * part is "other": nobody has said yet whether they decide or only ask.
 */
export async function putOnDeal(db: DbOrTx, d: { workspaceId: number; opportunityId: number | null | undefined; contactId: number | null | undefined }): Promise<boolean> {
  if (!d.opportunityId || !d.contactId) return false;
  const [who] = await db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.id, d.contactId), eq(contacts.workspaceId, d.workspaceId))).limit(1);
  if (!who) return false;
  const on = await db.select({ contactId: opportunityContactRoles.contactId }).from(opportunityContactRoles)
    .where(and(eq(opportunityContactRoles.workspaceId, d.workspaceId), eq(opportunityContactRoles.opportunityId, d.opportunityId)));
  if (on.some((r) => r.contactId === d.contactId)) return false;
  await db.insert(opportunityContactRoles).values({ workspaceId: d.workspaceId, opportunityId: d.opportunityId, contactId: d.contactId, role: "other", isPrimary: on.length === 0 });
  return true;
}

/** The same where the deal already stands: a failure here must not fail what made the deal. */
export async function putOnDealQuietly(db: DbOrTx, d: Parameters<typeof putOnDeal>[1]): Promise<void> {
  try { await putOnDeal(db, d); } catch (e) { console.error("[dealPeople] could not link the person to the deal:", (e as Error).message); }
}
