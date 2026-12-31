/**
 * How long an autopilot on Approve keeps adding to a list nobody answers
 * (2026-12-31).
 *
 * The daily cap says how many it may add in a day, and nothing said when to
 * stop: ten meeting proposals arrived every midnight whether or not anyone had
 * answered the last ten, so one workspace reached 61 and another held 120 task
 * drafts. Each one costs a model call, and a meeting costs another whenever its
 * offered times have passed. Two days' worth is the limit, so somebody who
 * misses a day loses nothing. Autonomous has no list to answer and is not held,
 * and a person pressing the button themselves always gets what they asked for.
 */
export const APPROVAL_QUEUE_DAYS = 2;

export type ApprovalHold = { waiting: number; limit: number };

export const approvalQueueLimit = (dailyCap: number) => Math.max(1, dailyCap) * APPROVAL_QUEUE_DAYS;

/** How many more may be added before the list is full. */
export const approvalRoom = (dailyCap: number, waiting: number) => Math.max(0, approvalQueueLimit(dailyCap) - waiting);

/** The hold in force, or null: only on Approve, and only once the list is full. */
export function approvalHold(mode: string, dailyCap: number, waiting: number): ApprovalHold | null {
  return mode === "approval" && approvalRoom(dailyCap, waiting) === 0 ? { waiting, limit: approvalQueueLimit(dailyCap) } : null;
}

/** What the page says while it is held. */
export function approvalHoldLine(what: "proposals" | "drafts", h: ApprovalHold): string {
  return `${h.waiting.toLocaleString()} ${what} are waiting for an answer, so no more are added until fewer than ${h.limit.toLocaleString()} are left.`;
}
