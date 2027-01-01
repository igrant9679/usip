/** What Home's cards say about a task or a reply, and in which order. */
import { taskDueState } from "@shared/taskRules";

/** People under the filter the server counts (services/suggestedPeople.ts, UNCONFIRMED_FITS), best fit first. */
export const UNCONFIRMED_FITS_HREF = "/v2/people?fit=excellent,good&emailStatus=unknown&hasEmail=1&sort=fit";
/** And those with a confirmed address who have had no email (UNWRITTEN_FITS). */
export const UNWRITTEN_FITS_HREF = "/v2/people?fit=excellent,good&emailStatus=valid&outreach=untouched&sort=fit";

type Dated = { dueAt?: Date | string | null };
const ms = (d: Date | string | null | undefined) => (d ? new Date(d).getTime() : NaN);

/**
 * The tasks to look at now: due later today, then the ones that slipped, the
 * latest first, then what is coming, then the undated. By due date alone, a
 * list from months ago filled all five places and today's never showed.
 */
export function tasksForHome<T extends Dated>(rows: readonly T[], timeZone: string, nowMs: number): T[] {
  const place = { today: 0, overdue: 1, upcoming: 2, none: 3 };
  return rows
    .map((t, i) => ({ t, i, state: taskDueState(t.dueAt, nowMs, timeZone) }))
    .sort((a, b) => place[a.state] - place[b.state]
      || (a.state === "none" ? 0 : a.state === "overdue" ? ms(b.t.dueAt) - ms(a.t.dueAt) : ms(a.t.dueAt) - ms(b.t.dueAt))
      || a.i - b.i)
    .map((x) => x.t);
}

/** A day as people say it, with the year only when it isn't this one. */
export function dayOf(d: Date | string | null | undefined, timeZone: string, nowMs: number): string {
  const at = ms(d);
  if (Number.isNaN(at)) return "";
  const year = (n: number) => new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric" }).format(n);
  return new Intl.DateTimeFormat("en-US", { timeZone, month: "short", day: "numeric", ...(year(at) === year(nowMs) ? {} : { year: "numeric" }) }).format(at);
}

export function dueLabel(t: Dated, timeZone: string, nowMs: number): { text: string; late: boolean } {
  const state = taskDueState(t.dueAt, nowMs, timeZone);
  if (state === "none") return { text: "No due date", late: false };
  if (state === "today") return { text: "Due today", late: false };
  const day = dayOf(t.dueAt, timeZone, nowMs);
  return state === "overdue" ? { text: day === dayOf(new Date(nowMs), timeZone, nowMs) ? "Was due today" : `Was due ${day}`, late: true } : { text: `Due ${day}`, late: false };
}

/** Who wrote: their name, or the address when it came without one. */
export function replyFrom(r: { fromName?: string | null; fromEmail?: string | null }): string {
  return r.fromName?.trim() || r.fromEmail?.trim() || "Unknown sender";
}

/** The subject without the Re: a reply always has. */
export function replySubject(subject: string | null | undefined): string {
  return (subject ?? "").replace(/^(?:\s*re\s*:)+\s*/i, "").trim() || "No subject";
}

export type CardState = "ready" | "loading" | "failed";
/** A card is ready when all it shows has arrived. Until then "No open tasks" would be a guess. */
export function cardState(...queries: Array<{ data?: unknown; isError?: boolean }>): CardState {
  if (queries.every((q) => q.data !== undefined)) return "ready";
  return queries.some((q) => q.data === undefined && q.isError) ? "failed" : "loading";
}
