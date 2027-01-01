/**
 * Emails somebody sent from Outlook, Gmail or a phone, not from Velocity.
 *
 * Velocity's own records (email_log, email_drafts) hold what it sent itself.
 * A person who had been answered from Outlook was still "waiting on you", and
 * their company "going quiet" (2026-12-31).
 *
 * The mail service announces the mail a mailbox receives, and nothing it
 * sends: a webhook gets "mail_sent" only when it is asked for, and ours never
 * was. So each connected mailbox's Sent folder is read here every ten minutes
 * and kept beside its other mail (unipile_emails_cache): to whom and when,
 * never the subject or the text, which nothing here needs. The mailbox page
 * leaves these rows out (SENT_FOLDER_ROW). A mailbox read over IMAP is not
 * covered.
 */
import { and, desc, eq, gte, inArray, isNotNull, max, notInArray, type SQL } from "drizzle-orm";
import { sendingAccounts, unipileAccounts, unipileEmailsCache } from "../../drizzle/schema";
import { archivedWorkspaceIds } from "../_core/workspaceArchive";
import { getDb } from "../db";
import { listEmails, type UnipileEmail } from "../lib/unipile";
import { isDuplicateKeyError } from "./dbWriteError";
import { recordBridgedSendMessageId } from "./email/messageIds";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

/** How far back a newly connected mailbox is read: what relationship health looks at. */
export const SENT_LOOKBACK_DAYS = 60;
const PAGE = 100;
/** A first read stops here: the newest thousand. */
const MAX_PAGES = 10;
/** `lastEvent` of a row that says only to whom and when: not an email anyone can open. */
export const SENT_FOLDER_ROW = "sent_folder";
/** Read again each time, for mail that reaches the Sent folder late. */
const OVERLAP_MS = 6 * 3_600_000;

/** Sent by the mailbox while its owner was away: nobody answered. */
const AUTO_REPLY_SUBJECT = /^\s*(automatic reply|auto(matic)?[ -]?(reply|response)|out of (the )?office)\b/i;

/** Read what every connected mailbox has sent since last time. */
export async function syncSentMail(now = Date.now()): Promise<{ mailboxes: number; added: number; failed: number }> {
  const out = { mailboxes: 0, added: 0, failed: 0 };
  const db = await getDb();
  if (!db || !process.env.UNIPILE_API_KEY) return out;
  const boxes = await db.select({ workspaceId: sendingAccounts.workspaceId, accountId: unipileAccounts.unipileAccountId }).from(sendingAccounts)
    .innerJoin(unipileAccounts, and(eq(unipileAccounts.unipileAccountId, sendingAccounts.unipileAccountId), eq(unipileAccounts.workspaceId, sendingAccounts.workspaceId)))
    .where(and(isNotNull(sendingAccounts.unipileAccountId), notInArray(unipileAccounts.status, ["CREDENTIALS", "ERROR", "STOPPED"])));
  const archived = await archivedWorkspaceIds();
  const seen = new Set<string>();
  for (const box of boxes) {
    const key = `${box.workspaceId}|${box.accountId}`;
    if (seen.has(key) || archived.has(box.workspaceId)) continue;
    seen.add(key);
    try {
      out.added += await readSentFolder(db, box.workspaceId, box.accountId, now);
      out.mailboxes++;
    } catch (e) {
      out.failed++;
      console.error(`[SentMail] mailbox ${box.accountId} (workspace ${box.workspaceId}): ${String((e as Error)?.message ?? e).slice(0, 200)}`);
    }
  }
  return out;
}

