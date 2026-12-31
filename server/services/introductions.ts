/**
 * Introductions (MissionForge review I1-I3, step 3).
 *
 *   detectIntroduction   an inbound email that introduces someone: the
 *                        subject or body says so AND another outside person
 *                        is on it. No AI; names and addresses come from the
 *                        headers.
 *   recordInboxIntroduction  stores what was spotted as "suggested" for a
 *                        person to confirm; a thread, or a teammate's copy,
 *                        within 45 days is recorded once.
 *   readPastedIntroduction   the AI reads an email someone pasted.
 *   draftIntroductionReply   a reply that thanks the introducer and offers
 *                        three open times. Nothing is sent from here.
 */
import { and, desc, eq, gte, inArray, or } from "drizzle-orm";
import { accounts, contacts, emailReplies, introductions, notifications, opportunities, sendingAccounts } from "../../drizzle/schema";
import type { getDb } from "../db";
import { contentText, invokeLLM } from "../_core/llm";
import { researchUseForRecipient } from "./research/recipient";
import { businessDomainFromEmail, isConsumerDomain } from "./company/normalize";
import { isNoReplyAddress } from "./mailings";
import { attachableAccount } from "./crmMatching";
import { openSlotsForOwner } from "./meetingScheduler";
import { replyText } from "./emailText";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
export type Person = { name: string; email: string };

/** A thread or a teammate's copy of the same introduction inside this window is one introduction. */
export const INTRO_CLAIM_DAYS = 45;

const SUBJECT_RE = /\b(intro|introduction|introducing|e-?intro)\b|<>|<->|↔|\s<=>\s/i;
const BODY_RE = /\b(i'?d (like|love) to introduce|let me introduce|allow me to introduce|i(?:'m| am) introducing|wanted to introduce|want to introduce|introducing you (two|both|to)|meet each other|connect(ing)? (you|the) two|making (an|this) introduction|e-?intro(ducing)?)\b/i;
const SHARED_RE = /^(support|info|hello|team)([+.-]|@)/i;

export const isAutomatedAddress = (email: string) => isNoReplyAddress(email) || SHARED_RE.test(String(email ?? "").trim());

/** The domain of an address, lower case. */
const domainOf = (email: string) => String(email ?? "").toLowerCase().split("@")[1] ?? "";

/**
 * The outside people an email introduces, or null when it isn't an
 * introduction. `own` is our side: every address and domain of this
 * workspace's mailboxes, which never count as introduced.
 */
export function detectIntroduction(m: {
  subject: string; bodyText: string; from: Person; to: Person[]; cc: Person[]; ownEmails: string[];
}): Person[] | null {
  const said = SUBJECT_RE.test(m.subject ?? "") || BODY_RE.test((m.bodyText ?? "").slice(0, 4000));
  if (!said) return null;
  const ownEmails = new Set(m.ownEmails.map((e) => e.toLowerCase()));
  const ownDomains = new Set(m.ownEmails.map(domainOf).filter((d) => d && !isConsumerDomain(d)));
  const from = m.from.email.toLowerCase();
  const seen = new Set<string>();
  const out: Person[] = [];
  for (const p of [...m.to, ...m.cc]) {
    const email = String(p.email ?? "").trim().toLowerCase();
    if (!email.includes("@") || email === from || ownEmails.has(email) || ownDomains.has(domainOf(email)) || isAutomatedAddress(email) || seen.has(email)) continue;
    seen.add(email);
    out.push({ name: String(p.name ?? "").trim().slice(0, 200), email: email.slice(0, 320) });
    if (out.length >= 3) break;
  }
  return out.length ? out : null;
}

/** This workspace's own mailbox addresses (our side of any email). */
export async function ownMailboxEmails(db: Db, workspaceId: number): Promise<string[]> {
  const rows = await db.select({ e: sendingAccounts.fromEmail }).from(sendingAccounts).where(eq(sendingAccounts.workspaceId, workspaceId));
  return rows.map((r) => String(r.e ?? "").toLowerCase()).filter(Boolean);
}

