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
import { formatInZone, safeTimezone } from "./availability";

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
 * the text says something else that a new date would make untrue, or names
 * times that were never the offered ones.
 */
export function moveInviteTimes(message: string | null | undefined, oldTimes: unknown, newTimes: string[], timezone: string, now: Date = new Date()): string | null {
  const text = plain(message ?? "");
  if (!text.trim() || !newTimes.length) return null;
  if (!NAMES_A_DATE.test(text)) return text; // it says "these times" and leaves them to the links
  const old = Array.isArray(oldTimes) ? oldTimes.filter((t): t is string => typeof t === "string" && Number.isFinite(Date.parse(t))) : [];
  if (!old.length) return null;
  const same = old.length === newTimes.length ? swapEach(text, old, newTimes, timezone) : null;
  if (same !== null) return same;
  // Times written another way ("Thu, Jan 7 at 1:00 PM or 3:00 PM"), or more or fewer of them.
  const said = nameOnlyOffered(text, old, newTimes, timezone, now);
  return NAMES_A_DATE.test(withoutNamed(said, newTimes, timezone)) ? null : said;
}

/** Each old time's exact words for the new one's. Null unless every one is there once and nothing else names a date. */
function swapEach(text: string, old: string[], newTimes: string[], timezone: string): string | null {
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

/* ── an invite names only the times it offers (2027-01-01) ─────────────── */

/**
 * The invite's text spells out its times, and the links under it are worked out
 * when it is sent. A time that had passed, had been taken, or fell on a holiday
 * lost its link and kept its words: "Does Thursday, Dec 31 work?" above two
 * links for January. All 40 invites waiting in two workspaces named every time.
 */
const WEEKDAY = String.raw`(?:mon(?:day)?|tue(?:s(?:day)?)?|wed(?:s|nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)`;
const MONTH = String.raw`(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)`;
const HALF = String.raw`[ap](?:\.m\.|m\b)`;
const ZONES = ["E[SD]?T", "C[SD]?T", "M[SD]?T", "P[SD]?T", "UTC", "(?:eastern|central|mountain|pacific)(?:\\s+time)?"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const COUNTS = ["zero", "one", "two", "three", "four", "five"];
/** What stands between the times of one list. */
const BETWEEN = /^[\s,;:•*–—-]*(?:(?:at|or|and|on|either|from)\b[\s,;:•*–—-]*)*$/i;
const ABBREVIATED = /\b(?:dr|mr|mrs|ms|st|prof|jr|sr|inc|vs|no|[ap]\.m)\.$/i;

type Offer = { label: string; clock: string; zone: string; day: string; at: string; weekday: string; epochDay: number };
type Named = { day?: string; at?: string };
type Run = { start: number; end: number; items: Named[]; startsWithDay: boolean };

/** One time as an invite may name it, in the workspace's zone. */
function offerOf(time: string | Date, timezone: string): Offer {
  const label = plain(formatInZone(time, timezone)); // "Wed, Jan 6, 1:00 PM EST"
  const clock = label.split(", ").pop()!;
  const [, month, date] = /, (\w+) (\d+),/.exec(label)!;
  const [, h, min, half] = /^(\d+):(\d+) ([AP])M/.exec(clock)!;
  const day = `${MONTHS.indexOf(month.slice(0, 3).toLowerCase())}-${Number(date)}`;
  return { label, clock, zone: clock.split(" ")[2], day, at: `${day} ${hour24(h, half)}:${Number(min)}`, weekday: label.slice(0, 3).toLowerCase(), epochDay: epochDayIn(new Date(time), timezone) };
}

const hour24 = (h: string, half: string) => (Number(h) % 12) + (half.toLowerCase() === "p" ? 12 : 0);

function epochDayIn(d: Date, timezone: string): number {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: safeTimezone(timezone), year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  return Math.round(Date.parse(`${p}T00:00:00Z`) / 86_400_000);
}

/** "EST", "EDT", "ET" and "Eastern" are one clock; "UTC" is another. */
const clockOf = (zone: string) => (/^([ECMP])(?:[SD]?T|(?:as|en|oun|ac)t?\w*)(?:\s+time)?$/i.exec(zone)?.[1] ?? zone).toUpperCase();

/** The lists of times a text names, each time with the day it belongs to. `offers`: for the zones they are written in. */
function namedTimes(text: string, offers: Offer[]): Run[] {
  const zones = [...Array.from(new Set(offers.map((o) => o.zone.replace(/\+/g, "\\+")))), ...ZONES];
  const ours = new Set(offers.map((o) => clockOf(o.zone)));
  const item = new RegExp([
    String.raw`\b(?:${WEEKDAY}\.?,?\s+)?(?<month>${MONTH})\.?\s+(?<date>\d{1,2})(?:st|nd|rd|th)?\b(?:,?\s+20\d\d\b)?`,
    String.raw`\b(?:(?<h0>\d{1,2})(?::(?<m0>\d{2}))?\s*(?<a0>${HALF})?\s*[–—-]\s*)?(?<h1>\d{1,2})(?::(?<m1>\d{2}))?\s*(?<a1>${HALF})(?:\s+(?<zone>${zones.join("|")})(?!\w))?`,
  ].join("|"), "gi");
  const runs: Run[] = [];
  let last: Run | null = null;
  for (const m of Array.from(text.matchAll(item))) {
    const g = m.groups!;
    const start = m.index!, end = start + m[0].length;
    const named: Named = g.month
      ? { day: `${MONTHS.indexOf(g.month.slice(0, 3).toLowerCase())}-${Number(g.date)}` }
      : { at: g.zone && !ours.has(clockOf(g.zone)) ? `${startOf(g)} ${g.zone}` : startOf(g) };
    if (last && BETWEEN.test(text.slice(last.end, start))) { last.items.push(named); last.end = end; continue; }
    last = { start, end, items: [named], startsWithDay: !!g.month };
    runs.push(last);
  }
  // "Thu, Jan 7 at 1:00 PM, 3:00 PM" and "1:00 PM on Thu, Jan 7" both: a time
  // takes the day before it, or after it where the list leads with a time.
  let day: string | undefined;
  for (const r of runs) {
    r.items.forEach((it, i) => {
      if (it.day && !it.at) { day = it.day; return; }
      const after = r.startsWithDay ? undefined : r.items.slice(i + 1).find((x) => x.day && !x.at)?.day;
      it.day = after ?? day;
    });
  }
  return runs;
}

/** "10:00–10:30 AM" starts at 10:00 AM, "11:30–12:00 PM" at 11:30 AM. */
function startOf(g: Record<string, string>): string {
  const end = hour24(g.h1, g.a1[0]);
  if (!g.h0) return `${end}:${Number(g.m1 ?? 0)}`;
  let h = hour24(g.h0, (g.a0 ?? g.a1)[0]);
  if (!g.a0 && h > end) h -= 12;
  return `${h}:${Number(g.m0 ?? 0)}`;
}

/** The text less the offered times it names, to see whether anything else in it is a date. */
function withoutNamed(text: string, offered: string[], timezone: string): string {
  const open = readOffer(offered, timezone);
  return namedTimes(text, open.offers).filter((r) => meant(r).every(isIn(open)))
    .reverse().reduce((t, r) => `${t.slice(0, r.start)} ${t.slice(r.end)}`, text);
}

/** Where the sentence around `from`–`to` starts and ends. */
function sentenceAround(text: string, from: number, to: number): [number, number] {
  let start = 0;
  for (const m of Array.from(text.slice(0, from).matchAll(/[.?!]["')\]]*[ \t]+|\n/g))) {
    if (m[0] === "\n" || !ABBREVIATED.test(text.slice(0, m.index! + 1))) start = m.index! + m[0].length;
  }
  const rest = /[.?!]+["')\]]*(?=\s|$)|\n|$/.exec(text.slice(to))!;
  return [start, to + rest.index + (rest[0] === "\n" ? 0 : rest[0].length)];
}

const listed = (l: string[]) => (l.length < 3 ? l.join(" or ") : `${l.slice(0, -1).join(", ")}, or ${l[l.length - 1]}`);
const GREETING = /^\s*(?:hi|hello|hey|dear|good (?:morning|afternoon|evening))\b[^,.?!\n]{0,40},\s*/i;

/** What a list stands for: its times, or the day where it names no time. */
const meant = (r: Run) => (r.items.some((i) => i.at) ? r.items.filter((i) => i.at) : r.items);
const key = (i: Named) => `${i.day} ${i.at}`;
const isIn = (o: { at: Set<string>; days: Set<string> }) => (i: Named) => (i.at ? o.at.has(key(i)) : o.days.has(i.day!));

function readOffer(was: unknown, timezone: string) {
  const offers = (Array.isArray(was) ? was : []).filter((t): t is string => typeof t === "string" && Number.isFinite(Date.parse(t))).map((t) => offerOf(t, timezone));
  return { at: new Set(offers.map((o) => o.at)), days: new Set(offers.map((o) => o.day)), offers };
}

/**
 * The invite with the times in `was` that are no longer offered taken out of
 * its words. Only the list of times changes where the sentence allows it;
 * where it doesn't, that sentence becomes a question about the links below it.
 * A date or time that was never one of the offered ones is left alone, and so
 * is a text that names nothing untrue.
 */
export function nameOnlyOffered(message: string, was: unknown, offered: Array<string | Date>, timezone: string, now: Date = new Date()): string {
  const text = plain(message);
  const before = readOffer(was, timezone);
  const offers = [...offered].sort((a, b) => +new Date(a) - +new Date(b)).map((t) => offerOf(t, timezone));
  if (!offers.length) return message;
  const open = { at: new Set(offers.map((o) => o.at)), days: new Set(offers.map((o) => o.day)) };
  const both = [...before.offers, ...offers];
  const ours = (r: Run) => meant(r).some(isIn(before));
  const gone = (r: Run) => meant(r).some((i) => isIn(before)(i) && !isIn(open)(i));

  let out = text;
  const runs = namedTimes(text, both).filter(ours);
  if (runs.some(gone)) {
    out = swapTheList(text, runs, offers) ?? askAboutTheLinks(text, runs, offers.length);
    const left = namedTimes(out, both).filter(ours);
    if (left.some(gone)) out = askAboutTheLinks(out, left, offers.length);
  }
  out = dropUntrueDays(out, namedTimes(out, both), offers, epochDayIn(now, timezone));
  return out === text ? message : out;
}

/** The one list of times in the text, written again. Null when the words around it can't take that. */
function swapTheList(text: string, runs: Run[], offers: Offer[]): string | null {
  const lists = runs.filter((r) => r.items.some((i) => i.at));
  if (lists.length !== 1) return null;
  const list = lists[0];
  const oneDay = offers.every((o) => o.day === offers[0].day);
  const day = offers[0].day;
  if (runs.some((r) => r !== list && !(oneDay && r.items.every((i) => i.day === day)))) return null;
  const hasDay = list.startsWithDay || list.items.some((i) => i.day && !i.at);
  if (!hasDay && !(oneDay && list.items.every((i) => i.day === day))) return null;

  const [start, end] = sentenceAround(text, list.start, list.end);
  let lead = text.slice(start, list.start);
  const counted = /\b(two|three|four|five|[2-5])(\s+(?:\w+\s+){0,2}?(?:times|options|slots|openings|windows)\b)/i;
  if (offers.length === 1) {
    if (counted.test(lead) || /\b(?:a few|several|a couple of)\b/i.test(lead)) return null;
    lead = lead.replace(/\b(do\s+)?(?:one|any|either) of (?:these|those|the following)(?:\s+(?:times|slots|options|openings))?\b/i,
      (m, verb) => (verb ? (/^D/.test(m) ? "Does this time" : "does this time") : "this time"));
  } else {
    lead = lead.replace(counted, (_m, _n, rest) => `${COUNTS[offers.length] ?? offers.length}${rest}`);
  }
  if (list.startsWithDay) lead = lead.replace(/\b(?:this|next|coming)(?:\s+coming)?\s+$/i, "");
  const names = oneDay ? offers.map((o, i) => (i === 0 && hasDay ? o.label : o.clock)) : offers.map((o) => o.label);
  const stop = text.slice(list.start, list.end).endsWith(".") && /^(?:\s|$)/.test(text.slice(list.end)) ? "." : "";
  return text.slice(0, start) + lead + listed(names) + stop + text.slice(list.end, end) + text.slice(end);
}

/** The sentences that name times, said as one question about the links under the text. */
function askAboutTheLinks(text: string, runs: Run[], count: number): string {
  const ask = count === 1 ? "Would the time below work for you?" : "Would one of the times below work for you?";
  // "Any of those times work for you?" after it would ask the same thing twice.
  return tidy(withoutSentences(text, runs, (sentence) => (GREETING.exec(sentence)?.[0] ?? "") + ask)
    .replace(/(work for you\?)\s+(?:(?:would|do|does)\s+)?(?:any|one|either) of (?:these|those)\b[^.?!\n]*\?/i, "$1"));
}

function withoutSentences(text: string, spans: Array<{ start: number; end: number }>, first: (sentence: string) => string): string {
  let out = "", at = 0, done = false;
  for (const r of spans) {
    if (r.start < at) continue;
    const [start, end] = sentenceAround(text, r.start, r.end);
    const from = Math.max(start, at);
    out += text.slice(at, from);
    if (!done) out += first(text.slice(from, end));
    done = true;
    at = end;
  }
  return tidy(out + text.slice(at));
}

const tidy = (s: string) => s.replace(/[ \t]{2,}/g, " ").replace(/[ \t]+(?=\n|$)/g, "").replace(/\n{3,}/g, "\n\n").trim();

const RELATIVE = new RegExp(
  String.raw`\s*\b(?:(?:sometime|early|earlier|late|later)\s+)?(?<week>this|next)\s+week\b` +
  String.raw`|\s*\b(?:on\s+)?(?:this|next)(?:\s+coming)?\s+(?<weekday>${WEEKDAY})\b(?!\.?,?\s+${MONTH}\b)` +
  String.raw`|\s*\b(?<tomorrow>tomorrow)\b,?`, "gi");
const ASKS_WHICH_TIME = /\b(?:one|any|either) of (?:these|those|the times)\b|\b(?:these|those|this|the) (?:times?|slots?|options)\b/i;
const ASKS_TO_MEET = /(?:\b\d+[- ]min|\b(?:free|available|meet|talk|chat|connect)\b)[^?]*\?/i;

/** "this week" and "next Tuesday", where they ask for the meeting and no offered time is then. */
function dropUntrueDays(text: string, runs: Run[], offers: Offer[], today: number): string {
  const week = (d: number) => Math.floor((d + 3) / 7); // Monday to Sunday
  const out = text.replace(RELATIVE, (m, ...rest) => {
    const g = rest[rest.length - 1] as Record<string, string | undefined>;
    const at = rest[rest.length - 3] as number;
    const [start, end] = sentenceAround(text, at, at + m.length);
    if (!runs.some((r) => r.start >= start && r.end <= end) && !ASKS_TO_MEET.test(text.slice(start, end))) return m;
    const holds = g.week ? offers.some((o) => week(o.epochDay) === week(today) + (g.week!.toLowerCase() === "next" ? 1 : 0))
      : g.weekday ? offers.some((o) => o.weekday === DAYS.find((d) => g.weekday!.toLowerCase().startsWith(d)))
      : offers.some((o) => o.epochDay === today + 1);
    return holds ? m : "";
  });
  return out === text ? text : tidy(out);
}

/**
 * The invite's words for the calendar event, once a time is agreed: without the
 * sentences that ask which time suits. Empty when nothing else was said.
 */
export function withoutTheOffer(message: string | null | undefined, was: unknown, timezone: string): string {
  const text = plain(message ?? "").trim();
  if (!text) return "";
  const before = readOffer(was, timezone);
  const named = namedTimes(text, before.offers).filter((r) => meant(r).some(isIn(before)));
  const asks = Array.from(text.matchAll(/\?/g)).map((m) => sentenceAround(text, m.index!, m.index!))
    .filter(([start, end]) => ASKS_TO_MEET.test(text.slice(start, end)) || ASKS_WHICH_TIME.test(text.slice(start, end)))
    .map(([start, end]) => ({ start, end: end - 1 }));
  const spans = [...named, ...asks].sort((a, b) => a.start - b.start);
  if (!spans.length) return (message ?? "").trim();
  const left = withoutSentences(text, spans, () => "");
  return /[.?!]/.test(left) ? left : ""; // a greeting and a name say nothing
}
