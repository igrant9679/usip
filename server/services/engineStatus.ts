/**
 * The admin engine status page's data (audit 2026-10-20, F49): each engine's
 * last tick and failures, each queue's depth and failures, the browser errors
 * reported, and the slow queries sampled, so a problem shows here before a
 * customer reports it.
 *
 * Nothing new is recorded for it. Ticks come from guardOverlap, which every
 * guarded engine already runs through (_core/cronGuard.ts, this process since
 * its last start); queues are counted from the rows the engines already keep,
 * in the caller's workspace only; client errors from client_errors (this
 * workspace); slow queries from _core/slowQuery.ts.
 */
import { and, count, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, or } from "drizzle-orm";
import { areCampaigns, areExecutionQueue, bulkJobs, clientErrors, emailDrafts, enrollments, linkedinEnrichmentBatchRows, sequences, workspaceSettings } from "../../drizzle/schema";
import { engineRunStatuses } from "../_core/cronGuard";
import { slowQueryStats } from "../_core/slowQuery";
import type { getDb } from "../db";
import { autoTaskToday } from "./autoTaskCap";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

export interface QueueStatus {
  key: string;
  label: string;
  /** What drains it, in words. */
  drainedBy: string;
  waiting: number;
  /** Waiting, already due and free to go (null where the queue has no due time). */
  dueNow: number | null;
  /**
   * Waiting where no engine will take it, and why (2026-12-31). A paused
   * campaign's steps keep the times they had, so they counted as due: 1,379 of
   * them, the oldest from May, read as an engine that had stopped.
   */
  onHold: { count: number; why: string } | null;
  /** Claimed or running but not finished within the stated time (null where not tracked). */
  stuck: number | null;
  failed24h: number | null;
  /** The oldest item still due, so a stalled queue is visible even when small. */
  oldestDueAt: Date | null;
}

const HOUR = 3_600_000;

async function n(q: Promise<Array<{ n: number | string }>>): Promise<number> {
  const [r] = await q;
  return Number(r?.n ?? 0);
}

