/**
 * "I no longer work there" is no answer (owner, 2027-01-02).
 *
 * Nobody there answered: most of these are sent by a mail program, without
 * "Automatic reply" in the subject. Whether an email says so is read from its
 * words once (namedInReply.saysItsSenderLeft) and kept in `email_replies.saysLeft`,
 * because the counts go over too many emails to read each one again. What the
 * mark means for a count is services/replyScope's to say.
 *
 * Emails are marked as they arrive (inboundReplyPoller). Those that arrived
 * before, or whose sender joined People later, are marked here at startup.
 */
import { and, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";
import { emailReplies, prospects, workspaces } from "../../drizzle/schema";
import { getDb } from "../db";
import { saysItsSenderLeft } from "./namedInReply";
import { noteLeaver } from "./referralHandler";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
const PAGE = 100;

/**
 * Mark one workspace's emails that haven't been looked at: answers to what we
 * sent, and whatever came from somebody in People. Everybody else's mail is in
 * no count. An answer that says they left also sets their address aside, as it
 * does on arrival: no longer counted as an answer, they would otherwise stand
 * among the people to write to again.
 */
export async function markLeaverNotices(db: Db, workspaceId: number): Promise<{ read: number; left: number }> {
  const unread = and(eq(emailReplies.workspaceId, workspaceId), isNull(emailReplies.saysLeft));
  // Which ones first, and their texts a page at a time: most of a mailbox is neither.
  const answers = new Set((await db.select({ id: emailReplies.id }).from(emailReplies)
    .where(and(unread, or(isNotNull(emailReplies.draftId), isNotNull(emailReplies.campaignId), isNotNull(emailReplies.answersLogId))))).map((r) => r.id));
  const fromPeople = await db.select({ id: emailReplies.id }).from(emailReplies)
    .innerJoin(prospects, and(eq(prospects.workspaceId, emailReplies.workspaceId), eq(prospects.email, emailReplies.fromEmail))).where(unread);
  const ids = [...new Set([...answers, ...fromPeople.map((r) => r.id)])].sort((x, y) => x - y);
  const done = { read: 0, left: 0 };
  for (let i = 0; i < ids.length; i += PAGE) {
    const emails = await db.select().from(emailReplies).where(and(eq(emailReplies.workspaceId, workspaceId), inArray(emailReplies.id, ids.slice(i, i + PAGE))));
    const left = emails.filter(saysItsSenderLeft);
    // Before the mark: if this stops halfway, the next start finds them again.
    for (const r of left) if (answers.has(r.id)) await noteLeaver(workspaceId, r);
    for (const mark of [true, false]) {
      const these = emails.filter((r) => left.includes(r) === mark).map((r) => r.id);
      if (these.length) await db.update(emailReplies).set({ saysLeft: mark }).where(and(eq(emailReplies.workspaceId, workspaceId), inArray(emailReplies.id, these)));
    }
    done.read += emails.length; done.left += left.length;
  }
  return done;
}

/** Every workspace, once at startup. Never throws. */
export async function markAllLeaverNotices(): Promise<void> {
  const db = await getDb().catch(() => null);
  if (!db) return;
  const all = await db.select({ id: workspaces.id }).from(workspaces).where(isNull(workspaces.archivedAt)).catch(() => []);
  for (const w of all) {
    try {
      const r = await markLeaverNotices(db, w.id);
      if (r.read) console.log(`[LeaverNotices] ws=${w.id}: ${r.read} emails read, ${r.left} say their sender has left`);
    } catch (e) {
      console.error(`[LeaverNotices] ws=${w.id} failed:`, e instanceof Error ? e.message : e);
    }
  }
}