/** Is this address one of the workspace's own sending mailboxes? */
export async function isOwnMailbox(db: Db, workspaceId: number, email: string | null | undefined): Promise<boolean> {
  const address = String(email ?? "").trim().toLowerCase();
  if (!address) return false;
  const [own] = await db.select({ id: sendingAccounts.id }).from(sendingAccounts)
    .where(and(eq(sendingAccounts.workspaceId, workspaceId), eq(sendingAccounts.fromEmail, address))).limit(1);
  return !!own;
}

/** The company with this business domain, or null (free mail never matches). */
export async function accountForEmail(db: Db, workspaceId: number, email: string): Promise<number | null> {
  const domain = businessDomainFromEmail(email);
  if (!domain || isConsumerDomain(domain)) return null;
  const [a] = await db.select({ id: accounts.id }).from(accounts)
    .where(and(attachableAccount(workspaceId), or(eq(accounts.normalizedDomain, domain), eq(accounts.domain, domain))))
    .limit(1);
  return a?.id ?? null;
}

/** The contact with this address in the workspace, or null. */
async function contactForEmail(db: Db, workspaceId: number, email: string): Promise<number | null> {
  if (!email) return null;
  const [c] = await db.select({ id: contacts.id }).from(contacts)
    .where(and(eq(contacts.workspaceId, workspaceId), eq(contacts.email, email))).limit(1);
  return c?.id ?? null;
}

/**
 * Store the people an inbox email introduces as "suggested", and tell the
 * mailbox owner. Someone already introduced in the last 45 days (another
 * message in the thread, a teammate's copy) is not recorded again.
 */
export async function recordInboxIntroduction(db: Db, args: {
  workspaceId: number; emailReplyId: number | null; notifyUserId: number | null;
  from: Person; introduced: Person[]; subject: string; receivedAt: Date;
}): Promise<number> {
  const since = new Date(Date.now() - INTRO_CLAIM_DAYS * 86_400_000);
  const emails = args.introduced.map((p) => p.email);
  const recent = await db.select({ e: introductions.introducedEmail }).from(introductions)
    .where(and(eq(introductions.workspaceId, args.workspaceId), inArray(introductions.introducedEmail, emails), gte(introductions.introducedAt, since)));
  const taken = new Set(recent.map((r) => String(r.e ?? "").toLowerCase()));
  const fresh = args.introduced.filter((p) => !taken.has(p.email));
  if (!fresh.length) return 0;
  const introducerContactId = await contactForEmail(db, args.workspaceId, args.from.email);
  for (const p of fresh) {
    await db.insert(introductions).values({
      workspaceId: args.workspaceId,
      introducerName: args.from.name || null,
      introducerEmail: args.from.email.toLowerCase(),
      introducerContactId,
      introducedName: p.name || null,
      introducedEmail: p.email,
      introducedContactId: await contactForEmail(db, args.workspaceId, p.email),
      accountId: await accountForEmail(db, args.workspaceId, p.email),
      emailReplyId: args.emailReplyId,
      subject: (args.subject || "").slice(0, 500) || null,
      source: "inbox",
      status: "suggested",
      introducedAt: args.receivedAt,
    } as never);
  }
  if (args.notifyUserId) {
    const who = fresh.map((p) => p.name || p.email).join(", ");
    await db.insert(notifications).values({
      workspaceId: args.workspaceId,
      userId: args.notifyUserId,
      kind: "system",
      title: `Introduction from ${args.from.name || args.from.email}: ${who}`.slice(0, 240),
      body: "Confirm it in Inbox → Introductions to draft a reply with your open times.",
      relatedType: "introduction",
      relatedId: null,
    } as never);
  }
  return fresh.length;
}

const PASTED_SCHEMA = {
  name: "introduction",
  schema: {
    type: "object",
    properties: {
      introducer: { type: "object", properties: { name: { type: ["string", "null"] }, email: { type: ["string", "null"] } }, required: ["name", "email"] },
      introduced: {
        type: "array",
        items: {
          type: "object",
          properties: {
            name: { type: ["string", "null"] }, email: { type: ["string", "null"] },
            title: { type: ["string", "null"] }, company: { type: ["string", "null"] },
          },
          required: ["name", "email", "title", "company"],
        },
      },
      subject: { type: ["string", "null"] },
      summary: { type: ["string", "null"], description: "Why they are being introduced, in one or two sentences" },
    },
    required: ["introducer", "introduced", "subject", "summary"],
  },
} as const;

