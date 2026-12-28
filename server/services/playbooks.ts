/**
 * playbooks.ts — who each playbook reaches, and who it leaves out and why.
 *
 * READ ONLY. The preview and the start button both come here, so what a person
 * is shown is what they get (server/routers/playbooks.ts writes). Every rule is
 * the one the rest of the app keeps: the stop lists (suppression.ts), set aside
 * and the newest verdict on an address (personStanding.ts), "do not contact
 * now" companies, and the two engines' own membership checks
 * (crossEngineEnrollment.ts).
 *
 * One rule is stricter than a sequence's own. Enrolling by hand lets an
 * address nobody has checked go in; a playbook puts people in by the dozen, so
 * it takes only addresses marked valid, as campaigns and meeting invites do
 * (owner, 2026-12-24 and 2026-12-27).
 */
import { and, desc, eq, gte, inArray, isNotNull, isNull, ne } from "drizzle-orm";
import {
  areExecutionQueue, areSignalLog, areSuppressionList, contactImportRows, contactImports, contacts, emailReplies, emailSuppressions, enrollments, followUpDrafts, prospectLinkedinFieldChanges,
  prospectQueue, prospects, recordListMembers, recordLists, tasks,
} from "../../drizzle/schema";
import { activeTaskStatuses } from "@shared/taskStatus";
import { OPENED_WITHIN_DAYS, countHeld, type HeldBack, type HeldReason } from "@shared/playbooks";
import type { getDb } from "../db";
import { normalizeSuppressionEmail } from "../unsubscribe";
import { sameEmployer } from "./addressFollow";
import { businessDomainFromEmail, nameVouchesForDomain, normalizeDomain as companyDomainOf } from "./company/normalize";
import { activeCampaignsForProspects, activeSequencesForProspects } from "./crossEngineEnrollment";
import { doNotContactCompaniesFor } from "./doNotContactCompanies";
import { followUpCandidates } from "./followUpAutopilot";
import type { DetectedChange } from "./linkedinEnrichment/snapshot";
import { reengageBlocker } from "./linkedinEnrichment/jobChangeReengagement";
import { newestEmailVerdicts, setAsidePeople } from "./personStanding";
import { emailDomain, findSuppression, normalizeDomain, normalizeLinkedinUrl } from "./suppression";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
const DAY = 86_400_000;

/** The mark on tasks the "Opened but never replied" playbook made (tasks.autoSource). */
export const OPENED_TASK_SOURCE = "playbook_opened";
/** Someone given a task by it is left alone this long, whatever they opened since. */
export const TASK_REST_DAYS = 60;
/** The most opens read at once: far past any workspace here, and never unbounded. */
const OPENS_MAX = 50_000;

const chunked = <T,>(xs: T[], n = 1000): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
};
const uniq = <T,>(xs: T[]) => Array.from(new Set(xs));
const nameOf = (p: { firstName?: string | null; lastName?: string | null; email?: string | null }) =>
  `${p.firstName ?? ""} ${p.lastName ?? ""}`.trim() || p.email || "Someone";

/**
 * Which of these are on a stop list. findSuppression decides, but it is
 * several reads a person and a list can be thousands of people, so it is asked
 * only about those who share an address, a profile, a company or a record with
 * something on the lists: with the same normalising, everyone it could match.
 */
