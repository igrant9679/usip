/**
 * Verify People in bulk (audit 2026-10-20, F39).
 *
 * People are the sitewide record and Data health counts them, but the only
 * bulk verify took contact ids, and nothing on People verified anyone — so
 * the "verified" numbers never moved from the screen. Now a selection on
 * People becomes one persisted job (services/jobs/runner) that runs each
 * person through the SAME procedure the person page's Verify button runs,
 * `prospects.verifyEmail`, as the person who started it: the same role check,
 * the same Reoon key choke point (getReoonKey: own key, or the shared key
 * only when allowed and under its cap), the same ledger and audit row. One
 * Reoon daily credit per address; people without one are left out before
 * anything is queued, so they cost nothing, and an address several of them
 * hold is checked once: verifyEmail gives each of them the verdict.
 */
import { and, eq, inArray, isNotNull, ne } from "drizzle-orm";
import { prospects, scoreModels, scoreResults } from "../../drizzle/schema";
import { getDb } from "../db";
import { recordAudit } from "../audit";
import { activeJobPayloads, callerContextFor, enqueueJob, findActiveJob, kickJobs, registerJobKind } from "./jobs/runner";

export const PEOPLE_VERIFY_JOB = "prospects.verifyEmail";
/** People per bulk verify, and so the most credits one press can spend. Of more, nextToVerify picks. */
export const PEOPLE_VERIFY_MAX = 200;

type Payload = { prospectIds: number[] };

registerJobKind<Payload>(PEOPLE_VERIFY_JOB, {
  async step(job, payload, budgetMs) {
    const until = Date.now() + budgetMs;
    const { appRouter } = await import("../routers");
    const caller = appRouter.createCaller((await callerContextFor(job)) as never);
    const ids = payload.prospectIds ?? [];
    let i = job.resumeFrom;
    let done = 0;
    const failures: Array<{ id: number; error: string }> = [];
    while (i < ids.length && Date.now() < until) {
      try {
        await caller.prospects.verifyEmail({ prospectId: ids[i] });
        done++;
      } catch (e) {
        failures.push({ id: ids[i], error: ((e as Error)?.message ?? String(e)).slice(0, 200) });
      }
      i++;
    }
    return { cursor: i, done, failures, finished: i >= ids.length, message: `Verified ${job.done + done} of ${ids.length}` };
  },
  async finish(job, payload, outcome) {
    await recordAudit({
      workspaceId: job.workspaceId, actorUserId: job.userId, action: "update", entityType: "prospect_email_verify_bulk", entityId: 0,
      after: { requested: job.total, verified: job.done, failed: job.failed, outcome, jobId: job.id, prospectIds: payload.prospectIds },
    });
  },
});

/**
 * The selection's people who have an address, in the order given: how many,
 * and one for each address. Of LSI Media's 229 good fits without a confirmed
 * one, ten held somebody else's (2026-12-31), and each was paid for twice.
 */
export async function peopleWithEmail(workspaceId: number, ids: number[]): Promise<{ people: number; ids: number[] }> {
  const db = await getDb();
  if (!db || ids.length === 0) return { people: 0, ids: [] };
  const rows = await db.select({ id: prospects.id, email: prospects.email }).from(prospects).where(and(
    eq(prospects.workspaceId, workspaceId),
    inArray(prospects.id, ids),
    isNotNull(prospects.email),
    ne(prospects.email, ""),
  ));
  const addressOf = new Map(rows.map((r) => [r.id, r.email!.trim().toLowerCase()]));
  const seen = new Set<string>();
  const one = ids.filter((id) => { const a = addressOf.get(id); return !!a && !seen.has(a) && !!seen.add(a); });
  return { people: rows.length, ids: one };
}

/**
 * Whose turn it is when more are chosen than one run takes (2026-12-31: above
 * 200 the button was off, and only narrower filters brought it back). Nobody
 * a verify is working on already. Addresses without a verdict come first,
 * those never checked before those that came back unknown; then the checks
 * longest ago. Among equals the best fit, by the workspace's own rules. So
 * pressing it again goes on where the last run stopped.
 */
export async function nextToVerify(workspaceId: number, ids: number[], limit: number): Promise<{ ids: number[]; left: number }> {
  const db = await getDb();
  if (!db || ids.length === 0) return { ids: [], left: 0 };
  const busy = new Set((await activeJobPayloads<Payload>(workspaceId, PEOPLE_VERIFY_JOB)).flatMap((p) => p.prospectIds ?? []));
  const free = ids.filter((id) => !busy.has(id));
  if (free.length === 0) return { ids: [], left: 0 };
  const people = await db.select({ id: prospects.id, status: prospects.emailStatus, at: prospects.emailVerifiedAt }).from(prospects)
    .where(and(eq(prospects.workspaceId, workspaceId), inArray(prospects.id, free)));
  const scores = await db.select({ id: scoreResults.objectId, score: scoreResults.normalizedScore, out: scoreResults.isDisqualified }).from(scoreResults)
    .innerJoin(scoreModels, eq(scoreModels.id, scoreResults.scoreModelId))
    .where(and(
      eq(scoreResults.workspaceId, workspaceId), eq(scoreResults.objectType, "person"), inArray(scoreResults.objectId, free),
      eq(scoreModels.workspaceId, workspaceId), eq(scoreModels.isPrimary, true), eq(scoreModels.status, "active"),
    ));
  const fit = new Map(scores.map((s) => [s.id, s.out ? -1 : Number(s.score)]));
  const order = people.map((p) => ({
    id: p.id,
    known: p.status && p.status !== "unknown" ? 1 : 0,
    at: p.at ? new Date(p.at).getTime() : 0,
    // Nobody has scored them: after a poor fit, before somebody ruled out.
    fit: fit.get(p.id) ?? -0.5,
  })).sort((a, b) => a.known - b.known || a.at - b.at || b.fit - a.fit || a.id - b.id);
  return { ids: order.slice(0, limit).map((p) => p.id), left: Math.max(0, order.length - limit) };
}

/** Queue the verify, or hand back the same selection's job already running. */
export async function queuePeopleVerify(workspaceId: number, userId: number, withEmail: number[]) {
  const running = await findActiveJob<Payload>(workspaceId, PEOPLE_VERIFY_JOB, (p) => withEmail.every((id) => p.prospectIds?.includes(id)));
  if (running) return { jobId: running.id, existing: true };
  const { job } = await enqueueJob({ workspaceId, userId, kind: PEOPLE_VERIFY_JOB, payload: { prospectIds: withEmail } satisfies Payload, total: withEmail.length });
  kickJobs();
  return { jobId: job.id, existing: false };
}
