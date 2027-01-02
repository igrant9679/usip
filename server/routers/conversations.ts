/**
 * conversations router — the /v2/conversations unified inbound-reply inbox +
 * autonomous AI reply handling. Surfaces `email_replies`, runs the reply
 * classifier (8-class taxonomy), and applies per-class actions — the key one
 * being: a positive ("willing_to_meet") reply spawns a meeting proposal,
 * closing the sequence → reply → meeting loop.
 */
import { TRPCError } from "@trpc/server";
import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { emailDrafts, emailLog, emailReplies, unipileAccounts, unipileMessages, users, workspaceSettings } from "../../drizzle/schema";
import { getDb } from "../db";
import { recordAudit } from "../audit";
import { router } from "../_core/trpc";
import { adminWsProcedure, repProcedure, workspaceProcedure } from "../_core/workspace";
import { finishAnswerTasks } from "../services/questionTask";
import { applyReplyAction, classifyReply, runConversationAutopilotForWorkspace, REPLY_CLASSES } from "../services/replyClassifier";
import { awayNoteWaiting, genuineReplyScope, genuineSocialReplyScope, notOurOutreachScope, waitsForAnswer } from "../services/replyScope";
import { replySummary } from "../services/activityMetrics";
import { draftWaitingReply, waitingOnYou } from "../services/waitingOnYou";
import { answering } from "../services/answerReply";
import { replyText } from "../services/emailText";
import { addNamedPerson, namedInReply, namedPeople, newAddresses } from "../services/namedInReply";
import { ownMailboxEmails } from "../services/introductions";
import { inviteAnswersFor } from "../services/inviteAnswers";
import { assertOwnSettings } from "../services/sharedSettings";
import { dealOfReply } from "../services/replyDeal";

/** A reply as a person reads it: its words. The HTML stays here; the page never shows it, and 300 of them are megabytes. */
function asRead(r: typeof emailReplies.$inferSelect) {
  const { bodyHtml, ...rest } = r;
  return { ...rest, bodyText: replyText({ bodyText: r.bodyText, bodyHtml }) };
}

