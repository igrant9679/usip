/**
 * replyScope.ts — the ONE definition of a "genuine reply".
 *
 * `email_replies` is not "replies to our outbound": inboundReplyPoller inserts
 * a row for EVERY message in each synced mailbox, so most rows are ordinary
 * private correspondence (~75k in one workspace). A row is a genuine reply
 * only when it is linked to something Velocity sent:
 *
 *   - `draftId`     — matched to an inbox/sequence draft (the original tier)
 *   - `campaignId`  — matched to an ARE campaign enrollment (migration 0174;
 *                     stamped by the poller from the prospect-queue match it
 *                     always performed but never persisted)
 *   - `answersLogId` — answers an email one of us sent by hand, or a proposal
 *                     or meeting email, from a mailbox the workspace shares
 *                     (migration 0486). Rates stay a campaign's or a
 *                     sequence's own: they join on the two above. An answer to
 *                     somebody's own connected mailbox is theirs alone, and
 *                     has none of the three.
 *
 * Before this existed, every surface picked its own scope and they all
 * disagreed (owner report 2026-08-28): Conversations and Home said 0 while
 * the Emails tab said 74,943, and a genuine campaign reply was viewable
 * NOWHERE — the ARE engine reacted to it, but the stored row matched no
 * surface's filter. Every count or listing over this table must use this
 * scope; a new linkage tier gets added HERE, not inline at a call site.
 */
import { and, eq, inArray, isNotNull, isNull, ne, notInArray, or, sql, type SQL } from "drizzle-orm";
import { emailReplies, unipileInvites, unipileMessages } from "../../drizzle/schema";
import { AUTOMATIC_SUBJECT } from "../../shared/automaticReply";
import type { getDb } from "../db";

/**
 * What a delivery-failure notice is filed as (services/bounceNotice.ts). It is
 * linked to the send it is about, exactly as a reply is, and it is not a
 * reply: nobody answered. The row is kept so the message is not read again.
 */
export const BOUNCE_REPLY_CLASS = "bounce";

/** Drizzle condition: this row is a message from someone, not a bounce. Every read of email_replies that does not use genuineReplyScope needs it. */
export function notABounce(): SQL {
  return or(isNull(emailReplies.replyClass), ne(emailReplies.replyClass, BOUNCE_REPLY_CLASS))!;
}

/**
 * Drizzle condition: not the second copy of an email that is already here. The
 * mail service can announce one email twice in the same instant, and both were
 * stored until 2026-12-31 (migrations 0478 and 0479). Beside notABounce() in
 * every read that lists or counts emails; genuineReplyScope() has it.
 */
export function notACopy(): SQL {
  return isNull(emailReplies.copyOf);
}

/** Drizzle condition: this row answers something we sent. */
export function genuineReplyScope(): SQL {
  return and(or(isNotNull(emailReplies.draftId), isNotNull(emailReplies.campaignId), isNotNull(emailReplies.answersLogId)), notABounce(), notACopy())!;
}

/** What the classifier calls an auto-responder's message. */
export const AUTO_REPLY_CLASS = "out_of_office";

/**
 * Drizzle condition: not filed as an away note. Where it is decided who is
 * written to again and what still waits for somebody: an automatic "I have
 * left, write to Dana Reyes" is no away note, and it has to be dealt with.
 */
export function notAnAwayNote(): SQL {
  return or(isNull(emailReplies.replyClass), ne(emailReplies.replyClass, AUTO_REPLY_CLASS))!;
}

/**
 * What only a person can have meant: "I have retired, but yes, let us talk" is
 * their answer, whatever else it says.
 */
const THEIR_OWN_WORD = ["willing_to_meet", "follow_up_question", "not_interested"];

/**
 * Does this reply only say that they no longer work there? Nobody answered
 * then (owner, 2027-01-02). "I'm not the right person, try Dana" is filed under
 * the same class and is an answer: the words decide (services/leaverNotices).
 */
export const onlySaysTheyLeft = (r: { saysLeft?: boolean | null; replyClass?: string | null }): boolean =>
  !!r.saysLeft && !THEIR_OWN_WORD.includes(r.replyClass ?? "");

/**
 * Drizzle condition: the person answered, not their mail program. Goes beside
 * genuineReplyScope() wherever replies are a rate or a score: the
 * auto-responder answered, the person did not. Lists of replies, and the
 * counts above them, keep the message so it can still be read.
 *
 * By its subject too (2027-01-02): one nobody has sorted yet, and one sorted
 * as "has left" or as a referral, counted as the person's answer. And not when
 * all it says is that they have left: onlySaysTheyLeft() in SQL.
 */
