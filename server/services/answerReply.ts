/**
 * answerReply.ts — answering a reply where it is read (2027-01-01).
 *
 * Inbox → Replies had a box for an answer and no way to send it: Copy, and a
 * link to the thread in the Mailbox tab. That tab lists a person's own
 * mailboxes, while most campaign email leaves from the workspace's shared
 * ones; there the link opened fifty emails that were not the one looked for.
 */
import { and, desc, eq, gt, inArray, isNull, ne, or } from "drizzle-orm";
import { emailLog, emailReplies, sendingAccounts, unipileAccounts, users } from "../../drizzle/schema";
import type { WritingMailbox } from "@shared/letterFields";
import type { getDb } from "../db";
import { normalizeSuppressionEmail } from "../unsubscribe";
import { ownMailboxes, sharedMailboxes } from "./mailboxChoice";
import { assertOutboundNotPausedFor, recipientAddresses } from "./outboundPause";
import { finishAnswerTasks } from "./questionTask";
import { genuineReplyScope, waitsForAnswer } from "./replyScope";
import { describeSuppression, findSuppression } from "./suppression";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

/** What an email somebody wrote or approved by hand is logged as. A campaign's or sequence's next step answers nobody. */
const BY_A_PERSON = ["mailbox", "crm", "ai_draft", "proposal"];

/** Everything an answer to this reply needs, or null where the Replies list has no such reply. READ ONLY. */
export async function answering(db: Db, o: { workspaceId: number; userId: number; replyId: number }) {
  const [reply] = await db.select({
    fromEmail: emailReplies.fromEmail, subject: emailReplies.subject, messageId: emailReplies.messageId, inReplyTo: emailReplies.inReplyTo,
    receivedAt: emailReplies.receivedAt, mailboxId: emailReplies.sendingAccountId,
  }).from(emailReplies)
    .where(and(eq(emailReplies.id, o.replyId), eq(emailReplies.workspaceId, o.workspaceId), genuineReplyScope())).limit(1);
  if (!reply) return null;
  const them = normalizeSuppressionEmail(reply.fromEmail) ?? reply.fromEmail;
  const [own, shared, [wroteTo], paused, stop, [answer]] = await Promise.all([
    ownMailboxes(db, o.workspaceId, o.userId),
    sharedMailboxes(db, o.workspaceId),
    db.select({ id: sendingAccounts.id, email: sendingAccounts.fromEmail, enabled: sendingAccounts.enabled, connected: sendingAccounts.unipileAccountId, holder: unipileAccounts.userId })
      .from(sendingAccounts)
      .leftJoin(unipileAccounts, and(eq(unipileAccounts.unipileAccountId, sendingAccounts.unipileAccountId), eq(unipileAccounts.workspaceId, sendingAccounts.workspaceId)))
      .where(and(eq(sendingAccounts.id, reply.mailboxId), eq(sendingAccounts.workspaceId, o.workspaceId))).limit(1),
    assertOutboundNotPausedFor(o.workspaceId, [reply.fromEmail]).then(() => null, (e: Error) => e.message),
    // By address, as the send itself asks: they wrote from this one.
    findSuppression(o.workspaceId, { email: reply.fromEmail }, "email", { domain: false }),
    db.select({ at: emailLog.sentAt, from: emailLog.fromEmail, by: users.name }).from(emailLog)
      .leftJoin(users, eq(users.id, emailLog.userId))
      .where(and(eq(emailLog.workspaceId, o.workspaceId), eq(emailLog.toEmail, them), eq(emailLog.status, "sent"), inArray(emailLog.source, BY_A_PERSON), gt(emailLog.sentAt, reply.receivedAt)))
      .orderBy(desc(emailLog.sentAt)).limit(1),
  ]);
  const usable: WritingMailbox[] = [
    ...own.map((m) => ({ id: m.id, email: m.fromEmail, own: true })),
    ...shared.map((m) => ({ id: m.id, email: m.fromEmail, own: false })),
  ];
  const same = usable.find((m) => m.id === reply.mailboxId);
  const mailboxes = same ? [same, ...usable.filter((m) => m !== same)] : usable;
  const subject = (reply.subject ?? "").trim();
  return {
    to: reply.fromEmail,
    subject: /^re:/i.test(subject) ? subject : `Re: ${subject}`.trim(),
    inReplyTo: reply.messageId || undefined,
    references: [reply.inReplyTo, reply.messageId].map((s) => (s ?? "").trim()).filter(Boolean).join(" ") || undefined,
    /** What a connected mailbox ties the answer to. Only the mailbox that has their email knows it. */
    threadId: same ? reply.messageId || undefined : undefined,
    /** The one they wrote to first, where the person may use it. */
    mailboxes,
    /** Why it isn't the mailbox they wrote to, or null. */
    instead: same ? null
      : !wroteTo ? "The mailbox they wrote to is no longer in Velocity."
        : !wroteTo.enabled ? `They wrote to ${wroteTo.email}, which is switched off.`
          : `They wrote to ${wroteTo.email}, a colleague's own mailbox.`,
    /** Their whole conversation is in the person's own Mailbox tab. */
    inOwnMailbox: !!same?.own,
    refused: paused ?? (stop ? `Velocity won't send to ${reply.fromEmail}: the ${describeSuppression(stop)}.` : null),
    /** The last email somebody here wrote to them since. */
    answered: answer ? { at: answer.at, by: answer.by, from: answer.from } : null,
  };
}

/**
 * Their replies have had their answer: they leave "Need an answer". Not an away
 * note, which waits for somebody to resume its sender, nor a request to be left
 * alone, which waits for the address to be put on the list. The tasks to
 * answer them are done with that.
 */
export async function markAnswered(db: Db, workspaceId: number, to: string): Promise<void> {
  const them = recipientAddresses([to]);
  if (!them.length) return;
  const ids = (await db.select({ id: emailReplies.id }).from(emailReplies)
    .where(and(eq(emailReplies.workspaceId, workspaceId), inArray(emailReplies.fromEmail, them), genuineReplyScope(), waitsForAnswer(),
      or(isNull(emailReplies.replyClass), ne(emailReplies.replyClass, "unsubscribe"))))).map((r) => r.id);
  if (!ids.length) return;
  const now = new Date();
  await db.update(emailReplies).set({ handledAt: now, handledBy: "user", readAt: now } as never)
    .where(and(eq(emailReplies.workspaceId, workspaceId), inArray(emailReplies.id, ids)));
  await finishAnswerTasks(db, workspaceId, "reply", ids);
}
