/**
 * Landing Pages — Admin-authored, publicly-hosted marketing pages with lead
 * capture (hosted at /l/:slug).
 *
 * Management (list/get/create/update/remove/setStatus) is **Admin-only** via
 * adminWsProcedure. The public surface (getBySlug/submit) is unauthenticated:
 * getBySlug serves a PUBLISHED page (and counts a view); submit autonomously
 * creates + routes + optionally enrolls a lead — the same inbound pipeline as
 * public forms. Best-effort on sub-steps so a submission is never lost.
 */
import { visiting } from "../_core/requestContext";
import { keepVisitorFailure } from "../failedCalls";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { and, desc, eq, sql } from "drizzle-orm";
import { router, publicProcedure } from "../_core/trpc";
import { adminWsProcedure, workspaceProcedure } from "../_core/workspace";
import { activeOwnerOrNull, workspaceNotifyUserId } from "../_core/activeMembers";
import { notifyLeadRouted } from "../services/policyNotify";
import { getDb } from "../db";
import { isWorkspaceLive, workspaceNameOf } from "../_core/workspaceArchive";
import { clientIpOf } from "../_core/clientIp";
import { landingPages, landingPageSubmissions, leads, enrollments, products } from "../../drizzle/schema";
import { resolveBookingUrl } from "../mergeVars";
import { hostedPageChatSlug } from "../services/hostedChat";
import { slugify } from "@shared/slugify";
import { isAllowedRedirect, REDIRECT_URL_ERROR, safeRedirectUrl } from "@shared/safeRedirect";
import { assertInWorkspace, assertRowInWorkspace, sequenceInWorkspace } from "../services/foreignIds";
import { cleanSubmission, submissionData } from "../services/publicSubmission";
import { NOT_RECORDED, assertHumanSubmission, issueSubmitToken, landingScope, turnstileSiteKey } from "../services/publicCaptureGuard";

type FormField = { key: string; label: string; required?: boolean };
const DEFAULT_FIELDS: FormField[] = [
  { key: "name", label: "Full name", required: true },
  { key: "email", label: "Work email", required: true },
  { key: "company", label: "Company" },
];

const sectionSchema = z.object({ heading: z.string().max(200), body: z.string().max(4000) });
const fieldSchema = z.object({ key: z.string().max(40), label: z.string().max(120), required: z.boolean().optional() });

/**
 * Who has been counted today, per page (L12). In memory: a restart can count a
 * returning visitor twice on that one day, which is a far smaller error than
 * counting every refresh. Bounded, and yesterday's keys are dropped first.
 */
const viewsSeen = new Map<string, string>();
const MAX_VIEW_KEYS = 100_000;
// `pageId` is a landing page's id, or a prefixed key from another counter
// (forms pass `form-<id>`, F47) so the two id spaces never share a slot.
export function firstViewToday(pageId: number | string, visitor: string, now = new Date()): boolean {
  const day = now.toISOString().slice(0, 10);
  const key = `${pageId}|${visitor}`;
  if (viewsSeen.get(key) === day) return false;
  if (viewsSeen.size >= MAX_VIEW_KEYS) {
    viewsSeen.forEach((d, k) => { if (d !== day) viewsSeen.delete(k); });
    if (viewsSeen.size >= MAX_VIEW_KEYS) viewsSeen.clear();
  }
  viewsSeen.set(key, day);
  return true;
}

// slugify comes from @shared/slugify — one rule for every public URL.
function str(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
}

/** Fields an admin may set on create/update. */
const contentInput = z.object({
  name: z.string().min(1).max(160).optional(),
  status: z.enum(["draft", "published"]).optional(),
  headline: z.string().min(1).max(240).optional(),
  subheadline: z.string().max(500).nullable().optional(),
  heroImageUrl: z.string().max(2048).nullable().optional(),
  themeColor: z.string().max(16).optional(),
  sections: z.array(sectionSchema).max(20).nullable().optional(),
  seoDescription: z.string().max(300).nullable().optional(),
  formHeading: z.string().max(200).optional(),
  ctaButtonLabel: z.string().max(80).optional(),
  formFields: z.array(fieldSchema).max(12).nullable().optional(),
  autoCreateLead: z.boolean().optional(),
  autoRoute: z.boolean().optional(),
  autoEnrollSequenceId: z.number().int().positive().nullable().optional(),
  /** What it sells. */
  productId: z.number().int().positive().nullable().optional(),
  // http(s) or an in-app path only (audit 2026-10-20): a javascript: URL here
  // ran on the app's origin for every visitor who submitted the page.
  redirectUrl: z.string().max(2048).nullable().optional().refine(isAllowedRedirect, REDIRECT_URL_ERROR),
  showBookingCta: z.boolean().optional(),
});

