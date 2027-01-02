/**
 * voiceAgents.ts — Grok (xAI) voice agents for automated phone outreach and
 * team-member call-backs.
 *
 * Vendor surface (docs.x.ai → model-capabilities/audio/voice-agent):
 *   - Auth: `Authorization: Bearer <XAI_API_KEY>` (workspace BYOK, AES-GCM
 *     encrypted in workspace_settings.xaiApiKeyEnc — same pattern as the
 *     Anthropic/OpenAI/Gemini keys in aiCredentials.ts).
 *   - Voices list: GET https://api.x.ai/v1/tts/voices — doubles as the live
 *     key-verification ping (no audio is billed).
 *   - Realtime WS: wss://api.x.ai/v1/realtime?model=… (control plane; the SIP
 *     leg carries the audio for phone calls).
 *   - Inbound SIP call-backs: xAI POSTs `realtime.call.incoming` to our
 *     webhook (server/voiceWebhook.ts) with a call_id; answering means opening
 *     the WS with that call_id and sending session.update + response.create —
 *     that answer-bridge is the next build unit (needs a ws client dep).
 *
 * Permissions: admins manage everything. A non-admin member may create/edit/
 * delete ONLY their own callback_receptionist agent (ownerUserId = self) —
 * "team members receive call backs; the agent answers on their behalf".
 *
 * An agent another workspace lends this one (services/lentVoiceAgents) is
 * listed and called with like any other. Here its admins change what it says
 * and pause their own use; its numbers, purpose and model are the lender's.
 */
import { TRPCError } from "@trpc/server";
import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { z } from "zod";
import { users, voiceAgents, voiceCalls, workspaceSettings } from "../../drizzle/schema";
import { getDb } from "../db";
import { encryptSecret, maskSecret, tryDecryptSecret } from "../_core/crypto";
import { linkedKey, sharedFromName } from "../services/keyShares";
import { roleRank } from "../_core/workspace";
import { router } from "../_core/trpc";
import { adminWsProcedure, workspaceProcedure } from "../_core/workspace";
import { recordAudit } from "../audit";
import { assertOwnerInWorkspace } from "../services/foreignIds";
import { assignNumber, ensureApplication, getAccount, listNumbers, plivoCreds } from "../services/plivo";
import {
  agentNumbers,
  clampVoiceLimits,
  DEFAULT_VOICE_LIMITS,
  MAX_CALLS_PER_NUMBER_PER_DAY,
  MAX_NUMBERS_PER_AGENT,
  numberFields,
  VOICE_LIMIT_CEILINGS,
} from "@shared/voiceCapacity";
import { checkedTransferNumber } from "../services/callTransfer";
import { agentNames, agentShareOf, agentShares, agentSharingOf, borrowedAgentPart, changeBorrowedAgent, endAgentShare, endAgentSharesOf, keepAgentsInStep, switchBorrowedAgent, useLendersWords, voiceKeyVia } from "../services/lentVoiceAgents";
import { namesOf } from "../services/lentMailboxes";
import { formatPhone } from "@shared/phoneFormat";
import { OUTCOME_MAX } from "@shared/callInsights";

export const XAI_API_BASE = "https://api.x.ai/v1";
// Pinned by name (owner 2026-10-04: "Go with Think Fast 2.0"). grok-voice-latest
// is an alias for it today, but xAI can move an alias; a pinned name cannot.
export const DEFAULT_VOICE_MODEL = "grok-voice-think-fast-2.0";
/** Documented built-in voices — fallback when no key is configured yet. */
const BUILTIN_VOICES = ["eve", "ara", "rex", "sal", "leo"];

async function getXaiKey(workspaceId: number): Promise<string> {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  const [row] = await db
    .select({ enc: workspaceSettings.xaiApiKeyEnc })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.workspaceId, workspaceId))
    .limit(1);
  // Its own key, or one another workspace lends it (services/keyShares).
  return tryDecryptSecret(row?.enc) || (await linkedKey(workspaceId, "xai"));
}

/** The workspaces that lend this one a voice agent. */
const lendersOf = async (workspaceId: number) =>
  Array.from(new Set((await agentShares()).filter((s) => s.targetWorkspaceId === workspaceId).map((s) => s.ownerWorkspaceId)));

