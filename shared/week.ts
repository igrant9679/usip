/**
 * The days of a week, Monday first, as plain dates ("2027-01-04"), and a task
 * typed in one line with its day in it ("Call the bank friday"). Shared, so
 * the page names the same days the server reads (owner, 2027-01-01).
 */
const DAY = 86_400_000;
const at = (day: string) => Date.parse(`${day}T12:00:00Z`);

export const addDays = (day: string, n: number): string => new Date(at(day) + n * DAY).toISOString().slice(0, 10);

/** 0 for Monday to 6 for Sunday. */
export const weekdayOf = (day: string): number => (new Date(at(day)).getUTCDay() + 6) % 7;

/** How far back and ahead the page goes: a year. */
export const MAX_WEEKS = 52;

export type Week = { start: string; end: string; days: string[] };

/** The week `offset` weeks from the one `today` is in. */
export function weekOf(today: string, offset = 0): Week {
  const start = addDays(today, offset * 7 - weekdayOf(today));
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  return { start, end: days[6]!, days };
}

/** "Dec 28 – Jan 3", with the year when it isn't this one. */
export function weekLabel(w: Week, today: string): string {
  const say = (day: string) => new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC", month: "short", day: "numeric", ...(w.start.slice(0, 4) !== today.slice(0, 4) && w.end.slice(0, 4) !== today.slice(0, 4) ? { year: "numeric" } : {}),
  }).format(at(day));
  return `${say(w.start)} – ${say(w.end)}`;
}

export function weekTitle(offset: number): string {
  if (offset === 0) return "This week";
  if (offset === 1) return "Next week";
  if (offset === -1) return "Last week";
  return offset > 0 ? `In ${offset} weeks` : `${-offset} weeks ago`;
}

const NAMES = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const SHORT = ["mon", "tue", "tues", "wed", "thu", "thur", "thurs", "fri", "sat", "sun"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const WEEKDAY = `${NAMES.join("|")}|${SHORT.join("|")}`;
const MONTH = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
/** The day, at the end of what was typed: "may" and "sat" are words too, and only there are they a day. */
const ENDS = new RegExp(
  `(?:^|[\\s,])(?:(?:by|on|due|for|before)\\s+)?(today|tonight|tomorrow|tmrw|next week|in (\\d{1,2}) (day|week)s?|(?:(next|this)\\s+)?(${WEEKDAY})|(${MONTH})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?|(\\d{1,2})/(\\d{1,2}))[.!]?$`, "i");

export type QuickTask = { title: string; day: string | null; type: "call" | "email" | "meeting_prep" | "todo" };

const kindOf = (title: string): QuickTask["type"] =>
  /^(?:call|phone|ring)\b/i.test(title) ? "call" : /^(?:e-?mail|write to|reply to)\b/i.test(title) ? "email" : /^prep(?:are)?\b.*\bmeeting\b/i.test(title) ? "meeting_prep" : "todo";

/** A month and a day, the next time it comes round. Null for one no calendar has. */
function monthDay(month: number, day: number, today: string): string | null {
  for (const year of [Number(today.slice(0, 4)), Number(today.slice(0, 4)) + 1]) {
    const d = new Date(Date.UTC(year, month, day, 12));
    if (d.getUTCMonth() !== month || d.getUTCDate() !== day) continue;
    const iso = d.toISOString().slice(0, 10);
    if (iso >= today) return iso;
  }
  return null;
}

/** What was typed, taken apart. Without a day at its end it is a task with no date. */
export function readQuickTask(typed: string, today: string): QuickTask | null {
  const text = typed.replace(/\s+/g, " ").trim();
  if (!text) return null;
  const m = ENDS.exec(text);
  const rest = m ? text.slice(0, m.index).replace(/[\s,;:-]+$/, "").trim() : text;
  const plain: QuickTask = { title: text, day: null, type: kindOf(text) };
  // "Friday" alone is no task with a day; it is what they typed.
  if (!m || !rest) return plain;
  const [, whole, count, unit, which, weekday, month, monthDayNo, slashMonth, slashDay] = m;
  const said = whole!.toLowerCase();
  let day: string | null = null;
  if (said === "today" || said === "tonight") day = today;
  else if (said === "tomorrow" || said === "tmrw") day = addDays(today, 1);
  else if (said === "next week") day = weekOf(today, 1).start;
  else if (count) day = addDays(today, Number(count) * (unit!.toLowerCase() === "week" ? 7 : 1));
  else if (weekday) {
    const want = NAMES.findIndex((n) => n.startsWith(weekday.toLowerCase().slice(0, 3)));
    const ahead = (want - weekdayOf(today) + 7) % 7;
    // "Friday" said on a Friday is today; "next friday" is the one in next week.
    day = which?.toLowerCase() === "next" ? addDays(weekOf(today, 1).start, want) : addDays(today, ahead);
  } else if (month) day = monthDay(MONTHS.indexOf(month.toLowerCase().slice(0, 3)), Number(monthDayNo), today);
  else if (slashMonth) day = monthDay(Number(slashMonth) - 1, Number(slashDay), today);
  return day ? { title: rest, day, type: kindOf(rest) } : plain;
}