export const landingPagesRouter = router({
  /* ─────────────────────────── Admin management ───────────────────────── */

  list: adminWsProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return [];
    return db.select().from(landingPages)
      .where(eq(landingPages.workspaceId, ctx.workspace.id))
      .orderBy(desc(landingPages.updatedAt));
  }),

  get: adminWsProcedure.input(z.object({ id: z.number() })).query(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const [row] = await db.select().from(landingPages)
      .where(and(eq(landingPages.id, input.id), eq(landingPages.workspaceId, ctx.workspace.id)));
    if (!row) throw new TRPCError({ code: "NOT_FOUND" });
    return row;
  }),

  create: adminWsProcedure.input(contentInput).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    await assertRowInWorkspace(db, "sequence", input.autoEnrollSequenceId, ctx.workspace.id);
    await assertInWorkspace(db, products, input.productId, ctx.workspace.id, "Product");
    const name = input.name ?? "Untitled landing page";
    const slug = `${slugify(name) || "page"}-${Date.now().toString(36).slice(-4)}`.slice(0, 80);
    const r = await db.insert(landingPages).values({
      workspaceId: ctx.workspace.id,
      slug,
      name,
      status: input.status ?? "draft",
      headline: input.headline ?? name,
      subheadline: input.subheadline ?? null,
      heroImageUrl: input.heroImageUrl ?? null,
      themeColor: input.themeColor ?? "#14B89A",
      sections: input.sections ?? [],
      seoDescription: input.seoDescription ?? null,
      formHeading: input.formHeading ?? "Get in touch",
      ctaButtonLabel: input.ctaButtonLabel ?? "Submit",
      formFields: input.formFields ?? DEFAULT_FIELDS,
      autoCreateLead: input.autoCreateLead ?? true,
      autoRoute: input.autoRoute ?? true,
      autoEnrollSequenceId: input.autoEnrollSequenceId ?? null,
      productId: input.productId ?? null,
      redirectUrl: input.redirectUrl ?? null,
      showBookingCta: input.showBookingCta ?? false,
      createdByUserId: ctx.user.id,
    } as never);
    const id = Number((r as any)[0]?.insertId ?? 0) || 0;
    return { id, slug };
  }),

  update: adminWsProcedure.input(z.object({ id: z.number() }).and(contentInput)).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const { id, ...rest } = input;
    await assertRowInWorkspace(db, "sequence", rest.autoEnrollSequenceId, ctx.workspace.id);
    await assertInWorkspace(db, products, rest.productId, ctx.workspace.id, "Product");
    const set: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rest)) if (v !== undefined) set[k] = v;
    if (Object.keys(set).length === 0) return { ok: true as const };
    await db.update(landingPages).set(set as never)
      .where(and(eq(landingPages.id, id), eq(landingPages.workspaceId, ctx.workspace.id)));
    return { ok: true as const };
  }),

  setStatus: adminWsProcedure.input(z.object({ id: z.number(), status: z.enum(["draft", "published"]) }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      await db.update(landingPages).set({ status: input.status } as never)
        .where(and(eq(landingPages.id, input.id), eq(landingPages.workspaceId, ctx.workspace.id)));
      return { ok: true as const };
    }),

  remove: adminWsProcedure.input(z.object({ id: z.number() })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    await db.delete(landingPages)
      .where(and(eq(landingPages.id, input.id), eq(landingPages.workspaceId, ctx.workspace.id)));
    return { ok: true as const };
  }),

  /**
   * Submissions list for a page (Admin).
   *
   * 🔴 THIS USED TO DERIVE THE LIST FROM `leads`, matching
   * `source = "landing:<slug>"`. That could only ever show submissions that
   * BECAME leads — so it was structurally blind to the three cases where a
   * submit produced no lead (`autoCreateLead` off, no email or first name, or
   * the lead insert throwing). Those are precisely the submissions worth
   * looking at, and the page's own counter had already counted them, so the
   * list and the number disagreed by exactly the ones that were lost.
   *
   * It now reads the real `landing_page_submissions` row (migration 0145).
   *
   * ⚠️ NOT BACKFILLED. Rows exist from that migration onward only. Earlier
   * captures still exist as leads — the client says so when a page's counter is
   * ahead of its stored submissions, rather than showing an empty list that
   * reads as "nothing ever happened".
   *
   * Scoped to the caller's workspace as well as the page id: `id` is caller
   * input, and without the workspace predicate any admin could read another
   * tenant's captured leads by guessing an integer.
   */
  submissions: adminWsProcedure.input(z.object({ id: z.number() })).query(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) return [];
    return db.select().from(landingPageSubmissions)
      .where(and(
        eq(landingPageSubmissions.workspaceId, ctx.workspace.id),
        eq(landingPageSubmissions.pageId, input.id),
      ))
      .orderBy(desc(landingPageSubmissions.createdAt)).limit(200);
  }),

  /* ──────────────────────────── Public surface ────────────────────────── */

  /** PUBLIC: render payload for a PUBLISHED page. Views are counted by recordView. */
  getBySlug: publicProcedure.input(z.object({ slug: z.string().min(1).max(80) })).query(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const [p] = await db.select().from(landingPages).where(eq(landingPages.slug, input.slug));
    if (!p || p.status !== "published") throw new TRPCError({ code: "NOT_FOUND", message: "Page not available" });
    if (!(await isWorkspaceLive(p.workspaceId))) throw new TRPCError({ code: "NOT_FOUND", message: "Page not available" });
    visiting(p.workspaceId);
    // No view is counted here any more (audit L12): every refresh, crawler and
    // link preview fetched this and added one. recordView below counts.
    /**
     * Optional "Book a meeting" CTA → the page creator's self-serve booking page.
     *
     * 🔴 FALLS BACK, because otherwise this CTA dies permanently and NO ADMIN
     * CAN FIX IT. `createdByUserId` is stamped once at create and is not part of
     * `contentInput`, so there is no way to change a page's booking host through
     * the UI. When that person leaves, `resolveBookingUrl` correctly returns ""
     * (be56c02), the client hides the button, and a live published marketing
     * page silently loses its primary conversion path with nobody told and no
     * way back short of deleting and recreating the page.
     *
     * Same precedent as the ARE promotion in b96f811: the fallback is
     * `workspaceNotifyUserId`, who already receives that workspace's autonomous
     * notifications. Deliberately NOT the rule /b/:slug uses — there the link IS
     * the person and a departed host must 404, whereas a landing page is the
     * workspace's asset and its author is provenance, not the offer.
     *
     * If the stand-in has no active booking link of their own, resolveBookingUrl
     * returns "" and the CTA hides exactly as it does today. Degrading is fine;
     * degrading with no possible repair was not.
     */
    let bookingUrl = "";
    if (p.showBookingCta) {
      try {
        const host =
          (await activeOwnerOrNull(p.workspaceId, p.createdByUserId)) ??
          (await workspaceNotifyUserId(p.workspaceId));
        bookingUrl = host ? await resolveBookingUrl(p.workspaceId, host) : "";
      } catch { /* best-effort */ }
    }
    return {
      from: await workspaceNameOf(db, p.workspaceId),
      headline: p.headline,
      subheadline: p.subheadline,
      heroImageUrl: p.heroImageUrl,
      themeColor: p.themeColor,
      sections: (Array.isArray(p.sections) ? p.sections : []) as Array<{ heading: string; body: string }>,
      formHeading: p.formHeading,
      ctaButtonLabel: p.ctaButtonLabel,
      formFields: (Array.isArray(p.formFields) ? p.formFields : DEFAULT_FIELDS) as FormField[],
      bookingUrl: bookingUrl || null,
      name: p.name,
      /**
       * The workspace's hosted-page chat agent, if one is installed (0135).
       * A visitor who reads the page but won't fill the form can still ask a
       * question — and in `auto` mode book — without an outbound send.
       */
      chatSlug: await hostedPageChatSlug(p.workspaceId),
      // F47: when the page was served (signed), and the Turnstile site key
      // only when one is configured. See services/publicCaptureGuard.ts.
      submitToken: issueSubmitToken(landingScope(p.slug)),
      turnstileSiteKey: await turnstileSiteKey(p.workspaceId),
    };
  }),

  /**
   * PUBLIC: count a view, once per visitor per page per UTC day (audit
   * 2026-10-20, L12). The page calls this after it has rendered, so crawlers
   * and link previews, which fetch without running the page, count nothing;
   * a refresh is the same visitor on the same day. `visitor` is a random id
   * the browser keeps; without one the caller's address stands in. Under the
   * public write ceiling, so a script can't spin the counter either.
   */
  recordView: publicProcedure
    .input(z.object({ slug: z.string().min(1).max(80), visitor: z.string().max(64).optional() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) return { counted: false };
      const [p] = await db.select({ id: landingPages.id, status: landingPages.status, workspaceId: landingPages.workspaceId })
        .from(landingPages).where(eq(landingPages.slug, input.slug));
      if (!p || p.status !== "published" || !(await isWorkspaceLive(p.workspaceId))) return { counted: false };
      const who = input.visitor?.trim() || `ip:${clientIpOf(ctx.req as never)}`;
      if (!firstViewToday(p.id, who)) return { counted: false };
      await db.update(landingPages).set({ viewCount: sql`${landingPages.viewCount} + 1` } as never)
        .where(eq(landingPages.id, p.id)).catch(() => {});
      return { counted: true };
    }),

  /** PUBLIC: handle a submission — autonomously create + route + enroll a lead. */
  submit: publicProcedure
    .input(z.object({
      slug: z.string().min(1).max(80),
      data: submissionData,
      /** From getBySlug: when the page was served (F47). */
      submitToken: z.string().max(200).optional(),
      /** The Turnstile widget's answer, when the workspace has Turnstile set up. */
      turnstileToken: z.string().max(4096).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [page] = await db.select().from(landingPages).where(eq(landingPages.slug, input.slug));
      if (!page || page.status !== "published") throw new TRPCError({ code: "NOT_FOUND", message: "Page not available" });
      if (!(await isWorkspaceLive(page.workspaceId))) throw new TRPCError({ code: "NOT_FOUND", message: "Page not available" });
      visiting(page.workspaceId);

      // The fields the page renders (getBySlug's own fallback), nothing else (G41).
      const fields = Array.isArray(page.formFields) && page.formFields.length ? page.formFields : DEFAULT_FIELDS;
      const cleaned = cleanSubmission(fields, input.data ?? {});
      if (cleaned.bot) return { ok: true, redirectUrl: safeRedirectUrl(page.redirectUrl) };
      // Time to submit, and Turnstile when configured (F47), as forms.submit.
      await assertHumanSubmission({
        workspaceId: page.workspaceId,
        scope: landingScope(page.slug),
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
      const phone = str(data.phone, 40);

      /**
       * Hoisted out of the `autoCreateLead` branch so the submission row below
       * can record them. They stay null when no lead was attempted, which is
       * exactly what the row should say.
       */
      let leadId: number | null = null;
      let routedToUserId: number | null = null;

      if (page.autoCreateLead && (email || firstName)) {
        // Same as forms.submit: a page outlives its author's employment.
        let ownerUserId: number | null = await activeOwnerOrNull(page.workspaceId, page.createdByUserId);
        if (page.autoRoute) {
          try {
            const { routeLeadOwner, createTimeScore } = await import("./leadScoring");
            // Rules on Score see the score the lead is created with (audit P13).
            const { total: score } = await createTimeScore(page.workspaceId, { company, email, phone, source: `landing:${page.slug}` });
            const routed = await routeLeadOwner(page.workspaceId, {
              title: null, company, source: `landing:${page.slug}`, score, industry: null, country: null, state: null, city: null,
            } as any);
            if (routed) ownerUserId = routed;
          } catch (e) { console.error("[landingPages.submit] routing failed:", e); }
        }
        routedToUserId = ownerUserId;
        try {
          const r = await db.insert(leads).values({
            workspaceId: page.workspaceId,
            firstName: firstName || "Unknown",
            lastName: lastName || "",
            email, phone, company,
            source: `landing:${page.slug}`,
            status: "new",
            ownerUserId,
          } as never);
          leadId = Number((r as any)[0]?.insertId ?? 0) || null;
        } catch (e) {
          console.error("[landingPages.submit] lead insert failed:", e);
          void keepVisitorFailure(page.workspaceId, "landingPages.submit", e);
        }
        // Scored on creation (audit P12), without a model call; never throws.
        if (leadId) await (await import("./leadScoring")).rescoreLead(page.workspaceId, leadId);

        // Same as forms.submit — a lead captured but unannounced is the bug,
        // so an unowned one falls back to the workspace's standing recipient.
        await notifyLeadRouted({
          workspaceId: page.workspaceId,
          ownerUserId: ownerUserId ?? (await workspaceNotifyUserId(page.workspaceId)),
          leadId,
          name: [firstName, lastName].filter(Boolean).join(" ") || email || "Unknown",
          company,
          source: `landing:${page.slug}`,
          how: `filled in the page "${page.name}"`,
          wrote: str(data.message, 2000),
          owned: ownerUserId != null,
        });

        // One lead per submit — see forms.submit. Public endpoint, so the
        // engine's burst cap is what stands between a spam run and a flood of
        // outbound webhooks.
        if (leadId) {
          const createdLeadId = leadId;
          const routedOwnerUserId = ownerUserId;
          void import("../services/workflowEngine")
            .then((m) => m.fireRecordCreated(page.workspaceId, "lead", createdLeadId, {
              company, email, source: `landing:${page.slug}`, status: "new",
            }, routedOwnerUserId))
            .catch(() => { /* workflow firing is best-effort */ });
        }

        if (leadId && page.autoEnrollSequenceId) {
          try {
            // The page's own workspace's sequence, or nobody is enrolled (G4).
            if (!(await sequenceInWorkspace(db, page.workspaceId, page.autoEnrollSequenceId))) {
              console.warn(`[landingPages.submit] page ${page.id} names sequence ${page.autoEnrollSequenceId}, which is not in its workspace — not enrolling`);
            } else {
              // New lead per submit (above), so dedupe on email — a repeat
              // submitter would otherwise get the whole sequence twice.
              const { hasActiveEnrollmentForEmail } = await import("../services/enrollmentDedupe");
              if (await hasActiveEnrollmentForEmail(db, page.workspaceId, page.autoEnrollSequenceId, email)) {
                console.log(`[landingPages.submit] ${email} already active in sequence ${page.autoEnrollSequenceId} — not re-enrolling`);
              } else {
                await db.insert(enrollments).values({
                  workspaceId: page.workspaceId,
                  sequenceId: page.autoEnrollSequenceId,
                  leadId,
                  status: "active",
                  currentStep: 0,
                  nextActionAt: new Date(),
                } as never);
              }
            }
          } catch (e) { console.error("[landingPages.submit] enroll failed:", e); }
        }
      }

      /**
       * Atomic in SQL. `(page.submitCount ?? 0) + 1` is computed in JS from a
       * row read at the top of this handler, which is a LOST UPDATE: two people
       * submitting the same page at once both read N and both write N+1, so two
       * submissions are recorded as one. `viewCount` forty lines above was
       * already atomic, which is what made the difference visible — a page can
       * show fewer submissions than it had, and the conversion rate an admin
       * judges it by is computed from these two numbers.
       *
       * Same shape as the bookingLinks.bookingCount fix (72aa576).
       */
      /**
       * 🔴 OUTSIDE THE `autoCreateLead` BRANCH, and that placement is the fix.
       *
       * Three ordinary paths reach here having created no lead: the page has
       * lead creation switched off, the submission carried neither an email nor
       * a first name, or the lead insert threw and was caught above. Before
       * this row existed, all three incremented the counter and stored the
       * submitted data NOWHERE — the page reported a submission whose contents
       * no longer existed anywhere in the product.
       *
       * `leadId`/`routedToUserId` are null in exactly those cases, which is the
       * useful signal rather than a gap: it distinguishes "nobody was told"
       * from "routed to Sam".
       *
       * Best-effort like its counterpart in forms.submit — a capture surface
       * must never fail the visitor's submit because bookkeeping failed. The
       * exception is when no lead was saved either: nothing is left of it then.
       */
      let kept = false;
      try {
        await db.insert(landingPageSubmissions).values({
          workspaceId: page.workspaceId,
          pageId: page.id,
          data,
          name: [firstName, lastName].filter(Boolean).join(" ") || rawName || null,
          email,
          company,
          leadId,
          routedToUserId,
        } as never);
        kept = true;
      } catch (e) {
        console.error("[landingPages.submit] submission insert failed:", e);
        void keepVisitorFailure(page.workspaceId, "landingPages.submit", e);
      }
      if (!kept && !leadId) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: NOT_RECORDED });

      try {
        await db.update(landingPages).set({ submitCount: sql`${landingPages.submitCount} + 1` } as never)
          .where(eq(landingPages.id, page.id));
      } catch { /* metric only */ }

      // Sanitised on the way out too: a row saved before the write check
      // existed must not be followed (shared/safeRedirect.ts).
      return { ok: true, redirectUrl: safeRedirectUrl(page.redirectUrl) };
    }),
});
