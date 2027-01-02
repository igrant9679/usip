/**
 * What to do in a pipeline stage (owner, 2027-01-01): what it is for, and the
 * steps that get a deal to the next one. A workspace writes its own, or starts
 * from these for the stages every pipeline begins with.
 */
export const MAX_STEPS = 10;
export const MAX_STEP = 200;
export const MAX_GOAL = 300;

const tidy = (s: string) => s.replace(/\s+/g, " ").trim();
/** How two steps are told apart, as the database does: not by capitals. */
export const sameStep = (a: string, b: string) => tidy(a).toLowerCase() === tidy(b).toLowerCase();

/** As stored: each once, none empty, none longer than its column. */
export function cleanSteps(steps: readonly unknown[]): string[] {
  const out: string[] = [];
  for (const s of steps) {
    const step = typeof s === "string" ? tidy(s).slice(0, MAX_STEP).trim() : "";
    if (step && !out.some((o) => sameStep(o, step))) out.push(step);
  }
  return out.slice(0, MAX_STEPS);
}

/** What somebody typed, one step a line; a pasted list loses its bullets and numbers. */
const lines = (text: string) => text.split(/\r?\n/).map((l) => tidy(l.replace(/^\s*(?:[-*•–]|\d{1,2}[.)])\s+/, ""))).filter(Boolean);
export const typedSteps = (text: string): string[] => cleanSteps(lines(text));

/** Why it can't be kept as typed, said before a step is cut off or left out. */
export function stepsProblem(text: string): string | null {
  const typed = lines(text);
  if (typed.length > MAX_STEPS) return `Keep it to ${MAX_STEPS} steps: there are ${typed.length}.`;
  const long = typed.findIndex((s) => s.length > MAX_STEP);
  return long < 0 ? null : `Step ${long + 1} is too long: keep it under ${MAX_STEP} characters.`;
}

/** The column, which may hold nothing, or the text of a list. */
export function storedSteps(value: unknown): string[] {
  if (typeof value === "string") {
    try { return storedSteps(JSON.parse(value)); } catch { return []; }
  }
  return Array.isArray(value) ? cleanSteps(value) : [];
}

/** For the stages a new workspace starts with, by key. */
export const SUGGESTED_GUIDE: Record<string, { goal: string; steps: string[] }> = {
  discovery: {
    goal: "Find out whether they have a problem you solve, and who else decides.",
    steps: ["Ask what they do today and what it costs them", "Find out who decides and who has to agree", "Ask when they need it in place", "Agree on a next meeting before you hang up"],
  },
  qualified: {
    goal: "Show it working on their own case.",
    steps: ["Show it with their example, not a general tour", "Agree on what it must do for them to say yes", "Ask how they buy: budget, approvals, contract", "Send a short summary of what you both said"],
  },
  proposal: {
    goal: "Get a proposal they helped shape in front of the person who decides.",
    steps: ["Talk the price and scope through before you send it", "Send the proposal", "Go through it together", "Agree on a date for their decision"],
  },
  negotiation: {
    goal: "Settle what is left and get it signed.",
    steps: ["List what is still open and who settles each", "Agree on the contract's wording", "Agree on a start date", "Send it for signature"],
  },
  won: {
    goal: "Start them well.",
    steps: ["Thank them", "Introduce whoever looks after them", "Book the first review"],
  },
};
