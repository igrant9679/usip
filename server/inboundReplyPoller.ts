/**
 * inboundReplyPoller.ts — IMAP polling job for inbound reply detection (Feature 73)
 *
 * Runs every 60 seconds per connected IMAP account.
 * For each new message:
 *   1. Matches it to an outbound draft via In-Reply-To / References headers
 *   2. Inserts a row into email_replies
 *   3. Notifies the account owner when a person wrote (kind: email_reply; services/mailings.ts, shared/notifyPolicy.ts)
 *   4. Pauses any active sequence enrollment for the matched contact/lead
 *   5. Increments campaigns.totalReplied if the draft belongs to a campaign
 *   6. Logs an activity (type: email, subtype: reply_received)
 */

import { createHash } from "node:crypto";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { getDb } from "./db";
import { stageIndexFor } from "./_core/stageSemantics";
import { accountForEmail, detectIntroduction, isOwnMailbox, ownMailboxEmails, recordInboxIntroduction, type Person } from "./services/introductions";
import { suggestStageFromEmail } from "./services/stageSuggestions";
import {
  sendingAccounts,
  emailReplies,
  emailDrafts,
  contacts,
  leads,
  campaigns,
  enrollments,
  activities,
  sequences,
  prospectQueue,
  prospects,
} from "../drizzle/schema";
import { eq, and, desc, inArray, isNull, sql } from "drizzle-orm";
import { decryptField } from "./emailAdapter";
import { bumpCampaignCounter } from "./campaignCounters";
import { processSignal } from "./routers/are/execution";
import { activeOwnerOrNull, workspaceNotifyUserId } from "./_core/activeMembers";
import { noteLeadEngagement } from "./services/leadRescoreQueue";
import { matchSentByMessageId, referencedMessageIds } from "./services/email/messageIds";
import { detectBounceNotice, recordBounceNotice } from "./services/bounceNotice";
import { enrollmentsOfSender } from "./services/replierEnrollments";
import { BOUNCE_REPLY_CLASS } from "./services/replyScope";
import { replyText, storableBodies } from "./services/emailText";
import { isDuplicateKeyError } from "./services/dbWriteError";
import { isMailing, isNoReplyAddress } from "./services/mailings";
import { notifyOrThrow } from "./services/policyNotify";
import { handledOrRetried } from "./services/handledOrRetried";
import { teamEmails } from "./services/outboundPause";
import { inviteAnswerOf } from "./services/inviteAnswers";
import { isAutomaticReply } from "@shared/automaticReply";
import { inviteStep } from "@shared/inviteAnswer";
import { inboxRowsOf, whoseEmail } from "./services/sharedInbox";
import { saysItsSenderLeft } from "./services/namedInReply";
import { markAreProspectReplied } from "./services/are/stepHold";
import { businessDomainFromEmail, isConsumerDomain } from "./services/company/normalize";

let pollerInterval: ReturnType<typeof setInterval> | null = null;
let isPolling = false;

export function startInboundReplyPoller() {
  if (pollerInterval) return;
  console.log("[InboundPoller] Starting IMAP/Gmail reply poller (60s interval)");
  pollerInterval = setInterval(() => {
    if (!isPolling) {
      isPolling = true;
      pollAllAccounts().finally(() => { isPolling = false; });
    }
  }, 60_000);
  // Run immediately on startup
  setTimeout(() => {
    isPolling = true;
    pollAllAccounts().finally(() => { isPolling = false; });
  }, 5_000);
}

export function stopInboundReplyPoller() {
  if (pollerInterval) { clearInterval(pollerInterval); pollerInterval = null; }
}

async function pollAllAccounts() {
  try {
    // Get all accounts that have IMAP or Gmail OAuth configured
    const db = await getDb();
    if (!db) return;
    const accounts = await db
      .select()
      .from(sendingAccounts);
    const imapAccounts = accounts.filter(
      (a) => !!(a.imapHost && a.imapUsername && a.imapPassword)
    );

    for (const account of imapAccounts) {
      try {
        await pollImapAccount(account);
      } catch (err: any) {
        console.error(`[InboundPoller] Error polling account ${account.id} (${account.fromEmail}):`, err.message);
      }
    }
  } catch (err: any) {
    console.error("[InboundPoller] Fatal error in pollAllAccounts:", err.message);
  }
}

/**
 * What one poll reads (audit 2026-10-20, O36). It read only UNSEEN messages,
 * 50 at most, so a reply opened on a phone before the poll came round was
 * never seen and its sequence kept sending. It now reads every message from
 * the last REPLY_LOOKBACK_DAYS, seen or not, skipping the ones already
 * recorded, newest first and bounded both ways.
 */
export const REPLY_LOOKBACK_DAYS = 2;
const SCAN_MAX = 200; // newest UIDs considered per poll
const FETCH_MAX = 50; // full messages downloaded per poll

/**
 * Messages read and deliberately not recorded (warmup, our own mailboxes, a
 * reply another path already recorded), by account and UIDVALIDITY. Without
 * this they stay "unrecorded" for the whole look-back window, are downloaded
 * again on every poll, and enough of them would crowd a real reply out of
 * the newest FETCH_MAX. In memory: after a restart each is read once more.
 */
const skippedUids = new Map<string, Set<number>>();
function skippedFor(key: string): Set<number> {
  let s = skippedUids.get(key);
  if (!s || s.size > 5000) { s = new Set(); skippedUids.set(key, s); }
  return s;
}

