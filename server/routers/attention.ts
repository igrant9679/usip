/**
 * attention — the ONE answer to "what needs me?".
 *
 * Every human-in-the-loop queue in the product, counted in SQL and returned
 * in a single call: AI drafts awaiting review, ARE prospects awaiting
 * approval (cross-campaign — nothing else in the app could answer that),
 * proposed meetings, unhandled replies, AI-drafted tasks, paused campaigns,
 * and the membership plan's prospect data once it is used up for the month.
 * Plus a 24-hour digest of what the autopilots did, so an owner who opens
 * the app sees "here is what ran, here is the one queue to clear" instead
 * of 44 nav items.
 *
 * Each queue gives `count` (all of it) and `fresh` (what came in during the
 * last ATTENTION_DAYS). `totalNeedingYou` adds the fresh ones; `older` names
 * the rest by queue (@shared/attentionQueues, 2026-12-31).
 *
 * ⚠️ emailReplies holds ALL synced inbound mail (tens of thousands of rows),
 * not just replies to our outreach. Every reply count here is scoped
 * `draftId IS NOT NULL` — the rows provably tied to something we sent.
 * Dropping that predicate turns the badge into "your entire inbox".
 */
import { and, desc, eq, gte, inArray, isNotNull, isNull, like, lt, or, sql, type Column, type SQL } from "drizzle-orm";
import { getDb } from "../db";
import {
  areCampaigns,
  campaignProposals as campaignProposalRows,
  campaignRoutingSuggestions,
  emailDrafts,
  emailLog,
  emailReplies,
  meetings,
  optimizationRecommendations,
  prospectQueue,
  tasks,
  unipileMessages,
} from "../../drizzle/schema";
import { isAdminRole, workspaceProcedure } from "../_core/workspace";
import { router } from "../_core/trpc";
import { confirmedMeetingStatuses, remindableMeetingStatuses } from "@shared/meetingStatus";
import { OVER_AFTER_MS } from "@shared/pastMeetings";
import { addressHeld, proposalStanding } from "../services/meetingStanding";
import { awayNoteWaiting, genuineReplyScope, genuineSocialReplyScope, waitsForAnswer } from "../services/replyScope";
import { countReplies, emailsSent } from "../services/activityMetrics";
import { allowanceFor } from "../services/prospectAllowance";
import { allowanceUsedUp, allowanceUsedUpReason } from "@shared/prospectAllowance";
import { ATTENTION_DAYS, splitAttention, type AttentionQueueKey, type AttentionTally } from "@shared/attentionQueues";

/** How many are waiting, and how many of those are fresh. */
const tallyOf = (fresh: SQL) => ({ n: sql<number>`count(*)`, fresh: sql<number>`sum(case when ${fresh} then 1 else 0 end)` });
const tally = (r: { n: number; fresh: number } | undefined): AttentionTally => ({ count: Number(r?.n ?? 0), fresh: Number(r?.fresh ?? 0) });

/** As the Meetings page's "Did these meetings take place?" (shared/pastMeetings): an emailed yes has made its invite "scheduled" by then. */
const goneByUnmarked = (ws: number) => and(
  eq(meetings.workspaceId, ws), inArray(meetings.status, confirmedMeetingStatuses()), lt(meetings.scheduledAt, new Date(Date.now() - OVER_AFTER_MS)),
);

/**
 * The newest three proposals whose invite may go out (2026-12-27): each has an
 * Approve button on Home, which would only refuse for one whose address is held.
 */
async function meetingsToApprove(db: NonNullable<Awaited<ReturnType<typeof getDb>>>, ws: number, cutoff: Date) {
  const open = await db.select({
    id: meetings.id, title: meetings.title, contactName: meetings.contactName, contactEmail: meetings.contactEmail,
    source: meetings.source, scheduledAt: meetings.scheduledAt, relatedType: meetings.relatedType, relatedId: meetings.relatedId,
  }).from(meetings)
    .where(and(eq(meetings.workspaceId, ws), eq(meetings.status, "proposed"), gte(meetings.createdAt, cutoff)))
    .orderBy(desc(meetings.id)).limit(25);
  const standing = await proposalStanding(db, ws, open);
  return open.filter((m) => !addressHeld(standing.get(m.id))).slice(0, 3)
    .map(({ id, title, contactName }) => ({ id, title, contactName }));
}

