import { zonedDayKey } from "@shared/availability";

const DAY_MS = 86_400_000;

/**
 * What a client reads above a proposal that is about to close, or has; null
 * when that is more than a week away. Days are the sender's calendar days, as
 * in the reminder emails: counted in blocks of 24 hours, a proposal closing
 * tomorrow said "expires today" with tomorrow's date (2026-12-31).
 */
export function expiryNotice(expiresAt: Date | string, timezone: string, now: number = Date.now()): { expired: boolean; text: string } | null {
  const at = new Date(expiresAt);
  if (at.getTime() < now) return { expired: true, text: "This proposal has expired and is no longer available for acceptance." };
  const days = Math.round((Date.parse(zonedDayKey(timezone, at.getTime())) - Date.parse(zonedDayKey(timezone, now))) / DAY_MS);
  if (days > 7) return null;
  const date = at.toLocaleDateString(undefined, { timeZone: timezone });
  const when = days <= 0 ? `today (${date})` : days === 1 ? `tomorrow (${date})` : `in ${days} days, on ${date}`;
  return { expired: false, text: `This proposal expires ${when}. Please review and accept before it closes.` };
}
