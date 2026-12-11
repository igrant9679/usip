/**
 * A sequence stops for anyone who books a meeting, at any step (2026-12-10).
 *
 * Before this, booking a meeting ended nothing. A reply paused the person
 * (inboundReplyPoller), but someone who booked straight from a booking link,
 * or whose meeting a rep put in the calendar, kept getting "just checking in"
 * emails about the meeting they had already booked. The only way to stop
 * them was an If / then step on "booked a meeting" placed by hand, and that
 * only caught people at the step where it sat.
 *
 * Now processEnrollments asks, before every step it is about to run, whether
 * the person has booked (the same question an If / then step asks:
 * conditionMet(…, "booked_meeting") in server/sequenceConditions.ts, which
 * counts scheduled, rescheduled, completed and no-show meetings since they
 * enrolled, matched by their record or their email). If they have, the
 * enrolment ends as `exited` with `exitReason` "booked_meeting", and the
 * drafts it already wrote are held (draftSend refuses an ended enrolment).
 *
 * ON unless switched off, per sequence, the way "Pause a person when they
 * reply" is read: only `settings.stopOnBooking === false` keeps someone going
 * after they book. A sequence written FOR people who have booked (a reminder
 * before the call, a follow-up after it) switches it off.
 *
 * The check runs when a step comes due, so nothing more is sent after the
 * booking; between steps the person still reads as Active until then.
 */

/** Whether this sequence stops a person who books. On unless switched off. */
export function stopsOnBooking(settings: unknown): boolean {
  if (!settings || typeof settings !== "object") return true;
  return (settings as { stopOnBooking?: unknown }).stopOnBooking !== false;
}

/** The reason stored on an enrolment the engine ended because they booked. */
export const BOOKED_EXIT_REASON = "booked_meeting";

/**
 * Why an enrolment ended, in words, for the enrolment list. Null for a row
 * with no stored reason: every exit before 2026-12-10, and the ones a rep or
 * an archived sequence made, which say nothing more than "Exited".
 */
export function exitReasonLabel(reason: unknown): string | null {
  if (reason === BOOKED_EXIT_REASON) return "Booked a meeting";
  return null;
}
