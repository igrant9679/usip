/**
 * The campaign header's funnel counters, recounted from the rows — ONE helper
 * (audit 2026-10-20, A50).
 *
 * There were two meanings of "Approved". The engine's counter phase counted
 * everyone approved or further along (approved, enrolled, completed,
 * replied), while "Approve all" and approveBatch wrote the count of rows
 * whose status was exactly `approved` — so the number on the header dropped
 * the moment someone pressed Approve all on a campaign with people already
 * sending. And the engine only recounts ACTIVE campaigns, so a paused
 * campaign's header froze at whatever it said when it was paused, however
 * many people were approved or rejected afterwards. Opening one recounts it,
 * and since 2027-01-02 so does recountRestingCampaigns: the lists showed six
 * replies on paused campaigns whose own pages would have said one.
 *
 * Every stage counts the people who reached it, so the header reads as a
 * funnel. A paused prospect was enrolled, so it counts as approved and
 * enrolled — pausing someone no longer takes them off both counters.
 * Contacted is the engine's own expression (performanceMetrics reads the
 * same): distinct prospects with a sent step. meetingsBooked and
 * opportunitiesCreated are the Signal Feedback Agent's and are not touched.
 *
 * Replied is who wrote back themselves (2026-12-24). It was the people whose
 * status is "replied" now, so someone who answered and was later canceled
 * dropped off it, and an out-of-office stayed on it.
 */
import { and, eq, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { areCampaigns, areExecutionQueue, emailReplies, prospectQueue, workspaces } from "../../../drizzle/schema";
import { getDb } from "../../db";
import { autoReplyOnlyPeople, genuineReplyScope, notAnAutoReply } from "../replyScope";

type Db = any;

const APPROVED_OR_LATER = ["approved", "enrolled", "paused", "completed", "replied"];
const ENROLLED_OR_LATER = ["enrolled", "paused", "completed", "replied"];

export interface CampaignCounters {
  prospectsDiscovered: number;
  prospectsEnriched: number;
  prospectsApproved: number;
  prospectsEnrolled: number;
  prospectsContacted: number;
  prospectsReplied: number;
}

/** People in this campaign who wrote back themselves, by email or (status only) on LinkedIn. */
async function peopleWhoReplied(db: Db, workspaceId: number, campaignId: number): Promise<number> {
  const here = and(eq(prospectQueue.campaignId, campaignId), eq(prospectQueue.workspaceId, workspaceId));
  const [marked, wrote, autoOnly] = await Promise.all([
    db.select({ id: prospectQueue.id }).from(prospectQueue).where(and(here, eq(prospectQueue.sequenceStatus, "replied"))),
    db.select({ id: prospectQueue.id }).from(emailReplies)
      .innerJoin(prospectQueue, eq(prospectQueue.id, emailReplies.prospectQueueId))
      .where(and(here, eq(emailReplies.workspaceId, workspaceId), eq(emailReplies.campaignId, campaignId), isNotNull(emailReplies.prospectQueueId), genuineReplyScope(), notAnAutoReply())),
    autoReplyOnlyPeople(db, workspaceId, campaignId),
  ]);
  const people = new Set<number>([...marked, ...wrote].map((r: { id: number }) => Number(r.id)));
  for (const id of autoOnly) people.delete(id);
  return people.size;
}

/** Count the campaign's funnel from its rows and store it on the campaign. */
export async function recountCampaignCounters(db: Db, workspaceId: number, campaignId: number): Promise<CampaignCounters> {
  const cells: Array<{ seq: string; enr: string; n: number }> = await db
    .select({ seq: prospectQueue.sequenceStatus, enr: prospectQueue.enrichmentStatus, n: sql<number>`count(*)` })
    .from(prospectQueue)
    .where(and(eq(prospectQueue.campaignId, campaignId), eq(prospectQueue.workspaceId, workspaceId)))
    .groupBy(prospectQueue.sequenceStatus, prospectQueue.enrichmentStatus);
  const [contacted] = await db
    .select({ n: sql<number>`count(distinct ${areExecutionQueue.prospectQueueId})` })
    .from(areExecutionQueue)
    .where(and(
      // Campaign ids are globally unique, so the workspace is defence in
      // depth — but every count here carries the tenant.
      eq(areExecutionQueue.workspaceId, workspaceId),
      eq(areExecutionQueue.campaignId, campaignId),
      eq(areExecutionQueue.status, "sent"),
    ));
  const sum = (pick: (c: { seq: string; enr: string }) => boolean) =>
    cells.reduce((s, c) => s + (pick(c) ? Number(c.n) : 0), 0);
  const counters: CampaignCounters = {
    prospectsDiscovered: sum(() => true),
    prospectsEnriched: sum((c) => c.enr === "complete"),
    prospectsApproved: sum((c) => APPROVED_OR_LATER.includes(c.seq)),
    prospectsEnrolled: sum((c) => ENROLLED_OR_LATER.includes(c.seq)),
    prospectsContacted: Number(contacted?.n ?? 0),
    prospectsReplied: await peopleWhoReplied(db, workspaceId, campaignId),
  };
  await db.update(areCampaigns).set(counters)
    .where(and(eq(areCampaigns.id, campaignId), eq(areCampaigns.workspaceId, workspaceId)));
  return counters;
}

/**
 * The campaigns this workspace still has, archived ones too. Deleting one keeps
 * its people, sent steps and signals as their history, so a count over the
 * whole workspace asks for these: the hub showed replies and meetings of
 * campaigns deleted months before (owner, 2027-01-02).
 */
export async function campaignIdsOf(db: Db, workspaceId: number): Promise<number[]> {
  const rows: Array<{ id: number }> = await db.select({ id: areCampaigns.id }).from(areCampaigns).where(eq(areCampaigns.workspaceId, workspaceId));
  return rows.map((r) => Number(r.id));
}

/**
 * Recount every campaign the engine isn't running, so a list shows what the
 * campaign's own page would: a reply that is filed again, or a rule about what
 * counts as one, changes them too. One that fails leaves the rest. Never throws.
 */
export async function recountRestingCampaigns(): Promise<number> {
  const db = await getDb().catch(() => null);
  if (!db) return 0;
  const resting = await db.select({ id: areCampaigns.id, workspaceId: areCampaigns.workspaceId }).from(areCampaigns)
    .innerJoin(workspaces, eq(workspaces.id, areCampaigns.workspaceId))
    .where(and(ne(areCampaigns.status, "active"), isNull(workspaces.archivedAt)))
    .catch((e) => { console.error("[campaignCounters] reading the resting campaigns failed:", e); return []; });
  let done = 0;
  for (const c of resting) {
    try {
      await recountCampaignCounters(db, c.workspaceId, c.id);
      done++;
    } catch (e) {
      console.error(`[campaignCounters] recount of campaign ${c.id} failed:`, (e as Error)?.message ?? e);
    }
  }
  return done;
}
