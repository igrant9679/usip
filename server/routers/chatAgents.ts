/**
 * Inbound Chat Agents — Apollo "Chat" parity (public widget at /c/:slug).
 *
 * Management is Admin-only (adminWsProcedure). The public surface is
 * unauthenticated and deliberately narrow: three procedures, all keyed by the
 * agent slug or an opaque session token, never by a database id.
 *
 * The whole point of this module is that it books meetings WITHOUT sending
 * anything: a visitor arrives on a page, the agent qualifies them, creates a
 * routed lead, and — in `auto` mode — books a real slot on the rep's calendar
 * through the exact `bookSlotForLink` path that /b/:slug uses. No outbound
 * volume, no deliverability exposure, no enrichment credits.
 *
 * Autonomy (`mode`, the house Off/Approve/Auto convention):
 *   off      — the widget refuses to serve at all.
 *   approval — the agent chats and captures the lead, but a qualified visitor
 *              produces a task + notification for a human instead of a booking.
 *   auto     — the agent shows real availability and books it itself.
 */
import { visiting } from "../_core/requestContext";
import { keepVisitorFailure } from "../failedCalls";
import { z } from "zod";
import { randomUUID } from "crypto";
import { TRPCError } from "@trpc/server";
import { and, desc, eq, gte, like, sql } from "drizzle-orm";
import { router, publicProcedure } from "../_core/trpc";
import { adminWsProcedure, workspaceProcedure } from "../_core/workspace";
import { activeOwnerOrNull, isActiveMember, workspaceNotifyUserId } from "../_core/activeMembers";
import { getDb } from "../db";
import { isWorkspaceLive } from "../_core/workspaceArchive";
import {
  activities, bookingLinks, chatAgentKnowledge, chatAgents, chatSessions, enrollments, leads, notifications, products, tasks, workspaces,
} from "../../drizzle/schema";
import { bookSlotForLink, openSlotsForLink } from "./bookingLinks";
import {
  decideOffer, emailAskCount, emailInText, handoffLine, handoffReasonFor, MEETING_REQUEST_FLOOR, mergeVisitor, runChatTurn, wantsHuman,
  type ChatMessage, type HandoffReason, type VisitorFacts,
} from "../services/chatAgent";
import { formatKnowledge, selectKnowledge } from "../services/chatKnowledge";
import { checkCode, issueDecoyCode, resolveChatIdentity, sendCode } from "../services/chatIdentity";
import { appUrl } from "../appUrl";
import { notifyLeadRouted } from "../services/policyNotify";
import { FROM_CHAT } from "@shared/enquiry";
import { describePageContext } from "../services/chatPageContext";
import { researchContextFor } from "../services/research/context";
import { researchUseForRecipient } from "../services/research/recipient";
import { getChatFunnelStats } from "../services/performanceMetrics";
import { slugify } from "@shared/slugify";
import { escapeLike } from "../services/peopleFilter";
import { assertInWorkspace, assertOwnerInWorkspace, assertRowInWorkspace, sequenceInWorkspace } from "../services/foreignIds";

/** When no more codes may go out (the per-chat or per-address limits): never leave them waiting for one. */
export const CODE_NOT_SENT = "I wasn't able to send a verification code just now, so I can't look up your details here. Someone from the team will follow up with you by email.";

/** How many slots the widget offers. A short list converts; a wall of times doesn't. */
const SLOTS_SHOWN = 6;
/** Hard cap on turns per session — a public LLM endpoint needs a ceiling. */
const MAX_MESSAGES = 60;
/** How long the widget may reopen an idle chat from its kept token (G44). */
export const RESUME_DAYS = 7;
/** A returning visitor's chat lead is reused for this long rather than duplicated (G44). */
export const CHAT_LEAD_REUSE_DAYS = 30;

// slugify comes from @shared/slugify — one rule for every public URL.

function messagesOf(row: { messages: unknown }): ChatMessage[] {
  return Array.isArray(row.messages) ? (row.messages as ChatMessage[]) : [];
}

function strArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

/**
 * The booking link whose calendar this agent offers, if the rep has one.
 * ONLY the person chosen under "Whose calendar it books": nobody chosen means
 * the agent cannot book, which is what that choice says. It used to fall back
 * to whoever created the agent and book them (sweep 2026-12-12, item 19).
 * Leads and handoffs still fall back to the creator: those need a person.
 */
async function linkForAgent(agent: typeof chatAgents.$inferSelect) {
  const db = await getDb();
  if (!db) return null;
  const userId = agent.bookingUserId;
  if (!userId) return null;
  // The agent inherits its host from a row written at create time. If that
  // person has left, stop OFFERING their calendar — `bookSlotForLink` refuses
  // the booking anyway, but a slot list a visitor cannot act on is worse than
  // no slot list.
  if (!(await isActiveMember(agent.workspaceId, userId))) return null;
  const [link] = await db.select().from(bookingLinks)
    .where(and(eq(bookingLinks.workspaceId, agent.workspaceId), eq(bookingLinks.userId, userId)));
  return link && link.active ? link : null;
}

/** Fields an admin may set on create/update. */
const contentInput = z.object({
  name: z.string().min(1).max(160).optional(),
  status: z.enum(["draft", "published"]).optional(),
  mode: z.enum(["off", "approval", "auto"]).optional(),
  displayName: z.string().min(1).max(120).optional(),
  greeting: z.string().min(1).max(500).optional(),
  persona: z.string().max(4000).nullable().optional(),
  themeColor: z.string().max(16).optional(),
  showOnHostedPages: z.boolean().optional(),
  followUpMode: z.enum(["off", "approval", "auto"]).optional(),
  followUpDelayMin: z.number().int().min(5).max(1440).optional(),
  qualifyingQuestions: z.array(z.string().max(300)).max(8).nullable().optional(),
  qualifyThreshold: z.number().int().min(0).max(100).optional(),
  bookingUserId: z.number().int().positive().nullable().optional(),
  autoCreateLead: z.boolean().optional(),
  autoRoute: z.boolean().optional(),
  autoEnrollSequenceId: z.number().int().positive().nullable().optional(),
  /** What it sells: it then answers about that product alone. */
  productId: z.number().int().positive().nullable().optional(),
});