export async function suppressedAmong<T extends { email?: string | null; linkedinUrl?: string | null; companyDomain?: string | null; personId?: number | null }>(
  db: Db, workspaceId: number, people: T[],
): Promise<Set<T>> {
  const out = new Set<T>();
  if (people.length === 0) return out;
  const [byEmail, byAny] = await Promise.all([
    db.select({ email: emailSuppressions.email, personId: emailSuppressions.prospectId }).from(emailSuppressions).where(eq(emailSuppressions.workspaceId, workspaceId)),
    db.select({ email: areSuppressionList.email, linkedinUrl: areSuppressionList.linkedinUrl, companyDomain: areSuppressionList.companyDomain, personId: areSuppressionList.prospectId })
      .from(areSuppressionList).where(eq(areSuppressionList.workspaceId, workspaceId)),
  ]);
  const keysOf = (r: { email?: string | null; linkedinUrl?: string | null; companyDomain?: string | null; personId?: number | null }, mail: boolean) => [
    normalizeSuppressionEmail(r.email) && `e:${normalizeSuppressionEmail(r.email)}`,
    normalizeLinkedinUrl(r.linkedinUrl) && `l:${normalizeLinkedinUrl(r.linkedinUrl)}`,
    normalizeDomain(r.companyDomain) && `d:${normalizeDomain(r.companyDomain)}`,
    mail && emailDomain(r.email) && `d:${normalizeDomain(emailDomain(r.email))}`,
    r.personId && `p:${r.personId}`,
  ].filter((k): k is string => !!k);
  const listed = new Set([...byEmail.flatMap((r) => keysOf(r, false)), ...byAny.flatMap((r) => keysOf(r, false))]);
  const near = people.filter((p) => keysOf(p, true).some((k) => listed.has(k)));
  for (const part of chunked(near, 10)) {
    const hits = await Promise.all(part.map((p) => findSuppression(workspaceId, p, "any")));
    hits.forEach((h, i) => { if (h) out.add(part[i]!); });
  }
  return out;
}

/** At a company marked "do not contact now". The shared check reads 5,000 people a call. */
async function barredByCompany(workspaceId: number, prospectIds: number[], contactIds: number[]): Promise<{ prospects: Set<number>; contacts: Set<number> }> {
  const out = { prospects: new Set<number>(), contacts: new Set<number>() };
  for (const part of chunked(prospectIds, 5000)) (await doNotContactCompaniesFor(workspaceId, { prospectIds: part })).flagged.prospectIds.forEach((id) => out.prospects.add(id));
  for (const part of chunked(contactIds, 5000)) (await doNotContactCompaniesFor(workspaceId, { contactIds: part })).flagged.contactIds.forEach((id) => out.contacts.add(id));
  return out;
}

/* ═══ 1. Opened but never replied ═══════════════════════════════════════ */

export type OpenedPerson = {
  id: number; name: string; title: string | null; company: string | null;
  phone: string | null; linkedinUrl: string | null;
  opens: number; lastOpenedAt: Date; subjects: string[]; channel: "call" | "linkedin";
};
export type OpenedChannel = "best" | "call" | "linkedin";

/** Signals that mean they answered, one way or another. */
const ANSWERED = ["email_reply", "linkedin_reply", "sms_reply", "meeting_booked", "opportunity_created", "email_unsubscribe", "sms_unsubscribe"] as const;

/**
 * Everyone with `minOpens` or more campaign emails opened in the last six
 * months and no answer on any of their campaign rows, most emails opened first.
 * An email opened ten times is one opened email.
 */
