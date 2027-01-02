/**
 * icpFor — which ideal customer profile a campaign goes by (owner,
 * 2027-01-01: each product has its own, in one workspace).
 *
 * A workspace has one active profile of its own and one for each product that
 * has been given one. Until then there was one per workspace, and every reader
 * took "the active one"; with several that is whichever row comes first, so
 * the question is asked here and nowhere else (productProfiles.test.ts).
 *
 * A product's profile stands by itself. A list it leaves empty is not filled
 * from the company's or from the workspace's research: those describe other
 * buyers, and a product sold everywhere would be looked for only in the six
 * states another one is sold in. A product nobody has described yet falls back
 * to the company's, as every campaign did before.
 */
import { and, desc, eq, inArray, isNotNull, isNull, type SQL } from "drizzle-orm";
import { icpProfiles, products } from "../../../drizzle/schema";
import type { getDb } from "../../db";
import { researchTargeting, workspaceIcpFallback, type IcpFallback } from "../research/targetingPrior";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Reader = Pick<Db, "select">;
export type IcpRow = typeof icpProfiles.$inferSelect;

/** Every version of one profile: the product's, or the company's own when there is no product. */
export function icpScope(workspaceId: number, productId: number | null | undefined): SQL | undefined {
  return and(eq(icpProfiles.workspaceId, workspaceId), productId == null ? isNull(icpProfiles.productId) : eq(icpProfiles.productId, productId));
}

/** The version in use of exactly this profile, or undefined. */
export async function activeIcp(db: Reader, workspaceId: number, productId: number | null | undefined): Promise<IcpRow | undefined> {
  const [row] = await db.select().from(icpProfiles)
    .where(and(icpScope(workspaceId, productId), eq(icpProfiles.isActive, true)))
    .orderBy(desc(icpProfiles.version))
    .limit(1);
  return row;
}

/** The products that have been given a profile of their own. */
export async function productsWithIcp(db: Reader, workspaceId: number): Promise<Set<number>> {
  const rows = await db.select({ productId: icpProfiles.productId }).from(icpProfiles)
    .where(and(eq(icpProfiles.workspaceId, workspaceId), eq(icpProfiles.isActive, true), isNotNull(icpProfiles.productId)));
  return new Set(rows.flatMap((r) => (r.productId == null ? [] : [r.productId])));
}

export type IcpSource = { icp: IcpRow | undefined; of: "product" | "company" };

/** The profile a campaign is scored against: its product's, else the company's. */
export async function icpForCampaign(db: Reader, workspaceId: number, campaign: { productId?: number | null } | null | undefined): Promise<IcpSource> {
  const productId = campaign?.productId ?? null;
  if (productId != null) {
    const icp = await activeIcp(db, workspaceId, productId);
    if (icp) return { icp, of: "product" };
  }
  return { icp: await activeIcp(db, workspaceId, null), of: "company" };
}

/** The same for many campaigns at once (the best-fit chooser). */
export async function icpsForCampaigns(db: Reader, workspaceId: number, campaigns: Array<{ productId?: number | null }>): Promise<(c: { productId?: number | null }) => IcpRow | undefined> {
  const ids = Array.from(new Set(campaigns.map((c) => c.productId).filter((x): x is number => x != null)));
  const company = await activeIcp(db, workspaceId, null);
  const rows = ids.length
    ? await db.select().from(icpProfiles)
      .where(and(eq(icpProfiles.workspaceId, workspaceId), eq(icpProfiles.isActive, true), inArray(icpProfiles.productId, ids)))
      .orderBy(icpProfiles.version)
    : [];
  const byProduct = new Map(rows.map((r) => [r.productId, r]));
  return (c) => (c.productId != null ? byProduct.get(c.productId) : undefined) ?? company;
}

/**
 * What a campaign's blank targeting fields are filled from. The workspace's
 * setting (its ICP, its research, or both) is about the company's own profile,
 * so a product's profile is used alone.
 */
export async function fallbackTargeting(db: Db, workspaceId: number, campaign: { productId?: number | null } | null | undefined): Promise<IcpSource & {
  mode: IcpFallback;
  researched: Awaited<ReturnType<typeof researchTargeting>>;
}> {
  const source = await icpForCampaign(db, workspaceId, campaign);
  if (source.of === "product") return { ...source, mode: "inferred", researched: null };
  const mode = await workspaceIcpFallback(workspaceId);
  return { ...source, mode, researched: mode === "inferred" ? null : await researchTargeting(workspaceId) };
}

/** A product's name, for a sentence about a campaign; null when it has none or the product is gone. */
export async function productNameOf(db: Reader, workspaceId: number, productId: number | null | undefined): Promise<string | null> {
  if (productId == null) return null;
  const [p] = await db.select({ name: products.name }).from(products)
    .where(and(eq(products.id, productId), eq(products.workspaceId, workspaceId))).limit(1);
  return p?.name ?? null;
}
