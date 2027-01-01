/**
 * forms router — lead-capture forms (/v2/forms) with autonomous submission
 * handling. A public submission (no auth) can:
 *   1. create a lead,
 *   2. auto-route it to a rep via the existing leadRouting rules (routeLeadOwner),
 *   3. auto-enroll the lead into a sequence,
 * feeding the top of the autonomous pipeline with zero manual steps.
 */
import { visiting } from "../_core/requestContext";
import { keepVisitorFailure } from "../failedCalls";
import { TRPCError } from "@trpc/server";
import { and, desc, eq, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import { z } from "zod";
import { enrollments, forms, formSubmissions, leads, products } from "../../drizzle/schema";
import { getDb } from "../db";
import { isWorkspaceLive, workspaceNameOf } from "../_core/workspaceArchive";
import { recordAudit } from "../audit";
import { router } from "../_core/trpc";
import { publicProcedure } from "../_core/trpc";
import { repProcedure, workspaceProcedure } from "../_core/workspace";
import { activeOwnerOrNull, workspaceNotifyUserId } from "../_core/activeMembers";
import { notifyLeadRouted } from "../services/policyNotify";
import { assertInWorkspace, assertRowInWorkspace, sequenceInWorkspace } from "../services/foreignIds";
import { cleanSubmission, submissionData } from "../services/publicSubmission";
import { isAllowedRedirect, REDIRECT_URL_ERROR, safeRedirectUrl } from "@shared/safeRedirect";
import { clientIpOf } from "../_core/clientIp";
import { NOT_RECORDED, assertHumanSubmission, formScope, issueSubmitToken, turnstileSiteKey } from "../services/publicCaptureGuard";
import { firstViewToday } from "./landingPages";

const FIELD = z.object({ key: z.string(), label: z.string(), required: z.boolean().optional() });

function str(v: unknown, n: number): string | null {
  const s = String(v ?? "").trim();
  return s ? s.slice(0, n) : null;
}

export const formsRouter = router({
  list: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return [];
    return db.select().from(forms).where(eq(forms.workspaceId, ctx.workspace.id)).orderBy(desc(forms.createdAt));
  }),

  /** Public: fetch a form's renderable shape by its public id (active only). */
  getByPublicId: publicProcedure.input(z.object({ publicId: z.string() })).query(async ({ input }) => {
    const db = await getDb();
    if (!db) return null;
    const [row] = await db.select().from(forms).where(eq(forms.publicId, input.publicId));
    if (!row || row.status !== "active") return null;
    if (!(await isWorkspaceLive(row.workspaceId))) return null;
    visiting(row.workspaceId);
    return {
      // Who the answers go to: a stranger was asked for an address by nobody in particular.
      from: await workspaceNameOf(db, row.workspaceId),
      id: row.id, publicId: row.publicId, title: row.title, description: row.description, fields: row.fields, redirectUrl: safeRedirectUrl(row.redirectUrl),
      // F47: when the page was served (signed), and the Turnstile site key
      // only when one is configured. See services/publicCaptureGuard.ts.
      submitToken: issueSubmitToken(formScope(row.publicId)),
      turnstileSiteKey: await turnstileSiteKey(row.workspaceId),
    };
  }),

  /**
   * PUBLIC: count a view of an active form, once per visitor per form per UTC
   * day (audit F47: forms showed submissions with nothing to divide them by).
   * Same rule and the same once-a-day memory as landingPages.recordView.
   */
  recordView: publicProcedure
    .input(z.object({ publicId: z.string().max(64), visitor: z.string().max(64).optional() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) return { counted: false };
      const [f] = await db.select({ id: forms.id, status: forms.status, workspaceId: forms.workspaceId })
        .from(forms).where(eq(forms.publicId, input.publicId));
      if (!f || f.status !== "active" || !(await isWorkspaceLive(f.workspaceId))) return { counted: false };
      const who = input.visitor?.trim() || `ip:${clientIpOf(ctx.req as never)}`;
      if (!firstViewToday(`form-${f.id}`, who)) return { counted: false };
      await db.update(forms).set({ viewCount: sql`${forms.viewCount} + 1` } as never)
        .where(eq(forms.id, f.id)).catch(() => {});
      return { counted: true };
    }),

  create: repProcedure
    .input(z.object({
      title: z.string().min(1),
      description: z.string().optional(),
      fields: z.array(FIELD).min(1),
      autoCreateLead: z.boolean().optional(),
      autoRoute: z.boolean().optional(),
      autoEnrollSequenceId: z.number().nullish(),
      /** What it sells. */
      productId: z.number().int().positive().nullish(),
      redirectUrl: z.string().max(2048).optional().refine(isAllowedRedirect, REDIRECT_URL_ERROR),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      await assertRowInWorkspace(db, "sequence", input.autoEnrollSequenceId, ctx.workspace.id);
      await assertInWorkspace(db, products, input.productId, ctx.workspace.id, "Product");
      const publicId = nanoid(12);
      const r = await db.insert(forms).values({
        workspaceId: ctx.workspace.id,
        publicId,
        title: input.title,
        description: input.description ?? null,
        fields: input.fields,
        status: "active",
        autoCreateLead: input.autoCreateLead ?? true,
        autoRoute: input.autoRoute ?? true,
        autoEnrollSequenceId: input.autoEnrollSequenceId ?? null,
        productId: input.productId ?? null,
        redirectUrl: input.redirectUrl ?? null,
        createdByUserId: ctx.user.id,
      } as never);
      const id = Number((r as any)[0]?.insertId ?? 0);
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "create", entityType: "form", entityId: id, after: { title: input.title } });
      return { id, publicId };
    }),

  /**
   * Explicit fields (audit 2026-10-20): this took `patch: z.record(any)` and
   * stripped three keys, so `createdByUserId` (who the leads are filed under)
   * and `autoEnrollSequenceId` could point anywhere, and `redirectUrl` could
   * be a javascript: URL that ran on the app's origin for every submitter.
   * Status has its own procedure (toggle).
   */
  update: repProcedure.input(z.object({
    id: z.number(),
    patch: z.object({
      title: z.string().min(1).max(200).optional(),
      description: z.string().max(5000).nullable().optional(),
      fields: z.array(FIELD).min(1).optional(),
      autoCreateLead: z.boolean().optional(),
      autoRoute: z.boolean().optional(),
      autoEnrollSequenceId: z.number().int().positive().nullable().optional(),
      productId: z.number().int().positive().nullable().optional(),
      redirectUrl: z.string().max(2048).nullable().optional().refine(isAllowedRedirect, REDIRECT_URL_ERROR),
    }).strict(),
  })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    await assertRowInWorkspace(db, "sequence", input.patch.autoEnrollSequenceId, ctx.workspace.id);
    await assertInWorkspace(db, products, input.patch.productId, ctx.workspace.id, "Product");
    if (Object.keys(input.patch).length === 0) return { ok: true };
    await db.update(forms).set(input.patch as never).where(and(eq(forms.id, input.id), eq(forms.workspaceId, ctx.workspace.id)));
    return { ok: true };
  }),

  toggle: repProcedure.input(z.object({ id: z.number(), status: z.enum(["active", "inactive"]) })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    await db.update(forms).set({ status: input.status } as never).where(and(eq(forms.id, input.id), eq(forms.workspaceId, ctx.workspace.id)));
    return { ok: true };
  }),

  delete: repProcedure.input(z.object({ id: z.number() })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    await db.delete(forms).where(and(eq(forms.id, input.id), eq(forms.workspaceId, ctx.workspace.id)));
    return { ok: true };
  }),

  /** Recent webform leads + whether each is bridged to a prospect (Form-enrichment tab). */
  webformBridgeStatus: workspaceProcedure.query(async ({ ctx }) => {
    const { webformBridgeStatus } = await import("../services/leadBridge");
    return webformBridgeStatus(ctx.workspace.id);
  }),

  /** Manually bridge one webform lead to an account + prospect. */
  bridgeLead: workspaceProcedure
    .input(z.object({ leadId: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const { bridgeLeadToRecords } = await import("../services/leadBridge");
      return bridgeLeadToRecords(ctx.workspace.id, input.leadId);
    }),

  submissions: workspaceProcedure.input(z.object({ formId: z.number() })).query(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) return [];
    return db.select().from(formSubmissions)
      .where(and(eq(formSubmissions.workspaceId, ctx.workspace.id), eq(formSubmissions.formId, input.formId)))
      .orderBy(desc(formSubmissions.createdAt)).limit(200);
  }),

  /**
   * Public: handle a form submission. Autonomously creates + routes + enrolls a
   * lead per the form's settings. Best-effort — any sub-step failing still
   * records the submission.
   */
  submit: publicProcedure
    .input(z.object({
      publicId: z.string().max(64),
      data: submissionData,
      /** From getByPublicId: when the form was served (F47). */
      submitToken: z.string().max(200).optional(),
      /** The Turnstile widget's answer, when the workspace has Turnstile set up. */
      turnstileToken: z.string().max(4096).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [form] = await db.select().from(forms).where(eq(forms.publicId, input.publicId));
      if (!form || form.status !== "active") throw new TRPCError({ code: "NOT_FOUND", message: "Form not available" });
      if (!(await isWorkspaceLive(form.workspaceId))) throw new TRPCError({ code: "NOT_FOUND", message: "Form not available" });
      visiting(form.workspaceId);

      // Only the form's own fields, as text, required ones filled (G41).
      const cleaned = cleanSubmission(form.fields, input.data ?? {});
      // A filled honeypot is a bot: it is told it worked, and nothing is kept.
      if (cleaned.bot) return { ok: true, redirectUrl: safeRedirectUrl(form.redirectUrl) };
      // Time to submit, and Turnstile when configured (F47). Refused with
      // words a person can act on; nothing is created or counted.
      await assertHumanSubmission({
        workspaceId: form.workspaceId,
        scope: formScope(form.publicId),
        submitToken: input.submitToken,
        turnstileToken: input.turnstileToken,
        ip: ctx.req ? clientIpOf(ctx.req as never) : null,
      });
      const data = cleaned.data;
      const email = str(data.email, 320);
      const rawName = str(data.name, 200);
      const firstName = str(data.firstName, 80) ?? (rawName ? rawName.split(" ")[0] : null);
      const lastName = str(data.lastName, 80) ?? (rawName ? rawName.split(" ").slice(1).join(" ") : null);
      const company = str(data.company, 200);
      const title = str(data.title, 120);
      const phone = str(data.phone, 40);
      const name = [firstName, lastName].filter(Boolean).join(" ") || email || "Unknown";

      let leadId: number | null = null;
      let routedToUserId: number | null = null;

      if (form.autoCreateLead && (email || firstName)) {
        // The form's author may have left since it was published. An unowned
        // lead is claimable by the workspace; one filed under a leaver is not.
        let ownerUserId: number | null = await activeOwnerOrNull(form.workspaceId, form.createdByUserId);
        if (form.autoRoute) {
          try {
            const { routeLeadOwner, createTimeScore } = await import("./leadScoring");
            // Rules on Score see the score the lead is created with (audit P13).
            const { total: score } = await createTimeScore(form.workspaceId, { title, company, email, phone, source: "webform" });
            routedToUserId = await routeLeadOwner(form.workspaceId, { title, company, source: "webform", score, industry: null, country: null, state: null, city: null } as any);
            if (routedToUserId) ownerUserId = routedToUserId;
          } catch (e) { console.error("[FormSubmit] routing failed:", e); }
        }
        try {
          const r = await db.insert(leads).values({
            workspaceId: form.workspaceId,
            firstName: firstName || "Unknown",
            lastName: lastName || "",
            email,
            phone,
            company,
            title,
            source: "webform",
            status: "new",
            ownerUserId,
          } as never);
          leadId = Number((r as any)[0]?.insertId ?? 0) || null;
        } catch (e) {
          console.error("[FormSubmit] lead insert failed:", e);
          void keepVisitorFailure(form.workspaceId, "forms.submit", e);
        }
        // Scored on creation (audit P12), without a model call; never throws.
        if (leadId) await (await import("./leadScoring")).rescoreLead(form.workspaceId, leadId);

        // Tell whoever it landed on. Awaited rather than fire-and-forget: it is
        // one insert, and a lead captured but unannounced is the whole bug —
        // which is also why an UNOWNED lead (author left, routing found
        // nobody) falls back to the workspace's standing recipient instead of
        // notifying no one (audit 2026-09-20).
        await notifyLeadRouted({
          workspaceId: form.workspaceId,
          ownerUserId: ownerUserId ?? (await workspaceNotifyUserId(form.workspaceId)),
          leadId,
          name,
          company,
          source: "webform",
          how: `filled in the form "${form.title}"`,
          wrote: str(data.message, 2000),
          owned: ownerUserId != null,
        });

        // One lead per submit, so this is a single-record dispatch site. The
        // engine's burst cap covers the rest: this endpoint is PUBLIC and has
        // no rate limiting, and a spam run must not become a webhook flood.
        if (leadId) {
          const createdLeadId = leadId;
          const routedOwnerUserId = ownerUserId;
          void import("../services/workflowEngine")
            .then((m) => m.fireRecordCreated(form.workspaceId, "lead", createdLeadId, {
              company, title, email, source: "webform", status: "new",
            }, routedOwnerUserId))
            .catch(() => { /* workflow firing is best-effort */ });
        }

        // Form-enrichment bridge: link the lead to an account + prospect so
        // enrichment/scoring can run on it. Best-effort, never blocks submit.
        if (leadId) {
          const lid = leadId;
          void import("../services/leadBridge")
            .then((m) => m.bridgeLeadToRecords(form.workspaceId, lid))
            .catch((e) => console.error("[FormSubmit] lead bridge failed:", (e as Error).message));
        }

        if (leadId && form.autoEnrollSequenceId) {
          try {
            // The form's own workspace's sequence, or nobody is enrolled (G4).
            if (!(await sequenceInWorkspace(db, form.workspaceId, form.autoEnrollSequenceId))) {
              console.warn(`[FormSubmit] form ${form.id} names sequence ${form.autoEnrollSequenceId}, which is not in its workspace — not enrolling`);
            } else {
              // Every submit inserts a NEW lead above, so a repeat submitter would
              // otherwise collect one active enrollment per submission and receive
              // every step of the sequence that many times. Keyed on email, not
              // leadId, for exactly that reason.
              const { hasActiveEnrollmentForEmail } = await import("../services/enrollmentDedupe");
              if (await hasActiveEnrollmentForEmail(db, form.workspaceId, form.autoEnrollSequenceId, email)) {
                console.log(`[FormSubmit] ${email} already active in sequence ${form.autoEnrollSequenceId} — not re-enrolling`);
              } else {
                await db.insert(enrollments).values({
                  workspaceId: form.workspaceId,
                  sequenceId: form.autoEnrollSequenceId,
                  leadId,
                  status: "active",
                  currentStep: 0,
                  nextActionAt: new Date(),
                } as never);
              }
            }
          } catch (e) { console.error("[FormSubmit] enroll failed:", e); }
        }
      }

      let kept = false;
      try {
        await db.insert(formSubmissions).values({
          workspaceId: form.workspaceId, formId: form.id, data, name, email, company, leadId, routedToUserId,
        } as never);
        kept = true;
        // Atomic — the sibling of the landing-page counter, and the same lost
        // update: two concurrent submitters both read N and both write N+1.
        await db.update(forms).set({ submitCount: sql`${forms.submitCount} + 1` } as never).where(eq(forms.id, form.id));
      } catch (e) {
        console.error("[FormSubmit] submission insert failed:", e);
        if (!kept) void keepVisitorFailure(form.workspaceId, "forms.submit", e);
      }
      // Neither the lead nor the submission was saved: "thank you" would be the
      // last anybody heard of it (2026-12-31).
      if (!kept && !leadId) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: NOT_RECORDED });

      // Sanitised on the way out too: a row saved before the write check
      // existed must not be followed (shared/safeRedirect.ts).
      return { ok: true, redirectUrl: safeRedirectUrl(form.redirectUrl) };
    }),
});
