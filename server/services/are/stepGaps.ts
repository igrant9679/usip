/**
 * Gaps a writer left in a campaign message (2027-01-01).
 *
 * Of 1,420 written sequences 28 had one: "[Your Name]" under "Best,", "grab
 * time here: [calendar link]", "[Download it here]({{resourceLink}})" for a
 * checklist nobody has. Nothing looked for them. A tag the merge doesn't know
 * is taken out, which left "[Download it here]()", and square brackets went to
 * the person as they stood.
 *
 * Two kinds of gap ask for something Velocity knows, and fillKnownGaps fills
 * them: who signs the message, and where to book. Any other needs a person.
 * While a message that has not gone holds one, nothing goes to that person:
 * the step after it speaks of the one before.
 */
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { areExecutionQueue, prospectIntelligence, prospectQueue } from "../../../drizzle/schema";
import { htmlBodyToText, isHtmlBody } from "@shared/emailBody";
import { isPlaceholderToken } from "@shared/fieldHygiene";
import { normalizeMergeKey, parseMergeToken } from "@shared/mergeKeys";
import type { getDb } from "../../db";
import { isDeferredSenderToken } from "../../mergeVars";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

/** The merge fields applyMerge fills for a campaign message, besides the sender's own. */
export const STEP_FIELDS = ["firstName", "lastName", "company", "companyName", "title", "bookingLink"] as const;
const KNOWN = new Set(STEP_FIELDS.map(normalizeMergeKey));

/** "[your name]", "[Sender's name]": whoever sends it. */
const SIGNER = /\[\s*(?:your|my|sender(?:'s)?|rep(?:'s)?)[ _]+(?:full[ _]+|first[ _]+)?name\s*\](?!\()/gi;
/** "[Name]" alone on the line under "Best,". Anywhere else it may be the reader's. */
const SIGNED = /(\n[ \t]*[^\n,]{2,30},[ \t]*\n+[ \t]*)\[\s*name\s*\](?=[ \t]*(?:\n|$))/gi;
/** "[calendar link]", "[CALENDAR_URL]", "[Schedule here]", "[Link to calendar / reply to schedule]". */
const CALENDAR = /\[\s*(?:(?:insert|my|your|the|link to(?: my| your| the)?)[ _]+)*(?:calendar|calendly|booking|scheduling|schedule|meeting)(?:[ _]+(?:link|url|page|here))?\s*(?:[:/][^\]\n]*)?\](?!\()/gi;
/** "Calendar: [link]". */
const CALENDAR_LINK = /(\bcalendar[^\n[\]]{0,12}:[ \t]*)\[\s*link\s*\](?!\()/gi;

/** The gaps that ask for what Velocity knows, as the merge fields that fill them. */
export function fillKnownGaps(text: string): string {
  return String(text ?? "")
    // "{{bookingLink}}}" is a dead link once the address is in.
    .replace(/\{{2,}[ \t]*([^{}\n]+?)[ \t]*\}{2,}/g, "{{$1}}")
    .replace(SIGNER, "{{senderName}}")
    .replace(SIGNED, "$1{{senderName}}")
    .replace(CALENDAR, "{{bookingLink}}")
    .replace(CALENDAR_LINK, "$1{{bookingLink}}");
}

/** Something stands there when the message goes: a field with a value, or its own fallback. */
function filled(inner: string): boolean {
  const { name, fallback } = parseMergeToken(inner);
  return !!fallback || (!!name && (KNOWN.has(normalizeMergeKey(name)) || isDeferredSenderToken(name)));
}
function goesSomewhere(target: string): boolean {
  const t = target.trim();
  const tag = /^\{\{([^}]+)\}\}$/.exec(t);
  return tag ? filled(tag[1]!) : /^(?:https?:\/\/|mailto:|tel:)\S/i.test(t);
}
/** Square brackets a person writes on purpose. */
const MEANT = /^(?:x|sic|pdf|video|external)$/i;

/** What a message still leaves open, in the words that stand there. [] when it can go. */
export function gapsIn(raw: string | null | undefined): string[] {
  const src = fillKnownGaps(String(raw ?? ""));
  const text = isHtmlBody(src) ? htmlBodyToText(src) : src;
  const gaps = new Set<string>();
  const rest = text.replace(/\[([^[\]\n]{1,160})\](?:\(((?:[^()\n]|\([^()\n]*\))*)\))?/g, (_, label: string, target: string | undefined) => {
    const words = label.trim();
    if (target !== undefined) { if (!goesSomewhere(target)) gaps.add(`[${words}]`); }
    else if (/\p{L}/u.test(words) && !MEANT.test(words)) gaps.add(`[${words}]`);
    return " ";
  });
  for (const m of rest.matchAll(/\{\{([^}]*)\}\}/g)) if (!filled(m[1]!)) gaps.add(m[0]);
  for (const m of rest.matchAll(/<[^<>\n]{1,40}>/g)) if (isPlaceholderToken(m[0]) || /^<\s*(?:insert|your)\b/i.test(m[0])) gaps.add(m[0]);
  return Array.from(gaps);
}

