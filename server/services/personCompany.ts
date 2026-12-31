/**
 * What a person takes from their company (2026-12-31). A person's own industry
 * is nearly always blank, because the sources that bring people in give it for
 * the company. People's Industry filter, column, sort, export and the fit rules
 * read the person's field alone, so they found nobody in health or banking
 * while hundreds worked there. Everybody reads it from here now: the person's
 * own industry when they have one, else that of the company they are linked to.
 */
import { and, asc, eq, exists, inArray, isNull, like, ne, or, sql, type SQL } from "drizzle-orm";
import { accounts, prospects } from "../../drizzle/schema";
import type { getDb } from "../db";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

export const industryOf = (own: unknown, company: string | null | undefined): string | null =>
  (typeof own === "string" && own.trim() ? own : company?.trim() ? company : null);

const noOwnIndustry = or(isNull(prospects.industry), eq(prospects.industry, ""))!;

/** People whose industry is like this. `pattern` is an escaped LIKE pattern. */
export const industryCondition = (db: Db, ws: number, pattern: string): SQL => or(
  like(prospects.industry, pattern),
  and(noOwnIndustry, exists(db.select({ id: accounts.id }).from(accounts)
    .where(and(eq(accounts.id, prospects.accountId), eq(accounts.workspaceId, ws), like(accounts.industry, pattern))))),
)!;

/** For ORDER BY, where a blank own industry reads the company's. */
export const industrySql: SQL = sql`COALESCE(NULLIF(${prospects.industry}, ''), (SELECT NULLIF(${accounts.industry}, '') FROM ${accounts} WHERE ${accounts.id} = ${prospects.accountId}))`;

export interface PersonCompany { id: number; industry: string | null; employeeCount: number | null }
type HasCompany = { accountId?: unknown; companyDomain?: unknown };

const FACTS = { id: accounts.id, domain: accounts.domain, industry: accounts.industry, employeeCount: accounts.employeeCount };

/** The company each of these people is linked to. */
export async function linkedCompanies(db: Db, ws: number, people: HasCompany[]): Promise<(p: HasCompany) => PersonCompany | null> {
  const ids = [...new Set(people.map((p) => p.accountId).filter((id): id is number => typeof id === "number"))];
  const byId = new Map<number, PersonCompany>();
  if (ids.length) {
    for (const a of await db.select(FACTS).from(accounts).where(and(eq(accounts.workspaceId, ws), inArray(accounts.id, ids)))) byId.set(a.id, a);
  }
  return (p) => byId.get(p.accountId as number) ?? null;
}

/** The same, and for people linked to none the company with their domain, as the fit score has always matched them. */
export async function companiesOfPeople(db: Db, ws: number, people: HasCompany[]): Promise<(p: HasCompany) => PersonCompany | null> {
  const linked = await linkedCompanies(db, ws, people);
  const domainOf = (p: HasCompany) => (typeof p.companyDomain === "string" ? p.companyDomain.trim() : "");
  const domains = [...new Set(people.filter((p) => !linked(p)).map(domainOf).filter(Boolean))];
  const byDomain = new Map<string, PersonCompany>();
  if (domains.length) {
    for (const a of await db.select(FACTS).from(accounts).where(and(eq(accounts.workspaceId, ws), inArray(accounts.domain, domains))).orderBy(asc(accounts.id))) {
      const d = (a.domain ?? "").trim().toLowerCase(); // the database compares without regard to case
      if (!byDomain.has(d)) byDomain.set(d, a);
    }
  }
  return (p) => linked(p) ?? byDomain.get(domainOf(p).toLowerCase()) ?? null;
}

/** The industries most people here are in, most first: something to pick from, where a guess at the wording finds nobody. */
export async function commonIndustries(db: Db, ws: number, limit = 8): Promise<string[]> {
  const shown = and(eq(prospects.workspaceId, ws), or(isNull(prospects.verificationStatus), ne(prospects.verificationStatus, "rejected")));
  const n = sql<number>`count(*)`;
  const own = await db.select({ industry: prospects.industry, n }).from(prospects)
    .where(and(shown, ne(prospects.industry, ""))).groupBy(prospects.industry);
  const theirs = await db.select({ industry: accounts.industry, n }).from(prospects)
    .innerJoin(accounts, and(eq(accounts.id, prospects.accountId), eq(accounts.workspaceId, ws)))
    .where(and(shown, noOwnIndustry, ne(accounts.industry, ""))).groupBy(accounts.industry);
  const sum = new Map<string, { industry: string; n: number }>();
  for (const r of [...theirs, ...own]) {
    const industry = (r.industry ?? "").trim();
    if (!industry) continue;
    const at = sum.get(industry.toLowerCase()) ?? { industry, n: 0 };
    at.n += Number(r.n);
    sum.set(industry.toLowerCase(), at);
  }
  return [...sum.values()].sort((a, b) => b.n - a.n || a.industry.localeCompare(b.industry)).slice(0, limit).map((x) => x.industry);
}
