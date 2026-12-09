/**
 * The proposal reviewer, the readiness check and win/loss (MissionForge
 * review P5 and P6, step 6). services/proposalReview.ts does the work.
 * Review and Draft a case study spend AI, on a click only; nothing here
 * sends anything or changes a section.
 */
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router } from "../_core/trpc";
import { repProcedure, workspaceProcedure } from "../_core/workspace";
import { getDb } from "../db";
import { recordAudit } from "../audit";
import {
  draftCaseStudy, proposalReadiness, recordOutcome, REVIEW_LENSES, reviewProposal, saveWinningExamples, winLossSummary,
} from "../services/proposalReview";
import { LOSS_REASONS, WIN_REASONS } from "@shared/proposalOutcome";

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
const id = z.object({ proposalId: z.number().int().positive() });

export const proposalReviewRouter = router({
  /** What must be true before it goes to the client. Reads only. */
  readiness: workspaceProcedure.input(id).query(async ({ ctx, input }) =>
    proposalReadiness(await dbOrThrow(), ctx.workspace.id, input.proposalId).catch(asTrpc)),

  /** Read the draft as one of the client's buyers. Stores the review; changes no section. */
  review: repProcedure
    .input(id.extend({ lens: z.enum(REVIEW_LENSES) }))
    .mutation(async ({ ctx, input }) => reviewProposal(await dbOrThrow(), ctx.workspace.id, input.proposalId, input.lens).catch(asTrpc)),

  /** Why it was won or lost. */
  recordOutcome: repProcedure
    .input(id.extend({ reason: z.enum([...new Set([...WIN_REASONS, ...LOSS_REASONS])] as [string, ...string[]]), note: z.string().max(2000).nullable().optional() }))
    .mutation(async ({ ctx, input }) => {
      await recordOutcome(await dbOrThrow(), ctx.workspace.id, input.proposalId, input.reason, input.note ?? null).catch(asTrpc);
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "proposal_outcome", entityId: input.proposalId, after: { reason: input.reason } });
      return { ok: true };
    }),

  /** Keep a won proposal's sections as examples the drafter reads. */
  saveWinningExamples: repProcedure
    .input(id.extend({ sectionKeys: z.array(z.string().max(64)).min(1).max(30) }))
    .mutation(async ({ ctx, input }) => ({
      saved: await saveWinningExamples(await dbOrThrow(), ctx.workspace.id, ctx.user.id, input.proposalId, input.sectionKeys).catch(asTrpc),
    })),

  /** A case study drafted from a won proposal, for the person to check; it is saved only from the library form. */
  draftCaseStudy: repProcedure
    .input(id)
    .mutation(async ({ ctx, input }) => draftCaseStudy(await dbOrThrow(), ctx.workspace.id, input.proposalId).catch(asTrpc)),

  /** Won and lost over the last year, and why. */
  winLoss: workspaceProcedure
    .input(z.object({ days: z.number().int().min(30).max(730).default(365) }).optional())
    .query(async ({ ctx, input }) => winLossSummary(await dbOrThrow(), ctx.workspace.id, input?.days ?? 365)),
});
