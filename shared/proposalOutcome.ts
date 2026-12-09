/**
 * Why a proposal was won or lost (MissionForge review P6, step 6). One list
 * for both sides so the win/loss summary can set them against each other.
 */
export const LOSS_REASONS = ["price", "competitor", "timing", "scope", "no_decision", "relationship", "other"] as const;
export const WIN_REASONS = ["value", "approach", "track_record", "relationship", "price", "speed", "other"] as const;
export type LossReason = (typeof LOSS_REASONS)[number];
export type WinReason = (typeof WIN_REASONS)[number];

export const OUTCOME_REASON_LABELS: Record<string, string> = {
  price: "Price",
  competitor: "Went with someone else",
  timing: "Timing or budget not ready",
  scope: "Didn't fit what they needed",
  no_decision: "No decision made",
  relationship: "Relationship",
  value: "Clear value",
  approach: "Our approach",
  track_record: "Our track record",
  speed: "Speed",
  other: "Something else",
};

/** The reasons that make sense for a proposal in this status, or none. */
export function outcomeReasonsFor(status: string): readonly string[] {
  if (status === "accepted") return WIN_REASONS;
  if (status === "not_accepted") return LOSS_REASONS;
  return [];
}
