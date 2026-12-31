/**
 * The words of a received email (2026-12-31).
 *
 * Many emails arrive as HTML only: a connected Microsoft mailbox sends no
 * plain-text part at all, and neither does a message whose only body is HTML.
 * Those were stored with an empty text, so a person opening one read "(no
 * plain-text body)", its preview line was blank, and the reply reader was
 * handed the first 2,000 characters of raw HTML, which in an Outlook email
 * are all styling. Every reader of a received email's text comes here.
 */
import { and, eq, inArray } from "drizzle-orm";
import { emailReplies } from "../../drizzle/schema";
import type { getDb } from "../db";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Bodies = { bodyText?: string | null; bodyHtml?: string | null };

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ensp: " ", emsp: " ", thinsp: " ", zwnj: "", zwj: "", shy: "",
  ndash: "–", mdash: "—", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", hellip: "…", bull: "•", middot: "·",
  copy: "©", reg: "®", trade: "™", euro: "€", pound: "£", deg: "°", eacute: "é", egrave: "è", aacute: "á", iacute: "í",
  oacute: "ó", uacute: "ú", ntilde: "ñ", ccedil: "ç", uuml: "ü", ouml: "ö", auml: "ä",
};

/** Pictures written into the HTML itself: a signature logo can be most of an email's size. */
const INLINE_PICTURE = /data:[a-z]+\/[a-z0-9.+-]+;base64,[a-z0-9+/=\s]+/gi;

/** Padding senders put after the preview line, and other marks nobody sees. */
const INVISIBLE = /[\u00AD\u034F\u200B-\u200F\u2060-\u2064\uFEFF]/g;

function decoded(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n > 0 && n < 0x110000 && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : " ";
    }
    return ENTITIES[e.toLowerCase()] ?? ENTITIES[e] ?? m;
  });
}

/**
 * The HTML without the parts that are never words: styling, scripts, and
 * comments (Outlook keeps its own styling in those). Read once from start to
 * end, because a stranger wrote it: a pattern that looks for each part's end
 * again and again can be made to hold the server up for minutes.
 */
function withoutHiddenParts(s: string): string {
  // Lower case for the letters A to Z only, so positions stay the same.
  const low = s.replace(/[A-Z]+/g, (m) => m.toLowerCase());
  const open = /<!--|<(style|script|title|noscript|svg|head)(?=[\s>/])/g;
  const endless = new Set<string>();
  let out = "";
  let at = 0;
  for (let m = open.exec(low); m; m = open.exec(low)) {
    const tag = m[1] ?? "--";
    if (endless.has(tag)) continue;
    const close = low.indexOf(tag === "--" ? "-->" : `</${tag}`, open.lastIndex);
    if (close < 0) {
      endless.add(tag);
      // Cut short in the middle of its styling: nothing after it is words.
      if (tag === "--" || tag === "style" || tag === "script") return out + s.slice(at, m.index);
      continue;
    }
    out += s.slice(at, m.index) + " ";
    const end = low.indexOf(">", close);
    at = end < 0 ? s.length : end + 1;
    open.lastIndex = at;
  }
  return out + s.slice(at);
}

/** An email's HTML as the words in it: no styling, comments or links' addresses; a line stays a line. */
export function emailText(html: string | null | undefined): string {
  const s = withoutHiddenParts(String(html ?? "").replace(INLINE_PICTURE, "").slice(0, 400_000))
    // A line break in the source is only a space on the page.
    .replace(/\s+/g, " ")
    .replace(/<[bh]r\b[^<>]*>|<\/(?:p|div|h[1-6]|li|tr|table|blockquote|pre|ul|ol) ?>/gi, "\n")
    .replace(/<li\b[^<>]*>/gi, "\n- ")
    .replace(/<\/t[dh] ?>/gi, " ")
    .replace(/<[^>]*(?:>|$)/g, "");
  return decoded(s)
    .replace(INVISIBLE, "")
    .replace(/[ \t\u00A0]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * The warning a company's own mail system puts on top of mail from outside
 * ("CAUTION: This email originated from outside of…"). It is not what the
 * person wrote, and it filled the whole preview line. The email itself, in the
 * mailbox, still shows it.
 */
const OUTSIDE = /(?:originated|came|sent|received) (?:from )?(?:an? )?(?:outside|external)|external (?:sender|email|e-mail|source|message)|from outside (?:of )?(?:the|your|our)\b/i;
const LEADING_WARNING = [/^\[[^\]]{20,900}\]\s*/, /^(?:\*+ ?)?(?:caution|warning|external|attention|be careful|this (?:email|e-mail|message))\b[^\n]{0,600}(?:\n+|$)/i];
function withoutOutsideWarning(text: string): string {
  for (const re of LEADING_WARNING) {
    const m = re.exec(text);
    if (!m || !OUTSIDE.test(m[0])) continue;
    const rest = text.slice(m[0].length).trim();
    // The warning alone is still better than nothing.
    if (rest) return rest;
  }
  return text;
}

/** What a received email says: its text, or the words in its HTML when it came without one. */
export function replyText(r: Bodies): string {
  const text = String(r.bodyText ?? "").trim();
  return withoutOutsideWarning(text || emailText(r.bodyHtml));
}

/** An email's own plain text, or the words in its HTML: for a message shown or quoted whole, warning and all. */
export function textOrWords(text: string | null | undefined, html: string | null | undefined): string {
  return String(text ?? "").trim() ? String(text) : emailText(html);
}

/** What a `text` column holds, in bytes, with a little to spare. */
export const TEXT_COLUMN_BYTES = 65_000;
function clipBytes(s: string, max: number): string {
  const b = Buffer.from(s, "utf8");
  // A cut in the middle of a character leaves a replacement mark: drop it.
  return b.length <= max ? s : b.subarray(0, max).toString("utf8").replace(/\uFFFD+$/, "");
}

/**
 * The two bodies as they are stored. A column holds 64 KB, and the database
 * refuses the whole email when either is longer: a reply with a logo in its
 * signature was never recorded, so nobody was told and its sequence went on.
 * The pictures go first, then the end of a very long thread. The full email
 * is still read from the mailbox itself.
 */
export function storableBodies(d: { bodyText: string; bodyHtml: string }): { bodyText: string; bodyHtml: string } {
  const html = String(d.bodyHtml ?? "");
  const text = textOrWords(d.bodyText, html);
  return {
    bodyText: clipBytes(text, TEXT_COLUMN_BYTES),
    bodyHtml: clipBytes(Buffer.byteLength(html, "utf8") > TEXT_COLUMN_BYTES ? html.replace(INLINE_PICTURE, "") : html, TEXT_COLUMN_BYTES),
  };
}

/**
 * The words of these stored emails by id. The HTML is read only for the ones
 * stored without a text (before 2026-12-31), so a list stays quick.
 */
export async function textsOf(db: Db, workspaceId: number, rows: Array<{ id: number; bodyText: string | null }>): Promise<Map<number, string>> {
  const out = new Map(rows.map((r) => [r.id, replyText(r)]));
  const blank = rows.filter((r) => !out.get(r.id)).map((r) => r.id);
  if (blank.length) {
    const html = await db.select({ id: emailReplies.id, bodyHtml: emailReplies.bodyHtml }).from(emailReplies)
      .where(and(eq(emailReplies.workspaceId, workspaceId), inArray(emailReplies.id, blank)));
    for (const h of html) out.set(h.id, replyText({ bodyHtml: h.bodyHtml }));
  }
  return out;
}