export type PastedIntroduction = {
  introducer: { name: string | null; email: string | null };
  introduced: Array<{ name: string | null; email: string | null; title: string | null; company: string | null }>;
  subject: string | null;
  summary: string | null;
};

const s = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const email = (v: unknown) => {
  const e = s(v, 320)?.toLowerCase() ?? null;
  return e && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(e) ? e : null;
};

/** Read a pasted introduction email. Unknown values are null, never guessed. */
export async function readPastedIntroduction(workspaceId: number, text: string, ownEmails: string[]): Promise<PastedIntroduction> {
  const res = await invokeLLM({
    task: "replies",
    workspaceId,
    max_tokens: 1200,
    outputSchema: PASTED_SCHEMA as never,
    messages: [
      { role: "system", content: `You read an email in which someone introduces people to us. Name the introducer and each person introduced, with their email, title and company when the text states them. Use null when it does not; never guess an address. We are ${ownEmails.slice(0, 5).join(", ") || "the recipient"}: never list us as introduced.` },
      { role: "user", content: `<email>\n${text.slice(0, 20_000)}\n</email>` },
    ],
  });
  let j: Record<string, any> = {};
  try { j = JSON.parse(contentText((res as any)?.choices?.[0]?.message?.content) || "{}"); } catch { j = {}; }
  const own = new Set(ownEmails.map((e) => e.toLowerCase()));
  const introduced = (Array.isArray(j.introduced) ? j.introduced : [])
    .map((p: any) => ({ name: s(p?.name, 200), email: email(p?.email), title: s(p?.title, 200), company: s(p?.company, 200) }))
    .filter((p: { name: string | null; email: string | null }) => (p.name || p.email) && !(p.email && own.has(p.email)))
    .slice(0, 5);
  return {
    introducer: { name: s(j.introducer?.name, 200), email: email(j.introducer?.email) },
    introduced,
    subject: s(j.subject, 500),
    summary: s(j.summary, 2000),
  };
}

/** "Tuesday, Jan 5, 10:00 AM EST" in the workspace's zone. */
export function slotLabel(iso: string, timezone: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: timezone, weekday: "long", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(new Date(iso));
}

/** The sending account a reply from this person should go out on: the mailbox the email came into, else their latest one. Never one that is gone or off: that refused the reply. */
export async function replyAccountFor(db: Db, workspaceId: number, userId: number, emailReplyId: number | null): Promise<number | null> {
  const canSend = and(eq(sendingAccounts.id, emailReplies.sendingAccountId), eq(sendingAccounts.workspaceId, emailReplies.workspaceId), eq(sendingAccounts.enabled, true));
  if (emailReplyId) {
    const [r] = await db.select({ a: sendingAccounts.id }).from(emailReplies).innerJoin(sendingAccounts, canSend)
      .where(and(eq(emailReplies.id, emailReplyId), eq(emailReplies.workspaceId, workspaceId))).limit(1);
    if (r?.a) return r.a;
  }
  const [r] = await db.select({ a: sendingAccounts.id }).from(emailReplies).innerJoin(sendingAccounts, canSend)
    .where(and(eq(emailReplies.workspaceId, workspaceId), eq(emailReplies.userId, userId)))
    .orderBy(desc(emailReplies.receivedAt)).limit(1);
  return r?.a ?? null;
}

export type ReplyDraft = {
  to: string; cc: string; subject: string; body: string;
  accountId: number | null; inReplyTo: string | null; threadId: string | null; times: string[];
};

/**
 * A reply to an introduction: thank the introducer, greet the person, offer
 * three open times. Saved nowhere and sent by no one: the person edits it
 * and presses Send in the Inbox, which goes through the mailbox's own checks.
 */
