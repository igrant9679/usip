/**
 * The proposal library (proposals step 1, 2026-12-08): the case studies,
 * services and team bios the proposal drafter may draw on, and the
 * workspace's standing instructions for it. Modelled on MissionForge's
 * Library. Read by services/proposalDraft.ts.
 *
 * Anyone in the workspace can read it; reps and up add and edit entries;
 * the standing instructions, which shape every proposal, are a manager's.
 */
import { TRPCError } from "@trpc/server";
import { and, asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { proposalLibrary, proposals, proposalTemplates } from "../../drizzle/schema";
import { getDb } from "../db";
import { router } from "../_core/trpc";
import { managerProcedure, repProcedure, workspaceProcedure } from "../_core/workspace";
import { normalizeSectionPlan, PROPOSAL_LIBRARY_KINDS, sectionPlanOf } from "@shared/proposalSections";

async function db() {
  const d = await getDb();
  if (!d) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  return d;
}

const entryInput = z.object({
  kind: z.enum(PROPOSAL_LIBRARY_KINDS),
  title: z.string().trim().min(1).max(255),
  subtitle: z.string().trim().max(255).nullable().optional(),
  body: z.string().max(20000).nullable().optional(),
  outcome: z.string().max(2000).nullable().optional(),
  tags: z.string().trim().max(500).nullable().optional(),
  sortOrder: z.number().int().min(0).max(100000).optional(),
});

export const proposalLibraryRouter = router({
  /** Every entry, in the library's order, and the standing instructions. */
  list: workspaceProcedure.query(async ({ ctx }) => {
    const d = await db();
    const rows = await d.select().from(proposalLibrary)
      .where(eq(proposalLibrary.workspaceId, ctx.workspace.id))
      .orderBy(asc(proposalLibrary.sortOrder), asc(proposalLibrary.id));
    return {
      entries: rows.filter((r) => r.kind !== "instructions"),
      instructions: rows.find((r) => r.kind === "instructions")?.body ?? "",
    };
  }),

  create: repProcedure.input(entryInput).mutation(async ({ ctx, input }) => {
    const d = await db();
    await d.insert(proposalLibrary).values({
      workspaceId: ctx.workspace.id,
      kind: input.kind,
      title: input.title,
      subtitle: input.subtitle ?? null,
      body: input.body ?? null,
      outcome: input.outcome ?? null,
      tags: input.tags ?? null,
      sortOrder: input.sortOrder ?? 0,
      createdBy: ctx.user.id,
    } as never);
    return { ok: true };
  }),

  update: repProcedure.input(entryInput.extend({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
    const d = await db();
    const { id, ...rest } = input;
    const [row] = await d.select({ kind: proposalLibrary.kind }).from(proposalLibrary)
      .where(and(eq(proposalLibrary.id, id), eq(proposalLibrary.workspaceId, ctx.workspace.id))).limit(1);
    // The instructions row is not an entry: it changes only through setInstructions.
    if (!row || row.kind === "instructions") throw new TRPCError({ code: "NOT_FOUND", message: "That entry is not in this workspace's library." });
    await d.update(proposalLibrary).set({
      kind: rest.kind,
      title: rest.title,
      subtitle: rest.subtitle ?? null,
      body: rest.body ?? null,
      outcome: rest.outcome ?? null,
      tags: rest.tags ?? null,
      ...(rest.sortOrder !== undefined ? { sortOrder: rest.sortOrder } : {}),
    } as never).where(and(eq(proposalLibrary.id, id), eq(proposalLibrary.workspaceId, ctx.workspace.id)));
    return { ok: true };
  }),

  remove: repProcedure.input(z.object({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
    const d = await db();
    await d.delete(proposalLibrary).where(and(
      eq(proposalLibrary.id, input.id),
      eq(proposalLibrary.workspaceId, ctx.workspace.id),
      // Entries only, never the instructions row.
      inArray(proposalLibrary.kind, [...PROPOSAL_LIBRARY_KINDS]),
    ));
    return { ok: true };
  }),

  /** The workspace's standing instructions for the drafter; empty clears them. */
  setInstructions: managerProcedure.input(z.object({ text: z.string().max(4000) })).mutation(async ({ ctx, input }) => {
    const d = await db();
    const text = input.text.trim();
    const [row] = await d.select({ id: proposalLibrary.id }).from(proposalLibrary)
      .where(and(eq(proposalLibrary.workspaceId, ctx.workspace.id), eq(proposalLibrary.kind, "instructions"))).limit(1);
    if (row) {
      await d.update(proposalLibrary).set({ body: text } as never)
        .where(and(eq(proposalLibrary.id, row.id), eq(proposalLibrary.workspaceId, ctx.workspace.id)));
    } else if (text) {
      await d.insert(proposalLibrary).values({
        workspaceId: ctx.workspace.id, kind: "instructions", title: "Standing instructions", body: text, createdBy: ctx.user.id,
      } as never);
    }
    return { ok: true };
  }),

  /* ── Templates (proposals step 1, PR B) ─────────────────────────────────
     A named list of sections a new proposal starts with. Copied into the
     proposal when it is made, so editing a template never changes one that
     exists. A manager's, like the standing instructions: they shape every
     proposal made from them. */

  templates: workspaceProcedure.query(async ({ ctx }) => {
    const d = await db();
    const rows = await d.select().from(proposalTemplates)
      .where(eq(proposalTemplates.workspaceId, ctx.workspace.id))
      .orderBy(asc(proposalTemplates.name), asc(proposalTemplates.id));
    return rows.map((r) => ({ id: r.id, name: r.name, description: r.description, sections: sectionPlanOf(r.sections) }));
  }),

  saveTemplate: managerProcedure.input(z.object({
    id: z.number().int().optional(),
    name: z.string().trim().min(1).max(160),
    description: z.string().max(2000).nullable().optional(),
    sections: z.array(z.any()).min(1).max(40),
  })).mutation(async ({ ctx, input }) => {
    const d = await db();
    const sections = normalizeSectionPlan(input.sections);
    if (!sections) throw new TRPCError({ code: "BAD_REQUEST", message: "A template needs at least one section with a name." });
    const values = { name: input.name, description: input.description?.trim() || null, sections };
    if (input.id) {
      const [row] = await d.select({ id: proposalTemplates.id }).from(proposalTemplates)
        .where(and(eq(proposalTemplates.id, input.id), eq(proposalTemplates.workspaceId, ctx.workspace.id))).limit(1);
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "That template is not in this workspace." });
      await d.update(proposalTemplates).set(values as never)
        .where(and(eq(proposalTemplates.id, input.id), eq(proposalTemplates.workspaceId, ctx.workspace.id)));
      return { id: input.id };
    }
    const [res] = await d.insert(proposalTemplates).values({ workspaceId: ctx.workspace.id, createdBy: ctx.user.id, ...values } as never);
    return { id: (res as { insertId: number }).insertId };
  }),

  removeTemplate: managerProcedure.input(z.object({ id: z.number().int() })).mutation(async ({ ctx, input }) => {
    const d = await db();
    // Proposals made from it keep their own copy of its sections.
    await d.delete(proposalTemplates)
      .where(and(eq(proposalTemplates.id, input.id), eq(proposalTemplates.workspaceId, ctx.workspace.id)));
    return { ok: true };
  }),

  /** A proposal's sections (with their instructions) as a new template. */
  templateFromProposal: managerProcedure.input(z.object({ proposalId: z.number().int(), name: z.string().trim().min(1).max(160) }))
    .mutation(async ({ ctx, input }) => {
      const d = await db();
      const [p] = await d.select({ sectionPlan: proposals.sectionPlan }).from(proposals)
        .where(and(eq(proposals.id, input.proposalId), eq(proposals.workspaceId, ctx.workspace.id))).limit(1);
      if (!p) throw new TRPCError({ code: "NOT_FOUND", message: "Proposal not found" });
      const [res] = await d.insert(proposalTemplates).values({
        workspaceId: ctx.workspace.id, createdBy: ctx.user.id, name: input.name, description: null, sections: sectionPlanOf(p.sectionPlan),
      } as never);
      return { id: (res as { insertId: number }).insertId };
    }),
});
