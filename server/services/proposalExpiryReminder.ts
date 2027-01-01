/**
 * proposalExpiryReminder.ts — the email that tells a client their proposal is
 * about to expire (sweep 2026-12-12, item 13).
 *
 * It lived inside the daily follow-up job, behind that job's own early stop:
 * no proposal sitting unopened for two days, no reminder for anyone. And a
 * reminder that failed to send was logged as sent.
 *
 * Every hour, so it can meet each workspace's send window: a proposal out
 * with a client and due to expire within two days gets one reminder per
 * workspace day. One that fails is tried again the next hour and the
 * workspace is told once that day; one that MAY have gone is not repeated.
 */
import { and, eq, gt, gte, inArray, lte } from "drizzle-orm";
import { activities, notifications, proposals, workspaces } from "../../drizzle/schema";
import { escapeHtml } from "@shared/escapeHtml";
import { recordOwnerOrNotifyUser } from "../_core/activeMembers";
import { appUrl } from "../appUrl";
import { getDb } from "../db";
import { sendWorkspaceEmail } from "../emailDelivery";
import { isDefinitelyNotSent } from "./draftSend";
import { sendFromWorkspaceMailbox } from "./mailboxChoice";
import { archivedWorkspaceIds } from "../_core/workspaceArchive";
import { inSendWindow } from "./sendWindow";
import { describeSuppression, findSuppression } from "./suppression";
import { getWorkspaceTimezone, startOfLocalDay, workspaceDayKeyOf } from "./workspaceTimezone";

const REMIND_WITHIN_MS = 48 * 60 * 60_000;

export const REMINDER_SUBJECT = {
  sent: "Expiry reminder email sent",
  unsure: "Expiry reminder may not have arrived",
  failed: "Expiry reminder not sent",
} as const;

/** "today", "tomorrow" or "in 2 days", on the workspace's calendar. */
export function expiryCountdown(expiresAt: Date, tz: string, now: Date): string {
  const days = Math.round((Date.parse(workspaceDayKeyOf(tz, expiresAt)) - Date.parse(workspaceDayKeyOf(tz, now))) / 86_400_000);
  return days <= 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`;
}

type Due = typeof proposals.$inferSelect;

export function expiryReminderEmail(p: Pick<Due, "title" | "clientName" | "shareToken">, o: { workspaceName: string; countdown: string; expiresOn: string }) {
  const title = escapeHtml(p.title);
  const subject = `Reminder: "${p.title}" proposal expires ${o.countdown}`;
  const html = `
<div style="font-family:sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#111827">
  <div style="margin-bottom:24px">
    <span style="font-size:13px;font-weight:600;letter-spacing:0.05em;color:#14b8a6;text-transform:uppercase">${escapeHtml(o.workspaceName)}</span>
  </div>
  <div style="background:#fff7ed;border:1px solid #fed7aa;border-radius:8px;padding:16px;margin-bottom:20px">
    <p style="margin:0;font-weight:700;color:#c2410c;font-size:15px">⏰ Proposal expiring ${o.countdown}</p>
    <p style="margin:6px 0 0;color:#9a3412;font-size:13px">This proposal will expire on ${o.expiresOn}.</p>
  </div>
  <h2 style="margin:0 0 8px;font-size:18px;font-weight:700">Action required: ${title}</h2>
  <p style="margin:0 0 16px;color:#6b7280">Hi ${escapeHtml(p.clientName || "there")},</p>
  <p style="margin:0 0 16px;color:#374151">
    The proposal <strong>${title}</strong> is expiring ${o.countdown}.
    Please review and accept it before it closes.
  </p>
  <p style="margin:24px 0">
    <a href="${appUrl(`/p/${encodeURIComponent(p.shareToken ?? "")}`)}" style="display:inline-block;background:#0f766e;color:#ffffff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:600;font-size:15px">
      Review Proposal →
    </a>
  </p>
  <hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0">
  <p style="color:#9ca3af;font-size:12px">
    You are receiving this because a proposal was shared with you. If you have questions, please reply to this email.
  </p>
</div>`;
  return { subject, html };
}

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Outcome = { state: "sent" } | { state: "unsure" | "failed"; reason: string };

async function send(db: Db, p: Due, to: string, email: { subject: string; html: string }, workspaceName: string): Promise<Outcome> {
  const stopped = await findSuppression(p.workspaceId, { email: to }, "email", { domain: false });
  if (stopped) return { state: "failed", reason: `this person's ${describeSuppression(stopped)}` };
  const label = `Proposal #${p.id}`;
  try {
    const from = await sendFromWorkspaceMailbox(db, p.workspaceId, null, (mailbox) => ({
      fromEmail: mailbox.fromEmail,
      fromName: mailbox.fromName ?? (workspaceName || undefined),
      to,
      subject: email.subject,
      bodyHtml: email.html,
      logMeta: { source: "proposal", sourceLabel: label },
    }));
    if (from) return { state: "sent" };
  } catch (e) {
    return { state: isDefinitelyNotSent(e) ? "failed" : "unsure", reason: (e as Error).message ?? String(e) };
  }
  const r = await sendWorkspaceEmail(p.workspaceId, { to, subject: email.subject, html: email.html, logSource: "proposal", logLabel: label });
  return r.ok ? { state: "sent" } : { state: r.maybeSent ? "unsure" : "failed", reason: r.reason ?? "the email could not be sent" };
}