export async function draftIntroductionReply(db: Db, args: { workspaceId: number; userId: number; userName: string | null; introductionId: number }): Promise<ReplyDraft> {
  const [intro] = await db.select().from(introductions)
    .where(and(eq(introductions.id, args.introductionId), eq(introductions.workspaceId, args.workspaceId))).limit(1);
  if (!intro) throw new Error("Introduction not found");
  if (!intro.introducedEmail) throw new Error("Add the introduced person's email first.");
  let original: { subject: string | null; text: string; messageId: string | null } | null = null;
  if (intro.emailReplyId) {
    const [r] = await db.select({ subject: emailReplies.subject, bodyText: emailReplies.bodyText, bodyHtml: emailReplies.bodyHtml, messageId: emailReplies.messageId })
      .from(emailReplies).where(and(eq(emailReplies.id, intro.emailReplyId), eq(emailReplies.workspaceId, args.workspaceId))).limit(1);
    original = r ? { subject: r.subject, text: replyText(r), messageId: r.messageId } : null;
  }
  const { slots, timezone } = await openSlotsForOwner(args.workspaceId, args.userId, 3).catch(() => ({ slots: [] as string[], timezone: "UTC", durationMin: 30 }));
  const times = slots.map((iso) => slotLabel(iso, timezone));
  const first = (n: string | null) => (n ?? "").split(/\s+/)[0] || "";
  const facts = [
    `<introducer name="${(intro.introducerName ?? "").replace(/"/g, "'")}" email="${intro.introducerEmail ?? ""}" />`,
    `<introduced name="${(intro.introducedName ?? "").replace(/"/g, "'")}" title="${(intro.introducedTitle ?? "").replace(/"/g, "'")}" company="${(intro.introducedCompany ?? "").replace(/"/g, "'")}" />`,
    intro.summary ? `<why>${intro.summary}</why>` : "",
    original?.text ? `<their_email>\n${original.text.slice(0, 4000)}\n</their_email>` : "",
    times.length ? `<open_times>\n${times.map((t) => `- ${t}`).join("\n")}\n</open_times>` : "<open_times>none found: ask what suits them</open_times>",
    args.userName ? `<sender>${args.userName}</sender>` : "",
  ].filter(Boolean).join("\n");
  const res = await invokeLLM({
    task: "replies",
    workspaceId: args.workspaceId,
    sendersBrand: true,
    // A reply-all: the introducer reads it too, so the recipient view covers both addresses.
    research: await researchUseForRecipient(args.workspaceId, "reply", { contactId: intro.introducedContactId ?? null }, [intro.introducedEmail, intro.introducerEmail]).catch(() => undefined),
    max_tokens: 700,
    messages: [
      { role: "system", content: "Write a short reply-all to an introduction email. Thank the introducer in one line, greet the person introduced, say briefly why you'd like to talk, and offer the open times as a short list (or ask what suits them if there are none). Use only the facts given; never invent a shared history, a result or a claim. Plain text, no subject line, no placeholders except [CONFIRM: what is needed] for a fact you need and don't have. Sign with the sender's first name." },
      { role: "user", content: facts },
    ],
  });
  const body = contentText((res as any)?.choices?.[0]?.message?.content).trim();
  if (!body) throw new Error("The draft came back empty. Try again.");
  const subj = (original?.subject ?? intro.subject ?? "").trim();
  return {
    to: intro.introducedEmail,
    cc: intro.introducerEmail ?? "",
    subject: subj ? (/^re:/i.test(subj) ? subj : `Re: ${subj}`) : `Introduction: ${first(intro.introducedName) || intro.introducedEmail}`,
    body,
    accountId: await replyAccountFor(db, args.workspaceId, args.userId, intro.emailReplyId),
    inReplyTo: original?.messageId ?? null,
    threadId: original?.messageId ?? null,
    times,
  };
}

/** Open deals at a company, newest first. */
export async function openDealsForAccount(db: Db, workspaceId: number, accountId: number, isClosed: (stage: string) => boolean) {
  const rows = await db.select({ id: opportunities.id, name: opportunities.name, stage: opportunities.stage }).from(opportunities)
    .where(and(eq(opportunities.workspaceId, workspaceId), eq(opportunities.accountId, accountId)))
    .orderBy(desc(opportunities.id)).limit(20);
  return rows.filter((o) => !isClosed(o.stage));
}

