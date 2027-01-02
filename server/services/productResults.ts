/**
 * productResults.ts — what each of the workspace's products has brought (owner,
 * 2027-01-01): who its campaigns and sequences wrote to, who answered, and the
 * deals that are about it.
 *
 * Since each began, as the campaign's own page counts: a person once in each
 * campaign or sequence, by the same records as `getRevenueFunnel` and
 * `getSequenceStepStats`, so a product's numbers are its campaigns' added up.
 * READ ONLY.
 */
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { areCampaigns, areExecutionQueue, areSignalLog, emailDrafts, emailReplies, enrollments, sequences } from "../../drizzle/schema";
import type { getDb } from "../db";
import { BOOKED_EXIT_REASON } from "@shared/sequenceBookingStop";
import { closedIn, loadMetricDeals, openTotals } from "./dealMetrics";
import { autoReplyOnlyPeople, genuineReplyScope, notAnAutoReply } from "./replyScope";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

export type ProductResult = {
  productId: number;
  /** People. */
  written: number; answered: number; interested: number; booked: number;
  open: { count: number; value: number };
  won: { count: number; value: number };
};

/** What one campaign or sequence did, by person. */
class Tally {
  written = 0;
  answered = new Set<number>();
  interested = new Set<number>();
  booked = new Set<number>();
}

const INTERESTED = "willing_to_meet";

async function ofCampaigns(db: Db, workspaceId: number, ids: number[]): Promise<Map<number, Tally>> {
  const of = new Map(ids.map((id) => [id, new Tally()]));
  if (!ids.length) return of;
  const [written, signals, auto, keen] = await Promise.all([
    db.select({ id: areExecutionQueue.campaignId, n: sql<number>`count(distinct ${areExecutionQueue.prospectQueueId})` }).from(areExecutionQueue)
      .where(and(eq(areExecutionQueue.workspaceId, workspaceId), eq(areExecutionQueue.status, "sent"), inArray(areExecutionQueue.campaignId, ids)))
      .groupBy(areExecutionQueue.campaignId),
    db.select({ id: areSignalLog.campaignId, person: areSignalLog.prospectQueueId, type: areSignalLog.signalType }).from(areSignalLog)
      .where(and(eq(areSignalLog.workspaceId, workspaceId), inArray(areSignalLog.signalType, ["email_reply", "linkedin_reply", "sms_reply", "meeting_booked"]), inArray(areSignalLog.campaignId, ids))),
    autoReplyOnlyPeople(db, workspaceId),
    db.select({ id: emailReplies.campaignId, person: emailReplies.prospectQueueId }).from(emailReplies)
      .where(and(eq(emailReplies.workspaceId, workspaceId), inArray(emailReplies.campaignId, ids), isNotNull(emailReplies.prospectQueueId), eq(emailReplies.replyClass, INTERESTED), genuineReplyScope())),
  ]);
  for (const w of written) of.get(Number(w.id))!.written = Number(w.n);
  const away = new Set(auto);
  for (const s of signals) {
    const t = of.get(Number(s.id))!;
    if (s.type === "meeting_booked") t.booked.add(s.person);
    else if (s.type !== "email_reply" || !away.has(s.person)) t.answered.add(s.person);
  }
  for (const k of keen) {
    const t = of.get(Number(k.id))!;
    t.answered.add(k.person!);
    t.interested.add(k.person!);
  }
  return of;
}

async function ofSequences(db: Db, workspaceId: number, ids: number[]): Promise<Map<number, Tally>> {
  const of = new Map(ids.map((id) => [id, new Tally()]));
  if (!ids.length) return of;
  const sent = and(eq(emailDrafts.workspaceId, workspaceId), eq(emailDrafts.status, "sent"), inArray(emailDrafts.sequenceId, ids), isNotNull(emailDrafts.enrollmentId));
  const [written, replies, booked] = await Promise.all([
    db.select({ id: emailDrafts.sequenceId, n: sql<number>`count(distinct ${emailDrafts.enrollmentId})` }).from(emailDrafts).where(sent).groupBy(emailDrafts.sequenceId),
    db.select({ id: emailDrafts.sequenceId, person: emailDrafts.enrollmentId, cls: emailReplies.replyClass, meetingId: emailReplies.meetingId }).from(emailReplies)
      .innerJoin(emailDrafts, eq(emailReplies.draftId, emailDrafts.id)).where(and(sent, genuineReplyScope(), notAnAutoReply())),
    db.select({ id: enrollments.sequenceId, person: enrollments.id }).from(enrollments)
      .where(and(eq(enrollments.workspaceId, workspaceId), inArray(enrollments.sequenceId, ids), eq(enrollments.exitReason, BOOKED_EXIT_REASON))),
  ]);
  for (const w of written) of.get(Number(w.id))!.written = Number(w.n);
  for (const r of replies) {
    const t = of.get(Number(r.id))!;
    t.answered.add(r.person!);
    if (r.cls === INTERESTED) t.interested.add(r.person!);
    if (r.meetingId) t.booked.add(r.person!);
  }
  for (const b of booked) of.get(Number(b.id))!.booked.add(b.person);
  return of;
}

/** Every product that a campaign, a sequence or a deal names. One with none of them is not in the answer. */
export async function productResults(db: Db, workspaceId: number): Promise<ProductResult[]> {
  const [campaigns, sells, deals] = await Promise.all([
    db.select({ id: areCampaigns.id, productId: areCampaigns.productId }).from(areCampaigns)
      .where(and(eq(areCampaigns.workspaceId, workspaceId), isNotNull(areCampaigns.productId))),
    db.select({ id: sequences.id, productId: sequences.productId }).from(sequences)
      .where(and(eq(sequences.workspaceId, workspaceId), isNotNull(sequences.productId), eq(sequences.isTemplate, false))),
    loadMetricDeals(db, workspaceId),
  ]);
  const [inCampaigns, inSequences] = await Promise.all([
    ofCampaigns(db, workspaceId, campaigns.map((c) => c.id)),
    ofSequences(db, workspaceId, sells.map((s) => s.id)),
  ]);
  const about = new Set([...campaigns, ...sells, ...deals].map((x) => x.productId).filter((id): id is number => id != null));
  return Array.from(about, (productId) => {
    const tallies = [
      ...campaigns.filter((c) => c.productId === productId).map((c) => inCampaigns.get(c.id)!),
      ...sells.filter((s) => s.productId === productId).map((s) => inSequences.get(s.id)!),
    ];
    const its = deals.filter((d) => d.productId === productId);
    const open = openTotals(its);
    return {
      productId,
      written: tallies.reduce((n, t) => n + t.written, 0),
      answered: tallies.reduce((n, t) => n + t.answered.size, 0),
      interested: tallies.reduce((n, t) => n + t.interested.size, 0),
      booked: tallies.reduce((n, t) => n + t.booked.size, 0),
      open: { count: open.count, value: open.value },
      won: closedIn(its, "won"),
    };
  });
}
