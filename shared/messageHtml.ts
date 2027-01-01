/**
 * A note somebody typed, as it goes into an email Velocity writes (2027-01-01).
 *
 * The note beside a proposal is written in the formatted editor, which gives
 * HTML, and the email escaped it like plain text: the client read
 * "<p>Lovely to talk today.</p>". Here the editor's own marks are kept and
 * everything else stays what it is: text. Nothing of a tag is copied but its
 * name, a web or mail address, and how a paragraph is lined up.
 */
import { escapeHtml } from "./escapeHtml";
import { plainText } from "./htmlText";

const FROM_EDITOR = /^\s*<(p|h[1-6]|ul|ol|blockquote|pre|hr)[\s>/]/i;
const KEPT = new Set(["p", "br", "strong", "b", "em", "i", "u", "s", "ul", "ol", "li", "blockquote", "h1", "h2", "h3", "h4", "code", "pre", "hr"]);

export function messageHtml(note: string | null | undefined): string {
  const text = String(note ?? "").trim();
  if (!FROM_EDITOR.test(text)) return escapeHtml(text).replace(/\r?\n/g, "<br>");
  // An editor left empty gives an empty paragraph.
  if (!plainText(text)) return "";
  const links: boolean[] = []; // Which of the open links were kept, so that each closes only its own.
  return text.replace(/<(\/?)([a-z][a-z0-9]*)((?:"[^"]*"|'[^']*'|[^'">])*)>|[<>]/gi, (all, close: string, name: string | undefined, attrs: string) => {
    if (!name) return all === "<" ? "&lt;" : "&gt;";
    const tag = name.toLowerCase();
    if (tag === "a") {
      if (close) return links.pop() ? "</a>" : "";
      // Read as the browser would: "&amp;" in an address is "&".
      const href = /\shref="([^"]*)"/i.exec(attrs)?.[1]?.replace(/&amp;/g, "&").trim() ?? "";
      const ok = /^(https?:\/\/|mailto:)[^\s]+$/i.test(href);
      links.push(ok);
      return ok ? `<a href="${escapeHtml(href)}">` : "";
    }
    if (!KEPT.has(tag)) return "";
    if (close) return `</${tag}>`;
    const align = /\sstyle="text-align:\s*(center|right|justify)\s*;?"/i.exec(attrs)?.[1];
    return align ? `<${tag} style="text-align:${align.toLowerCase()}">` : `<${tag}>`;
  });
}
