/**
 * Introducer credit (MissionForge review I4, step 6): for each person who
 * introduced us, how many introductions, the companies and deals they led
 * to, and the deals won and their value. Only confirmed introductions count
 * (open or replied); a won deal is one in a won stage of its pipeline.
 */
import { and, eq, gte, inArray } from "drizzle-orm";
import { introductions, opportunities } from "../../drizzle/schema";
import type { getDb } from "../db";
import { stageResolver } from "../_core/stageSemantics";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

export type IntroducerRow = {
  key: string; name: string; email: string | null;
  introductions: number; companies: number; deals: number; won: number; wonValue: number; lastAt: Date | null;
};

export async function introducerReport(db: Db, workspaceId: number, days = 365, now = new Date()): Promise<IntroducerRow[]> {
  const since = new Date(now.getTime() - days * 86_400_000);
  const rows = await db.select().from(introductions).where(and(
    eq(introductions.workspaceId, workspaceId), inArray(introductions.status, ["open", "replied"]), gte(introductions.introducedAt, since),
  ));
  const dealIds = [...new Set(rows.map((r) => r.opportunityId).filter((x): x is number => x != null))];
  const deals = dealIds.length
    ? await db.select({ id: opportunities.id, stage: opportunities.stage, pipelineId: opportunities.pipelineId, value: opportunities.value })
        .from(opportunities).where(and(eq(opportunities.workspaceId, workspaceId), inArray(opportunities.id, dealIds)))
    : [];
  const stages = deals.length ? await stageResolver(db, workspaceId) : null;
  const wonIds = new Set(deals.filter((d) => stages!.resolve(d.pipelineId ?? null, d.stage).isWon).map((d) => d.id));
  const valueOf = new Map(deals.map((d) => [d.id, Number(d.value) || 0]));

  const by = new Map<string, { name: string; email: string | null; intros: number; accounts: Set<number>; deals: Set<number>; lastAt: Date | null }>();
  for (const r of rows) {
    const email = r.introducerEmail?.trim().toLowerCase() || null;
    const name = r.introducerName?.trim() || email || "Unknown";
    const key = email ?? `name:${name.toLowerCase()}`;
    const g = by.get(key) ?? { name, email, intros: 0, accounts: new Set<number>(), deals: new Set<number>(), lastAt: null };
    g.intros++;
    if (r.accountId) g.accounts.add(r.accountId);
    if (r.opportunityId && valueOf.has(r.opportunityId)) g.deals.add(r.opportunityId);
    const at = r.introducedAt ? new Date(r.introducedAt) : null;
    if (at && (!g.lastAt || at > g.lastAt)) g.lastAt = at;
    by.set(key, g);
  }
  return [...by.entries()].map(([key, g]) => {
    const won = [...g.deals].filter((id) => wonIds.has(id));
    return {
      key, name: g.name, email: g.email, introductions: g.intros, companies: g.accounts.size, deals: g.deals.size,
      won: won.length, wonValue: won.reduce((s, id) => s + (valueOf.get(id) ?? 0), 0), lastAt: g.lastAt,
    };
  }).sort((a, b) => b.wonValue - a.wonValue || b.won - a.won || b.introductions - a.introductions);
}
