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
  /** When an email from the address they have now said that they no longer work there. That is no answer. */
  leftAt: Date | null;
  /** Every address the emails may be under: theirs now, then the ones before it. */
  addresses: string[];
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
export const LIVE_IN_CAMPAIGN = ["sourcing", "pending", "approved", "enrolled", "paused"] as const;
export const LIVE_IN_SEQUENCE = ["active", "paused"] as const;
const LIVE: readonly PlaceState[] = [...LIVE_IN_CAMPAIGN, ...LIVE_IN_SEQUENCE];
export const isLivePlace = (p: Pick<OutreachPlace, "state">): boolean => LIVE.includes(p.state);

/** Whether the person answered by email: a campaign stops for any email from them, a machine's too. */
type Answers = Pick<Outreach, "answeredAt" | "leftAt">;

export function placeWords(p: Pick<OutreachPlace, "kind" | "state" | "parked">, o?: Answers): string {
  if (p.state === "replied" && o && !o.answeredAt) return o.leftAt ? "Stopped: they no longer work there" : "Stopped when a reply came in";
  const said = STATE[p.state] ?? "In it";
  return p.parked && isLivePlace(p) ? `${said}. The ${p.kind} ${PARKED[p.parked]}` : said;
}

/** The screen's floor, its approval threshold or the gate before a paid lookup. */
const SCORED = /ICP match (\d+)\/100 (?:is )?below [a-z' ]+ (\d+)/;
/** Filed under a person before "no_email" was a kind of its own. */
const NO_ADDRESS = /^No verifiable email address found\b/;
const NEVER_WORD = /^Never-target word "([^"]+)" in ([a-z ]+)/;

/** The line under a campaign's or sequence's name. */
export function placeLine(p: Pick<OutreachPlace, "kind" | "state" | "parked" | "why">, o?: Answers): string {
  const said = placeWords(p, o);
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

/** People's Outreach filter (services/outreachFilter.ts): everybody is exactly one of these. */
export const OUTREACH_FILTERS = [
  { id: "untouched", label: "No email yet, in no campaign" },
  { id: "waiting", label: "In a campaign, no email yet" },
  { id: "written", label: "Emailed, no answer" },
  { id: "answered", label: "Answered" },
] as const;
export type OutreachFilter = (typeof OUTREACH_FILTERS)[number]["id"];
export const OUTREACH_FILTER_IDS = OUTREACH_FILTERS.map((f) => f.id) as [OutreachFilter, ...OutreachFilter[]];
/** Only what is one of them, once each: an address or a saved view can hold anything. */
export const outreachFilters = (v: Iterable<unknown>): OutreachFilter[] => {
  const asked = new Set(v);
  return OUTREACH_FILTER_IDS.filter((id) => asked.has(id));
};
/** Which of them one person is. A campaign that left them out doesn't have them. */
export const outreachState = (o: Outreach): OutreachFilter =>
  o.answeredAt ? "answered" : o.lastSentAt ? "written" : o.places.some(isLivePlace) ? "waiting" : "untouched";

const day = (d: Date) => new Date(d).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });

/** The first thing to know, in one line. */
export function outreachHeadline(o: Outreach): string {
  if (o.answeredAt) return `They answered on ${day(o.answeredAt)}.`;
  const since = o.leftAt ? `An email of ${day(o.leftAt)} says they no longer work there.` : "No answer yet.";
  if (o.lastSentAt) return o.sent > 0
    ? `${o.sent.toLocaleString()} ${o.sent === 1 ? "email" : "emails"} from Velocity, the last on ${day(o.lastSentAt)}. ${since}`
    : `Last written to on ${day(o.lastSentAt)}, from a connected mailbox. ${since}`;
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
