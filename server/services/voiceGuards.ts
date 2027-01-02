/**
 * voiceGuards.ts — spend and abuse limits for the xAI voice agents.
 *
 * Every call an agent answers is billed to the workspace's own xAI key by the
 * minute. Before 2026-10-04 the only limit was a 30-minute timer per call, and
 * that timer was lost whenever the control socket dropped or the server
 * restarted, while the call itself carried on inside xAI (closing the socket
 * does not end a SIP call; only POST /realtime/calls/{id}/hangup does). Nothing
 * limited how many calls ran at once, or how often one number could ring.
 *
 * The limits are generous for a person calling back, tight for a
 * robo-dialer or a replayed webhook. Since 2026-10-06 an admin may raise the
 * workspace limits (Settings → Voice agents → Calling capacity), never past
 * the ceilings in shared/voiceCapacity.ts; the constants below are the defaults.
 */
import { and, eq, gte, inArray, isNull, lt, ne, or } from "drizzle-orm";
import { voiceCalls, workspaceSettings } from "../../drizzle/schema";
import { getDb } from "../db";
import { tryDecryptSecret } from "../_core/crypto";
import { linkedKey } from "./keyShares";
import { callCreds } from "./lentVoiceAgents";
import { namesOf } from "./lentMailboxes";
import { clampVoiceLimits, DEFAULT_VOICE_LIMITS, type VoiceLimits } from "@shared/voiceCapacity";

const XAI_API_BASE = "https://api.x.ai/v1";

/** Hard cap on one call; the bridge hangs up at this point. */
export const MAX_CALL_MS = 30 * 60 * 1000;
/** Calls one workspace's agents may hold at the same time (default). */
export const MAX_CONCURRENT_CALLS_PER_WORKSPACE = DEFAULT_VOICE_LIMITS.maxConcurrent;
/** Calls from one number, per workspace, in an hour, before we stop answering it. */
export const MAX_CALLS_PER_CALLER_PER_HOUR = 5;
/** Agent minutes per workspace in any rolling 24 hours (default). */
export const MAX_AGENT_MINUTES_PER_DAY = DEFAULT_VOICE_LIMITS.dailyMinutes;
/** A row still ringing/in progress after this lost its bridge (restart mid-call). */
export const STALE_CALL_MS = MAX_CALL_MS + 5 * 60 * 1000;

/** A call with a person that Plivo never reported the end of. TRANSFER_LIMIT_SEC (callTransfer.ts), and some. */
export const STALE_TRANSFER_MS = 2 * 60 * 60 * 1000 + 10 * 60 * 1000;

const LIVE = ["ringing", "in_progress"] as const;
/**
 * A call the dialer placed that Plivo has not reported on yet. It counts
 * toward calls at once, so a dialer starting several calls in one minute
 * cannot pass the limit; after this long without news it no longer does.
 */
export const QUEUED_COUNTS_MS = 2 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export type AdmissionRow = {
  status: string;
  startedAt: Date | string | null;
  durationSec: number | null;
  fromNumber: string | null;
  /** "dialing": a person has the call, so no agent does (callTransfer.ts). */
  transferStatus?: string | null;
  /** The agent's own seconds, when a person took over. */
  agentSec?: number | null;
};

export type Admission =
  | { ok: true }
  | { ok: false; code: "daily_budget" | "concurrency" | "repeat_caller"; reason: string };

const digits = (s: string | null | undefined) => String(s ?? "").replace(/\D/g, "");

/**
 * Whether to answer a new call, given the workspace's calls from the last day
 * (plus one call length, so a call still running from yesterday counts).
 * Pure, so the limits are tested without a database. `lender`: these are the
 * calls and limits of the workspace that lends the agent, by name.
 */
