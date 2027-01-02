/**
 * stageGuide.ts — what a deal's stage asks for, and which of it is done
 * (owner, 2027-01-01: guide the sale stage by stage).
 *
 * The stage holds the steps (crm_pipeline_stages.goal and .steps); a row in
 * deal_stage_steps says one is done on one deal, by its words. A step an admin
 * rewords is another step, and not done yet.
 */
import { TRPCError } from "@trpc/server";
import { and, asc, eq, inArray } from "drizzle-orm";
import { crmPipelines, crmPipelineStages, dealStageSteps, opportunities, users } from "../../drizzle/schema";
import { sameStep, storedSteps } from "@shared/stageGuide";
import type { getDb } from "../db";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

export type StageGuide = {
  stage: string; label: string; goal: string | null;
  steps: Array<{ step: string; done: { at: Date; by: string | null } | null }>;
  /** The next open stage of its pipeline, or the one that wins it. */
  next: { key: string; label: string } | null;
};

/** The deal's stage in its own pipeline, and that pipeline's stages in order. */
async function whereItStands(db: Db, workspaceId: number, dealId: number) {
  const [deal] = await db.select({ stage: opportunities.stage, pipelineId: opportunities.pipelineId }).from(opportunities)
    .where(and(eq(opportunities.id, dealId), eq(opportunities.workspaceId, workspaceId))).limit(1);
  if (!deal) return null;
  const pipelineId = deal.pipelineId ?? (await db.select({ id: crmPipelines.id }).from(crmPipelines)
    .where(and(eq(crmPipelines.workspaceId, workspaceId), eq(crmPipelines.isDefault, true))).orderBy(asc(crmPipelines.id)).limit(1))[0]?.id;
  if (!pipelineId) return null;
  const stages = await db.select().from(crmPipelineStages)
    .where(and(eq(crmPipelineStages.workspaceId, workspaceId), eq(crmPipelineStages.pipelineId, pipelineId)))
    .orderBy(asc(crmPipelineStages.sortOrder), asc(crmPipelineStages.id));
  const at = stages.findIndex((s) => s.key === deal.stage);
  return at < 0 ? null : { stage: stages[at], after: stages.slice(at + 1) };
}

/** What to do now on this deal. Null where there is no such deal, or its stage isn't in its pipeline. */
export async function stageGuide(db: Db, workspaceId: number, dealId: number): Promise<StageGuide | null> {
  const stands = await whereItStands(db, workspaceId, dealId);
  if (!stands) return null;
  const { stage, after } = stands;
  const steps = storedSteps(stage.steps);
  const done = steps.length ? await db.select({ step: dealStageSteps.step, at: dealStageSteps.doneAt, by: users.name }).from(dealStageSteps)
    .leftJoin(users, eq(users.id, dealStageSteps.doneByUserId))
    .where(and(eq(dealStageSteps.workspaceId, workspaceId), eq(dealStageSteps.opportunityId, dealId), eq(dealStageSteps.stage, stage.key))) : [];
  const next = stage.isWon || stage.isLost ? undefined : after.find((s) => !s.isLost);
  return {
    stage: stage.key, label: stage.label, goal: stage.goal?.trim() || null,
    steps: steps.map((step) => {
      const d = done.find((x) => sameStep(x.step, step));
      return { step, done: d ? { at: d.at, by: d.by ?? null } : null };
    }),
    next: next ? { key: next.key, label: next.label } : null,
  };
}

/** One step of the stage a deal is in, done or not. */
export async function markStep(db: Db, workspaceId: number, userId: number, input: { id: number; stage: string; step: string; done: boolean }): Promise<void> {
  const stands = await whereItStands(db, workspaceId, input.id);
  if (!stands) throw new TRPCError({ code: "NOT_FOUND", message: "This deal no longer exists." });
  if (stands.stage.key !== input.stage) throw new TRPCError({ code: "CONFLICT", message: `Somebody moved this deal to ${stands.stage.label}. Its steps are on the page now.` });
  const step = storedSteps(stands.stage.steps).find((s) => sameStep(s, input.step));
  if (!step) throw new TRPCError({ code: "CONFLICT", message: "An admin changed this stage's steps. The new ones are on the page now." });
  if (input.done) {
    // A second press, or a colleague's at the same time, leaves the first.
    await db.insert(dealStageSteps).values({ workspaceId, opportunityId: input.id, stage: input.stage, step, doneByUserId: userId })
      .onDuplicateKeyUpdate({ set: { step } });
  } else {
    await db.delete(dealStageSteps).where(and(
      eq(dealStageSteps.workspaceId, workspaceId), eq(dealStageSteps.opportunityId, input.id), eq(dealStageSteps.stage, input.stage), eq(dealStageSteps.step, step)));
  }
}

/** For a board: how many of its stage's steps each of these deals has done. Only deals whose stage has any. */
export async function stepsDone(db: Db, workspaceId: number, pipelineId: number, deals: Array<{ id: number; stage: string }>): Promise<Map<number, { done: number; of: number }>> {
  const out = new Map<number, { done: number; of: number }>();
  const stages = await db.select({ key: crmPipelineStages.key, steps: crmPipelineStages.steps }).from(crmPipelineStages)
    .where(and(eq(crmPipelineStages.workspaceId, workspaceId), eq(crmPipelineStages.pipelineId, pipelineId)));
  const stepsOf = new Map(stages.map((s) => [s.key, storedSteps(s.steps)]));
  const guided = deals.filter((d) => stepsOf.get(d.stage)?.length);
  for (const d of guided) out.set(d.id, { done: 0, of: stepsOf.get(d.stage)!.length });
  // MySQL reads the whole table when one list is much longer.
  for (let i = 0; i < guided.length; i += 150) {
    const part = guided.slice(i, i + 150);
    const rows = await db.select({ id: dealStageSteps.opportunityId, stage: dealStageSteps.stage, step: dealStageSteps.step }).from(dealStageSteps)
      .where(and(eq(dealStageSteps.workspaceId, workspaceId), inArray(dealStageSteps.opportunityId, part.map((d) => d.id))));
    for (const r of rows) {
      const d = part.find((x) => x.id === r.id)!;
      if (r.stage === d.stage && stepsOf.get(d.stage)!.some((s) => sameStep(s, r.step))) out.get(d.id)!.done++;
    }
  }
  return out;
}