export async function pollImapAccount(account: any) {
  let password: string;
  try { password = decryptField(account.imapPassword); } catch { password = account.imapPassword; }

  const client = new ImapFlow({
    host: account.imapHost, port: account.imapPort ?? 993, secure: account.imapSecure ?? true,
    auth: { user: account.imapUsername, pass: password }, logger: false,
  });

  await client.connect();
  try {
    // Read-only (EXAMINE): the poll must never mark a message seen or change
    // the mailbox, and fetching the source reads it with BODY.PEEK anyway.
    const lock = await client.getMailboxLock("INBOX", { readOnly: true });
    try {
      // Everything since the cut-off, seen or not (O36). search() answers
      // false, not [], when there are none, and .slice threw on every poll of
      // a mailbox with nothing new (X3.8). SINCE is by date, so the window is
      // whole days.
      const since = new Date(Date.now() - REPLY_LOOKBACK_DAYS * 86_400_000);
      const uids = (await client.search({ since }, { uid: true })) || [];
      if (uids.length === 0) return;

      // Skip what is already recorded before downloading anything: a seen
      // message stays in the window for days, and each poll would fetch it again.
      const newest = uids.slice(-SCAN_MAX);
      const dbSeen = await getDb();
      if (!dbSeen) return;
      // Everyone who sends or sent from this mailbox: an answer to a workspace
      // it is lent to is filed there, under its own row for it.
      const senders = await inboxRowsOf(dbSeen, account);
      const everyRow = senders.map((s) => s.accountId);
      const recorded = new Set<number>();
      // One at a time: up to 200 numbers times several mailboxes is more than the index is used for.
      for (const accountId of everyRow) {
        const seen = await dbSeen.select({ uid: emailReplies.imapUid }).from(emailReplies)
          .where(and(eq(emailReplies.sendingAccountId, accountId), inArray(emailReplies.imapUid, newest)));
        for (const r of seen) recorded.add(Number(r.uid));
      }
      const skipped = skippedFor(`${account.id}:${String(client.mailbox ? client.mailbox.uidValidity : "")}`);
      const recentUids = newest.filter((u) => !recorded.has(Number(u)) && !skipped.has(Number(u))).slice(-FETCH_MAX);
      if (recentUids.length === 0) return;
      for await (const msg of client.fetch(recentUids.join(","), { uid: true, flags: true, source: true }, { uid: true })) {
        const skip = () => { skipped.add(Number(msg.uid)); };
        try {
          // Dedup pass — two paths can record the same reply:
          //   (a) IMAP poller for SMTP-served accounts (this loop)
          //   (b) Unipile mail webhook for bridged M365 accounts
          // (a) keys on imapUid + sendingAccountId, (b) keys on
          // messageId + workspaceId. A single recipient mailbox served
          // by BOTH would create duplicate rows. Parse the source so
          // we can also check messageId before inserting.
          const db3 = await getDb();
          if (!db3) continue;
          const byImap = await db3.select({ id: emailReplies.id }).from(emailReplies)
            .where(and(inArray(emailReplies.sendingAccountId, everyRow), eq(emailReplies.imapUid, msg.uid)));
          if (byImap.length > 0) continue;

          if (!msg.source) { skip(); continue; }
          const parsed = await simpleParser(msg.source);
          const fromAddr = parsed.from?.value?.[0];
          const toVal = parsed.to;

          // Warmup traffic between our own mailboxes must never become a
          // "reply": skip on the engine's marker header, and skip anything
          // sent FROM one of this workspace's own sending accounts.
          if (parsed.headers?.get?.("x-velocity-warmup")) { skip(); continue; }
          const references = Array.isArray(parsed.references) ? parsed.references.join(" ") : (parsed.references ?? "");
          const failedRecipients = headerText(parsed.headers?.get?.("x-failed-recipients"));
          const whose = await whoseEmail(db3, senders, {
            ids: referencedMessageIds(parsed.inReplyTo, references), fromEmail: fromAddr?.address ?? "",
            subject: parsed.subject, bodyText: parsed.text, bodyHtml: parsed.html || parsed.textAsHtml || "", failedRecipients,
          });
          if (await isOwnMailbox(db3, whose.workspaceId, fromAddr?.address)) { skip(); continue; }

          // Cross-source dedup: same messageId already recorded for
          // this workspace (e.g. via the Unipile webhook earlier).
          const msgIdHeader = parsed.messageId ?? "";
          if (msgIdHeader) {
            const byMsg = await db3.select({ id: emailReplies.id }).from(emailReplies)
              .where(
                and(
                  eq(emailReplies.workspaceId, whose.workspaceId),
                  eq(emailReplies.messageId, msgIdHeader),
                ),
              )
              .limit(1);
            if (byMsg.length > 0) { skip(); continue; }
          }

          await processInboundReply({
            workspaceId: whose.workspaceId,
            sendingAccountId: whose.accountId,
            // Somebody of the lender's: a borrower's answers are told to its own people.
            userId: whose.accountId === account.id ? account.userId : undefined,
            fromEmail: fromAddr?.address ?? "",
            fromName: fromAddr?.name ?? "",
            subject: parsed.subject ?? "",
            bodyText: parsed.text ?? "",
            bodyHtml: parsed.html || parsed.textAsHtml || "",
            messageId: parsed.messageId ?? "",
            inReplyTo: parsed.inReplyTo ?? "",
            references,
            imapUid: msg.uid,
            receivedAt: parsed.date ?? new Date(),
            // Who else is on it: how an introduction is spotted (step 3, I2).
            to: addressList(parsed.to),
            cc: addressList(parsed.cc),
            failedRecipients,
          });
        } catch (err: any) {
          console.error(`[InboundPoller] Error processing IMAP UID ${msg.uid}:`, err.message);
        }
      }
    } finally { lock.release(); }
  } finally {
    await client.logout().catch(() => {});
  }
}

