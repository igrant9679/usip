/**
 * Account plans (MissionForge review section 4, step 6). One per company:
 * generated from the records on a click (it spends AI), edited by the team,
 * its actions made into tasks on request. services/accountPlans.ts.
 */
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { router } from "../_core/trpc";
import { repProcedure, workspaceProcedure } from "../_core/workspace";
import { getDb } from "../db";
import { accountPlans } from "../../drizzle/schema";
import { assertRowInWorkspace } from "../services/foreignIds";
import { actionsToTasks, generateAccountPlan, planContentOf, savePlan } from "../services/accountPlans";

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
const acct = z.object({ accountId: z.number().int().positive() });
const text = (n: number) => z.string().max(n);
const contentInput = z.object({
  summary: text(2000),
  objectives: z.array(text(400)).max(10),
  stakeholders: z.array(z.object({ name: text(120), role: text(120), stance: text(200) })).max(15),
  facts: z.array(z.object({ text: text(400), visibility: z.enum(["public", "internal"]) })).max(30),
  risks: z.array(text(400)).max(10),
  actions: z.array(z.object({ title: text(240), dueInDays: z.number().int().min(0).max(365).nullable(), taskId: z.number().int().nullable() })).max(15),
});

export const accountPlansRouter = router({
  get: workspaceProcedure.input(acct).query(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) return null;
    const [row] = await db.select().from(accountPlans).where(and(eq(accountPlans.workspaceId, ctx.workspace.id), eq(accountPlans.accountId, input.accountId))).limit(1);
    return row ? { content: planContentOf(row.content), generatedAt: row.generatedAt, updatedAt: row.updatedAt } : null;
  }),

  generate: repProcedure.input(acct).mutation(async ({ ctx, input }) =>
    generateAccountPlan(await dbOrThrow(), ctx.workspace.id, ctx.user.id, input.accountId).catch(asTrpc)),

  /** The team's edits. A task an action already made keeps its link. */
  save: repProcedure.input(acct.extend({ content: contentInput })).mutation(async ({ ctx, input }) => {
    const db = await dbOrThrow();
    await assertRowInWorkspace(db, "account", input.accountId, ctx.workspace.id);
    // A task link comes only from toTasks: keep the ones the stored plan
    // already has and drop any other id the browser sends.
    const [row] = await db.select({ content: accountPlans.content }).from(accountPlans)
      .where(and(eq(accountPlans.workspaceId, ctx.workspace.id), eq(accountPlans.accountId, input.accountId))).limit(1);
    const known = new Set(row ? planContentOf(row.content).actions.map((a) => a.taskId).filter((x): x is number => x != null) : []);
    const content = planContentOf(input.content);
    content.actions = content.actions.map((a) => ({ ...a, taskId: a.taskId != null && known.has(a.taskId) ? a.taskId : null }));
    await savePlan(db, ctx.workspace.id, ctx.user.id, input.accountId, content);
    return { ok: true };
  }),

  toTasks: repProcedure.input(acct.extend({ indexes: z.array(z.number().int().min(0).max(14)).min(1).max(15) })).mutation(async ({ ctx, input }) => ({
    made: await actionsToTasks(await dbOrThrow(), ctx.workspace.id, ctx.user.id, input.accountId, input.indexes).catch(asTrpc),
  })),
});
