/**
 * outreachStanding.ts — which campaigns and sequences have, had or left out one
 * person, what was sent to them, and what keeps automatic outreach away
 * (2026-12-31). READ ONLY. The words are shared/outreach.ts's. All of it goes
 * by every address they have had (services/formerAddresses.ts).
 */
import { and, count, eq, inArray, max, ne, or, sql, type SQL } from "drizzle-orm";
import { exitReasonLabel } from "@shared/sequenceBookingStop";
import { whyLeftOut, type Outreach, type OutreachPlace, type PlaceState } from "@shared/outreach";
import { areCampaigns, contacts, emailLog, emailReplies, enrollments, leads, prospectQueue, prospects, sequences } from "../../drizzle/schema";
import type { getDb } from "../db";
import { normalizeSuppressionEmail } from "../unsubscribe";
import { anAnswer, arrived, formerAddresses, thatArrived } from "./formerAddresses";
import { screenForSequence, suppressedAmong } from "./playbooks";
import { SENT_LOOKBACK_DAYS, sentFromMailboxes } from "./sentFromMailbox";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
const DAY = 86_400_000;

/** One campaign can hold a person twice (a duplicate it left out beside the one it writes to): the one that got furthest counts. */
const FURTHEST: PlaceState[] = ["replied", "enrolled", "active", "completed", "finished", "paused", "approved", "pending", "sourcing", "exited", "canceled", "skipped"];
const rank = (s: PlaceState) => { const i = FURTHEST.indexOf(s); return i < 0 ? FURTHEST.length : i; };

const parkedBy = (status: string): OutreachPlace["parked"] => status === "active" ? null : status === "paused" ? "paused" : status === "draft" ? "draft" : "ended";

