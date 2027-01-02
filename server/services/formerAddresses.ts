/**
 * formerAddresses.ts — the addresses somebody had before the one on their
 * record (2027-01-02). READ ONLY.
 *
 * An email is kept under the address it went to or came from, and everything
 * that asks "has anybody written to them, and did they answer?" asked only
 * about the address they have now. So correcting an address made them new:
 * their own page said nobody had written yet, and People's filter listed them
 * among the people to start with. Merging two rows that had an address each,
 * and a better address found by a lookup, did the same.
 *
 * Nothing is kept for this. An earlier address is already written down where
 * it changed: in the audit trail (somebody typed a new one, or merged two
 * rows), in the field history (Velocity found one), and on a campaign's own
 * row, which keeps the address it wrote to.
 */
import { and, eq, inArray, isNotNull, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import type { MySqlColumn } from "drizzle-orm/mysql-core";
import { auditLog, contacts, emailLog, emailReplies, emailSuppressions, leads, prospectFieldHistory, prospectQueue, prospects } from "../../drizzle/schema";
import type { getDb } from "../db";
import { normalizeSuppressionEmail } from "../unsubscribe";
import { notAnAutoReply } from "./replyScope";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
export type HadBy = "prospect" | "contact" | "lead";

/** As many values as one IN (…) asks for at once. */
const ASK = 150;
export const parts = <T,>(all: Iterable<T>): T[][] => {
  const list = [...new Set(all)], out: T[][] = [];
  for (let i = 0; i < list.length; i += ASK) out.push(list.slice(i, i + ASK));
  return out;
};

/** Each kind of record, and the audit entries that hold what its address was. */
const KEPT = {
  prospect: { table: prospects, edits: ["prospect", "prospect_email_verify"] },
  contact: { table: contacts, edits: ["contact", "contact_merge"] },
  lead: { table: leads, edits: ["lead"] },
} as const;

type Named = { firstName: string | null; lastName: string | null };
/** Two rows of one person: what tells them from two people who had one address. */
export const namesakes = (a: Named, b: Named) => {
  const name = (p: Named) => `${p.firstName ?? ""} ${p.lastName ?? ""}`.trim().toLowerCase().replace(/\s+/g, " ");
  return name(a) === name(b);
};

/** A JSON list as the driver gives it: read already, or still text. */
const listOf = (v: unknown): unknown[] => {
  if (typeof v === "string") { try { return listOf(JSON.parse(v)); } catch { return []; } }
  return Array.isArray(v) ? v : [];
};

/**
 * The earlier addresses of these people, by record, or of everybody in the
 * workspace who has one. Never the address they have now, and never one that
 * is somebody else's: an address typed on the wrong person by mistake, and put
 * right, says nothing about the person it was taken off.
 */
export async function formerAddresses(db: Db, workspaceId: number, of: HadBy, ids?: number[]): Promise<Map<number, string[]>> {
  const asked = ids ? new Set(ids) : null;
  if (asked && !asked.size) return new Map();
  // Many at once are read with everybody else's and picked out here.
  const among = (column: MySqlColumn): SQL | undefined => (asked && asked.size <= ASK ? inArray(column, [...asked]) : undefined);
  const { table, edits } = KEPT[of];
  const person = of === "prospect";

  const [edited, merged, replaced, written] = await Promise.all([
    db.select({ id: auditLog.entityId, email: sql<string | null>`JSON_UNQUOTE(JSON_EXTRACT(${auditLog.before}, '$.email'))` }).from(auditLog)
      .where(and(eq(auditLog.workspaceId, workspaceId), inArray(auditLog.entityType, [...edits]), isNotNull(auditLog.before), among(auditLog.entityId))),
    person ? db.select({ id: auditLog.entityId, dropped: sql<unknown>`JSON_EXTRACT(${auditLog.after}, '$.discardedEmails')` }).from(auditLog)
      .where(and(eq(auditLog.workspaceId, workspaceId), eq(auditLog.entityType, "person_merge"), among(auditLog.entityId))) : [],
    person ? db.select({ id: prospectFieldHistory.prospectId, email: prospectFieldHistory.oldValue }).from(prospectFieldHistory)
      .where(and(eq(prospectFieldHistory.workspaceId, workspaceId), eq(prospectFieldHistory.field, "email"), among(prospectFieldHistory.prospectId))) : [],
    person ? db.select({ id: prospectQueue.personProspectId, email: prospectQueue.email }).from(prospectQueue)
      .innerJoin(prospects, and(eq(prospects.id, prospectQueue.personProspectId), eq(prospects.workspaceId, prospectQueue.workspaceId)))
      .where(and(eq(prospectQueue.workspaceId, workspaceId), isNotNull(prospectQueue.email), or(isNull(prospects.email), ne(prospectQueue.email, prospects.email)), among(prospectQueue.personProspectId))) : [],
  ]);

  const had = new Map<number, Set<string>>();
  const note = (id: number | null, address: unknown) => {
    const email = normalizeSuppressionEmail(typeof address === "string" ? address : null);
    if (!id || !email.includes("@") || (asked && !asked.has(id))) return;
    had.set(id, (had.get(id) ?? new Set()).add(email));
  };
  for (const r of [...edited, ...replaced, ...written]) note(r.id, r.email);
  for (const r of merged) for (const email of listOf(r.dropped)) note(r.id, email);

  // An edit of anything else wrote the address down too, and it is still theirs.
  const who = new Map<number, Named & { email: string }>();
  for (const part of parts(had.keys())) {
    for (const r of await db.select({ id: table.id, email: table.email, firstName: table.firstName, lastName: table.lastName }).from(table)
      .where(and(eq(table.workspaceId, workspaceId), inArray(table.id, part)))) who.set(r.id, { ...r, email: normalizeSuppressionEmail(r.email) });
  }
  for (const [id, emails] of had) {
    emails.delete(who.get(id)?.email ?? "");
    if (!who.has(id) || !emails.size) had.delete(id);
  }

  const holders = new Map<string, Array<Named & { id: number }>>();
  for (const part of parts([...had.values()].flatMap((emails) => [...emails]))) {
    for (const r of await db.select({ id: table.id, email: table.email, firstName: table.firstName, lastName: table.lastName }).from(table)
      .where(and(eq(table.workspaceId, workspaceId), inArray(table.email, part)))) {
      const email = normalizeSuppressionEmail(r.email);
      holders.set(email, [...(holders.get(email) ?? []), r]);
    }
  }
  const out = new Map<number, string[]>();
  for (const [id, emails] of had) {
    const theirs = [...emails].filter((e) => (holders.get(e) ?? []).every((h) => h.id === id || namesakes(h, who.get(id)!)));
    if (theirs.length) out.set(id, theirs);
  }
  return out;
}

/** An answer: not what a machine wrote, nor a notice that they have left, nor the copy of one that reached a second mailbox. */
export const anAnswer = (): SQL => and(isNull(emailReplies.copyOf), notAnAutoReply())!;

/**
 * An email that came back is why many an address was corrected: it never
 * reached them, so at an address they no longer have it is not "written to".
 */
export const arrived = (): SQL => and(ne(emailLog.status, "failed"), isNull(emailLog.bouncedAt))!;

/** A delivery failure is told within days: most at once, the last "still trying" after three or four. */
const TOLD_WITHIN = 7 * 86_400_000;

/**
 * The same of what the connected mailboxes sent to earlier addresses. A Sent
 * folder holds a campaign's email too, and never says that it came back, so
 * an address that failed has nothing counted from a week before it did.
 */
export async function thatArrived<T extends { to: string; at: Date }>(db: Db, workspaceId: number, mails: T[]): Promise<T[]> {
  const failed = new Map<string, number>();
  const note = (email: string | null, at: Date | null) => {
    const to = normalizeSuppressionEmail(email), t = at ? new Date(at).getTime() : NaN;
    if (Number.isFinite(t)) failed.set(to, Math.min(failed.get(to) ?? t, t));
  };
  for (const part of parts(mails.map((m) => m.to))) {
    const [returned, listed] = await Promise.all([
      db.select({ email: emailLog.toEmail, at: emailLog.bouncedAt }).from(emailLog)
        .where(and(eq(emailLog.workspaceId, workspaceId), inArray(emailLog.toEmail, part), isNotNull(emailLog.bouncedAt))),
      db.select({ email: emailSuppressions.email, at: emailSuppressions.createdAt }).from(emailSuppressions)
        .where(and(eq(emailSuppressions.workspaceId, workspaceId), inArray(emailSuppressions.email, part), eq(emailSuppressions.reason, "bounce"))),
    ]);
    for (const r of [...returned, ...listed]) note(r.email, r.at);
  }
  return mails.filter((m) => m.at.getTime() < (failed.get(normalizeSuppressionEmail(m.to)) ?? Infinity) - TOLD_WITHIN);
}
