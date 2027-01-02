/**
 * outsideHours — sending outside business hours for a while (owner,
 * 2027-01-02: "an override button to be able to test calls and send emails or
 * run campaigns outside of normal business hours").
 *
 * What Velocity sends on its own waits for the workspace send window, and a
 * sequence's emails also for the sequence's own hours. An admin may open both
 * for a few hours. It ends by itself: left on, it would mail prospects at 3 AM
 * for as long as nobody noticed.
 *
 * It lifts the hour and nothing else. A pause still stops everything, and so
 * do a paused campaign, the daily limits, the stop lists, the rule on valid
 * addresses and each LinkedIn account's own working hours. Approved AI calls
 * to prospects keep to 9 AM–5 PM weekdays their time (@shared/callingHours):
 * calling rules are law, not preference. A test call never waited for hours.
 */
export const OUTSIDE_HOURS_CHOICES = [1, 2, 4, 8] as const;
export type OutsideHoursChoice = (typeof OUTSIDE_HOURS_CHOICES)[number];

export const OUTSIDE_HOURS_EFFECT =
  "Campaign and sequence emails, LinkedIn steps, meeting invites and reminders, and automatic replies go out now instead of waiting for the send window. They go to real people, at whatever time it is for them.";

export const OUTSIDE_HOURS_KEEPS =
  "Paused campaigns, daily limits, do-not-contact lists and each LinkedIn account's working hours still apply. AI calls to prospects still wait for 9 AM–5 PM weekdays, their time. Test calls and emails you send by hand work at any hour without this.";

/** When it ends, or null when it is off or has run out. */
export function outsideHoursEnd(until: string | Date | null | undefined, nowMs: number): Date | null {
  if (!until) return null;
  const d = new Date(until);
  return d.getTime() > nowMs ? d : null;
}

/** "9:15 PM", in `timezone`. */
export function clockAt(at: Date, timezone: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: timezone, hour: "numeric", minute: "2-digit" }).format(at);
  } catch {
    return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", hour: "numeric", minute: "2-digit" }).format(at);
  }
}
