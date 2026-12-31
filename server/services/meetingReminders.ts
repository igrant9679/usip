/**
 * Meeting reminders — autonomous no-show reduction.
 *
 * A booked meeting only becomes a sales call if the prospect shows up. This
 * cron scans upcoming booked meetings and emails the attendee a single reminder
 * in the 1–24h-before window, including the join link and a one-click reschedule
 * link (the rep's self-serve booking page) so a conflict becomes a rebook rather
 * than a no-show. Fully hands-off; best-effort (never throws).
 *
 * Delivery uses the workspace transactional SMTP (sendWorkspaceEmail). If a
 * workspace has no SMTP configured we skip WITHOUT stamping, so reminders begin
 * flowing once they set it up; any other outcome stamps reminderSentAt so a
 * reminder is sent at most once.
 */
import { and, eq, gte, inArray, isNull, lte } from "drizzle-orm";
import { inSendWindow } from "./sendWindow";
import { getDb } from "../db";
import { meetings } from "../../drizzle/schema";
import { sendWorkspaceEmail } from "../emailDelivery";
import { resolveBookingUrl } from "../mergeVars";
import { escapeHtml } from "@shared/escapeHtml";
import { printableName } from "@shared/fieldHygiene";
import { confirmedMeetingStatuses } from "@shared/meetingStatus";
import { formatInZone } from "@shared/availability";
import { getWorkspaceTimezone } from "./workspaceTimezone";
import { findSuppression } from "./suppression";
import { makeUnsubscribeUrl, unsubscribeHeaders } from "../unsubscribe";
import { appBaseUrl } from "../appUrl";
import { settleEmailedAnswers } from "./inviteAnswers";

/**
 * ⚠️ BEHAVIOUR CHANGE: `rescheduled` was missing, so a meeting the attendee
 * MOVED got no reminder — while the time they moved away from had already had
 * one. Reminders now go out for rescheduled meetings too. `proposed` stays
 * excluded on purpose; see @shared/meetingStatus.
 *
 * And `invited` is excluded since 2026-09-24 (owner ask: "Hold reminders
 * until the prospect accepts"): an invite nobody has accepted gets no
 * reminder. It becomes `scheduled` when the attendee accepts
 * (services/meetingResponses), and the reminder follows then.
 */
const REMINDER_STATUSES = confirmedMeetingStatuses();

/**
 * The time in the WORKSPACE's zone, with the zone named (audit 2026-10-20,
 * O30). It was always UTC: a 9am New York meeting read "1:00 PM UTC" in the
 * reminder, while the invite and the booking page said 9am. There is still no
 * attendee zone on file; the workspace's is the one every other meeting
 * message uses (proposals, the booking notification).
 */
function fmtWhen(d: Date, timezone: string): string {
  return formatInZone(d, timezone);
}

const esc = escapeHtml; // one escaper — @shared/escapeHtml

/**
 * Send due pre-meeting reminders across all workspaces. Returns how many were
 * sent. Safe to run on an hourly cron.
 */
const stampReminded = (db: NonNullable<Awaited<ReturnType<typeof getDb>>>, m: { id: number; updatedAt: Date }) =>
  // Not a change to the meeting: the invite's answers are read from when it was
  // last changed (services/inviteAnswers), and a decline sent before the
  // reminder, but synced after it, was passed over.
  db.update(meetings).set({ reminderSentAt: new Date(), updatedAt: m.updatedAt } as never).where(eq(meetings.id, m.id));

