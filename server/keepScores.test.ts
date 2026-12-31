/**
 * Fit scores keep themselves current (2026-12-31). They were worked out only
 * when somebody pressed Recalculate, so 8,262 of a workspace's 8,603 people
 * showed "Not scored" five months after its rules were made. The real pass
 * runs here against the SQL-evaluating fake; the people are made up.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, archived: new Set<number>(), bad: new Set<number>(), tried: [] as number[] };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db }));
vi.mock("./_core/workspaceArchive", () => ({ archivedWorkspaceIds: async () => h.archived }));

vi.mock("./services/scoring/recalculationService", async (a) => {
  const real = await a<typeof import("./services/scoring/recalculationService")>();
  return { ...real, recalcForObject: async (...x: Parameters<typeof real.recalcForObject>) => {
    h.tried.push(x[2]);
    if (h.bad.has(x[2])) throw new Error("unreadable");
    return real.recalcForObject(...x);
  } };
});

import { MySqlDialect } from "drizzle-orm/mysql-core";
import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { dueForScore, FIT_SCORE_BUDGET_MS, FIT_SCORES_PER_PASS, REFRESH_AFTER_MS, runFitScoresAllWorkspaces } from "./services/scoring/keepScores";
import { createCriteriaGroup, createCriterion, deleteCriteriaGroup, deleteCriterion, updateCriteriaGroup, updateCriterion } from "./services/scoring/modelService";
import { queueRecalculation } from "./services/scoring/recalculationService";
import type { TrpcContext } from "./_core/context";
import { appRouter } from "./routers";
import { SORT_FIELD_VALUES } from "../client/src/components/usip/people/savedSearchConfig";

const WS = 2, OTHER = 5, HOUR = 3_600_000;
const NOW = Date.now(), ago = (ms: number) => new Date(NOW - ms);
const rows = (t: string) => h.db.rowsOf(t) as any[];
const scores = (type = "person", ws = WS) => rows("score_results").filter((r) => r.objectType === type && r.workspaceId === ws);
const scoredIds = (type = "person", ws = WS) => scores(type, ws).map((r) => r.objectId);

/** Rules: a director is worth 20, a checked address 10. */
function rules(id: number, workspaceId = WS, objectType = "person", over: Record<string, unknown> = {}) {
  rows("score_models").push({ id, workspaceId, objectType, name: "Fit", isPrimary: true, status: "active", excellentMin: 80, goodMin: 60, fairMin: 30, notFitMax: 29, updatedAt: ago(48 * HOUR), ...over });
  rows("score_criteria_groups").push({ id, workspaceId, scoreModelId: id, name: "Who", maxPoints: 30, orderIndex: 0, updatedAt: ago(48 * HOUR) });
  const field = objectType === "person" ? "title" : "industry";
  rows("score_criteria").push({ id: id * 10, workspaceId, scoreModelId: id, groupId: id, fieldName: field, operator: "contains", valueJson: "Director", points: 20, criterionType: "stackable", isNegative: false, isDisqualifier: false, orderIndex: 0, updatedAt: ago(48 * HOUR) });
}
const person = (id: number, over: Record<string, unknown> = {}) => {
  const p = { id, workspaceId: WS, firstName: `First${id}`, lastName: "Example", title: "Director", email: `p${id}@example.com`, companyDomain: null, verificationStatus: null, updatedAt: ago(24 * HOUR), ...over };
  rows("prospects").push(p);
  return p;
};
const scored = (objectId: number, at: Date, over: Record<string, unknown> = {}) =>
  rows("score_results").push({ id: 9000 + objectId, workspaceId: WS, scoreModelId: 11, objectType: "person", objectId, normalizedScore: "0.00", rating: "not_a_fit", isDisqualified: false, calculatedAt: at, ...over });

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { [WS]: "rep" }, wsId: () => WS });
  h.archived = new Set(); h.bad = new Set(); h.tried = [];
});

