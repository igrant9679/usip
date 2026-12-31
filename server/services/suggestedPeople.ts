/**
 * suggestedPeople.ts — Home's "People to reach out to": the best fits nobody
 * is working on yet.
 *
 * The card was called "Suggested leads" and listed the five newest rows of
 * People, whoever they were: in a campaign already, without an address, or
 * opted out (2026-12-31). READ ONLY: it puts nobody in anything.
 *
 * Someone is suggested when they have an address marked valid and pass the
 * screen every playbook uses (stop lists, archived or set aside, "do not
 * contact now" companies), and nobody has begun: they are not saved as a lead
 * or contact, linked or under the same address,
 * have never been in a campaign or sequence (someone a campaign screened out
 * stays out), have no open task, and have had no email from Velocity or a
 * connected mailbox, nor sent one.
 */
import { and, desc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { contacts, emailLog, emailReplies, enrollments, leads, prospectQueue, prospects, scoreResults, tasks } from "../../drizzle/schema";
import { activeTaskStatuses } from "@shared/taskStatus";
import type { getDb } from "../db";
import { normalizeSuppressionEmail } from "../unsubscribe";
import { repairNamePair } from "./enrichment/personName";
import { screenForSequence, type SequenceCandidate } from "./playbooks";
import { getPrimaryModel } from "./scoring/modelService";
import { SENT_LOOKBACK_DAYS, sentFromMailboxes } from "./sentFromMailbox";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
export type Fit = "excellent" | "good" | "fair";
export type SuggestedPerson = { id: number; name: string; title: string | null; company: string | null; fit: Fit | null };
/** "fit": best first. "newest": no fit score to go by. */
export type Suggestions = { basis: "fit" | "newest"; people: SuggestedPerson[] };

const FITS: Fit[] = ["excellent", "good", "fair"];
/** How far down the ranking is read, and how many of those left are screened at once. */
const READ = 2000, SCREEN = 40, MAX_SCREENS = 5;
const DAY = 86_400_000;

type Row = { id: number; firstName: string | null; lastName: string | null; title: string | null; company: string | null; companyDomain: string | null; email: string | null; linkedinUrl: string | null; fit?: string | null };

async function ranked(db: Db, workspaceId: number): Promise<{ basis: Suggestions["basis"]; rows: Row[] }> {
  const cols = {
    id: prospects.id, firstName: prospects.firstName, lastName: prospects.lastName, title: prospects.title, company: prospects.company,
    companyDomain: prospects.companyDomain, email: prospects.email, linkedinUrl: prospects.linkedinUrl,
  };
  const usable = [
    eq(prospects.workspaceId, workspaceId), eq(prospects.emailStatus, "valid"), isNotNull(prospects.email),
    isNull(prospects.linkedLeadId), isNull(prospects.linkedContactId),
  ];
  const model = await getPrimaryModel(workspaceId, "person");
  if (model) {
    const rows = await db.select({ ...cols, fit: scoreResults.rating }).from(scoreResults)
      .innerJoin(prospects, eq(prospects.id, scoreResults.objectId))
      .where(and(eq(scoreResults.workspaceId, workspaceId), eq(scoreResults.scoreModelId, model.id), eq(scoreResults.objectType, "person"),
        eq(scoreResults.isDisqualified, false), inArray(scoreResults.rating, FITS), ...usable))
      .orderBy(desc(scoreResults.normalizedScore), desc(prospects.id)).limit(READ);
    if (rows.length) return { basis: "fit", rows };
  }
  return { basis: "newest", rows: await db.select(cols).from(prospects).where(and(...usable)).orderBy(desc(prospects.id)).limit(READ) };
}

/** Everyone who is or was in a campaign or a sequence, as a person or by address. */
async function everEngaged(db: Db, workspaceId: number): Promise<(r: Row) => boolean> {
  const [queue, enrolled] = await Promise.all([
    db.select({ personId: prospectQueue.personProspectId, email: prospectQueue.email }).from(prospectQueue).where(eq(prospectQueue.workspaceId, workspaceId)),
    db.select({ personId: enrollments.prospectId }).from(enrollments).where(and(eq(enrollments.workspaceId, workspaceId), isNotNull(enrollments.prospectId))),
  ]);
  const ids = new Set([...queue, ...enrolled].map((r) => Number(r.personId)));
  const emails = new Set(queue.map((r) => normalizeSuppressionEmail(r.email)).filter(Boolean));
  return (r) => ids.has(r.id) || emails.has(normalizeSuppressionEmail(r.email));
}

/** Of these, the ones somebody has begun with outside the engines: an email either way, a contact or lead under their address, or an open task. */
async function alreadyBegun(db: Db, workspaceId: number, rows: Row[], now: number): Promise<Set<number>> {
  const ids = rows.map((r) => r.id), emails = rows.map((r) => normalizeSuppressionEmail(r.email));
  const [sent, answered, byHand, asContact, asLead, open] = await Promise.all([
    db.select({ email: emailLog.toEmail }).from(emailLog).where(and(eq(emailLog.workspaceId, workspaceId), inArray(emailLog.toEmail, emails))),
    db.select({ email: emailReplies.fromEmail }).from(emailReplies).where(and(eq(emailReplies.workspaceId, workspaceId), inArray(emailReplies.fromEmail, emails))),
    sentFromMailboxes(db, workspaceId, emails, new Date(now - SENT_LOOKBACK_DAYS * DAY)),
    db.select({ email: contacts.email }).from(contacts).where(and(eq(contacts.workspaceId, workspaceId), inArray(contacts.email, emails))),
    db.select({ email: leads.email }).from(leads).where(and(eq(leads.workspaceId, workspaceId), inArray(leads.email, emails))),
    db.select({ id: tasks.relatedId }).from(tasks)
      .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.relatedType, "prospect"), inArray(tasks.relatedId, ids), inArray(tasks.status, activeTaskStatuses()))),
  ]);
  const known = new Set([...sent, ...answered, ...asContact, ...asLead].map((r) => r.email).concat(byHand.map((r) => r.to)).map((e) => normalizeSuppressionEmail(e)));
  const busy = new Set(open.map((r) => Number(r.id)));
  return new Set(rows.filter((r) => busy.has(r.id) || known.has(normalizeSuppressionEmail(r.email))).map((r) => r.id));
}