/** A header's value as text, however the parser hands it over. */
function headerText(v: unknown): string {
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v.map(headerText).join(", ");
  const o = v as { text?: unknown; value?: unknown } | null | undefined;
  return typeof o?.text === "string" ? o.text : typeof o?.value === "string" ? o.value : "";
}

/** The people in a parsed To or Cc header. */
function addressList(v: unknown): Person[] {
  const groups = (Array.isArray(v) ? v : v ? [v] : []) as Array<{ value?: Array<{ address?: string; name?: string }> }>;
  return groups.flatMap((g) => g?.value ?? [])
    .filter((a) => !!a?.address)
    .map((a) => ({ name: String(a.name ?? ""), email: String(a.address).toLowerCase() }))
    .slice(0, 50);
}

export interface InboundReplyData {
  workspaceId: number;
  /** The mailbox it arrived in. Null when it came to the workspace's reply address, which is no mailbox's: then it is filed under the one the email it answers left from. */
  sendingAccountId: number | null;
  userId?: number;
  fromEmail: string;
  fromName: string;
  subject: string;
  bodyText: string;
  bodyHtml: string;
  messageId: string;
  inReplyTo: string;
  references: string;
  imapUid?: number;
  /** Set when the reply arrived via the Unipile webhook so we have a stable de-dup key. */
  unipileEmailId?: string;
  receivedAt: Date;
  /** To and Cc, when the source knows them (the IMAP poll does). */
  to?: Person[];
  cc?: Person[];
  /** The X-Failed-Recipients header of a delivery notice, when the source knows it. */
  failedRecipients?: string;
}

/**
 * One email, one key, however many times it is announced: its own Message-ID,
 * else the id the mail service gave it. Null when it has neither: such a
 * message is not provably the same as another, and refusing it would drop
 * real mail.
 */
export function inboundEmailKey(d: { messageId?: string | null; unipileEmailId?: string | null }): string | null {
  const own = String(d.messageId ?? "").trim().replace(/^<+|>+$/g, "");
  const id = own ? `message:${own}` : d.unipileEmailId ? `provider:${d.unipileEmailId}` : null;
  return id && createHash("sha256").update(id).digest("hex");
}

/**
 * When it arrived, from the date its sender wrote. That date can be nonsense:
 * unreadable, or before a timestamp column begins, and the database then
 * refused the whole email. One dated next year stood on top of every list
 * until then. Nothing has arrived in the future.
 */
export function arrivedAt(written: Date | null | undefined, now = Date.now()): Date {
  const t = written ? new Date(written).getTime() : NaN;
  return new Date(Number.isFinite(t) && t > Date.UTC(1990, 0, 1) && t <= now ? t : now);
}

/**
 * Save it, once. The look-up at the top of processInboundReply can't tell two
 * announcements that arrive in the same instant: both find nothing, and both
 * were saved, with two notifications, two timeline entries and two counted
 * replies (2026-12-31). The database decides here instead. Null: another call
 * saved it first, and everything that follows from the email is that call's.
 */
async function saveOnce(db: NonNullable<Awaited<ReturnType<typeof getDb>>>, row: typeof emailReplies.$inferInsert): Promise<{ id: number } | null> {
  try {
    const [saved] = await db.insert(emailReplies).values(row);
    return { id: Number((saved as unknown as { insertId?: number })?.insertId ?? 0) };
  } catch (e) {
    if (isDuplicateKeyError(e)) return null;
    throw e;
  }
}

/**
 * Whether this address is at a company we work with or are writing to: a
 * company in the CRM, or one in a campaign (a colleague of the person we
 * mailed, writing from their own address). Our own company is neither, though
 * it is often in the CRM: teammates' mail is not a customer's.
 */
async function atKnownCompany(db: NonNullable<Awaited<ReturnType<typeof getDb>>>, workspaceId: number, email: string, inCrm: boolean): Promise<boolean> {
  const domain = businessDomainFromEmail(email);
  if (!domain || isConsumerDomain(domain)) return false;
  if ((await ownMailboxEmails(db, workspaceId)).some((own) => own.endsWith(`@${domain}`))) return false;
  if (inCrm) return true;
  const [row] = await db.select({ id: prospectQueue.id }).from(prospectQueue)
    .where(and(eq(prospectQueue.workspaceId, workspaceId), eq(prospectQueue.companyDomain, domain))).limit(1);
  return !!row;
}

/**
 * Pause the sequences of whoever wrote, unless a sequence says to go on.
 *
 * EVERY enrolment of the person who replied (audit 2026-10-20, O5). This
 * paused only one kind — the contact's, else the lead's, else the
 * prospect's — and ignored the enrolment of the draft they were actually
 * replying to, so the same person enrolled as a lead and a prospect, or
 * replying from a contact whose draft came from a prospect enrolment, kept
 * receiving follow-ups. Now: the matched draft's enrolment, plus every
 * contact, lead and prospect enrolment carrying this address. Paused
 * enrolments also hold their drafts already written (draftSend).
 *
 * `pausedIds` is the caller's, so that a second try after half a failure still
 * links the ones the first try paused.
 */