/** Send the reminders that are due. Returns how many went. */
export async function runProposalExpiryReminders(now = new Date()): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const due = await db.select().from(proposals).where(and(
    gt(proposals.expiresAt, now),
    lte(proposals.expiresAt, new Date(now.getTime() + REMIND_WITHIN_MS)),
    inArray(proposals.status, ["sent", "under_review"]),
  ));
  let sent = 0;
  const archivedWs = await archivedWorkspaceIds();
  for (const p of due) {
    if (archivedWs.has(p.workspaceId)) continue; // archived workspaces are frozen
    try {
      const to = p.clientEmail?.trim();
      if (!to || !p.shareToken || !p.expiresAt) continue;
      // An automatic email to a client: it waits for the send window and for a pause.
      if (!(await inSendWindow(p.workspaceId, now.getTime()))) continue;
      const tz = await getWorkspaceTimezone(p.workspaceId, now.getTime());
      const today = await db.select({ subject: activities.subject }).from(activities).where(and(
        eq(activities.workspaceId, p.workspaceId),
        eq(activities.relatedType, "proposal"),
        eq(activities.relatedId, p.id),
        inArray(activities.subject, Object.values(REMINDER_SUBJECT)),
        gte(activities.occurredAt, startOfLocalDay(tz, now)),
      ));
      if (today.some((a) => a.subject !== REMINDER_SUBJECT.failed)) continue;

      const [ws] = await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, p.workspaceId)).limit(1);
      const countdown = expiryCountdown(p.expiresAt, tz, now);
      const expiresOn = p.expiresAt.toLocaleDateString("en-US", { timeZone: tz, month: "long", day: "numeric", year: "numeric" });
      const workspaceName = ws?.name ?? "";
      const outcome = await send(db, p, to, expiryReminderEmail(p, { workspaceName, countdown, expiresOn }), workspaceName);
      if (outcome.state === "sent") sent++;
      // Tried again every hour; said once a day.
      if (outcome.state === "failed" && today.length > 0) continue;

      const body = outcome.state === "sent"
        ? `A reminder went to ${to}. The proposal expires ${countdown} (${expiresOn}).`
        : outcome.state === "unsure"
          ? `The reminder to ${to} may not have arrived, so it was not repeated: ${outcome.reason}`
          : `The reminder to ${to} was not sent: ${outcome.reason}. Velocity tries again every hour until the proposal expires on ${expiresOn}.`;
      await db.insert(activities).values({
        workspaceId: p.workspaceId,
        type: "system",
        relatedType: "proposal",
        relatedId: p.id,
        subject: REMINDER_SUBJECT[outcome.state],
        body,
        actorUserId: null,
        occurredAt: now,
      });
      // Its author's to chase, while they work here.
      const userId = await recordOwnerOrNotifyUser(p.workspaceId, p.createdBy);
      if (userId) {
        await db.insert(notifications).values({
          workspaceId: p.workspaceId,
          userId,
          kind: "system",
          title: `Proposal expiring ${countdown}: "${p.title}"`.slice(0, 240),
          body,
          relatedType: "proposal",
          relatedId: p.id,
        });
      }
    } catch (e) {
      console.error(`[ProposalExpiryReminder] proposal ${p.id} failed:`, e);
    }
  }
  return sent;
}
