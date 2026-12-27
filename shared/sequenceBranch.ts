/**
 * If / then steps in a sequence (rough-edges review 2026-12-09, item 15).
 *
 * Sequences ran one straight line: the retired canvas offered Condition and
 * Goal nodes, and the engine skipped them and followed only a condition's
 * TRUE edge. A condition is now a STEP like any other, stored in
 * `sequences.steps` and run by server/sequenceEngine.ts:
 *
 *   { type: "condition", check, yes, no }
 *
 * `check` asks one question about the person. `yes` and `no` each say where
 * they go next: "next" (the step below), "end" (they finish the sequence), or
 * the INDEX of a later step. Jumps only ever go forward, so a sequence still
 * always ends: nothing can loop. The rule is in one place (this file), read
 * by the step schema that refuses a bad save, by the engine that runs it and
 * by the timeline preview, so the three cannot disagree.
 *
 * The editor keeps targets pointing at the same steps when steps are removed
 * or moved (remapAfterRemove / remapAfterSwap).
 */

export const CONDITION_CHECKS = ["opened", "clicked", "booked_meeting"] as const;
export type ConditionCheck = (typeof CONDITION_CHECKS)[number];

/** How each question reads, after "If they". */
export const CONDITION_CHECK_LABELS: Record<ConditionCheck, string> = {
  opened: "opened the last email",
  clicked: "clicked a link in the last email",
  booked_meeting: "have booked a meeting",
};

/** "next", "end", or the index of a later step. */
export type BranchTarget = "next" | "end" | number;

export type ConditionStep = { type: "condition"; check: ConditionCheck; yes: BranchTarget; no: BranchTarget; enabled?: boolean };

type StepLike = { type?: unknown; check?: unknown; yes?: unknown; no?: unknown; enabled?: unknown };

export function isConditionCheck(v: unknown): v is ConditionCheck {
  return typeof v === "string" && (CONDITION_CHECKS as readonly string[]).includes(v);
}

/**
 * Where someone at the condition at index `at` goes, as a step index;
 * `total` (one past the last step) means they finish. Anything that is not
 * "end" or a step strictly after this one reads as the next step, so a target
 * left behind by an edit can never send anyone backwards.
 */
export function branchTargetIndex(target: unknown, at: number, total: number): number {
  if (target === "end") return total;
  if (typeof target === "number" && Number.isInteger(target) && target > at && target < total) return target;
  return at + 1;
}

/** What is wrong with a sequence's If / then steps, one line per problem. Saving refuses any. */
export function branchProblems(steps: readonly StepLike[]): string[] {
  const out: string[] = [];
  steps.forEach((s, i) => {
    if (s?.type !== "condition") return;
    if (!isConditionCheck(s.check)) out.push(`Step ${i + 1} asks a question Velocity doesn't know.`);
    for (const [which, t] of [["Yes", s.yes], ["No", s.no]] as const) {
      if (t === "next" || t === "end") continue;
      if (typeof t !== "number" || !Number.isInteger(t)) {
        out.push(`Step ${i + 1}: "${which}" doesn't say where to go.`);
      } else if (t <= i) {
        out.push(`Step ${i + 1}: "${which}" goes back to step ${t + 1}. An If / then step can only go forward.`);
      } else if (t >= steps.length) {
        out.push(`Step ${i + 1}: "${which}" goes to step ${t + 1}, which doesn't exist.`);
      }
    }
  });
  return out;
}

/** A target that no longer points forward from `at` in `total` steps becomes "next" or "end". */
function tidy(t: BranchTarget, at: number, total: number): BranchTarget {
  if (typeof t !== "number") return t;
  if (t >= total) return "end";
  if (t <= at) return "next";
  if (t === at + 1) return "next";
  return t;
}

function mapConditions<T extends StepLike>(steps: T[], fix: (s: ConditionStep, at: number) => ConditionStep): T[] {
  return steps.map((s, at) => (s?.type === "condition" ? (fix(s as unknown as ConditionStep, at) as unknown as T) : s));
}

/**
 * The steps after the one at `removed` is deleted, with every If / then still
 * pointing at the same steps. A target that pointed at the deleted step now
 * points at the step that followed it.
 */
