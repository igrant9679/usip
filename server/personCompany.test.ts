/**
 * A person's industry is their company's when they have none of their own
 * (2026-12-31). People's Industry filter, column, sort, export and the fit
 * rules read the person's field alone, blank for nearly everybody: a workspace
 * with hundreds of people in hospitals and banks found nobody in either. Run
 * through the real router against the SQL-evaluating fake; all made up.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import type { SQL } from "drizzle-orm";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { peopleOrder } from "./routers/prospects";
import { companiesOfPeople, industryOf } from "./services/personCompany";
import { sampleContexts } from "./services/scoring/fitRules";
import { loadScoringContext, resolveField } from "./services/scoring/fieldResolver";
import { calculatePriorityForObject } from "./services/scoring/priorityService";

const WS = 2, OTHER = 5;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const caller = () => appRouter.createCaller({
  user: { id: 1, openId: "u", email: "a@example.com", name: "A", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS), host: "app.example" } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext).prospects;
const list = async (over: Record<string, unknown> = {}) => (await caller().list({ page: 1, perPage: 50, ...over } as never)).data as any[];
const ids = (r: Array<{ id: number }>) => r.map((p) => p.id).sort((a, b) => a - b);

const company = (id: number, industry: string | null, over: Record<string, unknown> = {}) =>
  rows("accounts").push({ id, workspaceId: WS, name: `Company ${id}`, domain: `c${id}.example`, industry, employeeCount: null, ...over });
const person = (id: number, over: Record<string, unknown> = {}) => rows("prospects").push({
  id, workspaceId: WS, firstName: `First${id}`, lastName: "Example", title: "Clerk", company: "Pine", companyDomain: null, email: `p${id}@example.com`,
  emailStatus: "valid", verificationStatus: null, linkedLeadId: null, linkedContactId: null, accountId: null, industry: null, createdAt: new Date(2026, 0, id), ...over,
});

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { [WS]: "admin" }, wsId: () => WS });
  company(70, "Hospitals and Health Care"); company(71, "Banking"); company(72, null);
  company(90, "Banking", { workspaceId: OTHER });
  person(1, { accountId: 70 });
  person(2, { accountId: 71, industry: "" });
  person(3, { accountId: 72 });
  person(4, { accountId: 70, industry: "Education" });
  person(5);
  person(6, { accountId: 90 });
});

describe("which industry a person has", () => {
  it("their own first, else their company's, and never a blank", () => {
    expect(industryOf("Education", "Banking")).toBe("Education");
    for (const own of [null, undefined, "", "  "]) expect(industryOf(own, "Banking")).toBe("Banking");
    for (const none of [null, undefined, "", " "]) expect(industryOf(null, none)).toBeNull();
  });
});

describe("the People page", () => {
  it.each([["health", [1]], ["banking", [2]], ["Education", [4]], ["hospitals", [1]], ["zzz", []]])("the filter %j finds %j", async (industryQ, want) => {
    expect(ids(await list({ industryQ }))).toEqual(want);
    expect(await caller().matchingIds({ filter: { industryQ } as never })).toMatchObject({ ids: want, total: want.length });
  });
  it("takes a % as it was typed", async () => {
    expect(await list({ industryQ: "%" })).toEqual([]);
  });
  it("a row, and the person's own page, say the company's industry beside their own", async () => {
    const of = Object.fromEntries((await list()).map((p) => [p.id, [p.industry, p.companyIndustry]]));
    expect(of).toEqual({ 1: [null, "Hospitals and Health Care"], 2: ["", "Banking"], 3: [null, null], 4: ["Education", "Hospitals and Health Care"], 5: [null, null], 6: [null, null] });
    expect(await caller().get({ id: 1 })).toMatchObject({ industry: null, companyIndustry: "Hospitals and Health Care" });
    expect(await caller().get({ id: 6 })).toMatchObject({ companyIndustry: null });
  });
  it("sorts by the industry it shows, those without one last both ways", () => {
    const sqlOf = (o: unknown) => new MySqlDialect().sqlToQuery(o as SQL).sql;
    const shown = "COALESCE(NULLIF(`prospects`.`industry`, ''), (SELECT NULLIF(`accounts`.`industry`, '') FROM `accounts` WHERE `accounts`.`id` = `prospects`.`account_id`))";
    for (const dir of ["asc", "desc"]) {
      expect(peopleOrder("industry", dir).map(sqlOf)).toEqual([`${shown} is null asc`, `${shown} ${dir}`, `\`prospects\`.\`id\` ${dir}`]);
    }
  });
  it("the export carries it, for picked people and for everybody a filter matches", async () => {
    const picked = await caller().exportSelected({ prospectIds: [1, 2, 3, 4, 6] });
    expect(picked.map((r: any) => r.industry)).toEqual(["Hospitals and Health Care", "Banking", null, "Education", null]);
    const matching = await caller().exportMatching({ filter: { industryQ: "bank" } as never });
    expect(matching.map((r: any) => [r.firstName, r.industry])).toEqual([["First2", "Banking"]]);
    expect(Object.keys(matching[0])).not.toContain("accountId");
  });
  it("offers the most common ones, spelled as they are, and only this workspace's", async () => {
    person(7, { accountId: 71 }); person(8, { industry: "banking" }); // Thrown out: they aren't on the list, so their industry isn't offered for it.
    for (let i = 30; i < 36; i++) person(i, { industry: "Education", verificationStatus: "rejected" });
    person(10, { workspaceId: OTHER, accountId: 90 }); person(11, { accountId: 70 });
    expect(await caller().industries()).toEqual(["Banking", "Hospitals and Health Care", "Education"]);
    for (let i = 0; i < 12; i++) { company(200 + i, `Kind ${i}`); person(200 + i, { accountId: 200 + i }); }
    expect(await caller().industries()).toHaveLength(8);
  });
});

describe("the fit score", () => {
  const industryFor = async (id: number) => resolveField((await loadScoringContext(WS, "person", id))!, "industry");
  it("reads the same industry, and the trial agrees with it", async () => {
    expect(await industryFor(1)).toBe("Hospitals and Health Care");
    expect(await industryFor(4)).toBe("Education");
    expect(await industryFor(6)).toBeNull();
    const { contexts } = await sampleContexts(h.db, WS, "person");
    for (const c of contexts) expect(resolveField(c, "industry"), String(c.objectId)).toBe(await industryFor(c.objectId));
  });
  it("a company's own industry is still its own", async () => {
    expect(resolveField((await loadScoringContext(WS, "company", 71))!, "industry")).toBe("Banking");
  });
  it("knows the company by the link first, by the domain for people without one", async () => {
    person(20, { accountId: 70, companyDomain: "c71.example" }); person(21, { companyDomain: "c71.example" }); person(22, { accountId: 90, companyDomain: "c90.example" });
    const people = rows("prospects").filter((p) => p.id >= 20);
    const of = await companiesOfPeople(h.db, WS, people);
    expect(people.map((p) => of(p)?.id ?? null)).toEqual([70, 71, null]);
  });
  it("the company's fit is that company's, in the score and in the priority", async () => {
    rows("score_models").push({ id: 12, workspaceId: WS, objectType: "company", isPrimary: true, status: "active", name: "Company fit" });
    for (const [objectId, normalizedScore, rating] of [[70, 90, "excellent"], [71, 10, "not_a_fit"]] as const) {
      rows("score_results").push({ id: objectId, workspaceId: WS, scoreModelId: 12, objectType: "company", objectId, normalizedScore, rating, isDisqualified: false });
    }
    person(20, { accountId: 70, companyDomain: "c71.example" });
    expect((await loadScoringContext(WS, "person", 20))!.companyFitRating).toBe("excellent");
    expect((await sampleContexts(h.db, WS, "person")).contexts.find((c) => c.objectId === 20)!.companyFitRating).toBe("excellent");
    expect((await calculatePriorityForObject(WS, "person", 20))!.companyFitScore).toBe(90);
  });
});