async function openersWithoutAnswer(db: Db, workspaceId: number, minOpens: number, now: number) {
  const opens = await db.select({ queueId: areSignalLog.prospectQueueId, execId: areSignalLog.executionQueueId, at: areSignalLog.processedAt }).from(areSignalLog)
    .where(and(eq(areSignalLog.workspaceId, workspaceId), eq(areSignalLog.signalType, "email_open"), isNotNull(areSignalLog.executionQueueId), gte(areSignalLog.processedAt, new Date(now - OPENED_WITHIN_DAYS * DAY))))
    .orderBy(desc(areSignalLog.processedAt)).limit(OPENS_MAX);
  type Row = { id: number; personId: number | null; contactId: number | null; email: string | null; status: string };
  const queue = new Map<number, Row>();
  for (const part of chunked(uniq(opens.map((o) => o.queueId)))) {
    const rows = await db.select({ id: prospectQueue.id, personId: prospectQueue.personProspectId, contactId: prospectQueue.linkedContactId, email: prospectQueue.email, status: prospectQueue.sequenceStatus })
      .from(prospectQueue).where(and(eq(prospectQueue.workspaceId, workspaceId), inArray(prospectQueue.id, part)));
    for (const r of rows) queue.set(r.id, r);
  }
  // A person in two campaigns has two rows; a row with no person stands alone.
  const keyOf = (r: Row) => (r.personId ? `p${r.personId}` : `q${r.id}`);
  const people = new Map<string, { personId: number | null; queueIds: Set<number>; emails: Set<string>; execIds: Set<number>; last: Date; replied: boolean }>();
  for (const o of opens) {
    const r = queue.get(o.queueId);
    if (!r) continue;
    const k = keyOf(r);
    const at = new Date(o.at);
    const p = people.get(k) ?? { personId: r.personId ?? null, queueIds: new Set<number>(), emails: new Set<string>(), execIds: new Set<number>(), last: at, replied: false };
    p.queueIds.add(r.id);
    p.execIds.add(Number(o.execId));
    if (at > p.last) p.last = at;
    if (r.status === "replied") p.replied = true;
    const e = normalizeSuppressionEmail(r.email);
    if (e) p.emails.add(e);
    people.set(k, p);
  }
  for (const [k, p] of Array.from(people)) if (p.execIds.size < minOpens) people.delete(k);

  const answeredQueue = new Set<number>(), answeredEmail = new Set<string>();
  const personIds = uniq(Array.from(people.values()).map((p) => p.personId).filter((x): x is number => !!x));
  // Every campaign row of theirs, not only the ones opened: they may have
  // answered in a campaign whose opens are older.
  const rowsOfPerson = new Map<number, number[]>();
  for (const part of chunked(personIds)) {
    const rows = await db.select({ id: prospectQueue.id, personId: prospectQueue.personProspectId, status: prospectQueue.sequenceStatus }).from(prospectQueue)
      .where(and(eq(prospectQueue.workspaceId, workspaceId), inArray(prospectQueue.personProspectId, part)));
    for (const r of rows) {
      rowsOfPerson.set(Number(r.personId), [...(rowsOfPerson.get(Number(r.personId)) ?? []), r.id]);
      if (r.status === "replied") answeredQueue.add(r.id);
    }
  }
  const allQueueIds = uniq([...Array.from(people.values()).flatMap((p) => Array.from(p.queueIds)), ...Array.from(rowsOfPerson.values()).flat()]);
  for (const part of chunked(allQueueIds)) {
    const rows = await db.select({ queueId: areSignalLog.prospectQueueId }).from(areSignalLog)
      .where(and(eq(areSignalLog.workspaceId, workspaceId), inArray(areSignalLog.prospectQueueId, part), inArray(areSignalLog.signalType, [...ANSWERED])));
    for (const r of rows) answeredQueue.add(r.queueId);
  }
  for (const part of chunked(uniq(Array.from(people.values()).flatMap((p) => Array.from(p.emails))))) {
    const rows = await db.select({ from: emailReplies.fromEmail }).from(emailReplies)
      .where(and(eq(emailReplies.workspaceId, workspaceId), inArray(emailReplies.fromEmail, part)));
    for (const r of rows) answeredEmail.add(normalizeSuppressionEmail(r.from));
  }
  return Array.from(people.values())
    .filter((p) => !p.replied
      && !Array.from(p.queueIds).some((q) => answeredQueue.has(q))
      && !(p.personId ? rowsOfPerson.get(p.personId) ?? [] : []).some((q) => answeredQueue.has(q))
      && !Array.from(p.emails).some((e) => answeredEmail.has(e)))
    .sort((a, b) => b.execIds.size - a.execIds.size || b.last.getTime() - a.last.getTime());
}

/** How many people the card says; the dialog's preview says who can be reached. */
export async function countOpened(db: Db, workspaceId: number, minOpens: number, now = Date.now()): Promise<number> {
  return (await openersWithoutAnswer(db, workspaceId, minOpens, now)).length;
}