export const conversationsRouter = router({
  /** The deals of whoever wrote it, and who a new one would be with (services/replyDeal.ts). */
  dealOf: workspaceProcedure.input(z.object({ id: z.number().int().positive() })).query(async ({ ctx, input }) => {
    const db = await getDb();
    return db ? dealOfReply(db, ctx.workspace.id, input.id) : null;
  }),

  list: workspaceProcedure
    .input(z.object({
      filter: z.enum(["all", "unhandled", ...REPLY_CLASSES]).optional(),
      unreadOnly: z.boolean().optional(),
      /**
       * Only replies that came into the caller's own mailbox, or answer an email
       * they wrote (`userId` is who the poller filed it under). The one reply workspace's
       * "Mine" filter (audit 2026-10-20, F25).
       */
      mine: z.boolean().optional(),
    }).optional())
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) return [];
      // Push filters + the 300-row cap into SQL — this table can have tens of
      // thousands of replies, so never load them all into memory.
      // Scoped to genuine replies (draft-matched OR campaign-matched — the
      // one shared definition), exactly as `stats` below is — the two must
      // move together or the header counts one population and the list shows
      // another. See the note on stats for what unscoped meant here.
      const conds = [
        eq(emailReplies.workspaceId, ctx.workspace.id),
        genuineReplyScope(),
      ];
      const f = input?.filter;
      if (f === "unhandled") conds.push(waitsForAnswer());
      else if (f && f !== "all") conds.push(eq(emailReplies.replyClass, f));
      if (input?.unreadOnly) conds.push(isNull(emailReplies.readAt));
      if (input?.mine) conds.push(eq(emailReplies.userId, ctx.user.id));
      const rows = await db.select().from(emailReplies)
        .where(and(...conds))
        .orderBy(desc(emailReplies.receivedAt))
        .limit(300);
      /**
       * Which sequence each reply answers (F25: the reply workspace names it, as
       * it names a Revenue Engine campaign). Read from the drafts the replies
       * matched, in this workspace, in one query; null for a campaign reply or
       * a draft written outside a sequence.
       */
      const draftIds = Array.from(new Set(rows.map((r) => r.draftId).filter((x): x is number => typeof x === "number")));
      const seqByDraft = new Map<number, number | null>();
      if (draftIds.length) {
        const drafts = await db.select({ id: emailDrafts.id, sequenceId: emailDrafts.sequenceId }).from(emailDrafts)
          .where(and(eq(emailDrafts.workspaceId, ctx.workspace.id), inArray(emailDrafts.id, draftIds)));
        for (const d of drafts) seqByDraft.set(d.id, d.sequenceId ?? null);
      }
      // Who wrote the email an answer is to, when one of us did by hand.
      const logIds = Array.from(new Set(rows.map((r) => r.answersLogId).filter((x): x is number => typeof x === "number")));
      const writtenBy = new Map<number, { userId: number | null; name: string | null }>();
      if (logIds.length) {
        const logs = await db.select({ id: emailLog.id, userId: emailLog.userId, name: users.name }).from(emailLog).leftJoin(users, eq(users.id, emailLog.userId))
          .where(and(eq(emailLog.workspaceId, ctx.workspace.id), inArray(emailLog.id, logIds)));
        for (const l of logs) writtenBy.set(l.id, { userId: l.userId, name: l.name });
      }
      const [named, invites, moved] = await Promise.all([namedPeople(db, ctx.workspace.id, rows), inviteAnswersFor(db, ctx.workspace.id, rows), newAddresses(db, ctx.workspace.id, rows)]);
      return rows.map((r) => ({ ...asRead(r), sequenceId: r.draftId != null ? seqByDraft.get(r.draftId) ?? null : null, writtenBy: r.answersLogId != null ? writtenBy.get(r.answersLogId) ?? null : null, named: named.get(r.id) ?? [], newAddress: moved.get(r.id) ?? null, invite: invites.get(r.id) ?? null }));
    }),

  /**
   * One reply, for the reply workspace's ?reply=<id> link (F25, batch CONA).
   * Deleted with the uncalled procedures on 2026-11-07 (X6.2) and restored at
   * the merge, now that it has a caller; it reads the same population as the
   * list (genuine replies), so a link cannot open private mail the list hides.
   */
  get: workspaceProcedure.input(z.object({ id: z.number() })).query(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) return null;
    // An older link may name the second copy of an email: open the one kept.
    const [named] = await db.select({ copyOf: emailReplies.copyOf }).from(emailReplies)
      .where(and(eq(emailReplies.id, input.id), eq(emailReplies.workspaceId, ctx.workspace.id)));
    const [row] = await db.select().from(emailReplies)
      .where(and(eq(emailReplies.id, named?.copyOf ?? input.id), eq(emailReplies.workspaceId, ctx.workspace.id), genuineReplyScope()));
    return row ? { ...asRead(row), named: (await namedPeople(db, ctx.workspace.id, [row])).get(row.id) ?? [], newAddress: (await newAddresses(db, ctx.workspace.id, [row])).get(row.id) ?? null, invite: (await inviteAnswersFor(db, ctx.workspace.id, [row])).get(row.id) ?? null } : null;
  }),

  /** What an answer to one reply needs: who it goes to, the mailbox it leaves from, and whether anything stops it. It is sent by mailbox.sendReply. */
  answering: workspaceProcedure.input(z.object({ id: z.number().int() })).query(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    return answering(db, { workspaceId: ctx.workspace.id, userId: ctx.user.id, replyId: input.id });
  }),

  /**
   * Put somebody a reply names into People. The address has to be one the reply
   * holds; the name is the person's to correct. Nobody is written to.
   */
  addNamed: repProcedure
    .input(z.object({ id: z.number().int(), email: z.string().max(320), firstName: z.string().trim().min(1, "Type their first name.").max(80), lastName: z.string().trim().max(80) }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [reply] = await db.select().from(emailReplies)
        .where(and(eq(emailReplies.id, input.id), eq(emailReplies.workspaceId, ctx.workspace.id), genuineReplyScope()));
      const who = reply && namedInReply(reply, await ownMailboxEmails(db, ctx.workspace.id)).find((n) => n.email === input.email.trim().toLowerCase());
      if (!reply || !who) throw new TRPCError({ code: "NOT_FOUND", message: "This reply doesn't name that address." });
      const person = await addNamedPerson(db, ctx.workspace.id, reply, { ...who, firstName: input.firstName, lastName: input.lastName }, ctx.user.id);
      if (!person) throw new TRPCError({ code: "BAD_REQUEST", message: "Type their first and last name." });
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "create", entityType: "prospect", entityId: person.personId, after: { op: "add_named_in_reply", replyId: reply.id, created: person.created } });
      return { personId: person.personId, created: person.created, name: person.name };
    }),

  stats: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return { total: 0, unhandled: 0, awayNotes: 0, needsClassify: 0, willingToMeet: 0, meetingsProposed: 0 };
    // Genuine replies only, from the metrics module (audit 2026-10-20, F44):
    // the Emails page's "inbound" and this total are one count. Unscoped, this
    // counted the owner's entire synced mailbox — 70,484 "unhandled replies" in
    // LSI on 2026-08-16 against a true 0 (services/replyScope.ts).
    return replySummary(db, ctx.workspace.id);
  }),

  /** Classify a single reply with AI. */
  classify: repProcedure.input(z.object({ id: z.number() })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const [reply] = await db.select().from(emailReplies)
      .where(and(eq(emailReplies.id, input.id), eq(emailReplies.workspaceId, ctx.workspace.id)));
    if (!reply) throw new TRPCError({ code: "NOT_FOUND" });
    const cls = await classifyReply(ctx.workspace.id, reply);
    return cls ?? { replyClass: "none_of_the_above", sentiment: "neutral", confidence: 0, reasoning: "", suggestedReply: "" };
  }),

  /** Classify a batch of unclassified replies on-demand (approval — no auto-action). */
  classifyRecent: repProcedure
    .input(z.object({ limit: z.number().int().min(1).max(50).optional() }).optional())
    .mutation(async ({ ctx, input }) => {
      const res = await runConversationAutopilotForWorkspace(ctx.workspace.id, "approval", input?.limit ?? 20);
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "email_reply", entityId: 0, after: { op: "ai_classify", ...res } });
      return res;
    }),

  /** Apply the per-class action for a classified reply (creates meeting/task/suppression). */
  applyAction: repProcedure.input(z.object({ id: z.number() })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const [reply] = await db.select().from(emailReplies)
      .where(and(eq(emailReplies.id, input.id), eq(emailReplies.workspaceId, ctx.workspace.id)));
    if (!reply) throw new TRPCError({ code: "NOT_FOUND" });
    if (!reply.classifiedAt) {
      const cls = await classifyReply(ctx.workspace.id, reply);
      if (cls) {
        reply.replyClass = cls.replyClass as any;
        // `reply` was read BEFORE classifyReply wrote oooReturnsAt, so the
        // stale row would send every first-classify OOO to the 7-day fallback.
        // On the second visit the re-read above already carries it.
        (reply as any).oooReturnsAt = cls.returnsAt || reply.oooReturnsAt;
      }
    }
    const action = await applyReplyAction(ctx.workspace.id, reply, true);
    await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "email_reply", entityId: input.id, after: { op: "apply_reply_action", action } });
    return { action };
  }),

  /**
   * Every away note nobody has dealt with, in one press: what the button on
   * one of them does, for each. Newest first, so the latest date of return
   * holds for somebody who sent two.
   */
  resumeAway: repProcedure.mutation(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const notes = await db.select().from(emailReplies)
      .where(and(eq(emailReplies.workspaceId, ctx.workspace.id), genuineReplyScope(), awayNoteWaiting()))
      .orderBy(desc(emailReplies.receivedAt)).limit(200);
    const out = { resumed: 0, left: 0, moved: 0, noted: 0, failed: 0 };
    for (const note of notes) {
      try {
        const action = await applyReplyAction(ctx.workspace.id, note, true);
        if (action === "ooo_snoozed") out.resumed++;
        else if (action === "contact_flagged_departed") out.left++;
        else if (action === "address_task") out.moved++;
        else out.noted++;
      } catch (e) {
        console.error(`[conversations] resuming away note ${note.id} failed:`, e);
        out.failed++;
      }
    }
    await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "email_reply", entityId: 0, after: { op: "resume_away", ...out } });
    return out;
  }),

  markHandled: repProcedure.input(z.object({ id: z.number() })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    await db.update(emailReplies).set({ handledAt: new Date(), handledBy: "user", readAt: new Date() } as never)
      .where(and(eq(emailReplies.id, input.id), eq(emailReplies.workspaceId, ctx.workspace.id)));
    await finishAnswerTasks(db, ctx.workspace.id, "reply", [input.id]);
    return { ok: true };
  }),

  markRead: repProcedure.input(z.object({ id: z.number(), read: z.boolean().default(true) })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    await db.update(emailReplies).set({ readAt: input.read ? new Date() : null } as never)
      .where(and(eq(emailReplies.id, input.id), eq(emailReplies.workspaceId, ctx.workspace.id)));
    return { ok: true };
  }),

  /**
   * "Waiting on you" (step 3, E2): emails from known people and companies
   * whose last word is theirs, one row per person, from the last 14 days.
   * Mine by default; everyone's with all.
   */
  waitingOnYou: workspaceProcedure
    .input(z.object({ all: z.boolean().optional() }).optional())
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) return [];
      return waitingOnYou(db, ctx.workspace.id, { userId: input?.all ? undefined : ctx.user.id });
    }),

  /** A reply to a waiting email, for the person to edit and send. Nothing is saved or sent. */
  draftWaitingReply: repProcedure
    .input(z.object({ id: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      return draftWaitingReply(db, { workspaceId: ctx.workspace.id, userId: ctx.user.id, userName: ctx.user.name ?? null, emailReplyId: input.id })
        .catch((e: Error) => { throw new TRPCError({ code: e.message === "Email not found" ? "NOT_FOUND" : "BAD_REQUEST", message: e.message }); });
    }),

  /** Ensure the reply is classified and return the AI-suggested reply body. */
  draftReply: repProcedure.input(z.object({ id: z.number() })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const [reply] = await db.select().from(emailReplies)
      .where(and(eq(emailReplies.id, input.id), eq(emailReplies.workspaceId, ctx.workspace.id)));
    if (!reply) throw new TRPCError({ code: "NOT_FOUND" });
    if (reply.suggestedReply) return { body: reply.suggestedReply };
    const cls = await classifyReply(ctx.workspace.id, reply);
    return { body: cls?.suggestedReply ?? "" };
  }),

  // ─── Social channel (inbound LinkedIn/WhatsApp/… messages) ──────────────
  // Same 8-class taxonomy as email, stored on unipile_messages (Migration
  // 0106). Surfaced as a parallel feed so the Conversations page can show both
  // Email and Social, and approval-mode social actions stay visible.
  socialList: workspaceProcedure
    .input(z.object({
      filter: z.enum(["all", "unhandled", "not_our_outreach", ...REPLY_CLASSES]).optional(),
      unreadOnly: z.boolean().optional(),
      /** Only messages to the caller's own connected accounts (F25's "Mine"). */
      mine: z.boolean().optional(),
    }).optional())
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) return [];
      const conds = [
        eq(unipileMessages.workspaceId, ctx.workspace.id),
        eq(unipileMessages.direction, "inbound"),
      ];
      const f = input?.filter;
      // Default to outreach we started (replyScope.ts), with the complement
      // reachable rather than hidden: a stranger's DM is still a message the
      // rep may want, it is just not a reply and is never counted as one.
      if (f === "not_our_outreach") conds.push(notOurOutreachScope());
      else conds.push(genuineSocialReplyScope());
      if (f === "unhandled") conds.push(isNull(unipileMessages.handledAt));
      // "not_our_outreach" is a SCOPE, not a class — falling through to the
      // replyClass branch would compare it against a column it never appears in
      // and the tab would show nothing.
      else if (f && f !== "all" && f !== "not_our_outreach") conds.push(eq(unipileMessages.replyClass, f));
      if (input?.unreadOnly) conds.push(isNull(unipileMessages.readAt));
      if (input?.mine) {
        const own = await db.select({ id: unipileAccounts.unipileAccountId }).from(unipileAccounts)
          .where(and(eq(unipileAccounts.workspaceId, ctx.workspace.id), eq(unipileAccounts.userId, ctx.user.id)));
        if (own.length === 0) return [];
        conds.push(inArray(unipileMessages.unipileAccountId, own.map((a) => a.id)));
      }
      return db.select().from(unipileMessages)
        .where(and(...conds))
        .orderBy(desc(unipileMessages.createdAt))
        .limit(300);
    }),

  socialStats: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return { total: 0, unhandled: 0, needsClassify: 0, willingToMeet: 0, meetingsProposed: 0 };
    const [row] = await db.select({
      total: sql<number>`count(*)`,
      unhandled: sql<number>`sum(case when \`handledAt\` is null then 1 else 0 end)`,
      needsClassify: sql<number>`sum(case when \`classifiedAt\` is null then 1 else 0 end)`,
      willingToMeet: sql<number>`sum(case when \`replyClass\` = 'willing_to_meet' then 1 else 0 end)`,
      meetingsProposed: sql<number>`sum(case when \`autoActionTaken\` = 'meeting_proposed' then 1 else 0 end)`,
    // Scoped exactly as socialList is, or the header counts one population and
    // the rows show another — the same trap `stats` above fell into. Unscoped,
    // every cold DM and recruiter pitch read as a reply to our outreach.
    }).from(unipileMessages)
      .where(and(
        eq(unipileMessages.workspaceId, ctx.workspace.id),
        eq(unipileMessages.direction, "inbound"),
        genuineSocialReplyScope(),
      ));
    return {
      total: Number(row?.total ?? 0),
      unhandled: Number(row?.unhandled ?? 0),
      needsClassify: Number(row?.needsClassify ?? 0),
      willingToMeet: Number(row?.willingToMeet ?? 0),
      meetingsProposed: Number(row?.meetingsProposed ?? 0),
    };
  }),

  markSocialHandled: repProcedure.input(z.object({ id: z.number() })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    await db.update(unipileMessages).set({ handledAt: new Date(), readAt: new Date() } as never)
      .where(and(eq(unipileMessages.id, input.id), eq(unipileMessages.workspaceId, ctx.workspace.id)));
    await finishAnswerTasks(db, ctx.workspace.id, "message", [input.id]);
    return { ok: true };
  }),

  markSocialRead: repProcedure.input(z.object({ id: z.number(), read: z.boolean().default(true) })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    await db.update(unipileMessages).set({ readAt: input.read ? new Date() : null } as never)
      .where(and(eq(unipileMessages.id, input.id), eq(unipileMessages.workspaceId, ctx.workspace.id)));
    return { ok: true };
  }),

  getAutopilotSettings: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return { mode: "off" as const, dailyCap: 100, lastRunAt: null as Date | null, startsDeals: false };
    const [row] = await db.select({
      mode: workspaceSettings.conversationAutopilotMode,
      dailyCap: workspaceSettings.conversationAutopilotDailyCap,
      lastRunAt: workspaceSettings.conversationAutopilotLastRunAt,
      startsDeals: workspaceSettings.replyStartsDeal,
    }).from(workspaceSettings).where(eq(workspaceSettings.workspaceId, ctx.workspace.id));
    return row ?? { mode: "off" as const, dailyCap: 100, lastRunAt: null, startsDeals: false };
  }),

  setAutopilotSettings: adminWsProcedure
    .input(z.object({
      mode: z.enum(["off", "approval", "auto"]).optional(), dailyCap: z.number().int().min(1).max(1000).optional(),
      /** An answer that shows interest starts the deal by itself (services/interestDeal.ts). */
      startsDeals: z.boolean().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const set: any = {};
      if (input.mode !== undefined) set.conversationAutopilotMode = input.mode;
      if (input.dailyCap !== undefined) set.conversationAutopilotDailyCap = input.dailyCap;
      if (input.startsDeals !== undefined) set.replyStartsDeal = input.startsDeals;
      if (!Object.keys(set).length) return { ok: true };
      await assertOwnSettings(ctx.workspace.id, set);
      await db.insert(workspaceSettings)
        .values({ workspaceId: ctx.workspace.id, ...set } as never)
        .onDuplicateKeyUpdate({ set });
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "conversation_autopilot_settings", entityId: ctx.workspace.id, after: input });
      return { ok: true };
    }),
});
