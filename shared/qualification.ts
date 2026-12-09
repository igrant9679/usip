/**
 * The deal qualification scorecard (MissionForge review section 5): six
 * weighted questions, each scored 0-5, worked out to 0-100 without AI.
 * 70 and up is Go, 55-69 Review, under 55 No-go. The AI may suggest scores
 * from the deal's records; a person saves them.
 */
export const QUALIFICATION_CRITERIA = [
  { key: "need", label: "Need", question: "Do they have a clear problem we solve?", weight: 25 },
  { key: "budget", label: "Budget", question: "Is there money set aside, or a way to find it?", weight: 20 },
  { key: "authority", label: "Decision maker", question: "Are we talking to the person who decides, or have a path to them?", weight: 20 },
  { key: "timeline", label: "Timing", question: "Is there a date they need this by?", weight: 15 },
  { key: "fit", label: "Fit", question: "Is it work we do well, at a size that suits us?", weight: 10 },
  { key: "competition", label: "Our position", question: "Are we ahead of the alternatives (including doing nothing)?", weight: 10 },
] as const;
export type QualificationKey = (typeof QUALIFICATION_CRITERIA)[number]["key"];
export type QualificationScores = Partial<Record<QualificationKey, number>>;

export const GO_AT = 70;
export const REVIEW_AT = 55;

/** 0-100 from the answered questions; null when none is answered. Unanswered ones count as 0. */
export function qualificationScore(scores: QualificationScores | null | undefined): number | null {
  if (!scores) return null;
  const answered = QUALIFICATION_CRITERIA.filter((c) => Number.isFinite(scores[c.key]));
  if (!answered.length) return null;
  const total = QUALIFICATION_CRITERIA.reduce((s, c) => s + c.weight * Math.max(0, Math.min(5, Number(scores[c.key] ?? 0))) / 5, 0);
  return Math.round(total);
}

export type QualificationBand = "go" | "review" | "no_go";
export function qualificationBand(score: number | null): QualificationBand | null {
  if (score == null) return null;
  return score >= GO_AT ? "go" : score >= REVIEW_AT ? "review" : "no_go";
}
export const BAND_LABEL: Record<QualificationBand, string> = { go: "Go", review: "Review", no_go: "No-go" };

/** Scores as stored: only known keys, whole numbers 0-5. */
export function cleanScores(v: unknown): QualificationScores {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const out: QualificationScores = {};
  for (const c of QUALIFICATION_CRITERIA) {
    const n = Number(o[c.key]);
    if (o[c.key] != null && Number.isInteger(n) && n >= 0 && n <= 5) out[c.key] = n;
  }
  return out;
}