export async function openedAudience(
  db: Db, workspaceId: number, opts: { minOpens: number; channel: OpenedChannel }, now = Date.now(),
): Promise<{ total: number; ready: OpenedPerson[]; heldBack: HeldBack[] }> {
  const found = await openersWithoutAnswer(db, workspaceId, opts.minOpens, now);
  const held: HeldReason[] = [];
  const linked = found.filter((p) => { if (p.personId) return true; held.push("not_linked"); return false; });
  const ids = linked.map((p) => p.personId!);
  const people = new Map<number, { id: number; firstName: string | null; lastName: string | null; title: string | null; company: string | null; companyDomain: string | null; email: string | null; phone: string | null; linkedinUrl: string | null; linkedContactId: number | null; linkedLeadId: number | null }>();
  for (const part of chunked(ids)) {
    const rows = await db.select({
      id: prospects.id, firstName: prospects.firstName, lastName: prospects.lastName, title: prospects.title, company: prospects.company, companyDomain: prospects.companyDomain,
      email: prospects.email, phone: prospects.phone, linkedinUrl: prospects.linkedinUrl, linkedContactId: prospects.linkedContactId, linkedLeadId: prospects.linkedLeadId,
    }).from(prospects).where(and(eq(prospects.workspaceId, workspaceId), inArray(prospects.id, part)));
    for (const r of rows) people.set(r.id, r);
  }

  const aside = (await setAsidePeople(db, workspaceId, { prospectIds: ids })).prospectIds;
  const barred = (await barredByCompany(workspaceId, ids, [])).prospects;
  const busy = new Set<number>(), rested = new Set<number>();
  for (const part of chunked(ids)) {
    const contactOf = new Map(part.map((id) => [people.get(id)?.linkedContactId, id]).filter((x): x is [number, number] => !!x[0]));
    const leadOf = new Map(part.map((id) => [people.get(id)?.linkedLeadId, id]).filter((x): x is [number, number] => !!x[0]));
    const kinds: Array<[string, Map<number, number>]> = [["prospect", new Map(part.map((id) => [id, id]))], ["contact", contactOf], ["lead", leadOf]];
    for (const [kind, map] of kinds) {
      if (map.size === 0) continue;
      const open = await db.select({ id: tasks.relatedId }).from(tasks)
        .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.relatedType, kind), inArray(tasks.relatedId, Array.from(map.keys())), inArray(tasks.status, activeTaskStatuses())));
      for (const t of open) busy.add(map.get(Number(t.id))!);
    }
    const before = await db.select({ id: tasks.relatedId }).from(tasks)
      .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.relatedType, "prospect"), inArray(tasks.relatedId, part), eq(tasks.autoSource, OPENED_TASK_SOURCE), gte(tasks.createdAt, new Date(now - TASK_REST_DAYS * DAY))));
    for (const t of before) rested.add(Number(t.id));
  }

  const screened: Array<{ p: (typeof linked)[number]; person: NonNullable<ReturnType<typeof people.get>>; channel: "call" | "linkedin"; email: string | null; linkedinUrl: string | null; companyDomain: string | null; personId: number }> = [];
  for (const p of linked) {
    const person = people.get(p.personId!);
    if (!person) { held.push("not_linked"); continue; }
    if (aside.has(person.id)) { held.push("set_aside"); continue; }
    if (barred.has(person.id)) { held.push("company_do_not_contact"); continue; }
    if (busy.has(person.id)) { held.push("has_task"); continue; }
    if (rested.has(person.id)) { held.push("tasked_before"); continue; }
    const phone = person.phone?.trim(), li = person.linkedinUrl?.trim();
    const channel = opts.channel === "call" ? (phone ? "call" : null) : opts.channel === "linkedin" ? (li ? "linkedin" : null) : phone ? "call" : li ? "linkedin" : null;
    if (!channel) { held.push("no_channel"); continue; }
    screened.push({ p, person, channel, email: person.email, linkedinUrl: person.linkedinUrl, companyDomain: person.companyDomain, personId: person.id });
  }
  const stopped = await suppressedAmong(db, workspaceId, screened);
  const kept = screened.filter((s) => { if (!stopped.has(s)) return true; held.push("suppressed"); return false; });

  // What they opened, for whoever makes the call.
  const subjectOf = new Map<number, string>();
  for (const part of chunked(uniq(kept.flatMap((s) => Array.from(s.p.execIds))))) {
    const rows = await db.select({ id: areExecutionQueue.id, content: areExecutionQueue.messageContent }).from(areExecutionQueue)
      .where(and(eq(areExecutionQueue.workspaceId, workspaceId), inArray(areExecutionQueue.id, part)));
    for (const r of rows) {
      const s = (r.content as { subject?: unknown } | null)?.subject;
      if (typeof s === "string" && s.trim()) subjectOf.set(r.id, s.trim());
    }
  }
  const ready = kept.map(({ p, person, channel }) => ({
    id: person.id, name: nameOf(person), title: person.title ?? null, company: person.company ?? null,
    phone: person.phone ?? null, linkedinUrl: person.linkedinUrl ?? null,
    opens: p.execIds.size, lastOpenedAt: p.last,
    subjects: uniq(Array.from(p.execIds).map((id) => subjectOf.get(id)).filter((s): s is string => !!s)).slice(0, 5),
    channel,
  }));
  return { total: found.length, ready, heldBack: countHeld(held) };
}

