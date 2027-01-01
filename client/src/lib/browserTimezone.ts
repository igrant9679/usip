import { isValidTimezone } from "@shared/availability";

/** The time zone this computer is set to, or undefined when the browser won't say. */
export function browserTimezone(): string | undefined {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return tz && isValidTimezone(tz) ? tz : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether two zones keep the same clock, now and half a year from now, so
 * "UTC" against "Europe/London" in winter still counts as different.
 */
export function sameClock(a: string, b: string, now: Date = new Date()): boolean {
  if (a === b) return true;
  const read = (tz: string, at: Date) => new Intl.DateTimeFormat("en-US", { timeZone: tz, dateStyle: "short", timeStyle: "short" }).format(at);
  const later = new Date(now.getTime() + 182 * 24 * 60 * 60_000);
  try {
    return read(a, now) === read(b, now) && read(a, later) === read(b, later);
  } catch {
    return true; // a zone this browser can't read is nothing to ask about
  }
}