/** The share behind a borrowed agent of this workspace's, with the lender's name; null when the agent is its own. */
async function borrowedHere(workspaceId: number, agentId: number) {
  const share = await agentShareOf(agentId);
  if (!share) return null;
  if (share.targetWorkspaceId !== workspaceId) throw new TRPCError({ code: "NOT_FOUND" });
  return { share, lender: (await namesOf([share.ownerWorkspaceId])).get(share.ownerWorkspaceId) ?? "Another workspace" };
}

async function requireDb() {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  return db;
}

function isAdmin(role: string): boolean {
  return roleRank(role as never) >= roleRank("admin");
}

// NO .default() on the fields, deliberately: update takes agentFields.partial(),
// and in Zod 4 .partial() still fills a default in. With defaults here, saving a
// paused agent from its form (which sends no status) switched it back on, and
// the Active switch (which sends only status) reset voice and model (audit N4,
// the same trap sendingAccounts.ts already documents). Defaults live on create.
const agentFields = z.object({
  name: z.string().min(1).max(120),
  purpose: z.enum(["outbound_outreach", "callback_receptionist"]),
  ownerUserId: z.number().int().nullable().optional(),
  voice: z.string().min(1).max(40),
  model: z.string().min(1).max(64),
  instructions: z.string().max(8000).nullable().optional(),
  phoneNumber: z.string().max(32).nullable().optional(),
  /** Webhook signing secret from the xAI console number registration (shown once there). */
  sipWebhookSecret: z.string().max(200).nullable().optional(),
  languageHint: z.string().max(16).nullable().optional(),
  status: z.enum(["active", "paused"]),
  /** Questions an outreach agent works into the call, one at a time (2026-10-06). */
  discoveryQuestions: z.array(z.string().max(200)).max(8).optional(),
  /** A person's phone for calls that need one (2026-12-29). Admins only: the workspace pays for the call. */
  transferNumber: z.string().max(40).nullable().optional(),
  transferAnyTime: z.boolean().optional(),
});
const agentInput = agentFields.extend({
  voice: agentFields.shape.voice.default("eve"),
  model: agentFields.shape.model.default(DEFAULT_VOICE_MODEL),
  status: agentFields.shape.status.default("active"),
});

const cleanQuestions = (qs: string[] | undefined) => (qs ?? []).map((q) => q.trim()).filter(Boolean).slice(0, 8);

/** The transfer fields to store, checked. Members cannot change them: a call put through is the workspace's to pay for. */
export async function transferPatch(
  workspaceId: number,
  role: string,
  input: { transferNumber?: string | null; transferAnyTime?: boolean },
): Promise<{ transferNumber?: string | null; transferAnyTime?: boolean }> {
  if (input.transferNumber === undefined && input.transferAnyTime === undefined) return {};
  if (!isAdmin(role)) throw new TRPCError({ code: "FORBIDDEN", message: "Only admins can change where calls are put through." });
  const patch: { transferNumber?: string | null; transferAnyTime?: boolean } = {};
  if (input.transferNumber !== undefined) {
    const db = await requireDb();
    const agents = await db.select().from(voiceAgents).where(eq(voiceAgents.workspaceId, workspaceId));
    try {
      patch.transferNumber = checkedTransferNumber(input.transferNumber, agents);
    } catch (e) {
      throw new TRPCError({ code: "BAD_REQUEST", message: (e as Error).message });
    }
  }
  if (input.transferAnyTime !== undefined) patch.transferAnyTime = input.transferAnyTime;
  return patch;
}

/** Non-admins may only manage their own callback agent. Throws otherwise. */
function assertCanManage(role: string, userId: number, agent: { purpose: string; ownerUserId: number | null }) {
  if (isAdmin(role)) return;
  if (agent.purpose === "callback_receptionist" && agent.ownerUserId === userId) return;
  throw new TRPCError({
    code: "FORBIDDEN",
    message: "Only admins can manage this agent (members may manage their own call-back agent).",
  });
}

