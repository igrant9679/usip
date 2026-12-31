/**
 * "Apr 30", or "Apr 30, 2026" (2026-12-31).
 *
 * The lists show a date without its year. That is right while the year goes
 * without saying, and it stops being right every January: last April's overdue
 * task and last spring's emails read as this coming April's.
 *
 * The year is left out in the current calendar year, and for a date close by
 * on the other side of New Year, where "Dec 30" or "Jan 4" can mean only one.
 */
const CLOSE_BY_MS = 90 * 86_400_000;

/** Spread into the date's options: `{ ...clearYear(date), month: "short", day: "numeric" }`. The reader's own calendar decides; on the server, UTC's: at New Year every date near enough to differ is close by. */
export function clearYear(date: Date | string | number, now: number = Date.now()): { year?: "numeric" } {
  const d = new Date(date);
  if (Number.isNaN(d.getTime()) || d.getFullYear() === new Date(now).getFullYear() || Math.abs(d.getTime() - now) <= CLOSE_BY_MS) return {};
  return { year: "numeric" };
}
