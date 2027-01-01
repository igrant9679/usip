/**
 * What somebody wrote when they first came to us, as one sentence of a notice
 * (2027-01-01). The stranger's own words: quoted, on one line, and cut short.
 */
export function theyWrote(text: string | null | undefined, max = 300): string {
  const t = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!t) return "";
  return `They wrote: “${t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t}”`;
}

/** A booking made in the website chat carries the chat's own summary where a booker's note goes. */
export const FROM_CHAT = "From website chat: ";

/** A booking's note for the host: the booker's words quoted, the chat's summary as it is. */
export function bookingNote(note: string | null | undefined, max = 300): string {
  const t = String(note ?? "").trim();
  return t.startsWith(FROM_CHAT) ? t.slice(0, max) : theyWrote(t, max);
}
