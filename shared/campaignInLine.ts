/**
 * Who is in line for a message from a campaign, in words (2027-01-01): the
 * campaign list, the Activate box and Elsie's card say the same. Counted by
 * server/services/are/campaignInLine.
 */
export type InLine = {
  /** In a sequence, with a step that may go. */
  next: number;
  /** Approved and written for: their first message. */
  first: number;
  /** Waiting for somebody's approval. */
  toApprove: number;
  /** Approved or in a sequence, and the address isn't marked valid. */
  held: number;
};

const n = (x: number) => x.toLocaleString("en-US");
const people = (x: number) => `${n(x)} ${x === 1 ? "person" : "people"}`;

/** The list's short line; null for a campaign with nobody left to write to. */
export function inLineParts(l: InLine): { total: number; line: string; toApprove: string | null; held: string | null } | null {
  const total = l.next + l.first;
  if (!total && !l.toApprove && !l.held) return null;
  return {
    total,
    line: total ? `${n(total)} in line` : "Nobody in line",
    toApprove: l.toApprove ? `${n(l.toApprove)} to approve` : null,
    held: l.held ? `${n(l.held)} on hold` : null,
  };
}

/** What starting the campaign means for the people who are in it already. */
export function inLineSentence(l: InLine): string {
  const total = l.next + l.first;
  const who = `${people(total)} ${total === 1 ? "is" : "are"} in line for`;
  const line = !total ? "Nobody in it is in line for a message yet."
    : !l.first ? `${who} their next message.`
    : !l.next ? `${who} their first message.`
    : `${who} a message: ${n(l.next)} ${l.next === 1 ? "carries" : "carry"} on where they stopped, and ${n(l.first)} ${l.first === 1 ? "gets" : "get"} their first.`;
  const waits = [
    l.toApprove ? `${people(l.toApprove)} ${l.toApprove === 1 ? "waits" : "wait"} for approval` : "",
    l.held ? `${people(l.held)} ${l.held === 1 ? "has" : "have"} an address that isn't marked valid, so their email waits` : "",
  ].filter(Boolean).join(", and ");
  return waits ? `${line} ${waits}.` : line;
}
