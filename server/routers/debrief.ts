/**
 * Meeting minutes, the call debrief, and suggested stage moves (MissionForge
 * review section 4 and E4, step 5).
 */
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { and, desc, eq } from "drizzle-orm";
import { router } from "../_core/trpc";
import { adminWsProcedure, repProcedure, workspaceProcedure } from "../_core/workspace";
import { getDb } from "../db";
import { contacts, meetings, opportunities, opportunityContactRoles, stageSuggestions, workspaceSettings } from "../../drizzle/schema";
import { recordAudit } from "../audit";
import { claimRow } from "../_core/claim";
import { contentText, invokeLLM } from "../_core/llm";
import { documentText } from "../services/documentText";
import { extractMinutes, followUpPrompt, MAX_DEBRIEF_CHARS, saveMinutes } from "../services/meetingMinutes";
import { changeOpportunityStage } from "../services/stageChange";
import { replyAccountFor, type ReplyDraft } from "../services/introductions";
import { researchUseForRecipient } from "../services/research/recipient";
import { assertOwnSettings } from "../services/sharedSettings";

async function dbOrThrow() {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
  return db;
}
const asTrpc = (e: unknown): never => {
  if (e instanceof TRPCError) throw e;
  const msg = (e as Error).message;
  throw new TRPCError({ code: /not found/i.test(msg) ? "NOT_FOUND" : "BAD_REQUEST", message: msg });
};
const ref = { opportunityId: z.number().int().positive().nullable().optional(), meetingId: z.number().int().positive().nullable().optional() };

