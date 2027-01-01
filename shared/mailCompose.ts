/**
 * mailCompose.ts — what My Mailbox sends, decided in one place so the page
 * and the router agree (audit 2026-10-20, O35 and O59).
 *
 * Pure and dependency-light: the page builds the message with these, the
 * router enforces the attachment limit with the same number, and the tests
 * call them directly.
 */
import { escapeHtml } from "./escapeHtml";
import { htmlBodyToText, isHtmlBody, plainTextToHtml } from "./emailBody";

/**
 * Attachments per email, decoded bytes, all files together. The request body
 * is capped at 50 MB of JSON and base64 adds a third, so anything much past
 * this failed as an opaque "request too large" after the upload had already
 * happened; mail providers refuse messages around 20–25 MB anyway.
 */
export const MAILBOX_ATTACHMENT_LIMIT_BYTES = 20 * 1024 * 1024;

/** Decoded size of a base64 string, without decoding it. */
export function base64Bytes(b64: string): number {
  const s = b64.replace(/\s+/g, "");
  const pad = s.endsWith("==") ? 2 : s.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((s.length * 3) / 4) - pad);
}

/** "12.4 MB" for the refusal message. */
export function formatMegabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Null when the files fit, else the sentence that says they don't. */
export function attachmentLimitProblem(totalBytes: number): string | null {
  if (totalBytes <= MAILBOX_ATTACHMENT_LIMIT_BYTES) return null;
  return `Attachments come to ${formatMegabytes(totalBytes)}; one email can carry ${formatMegabytes(MAILBOX_ATTACHMENT_LIMIT_BYTES)}.`;
}

/**
 * The HTML part for what the rep wrote. The rich editor already emits HTML;
 * an AI draft or a template lands in the box as plain text, and that used to
 * be sent with only its newlines turned into <br/> — so a typed "<" or "&"
 * went out as markup (O59). Plain text is escaped now, through the same
 * conversion the editors use.
 */
export function composeBodyHtml(body: string): string {
  return isHtmlBody(body) ? body : plainTextToHtml(body);
}

export type ThreadMessage = {
  messageId: string;
  fromEmail: string;
  toEmail: string;
  ccEmail?: string;
  references?: string;
};

/**
 * The message that Delete, Move, Forward and Mark unread act on: the newest
 * one in the open folder. The view also shows the rest of the conversation,
 * and Delete must never take your own answer out of Sent instead.
 */
export function newestHere<T extends { elsewhere?: boolean }>(messages: T[]): T | undefined {
  return [...messages].reverse().find((m) => !m.elsewhere) ?? messages[messages.length - 1];
}

/** The unread messages to mark read on opening a conversation. Each is looked at once (`seen` remembers), so one marked unread by hand stays so. */
export function firstSeenUnread<T extends { messageId: string; unread: boolean }>(messages: T[], seen: Set<string>): T[] {
  const fresh = messages.filter((m) => !seen.has(m.messageId));
  for (const m of fresh) seen.add(m.messageId);
  return fresh.filter((m) => m.unread);
}

const sameAddress = (a: string | null | undefined, b: string | null | undefined) =>
  !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Who a Reply goes to, and the threading headers.
 *
 * It answered the LAST message's sender, so in a thread whose last message
 * was the rep's own, Reply addressed the rep (O35). It now answers the last
 * message someone else sent; a thread with only the rep's own messages is a
 * follow-up, addressed to whoever the last one went to.
 *
 * References is the parent's References plus the parent's id (RFC 5322
 * 3.6.4). It carried the parent's References alone, which drops the message
 * being replied to from the chain.
 */
export function replyAddressing(
  messages: ThreadMessage[],
  ownEmail: string | null | undefined,
): { to: string; inReplyTo: string | undefined; references: string | undefined } | null {
  if (messages.length === 0) return null;
  const last = messages[messages.length - 1];
  const fromOther = [...messages].reverse().find((m) => !sameAddress(m.fromEmail, ownEmail));
  const parent = fromOther ?? last;
  const to = fromOther ? fromOther.fromEmail : last.toEmail || last.fromEmail;
  const chain = [parent.references, parent.messageId].map((s) => (s ?? "").trim()).filter(Boolean).join(" ");
  return { to, inReplyTo: parent.messageId || undefined, references: chain || undefined };
}

