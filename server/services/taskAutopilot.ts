/**
 * Task Autopilot — the autonomous "next best action" engine behind /v2/tasks.
 *
 * Goal: keep every promising prospect moving toward a booked sales meeting with
 * limited-to-no human interaction. For each candidate the autopilot asks the
 * workspace's configured LLM (via the shared `invokeLLM` abstraction — Anthropic
 * primary, per-workspace BYOK) for the single best next action, then persists it
 * as a `tasks` row with `source='ai'`.
 *
 * Two autonomy modes (per workspace, on `workspace_settings.taskAutopilotMode`):
 *   - "approval": tasks are created as `status='draft'` — a human approves them
 *                 on the Tasks page before they go live.
 *   - "auto":     tasks are created live (`status='open'`) with no human step —
 *                 100% autonomous operation.
 *   - "off":      the autopilot never runs for that workspace.
 *
 * Compliance: prospects with `verificationStatus='rejected'` (suppressed) are
 * NEVER targeted. The engine is best-effort — a single LLM/DB failure for one
 * candidate never aborts the batch, and failures never surface to the user.
 */
import { archivedWorkspaceIds } from "../_core/workspaceArchive";
import { and, desc, eq, gte, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { activeTaskStatuses, DISMISSED_SUGGESTION_DAYS } from "@shared/taskStatus";
import { approvalRoom } from "@shared/approvalQueue";
import { taskDraftsWaiting } from "./approvalQueue";
import { prospectOwners } from "./prospectOwners";
import { recordOwnerOrNotifyUser } from "../_core/activeMembers";
import { prospects, tasks, workspaceSettings } from "../../drizzle/schema";
import { getDb } from "../db";
import { invokeLLM, contentText } from "../_core/llm";
import { startOfWorkspaceDay } from "./workspaceTimezone";

export type AutopilotMode = "off" | "approval" | "auto";

export interface AutopilotResult {
  created: number;      // total tasks created
  drafts: number;       // created as draft (approval mode)
  live: number;         // created as open (auto mode)
  skipped: number;      // candidates skipped (an active task, or a suggestion dismissed lately)
  considered: number;   // candidates evaluated by the LLM
}

const EMPTY: AutopilotResult = { created: 0, drafts: 0, live: 0, skipped: 0, considered: 0 };

/** task types the autopilot is allowed to propose (subset of the tasks enum) */
const ALLOWED_TYPES = ["call", "manual_email", "social_touch", "follow_up", "meeting_prep", "generic_action"] as const;
const ALLOWED_PRIORITIES = ["low", "normal", "high", "urgent"] as const;
// statuses that mean "this prospect already has a live action" — don't pile on.


function clampDays(v: unknown): number {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return 2;
  return Math.max(0, Math.min(14, n));
}

/**
 * Generate AI next-best-action tasks for a single workspace.
 * `mode` decides whether tasks land as drafts (approval) or live (auto).
 */
export async function generateTasksForWorkspace(
  workspaceId: number,
  opts: { mode?: "approval" | "auto"; limit?: number; ownerUserId?: number | null } = {},
): Promise<AutopilotResult> {
  const db = await getDb();
  if (!db) return { ...EMPTY };

  const limit = Math.max(1, Math.min(opts.limit ?? 15, 50));
  const mode = opts.mode ?? "approval";
  const targetStatus = mode === "auto" ? "open" : "draft";

  // Candidate prospects: never suppressed/rejected (compliance); most promising
  // first. Oversample so we can drop those that already have an active task.
  const candidates = await db
    .select()
    .from(prospects)
    .where(and(
      eq(prospects.workspaceId, workspaceId),
      or(isNull(prospects.verificationStatus), ne(prospects.verificationStatus, "rejected")),
    ))
    .orderBy(desc(prospects.confidenceScore), desc(prospects.updatedAt))
    .limit(limit * 5);

  if (candidates.length === 0) return { ...EMPTY };

  // Which candidate prospects already have an active task, or had a suggestion
  // dismissed lately? Skip those: a dismissal is an answer.
  const dismissedSince = new Date(Date.now() - DISMISSED_SUGGESTION_DAYS * 86400000);
  const ids = candidates.map((p) => p.id);
  const existing = await db
    .select({ relatedId: tasks.relatedId })
    .from(tasks)
    .where(and(
      eq(tasks.workspaceId, workspaceId),
      eq(tasks.relatedType, "prospect"),
      inArray(tasks.relatedId, ids),
      or(
        inArray(tasks.status, activeTaskStatuses()),
        and(eq(tasks.source, "ai"), eq(tasks.status, "cancelled"), gte(tasks.updatedAt, dismissedSince)),
      ),
    ));
  const busy = new Set(existing.map((t) => t.relatedId));

  // Whose job it is: whoever pressed the button, else whoever looks after the
  // person. A draft nobody has yet becomes the approver's (tasks.approveDraft);
  // on Auto nobody approves, so it goes to whoever hears about unattended work.
  // Every task of the nightly run belonged to no one, and a rep sees only
  // their own (2026-12-31).
  const owners = opts.ownerUserId ? new Map<number, number>() : await prospectOwners(db, workspaceId, candidates.filter((p) => !busy.has(p.id)));
  const nobodys = opts.ownerUserId ?? (mode === "auto" ? await recordOwnerOrNotifyUser(workspaceId, null) : null);

  const result: AutopilotResult = { ...EMPTY };

  for (const p of candidates) {
    if (result.created >= limit) break;
    if (busy.has(p.id)) { result.skipped++; continue; }

    const name = `${p.firstName} ${p.lastName}`.trim();
    const prompt = `You are an autonomous SDR working outbound. Decide the SINGLE best next action to move this prospect toward booking a sales meeting. Be pragmatic; prefer low-friction touches when the relationship is cold. Return JSON only.

Prospect: ${name}, ${p.title ?? "unknown title"} at ${p.company ?? "unknown company"}
Industry: ${p.industry ?? "unknown"}
Seniority: ${p.seniority ?? "unknown"}
Fit/confidence score: ${p.confidenceScore ?? "unscored"}/100
Email on file: ${p.email ? "yes" : "no"}; LinkedIn on file: ${p.linkedinUrl ? "yes" : "no"}

Return: {
  "type": "call|manual_email|social_touch|follow_up|meeting_prep|generic_action",
  "title": "<short imperative task title, <=80 chars>",
  "priority": "low|normal|high|urgent",
  "dueInDays": <integer 0-14>,
  "reasoning": "<one sentence: why this action, now>",
  "confidence": <integer 0-100>
}`;

    try {
      const res = await invokeLLM({
        task: "suggestions",
        messages: [{ role: "user", content: prompt }],
        // outputSchema (not response_format) — the invokeLLM layer only forces
        // valid JSON for Anthropic via the json_schema path; response_format
        // json_object returns prose for Anthropic and JSON.parse would throw.
        outputSchema: {
          name: "next_action",
          schema: {
            type: "object",
            properties: {
              type: { type: "string", enum: [...ALLOWED_TYPES] },
              title: { type: "string" },
              priority: { type: "string", enum: [...ALLOWED_PRIORITIES] },
              dueInDays: { type: "integer" },
              reasoning: { type: "string" },
              confidence: { type: "integer" },
            },
            required: ["type", "title", "priority", "dueInDays", "reasoning", "confidence"],
          },
        },
        max_tokens: 300,
        workspaceId,
      });
      const parsed = JSON.parse(contentText(res.choices?.[0]?.message?.content) || "{}");

      const type = (ALLOWED_TYPES as readonly string[]).includes(parsed.type) ? parsed.type : "follow_up";
      const priority = (ALLOWED_PRIORITIES as readonly string[]).includes(parsed.priority) ? parsed.priority : "normal";
      const title = String(parsed.title ?? `Follow up with ${name}`).slice(0, 200) || `Follow up with ${name}`;
      const reasoning = String(parsed.reasoning ?? "").slice(0, 500);
      const confidence = Math.max(0, Math.min(100, Math.round(Number(parsed.confidence ?? 60)) || 60));
      const dueAt = new Date(Date.now() + clampDays(parsed.dueInDays) * 86400000);

      await db.insert(tasks).values({
        workspaceId,
        title,
        description: reasoning || null,
        type,
        priority,
        status: targetStatus,
        dueAt,
        ownerUserId: owners.get(p.id) ?? nobodys,
        relatedType: "prospect",
        relatedId: p.id,
        source: "ai",
        aiReasoning: reasoning || null,
        aiConfidence: confidence,
      } as never);

      result.created++;
      if (targetStatus === "open") result.live++; else result.drafts++;
      result.considered++;
      busy.add(p.id);
    } catch (e) {
      // best-effort: skip this candidate, keep the batch going
      result.considered++;
      console.error(`[TaskAutopilot] ws ${workspaceId} prospect ${p.id} failed:`, e);
    }
  }

  return result;
}

/** UTC start-of-day, for the per-workspace daily cap. */

/**
 * Cron entry: run the autopilot for every workspace whose mode != 'off'.
 * Respects the per-workspace daily cap (counts AI tasks created since UTC
 * midnight) and records `taskAutopilotLastRunAt`. One workspace failing never
 * blocks the others.
 */
export async function runTaskAutopilotAllWorkspaces(): Promise<{ workspaces: number; created: number }> {
  const db = await getDb();
  if (!db) return { workspaces: 0, created: 0 };

  const settingsRows = await db
    .select()
    .from(workspaceSettings)
    .where(ne(workspaceSettings.taskAutopilotMode, "off"));

  let workspaces = 0;
  let created = 0;

    const archivedWs = await archivedWorkspaceIds();
  for (const ws of settingsRows) {
    if (archivedWs.has(ws.workspaceId)) continue; // archived workspaces are frozen (2026-08-12)
    // The workspace's day, not UTC's (audit X1.4): the cap restarts at its midnight.
    const dayStart = await startOfWorkspaceDay(ws.workspaceId);
    const mode = ws.taskAutopilotMode as "approval" | "auto";
    const cap = ws.taskAutopilotDailyCap ?? 25;
    try {
      const [row] = await db
        .select({ n: sql<number>`count(*)` })
        .from(tasks)
        .where(and(
          eq(tasks.workspaceId, ws.workspaceId),
          eq(tasks.source, "ai"),
          gte(tasks.createdAt, dayStart),
        ));
      const createdToday = Number(row?.n ?? 0);
      // On Approve it also stops once two days' worth of drafts is waiting
      // for an answer (@shared/approvalQueue).
      const room = mode === "approval" ? approvalRoom(cap, await taskDraftsWaiting(db, ws.workspaceId)) : Infinity;
      const remaining = Math.min(cap - createdToday, room);
      if (remaining <= 0) {
        // Stamp BEFORE the cap-skip: hitting the daily cap is a run that
        // decided, not a run that failed — leaving lastRunAt stale made the
        // Autonomy Center read as "broken" every capped day (audit 2026-09-20).
        await db
          .update(workspaceSettings)
          .set({ taskAutopilotLastRunAt: new Date() })
          .where(eq(workspaceSettings.workspaceId, ws.workspaceId));
        continue;
      }

      const r = await generateTasksForWorkspace(ws.workspaceId, {
        mode,
        limit: Math.min(remaining, 15),
      });
      created += r.created;
      workspaces++;
      await db
        .update(workspaceSettings)
        .set({ taskAutopilotLastRunAt: new Date() })
        .where(eq(workspaceSettings.workspaceId, ws.workspaceId));
      if (r.created > 0) {
        console.log(`[TaskAutopilot] ws ${ws.workspaceId} (${mode}): +${r.created} tasks (${r.drafts} draft, ${r.live} live), ${r.skipped} skipped`);
      }
    } catch (e) {
      console.error(`[TaskAutopilot] ws ${ws.workspaceId} run failed:`, e);
    }
  }

  return { workspaces, created };
}