/* ═══ The screen both sequence playbooks pass ═══════════════════════════ */

export type SequenceCandidate = {
  type: "prospect" | "contact"; id: number; name: string; title: string | null; company: string | null;
  email: string | null; linkedinUrl: string | null; companyDomain: string | null; personId: number | null;
};
type Verdict = "ready" | HeldReason;

/**
 * May each of these go into a playbook's sequence now? The first reason that
 * stops someone is the one given. `routers/sequences.bulkEnroll` still runs its
 * own screen when they are put in.
 */
export async function screenForSequence(db: Db, workspaceId: number, people: SequenceCandidate[]): Promise<Map<SequenceCandidate, Verdict>> {
  const out = new Map<SequenceCandidate, Verdict>();
  if (people.length === 0) return out;
  const pIds = people.filter((p) => p.type === "prospect").map((p) => p.id), cIds = people.filter((p) => p.type === "contact").map((p) => p.id);
  const personIds = uniq(people.map((p) => p.personId).filter((x): x is number => !!x));
  const [aside, barred, verdicts, sequences, campaigns] = await Promise.all([
    setAsidePeople(db, workspaceId, { prospectIds: pIds, contactIds: cIds }),
    barredByCompany(workspaceId, pIds, cIds),
    newestEmailVerdicts(db, workspaceId, people.map((p) => p.email)),
    activeSequencesForProspects(workspaceId, personIds),
    activeCampaignsForProspects(workspaceId, personIds),
  ]);
  // A contact with no People row of its own: its enrolment is on the contact.
  const enrolledContacts = new Set<number>();
  for (const part of chunked(people.filter((p) => p.type === "contact" && !p.personId).map((p) => p.id))) {
    const rows = await db.select({ id: enrollments.contactId }).from(enrollments)
      .where(and(eq(enrollments.workspaceId, workspaceId), inArray(enrollments.contactId, part), inArray(enrollments.status, ["active", "paused"])));
    for (const r of rows) enrolledContacts.add(Number(r.id));
  }
  const seen = new Set<string>();
  const pending: SequenceCandidate[] = [];
  for (const p of people) {
    const email = normalizeSuppressionEmail(p.email);
    const verdict = verdicts.get(email);
    const stop: HeldReason | null =
      (p.type === "prospect" ? aside.prospectIds : aside.contactIds).has(p.id) ? "set_aside"
      : (p.type === "prospect" ? barred.prospects : barred.contacts).has(p.id) ? "company_do_not_contact"
      : (p.personId && sequences.has(p.personId)) || (p.type === "contact" && enrolledContacts.has(p.id)) ? "in_sequence"
      : p.personId && campaigns.has(p.personId) ? "in_campaign"
      : !email ? "no_email"
      : seen.has(email) ? "duplicate"
      : !verdict ? "not_checked"
      : verdict !== "valid" ? "not_valid"
      : null;
    if (email) seen.add(email);
    if (stop) out.set(p, stop); else pending.push(p);
  }
  const stopped = await suppressedAmong(db, workspaceId, pending);
  for (const p of pending) out.set(p, stopped.has(p) ? "suppressed" : "ready");
  return out;
}

