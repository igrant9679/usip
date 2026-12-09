/**
 * Deal qualification (MissionForge review section 5, step 6). Suggest spends
 * AI on a click and stores nothing; Save stores the answers and the score.
 */
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { router } from "../_core/trpc";
import { repProcedure, workspaceProcedure } from "../_core/workspace";
import { getDb } from "../db";
import { dealQualifications } from "../../drizzle/schema";
import { cleanNotes, saveQualification, suggestQualification } from "../services/qualification";
import { cleanScores, qualificationBand, qualificationScore } from "@shared/qualification";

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
const deal = z.object({ opportunityId: z.number().int().positive() });

export const qualificationRouter = router({
  get: workspaceProcedure.input(deal).query(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) return null;
    const [row] = await db.select().from(dealQualifications)
      .where(and(eq(dealQualifications.workspaceId, ctx.workspace.id), eq(dealQualifications.opportunityId, input.opportunityId))).limit(1);
    if (!row) return null;
    const scores = cleanScores(row.scores);
    const score = qualificationScore(scores);
    return { scores, notes: cleanNotes(row.notes), score, band: qualificationBand(score), updatedAt: row.updatedAt };
  }),

  suggest: repProcedure.input(deal).mutation(async ({ ctx, input }) =>
    suggestQualification(await dbOrThrow(), ctx.workspace.id, input.opportunityId).catch(asTrpc)),

  save: repProcedure
    .input(deal.extend({ scores: z.record(z.string(), z.number().int().min(0).max(5)), notes: z.record(z.string(), z.string().max(300)).optional() }))
    .mutation(async ({ ctx, input }) => {
      const score = await saveQualification(await dbOrThrow(), ctx.workspace.id, ctx.user.id, input.opportunityId, input.scores, input.notes ?? {}).catch(asTrpc);
      return { score, band: qualificationBand(score) };
    }),
});