/** Credentials saved in a name ("Ada Example, PMP") are left off, as everywhere. */
function nameOf(r: Row): string {
  const { firstName, lastName } = repairNamePair(r.firstName ?? "", r.lastName ?? "");
  return `${firstName ?? ""} ${lastName ?? ""}`.trim() || r.email!;
}

export async function suggestedPeople(db: Db, workspaceId: number, limit = 5, now = Date.now()): Promise<Suggestions> {
  const { basis, rows } = await ranked(db, workspaceId);
  const people: SuggestedPerson[] = [];
  if (rows.length === 0) return { basis, people };
  const engaged = await everEngaged(db, workspaceId);
  const fresh = rows.filter((r) => normalizeSuppressionEmail(r.email) && !engaged(r));
  for (let at = 0; at < Math.min(fresh.length, SCREEN * MAX_SCREENS) && people.length < limit; at += SCREEN) {
    const part = fresh.slice(at, at + SCREEN);
    const candidates = part.map((r): SequenceCandidate => ({
      type: "prospect", id: r.id, personId: r.id, name: nameOf(r),
      title: r.title, company: r.company, email: r.email, linkedinUrl: r.linkedinUrl, companyDomain: r.companyDomain,
    }));
    const [verdicts, begun] = await Promise.all([screenForSequence(db, workspaceId, candidates), alreadyBegun(db, workspaceId, part, now)]);
    candidates.forEach((c, i) => {
      if (people.length < limit && verdicts.get(c) === "ready" && !begun.has(c.id)) {
        people.push({ id: c.id, name: c.name, title: c.title, company: c.company, fit: (part[i]!.fit as Fit | undefined) ?? null });
      }
    });
  }
  return { basis, people };
}