/* ═══ 2. Changed jobs ═══════════════════════════════════════════════════ */

export type Mover = SequenceCandidate & { from: string; to: string; movedAt: Date; status: Verdict };

type MoveRow = { prospectId: number; fieldName: string; changeType: string; oldValue: string | null; newValue: string | null; detectedAt: Date };

/** Each person's newest real move: a new employer, not a first sighting, a job title, or the same company spelled differently. */
async function realMoves(db: Db, workspaceId: number, days: number, now: number): Promise<Map<number, { move: MoveRow; site: MoveRow | null }>> {
  const rows = await db.select({
    prospectId: prospectLinkedinFieldChanges.prospectId, fieldName: prospectLinkedinFieldChanges.fieldName, changeType: prospectLinkedinFieldChanges.changeType,
    oldValue: prospectLinkedinFieldChanges.oldValue, newValue: prospectLinkedinFieldChanges.newValue, detectedAt: prospectLinkedinFieldChanges.detectedAt,
  }).from(prospectLinkedinFieldChanges)
    .where(and(eq(prospectLinkedinFieldChanges.workspaceId, workspaceId), eq(prospectLinkedinFieldChanges.changeType, "company_changed"),
      inArray(prospectLinkedinFieldChanges.fieldName, ["current_company_name", "current_company_domain"]), gte(prospectLinkedinFieldChanges.detectedAt, new Date(now - days * DAY))))
    .orderBy(desc(prospectLinkedinFieldChanges.detectedAt)).limit(5000) as MoveRow[];
  const out = new Map<number, { move: MoveRow; site: MoveRow | null }>();
  for (const r of rows) {
    if (r.fieldName !== "current_company_name" || out.has(r.prospectId)) continue;
    if (reengageBlocker(r.oldValue, r.newValue) || sameEmployer(r.oldValue!, r.newValue!)) continue;
    out.set(r.prospectId, { move: r, site: null });
  }
  for (const r of rows) {
    const m = r.fieldName === "current_company_domain" ? out.get(r.prospectId) : undefined;
    if (m && !m.site && Math.abs(new Date(r.detectedAt).getTime() - new Date(m.move.detectedAt).getTime()) < DAY) m.site = r;
  }
  return out;
}

export async function countMovers(db: Db, workspaceId: number, days: number, now = Date.now()): Promise<number> {
  return (await realMoves(db, workspaceId, days, now)).size;
}

/**
 * Is this address one they can still be reached at after the move? A free
 * mailbox goes with them. A work address has to be the new company's: one that
 * can't be tied to it counts as not found, because writing "congratulations on
 * the new role" to the inbox they left is the mistake this exists to avoid.
 */
export function addressAfterMove(p: { email: string | null; companyDomain: string | null; fieldProvenance: unknown }, move: { from: string; to: string; oldSite: string | null; newSite: string | null }): "theirs" | "needs_address" {
  if (!p.email?.trim()) return "needs_address";
  if ((p.fieldProvenance as { email?: { leftCompany?: unknown } } | null)?.email?.leftCompany) return "needs_address";
  const domain = businessDomainFromEmail(p.email);
  if (!domain) return "theirs";
  const isNew = companyDomainOf(move.newSite) === domain || nameVouchesForDomain(move.to, domain);
  const isOld = companyDomainOf(move.oldSite) === domain || nameVouchesForDomain(move.from, domain);
  if (isNew) return "theirs";
  if (isOld) return "needs_address";
  return companyDomainOf(p.companyDomain) === domain ? "theirs" : "needs_address";
}

