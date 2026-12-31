/**
 * Deal Autopilot — autonomous pipeline manager behind the deal board (/pipeline).
 *
 * Keeps open opportunities moving toward close with no human step. For each open
 * deal it asks the workspace LLM (shared invokeLLM) for the single best next
 * step + an updated win probability + any risk, writes those onto the deal, and
 * — in 'auto' mode — materializes the next step as a follow-up task (reusing the
 * tasks system) so nothing stalls silently.
 *
 * Modes (workspace_settings.dealAutopilotMode):
 *   off      — never runs.
 *   approval — AI writes nextStep + winProb per open deal for the rep to act on.
 *   auto     — AI also creates the follow-up task automatically.
 *
 * Best-effort: one deal failing never aborts the batch.
 */
import { archivedWorkspaceIds } from "../_core/workspaceArchive";
import { activeOwnerOrNull, recordOwnerOrNotifyUser } from "../_core/activeMembers";
import { and, eq, gte, inArray, lt, max, notInArray, sql } from "drizzle-orm";
import { activeTaskStatuses, DISMISSED_SUGGESTION_DAYS } from "@shared/taskStatus";
import { activities, opportunities, tasks, workspaceSettings } from "../../drizzle/schema";
import { getDb } from "../db";
import { closedStageKeys } from "../_core/stageSemantics";
import { invokeLLM, contentText } from "../_core/llm";
import { startOfWorkspaceDay } from "./workspaceTimezone";
import { mayFileAutoTask } from "./autoTaskCap";
import { touchesOnDeals } from "./dealLastActivity";

function daysSince(d: Date | string | null | undefined): number | null {
  if (!d) return null;
  const t = new Date(d).getTime();
  if (Number.isNaN(t)) return null;
  return Math.round((Date.now() - t) / 86400000);
}

/**
 * When each deal was last touched: the newest of its own lastActivityAt and
 * the calls, meetings, notes and emails logged on it. Only a matched email
 * reply writes the column, so a deal with a call yesterday read as untouched
 * for months, went to the front of the queue and was told so in the prompt.
 * The app's own notes ("system") are nobody's activity, and something logged
 * for a future date hasn't happened yet.
 */
export async function lastTouched(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  workspaceId: number,
  deals: { id: number; lastActivityAt: Date | null }[],
): Promise<Map<number, Date | null>> {
  const out = new Map(deals.map((d) => [d.id, d.lastActivityAt ? new Date(d.lastActivityAt) : null]));
  const ids = deals.map((d) => d.id);
  for (let i = 0; i < ids.length; i += 1000) {
    const rows = await db.select({ id: activities.relatedId, at: max(activities.occurredAt) }).from(activities)
      .where(and(touchesOnDeals(workspaceId), inArray(activities.relatedId, ids.slice(i, i + 1000))))
      .groupBy(activities.relatedId);
    for (const r of rows) {
      const at = r.at ? new Date(r.at) : null;
      const known = out.get(r.id);
      if (at && (!known || at > known)) out.set(r.id, at);
    }
  }
  return out;
}

