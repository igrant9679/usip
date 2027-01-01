/**
 * Who would hear from a campaign if it ran now (2027-01-01). READ ONLY.
 *
 * The campaign list said what each campaign had done: found, enriched,
 * contacted. Whoever had to choose which of fourteen paused ones to start
 * again could not see what starting it would do without opening every one.
 *
 * Counted the way the engine picks people (areEngine: the enrolment page and
 * the due page), so that what is promised here is who it writes to:
 *
 *   next       in a sequence, with a step on the calendar that may go
 *   first      approved, written for, and not started: their first message
 *   toApprove  waiting for somebody's approval
 *   held       approved or in a sequence, and the address isn't confirmed
 *
 * Somebody whose message still has a gap in it is in line as well; the
 * Activate box names them apart (stepGaps). Whoever opted out since is
 * stopped when their message is due, and not looked up here.
 */
import { and, eq, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { areExecutionQueue, prospectIntelligence, prospectQueue } from "../../../drizzle/schema";
import { campaignChannelOn } from "@shared/areSequenceSteps";
import type { InLine } from "@shared/campaignInLine";
import type { getDb } from "../../db";
import { addressHoldRows, addressReady, addressSendable } from "./emailGate";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

type Running = { id: number; channelsEnabled: unknown };

/** Everybody in a sequence with a step that may go, by campaign: whoever carries on when it runs. */
export async function carryingOn(db: Db, workspaceId: number, campaigns: Running[]): Promise<Map<number, Set<number>>> {
  const out = new Map<number, Set<number>>(campaigns.map((c) => [c.id, new Set<number>()]));
  if (!campaigns.length) return out;
  const channels = new Map(campaigns.map((c) => [c.id, c.channelsEnabled]));
  const enrolled = (of: number[]) => and(eq(prospectQueue.workspaceId, workspaceId), inArray(prospectQueue.campaignId, of), eq(prospectQueue.sequenceStatus, "enrolled"));
  const ids = campaigns.map((c) => c.id), emailing = ids.filter((id) => campaignChannelOn(channels.get(id), "email"));
  const [steps, running, mailable] = await Promise.all([
    // One row a person and channel, not one a step.
    db.select({ campaignId: areExecutionQueue.campaignId, who: areExecutionQueue.prospectQueueId, channel: areExecutionQueue.channel }).from(areExecutionQueue)
      .where(and(eq(areExecutionQueue.workspaceId, workspaceId), inArray(areExecutionQueue.campaignId, ids), eq(areExecutionQueue.status, "scheduled")))
      .groupBy(areExecutionQueue.campaignId, areExecutionQueue.prospectQueueId, areExecutionQueue.channel),
    db.select({ id: prospectQueue.id }).from(prospectQueue).where(enrolled(ids)),
    emailing.length ? db.select({ id: prospectQueue.id }).from(prospectQueue).where(and(enrolled(emailing), addressSendable(db))) : [],
  ]);
  const inSequence = new Set(running.map((r) => r.id)), canMail = new Set(mailable.map((r) => r.id));
  for (const s of steps) {
    if (!inSequence.has(s.who) || !campaignChannelOn(channels.get(s.campaignId), s.channel)) continue;
    if (s.channel === "email" && !canMail.has(s.who)) continue;
    out.get(s.campaignId)!.add(s.who);
  }
  return out;
}

export async function campaignsInLine(db: Db, workspaceId: number, campaigns: Running[]): Promise<Map<number, InLine>> {
  const out = new Map<number, InLine>(campaigns.map((c) => [c.id, { next: 0, first: 0, toApprove: 0, held: 0 }]));
  if (!campaigns.length) return out;
  const ids = campaigns.map((c) => c.id);
  const channels = new Map(campaigns.map((c) => [c.id, c.channelsEnabled]));
  const emailing = ids.filter((id) => campaignChannelOn(channels.get(id), "email"));
  const others = ids.filter((id) => !emailing.includes(id));

  const mine = (of: number[]) => and(eq(prospectQueue.workspaceId, workspaceId), inArray(prospectQueue.campaignId, of));
  const count = { campaignId: prospectQueue.campaignId, n: sql<number>`count(*)` };
  const written = eq(prospectIntelligence.prospectQueueId, prospectQueue.id);
  const readyToStart = (of: number[], gate?: ReturnType<typeof addressReady>) => !of.length ? [] : db.select(count).from(prospectQueue)
    .innerJoin(prospectIntelligence, written)
    .where(and(
      mine(of), eq(prospectQueue.sequenceStatus, "approved"),
      isNotNull(prospectIntelligence.generatedSequence),
      sql`(JSON_TYPE(${prospectIntelligence.generatedSequence}) = 'ARRAY' AND JSON_LENGTH(${prospectIntelligence.generatedSequence}) > 0)`,
      isNull(prospectIntelligence.copyHoldReason),
      gate,
    )).groupBy(prospectQueue.campaignId);

  const [next, first, firstOthers, pending, held] = await Promise.all([
    carryingOn(db, workspaceId, campaigns),
    readyToStart(emailing, addressReady(db)),
    readyToStart(others),
    db.select(count).from(prospectQueue)
      .where(and(mine(ids), eq(prospectQueue.sequenceStatus, "pending"), eq(prospectQueue.enrichmentStatus, "complete"))).groupBy(prospectQueue.campaignId),
    emailing.length ? db.select(count).from(prospectQueue).leftJoin(prospectIntelligence, written)
      .where(and(mine(emailing), addressHoldRows(db))).groupBy(prospectQueue.campaignId) : [],
  ]);

  for (const [id, who] of next) out.get(id)!.next = who.size;
  const put = (rows: Array<{ campaignId: number; n: number }>, key: keyof InLine) => { for (const r of rows) out.get(r.campaignId)![key] = Number(r.n); };
  put(first, "first"); put(firstOthers, "first"); put(pending, "toApprove"); put(held, "held");
  return out;
}