/** Bare addresses in "Name <a@b.com>, c@d.com" lists, lower-cased, in order, once each. */
export function addressList(...lists: Array<string | null | undefined>): string[] {
  const out: string[] = [];
  for (const list of lists) {
    for (const m of String(list ?? "").match(/[^\s<>,;"']+@[^\s<>,;"']+/g) ?? []) {
      const a = m.toLowerCase();
      if (!out.includes(a)) out.push(a);
    }
  }
  return out;
}

/**
 * Reply all (audit 2026-10-20, F26): To is whoever Reply answers, Cc is
 * everyone else the answered message went to or was copied to, and never this
 * mailbox's own address. Threading headers are Reply's. Null when the thread
 * is empty; `cc` is "" when nobody else was on it, and the page then offers
 * Reply alone.
 */
export function replyAllAddressing(
  messages: Array<ThreadMessage & { fromEmail: string }>,
  ownEmail: string | null | undefined,
): { to: string; cc: string; inReplyTo: string | undefined; references: string | undefined } | null {
  const reply = replyAddressing(messages, ownEmail);
  if (!reply) return null;
  const parent = [...messages].reverse().find((m) => m.messageId === reply.inReplyTo) ?? messages[messages.length - 1];
  const own = String(ownEmail ?? "").trim().toLowerCase();
  const to = addressList(reply.to);
  const cc = addressList(parent.fromEmail, parent.toEmail, parent.ccEmail).filter((a) => a !== own && !to.includes(a));
  return { ...reply, cc: cc.join(", ") };
}

/** What a forward asks the server to carry from the original (F26/O35): which message, which files. */
export type ForwardedAttachments = { messageId: string; attachments: Array<{ attachmentId: string; filename: string }> };

/**
 * The original's attachments as the server fetches them: by the provider's
 * attachment id where the mailbox gives one, else by position (IMAP), the
 * same rule the download button uses.
 */
export function forwardedAttachmentRefs(
  original: { messageId: string; attachments?: Array<{ filename: string; attachmentId?: string }> | null },
): ForwardedAttachments | undefined {
  const list = original.attachments ?? [];
  if (!list.length) return undefined;
  return {
    messageId: original.messageId,
    attachments: list.map((a, i) => ({ attachmentId: a.attachmentId ?? String(i), filename: a.filename })),
  };
}

export type ForwardedOriginal = {
  fromName?: string | null;
  fromEmail: string;
  toEmail?: string | null;
  ccEmail?: string | null;
  /** Already formatted for the reader, e.g. toLocaleString(). */
  dateLabel: string;
  subject: string;
  /** The original's HTML, already sanitised by the caller; empty if it had none. */
  bodyHtml?: string | null;
  bodyText?: string | null;
};

/**
 * The original message, quoted under the rep's note (O35). Forward used to
 * send only what the rep typed: the original was shown in the dialog as a
 * preview and left out of the email.
 */
export function forwardedBlock(o: ForwardedOriginal): { html: string; text: string } {
  const from = o.fromName ? `${o.fromName} <${o.fromEmail}>` : o.fromEmail;
  const headers: Array<[string, string]> = [
    ["From", from],
    ["Date", o.dateLabel],
    ["Subject", o.subject],
  ];
  if (o.toEmail) headers.push(["To", o.toEmail]);
  if (o.ccEmail) headers.push(["Cc", o.ccEmail]);
  const original = o.bodyHtml?.trim()
    ? o.bodyHtml
    : plainTextToHtml(o.bodyText ?? "");
  const html =
    `<div style="margin-top:18px">` +
    `<p style="margin:0 0 8px;color:#555">---------- Forwarded message ----------</p>` +
    headers.map(([k, v]) => `<div style="color:#555">${k}: ${escapeHtml(v)}</div>`).join("") +
    `<div style="margin-top:12px">${original}</div>` +
    `</div>`;
  const text =
    `\n\n---------- Forwarded message ----------\n` +
    headers.map(([k, v]) => `${k}: ${v}`).join("\n") +
    `\n\n${o.bodyText ?? ""}`;
  return { html, text };
}

/** Where the next page of a folder starts: after this one, or at this one again when it couldn't be read. Null: that was all. */
export function olderPage(last: { nextPageToken?: string | null; error?: string | null }, at: string | null | undefined): string | null {
  return (last.error ? at : last.nextPageToken) || null;
}

/** Pages of a folder as one list: a conversation with emails on two pages is listed once, where its newest one is. */
export function eachThreadOnce<T extends { threadId: string }>(threads: T[]): T[] {
  const seen = new Set<string>();
  return threads.filter((t) => !seen.has(t.threadId) && !!seen.add(t.threadId));
}

/**
 * Which email a compose box is: one for each thread (a reply to all apart from
 * a reply), one new one for each mailbox, and one for each person written to
 * from their own page, whichever mailbox it leaves from.
 */
export function emailKey(s: { mode: "new" | "reply" | "forward"; all?: boolean; accountId?: number; person?: { email: string }; threadId?: string; inReplyTo?: string; originalMessage?: { messageId: string } }): string {
  if (s.mode === "new") return s.person ? `to:${s.person.email.trim().toLowerCase()}` : `new:${s.accountId}`;
  if (s.mode === "forward") return `forward:${s.accountId}:${s.originalMessage?.messageId ?? s.threadId ?? ""}`;
  return `${s.all ? "reply-all" : "reply"}:${s.accountId}:${s.threadId ?? s.inReplyTo ?? ""}`;
}

type EmailParts = { to: string; cc: string; subject: string; body: string };
const bodyWords = (body: string) => (isHtmlBody(body) ? htmlBodyToText(body) : body).replace(/\s+/g, " ").trim();

/** Whether the text of an email is a person's own: neither empty, nor as the box opened, nor an AI draft nobody touched. */
export function ownWriting(body: string, start: string, ai: string): boolean {
  const words = bodyWords(body);
  return words !== "" && words !== bodyWords(ai) && words !== bodyWords(start);
}

/**
 * Whether a person put anything of their own into an email, so that closing it
 * would lose something. An AI draft nobody touched can be written again.
 */
export function emailChanged(now: EmailParts & { attachments: number; dropped: number }, start: EmailParts, ai: string): boolean {
  if (now.attachments > 0 || now.dropped > 0) return true;
  if ((["to", "cc", "subject"] as const).some((k) => now[k].trim() !== start[k].trim())) return true;
  return ownWriting(now.body, start.body, ai);
}