/** Analyze open deals for a workspace; in 'auto' mode also create follow-up tasks. */
export async function runDealAutopilotForWorkspace(
  workspaceId: number,
  mode: "approval" | "auto",
  limit: number,
  staleBefore?: Date | null,
): Promise<{ analyzed: number; tasksCreated: number }> {
  const db = await getDb();
  if (!db) return { analyzed: 0, tasksCreated: 0 };

  // When staleBefore is set (cron), skip deals already touched since then so we
  // don't re-analyze the same stalest deals every tick (analyzing writes updatedAt).
  const open = await db.select({ id: opportunities.id, lastActivityAt: opportunities.lastActivityAt }).from(opportunities)
    .where(and(
      eq(opportunities.workspaceId, workspaceId),
      notInArray(opportunities.stage, await closedStageKeys(db, workspaceId)),
      staleBefore ? lt(opportunities.updatedAt, staleBefore) : undefined,
    ));
  const touched = await lastTouched(db, workspaceId, open);
  // Least recently touched first, never touched before that.
  const at = (id: number) => touched.get(id)?.getTime() ?? -Infinity;
  // A suggestion somebody dismissed is not made again until something has
  // happened on the deal since, or DISMISSED_SUGGESTION_DAYS have passed.
  const dismissed = new Set<number>();
  const gone = await db.select({ relatedId: tasks.relatedId, at: tasks.updatedAt }).from(tasks)
    .where(and(
      eq(tasks.workspaceId, workspaceId),
      eq(tasks.relatedType, "opportunity"),
      eq(tasks.source, "ai"),
      eq(tasks.status, "cancelled"),
      gte(tasks.updatedAt, new Date(Date.now() - DISMISSED_SUGGESTION_DAYS * 86400000)),
    ));
  for (const t of gone) if (t.relatedId != null && new Date(t.at).getTime() >= at(t.relatedId)) dismissed.add(t.relatedId);
  // On Approve the draft is all an analysis gives, so a dismissed deal is left
  // out before the list is cut and can't keep another deal off it. On Auto the
  // deal's own next step and odds are still kept current, without a new task.
  const worth = open.map((o) => o.id).filter((id) => mode === "auto" || !dismissed.has(id));
  const picked = worth.sort((a, b) => (at(a) === at(b) ? a - b : at(a) < at(b) ? -1 : 1)).slice(0, limit);
  if (!picked.length) return { analyzed: 0, tasksCreated: 0 };
  const rows = await db.select().from(opportunities)
    .where(and(eq(opportunities.workspaceId, workspaceId), inArray(opportunities.id, picked)));
  const opps = rows.sort((a, b) => picked.indexOf(a.id) - picked.indexOf(b.id));

  // Skip deals that already have a live AI-sourced task — both modes create
  // tasks now (draft in approval, open in auto), so both need the dedupe.
  let busy = new Set<number>();
  {
    const ids = opps.map((o: any) => o.id);
    const existing = await db.select({ relatedId: tasks.relatedId }).from(tasks)
      .where(and(
        eq(tasks.workspaceId, workspaceId),
        eq(tasks.relatedType, "opportunity"),
        inArray(tasks.relatedId, ids),
        eq(tasks.source, "ai"),
        inArray(tasks.status, activeTaskStatuses()),
      ));
    busy = new Set(existing.map((t: any) => t.relatedId));
  }

  let analyzed = 0, tasksCreated = 0;
  for (const o of opps) {
    // A live AI task means the last recommendation is still waiting — don't
    // spend an LLM call re-deriving it. Matters most in approval mode, where
    // analysis no longer writes the deal row, so the cron's updatedAt filter
    // alone would re-pick the same deals every tick.
    if (busy.has(o.id)) continue;
    const prompt = `You are an autonomous B2B sales pipeline manager. Recommend the single best next step to advance this deal toward close. Return JSON only.

Deal: ${o.name}
Stage: ${o.stage}
Value: ${o.value ?? 0}
Current win probability: ${o.winProb ?? "?"}%
Days in stage: ${o.daysInStage ?? "?"}
Days since last activity: ${daysSince(touched.get(o.id)) ?? "unknown"}
Close date: ${o.closeDate ? new Date(o.closeDate).toLocaleDateString() : "none set"}
Existing next step: ${o.nextStep ?? "none"}

Return: {
  "nextStep": "<short imperative next action, <=90 chars>",
  "winProb": <integer 0-100, your updated estimate>,
  "risk": "<one short phrase if at risk, else empty>",
  "reasoning": "<one sentence>",
  "priority": "low|normal|high|urgent"
}`;

    try {
      const res = await invokeLLM({
        task: "suggestions",
        messages: [{ role: "user", content: prompt }],
        // outputSchema forces valid JSON for Anthropic (see taskAutopilot note).
        outputSchema: {
          name: "deal_next_step",
          schema: {
            type: "object",
            properties: {
              nextStep: { type: "string" },
              winProb: { type: "integer" },
              risk: { type: "string" },
              reasoning: { type: "string" },
              priority: { type: "string", enum: ["low", "normal", "high", "urgent"] },
            },
            required: ["nextStep", "winProb", "risk", "reasoning", "priority"],
          },
        },
        max_tokens: 300,
        workspaceId,
      });
      const parsed = JSON.parse(contentText(res.choices?.[0]?.message?.content) || "{}");
      const nextStep = String(parsed.nextStep ?? "").slice(0, 250) || o.nextStep;
      const winProb = Math.max(0, Math.min(100, Math.round(Number(parsed.winProb)) ));
      const priority = ["low", "normal", "high", "urgent"].includes(parsed.priority) ? parsed.priority : "normal";
      const risk = String(parsed.risk ?? "").slice(0, 120);
      const reasoning = String(parsed.reasoning ?? "").slice(0, 300);

      // Writing the deal record is an ACT, so it belongs to auto mode only.
      // Approve is documented product-wide as "the AI does the work and
      // stops" — yet this patch ran in both modes, silently overwriting the
      // rep's own next step and win probability while nothing arrived for
      // review (audit 2026-09-20).
      if (mode === "auto") {
        const patch: any = {};
        if (nextStep) patch.nextStep = nextStep;
        if (Number.isFinite(winProb)) patch.winProb = winProb;
        if (Object.keys(patch).length) {
          await db.update(opportunities).set(patch as never)
            .where(and(eq(opportunities.id, o.id), eq(opportunities.workspaceId, workspaceId)));
        }
      }
      analyzed++;

      // Auto: an open task. Approval: the same recommendation as a DRAFT task
      // (the review queue), carrying the numbers the deal record no longer
      // gets — approving it is what makes the suggestion actionable.
      // Its tasks keep to the workspace's daily cap (audit L15); the analysis
      // above still updates the deal, only the task is skipped.
      if (nextStep && !busy.has(o.id) && !dismissed.has(o.id) && (await mayFileAutoTask(db, workspaceId, "deal_autopilot"))) {
        const suggestion = mode === "auto"
          ? (risk ? `Deal at risk: ${risk}` : `Advance deal: ${o.name}`)
          : [
              `Advance deal: ${o.name}. Suggested win probability ${Number.isFinite(winProb) ? `${winProb}%` : "unchanged"}.`,
              risk ? `At risk: ${risk}.` : "",
              reasoning,
            ].filter(Boolean).join(" ");
        await db.insert(tasks).values({
          workspaceId,
          autoSource: "deal_autopilot",
          title: nextStep,
          description: suggestion,
          type: "follow_up",
          priority,
          status: mode === "auto" ? "open" : "draft",
          dueAt: new Date(Date.now() + 2 * 86400000),
          // Approve: a deal nobody owns gives a draft its approver takes on.
          ownerUserId: mode === "auto" ? await recordOwnerOrNotifyUser(workspaceId, o.ownerUserId) : await activeOwnerOrNull(workspaceId, o.ownerUserId),
          relatedType: "opportunity",
          relatedId: o.id,
          source: "ai",
        } as never);
        tasksCreated++;
        busy.add(o.id);
      }
    } catch (e) {
      console.error(`[DealAutopilot] ws ${workspaceId} opp ${o.id} failed:`, e);
    }
  }
  return { analyzed, tasksCreated };
}

