/**
 * Relationship health, 0-100, with no AI (MissionForge review section 4,
 * step 4; MissionForge health.js). Seven parts, each worth a fixed number of
 * points, so a company's score always explains itself: every part that lost
 * points gives a reason, and the biggest loss gives the next step.
 *
 *   recency     35  days since the last touch: <=7 35, <=14 30, <=21 22, <=35 12, <=60 5
 *   cadence     15  touches in the last 60 days: 1 → 4, 2-3 → 8, 4-6 → 12, 7+ → 15
 *   two-way     10  a meeting or call in 60 days, or their side wrote last
 *   momentum    15  the open deal's days in stage against the expected days
 *   paperwork   10  a proposal sent, viewed or accepted in the last 90 days
 *   next step   10  an open task, or a next step written on the open deal
 *   pursuit      5  an open deal
 *
 * Bands: 70+ healthy, 45-69 watch, under 45 at risk.
 * Going quiet: an open deal and no touch in 21 days. Where nobody has been in
 * touch at all, once the deal has stood a week: until then it is new.
 */

export const QUIET_DAYS = 21;
/** A deal this young that nobody has written about yet is new, not neglected. */
export const NEW_DEAL_DAYS = 7;
/** Days a deal may sit in a stage before momentum starts to drop. */
export const EXPECTED_STAGE_DAYS = 30;

export type HealthInputs = {
  /** Days since the last touch (any activity or email either way); null = never. */
  daysSinceTouch: number | null;
  touches60d: number;
  meetingOrCall60d: boolean;
  theyWroteLast: boolean;
  /** The open deal's days in its stage; null = no open deal. */
  openDealDaysInStage: number | null;
  expectedStageDays?: number;
  proposal90d: boolean;
  hasNextStep: boolean;
};

export type HealthPart = { key: string; label: string; points: number; max: number; reason: string | null; nextStep: string | null };
export type Health = { score: number; band: "healthy" | "watch" | "at_risk"; quiet: boolean; parts: HealthPart[]; nextStep: string | null };

export function recencyPoints(days: number | null): number {
  if (days == null) return 0;
  if (days <= 7) return 35;
  if (days <= 14) return 30;
  if (days <= 21) return 22;
  if (days <= 35) return 12;
  if (days <= 60) return 5;
  return 0;
}

export function cadencePoints(touches: number): number {
  if (touches >= 7) return 15;
  if (touches >= 4) return 12;
  if (touches >= 2) return 8;
  if (touches >= 1) return 4;
  return 0;
}

export function momentumPoints(daysInStage: number | null, expected = EXPECTED_STAGE_DAYS): number {
  if (daysInStage == null) return 0;
  if (daysInStage <= expected) return 15;
  if (daysInStage <= expected * 2) return 8;
  return 0;
}

export function bandOf(score: number): Health["band"] {
  return score >= 70 ? "healthy" : score >= 45 ? "watch" : "at_risk";
}

export function relationshipHealth(i: HealthInputs): Health {
  const expected = i.expectedStageDays ?? EXPECTED_STAGE_DAYS;
  const open = i.openDealDaysInStage != null;
  const touch = i.daysSinceTouch;
  const parts: HealthPart[] = [
    {
      key: "recency", label: "Recent contact", max: 35, points: recencyPoints(touch),
      reason: touch == null ? "No contact on record" : touch > 7 ? `Last contact ${touch} days ago` : null,
      nextStep: "Get in touch: a short check-in",
    },
    {
      key: "cadence", label: "Regular contact", max: 15, points: cadencePoints(i.touches60d),
      reason: i.touches60d >= 7 ? null : `${i.touches60d} ${i.touches60d === 1 ? "touch" : "touches"} in 60 days`,
      nextStep: "Keep a steady rhythm of contact",
    },
    {
      key: "two_way", label: "Two-way", max: 10, points: i.meetingOrCall60d || i.theyWroteLast ? 10 : 0,
      reason: i.meetingOrCall60d || i.theyWroteLast ? null : touch == null ? "Nothing from them yet" : "No meeting or call in 60 days, and we wrote last",
      nextStep: "Book a call",
    },
    {
      key: "momentum", label: "Deal momentum", max: 15, points: momentumPoints(i.openDealDaysInStage, expected),
      reason: !open ? "No open deal" : (i.openDealDaysInStage as number) > expected ? `${i.openDealDaysInStage} days in the same stage` : null,
      nextStep: open ? "Agree the step that moves the deal on" : "Find the next opportunity",
    },
    {
      key: "paperwork", label: "Proposal", max: 10, points: i.proposal90d ? 10 : 0,
      reason: i.proposal90d ? null : "No proposal in 90 days",
      nextStep: "Send a proposal",
    },
    {
      key: "next_step", label: "Next step", max: 10, points: i.hasNextStep ? 10 : 0,
      reason: i.hasNextStep ? null : "No next step planned",
      nextStep: "Plan the next step: a task or the deal's next step",
    },
    {
      key: "pursuit", label: "Active deal", max: 5, points: open ? 5 : 0,
      reason: open ? null : "No active deal",
      nextStep: null,
    },
  ];
  const score = parts.reduce((n, p) => n + p.points, 0);
  const worst = [...parts].filter((p) => p.points < p.max && p.nextStep).sort((a, b) => (b.max - b.points) - (a.max - a.points))[0];
  return {
    score,
    band: bandOf(score),
    quiet: open && (touch == null ? i.openDealDaysInStage! >= NEW_DEAL_DAYS : touch >= QUIET_DAYS),
    parts: parts.map((p) => (p.points >= p.max ? { ...p, reason: null } : p)),
    nextStep: worst?.nextStep ?? null,
  };
}
