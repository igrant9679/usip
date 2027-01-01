/**
 * inviteAnswers: what a prospect's calendar wrote back about our invite.
 *
 * Found 2026-12-31: every reply CommunityForce had waiting was a "Declined: …"
 * email, and each of those meetings still said "invited". meetingResponses asks
 * the owner's calendar for the answer, and some calendars never hand one over;
 * the email the prospect's calendar sent was read by nothing but the check that
 * keeps the autopilot from asking the same person again. So the meeting held
 * its time, and somebody who had accepted and then declined was still reminded.
 *
 * A yes settles it too (owner, 2026-12-31): the meeting is booked, as it is
 * when the calendar reports it, so its reminder goes out the day before.
 */
import { and, eq, gt, gte, inArray, isNotNull, like, or } from "drizzle-orm";
import { formatInZone } from "@shared/availability";
import type { InviteAnswer } from "@shared/inviteAnswer";
import { confirmedMeetingStatuses, remindableMeetingStatuses } from "@shared/meetingStatus";
import { emailReplies, meetings, notifications } from "../../drizzle/schema";
import { activeOwnerOrNull } from "../_core/activeMembers";
import { archivedWorkspaceIds } from "../_core/workspaceArchive";
import { getDb } from "../db";
import { affectedRowsOf } from "../_core/claim";
import { normalizeSuppressionEmail } from "../unsubscribe";
import { replyText } from "./emailText";
import { inviteAccepted } from "./meetingResponses";
import { calendarAnswer } from "./meetingStanding";
import { ownWords } from "./namedInReply";
import { getWorkspaceTimezone } from "./workspaceTimezone";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

/** Google's line above the invite it sends back, which is where a note stands. */
const SAYS_SO = /\bhas (?:accepted|declined|tentatively accepted|replied [^\n]{1,20} to) this invitation( with a note:)?/i;
/** The legal text a mail system puts under everything; Outlook sends an answer with nothing above it. */
const LEGAL = /^[ \t]*(?:confidentiality notice\b|(?:this|the information (?:contained )?in this) (?:electronic |e-?mail )?(?:message|e-?mail|communication|transmission)\b[^\n]{0,400}\b(?:intended|confidential|privileged))/im;

/** What they typed with their answer, without our invite, a quoted email or a legal footer. Null when that leaves nothing. */
export function answerNote(text: string | null | undefined): string | null {
  const t = ownWords(String(text ?? "")).trim();
  const tidy = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 500) || null;
  const says = SAYS_SO.exec(t);
  if (says) {
    if (!says[1]) return null;
    const rest = t.slice(says.index + says[0].length).trim();
    // Its closing quote ends the paragraph: one inside the note doesn't.
    const quoted = /^["“]([\s\S]*?)["”][ \t]*(?:\n[ \t]*\n|$)/.exec(rest);
    return tidy(quoted ? quoted[1] : rest.split(/\n[ \t]*\n/)[0]);
  }
  const legal = t.search(LEGAL);
  return tidy(legal >= 0 ? t.slice(0, legal) : t);
}

/** The answer an email is, or null for any other email. */
export function inviteAnswerOf(mail: { subject?: string | null; bodyText?: string | null; bodyHtml?: string | null }): InviteAnswer | null {
  const kind = calendarAnswer(mail.subject);
  return kind ? { kind, note: answerNote(replyText(mail)) } : null;
}

const plain = (s: string | null | undefined) => String(s ?? "").replace(/\s+/g, " ").trim().toLowerCase();

/** Is this answer about the meeting with this title? Google adds " @ Thu Oct 8 …" behind it, Outlook nothing. */
export function answersMeeting(subject: string | null | undefined, title: string | null | undefined): boolean {
  const about = plain(subject).replace(/^[a-z ]+: ?/, "").replace(/^(updated )?invitation: ?/, "");
  const t = plain(title);
  return !!t && (about === t || about.startsWith(`${t} @ `));
}

export type InviteAnswerShown = InviteAnswer & { meeting: { id: number; title: string; scheduledAt: Date | null; status: string } | null };