async function pauseSequencesOf(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  data: InboundReplyData,
  enrollmentId: number | null | undefined,
  emailReplyId: number,
  pausedIds: number[],
  writtenTo?: string,
): Promise<void> {
  const theirs = await enrollmentsOfSender(db, data.workspaceId, { email: data.fromEmail, writtenTo, enrollmentId });
  if (theirs) {
    const activeEnrollments = await db.select().from(enrollments).where(and(
      eq(enrollments.workspaceId, data.workspaceId),
      eq(enrollments.status, "active"),
      theirs,
    ));
    if (activeEnrollments.length > 0) {
      // Honor each sequence's "Pause enrollment on reply" toggle — it was a
      // no-op here (every active enrollment got paused unconditionally).
      // Default stays pause-on-reply; only sequences that explicitly set
      // settings.replyDetection === false keep running.
      const seqIds = [...new Set(activeEnrollments.map((e) => e.sequenceId))];
      const seqRows = await db
        .select({ id: sequences.id, settings: sequences.settings })
        .from(sequences)
        .where(and(eq(sequences.workspaceId, data.workspaceId), inArray(sequences.id, seqIds)));
      const pauseBySeq = new Map(
        seqRows.map((s) => [s.id, (s.settings as { replyDetection?: boolean } | null)?.replyDetection !== false]),
      );
      for (const enrollment of activeEnrollments) {
        if (pauseBySeq.get(enrollment.sequenceId) === false) continue;
        await db.update(enrollments).set({ status: "paused" })
          .where(and(eq(enrollments.id, enrollment.id), eq(enrollments.status, "active")));
        pausedIds.push(enrollment.id);
      }
    }
  }
  // Durable link from THIS reply to the enrollments it stopped (0181).
  // When the classifier later decides the reply was an auto-responder it
  // schedules exactly these rows to resume — never a row a rep paused by
  // hand, and never one an older, genuine reply stopped. An id list also
  // survives a contact merge (routers/dataHealth.ts rewrites contactId),
  // which re-deriving the person from the reply would not.
  if (pausedIds.length > 0 && emailReplyId) {
    await db.update(emailReplies)
      .set({ pausedEnrollmentIds: pausedIds } as never)
      .where(eq(emailReplies.id, emailReplyId));
  }
}

/**
 * One of the things that follow from a saved email. If it fails, the ones after
 * it still happen: the email is on file, so nothing reads it a second time.
 */
async function thenAlso(what: string, emailReplyId: number, run: () => Promise<unknown>): Promise<void> {
  try { await run(); } catch (e) {
    console.error(`[InboundReplyPoller] ${what} failed for reply ${emailReplyId}: ${(e as Error)?.message ?? e}`);
  }
}

/**
 * The mailbox to file an answer under when nothing says which one it answers:
 * a SendGrid one first (only those send with the reply address), a switched-on
 * one before one that is off. 0 when the workspace has none left: the answer
 * is kept and shown all the same. It used to be dropped, so switching the last
 * mailbox off also threw away what people answered to email already sent.
 */
async function anyMailboxOf(db: any, workspaceId: number): Promise<number> {
  const boxes = await db.select({ id: sendingAccounts.id, provider: sendingAccounts.provider, enabled: sendingAccounts.enabled })
    .from(sendingAccounts).where(eq(sendingAccounts.workspaceId, workspaceId)).orderBy(sendingAccounts.id);
  const rank = (b: { provider: unknown; enabled: unknown }) => (b.enabled ? 2 : 0) + (b.provider === "sendgrid" ? 1 : 0);
  return boxes.reduce((best: any, b: any) => (!best || rank(b) > rank(best) ? b : best), null)?.id ?? 0;
}

