/**
 * Relationship health and going quiet (MissionForge review section 4, step 4),
 * and the Follow-up Autopilot dial (E3).
 */
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import { router } from "../_core/trpc";
import { adminWsProcedure, workspaceProcedure } from "../_core/workspace";
import { getDb } from "../db";
import { workspaceSettings } from "../../drizzle/schema";
import { recordAudit } from "../audit";
import { accountsWithOpenDeals, draftCheckIn, healthForAccounts } from "../services/relationshipHealth";
import { liveRelationships } from "../services/relationships";
import { assertOwnSettings } from "../services/sharedSettings";

async function dbOrThrow() {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
  return db;
}

export const relationshipHealthRouter = router({
  /** One company's score, its reasons and its next step. */
  forAccount: workspaceProcedure.input(z.object({ accountId: z.number().int().positive() })).query(async ({ ctx, input }) => {
    const [h] = await healthForAccounts(await dbOrThrow(), ctx.workspace.id, [input.accountId]);
    return h ?? null;
  }),

  /** Every live relationship, yours or everybody's, the weakest first (services/relationships.ts). */
  all: workspaceProcedure.input(z.object({ who: z.enum(["me", "all"]) })).query(async ({ ctx, input }) =>
    liveRelationships(await dbOrThrow(), ctx.workspace.id, input.who === "all" ? null : ctx.user.id)),

  /** Companies with an open deal and no touch in 21 days, quietest first. */
  goingQuiet: workspaceProcedure.input(z.object({ all: z.boolean().optional() }).optional()).query(async ({ ctx, input }) => {
    const db = await dbOrThrow();
    const rows = (await healthForAccounts(db, ctx.workspace.id, await accountsWithOpenDeals(db, ctx.workspace.id)))
      .filter((h) => h.quiet)
      .map((h) => ({ ...h, mine: h.deal?.ownerUserId === ctx.user.id }));
    return rows
      .filter((h) => input?.all || h.mine)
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