export function notAnAutoReply(): SQL {
  return and(
    notAnAwayNote(),
    or(isNull(emailReplies.subject), sql`lower(${emailReplies.subject}) not regexp ${AUTOMATIC_SUBJECT}`),
    or(isNull(emailReplies.saysLeft), eq(emailReplies.saysLeft, false), inArray(emailReplies.replyClass, THEIR_OWN_WORD)),
  )!;
}

/** Drizzle condition: nobody answered with it. The other side of notAnAutoReply(). */
function anAutoReply(): SQL {
  return or(
    eq(emailReplies.replyClass, AUTO_REPLY_CLASS),
    sql`lower(${emailReplies.subject}) regexp ${AUTOMATIC_SUBJECT}`,
    and(eq(emailReplies.saysLeft, true), or(isNull(emailReplies.replyClass), notInArray(emailReplies.replyClass, THEIR_OWN_WORD))),
  )!;
}

/**
 * Drizzle condition: a reply that waits for an answer. Seven of the eleven
 * "replies to answer" on Home were away notes (2026-12-31): there is nobody to
 * answer, so they are counted apart, by awayNoteWaiting().
 */
export function waitsForAnswer(): SQL {
  return and(isNull(emailReplies.handledAt), notAnAwayNote())!;
}

/** Drizzle condition: an away note nobody has dealt with. Its sender carries on when somebody resumes them. */
export function awayNoteWaiting(): SQL {
  return and(isNull(emailReplies.handledAt), eq(emailReplies.replyClass, AUTO_REPLY_CLASS))!;
}

/**
 * The campaign people whose every email reply on record is an automatic one,
 * or only says that they have left.
 * are_signal_log keeps one `email_reply` row per message and no class, so a
 * report that counts that signal leaves these people out: the rule
 * research/results.ts applies one person at a time.
 */
export async function autoReplyOnlyPeople(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  workspaceId: number,
  campaignId?: number | null,
): Promise<number[]> {
  const repliers = (...more: SQL[]) => db.select({ pq: emailReplies.prospectQueueId }).from(emailReplies)
    .where(and(
      eq(emailReplies.workspaceId, workspaceId),
      isNotNull(emailReplies.campaignId),
      isNotNull(emailReplies.prospectQueueId),
      ...(campaignId ? [eq(emailReplies.campaignId, campaignId)] : []),
      ...more,
    ))
    .groupBy(emailReplies.prospectQueueId);
  const auto = (await repliers(anAutoReply())).map((r) => Number(r.pq));
  if (auto.length === 0) return [];
  const spoke = new Set((await repliers(inArray(emailReplies.prospectQueueId, auto), genuineReplyScope(), notAnAutoReply())).map((r) => Number(r.pq)));
  return auto.filter((id) => !spoke.has(id));
}

/** The same scope as a raw-SQL fragment, for hand-built queries (trend7d). */
export const GENUINE_REPLY_SQL = "((`draftId` IS NOT NULL OR `campaignId` IS NOT NULL OR `answersLogId` IS NOT NULL) AND (`replyClass` IS NULL OR `replyClass` <> 'bounce') AND `copyOf` IS NULL)";

/* ── The social half of the same idea ──────────────────────────────────────
 *
 * `unipile_messages` had the email table's problem and no scope at all: the
 * messaging webhook stores EVERY inbound DM and handed each one straight to
 * the classifier. So a recruiter's cold LinkedIn message was classified, it
 * inflated every social reply counter, and — worst — a "willing to meet" one
 * got the rep's booking link DM'd back to a total stranger in auto mode
 * (2026-09-20). That is the same failure this file's email half exists to
 * prevent, recreated on the other channel.
 *
 * An inbound social message is a genuine reply only when WE opened the
 * conversation. Three facts, all rows we already write:
 *   chat      — we sent something in this chat
 *   recipient — we DM'd this provider id from this workspace
 *   invite    — we sent this provider id a connection request
 *
 * DERIVED, never stamped on the row. A conversation can BECOME ours after the
 * message lands (they DM'd first, the rep replies by hand; a LinkedIn webhook
 * arrives out of order), and a column written at insert time is frozen wrong
 * in exactly that case. Derived also means nothing to backfill.
 */
