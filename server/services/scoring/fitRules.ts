/**
 * fitRules.ts — the Fit rules page's way into the three scoring tables
 * (2026-12-31). `shared/fitRules.ts` holds the shape the page edits; this reads
 * the active rules into it, tries a changed set on the workspace's own people
 * without writing anything, and saves one.
 *
 * A save replaces the rules in one transaction and keeps the ones it replaced
 * as an archived set, so that they can be put back. The active set keeps its
 * id: everybody's score belongs to it, and a new id would leave the whole
 * workspace "Not scored" until the last person had their turn.
 */
import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, asc, count, desc, eq, inArray, isNull, lte } from "drizzle-orm";
import { FIT_LIMITS, fitRulesProblem, isBlank, wordsInPattern, type FitKind, type FitObject, type FitRule, type FitRules, type FitSection } from "@shared/fitRules";
import { accounts, emailSuppressions, prospects, scoreCriteria, scoreCriteriaGroups, scoreModels, scoreResults } from "../../../drizzle/schema";
import type { getDb } from "../../db";
import { companiesOfPeople } from "../personCompany";
import { computeScore } from "./calculationService";
import { recommendThresholds } from "./distributionService";
import { suppressionFlagsFrom, resolveField, type ScoringContext } from "./fieldResolver";
import type { ModelBundle } from "./modelService";
import { evaluateOperator } from "./operators";
import type { Rating } from "./types";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Tx = Pick<Db, "select" | "insert" | "update" | "delete">;
type Model = typeof scoreModels.$inferSelect;
type Group = typeof scoreCriteriaGroups.$inferSelect;
type Criterion = typeof scoreCriteria.$inferSelect;

/** Earlier sets the page offers to put back. */
const EARLIER = 5;
/** People or companies a changed set is tried on. */
export const PREVIEW_SAMPLE = 500;

/* ── the tables' shape and the page's ── */

const kindOf = (c: Criterion): FitKind => (c.criterionType === "disqualifier" || c.isDisqualifier ? "never"
  : c.criterionType === "negative" || c.isNegative || c.points < 0 ? "against" : "adds");

/** The tables' rules as the page shows them. Scoring either gives the same number. */
export function toFitRules({ model, groups, criteria }: Pick<ModelBundle, "model" | "groups" | "criteria">): FitRules {
  const sections = new Map<string, FitSection>();
  const names = new Map(groups.map((g) => [g.id, g.name]));
  const inOrder = [...groups.map((g) => g.id), ...new Set(criteria.map((c) => c.groupId).filter((id) => !names.has(id)))];
  for (const groupId of inOrder) {
    const mine = criteria.filter((x) => x.groupId === groupId);
    // "Only the best counts" holds across a group, or across a named category.
    const bestKey = (c: Criterion) => (kindOf(c) !== "adds" || c.criterionType !== "mutually_exclusive" ? null : c.categoryKey?.trim() ? `key:${c.categoryKey.trim()}` : `${groupId}:best`);
    const worth = mine.filter((c) => kindOf(c) === "adds").map(bestKey);
    const rest = worth.length > 0 && worth.every((k) => k !== null && k === worth[0]) ? worth[0]! : `${groupId}:add`;
    for (const c of mine) {
      const kind = kindOf(c), best = bestKey(c) !== null;
      const key = bestKey(c) ?? rest;
      const section = sections.get(key) ?? { name: names.get(groupId) ?? "Other", best: false, rules: [] };
      sections.set(key, section);
      if (best) section.best = true;
      const words = c.operator === "regex_match" ? wordsInPattern(c.valueJson) : null;
      section.rules.push({ field: c.fieldName, op: words ? "mentions" : c.operator, value: words ?? c.valueJson, points: c.points, kind, note: c.explanationTemplate?.trim() || null });
    }
  }
  return { sections: [...sections.values()], excellent: model.excellentMin, good: model.goodMin, fair: model.fairMin };
}

type NewGroup = Pick<Group, "name" | "maxPoints" | "orderIndex">;
type NewCriterion = Pick<Criterion, "fieldName" | "operator" | "valueJson" | "points" | "criterionType" | "isNegative" | "isDisqualifier" | "explanationTemplate" | "orderIndex">;
/** The page's rules as the tables hold them. The trial run and the save both use this, so they can't differ. */
export function toRows(rules: FitRules): Array<{ group: NewGroup; criteria: NewCriterion[] }> {
  return rules.sections.map((s) => ({ ...s, rules: s.rules.filter((r) => !isBlank(r)) })).filter((s) => s.rules.length > 0).map((s, i) => {
    const worth = s.rules.filter((r) => r.kind === "adds").map((r) => Math.max(0, r.points));
    return {
      group: { name: s.name.trim().slice(0, FIT_LIMITS.name), orderIndex: i, maxPoints: s.best ? Math.max(0, ...worth) : worth.reduce((a, b) => a + b, 0) },
      criteria: s.rules.map((r, j) => ({
        fieldName: r.field, operator: r.op, valueJson: r.value as never, points: r.kind === "never" ? 0 : r.points,
        criterionType: r.kind === "never" ? "disqualifier" : r.kind === "against" ? "negative" : s.best ? "mutually_exclusive" : "stackable",
        isNegative: r.kind === "against", isDisqualifier: r.kind === "never", explanationTemplate: r.note?.trim().slice(0, 400) || null, orderIndex: j,
      })),
    };
  });
}

