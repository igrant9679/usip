/**
 * bounceNotice.ts — an email saying "your email was not delivered" is a
 * bounce, whichever mailbox it lands in (owner report 2026-12-24).
 *
 * 🔴 THE BUG. Only the Microsoft 365 webhook looked for bounces. The IMAP
 * poll and the SendGrid inbound address handed "Delivery Status Notification
 * (Failure)" to the reply path, which filed it as a reply from the person:
 *   - it sat in Inbox → Replies as something to answer
 *   - the reply classifier read "the account does not exist" as "already left
 *     the company", and the campaign's own reader read it as asking to stop,
 *     so 13 people were put on the do-not-contact list as unsubscribed
 *   - no bounce was recorded, so the dead address was never blocked and every
 *     bounce rate said zero
 *
 * Now one rule says what a bounce is (detectBounceNotice), and one function
 * files it (recordBounceNotice), for every way mail comes in.
 *
 * Whose address. The notice names the address the last server refused, which
 * for a forward or an alias is not the one we mailed. The send the notice
 * answers is found by Message-ID, so the address BLOCKED is the one we mailed
 * (and the one named, when it differs). A copied-in address that fails says
 * nothing about the person the email was to, and blocks only itself.
 */
import { and, desc, eq, gte, lte } from "drizzle-orm";
import { emailLog } from "../../drizzle/schema";
import type { getDb } from "../db";
import { matchSentByMessageId, referencedMessageIds, type SentMatch } from "./email/messageIds";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

export type BounceNotice = {
  /** The address the notice names as refused, when it names one. */
  recipient: string | null;
  bounceType: "hard" | "soft";
  /** The mail system is still trying: nothing has failed yet, so nothing is recorded against the address. */
  delayed: boolean;
  /** Subject and the start of the body, for the bounce's own record. */
  message: string;
};

/** Mailboxes that only ever send delivery notices. noreply@ and the like are ordinary senders. */
const NOTICE_SENDER = /^(mailer-daemon|postmaster|bounces?|microsoftexchange[0-9a-f]+)@/;
const NOTICE_SUBJECT =
  /^(undeliverable|mail delivery (?:failure|failed)|delivery status notification|returned mail|failure notice|delivery failed|delivery has failed|undelivered mail returned)/;
