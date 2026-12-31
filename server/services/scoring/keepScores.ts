/**
 * keepScores.ts — people and companies get their fit score by themselves.
 *
 * A fit score was only ever worked out when somebody pressed Recalculate on
 * one record, or when the rules were installed. On 2026-12-31 the largest
 * workspace had rules since July and 8,262 of its 8,603 people "Not scored".
 *
 * Every pass scores, per workspace with active rules:
 *   1. who has never been scored by them, the newest first;
 *   2. then whose score is out of date, the oldest first: the record, the
 *      rules or the company they are linked to changed since, or it is a week
 *      old (opens, replies and unsubscribes count too and don't touch the
 *      record).
 *
 * Companies come before people: a person's score can read their company's.
 * It is arithmetic over our own tables: no model call, no vendor, and nothing
 * that sends reads the result.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { and, asc, desc, eq, exists, isNull, lt, lte, or, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/mysql-core";
import { accounts, prospects, scoreCriteria, scoreModels, scoreResults } from "../../../drizzle/schema";
import { archivedWorkspaceIds } from "../../_core/workspaceArchive";
import { getDb } from "../../db";
import { loadModelBundle } from "./modelService";
import { recalcForObject } from "./recalculationService";
import type { ObjectType } from "./types";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Rules = Pick<typeof scoreModels.$inferSelect, "id" | "workspaceId" | "objectType" | "updatedAt">;

/** One pass: at most this long in all, and this many records for one set of rules. */
export const FIT_SCORE_BUDGET_MS = 60_000;
export const FIT_SCORES_PER_PASS = 500;
/** Read and scored at a time, so that a large workspace doesn't keep the others waiting. */
const SLICE = 50;
/** Each record takes some two dozen small reads and writes, one after the other: one at a time was 215 people a minute (live, 2026-12-31). */
const AT_ONCE = 4;
export const REFRESH_AFTER_MS = 7 * 86_400_000;

/** The database keeps whole seconds: a score from the second in which the rules changed may be by the old ones, so it counts as out of date, and a run waits that second out. */
const SAME_SECOND_MS = 1500;

/**
 * A person's score reads their company: its industry where they have none of
 * their own, and how well it fits where a rule asks for that. Neither touches
 * the person, so a corrected industry took up to a week to count (2026-12-31).
 */
async function companyChangedSince(db: Db, rules: Rules): Promise<SQL[]> {
  if (rules.objectType !== "person") return [];
  const theirs = [exists(db.select({ id: accounts.id }).from(accounts)
    .where(and(eq(accounts.id, prospects.accountId), eq(accounts.workspaceId, rules.workspaceId), lt(scoreResults.calculatedAt, accounts.updatedAt))))];
  const [asks] = await db.select({ id: scoreCriteria.id }).from(scoreCriteria)
    .where(and(eq(scoreCriteria.scoreModelId, rules.id), eq(scoreCriteria.workspaceId, rules.workspaceId), eq(scoreCriteria.fieldName, "company_fit_rating"))).limit(1);
  if (asks) {
    const fit = alias(scoreResults, "company_fit");
    theirs.push(exists(db.select({ id: fit.id }).from(fit)
      .where(and(eq(fit.workspaceId, rules.workspaceId), eq(fit.objectType, "company"), eq(fit.objectId, prospects.accountId), lt(scoreResults.calculatedAt, fit.calculatedAt)))));
  }
  return theirs;
}

/** The next records these rules owe a score, never scored first. `seen` had their turn this pass: nobody is scored twice in one, or picked again at once after a failure. */
export async function dueForScore(db: Db, rules: Rules, limit: number, now: number, seen: ReadonlySet<number> = new Set()): Promise<number[]> {
  const subject = rules.objectType === "company" ? accounts : prospects;
  const result = and(
    eq(scoreResults.objectId, subject.id), eq(scoreResults.workspaceId, rules.workspaceId),
    eq(scoreResults.scoreModelId, rules.id), eq(scoreResults.objectType, rules.objectType),
  );
  const pick = (rows: Array<{ id: number }>) => rows.map((r) => r.id).filter((id) => !seen.has(id));
  const never = pick(await db.select({ id: subject.id }).from(subject).leftJoin(scoreResults, result)
    .where(and(eq(subject.workspaceId, rules.workspaceId), isNull(scoreResults.id)))
    .orderBy(desc(subject.id)).limit(limit + seen.size)).slice(0, limit);
  if (never.length >= limit) return never;
  const stale = pick(await db.select({ id: subject.id }).from(subject).innerJoin(scoreResults, result)
    .where(and(eq(subject.workspaceId, rules.workspaceId), or(
      lt(scoreResults.calculatedAt, subject.updatedAt),
      lte(scoreResults.calculatedAt, rules.updatedAt),
      lt(scoreResults.calculatedAt, new Date(now - REFRESH_AFTER_MS)),
      ...(await companyChangedSince(db, rules)),
    )))
    .orderBy(asc(scoreResults.calculatedAt), asc(subject.id)).limit(limit + seen.size));
  return [...never, ...stale].slice(0, limit);
}