describe("who gets a score", () => {
  it("everyone without one, and it is the score the rules give", async () => {
    rules(11);
    person(1); person(2, { title: "Clerk" });
    expect(await runFitScoresAllWorkspaces()).toEqual({ scored: 2, failed: 0 });
    expect(Object.fromEntries(scores().map((r) => [r.objectId, [Number(r.normalizedScore), r.rating, r.scoreModelId]]))).toEqual({ 1: [100, "excellent", 11], 2: [0, "not_a_fit", 11] });
    expect(rows("priority_score_results").map((r) => r.objectId).sort()).toEqual([1, 2]);
    // And then there is nothing left to do.
    expect(await runFitScoresAllWorkspaces()).toEqual({ scored: 0, failed: 0 });
  });

  it("the newest first, never more than one pass's share, and the rest next time", async () => {
    rules(11);
    for (let i = 1; i <= 130; i++) person(i);
    expect((await runFitScoresAllWorkspaces({ perRules: 70 })).scored).toBe(70);
    expect(Math.min(...scoredIds())).toBe(61);
    expect((await runFitScoresAllWorkspaces({ perRules: 70 })).scored).toBe(60);
    expect(new Set(scoredIds()).size).toBe(130);
  });

  it("again when the person changed, when the rules changed, or after a week; and nobody else", async () => {
    const long = ago(60 * 24 * HOUR);
    rules(11, WS, "person", { updatedAt: long });
    person(1, { updatedAt: ago(1 * HOUR) }); scored(1, ago(2 * HOUR));
    person(2, { updatedAt: long }); scored(2, ago(REFRESH_AFTER_MS - HOUR));
    person(3, { updatedAt: long }); scored(3, ago(REFRESH_AFTER_MS + HOUR));
    const due = () => dueForScore(h.db, rows("score_models")[0], 50, NOW);
    expect(await due()).toEqual([3, 1]);
    // Somebody never scored goes before them.
    person(4);
    expect(await due()).toEqual([4, 3, 1]);
    expect(await dueForScore(h.db, rows("score_models")[0], 2, NOW)).toEqual([4, 3]);
    rows("score_models")[0].updatedAt = ago(0.5 * HOUR);
    expect((await due()).sort()).toEqual([1, 2, 3, 4]);
  });

  describe("a person whose company changed", () => {
    const long = ago(60 * 24 * HOUR);
    const company = (id: number, updatedAt: Date, over: Record<string, unknown> = {}) => rows("accounts").push({ id, workspaceId: WS, name: `Company ${id}`, industry: "Education", domain: null, updatedAt, ...over });
    const due = () => dueForScore(h.db, rows("score_models")[0], 50, NOW);
    const at = (id: number, accountId: number | null) => { person(id, { updatedAt: long, accountId }); scored(id, ago(2 * HOUR)); };

    it("is scored again, and by the new facts", async () => {
      rules(11, WS, "person", { updatedAt: long });
      Object.assign(rows("score_criteria")[0], { fieldName: "industry", valueJson: "Education" });
      company(70, ago(HOUR)); company(71, long); company(72, ago(HOUR), { workspaceId: OTHER });
      at(1, 70); at(2, 71); at(3, null); at(4, 72);
      expect(await due()).toEqual([1]);
      expect(await runFitScoresAllWorkspaces()).toEqual({ scored: 1, failed: 0 });
      expect(Number(scores().find((r) => r.objectId === 1)!.normalizedScore)).toBe(100);
      expect(await due()).toEqual([]);
    });

    it("also when its own fit was worked out anew, where a rule asks for that", async () => {
      rules(11, WS, "person", { updatedAt: long });
      company(70, long); company(71, long); company(72, long);
      at(1, 70); at(2, 71); at(3, 72);
      scored(70, ago(HOUR), { scoreModelId: 12, objectType: "company" });
      scored(71, ago(3 * HOUR), { scoreModelId: 12, objectType: "company" });
      scored(72, ago(HOUR), { scoreModelId: 12, objectType: "company", workspaceId: OTHER });
      // Person 5 was scored just now, and is not company 5.
      company(5, long); at(4, 5); person(5, { updatedAt: long }); scored(5, ago(0.5 * HOUR));
      expect(await due()).toEqual([]);
      rows("score_criteria").push({ id: 111, workspaceId: WS, scoreModelId: 11, groupId: 11, fieldName: "company_fit_rating", operator: "in", valueJson: ["good"], points: 5 });
      expect(await due()).toEqual([1]);
    });

    it("a company's own score doesn't look for a company of its own", async () => {
      // There is no person in that query: the real database would refuse it, and no company would be scored again.
      const wheres: unknown[] = [];
      const step: any = new Proxy({}, { get: (_t, k) => k === "then" ? (done: (r: unknown[]) => void) => done([]) : (x: unknown) => { if (k === "where") wheres.push(x); return step; } });
      await dueForScore({ select: () => step } as never, { id: 12, workspaceId: WS, objectType: "company", updatedAt: long } as never, 50, NOW);
      const sql = wheres.map((w) => new MySqlDialect().sqlToQuery(w as never).sql).join(" ");
      expect(sql).toContain("`accounts`.`updatedAt`");
      expect(sql).not.toContain("`prospects`");
    });
  });

  it("a score by other rules, or a company's under the same number, doesn't count", async () => {
    rules(11);
    person(1); person(2); person(3);
    scored(1, ago(HOUR), { scoreModelId: 12 }); scored(2, ago(HOUR), { objectType: "company" }); scored(3, ago(HOUR));
    expect(await dueForScore(h.db, rows("score_models")[0], 50, NOW)).toEqual([2, 1]);
  });

  it("only by the rules in use, each workspace by its own, and not in an archived one", async () => {
    rules(11); rules(12, OTHER); rules(13, WS, "person", { isPrimary: false }); rules(14, WS, "person", { status: "archived" }); rules(15, 7);
    person(1); person(2, { workspaceId: OTHER }); person(3, { workspaceId: 7 }); person(4, { workspaceId: 8 });
    h.archived = new Set([7]);
    expect((await runFitScoresAllWorkspaces()).scored).toBe(2);
    expect(rows("score_results").map((r) => [r.workspaceId, r.objectId, r.scoreModelId]).sort()).toEqual([[WS, 1, 11], [OTHER, 2, 12]]);
  });

  it("rules without a criterion call nobody a bad fit", async () => {
    rules(11);
    rows("score_criteria").length = 0;
    person(1);
    expect(await runFitScoresAllWorkspaces()).toEqual({ scored: 0, failed: 0 });
    expect(scores()).toEqual([]);
  });

  it("companies come first: a person's priority can read their company's score", async () => {
    rules(11); rules(21, WS, "company");
    rows("accounts").push({ id: 31, workspaceId: WS, name: "Pine County", industry: "Director", domain: "pine.example", updatedAt: ago(HOUR) });
    person(1, { companyDomain: "pine.example" });
    expect((await runFitScoresAllWorkspaces()).scored).toBe(2);
    expect(scoredIds("company")).toEqual([31]);
    expect(Number(rows("priority_score_results").find((r) => r.objectType === "person").companyFitScore)).toBe(100);
  });
});

