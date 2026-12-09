/**
 * The pace marker on a quota (MissionForge review section 5, step 6): how much
 * of the target's period has gone, and whether attainment is ahead of that,
 * on pace or behind. Within 5 points of the elapsed share counts as on pace.
 */
export const PACE_TOLERANCE = 5;

/** Whole percent of [start, end) gone at `now`, 0-100. */
export function elapsedPctOf(start: Date | string, end: Date | string, now: Date = new Date()): number {
  const s = new Date(start).getTime();
  const e = new Date(end).getTime();
  if (!(e > s)) return 100;
  return Math.round(Math.max(0, Math.min(1, (now.getTime() - s) / (e - s))) * 100);
}

export type PaceStatus = "done" | "ahead" | "on_pace" | "behind";
export function paceStatus(attainmentPct: number | null, elapsedPct: number | null): PaceStatus | null {
  if (attainmentPct == null || elapsedPct == null) return null;
  if (attainmentPct >= 100) return "done";
  if (attainmentPct > elapsedPct + PACE_TOLERANCE) return "ahead";
  if (attainmentPct < elapsedPct - PACE_TOLERANCE) return "behind";
  return "on_pace";
}
export const PACE_LABEL: Record<PaceStatus, string> = { done: "Target met", ahead: "Ahead of pace", on_pace: "On pace", behind: "Behind pace" };
