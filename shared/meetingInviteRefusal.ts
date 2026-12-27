/**
 * meetingInviteRefusal.ts — why a meeting proposal was not sent, in words.
 *
 * sendMeetingInvite answers with a reason code. The Meetings page had the
 * words for each in a chain of ifs, Home's panel said "invite sent" whatever
 * came back, and the bulk button and the assistant printed the code with its
 * underscores taken out. One list, so a new reason reads the same everywhere;
 * meetingsPageFixes.test.ts fails on a code that has no words here.
 */

/**
 * The refusals a person may set aside, having been told: they declined before,
 * or the time is on a public holiday. Not an address that isn't marked valid
 * (owner, 2026-12-27): that one is checked or replaced. Only the Meetings page's own confirm and
 * a time agreed on a phone call pass one; the autopilot, Approve & send all,
 * Home's panel and the assistant never do.
 */
export const INVITE_OVERRIDES = ["declined_before", "public_holiday"] as const;
export type InviteOverride = (typeof INVITE_OVERRIDES)[number];

export const MEETING_REFUSALS: Record<string, { full: string; short: string }> = {
  no_mailbox: { short: "no mailbox to send from", full: "No mailbox to send from: connect the owner's mailbox (Connected accounts) or add a workspace sending account. Nothing was sent." },
  suppressed: { short: "unsubscribed", full: "This person has unsubscribed or is on the suppression list. Nothing was sent." },
  send_limit: { short: "mailbox at its limit", full: "The mailbox has reached its sending limit for now. Nothing was sent; try again later." },
  send_failed: { short: "the mailbox failed", full: "The mailbox could not send the email. Nothing was sent; the proposal was kept." },
  already_sent: { short: "already sent", full: "This proposal's times were already emailed." },
  no_calendar_connected: { short: "no calendar connected", full: "No calendar connected, so the invite was not sent and the proposal was kept. Connect a calendar in Settings, or record an agreed meeting manually." },
  provider_error: { short: "the calendar refused", full: "The calendar provider rejected the invite. Nothing was sent; the proposal was kept." },
  all_times_expired: { short: "every time has passed", full: "Every proposed time has passed. Regenerate the proposal to offer new times." },
  no_time: { short: "no times", full: "This proposal has no times to offer. Regenerate it; nothing was sent." },
  invalid_time: { short: "unreadable time", full: "That time can't be read. Regenerate the proposal; nothing was sent." },
  time_in_past: { short: "time has passed", full: "That time has already passed. Regenerate the proposal; nothing was sent." },
  outside_window: { short: "outside 9 AM–4 PM", full: "The offered times fall outside 9 AM–4 PM in the workspace's time zone (drafted under an older zone). Regenerate the proposal; nothing was sent." },
  public_holiday: { short: "on a public holiday", full: "Every offered time is on a public holiday. Regenerate the proposal for other days; nothing was sent." },
  already_invited: { short: "already invited", full: "This person already has an upcoming invite or meeting (perhaps under a duplicate record). Nothing was sent." },
  no_attendee_email: { short: "no email address", full: "This prospect has no email address, so there is no one to send the invite to. Nothing was sent." },
  invalid_address: { short: "address marked invalid", full: "This person's email address is marked invalid, so the invite would not arrive. Nothing was sent. Find a new address, or dismiss the proposal." },
  unconfirmed_address: { short: "address not marked valid", full: "This person's email address is not marked valid, and meeting invites go only to valid addresses. Nothing was sent. Check the address with Verify on their page, or find another one." },
  declined_before: { short: "declined before", full: "This person has already said no to a meeting. Nothing was sent. To send it anyway, approve it on the Meetings page." },
  time_taken: { short: "time taken", full: "That time is already booked on the owner's calendar. Pick another offered time; nothing was sent." },
  days_full: { short: "days are full", full: "The owner already has 3 meetings on every day this proposal offers. Regenerate it for other days; nothing was sent." },
  all_times_taken: { short: "every time taken", full: "Every offered time is already booked on the owner's calendar. Regenerate the proposal for free times; nothing was sent." },
  not_found: { short: "no longer there", full: "This proposal is no longer there. Nothing was sent." },
  no_db: { short: "try again", full: "The proposal could not be read just now. Nothing was sent; try again in a moment." },
};

/** What to tell the person who pressed the button. */
export function meetingRefusalText(reason: string | null | undefined): string {
  return MEETING_REFUSALS[reason ?? ""]?.full ?? "The invite was not sent, and the proposal was kept.";
}

/** The same in a few words, for a count: "3 on a public holiday". */
export function meetingRefusalShort(reason: string | null | undefined): string {
  return MEETING_REFUSALS[reason ?? ""]?.short ?? "not sent";
}