export async function workspaceQueues(db: Db, workspaceId: number, now: Date = new Date()): Promise<QueueStatus[]> {
  const dayAgo = new Date(now.getTime() - 24 * HOUR);
  const stuckSend = new Date(now.getTime() - 15 * 60_000);
  const stuckJob = new Date(now.getTime() - 10 * 60_000);

  const draftsWs = eq(emailDrafts.workspaceId, workspaceId);
  const [draftWaiting, draftStuck, draftFailed, oldestDraft] = await Promise.all([
    n(db.select({ n: count() }).from(emailDrafts).where(and(draftsWs, eq(emailDrafts.status, "approved")))),
    n(db.select({ n: count() }).from(emailDrafts).where(and(draftsWs, eq(emailDrafts.status, "sending"), lt(emailDrafts.sendClaimedAt, stuckSend)))),
    n(db.select({ n: count() }).from(emailDrafts).where(and(draftsWs, eq(emailDrafts.status, "failed"), gte(emailDrafts.sendClaimedAt, dayAgo)))),
    db.select({ at: emailDrafts.createdAt }).from(emailDrafts).where(and(draftsWs, eq(emailDrafts.status, "approved"))).orderBy(emailDrafts.createdAt).limit(1),
  ]);

  // Which ones the engine takes is sequenceEngine.ts's own rule: a paused or
  // draft sequence holds its people, an archived one still ends them.
  const enrGoing = and(eq(enrollments.workspaceId, workspaceId), eq(enrollments.status, "active"), inArray(sequences.status, ["active", "archived"]));
  const [enrActive, enrFree, enrDue, oldestEnr] = await Promise.all([
    n(db.select({ n: count() }).from(enrollments).where(and(eq(enrollments.workspaceId, workspaceId), eq(enrollments.status, "active")))),
    n(db.select({ n: count() }).from(enrollments).innerJoin(sequences, and(eq(sequences.id, enrollments.sequenceId), eq(sequences.workspaceId, enrollments.workspaceId))).where(enrGoing)),
    n(db.select({ n: count() }).from(enrollments).innerJoin(sequences, and(eq(sequences.id, enrollments.sequenceId), eq(sequences.workspaceId, enrollments.workspaceId))).where(and(enrGoing, or(isNull(enrollments.nextActionAt), lte(enrollments.nextActionAt, now))))),
    db.select({ at: enrollments.nextActionAt }).from(enrollments).innerJoin(sequences, and(eq(sequences.id, enrollments.sequenceId), eq(sequences.workspaceId, enrollments.workspaceId))).where(and(enrGoing, lte(enrollments.nextActionAt, now))).orderBy(enrollments.nextActionAt).limit(1),
  ]);

  const areWs = eq(areExecutionQueue.workspaceId, workspaceId);
  // areEngine.ts dispatches for campaigns that are active, and for none while
  // outbound is paused for the whole workspace.
  const areGoing = and(areWs, eq(areExecutionQueue.status, "scheduled"), eq(areCampaigns.status, "active"));
  const [outbound] = await db.select({ pausedAt: workspaceSettings.outboundPausedAt }).from(workspaceSettings).where(eq(workspaceSettings.workspaceId, workspaceId)).limit(1);
  const allHeld = !!outbound?.pausedAt;
  const [areWaiting, areFree, areDue, areFailed, oldestAre] = await Promise.all([
    n(db.select({ n: count() }).from(areExecutionQueue).where(and(areWs, eq(areExecutionQueue.status, "scheduled")))),
    allHeld ? 0 : n(db.select({ n: count() }).from(areExecutionQueue).innerJoin(areCampaigns, and(eq(areCampaigns.id, areExecutionQueue.campaignId), eq(areCampaigns.workspaceId, areExecutionQueue.workspaceId))).where(areGoing)),
    allHeld ? 0 : n(db.select({ n: count() }).from(areExecutionQueue).innerJoin(areCampaigns, and(eq(areCampaigns.id, areExecutionQueue.campaignId), eq(areCampaigns.workspaceId, areExecutionQueue.workspaceId))).where(and(areGoing, lte(areExecutionQueue.scheduledAt, now)))),
    n(db.select({ n: count() }).from(areExecutionQueue).where(and(areWs, eq(areExecutionQueue.status, "failed"), gte(areExecutionQueue.executedAt, dayAgo)))),
    allHeld ? [] : db.select({ at: areExecutionQueue.scheduledAt }).from(areExecutionQueue).innerJoin(areCampaigns, and(eq(areCampaigns.id, areExecutionQueue.campaignId), eq(areCampaigns.workspaceId, areExecutionQueue.workspaceId))).where(and(areGoing, lte(areExecutionQueue.scheduledAt, now))).orderBy(areExecutionQueue.scheduledAt).limit(1),
  ]);

  const jobWs = eq(bulkJobs.workspaceId, workspaceId);
  const [jobQueued, jobStuck, jobFailed, oldestJob] = await Promise.all([
    n(db.select({ n: count() }).from(bulkJobs).where(and(jobWs, eq(bulkJobs.status, "queued")))),
    n(db.select({ n: count() }).from(bulkJobs).where(and(jobWs, eq(bulkJobs.status, "running"), lt(bulkJobs.heartbeatAt, stuckJob)))),
    n(db.select({ n: count() }).from(bulkJobs).where(and(jobWs, eq(bulkJobs.status, "failed"), gte(bulkJobs.finishedAt, dayAgo)))),
    db.select({ at: bulkJobs.createdAt }).from(bulkJobs).where(and(jobWs, eq(bulkJobs.status, "queued"))).orderBy(bulkJobs.createdAt).limit(1),
  ]);

  const liWs = eq(linkedinEnrichmentBatchRows.workspaceId, workspaceId);
  const [liPending, liFailed, oldestLi] = await Promise.all([
    n(db.select({ n: count() }).from(linkedinEnrichmentBatchRows).where(and(liWs, eq(linkedinEnrichmentBatchRows.rowStatus, "pending")))),
    n(db.select({ n: count() }).from(linkedinEnrichmentBatchRows).where(and(liWs, eq(linkedinEnrichmentBatchRows.rowStatus, "failed"), gte(linkedinEnrichmentBatchRows.updatedAt, dayAgo)))),
    db.select({ at: linkedinEnrichmentBatchRows.createdAt }).from(linkedinEnrichmentBatchRows).where(and(liWs, eq(linkedinEnrichmentBatchRows.rowStatus, "pending"))).orderBy(linkedinEnrichmentBatchRows.createdAt).limit(1),
  ]);

  const held = (all: number, free: number, why: string) => (all > free ? { count: all - free, why } : null);
  return [
    { key: "email_drafts", label: "Approved emails waiting to send", drainedBy: "the sequence engine and Send approved", waiting: draftWaiting, dueNow: null, onHold: null, stuck: draftStuck, failed24h: draftFailed, oldestDueAt: oldestDraft[0]?.at ?? null },
    { key: "enrollments", label: "Sequence enrolments", drainedBy: "the sequence engine (every 5 minutes)", waiting: enrActive, dueNow: enrDue, onHold: held(enrActive, enrFree, "because the sequence isn't running"), stuck: null, failed24h: null, oldestDueAt: oldestEnr[0]?.at ?? null },
    { key: "are_execution_queue", label: "Revenue Engine steps", drainedBy: "the Revenue Engine tick", waiting: areWaiting, dueNow: areDue, onHold: held(areWaiting, areFree, allHeld ? "while outbound is paused for the workspace" : "because the campaign isn't running"), stuck: null, failed24h: areFailed, oldestDueAt: oldestAre[0]?.at ?? null },
    { key: "bulk_jobs", label: "Background jobs", drainedBy: "the job runner", waiting: jobQueued, dueNow: null, onHold: null, stuck: jobStuck, failed24h: jobFailed, oldestDueAt: oldestJob[0]?.at ?? null },
    { key: "linkedin_lookups", label: "LinkedIn lookups", drainedBy: "the LinkedIn lookup queue (every 10 minutes)", waiting: liPending, dueNow: null, onHold: null, stuck: null, failed24h: liFailed, oldestDueAt: oldestLi[0]?.at ?? null },
  ];
}

