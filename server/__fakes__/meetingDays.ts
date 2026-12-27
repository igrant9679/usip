/**
 * Fixture days for meeting tests. A date that floats off Date.now() lands on
 * whatever is three days away, and since 2026-12-26 a meeting is not offered
 * on a public holiday: "three days from now" would have failed every year in
 * the days before New Year and Christmas, and on ten more days in New York.
 */
import { publicHolidayOn } from "@shared/publicHolidays";

const DAY = 86_400_000;

/** Midnight UTC of the first of `run` days in a row, `ahead` or more days from now, none of them a holiday (nor, asked for, a weekend). */
export function meetingDay(ahead: number, run = 1, opts: { weekdays?: boolean } = {}): number {
  const ok = (ms: number) => {
    const d = new Date(ms);
    if (opts.weekdays && [0, 6].includes(d.getUTCDay())) return false;
    // The United States list holds every day the shorter one does.
    return !publicHolidayOn(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), "America/New_York");
  };
  let start = Math.ceil((Date.now() + ahead * DAY) / DAY) * DAY;
  while (!Array.from({ length: run }, (_, i) => ok(start + i * DAY)).every(Boolean)) start += DAY;
  return start;
}