const SOCIAL_SCOPE = sql`(
  exists (select 1 from \`unipile_messages\` o
           where o.\`workspaceId\` = \`unipile_messages\`.\`workspaceId\`
             and o.\`direction\` = 'outbound'
             and o.\`chatId\` = \`unipile_messages\`.\`chatId\`)
  or (\`unipile_messages\`.\`senderProviderId\` is not null
      and \`unipile_messages\`.\`senderProviderId\` <> ''
      and exists (select 1 from \`unipile_messages\` o2
                   where o2.\`workspaceId\` = \`unipile_messages\`.\`workspaceId\`
                     and o2.\`direction\` = 'outbound'
                     and o2.\`recipientProviderId\` = \`unipile_messages\`.\`senderProviderId\`))
  or (\`unipile_messages\`.\`senderProviderId\` is not null
      and \`unipile_messages\`.\`senderProviderId\` <> ''
      and exists (select 1 from \`unipile_invites\` v
                   where v.\`workspaceId\` = \`unipile_messages\`.\`workspaceId\`
                     and v.\`recipientProviderId\` = \`unipile_messages\`.\`senderProviderId\`))
)`;

/** Drizzle condition: this inbound DM answers outreach we started. */
export function genuineSocialReplyScope(): SQL {
  return SOCIAL_SCOPE;
}

/**
 * Its complement — the "Not our outreach" view. Visible, never counted, never
 * acted on. Strangers do not vanish from Conversations; they just stop being
 * treated as replies. Every term is an EXISTS, so this is a true complement
 * rather than a three-valued one.
 */
export function notOurOutreachScope(): SQL {
  return sql`not ${SOCIAL_SCOPE}`;
}

export type SocialOutreachTier = "chat" | "recipient" | "invite";
export interface SocialOutreach {
  tier: SocialOutreachTier | null;
  linkedContactId: number | null;
  linkedLeadId: number | null;
}
const NO_OUTREACH: SocialOutreach = { tier: null, linkedContactId: null, linkedLeadId: null };

/**
 * Decide, ONCE at webhook time, whether we started this conversation — and
 * carry back the CRM linkage of the outbound row that proves it, because the
 * inbound row never sets linkedContactId/linkedLeadId and a meeting proposal
 * filed against nothing is a proposal nobody can act on.
 *
 * Fails CLOSED. This value gates a SEND; a transient DB error must never read
 * as "yes, we know them". The read surfaces do not use it — they evaluate
 * genuineSocialReplyScope() inside their own query, where an error cannot
 * silently hide a real reply.
 */
export async function resolveSocialOutreachScope(
  db: any,
  input: { workspaceId: number; chatId: string; senderProviderId: string | null },
): Promise<SocialOutreach> {
  try {
    if (input.chatId) {
      const [ours] = await db
        .select({ c: unipileMessages.linkedContactId, l: unipileMessages.linkedLeadId })
        .from(unipileMessages)
        .where(and(
          eq(unipileMessages.workspaceId, input.workspaceId),
          eq(unipileMessages.chatId, input.chatId),
          eq(unipileMessages.direction, "outbound"),
        ))
        .limit(1);
      if (ours) return { tier: "chat", linkedContactId: ours.c ?? null, linkedLeadId: ours.l ?? null };
    }
    const pid = (input.senderProviderId ?? "").trim();
    if (!pid) return NO_OUTREACH;

    const [dm] = await db
      .select({ c: unipileMessages.linkedContactId, l: unipileMessages.linkedLeadId })
      .from(unipileMessages)
      .where(and(
        eq(unipileMessages.workspaceId, input.workspaceId),
        eq(unipileMessages.direction, "outbound"),
        eq(unipileMessages.recipientProviderId, pid),
      ))
      .limit(1);
    if (dm) return { tier: "recipient", linkedContactId: dm.c ?? null, linkedLeadId: dm.l ?? null };

    const [inv] = await db
      .select({ c: unipileInvites.linkedContactId, l: unipileInvites.linkedLeadId })
      .from(unipileInvites)
      .where(and(
        eq(unipileInvites.workspaceId, input.workspaceId),
        eq(unipileInvites.recipientProviderId, pid),
      ))
      .limit(1);
    if (inv) return { tier: "invite", linkedContactId: inv.c ?? null, linkedLeadId: inv.l ?? null };
  } catch (e) {
    console.error("[replyScope] social outreach resolve failed:", e);
  }
  return NO_OUTREACH;
}

/**
 * May the autopilot SEND to them? Only where we actually messaged first.
 *
 * An accepted connection request is enough to classify and to file a task, but
 * not enough to auto-DM a booking link: we have never written to that person,
 * so an unprompted calendar link from us is the cold-outreach move this scope
 * exists to refuse.
 */
export function socialAutopilotMaySend(tier: string | null | undefined): boolean {
  return tier === "chat" || tier === "recipient";
}
