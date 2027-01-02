/**
 * "Waiting on you" (MissionForge review E2, step 3): emails from people and
 * companies you know whose last word is theirs. One row per person: their
 * newest email in the window, unless it was an auto-reply or unsubscribe, a
 * mass mailing (./mailings.ts), or someone here has emailed them since. Done clears the conversation: the
 * earlier emails in it don't take its place, and one on another matter does.
 *
 * Draft reply writes a reply from their email, their company, the open
 * deal's stage, recent activity and your open times. It is returned, not
 * sent: the person edits it and presses Send in the Inbox, which goes
 * through the mailbox's own pause, suppression and ownership checks.
 */
import { and, desc, eq, gte, inArray, isNull, or, isNotNull, sql } from "drizzle-orm";
import { accounts, activities, contacts, emailDrafts, emailLog, emailReplies, opportunities, opportunityContactRoles } from "../../drizzle/schema";
import type { getDb } from "../db";
import { contentText, invokeLLM } from "../_core/llm";
import { researchUseForRecipient } from "./research/recipient";
import { stageIndexFor } from "../_core/stageSemantics";
import { isAutomatedAddress, openDealsForAccount, slotLabel, type ReplyDraft } from "./introductions";
import { isAutomaticReply } from "@shared/automaticReply";
import { openSlotsForOwner } from "./meetingScheduler";
import { replyText } from "./emailText";
import { bareSubject, isAcceptance, isMailing } from "./mailings";
import { notACopy } from "./replyScope";
import { sentFromMailboxes } from "./sentFromMailbox";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

export const WAITING_DAYS = 14;
const SKIP_CLASSES = ["out_of_office", "unsubscribe", "not_interested", "bounce"];

export type WaitingRow = {
  id: number; fromEmail: string; fromName: string | null; subject: string | null; preview: string;
  receivedAt: Date; contactId: number | null; contactName: string | null; accountId: number | null; accountName: string | null;
  deal: { id: number; name: string; stage: string } | null; mine: boolean;
};

/** Which conversation an email belongs to: its subject without the "Re:", "Fwd:" and "[EXTERNAL]" in front. */
export function conversationOf(subject: string | null | undefined): string {
  return bareSubject(subject).toLowerCase();
}

