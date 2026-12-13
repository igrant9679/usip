/**
 * Territory routing for a company being created (sweep 2026-12-12).
 *
 * "Routing rules give a new account its territory and owner when it is
 * created", and that held in two places only: a create form no screen calls,
 * and lead conversion, which passed nothing but the company name. A company
 * from an import, discovery, place search, a web form or a linked person kept
 * no territory. Every place that inserts an account asks here first.
 */
import { and, eq } from "drizzle-orm";
import { crmTerritoryRules } from "../../drizzle/schema";
import { companyPlace, sameCountry, sameState } from "@shared/places";
import { activeOwnerOrNull } from "../_core/activeMembers";
import type { getDb } from "../db";

type Reader = Pick<NonNullable<Awaited<ReturnType<typeof getDb>>>, "select">;

/**
 * The first rule that matches a new account, by priority (lower first) then
 * age, as its territory and owner; null when none does.
 *
 * Matching ignores case and surrounding spaces (audit 2026-10-20, R42): it
 * was `===`, so a rule for "Software" never matched an account in
 * "software". States and countries also match by code ("TX", "US").
 */
export async function applyTerritoryRules(
  db: Reader,
  workspaceId: number,
  payload: { industry?: string | null; country?: string | null; state?: string | null; company?: string | null },
): Promise<{ territoryId: number | null; ownerUserId: number | null } | null> {
  const rules = await db.select().from(crmTerritoryRules)
    .where(and(eq(crmTerritoryRules.workspaceId, workspaceId), eq(crmTerritoryRules.active, true)))
    .orderBy(crmTerritoryRules.priority, crmTerritoryRules.id);
  const norm = (v: string | null | undefined) => (v ?? "").trim().toLowerCase();
  const company = norm(payload.company);
  for (const r of rules) {
    if (norm(r.industry) && norm(r.industry) !== norm(payload.industry)) continue;
    if (norm(r.country) && !sameCountry(r.country, payload.country)) continue;
    if (norm(r.state) && !sameState(r.state, payload.state)) continue;
    if (norm(r.companyContains) && !company.includes(norm(r.companyContains))) continue;
    return { territoryId: r.territoryId ?? null, ownerUserId: r.ownerUserId ?? null };
  }
  return null;
}

export type NewCompany = {
  name: string;
  industry?: string | null;
  hqState?: string | null;
  hqCountry?: string | null;
  region?: string | null;
};

/**
 * The territory and owner a new company gets, ready to spread into its insert:
 * nothing when no rule matches. A routed owner who has left is skipped, so the
 * caller's own choice stands. Never throws: a company is created whether or
 * not its territory could be read.
 */
export async function routeNewCompany(db: Reader, workspaceId: number, company: NewCompany): Promise<{ territoryId?: number; ownerUserId?: number }> {
  try {
    const hit = await applyTerritoryRules(db, workspaceId, { company: company.name, industry: company.industry ?? null, ...companyPlace(company) });
    if (!hit) return {};
    const owner = await activeOwnerOrNull(workspaceId, hit.ownerUserId);
    return { ...(hit.territoryId ? { territoryId: hit.territoryId } : {}), ...(owner ? { ownerUserId: owner } : {}) };
  } catch (e) {
    console.error("[companyRouting] territory rules could not be read:", (e as Error)?.message ?? e);
    return {};
  }
}