export const chatAgentsRouter = router({
  /* ─────────────────────────── Admin management ───────────────────────── */

  list: adminWsProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return [];
    const rows = await db.select().from(chatAgents)
      .where(eq(chatAgents.workspaceId, ctx.workspace.id))
      .orderBy(desc(chatAgents.updatedAt));

    /**
     * Counts DERIVED from session rows, overriding the stored
     * sessionCount/leadCount/meetingCount columns.
     *
     * Those columns are incremented at write time and every increment is
     * best-effort (`.catch(() => {})`), and `leadCount` misses leads created by
     * the booking path entirely. The sidebar showing them sat on the same screen
     * as "How it's doing", which counts from these rows — two different sums for
     * the same thing, one page apart. Metrics come from the rows.
     */
    const counts = await db.select({
      agentId: chatSessions.agentId,
      sessions: sql<number>`count(*)`,
      leads: sql<number>`count(distinct ${chatSessions.leadId})`,
      meetings: sql<number>`count(distinct ${chatSessions.meetingId})`,
    }).from(chatSessions)
      .where(eq(chatSessions.workspaceId, ctx.workspace.id))
      .groupBy(chatSessions.agentId);
    const byAgent = new Map(counts.map((c) => [c.agentId, c]));

    return rows.map((a) => {
      const c = byAgent.get(a.id);
      return {
        ...a,
        sessionCount: Number(c?.sessions ?? 0),
        leadCount: Number(c?.leads ?? 0),
        meetingCount: Number(c?.meetings ?? 0),
      };
    });
  }),

  get: adminWsProcedure.input(z.object({ id: z.number() })).query(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const [row] = await db.select().from(chatAgents)
      .where(and(eq(chatAgents.id, input.id), eq(chatAgents.workspaceId, ctx.workspace.id)));
    if (!row) throw new TRPCError({ code: "NOT_FOUND" });
    return row;
  }),

  create: adminWsProcedure.input(contentInput).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    // Both ids are caller input and both are acted on by a PUBLIC widget: the
    // sequence it enrols visitors into, and whose calendar it books (G4).
    await assertRowInWorkspace(db, "sequence", input.autoEnrollSequenceId, ctx.workspace.id);
    await assertOwnerInWorkspace(ctx.workspace.id, input.bookingUserId);
    await assertInWorkspace(db, products, input.productId, ctx.workspace.id, "Product");
    const name = input.name ?? "Website chat";
    const slug = `${slugify(name) || "chat"}-${Date.now().toString(36).slice(-4)}`.slice(0, 80);
    const r = await db.insert(chatAgents).values({
      workspaceId: ctx.workspace.id,
      slug,
      name,
      status: input.status ?? "draft",
      mode: input.mode ?? "off",
      displayName: input.displayName ?? "Assistant",
      greeting: input.greeting ?? "Hi! What brings you here today?",
      persona: input.persona ?? null,
      themeColor: input.themeColor ?? "#14B89A",
      showOnHostedPages: input.showOnHostedPages ?? false,
      qualifyingQuestions: input.qualifyingQuestions ?? [
        "What are you hoping to solve?",
        "Roughly how big is your team?",
        "What's your timeline?",
      ],
      qualifyThreshold: input.qualifyThreshold ?? 60,
      // Not said: the creator's own calendar. Said "nobody" (null): nobody's.
      bookingUserId: input.bookingUserId === undefined ? ctx.user.id : input.bookingUserId,
      autoCreateLead: input.autoCreateLead ?? true,
      autoRoute: input.autoRoute ?? true,
      autoEnrollSequenceId: input.autoEnrollSequenceId ?? null,
      productId: input.productId ?? null,
      createdByUserId: ctx.user.id,
    } as never);
    return { id: Number((r as any)[0]?.insertId ?? 0) || 0, slug };
  }),

  update: adminWsProcedure.input(z.object({ id: z.number() }).and(contentInput)).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const { id, ...rest } = input;
    // Same checks as create (G4).
    await assertRowInWorkspace(db, "sequence", rest.autoEnrollSequenceId, ctx.workspace.id);
    await assertOwnerInWorkspace(ctx.workspace.id, rest.bookingUserId);
    await assertInWorkspace(db, products, rest.productId, ctx.workspace.id, "Product");
    const set: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rest)) if (v !== undefined) set[k] = v;
    if (Object.keys(set).length === 0) return { ok: true as const };
    await db.update(chatAgents).set(set as never)
      .where(and(eq(chatAgents.id, id), eq(chatAgents.workspaceId, ctx.workspace.id)));
    return { ok: true as const };
  }),

  remove: adminWsProcedure.input(z.object({ id: z.number() })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    await db.delete(chatAgents)
      .where(and(eq(chatAgents.id, input.id), eq(chatAgents.workspaceId, ctx.workspace.id)));
    // Orphaned transcripts would linger as untraceable rows; drop them with the agent.
    await db.delete(chatSessions)
      .where(and(eq(chatSessions.agentId, input.id), eq(chatSessions.workspaceId, ctx.workspace.id)));
    // Same for its knowledge (0136) — otherwise a later agent reusing the id
    // would silently inherit another agent's facts.
    await db.delete(chatAgentKnowledge)
      .where(and(eq(chatAgentKnowledge.agentId, input.id), eq(chatAgentKnowledge.workspaceId, ctx.workspace.id)));
    return { ok: true as const };
  }),

  /**
   * The chat's own funnel. Read from `performanceMetrics` — the ONE place
   * metrics are computed — so this can never disagree with any other surface.
   */
  funnel: adminWsProcedure.query(async ({ ctx }) => {
    return getChatFunnelStats(ctx.workspace.id);
  }),

  /* ───────────────────── Knowledge (Migration 0136) ────────────────────── */

  knowledge: adminWsProcedure
    .input(z.object({ agentId: z.number() }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) return [];
      return db.select().from(chatAgentKnowledge)
        .where(and(
          eq(chatAgentKnowledge.agentId, input.agentId),
          eq(chatAgentKnowledge.workspaceId, ctx.workspace.id),
        ))
        .orderBy(chatAgentKnowledge.sortOrder, chatAgentKnowledge.id);
    }),

  /** Create or update one fact. Omit `id` to create. */
  knowledgeSave: adminWsProcedure
    .input(z.object({
      id: z.number().optional(),
      agentId: z.number(),
      title: z.string().min(1).max(240),
      body: z.string().min(1).max(8000),
      enabled: z.boolean().optional(),
      sortOrder: z.number().int().min(0).max(9999).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      // `agentId` is caller-supplied and agent ids are small integers. The other
      // half of the same seam as the scoped read in `send`: without this an admin
      // of one workspace can attach facts to another workspace's live agent.
      const [owner] = await db.select({ id: chatAgents.id }).from(chatAgents)
        .where(and(eq(chatAgents.id, input.agentId), eq(chatAgents.workspaceId, ctx.workspace.id)));
      if (!owner) throw new TRPCError({ code: "NOT_FOUND", message: "Unknown chat agent." });
      if (input.id) {
        await db.update(chatAgentKnowledge)
          .set({
            title: input.title,
            body: input.body,
            enabled: input.enabled ?? true,
            sortOrder: input.sortOrder ?? 0,
          } as never)
          .where(and(
            eq(chatAgentKnowledge.id, input.id),
            eq(chatAgentKnowledge.workspaceId, ctx.workspace.id),
          ));
        return { id: input.id };
      }
      const r = await db.insert(chatAgentKnowledge).values({
        workspaceId: ctx.workspace.id,
        agentId: input.agentId,
        title: input.title,
        body: input.body,
        enabled: input.enabled ?? true,
        sortOrder: input.sortOrder ?? 0,
      } as never);
      return { id: Number((r as any)[0]?.insertId ?? 0) || 0 };
    }),

  knowledgeRemove: adminWsProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      await db.delete(chatAgentKnowledge)
        .where(and(
          eq(chatAgentKnowledge.id, input.id),
          eq(chatAgentKnowledge.workspaceId, ctx.workspace.id),
        ));
      return { ok: true as const };
    }),

  /**
   * Delete ONE transcript.
   *
   * Until now the only way to remove a conversation was to delete the agent that
   * owned it, which is not a real option for a live agent — so test transcripts
   * accumulated in prod with no way to clear them. Scoped by workspace like every
   * other mutation here.
   *
   * Deliberately does NOT touch the lead or meeting the conversation produced:
   * those are real CRM records that outlive their source, and cascading into them
   * would make deleting a transcript quietly destructive.
   */
  sessionRemove: adminWsProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      await db.delete(chatSessions)
        .where(and(
          eq(chatSessions.id, input.id),
          eq(chatSessions.workspaceId, ctx.workspace.id),
        ));
      return { ok: true as const };
    }),

  /**
   * Resolve a transcript deep link to the agent + session it points at.
   *
   * Every handoff task description carries `/v2/inbound/chat-agents?session=<token>`; without
   * this the rep who opens that task lands on the builder with no agent selected
   * and no way to find the conversation they were handed.
   */
  sessionByToken: adminWsProcedure
    .input(z.object({ token: z.string().min(1).max(64) }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) return null;
      const [row] = await db
        .select({ id: chatSessions.id, agentId: chatSessions.agentId })
        .from(chatSessions)
        .where(and(
          eq(chatSessions.token, input.token),
          eq(chatSessions.workspaceId, ctx.workspace.id),
        ));
      return row ?? null;
    }),

  /**
   * The one conversation a rep was handed (sweep 2026-12-12). The handoff task
   * links to its transcript and transcripts are an admin's, so the rep who
   * opened the link read "Admins only". Read-only, and only for the person it
   * was given to: whoever owns the handoff task or the lead it made.
   */
  handedTranscript: workspaceProcedure
    .input(z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const ws = ctx.workspace.id;
      const [row] = await db.select().from(chatSessions)
        .where(and(eq(chatSessions.token, input.token), eq(chatSessions.workspaceId, ws)));
      const [lead] = row?.leadId
        ? await db.select({ ownerUserId: leads.ownerUserId }).from(leads).where(and(eq(leads.id, row.leadId), eq(leads.workspaceId, ws)))
        : [];
      const [task] = row && lead?.ownerUserId !== ctx.user.id
        ? await db.select({ id: tasks.id }).from(tasks)
          .where(and(eq(tasks.workspaceId, ws), eq(tasks.ownerUserId, ctx.user.id), like(tasks.description, `%chat-agents?session=${escapeLike(input.token)}%`)))
          .limit(1)
        : [];
      if (!row || (lead?.ownerUserId !== ctx.user.id && !task)) {
        throw new TRPCError({ code: "FORBIDDEN", message: "This chat isn't one of yours. Whoever it was given to can open it, and so can an admin." });
      }
      const [agent] = await db.select({ displayName: chatAgents.displayName }).from(chatAgents)
        .where(and(eq(chatAgents.id, row.agentId), eq(chatAgents.workspaceId, ws)));
      return {
        agentName: agent?.displayName ?? "Chat agent",
        visitorName: row.visitorName, visitorEmail: row.visitorEmail, visitorCompany: row.visitorCompany, visitorPhone: row.visitorPhone,
        summary: row.aiSummary, leadId: row.leadId, updatedAt: row.updatedAt,
        messages: (Array.isArray(row.messages) ? row.messages : []) as Array<{ role: string; text: string }>,
      };
    }),

  /** Transcripts for one agent (most recent first). */
  sessions: adminWsProcedure
    .input(z.object({ agentId: z.number().optional(), limit: z.number().int().min(1).max(200).default(50) }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) return [];
      const where = input.agentId
        ? and(eq(chatSessions.workspaceId, ctx.workspace.id), eq(chatSessions.agentId, input.agentId))
        : eq(chatSessions.workspaceId, ctx.workspace.id);
      return db.select().from(chatSessions).where(where)
        .orderBy(desc(chatSessions.updatedAt)).limit(input.limit);
    }),

  /* ── Autonomy Control Center plug-in ──
     The Center speaks one mode per feature, but chat autonomy genuinely belongs
     per-agent (a pricing-page bot and a support bot are not the same risk). So
     read reports the most permissive published agent and write applies to all —
     honest about what the single control does. */
  getAutopilotSettings: adminWsProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return { mode: "off" as const, agentCount: 0, lastRunAt: null };
    const rows = await db.select({ mode: chatAgents.mode, updatedAt: chatAgents.updatedAt })
      .from(chatAgents).where(eq(chatAgents.workspaceId, ctx.workspace.id));
    const rank = { off: 0, approval: 1, auto: 2 } as const;
    let mode: "off" | "approval" | "auto" = "off";
    for (const r of rows) if (rank[r.mode as keyof typeof rank] > rank[mode]) mode = r.mode as typeof mode;
    return { mode, agentCount: rows.length, lastRunAt: null as Date | null };
  }),

  setAutopilotSettings: adminWsProcedure
    .input(z.object({ mode: z.enum(["off", "approval", "auto"]) }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      await db.update(chatAgents).set({ mode: input.mode } as never)
        .where(eq(chatAgents.workspaceId, ctx.workspace.id));
      return { ok: true as const };
    }),

  /* ── Abandonment follow-up, as its own Control Center row ──
     `followUpMode` is a SEPARATE switch from the agent's `mode` (see 0137), and
     it was missing from the Autonomy Control Center entirely — so "All: Off"
     left it running. In `auto` this engine SENDS EMAIL, which makes it exactly
     the thing a global off switch must reach. Same aggregate shape as the mode
     pair above: read the most permissive agent, write to all. */
  getFollowUpSettings: adminWsProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return { mode: "off" as const, agentCount: 0 };
    const rows = await db.select({ followUpMode: chatAgents.followUpMode })
      .from(chatAgents).where(eq(chatAgents.workspaceId, ctx.workspace.id));
    const rank = { off: 0, approval: 1, auto: 2 } as const;
    let mode: "off" | "approval" | "auto" = "off";
    for (const r of rows) {
      if (rank[r.followUpMode as keyof typeof rank] > rank[mode]) mode = r.followUpMode as typeof mode;
    }
    return { mode, agentCount: rows.length };
  }),

  setFollowUpSettings: adminWsProcedure
    .input(z.object({ mode: z.enum(["off", "approval", "auto"]) }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      await db.update(chatAgents).set({ followUpMode: input.mode } as never)
        .where(eq(chatAgents.workspaceId, ctx.workspace.id));
      return { ok: true as const };
    }),

  /* ──────────────────────────── Public surface ────────────────────────── */

  /** PUBLIC: the widget's boot payload for a PUBLISHED, non-off agent. */
  getPublic: publicProcedure.input(z.object({ slug: z.string().min(1).max(80) })).query(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const [a] = await db.select().from(chatAgents).where(eq(chatAgents.slug, input.slug));
    if (!a || a.status !== "published" || a.mode === "off" || !(await isWorkspaceLive(a.workspaceId))) {
      throw new TRPCError({ code: "NOT_FOUND", message: "This chat is not available." });
    }
    visiting(a.workspaceId);
    return {
      displayName: a.displayName,
      greeting: a.greeting,
      themeColor: a.themeColor,
      name: a.name,
    };
  }),

  /**
   * PUBLIC: the conversation behind a token the widget kept (audit
   * 2026-10-20, G44). The token lived only in page state, so every reload
   * started a new session, and with the visitor's email a new lead: one
   * person on a pricing page who refreshed twice was three leads. The widget
   * now keeps the token and reopens the chat with this. The token is the
   * credential, as it is for `send`; a token for another agent, or a chat idle
   * for RESUME_DAYS, gives nothing and the widget starts over.
   */
  resume: publicProcedure
    .input(z.object({ slug: z.string().min(1).max(80), token: z.string().min(1).max(64) }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return null;
      const [agent] = await db.select({ id: chatAgents.id, status: chatAgents.status, mode: chatAgents.mode, workspaceId: chatAgents.workspaceId })
        .from(chatAgents).where(eq(chatAgents.slug, input.slug));
      if (!agent || agent.status !== "published" || agent.mode === "off" || !(await isWorkspaceLive(agent.workspaceId))) return null;
      visiting(agent.workspaceId);
      const [s] = await db.select({ agentId: chatSessions.agentId, messages: chatSessions.messages, status: chatSessions.status, updatedAt: chatSessions.updatedAt })
        .from(chatSessions).where(eq(chatSessions.token, input.token));
      if (!s || s.agentId !== agent.id) return null;
      if (s.updatedAt && Date.now() - new Date(s.updatedAt).getTime() > RESUME_DAYS * 86_400_000) return null;
      return {
        messages: messagesOf(s).map((m) => ({ role: m.role, text: m.text })),
        booked: s.status === "booked",
      };
    }),

  /**
   * PUBLIC: one visitor turn.
   *
   * Returns the agent's reply plus, when the visitor has earned it and the
   * agent is in `auto` mode, real bookable slots. `token` is minted on the
   * first turn and is the visitor's only handle on the session afterwards.
   */
  send: publicProcedure
    .input(z.object({
      slug: z.string().min(1).max(80),
      token: z.string().max(64).optional(),
      message: z.string().min(1).max(2000),
      /** Where the widget is embedded (0138). Untrusted, length-capped, stored once. */
      pageUrl: z.string().max(1000).optional(),
      pageTitle: z.string().max(300).optional(),
      referrer: z.string().max(1000).optional(),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [agent] = await db.select().from(chatAgents).where(eq(chatAgents.slug, input.slug));
      // Archived workspaces don't chat (audit 2026-10-20, G36).
      if (!agent || agent.status !== "published" || agent.mode === "off" || !(await isWorkspaceLive(agent.workspaceId))) {
        throw new TRPCError({ code: "NOT_FOUND", message: "This chat is not available." });
      }
      visiting(agent.workspaceId);

      // Resolve or mint the session. A token for a DIFFERENT agent is treated
      // as absent rather than honoured — tokens are not portable between widgets.
      let session = null as typeof chatSessions.$inferSelect | null;
      if (input.token) {
        const [s] = await db.select().from(chatSessions).where(eq(chatSessions.token, input.token));
        if (s && s.agentId === agent.id) session = s;
      }
      if (!session) {
        const token = randomUUID();
        await db.insert(chatSessions).values({
          workspaceId: agent.workspaceId,
          agentId: agent.id,
          token,
          messages: [{ role: "agent", text: agent.greeting, at: new Date().toISOString() }],
          pageUrl: input.pageUrl ?? null,
          pageTitle: input.pageTitle ?? null,
          referrer: input.referrer ?? null,
        } as never);
        const [created] = await db.select().from(chatSessions).where(eq(chatSessions.token, token));
        if (!created) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Could not start the chat." });
        session = created;
        db.update(chatAgents).set({ sessionCount: sql`${chatAgents.sessionCount} + 1` } as never)
          .where(eq(chatAgents.id, agent.id)).catch(() => {});
      }

      const history = messagesOf(session);
      if (history.length >= MAX_MESSAGES) {
        return {
          token: session.token,
          reply: "Thanks for all of that — I've passed your details to the team and someone will be in touch shortly.",
          slots: [] as string[],
          durationMin: 0,
          booked: session.status === "booked",
        };
      }

      const messages: ChatMessage[] = [
        ...history,
        { role: "visitor", text: input.message.slice(0, 2000), at: new Date().toISOString() },
      ];

      const link = agent.mode === "auto" ? await linkForAgent(agent) : null;
      const known: Partial<VisitorFacts> = {
        name: session.visitorName, email: session.visitorEmail,
        company: session.visitorCompany, phone: session.visitorPhone,
      };

      // Facts the agent may answer from (0136), ranked against what the visitor
      // just asked. Best-effort: an agent with no knowledge behaves exactly as
      // it did before, it just has less to go on.
      let knowledge = "";
      try {
        const rows = await db.select({
          id: chatAgentKnowledge.id,
          title: chatAgentKnowledge.title,
          body: chatAgentKnowledge.body,
          enabled: chatAgentKnowledge.enabled,
          sortOrder: chatAgentKnowledge.sortOrder,
        }).from(chatAgentKnowledge).where(and(
          eq(chatAgentKnowledge.agentId, agent.id),
          // Scope by workspace as well as agent. Every other query on this table
          // already does, and this one is the PUBLIC read — without it a row
          // written against another workspace's agent id is served to strangers
          // as fact, while staying invisible to the admin who owns this agent
          // (their list, edit and delete all filter on workspaceId).
          eq(chatAgentKnowledge.workspaceId, agent.workspaceId),
        ));
        knowledge = formatKnowledge(selectKnowledge(rows, input.message));
      } catch { /* knowledge is an improvement, never a prerequisite */ }

      /**
       * Who they are (owner ask 2026-10-05: "safe now, full after code"). A
       * code in this message is checked first, by us, not by the model; then
       * the email they gave is matched to the CRM. The agent gets a matched
       * person's history only once that address is proven.
       */
      const typedEmail = known.email ?? emailInText(input.message);
      const check = checkCode({
        token: session.token,
        visitorEmail: session.visitorEmail ?? typedEmail,
        verifyCodeHash: session.verifyCodeHash,
        verifyCodeExpiresAt: session.verifyCodeExpiresAt,
        verifyAttempts: session.verifyAttempts,
      }, input.message);
      if (check.result) {
        await db.update(chatSessions).set(check.patch as never).where(eq(chatSessions.id, session.id));
        session = { ...session, ...check.patch } as typeof session;
      }
      const identity = await resolveChatIdentity(agent.workspaceId, session, typedEmail).catch(() => ({ status: "unknown" as const }));
      // Their market's research, only once the address is proven (2026-11-14).
      // Before that the agent must read the same for a customer and a
      // stranger (G44), so it gets nothing that depends on who they are.
      let researchBlock = "";
      if (identity.status === "verified") {
        const use = await researchUseForRecipient(agent.workspaceId, "reply", {}, [typedEmail]);
        researchBlock = (await researchContextFor(agent.workspaceId, use)).block;
      }

      const turn = await runChatTurn({
        workspaceId: agent.workspaceId,
        displayName: agent.displayName,
        persona: agent.persona,
        productId: agent.productId,
        qualifyingQuestions: strArray(agent.qualifyingQuestions),
        messages,
        known,
        canBook: !!link,
        knowledge,
        handedOff: !!session.handoffAt,
        pageContext: describePageContext({
          pageUrl: session.pageUrl ?? input.pageUrl ?? null,
          pageTitle: session.pageTitle ?? input.pageTitle ?? null,
          referrer: session.referrer ?? input.referrer ?? null,
        }),
        identity,
        codeResult: check.result,
        researchBlock,
      });

      const visitor = mergeVisitor(known, turn.extracted);
      messages.push({ role: "agent", text: turn.reply, at: new Date().toISOString() });

      const action = decideOffer({
        mode: agent.mode as "off" | "approval" | "auto",
        score: turn.score,
        threshold: agent.qualifyThreshold,
        hasEmail: !!visitor.email,
        wantsMeeting: turn.wantsMeeting,
        alreadyBooked: session.status === "booked",
      });

      // Capture the lead as soon as we have an email — independent of the
      // booking decision, so an `approval`-mode agent still fills the CRM.
      let leadId = session.leadId;
      if (!leadId && visitor.email && agent.autoCreateLead) {
        leadId = await createLeadForSession(agent, visitor, turn.intent);
        if (leadId) {
          db.update(chatAgents).set({ leadCount: sql`${chatAgents.leadCount} + 1` } as never)
            .where(eq(chatAgents.id, agent.id)).catch(() => {});
        }
      }

      let slots: string[] = [];
      let effective = action;
      let reply = turn.reply;
      if (action === "book") {
        if (link) {
          try {
            slots = (await openSlotsForLink(link)).slice(0, SLOTS_SHOWN);
          } catch (e) {
            console.error("[chatAgents] slot lookup failed:", (e as Error).message);
          }
        }
        // The rep has published no availability, or the horizon is full. Fall
        // back to a human rather than leaving a qualified visitor staring at a
        // promise of times that never appear.
        if (slots.length === 0) {
          effective = "handoff";
          reply = `${reply}\n\nI don't have open times in front of me right now — someone from the team will reach out shortly to find one.`;
        }
      }
      /**
       * Handoff to a person — ONE decision, ONE durable marker, at most one task.
       *
       * Both routes land here: the `approval`-mode qualified handoff (and the
       * no-availability fallback above), and the mid-chat escalation of 0139,
       * which is independent of autonomy mode — "auto" means it books without
       * asking, not that it refuses to fetch a person.
       *
       * `handoffAt` is the marker for both. The qualified route used to guard on
       * `session.status !== "qualified"`, which cannot work: `status` is
       * recomputed from THIS turn's score on every turn, so a visitor whose score
       * dipped below the threshold and rose again minted a second task and a
       * second notification. A marker has to be write-once — the same reason
       * `followUpAt` is one.
       */
      let handoffAt = session.handoffAt ?? null;
      let handoffReason = (session.handoffReason as HandoffReason | null) ?? null;
      if (!handoffAt) {
        const reason = handoffReasonFor({
          askedForHuman: wantsHuman(input.message),
          needsHuman: turn.needsHuman,
          qualifiedHandoff: effective === "handoff",
        });
        if (reason) {
          await handoffToRep(agent, session.token, visitor, turn.summary, leadId, reason);
          handoffAt = new Date();
          handoffReason = reason;
          // "qualified" promises the visitor nothing — the agent keeps talking
          // and a rep picks it up out of band (and the no-availability fallback
          // has already said so in its own words). The other two reasons are a
          // direct answer to something the visitor just asked, so they say so.
          if (reason !== "qualified") {
            // Without an email nobody can reach them, so the promise comes with
            // the ask that makes it keepable — unless the model just asked, in
            // which case appending it again asks twice in four lines.
            reply = `${reply}\n\n${handoffLine({
              hasEmail: !!visitor.email,
              replyAsksForEmail: emailAskCount([{ role: "agent", text: reply, at: new Date().toISOString() }]) > 0,
            })}`;
            // A handoff supersedes a slot list: offering times while promising a
            // person is two different answers to the same question.
            slots = [];
          }
        }
      }

      /**
       * The visitor agreed to be verified. A code is emailed, from the
       * workspace's own mailbox, only to an address the CRM knows, within the
       * per-chat and per-address limits; an unknown address gets a decoy, the
       * same record with no email and no code anyone holds (audit G44). The
       * visitor sees the same either way, so this can't be used to ask
       * whether someone is a customer. Past the limits, every address is told
       * the same thing. The model's word is advice.
       */
      if (turn.sendCode && identity.status === "unproven" && visitor.email) {
        if (!identity.canSendCode) {
          reply = `${reply}\n\n${CODE_NOT_SENT}`;
        } else if (identity.matched) {
          const [ws] = await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, agent.workspaceId)).limit(1);
          const res = await sendCode(agent.workspaceId, session, visitor.email, { companyName: ws?.name ?? "", agentName: agent.displayName });
          if (!res.ok) console.error("[chatAgents] verification code not sent:", res.reason);
        } else {
          await issueDecoyCode(session);
        }
      }

      const qualified = turn.score >= agent.qualifyThreshold;
      messages[messages.length - 1] = { role: "agent", text: reply, at: messages[messages.length - 1].at };
      await db.update(chatSessions).set({
        messages,
        messageCount: messages.length,
        visitorName: visitor.name,
        visitorEmail: visitor.email,
        visitorCompany: visitor.company,
        visitorPhone: visitor.phone,
        score: turn.score,
        qualified,
        intent: turn.intent,
        aiSummary: turn.summary,
        leadId,
        handoffAt,
        handoffReason,
        status: session.status === "booked" ? "booked" : qualified ? "qualified" : "active",
      } as never).where(eq(chatSessions.id, session.id));

      return {
        token: session.token,
        reply,
        slots,
        durationMin: link?.durationMin ?? 0,
        booked: session.status === "booked",
      };
    }),

  /** PUBLIC: the visitor picks one of the offered slots. */
  book: publicProcedure
    .input(z.object({
      token: z.string().min(1).max(64),
      startAt: z.string().datetime(),
      name: z.string().max(200).optional(),
      email: z.string().email().max(320).optional(),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [session] = await db.select().from(chatSessions).where(eq(chatSessions.token, input.token));
      if (!session) throw new TRPCError({ code: "NOT_FOUND", message: "This chat has expired." });
      if (session.meetingId) throw new TRPCError({ code: "CONFLICT", message: "You've already booked a time." });

      const [agent] = await db.select().from(chatAgents).where(eq(chatAgents.id, session.agentId));
      if (!agent || agent.status !== "published" || agent.mode !== "auto") {
        throw new TRPCError({ code: "FORBIDDEN", message: "Booking is not available on this chat." });
      }
      visiting(agent.workspaceId);
      /**
       * Only a chat that has earned the slots may book them (audit 2026-10-20,
       * G17). `send` offers times on one of decideOffer's two routes, a score
       * at the threshold or a visitor who asked above the floor; this was
       * reachable with the token from a one-word chat, which made the widget a
       * way to put any address on the rep's calendar.
       */
      if (!session.qualified && Number(session.score ?? 0) < MEETING_REQUEST_FLOOR) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Tell me a little more about what you need first, and I'll offer some times." });
      }
      const link = await linkForAgent(agent);
      if (!link) throw new TRPCError({ code: "NOT_FOUND", message: "No availability is published for this team." });

      // Prefer what the visitor typed on the confirm step; fall back to what the
      // conversation already established.
      const email = input.email ?? session.visitorEmail;
      const name = input.name ?? session.visitorName ?? "Website visitor";
      if (!email) throw new TRPCError({ code: "BAD_REQUEST", message: "We need an email address to send the invite." });

      const start = new Date(input.startAt);
      if (Number.isNaN(start.getTime()) || start.getTime() < Date.now()) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Please pick a valid future time." });
      }

      const booked = await bookSlotForLink(link, {
        startAt: start,
        name,
        email,
        notes: session.aiSummary ? `${FROM_CHAT}${session.aiSummary}` : null,
        leadSource: `chat:${agent.slug}`,
        existingLeadId: session.leadId,
        meetingSource: "inbound",
        notificationSuffix: "Booked autonomously by the website chat agent.",
      });

      await db.update(chatSessions).set({
        status: "booked",
        meetingId: booked.meetingId,
        leadId: booked.leadId ?? session.leadId,
        visitorEmail: email,
        visitorName: name,
      } as never).where(eq(chatSessions.id, session.id));
      db.update(chatAgents).set({ meetingCount: sql`${chatAgents.meetingCount} + 1` } as never)
        .where(eq(chatAgents.id, agent.id)).catch(() => {});

      return { ok: true as const, scheduledAt: booked.scheduledAt, calendarBooked: booked.calendarBooked };
    }),
});

