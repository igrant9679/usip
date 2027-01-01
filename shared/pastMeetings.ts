/**
 * What is left to do about a meeting whose time has gone by (2026-12-31).
 *
 * An invite nobody answered used to be listed nowhere once its time had passed:
 * not under Upcoming, and not under Past, which leaves out "invited". On the
 * live data that was 19 of one workspace's invites. And a meeting they had
 * accepted lost its "Mark completed" with the hour, so none ever got a result.
 */
export type PastMeeting = {
  id: number;
  status: string;
  scheduledAt?: string | Date | null;
  createdAt?: string | Date | null;
  contactEmail?: string | null;
  relatedType?: string | null;
  relatedId?: number | null;
  attendeeResponse?: string | null;
  /** What their calendar's email said, where the owner's calendar never showed an answer. */
  answeredByEmail?: "accepted" | "declined" | "tentative" | null;
};

/** How long after its time a meeting counts as gone by. */
export const OVER_AFTER_MS = 3_600_000;
const ms = (d: string | Date | null | undefined) => (d ? new Date(d).getTime() || 0 : 0);
/** Gone by for an hour: before that it is still under Upcoming. */
export const isOver = (m: PastMeeting, now: number) => ms(m.scheduledAt) > 0 && ms(m.scheduledAt) < now - OVER_AFTER_MS;
/** By when they were to take place; one that never had a time, by when it was added. */
export const latestFirst = (a: PastMeeting, b: PastMeeting) => ms(b.scheduledAt ?? b.createdAt) - ms(a.scheduledAt ?? a.createdAt);

/** They had agreed, the time has gone by, and nobody has said whether it took place. */
export function toClose<M extends PastMeeting>(meetings: M[], now: number): M[] {
  return meetings.filter((m) => isOver(m, now)
    && (m.status === "scheduled" || m.status === "rescheduled" || (m.status === "invited" && m.answeredByEmail === "accepted"))).sort(latestFirst);
}

/** The invite went out and the time has gone by without a yes. */
export function unanswered<M extends PastMeeting>(meetings: M[], now: number): M[] {
  return meetings.filter((m) => isOver(m, now) && m.status === "invited" && m.answeredByEmail !== "accepted").sort(latestFirst);
}

export function answerLabel(m: PastMeeting): "Declined" | "Maybe" | "No answer" {
  if (m.answeredByEmail === "declined") return "Declined";
  return m.answeredByEmail === "tentative" || m.attendeeResponse === "tentative" ? "Maybe" : "No answer";
}

/** A newer proposal or meeting with the same person that is still open, by their record or their address. */
export function offeredAgain<M extends PastMeeting>(m: PastMeeting, meetings: M[], now: number): M | null {
  const email = m.contactEmail?.trim().toLowerCase();
  return meetings.find((o) => o.id !== m.id && ms(o.createdAt) > ms(m.createdAt) && !isOver(o, now)
    && ["proposed", "invited", "scheduled", "rescheduled"].includes(o.status)
    && ((!!email && o.contactEmail?.trim().toLowerCase() === email) || (!!m.relatedId && o.relatedId === m.relatedId && o.relatedType === m.relatedType))) ?? null;
}