export interface ClientErrorGroup {
  message: string;
  kind: string;
  /** Where it happened, the latest first, at most three. */
  paths: string[];
  count: number;
  /** Of those, in the last day. */
  today: number;
  /** How many different people met it. */
  people: number;
  lastAt: Date;
  /** The latest report's stack, scrubbed when it was stored; super admins only. */
  stack: string | null;
}

export const CLIENT_ERROR_DAYS = 7;
const CLIENT_ERROR_READ = 1000;

/**
 * This workspace's browser errors of the last week, the same message grouped,
 * newest first. It read one day until 2026-12-31: what broke for somebody on a
 * Friday was gone from the page by the time anybody looked.
 */
export async function recentClientErrors(db: Db, workspaceId: number, now: Date = new Date(), showStacks = false): Promise<{ total: number; today: number; capped: boolean; groups: ClientErrorGroup[] }> {
  const rows = await db.select({ id: clientErrors.id, userId: clientErrors.userId, message: clientErrors.message, kind: clientErrors.kind, path: clientErrors.path, createdAt: clientErrors.createdAt })
    .from(clientErrors)
    .where(and(eq(clientErrors.workspaceId, workspaceId), gte(clientErrors.createdAt, new Date(now.getTime() - CLIENT_ERROR_DAYS * 24 * HOUR)), isNotNull(clientErrors.message)))
    .orderBy(desc(clientErrors.createdAt))
    .limit(CLIENT_ERROR_READ);
  const dayAgo = now.getTime() - 24 * HOUR;
  const inLastDay = (r: { createdAt: Date }) => new Date(r.createdAt).getTime() >= dayAgo;
  const groups = new Map<string, typeof rows>();
  for (const r of rows) {
    const key = `${r.kind}\u0000${r.message}`;
    const g = groups.get(key);
    if (g) g.push(r); else groups.set(key, [r]);
  }
  const shown = Array.from(groups.values()).slice(0, 25);
  // A stack can be 4,000 characters: read for the latest of each group shown, not for every row.
  const stacks = showStacks && shown.length
    ? new Map((await db.select({ id: clientErrors.id, stack: clientErrors.stack }).from(clientErrors)
      .where(and(eq(clientErrors.workspaceId, workspaceId), inArray(clientErrors.id, shown.map((g) => g[0].id))))).map((r) => [r.id, r.stack]))
    : null;
  return {
    total: rows.length,
    today: rows.filter(inLastDay).length,
    capped: rows.length === CLIENT_ERROR_READ,
    groups: shown.map((g) => ({
      message: g[0].message, kind: g[0].kind, count: g.length, lastAt: g[0].createdAt,
      today: g.filter(inLastDay).length,
      people: new Set(g.map((r) => r.userId)).size,
      paths: Array.from(new Set(g.flatMap((r) => (r.path ? [r.path] : [])))).slice(0, 3),
      stack: stacks?.get(g[0].id) ?? null,
    })),
  };
}

export async function engineStatusFor(db: Db, workspaceId: number, opts: { showErrors: boolean; now?: Date }) {
  const now = opts.now ?? new Date();
  const engines = engineRunStatuses()
    .map((e) => ({ ...e, lastError: opts.showErrors ? e.lastError : e.lastError ? "(shown to super admins)" : null }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const [queues, errors, autoTasks] = await Promise.all([workspaceQueues(db, workspaceId, now), recentClientErrors(db, workspaceId, now, opts.showErrors), autoTaskToday(db, workspaceId, now)]);
  // Engines and slow queries are the whole install's, not this workspace's:
  // an admin sees the counts, a super admin also the error text and the
  // statements (literals already blanked).
  const slow = slowQueryStats();
  return { at: now, engines, queues, autoTasks, clientErrors: errors, slowQueries: opts.showErrors ? slow : { ...slow, samples: [], slowest: [] } };
}