export function remapAfterRemove<T extends StepLike>(steps: readonly T[], removed: number): T[] {
  const next = steps.filter((_, i) => i !== removed);
  const shift = (t: BranchTarget): BranchTarget => (typeof t === "number" && t > removed ? t - 1 : t);
  return mapConditions(next, (s, at) => ({ ...s, yes: tidy(shift(s.yes), at, next.length), no: tidy(shift(s.no), at, next.length) }));
}

/**
 * The steps after the ones at `i` and `j` swap places, with every If / then
 * still pointing at the same steps (or at the next step, where a move would
 * have made a jump go backwards).
 */
export function remapAfterSwap<T extends StepLike>(steps: readonly T[], i: number, j: number): T[] {
  const next = [...steps];
  [next[i], next[j]] = [next[j]!, next[i]!];
  const swap = (t: BranchTarget): BranchTarget => (t === i ? j : t === j ? i : t);
  return mapConditions(next, (s, at) => ({ ...s, yes: tidy(swap(s.yes), at, next.length), no: tidy(swap(s.no), at, next.length) }));
}

/** "the next step", "step 5", "the end": where a target leads, in words. */
export function branchTargetLabel(target: unknown, at: number, total: number): string {
  const to = branchTargetIndex(target, at, total);
  if (to >= total) return "the end";
  if (to === at + 1) return `the next step (${to + 1})`;
  return `step ${to + 1}`;
}

/**
 * Whether clicks on this sequence's emails reach Velocity. Only a mailbox
 * someone signed in to (Outlook, say) reports them; one set up with its mail
 * server's details, or with SendGrid, reports none, and links are left as
 * written there. Read by server/services/email/sequenceClicks.ts.
 *   counted  they go from a mailbox that reports clicks
 *   some     some of the mailboxes they can go from do
 *   none     no mailbox they can go from does
 *   off      the workspace has click tracking switched off
 */
export type ClickReporting = "counted" | "some" | "none" | "off";

const CLICK_WARNINGS: Record<Exclude<ClickReporting, "counted">, string> = {
  none: "This sequence doesn't send from a mailbox that reports clicks, so everyone goes to No. Only a mailbox someone signed in to, such as Outlook, reports them.",
  some: "Some of the mailboxes this sequence can send from don't report clicks. Anyone emailed from one of those goes to No, even if they clicked.",
  off: "Click tracking is switched off for this workspace, so everyone goes to No. An admin can switch it on in Settings → Profile → Email settings.",
};

/**
 * Why this If / then may not do what it looks like it does, before anyone
 * runs it: no email before an email question, no wait between the email and
 * the question (it is asked a minute after the email goes, before anyone has
 * opened it), or a question about clicks that nothing will report. `clicks`
 * left out means not known yet, and says nothing.
 */
export function conditionWarnings(steps: readonly StepLike[], at: number, opts: { stopsOnBooking?: boolean; clicks?: ClickReporting } = {}): string[] {
  const s = steps[at];
  if (!s || s.type !== "condition") return [];
  const out: string[] = [];
  // The sequence already ends for anyone who books, before this step can ask
  // (@shared/sequenceBookingStop), so Yes is never reached.
  if (s.check === "booked_meeting" && opts.stopsOnBooking) {
    out.push(`This sequence already stops anyone who books a meeting, so nobody reaches Yes here. To send people who book down Yes, switch off "Stop a person when they book a meeting" in Settings.`);
  }
  if (s.check === "opened" || s.check === "clicked") {
    const before = steps.slice(0, at).filter((x) => x?.enabled !== false);
    const lastEmail = before.map((x) => x?.type).lastIndexOf("email");
    if (lastEmail < 0) out.push("There's no email before this step, so the answer is always No.");
    else if (!before.slice(lastEmail + 1).some((x) => x?.type === "wait")) {
      out.push("Put a Wait between the email and this step. It's asked as soon as the email goes, before anyone has had time to open it.");
    }
    // With no email before it the answer is No whatever the mailbox reports.
    if (s.check === "clicked" && lastEmail >= 0 && opts.clicks && opts.clicks !== "counted") out.push(CLICK_WARNINGS[opts.clicks]);
  }
  if (s.yes === s.no || branchTargetIndex(s.yes, at, steps.length) === branchTargetIndex(s.no, at, steps.length)) {
    out.push("Yes and No go to the same place, so this step changes nothing.");
  }
  return out;
}
