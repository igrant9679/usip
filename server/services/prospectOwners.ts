/**
 * Who looks after each of these people (2026-12-31).
 *
 * People have no owner of their own: it is their contact's, else their lead's,
 * and only while that member still works here. The Meeting Autopilot and the
 * job-change rule each had this written out, and the Task Autopilot did not
 * have it at all, so nearly every task it made belonged to nobody.
 */
import { and, eq, inArray } from "drizzle-orm";
import { activeMemberIds } from "../_core/activeMembers";
import { contacts, leads } from "../../drizzle/schema";
import type { getDb } from "../db";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Person = { id: number; linkedContactId?: number | null; linkedLeadId?: number | null };

/** The owner of each person who has one, by the person's id. */
export async function prospectOwners(db: Db, workspaceId: number, people: readonly Person[]): Promise<Map<number, number>> {
  const idsOf = (pick: (p: Person) => number | null | undefined) =>
    Array.from(new Set(people.map(pick).filter((id): id is number => !!id)));
  const contactIds = idsOf((p) => p.linkedContactId);
  const leadIds = idsOf((p) => p.linkedLeadId);
  const [cOwners, lOwners] = await Promise.all([
    contactIds.length
      ? db.select({ id: contacts.id, owner: contacts.ownerUserId }).from(contacts).where(and(eq(contacts.workspaceId, workspaceId), inArray(contacts.id, contactIds)))
      : [],
    leadIds.length
      ? db.select({ id: leads.id, owner: leads.ownerUserId }).from(leads).where(and(eq(leads.workspaceId, workspaceId), inArray(leads.id, leadIds)))
      : [],
  ]);
  // Contact and lead rows keep their owner after offboarding, and an invite
  // that books onto a leaver's calendar is the gap _core/activeMembers closes.
  const stillHere = await activeMemberIds(workspaceId, [...cOwners, ...lOwners].map((r) => r.owner));
  const ownerBy = (rows: { id: number; owner: number | null }[]) =>
    new Map(rows.filter((r) => r.owner != null && stillHere.has(r.owner)).map((r) => [r.id, r.owner as number]));
  const byContact = ownerBy(cOwners), byLead = ownerBy(lOwners);
  const out = new Map<number, number>();
  for (const p of people) {
    const owner = (p.linkedContactId && byContact.get(p.linkedContactId)) || (p.linkedLeadId && byLead.get(p.linkedLeadId));
    if (owner) out.set(p.id, owner);
  }
  return out;
}
