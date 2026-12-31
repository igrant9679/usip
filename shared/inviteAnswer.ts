/**
 * A calendar app's own answer to an invite, as it arrives in the mailbox:
 * "Declined: Intro call @ Thu Oct 8 …" (2026-12-31). Its text is mostly our
 * invite, sent back, so reading it like a letter went wrong both ways: a bare
 * no waited under "Need an answer", and a yes read as "wants to meet" and led
 * to a second proposal.
 */
export type InviteAnswer = {
  kind: "accepted" | "declined" | "tentative";
  /** What they typed with it, or null when they only pressed the button. */
  note: string | null;
};

/**
 * What the answer leaves to do: "nothing" when they wrote nothing, "read" when
 * there is a note and the label says no more than the answer does. Null when it
 * is no calendar answer, or when the label is about the words themselves (a
 * question, another name, "stop writing to me") and its own step holds.
 */
export function inviteStep(answer: InviteAnswer | null | undefined, replyClass: string | null | undefined): "nothing" | "read" | null {
  if (!answer || replyClass === "unsubscribe") return null;
  if (!answer.note) return "nothing";
  if (!replyClass || replyClass === "not_interested" || replyClass === "none_of_the_above") return "read";
  return answer.kind !== "declined" && replyClass === "willing_to_meet" ? "read" : null;
}
