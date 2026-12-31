/**
 * People filtered by how good a fit they are (2026-12-31). The score could be
 * sorted by and not filtered on, and where a workspace had no fit rules the
 * filter Elsie uses was dropped, so "the excellent ones" was everybody. Run
 * through the real router against the SQL-evaluating fake; the people are made
 * up.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { ASSISTANT_TOOLS, describePeopleFilter } from "./services/assistantTools";
import { normalizeViewConfig } from "../client/src/components/usip/people/savedSearchConfig";
import { FIT_FILTER_IDS, FIT_FILTERS, fitFilters, type FitFilter } from "@shared/fitRules";

const WS = 2, OTHER = 5, MODEL = 11;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const caller = () => appRouter.createCaller({
  user: { id: 1, openId: "u", email: "a@example.com", name: "A", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS), host: "app.example" } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const list = async (over: Record<string, unknown>) => {
  const r = await caller().prospects.list({ page: 1, perPage: 50, sortField: "name", sortDir: "asc", ...over } as never);
  return { ids: r.data.map((p: any) => p.id).sort((a: number, b: number) => a - b), total: r.total, tiles: r.savedCount + r.netNewCount };
};
const all = async (filter: Record<string, unknown>) => caller().prospects.matchingIds({ filter: filter as never });

const person = (id: number, rating: string | null, over: Record<string, unknown> = {}, result: Record<string, unknown> = {}) => {
  rows("prospects").push({
    id, workspaceId: WS, firstName: `First${id}`, lastName: "Example", title: "Clerk", company: "Pine County", companyDomain: "pine.example", email: `p${id}@example.com`,
    emailStatus: "valid", verificationStatus: null, linkedLeadId: null, linkedContactId: null, accountId: null, confidenceTier: "high", ...over,
  });
  if (rating) rows("score_results").push({ id, workspaceId: WS, scoreModelId: MODEL, objectType: "person", objectId: id, normalizedScore: 50, rating, isDisqualified: false, ...result });
};

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { [WS]: "rep" }, wsId: () => WS });
  rows("score_models").push({ id: MODEL, workspaceId: WS, objectType: "person", isPrimary: true, status: "active", name: "Fit" });
  person(1, "excellent"); person(2, "good"); person(3, "fair"); person(4, "not_a_fit"); person(5, null);
});

describe("the People list by fit", () => {
  it.each<[FitFilter[], number[]]>([
    [["excellent"], [1]], [["excellent", "good"], [1, 2]], [["not_a_fit"], [4]], [["none"], [5]], [["none", "fair"], [3, 5]],
  ])("%j shows who has it, and counts them", async (fits, want) => {
    expect(await list({ fits })).toEqual({ ids: want, total: want.length, tiles: want.length });
  });

  it("selecting all that match takes exactly those", async () => {
    expect(await all({ fits: ["excellent", "good"] })).toEqual({ ids: [1, 2], total: 2, capped: false });
    expect(await all({ fits: ["none"] })).toMatchObject({ ids: [5] });
  });

  it("goes with the other filters and with the sort", async () => {
    person(6, "excellent", { emailStatus: "invalid" });
    expect((await list({ fits: ["excellent"], emailStatus: "valid", sortByScore: "desc" })).ids).toEqual([1]);
  });

  it("a score by old rules, for a company, or of another workspace doesn't count", async () => {
    rows("score_models").push({ id: 12, workspaceId: WS, objectType: "person", isPrimary: false, status: "archived", name: "Old" });
    rows("score_models").push({ id: 13, workspaceId: OTHER, objectType: "person", isPrimary: true, status: "active", name: "Theirs" });
    person(6, "excellent", {}, { scoreModelId: 12 });
    person(7, "excellent", {}, { objectType: "company" });
    person(8, "excellent", {}, { scoreModelId: 13, workspaceId: OTHER });
    person(9, "excellent", { workspaceId: OTHER }, { scoreModelId: 13, workspaceId: OTHER });
    person(10, "excellent", {}, { scoreModelId: 13 });
    expect((await list({ fits: ["excellent"] })).ids).toEqual([1]);
    expect((await list({ fits: ["none"] })).ids).toEqual([5, 6, 7, 8, 10]);
  });

  it("nothing ticked is everybody", async () => {
    expect((await list({ fits: [] })).ids).toEqual([1, 2, 3, 4, 5]);
    expect((await list({})).ids).toEqual([1, 2, 3, 4, 5]);
  });

  it("refuses a rating there isn't", async () => {
    await expect(list({ fits: ["superb"] })).rejects.toThrow();
  });
});

describe("at least this good, as Elsie asks for it", () => {
  it.each([["excellent", [1]], ["good", [1, 2]], ["fair", [1, 2, 3]]] as const)("%s", async (scoreMinRating, want) => {
    expect(await list({ scoreMinRating })).toEqual({ ids: [...want], total: want.length, tiles: want.length });
  });

  it("without fit rules nobody is a good fit: it used to be everybody", async () => {
    rows("score_models").length = 0;
    expect((await list({ scoreMinRating: "excellent" })).total).toBe(0);
    expect((await list({ scoreMin: 50 })).total).toBe(0);
    expect((await list({ scoreMissing: false })).total).toBe(0);
    expect((await list({ fits: ["excellent", "good", "fair", "not_a_fit"] })).total).toBe(0);
    expect((await list({ fits: ["none"] })).total).toBe(5);
    // Only sorting by it leaves the list as it is.
    expect((await list({ sortByScore: "desc" })).total).toBe(5);
  });

  it("Elsie is told which of the two is the fit, and says so on the card", () => {
    const tool = ASSISTANT_TOOLS.find((t) => t.function.name === "preview_people_filter")!;
    const f = (tool.function.parameters as any).properties.filter.properties;
    expect(f.tiers.description).toMatch(/^Data confidence.*NOT how good a fit/);
    expect(f.scoreMinRating.description).toMatch(/How good a fit/);
    expect(describePeopleFilter({ tiers: ["high"], scoreMinRating: "good" })).toBe("high data confidence, fit score good or better");
    expect(describePeopleFilter({ scoreMinRating: "excellent" })).toBe("fit score excellent");
  });
});

describe("kept in an address and in a saved view", () => {
  it("only what is a rating, once, in one order", () => {
    expect(fitFilters(new Set(["none", "superb", "excellent"]))).toEqual(["excellent", "none"]);
    expect(fitFilters([])).toEqual([]);
    expect(FIT_FILTERS.map((f) => f.id)).toEqual(FIT_FILTER_IDS);
  });

  it("a saved view keeps it, and drops a word it doesn't know", () => {
    const view = { columns: ["name"], filters: { fits: ["good", "enormous", "good"] }, sort: { field: "fit", dir: "desc" } };
    expect(normalizeViewConfig(view).filters).toEqual({ fits: ["good"] });
    expect(normalizeViewConfig({ ...view, filters: { fits: "good" } }).filters).toEqual({});
  });

  it("the server stores it", async () => {
    const config = { columns: ["name"], filters: { fits: ["excellent", "none"] }, sort: { field: "fit", dir: "desc" } };
    await caller().savedSearches.save({ surface: "people", name: "Best fits", config } as never);
    expect(normalizeViewConfig(rows("saved_searches")[0].config).filters).toEqual({ fits: ["excellent", "none"] });
    await expect(caller().savedSearches.save({ surface: "people", name: "Bad", config: { ...config, filters: { fits: ["superb"] } } } as never)).rejects.toThrow();
  });
});

describe("the People page", () => {
  const src = readFileSync("client/src/pages/usip/People.tsx", "utf8").replace(/\r\n/g, "\n");
  const part = (from: string, to: string) => { const a = src.indexOf(from), b = src.indexOf(to, a); expect(a, from).toBeGreaterThan(-1); expect(b, to).toBeGreaterThan(a); return src.slice(a, b); };
  it("asks for it, counts it, and has a chip that takes it off", () => {
    expect(part("const listQuery = {", "sortByScore:")).toContain("fits: fits.length ? fits : undefined,");
    expect(part("const activeCount =", "seniorities.size;")).toContain("fits.length +");
    expect(part("const appliedFilters = useMemo", "const removeFilter =")).toContain("fits.forEach((r) => f.push({ id: `fit:${r}`");
    expect(part("const removeFilter =", "switch (id)")).toContain('if (id.startsWith("fit:"))');
  });
  it("Clear all, a saved view and going back to it all carry it", () => {
    expect(part("const clearAll = ()", "setPage(1)")).toContain("setFitWords(new Set())");
    expect(part("const currentViewConfig = ()", "const applyView =")).toContain("if (fits.length) filters.fits = fits;");
    expect(part("const applyView =", "const createSavedSearch")).toContain("setFitWords(new Set(f.fits ?? []));");
  });
  it("a filter that matches nobody doesn't look like an empty workspace", () => {
    const active = part("const serverFilterActive = !!(", ");");
    for (const f of ["fits.length", "tiers.size", "seniorities.size", "missingEmail", "hasPhone", "hasLinkedin", "emailStatus", "hasEmail", "verification", "companyId"]) expect(active, f).toContain(f);
  });
});