export function decideAdmission(rows: AdmissionRow[], from: string | null, nowMs = Date.now(), limits: VoiceLimits = DEFAULT_VOICE_LIMITS, lender: string | null = null): Admission {
  let usedSec = 0;
  let live = 0;
  let fromCaller = 0;
  const caller = digits(from);
  for (const r of rows) {
    const started = r.startedAt ? new Date(r.startedAt).getTime() : NaN;
    if (!Number.isFinite(started)) continue;
    const isLive = (LIVE as readonly string[]).includes(r.status) && nowMs - started < MAX_CALL_MS && r.transferStatus !== "dialing";
    if (isLive || (r.status === "queued" && nowMs - started < QUEUED_COUNTS_MS)) live++;
    if (nowMs - started < DAY_MS) {
      usedSec += r.agentSec ?? r.durationSec ?? (isLive ? Math.max(0, (nowMs - started) / 1000) : 0);
    }
    if (caller && nowMs - started < HOUR_MS && digits(r.fromNumber) === caller) fromCaller++;
  }
  if (usedSec >= limits.dailyMinutes * 60) {
    return { ok: false, code: "daily_budget", reason: `Not answered: ${lender ? `${lender}'s agents, this shared one included,` : "this workspace's agents"} have used their ${limits.dailyMinutes} minutes for the last 24 hours.` };
  }
  if (live >= limits.maxConcurrent) {
    return { ok: false, code: "concurrency", reason: `Not answered: ${live} agent calls were already in progress${lender ? ` on ${lender}'s phone account` : ""} (limit ${limits.maxConcurrent}).` };
  }
  if (fromCaller >= MAX_CALLS_PER_CALLER_PER_HOUR) {
    return { ok: false, code: "repeat_caller", reason: `Not answered: this number had already called ${fromCaller} times in the last hour.` };
  }
  return { ok: true };
}

/** The workspace's AI-call limits: an admin's settings, clamped to the ceilings. */
export async function workspaceVoiceLimits(workspaceId: number): Promise<VoiceLimits> {
  const db = await getDb();
  if (!db) return DEFAULT_VOICE_LIMITS;
  const [row] = await db
    .select({
      maxConcurrent: workspaceSettings.aiCallsMaxConcurrent,
      dialsPerMinute: workspaceSettings.aiCallsDialsPerMinute,
      dailyMinutes: workspaceSettings.aiCallsDailyMinutes,
    })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.workspaceId, workspaceId))
    .limit(1);
  return clampVoiceLimits(row);
}

/**
 * Reads the workspace's recent calls and limits, and decides. With an agent
 * another workspace lends (`via`), that one's limits have to allow the call as
 * well: its account pays for it (services/lentVoiceAgents).
 */
export async function admitInboundCall(workspaceId: number, from: string | null, nowMs = Date.now(), limits?: VoiceLimits, via: number | null = null): Promise<Admission> {
  const here = await admittedBy(workspaceId, from, nowMs, limits, null);
  if (!here.ok || via == null) return here;
  return admittedBy(via, from, nowMs, undefined, (await namesOf([via])).get(via) ?? "the lender");
}

/** One workspace's say. Its calls are those it made or answered, and those other workspaces' shared agents carried over its account. */
async function admittedBy(workspaceId: number, from: string | null, nowMs: number, limits: VoiceLimits | undefined, lender: string | null): Promise<Admission> {
  const db = await getDb();
  if (!db) return { ok: false, code: "concurrency", reason: "Not answered: database unavailable." };
  const effective = limits ?? (await workspaceVoiceLimits(workspaceId));
  const rows = await db
    .select({
      status: voiceCalls.status,
      startedAt: voiceCalls.startedAt,
      durationSec: voiceCalls.durationSec,
      fromNumber: voiceCalls.fromNumber,
      transferStatus: voiceCalls.transferStatus,
      agentSec: voiceCalls.agentSec,
    })
    .from(voiceCalls)
    .where(and(or(eq(voiceCalls.workspaceId, workspaceId), eq(voiceCalls.viaWorkspaceId, workspaceId)), gte(voiceCalls.startedAt, new Date(nowMs - DAY_MS - MAX_CALL_MS))));
  return decideAdmission(rows, from, nowMs, effective, lender);
}