export async function outreachFor(db: Db, workspaceId: number, personId: number, now = Date.now()): Promise<Outreach | null> {
  const [p] = await db.select({
    id: prospects.id, firstName: prospects.firstName, lastName: prospects.lastName, title: prospects.title, company: prospects.company, companyDomain: prospects.companyDomain,
    email: prospects.email, linkedinUrl: prospects.linkedinUrl, contactId: prospects.linkedContactId, leadId: prospects.linkedLeadId,
  }).from(prospects).where(and(eq(prospects.id, personId), eq(prospects.workspaceId, workspaceId))).limit(1);
  if (!p) return null;
  const email = normalizeSuppressionEmail(p.email);
  const before = (await formerAddresses(db, workspaceId, "prospect", [personId])).get(personId) ?? [];
  const addresses = [email, ...before].filter(Boolean);

  // By the person, or by the address: someone found twice is one person to them.
  const queued = (whom: SQL) => db.select({
    id: areCampaigns.id, name: areCampaigns.name, campaign: areCampaigns.status, state: prospectQueue.sequenceStatus,
    kind: prospectQueue.rejectionKind, reason: prospectQueue.rejectionReason, at: prospectQueue.rejectedAt,
  }).from(prospectQueue)
    .innerJoin(areCampaigns, and(eq(areCampaigns.id, prospectQueue.campaignId), eq(areCampaigns.workspaceId, prospectQueue.workspaceId)))
    .where(and(eq(prospectQueue.workspaceId, workspaceId), whom));

  const [sameContact, sameLead] = addresses.length ? await Promise.all([
    db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.workspaceId, workspaceId), inArray(contacts.email, addresses))),
    db.select({ id: leads.id }).from(leads).where(and(eq(leads.workspaceId, workspaceId), inArray(leads.email, addresses))),
  ]) : [[], []];
  const contactIds = [...new Set([p.contactId, ...sameContact.map((c) => c.id)].filter((x): x is number => !!x))];
  const leadIds = [...new Set([p.leadId, ...sameLead.map((l) => l.id)].filter((x): x is number => !!x))];
  const enrolled = db.select({ id: sequences.id, name: sequences.name, sequence: sequences.status, state: enrollments.status, exit: enrollments.exitReason, at: enrollments.startedAt })
    .from(enrollments).innerJoin(sequences, and(eq(sequences.id, enrollments.sequenceId), eq(sequences.workspaceId, enrollments.workspaceId)))
    .where(and(eq(enrollments.workspaceId, workspaceId), or(eq(enrollments.prospectId, personId),
      contactIds.length ? inArray(enrollments.contactId, contactIds) : sql`false`, leadIds.length ? inArray(enrollments.leadId, leadIds) : sql`false`)));

  const me = { type: "prospect" as const, id: p.id, personId: p.id, name: "", title: p.title, company: p.company, email: p.email, linkedinUrl: p.linkedinUrl, companyDomain: p.companyDomain };
  const [inCampaigns, inSequences, sent, sentBefore, answered, left, byHand, verdicts, optedOut] = await Promise.all([
    Promise.all([queued(eq(prospectQueue.personProspectId, personId)), addresses.length ? queued(inArray(prospectQueue.email, addresses)) : []]).then((r) => r.flat()),
    enrolled,
    email ? db.select({ n: count(), at: max(emailLog.sentAt) }).from(emailLog)
      .where(and(eq(emailLog.workspaceId, workspaceId), eq(emailLog.toEmail, email), ne(emailLog.status, "failed"))) : [],
    before.length ? db.select({ n: count(), at: max(emailLog.sentAt) }).from(emailLog)
      .where(and(eq(emailLog.workspaceId, workspaceId), inArray(emailLog.toEmail, before), arrived())) : [],
    addresses.length ? db.select({ at: max(emailReplies.receivedAt) }).from(emailReplies)
      .where(and(eq(emailReplies.workspaceId, workspaceId), inArray(emailReplies.fromEmail, addresses), anAnswer())) : [],
    // Of the address they have now: whoever has a new one has been found again.
    email ? db.select({ at: max(emailReplies.receivedAt) }).from(emailReplies)
      .where(and(eq(emailReplies.workspaceId, workspaceId), eq(emailReplies.fromEmail, email), eq(emailReplies.saysLeft, true))) : [],
    addresses.length ? sentFromMailboxes(db, workspaceId, addresses, new Date(now - SENT_LOOKBACK_DAYS * DAY))
      .then(async (mails) => [...mails.filter((m) => m.to === email), ...await thatArrived(db, workspaceId, mails.filter((m) => m.to !== email))]) : [],
    screenForSequence(db, workspaceId, [me]), suppressedAmong(db, workspaceId, [me]),
  ]);

  const best = new Map<string, OutreachPlace>();
  const add = (place: OutreachPlace) => {
    const key = `${place.kind}:${place.id}`, had = best.get(key);
    if (!had || rank(place.state) < rank(had.state)) best.set(key, place);
  };
  for (const r of inCampaigns) add({
    kind: "campaign", id: r.id, name: r.name, state: r.state as PlaceState, parked: parkedBy(r.campaign),
    why: r.state === "skipped" ? whyLeftOut(r.kind, r.reason) : null, at: r.state === "skipped" ? r.at : null,
  });
  for (const r of inSequences) add({
    kind: "sequence", id: r.id, name: r.name, state: r.state as PlaceState, parked: parkedBy(r.sequence),
    why: r.state === "exited" ? exitReasonLabel(r.exit) : null, at: r.at,
  });

  const times = [sent[0]?.at, sentBefore[0]?.at, ...byHand.map((m) => m.at)].filter(Boolean).map((d) => new Date(d as Date).getTime());
  const verdict = verdicts.get(me) ?? "ready";
  return {
    places: [...best.values()].sort((a, b) => rank(a.state) - rank(b.state) || b.id - a.id),
    sent: Number(sent[0]?.n ?? 0) + Number(sentBefore[0]?.n ?? 0),
    lastSentAt: times.length ? new Date(Math.max(...times)) : null,
    answeredAt: answered[0]?.at ? new Date(answered[0].at) : null,
    leftAt: left[0]?.at ? new Date(left[0].at) : null,
    addresses,
    // Somebody who asked to stop is that first, checked address or not. Being
    // in a campaign is no reason to leave them alone: the list above says it.
    stop: optedOut.has(me) ? "suppressed" : verdict === "ready" || verdict === "in_sequence" || verdict === "in_campaign" ? null : verdict,
  };
}