export async function sendDueMeetingReminders(): Promise<{ sent: number; considered: number }> {
  const db = await getDb();
  if (!db) return { sent: 0, considered: 0 };

  // Somebody who declined by email ten minutes ago gets no reminder, and somebody who accepted does.
  await settleEmailedAnswers().catch((e) => console.error("[MeetingReminders] reading answers failed:", (e as Error).message));

  const now = new Date();
  const minLead = new Date(now.getTime() + 60 * 60 * 1000);       // ≥1h away
  const windowEnd = new Date(now.getTime() + 24 * 60 * 60 * 1000); // ≤24h away

  const due = await db
    .select()
    .from(meetings)
    .where(and(
      inArray(meetings.status, REMINDER_STATUSES),
      isNull(meetings.reminderSentAt),
      gte(meetings.scheduledAt, minLead),
      lte(meetings.scheduledAt, windowEnd),
    ))
    .limit(300);

  // Archived workspaces are frozen (2026-08-12) — this was the ONE cron in
  // the meetings area still mailing external prospects from archived
  // workspaces (audit 2026-09-20).
  const { archivedWorkspaceIds } = await import("../_core/workspaceArchive");
  const archivedWs = await archivedWorkspaceIds();
  const live = due.filter((m) => !archivedWs.has(m.workspaceId));

  let sent = 0;
  for (const m of live) {
    if (!m.contactEmail || !m.scheduledAt) continue;
    // The workspace send window (owner ask 2026-09-25, see @shared/sendWindow). Left unstamped, so the first hourly
    // tick inside the window (still 1–24h before the meeting) sends it.
    if (!(await inSendWindow(m.workspaceId))) continue;
    /**
     * Suppression (audit O30). Invites have checked it since 2026-10-06 and
     * reminders never did, so someone who unsubscribed after booking was still
     * reminded. The ONE check, both lists. Stamped, so it is asked once; a
     * failed check sends nothing and is asked again next hour.
     */
    let suppressed: boolean;
    try {
      suppressed = !!(await findSuppression(m.workspaceId, { email: m.contactEmail }, "email"));
    } catch (e) {
      console.error(`[MeetingReminders] suppression check failed for meeting ${m.id}:`, (e as Error).message);
      continue;
    }
    if (suppressed) {
      try {
        await stampReminded(db, m);
      } catch (e) {
        console.error(`[MeetingReminders] stamp failed for meeting ${m.id}:`, (e as Error).message);
      }
      continue;
    }
    const when = fmtWhen(m.scheduledAt as Date, await getWorkspaceTimezone(m.workspaceId));
    const name = printableName(m.contactName) || "there";

    let bookingUrl = "";
    try { bookingUrl = await resolveBookingUrl(m.workspaceId, m.ownerUserId); } catch { /* best-effort */ }

    const joinLine = m.meetingUrl
      ? `<p><a href="${esc(m.meetingUrl)}">Join the meeting</a></p>`
      : "";
    const rescheduleLine = bookingUrl
      ? `<p style="color:#6b7280;font-size:13px">Need a different time? <a href="${esc(bookingUrl)}">Reschedule here</a>.</p>`
      : "";
    // An opt-out on every reminder (audit O30), as the proposal email has:
    // a link in the body and the RFC 8058 List-Unsubscribe pair.
    const base = appBaseUrl();
    const unsubscribeUrl = makeUnsubscribeUrl(base, m.workspaceId, m.contactEmail);
    const html =
      `<p>Hi ${esc(name)},</p>` +
      `<p>A quick reminder about our meeting <strong>${esc(m.title)}</strong> on <strong>${esc(when)}</strong>.</p>` +
      joinLine +
      `<p>Looking forward to speaking with you.</p>` +
      rescheduleLine +
      `<p style="margin:32px 0 0;color:#9ca3af;font-size:11px;text-align:center">Don't want these emails? <a href="${esc(unsubscribeUrl)}" style="color:#9ca3af">Unsubscribe</a></p>`;

    const res = await sendWorkspaceEmail(m.workspaceId, {
      to: m.contactEmail,
      subject: `Reminder: ${m.title} — ${when}`,
      html,
      headers: unsubscribeHeaders(base, m.workspaceId, m.contactEmail),
    });

    // Skip (leave unstamped) only when the workspace simply has no delivery set
    // up, so reminders start once configured. Any other result is one-and-done.
    const notConfigured = !res.ok && /no smtp config|disabled|incomplete/i.test(res.reason ?? "");
    if (notConfigured) continue;

    try {
      await stampReminded(db, m);
    } catch (e) {
      console.error(`[MeetingReminders] stamp failed for meeting ${m.id}:`, (e as Error).message);
    }
    if (res.ok) sent++;
  }

  if (sent > 0) console.log(`[MeetingReminders] sent ${sent}/${due.length} reminder(s)`);
  return { sent, considered: due.length };
}