/** Ends a call inside xAI. Best effort: ending an already-ended call is harmless. */
export async function hangupXaiCall(apiKey: string, xaiCallId: string): Promise<void> {
  if (!apiKey || !xaiCallId) return;
  await fetch(`${XAI_API_BASE}/realtime/calls/${encodeURIComponent(xaiCallId)}/hangup`, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` },
  }).catch(() => {});
}

/** The workspace's xAI key, or "" when none is configured. */
export async function workspaceXaiKey(workspaceId: number): Promise<string> {
  const db = await getDb();
  if (!db) return "";
  const [row] = await db
    .select({ enc: workspaceSettings.xaiApiKeyEnc })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.workspaceId, workspaceId))
    .limit(1);
  // Its own key, or one another workspace lends it (services/keyShares).
  return tryDecryptSecret(row?.enc) || (await linkedKey(workspaceId, "xai"));
}

/**
 * Calls whose bridge was lost (the server restarted mid-call): still marked
 * ringing/in progress long after the per-call cap. Hang them up in xAI, so
 * they stop billing, and close the row. Runs every 5 minutes.
 */
export async function sweepStaleVoiceCalls(nowMs = Date.now()): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const stale = await db
    .select({ id: voiceCalls.id, workspaceId: voiceCalls.workspaceId, xaiCallId: voiceCalls.xaiCallId, outcome: voiceCalls.outcome, provider: voiceCalls.provider, viaWorkspaceId: voiceCalls.viaWorkspaceId, plivoCallUuid: voiceCalls.plivoCallUuid, transferStatus: voiceCalls.transferStatus })
    .from(voiceCalls)
    // "queued" too: a Plivo call the dialer placed whose callbacks never came.
    .where(and(
      inArray(voiceCalls.status, [...LIVE, "queued"]),
      or(
        // The agent's clock starts again when it goes back on after a missed handover.
        and(isNull(voiceCalls.transferStatus), lt(voiceCalls.startedAt, new Date(nowMs - STALE_CALL_MS))),
        and(ne(voiceCalls.transferStatus, "dialing"), lt(voiceCalls.transferAt, new Date(nowMs - STALE_CALL_MS))),
        // With a person: they may talk for as long as the transfer allows.
        and(eq(voiceCalls.transferStatus, "dialing"), lt(voiceCalls.transferAt, new Date(nowMs - STALE_TRANSFER_MS))),
      ),
    ))
    .limit(100);
  for (const row of stale) {
    if (row.provider === "plivo") {
      const { hangupCall } = await import("./plivo");
      const creds = await callCreds(row);
      if (creds) await hangupCall(creds, row.plivoCallUuid);
    } else if (row.xaiCallId) {
      await hangupXaiCall(await workspaceXaiKey(row.workspaceId), row.xaiCallId);
    }
    if (row.transferStatus === "dialing") {
      const { settleTransfer } = await import("./voiceRelay");
      await settleTransfer(row.id, true).catch((e) => console.error("[VoiceGuards] transfer not settled:", e));
      continue;
    }
    const note = "Velocity lost track of this call (most likely a server restart mid-call); the safety sweep hung it up.";
    await db
      .update(voiceCalls)
      .set({ status: "failed", outcome: [row.outcome, note].filter(Boolean).join("\n\n").slice(0, 8000), endedAt: new Date(nowMs) })
      .where(eq(voiceCalls.id, row.id));
    // A message taken before the line was lost still reaches the team.
    const { fileCallMessage } = await import("./callMessage");
    await fileCallMessage(row.id, nowMs).catch((e) => console.error("[VoiceGuards] message not filed:", e));
    if (row.provider === "plivo") {
      const { finishRequestForCall } = await import("./voiceRelay");
      await finishRequestForCall(row.id).catch(() => {});
    }
  }
  return stale.length;
}