/** Changes whenever the rules do: a save names the set it started from. */
export const rulesVersion = (rules: FitRules, name: string) => createHash("sha1").update(JSON.stringify([name, rules])).digest("hex");

/* ── reading ── */

async function bundleOf(db: Tx, ws: number, model: Model): Promise<ModelBundle> {
  const groups = await db.select().from(scoreCriteriaGroups)
    .where(and(eq(scoreCriteriaGroups.workspaceId, ws), eq(scoreCriteriaGroups.scoreModelId, model.id))).orderBy(asc(scoreCriteriaGroups.orderIndex), asc(scoreCriteriaGroups.id));
  const criteria = await db.select().from(scoreCriteria)
    .where(and(eq(scoreCriteria.workspaceId, ws), eq(scoreCriteria.scoreModelId, model.id))).orderBy(asc(scoreCriteria.orderIndex), asc(scoreCriteria.id));
  return { model, groups, criteria };
}
async function activeModel(db: Tx, ws: number, object: FitObject): Promise<Model | null> {
  const [m] = await db.select().from(scoreModels)
    .where(and(eq(scoreModels.workspaceId, ws), eq(scoreModels.objectType, object), eq(scoreModels.isPrimary, true), eq(scoreModels.status, "active"))).limit(1);
  return m ?? null;
}

export async function readFitRules(db: Db, ws: number, object: FitObject) {
  const model = await activeModel(db, ws, object);
  const old = await db.select().from(scoreModels)
    .where(and(eq(scoreModels.workspaceId, ws), eq(scoreModels.objectType, object), eq(scoreModels.status, "archived")))
    .orderBy(desc(scoreModels.id)).limit(EARLIER);
  const earlier: Array<{ id: number; name: string; until: Date | null; rules: FitRules }> = [];
  for (const m of old) {
    const rules = toFitRules(await bundleOf(db, ws, m));
    if (rules.sections.length > 0) earlier.push({ id: m.id, name: m.name, until: m.archivedAt, rules });
  }
  if (!model) return { active: null, earlier, ...(await progress(db, ws, object, null)) };
  const rules = toFitRules(await bundleOf(db, ws, model));
  return { active: { name: model.name, rules, version: rulesVersion(rules, model.name), changedAt: model.updatedAt }, earlier, ...(await progress(db, ws, object, model)) };
}

/** How many there are, and how many still wait for a score by the rules as they are now. */
export async function fitProgress(db: Db, ws: number, object: FitObject): Promise<{ total: number; waiting: number }> {
  return progress(db, ws, object, await activeModel(db, ws, object));
}
async function progress(db: Db, ws: number, object: FitObject, model: Model | null): Promise<{ total: number; waiting: number }> {
  const subject = object === "company" ? accounts : prospects;
  const [{ n: total }] = await db.select({ n: count() }).from(subject).where(eq(subject.workspaceId, ws));
  // A set without a single rule scores nobody (keepScores.ts), so nobody waits
  // for it. The sample data comes with one.
  const [{ n: rules }] = model ? await db.select({ n: count() }).from(scoreCriteria).where(and(eq(scoreCriteria.workspaceId, ws), eq(scoreCriteria.scoreModelId, model.id))) : [{ n: 0 }];
  if (!model || Number(rules) === 0) return { total: Number(total), waiting: 0 };
  const result = and(eq(scoreResults.objectId, subject.id), eq(scoreResults.workspaceId, ws), eq(scoreResults.scoreModelId, model.id), eq(scoreResults.objectType, object));
  const [{ n: never }] = await db.select({ n: count() }).from(subject).leftJoin(scoreResults, result).where(and(eq(subject.workspaceId, ws), isNull(scoreResults.id)));
  const [{ n: before }] = await db.select({ n: count() }).from(subject).innerJoin(scoreResults, result).where(and(eq(subject.workspaceId, ws), lte(scoreResults.calculatedAt, model.updatedAt)));
  return { total: Number(total), waiting: Number(never) + Number(before) };
}

/* ── trying a set ── */

