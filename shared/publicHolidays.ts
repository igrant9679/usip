/**
 * publicHolidays.ts — the days a meeting is not offered on because offices are
 * closed.
 *
 * Found 2026-12-26: three of nine worthwhile proposals offered nothing but
 * New Year's Day. The slot generator knew weekends and nothing else.
 *
 * Which days count depends on where the workspace is, read from its time zone:
 *   a United States zone   the eleven federal holidays, and the weekday they
 *                          are observed on when one falls on a weekend
 *   anywhere else          New Year's Day and Christmas Day only. Other
 *                          countries' calendars are not known here, and a
 *                          guess would drop working days.
 *
 * Pure: a calendar date in, a name or null out.
 */
import { localDateOf, safeTimezone } from "./availability";

const US_ZONES = new Set([
  "America/New_York", "America/Detroit", "America/Chicago", "America/Menominee", "America/Denver", "America/Boise",
  "America/Phoenix", "America/Los_Angeles", "America/Anchorage", "America/Juneau", "America/Sitka", "America/Metlakatla",
  "America/Yakutat", "America/Nome", "America/Adak", "America/Louisville", "America/Fort_Wayne", "America/Indianapolis",
  "America/Shiprock", "America/Puerto_Rico", "Pacific/Honolulu", "Pacific/Guam",
  "EST5EDT", "CST6CDT", "MST7MDT", "PST8PDT", "EST", "MST", "HST", "Navajo",
]);

export function isUsTimezone(timezone: string | null | undefined): boolean {
  const tz = String(timezone ?? "");
  return US_ZONES.has(tz) || /^(US|America\/(Indiana|Kentucky|North_Dakota))\//.test(tz);
}

/** Day of the week (0 = Sunday) of a calendar date. */
const dow = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).getUTCDay();
/** The nth given weekday of a month. */
const nth = (y: number, m: number, weekday: number, n: number) => 1 + ((weekday - dow(y, m, 1) + 7) % 7) + (n - 1) * 7;
/** The last Monday of May. */
const memorialDay = (y: number) => 31 - ((dow(y, 5, 31) + 6) % 7);

const FIXED_US: readonly (readonly [number, number, string])[] = [
  [1, 1, "New Year's Day"],
  [6, 19, "Juneteenth"],
  [7, 4, "Independence Day"],
  [11, 11, "Veterans Day"],
  [12, 25, "Christmas Day"],
];

/** The holiday a calendar date is, in this time zone's country, or null. */
export function publicHolidayOn(y: number, m: number, d: number, timezone: string | null | undefined): string | null {
  if (!isUsTimezone(timezone)) return m === 1 && d === 1 ? "New Year's Day" : m === 12 && d === 25 ? "Christmas Day" : null;

  for (const [hm, hd, name] of FIXED_US) if (m === hm && d === hd) return name;
  if (m === 1 && d === nth(y, 1, 1, 3)) return "Martin Luther King Jr. Day";
  if (m === 2 && d === nth(y, 2, 1, 3)) return "Presidents' Day";
  if (m === 5 && d === memorialDay(y)) return "Memorial Day";
  if (m === 9 && d === nth(y, 9, 1, 1)) return "Labor Day";
  if (m === 10 && d === nth(y, 10, 1, 2)) return "Columbus Day";
  if (m === 11 && d === nth(y, 11, 4, 4)) return "Thanksgiving Day";

  // Observed: Saturday's is kept on the Friday before, Sunday's on the Monday
  // after. The neighbouring day is read as a date, so 31 December finds the
  // New Year's Day of the year that follows.
  const weekday = dow(y, m, d);
  const shift = weekday === 5 ? 1 : weekday === 1 ? -1 : 0;
  if (shift) {
    const near = new Date(Date.UTC(y, m - 1, d + shift));
    for (const [hm, hd, name] of FIXED_US) if (near.getUTCMonth() + 1 === hm && near.getUTCDate() === hd) return `${name} (observed)`;
  }
  return null;
}

/**
 * What the booking link's holiday switch does, in this time zone's country.
 * Said beside the switch, because outside the United States it blocks two days
 * and not the ones a reader there would expect.
 */
export function bookingHolidayNote(skip: boolean, timezone: string | null | undefined): string {
  if (!skip) return "People can book you on a public holiday that falls on one of your bookable days.";
  return isUsTimezone(timezone)
    ? "Nobody can book you on a US federal holiday, or on the weekday it's observed when it falls on a weekend."
    : "Nobody can book you on New Year's Day or Christmas Day. Velocity doesn't know other holidays in this time zone, so mark those as busy on your calendar.";
}

/** The holiday an instant falls on, as that day is read in `timezone`, or null. An unreadable time is no holiday. */
export function publicHolidayAt(time: Date | string | number, timezone: string | null | undefined): string | null {
  const ms = new Date(time).getTime();
  if (!Number.isFinite(ms)) return null;
  const { y, m, d } = localDateOf(safeTimezone(timezone), ms);
  return publicHolidayOn(y, m, d, timezone);
}
