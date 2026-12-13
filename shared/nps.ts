/**
 * A customer's NPS, or null when nobody has asked them (sweep 2026-12-12).
 *
 * The column defaults to 0 and 0 counts as a detractor, so a workspace that had
 * never recorded a score read "NPS band -100", and the churn prompt was told
 * every customer's NPS was 0. A score is one somebody submitted (it is in the
 * history) or a figure other than the default.
 */
export type NpsFields = { npsScore?: number | null; npsHistory?: unknown };

export function npsOf(c: NpsFields): number | null {
  const score = Number(c.npsScore ?? 0);
  if (Array.isArray(c.npsHistory) && c.npsHistory.length > 0) return score;
  return score === 0 ? null : score;
}

/** The average and the band (% promoters less % detractors) over the customers who have a score; null when none has. */
export function npsTotals(customers: NpsFields[]): { surveyed: number; avg: number | null; band: number | null } {
  const scores = customers.map(npsOf).filter((s): s is number => s != null);
  if (scores.length === 0) return { surveyed: 0, avg: null, band: null };
  const promoters = scores.filter((s) => s >= 50).length;
  const detractors = scores.filter((s) => s <= 0).length;
  return {
    surveyed: scores.length,
    avg: Math.round(scores.reduce((a, b) => a + b, 0) / scores.length),
    band: Math.round(((promoters - detractors) / scores.length) * 100),
  };
}