/** Cron entry: run the deal autopilot for every workspace with mode != 'off'. */
export async function runDealAutopilotAllWorkspaces(): Promise<{ workspaces: number; analyzed: number }> {
  const db = await getDb();
  if (!db) return { workspaces: 0, analyzed: 0 };

  const rows = await db.select().from(workspaceSettings).where(sql`${workspaceSettings.dealAutopilotMode} <> 'off'`);
  let workspaces = 0, analyzed = 0;

    const archivedWs = await archivedWorkspaceIds();
  for (const ws of rows) {
    if (archivedWs.has(ws.workspaceId)) continue; // archived workspaces are frozen (2026-08-12)
    // The workspace's day, not UTC's (audit X1.4): the cap restarts at its midnight.
    const dayStart = await startOfWorkspaceDay(ws.workspaceId);
    const mode = ws.dealAutopilotMode as "approval" | "auto";
    const cap = ws.dealAutopilotDailyCap ?? 50;
    try {
      // Both modes respect the cap; the staleBefore=dayStart filter keeps each
      // deal to at most one analysis per day so we never re-burn LLM budget.
      let limit = Math.min(cap, 25);
      if (mode === "auto") {
        const [row] = await db.select({ n: sql<number>`count(*)` }).from(tasks)
          .where(and(
            eq(tasks.workspaceId, ws.workspaceId),
            eq(tasks.source, "ai"),
            eq(tasks.relatedType, "opportunity"),
            gte(tasks.createdAt, dayStart),
          ));
        const remaining = cap - Number(row?.n ?? 0);
        if (remaining <= 0) continue;
        limit = Math.min(remaining, 20);
      }
      const r = await runDealAutopilotForWorkspace(ws.workspaceId, mode, limit, dayStart);
      analyzed += r.analyzed;
      workspaces++;
      await db.update(workspaceSettings).set({ dealAutopilotLastRunAt: new Date() } as never)
        .where(eq(workspaceSettings.workspaceId, ws.workspaceId));
      if (r.analyzed > 0) console.log(`[DealAutopilot] ws ${ws.workspaceId} (${mode}): analyzed ${r.analyzed}, tasks ${r.tasksCreated}`);
    } catch (e) {
      console.error(`[DealAutopilot] ws ${ws.workspaceId} failed:`, e);
    }
  }
  return { workspaces, analyzed };
}
