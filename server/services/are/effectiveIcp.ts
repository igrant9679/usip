/**
 * effectiveIcp — the ONE merge of a campaign's targeting over the workspace
 * ICP. Lived as a private function inside routers/are/prospects.ts until the
 * campaign router (phase 3, 2026-09-02) needed the same rule for N campaigns
 * at once; a second copy would have drifted. Pure: no DB, no LLM.
 *
 * Overrides win per-field; the ICP fills gaps. Its anti-patterns (who is a poor
 * fit) describe the buyers the workspace has already sold to, so they come
 * along only while the ICP is also what says who to look for: a campaign with
 * its own job titles or industries is scored without them (owner, 2026-12-30).
 * A profile learned from one market had been marking down the very people a
 * campaign for another market names. Such a campaign rules people out with its
 * own never-target words.
 * Scoring only the global ICP once graded a nonprofit campaign's Executive
 * Directors against a B2B-tech profile — every on-audience prospect scored
 * 10-40 and screening auto-rejected them all. Returns null when there is
 * neither an ICP nor any override targeting.
 */
import type { icpProfiles } from "../../../drizzle/schema";
import { icpLabels } from "@shared/icpShape";

export type IcpProfileRow = typeof icpProfiles.$inferSelect;

export interface IcpOverrides {
  targetTitles?: string[];
  targetIndustries?: string[];
  targetGeographies?: string[];
  keywords?: string[];
  employeeMin?: number;
  employeeMax?: number;
}

/** The campaign says for itself who to look for: job titles or industries. Places and company size alone only narrow the ICP. */
export function namesItsOwnBuyers(icpOverrides: unknown): boolean {
  const ov = (icpOverrides ?? {}) as IcpOverrides;
  return icpLabels(ov.targetTitles, "title").length > 0 || icpLabels(ov.targetIndustries, "industry").length > 0;
}

export function buildEffectiveIcp(
  icp: IcpProfileRow | undefined,
  icpOverrides: unknown,
): IcpProfileRow | null {
  const ov = (icpOverrides ?? {}) as IcpOverrides;
  const hasOverrides =
    (ov.targetTitles?.length ?? 0) > 0 ||
    (ov.targetIndustries?.length ?? 0) > 0 ||
    (ov.targetGeographies?.length ?? 0) > 0;
  if (!icp && !hasOverrides) return null;
  return {
    ...(icp ?? {}),
    targetTitles: ov.targetTitles?.length ? ov.targetTitles : (icp?.targetTitles ?? []),
    targetIndustries: ov.targetIndustries?.length ? ov.targetIndustries : (icp?.targetIndustries ?? []),
    targetGeographies: ov.targetGeographies?.length ? ov.targetGeographies : (icp?.targetGeographies ?? []),
    targetCompanySizeMin: ov.employeeMin ?? icp?.targetCompanySizeMin ?? null,
    targetCompanySizeMax: ov.employeeMax ?? icp?.targetCompanySizeMax ?? null,
    antiPatterns: namesItsOwnBuyers(ov) ? [] : (icp?.antiPatterns ?? []),
  } as IcpProfileRow;
}

/**
 * The shape the deterministic scorer wants, derived from an effective ICP +
 * overrides. The lists are campaign strings or the inferred ICP's weighted
 * objects; `icpLabels` reads both (2026-10-14: `map(String)` turned the
 * objects into "[object Object]", so the scorer and the campaign router never
 * matched a title when a campaign fell back to the workspace ICP).
 */
export function scoringTargetsOf(icp: IcpProfileRow | null, icpOverrides: unknown): { titles: string[]; industries: string[]; geos: string[]; keywords: string[] } {
  const ov = (icpOverrides ?? {}) as IcpOverrides;
  return {
    titles: icpLabels(icp?.targetTitles, "title"),
    industries: icpLabels(icp?.targetIndustries, "industry"),
    geos: icpLabels(icp?.targetGeographies, "geography"),
    keywords: icpLabels(ov.keywords, "signal"),
  };
}