/** For the Inbox: which of these replies are calendar answers, and about which meeting. */
export async function inviteAnswersFor(
  db: Db, workspaceId: number,
  rows: Array<{ id: number; fromEmail: string; subject: string | null; bodyText: string | null; bodyHtml: string | null; receivedAt: Date }>,
): Promise<Map<number, InviteAnswerShown>> {
  const out = new Map<number, InviteAnswerShown>();
  const answers = rows.flatMap((r) => { const a = inviteAnswerOf(r); return a ? [{ r, a }] : []; });
  if (!answers.length) return out;
  const sent = await db.select({
    id: meetings.id, title: meetings.title, scheduledAt: meetings.scheduledAt, status: meetings.status, contactEmail: meetings.contactEmail, createdAt: meetings.createdAt,
  }).from(meetings).where(and(
    eq(meetings.workspaceId, workspaceId),
    eq(meetings.inviteSent, true),
    inArray(meetings.contactEmail, Array.from(new Set(answers.map(({ r }) => normalizeSuppressionEmail(r.fromEmail))))),
  ));
  for (const { r, a } of answers) {
    const m = sent
      .filter((x) => normalizeSuppressionEmail(x.contactEmail) === normalizeSuppressionEmail(r.fromEmail) && answersMeeting(r.subject, x.title) && +new Date(x.createdAt) <= +new Date(r.receivedAt))
      .sort((x, y) => +new Date(y.createdAt) - +new Date(x.createdAt))[0];
    out.set(r.id, { ...a, meeting: m ? { id: m.id, title: m.title, scheduledAt: m.scheduledAt, status: m.status } : null });
  }
  return out;
}

/**
 * What the invitees of these meetings answered by email. For the ones whose
 * time went by without the owner's calendar ever showing an answer: Past says
 * "Declined" rather than "No answer" where their calendar told us so. The
 * newest answer counts, for the meeting it is about.
 */
export async function emailedAnswersFor(
  db: Db, workspaceId: number, about: Array<{ id: number; contactEmail: string | null; createdAt: Date }>,
): Promise<Map<number, InviteAnswer["kind"]>> {
  const out = new Map<number, InviteAnswer["kind"]>();
  const emails = Array.from(new Set(about.map((m) => normalizeSuppressionEmail(m.contactEmail)).filter(Boolean)));
  if (!emails.length) return out;
  const mail = await db.select({ id: emailReplies.id, fromEmail: emailReplies.fromEmail, subject: emailReplies.subject, receivedAt: emailReplies.receivedAt })
    .from(emailReplies).where(and(
      eq(emailReplies.workspaceId, workspaceId),
      inArray(emailReplies.fromEmail, emails),
      gte(emailReplies.receivedAt, new Date(Math.min(...about.map((m) => +new Date(m.createdAt))))),
      or(like(emailReplies.subject, "Declined:%"), like(emailReplies.subject, "Accepted:%"), like(emailReplies.subject, "Tentative%")),
    ));
  const answers = await inviteAnswersFor(db, workspaceId, mail.map((r) => ({ ...r, bodyText: null, bodyHtml: null })));
  const wanted = new Set(about.map((m) => m.id));
  for (const r of [...mail].sort((a, b) => +new Date(a.receivedAt) - +new Date(b.receivedAt))) {
    const a = answers.get(r.id);
    if (a?.meeting && wanted.has(a.meeting.id)) out.set(a.meeting.id, a.kind);
  }
  return out;
}

/** An answer sent by a machine can be here before our own record of the invite is finished. */
const GRACE_MS = 2 * 60_000;

/**
 * Meetings still ahead whose invitee answered by email: a no marks them
 * declined, a yes to an open invite books them, as when the calendar says so.
 * Only by an answer newer than the last thing that happened to the meeting: an
 * answer to a time that has since been moved, or that somebody settled by phone
 * afterwards, is not one to this meeting. Every 15 minutes, and before
 * reminders go out. Sends nothing, and leaves the event on the owner's
 * calendar. Returns how many it settled.
 */