async function readSentFolder(db: Db, workspaceId: number, accountId: string, now: number): Promise<number> {
  const ours = and(eq(unipileEmailsCache.workspaceId, workspaceId), eq(unipileEmailsCache.unipileAccountId, accountId));
  const [last] = await db.select({ at: max(unipileEmailsCache.emailDate) }).from(unipileEmailsCache).where(and(ours, eq(unipileEmailsCache.role, "sent")));
  const lookback = now - SENT_LOOKBACK_DAYS * 86_400_000;
  const after = new Date(Math.max(lookback, last?.at ? new Date(last.at).getTime() - OVERLAP_MS : 0)).toISOString();

  const mails: UnipileEmail[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await listEmails({ accountId, role: "sent", after, cursor, limit: PAGE, metaOnly: true });
    mails.push(...(res.items ?? []));
    cursor = res.cursor ?? undefined;
    if (!cursor || !res.items?.length) break;
  }

  // Oldest first: a failure half way leaves the newest unread, and the next read starts there.
  let added = 0;
  for (const m of mails.reverse()) {
    const at = new Date(m.date);
    // Asked for sent mail only; anything else would count as an answer.
    if (m.role && m.role !== "sent") continue;
    if (!m.id || !Number.isFinite(at.getTime()) || at.getTime() > now || AUTO_REPLY_SUBJECT.test(m.subject ?? "")) continue;
    const sent = { role: "sent", toJson: m.to_attendees ?? null, ccJson: m.cc_attendees ?? null, emailDate: at };
    const [kept] = await db.select({ id: unipileEmailsCache.id, role: unipileEmailsCache.role }).from(unipileEmailsCache).where(and(ours, eq(unipileEmailsCache.emailId, m.id))).limit(1);
    if (kept?.role === "sent") continue;
    if (kept) {
      await db.update(unipileEmailsCache).set(sent).where(eq(unipileEmailsCache.id, kept.id));
    } else {
      try {
        await db.insert(unipileEmailsCache).values({
          ...sent, workspaceId, unipileAccountId: accountId, emailId: m.id, threadId: m.thread_id?.slice(0, 200) ?? null,
          providerMessageId: m.message_id?.slice(0, 500) ?? null, fromEmail: m.from_attendee?.identifier?.slice(0, 320) ?? null,
          readDate: at, trackingId: m.tracking_id?.slice(0, 200) ?? null, lastEvent: SENT_FOLDER_ROW,
        });
      } catch (e) {
        if (!isDuplicateKeyError(e)) throw e;
        continue;
      }
    }
    added++;
    // One Velocity sent through this mailbox: its Message-ID, which a reply quotes (audit 2026-10-20, F5).
    if (m.tracking_id && m.message_id) await recordBridgedSendMessageId(db, workspaceId, m.tracking_id, m.message_id);
  }
  return added;
}

const addressesOf = (json: unknown): string[] =>
  (Array.isArray(json) ? json : []).map((a) => String((a as { identifier?: unknown } | null)?.identifier ?? "").trim().toLowerCase()).filter(Boolean);

/** Each email a connected mailbox in this workspace sent to one of these people, newest first. */
export async function sentFromMailboxes(db: Db, workspaceId: number, addresses: string[], since: Date): Promise<Array<{ to: string; at: Date }>> {
  const wanted = new Set(addresses.map((a) => a.trim().toLowerCase()).filter(Boolean));
  return wanted.size ? (await mailboxRecipients(db, workspaceId, since)).filter((m) => wanted.has(m.to)) : [];
}

/** The newest of what the mailboxes sent: no more than this is read. */
const MOST_READ = 5000;

/** Everybody a connected mailbox in this workspace wrote to, newest first. */
export async function mailboxRecipients(db: Db, workspaceId: number, since: Date): Promise<Array<{ to: string; at: Date }>> {
  const boxes = await db.select({ id: unipileAccounts.unipileAccountId }).from(unipileAccounts).where(eq(unipileAccounts.workspaceId, workspaceId));
  if (!boxes.length) return [];
  const ofTheseBoxes = [...new Set(boxes.map((b) => b.id))];
  const sent = (how: SQL) => db.select({ id: unipileEmailsCache.id, to: unipileEmailsCache.toJson, cc: unipileEmailsCache.ccJson, subject: unipileEmailsCache.subject, at: unipileEmailsCache.emailDate })
    .from(unipileEmailsCache)
    .where(and(eq(unipileEmailsCache.workspaceId, workspaceId), inArray(unipileEmailsCache.unipileAccountId, ofTheseBoxes), how, gte(unipileEmailsCache.emailDate, since)))
    .orderBy(desc(unipileEmailsCache.emailDate)).limit(MOST_READ);
  // Two questions, each with an index that ends in it (ix_uec_account_role_date,
  // ix_uec_account_event_date). Asked as one, "or", the database opened every
  // email the mailboxes hold: 1.4 seconds, up to three times for Home's card
  // (2027-01-01). Moved to another folder later, it is still one they sent.
  const found = await Promise.all([sent(eq(unipileEmailsCache.role, "sent")), sent(eq(unipileEmailsCache.lastEvent, "mail_sent"))]);
  const rows = [...new Map(found.flat().map((r) => [r.id, r])).values()]
    .sort((a, b) => (b.at?.getTime() ?? 0) - (a.at?.getTime() ?? 0)).slice(0, MOST_READ);
  return rows.flatMap((r) => !r.at || AUTO_REPLY_SUBJECT.test(String(r.subject ?? "")) ? []
    : [...new Set([...addressesOf(r.to), ...addressesOf(r.cc)])].map((to) => ({ to, at: r.at as Date })));
}
