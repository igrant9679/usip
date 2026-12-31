/**
 * keepScores.ts — people and companies get their fit score by themselves.
 *
 * A fit score was only ever worked out when somebody pressed Recalculate on
 * one record, or when the rules were installed. On 2026-12-31 the largest
 * workspace had rules since July and 8,262 of its 8,603 people "Not scored".
 *
 * Every pass scores, per workspace with active rules:
 *   1. who has never been scored by them, the newest first;
 *   2. then whose score is out of date, the oldest first: the record or the
 *      rules changed since, or it is a week old (opens, replies and
 *      unsubscribes count too and don't touch the record).
 *
 * Companies come before people: a person's score can read their company's.
 * It is arithmetic over our own tables: no model call, no vendor, and nothing
 * that sends reads the result.
 */
import { and, asc, desc, eq, isNull, lt, or } from "drizzle-orm";
import { accounts, prospects, scoreModels, scoreResults } from "../../../drizzle/schema";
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
export const REFRESH_AFTER_MS = 7 * 86_400_000;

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
      lt(scoreResults.calculatedAt, rules.updatedAt),
      lt(scoreResults.calculatedAt, new Date(now - REFRESH_AFTER_MS)),
    )))
    .orderBy(asc(scoreResults.calculatedAt), asc(subject.id)).limit(limit + seen.size));
  return [...never, ...stale].slice(0, limit);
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
      if (rules.objectType !== type || archivedWs.has(rules.workspaceId)) continue;
      // Rules without a single criterion would call everybody "not a fit".
      if (!(await loadModelBundle(rules.workspaceId, rules.id))?.criteria.length) continue;
      round.push({ rules, left: perRules, seen: new Set() });
    }
    while (round.length > 0) {
      const next: typeof round = [];
      for (const work of round) {
        const want = Math.min(SLICE, work.left);
        const ids = await dueForScore(db, work.rules, want, Date.now(), work.seen);
        for (const id of ids) {
          if (Date.now() >= until) return out;
          work.seen.add(id);
          try {
            await recalcForObject(work.rules.workspaceId, type, id, "kept up to date");
            out.scored++;
          } catch (e) {
            out.failed++;
            console.error(`[FitScores] ${type} ${id} failed:`, (e as Error)?.message ?? e);
          }
        }
        work.left -= ids.length;
        if (ids.length === want && work.left > 0) next.push(work);
      }
      round = next;
    }
  }
  return out;
}