const EMPTY = {
  /** What came in during the last ATTENTION_DAYS and still waits for a person. */
  totalNeedingYou: 0,
  /** What has waited longer than that, by queue, the biggest first. */
  older: { days: ATTENTION_DAYS, count: 0, queues: [] as { key: AttentionQueueKey; count: number }[] },
  // The items are fresh ones only, so a card never lists more than it counts.
  aiDrafts: { count: 0, fresh: 0, items: [] as { id: number; subject: string | null; toEmail: string | null }[] },
  /** Agreed meetings whose time has gone by with nobody saying whether they took place, the latest three. */
  meetingsToClose: { count: 0, fresh: 0, items: [] as { id: number; title: string; contactName: string | null; scheduledAt: Date | null }[] },
  proposedMeetings: { count: 0, fresh: 0, items: [] as { id: number; title: string; contactName: string | null }[] },
  unhandledReplies: { count: 0, fresh: 0, items: [] as { fromEmail: string; subject: string | null; receivedAt: Date }[] },
  /** Automatic replies: nobody to answer, and one press in Inbox resumes their senders. */
  awayNotes: { count: 0, fresh: 0 },
  areApprovals: { count: 0, fresh: 0, byCampaign: [] as { campaignId: number; name: string; count: number; fresh: number }[] },
  draftTasks: { count: 0, fresh: 0 },
  /** Somebody's decision, so listed and never counted as needing you. */
  pausedCampaigns: [] as { id: number; name: string }[],
  // The four queues that never reached this aggregator before 2026-09-02
  // (audit: it covered five of nine human queues). Each is a real place a
  // person has to act; a "what needs me" number that omits them is wrong.
  sequenceDrafts: { count: 0, fresh: 0 },
  crmDrafts: { count: 0, fresh: 0 },
  socialReplies: { count: 0, fresh: 0 },
  optimizationRecs: { count: 0, fresh: 0 },
  chatFollowUps: { count: 0, fresh: 0 },
  /** Best-fit campaign suggestions awaiting accept/dismiss (phase 3). */
  routingSuggestions: { count: 0, fresh: 0, byCampaign: [] as { campaignId: number; name: string; count: number; fresh: number }[] },
  /** Proposed NEW campaigns awaiting create/dismiss (2026-09-04). */
  campaignProposals: { count: 0, fresh: 0 },
  /**
   * The membership plan's monthly prospect data, when it is used up (owner
   * 2026-11-25): shared prospect databases are skipped until it resets, so a
   * person has to know (add an own key, or wait). Null otherwise.
   */
  prospectDataUsedUp: null as null | { used: number; limit: number; planLabel: string; resetsOn: string; message: string },
  /** Every draft awaiting review, whatever made it: the three draft cards together, and the newest five. */
  awaitingDrafts: { count: 0, items: [] as { id: number; subject: string | null; toEmail: string | null }[] },
  digest24h: { emailsSent: 0, prospectsDiscovered: 0, repliesReceived: 0, meetingsBooked: 0 },
};

