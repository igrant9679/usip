/**
 * writeTo.ts — what to know before writing to one person from their own page
 * (2027-01-01). READ ONLY.
 *
 * An address on a person's page was a `mailto:` link: it opened the
 * computer's own mail program, and Velocity never heard of the email. The
 * Mailbox's email box opens there now, and this says which mailboxes it may
 * leave from, which one comes first, and whether a send would be refused:
 * before the email is written, not after.
 */
import { and, asc, desc, eq, ne } from "drizzle-orm";
import { accounts, contacts, emailLog, emailReplies, leads, prospects, users, workspaceMembers } from "../../drizzle/schema";
import { printableName } from "@shared/fieldHygiene";
import { bestMailboxFirst, type WritingMailbox } from "@shared/letterFields";
import type { getDb } from "../db";
import { resolveBookingUrl } from "../mergeVars";
import { normalizeSuppressionEmail } from "../unsubscribe";
import { ownMailboxes, sharedMailboxes } from "./mailboxChoice";
import { assertOutboundNotPausedFor } from "./outboundPause";
import { genuineReplyScope, waitsForAnswer } from "./replyScope";
import { describeSuppression, findSuppression, type SuppressionHit } from "./suppression";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

/** What stops an email to this address: its own opt-out, or that of the person who has it, who may have asked under another address or on LinkedIn. */
export async function stopOnWritingTo(db: Db, workspaceId: number, address: string): Promise<SuppressionHit | null> {
  const email = normalizeSuppressionEmail(address);
  const [who] = email
    ? await db.select({ id: prospects.id, linkedinUrl: prospects.linkedinUrl }).from(prospects)
      .where(and(eq(prospects.workspaceId, workspaceId), eq(prospects.email, email))).orderBy(asc(prospects.id)).limit(1)
    : [];
  return findSuppression(workspaceId, { email: address, personId: who?.id, linkedinUrl: who?.linkedinUrl }, "email", { domain: false });
}

export async function beforeWriting(db: Db, o: { workspaceId: number; userId: number; email: string }) {
  const email = normalizeSuppressionEmail(o.email) ?? "";
  const [own, shared, [last], paused, stop, [waiting]] = await Promise.all([
    ownMailboxes(db, o.workspaceId, o.userId),
    sharedMailboxes(db, o.workspaceId),
    db.select({ at: emailLog.sentAt, from: emailLog.fromEmail, accountId: emailLog.sendingAccountId }).from(emailLog)
      .where(and(eq(emailLog.workspaceId, o.workspaceId), eq(emailLog.toEmail, email), ne(emailLog.status, "failed")))
      .orderBy(desc(emailLog.sentAt)).limit(1),
    assertOutboundNotPausedFor(o.workspaceId, [o.email]).then(() => null, (e: Error) => e.message),
    stopOnWritingTo(db, o.workspaceId, o.email),
    email ? db.select({ id: emailReplies.id, subject: emailReplies.subject, at: emailReplies.receivedAt }).from(emailReplies)
      .where(and(eq(emailReplies.workspaceId, o.workspaceId), eq(emailReplies.fromEmail, email), genuineReplyScope(), waitsForAnswer()))
      .orderBy(desc(emailReplies.receivedAt)).limit(1) : [],
  ]);
  const mailboxes: WritingMailbox[] = [
    ...own.map((m) => ({ id: m.id, email: m.fromEmail, own: true })),
    ...shared.map((m) => ({ id: m.id, email: m.fromEmail, own: false })),
  ];
  return {
    mailboxes: bestMailboxFirst(mailboxes, last?.accountId),
    last: last ? { at: last.at, from: last.from } : null,
    /** Their own email, where it still waits for an answer: a new one beside it starts a second thread, and leaves theirs on the list. */
    waiting: waiting ?? null,
    /** Why the send would be refused, or null. */
    refused: paused ?? (stop ? `Velocity won't send to ${o.email}: the ${describeSuppression(stop)}.` : null),
  };
}

/** What a template's fields say in an email to this address. A field that isn't known is left out, so its braces stay for the writer to see. */
export async function letterFields(db: Db, o: { workspaceId: number; workspaceName: string | null; userId: number; email: string; booking: boolean }): Promise<Record<string, string>> {
  const email = normalizeSuppressionEmail(o.email);
  const [[person], [contact], [lead], [me], [member], bookingLink] = await Promise.all([
    email ? db.select().from(prospects).where(and(eq(prospects.workspaceId, o.workspaceId), eq(prospects.email, email))).orderBy(asc(prospects.id)).limit(1) : [],
    email ? db.select({ firstName: contacts.firstName, lastName: contacts.lastName, title: contacts.title, phone: contacts.phone, city: contacts.city, company: accounts.name })
      .from(contacts).leftJoin(accounts, and(eq(accounts.id, contacts.accountId), eq(accounts.workspaceId, contacts.workspaceId)))
      .where(and(eq(contacts.workspaceId, o.workspaceId), eq(contacts.email, email))).limit(1) : [],
    email ? db.select({ firstName: leads.firstName, lastName: leads.lastName, title: leads.title, phone: leads.phone, company: leads.company })
      .from(leads).where(and(eq(leads.workspaceId, o.workspaceId), eq(leads.email, email))).limit(1) : [],
    db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, o.userId)).limit(1),
    db.select({ title: workspaceMembers.title }).from(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, o.workspaceId), eq(workspaceMembers.userId, o.userId))).limit(1),
    o.booking ? resolveBookingUrl(o.workspaceId, o.userId) : "",
  ]);
  const known = [person, contact, lead].filter((r) => !!r);
  const first = (...values: Array<string | null | undefined>) => values.find((v) => !!v?.trim())?.trim() ?? "";
  const name = known.find((r) => printableName(r.firstName, r.lastName));
  const company = first(...known.map((r) => r.company));
  const fields: Record<string, string> = {
    firstName: printableName(name?.firstName), lastName: printableName(name?.lastName), fullName: printableName(name?.firstName, name?.lastName),
    title: first(...known.map((r) => r.title)), company, accountName: company, email: email ?? "",
    phone: first(...known.map((r) => r.phone)), city: first(person?.city, contact?.city),
    senderName: first(me?.name), senderFirstName: first(me?.name).split(/\s+/)[0] ?? "", senderEmail: first(me?.email),
    senderTitle: first(member?.title), senderCompany: first(o.workspaceName), bookingLink,
  };
  return Object.fromEntries(Object.entries(fields).filter(([, v]) => v));
}