/* ────────────────────────────── side effects ─────────────────────────────── */

/** Create + route the inbound lead for a chat session. Best-effort. */
async function createLeadForSession(
  agent: typeof chatAgents.$inferSelect,
  visitor: VisitorFacts,
  intent: string | null,
): Promise<number | null> {
  const db = await getDb();
  if (!db || !visitor.email) return null;

  /**
   * Someone who chatted before, on another device or with a cleared browser,
   * is the same lead, not a new one (audit 2026-10-20, G44). Only a chat lead
   * with the same address and recent: a lead from a form or an import is
   * left alone, as the other inbound paths leave it.
   */
  try {
    const [prior] = await db.select({ id: leads.id }).from(leads)
      .where(and(
        eq(leads.workspaceId, agent.workspaceId),
        sql`lower(${leads.email}) = ${visitor.email.trim().toLowerCase()}`,
        like(leads.source, "chat:%"),
        gte(leads.createdAt, new Date(Date.now() - CHAT_LEAD_REUSE_DAYS * 86_400_000)),
      ))
      .orderBy(desc(leads.id))
      .limit(1);
    if (prior) return prior.id;
  } catch (e) {
    console.error("[chatAgents] prior-lead lookup failed:", (e as Error).message);
  }

  const parts = (visitor.name ?? "").trim().split(/\s+/).filter(Boolean);

  // Unowned beats owned-by-a-leaver: the workspace can still see and claim it.
  let ownerUserId: number | null = await activeOwnerOrNull(
    agent.workspaceId,
    agent.bookingUserId ?? agent.createdByUserId ?? null,
  );
  if (agent.autoRoute) {
    try {
      const { routeLeadOwner, createTimeScore } = await import("./leadScoring");
      // Rules on Score see the score the lead is created with (audit P13).
      const { total: score } = await createTimeScore(agent.workspaceId, {
        company: visitor.company, email: visitor.email, phone: visitor.phone, source: `chat:${agent.slug}`,
      });
      const routed = await routeLeadOwner(agent.workspaceId, {
        title: null, company: visitor.company, source: `chat:${agent.slug}`, score,
        industry: null, country: null, state: null, city: null,
      } as any);
      if (routed) ownerUserId = routed;
    } catch (e) {
      console.error("[chatAgents] routing failed:", (e as Error).message);
    }
  }

  let leadId: number | null = null;
  try {
    const r = await db.insert(leads).values({
      workspaceId: agent.workspaceId,
      firstName: parts[0] || "Website",
      lastName: parts.slice(1).join(" ") || "visitor",
      email: visitor.email,
      phone: visitor.phone,
      company: visitor.company,
      source: `chat:${agent.slug}`,
      status: "new",
      ownerUserId,
    } as never);
    leadId = Number((r as any)[0]?.insertId ?? 0) || null;
  } catch (e) {
    console.error("[chatAgents] lead insert failed:", (e as Error).message);
    void keepVisitorFailure(agent.workspaceId, "chatAgents.send", e);
    return null;
  }
  // Scored on creation (audit P12), without a model call; never throws.
  if (leadId) await (await import("./leadScoring")).rescoreLead(agent.workspaceId, leadId);
  // Told like the owner of a form or landing-page lead; unowned, the
  // workspace's own contact hears of it, or nobody would.
  await notifyLeadRouted({
    workspaceId: agent.workspaceId,
    ownerUserId: ownerUserId ?? (await workspaceNotifyUserId(agent.workspaceId)),
    leadId,
    name: visitor.name ?? visitor.email,
    company: visitor.company,
    source: `the "${agent.name}" website chat`,
    owned: ownerUserId != null,
  });

  // One lead per chat session. Placed below the insert so the
  // departedOwnerCascade source window on `db.insert(leads)` is untouched.
  if (leadId) {
    const createdLeadId = leadId;
    const routedOwnerUserId = ownerUserId;
    void import("../services/workflowEngine")
      .then((m) => m.fireRecordCreated(agent.workspaceId, "lead", createdLeadId, {
        company: visitor.company, email: visitor.email,
        source: `chat:${agent.slug}`, status: "new",
      }, routedOwnerUserId))
      .catch(() => { /* workflow firing is best-effort */ });
  }

  if (leadId && intent) {
    try {
      await db.insert(activities).values({
        workspaceId: agent.workspaceId,
        type: "note",
        relatedType: "lead",
        relatedId: leadId,
        subject: `Website chat: ${intent}`.slice(0, 240),
        body: `Captured by the "${agent.name}" chat agent.`,
        actorUserId: null,
      } as never);
    } catch { /* timeline only */ }
  }

  if (leadId && agent.autoEnrollSequenceId) {
    try {
      // The agent's own workspace's sequence, or nobody is enrolled (G4): an
      // agent saved before create/update checked it can still name another's.
      if (!(await sequenceInWorkspace(db, agent.workspaceId, agent.autoEnrollSequenceId))) {
        console.warn(`[chatAgents] agent ${agent.id} names sequence ${agent.autoEnrollSequenceId}, which is not in its workspace — not enrolling`);
      } else {
        // A returning visitor starts a NEW session and this function inserts a new
        // lead, so dedupe on the email rather than the lead id — otherwise someone
        // who chats twice receives the whole sequence twice.
        const { hasActiveEnrollmentForEmail } = await import("../services/enrollmentDedupe");
        if (await hasActiveEnrollmentForEmail(db, agent.workspaceId, agent.autoEnrollSequenceId, visitor.email)) {
          console.log(`[chatAgents] ${visitor.email} already active in sequence ${agent.autoEnrollSequenceId} — not re-enrolling`);
        } else {
          await db.insert(enrollments).values({
            workspaceId: agent.workspaceId,
            sequenceId: agent.autoEnrollSequenceId,
            leadId,
            status: "active",
            currentStep: 0,
            nextActionAt: new Date(),
          } as never);
        }
      }
    } catch (e) {
      console.error("[chatAgents] enroll failed:", (e as Error).message);
    }
  }
  return leadId;
}

