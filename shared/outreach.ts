/**
 * Where one person stands with outreach, in words (2026-12-31).
 *
 * A person's page said nothing about it: a good fit that a campaign had set
 * aside read "No activity yet", so nobody could tell why Home didn't suggest
 * them. services/outreachStanding.ts finds the facts; this says them. The one
 * copy, for the person's page and the panel in People.
 */
import { HELD_REASONS, type HeldReason } from "./playbooks";
import { REJECTED_AFTER_REPLY, REJECTED_BOUNCED } from "./rejectionKind";

/** A campaign's queue states, and a sequence's. */
export type PlaceState =
  | "sourcing" | "pending" | "approved" | "enrolled" | "paused" | "completed" | "replied" | "canceled" | "skipped"
  | "active" | "finished" | "exited";

export type OutreachPlace = {
  kind: "campaign" | "sequence"; id: number; name: string; state: PlaceState;
  /** Why nothing goes out of the campaign or sequence itself. Null while it runs. */
  parked: "paused" | "draft" | "ended" | null;
  /** Why it left them out, or how it ended. Null where there is nothing to say. */
  why: string | null;
  at: Date | null;
};
export type Outreach = {
  places: OutreachPlace[];
  /** Emails Velocity sent them, and when the last one went, from Velocity or a connected mailbox. */
  sent: number; lastSentAt: Date | null;
  answeredAt: Date | null;
  /** Why campaigns and playbooks leave them alone. Null when nothing does, or one is working them. */
  stop: HeldReason | null;
};

const STATE: Record<PlaceState, string> = {
  sourcing: "Looking for their address", pending: "Waiting for approval", approved: "Approved, not started yet", enrolled: "In its steps now",
  paused: "On hold", completed: "Went through every step", replied: "They answered", canceled: "Taken out", skipped: "Left out",
  active: "In its steps now", finished: "Went through every step", exited: "Taken out",
};
const PARKED = { paused: "is paused", draft: "hasn't started", ended: "has ended" } as const;
/** Still being worked: whether the whole campaign or sequence runs matters to these. */
const LIVE: readonly PlaceState[] = ["sourcing", "pending", "approved", "enrolled", "paused", "active"];
export const isLivePlace = (p: Pick<OutreachPlace, "state">): boolean => LIVE.includes(p.state);

export function placeWords(p: Pick<OutreachPlace, "kind" | "state" | "parked">): string {
  const said = STATE[p.state] ?? "In it";
  return p.parked && isLivePlace(p) ? `${said}. The ${p.kind} ${PARKED[p.parked]}` : said;
}

/** The screen's floor, its approval threshold or the gate before a paid lookup. */
const SCORED = /ICP match (\d+)\/100 (?:is )?below [a-z' ]+ (\d+)/;
/** Filed under a person before "no_email" was a kind of its own. */
const NO_ADDRESS = /^No verifiable email address found\b/;
const NEVER_WORD = /^Never-target word "([^"]+)" in ([a-z ]+)/;

/** The line under a campaign's or sequence's name. */
export function placeLine(p: Pick<OutreachPlace, "kind" | "state" | "parked" | "why">): string {
  const said = placeWords(p);
  if (!p.why) return said;
  // A reason with a colon of its own gets a sentence of its own.
  if (p.why.includes(":")) return `${said}. ${p.why}`;
  return `${said}: ${/^[A-Z][a-z ]/.test(p.why) ? p.why.charAt(0).toLowerCase() + p.why.slice(1) : p.why}`;
}

/** Why a campaign left somebody out. The engine's own notes name rows and gates; a person's words are kept as they wrote them. */
export function whyLeftOut(kind: string | null | undefined, reason: string | null | undefined): string {
  const r = (reason ?? "").trim();
  const word = r.match(NEVER_WORD);
  if (word) return `It leaves out anyone with "${word[1]}" in their ${word[2]!.trim()}`;
  if (NO_ADDRESS.test(r)) kind = "no_email";
  switch (kind) {
    case "screen": {
      const m = r.match(SCORED);
      return m ? `Matched ${m[1]} of 100, and it takes ${m[2]} and up` : "Not close enough to who it is for";
    }
    case "never_target": return "It has a word this campaign leaves out";
    case "distress": return "Their organization shows signs of financial trouble";
    case "suppression": return r === REJECTED_BOUNCED ? "Their email came back undelivered" : r === REJECTED_AFTER_REPLY ? "They asked to stop" : "They are on a do-not-contact list";
    case "dedupe": return /in campaign \d+/.test(r) ? "Already in another campaign" : "The same person was already in it";
    case "no_email": return "No email address could be found for them";
    case "territory": return "Outside the places it is for";
    case "enrichment_failed": return "Looking them up failed";
    case "no_steps": return "No usable emails could be written for them";
    case "unidentifiable": return "Their record doesn't say enough about who they are";
    default: return r || "No reason was noted";
  }
}

const day = (d: Date) => new Date(d).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });

/** The first thing to know, in one line. */
export function outreachHeadline(o: Outreach): string {
  if (o.answeredAt) return `They answered on ${day(o.answeredAt)}.`;
  if (o.lastSentAt) return o.sent > 0
    ? `${o.sent.toLocaleString()} ${o.sent === 1 ? "email" : "emails"} from Velocity, the last on ${day(o.lastSentAt)}. No answer yet.`
    : `Last written to on ${day(o.lastSentAt)}, from a connected mailbox. No answer yet.`;
  return o.places.some(isLivePlace) ? "Nothing has gone out to them yet." : "Nobody has written to them yet.";
}

/** What keeps automatic outreach away, or that nothing does. Null while something has them. */
export function outreachStop(o: Outreach): string | null {
  if (o.stop) {
    const why = HELD_REASONS[o.stop];
    return `Campaigns and playbooks leave them alone: ${why.charAt(0).toLowerCase()}${why.slice(1)}.`;
  }
  return null;
}
