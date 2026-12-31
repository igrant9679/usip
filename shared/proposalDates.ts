/**
 * Moving a waiting invite to new times without rewriting it (2026-12-31).
 *
 * A proposal nobody has answered goes out of date: its offered times pass, and
 * the nightly run gave it new ones by having the model write the whole invite
 * again. One workspace had 154 proposals waiting, some for four months, and
 * about 17 of them were rewritten every weekday. It also threw away whatever a
 * person had changed in the text. The invite names its times exactly as they
 * were offered (services/meetingScheduler asks for that), so the old ones can
 * be swapped for the new and the rest left as it is.
 */
import { formatInZone } from "./availability";

const plain = (s: string) => s.replace(/[\u00a0\u202f]/g, " ");

/**
 * Anything else that ties a sentence to a date. Deliberately wide: a false
 * match only means the model is asked, as before, while a miss would send
 * somebody "next Thursday" in an invite for the week after.
 */
const NAMES_A_DATE = new RegExp([
  String.raw`\b(?:mon(?:day)?|tue(?:s(?:day)?)?|wed(?:s|nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)s?\b`,
  String.raw`\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d`,
  String.raw`\b(?:january|february|april|june|july|august|september|october|november|december)\b`,
  // March and May are ordinary words too, so only where they are plainly the month.
  String.raw`\b(?:in|by|before|after|since|until|early|late|mid)[- ](?:march|may)\b`,
  String.raw`\b\d{1,2}(?::\d{2})?\s*[ap]\.?m\b`,
  String.raw`\b(?!24\/7\b)\d{1,2}[:/]\d{1,2}\b`,
  String.raw`\b\d{1,2}(?:st|nd|rd|th)\b`,
  String.raw`\b20\d\d\b`,
  String.raw`\b(?:today|tomorrow|tonight|yesterday|ago|noon|weekend|holidays?|christmas|thanksgiving|new year)\b`,
  String.raw`\b(?:year|quarter|month|week)[- ]end\b|\bq[1-4]\b`,
  String.raw`\b(?:this|next|last|coming|end of(?: the)?)\s+(?:week|month|quarter|year|spring|summer|fall|autumn|winter)\b`,
  String.raw`\b(?:next|coming|past|last)\s+(?:few|couple(?:\s+of)?|\w+)\s+(?:days|weeks|months)\b`,
].join("|"), "i");

/**
 * The same invite, offering `newTimes`. Null when that cannot be done safely:
 * the text names its times in some other way, there are more or fewer new ones
 * than old, or it says something else that a new date would make untrue.
 */
export function moveInviteTimes(message: string | null | undefined, oldTimes: unknown, newTimes: string[], timezone: string): string | null {
  const text = plain(message ?? "");
  if (!text.trim() || !newTimes.length) return null;
  if (!NAMES_A_DATE.test(text)) return text; // it says "these times" and leaves them to the links
  const old = Array.isArray(oldTimes) ? oldTimes.filter((t): t is string => typeof t === "string" && Number.isFinite(Date.parse(t))) : [];
  if (!old.length || old.length !== newTimes.length) return null;
  const was = old.map((t) => plain(formatInZone(t, timezone)));
  // Each named once: marked first and filled in after, so a new time that
  // equals another old one is never replaced a second time.
  let marked = text;
  for (let i = 0; i < was.length; i++) {
    if (marked.split(was[i]).length !== 2) return null;
    marked = marked.replace(was[i], `\u0001${i}\u0002`);
  }
  if (NAMES_A_DATE.test(marked.replace(/\u0001\d+\u0002/g, " "))) return null;
  return marked.replace(/\u0001(\d+)\u0002/g, (_m, i) => plain(formatInZone(newTimes[Number(i)], timezone)));
}