/** Emails from known people waiting on a reply, newest first. `userId` narrows to that person's mailbox. */
export async function waitingOnYou(db: Db, workspaceId: number, opts: { userId?: number; now?: number } = {}): Promise<WaitingRow[]> {
  const since = new Date((opts.now ?? Date.now()) - WAITING_DAYS * 86_400_000);
  const conds = [
    eq(emailReplies.workspaceId, workspaceId),
    gte(emailReplies.receivedAt, since),
    notACopy(),
    or(isNotNull(emailReplies.contactId), isNotNull(emailReplies.accountId)),
    or(isNull(emailReplies.replyClass), sql`${emailReplies.replyClass} not in (${sql.join(SKIP_CLASSES.map((c) => sql`${c}`), sql`, `)})`),
  ];
  if (opts.userId) conds.push(eq(emailReplies.userId, opts.userId));
  // Without the messages' text: 400 whole emails, HTML and all, to list a
  // handful took 3.5 s of every Inbox visit (2026-12-30).
  const rows = await db.select({
    id: emailReplies.id, userId: emailReplies.userId, fromEmail: emailReplies.fromEmail, fromName: emailReplies.fromName,
    subject: emailReplies.subject, receivedAt: emailReplies.receivedAt, contactId: emailReplies.contactId, accountId: emailReplies.accountId, handledAt: emailReplies.handledAt,
    inReplyTo: emailReplies.inReplyTo,
  }).from(emailReplies).where(and(...conds)).orderBy(desc(emailReplies.receivedAt)).limit(400);

  // The newest email per person that isn't done, nor before one that is in the
  // same conversation: Done on the last word used to bring back the one before.
  const theirs = new Map<string, Array<typeof rows[number]>>();
  const done = new Set<string>();
  for (const r of rows) {
    const k = String(r.fromEmail ?? "").toLowerCase();
    if (!k || isAutomatedAddress(k) || isAcceptance(r.subject) || isAutomaticReply(r.subject)) continue;
    const talk = conversationOf(r.subject);
    if (r.handledAt) { if (talk) done.add(`${k}|${talk}`); continue; }
    if (talk && done.has(`${k}|${talk}`)) continue;
    theirs.set(k, [...(theirs.get(k) ?? []), r]);
  }
  if (!theirs.size) return [];
  const addrs = [...theirs.keys()];

  // Anything we've sent them since: a reviewed draft, anything in the sitewide
  // log, or an answer from Outlook or Gmail itself.
  const [drafts, logged, elsewhere] = await Promise.all([
    db.select({ to: emailDrafts.toEmail, at: emailDrafts.sentAt }).from(emailDrafts)
      .where(and(eq(emailDrafts.workspaceId, workspaceId), eq(emailDrafts.status, "sent"), inArray(emailDrafts.toEmail, addrs), gte(emailDrafts.sentAt, since))),
    db.select({ to: emailLog.toEmail, at: emailLog.sentAt }).from(emailLog)
      .where(and(eq(emailLog.workspaceId, workspaceId), eq(emailLog.status, "sent"), inArray(emailLog.toEmail, addrs), gte(emailLog.sentAt, since))),
    sentFromMailboxes(db, workspaceId, addrs, since),
  ]);
  const lastSent = new Map<string, number>();
  for (const s of [...drafts, ...logged, ...elsewhere]) {
    const k = String(s.to ?? "").toLowerCase();
    const t = s.at ? new Date(s.at).getTime() : 0;
    if (t > (lastSent.get(k) ?? 0)) lastSent.set(k, t);
  }
  // Each person's newest that isn't a mass mailing. Only the messages looked at
  // are read whole, a few at a time; behind five mailings in a row we stop.
  const textById = new Map<number, string>();
  const waiting: typeof rows = [];
  let look = [...theirs.entries()].map(([k, list]) => list.filter((r) => (lastSent.get(k) ?? 0) < new Date(r.receivedAt).getTime()).slice(0, 5)).filter((l) => l.length);
  while (look.length) {
    const bodies = await db.select({ id: emailReplies.id, bodyText: emailReplies.bodyText, bodyHtml: emailReplies.bodyHtml }).from(emailReplies)
      .where(and(eq(emailReplies.workspaceId, workspaceId), inArray(emailReplies.id, look.map((l) => l[0].id))));
    const next: typeof look = [];
    for (const list of look) {
      const body = bodies.find((b) => b.id === list[0].id);
      if (body && isMailing({ ...list[0], ...body })) { if (list.length > 1) next.push(list.slice(1)); continue; }
      textById.set(list[0].id, body ? replyText(body) : "");
      waiting.push(list[0]);
    }
    look = next;
  }
  if (!waiting.length) return [];
  waiting.sort((a, b) => new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime());

  const contactIds = [...new Set(waiting.map((r) => r.contactId).filter((x): x is number => !!x))];
  const people = contactIds.length
    ? await db.select({ id: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName, accountId: contacts.accountId }).from(contacts)
      .where(and(eq(contacts.workspaceId, workspaceId), inArray(contacts.id, contactIds)))
    : [];
  const accountIds = [...new Set([...waiting.map((r) => r.accountId), ...people.map((p) => p.accountId)].filter((x): x is number => !!x))];
  const companies = accountIds.length
    ? await db.select({ id: accounts.id, name: accounts.name }).from(accounts).where(and(eq(accounts.workspaceId, workspaceId), inArray(accounts.id, accountIds)))
    : [];
  const stages = await stageIndexFor(db, workspaceId);
  const out: WaitingRow[] = [];
  for (const r of waiting) {
    const person = people.find((p) => p.id === r.contactId) ?? null;
    const accountId = r.accountId ?? person?.accountId ?? null;
    const deal = await openDealFor(db, workspaceId, r.contactId, accountId, (s) => stages.isClosed(s));
    out.push({
      id: r.id,
      fromEmail: r.fromEmail,
      fromName: r.fromName,
      subject: r.subject,
      preview: String(textById.get(r.id) ?? "").replace(/\s+/g, " ").trim().slice(0, 240),
      receivedAt: r.receivedAt,
      contactId: r.contactId,
      contactName: person ? `${person.firstName} ${person.lastName}`.trim() : null,
      accountId,
      accountName: companies.find((c) => c.id === accountId)?.name ?? null,
      deal,
      mine: !!opts.userId && r.userId === opts.userId,
    });
  }
  return out;
}

/** The person's open deal (by contact role), else their company's newest open deal. */
async function openDealFor(db: Db, workspaceId: number, contactId: number | null, accountId: number | null, isClosed: (s: string) => boolean) {
  if (contactId) {
    const roles = await db.select({ id: opportunityContactRoles.opportunityId }).from(opportunityContactRoles)
      .where(and(eq(opportunityContactRoles.workspaceId, workspaceId), eq(opportunityContactRoles.contactId, contactId)));
    if (roles.length) {
      const deals = await db.select({ id: opportunities.id, name: opportunities.name, stage: opportunities.stage }).from(opportunities)
        .where(and(eq(opportunities.workspaceId, workspaceId), inArray(opportunities.id, roles.map((r) => r.id))))
        .orderBy(desc(opportunities.id));
      const open = deals.find((d) => !isClosed(d.stage));
      if (open) return open;
    }
  }
  if (accountId) return (await openDealsForAccount(db, workspaceId, accountId, isClosed))[0] ?? null;
  return null;
}