export async function moversAudience(db: Db, workspaceId: number, opts: { days: number }, now = Date.now()): Promise<{ total: number; people: Mover[]; heldBack: HeldBack[] }> {
  const moves = await realMoves(db, workspaceId, opts.days, now);
  const movers: Mover[] = [];
  for (const part of chunked(Array.from(moves.keys()))) {
    const rows = await db.select({
      id: prospects.id, firstName: prospects.firstName, lastName: prospects.lastName, title: prospects.title, company: prospects.company, companyDomain: prospects.companyDomain,
      email: prospects.email, linkedinUrl: prospects.linkedinUrl, fieldProvenance: prospects.fieldProvenance,
    }).from(prospects).where(and(eq(prospects.workspaceId, workspaceId), inArray(prospects.id, part)));
    for (const r of rows) {
      const { move, site } = moves.get(r.id)!;
      const from = move.oldValue!.trim(), to = move.newValue!.trim();
      // The email says "I saw that you've moved to {{company}}".
      const stale = !r.company?.trim() || !sameEmployer(r.company, to);
      const address = addressAfterMove(r, { from, to, oldSite: site?.oldValue ?? null, newSite: site?.newValue ?? null });
      movers.push({
        type: "prospect", id: r.id, personId: r.id, name: nameOf(r), title: r.title ?? null, company: r.company ?? null, email: r.email ?? null, linkedinUrl: r.linkedinUrl ?? null, companyDomain: r.companyDomain ?? null,
        from, to, movedAt: new Date(move.detectedAt), status: stale ? "old_company" : address === "needs_address" ? "needs_address" : "ready",
      });
    }
  }
  // Congratulated once is enough: any sequence begun since the move, finished ones too.
  for (const part of chunked(movers.map((m) => m.id))) {
    const rows = await db.select({ id: enrollments.prospectId, at: enrollments.startedAt }).from(enrollments)
      .where(and(eq(enrollments.workspaceId, workspaceId), inArray(enrollments.prospectId, part)));
    for (const r of rows) {
      const m = movers.find((x) => x.id === r.id);
      if (m && new Date(r.at) >= m.movedAt) m.status = "since_move";
    }
  }
  const screened = await screenForSequence(db, workspaceId, movers.filter((m) => m.status === "ready" || m.status === "needs_address"));
  for (const m of movers) {
    const v = screened.get(m);
    if (!v) continue;
    // Someone who must not be written to needs no new address looked for, so
    // that comes first; their old address's own verdict says nothing.
    if (m.status === "needs_address" && ["ready", "no_email", "duplicate", "not_checked", "not_valid"].includes(v)) continue;
    // The address left behind is why they are set aside, and a new one undoes it.
    if (m.status === "needs_address" && v === "set_aside" && !(await archived(db, workspaceId, m.id))) continue;
    m.status = v;
  }
  movers.sort((a, b) => b.movedAt.getTime() - a.movedAt.getTime());
  return { total: movers.length, people: movers, heldBack: countHeld(movers.map((m) => m.status).filter((s): s is HeldReason => s !== "ready")) };
}

async function archived(db: Db, workspaceId: number, personId: number): Promise<boolean> {
  const [p] = await db.select({ status: prospects.verificationStatus }).from(prospects).where(and(eq(prospects.id, personId), eq(prospects.workspaceId, workspaceId))).limit(1);
  return p?.status === "rejected";
}

/** The recorded move, in the shape addressFollow.retireOldWorkAddress reads. */
export async function recordedMove(db: Db, workspaceId: number, personId: number, days: number, now = Date.now()): Promise<DetectedChange[]> {
  const m = (await realMoves(db, workspaceId, days, now)).get(personId);
  if (!m) return [];
  return [m.move, m.site].filter((r): r is MoveRow => !!r).map((r) => ({
    fieldName: r.fieldName, changeType: r.changeType, oldValue: r.oldValue, newValue: r.newValue, priority: "high", label: "Company changed", firstObservation: false,
  }));
}

/* ═══ 5. After a meeting or proposal ════════════════════════════════════ */

/** Who the Follow-up Autopilot would write to now: its own candidates, less the ones it has already written a draft for. */
export async function followUpsDue(db: Db, workspaceId: number, now = Date.now()) {
  const due = await followUpCandidates(db, workspaceId, now, 200);
  const taken = new Set<string>();
  for (const part of chunked(due.map((c) => c.key))) {
    const rows = await db.select({ key: followUpDrafts.key }).from(followUpDrafts).where(and(eq(followUpDrafts.workspaceId, workspaceId), inArray(followUpDrafts.key, part)));
    for (const r of rows) taken.add(r.key);
  }
  return due.filter((c) => !taken.has(c.key));
}

