/**
 * timelineEmails.ts — the emails one person was sent, as rows of their
 * timeline (2026-12-31). READ ONLY.
 *
 * A campaign writes each send to `email_log` and nothing to `activities`, so
 * somebody written to twice read "No activity yet" on their own page, under a
 * line promising their emails. What a colleague writes from a mailbox, from
 * their page or from the Mailbox itself, is the same (2027-01-01), and so are
 * the emails that carry a proposal: those are written on the proposal only.
 * Sequence mail and a lead's emails have an activity of their own. An address
 * put right takes none of them away (services/formerAddresses.ts).
 */
import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { contacts, emailLog, leads, prospects, type activities } from "../../drizzle/schema";
import type { getDb } from "../db";
import { normalizeSuppressionEmail } from "../unsubscribe";
import { formerAddresses, type HadBy } from "./formerAddresses";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Row = typeof activities.$inferSelect;
const PEOPLE = { prospect: prospects, lead: leads, contact: contacts } as const;
const AT_MOST = 40;
/** What is logged as sent, and nowhere else. */
const ONLY_LOGGED = ["campaign", "mailbox", "proposal"];

const howItWent = (e: { source: string; label: string | null; from: string | null }) =>
  e.source === "campaign" ? `Sent by the campaign${e.label ? ` ${e.label}` : ""}.`
    : e.source === "proposal" ? `Sent for ${e.label || "a proposal"}${e.from ? `, from ${e.from}` : ""}.`
      : `Written by hand${e.from ? `, from ${e.from}` : ""}.`;

/** Their ids are below zero: no activity has one, so nothing can edit or delete an email that went out. */
export async function emailsOnTimeline(db: Db, workspaceId: number, relatedType: string, relatedId: number): Promise<Row[]> {
  const table = PEOPLE[relatedType as keyof typeof PEOPLE];
  if (!table) return [];
  const [who] = await db.select({ email: table.email }).from(table).where(and(eq(table.id, relatedId), eq(table.workspaceId, workspaceId))).limit(1);
  const email = normalizeSuppressionEmail(who?.email);
  const addresses = [email, ...(who ? (await formerAddresses(db, workspaceId, relatedType as HadBy, [relatedId])).get(relatedId) ?? [] : [])].filter(Boolean);
  if (!addresses.length) return [];
  const sent = await db.select({ id: emailLog.id, to: emailLog.toEmail, subject: emailLog.subject, preview: emailLog.bodyPreview, source: emailLog.source, label: emailLog.sourceLabel, from: emailLog.fromEmail, by: emailLog.userId, at: emailLog.sentAt, bouncedAt: emailLog.bouncedAt })
    .from(emailLog).where(and(eq(emailLog.workspaceId, workspaceId), inArray(emailLog.toEmail, addresses), inArray(emailLog.source, ONLY_LOGGED), ne(emailLog.status, "failed")))
    .orderBy(desc(emailLog.sentAt)).limit(AT_MOST);
  return sent.map((e) => ({
    id: -e.id, workspaceId, relatedType, relatedId, type: "email", subject: e.subject,
    body: [`${e.bouncedAt ? "Came back undelivered. " : ""}${howItWent(e)}${normalizeSuppressionEmail(e.to) === email ? "" : ` It went to ${e.to}, an address they had before.`}`, e.preview?.trim()].filter(Boolean).join("\n\n"),
    callDisposition: null, callDurationSec: null, callOutcome: null, meetingStartedAt: null, meetingEndedAt: null, meetingAttendees: null, mentions: null,
    actorUserId: e.by, occurredAt: e.at, createdAt: e.at,
  } as Row));
}