export async function settleEmailedAnswers(nowMs = Date.now()): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const open = await db.select({
    id: meetings.id, workspaceId: meetings.workspaceId, contactEmail: meetings.contactEmail, contactName: meetings.contactName, title: meetings.title,
    status: meetings.status, scheduledAt: meetings.scheduledAt, updatedAt: meetings.updatedAt, ownerUserId: meetings.ownerUserId,
  }).from(meetings).where(and(
    inArray(meetings.status, remindableMeetingStatuses()),
    eq(meetings.inviteSent, true),
    isNotNull(meetings.contactEmail),
    gt(meetings.scheduledAt, new Date(nowMs - 24 * 3_600_000)),
  ));
  if (!open.length) return 0;
  const archived = await archivedWorkspaceIds();
  let settled = 0;
  for (const workspaceId of Array.from(new Set(open.map((m) => m.workspaceId)))) {
    if (archived.has(workspaceId)) continue;
    const mine = open.filter((m) => m.workspaceId === workspaceId);
    try {
      const mail = await db.select({ fromEmail: emailReplies.fromEmail, subject: emailReplies.subject, receivedAt: emailReplies.receivedAt }).from(emailReplies).where(and(
        eq(emailReplies.workspaceId, workspaceId),
        inArray(emailReplies.fromEmail, Array.from(new Set(mine.map((m) => normalizeSuppressionEmail(m.contactEmail))))),
        gte(emailReplies.receivedAt, new Date(Math.min(...mine.map((m) => +new Date(m.updatedAt))) - GRACE_MS)),
        or(like(emailReplies.subject, "Declined:%"), like(emailReplies.subject, "Accepted:%"), like(emailReplies.subject, "Tentative%")),
      ));
      const about = (m: (typeof mine)[number]) => mail.filter((r) =>
        normalizeSuppressionEmail(r.fromEmail) === normalizeSuppressionEmail(m.contactEmail) && answersMeeting(r.subject, m.title));
      for (const m of mine) {
        const last = about(m).filter((r) => +new Date(r.receivedAt) >= +new Date(m.updatedAt) - GRACE_MS)
          .sort((a, b) => +new Date(b.receivedAt) - +new Date(a.receivedAt))[0];
        const answer = last ? calendarAnswer(last.subject) : null;
        // A yes to one that is booked already changes nothing; a maybe never does.
        if (!last || !(answer === "declined" || (answer === "accepted" && m.status === "invited"))) continue;
        // Two meetings ahead under one title: nothing says which one it is.
        if (mine.some((o) => o.id !== m.id && about(o).includes(last))) continue;
        const done = await db.update(meetings).set({ status: answer === "accepted" ? "scheduled" : "cancelled", attendeeResponse: answer, attendeeRespondedAt: new Date(last.receivedAt) } as never)
          .where(and(eq(meetings.id, m.id), eq(meetings.workspaceId, workspaceId), eq(meetings.status, m.status)));
        if (affectedRowsOf(done) !== 1) continue;
        settled++;
        if (answer === "accepted") { await inviteAccepted(db, workspaceId, m); continue; }
        // The email itself rings as every email does. A meeting that was booked is more than an email.
        const owner = (confirmedMeetingStatuses() as string[]).includes(m.status) ? await activeOwnerOrNull(workspaceId, m.ownerUserId) : null;
        if (owner) {
          const who = m.contactName || m.contactEmail;
          await db.insert(notifications).values({
            workspaceId, userId: owner, kind: "system",
            title: `Meeting declined: ${who}`.slice(0, 240),
            body: `${who} declined "${m.title}", booked for ${formatInZone(m.scheduledAt as Date, await getWorkspaceTimezone(workspaceId))}. The event stays on your calendar until you remove it.`,
            relatedType: "meeting", relatedId: m.id,
          } as never);
        }
      }
    } catch (e) {
      console.error(`[InviteAnswers] workspace ${workspaceId}:`, e instanceof Error ? e.message : String(e));
    }
  }
  return settled;
}
