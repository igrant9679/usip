/**
 * campaignScreens.ts — a campaign's own rules about who may be found for it,
 * for the scrapes a person runs from the campaign page.
 *
 * App-wide review, 2026-12-24. The engine's discovery leaves out people a
 * never-target word names and, where the campaign's territory check is set to
 * reject, sets aside people outside its places. The Scraper tab queues through
 * the same function and asked neither, so a manual run filled the queue with
 * people the campaign had been told to leave alone.
 *
 * Since 2026-12-25 customers and companies with a deal open are left out too
 * (existingBusiness.ts), as discovery leaves them out.
 */
import { and, eq } from "drizzle-orm";
import { areCampaigns, icpProfiles } from "../../../drizzle/schema";
import type { getDb } from "../../db";
import { icpLabels } from "@shared/icpShape";
import { dropNeverTarget } from "@shared/researchTargeting";
import { parseTargetPlaces, placeFit, placeStringOf } from "../placeFit";
import { campaignNeverTarget } from "../research/neverTarget";
import { pickFallback, researchTargeting, workspaceIcpFallback } from "../research/targetingPrior";
import type { IcpOverrides } from "./effectiveIcp";
import { existingBusinessKind, loadExistingBusiness } from "./existingBusiness";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

/** The places a campaign targets: its own, else what discovery falls back to (runDiscovery). */
async function targetGeographies(db: Db, workspaceId: number, icpOverrides: unknown): Promise<string[]> {
  const own = (icpOverrides as IcpOverrides | null | undefined)?.targetGeographies;
  if (own && own.length > 0) return icpLabels(own, "geography");
  const [icp] = await db.select({ targetGeographies: icpProfiles.targetGeographies }).from(icpProfiles)
    .where(and(eq(icpProfiles.workspaceId, workspaceId), eq(icpProfiles.isActive, true))).limit(1);
  const fallback = await workspaceIcpFallback(workspaceId);
  const researched = fallback === "inferred" ? null : await researchTargeting(workspaceId);
  return pickFallback(fallback, icpLabels(icp?.targetGeographies, "geography"), researched?.geographies);
}

/**
 * Of the people a manual scrape found, the ones this campaign may queue. One
 * outside its places keeps a `__territoryReject` mark, as discovery's do:
 * queued as rejected with the reason, so a person can restore them.
 */
export async function screenForCampaign(
  db: Db,
  workspaceId: number,
  campaignId: number,
  rows: Array<Record<string, unknown>>,
): Promise<Array<Record<string, unknown>>> {
  const [campaign] = await db.select({
    workspaceId: areCampaigns.workspaceId, icpOverrides: areCampaigns.icpOverrides, researchSectorId: areCampaigns.researchSectorId,
  }).from(areCampaigns).where(and(eq(areCampaigns.id, campaignId), eq(areCampaigns.workspaceId, workspaceId))).limit(1);
  if (!campaign) return rows;
  const business = await loadExistingBusiness(db, workspaceId);
  const { kept } = dropNeverTarget(rows.filter((p) => !existingBusinessKind(business, p)), await campaignNeverTarget(campaign));
  const { territoryModeOf, TERRITORY_REJECT_REASON } = await import("../../areEngine");
  if (territoryModeOf(campaign.icpOverrides) !== "reject") return kept;
  const places = parseTargetPlaces(await targetGeographies(db, workspaceId, campaign.icpOverrides));
  return kept.map((p) =>
    placeFit(placeStringOf({ geography: p.geography as string | null }), places) === "elsewhere"
      ? { ...p, __territoryReject: TERRITORY_REJECT_REASON }
      : p,
  );
}
