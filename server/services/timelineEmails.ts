/**
 * timelineEmails.ts — the campaign emails one person was sent, as rows of
 * their timeline (2026-12-31). READ ONLY.
 *
 * A campaign writes each send to `email_log` and nothing to `activities`, so
 * somebody written to twice read "No activity yet" on their own page, under a
 * line promising their emails. Sequence and hand-written mail has an activity
 * of its own, and stays as it is.
 */
import { and, desc, eq, ne } from "drizzle-orm";
import { contacts, emailLog, leads, prospects, type activities } from "../../drizzle/schema";
import type { getDb } from "../db";
import { normalizeSuppressionEmail } from "../unsubscribe";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Row = typeof activities.$inferSelect;
const PEOPLE = { prospect: prospects, lead: leads, contact: contacts } as const;
const AT_MOST = 40;

/** Their ids are below zero: no activity has one, so nothing can edit or delete an email that went out. */
export async function campaignEmailsOnTimeline(db: Db, workspaceId: number, relatedType: string, relatedId: number): Promise<Row[]> {
  const table = PEOPLE[relatedType as keyof typeof PEOPLE];
  if (!table) return [];
  const [who] = await db.select({ email: table.email }).from(table).where(and(eq(table.id, relatedId), eq(table.workspaceId, workspaceId))).limit(1);
  const email = normalizeSuppressionEmail(who?.email);
  if (!email) return [];
  const sent = await db.select({ id: emailLog.id, subject: emailLog.subject, preview: emailLog.bodyPreview, campaign: emailLog.sourceLabel, at: emailLog.sentAt, bouncedAt: emailLog.bouncedAt })
    .from(emailLog).where(and(eq(emailLog.workspaceId, workspaceId), eq(emailLog.toEmail, email), eq(emailLog.source, "campaign"), ne(emailLog.status, "failed")))
    .orderBy(desc(emailLog.sentAt)).limit(AT_MOST);
  return sent.map((e) => ({
    id: -e.id, workspaceId, relatedType, relatedId, type: "email", subject: e.subject,
    body: [`${e.bouncedAt ? "Came back undelivered. " : ""}Sent by the campaign${e.campaign ? ` ${e.campaign}` : ""}.`, e.preview?.trim()].filter(Boolean).join("\n\n"),
    callDisposition: null, callDurationSec: null, callOutcome: null, meetingStartedAt: null, meetingEndedAt: null, meetingAttendees: null, mentions: null,
    actorUserId: null, occurredAt: e.at, createdAt: e.at,
  } as Row));
}