export const attentionRouter = router({
  summary: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return EMPTY;
    const ws = ctx.workspace.id;
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const cutoff = new Date(Date.now() - ATTENTION_DAYS * 24 * 60 * 60 * 1000);
    const waiting = (at: Column) => tallyOf(gte(at, cutoff));

    const [
      [draftAgg],
      draftItems,
      [meetAgg],
      meetItems,
      [replyAgg],
      replyItems,
      [awayAgg],
      areByCampaign,
      [taskAgg],
      paused,
      [digestSent],
      [digestDiscovered],
      [digestReplies],
      [digestMeetings],
      [seqDraftAgg],
      [socialAgg],
      [optAgg],
      [chatFollowAgg],
      routingByCampaign,
      [proposalAgg],
      [crmDraftAgg],
      [closeAgg],
      closeItems,
    ] = await Promise.all([
      // AI drafts, in the FEED's vocabulary (aiGenerated, not sequence-bound)
      // — the card used to count by status alone while its link filtered by
      // flag, so 15 pending_review AI drafts read "sequence drafts" on Home
      // and the link landed on an empty screen (owner report 2026-09-20).
      // One classification everywhere: sequence > ai_draft > crm.
      db.select(waiting(emailDrafts.createdAt)).from(emailDrafts)
        .where(and(
          eq(emailDrafts.workspaceId, ws),
          inArray(emailDrafts.status, ["pending_review", "ai_pending_review"]),
          eq(emailDrafts.aiGenerated, true),
          isNull(emailDrafts.sequenceId),
        )),
      db.select({ id: emailDrafts.id, subject: emailDrafts.subject, toEmail: emailDrafts.toEmail })
        .from(emailDrafts)
        .where(and(
          eq(emailDrafts.workspaceId, ws),
          inArray(emailDrafts.status, ["pending_review", "ai_pending_review"]),
          eq(emailDrafts.aiGenerated, true),
          isNull(emailDrafts.sequenceId),
          gte(emailDrafts.createdAt, cutoff),
        ))
        .orderBy(desc(emailDrafts.id)).limit(5),
      db.select(waiting(meetings.createdAt)).from(meetings)
        .where(and(eq(meetings.workspaceId, ws), eq(meetings.status, "proposed"))),
      meetingsToApprove(db, ws, cutoff),
      db.select(waiting(emailReplies.receivedAt)).from(emailReplies)
        .where(and(eq(emailReplies.workspaceId, ws), genuineReplyScope(), waitsForAnswer())),
      db.select({ fromEmail: emailReplies.fromEmail, subject: emailReplies.subject, receivedAt: emailReplies.receivedAt })
        .from(emailReplies)
        .where(and(eq(emailReplies.workspaceId, ws), genuineReplyScope(), waitsForAnswer(), gte(emailReplies.receivedAt, cutoff)))
        .orderBy(desc(emailReplies.receivedAt)).limit(5),
      db.select(waiting(emailReplies.receivedAt)).from(emailReplies)
        .where(and(eq(emailReplies.workspaceId, ws), genuineReplyScope(), awayNoteWaiting())),
      // Only campaigns the Approvals page lists: one deleted or archived has
      // nobody to approve, and people left behind in it were counted (2026-12-24).
      // They wait from when their research was done, not from when they were found.
      db.select({
        campaignId: prospectQueue.campaignId,
        ...tallyOf(or(gte(prospectQueue.enrichedAt, cutoff), and(isNull(prospectQueue.enrichedAt), gte(prospectQueue.createdAt, cutoff)))!),
      })
        .from(prospectQueue)
        .innerJoin(areCampaigns, and(eq(areCampaigns.id, prospectQueue.campaignId), eq(areCampaigns.workspaceId, prospectQueue.workspaceId)))
        .where(and(
          eq(prospectQueue.workspaceId, ws),
          eq(prospectQueue.sequenceStatus, "pending"),
          eq(prospectQueue.enrichmentStatus, "complete"),
          isNull(areCampaigns.archivedAt),
        ))
        .groupBy(prospectQueue.campaignId),
      db.select(waiting(tasks.createdAt)).from(tasks)
        .where(and(eq(tasks.workspaceId, ws), eq(tasks.status, "draft"))),
      db.select({ id: areCampaigns.id, name: areCampaigns.name }).from(areCampaigns)
        .where(and(eq(areCampaigns.workspaceId, ws), eq(areCampaigns.status, "paused"))),
      /**
       * The 24h "emails sent" reads the SITEWIDE send log (email_log, 0163)
       * — the one table every send path writes: campaign dispatch, sequence
       * sends, mailbox composes. It used to count emailDrafts, which only
       * the inbox AI-draft flow creates, so the Home tile said "0 sent" on
       * days the campaigns delivered dozens (owner screenshot 2026-08-26).
       * repliesReceived uses the shared genuine-reply scope (replyScope.ts):
       * draft-matched or campaign-matched (0174) — never all inbound, which
       * would count the owner's private mail as "replies" (the 75k-row trap).
       */
      // Emails sent and replies, the last 24 hours: the metrics module's
      // definitions (audit 2026-10-20, F44), as every other screen counts them.
      emailsSent(db, ws, { window: { start: since } }).then((r) => [{ n: r.sent }]),
      db.select({ n: sql<number>`count(*)` }).from(prospectQueue)
        .where(and(eq(prospectQueue.workspaceId, ws), gte(prospectQueue.createdAt, since))),
      countReplies(db, ws, { start: since }).then((n) => [{ n }]),
      // "Booked" = the attendee has a time (invited/scheduled/rescheduled) —
      // the shared vocabulary's remindable set, NOT a hand-typed list.
      db.select({ n: sql<number>`count(*)` }).from(meetings)
        .where(and(
          eq(meetings.workspaceId, ws),
          inArray(meetings.status, remindableMeetingStatuses()),
          gte(meetings.createdAt, since),
        )),
      // Sequence drafts awaiting a human — feed vocabulary: a draft is a
      // "sequence draft" iff it belongs to a sequence, whatever its status
      // string says (the status-based split mislabelled AI drafts).
      db.select(waiting(emailDrafts.createdAt)).from(emailDrafts)
        .where(and(
          eq(emailDrafts.workspaceId, ws),
          inArray(emailDrafts.status, ["pending_review", "ai_pending_review"]),
          isNotNull(emailDrafts.sequenceId),
        )),
      // Unhandled LinkedIn / WhatsApp replies TO OUR OUTREACH (Conversations →
      // Social). The scope is the point: unscoped, every stranger's cold DM
      // landed on Home as something needing the rep, and totalNeedingYou grew
      // with the spam (2026-09-20, services/replyScope.ts).
      db.select(waiting(unipileMessages.createdAt)).from(unipileMessages)
        .where(and(eq(unipileMessages.workspaceId, ws), eq(unipileMessages.direction, "inbound"), genuineSocialReplyScope(), isNull(unipileMessages.handledAt))),
      // Continuous-optimisation recommendations waiting for accept/dismiss.
      db.select(waiting(optimizationRecommendations.createdAt)).from(optimizationRecommendations)
        .where(and(eq(optimizationRecommendations.workspaceId, ws), eq(optimizationRecommendations.status, "pending" as never))),
      // Chat follow-up review tasks: chatFollowUp inserts them OPEN (not
      // draft), titled "Follow up: … left chat without booking" with the
      // suggested email in the description — the only marker they carry.
      db.select(waiting(tasks.createdAt)).from(tasks)
        .where(and(
          eq(tasks.workspaceId, ws),
          eq(tasks.status, "open"),
          eq(tasks.type, "follow_up"),
          like(tasks.title, "Follow up:%"),
          like(tasks.description, "Suggested email%"),
        )),
      // Best-fit campaign suggestions (phase 3) — pending, grouped by campaign.
      db.select({ campaignId: campaignRoutingSuggestions.campaignId, name: areCampaigns.name, ...waiting(campaignRoutingSuggestions.createdAt) })
        .from(campaignRoutingSuggestions)
        .innerJoin(areCampaigns, and(eq(areCampaigns.id, campaignRoutingSuggestions.campaignId), eq(areCampaigns.workspaceId, campaignRoutingSuggestions.workspaceId)))
        .where(and(eq(campaignRoutingSuggestions.workspaceId, ws), eq(campaignRoutingSuggestions.status, "pending")))
        .groupBy(campaignRoutingSuggestions.campaignId, areCampaigns.name),
      // Proposed NEW campaigns (2026-09-04) — a queue a person has to act on.
      db.select(waiting(campaignProposalRows.createdAt)).from(campaignProposalRows)
        .where(and(eq(campaignProposalRows.workspaceId, ws), eq(campaignProposalRows.status, "pending"))),
      // Manual CRM drafts awaiting review — the third feed source. Without its
      // own card these rows were invisible on Home while still counted in the
      // Emails page's "Needs review" total.
      db.select(waiting(emailDrafts.createdAt)).from(emailDrafts)
        .where(and(
          eq(emailDrafts.workspaceId, ws),
          inArray(emailDrafts.status, ["pending_review", "ai_pending_review"]),
          eq(emailDrafts.aiGenerated, false),
          isNull(emailDrafts.sequenceId),
        )),
      // Until somebody says how it went it counts as booked and never as held,
      // and only the Meetings page's Past view asked (2027-01-01).
      db.select(waiting(meetings.scheduledAt)).from(meetings).where(goneByUnmarked(ws)),
      db.select({ id: meetings.id, title: meetings.title, contactName: meetings.contactName, scheduledAt: meetings.scheduledAt })
        .from(meetings).where(and(goneByUnmarked(ws), gte(meetings.scheduledAt, cutoff))).orderBy(desc(meetings.scheduledAt)).limit(3),
    ]);

    // Campaign names for the ARE breakdown — one IN query, not a join in the
    // aggregate (the group-by result is tiny).
    const campaignIds = areByCampaign.map((r) => r.campaignId);
    const names = campaignIds.length
      ? await db.select({ id: areCampaigns.id, name: areCampaigns.name }).from(areCampaigns)
          .where(and(eq(areCampaigns.workspaceId, ws), inArray(areCampaigns.id, campaignIds)))
      : [];
    const nameOf = new Map(names.map((c) => [c.id, c.name]));

    // The Dashboard's "Drafts awaiting review" reads this, so the two home pages
    // give one number (audit 2026-10-20, G56). It read every pending draft, body
    // and all, to count them (G58), and left ai_pending_review out.
    const awaitingItems = await db.select({ id: emailDrafts.id, subject: emailDrafts.subject, toEmail: emailDrafts.toEmail })
      .from(emailDrafts)
      .where(and(eq(emailDrafts.workspaceId, ws), inArray(emailDrafts.status, ["pending_review", "ai_pending_review"])))
      .orderBy(desc(emailDrafts.id)).limit(5);

    const inAll = <T extends AttentionTally>(byCampaign: T[]) => ({
      count: byCampaign.reduce((s, c) => s + c.count, 0),
      fresh: byCampaign.reduce((s, c) => s + c.fresh, 0),
      byCampaign,
    });
    const aiDrafts = { ...tally(draftAgg), items: draftItems };
    const proposedMeetings = { ...tally(meetAgg), items: meetItems };
    const meetingsToClose = { ...tally(closeAgg), items: closeItems };
    const unhandledReplies = { ...tally(replyAgg), items: replyItems };
    const awayNotes = tally(awayAgg);
    const areApprovals = inAll(areByCampaign.map((r) => ({
      campaignId: r.campaignId, name: nameOf.get(r.campaignId) ?? `Campaign ${r.campaignId}`, ...tally(r),
    })));
    const draftTasks = tally(taskAgg);
    const sequenceDrafts = tally(seqDraftAgg);
    const crmDrafts = tally(crmDraftAgg);
    const socialReplies = tally(socialAgg);
    // Only an admin may accept or dismiss one (routers/optimization): until
    // 2027-01-01 every rep's Home asked them to, and the page refused them.
    const optimizationRecs = isAdminRole(ctx.member.role) ? tally(optAgg) : EMPTY.optimizationRecs;
    const chatFollowUps = tally(chatFollowAgg);
    const routingSuggestions = inAll(routingByCampaign.map((r) => ({ campaignId: r.campaignId, name: r.name, ...tally(r) })));
    const campaignProposals = tally(proposalAgg);
    // The plan's monthly prospect data, at 100% (services/prospectAllowance).
    // An unreadable allowance is logged and leaves this card off rather than
    // failing the whole panel; the runs themselves say why they skipped.
    let prospectDataUsedUp: (typeof EMPTY)["prospectDataUsedUp"] = null;
    try {
      const a = await allowanceFor(ws);
      // Not once the membership is over: it would not start again next month.
      if (a.plan && !a.ended && allowanceUsedUp(a)) {
        prospectDataUsedUp = { used: a.used, limit: a.limit, planLabel: a.planLabel, resetsOn: a.resetsOn, message: allowanceUsedUpReason(a) };
      }
    } catch (e) {
      console.error(`[attention] prospect-data allowance of workspace ${ws} unreadable:`, (e as Error)?.message);
    }

    const split = splitAttention({
      aiDrafts, meetingsToClose, proposedMeetings, unhandledReplies, awayNotes, areApprovals, draftTasks, sequenceDrafts, crmDrafts,
      socialReplies, optimizationRecs, chatFollowUps, routingSuggestions, campaignProposals,
    });

    return {
      totalNeedingYou: split.fresh + (prospectDataUsedUp ? 1 : 0),
      older: { days: ATTENTION_DAYS, ...split.older },
      aiDrafts,
      meetingsToClose,
      proposedMeetings,
      unhandledReplies,
      awayNotes,
      areApprovals,
      draftTasks,
      pausedCampaigns: paused,
      sequenceDrafts,
      crmDrafts,
      socialReplies,
      optimizationRecs,
      chatFollowUps,
      routingSuggestions,
      campaignProposals,
      prospectDataUsedUp,
      awaitingDrafts: { count: aiDrafts.count + crmDrafts.count + sequenceDrafts.count, items: awaitingItems },
      digest24h: {
        emailsSent: Number(digestSent?.n ?? 0),
        prospectsDiscovered: Number(digestDiscovered?.n ?? 0),
        repliesReceived: Number(digestReplies?.n ?? 0),
        meetingsBooked: Number(digestMeetings?.n ?? 0),
      },
    };
  }),
});