describe("a pass that goes wrong", () => {
  it("somebody who can't be scored holds nobody up, and isn't tried twice in a pass", async () => {
    rules(11);
    for (let i = 1; i <= 60; i++) person(i);
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    // The newest 55 can't be read, more than one slice of them.
    for (let i = 6; i <= 60; i++) h.bad.add(i);
    const got = await runFitScoresAllWorkspaces();
    said.mockRestore();
    expect(got).toEqual({ scored: 5, failed: 55 });
    expect(new Set(h.tried).size).toBe(h.tried.length);
    expect(scoredIds().sort()).toEqual([1, 2, 3, 4, 5]);
  });

  it("stops when its time is up, and one large workspace doesn't take it all", async () => {
    rules(11); rules(12, OTHER);
    for (let i = 1; i <= 200; i++) person(i);
    for (let i = 201; i <= 210; i++) person(i, { workspaceId: OTHER });
    expect((await runFitScoresAllWorkspaces({ budgetMs: -1 })).scored).toBe(0);
    // Its time is up once 80 are scored.
    const clock = vi.spyOn(Date, "now").mockImplementation(() => NOW + (rows("score_results").length >= 80 ? 1e9 : 0));
    await runFitScoresAllWorkspaces();
    clock.mockRestore();
    expect(scoredIds("person", OTHER)).toHaveLength(10);
    expect(scoredIds("person", WS)).toHaveLength(70);
  });

  it("is bounded, runs on the clock, and is guarded against itself", () => {
    const index = readFileSync("server/_core/index.ts", "utf8");
    expect(index).toContain('guardOverlap("FitScores"');
    expect(index).toContain("setInterval(runFitScores, 10 * 60 * 1000)");
    expect(FIT_SCORE_BUDGET_MS).toBeLessThan(5 * 60_000);
    expect(FIT_SCORES_PER_PASS).toBeLessThanOrEqual(1000);
    // Arithmetic only: no model call, nothing sent, nobody put in anything.
    const src = readFileSync("server/services/scoring/keepScores.ts", "utf8");
    expect(src).not.toMatch(/invokeLLM|sendEmail|enroll|\.insert\(|\.update\(|db\.delete\(/);
  });
});

describe("changed rules make every score due", () => {
  const stamp = () => rows("score_models")[0].updatedAt.getTime();
  it("a criterion or a group added, changed or taken out", async () => {
    rules(11);
    const was = stamp();
    const moved = async (what: () => Promise<unknown>) => { rows("score_models")[0].updatedAt = new Date(was); await what(); return stamp() > was; };
    const c = { groupId: 11, fieldName: "title", operator: "exists", valueJson: null, points: 5, criterionType: "stackable" as const };
    let made = 0;
    expect(await moved(async () => { made = await createCriterion(WS, 11, c); })).toBe(true);
    expect(await moved(() => updateCriterion(WS, 110, { points: 10 }))).toBe(true);
    expect(await moved(() => deleteCriterion(WS, made))).toBe(true);
    expect(await moved(() => updateCriteriaGroup(WS, 11, { name: "Role" }))).toBe(true);
    // Another workspace's number changes nothing here.
    expect(await moved(() => updateCriterion(OTHER, 110, { points: 1 }))).toBe(false);
    expect(await moved(() => deleteCriterion(OTHER, 110))).toBe(false);
    expect(await moved(() => deleteCriteriaGroup(WS, 11))).toBe(true);
    // An empty group gives no points: nothing to work out again.
    expect(await moved(() => createCriteriaGroup({ workspaceId: WS, scoreModelId: 11, name: "New", maxPoints: 5 }))).toBe(false);
  });
});

describe("recalculating everyone", () => {
  it("is everyone, not the first 5,000", () => {
    const src = readFileSync("server/services/scoring/recalculationService.ts", "utf8");
    const ids = src.slice(src.indexOf("async function objectIdsFor("), src.indexOf("async function bumpJob("));
    expect(ids).toContain("from(prospects)");
    expect(ids).not.toContain(".limit(");
    expect(typeof queueRecalculation).toBe("function");
  });
});

describe("People sorted by fit score", () => {
  const list = (over: Record<string, unknown>) => appRouter.createCaller({
    user: { id: 1, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
    req: { protocol: "https", headers: { "x-workspace-id": String(WS) } },
    res: { clearCookie: () => {} },
  } as unknown as TrpcContext).prospects.list({ page: 1, perPage: 50, ...over } as any);
  const sorted = async (dir: "asc" | "desc") => (await list({ sortField: "fit", sortDir: dir, sortByScore: dir })).data.map((p: any) => p.id);

  it("best first or worst first, and whoever has no score last both ways", async () => {
    rules(11);
    for (const [id, n] of [[1, "40.00"], [2, null], [3, "90.00"], [4, "9.50"]] as const) { person(id); if (n) scored(id, ago(HOUR), { normalizedScore: Number(n) }); }
    expect(await sorted("desc")).toEqual([3, 1, 4, 2]);
    expect(await sorted("asc")).toEqual([4, 1, 3, 2]);
  });

  it("the page asks for it, keeps it out of the bulk actions' filter, and a saved view can hold it", () => {
    const page = readFileSync("client/src/pages/usip/People.tsx", "utf8");
    expect(page).toContain('sortByScore: sortField === "fit" ? sortDir : undefined,');
    expect(page).toContain("sortByScore: _sortByScore, ...matchFilter }");
    expect(SORT_FIELD_VALUES).toContain("fit");
    // The server's list of a saved view's sorts is the page's.
    const saved = readFileSync("server/routers/savedSearches.ts", "utf8");
    expect(saved).toContain(SORT_FIELD_VALUES.map((v) => `"${v}"`).join(", "));
  });
});
