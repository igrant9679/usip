/**
 * outreachFilter.ts — People by where they stand with outreach, as SQL
 * (2026-12-31). The facts are the ones a person's own page shows
 * (services/outreachStanding.ts), and everybody is exactly one of the four
 * (shared/outreach.ts, outreachState), so the filter and the page can't
 * disagree about somebody. READ ONLY.
 */
import { and, eq, exists, inArray, isNotNull, isNull, ne, notExists, notInArray, or, sql, type SQL } from "drizzle-orm";
import { LIVE_IN_CAMPAIGN, LIVE_IN_SEQUENCE, OUTREACH_FILTER_IDS, type OutreachFilter } from "@shared/outreach";
import { areCampaigns, contacts, emailLog, emailReplies, enrollments, leads, prospectQueue, prospects, sequences } from "../../drizzle/schema";
import type { getDb } from "../db";
import { SENT_LOOKBACK_DAYS, mailboxRecipients } from "./sentFromMailbox";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
const DAY = 86_400_000;
/** As many values as one IN (…) asks for at once. */
const ASK = 150;
const parts = <T,>(all: Iterable<T>): T[][] => {
  const list = [...new Set(all)], out: T[][] = [];
  for (let i = 0; i < list.length; i += ASK) out.push(list.slice(i, i + ASK));
  return out;
};

async function idsWhere<T>(db: Db, ws: number, values: Iterable<T>, match: (part: T[]) => SQL): Promise<number[]> {
  const ids: number[] = [];
  for (const part of parts(values)) {
    for (const r of await db.select({ id: prospects.id }).from(prospects).where(and(eq(prospects.workspaceId, ws), match(part)))) ids.push(r.id);
  }
  return ids;
}
const atAddress = (db: Db, ws: number, emails: Array<string | null>) =>
  idsWhere(db, ws, emails.filter((e): e is string => !!e?.trim()), (part) => inArray(prospects.email, part));

/** Something that is so of somebody or not. Both are written out: NOT (…) over a person without an address is neither. */
type Fact = { yes: SQL; no: SQL };
const found = (rows: Parameters<typeof exists>[0]): Fact => ({ yes: exists(rows), no: notExists(rows) });
const isOneOf = (ids: number[]): Fact => ids.length
  ? { yes: or(...parts(ids).map((part) => inArray(prospects.id, part)))!, no: and(...parts(ids).map((part) => notInArray(prospects.id, part)))! }
  : { yes: sql`false`, no: sql`true` };
const any = (...facts: Fact[]): Fact => ({ yes: or(...facts.map((f) => f.yes))!, no: and(...facts.map((f) => f.no))! });

/** People a sequence is working through their lead or contact: neither table can be asked by address once per person. */
async function throughARecord(db: Db, ws: number): Promise<number[]> {
  const live = [eq(enrollments.workspaceId, ws), inArray(enrollments.status, [...LIVE_IN_SEQUENCE])];
  const theirs = and(eq(sequences.id, enrollments.sequenceId), eq(sequences.workspaceId, enrollments.workspaceId));
  const [viaContact, viaLead] = await Promise.all([
    db.select({ id: contacts.id, email: contacts.email }).from(enrollments).innerJoin(sequences, theirs)
      .innerJoin(contacts, and(eq(contacts.id, enrollments.contactId), eq(contacts.workspaceId, ws))).where(and(...live, isNotNull(enrollments.contactId))),
    db.select({ id: leads.id, email: leads.email }).from(enrollments).innerJoin(sequences, theirs)
      .innerJoin(leads, and(eq(leads.id, enrollments.leadId), eq(leads.workspaceId, ws))).where(and(...live, isNotNull(enrollments.leadId))),
  ]);
  return [
    ...await idsWhere(db, ws, viaContact.map((c) => c.id), (part) => inArray(prospects.linkedContactId, part)),
    ...await idsWhere(db, ws, viaLead.map((l) => l.id), (part) => inArray(prospects.linkedLeadId, part)),
    ...await atAddress(db, ws, [...viaContact, ...viaLead].map((r) => r.email)),
  ];
}

/** People who stand in any of these ways. */
export async function outreachCondition(db: Db, ws: number, asked: OutreachFilter[], now = Date.now()): Promise<SQL | undefined> {
  const wants = (s: OutreachFilter) => asked.includes(s);
  if (!asked.length || OUTREACH_FILTER_IDS.every(wants)) return undefined;

  // An away note is a machine's; a copy is the same answer in another mailbox.
  const answered = found(db.select({ id: emailReplies.id }).from(emailReplies).where(and(
    eq(emailReplies.workspaceId, ws), eq(emailReplies.fromEmail, prospects.email), ne(emailReplies.fromEmail, ""), isNull(emailReplies.copyOf),
    or(isNull(emailReplies.replyClass), ne(emailReplies.replyClass, "out_of_office")),
  )));
  if (asked.length === 1 && wants("answered")) return answered.yes;

  const byHand = await atAddress(db, ws, (await mailboxRecipients(db, ws, new Date(now - SENT_LOOKBACK_DAYS * DAY))).map((m) => m.to));
  const written = any(isOneOf(byHand), found(db.select({ id: emailLog.id }).from(emailLog).where(and(
    eq(emailLog.workspaceId, ws), eq(emailLog.toEmail, prospects.email), ne(emailLog.toEmail, ""), ne(emailLog.status, "failed"),
  ))));
  const silent = and(answered.no, written.no);

  let quiet: SQL | undefined;
  if (wants("waiting") && wants("untouched")) quiet = silent;
  else if (wants("waiting") || wants("untouched")) {
    const queued = (...whom: SQL[]) => found(db.select({ id: prospectQueue.id }).from(prospectQueue)
      .innerJoin(areCampaigns, and(eq(areCampaigns.id, prospectQueue.campaignId), eq(areCampaigns.workspaceId, prospectQueue.workspaceId)))
      .where(and(eq(prospectQueue.workspaceId, ws), inArray(prospectQueue.sequenceStatus, [...LIVE_IN_CAMPAIGN]), ...whom)));
    const held = any(
      queued(eq(prospectQueue.personProspectId, prospects.id)),
      queued(eq(prospectQueue.email, prospects.email), ne(prospectQueue.email, "")),
      found(db.select({ id: enrollments.id }).from(enrollments)
        .innerJoin(sequences, and(eq(sequences.id, enrollments.sequenceId), eq(sequences.workspaceId, enrollments.workspaceId)))
        .where(and(eq(enrollments.workspaceId, ws), eq(enrollments.prospectId, prospects.id), inArray(enrollments.status, [...LIVE_IN_SEQUENCE])))),
      isOneOf(await throughARecord(db, ws)),
    );
    quiet = and(silent, wants("waiting") ? held.yes : held.no);
  }
  return or(wants("answered") ? answered.yes : undefined, wants("written") ? and(answered.no, written.yes) : undefined, quiet);
}