/* ── right after the rules were changed ── */

/** Workspaces being caught up. `again`: their rules changed once more meanwhile. */
const catching = new Map<number, { again: boolean; run: Promise<number> }>();

/**
 * Scores everybody in one workspace now, for somebody who just saved its rules
 * and is waiting to see the result: the pass below does 500 every ten minutes.
 * One run per workspace; a second save joins it and makes it start over.
 * Whatever it doesn't get to (a restart, half an hour gone) is left to the
 * pass, which finds it by the same question.
 */
export function catchUpScores(workspaceId: number, budgetMs = 30 * 60_000): Promise<number> {
  const going = catching.get(workspaceId);
  if (going) { going.again = true; return going.run; }
  const state = { again: false, run: Promise.resolve(0) };
  catching.set(workspaceId, state);
  state.run = catchUp(workspaceId, state, Date.now() + budgetMs);
  return state.run;
}

async function catchUp(workspaceId: number, state: { again: boolean }, until: number): Promise<number> {
  let scored = 0;
  try {
    do {
      state.again = false;
      for (const type of ["company", "person"] as ObjectType[]) {
        const seen = new Set<number>();
        for (;;) {
          const db = await getDb();
          if (!db) return scored;
          const [rules]: Rules[] = await db.select({ id: scoreModels.id, workspaceId: scoreModels.workspaceId, objectType: scoreModels.objectType, updatedAt: scoreModels.updatedAt })
            .from(scoreModels).where(and(eq(scoreModels.workspaceId, workspaceId), eq(scoreModels.objectType, type), eq(scoreModels.isPrimary, true), eq(scoreModels.status, "active"))).limit(1);
          // Changed again: start over with the new ones.
          if (!rules || state.again) break;
          const wait = rules.updatedAt.getTime() + SAME_SECOND_MS - Date.now();
          if (wait > 0) await sleep(Math.min(wait, SAME_SECOND_MS));
          const ids = await dueForScore(db, rules, SLICE, Date.now(), seen);
          if (!ids.length) break;
          if (!(await scoreEach(workspaceId, type, ids, { until, reason: "the rules changed", seen, done: (ok) => { if (ok) scored++; } }))) return scored;
        }
      }
    } while (state.again);
    return scored;
  } finally {
    catching.delete(workspaceId);
  }
}

/** Scores these, a few at a time. False when the time ran out first. One that fails doesn't hold up the others. */
async function scoreEach(workspaceId: number, type: ObjectType, ids: number[], o: { until: number; reason: string; seen: Set<number>; done: (ok: boolean) => void }): Promise<boolean> {
  for (let i = 0; i < ids.length; i += AT_ONCE) {
    if (Date.now() >= o.until) return false;
    await Promise.all(ids.slice(i, i + AT_ONCE).map(async (id) => {
      o.seen.add(id);
      try { await recalcForObject(workspaceId, type, id, o.reason); o.done(true); }
      catch (e) { o.done(false); console.error(`[FitScores] ${type} ${id} failed:`, (e as Error)?.message ?? e); }
    }));
  }
  return true;
}

export async function runFitScoresAllWorkspaces(opts: { budgetMs?: number; perRules?: number } = {}): Promise<{ scored: number; failed: number }> {
  const out = { scored: 0, failed: 0 };
  const db = await getDb();
  if (!db) return out;
  const until = Date.now() + (opts.budgetMs ?? FIT_SCORE_BUDGET_MS);
  const perRules = opts.perRules ?? FIT_SCORES_PER_PASS;
  const archivedWs = await archivedWorkspaceIds();
  const active: Rules[] = await db.select({ id: scoreModels.id, workspaceId: scoreModels.workspaceId, objectType: scoreModels.objectType, updatedAt: scoreModels.updatedAt })
    .from(scoreModels).where(and(eq(scoreModels.isPrimary, true), eq(scoreModels.status, "active"))).orderBy(asc(scoreModels.id));

  for (const type of ["company", "person"] as ObjectType[]) {
    let round: Array<{ rules: Rules; left: number; seen: Set<number> }> = [];
    for (const rules of active) {
      if (rules.objectType !== type || archivedWs.has(rules.workspaceId) || catching.has(rules.workspaceId)) continue;
      // Rules without a single criterion would call everybody "not a fit".
      if (!(await loadModelBundle(rules.workspaceId, rules.id))?.criteria.length) continue;
      round.push({ rules, left: perRules, seen: new Set() });
    }
    while (round.length > 0) {
      const next: typeof round = [];
      for (const work of round) {
        const want = Math.min(SLICE, work.left);
        const ids = await dueForScore(db, work.rules, want, Date.now(), work.seen);
        if (!(await scoreEach(work.rules.workspaceId, type, ids, { until, reason: "kept up to date", seen: work.seen, done: (ok) => { if (ok) out.scored++; else out.failed++; } }))) return out;
        work.left -= ids.length;
        if (ids.length === want && work.left > 0) next.push(work);
      }
      round = next;
    }
  }
  return out;
}