/* ═══ 4. After an event ═════════════════════════════════════════════════ */

export type EventSource = { kind: "list" | "import"; id: number };
export type EventPerson = SequenceCandidate & { status: Verdict };

/**
 * The people on a list, or the ones an import added. Null when it isn't this
 * workspace's. `alreadyKnown` is how many of the file's rows were people
 * Velocity had: the import kept no link to them, so they aren't reached here.
 */
export async function eventAudience(db: Db, workspaceId: number, source: EventSource): Promise<{ name: string; total: number; people: EventPerson[]; heldBack: HeldBack[]; alreadyKnown: number } | null> {
  let name = "", alreadyKnown = 0;
  let pIds: number[] = [], cIds: number[] = [];
  if (source.kind === "list") {
    const [list] = await db.select({ name: recordLists.name, entityType: recordLists.entityType }).from(recordLists)
      .where(and(eq(recordLists.id, source.id), eq(recordLists.workspaceId, workspaceId))).limit(1);
    if (!list || list.entityType !== "people") return null;
    name = list.name;
    const rows = await db.select({ type: recordListMembers.recordType, id: recordListMembers.recordId }).from(recordListMembers)
      .where(and(eq(recordListMembers.listId, source.id), eq(recordListMembers.workspaceId, workspaceId)));
    pIds = rows.filter((r) => r.type === "prospect").map((r) => r.id);
    cIds = rows.filter((r) => r.type === "contact").map((r) => r.id);
  } else {
    const [imp] = await db.select({ name: contactImports.filename }).from(contactImports)
      .where(and(eq(contactImports.id, source.id), eq(contactImports.workspaceId, workspaceId), isNull(contactImports.undoneAt))).limit(1);
    if (!imp) return null;
    name = imp.name;
    const rows = await db.select({ status: contactImportRows.status, contactId: contactImportRows.contactId, prospectId: contactImportRows.prospectId }).from(contactImportRows)
      .where(and(eq(contactImportRows.importId, source.id), ne(contactImportRows.status, "error")));
    pIds = rows.map((r) => r.prospectId).filter((x): x is number => !!x);
    cIds = rows.map((r) => r.contactId).filter((x): x is number => !!x);
    alreadyKnown = rows.filter((r) => r.status === "duplicate" && !r.contactId && !r.prospectId).length;
  }
  const people: SequenceCandidate[] = [];
  for (const part of chunked(uniq(pIds))) {
    const rows = await db.select({ id: prospects.id, firstName: prospects.firstName, lastName: prospects.lastName, title: prospects.title, company: prospects.company, companyDomain: prospects.companyDomain, email: prospects.email, linkedinUrl: prospects.linkedinUrl })
      .from(prospects).where(and(eq(prospects.workspaceId, workspaceId), inArray(prospects.id, part)));
    for (const r of rows) people.push({ type: "prospect", id: r.id, personId: r.id, name: nameOf(r), title: r.title ?? null, company: r.company ?? null, email: r.email ?? null, linkedinUrl: r.linkedinUrl ?? null, companyDomain: r.companyDomain ?? null });
  }
  for (const part of chunked(uniq(cIds))) {
    const rows = await db.select({ id: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName, title: contacts.title, companyDomain: contacts.companyDomain, email: contacts.email, linkedinUrl: contacts.linkedinUrl, personId: contacts.personProspectId })
      .from(contacts).where(and(eq(contacts.workspaceId, workspaceId), inArray(contacts.id, part)));
    for (const r of rows) people.push({ type: "contact", id: r.id, personId: r.personId ?? null, name: nameOf(r), title: r.title ?? null, company: null, email: r.email ?? null, linkedinUrl: r.linkedinUrl ?? null, companyDomain: r.companyDomain ?? null });
  }
  const screened = await screenForSequence(db, workspaceId, people);
  const out = people.map((p) => ({ ...p, status: screened.get(p)! }));
  return { name, total: out.length, people: out, alreadyKnown, heldBack: countHeld(out.map((p) => p.status).filter((s): s is HeldReason => s !== "ready")) };
}
