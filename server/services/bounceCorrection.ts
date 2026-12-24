/**
 * bounceCorrection.ts — the delivery-failure notices already on file as
 * replies, filed as bounces (owner report 2026-12-24, services/bounceNotice.ts).
 *
 * Runs at boot over stored replies that answer something we sent and came
 * from a mail system's own address. For each one that is a bounce by the rule
 * new mail is read with:
 *   - the bounce is recorded: the address blocked, the send marked, the
 *     verdict on People and contacts set to invalid
 *   - what the campaign made of the "reply" is put right: the signal is a
 *     bounce, and the do-not-contact entry that said the person unsubscribed
 *     says their email bounced. The person asked for nothing, and another
 *     address for them may be used one day
 *   - the notice "Reply from Mail Delivery Subsystem" is marked read
 *
 * It only corrects records: nothing is deleted, nobody goes back into a
 * campaign, and nothing is sent. The row's class is set last, so a run that
 * stops half way does that row again, and every step can be done twice.
 */
import { and, eq, isNull, like, or } from "drizzle-orm";
import { areSignalLog, areSuppressionList, emailDrafts, emailReplies, notifications, prospectQueue } from "../../drizzle/schema";
import { REJECTED_AFTER_REPLY, REJECTED_BOUNCED } from "@shared/rejectionKind";
import { getDb } from "../db";
import { normalizeSuppressionEmail } from "../unsubscribe";
import { recountCampaignCounters } from "./are/campaignCounters";
import { stopProspectSteps } from "./are/stepHold";
import { detectBounceNotice, recordBounceNotice } from "./bounceNotice";
import { matchSentByMessageId, referencedMessageIds, type SentMatch } from "./email/messageIds";
import { BOUNCE_REPLY_CLASS, genuineReplyScope } from "./replyScope";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

/** A boot corrects at most this many; the next one carries on. */
const BATCH = 500;
/** The campaign wrote its suppression and its signal seconds after the reply was stored. */
const NEAR_MS = 5 * 60_000;

const near = (a: Date | string | null | undefined, b: Date | string | null | undefined) =>
  !!a && !!b && Math.abs(new Date(a).getTime() - new Date(b).getTime()) <= NEAR_MS;

export type BounceCorrection = { looked: number; corrected: number; suppressions: number; signals: number; prospects: number };

export async function correctBouncesFiledAsReplies(): Promise<BounceCorrection> {
  const out: BounceCorrection = { looked: 0, corrected: 0, suppressions: 0, signals: 0, prospects: 0 };
  const db = await getDb();
  if (!db) return out;
  const rows = await db.select().from(emailReplies)
    .where(and(
      genuineReplyScope(),
      or(
        like(emailReplies.fromEmail, "mailer-daemon@%"), like(emailReplies.fromEmail, "postmaster@%"),
        like(emailReplies.fromEmail, "bounce@%"), like(emailReplies.fromEmail, "bounces@%"),
        like(emailReplies.fromEmail, "microsoftexchange%"),
      ),
    ))
    .orderBy(emailReplies.id)
    .limit(BATCH);
  out.looked = rows.length;

  const campaigns = new Map<number, number>();
  for (const row of rows) {
    try {
      const done = await correctOne(db, row, out);
      if (done?.campaignId) campaigns.set(done.campaignId, row.workspaceId);
    } catch (e) {
      console.error(`[bounceCorrection] reply ${row.id}:`, e);
    }
  }
  for (const [campaignId, workspaceId] of Array.from(campaigns)) {
    await recountCampaignCounters(db, workspaceId, campaignId)
      .catch((e) => console.error(`[bounceCorrection] recount of campaign ${campaignId}:`, e));
  }
  return out;
}

async function correctOne(db: Db, row: typeof emailReplies.$inferSelect, out: BounceCorrection): Promise<{ campaignId: number | null } | null> {
  const ws = row.workspaceId;
  let match: SentMatch = await matchSentByMessageId(db, ws, referencedMessageIds(row.inReplyTo, null));
  if (!match.via) {
    // Not matched by what it quotes: the send it was filed against, by address, at the time.
    const [draft] = row.draftId
      ? await db.select().from(emailDrafts).where(and(eq(emailDrafts.id, row.draftId), eq(emailDrafts.workspaceId, ws))).limit(1)
      : [];
    match = {
      draft: draft ?? null,
      queue: row.prospectQueueId && row.campaignId ? { id: row.prospectQueueId, campaignId: row.campaignId } : null,
      via: null,
    };
  }
  const notice = detectBounceNotice({
    fromEmail: row.fromEmail, subject: row.subject, bodyText: row.bodyText, bodyHtml: row.bodyHtml, answersOurSend: match.via !== null,
  });
  if (!notice) return null;

  const filed = await recordBounceNotice(db, { workspaceId: ws, notice, match, receivedAt: row.receivedAt, signalCampaign: false });
  const queueId = filed.queue?.id ?? row.prospectQueueId;
  const campaignId = filed.queue?.campaignId ?? row.campaignId;
  if (queueId) await correctCampaign(db, row, Number(queueId), filed.addresses, out);

  if (filed.draftId) {
    // A draft's first reply decides A/B results; a bounce is not one.
    const [answered] = await db.select({ id: emailReplies.id }).from(emailReplies)
      .where(and(eq(emailReplies.workspaceId, ws), eq(emailReplies.draftId, filed.draftId), genuineReplyScope())).limit(2)
      .then((r) => r.filter((x) => x.id !== row.id));
    if (!answered) {
      await db.update(emailDrafts).set({ firstReplyAt: null }).where(and(eq(emailDrafts.id, filed.draftId), eq(emailDrafts.workspaceId, ws)));
    }
  }

  await db.update(notifications).set({ readAt: new Date() })
    .where(and(eq(notifications.workspaceId, ws), eq(notifications.relatedType, "email_reply"), eq(notifications.relatedId, row.id), isNull(notifications.readAt)));

  await db.update(emailReplies).set({
    replyClass: BOUNCE_REPLY_CLASS, sentiment: null, suggestedReply: null, bookingLinkPendingAt: null,
    classReasoning: "A delivery failure notice, first filed as a reply.",
    classifiedAt: row.classifiedAt ?? new Date(), handledAt: row.handledAt ?? new Date(), handledBy: row.handledBy ?? "system",
  }).where(and(eq(emailReplies.id, row.id), eq(emailReplies.workspaceId, ws)));
  out.corrected++;
  return { campaignId: campaignId ?? null };
}