export const voiceAgentsRouter = router({
  /* ── workspace xAI credential ─────────────────────────────────────────── */

  getSettings: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
    const [row] = await db
      .select({ enc: workspaceSettings.xaiApiKeyEnc, model: workspaceSettings.xaiVoiceModel })
      .from(workspaceSettings)
      .where(eq(workspaceSettings.workspaceId, ctx.workspace.id))
      .limit(1);
    const key = tryDecryptSecret(row?.enc);
    // A lent key is in use but never shown here, not even its tail.
    const sharedFrom = key ? null : await sharedFromName(ctx.workspace.id, "xai");
    return {
      configured: key.length > 0 || !!sharedFrom,
      masked: maskSecret(key),
      sharedFrom,
      model: row?.model ?? DEFAULT_VOICE_MODEL,
    };
  }),

  saveSettings: adminWsProcedure
    .input(z.object({ apiKey: z.string().optional(), model: z.string().max(64).optional() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      // ensure the settings row exists (same guard as aiCredentials)
      const existing = await db
        .select({ workspaceId: workspaceSettings.workspaceId })
        .from(workspaceSettings)
        .where(eq(workspaceSettings.workspaceId, ctx.workspace.id))
        .limit(1);
      if (existing.length === 0) await db.insert(workspaceSettings).values({ workspaceId: ctx.workspace.id });

      const updates: Record<string, string | null> = {};
      if (input.apiKey !== undefined) updates.xaiApiKeyEnc = input.apiKey === "" ? null : encryptSecret(input.apiKey);
      if (input.model !== undefined) updates.xaiVoiceModel = input.model === "" ? null : input.model;
      if (Object.keys(updates).length > 0) {
        await db.update(workspaceSettings).set(updates).where(eq(workspaceSettings.workspaceId, ctx.workspace.id));
      }
      return { ok: true };
    }),

  /* ── Plivo telephony (owner 2026-10-04) ──────────────────────────────── */

  plivoStatus: workspaceProcedure.query(async ({ ctx }) => {
    const db = await requireDb();
    const [row] = await db
      .select({
        authId: workspaceSettings.plivoAuthId,
        enc: workspaceSettings.plivoAuthTokenEnc,
        appId: workspaceSettings.plivoAppId,
        aiCallsPausedAt: workspaceSettings.aiCallsPausedAt,
        maxConcurrent: workspaceSettings.aiCallsMaxConcurrent,
        dialsPerMinute: workspaceSettings.aiCallsDialsPerMinute,
        dailyMinutes: workspaceSettings.aiCallsDailyMinutes,
      })
      .from(workspaceSettings)
      .where(eq(workspaceSettings.workspaceId, ctx.workspace.id))
      .limit(1);
    const token = tryDecryptSecret(row?.enc);
    return {
      configured: !!row?.authId && !!token,
      authId: row?.authId ?? null,
      tokenMasked: maskSecret(token),
      appConnected: !!row?.appId,
      aiCallsPausedAt: row?.aiCallsPausedAt ?? null,
      // Calling capacity (2026-10-06).
      limits: clampVoiceLimits(row),
      defaults: DEFAULT_VOICE_LIMITS,
      ceilings: VOICE_LIMIT_CEILINGS,
      perNumberPerDay: MAX_CALLS_PER_NUMBER_PER_DAY,
    };
  }),

  /**
   * Calling capacity (owner ask 2026-10-06: "make more outbound calls from a
   * particular workspace"): calls at once, new calls a minute, agent minutes
   * a day. Admins only, never past the ceilings, and audited: these limits
   * are what keeps a mistake from running up the xAI and Plivo bills.
   */
  setAiCallLimits: adminWsProcedure
    .input(z.object({
      maxConcurrent: z.number().int().min(1).max(VOICE_LIMIT_CEILINGS.maxConcurrent),
      dialsPerMinute: z.number().int().min(1).max(VOICE_LIMIT_CEILINGS.dialsPerMinute),
      dailyMinutes: z.number().int().min(1).max(VOICE_LIMIT_CEILINGS.dailyMinutes),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await requireDb();
      const [before] = await db.select({
        maxConcurrent: workspaceSettings.aiCallsMaxConcurrent,
        dialsPerMinute: workspaceSettings.aiCallsDialsPerMinute,
        dailyMinutes: workspaceSettings.aiCallsDailyMinutes,
      }).from(workspaceSettings).where(eq(workspaceSettings.workspaceId, ctx.workspace.id)).limit(1);
      if (!before) await db.insert(workspaceSettings).values({ workspaceId: ctx.workspace.id });
      const limits = clampVoiceLimits(input);
      await db.update(workspaceSettings).set({
        aiCallsMaxConcurrent: limits.maxConcurrent,
        aiCallsDialsPerMinute: limits.dialsPerMinute,
        aiCallsDailyMinutes: limits.dailyMinutes,
      }).where(eq(workspaceSettings.workspaceId, ctx.workspace.id));
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "ai_call_limits", entityId: null, before: clampVoiceLimits(before), after: limits });
      return { ok: true, limits };
    }),

  /**
   * AI calls' own switch (owner ask 2026-10-05): while paused, approved calls
   * wait instead of dialing. Calls to an agent's number are still answered.
   * Separate from Pause all outbound, which holds automated email.
   */
  setAiCallsPaused: adminWsProcedure
    .input(z.object({ paused: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const db = await requireDb();
      const existing = await db.select({ w: workspaceSettings.workspaceId }).from(workspaceSettings)
        .where(eq(workspaceSettings.workspaceId, ctx.workspace.id)).limit(1);
      if (!existing.length) await db.insert(workspaceSettings).values({ workspaceId: ctx.workspace.id });
      await db.update(workspaceSettings).set({ aiCallsPausedAt: input.paused ? new Date() : null })
        .where(eq(workspaceSettings.workspaceId, ctx.workspace.id));
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "ai_calls_switch", entityId: null, after: { paused: input.paused } });
      return { ok: true, paused: input.paused };
    }),

  savePlivo: adminWsProcedure
    .input(z.object({ authId: z.string().max(64).optional(), authToken: z.string().max(200).optional() }))
    .mutation(async ({ ctx, input }) => {
      const db = await requireDb();
      const existing = await db.select({ workspaceId: workspaceSettings.workspaceId }).from(workspaceSettings)
        .where(eq(workspaceSettings.workspaceId, ctx.workspace.id)).limit(1);
      if (existing.length === 0) await db.insert(workspaceSettings).values({ workspaceId: ctx.workspace.id });
      const updates: Record<string, string | null> = {};
      if (input.authId !== undefined) {
        const id = input.authId.trim();
        if (id && !/^[A-Za-z0-9]{8,64}$/.test(id)) throw new TRPCError({ code: "BAD_REQUEST", message: "That does not look like a Plivo Auth ID." });
        updates.plivoAuthId = id || null;
        // A different account: the application belongs to the old one.
        updates.plivoAppId = null;
      }
      if (input.authToken !== undefined) updates.plivoAuthTokenEnc = input.authToken.trim() ? encryptSecret(input.authToken.trim()) : null;
      if (Object.keys(updates).length) {
        await db.update(workspaceSettings).set(updates).where(eq(workspaceSettings.workspaceId, ctx.workspace.id));
      }
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "plivo_connection", entityId: null, after: { authId: input.authId !== undefined, authToken: input.authToken !== undefined ? "changed" : "unchanged" } });
      return { ok: true };
    }),

  testPlivo: adminWsProcedure.mutation(async ({ ctx }) => {
    const creds = await plivoCreds(ctx.workspace.id);
    if (!creds) throw new TRPCError({ code: "BAD_REQUEST", message: "Add the Plivo Auth ID and Auth Token first." });
    try {
      const acct = await getAccount(creds);
      const numbers = await listNumbers(creds);
      return { ok: true, accountName: acct.name ?? null, credits: acct.cash_credits ?? null, numbers: numbers.length };
    } catch (e) {
      throw new TRPCError({ code: "BAD_REQUEST", message: e instanceof Error ? e.message : String(e) });
    }
  }),

  plivoNumbers: adminWsProcedure.query(async ({ ctx }) => {
    const creds = await plivoCreds(ctx.workspace.id);
    if (!creds) return [];
    try {
      return (await listNumbers(creds)).filter((n) => n.voiceEnabled);
    } catch {
      return [];
    }
  }),

  /**
   * The agent's Plivo numbers, main number first (several per agent since
   * 2026-10-06, so a workspace can make more calls: each number places up to
   * MAX_CALLS_PER_NUMBER_PER_DAY). Velocity points each new number at the
   * workspace's Plivo application and takes it off any other agent: one agent
   * answers each number. An empty list takes them all off this agent.
   */
  setPlivoNumbers: adminWsProcedure
    .input(z.object({ agentId: z.number().int(), numbers: z.array(z.string().max(32)).max(MAX_NUMBERS_PER_AGENT) }))
    .mutation(async ({ ctx, input }) => {
      const db = await requireDb();
      const [agent] = await db.select().from(voiceAgents)
        .where(and(eq(voiceAgents.id, input.agentId), eq(voiceAgents.workspaceId, ctx.workspace.id))).limit(1);
      if (!agent) throw new TRPCError({ code: "NOT_FOUND" });
      const borrowed = await borrowedHere(ctx.workspace.id, agent.id);
      if (borrowed) throw new TRPCError({ code: "FORBIDDEN", message: `${borrowed.lender} shares this agent, so its numbers are set there.` });
      const before = agentNumbers(agent);
      const want = agentNumbers({ plivoExtraNumbers: input.numbers });
      if (!want.length) {
        await db.update(voiceAgents).set(numberFields([])).where(eq(voiceAgents.id, agent.id));
        await keepAgentsInStep(ctx.workspace.id);
        await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "voice_agent", entityId: agent.id, before: { plivoNumbers: before }, after: { plivoNumbers: [] } });
        return { ok: true, numbers: [] as string[] };
      }
      const creds = await plivoCreds(ctx.workspace.id);
      if (!creds) throw new TRPCError({ code: "BAD_REQUEST", message: "Connect Plivo first." });
      const digitsOf = (n: string) => n.replace(/\D/g, "");
      try {
        const owned = new Map((await listNumbers(creds)).map((n) => [digitsOf(n.number), n.number]));
        const numbers = want.map((n) => {
          const o = owned.get(digitsOf(n));
          if (!o) throw new TRPCError({ code: "BAD_REQUEST", message: `${formatPhone(n)} is not on this Plivo account.` });
          return o;
        });
        const [s] = await db.select({ appId: workspaceSettings.plivoAppId }).from(workspaceSettings)
          .where(eq(workspaceSettings.workspaceId, ctx.workspace.id)).limit(1);
        const appId = await ensureApplication(ctx.workspace.id, creds, s?.appId ?? null);
        if (appId !== s?.appId) {
          await db.update(workspaceSettings).set({ plivoAppId: appId }).where(eq(workspaceSettings.workspaceId, ctx.workspace.id));
        }
        const had = new Set(before.map(digitsOf));
        for (const n of numbers) if (!had.has(digitsOf(n))) await assignNumber(creds, n, appId);
        // One agent per number: it would otherwise be unclear who answers.
        const taking = new Set(numbers.map(digitsOf));
        // A borrowed agent's numbers are on its lender's account, and stay its lender's.
        const lent = new Set((await agentShares()).map((s) => s.targetAgentId));
        const others = (await db.select().from(voiceAgents)
          .where(and(eq(voiceAgents.workspaceId, ctx.workspace.id), ne(voiceAgents.id, agent.id)))).filter((o) => !lent.has(o.id));
        for (const o of others) {
          const theirs = agentNumbers(o);
          const kept = theirs.filter((n) => !taking.has(digitsOf(n)));
          if (kept.length !== theirs.length) {
            await db.update(voiceAgents).set(numberFields(kept)).where(and(eq(voiceAgents.id, o.id), eq(voiceAgents.workspaceId, ctx.workspace.id)));
          }
        }
        await db.update(voiceAgents).set(numberFields(numbers)).where(eq(voiceAgents.id, agent.id));
        await keepAgentsInStep(ctx.workspace.id);
        await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "voice_agent", entityId: agent.id, before: { plivoNumbers: before }, after: { plivoNumbers: numbers } });
        return { ok: true, numbers };
      } catch (e) {
        if (e instanceof TRPCError) throw e;
        throw new TRPCError({ code: "BAD_REQUEST", message: e instanceof Error ? e.message : String(e) });
      }
    }),

  /** Live key verification — GET /v1/tts/voices with the stored key. */
  testKey: adminWsProcedure.mutation(async ({ ctx }) => {
    const key = await getXaiKey(ctx.workspace.id);
    if (!key) throw new TRPCError({ code: "BAD_REQUEST", message: "No xAI API key configured" });
    const start = Date.now();
    let res: Response;
    try {
      res = await fetch(`${XAI_API_BASE}/tts/voices`, { headers: { Authorization: `Bearer ${key}` } });
    } catch (e) {
      throw new TRPCError({ code: "BAD_REQUEST", message: `Could not reach api.x.ai: ${e instanceof Error ? e.message : String(e)}` });
    }
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new TRPCError({ code: "BAD_REQUEST", message: `xAI rejected the key (HTTP ${res.status})${body ? `: ${body.slice(0, 200)}` : ""}` });
    }
    const data: unknown = await res.json().catch(() => null);
    const voices = Array.isArray(data) ? data : Array.isArray((data as any)?.voices) ? (data as any).voices : [];
    return { ok: true, voiceCount: voices.length, latencyMs: Date.now() - start };
  }),

  /** Voice options for the agent form — live from xAI when a key exists. */
  listVoices: workspaceProcedure.query(async ({ ctx }) => {
    // With no key of its own, the voices of the account its borrowed agents speak with.
    const key = (await getXaiKey(ctx.workspace.id)) || (await voiceKeyVia((await lendersOf(ctx.workspace.id))[0]));
    if (key) {
      try {
        const res = await fetch(`${XAI_API_BASE}/tts/voices`, { headers: { Authorization: `Bearer ${key}` } });
        if (res.ok) {
          const data: unknown = await res.json();
          const raw = Array.isArray(data) ? data : Array.isArray((data as any)?.voices) ? (data as any).voices : [];
          const names = raw
            .map((v: any) => (typeof v === "string" ? v : v?.name ?? v?.id ?? v?.voice_id))
            .filter((v: unknown): v is string => typeof v === "string" && v.length > 0);
          if (names.length > 0) return { voices: names, live: true };
        }
      } catch {
        /* fall through to builtin list */
      }
    }
    return { voices: BUILTIN_VOICES, live: false };
  }),

  /* ── agents CRUD ──────────────────────────────────────────────────────── */

  list: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
    const agents = await db
      .select()
      .from(voiceAgents)
      .where(eq(voiceAgents.workspaceId, ctx.workspace.id))
      .orderBy(voiceAgents.id);
    // resolve owner names for "answers on behalf of" display
    const ownerIds = [...new Set(agents.map((a) => a.ownerUserId).filter((v): v is number => v != null))];
    const owners = ownerIds.length
      ? await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, ownerIds))
      : [];
    const ownerById = new Map(owners.map((o) => [o.id, o]));
    const sharing = await agentSharingOf(ctx.workspace.id);
    return agents.map((a) => ({
      ...a,
      // never expose the webhook secret; report presence only
      sipWebhookSecretEnc: undefined,
      hasWebhookSecret: !!a.sipWebhookSecretEnc,
      /** The workspace that lends this agent, by name; null when it is this one's own. */
      sharedBy: sharing.from.get(a.id)?.name ?? null,
      /** The workspaces it is lent to, by name. */
      sharedWith: sharing.to.get(a.id) ?? [],
      /** A borrowed agent whose words were changed here: changes its lender makes to them no longer come over. */
      ownWords: sharing.from.get(a.id)?.ownWords ?? false,
      /** What a borrowed agent is told to say names its lender, while it speaks for this workspace. */
      namesLender: sharing.from.has(a.id) && agentNames(a, sharing.from.get(a.id)!.name),
      owner: a.ownerUserId != null ? (ownerById.get(a.ownerUserId) ?? null) : null,
      canManage:
        isAdmin(ctx.member.role) ||
        (a.purpose === "callback_receptionist" && a.ownerUserId === ctx.user.id),
    }));
  }),

  create: workspaceProcedure.input(agentInput).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
    const ownerUserId =
      input.purpose === "callback_receptionist"
        ? (input.ownerUserId ?? ctx.user.id)
        : (input.ownerUserId ?? null);
    assertCanManage(ctx.member.role, ctx.user.id, { purpose: input.purpose, ownerUserId });
    // The agent answers in its owner's name and books on their calendar, so
    // the owner is someone working here (audit 2026-10-20, G68): any user id
    // was accepted, another workspace's people and leavers included.
    await assertOwnerInWorkspace(ctx.workspace.id, ownerUserId);
    const transfer = await transferPatch(ctx.workspace.id, ctx.member.role, input);
    const r = await db.insert(voiceAgents).values({
      ...transfer,
      workspaceId: ctx.workspace.id,
      ownerUserId,
      name: input.name.trim(),
      purpose: input.purpose,
      voice: input.voice.trim(),
      model: input.model.trim(),
      instructions: input.instructions?.trim() || null,
      phoneNumber: input.phoneNumber?.trim() || null,
      sipWebhookSecretEnc: input.sipWebhookSecret ? encryptSecret(input.sipWebhookSecret) : null,
      languageHint: input.languageHint?.trim() || null,
      status: input.status,
      discoveryQuestions: cleanQuestions(input.discoveryQuestions),
    });
    // mysql2 answers an insert with [ResultSetHeader, fields]: the id is on the
    // first element. Reading it off the array returned 0, and the form's follow-up
    // Plivo-number save (skipped on a falsy id) never ran for a new agent (N4).
    return { id: Number((r as unknown as { insertId?: number }[])[0]?.insertId ?? 0) };
  }),

  update: workspaceProcedure
    .input(agentFields.partial().extend({ id: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const [agent] = await db
        .select()
        .from(voiceAgents)
        .where(and(eq(voiceAgents.id, input.id), eq(voiceAgents.workspaceId, ctx.workspace.id)))
        .limit(1);
      if (!agent) throw new TRPCError({ code: "NOT_FOUND" });
      assertCanManage(ctx.member.role, ctx.user.id, agent);
      // a member cannot re-purpose their callback agent into a workspace outreach agent
      if (!isAdmin(ctx.member.role) && input.purpose === "outbound_outreach") {
        throw new TRPCError({ code: "FORBIDDEN", message: "Only admins can configure outreach agents" });
      }
      const patch: Record<string, unknown> = {};
      if (input.name !== undefined) patch.name = input.name.trim();
      if (input.purpose !== undefined) patch.purpose = input.purpose;
      if (input.ownerUserId !== undefined) {
        const effectivePurpose = input.purpose ?? agent.purpose;
        // A callback agent always has an owner — null from the picker means "me".
        patch.ownerUserId = !isAdmin(ctx.member.role)
          ? agent.ownerUserId
          : effectivePurpose === "callback_receptionist"
            ? (input.ownerUserId ?? ctx.user.id)
            : input.ownerUserId;
        // Same rule as create (G68): a new owner works here.
        if (patch.ownerUserId !== agent.ownerUserId) await assertOwnerInWorkspace(ctx.workspace.id, patch.ownerUserId as number | null);
      }
      if (input.voice !== undefined) patch.voice = input.voice.trim();
      if (input.model !== undefined) patch.model = input.model.trim();
      if (input.instructions !== undefined) patch.instructions = input.instructions?.trim() || null;
      if (input.phoneNumber !== undefined) patch.phoneNumber = input.phoneNumber?.trim() || null;
      if (input.sipWebhookSecret !== undefined) {
        patch.sipWebhookSecretEnc = input.sipWebhookSecret ? encryptSecret(input.sipWebhookSecret) : null;
      }
      if (input.languageHint !== undefined) patch.languageHint = input.languageHint?.trim() || null;
      if (input.discoveryQuestions !== undefined) patch.discoveryQuestions = cleanQuestions(input.discoveryQuestions);
      const transfer = await transferPatch(ctx.workspace.id, ctx.member.role, input);
      Object.assign(patch, transfer);
      const borrowed = await borrowedHere(ctx.workspace.id, agent.id);
      if (borrowed) {
        // Another workspace's agent: what it says here, and whether it calls here.
        await changeBorrowedAgent(borrowed.share, borrowedAgentPart(agent, patch, borrowed.lender));
        if (input.status !== undefined && input.status !== agent.status) await switchBorrowedAgent(borrowed.share, input.status === "active");
      } else {
        if (input.status !== undefined) patch.status = input.status;
        if (patch.purpose === "callback_receptionist" && agent.purpose !== "callback_receptionist") {
          const with_ = (await agentSharingOf(ctx.workspace.id)).to.get(agent.id) ?? [];
          if (with_.length) throw new TRPCError({ code: "BAD_REQUEST", message: `${agent.name} is shared with ${with_.join(", ")}, and a call-back agent places no calls. Stop sharing it first (Settings → Sharing).` });
        }
        if (Object.keys(patch).length > 0) {
          await db.update(voiceAgents).set(patch).where(eq(voiceAgents.id, agent.id));
          await keepAgentsInStep(ctx.workspace.id);
        }
      }
      if (transfer.transferNumber !== undefined && transfer.transferNumber !== agent.transferNumber) {
        await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "voice_agent", entityId: agent.id, before: { transferNumber: agent.transferNumber }, after: { transferNumber: transfer.transferNumber } });
      }
      return { ok: true };
    }),

  /** A borrowed agent says what its lender tells it to again, and keeps up with changes made there. */
  useSharedWords: adminWsProcedure.input(z.object({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
    const borrowed = await borrowedHere(ctx.workspace.id, input.id);
    if (!borrowed) throw new TRPCError({ code: "NOT_FOUND", message: "No other workspace shares this agent." });
    await useLendersWords(borrowed.share);
    await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "voice_agent", entityId: input.id, after: { wordsFrom: borrowed.lender } });
    return { ok: true };
  }),

  remove: workspaceProcedure.input(z.object({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
    const [agent] = await db
      .select()
      .from(voiceAgents)
      .where(and(eq(voiceAgents.id, input.id), eq(voiceAgents.workspaceId, ctx.workspace.id)))
      .limit(1);
    if (!agent) throw new TRPCError({ code: "NOT_FOUND" });
    assertCanManage(ctx.member.role, ctx.user.id, agent);
    const borrowed = await borrowedHere(ctx.workspace.id, agent.id);
    if (borrowed) {
      // It is another workspace's agent: this one stops using it.
      await endAgentShare(borrowed.share);
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "voice_agent_share", entityId: borrowed.share.ownerWorkspaceId, after: { sharedFrom: borrowed.lender, agents: [agent.name], stopped: true } });
      await recordAudit({ workspaceId: borrowed.share.ownerWorkspaceId, actorUserId: ctx.user.id, action: "update", entityType: "voice_agent_share", entityId: ctx.workspace.id, after: { sharedWith: ctx.workspace.name, agentIds: [borrowed.share.ownerAgentId], stopped: true } });
      return { ok: true };
    }
    // Whoever borrows it loses it with the agent.
    await endAgentSharesOf(ctx.workspace.id, agent.id);
    await db.delete(voiceAgents).where(eq(voiceAgents.id, agent.id));
    return { ok: true };
  }),

  /* ── call log ─────────────────────────────────────────────────────────── */

  listCalls: workspaceProcedure
    .input(z.object({ agentId: z.number().int().optional(), limit: z.number().int().min(1).max(500).default(50) }).optional())
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const where = input?.agentId
        ? and(eq(voiceCalls.workspaceId, ctx.workspace.id), eq(voiceCalls.agentId, input.agentId))
        : eq(voiceCalls.workspaceId, ctx.workspace.id);
      const rows = await db
        .select()
        .from(voiceCalls)
        .where(where)
        .orderBy(desc(voiceCalls.createdAt))
        .limit(input?.limit ?? 50);
      const agentIds = [...new Set(rows.map((r) => r.agentId))];
      const agents = agentIds.length
        ? await db
            .select({ id: voiceAgents.id, name: voiceAgents.name })
            .from(voiceAgents)
            .where(and(eq(voiceAgents.workspaceId, ctx.workspace.id), inArray(voiceAgents.id, agentIds)))
        : [];
      const agentById = new Map(agents.map((a) => [a.id, a.name]));
      // The whole transcript only where the outcome cut it short (shared/callInsights callText).
      return rows.map((r) => ({ ...r, transcript: (r.outcome ?? "").length >= OUTCOME_MAX ? r.transcript : null, agentName: agentById.get(r.agentId) ?? `Agent #${r.agentId}` }));
    }),
});