/** One message that waits for a person: which step it is (0-based, as stored), and what it leaves open. */
export type StepGap = { stepIndex: number; gaps: string[] };
type Written = { stepIndex?: unknown; step?: unknown; subject?: unknown; body?: unknown };

export function gapsInStep(s: Written | null | undefined): string[] {
  // A subject that only says "<UNKNOWN>" counts as none, and gets the standard one (stepText stepSubject).
  const subject = typeof s?.subject === "string" && !isPlaceholderToken(s.subject) ? s.subject : "";
  return Array.from(new Set([...gapsIn(subject), ...gapsIn(typeof s?.body === "string" ? s.body : "")]));
}

/**
 * Who in a campaign is not written to until a gap is filled, and where it is:
 * the steps on the calendar of people in a sequence, and the written sequence
 * of approved people who start next. What went out already is not looked at.
 */
export async function peopleWithGaps(db: Db, workspaceId: number, where: { campaignId: number; ids?: number[] }): Promise<Map<number, StepGap[]>> {
  const out = new Map<number, StepGap[]>();
  const add = (id: number, stepIndex: number, step: Written | null) => {
    const gaps = gapsInStep(step);
    if (gaps.length) out.set(id, [...(out.get(id) ?? []), { stepIndex, gaps }].sort((a, b) => a.stepIndex - b.stepIndex));
  };
  const queued = await db.select({ id: areExecutionQueue.prospectQueueId, stepIndex: areExecutionQueue.stepIndex, content: areExecutionQueue.messageContent })
    .from(areExecutionQueue)
    .innerJoin(prospectQueue, and(eq(prospectQueue.id, areExecutionQueue.prospectQueueId), eq(prospectQueue.workspaceId, areExecutionQueue.workspaceId)))
    .where(and(
      eq(areExecutionQueue.workspaceId, workspaceId),
      eq(areExecutionQueue.campaignId, where.campaignId),
      inArray(areExecutionQueue.status, ["scheduled", "paused"]),
      // Somebody who answered, or was taken out, gets nothing more as it is.
      inArray(prospectQueue.sequenceStatus, ["approved", "enrolled", "paused"]),
      where.ids ? inArray(areExecutionQueue.prospectQueueId, where.ids) : undefined,
    ));
  for (const r of queued) add(r.id, r.stepIndex, r.content as Written | null);
  if (where.ids) return out; // Asked about people whose steps are due.
  const next = await db.select({ id: prospectQueue.id, steps: prospectIntelligence.generatedSequence })
    .from(prospectQueue)
    .innerJoin(prospectIntelligence, and(eq(prospectIntelligence.prospectQueueId, prospectQueue.id), eq(prospectIntelligence.workspaceId, prospectQueue.workspaceId)))
    .where(and(
      eq(prospectQueue.workspaceId, workspaceId),
      eq(prospectQueue.campaignId, where.campaignId),
      eq(prospectQueue.sequenceStatus, "approved"),
      isNotNull(prospectIntelligence.generatedSequence),
    ));
  for (const r of next) {
    if (!Array.isArray(r.steps)) continue;
    (r.steps as Written[]).forEach((s, i) => add(r.id, typeof s?.stepIndex === "number" ? s.stepIndex : typeof s?.step === "number" ? s.step : i, s));
  }
  return out;
}