export const debriefRouter = router({
  /** Read a transcript or notes into minutes. Nothing is saved. */
  extract: repProcedure
    .input(z.object({ text: z.string().min(1).max(MAX_DEBRIEF_CHARS * 4), ...ref }))
    .mutation(async ({ ctx, input }) => extractMinutes(await dbOrThrow(), ctx.workspace.id, input).catch(asTrpc)),

  /** A transcript file (.txt, .vtt, .srt, .docx, .pdf) as text. */
  readTranscriptFile: repProcedure
    .input(z.object({ fileName: z.string().max(260), mimeType: z.string().max(120).optional(), base64: z.string().max(22_000_000) }))
    .mutation(async ({ input }) => {
      try {
        const text = await documentText({ fileName: input.fileName, mimeType: input.mimeType, bytes: Buffer.from(input.base64, "base64") });
        // WebVTT/SRT cue numbers and timings are not words anyone said.
        return { text: text.replace(/^WEBVTT.*$/m, "").replace(/^\d+\s*$/gm, "").replace(/^[\d:.,]+\s*-->\s*[\d:.,]+.*$/gm, "").replace(/\n{3,}/g, "\n\n").trim() };
      } catch (e) { return asTrpc(e); }
    }),

  /** Save only what came back ticked. */
  save: repProcedure
    .input(z.object({
      ...ref,
      transcript: z.string().max(500_000).nullable().optional(),
      summary: z.string().max(4000),
      minutes: z.array(z.string().max(1000)).max(40),
      decisions: z.array(z.string().max(1000)).max(30),
      actions: z.array(z.object({ title: z.string().min(1).max(240), dueInDays: z.number().int().min(0).max(365).nullable() })).max(25),
      stageMove: z.object({ toStage: z.string().min(1).max(60) }).nullable(),
    }))
    .mutation(async ({ ctx, input }) => {
      if (!input.opportunityId && !input.meetingId) throw new TRPCError({ code: "BAD_REQUEST", message: "Debrief a deal or a meeting." });
      return saveMinutes(await dbOrThrow(), ctx.workspace.id, { userId: ctx.user.id, name: ctx.user.name ?? null }, input).catch(asTrpc);
    }),

  /** A follow-up email from the minutes, to the meeting's guest or the deal's contact. Saved nowhere and sent by no one. */
  draftFollowUp: repProcedure
    .input(z.object({ ...ref, summary: z.string().max(4000), decisions: z.array(z.string().max(1000)).max(30), actions: z.array(z.string().max(500)).max(25) }))
    .mutation(async ({ ctx, input }): Promise<ReplyDraft> => {
      const db = await dbOrThrow();
      const ws = ctx.workspace.id;
      let to: { email: string; contactId: number | null } | null = null;
      let title: string | null = null;
      if (input.meetingId) {
        const [m] = await db.select().from(meetings).where(and(eq(meetings.id, input.meetingId), eq(meetings.workspaceId, ws))).limit(1);
        if (!m) throw new TRPCError({ code: "NOT_FOUND", message: "Meeting not found" });
        title = m.title;
        if (m.contactEmail) to = { email: m.contactEmail.toLowerCase(), contactId: m.relatedType === "contact" ? m.relatedId : null };
      }
      if (!to && input.opportunityId) {
        const [deal] = await db.select({ id: opportunities.id }).from(opportunities).where(and(eq(opportunities.id, input.opportunityId), eq(opportunities.workspaceId, ws))).limit(1);
        if (!deal) throw new TRPCError({ code: "NOT_FOUND", message: "Deal not found" });
        const roles = await db.select({ contactId: opportunityContactRoles.contactId }).from(opportunityContactRoles)
          .where(and(eq(opportunityContactRoles.workspaceId, ws), eq(opportunityContactRoles.opportunityId, deal.id)));
        for (const r of roles) {
          const [c] = await db.select({ id: contacts.id, email: contacts.email }).from(contacts).where(and(eq(contacts.id, r.contactId), eq(contacts.workspaceId, ws))).limit(1);
          if (c?.email) { to = { email: c.email.toLowerCase(), contactId: c.id }; break; }
        }
      }
      if (!to) throw new TRPCError({ code: "BAD_REQUEST", message: "There's no one with an email address to send it to. Add a contact to the deal first." });
      const res = await invokeLLM({
        task: "outreach",
        workspaceId: ws,
        sendersBrand: true,
        research: await researchUseForRecipient(ws, "reply", { contactId: to.contactId }, [to.email]).catch(() => undefined),
        max_tokens: 700,
        messages: [
          { role: "system", content: "Write a short follow-up email after a meeting: thank them, recap the decisions, list the agreed next steps with who does what, and close. Use only the minutes given; never add a point, a promise, a price or a date that isn't in them. Plain text. First line: \"Subject: ...\" then a blank line, then the body. Use [CONFIRM: what is needed] for a fact you need and don't have. Sign with the sender's first name." },
          { role: "user", content: `${followUpPrompt({ summary: input.summary, decisions: input.decisions, actions: input.actions, meetingTitle: title })}\n<sender>${(ctx.user.name ?? "").replace(/</g, "")}</sender>` },
        ],
      });
      const text = contentText((res as any)?.choices?.[0]?.message?.content).trim();
      const m = /^subject:\s*(.+)\n+([\s\S]+)$/i.exec(text);
      const body = (m?.[2] ?? text).trim();
      if (!body) throw new TRPCError({ code: "BAD_REQUEST", message: "The draft came back empty. Try again." });
      return {
        to: to.email, cc: "", subject: (m?.[1] ?? (title ? `Following up: ${title}` : "Following up")).trim().slice(0, 240), body,
        accountId: await replyAccountFor(db, ws, ctx.user.id, null), inReplyTo: null, threadId: null, times: [],
      };
    }),

  /** Stage moves suggested for a deal, waiting for a decision. */
  suggestionsForDeal: workspaceProcedure
    .input(z.object({ opportunityId: z.number().int().positive() }))
    .query(async ({ ctx, input }) => {
      const db = await dbOrThrow();
      return db.select().from(stageSuggestions)
        .where(and(eq(stageSuggestions.workspaceId, ctx.workspace.id), eq(stageSuggestions.opportunityId, input.opportunityId), eq(stageSuggestions.status, "suggested")))
        .orderBy(desc(stageSuggestions.id)).limit(10);
    }),

  /** Accept a suggested move: whoever claims it moves the deal, through the usual stage change. */
  acceptSuggestion: repProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const db = await dbOrThrow();
      const ws = ctx.workspace.id;
      const [s] = await db.select().from(stageSuggestions).where(and(eq(stageSuggestions.id, input.id), eq(stageSuggestions.workspaceId, ws))).limit(1);
      if (!s) throw new TRPCError({ code: "NOT_FOUND", message: "Suggestion not found" });
      const won = await claimRow(db.update(stageSuggestions).set({ status: "applied", decidedBy: ctx.user.id, decidedAt: new Date() } as never)
        .where(and(eq(stageSuggestions.id, input.id), eq(stageSuggestions.workspaceId, ws), eq(stageSuggestions.status, "suggested"))));
      if (!won) throw new TRPCError({ code: "CONFLICT", message: "Someone already decided this one." });
      try {
        const r = await changeOpportunityStage(db, {
          workspaceId: ws, opportunityId: s.opportunityId, toStage: s.toStage, actorUserId: ctx.user.id, actorName: ctx.user.name ?? null,
          source: "email", note: s.quote ? `Suggested from email: "${s.quote}"` : null,
        });
        return { changed: r.changed };
      } catch (e) {
        await db.update(stageSuggestions).set({ status: "suggested", decidedBy: null, decidedAt: null } as never)
          .where(and(eq(stageSuggestions.id, input.id), eq(stageSuggestions.workspaceId, ws), eq(stageSuggestions.status, "applied")));
        return asTrpc(e);
      }
    }),

  /** The Stage Moves dial (its own, off until an admin turns it on). */
  getStageMoveSettings: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return { mode: "off" as const };
    const [row] = await db.select({ mode: workspaceSettings.stageMoveAutopilotMode }).from(workspaceSettings).where(eq(workspaceSettings.workspaceId, ctx.workspace.id));
    return row ?? { mode: "off" as const };
  }),

  setStageMoveSettings: adminWsProcedure
    .input(z.object({ mode: z.enum(["off", "approval", "auto"]) }))
    .mutation(async ({ ctx, input }) => {
      const db = await dbOrThrow();
      const set = { stageMoveAutopilotMode: input.mode };
      await assertOwnSettings(ctx.workspace.id, set);
      await db.insert(workspaceSettings).values({ workspaceId: ctx.workspace.id, ...set } as never).onDuplicateKeyUpdate({ set });
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "stage_move_autopilot_settings", entityId: ctx.workspace.id, after: input });
      return { ok: true };
    }),

  dismissSuggestion: repProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const db = await dbOrThrow();
      await db.update(stageSuggestions).set({ status: "dismissed", decidedBy: ctx.user.id, decidedAt: new Date() } as never)
        .where(and(eq(stageSuggestions.id, input.id), eq(stageSuggestions.workspaceId, ctx.workspace.id), eq(stageSuggestions.status, "suggested")));
      return { ok: true };
    }),
});
