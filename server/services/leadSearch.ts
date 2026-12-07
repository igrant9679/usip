/**
 * The Leads list, paged in SQL (audit 2026-10-20, R49, X4.1).
 *
 * leads.list read every lead in the workspace, filtered by status and search
 * in JavaScript, and sorted by score alone — so the page re-downloaded the
 * whole table on every keystroke, and leads with the same score came back in
 * a different order each time. Now the filter runs in SQL, the sort ends in
 * the id (one order, so a lead is on exactly one page), and like company
 * search (services/company/searchService.ts) the page's ids are found first
 * and only those rows are read.
 */
import { and, desc, eq, inArray, isNull, like, or, sql, type SQL } from "drizzle-orm";
import { leads } from "../../drizzle/schema";
import { getDb } from "../db";
import { LEAD_GRADES, LEAD_STATUSES, NONE } from "@shared/leadFilters";

/**
 * What the Leads table filters by. `status` is the one-status filter callers
 * have always sent; the filter column (layout step 5, 2026-12-06) sends sets:
 * any of these statuses, any of these grades ("none" = not scored), any of
 * these sources ("none" = no source recorded).
 */
export type LeadFilters = { status?: string; statuses?: string[]; grades?: string[]; sources?: string[]; search?: string };

export { LEAD_GRADES, LEAD_STATUSES, NONE };

/** Any of `values` in `col`, where NONE also matches no value recorded. */
function anyOf(col: typeof leads.grade | typeof leads.source, values: string[]): SQL | null {
  const real = values.filter((v) => v !== NONE);
  const parts: SQL[] = [];
  if (real.length) parts.push(inArray(col, real));
  if (values.includes(NONE)) parts.push(isNull(col), eq(col, ""));
  return parts.length ? or(...parts)! : null;
}

/** What a row of the Leads table and its CSV show. */
export const LEAD_LIST_COLUMNS = {
  id: leads.id, firstName: leads.firstName, lastName: leads.lastName, email: leads.email,
  phone: leads.phone, company: leads.company, title: leads.title, source: leads.source,
  status: leads.status, score: leads.score, grade: leads.grade, ownerUserId: leads.ownerUserId,
  aiNextAction: leads.aiNextAction, aiNextActionNote: leads.aiNextActionNote, createdAt: leads.createdAt,
  // When the lead was last scored, shown under its score (audit 2026-10-20, F41).
  scoredAt: leads.scoredAt,
};

const escapeLike = (v: string) => v.replace(/[\\%_]/g, (m) => `\\${m}`);

/**
 * Each word of the search must appear in the first name, last name, company
 * or email — "jane acme" finds Jane at Acme, as the old in-browser filter did
 * over "first last company email".
 */
export function leadWhere(ws: number, f: LeadFilters = {}): SQL {
  const conds: SQL[] = [eq(leads.workspaceId, ws)];
  if (f.status) conds.push(eq(leads.status, f.status as any));
  if (f.statuses?.length) conds.push(inArray(leads.status, f.statuses as any));
  for (const [col, vals] of [[leads.grade, f.grades], [leads.source, f.sources]] as const) {
    const c = vals?.length ? anyOf(col, vals) : null;
    if (c) conds.push(c);
  }
  const words = (f.search ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
  for (const w of words) {
    const s = `%${escapeLike(w)}%`;
    conds.push(or(like(leads.firstName, s), like(leads.lastName, s), like(leads.company, s), like(leads.email, s))!);
  }
  return and(...conds)!;
}

/** Highest score first; leads that tie keep one order, newest first. */
export const LEAD_ORDER = [desc(leads.score), desc(leads.id)];

export async function searchLeads(ws: number, opts: LeadFilters & { page?: number; perPage?: number }) {
  const page = Math.max(1, opts.page ?? 1);
  const perPage = Math.min(200, Math.max(10, opts.perPage ?? 50));
  const db = await getDb();
  if (!db) return { rows: [], total: 0, page, perPage };
  const where = leadWhere(ws, opts);
  const [pageIds, [{ total }]] = await Promise.all([
    db.select({ id: leads.id }).from(leads).where(where).orderBy(...LEAD_ORDER).limit(perPage).offset((page - 1) * perPage),
    db.select({ total: sql<number>`count(*)` }).from(leads).where(where),
  ]);
  const ids = pageIds.map((r) => r.id);
  if (!ids.length) return { rows: [], total: Number(total), page, perPage };
  const rows = await db.select(LEAD_LIST_COLUMNS).from(leads).where(and(eq(leads.workspaceId, ws), inArray(leads.id, ids)));
  const byId = new Map(rows.map((r) => [r.id, r]));
  return { rows: ids.map((id) => byId.get(id)).filter((r): r is NonNullable<typeof r> => !!r), total: Number(total), page, perPage };
}

/**
 * Every lead the table shows under these filters, by id (at most `cap`), and
 * how many match: "Select all N matching" on Leads (audit 2026-10-20, F30).
 */
export async function matchingLeadIds(ws: number, f: LeadFilters, cap = 5000): Promise<{ ids: number[]; total: number }> {
  const db = await getDb();
  if (!db) return { ids: [], total: 0 };
  const where = leadWhere(ws, f);
  const [rows, [{ total }]] = await Promise.all([
    db.select({ id: leads.id }).from(leads).where(where).orderBy(...LEAD_ORDER).limit(cap),
    db.select({ total: sql<number>`count(*)` }).from(leads).where(where),
  ]);
  return { ids: rows.map((r) => r.id), total: Number(total) };
}

/**
 * How many leads the workspace holds by status, grade and source, for the
 * filter column's counts. Counted over every lead, not the current filter,
 * so a ticked value never hides the others. Sources: the 50 most used.
 */
export async function leadFacets(ws: number): Promise<{ statuses: [string, number][]; grades: [string, number][]; sources: [string, number][] }> {
  const db = await getDb();
  if (!db) return { statuses: [], grades: [], sources: [] };
  const mine = eq(leads.workspaceId, ws);
  const n = sql<number>`count(*)`;
  const [byStatus, byGrade, bySource] = await Promise.all([
    db.select({ v: leads.status, n }).from(leads).where(mine).groupBy(leads.status),
    db.select({ v: leads.grade, n }).from(leads).where(mine).groupBy(leads.grade),
    db.select({ v: leads.source, n }).from(leads).where(mine).groupBy(leads.source).orderBy(desc(n)).limit(50),
  ]);
  const pairs = (rows: { v: string | null; n: number }[]) => {
    const m = new Map<string, number>();
    for (const r of rows) { const k = r.v ? String(r.v) : NONE; m.set(k, (m.get(k) ?? 0) + Number(r.n)); }
    return Array.from(m.entries());
  };
  const order = (keys: readonly string[]) => (a: [string, number], b: [string, number]) => keys.indexOf(a[0]) - keys.indexOf(b[0]);
  return {
    statuses: pairs(byStatus).sort(order(LEAD_STATUSES)),
    grades: pairs(byGrade).filter(([g]) => (LEAD_GRADES as readonly string[]).includes(g)).sort(order(LEAD_GRADES)),
    // Most used first; No source last, whatever its count.
    sources: pairs(bySource).sort((a, b) => Number(a[0] === NONE) - Number(b[0] === NONE) || b[1] - a[1] || a[0].localeCompare(b[0])),
  };
}