export async function processInboundReply(received: InboundReplyData) {
  const db = await getDb();
  if (!db) return;
  // Its words, even when it came as HTML only, and bodies the columns can hold
  // (services/emailText.ts): everything below reads and stores these.
  // The key is made of the whole Message-ID; what is stored is what fits.
  const emailKey = inboundEmailKey(received);
  const data: InboundReplyData = {
    ...received, ...storableBodies(received),
    messageId: String(received.messageId ?? "").slice(0, 500), inReplyTo: String(received.inReplyTo ?? "").slice(0, 500),
    receivedAt: arrivedAt(received.receivedAt),
  };

  /**
   * Idempotency belongs to the OPERATION, not to one of its callers.
   *
   * The IMAP poller checks `email_replies` for the Message-ID before calling
   * this — but the SendGrid inbound webhook (migration 0162) calls the same
   * function, so that guard protected one entrance and left the other open.
   * Live on 2026-08-16, 23 of 26 unique reply notifications appeared exactly
   * twice: same sender, subject, category and date. "Exactly twice" is the
   * signature of two producers, not of a retry.
   *
   * Same lesson as the LinkedIn limits work: a rule enforced at each call site
   * is a rule that a new call site silently escapes. Checked here, every path
   * in is covered, including any added later.
   *
   * Only a real Message-ID can be deduplicated — a message without one is not
   * provably the same message, and refusing those would drop genuine mail.
   */
  if (data.messageId) {
    const [seen] = await db
      .select({ id: emailReplies.id })
      .from(emailReplies)
      .where(and(
        eq(emailReplies.workspaceId, data.workspaceId),
        eq(emailReplies.messageId, data.messageId),
      ))
      .limit(1);
    if (seen) return;
  }
  // 1. Match to the send it answers, by the full RFC Message-ID in
  //    In-Reply-To and References (audit 2026-10-20, F5): the draft that went
  //    out with it, the log row of the send (its draft or campaign queue row),
  //    a campaign send's own row, a bridged mailbox's sent copy, and last the
  //    provider tracking id the draft kept (trackingToken). This used to
  //    look at trackingToken alone — varchar(64), so a full Message-ID never
  //    matched — and fell straight to the newest draft to that address.
  let matchedDraft: any = null;
  let matchedContactId: number | undefined;
  let matchedLeadId: number | undefined;
  let matchedProspectId: number | undefined;
  let matchedAccountId: number | undefined;

  const sentMatch = await matchSentByMessageId(db, data.workspaceId, referencedMessageIds(received.inReplyTo, received.references));
  matchedDraft = sentMatch.draft;
  const mailboxId = data.sendingAccountId ?? sentMatch.mailboxId ?? (await anyMailboxOf(db, data.workspaceId));

  /**
   * 1a. A delivery-failure notice is a bounce of that send, not a reply to it
   * (owner report 2026-12-24, services/bounceNotice.ts). Here, in the one
   * function every mailbox and the inbound webhook share, and before anything
   * below treats the message as a person's: no notification, no "replied", no
   * classifier, no paused sequence. The row is kept, filed as a bounce, so the
   * poll does not read the same message again and nothing counts it as a reply.
   */
  const notice = detectBounceNotice({
    fromEmail: data.fromEmail, subject: data.subject, bodyText: data.bodyText, bodyHtml: data.bodyHtml,
    failedRecipients: data.failedRecipients, answersOurSend: sentMatch.via !== null,
  });
  if (notice) {
    const filed = await recordBounceNotice(db, { workspaceId: data.workspaceId, notice, match: sentMatch, receivedAt: data.receivedAt });
    await saveOnce(db, {
      emailKey,
      workspaceId: data.workspaceId,
      draftId: filed.draftId,
      sendingAccountId: mailboxId,
      userId: data.userId,
      fromEmail: data.fromEmail,
      fromName: data.fromName?.slice(0, 200),
      subject: data.subject?.slice(0, 500),
      bodyText: data.bodyText,
      bodyHtml: data.bodyHtml,
      messageId: data.messageId,
      inReplyTo: data.inReplyTo,
      prospectQueueId: filed.queue?.id ?? null,
      campaignId: filed.queue?.campaignId ?? null,
      imapUid: data.imapUid,
      receivedAt: data.receivedAt,
      replyClass: BOUNCE_REPLY_CLASS,
      classifiedAt: new Date(),
      handledAt: new Date(),
      handledBy: "system",
    });
    return;
  }

  /**
   * 1b. From one of this workspace's own sending mailboxes, and answering
   * nothing we sent: a colleague's email or warm-up traffic, not a reply (I7).
   * Only the IMAP poll knew; a connected mailbox and the inbound address each
   * filed them, and the match by address below hung them on old campaigns.
   * A real answer from such an address still counts: it names the send.
   */
  if (!sentMatch.draft && !sentMatch.queue && (await isOwnMailbox(db, data.workspaceId, data.fromEmail))) return;

  /**
   * 1c. It answers an email one of us wrote by hand, or a proposal or meeting
   * email (2027-01-01). Nothing linked those: the answer rang as "Email from",
   * for whoever watches the mailbox, and Replies never had it. From a mailbox
   * the workspace shares it is a reply like any other, and its writer is told.
   * One to somebody's own mailbox stays theirs. A colleague's answer is neither.
   */
  const toOneOfUs = sentMatch.oneToOne && !(await teamEmails(data.workspaceId)).has(data.fromEmail.trim().toLowerCase()) ? sentMatch.oneToOne : null;
  // They may answer from another address than the one we wrote to, and it is that one a campaign has.
  const writtenTo = toOneOfUs ? sentMatch.writtenTo : undefined;
  const answersLogId = toOneOfUs?.shared ? sentMatch.logId ?? null : null;
  const writer = answersLogId ? await activeOwnerOrNull(data.workspaceId, toOneOfUs?.userId) : null;

  // Which email it answers is known then: their newest sequence email isn't it.
  if (!matchedDraft && !toOneOfUs) {
    // Fallback: most-recent sent draft to this sender (was previously
    // the only path and used drafts[0] = oldest). Use desc(sentAt) so
    // a reply to today's send attaches to today's draft, not 2024's.
    const drafts = await db
      .select()
      .from(emailDrafts)
      .where(
        and(
          eq(emailDrafts.workspaceId, data.workspaceId),
          eq(emailDrafts.toEmail, data.fromEmail),
          eq(emailDrafts.status, "sent"),
        ),
      )
      .orderBy(desc(emailDrafts.sentAt))
      .limit(1);
    matchedDraft = drafts[0] ?? null;
  }

  // 2. Match to CRM contact/lead by fromEmail
  const [matchedContact] = await db.select({ id: contacts.id, accountId: contacts.accountId })
    .from(contacts)
    .where(and(eq(contacts.workspaceId, data.workspaceId), eq(contacts.email, data.fromEmail)));
  if (matchedContact) {
    matchedContactId = matchedContact.id;
    matchedAccountId = matchedContact.accountId ?? undefined;
  } else {
    const [matchedLead] = await db.select({ id: leads.id })
      .from(leads)
      .where(and(eq(leads.workspaceId, data.workspaceId), eq(leads.email, data.fromEmail)));
    if (matchedLead) {
      matchedLeadId = matchedLead.id;
    } else {
      // Migration 0085: prospects can be the enrollment target. If no
      // contact or lead matched, try to attribute the reply to a
      // prospect so the engine pauses the right enrollment row and
      // the prospect's history surfaces the message.
      const [matchedProspect] = await db.select({ id: prospects.id })
        .from(prospects)
        .where(and(eq(prospects.workspaceId, data.workspaceId), eq(prospects.email, data.fromEmail)));
      if (matchedProspect) matchedProspectId = matchedProspect.id;
    }
  }
  // 2a. Nobody known by address: the company by its business domain (step 3,
  //     E1; free mail never matches). The email is then logged on the company
  //     and its open deals, so a new colleague at a customer is not unseen.
  let matchedByCompanyOnly = false;
  if (!matchedContactId && !matchedLeadId && !matchedProspectId && data.fromEmail) {
    const acc = await accountForEmail(db, data.workspaceId, data.fromEmail).catch(() => null);
    if (acc) { matchedAccountId = acc; matchedByCompanyOnly = true; }
  }

  // 2b. ARE's own queue is a SEPARATE table from `prospects`, and nothing
  //     here ever looked at it — so a prospect sourced, sequenced and mailed
  //     by the autonomous engine could reply and the engine would never find
  //     out. processSignal (the whole sentiment → opportunity → suppression
  //     feedback loop) had exactly one caller, the ingestSignal mutation,
  //     which nothing in the client or server ever invoked. The loop was
  //     complete code with no producer wired to it.
  //
  //     Matching by email within the workspace is the same rule the tiers
  //     above use. Newest queue row wins if a prospect appears in more than
  //     one campaign.
  // The campaign send the reply names by Message-ID wins (F5): matching by
  // address picks the newest queue row, which may be another campaign's.
  let matchedQueueRow: { id: number; campaignId: number } | null = sentMatch.queue;
  if (!matchedQueueRow) try {
    const [row] = await db
      .select({ id: prospectQueue.id, campaignId: prospectQueue.campaignId })
      .from(prospectQueue)
      .where(
        and(
          eq(prospectQueue.workspaceId, data.workspaceId),
          inArray(prospectQueue.email, [data.fromEmail, ...(writtenTo ? [writtenTo] : [])]),
        ),
      )
      .orderBy(desc(prospectQueue.id))
      .limit(1);
    if (row) matchedQueueRow = row;
  } catch (e) {
    console.error("[InboundReplyPoller] ARE queue match failed:", e);
  }

  // Their calendar's answer to our invite (2026-12-31). With nothing written in
  // it there is nothing to answer, so it does not wait under "Need an answer";
  // the bell still says what they did.
  const isReply = !!matchedDraft || !!matchedQueueRow || !!toOneOfUs;
  const invite = inviteAnswerOf(data);
  const saysLeft = saysItsSenderLeft(data);

  // 3. Insert email_reply row (capture the id so the notification can
  //    deep-link "Open in Mailbox" straight to this conversation)
  const saved = await saveOnce(db, {
    emailKey,
    workspaceId: data.workspaceId,
    draftId: matchedDraft?.id ?? null,
    answersLogId,
    sendingAccountId: mailboxId,
    userId: writer ?? data.userId,
    fromEmail: data.fromEmail,
    fromName: data.fromName?.slice(0, 200),
    subject: data.subject?.slice(0, 500),
    bodyText: data.bodyText,
    bodyHtml: data.bodyHtml,
    messageId: data.messageId,
    inReplyTo: data.inReplyTo,
    contactId: matchedContactId,
    leadId: matchedLeadId,
    accountId: matchedAccountId,
    // Migration 0174: the queue/prospect match used to be transient (only
    // processSignal saw it), which made campaign replies invisible on every
    // reply surface. Persisting it is what lets services/replyScope.ts
    // recognize this row as a genuine reply.
    prospectId: matchedProspectId,
    prospectQueueId: matchedQueueRow?.id ?? null,
    campaignId: matchedQueueRow?.campaignId ?? null,
    saysLeft,
    imapUid: data.imapUid,
    receivedAt: data.receivedAt,
    ...(isReply && inviteStep(invite, null) === "nothing" ? { handledAt: new Date(), handledBy: "system", autoActionTaken: `invite_${invite!.kind}` } : {}),
  });
  if (!saved) return;
  const emailReplyId = saved.id;

  // 3b. Before anything else, their follow-ups stop: in every sequence they are
  //     in, and in the campaign. Each is tried again by itself. The email is on
  //     file now, so whoever sends or polls it again finds it done, and one
  //     failed write here used to leave the follow-ups going to someone who had
  //     answered (2026-12-31).
  const pausedIds: number[] = [];
  await handledOrRetried(`[InboundReplyPoller] pausing sequences for reply ${emailReplyId}`,
    () => pauseSequencesOf(db, data, matchedDraft?.enrollmentId, emailReplyId, pausedIds, writtenTo));
  const answeredFrom = matchedQueueRow?.id;
  if (answeredFrom) {
    await handledOrRetried(`[InboundReplyPoller] stopping the campaign for reply ${emailReplyId}`,
      async () => { await markAreProspectReplied(db, data.workspaceId, answeredFrom); });
  }
  // 3c. "I no longer work there" counts as no answer (services/replyScope), so
  //     their address is set aside now and not when somebody sorts the reply:
  //     with the Autopilot off nobody does, and they would stand among the
  //     people to write to again. It only ever holds mail back.
  if (isReply && saysLeft) {
    await handledOrRetried(`[InboundReplyPoller] setting aside the address of reply ${emailReplyId}`, async () => {
      const { noteLeaver } = await import("./services/referralHandler");
      await noteLeaver(data.workspaceId, {
        id: emailReplyId, fromEmail: data.fromEmail, fromName: data.fromName, subject: data.subject, bodyText: data.bodyText, bodyHtml: data.bodyHtml, replyClass: null, receivedAt: data.receivedAt,
        prospectId: matchedProspectId ?? null, contactId: matchedContactId ?? null, leadId: matchedLeadId ?? null, accountId: matchedAccountId ?? null,
      });
    });
  }
  // The lead's score is re-read on the next hourly re-score (audit P12). The
  // scorer counts only genuine replies, so a private message changes nothing.
  noteLeadEngagement(data.workspaceId, matchedLeadId);

  // 4. Create notification for the account owner. The mailbox row's userId
  //    can name someone who left — then the workspace's standing recipient
  //    gets it, because a reply nobody is told about is an unhandled reply
  //    (audit 2026-09-20; same rule as _core/activeMembers everywhere else).
  //    Tried again when it fails, for the same reason.
  const fromAList = !isReply && (isNoReplyAddress(data.fromEmail) || isMailing(data));
  let notifyUserId: number | null = null;
  await handledOrRetried(`[InboundReplyPoller] telling someone about reply ${emailReplyId}`, async () => {
    notifyUserId = writer ??
      (await activeOwnerOrNull(data.workspaceId, data.userId)) ??
      (await workspaceNotifyUserId(data.workspaceId));
    // Said as what it is, and only when a person wrote it (2026-12-31): every
    // newsletter used to ring as "Reply from …". Each kind has its own switch in
    // Settings → Notifications. A reply to us always counts as one, whatever its
    // address or footer.
    const who = data.fromName || data.fromEmail;
    const answered = invite && `${who} ${invite.kind === "tentative" ? "answered maybe to" : invite.kind} the invite`;
    const ring = isReply
      ? { event: "emailReply", title: answered || `${isAutomaticReply(data.subject) ? "Automatic reply" : "Reply"} from ${who}` }
      : fromAList
        ? null
        : matchedContactId || matchedLeadId || matchedProspectId || await atKnownCompany(db, data.workspaceId, data.fromEmail, matchedByCompanyOnly)
          ? { event: "emailFromKnown", title: answered || `Email from ${who}` }
          : { event: "emailFromOthers", title: `Email from ${who}` };
    if (notifyUserId && ring) {
      await notifyOrThrow({
        workspaceId: data.workspaceId,
        userId: notifyUserId,
        ...ring,
        kind: "email_reply",
        body: data.subject || replyText(data).slice(0, 200),
        // Point at the email_reply row itself so the Inbox "Open in Mailbox"
        // link can deep-link straight to this conversation. (The contact/
        // lead linkage lives on the emailReplies + activities rows; nothing
        // consumed it off the notification.)
        relatedType: emailReplyId ? "email_reply" : null,
        relatedId: emailReplyId || null,
      });
    }
  });

  // 4b. Feed ARE's signal loop. Fire-and-forget: the engine's sentiment
  //     analysis makes an LLM call, and the poller must not block (or fail)
  //     on it — a reply is already durably recorded above either way.
  if (matchedQueueRow) {
    void processSignal(
      data.workspaceId,
      matchedQueueRow.id,
      matchedQueueRow.campaignId,
      "email_reply",
      {
        body: replyText(data),
        subject: data.subject ?? "",
        fromEmail: data.fromEmail,
      },
    ).catch((e) => {
      console.error(
        `[InboundReplyPoller] ARE processSignal failed for queue row ${matchedQueueRow?.id}:`,
        (e as Error)?.message ?? e,
      );
    });
  }

  // 6. Increment campaigns.totalReplied if the matched draft belongs to
  //    a campaign-driven sequence. Goes through bumpCampaignCounter which
  //    handles the sequenceId → campaign lookup + safe raw SQL increment.
  if (matchedDraft?.sequenceId) {
    await thenAlso("counting it", emailReplyId, () => bumpCampaignCounter(data.workspaceId, matchedDraft.sequenceId, "totalReplied"));
  }

  /**
   * 6b. Mark the FIRST reply on the matched draft (migration 0141).
   *
   * This is the source row A/B measurement reads:
   * performanceMetrics.getSequenceAbVariantStats counts drafts whose firstReplyAt
   * is set, rather than a counter maintained here. sequence_ab_variants'
   * replyCount is a dead column, matching the ARE side of the same feature.
   *
   * Still a conditional UPDATE rather than read-then-write. This function runs
   * per inbound MESSAGE, so a four-message thread must not read as four replies,
   * and `WHERE firstReplyAt IS NULL` makes the claim atomic when two messages
   * from one thread land in the same pass — the claim-before-act shape from
   * 1d9428e.
   *
   * Set for every matched draft, not only A/B ones: "when did this send first get
   * a reply" is worth recording either way, and it costs one UPDATE that only
   * ever fires once per draft.
   */
  if (matchedDraft?.id) {
    try {
      await db
        .update(emailDrafts)
        .set({ firstReplyAt: new Date() } as never)
        .where(and(eq(emailDrafts.id, matchedDraft.id), isNull(emailDrafts.firstReplyAt)));
    } catch (e) {
      console.warn("[InboundPoller] firstReplyAt claim failed:", (e as Error).message);
    }
  }

  // 7. Log an activity. Write to the contact/lead, AND mirror to every
  //    open opportunity the contact is on so the opportunity's timeline
  //    surfaces the reply. Also bumps opportunities.lastActivityAt to
  //    feed the pipelineAlerts stale-deal scanner.
  // A reply to something we sent says so; any other email from someone known
  // is "Email received" (step 3, E1): it is logged, never counted as a reply.
  const activityLabel = `${isReply ? "Email reply received" : "Email received"}: ${data.subject || "(no subject)"}`.slice(0, 240);
  const companyId = matchedAccountId;
  if (matchedByCompanyOnly && companyId) await thenAlso("the company's timeline", emailReplyId, async () => {
    const accountRow = {
      workspaceId: data.workspaceId,
      type: "email" as const,
      subject: `${activityLabel} (from ${data.fromName || data.fromEmail})`.slice(0, 240),
      body: replyText(data).slice(0, 500),
      actorUserId: data.userId,
      occurredAt: data.receivedAt,
    };
    await db.insert(activities).values({ ...accountRow, relatedType: "account", relatedId: companyId });
    // A newsletter from them is not somebody touching the deal.
    if (fromAList) return;
    const { opportunities } = await import("../drizzle/schema");
    const deals = await db.select({ id: opportunities.id, stage: opportunities.stage }).from(opportunities)
      .where(and(eq(opportunities.workspaceId, data.workspaceId), eq(opportunities.accountId, companyId)));
    const stagesForCompany = await stageIndexFor(db, data.workspaceId);
    for (const o of deals) {
      if (stagesForCompany.isClosed(o.stage)) continue;
      await db.insert(activities).values({ ...accountRow, relatedType: "opportunity", relatedId: o.id });
      await db.update(opportunities).set({ lastActivityAt: data.receivedAt })
        .where(and(eq(opportunities.id, o.id), eq(opportunities.workspaceId, data.workspaceId)));
    }
  });

  // 7b. An introduction (step 3, I2): the subject or body says so and another
  //     outside person is on it. Stored as "suggested" for a person to
  //     confirm; never acted on by itself.
  if (data.to || data.cc) {
    try {
      const ownEmails = await ownMailboxEmails(db, data.workspaceId);
      const introduced = detectIntroduction({
        subject: data.subject, bodyText: data.bodyText,
        from: { name: data.fromName, email: data.fromEmail },
        to: data.to ?? [], cc: data.cc ?? [], ownEmails,
      });
      if (introduced) {
        await recordInboxIntroduction(db, {
          workspaceId: data.workspaceId, emailReplyId: emailReplyId || null, notifyUserId: notifyUserId ?? null,
          from: { name: data.fromName, email: data.fromEmail }, introduced, subject: data.subject, receivedAt: data.receivedAt,
        });
      }
    } catch (e) {
      console.warn("[InboundPoller] introduction check failed:", (e as Error).message);
    }
  }

  // 7c. A stage move (step 5, E4): an email from someone on an open deal that
  //     agrees to a meeting, asks for a proposal or accepts terms. Nothing is
  //     read while the Deals dial is Off; Approve suggests, Auto moves.
  if (emailReplyId && !fromAList && (matchedContactId || matchedAccountId)) {
    try {
      await suggestStageFromEmail(db, data.workspaceId, emailReplyId);
    } catch (e) {
      console.warn("[InboundPoller] stage suggestion failed:", (e as Error).message);
    }
  }

  if (matchedContactId || matchedLeadId || matchedProspectId) await thenAlso("the timeline", emailReplyId, async () => {
    const relatedType = matchedContactId ? "contact" : matchedLeadId ? "lead" : "prospect";
    const relatedId = (matchedContactId ?? matchedLeadId ?? matchedProspectId)!;
    const activityRow = {
      workspaceId: data.workspaceId,
      type: "email" as const,
      subject: activityLabel,
      body: replyText(data).slice(0, 500),
      actorUserId: data.userId,
      occurredAt: data.receivedAt,
    };
    await db.insert(activities).values({ ...activityRow, relatedType, relatedId });

    if (matchedContactId && !fromAList) {
      const { opportunityContactRoles, opportunities } = await import("../drizzle/schema");
      const roles = await db.select({ opportunityId: opportunityContactRoles.opportunityId })
        .from(opportunityContactRoles)
        .where(and(
          eq(opportunityContactRoles.workspaceId, data.workspaceId),
          eq(opportunityContactRoles.contactId, matchedContactId),
        ));
      const oppIds = roles.map((r) => r.opportunityId);
      if (oppIds.length > 0) {
        const openOpps = await db.select({ id: opportunities.id, stage: opportunities.stage })
          .from(opportunities)
          .where(and(
            eq(opportunities.workspaceId, data.workspaceId),
            inArray(opportunities.id, oppIds),
          ));
        const stages = await stageIndexFor(db, data.workspaceId);
        for (const o of openOpps) {
          if (stages.isClosed(o.stage)) continue;
          await db.insert(activities).values({ ...activityRow, relatedType: "opportunity", relatedId: o.id });
          await db.update(opportunities).set({ lastActivityAt: data.receivedAt })
            .where(eq(opportunities.id, o.id));
        }
      }
    }
  });

  console.log(`[InboundPoller] Processed reply from ${data.fromEmail} (draft: ${matchedDraft?.id ?? "unmatched"})`);
}

