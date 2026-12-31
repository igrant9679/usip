/**
 * sharedInbox.ts — whose an email is, in the inbox of a mailbox that several
 * workspaces send from (owner, 2026-12-31: "give me the ability to share
 * Mailboxes with any workspace").
 *
 * Velocity reads that inbox once, with the lender's sign-in (the reply
 * poller). Everybody's answers arrive in it, so each is filed where the email
 * it answers was sent from:
 *
 *   1. by the Message-ID it names, in the send log;
 *   2. failing that, with the workspace that last wrote to this person from
 *      this mailbox: an answer written as a new email, an invite's answer, or
 *      a delivery failure, which is about the address it names;
 *   3. anything else is the lender's, as it always was.
 *
 * A share that ended counts as well (`workspace_mailbox_past_shares`): what
 * the borrower sent before is still answered, and those answers are its own.
 */
import { and, desc, eq, gte, inArray } from "drizzle-orm";
import { emailLog, workspaceMailboxPastShares } from "../../drizzle/schema";
import type { getDb } from "../db";
import { detectBounceNotice } from "./bounceNotice";
import { messageIdCandidates } from "./email/messageIds";
import { isMissingTable, otherRowsOf, type MailboxRow } from "./lentMailboxes";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

/** How far back "last wrote to this person" goes. */
const WROTE_WITHIN_MS = 90 * 86_400_000;

/** Everyone who sends or sent from this mailbox, its own workspace first. One row when it was never shared. */
export async function inboxRowsOf(db: Db, account: { id: number; workspaceId: number }): Promise<MailboxRow[]> {
  const now = (await otherRowsOf([account.id])).get(account.id) ?? [];
  let past: MailboxRow[] = [];
  try {
    past = await db.select({ workspaceId: workspaceMailboxPastShares.targetWorkspaceId, accountId: workspaceMailboxPastShares.targetAccountId })
      .from(workspaceMailboxPastShares)
      .where(and(eq(workspaceMailboxPastShares.ownerWorkspaceId, account.workspaceId), eq(workspaceMailboxPastShares.ownerAccountId, account.id)));
  } catch (e) {
    // The table arrives a few seconds after a release starts serving.
    if (!isMissingTable(e)) throw e;
  }
  return [{ workspaceId: account.workspaceId, accountId: account.id }, ...now, ...past];
}

export type InboxEmail = {
  /** The Message-IDs it names, the one it answers first. */
  ids: string[];
  fromEmail: string;
  subject?: string | null;
  bodyText?: string | null;
  bodyHtml?: string | null;
  failedRecipients?: string | null;
};

/** The workspace an email in this inbox belongs to, and its own row for the mailbox. */
export async function whoseEmail(db: Db, rows: MailboxRow[], m: InboxEmail, now = Date.now()): Promise<MailboxRow> {
  const lender = rows[0]!;
  if (rows.length === 1) return lender;
  // The first row of a workspace: the mailbox it has now, before one it had.
  const rowOf = (workspaceId: number) => rows.find((r) => r.workspaceId === workspaceId) ?? lender;
  const everyone = Array.from(new Set(rows.map((r) => r.workspaceId)));

  const ids = messageIdCandidates(m.ids);
  if (ids.length > 0) {
    const [sent] = await db.select({ workspaceId: emailLog.workspaceId }).from(emailLog)
      .where(and(inArray(emailLog.workspaceId, everyone), inArray(emailLog.rfcMessageId, ids)))
      .orderBy(desc(emailLog.id)).limit(1);
    if (sent) return rowOf(sent.workspaceId);
  }

  const person = (detectBounceNotice(m)?.recipient ?? m.fromEmail).trim();
  if (!person) return lender;
  const [last] = await db.select({ workspaceId: emailLog.workspaceId }).from(emailLog)
    .where(and(
      inArray(emailLog.workspaceId, everyone), inArray(emailLog.sendingAccountId, rows.map((r) => r.accountId)),
      eq(emailLog.toEmail, person), eq(emailLog.status, "sent"), gte(emailLog.sentAt, new Date(now - WROTE_WITHIN_MS)),
    ))
    .orderBy(desc(emailLog.id)).limit(1);
  return last ? rowOf(last.workspaceId) : lender;
}
