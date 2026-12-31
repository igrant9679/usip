/**
 * The Fit rules page (2026-12-31): the rules behind the Fit score had no page,
 * so a workspace was scored by a starter set nobody could see. The real
 * router, scoring and transaction run here against the SQL-evaluating fake;
 * the people and companies are made up.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, role: "admin", ws: 2, tried: [] as number[], waits: [] as number[], during: null as null | ((id: number) => Promise<void>) };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db }));
vi.mock("./_core/workspaceArchive", async (a) => ({ ...(await a<typeof import("./_core/workspaceArchive")>()), archivedWorkspaceIds: async () => new Set() }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
// The wait for the next second is a real one, cut short.
vi.mock("node:timers/promises", async (a) => { const real = await a<typeof import("node:timers/promises")>(); return { ...real, setTimeout: (ms: number) => { h.waits.push(ms); return real.setTimeout(4); } }; });
vi.mock("./services/scoring/recalculationService", async (a) => {
  const real = await a<typeof import("./services/scoring/recalculationService")>();
  return { ...real, recalcForObject: async (...x: Parameters<typeof real.recalcForObject>) => {
    h.tried.push(x[2]);
    await h.during?.(x[2]);
    return real.recalcForObject(...x);
  } };
});

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { canEdit, emptyRule, FIT_FIELDS, FIT_OPS, FIT_STARTER, fitField, fitRulesProblem, isBlank, keptAfterSave, ruleWords, splitWords, wordsFound, wordsInPattern, worthOptions, type FitRule, type FitRules } from "../shared/fitRules";
import { sampleContexts, toFitRules, toRows } from "./services/scoring/fitRules";
import { installDefaultModels } from "./services/scoring/defaults";
import { loadModelBundle } from "./services/scoring/modelService";
import { computeScore } from "./services/scoring/calculationService";
import { loadScoringContext } from "./services/scoring/fieldResolver";
import { catchUpScores, runFitScoresAllWorkspaces } from "./services/scoring/keepScores";
import { OPERATORS } from "./services/scoring/types";
import type { TrpcContext } from "./_core/context";
import { appRouter } from "./routers";

const WS = 2, OTHER = 5;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const caller = () => appRouter.createCaller({ user: { id: 9, role: "user", email: "a@example.com" }, req: { headers: { "x-workspace-id": String(h.ws) } }, res: {} } as unknown as TrpcContext);
const rule = (over: Partial<FitRule> = {}): FitRule => ({ field: "title", op: "mentions", value: ["superintendent"], points: 20, kind: "adds", note: null, ...over });
const set = (rules: FitRule[], over: Partial<FitRules> = {}): FitRules => ({ sections: [{ name: "What they do", best: false, rules }], excellent: 80, good: 50, fair: 20, ...over });
const person = (id: number, over: Record<string, unknown> = {}) => rows("prospects").push({ id, workspaceId: WS, firstName: `First${id}`, lastName: "Example", title: "Clerk", company: "Example Schools", email: `p${id}@example.com`, companyDomain: null, verificationStatus: null, emailStatus: "unverified", updatedAt: new Date(Date.now() - 86_400_000), ...over });
const company = (id: number, over: Record<string, unknown> = {}) => rows("accounts").push({ id, workspaceId: WS, name: `Company ${id}`, domain: `c${id}.example`, industry: "Education", updatedAt: new Date(Date.now() - 86_400_000), ...over });
const settle = () => vi.waitFor(async () => { expect((await caller().scoring.fitProgress({ object: "person" })).waiting).toBe(0); });
const scoreOf = (id: number, type = "person") => { const r = rows("score_results").find((x) => x.objectId === id && x.objectType === type); return r && [Number(r.normalizedScore), r.rating]; };

beforeEach(() => {
  h.role = "admin"; h.ws = WS; h.tried = []; h.waits = []; h.during = null;
  h.db = makeSqlFakeDb({ roles: { get [WS]() { return h.role; }, [OTHER]: "admin" } as any, wsId: () => h.ws });
});

// A save scores everybody in the background: it must not run on into the next test.
afterEach(async () => { h.during = null; for (const ws of [WS, OTHER]) await catchUpScores(ws); });

describe("words", () => {
  it("are found whole, whatever the case or the marks between them", () => {
    expect(wordsFound("Director of Digital Learning", ["IT", "director"])).toEqual(["director"]);
    expect(wordsFound("IT Manager", ["it"])).toEqual(["it"]);
    expect(wordsFound("Vice-President, R&D", ["vice president", "r&d", "president of"])).toEqual(["vice president", "r&d"]);
    expect(wordsFound("Schools Coordinator", ["school"])).toEqual([]);
    expect(wordsFound("Schools Coordinator", ["school*"])).toEqual(["school*"]);
    expect(wordsFound("Preschool aide", ["school*"])).toEqual([]);
    expect(wordsFound(["WordPress", "Salesforce"], ["wordpress"])).toEqual(["wordpress"]);
  });
  it("nothing is found by nothing", () => {
    for (const w of [[], [""], ["  "], ["*"], ["&"], null, undefined]) expect(wordsFound("Director *", w), JSON.stringify(w)).toEqual([]);
    expect(wordsFound(null, ["null"])).toEqual([]);
  });
  it("typed with commas become a list, each once", () => {
    expect(splitWords(" Principal,  vice   president ; principal,, dean\n")).toEqual(["Principal", "vice president", "dean"]);
  });
  it("in a pattern are read only when it is a list of whole words", () => {
    expect(wordsInPattern("\\b(vp|svp|vice\\s?president)\\b")).toEqual(["vp", "svp", "vice president"]);
    expect(wordsInPattern("\\bdirector\\b")).toEqual(["director"]);
    for (const p of ["director", "\\b(a|b)", "\\ba|b\\b", "\\b(dir.ctor)\\b", "\\b(a|(b))\\b", "\\b(dir[eo]ctor)\\b", "\\b(a|)\\b", "^\\bdirector\\b$", 5, null]) expect(wordsInPattern(p), String(p)).toBeNull();
  });
});

describe("the page and the tables hold the same rules", () => {
  const TITLES = ["CTO", "Vice President of Operations", "SVP, Digital", "IT Director", "Digital Marketing Lead", "Security Engineer", "President and CEO", "Office Manager", "Submit Clerk", "", null];
  it("the starter rules read as words, and score every title as they did", async () => {
    await installDefaultModels(WS, 9);
    const model = rows("score_models").find((m) => m.objectType === "person");
    const bundle = (await loadModelBundle(WS, model.id))!;
    const rules = toFitRules(bundle);
    expect(rules.sections.map((s) => [s.name, s.best, s.rules.length])).toEqual([["Seniority (from title)", true, 5], ["Role / function fit", false, 4], ["Industry fit", false, 4], ["Data / contactability", false, 6]]);
    expect(rules.sections[0].rules[1]).toEqual({ field: "title", op: "mentions", value: ["vp", "svp", "evp", "vice president"], points: 18, kind: "adds", note: "VP-level" });
    expect(rules.sections[3].rules.map((r) => r.kind)).toEqual(["adds", "adds", "adds", "adds", "against", "never"]);
    expect(rules.sections.flatMap((s) => s.rules).every((r) => canEdit("person", r))).toBe(true);
    const back = toRows(rules);
    const groups = back.map((b, i) => ({ ...b.group, id: i + 1 })) as any[], criteria = back.flatMap((b, i) => b.criteria.map((c, j) => ({ ...c, id: i * 100 + j, groupId: i + 1, categoryKey: null }))) as any[];
    TITLES.forEach((title, i) => {
      const ctx = { objectType: "person", objectId: 1, workspaceId: WS, nowMs: Date.now(), isUnsubscribed: false, isHardBounced: i % 3 === 0, isSuppressed: i === 7, companyFitRating: null, object: { title, industry: i % 2 ? "Software" : "Education", linkedinUrl: "x", emailStatus: "valid" } } as any;
      const a = computeScore(bundle.model, bundle.groups, bundle.criteria, ctx), b = computeScore(bundle.model, groups, criteria, ctx);
      expect([b.normalizedScore, b.rating, b.maxPossibleScore, b.isDisqualified], String(title)).toEqual([a.normalizedScore, a.rating, a.maxPossibleScore, a.isDisqualified]);
    });
  });
  it("a section never mixes the best that counts with what adds up", () => {
    const g = (id: number, name: string) => ({ id, name }) as any;
    const c = (id: number, groupId: number, criterionType: string, over: Record<string, unknown> = {}) => ({ id, groupId, fieldName: "title", operator: "contains", valueJson: `w${id}`, points: 5, criterionType, isNegative: false, isDisqualifier: false, categoryKey: null, explanationTemplate: null, ...over }) as any;
    const model = { excellentMin: 80, goodMin: 60, fairMin: 35 } as any;
    const shape = (criteria: any[], groups = [g(1, "A"), g(2, "B")]) => toFitRules({ model, groups, criteria }).sections.map((s) => [s.name, s.best, s.rules.map((r) => r.value)]);
    expect(shape([c(1, 1, "mutually_exclusive"), c(2, 1, "stackable")])).toEqual([["A", true, ["w1"]], ["A", false, ["w2"]]]);
    // A penalty first doesn't split a section off.
    expect(shape([c(1, 1, "negative", { points: -5 }), c(2, 1, "mutually_exclusive"), c(3, 1, "disqualifier")])).toEqual([["A", true, ["w1", "w2", "w3"]]]);
    // One category across two groups is one section, as it is scored.
    expect(shape([c(1, 1, "mutually_exclusive", { categoryKey: "k" }), c(2, 2, "mutually_exclusive", { categoryKey: "k" })])).toEqual([["A", true, ["w1", "w2"]]]);
    // A group that is gone doesn't take its rules along.
    expect(shape([c(1, 7, "stackable")])).toEqual([["Other", false, ["w1"]]]);
  });
  it("every comparison the page offers is one the scoring knows", () => {
    for (const ops of Object.values(FIT_OPS)) for (const o of ops) expect(OPERATORS, o.id).toContain(o.id);
  });
  it("a new rule for any field can be edited, and is blank until it says something", () => {
    for (const object of ["person", "company"] as const) for (const f of FIT_FIELDS[object]) {
      const r = emptyRule(f);
      expect(canEdit(object, r), f.id).toBe(true);
      expect(isBlank(r), f.id).toBe(f.type !== "yesno");
    }
  });
});

describe("what a rule says", () => {
  it("in words", () => {
    expect(ruleWords("person", rule({ value: ["principal", "dean"] }))).toBe("Job title mentions principal, dean");
    expect(ruleWords("person", rule({ field: "has_phone", op: "equals", value: true }))).toBe("Has a phone number: yes");
    expect(ruleWords("person", rule({ field: "company_fit_rating", op: "in", value: ["excellent", "good"] }))).toBe("Their company's fit is Excellent or Good");
    expect(ruleWords("company", rule({ field: "employee_count", op: "greater_than_or_equal", value: 50 }))).toBe("Employees at least 50");
    expect(ruleWords("company", rule({ field: "website_keywords", op: "exists", value: true }))).toBe("Website keywords is filled in");
    expect(ruleWords("person", rule({ op: "regex_match", value: "dir.*" }))).toBe("Job title matches the pattern dir.*");
  });
  it("a rule the page has no controls for is kept, and other points stay a choice", () => {
    for (const r of [rule({ op: "regex_match", value: "dir.*" }), rule({ field: "website_keywords" }), rule({ value: "one" }), rule({ field: "has_phone", op: "equals", value: "true" })]) expect(canEdit("person", r), JSON.stringify(r)).toBe(false);
    expect(worthOptions(rule({ points: 12 }))[0]).toEqual({ id: "adds:12", label: "Worth +12", kind: "adds", points: 12 });
    expect(worthOptions(rule({ points: 20 }))).toHaveLength(7);
  });
  it("says what stands in the way of saving", () => {
    const say = (r: FitRules, o: "person" | "company" = "person") => fitRulesProblem(o, r);
    expect(say(set([rule()]))).toBeNull();
    expect(say(set([]))).toBe("Add at least one rule.");
    expect(say(set([rule({ kind: "against", points: -10 })]))).toContain("everybody scores 0");
    expect(say(set([rule({ value: [" "] })]))).toBe("“Job title” in “What they do” has no words to look for.");
    expect(say(set([rule({ op: "contains", value: "" })]))).toContain("no words");
    expect(say(set([rule({ field: "company_fit_rating", op: "in", value: [] })]))).toContain("at least one rating");
    expect(say(set([rule({ field: "employee_count", op: "greater_than_or_equal", value: "" })]), "company")).toContain("needs a number");
    expect(say(set([rule({ value: ["x".repeat(81)] })]))).toContain("longer than 80");
    expect(say(set([rule()], { sections: [{ name: " ", best: false, rules: [rule()] }] }))).toBe("Give every section a name.");
    for (const lines of [{ excellent: 50 }, { good: 20 }, { fair: 0 }, { excellent: 101 }, { good: NaN }]) expect(say(set([rule()], lines)), JSON.stringify(lines)).toContain("three lines");
  });
  it("the suggestion to start from only waits for the workspace's own words", () => {
    for (const object of ["person", "company"] as const) {
      expect(fitRulesProblem(object, FIT_STARTER[object])).toContain("no words to look for");
      const filled = { ...FIT_STARTER[object], sections: FIT_STARTER[object].sections.map((s) => ({ ...s, rules: s.rules.map((r) => (isBlank(r) ? { ...r, value: ["school"] } : r)) })) };
      expect(fitRulesProblem(object, filled)).toBeNull();
      expect(filled.sections.flatMap((s) => s.rules).every((r) => canEdit(object, r) && fitField(object, r.field))).toBe(true);
    }
  });
});

describe("trying rules", () => {
  it("counts the workspace's own people, says who comes first, and writes nothing", async () => {
    person(1, { title: "Superintendent" }); person(2, { title: "Assistant Superintendent", phone: "1" }); person(3); person(4, { title: "Superintendent", verificationStatus: "rejected" });
    person(50, { workspaceId: OTHER, title: "Superintendent" });
    const before = JSON.stringify([...h.db.tables.entries()].map(([k, v]: any) => [k, v.length]));
    h.role = "rep";
    const t = await caller().scoring.tryFitRules({ object: "person", rules: set([rule(), rule({ field: "has_phone", op: "equals", value: true, points: 10 }), rule({ value: [] }), rule({ field: "is_suppressed", op: "equals", value: true, points: 0, kind: "never" })]) });
    expect([t.total, t.looked, t.now, t.ruledOut]).toEqual([4, 4, null, 1]);
    // 20 of 30 is "good"; the rule without words counts for nobody and raises nothing.
    expect(t.then).toEqual({ excellent: 1, good: 1, fair: 0, not_a_fit: 2 });
    expect(t.matches).toEqual([[3, 1, 0, 1]]);
    expect(t.examples).toEqual([
      { id: 2, score: 100, rating: "excellent", name: "First2 Example", about: "Assistant Superintendent · Example Schools" },
      { id: 1, score: 67, rating: "good", name: "First1 Example", about: "Superintendent · Example Schools" },
    ]);
    expect(JSON.stringify([...h.db.tables.entries()].map(([k, v]: any) => [k, v.length]).filter(([k]: any) => JSON.parse(before).some((b: any) => b[0] === k)))).toBe(before);
    expect(rows("score_models")).toHaveLength(0);
  });
  it("shows today's rules beside them", async () => {
    person(1, { title: "Superintendent" }); person(2, { title: "Principal" });
    await caller().scoring.saveFitRules({ object: "person", name: "Ours", rules: set([rule()]), version: null });
    const t = await caller().scoring.tryFitRules({ object: "person", rules: set([rule({ value: ["principal", "superintendent"] })]) });
    expect(t.now).toMatchObject({ excellent: 1, not_a_fit: 1 });
    expect(t.then).toMatchObject({ excellent: 2, not_a_fit: 0 });
  });
  it("sees each person as the real scoring does", async () => {
    company(1, { domain: "Example.org" });
    rows("score_models").push({ id: 70, workspaceId: WS, objectType: "company", isPrimary: true, status: "active", updatedAt: new Date(0) });
    rows("score_results").push({ id: 1, workspaceId: WS, scoreModelId: 70, objectType: "company", objectId: 1, rating: "good", normalizedScore: "60.00", calculatedAt: new Date() });
    person(1, { companyDomain: "Example.org" }); person(2, { email: null }); person(3, { verificationStatus: "rejected" });
    ["unsubscribe", "bounce", "spam_complaint", "manual"].forEach((reason, i) => { person(10 + i); rows("email_suppressions").push({ id: i + 1, workspaceId: WS, email: `p${10 + i}@example.com`, reason }); });
    rows("email_suppressions").push({ id: 99, workspaceId: OTHER, email: "p1@example.com", reason: "unsubscribe" });
    const { contexts } = await sampleContexts(h.db, WS, "person");
    expect(contexts).toHaveLength(7);
    for (const c of contexts) {
      const real = (await loadScoringContext(WS, "person", c.objectId))!;
      expect({ ...c, nowMs: 0 }, String(c.objectId)).toEqual({ ...real, nowMs: 0 });
    }
    expect(contexts.find((c) => c.objectId === 1)!.companyFitRating).toBe("good");
  });
  it("a large workspace is tried on some of it, old and new", async () => {
    for (let i = 1; i <= 100; i++) person(i);
    const { total, contexts } = await sampleContexts(h.db, WS, "person", 10);
    expect([total, contexts.map((c) => c.objectId).sort((a, b) => a - b)]).toEqual([100, [1, 11, 21, 31, 41, 51, 61, 71, 81, 91]]);
  });
});

describe("saving", () => {
  it("is an admin's; anybody may read", async () => {
    for (const role of ["rep", "manager"]) {
      h.role = role;
      await expect(caller().scoring.saveFitRules({ object: "person", name: "Ours", rules: set([rule()]), version: null }), role).rejects.toThrow(/permission/);
      expect((await caller().scoring.fitRules({ object: "person" })).active).toBeNull();
    }
    expect(rows("score_models")).toHaveLength(0);
  });
  it("the first set becomes the workspace's, and everybody gets a score by it", async () => {
    person(1, { title: "Superintendent" }); person(2); person(50, { workspaceId: OTHER });
    const { modelId } = await caller().scoring.saveFitRules({ object: "person", name: "Ours", rules: set([rule()]), version: null });
    await settle();
    expect(rows("score_models").map((m) => [m.id, m.workspaceId, m.name, m.isPrimary, m.status, m.excellentMin, m.goodMin, m.fairMin, m.notFitMax])).toEqual([[modelId, WS, "Ours", true, "active", 80, 50, 20, 19]]);
    expect([scoreOf(1), scoreOf(2), scoreOf(50)]).toEqual([[100, "excellent"], [0, "not_a_fit"], undefined]);
    const line = rows("score_result_breakdowns").map((b) => b.explanation).sort();
    expect(line).toEqual(["+20 Title doesn't mention superintendent", "+20 Title mentions superintendent"]);
    const { active, earlier } = await caller().scoring.fitRules({ object: "person" });
    expect(active).toMatchObject({ name: "Ours", rules: set([rule()]) });
    expect(earlier).toEqual([]);
  });
  it("the reason names the words that were found, not the whole list, and a rule out is stored as one", async () => {
    person(1, { title: "Assistant Superintendent" }); person(2);
    const words = ["principal", "superintendent", "dean", "provost", "registrar", "bursar"];
    await caller().scoring.saveFitRules({ object: "person", name: "Ours", rules: set([rule({ value: words }), rule({ value: ["intern"], points: 0, kind: "never" })]), version: null });
    await settle();
    const lines = rows("score_result_breakdowns").map((b) => b.explanation);
    expect(lines).toContain("+20 Title mentions superintendent");
    expect(lines).toContain("+20 Title doesn't mention principal, superintendent, dean, provost or 2 more");
    expect(rows("score_criteria").map((c) => [c.criterionType, !!c.isDisqualifier])).toEqual([["stackable", false], ["disqualifier", true]]);
  });
  it("a change keeps everyone's score until the new one, and the old rules to put back", async () => {
    person(1, { title: "Superintendent" }); person(2, { title: "Principal" });
    const first = set([rule()]);
    const { modelId } = await caller().scoring.saveFitRules({ object: "person", name: "Ours", rules: first, version: null });
    await settle();
    const v1 = (await caller().scoring.fitRules({ object: "person" })).active!.version;
    rows("score_results").forEach((r) => { r.calculatedAt = new Date(Date.now() - 5000); });
    const second = set([rule({ value: ["principal"], note: "Runs a school" }), rule({ field: "title", op: "contains", value: "Assistant", points: -10, kind: "against" })], { excellent: 90 });
    expect((await caller().scoring.saveFitRules({ object: "person", name: "Schools", rules: second, version: v1 })).modelId).toBe(modelId);
    expect(rows("score_results").every((r) => r.scoreModelId === modelId)).toBe(true);
    await settle();
    expect([scoreOf(1), scoreOf(2)]).toEqual([[0, "not_a_fit"], [100, "excellent"]]);
    const now = await caller().scoring.fitRules({ object: "person" });
    expect(now.active).toMatchObject({ name: "Schools", rules: second });
    expect(now.earlier.map((e) => [e.name, e.rules, e.until instanceof Date])).toEqual([["Ours", first, true]]);
    expect(rows("score_criteria").filter((c) => c.scoreModelId === modelId)).toHaveLength(2);
    // And back again.
    await caller().scoring.saveFitRules({ object: "person", name: now.earlier[0].name, rules: now.earlier[0].rules, version: now.active!.version });
    await settle();
    expect(scoreOf(1)).toEqual([100, "excellent"]);
    expect((await caller().scoring.fitRules({ object: "person" })).active!.version).toBe(v1);
  });
  it("two people editing at once: the second is told, and nothing of theirs is lost", async () => {
    await caller().scoring.saveFitRules({ object: "person", name: "Ours", rules: set([rule()]), version: null });
    await expect(caller().scoring.saveFitRules({ object: "person", name: "Mine", rules: set([rule({ value: ["dean"] })]), version: null })).rejects.toThrow(/Somebody else changed/);
    const { active, earlier } = await caller().scoring.fitRules({ object: "person" });
    expect([active!.name, active!.rules.sections[0].rules[0].value, earlier.length, h.db.txLog.rolledBack]).toEqual(["Ours", ["superintendent"], 0, 1]);
  });
  it("rules that say nothing, or compare in a way there isn't, are refused", async () => {
    await expect(caller().scoring.saveFitRules({ object: "person", name: "Ours", rules: set([rule({ value: [] })]), version: null })).rejects.toThrow(/no words to look for/);
    await expect(caller().scoring.saveFitRules({ object: "person", name: "Ours", rules: set([rule({ op: "sounds_like" })]), version: null })).rejects.toThrow();
    await expect(caller().scoring.saveFitRules({ object: "person", name: "Ours", rules: set([rule(), rule({ value: ["dean"], kind: "against", points: 10 })]), version: null })).rejects.toThrow();
    await expect(caller().scoring.saveFitRules({ object: "person", name: "Ours", rules: set([rule(), rule({ value: ["dean"], points: -10 })]), version: null })).rejects.toThrow();
    expect(rows("score_models")).toHaveLength(0);
  });
  it("leaves another workspace's rules alone", async () => {
    h.ws = OTHER;
    await caller().scoring.saveFitRules({ object: "person", name: "Theirs", rules: set([rule({ value: ["dean"] })]), version: null });
    h.ws = WS;
    expect((await caller().scoring.fitRules({ object: "person" })).active).toBeNull();
    await caller().scoring.saveFitRules({ object: "person", name: "Ours", rules: set([rule()]), version: null });
    h.ws = OTHER;
    expect((await caller().scoring.fitRules({ object: "person" })).active).toMatchObject({ name: "Theirs", rules: set([rule({ value: ["dean"] })]) });
  });
  it("new company rules score the people again too: their score reads their company's", async () => {
    company(1, { domain: "example.org" }); person(1, { companyDomain: "example.org" });
    await caller().scoring.saveFitRules({ object: "person", name: "People", rules: set([rule({ field: "company_fit_rating", op: "in", value: ["excellent"] })]), version: null });
    await settle();
    expect(scoreOf(1)).toEqual([0, "not_a_fit"]);
    rows("score_results").forEach((r) => { r.calculatedAt = new Date(Date.now() - 5000); });
    rows("score_models").forEach((m) => { m.updatedAt = new Date(Date.now() - 6000); });
    await caller().scoring.saveFitRules({ object: "company", name: "Companies", rules: set([rule({ field: "industry", value: ["education"] })]), version: null });
    await settle();
    await vi.waitFor(() => expect(scoreOf(1)).toEqual([100, "excellent"]));
    expect(scoreOf(1, "company")).toEqual([100, "excellent"]);
  });
});

describe("catching up after a save", () => {
  const model = (id: number, over: Record<string, unknown> = {}) => {
    rows("score_models").push({ id, workspaceId: WS, objectType: "person", name: "Ours", isPrimary: true, status: "active", excellentMin: 80, goodMin: 50, fairMin: 20, notFitMax: 19, updatedAt: new Date(Date.now() - 3000), ...over });
    rows("score_criteria_groups").push({ id, workspaceId: WS, scoreModelId: id, name: "Who", maxPoints: 20, orderIndex: 0 });
    rows("score_criteria").push({ id, workspaceId: WS, scoreModelId: id, groupId: id, fieldName: "title", operator: "mentions", valueJson: ["clerk"], points: 20, criterionType: "stackable", isNegative: false, isDisqualifier: false, orderIndex: 0 });
  };
  it("one run at a time, and a change in the middle scores everybody by the last rules", async () => {
    // Four at a time, the newest first: 6, 5, 4 and 3 are done when 2 has its turn.
    model(70); for (let i = 1; i <= 6; i++) person(i);
    let again: Promise<number> | null = null;
    h.during = async (id) => {
      if (id !== 2 || again) return;
      rows("score_criteria")[0].valueJson = ["dean"];
      rows("score_models")[0].updatedAt = new Date();
      again = catchUpScores(WS);
      // The ten-minute pass leaves a workspace alone that is being caught up.
      expect(await runFitScoresAllWorkspaces()).toEqual({ scored: 0, failed: 0 });
    };
    const all = await catchUpScores(WS);
    expect(all).toBeGreaterThan(6);
    expect(h.waits.some((ms) => ms > 1000 && ms <= 1500)).toBe(true);
    expect(await again!).toBe(all);
    expect([1, 2, 3, 4, 5, 6].map((id) => scoreOf(id))).toEqual(Array(6).fill([0, "not_a_fit"]));
  });
  it("a score worked out while the rules changed is older than the change, and is done again", async () => {
    model(70); person(1);
    let armed = false;
    h.during = async () => { armed = true; };
    // Saved after its rules were read and before its score was written.
    Object.defineProperty(rows("prospects")[0], "title", { enumerable: true, configurable: true, get() {
      if (armed) {
        armed = false; h.during = null;
        rows("score_criteria")[0].valueJson = ["dean"];
        const saved = new Date(); rows("score_models")[0].updatedAt = saved;
        while (Date.now() < saved.getTime() + 5);
      }
      return "Clerk";
    } });
    expect(await runFitScoresAllWorkspaces()).toEqual({ scored: 1, failed: 0 });
    expect(scoreOf(1)).toEqual([100, "excellent"]);
    expect(await runFitScoresAllWorkspaces()).toEqual({ scored: 1, failed: 0 });
    expect(scoreOf(1)).toEqual([0, "not_a_fit"]);
  });
  it("a score from the very second of a change is done again: the database keeps whole seconds", async () => {
    model(70); person(1);
    await runFitScoresAllWorkspaces();
    rows("score_models")[0].updatedAt = new Date(rows("score_results")[0].calculatedAt);
    expect((await runFitScoresAllWorkspaces()).scored).toBe(1);
  });
  it("ends when its time is up or somebody can't be scored, and can run again", async () => {
    model(70); person(1); person(2);
    expect(await catchUpScores(WS, 0)).toBe(0);
    h.during = async (id) => { if (id === 2) throw new Error("unreadable"); };
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await catchUpScores(WS)).toBe(1);
    quiet.mockRestore();
    h.during = null;
    expect(await catchUpScores(WS)).toBe(1);
    expect(await catchUpScores(WS)).toBe(0);
  });
  it("scores a few at a time, never more", async () => {
    model(70); for (let i = 1; i <= 20; i++) person(i);
    let now = 0, most = 0;
    h.during = async () => { most = Math.max(most, ++now); await new Promise((r) => setTimeout(r, 2)); now--; };
    expect(await catchUpScores(WS)).toBe(20);
    expect(most).toBe(4);
  });
  it("a workspace without rules has nothing to do", async () => {
    person(1);
    expect(await catchUpScores(WS)).toBe(0);
    expect(await caller().scoring.fitProgress({ object: "person" })).toEqual({ total: 1, waiting: 0 });
  });
  it("nor has one whose set holds no rule; the first rules saved over it score everybody", async () => {
    rows("score_models").push({ id: 70, workspaceId: WS, objectType: "person", isPrimary: true, status: "active", name: "Ideal buyer fit", updatedAt: new Date(0), excellentMin: 80, goodMin: 60, fairMin: 35, notFitMax: 34 });
    // Another workspace's rules are not this set's.
    rows("score_criteria").push({ id: 1, workspaceId: OTHER, scoreModelId: 70, groupId: 1, fieldName: "title", operator: "mentions", valueJson: ["clerk"], points: 5, criterionType: "stackable" });
    person(1); person(2);
    rows("score_results").push({ id: 1, workspaceId: WS, scoreModelId: 70, objectType: "person", objectId: 1, normalizedScore: "97.00", rating: "excellent", isDisqualified: false, calculatedAt: new Date(0) });
    expect(await caller().scoring.fitProgress({ object: "person" })).toEqual({ total: 2, waiting: 0 });
    const { active, earlier } = await caller().scoring.fitRules({ object: "person" });
    expect([active!.rules.sections, earlier]).toEqual([[], []]);
    await caller().scoring.saveFitRules({ object: "person", name: "Ours", rules: set([rule({ value: ["dean"] })]), version: active!.version });
    await settle();
    expect([scoreOf(1), scoreOf(2)]).toEqual([[0, "not_a_fit"], [0, "not_a_fit"]]);
    expect((await caller().scoring.fitRules({ object: "person" })).earlier).toEqual([]);
  });
});

it("a rule can't be hung on another workspace's set", async () => {
  rows("score_models").push({ id: 70, workspaceId: OTHER, objectType: "person" }, { id: 71, workspaceId: WS, objectType: "person" });
  rows("score_criteria_groups").push({ id: 80, workspaceId: OTHER, scoreModelId: 70 }, { id: 81, workspaceId: WS, scoreModelId: 71 });
  const add = (modelId: number, groupId: number) => caller().scoring.createCriterion({ modelId, groupId, fieldName: "title", operator: "contains", valueJson: "x", points: 5, criterionType: "stackable" });
  await expect(add(70, 81)).rejects.toThrow(/not in this workspace/);
  await expect(add(71, 80)).rejects.toThrow(/not in this workspace/);
  expect((await add(71, 81)).criterionId).toBeGreaterThan(0);
});

describe("what was typed while a save was under way", () => {
  const sent = { name: "Schools", rules: FIT_STARTER.person };
  it("nothing stays when the form still holds what was sent", () => {
    expect(keptAfterSave({ ...sent, version: "v1" }, sent, "v2")).toBeNull();
    // The name goes out trimmed.
    expect(keptAfterSave({ ...sent, name: "Schools ", version: "v1" }, sent, "v2")).toBeNull();
    expect(keptAfterSave(null, sent, "v2")).toBeNull();
  });
  it("later words stay, on top of the version just made", () => {
    const more = { ...FIT_STARTER.person, good: 41 };
    expect(keptAfterSave({ name: "Schools", rules: more, version: "v1" }, sent, "v2")).toEqual({ name: "Schools", rules: more, version: "v2" });
    expect(keptAfterSave({ ...sent, name: "Schools and colleges", version: "v1" }, sent, "v2")).toEqual({ ...sent, name: "Schools and colleges", version: "v2" });
  });
});

describe("the page", () => {
  const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
  it("is a section of Settings, and a record without a score leads to it", () => {
    const hub = read("client/src/pages/usip/SettingsHub.tsx");
    expect(hub).toContain('{ id: "fit-rules", label: "Fit rules"');
    expect(hub).toContain('"fit-rules": EmbeddedFitRules');
    expect(read("client/src/lib/leadAssignmentNav.ts")).toContain('"/v2/settings/fit-rules"');
    expect(read("client/src/components/usip/scoring/ProspectScoringPanel.tsx")).toContain("/v2/settings/fit-rules");
  });
  it("asks before edits are left, and only an admin gets Save", () => {
    const page = read("client/src/pages/usip/FitRules.tsx");
    expect(page).toContain("useUnsavedChangesGuard(isAdmin && dirty)");
    expect(page).toContain("askBeforeLeaving(() => navigate(");
    expect(page).toContain("setDraft((d) => keptAfterSave(d, sent, version))");
    expect(page).toMatch(/\{isAdmin && \(\s*<Button disabled=\{!dirty \|\| !!problem \|\| save\.isPending\}/);
  });
});
