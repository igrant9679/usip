/**
 * Rich-text HTML as the words in it: a paragraph or line break stays a line
 * break, tags go, the common entities are decoded. For text on its way into a
 * prompt or a plain field, never for anything shown as HTML.
 */
export function plainText(html: string | null | undefined): string {
  return String(html ?? "")
    .replace(/<\/(p|h[1-6]|li|tr|div)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
