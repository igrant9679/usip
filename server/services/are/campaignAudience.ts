/**
 * Who a campaign's discovery will look for, before it runs (2027-01-01).
 *
 * The engine takes each field a campaign leaves blank from the workspace's ICP
 * or its researched sectors (areEngine runDiscovery), and with nothing in
 * either it skips discovery and writes one line in a log. A newcomer's first
 * campaign, launched past an empty Targeting step, ran for good and found
 * nobody. The pre-flight reads this, so the person is told before the start.
 */
import { and, eq } from "drizzle-orm";
import { icpProfiles } from "../../../drizzle/schema";
import type { getDb } from "../../db";
import { icpLabels } from "@shared/icpShape";
import { pickFallback, researchTargeting, workspaceIcpFallback } from "../research/targetingPrior";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

export type CampaignAudience = {
  /** own: the campaign's Targeting · workspace: the ICP or the research, as the ICP page sets · none: nobody to look for. */
  from: "own" | "workspace" | "none";
  titles: string[];
  industries: string[];
  places: string[];
};

const filled = (v: unknown) => Array.isArray(v) && v.length > 0;

export async function campaignAudience(db: Db, workspaceId: number, icpOverrides: unknown): Promise<CampaignAudience> {
  const own = (icpOverrides ?? {}) as Record<string, unknown>;
  const mode = await workspaceIcpFallback(workspaceId);
  const researched = mode === "inferred" ? null : await researchTargeting(workspaceId);
  const [icp] = await db
    .select({ titles: icpProfiles.targetTitles, industries: icpProfiles.targetIndustries, places: icpProfiles.targetGeographies, sizeMin: icpProfiles.targetCompanySizeMin, sizeMax: icpProfiles.targetCompanySizeMax })
    .from(icpProfiles)
    .where(and(eq(icpProfiles.workspaceId, workspaceId), eq(icpProfiles.isActive, true)))
    .limit(1);
  const titles = filled(own.targetTitles) ? icpLabels(own.targetTitles, "title") : pickFallback(mode, icpLabels(icp?.titles, "title"), researched?.titles);
  const industries = filled(own.targetIndustries) ? icpLabels(own.targetIndustries, "industry") : pickFallback(mode, icpLabels(icp?.industries, "industry"), researched?.industries);
  const places = filled(own.targetGeographies) ? icpLabels(own.targetGeographies, "geography") : pickFallback(mode, icpLabels(icp?.places, "geography"), researched?.geographies);
  const keywords = filled(own.keywords) ? (own.keywords as string[]) : (researched?.keywords ?? []);
  // A company size alone is a search too, the campaign's or the workspace's.
  const size = icp?.sizeMin || icp?.sizeMax || (mode === "research" && (researched?.employeeMin || researched?.employeeMax));
  const from = ["targetTitles", "targetIndustries", "targetGeographies", "keywords"].some((k) => filled(own[k])) ? "own"
    : titles.length + industries.length + places.length + keywords.length > 0 || size ? "workspace"
    : own.employeeMin || own.employeeMax ? "own" : "none";
  return { from, titles, industries, places };
}
