/**
 * Relationship health and going quiet (MissionForge review section 4, step 4),
 * and the Follow-up Autopilot dial (E3).
 */
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { router } from "../_core/trpc";
import { adminWsProcedure, repProcedure, workspaceProcedure } from "../_core/workspace";
import { getDb } from "../db";
import { accounts, workspaceSettings } from "../../drizzle/schema";
import { recordAudit } from "../audit";
import { bringCheckInBack, checkInsAway, putCheckInAway } from "../services/checkInHolds";
import { accountsWithOpenDeals, draftCheckIn, healthForAccounts } from "../services/relationshipHealth";
import { liveRelationships } from "../services/relationships";
import { assertOwnSettings } from "../services/sharedSettings";

async function dbOrThrow() {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
  return db;
}

const COMPANY = z.object({ accountId: z.number().int().positive() });

async function assertCompany(db: Awaited<ReturnType<typeof dbOrThrow>>, workspaceId: number, accountId: number) {
  const [a] = await db.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.id, accountId), eq(accounts.workspaceId, workspaceId))).limit(1);
  if (!a) throw new TRPCError({ code: "NOT_FOUND", message: "That company isn't in this workspace." });
}

export const relationshipHealthRouter = router({
  /** One company's score, its reasons, its next step, and whether its check-in is put away. */
  forAccount: workspaceProcedure.input(z.object({ accountId: z.number().int().positive() })).query(async ({ ctx, input }) => {
    const db = await dbOrThrow();
    const [h] = await healthForAccounts(db, ctx.workspace.id, [input.accountId]);
    return h ? { ...h, away: (await checkInsAway(db, ctx.workspace.id, [h])).get(h.accountId) ?? null } : null;
  }),

  /** Every live relationship, yours or everybody's, the weakest first (services/relationships.ts). */
  all: workspaceProcedure.input(z.object({ who: z.enum(["me", "all"]) })).query(async ({ ctx, input }) =>
    liveRelationships(await dbOrThrow(), ctx.workspace.id, input.who === "all" ? null : ctx.user.id)),

  /** Companies with an open deal and no touch in 21 days, quietest first, less those whose check-in is put away. */
  goingQuiet: workspaceProcedure.input(z.object({ all: z.boolean().optional() }).optional()).query(async ({ ctx, input }) => {
    const db = await dbOrThrow();
    const rows = (await healthForAccounts(db, ctx.workspace.id, await accountsWithOpenDeals(db, ctx.workspace.id)))
      .filter((h) => h.quiet)
      .map((h) => ({ ...h, mine: h.deal?.ownerUserId === ctx.user.id }));
    const away = await checkInsAway(db, ctx.workspace.id, rows);
    return rows
      .filter((h) => (input?.all || h.mine) && !away.has(h.accountId))
      .sort((a, b) => (b.daysSinceTouch ?? 9999) - (a.daysSinceTouch ?? 9999))
      .slice(0, 100);
  }),

  /** A check-in draft for a company going quiet. Nothing is saved or sent. */
  draftCheckIn: workspaceProcedure.input(z.object({ accountId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    try {
      return await draftCheckIn(await dbOrThrow(), { workspaceId: ctx.workspace.id, userId: ctx.user.id, userName: ctx.user.name ?? null, accountId: input.accountId });
    } catch (e) {
      if (e instanceof TRPCError) throw e;
      throw new TRPCError({ code: /not found/i.test((e as Error).message) ? "NOT_FOUND" : "BAD_REQUEST", message: (e as Error).message });
    }
  }),

  /** Snooze a company's check-in until a time, or with null delete it: away until somebody is in touch. */
  putAwayCheckIn: repProcedure.input(COMPANY.extend({ until: z.string().datetime().nullable() })).mutation(async ({ ctx, input }) => {
    const db = await dbOrThrow();
    const until = input.until ? new Date(input.until) : null;
    if (until && until.getTime() <= Date.now()) throw new TRPCError({ code: "BAD_REQUEST", message: "Choose a later day." });
    await assertCompany(db, ctx.workspace.id, input.accountId);
    await putCheckInAway(db, ctx.workspace.id, input.accountId, until, ctx.user.id);
    await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: until ? "update" : "delete", entityType: "check_in", entityId: input.accountId, after: { until } });
    return { ok: true as const };
  }),

  /** Undo of both. */
  bringBackCheckIn: repProcedure.input(COMPANY).mutation(async ({ ctx, input }) => {
    const db = await dbOrThrow();
    await assertCompany(db, ctx.workspace.id, input.accountId);
    await bringCheckInBack(db, ctx.workspace.id, input.accountId);
    await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "check_in", entityId: input.accountId, after: { until: "now" } });
    return { ok: true as const };
  }),

  getFollowUpSettings: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return { mode: "off" as const, lastRunAt: null as Date | null };
    const [row] = await db.select({ mode: workspaceSettings.followUpAutopilotMode, lastRunAt: workspaceSettings.followUpAutopilotLastRunAt })
      .from(workspaceSettings).where(eq(workspaceSettings.workspaceId, ctx.workspace.id));
    return row ?? { mode: "off" as const, lastRunAt: null };
  }),

  setFollowUpSettings: adminWsProcedure
    .input(z.object({ mode: z.enum(["off", "approval", "auto"]) }))
    .mutation(async ({ ctx, input }) => {
      const db = await dbOrThrow();
      const set = { followUpAutopilotMode: input.mode };
      await assertOwnSettings(ctx.workspace.id, set);
      await db.insert(workspaceSettings).values({ workspaceId: ctx.workspace.id, ...set } as never).onDuplicateKeyUpdate({ set });
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "follow_up_autopilot_settings", entityId: ctx.workspace.id, after: input });
      return { ok: true };
    }),
});
