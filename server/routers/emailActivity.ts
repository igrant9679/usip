/**
 * Email Activity Router — every email sitewide, in one feed.
 *
 * Owner ask 2026-08-14: "all emails sitewide, especially ARE Hub emails,
 * should appear in the Emails sidebar with all of the relevant data and
 * records."
 *
 * The Emails page read `emailDrafts.list` and nothing else, so it showed CRM
 * ad-hoc sends and AI drafts — a minority of the mail this product sends. ARE
 * campaign steps lived in `are_execution_queue`, Inbox composes and replies
 * were recorded nowhere at all, and inbound mail sat in `email_replies`
 * reachable only from the Inbox.
 *
 * This router merges four sources, each of which keeps ownership of what it
 * knows best:
 *
 *   email_log            everything transmitted (migration 0163), joined back
 *                        to the draft or execution row for LIVE engagement
 *   email_drafts         written but not yet sent — the review queue
 *   are_execution_queue  campaign steps still scheduled, or failed before ever
 *                        reaching a mailbox (a pool with no eligible account
 *                        never reaches the adapter, so no log row exists)
 *   email_replies        inbound
 *
 * ⚠️ Ordering rule, which this file exists to get right: EVERY source filters
 * and orders in SQL and takes `offset + limit` rows. Only then are they merged
 * (@shared/emailActivity mergeFeed). Filtering an already-limited page is the
 * defect that emptied the ARE Active tab in 320072b, and it fails silently.
 *
 * Rows that would appear twice are excluded at the source, never deduped
 * afterwards: a draft or execution row that already HAS a log row is the log
 * row's business, because the log row is the one carrying the delivery outcome.
 */
import { TRPCError } from "@trpc/server";
import { and, asc, desc, eq, inArray, isNotNull, isNull, like, ne, notExists, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  aiPipelineJobs,
  areCampaigns,
  areExecutionQueue,
  emailDrafts,
  emailLog,
  emailReplies,
  enrollments,
  prospectQueue,
  prospects,
  sendingAccounts,
  sequences,
  users,
} from "../../drizzle/schema";

/** Waiting drafts statuses: written, not sent, not refused. */
const WAITING = ["pending_review", "ai_pending_review", "approved"] as const;
/**
 * A waiting draft that will not go while things stay as they are (audit
 * 2026-10-20, F23): its enrolment was paused (a reply, or by hand) or ended,
 * or its sequence is not running. Needs enrollments and sequences joined.
 */
const heldDraft = () => or(inArray(enrollments.status, ["paused", "exited"]), inArray(sequences.status, ["draft", "paused", "archived"]));
/** The start of every reason auto-send holds a draft for its sender (O13). */
const AUTO_SEND_HELD = "Not sent automatically:%";
import { alias } from "drizzle-orm/mysql-core";
import { getDb } from "../db";
import { readerColumns, readerOf, stepAsListed, subjectAsListed } from "../services/are/stepText";
import { isOutboundPaused } from "../services/outboundPause";
import { genuineReplyScope } from "../services/replyScope";
import { replyText, textsOf } from "../services/emailText";
import { createSlots } from "../_core/slots";
import { workspaceProcedure } from "../_core/workspace";
import { countReplies, emailEngagement, emailsSent } from "../services/activityMetrics";
import {
  addressesSearched, failureReasonFor, feedSourceApplies, mergeFeed,
  type EmailFeedKind, type EmailFeedRow,
} from "@shared/emailActivity";

const listInput = z.object({
  direction: z.enum(["all", "outbound", "inbound"]).default("all"),
  /** An `email_log.source` value, or "all". */
  source: z.string().default("all"),
  /** sent | failed | awaiting | scheduled | engaged | bounced | all */
  status: z.string().default("all"),
  search: z.string().default(""),
  campaignId: z.number().optional(),
  contactId: z.number().optional(),
  /** One sequence's sent mail and drafts (U15): the banner on a sequence links here. */
  sequenceId: z.number().int().optional(),
  limit: z.number().int().min(1).max(200).default(50),
  offset: z.number().int().min(0).default(0),
});

type ListInput = z.infer<typeof listInput>;

/**
 * Feed reads at once, across everybody. Each one is four searches over the
 * mail tables, run one after another. On 2026-12-27 eight arrived together and
 * for some seconds every database read failed, sign-in checks included; the
 * same reads one at a time took half a second each. The rest now wait their
 * turn instead.
 */
export const FEED_READS_AT_ONCE = 2;
export const feedReads = createSlots(FEED_READS_AT_ONCE, 20_000);

/**
 * The sending account reached through the EXECUTION row rather than the log
 * row. Aliased because both joins hit `sending_accounts` in the same query.
 */
const execAccount = alias(sendingAccounts, "exec_account");

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Which sources are worth querying at all. The rule itself lives in
 * @shared/emailActivity, where it is unit-tested — a filter that quietly
 * queries a source it should not is invisible in the result.
 */
function wants(input: ListInput, kind: EmailFeedKind): boolean {
  return feedSourceApplies(input, kind);
}