/** RFC 3464's own field: the address that was refused. */
const NAMED_RECIPIENT =
  /(?:final-recipient|original-recipient)\s*:\s*[^;\n]*;\s*<?([A-Za-z0-9._%+'=-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/i;
const ANY_ADDRESS = /[A-Za-z0-9._%+'=-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
/** A notice with no named address still has to say the email did not arrive. */
const SAYS_FAILED =
  /\b[45]\.\d{1,3}\.\d{1,3}\b|\b55\d\b|address not found|(?:could(?:n'?t| not)|was(?:n'?t| not)) (?:be )?delivered|delivery (?:has )?failed|undeliverable|does not exist|user unknown|mailbox unavailable/i;

const plain = (html: string | null | undefined) => String(html ?? "").replace(/<[^>]+>/g, " ");

/** The addresses written in a To, Cc or Bcc value, lower case. */
export function addressesIn(...values: Array<string | null | undefined>): string[] {
  return Array.from(new Set(values.flatMap((v) => String(v ?? "").match(ANY_ADDRESS) ?? []).map((a) => a.toLowerCase())));
}

/** Whether it is worth looking further: from a mail system, or titled like its notices. */
export function looksLikeNotice(m: { fromEmail?: string | null; subject?: string | null }): boolean {
  return NOTICE_SENDER.test(String(m.fromEmail ?? "").trim().toLowerCase()) || NOTICE_SUBJECT.test(String(m.subject ?? "").trim().toLowerCase());
}

/**
 * Is this inbound email a delivery-failure notice? Null when it is not.
 *
 * `answersOurSend` says it quotes the Message-ID of an email we sent. Without
 * that, the notice must name the refused address in its own field: an
 * ordinary email that only mentions an address must never block it.
 */
export function detectBounceNotice(m: {
  fromEmail?: string | null;
  subject?: string | null;
  bodyText?: string | null;
  bodyHtml?: string | null;
  /** The X-Failed-Recipients header, when the source gives it. */
  failedRecipients?: string | null;
  answersOurSend?: boolean;
}): BounceNotice | null {
  if (!looksLikeNotice(m)) return null;
  const subject = String(m.subject ?? "").trim();
  const fromNotifier = NOTICE_SENDER.test(String(m.fromEmail ?? "").trim().toLowerCase());

  const body = m.bodyText?.trim() ? m.bodyText : plain(m.bodyHtml);
  // A receipt that it WAS delivered (or handed on) is laid out the same way.
  const action = body.match(/^\s*action\s*:\s*(\w+)/im)?.[1]?.toLowerCase();
  if (action && /^(delivered|relayed|expanded)$/.test(action)) return null;
  const status = body.match(/(?:status|smtp code)\s*:?\s*([245]\.\d{1,3}\.\d{1,3})/i)?.[1];
  if (!action && status?.startsWith("2")) return null;

  const named = body.match(NAMED_RECIPIENT)?.[1]?.toLowerCase()
    ?? (fromNotifier ? addressesIn(m.failedRecipients)[0] : undefined)
    ?? null;
  const recipient = named && !named.endsWith("@unipile.local") ? named : null;
  if (!recipient && !(fromNotifier && m.answersOurSend && SAYS_FAILED.test(`${subject} ${body}`))) return null;

  return {
    recipient,
    delayed: action ? action === "delayed" : /\bdelay(ed)?\b/i.test(subject),
    // 4.x is "not now" (a full mailbox, a server down), anything else is "no".
    bounceType: status?.startsWith("4") ? "soft" : "hard",
    message: `${subject || "(no subject)"} — ${body.replace(/\s+/g, " ").trim().slice(0, 256)}`,
  };
}

/**
 * Which addresses a notice blocks, and whether the person the email was TO is
 * the one it did not reach.
 */
export function addressesToBlock(
  recipient: string | null,
  sent: { toEmail?: string | null; cc?: string | null; bcc?: string | null } | null,
): { block: string[]; toFailed: boolean } {
  const to = addressesIn(sent?.toEmail);
  if (!recipient) return to.length === 1 ? { block: to, toFailed: true } : { block: [], toFailed: false };
  if (to.includes(recipient)) return { block: [recipient], toFailed: true };
  if (!to.length || addressesIn(sent?.cc, sent?.bcc).includes(recipient)) return { block: [recipient], toFailed: false };
  // Neither To nor a copy: the address we mailed passes its mail on to one that refuses it.
  return to.length === 1 ? { block: [to[0], recipient], toFailed: true } : { block: [recipient], toFailed: false };
}

/** How far back a notice that quotes no Message-ID may reach for the send it is about. */
const NOTICE_WINDOW_MS = 14 * 86_400_000;

type SentRow = { id: number; toEmail: string | null; cc: string | null; bcc: string | null; draftId: number | null; prospectQueueId: number | null; campaignId: number | null };
const SENT_COLUMNS = {
  id: emailLog.id, toEmail: emailLog.toEmail, cc: emailLog.cc, bcc: emailLog.bcc,
  draftId: emailLog.draftId, prospectQueueId: emailLog.prospectQueueId, campaignId: emailLog.campaignId,
};

/** The log row of the send a notice is about: by what it quotes, else the last email to the address it names. */
async function sentRowFor(db: Db, workspaceId: number, match: SentMatch, recipient: string | null, receivedAt: Date): Promise<SentRow | null> {
  const one = async (where: ReturnType<typeof and>) =>
    ((await db.select(SENT_COLUMNS).from(emailLog).where(where).orderBy(desc(emailLog.id)).limit(1))[0] as SentRow | undefined) ?? null;
  if (match.logId) return one(and(eq(emailLog.id, match.logId), eq(emailLog.workspaceId, workspaceId)));
  if (match.executionQueueId) return one(and(eq(emailLog.executionQueueId, match.executionQueueId), eq(emailLog.workspaceId, workspaceId)));
  if (match.draft?.id) return one(and(eq(emailLog.draftId, Number(match.draft.id)), eq(emailLog.workspaceId, workspaceId)));
  if (!recipient) return null;
  return one(and(
    eq(emailLog.workspaceId, workspaceId), eq(emailLog.toEmail, recipient), eq(emailLog.status, "sent"),
    gte(emailLog.sentAt, new Date(receivedAt.getTime() - NOTICE_WINDOW_MS)),
    lte(emailLog.sentAt, new Date(receivedAt.getTime() + 5 * 60_000)),
  ));
}

export type RecordedBounce = {
  addresses: string[];
  draftId: number | null;
  queue: { id: number; campaignId: number } | null;
};

/** File a notice as a bounce of the send it is about. Safe to run twice for one notice. */
export async function recordBounceNotice(
  db: Db,
  input: { workspaceId: number; notice: BounceNotice; match: SentMatch; receivedAt: Date; signalCampaign?: boolean },
): Promise<RecordedBounce> {
  const { workspaceId, notice, match, receivedAt } = input;
  const sent = await sentRowFor(db, workspaceId, match, notice.recipient, receivedAt);
  const draftId = Number(sent?.draftId ?? match.draft?.id ?? 0) || null;
  const queue = sent?.prospectQueueId && sent.campaignId
    ? { id: Number(sent.prospectQueueId), campaignId: Number(sent.campaignId) }
    : match.queue;
  // Filed as a notice, not a reply. If delivery then fails, another one says so.
  if (notice.delayed) return { addresses: [], draftId, queue };
  const { block, toFailed } = addressesToBlock(notice.recipient, sent ?? (match.draft ? { toEmail: match.draft.toEmail } : null));

  const { processBounceEvent } = await import("../emailTracking");
  for (const [i, email] of block.entries()) {
    // The send itself is marked once, and only when the person it was to is who it missed.
    const isSend = toFailed && i === 0;
    await processBounceEvent(db, {
      email, bounceType: notice.bounceType, message: notice.message, timestamp: receivedAt, workspaceId,
      send: isSend
        ? { draftId, logId: sent?.id ?? null, queue: input.signalCampaign === false ? null : queue }
        : sent || match.via ? { draftId: null, logId: null, queue: null } : undefined,
    });
  }
  return { addresses: block, draftId, queue };
}

/** Detect and file in one step, for a source that keeps no copy of the notice itself. */
export async function handleBounceNotice(
  db: Db,
  workspaceId: number,
  m: { fromEmail?: string | null; subject?: string | null; bodyText?: string | null; bodyHtml?: string | null; inReplyTo?: string | null; references?: string | null; receivedAt: Date },
): Promise<RecordedBounce | null> {
  if (!looksLikeNotice(m)) return null;
  const match = await matchSentByMessageId(db, workspaceId, referencedMessageIds(m.inReplyTo, m.references));
  const notice = detectBounceNotice({ ...m, answersOurSend: match.via !== null });
  return notice ? recordBounceNotice(db, { workspaceId, notice, match, receivedAt: m.receivedAt }) : null;
}