/** Some of the workspace's own records, spread over the oldest to the newest, with what the rules may ask about them. */
export async function sampleContexts(db: Db, ws: number, object: FitObject, limit = PREVIEW_SAMPLE): Promise<{ total: number; contexts: ScoringContext[] }> {
  const subject = object === "company" ? accounts : prospects;
  const ids = (await db.select({ id: subject.id }).from(subject).where(eq(subject.workspaceId, ws)).orderBy(asc(subject.id))).map((r) => r.id);
  const picked = Array.from({ length: Math.min(limit, ids.length) }, (_, i) => ids[Math.floor(i * Math.max(1, ids.length / limit))]);
  if (!picked.length) return { total: 0, contexts: [] };
  const nowMs = Date.now();
  if (object === "company") {
    const rows = await db.select().from(accounts).where(and(eq(accounts.workspaceId, ws), inArray(accounts.id, picked)));
    return { total: ids.length, contexts: rows.map((r) => ({ objectType: object, objectId: r.id, workspaceId: ws, object: r as Record<string, unknown>, nowMs, isUnsubscribed: false, isHardBounced: false, isSuppressed: false, companyFitRating: null })) };
  }
  const rows = await db.select().from(prospects).where(and(eq(prospects.workspaceId, ws), inArray(prospects.id, picked)));
  const lower = (v: string | null) => (v ?? "").trim().toLowerCase();
  const emails = [...new Set(rows.map((r) => r.email).filter((e): e is string => !!e))];
  const reasons = new Map<string, string[]>();
  if (emails.length) {
    for (const s of await db.select({ email: emailSuppressions.email, reason: emailSuppressions.reason }).from(emailSuppressions)
      .where(and(eq(emailSuppressions.workspaceId, ws), inArray(emailSuppressions.email, emails)))) {
      reasons.set(lower(s.email), [...(reasons.get(lower(s.email)) ?? []), s.reason]);
    }
  }
  const companyOf = await companiesOfPeople(db, ws, rows);
  const companyIds = [...new Set(rows.map((r) => companyOf(r)?.id).filter((id): id is number => id != null))];
  const companyModel = companyIds.length ? await activeModel(db, ws, "company") : null;
  const fits = new Map<number, Rating>();
  if (companyModel) {
    for (const r of await db.select({ id: scoreResults.objectId, rating: scoreResults.rating }).from(scoreResults).where(and(
      eq(scoreResults.workspaceId, ws), eq(scoreResults.scoreModelId, companyModel.id), eq(scoreResults.objectType, "company"), inArray(scoreResults.objectId, companyIds),
    ))) fits.set(r.id, r.rating as Rating);
  }
  return {
    total: ids.length,
    contexts: rows.map((r) => ({
      objectType: object, objectId: r.id, workspaceId: ws, object: r as Record<string, unknown>, nowMs,
      ...suppressionFlagsFrom(reasons.get(lower(r.email)) ?? [], r.verificationStatus),
      companyFitRating: fits.get(companyOf(r)?.id ?? 0) ?? null,
      companyIndustry: companyOf(r)?.industry ?? null,
    })),
  };
}

export type FitCounts = Record<Rating, number>;
const scorer = (rules: FitRules) => {
  const rows = toRows(rules);
  const groups = rows.map((r, i) => ({ ...r.group, id: i + 1 }) as Group);
  const criteria = rows.flatMap((r, i) => r.criteria.map((c, j) => ({ ...c, id: (i + 1) * 1000 + j, groupId: i + 1, categoryKey: null }) as Criterion));
  const lines = { excellentMin: rules.excellent, goodMin: rules.good, fairMin: rules.fair, notFitMax: rules.fair - 1 };
  return { rows, score: (ctx: ScoringContext) => computeScore(lines, groups, criteria, ctx) };
};

/** What these rules would make of the workspace's own records. Nothing is written. */
export async function tryFitRules(db: Db, ws: number, object: FitObject, rules: FitRules) {
  const { total, contexts } = await sampleContexts(db, ws, object);
  const none = (): FitCounts => ({ excellent: 0, good: 0, fair: 0, not_a_fit: 0 });
  const tried = scorer(rules);
  const model = await activeModel(db, ws, object);
  const now = model ? scorer(toFitRules(await bundleOf(db, ws, model))) : null;
  const then = none(), today = none();
  const scores: number[] = [];
  let ruledOut = 0;
  const scored = contexts.map((ctx) => {
    const s = tried.score(ctx);
    then[s.rating]++;
    if (now) today[now.score(ctx).rating]++;
    if (s.isDisqualified) ruledOut++; else scores.push(s.normalizedScore);
    return { ctx, s };
  });
  const examples = scored.filter((x) => !x.s.isDisqualified && x.s.normalizedScore > 0)
    .sort((a, b) => b.s.normalizedScore - a.s.normalizedScore || b.ctx.objectId - a.ctx.objectId).slice(0, 5)
    .map(({ ctx: { objectId: id, object: o }, s }) => ({
      id, score: Math.round(s.normalizedScore), rating: s.rating,
      name: object === "company" ? String(o.name ?? "") : [o.firstName, o.lastName].filter(Boolean).join(" "),
      about: (object === "company" ? [o.industry, o.hqState] : [o.title, o.company]).filter(Boolean).map(String).join(" · "),
    }));
  const lines = recommendThresholds(scores);
  return {
    total, looked: contexts.length, now: now ? today : null, then, ruledOut, examples,
    /** Per section and rule, in the order they were sent: how many of the records match it. */
    matches: rules.sections.map((sec) => sec.rules.map((r) => contexts.filter((ctx) => evaluateOperator(r.op, resolveField(ctx, r.field), r.value, ctx.nowMs)).length)),
    suggested: { excellent: lines.excellent_min, good: lines.good_min, fair: lines.fair_min },
  };
}