/** What the campaign did with the "reply", put right. */
async function correctCampaign(db: Db, row: typeof emailReplies.$inferSelect, queueId: number, addresses: string[], out: BounceCorrection): Promise<void> {
  const ws = row.workspaceId;
  const [q] = await db.select().from(prospectQueue).where(and(eq(prospectQueue.id, queueId), eq(prospectQueue.workspaceId, ws))).limit(1);
  if (!q) return;

  // The signal this message made: the campaign keeps the sender's address in it.
  const signals = await db.select().from(areSignalLog)
    .where(and(eq(areSignalLog.workspaceId, ws), eq(areSignalLog.prospectQueueId, queueId), eq(areSignalLog.signalType, "email_reply")));
  const sender = row.fromEmail.trim().toLowerCase();
  for (const s of signals) {
    const from = String((s.rawPayload as { fromEmail?: unknown } | null)?.fromEmail ?? "").trim().toLowerCase();
    if (from !== sender || !near(s.processedAt, row.createdAt)) continue;
    await db.update(areSignalLog).set({ signalType: "email_bounce", sentiment: null, sentimentReason: "A delivery failure notice, first read as a reply." })
      .where(and(eq(areSignalLog.id, s.id), eq(areSignalLog.workspaceId, ws)));
    out.signals++;
  }

  // The do-not-contact entry it wrote: by no user, for this person, within minutes.
  const mine = new Set([...addresses, normalizeSuppressionEmail(q.email)].filter(Boolean));
  const listed = await db.select().from(areSuppressionList)
    .where(and(eq(areSuppressionList.workspaceId, ws), eq(areSuppressionList.reason, "unsubscribe"), isNull(areSuppressionList.addedByUserId)));
  let wasListed = false;
  for (const s of listed) {
    const samePerson = mine.has(normalizeSuppressionEmail(s.email)) || (q.personProspectId != null && Number(s.prospectId) === Number(q.personProspectId));
    if (!samePerson || !near(s.addedAt, row.createdAt)) continue;
    await db.update(areSuppressionList).set({ reason: "bounce", email: addresses[0] ?? s.email, linkedinUrl: null, prospectId: null })
      .where(and(eq(areSuppressionList.id, s.id), eq(areSuppressionList.workspaceId, ws)));
    wasListed = true;
    out.suppressions++;
  }

  if (q.sequenceStatus === "skipped" && wasListed && q.rejectionReason === REJECTED_AFTER_REPLY) {
    await db.update(prospectQueue).set({ rejectionReason: REJECTED_BOUNCED }).where(and(eq(prospectQueue.id, queueId), eq(prospectQueue.workspaceId, ws)));
    out.prospects++;
    return;
  }
  if (q.sequenceStatus !== "replied") return;
  // "Replied" only because of this: no other message from them, here or on LinkedIn.
  const others = (await db.select({ id: emailReplies.id }).from(emailReplies)
    .where(and(eq(emailReplies.workspaceId, ws), eq(emailReplies.prospectQueueId, queueId), genuineReplyScope()))).filter((x) => x.id !== row.id);
  const answers = await db.select({ type: areSignalLog.signalType }).from(areSignalLog)
    .where(and(eq(areSignalLog.workspaceId, ws), eq(areSignalLog.prospectQueueId, queueId),
      or(eq(areSignalLog.signalType, "email_reply"), eq(areSignalLog.signalType, "linkedin_reply"), eq(areSignalLog.signalType, "sms_reply"), eq(areSignalLog.signalType, "meeting_booked"))));
  if (others.length || answers.length) return;
  await db.update(prospectQueue).set({ sequenceStatus: "skipped", rejectedAt: new Date(), rejectionKind: "suppression", rejectionReason: REJECTED_BOUNCED })
    .where(and(eq(prospectQueue.id, queueId), eq(prospectQueue.workspaceId, ws), eq(prospectQueue.sequenceStatus, "replied")));
  await stopProspectSteps(db, ws, queueId, REJECTED_BOUNCED);
  out.prospects++;
}
