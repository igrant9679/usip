/**
 * letterFields.ts — an email one person writes to another (2027-01-01): a
 * template's fields filled in, and the mailbox it leaves from.
 *
 * The Mailbox's email box put a template's text in as it stands, and nothing
 * fills fields in a hand-written email: "Hi {{firstName}}," was sent as it
 * reads. Campaigns, sequences and lead emails fill theirs on the server.
 */
import { isHtmlBody } from "./emailBody";
import { escapeHtml } from "./escapeHtml";
import { buildMergeLookup, normalizeMergeKey, parseMergeToken, resolveMergeName } from "./mergeKeys";

const FIELD = /\{\{\s*([^{}]+?)\s*\}\}/g;

/**
 * The text with every field that is known, or has a fallback, filled in. The
 * rest keep their braces: the writer sees them, and is asked at Send. The
 * signature goes: the server adds it under every email from a mailbox.
 */
export function fillFields(text: string, fields: Record<string, string>): string {
  const lookup = buildMergeLookup(Object.entries(fields));
  // The editor writes HTML, where "Pine & Co" has its "&" escaped.
  const put = isHtmlBody(text) ? escapeHtml : (v: string) => v;
  return String(text ?? "").replace(FIELD, (as, inner: string) => {
    const { name, fallback } = parseMergeToken(inner);
    if (normalizeMergeKey(name) === "signature") return "";
    const value = resolveMergeName(lookup, name);
    return value ? put(value) : fallback || as;
  }).trimEnd();
}

/** The fields still in their braces, each once, as they are written. */
export function openFields(...texts: string[]): string[] {
  const out: string[] = [];
  for (const text of texts) for (const m of String(text ?? "").matchAll(FIELD)) if (!out.includes(m[0])) out.push(m[0]);
  return out;
}

/** The blanks an AI left for the writer: "[Your name]", "[CONFIRM: the price]". Not a number, nor a link's own brackets. */
const BLANK = /\[(?=[^\[\]\n]*[a-z])[^\[\]\n]{2,80}\](?!\()/gi;

/** What a short answer still has to fill in: a template's fields, and an AI's blanks. */
export function blanksLeft(text: string): string[] {
  return [...new Set([...openFields(text), ...(text.match(BLANK) ?? [])])];
}

/** Whether a booking link is asked for: making one is the only thing here that writes. */
export const asksForBooking = (...texts: string[]) => openFields(...texts).some((f) => normalizeMergeKey(parseMergeToken(f.slice(2, -2)).name) === "bookinglink");

export type WritingMailbox = { id: number; email: string; own: boolean };

/**
 * The mailboxes to write from, the best one first: the writer's own, and the
 * one that wrote to this person last before the others of its kind. Never a
 * campaign's mailbox ahead of the writer's own: it may carry somebody else's name.
 */
export function bestMailboxFirst<T extends WritingMailbox>(mailboxes: T[], wroteLast: number | null | undefined): T[] {
  const rank = (m: T) => (m.own ? 0 : 2) + (m.id === wroteLast ? 0 : 1);
  return [...mailboxes].sort((a, b) => rank(a) - rank(b));
}