/**
 * A handoff makes the visitor a rep's problem: a TASK, not just a notification,
 * so it lands in the same queue as every other piece of work and can't be
 * dismissed into nothing.
 *
 * How each reason reads to the rep picking it up.
 */
const HANDOFF_COPY: Record<HandoffReason, { title: (who: string) => string; why: string }> = {
  qualified: {
    title: (who) => `Qualified website chat: ${who}`,
    why: "Reach out — the agent did not book (Approve mode).",
  },
  requested: {
    title: (who) => `${who} asked to speak to a person`,
    why: "They asked for a human directly. Treat this as time-sensitive — they have already stopped wanting the bot.",
  },
  agent_stuck: {
    title: (who) => `Website chat needs a person: ${who}`,
    why: "The agent could not answer and said so rather than guessing. Worth checking whether this belongs in its knowledge.",
  },
};

async function handoffToRep(
  agent: typeof chatAgents.$inferSelect,
  token: string,
  visitor: VisitorFacts,
  summary: string | null,
  leadId: number | null,
  reason: HandoffReason = "qualified",
): Promise<void> {
  const db = await getDb();
  if (!db) return;
  // A handoff task and its notification both name an owner. Addressed to
  // someone who left, the task looks assigned and the notification is never
  // read — the visitor waits for a reply nobody knows they are owed.
  const ownerUserId = await activeOwnerOrNull(
    agent.workspaceId,
    agent.bookingUserId ?? agent.createdByUserId ?? null,
  );
  const who = visitor.name || visitor.email || "A website visitor";
  const copy = HANDOFF_COPY[reason] ?? HANDOFF_COPY.qualified;
  // No email means the rep has no way to reach them — say so in the task rather
  // than letting someone discover it after they open it.
  const reachable = visitor.email ? `Email: ${visitor.email}` : "Email: — (none given, so there is no way to write back)";

  try {
    await db.insert(tasks).values({
      workspaceId: agent.workspaceId,
      title: `${copy.title(who)}`.slice(0, 240),
      description: `${summary ?? "Website chat."}\n\n${reachable}\nCompany: ${visitor.company ?? "—"}\nTranscript: ${appUrl(`/v2/inbound/chat-agents?session=${token}`)}`,
      type: "follow_up",
      priority: "high",
      status: "open",
      ownerUserId,
      relatedType: leadId ? "lead" : null,
      relatedId: leadId,
      source: "ai",
      aiReasoning: `The "${agent.name}" chat agent handed off (${reason}). ${copy.why}`,
    } as never);
  } catch (e) {
    console.error("[chatAgents] handoff task failed:", (e as Error).message);
  }

  if (ownerUserId) {
    try {
      await db.insert(notifications).values({
        workspaceId: agent.workspaceId,
        userId: ownerUserId,
        kind: "system",
        title: copy.title(who).slice(0, 240),
        body: `${summary ?? "A visitor needs attention on the website chat."} ${copy.why}`,
        ...(leadId ? { relatedType: "lead", relatedId: leadId } : { relatedType: "task" }),
      } as never);
    } catch { /* best-effort */ }
  }
}