/** Draft a reply to one waiting email. Returned for the person to edit and send; nothing is saved or sent. */
export async function draftWaitingReply(db: Db, args: { workspaceId: number; userId: number; userName: string | null; emailReplyId: number }): Promise<ReplyDraft> {
  const [r] = await db.select().from(emailReplies)
    .where(and(eq(emailReplies.id, args.emailReplyId), eq(emailReplies.workspaceId, args.workspaceId))).limit(1);
  if (!r) throw new Error("Email not found");
  const stages = await stageIndexFor(db, args.workspaceId);
  const person = r.contactId
    ? (await db.select({ firstName: contacts.firstName, lastName: contacts.lastName, title: contacts.title, accountId: contacts.accountId }).from(contacts)
      .where(and(eq(contacts.id, r.contactId), eq(contacts.workspaceId, args.workspaceId))).limit(1))[0] ?? null
    : null;
  const accountId = r.accountId ?? person?.accountId ?? null;
  const company = accountId
    ? (await db.select({ name: accounts.name }).from(accounts).where(and(eq(accounts.id, accountId), eq(accounts.workspaceId, args.workspaceId))).limit(1))[0] ?? null
    : null;
  const deal = await openDealFor(db, args.workspaceId, r.contactId, accountId, (s) => stages.isClosed(s));
  const recent = await db.select({ subject: activities.subject, type: activities.type, at: activities.occurredAt }).from(activities)
    .where(and(eq(activities.workspaceId, args.workspaceId),
      deal ? and(eq(activities.relatedType, "opportunity"), eq(activities.relatedId, deal.id))
        : r.contactId ? and(eq(activities.relatedType, "contact"), eq(activities.relatedId, r.contactId))
          : and(eq(activities.relatedType, "account"), eq(activities.relatedId, accountId ?? 0))))
    .orderBy(desc(activities.occurredAt)).limit(5);
  const { slots, timezone } = await openSlotsForOwner(args.workspaceId, args.userId, 3).catch(() => ({ slots: [] as string[], timezone: "UTC", durationMin: 30 }));
  const times = slots.map((iso) => slotLabel(iso, timezone));
  const q = (v: string | null | undefined) => String(v ?? "").replace(/"/g, "'");
  const facts = [
    `<from name="${q(r.fromName)}" title="${q(person?.title)}" company="${q(company?.name)}" />`,
    deal ? `<open_deal name="${q(deal.name)}" stage="${q(deal.stage)}" />` : "",
    recent.length ? `<recent_activity>\n${recent.map((a) => `- ${a.type}: ${a.subject ?? ""}`).join("\n")}\n</recent_activity>` : "",
    `<their_email subject="${q(r.subject)}">\n${replyText(r).slice(0, 5000)}\n</their_email>`,
    times.length ? `<open_times>\n${times.map((t) => `- ${t}`).join("\n")}\n</open_times>` : "",
    args.userName ? `<sender>${args.userName}</sender>` : "",
  ].filter(Boolean).join("\n");
  const res = await invokeLLM({
    task: "replies",
    workspaceId: args.workspaceId,
    sendersBrand: true,
    // The reply goes to the sender alone, so only what research may say to them.
    research: await researchUseForRecipient(args.workspaceId, "reply", { contactId: r.contactId ?? null }, [r.fromEmail]).catch(() => undefined),
    max_tokens: 800,
    messages: [
      { role: "system", content: "Write the reply to this email. Answer what they asked or said, in the voice of the sender, short and specific. Offer the open times only when a meeting or call is the natural next step. Use only the facts given; never promise a price, date or deliverable that isn't in them: write [CONFIRM: what is needed] instead. Plain text, no subject line. Sign with the sender's first name." },
      { role: "user", content: facts },
    ],
  });
  const body = contentText((res as any)?.choices?.[0]?.message?.content).trim();
  if (!body) throw new Error("The draft came back empty. Try again.");
  const subj = String(r.subject ?? "").trim();
  return {
    to: r.fromEmail,
    cc: "",
    subject: subj ? (/^re:/i.test(subj) ? subj : `Re: ${subj}`) : "Re:",
    body,
    accountId: r.sendingAccountId ?? null,
    inReplyTo: r.messageId ?? null,
    threadId: r.messageId ?? null,
    times,
  };
}
