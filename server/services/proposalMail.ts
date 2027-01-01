/**
 * The emails about a proposal that Velocity writes itself: the reminder before
 * it expires, and the answer to a request for more time.
 */
import { and, eq } from "drizzle-orm";
import { contacts } from "../../drizzle/schema";
import { printableName, usableEmailOrNull } from "@shared/fieldHygiene";
import type { getDb } from "../db";
import { sendWorkspaceEmail } from "../emailDelivery";
import { isDefinitelyNotSent } from "./draftSend";
import { sendFromWorkspaceMailbox } from "./mailboxChoice";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

/**
 * Who they greet (2027-01-01): the person whose address it goes to, by first
 * name, when the proposal is for them. Every one of them said "Hi Elm Trust,",
 * to somebody Velocity knows by name.
 */
export async function proposalGreeting(db: Db, p: { workspaceId: number; contactId: number | null; clientEmail: string | null; clientName: string | null }): Promise<string> {
  const to = usableEmailOrNull(p.clientEmail);
  if (p.contactId && to) {
    const [c] = await db.select({ firstName: contacts.firstName, email: contacts.email }).from(contacts)
      .where(and(eq(contacts.id, p.contactId), eq(contacts.workspaceId, p.workspaceId))).limit(1);
    // Sent to another address, it may be read by somebody else.
    const first = c && usableEmailOrNull(c.email) === to ? printableName(c.firstName) : "";
    if (first) return first;
  }
  return p.clientName?.trim() || "there";
}

export type MailOutcome = { state: "sent" } | { state: "unsure" | "failed"; reason: string };

/** From a mailbox of the workspace, or its Email Delivery settings. Says what became of it. */
export async function mailAboutProposal(db: Db, p: { id: number; workspaceId: number }, to: string, email: { subject: string; html: string }, from: { userId: number | null; name?: string }): Promise<MailOutcome> {
  const label = `Proposal #${p.id}`;
  try {
    const sent = await sendFromWorkspaceMailbox(db, p.workspaceId, from.userId, (mailbox) => ({
      fromEmail: mailbox.fromEmail,
      fromName: mailbox.fromName ?? (from.name || undefined),
      to,
      subject: email.subject,
      bodyHtml: email.html,
      logMeta: { source: "proposal", sourceLabel: label, ...(from.userId ? { userId: from.userId } : {}) },
    }));
    if (sent) return { state: "sent" };
  } catch (e) {
    return { state: isDefinitelyNotSent(e) ? "failed" : "unsure", reason: (e as Error).message ?? String(e) };
  }
  const r = await sendWorkspaceEmail(p.workspaceId, { to, subject: email.subject, html: email.html, logSource: "proposal", logLabel: label });
  return r.ok ? { state: "sent" } : { state: r.maybeSent ? "unsure" : "failed", reason: r.reason ?? "the email could not be sent" };
}

/** What became of telling the client, for the person who answered them. */
export type ClientTold = { told: "sent" | "no_address" | "unsure" | "failed"; why: string | null };

/** The answer to a request for more time. The answer stands whether or not the
 *  email goes, so a failure is said and never thrown (2027-01-01: the page
 *  said "client notified" even where nothing had been sent). */
export async function tellClient(db: Db, p: { id: number; workspaceId: number; contactId: number | null; clientEmail: string | null; clientName: string | null }, by: { id: number; name: string | null }, write: (greeting: string) => { subject: string; html: string }): Promise<ClientTold> {
  const to = p.clientEmail?.trim();
  if (!to) return { told: "no_address", why: null };
  try {
    const r = await mailAboutProposal(db, p, to, write(await proposalGreeting(db, p)), { userId: by.id, name: by.name ?? "Velocity" });
    return { told: r.state, why: r.state === "sent" ? null : r.reason };
  } catch (e) {
    console.error(`[proposals] proposal ${p.id}: the client was not told:`, (e as Error)?.message ?? e);
    return { told: "failed", why: (e as Error)?.message ?? null };
  }
}