/* ── saving ── */

async function putRules(tx: Tx, ws: number, modelId: number, rules: FitRules): Promise<void> {
  for (const { group, criteria } of toRows(rules)) {
    const res = await tx.insert(scoreCriteriaGroups).values({ ...group, workspaceId: ws, scoreModelId: modelId } as never);
    const groupId = Number((res as unknown as Array<{ insertId?: number }>)[0]?.insertId ?? 0);
    await tx.insert(scoreCriteria).values(criteria.map((c) => ({ ...c, workspaceId: ws, scoreModelId: modelId, groupId })) as never);
  }
}

/** Makes these the workspace's rules. `version` is the set the person started from; null when there was none. */
export async function saveFitRules(db: Db, o: { ws: number; userId: number; object: FitObject; name: string; rules: FitRules; version: string | null }): Promise<{ modelId: number }> {
  const problem = fitRulesProblem(o.object, o.rules);
  if (problem) throw new TRPCError({ code: "BAD_REQUEST", message: problem });
  const lines = { excellentMin: o.rules.excellent, goodMin: o.rules.good, fairMin: o.rules.fair, notFitMax: o.rules.fair - 1 };
  const row = { workspaceId: o.ws, createdByUserId: o.userId, objectType: o.object, modelType: "custom" as const };
  const idOf = (res: unknown) => Number((res as Array<{ insertId?: number }>)[0]?.insertId ?? 0);
  return db.transaction(async (tx) => {
    const model = await activeModel(tx, o.ws, o.object);
    const before = model ? toFitRules(await bundleOf(tx, o.ws, model)) : null;
    if ((model && before ? rulesVersion(before, model.name) : null) !== o.version) {
      throw new TRPCError({ code: "CONFLICT", message: "Somebody else changed these rules while you were editing. Reload the page to see theirs; what you have here isn't saved." });
    }
    let modelId: number;
    if (model && before) {
      modelId = model.id;
      if (before.sections.length > 0) {
        const kept = idOf(await tx.insert(scoreModels).values({
          ...row, name: model.name, description: "Replaced on the Fit rules page", status: "archived", isPrimary: false, archivedAt: new Date(),
          excellentMin: model.excellentMin, goodMin: model.goodMin, fairMin: model.fairMin, notFitMax: model.notFitMax,
        } as never));
        await putRules(tx, o.ws, kept, before);
      }
      await tx.delete(scoreCriteria).where(and(eq(scoreCriteria.workspaceId, o.ws), eq(scoreCriteria.scoreModelId, modelId)));
      await tx.delete(scoreCriteriaGroups).where(and(eq(scoreCriteriaGroups.workspaceId, o.ws), eq(scoreCriteriaGroups.scoreModelId, modelId)));
      await tx.update(scoreModels).set({ ...lines, name: o.name } as never).where(and(eq(scoreModels.workspaceId, o.ws), eq(scoreModels.id, modelId)));
    } else {
      await tx.update(scoreModels).set({ isPrimary: false } as never).where(and(eq(scoreModels.workspaceId, o.ws), eq(scoreModels.objectType, o.object)));
      modelId = idOf(await tx.insert(scoreModels).values({ ...row, ...lines, name: o.name, status: "active", isPrimary: true } as never));
    }
    await putRules(tx, o.ws, modelId, o.rules);
    // Every score older than this is worked out again (keepScores.ts), so it is
    // the last thing written: whoever is scored before the commit read the old
    // rules. New company rules make the people due too: a person's score and
    // priority read their company's.
    await tx.update(scoreModels).set({ updatedAt: new Date() } as never)
      .where(and(eq(scoreModels.workspaceId, o.ws), o.object === "company" ? undefined : eq(scoreModels.objectType, "person"), eq(scoreModels.isPrimary, true), eq(scoreModels.status, "active")));
    return { modelId };
  });
}