export const emailActivityRouter = {
  /**
   * The unified feed. One page, newest first, across all four sources.
   */
  list: workspaceProcedure.input(listInput).use(({ next }) => feedReads.run(() => next())).query(async ({ ctx, input }): Promise<{
    rows: EmailFeedRow[];
    hasMore: boolean;
  }> => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const wsId = ctx.workspace.id;
    const take = input.offset + input.limit;
    // One extra row, purely to answer "is there another page" without a count.
    const takePlus = take + 1;
    const term = input.search.trim();
    const like = `%${term}%`;
    const several = addressesSearched(term);

    /* ── 1. email_log — everything that was actually transmitted ─────────── */
    const logRows: EmailFeedRow[] = !wants(input, "log") ? [] : await (async () => {
      const conds = [eq(emailLog.workspaceId, wsId)];
      if (input.source !== "all") conds.push(eq(emailLog.source, input.source));
      if (input.campaignId) conds.push(eq(emailLog.campaignId, input.campaignId));
      if (input.contactId) conds.push(eq(emailLog.contactId, input.contactId));
      if (input.sequenceId) conds.push(eq(emailLog.sequenceId, input.sequenceId));
      if (input.status === "sent") conds.push(eq(emailLog.status, "sent"));
      if (input.status === "failed") conds.push(eq(emailLog.status, "failed"));
      if (term) {
        conds.push(several ? inArray(emailLog.toEmail, several) : sql`(${emailLog.subject} LIKE ${like} OR ${emailLog.toEmail} LIKE ${like}
          OR ${emailLog.sourceLabel} LIKE ${like} OR ${emailLog.bodyPreview} LIKE ${like})`);
      }
      // Engagement filters read the OWNING row, not a copy on the log.
      if (input.status === "engaged") {
        conds.push(sql`(COALESCE(${emailDrafts.openCount}, 0) > 0
          OR COALESCE(${emailDrafts.clickCount}, 0) > 0
          OR ${areExecutionQueue.openedAt} IS NOT NULL)`);
      }
      if (input.status === "bounced") conds.push(sql`(${emailDrafts.bouncedAt} IS NOT NULL OR ${emailLog.bouncedAt} IS NOT NULL)`);

      const rows = await db
        .select({
          id: emailLog.id,
          source: emailLog.source,
          sourceLabel: emailLog.sourceLabel,
          subject: emailLog.subject,
          preview: emailLog.bodyPreview,
          fromEmail: emailLog.fromEmail,
          fromName: emailLog.fromName,
          toEmail: emailLog.toEmail,
          status: emailLog.status,
          failureReason: emailLog.failureReason,
          at: emailLog.sentAt,
          draftId: emailLog.draftId,
          executionQueueId: emailLog.executionQueueId,
          campaignId: emailLog.campaignId,
          prospectQueueId: emailLog.prospectQueueId,
          contactId: emailLog.contactId,
          leadId: emailLog.leadId,
          sequenceId: emailLog.sequenceId,
          sendingAccountId: emailLog.sendingAccountId,
          userId: emailLog.userId,
          // Live engagement from whichever row owns it.
          draftOpens: emailDrafts.openCount,
          draftClicks: emailDrafts.clickCount,
          draftBouncedAt: emailDrafts.bouncedAt,
          draftBounceType: emailDrafts.bounceType,
          // A campaign email has no draft: its bounce is on its own log row.
          logBouncedAt: emailLog.bouncedAt,
          logBounceType: emailLog.bounceType,
          draftRepliedAt: emailDrafts.firstReplyAt,
          execOpens: areExecutionQueue.openCount,
          execOpenedAt: areExecutionQueue.openedAt,
          stepIndex: areExecutionQueue.stepIndex,
          // A sequence send logs no label of its own; its sequence's name is
          // the one people know it by (audit 2026-10-20, U29).
          sequenceName: sequences.name,
        })
        .from(emailLog)
        .leftJoin(emailDrafts, and(eq(emailDrafts.id, emailLog.draftId), eq(emailDrafts.workspaceId, emailLog.workspaceId)))
        .leftJoin(areExecutionQueue, and(eq(areExecutionQueue.id, emailLog.executionQueueId), eq(areExecutionQueue.workspaceId, emailLog.workspaceId)))
        .leftJoin(sequences, and(eq(sequences.id, emailLog.sequenceId), eq(sequences.workspaceId, emailLog.workspaceId)))
        .where(and(...conds))
        .orderBy(desc(emailLog.sentAt), desc(emailLog.id))
        .limit(takePlus);

      return rows.map((r): EmailFeedRow => ({
        key: `log:${r.id}`,
        kind: "log",
        id: r.id,
        direction: "outbound",
        source: r.source,
        sourceLabel: r.sourceLabel ?? r.sequenceName ?? null,
        subject: r.subject,
        preview: r.preview,
        fromEmail: r.fromEmail,
        fromName: r.fromName,
        toEmail: r.toEmail,
        status: r.draftBouncedAt ?? r.logBouncedAt ? "bounced" : r.status,
        failureReason: failureReasonFor(r.draftBouncedAt ?? r.logBouncedAt ? "bounced" : r.status, r.failureReason),
        at: r.at,
        openCount: num(r.draftOpens) || num(r.execOpens),
        clickCount: num(r.draftClicks),
        openedAt: r.execOpenedAt ?? null,
        bouncedAt: r.draftBouncedAt ?? r.logBouncedAt ?? null,
        bounceType: r.draftBounceType ?? r.logBounceType ?? null,
        repliedAt: r.draftRepliedAt ?? null,
        draftId: r.draftId,
        executionQueueId: r.executionQueueId,
        campaignId: r.campaignId,
        prospectQueueId: r.prospectQueueId,
        contactId: r.contactId,
        leadId: r.leadId,
        sequenceId: r.sequenceId,
        sendingAccountId: r.sendingAccountId,
        userId: r.userId,
        stepIndex: r.stepIndex ?? null,
      }));
    })();

    /* ── 2. email_drafts not yet sent — the review queue ─────────────────── */
    const draftRows: EmailFeedRow[] = !wants(input, "draft") ? [] : await (async () => {
      const conds = [
        eq(emailDrafts.workspaceId, wsId),
        ne(emailDrafts.status, "sent"),
        // A draft whose send already produced a log row is that row's story —
        // including a FAILED send, where the log carries the reason and the
        // draft carries nothing.
        sql`NOT EXISTS (SELECT 1 FROM \`email_log\` l WHERE l.\`draftId\` = ${emailDrafts.id})`,
      ];
      if (input.contactId) conds.push(eq(emailDrafts.toContactId, input.contactId));
      if (input.sequenceId) conds.push(eq(emailDrafts.sequenceId, input.sequenceId));
      if (input.source === "sequence") conds.push(sql`${emailDrafts.sequenceId} IS NOT NULL`);
      // Exact inverse of the row classification below (sequence wins over
      // ai_draft): the filter used to admit AI-written sequence drafts the
      // classifier then labelled "sequence" — a filter↔label mismatch.
      if (input.source === "ai_draft") {
        conds.push(sql`(${emailDrafts.aiGenerated} = true AND ${emailDrafts.sequenceId} IS NULL)`);
      }
      if (input.source === "crm") {
        conds.push(sql`(${emailDrafts.sequenceId} IS NULL AND ${emailDrafts.aiGenerated} = false)`);
      }
      if (input.status === "awaiting") {
        conds.push(inArray(emailDrafts.status, ["pending_review", "ai_pending_review", "approved"]));
      }
      if (input.status === "failed") conds.push(eq(emailDrafts.status, "failed"));
      // The stuck-drafts card's filters (F23).
      if (input.status === "approved") conds.push(eq(emailDrafts.status, "approved"));
      if (input.status === "held") {
        conds.push(inArray(emailDrafts.status, [...WAITING]));
        conds.push(heldDraft()!);
      }
      if (term) {
        conds.push(several ? inArray(emailDrafts.toEmail, several) : sql`(${emailDrafts.subject} LIKE ${like} OR ${emailDrafts.toEmail} LIKE ${like}
          OR ${emailDrafts.body} LIKE ${like})`);
      }
      const rows = await db
        .select({
          id: emailDrafts.id,
          subject: emailDrafts.subject,
          body: emailDrafts.body,
          toEmail: emailDrafts.toEmail,
          status: emailDrafts.status,
          createdAt: emailDrafts.createdAt,
          sequenceId: emailDrafts.sequenceId,
          aiGenerated: emailDrafts.aiGenerated,
          contactId: emailDrafts.toContactId,
          leadId: emailDrafts.toLeadId,
          sendingAccountId: emailDrafts.sendingAccountId,
          userId: emailDrafts.createdByUserId,
          openCount: emailDrafts.openCount,
          clickCount: emailDrafts.clickCount,
          bouncedAt: emailDrafts.bouncedAt,
          bounceType: emailDrafts.bounceType,
          repliedAt: emailDrafts.firstReplyAt,
          stepIndex: emailDrafts.stepIndex,
          sequenceName: sequences.name,
        })
        .from(emailDrafts)
        .leftJoin(sequences, and(eq(sequences.id, emailDrafts.sequenceId), eq(sequences.workspaceId, emailDrafts.workspaceId)))
        .leftJoin(enrollments, and(eq(enrollments.id, emailDrafts.enrollmentId), eq(enrollments.workspaceId, emailDrafts.workspaceId)))
        .where(and(...conds))
        .orderBy(desc(emailDrafts.createdAt), desc(emailDrafts.id))
        .limit(takePlus);

      return rows.map((r): EmailFeedRow => ({
        key: `draft:${r.id}`,
        kind: "draft",
        id: r.id,
        direction: "outbound",
        source: r.sequenceId ? "sequence" : r.aiGenerated ? "ai_draft" : "crm",
        sourceLabel: r.sequenceName ?? null,
        subject: r.subject,
        preview: r.body,
        fromEmail: null,
        fromName: null,
        toEmail: r.toEmail,
        status: r.status,
        failureReason: null,
        at: r.createdAt,
        openCount: num(r.openCount),
        clickCount: num(r.clickCount),
        openedAt: null,
        bouncedAt: r.bouncedAt ?? null,
        bounceType: r.bounceType ?? null,
        repliedAt: r.repliedAt ?? null,
        draftId: r.id,
        executionQueueId: null,
        campaignId: null,
        prospectQueueId: null,
        contactId: r.contactId,
        leadId: r.leadId,
        sequenceId: r.sequenceId,
        sendingAccountId: r.sendingAccountId,
        userId: r.userId,
        stepIndex: r.stepIndex ?? null,
      }));
    })();

    /* ── 3. ARE campaign steps not yet transmitted ───────────────────────── */
    const queuedRows: EmailFeedRow[] = !wants(input, "queued") ? [] : await (async () => {
      const conds = [
        eq(areExecutionQueue.workspaceId, wsId),
        eq(areExecutionQueue.channel, "email"),
        // 'sent' rows are in email_log (backfilled + written at send time).
        // 'failed' rows are here only when the failure happened BEFORE the
        // adapter — no eligible sending account, daily cap — because those
        // never produced a log row.
        inArray(areExecutionQueue.status, ["scheduled", "paused", "failed", "skipped"]),
        sql`NOT EXISTS (SELECT 1 FROM \`email_log\` l WHERE l.\`executionQueueId\` = ${areExecutionQueue.id})`,
      ];
      if (input.campaignId) conds.push(eq(areExecutionQueue.campaignId, input.campaignId));
      if (input.status === "scheduled") {
        conds.push(inArray(areExecutionQueue.status, ["scheduled", "paused"]));
      }
      if (input.status === "failed") conds.push(eq(areExecutionQueue.status, "failed"));
      if (term) {
        conds.push(several ? inArray(prospectQueue.email, several) : sql`(${prospectQueue.email} LIKE ${like}
          OR JSON_UNQUOTE(JSON_EXTRACT(${areExecutionQueue.messageContent}, '$.subject')) LIKE ${like}
          OR ${areCampaigns.name} LIKE ${like})`);
      }
      // Which steps first, by id alone. A step's whole email is in
      // messageContent, and selecting it here carried the text of every unsent
      // step through the sort to show one page of them.
      const page = await db
        .select({ id: areExecutionQueue.id })
        .from(areExecutionQueue)
        .leftJoin(prospectQueue, and(eq(prospectQueue.id, areExecutionQueue.prospectQueueId), eq(prospectQueue.workspaceId, areExecutionQueue.workspaceId)))
        .leftJoin(areCampaigns, and(eq(areCampaigns.id, areExecutionQueue.campaignId), eq(areCampaigns.workspaceId, areExecutionQueue.workspaceId)))
        .where(and(...conds))
        .orderBy(desc(areExecutionQueue.scheduledAt), desc(areExecutionQueue.id))
        .limit(takePlus);
      if (!page.length) return [];
      const rows = await db
        .select({
          id: areExecutionQueue.id,
          campaignId: areExecutionQueue.campaignId,
          prospectQueueId: areExecutionQueue.prospectQueueId,
          stepIndex: areExecutionQueue.stepIndex,
          status: areExecutionQueue.status,
          failureReason: areExecutionQueue.failureReason,
          scheduledAt: areExecutionQueue.scheduledAt,
          executedAt: areExecutionQueue.executedAt,
          messageContent: areExecutionQueue.messageContent,
          openCount: areExecutionQueue.openCount,
          openedAt: areExecutionQueue.openedAt,
          toEmail: prospectQueue.email,
          ...readerColumns,
          campaignName: areCampaigns.name,
          campaignStatus: areCampaigns.status,
        })
        .from(areExecutionQueue)
        .leftJoin(prospectQueue, and(eq(prospectQueue.id, areExecutionQueue.prospectQueueId), eq(prospectQueue.workspaceId, areExecutionQueue.workspaceId)))
        .leftJoin(prospects, and(eq(prospects.id, prospectQueue.personProspectId), eq(prospects.workspaceId, areExecutionQueue.workspaceId)))
        .leftJoin(areCampaigns, and(eq(areCampaigns.id, areExecutionQueue.campaignId), eq(areCampaigns.workspaceId, areExecutionQueue.workspaceId)))
        .where(and(eq(areExecutionQueue.workspaceId, wsId), inArray(areExecutionQueue.id, page.map((p) => p.id))));

      const held = await isOutboundPaused(wsId);
      // mergeFeed puts them in order.
      return rows.map((r): EmailFeedRow => {
        const mc = (r.messageContent ?? null) as { subject?: string; body?: string } | null;
        const reader = readerOf(r);
        return {
          key: `queued:${r.id}`,
          kind: "queued",
          id: r.id,
          direction: "outbound",
          source: "campaign",
          sourceLabel: r.campaignName ?? null,
          subject: subjectAsListed(mc?.subject, reader),
          preview: stepAsListed(mc?.body, reader),
          fromEmail: null,
          fromName: null,
          toEmail: r.toEmail,
          status: r.status,
          failureReason: failureReasonFor(r.status, r.failureReason),
          at: r.executedAt ?? r.scheduledAt,
          openCount: num(r.openCount),
          clickCount: 0,
          openedAt: r.openedAt ?? null,
          bouncedAt: null,
          bounceType: null,
          repliedAt: null,
          draftId: null,
          executionQueueId: r.id,
          campaignId: r.campaignId,
          prospectQueueId: r.prospectQueueId,
          contactId: null,
          leadId: null,
          sequenceId: null,
          sendingAccountId: null,
          userId: null,
          stepIndex: r.stepIndex ?? null,
          waitsFor: r.status !== "scheduled" && r.status !== "paused" ? null : held ? "workspace" : r.campaignStatus !== "active" ? "campaign" : null,
        };
      });
    })();

    /* ── 4. Inbound ──────────────────────────────────────────────────────── */
    const inboundRows: EmailFeedRow[] = !wants(input, "inbound") ? [] : await (async () => {
      // Genuine replies only (replyScope.ts). Unscoped, this fed the owner's
      // ENTIRE synced private inbox (~75k messages in one workspace) into a
      // CRM tab — and its count disagreed with every reply surface.
      const conds = [eq(emailReplies.workspaceId, wsId), genuineReplyScope()];
      if (input.contactId) conds.push(eq(emailReplies.contactId, input.contactId));
      if (term) {
        conds.push(several ? inArray(emailReplies.fromEmail, several) : sql`(${emailReplies.subject} LIKE ${like} OR ${emailReplies.fromEmail} LIKE ${like}
          OR ${emailReplies.bodyText} LIKE ${like}
          OR (COALESCE(${emailReplies.bodyText}, '') = '' AND ${emailReplies.bodyHtml} LIKE ${like}))`);
      }
      const rows = await db
        .select({
          id: emailReplies.id,
          subject: emailReplies.subject,
          bodyText: emailReplies.bodyText,
          fromEmail: emailReplies.fromEmail,
          fromName: emailReplies.fromName,
          receivedAt: emailReplies.receivedAt,
          draftId: emailReplies.draftId,
          contactId: emailReplies.contactId,
          leadId: emailReplies.leadId,
          sendingAccountId: emailReplies.sendingAccountId,
          userId: emailReplies.userId,
          replyClass: emailReplies.replyClass,
          toEmail: sendingAccounts.fromEmail,
        })
        .from(emailReplies)
        .leftJoin(sendingAccounts, and(eq(sendingAccounts.id, emailReplies.sendingAccountId), eq(sendingAccounts.workspaceId, emailReplies.workspaceId)))
        .where(and(...conds))
        .orderBy(desc(emailReplies.receivedAt), desc(emailReplies.id))
        .limit(takePlus);
      const words = await textsOf(db, wsId, rows);

      return rows.map((r): EmailFeedRow => ({
        key: `inbound:${r.id}`,
        kind: "inbound",
        id: r.id,
        direction: "inbound",
        source: "inbound",
        sourceLabel: r.replyClass ? r.replyClass.replace(/_/g, " ") : null,
        subject: r.subject,
        preview: words.get(r.id) || null,
        fromEmail: r.fromEmail,
        fromName: r.fromName,
        toEmail: r.toEmail ?? null,
        status: "received",
        failureReason: null,
        at: r.receivedAt,
        openCount: 0,
        clickCount: 0,
        openedAt: null,
        bouncedAt: null,
        bounceType: null,
        repliedAt: null,
        draftId: r.draftId,
        executionQueueId: null,
        campaignId: null,
        prospectQueueId: null,
        contactId: r.contactId,
        leadId: r.leadId,
        sequenceId: null,
        sendingAccountId: r.sendingAccountId,
        userId: r.userId,
        stepIndex: null,
      }));
    })();

    const merged = mergeFeed(
      [logRows, draftRows, queuedRows, inboundRows],
      { limit: input.limit + 1, offset: input.offset },
    );
    const hasMore = merged.length > input.limit;
    return { rows: hasMore ? merged.slice(0, input.limit) : merged, hasMore };
  }),

  /**
   * Drafts that are stuck (audit 2026-10-20, F23), for the health card: each
   * count is what its link's filter on the Emails page lists.
   *   approvedUnsent  approved by a person and not sent: nothing sends an
   *                   approved draft on its own (auto-send takes drafts
   *                   awaiting review), so these wait for Send or Send approved
   *   failedSends     a send was tried and its outcome is unknown, so nothing
   *                   retries it by itself; sequence drafts counted apart
   *   autoSendHeld    auto-send held it for its sender: nobody to send as, or
   *                   no mailbox of their own (O13)
   *   heldByPause     waiting while its enrolment is paused (a reply, or by
   *                   hand) or ended, or its sequence is not running
   */
  stuckDrafts: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const wsId = ctx.workspace.id;
    const n = (rows: Array<{ count: unknown }>) => num(rows[0]?.count);
    const [approved, oldestApproved, failed, failedSeq, autoHeld, paused] = await Promise.all([
      db.select({ count: sql<number>`count(*)` }).from(emailDrafts)
        .where(and(eq(emailDrafts.workspaceId, wsId), eq(emailDrafts.status, "approved"))),
      db.select({ at: emailDrafts.createdAt }).from(emailDrafts)
        .where(and(eq(emailDrafts.workspaceId, wsId), eq(emailDrafts.status, "approved")))
        .orderBy(asc(emailDrafts.createdAt)).limit(1),
      db.select({ count: sql<number>`count(*)` }).from(emailDrafts)
        .where(and(eq(emailDrafts.workspaceId, wsId), eq(emailDrafts.status, "failed"))),
      db.select({ count: sql<number>`count(*)` }).from(emailDrafts)
        .where(and(eq(emailDrafts.workspaceId, wsId), eq(emailDrafts.status, "failed"), isNotNull(emailDrafts.sequenceId))),
      db.select({ count: sql<number>`count(*)` }).from(emailDrafts)
        .where(and(eq(emailDrafts.workspaceId, wsId), inArray(emailDrafts.status, ["pending_review", "ai_pending_review"]), like(emailDrafts.sendError, AUTO_SEND_HELD))),
      db.select({ count: sql<number>`count(*)` }).from(emailDrafts)
        .leftJoin(sequences, and(eq(sequences.id, emailDrafts.sequenceId), eq(sequences.workspaceId, emailDrafts.workspaceId)))
        .leftJoin(enrollments, and(eq(enrollments.id, emailDrafts.enrollmentId), eq(enrollments.workspaceId, emailDrafts.workspaceId)))
        .where(and(eq(emailDrafts.workspaceId, wsId), inArray(emailDrafts.status, [...WAITING]), heldDraft())),
    ]);
    return {
      approvedUnsent: { count: n(approved), oldestAt: (oldestApproved[0]?.at as Date | undefined) ?? null, href: "/v2/emails?status=approved" },
      failedSends: { count: n(failed), sequenceCount: n(failedSeq), href: "/v2/emails?status=failed" },
      autoSendHeld: { count: n(autoHeld), href: "/v2/emails?status=awaiting&source=sequence" },
      heldByPause: { count: n(paused), href: "/v2/emails?status=held" },
    };
  }),

  /**
   * One sequence's drafts that wait (audit 2026-10-20, U15), for the banner on
   * its page: awaiting review, and approved but not sent. Together they are
   * exactly what its link lists (/v2/emails?status=awaiting&sequence=<id>,
   * EMAIL_STATUS_GROUPS.awaiting), counted in SQL.
   */
  sequenceDraftsWaiting: workspaceProcedure
    .input(z.object({ sequenceId: z.number().int() }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const rows = await db.select({ status: emailDrafts.status, n: sql<number>`count(*)` }).from(emailDrafts)
        .where(and(
          eq(emailDrafts.workspaceId, ctx.workspace.id),
          eq(emailDrafts.sequenceId, input.sequenceId),
          inArray(emailDrafts.status, [...WAITING]),
          // As the feed excludes them: a draft whose send left a log row is that row's story.
          notExists(db.select({ one: sql`1` }).from(emailLog).where(and(eq(emailLog.draftId, emailDrafts.id), eq(emailLog.workspaceId, emailDrafts.workspaceId)))),
        ))
        .groupBy(emailDrafts.status);
      const byStatus = new Map(rows.map((r) => [String(r.status), num(r.n)]));
      const of = (st: string) => byStatus.get(st) ?? 0;
      const review = of("pending_review") + of("ai_pending_review");
      const approved = of("approved");
      return { review, approved, total: review + approved, href: `/v2/emails?status=awaiting&sequence=${input.sequenceId}` };
    }),

  /**
   * Headline numbers and the per-source counts behind the filter chips.
   *
   * Counted across the WHOLE workspace, never across the page — a chip reading
   * "Campaign 50" when 50 is the page size is the same lie an unordered LIMIT
   * tells.
   */
  stats: workspaceProcedure
    .input(z.object({ campaignId: z.number().optional(), status: z.string().default("all") }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const wsId = ctx.workspace.id;
      const campaignScope = input.campaignId ? eq(emailLog.campaignId, input.campaignId) : undefined;

      // Sent, failed, replies and engagement are the metrics module's (audit
      // 2026-10-20, F44/O42): Email Analytics, Analytics and Home read the
      // same functions, so the same number never differs between screens.
      const [bySource, totals, drafts, queued, inbound, engagement, undraftedBounces, running, held] = await Promise.all([
        db
          .select({ source: emailLog.source, count: sql<number>`count(*)` })
          .from(emailLog)
          .where(and(eq(emailLog.workspaceId, wsId), campaignScope))
          .groupBy(emailLog.source),
        emailsSent(db, wsId, { campaignId: input.campaignId }),
        db
          .select({ count: sql<number>`count(*)` })
          .from(emailDrafts)
          .where(and(
            eq(emailDrafts.workspaceId, wsId),
            inArray(emailDrafts.status, ["pending_review", "ai_pending_review", "approved"]),
          )),
        db
          .select({ count: sql<number>`count(*)` })
          .from(areExecutionQueue)
          .where(and(
            eq(areExecutionQueue.workspaceId, wsId),
            eq(areExecutionQueue.channel, "email"),
            inArray(areExecutionQueue.status, ["scheduled", "paused"]),
            input.campaignId ? eq(areExecutionQueue.campaignId, input.campaignId) : undefined,
          )),
        // Genuine replies only (replyScope.ts, inside countReplies) — unscoped,
        // this stat said "74,943 inbound" on the Emails tab while Conversations said 0.
        countReplies(db, wsId),
        // Open, click, bounce and reply counts read the rows that own them, per
        // path (activityMetrics.emailEngagement); with a campaign, only its sends.
        emailEngagement(db, wsId, { campaignId: input.campaignId }),
        // A campaign email has no draft: its bounce is on its own log row. The
        // tile read drafts alone, so it said 0 beside a list of 16 (2026-12-24).
        db
          .select({ count: sql<number>`count(*)` })
          .from(emailLog)
          .where(and(eq(emailLog.workspaceId, wsId), campaignScope, isNull(emailLog.draftId), isNotNull(emailLog.bouncedAt))),
        // Of the scheduled steps, those whose campaign is running: the rest wait for it.
        db
          .select({ count: sql<number>`count(*)` })
          .from(areExecutionQueue)
          .innerJoin(areCampaigns, and(eq(areCampaigns.id, areExecutionQueue.campaignId), eq(areCampaigns.workspaceId, areExecutionQueue.workspaceId)))
          .where(and(
            eq(areExecutionQueue.workspaceId, wsId),
            eq(areExecutionQueue.channel, "email"),
            inArray(areExecutionQueue.status, ["scheduled", "paused"]),
            eq(areCampaigns.status, "active"),
            input.campaignId ? eq(areExecutionQueue.campaignId, input.campaignId) : undefined,
          )),
        isOutboundPaused(wsId),
      ]);

      /**
       * Status-aware chip counts (owner report 2026-09-20). The chips used to
       * show all-time transmitted-mail totals whatever status filter was
       * active — "ARE campaign 1,014" over an empty Needs-review list — and
       * the draft sources (the only kind that CAN be awaiting) never earned a
       * chip at all, because the old bySource read email_log alone. Each
       * status now counts with the same predicate the list applies, and
       * drafts are classified exactly as the feed classifies rows
       * (sequence > ai_draft > crm).
       */
      const draftSrcExpr = sql<string>`case when ${emailDrafts.sequenceId} is not null then 'sequence' when ${emailDrafts.aiGenerated} = true then 'ai_draft' else 'crm' end`;
      const stFilter = input.status;
      let chips: { source: string; count: number }[];
      if (stFilter === "received") {
        chips = [{ source: "inbound", count: inbound }];
      } else if (stFilter === "scheduled") {
        chips = [{ source: "campaign", count: num(queued[0]?.count) }];
      } else if (stFilter === "awaiting") {
        const rows = await db
          .select({ source: draftSrcExpr, count: sql<number>`count(*)` })
          .from(emailDrafts)
          .where(and(
            eq(emailDrafts.workspaceId, wsId),
            inArray(emailDrafts.status, ["pending_review", "ai_pending_review", "approved"]),
          ))
          .groupBy(draftSrcExpr);
        chips = rows.map((r) => ({ source: String(r.source), count: num(r.count) }));
      } else if (stFilter === "approved" || stFilter === "held") {
        // The stuck-drafts card's filters (F23), counted as the list filters them.
        const rows = await db
          .select({ source: draftSrcExpr, count: sql<number>`count(*)` })
          .from(emailDrafts)
          .leftJoin(sequences, and(eq(sequences.id, emailDrafts.sequenceId), eq(sequences.workspaceId, emailDrafts.workspaceId)))
          .leftJoin(enrollments, and(eq(enrollments.id, emailDrafts.enrollmentId), eq(enrollments.workspaceId, emailDrafts.workspaceId)))
          .where(and(
            eq(emailDrafts.workspaceId, wsId),
            stFilter === "approved" ? eq(emailDrafts.status, "approved") : inArray(emailDrafts.status, [...WAITING]),
            stFilter === "held" ? heldDraft() : undefined,
          ))
          .groupBy(draftSrcExpr);
        chips = rows.map((r) => ({ source: String(r.source), count: num(r.count) }));
      } else if (stFilter === "sent" || stFilter === "failed" || stFilter === "engaged" || stFilter === "bounced") {
        const conds = [eq(emailLog.workspaceId, wsId), campaignScope];
        if (stFilter === "sent") conds.push(eq(emailLog.status, "sent"));
        if (stFilter === "failed") conds.push(eq(emailLog.status, "failed"));
        if (stFilter === "engaged") {
          conds.push(sql`(COALESCE(${emailDrafts.openCount}, 0) > 0
            OR COALESCE(${emailDrafts.clickCount}, 0) > 0
            OR ${areExecutionQueue.openedAt} IS NOT NULL)`);
        }
        if (stFilter === "bounced") conds.push(sql`(${emailDrafts.bouncedAt} IS NOT NULL OR ${emailLog.bouncedAt} IS NOT NULL)`);
        const rows = await db
          .select({ source: emailLog.source, count: sql<number>`count(*)` })
          .from(emailLog)
          .leftJoin(emailDrafts, and(eq(emailDrafts.id, emailLog.draftId), eq(emailDrafts.workspaceId, emailLog.workspaceId)))
          .leftJoin(areExecutionQueue, and(eq(areExecutionQueue.id, emailLog.executionQueueId), eq(areExecutionQueue.workspaceId, emailLog.workspaceId)))
          .where(and(...conds))
          .groupBy(emailLog.source);
        chips = rows.map((r) => ({ source: r.source, count: num(r.count) }));
      } else {
        // "all": transmitted mail per source, plus the rows the log never
        // holds — unsent drafts (3-way), queued campaign steps, inbound.
        const draftRows = await db
          .select({ source: draftSrcExpr, count: sql<number>`count(*)` })
          .from(emailDrafts)
          .where(and(
            eq(emailDrafts.workspaceId, wsId),
            ne(emailDrafts.status, "sent"),
            sql`NOT EXISTS (SELECT 1 FROM \`email_log\` l WHERE l.\`draftId\` = ${emailDrafts.id})`,
          ))
          .groupBy(draftSrcExpr);
        const m = new Map<string, number>();
        for (const r of bySource) m.set(r.source, num(r.count));
        for (const r of draftRows) m.set(String(r.source), (m.get(String(r.source)) ?? 0) + num(r.count));
        m.set("campaign", (m.get("campaign") ?? 0) + num(queued[0]?.count));
        m.set("inbound", (m.get("inbound") ?? 0) + inbound);
        const merged: { source: string; count: number }[] = [];
        m.forEach((count, source) => { merged.push({ source, count }); });
        chips = merged;
      }

      return {
        sent: totals.sent,
        failed: totals.failed,
        awaiting: num(drafts[0]?.count),
        scheduled: num(queued[0]?.count),
        /** Of `scheduled`, those that go nowhere until their campaign is started or the workspace's pause is lifted. */
        scheduledWaiting: held ? num(queued[0]?.count) : Math.max(0, num(queued[0]?.count) - num(running[0]?.count)),
        waitingFor: held ? "workspace" as const : "campaign" as const,
        inbound,
        bounced: engagement.draft.bounced + num(undraftedBounces[0]?.count),
        // Each rate over the sends that can produce it (O42): opens over all
        // tracked sends, clicks over sequence/CRM sends (campaign links are not
        // rewritten), replies per path in its own unit.
        openRate: engagement.rates.open,
        clickRate: engagement.rates.click,
        draftReplyRate: engagement.rates.draftReply,
        campaignReplyRate: engagement.rates.campaignReply,
        engagement,
        bySource: chips,
      };
    }),

  /**
   * The full record behind one row: the whole body, the account it left from,
   * who triggered it, and the records it belongs to.
   */
  get: workspaceProcedure
    .input(z.object({ kind: z.enum(["log", "draft", "queued", "inbound"]), id: z.number() }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const wsId = ctx.workspace.id;

      if (input.kind === "log") {
        const [row] = await db
          .select({
            log: emailLog,
            accountName: sendingAccounts.name,
            accountEmail: sendingAccounts.fromEmail,
            execAccountName: execAccount.name,
            execAccountEmail: execAccount.fromEmail,
            execFromEmail: areExecutionQueue.fromEmail,
            userName: users.name,
            campaignName: areCampaigns.name,
            sequenceName: sequences.name,
            draftBody: emailDrafts.body,
            execContent: areExecutionQueue.messageContent,
          })
          .from(emailLog)
          .leftJoin(sendingAccounts, and(eq(sendingAccounts.id, emailLog.sendingAccountId), eq(sendingAccounts.workspaceId, emailLog.workspaceId)))
          // The execution row first: the exec_account join below reads it, and
          // MySQL refuses an ON clause that names a table joined after it.
          .leftJoin(areExecutionQueue, and(eq(areExecutionQueue.id, emailLog.executionQueueId), eq(areExecutionQueue.workspaceId, emailLog.workspaceId)))
          // Second chance at the sending account for CAMPAIGN rows: the log
          // records it only for sends made after 0163, while the execution row
          // records it for every send made after 0166. Neither covers the
          // other's gap alone.
          .leftJoin(execAccount, and(eq(execAccount.id, areExecutionQueue.sendingAccountId), eq(execAccount.workspaceId, emailLog.workspaceId)))
          .leftJoin(users, eq(users.id, emailLog.userId))
          .leftJoin(areCampaigns, and(eq(areCampaigns.id, emailLog.campaignId), eq(areCampaigns.workspaceId, emailLog.workspaceId)))
          .leftJoin(emailDrafts, and(eq(emailDrafts.id, emailLog.draftId), eq(emailDrafts.workspaceId, emailLog.workspaceId)))
          .leftJoin(sequences, and(eq(sequences.id, emailLog.sequenceId), eq(sequences.workspaceId, emailLog.workspaceId)))
          .where(and(eq(emailLog.id, input.id), eq(emailLog.workspaceId, wsId)))
          .limit(1);
        if (!row) throw new TRPCError({ code: "NOT_FOUND" });
        const exec = (row.execContent ?? null) as { body?: string } | null;
        return {
          ...row.log,
          // The log keeps a preview; the full body still lives on the row that
          // owns it, so the drawer shows the real thing when there is one.
          body: row.draftBody ?? exec?.body ?? row.log.bodyPreview ?? null,
          accountName: row.accountName ?? row.execAccountName ?? null,
          accountEmail: row.accountEmail ?? row.execAccountEmail ?? row.execFromEmail ?? row.log.fromEmail ?? null,
          userName: row.userName ?? null,
          campaignName: row.campaignName ?? null,
          sequenceName: row.sequenceName ?? null,
        };
      }

      if (input.kind === "draft") {
        // The Emails drawer hosts the AI draft editor now (phase 4 port), so
        // a draft read carries its pipeline job's research context along —
        // the data ResearchAccordion used to get from aiPipeline.getDraftQueue.
        const [row] = await db
          .select({
            d: emailDrafts,
            jobOrgResearch: aiPipelineJobs.orgResearch,
            jobContactResearch: aiPipelineJobs.contactResearch,
            jobFitAnalysis: aiPipelineJobs.fitAnalysis,
            sequenceName: sequences.name,
          })
          .from(emailDrafts)
          .leftJoin(aiPipelineJobs, and(eq(aiPipelineJobs.id, emailDrafts.pipelineJobId), eq(aiPipelineJobs.workspaceId, emailDrafts.workspaceId)))
          .leftJoin(sequences, and(eq(sequences.id, emailDrafts.sequenceId), eq(sequences.workspaceId, emailDrafts.workspaceId)))
          .where(and(eq(emailDrafts.id, input.id), eq(emailDrafts.workspaceId, wsId)))
          .limit(1);
        if (!row) throw new TRPCError({ code: "NOT_FOUND" });
        const job = row.jobOrgResearch || row.jobContactResearch || row.jobFitAnalysis
          ? { orgResearch: row.jobOrgResearch, contactResearch: row.jobContactResearch, fitAnalysis: row.jobFitAnalysis }
          : null;
        return { ...row.d, job, accountName: null, accountEmail: null, userName: null, campaignName: null, sequenceName: row.sequenceName ?? null };
      }

      if (input.kind === "queued") {
        const [row] = await db
          .select({
            q: areExecutionQueue,
            toEmail: prospectQueue.email,
            ...readerColumns,
            campaignName: areCampaigns.name,
          })
          .from(areExecutionQueue)
          .leftJoin(prospectQueue, and(eq(prospectQueue.id, areExecutionQueue.prospectQueueId), eq(prospectQueue.workspaceId, areExecutionQueue.workspaceId)))
          .leftJoin(prospects, and(eq(prospects.id, prospectQueue.personProspectId), eq(prospects.workspaceId, areExecutionQueue.workspaceId)))
          .leftJoin(areCampaigns, and(eq(areCampaigns.id, areExecutionQueue.campaignId), eq(areCampaigns.workspaceId, areExecutionQueue.workspaceId)))
          .where(and(eq(areExecutionQueue.id, input.id), eq(areExecutionQueue.workspaceId, wsId)))
          .limit(1);
        if (!row) throw new TRPCError({ code: "NOT_FOUND" });
        const mc = (row.q.messageContent ?? null) as { subject?: string; body?: string } | null;
        return {
          ...row.q,
          subject: subjectAsListed(mc?.subject, readerOf(row)),
          body: stepAsListed(mc?.body, readerOf(row)),
          toEmail: row.toEmail ?? null,
          campaignName: row.campaignName ?? null,
          sequenceName: null,
          accountName: null,
          accountEmail: null,
          userName: null,
        };
      }

      const [row] = await db
        .select({ r: emailReplies, accountEmail: sendingAccounts.fromEmail, accountName: sendingAccounts.name })
        .from(emailReplies)
        .leftJoin(sendingAccounts, and(eq(sendingAccounts.id, emailReplies.sendingAccountId), eq(sendingAccounts.workspaceId, emailReplies.workspaceId)))
        .where(and(eq(emailReplies.id, input.id), eq(emailReplies.workspaceId, wsId)))
        .limit(1);
      if (!row) throw new TRPCError({ code: "NOT_FOUND" });
      return {
        ...row.r,
        body: replyText(row.r) || null,
        accountName: row.accountName ?? null,
        accountEmail: row.accountEmail ?? null,
        userName: null,
        campaignName: null,
        sequenceName: null,
      };
    }),
};
