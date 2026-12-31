/**
 * Whose task it is (2026-12-31). A task said "opportunity" or "prospect" where
 * the person's or deal's name belongs, and one whose deal had been deleted
 * still offered to open it: "Deal not found".
 */
import { and, eq, inArray } from "drizzle-orm";
import { accounts, contacts, leads, opportunities, proposals, prospects } from "../../drizzle/schema";
import type { getDb } from "../db";
import { repairNamePair } from "./enrichment/personName";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type About = { relatedType: string | null; relatedId: number | null };
type Named = { id: number; name: string | null };

/** MySQL reads the whole table when one list is much longer. */
const AT_ONCE = 150;

/** As saved, but for credentials ("Ada Example, PMP"). */
function person(r: { firstName: string | null; lastName: string | null; else?: string | null }): string | null {
  const { firstName, lastName } = repairNamePair(r.firstName ?? "", r.lastName ?? "");
  return `${firstName ?? ""} ${lastName ?? ""}`.trim() || r.else || null;
}

/** The kinds a task's link opens (client/src/lib/taskRecord.ts), and how each is named. */
const NAMES: Record<string, (db: Db, workspaceId: number, ids: number[]) => Promise<Named[]>> = {
  account: (db, ws, ids) => db.select({ id: accounts.id, name: accounts.name }).from(accounts).where(and(eq(accounts.workspaceId, ws), inArray(accounts.id, ids))),
  opportunity: (db, ws, ids) => db.select({ id: opportunities.id, name: opportunities.name }).from(opportunities).where(and(eq(opportunities.workspaceId, ws), inArray(opportunities.id, ids))),
  proposal: (db, ws, ids) => db.select({ id: proposals.id, name: proposals.title }).from(proposals).where(and(eq(proposals.workspaceId, ws), inArray(proposals.id, ids))),
  contact: async (db, ws, ids) => (await db.select({ id: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName, else: contacts.email }).from(contacts)
    .where(and(eq(contacts.workspaceId, ws), inArray(contacts.id, ids)))).map((r) => ({ id: r.id, name: person(r) })),
  lead: async (db, ws, ids) => (await db.select({ id: leads.id, firstName: leads.firstName, lastName: leads.lastName, else: leads.email }).from(leads)
    .where(and(eq(leads.workspaceId, ws), inArray(leads.id, ids)))).map((r) => ({ id: r.id, name: person(r) })),
  prospect: async (db, ws, ids) => (await db.select({ id: prospects.id, firstName: prospects.firstName, lastName: prospects.lastName, else: prospects.email }).from(prospects)
    .where(and(eq(prospects.workspaceId, ws), inArray(prospects.id, ids)))).map((r) => ({ id: r.id, name: person(r) })),
};
const known = (t: string | null): t is string => t !== null && Object.prototype.hasOwnProperty.call(NAMES, t);

/** Each task with its record's name, and whether that record is gone. */
export async function withTaskRecords<T extends About>(db: Db, workspaceId: number, rows: T[]): Promise<Array<T & { recordName: string | null; recordGone: boolean }>> {
  const wanted = new Map<string, Set<number>>();
  for (const r of rows) if (known(r.relatedType) && r.relatedId) wanted.set(r.relatedType, (wanted.get(r.relatedType) ?? new Set()).add(r.relatedId));
  const found = new Map<string, string | null>();
  await Promise.all([...wanted].flatMap(([type, set]) => {
    const ids = [...set];
    return Array.from({ length: Math.ceil(ids.length / AT_ONCE) }, async (_, i) => {
      for (const r of await NAMES[type]!(db, workspaceId, ids.slice(i * AT_ONCE, (i + 1) * AT_ONCE))) found.set(`${type}:${r.id}`, r.name);
    });
  }));
  return rows.map((r) => {
    const key = `${r.relatedType}:${r.relatedId}`;
    return { ...r, recordName: found.get(key) ?? null, recordGone: known(r.relatedType) && !!r.relatedId && !found.has(key) };
  });
}
