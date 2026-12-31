/**
 * The Monday brief (MissionForge review section 5, step 6). Preview works it
 * out now; "Put it in my drafts" adds it to the email drafts for review;
 * the Draft setting does that for the owner every Monday morning. Nothing
 * here sends an email.
 */
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import { router } from "../_core/trpc";
import { adminWsProcedure, repProcedure, workspaceProcedure } from "../_core/workspace";
import { getDb } from "../db";
import { workspaceSettings } from "../../drizzle/schema";
import { briefText, buildMondayBrief, draftBriefTo } from "../services/mondayBrief";
import { getRevenueSettings } from "../services/workspaceRevenue";
import { assertOwnSettings } from "../services/sharedSettings";

async function dbOrThrow() {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
  return db;
}

export const mondayBriefRouter = router({
  preview: workspaceProcedure.query(async ({ ctx }) => {
    const db = await dbOrThrow();
    const brief = await buildMondayBrief(db, ctx.workspace.id);
    const { currency } = await getRevenueSettings(ctx.workspace.id);
    return { brief, ...briefText(brief, currency), currency };
  }),

  draftToMe: repProcedure.mutation(async ({ ctx }) => {
    const db = await dbOrThrow();
    const { currency } = await getRevenueSettings(ctx.workspace.id);
    const draftId = await draftBriefTo(db, ctx.workspace.id, ctx.user.id, new Date(), currency);
    if (!draftId) throw new TRPCError({ code: "BAD_REQUEST", message: "Your account has no email address to address it to." });
    return { draftId };
  }),

  getSettings: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return { mode: "off" as const, lastAt: null };
    const [row] = await db.select({ mode: workspaceSettings.mondayBriefMode, lastAt: workspaceSettings.mondayBriefLastAt }).from(workspaceSettings).where(eq(workspaceSettings.workspaceId, ctx.workspace.id));
    return row ?? { mode: "off" as const, lastAt: null };
  }),

  setSettings: adminWsProcedure.input(z.object({ mode: z.enum(["off", "draft"]) })).mutation(async ({ ctx, input }) => {
    const db = await dbOrThrow();
    const set = { mondayBriefMode: input.mode };
    await assertOwnSettings(ctx.workspace.id, set);
    await db.insert(workspaceSettings).values({ workspaceId: ctx.workspace.id, ...set } as never).onDuplicateKeyUpdate({ set });
    return { ok: true };
  }),
});
