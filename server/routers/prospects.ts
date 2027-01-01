/**
 * Prospects router — manual prospect list management.
 *
 * Reads/writes the `prospects` table. Sourcing is now done via CSV upload
 * (e.g. LeadRocks exports). The old Clodura search/reveal/credits surface
 * has been removed; legacy `clodura_*` columns on the prospects table are
 * preserved for back-compat but unused by new rows.
 *
 * Procedures:
 *   list              — paginated list with optional filters
 *   promoteToContact  — idempotently create / link a contact from a prospect
 *   delete            — remove a single prospect (keeps linked contact)
 *   bulkDelete        — remove many prospects at once
 */
import { z } from "zod";
import { and, asc, desc, eq, inArray, isNotNull, isNull, like, ne, notInArray, or, sql, type SQL } from "drizzle-orm";
import type { MySqlColumn } from "drizzle-orm/mysql-core";
import { TRPCError } from "@trpc/server";
import { router } from "../_core/trpc";
import { adminWsProcedure, isAdminRole, repProcedure, requireMinRole, workspaceProcedure } from "../_core/workspace";
import { checkPermission, getDb } from "../db";
import { closedStageKeys, lostStageKeys } from "../_core/stageSemantics";
import { accounts, contacts, leads, prospects, scoreResults, scoreModels, workspaceSettings, prospectLinkedinEnrichments, prospectFieldHistory } from "../../drizzle/schema";
import { recordAudit } from "../audit";
import { letGoOf } from "../services/recordGone";
import { runComprehensiveEnrichment } from "../services/enrichment/comprehensivePass";
import { CONFIDENCE } from "../services/enrichment/fieldMerge";
import { suggestedPeople } from "../services/suggestedPeople";
import { companyFromHeadline } from "../services/enrichment/headlineCompany";
import { normalizePersonNamePair, repairNamePair } from "../services/enrichment/personName";
import { businessDomainFromEmail } from "../services/company/normalize";
import { lookupContactInfo, type LookupResult } from "../services/scraper";
// Shared synthetic-name detector — anchored to the lastName sentinel so it
// keeps working after the scraper overwrites enrichmentData. See
// services/prospectFromSource.ts.
import { isSyntheticNameProspect } from "../services/prospectFromSource";
import { reoonCheckBalance, getReoonKey } from "../services/reoon";
import { PEOPLE_VERIFY_JOB, PEOPLE_VERIFY_MAX, nextToVerify, peopleWithEmail, queuePeopleVerify } from "../services/peopleVerify";
import { getJob as getBulkJob } from "../services/jobs/runner";
import { resolveProspectProfileImage } from "../services/profileImage";
import { SWEEP_DAILY_CAP_MAX, SWEEP_DAILY_CAP_MIN } from "@shared/enrichmentLimits";
import { promoteProspectRow } from "../services/prospectPromotion";
import { describeWriteError } from "../services/dbWriteError";
import { afterVerdict, carryCorrectedAddress, carryCorrectedDetails, returnOldWorkAddress, shareVerdict } from "../services/addressFollow";
import { followCompanyEdit } from "../services/company/associationService";
import { addPersonByHand, emailTyped, profileTyped, websiteTyped } from "../services/addedByHand";
import { validZone } from "@shared/recipientTime";
import { FIT_RATINGS } from "@shared/fitRules";
import { commonIndustries, industryOf, industrySql, linkedCompanies } from "../services/personCompany";
import { PEOPLE_FILTER, PEOPLE_FILTER_SHAPE, PEOPLE_MATCH_MAX, fitCondition, matchingPeopleIds, peopleFilterConditions } from "../services/peopleFilter";
// Static, so the bulk job kind is registered when the server boots and a job
// queued before a restart is picked up again (services/jobs/runner).
import { BULK_JOB, queueBulk } from "../services/bulkByFilter";
import { assertOwnSettings } from "../services/sharedSettings";

/**
 * A People search term as a LIKE pattern that means what was typed: % and _
 * are literal characters, not wildcards (audit 2026-10-20, R85). Searching
 * "50%" matched every row containing "50", and "a_b" matched "axb".
 */
const escapeLike = (v: string) => v.replace(/[\\%_]/g, (m) => `\\${m}`);
const contains = (v: string) => `%${escapeLike(v)}%`;

/**
 * The People list's repairs, written after the list has answered (audit
 * 2026-10-20, R86). The list filled company blanks and healed names with an
 * UPDATE per row INSIDE the read, so every page view waited on up to a page
 * of writes and two views of one page wrote the same rows twice. The page
 * still shows the repaired values at once; the writes queue here, one per
 * person however many views asked, and run on the next turn of the event loop.
 */
const pendingRepairs = new Map<string, { ws: number; id: number; patch: Record<string, unknown> }>();
let repairFlush: Promise<void> | null = null;
export function flushProspectRepairs(): Promise<void> {
  if (repairFlush) return repairFlush;
  repairFlush = new Promise<void>((resolve) => setImmediate(resolve))
    .then(async () => {
      const batch = Array.from(pendingRepairs.values());
      pendingRepairs.clear();
      const db = await getDb();
      if (!db) return;
      for (const { ws, id, patch } of batch) {
        await db.update(prospects).set(patch as never)
          .where(and(eq(prospects.workspaceId, ws), eq(prospects.id, id)))
          .catch((err) => console.warn(`[prospects.list] read-repair failed for ${id}:`, err));
      }
    })
    .finally(() => {
      repairFlush = null;
      if (pendingRepairs.size) void flushProspectRepairs();
    });
  return repairFlush;
}
function queueProspectRepair(ws: number, id: number, patch: Record<string, unknown>) {
  const key = `${ws}:${id}`;
  pendingRepairs.set(key, { ws, id, patch: { ...(pendingRepairs.get(key)?.patch ?? {}), ...patch } });
  void flushProspectRepairs();
}

/** An edited text field: trimmed, and a cleared one stored as NULL, not "" (R87). */
const editText = (max: number) => z.string().trim().max(max).nullable().optional()
  .transform((v) => (v === "" ? null : v));

/**
 * Where a person is on the CRM spine, derived from the linkages that already
 * exist rather than a new column that could drift:
 *   customer     — their company is a customers row (won account)
 *   opportunity  — they hold a role on an opportunity (via their contact)
 *                  or their company has an open deal
 *   lead         — they were promoted to a lead that is not yet converted
 *   prospect     — everything else (the People master row itself)
 */
export type LifecycleStage = "prospect" | "lead" | "opportunity" | "customer";
export async function deriveLifecycle(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  workspaceId: number,
  row: { id: number; linkedLeadId: number | null; linkedContactId: number | null; accountId: number | null },
): Promise<{ stage: LifecycleStage; leadId: number | null; opportunityId: number | null; customerId: number | null }> {
  const { customers, opportunities, opportunityContactRoles, leads } = await import("../../drizzle/schema");
  const { desc: descBy } = await import("drizzle-orm");
  const out = { stage: "prospect" as LifecycleStage, leadId: row.linkedLeadId, opportunityId: null as number | null, customerId: null as number | null };
  if (row.accountId) {
    const [cust] = await db.select({ id: customers.id }).from(customers)
      .where(and(eq(customers.workspaceId, workspaceId), eq(customers.accountId, row.accountId))).limit(1);
    if (cust) return { ...out, stage: "customer", customerId: cust.id };
  }
  if (row.linkedContactId) {
    // A deal that was lost is over: it leaves them where they were before it.
    const [role] = await db.select({ opportunityId: opportunityContactRoles.opportunityId }).from(opportunityContactRoles)
      .innerJoin(opportunities, and(eq(opportunities.id, opportunityContactRoles.opportunityId), eq(opportunities.workspaceId, workspaceId)))
      .where(and(eq(opportunityContactRoles.workspaceId, workspaceId), eq(opportunityContactRoles.contactId, row.linkedContactId), notInArray(opportunities.stage, await lostStageKeys(db, workspaceId))))
      .orderBy(descBy(opportunityContactRoles.id)).limit(1);
    if (role) return { ...out, stage: "opportunity", opportunityId: role.opportunityId };
  }
  if (row.accountId) {
    const [open] = await db.select({ id: opportunities.id }).from(opportunities)
      .where(and(eq(opportunities.workspaceId, workspaceId), eq(opportunities.accountId, row.accountId), notInArray(opportunities.stage, await closedStageKeys(db, workspaceId))))
      .orderBy(descBy(opportunities.id)).limit(1);
    if (open) return { ...out, stage: "opportunity", opportunityId: open.id };
  }
  if (row.linkedLeadId) {
    const [lead] = await db.select({ id: leads.id, status: leads.status }).from(leads)
      .where(and(eq(leads.workspaceId, workspaceId), eq(leads.id, row.linkedLeadId))).limit(1);
    if (lead && lead.status !== "converted") return { ...out, stage: "lead" };
  }
  return out;
}

/**
 * The People list's email-status filter. "unknown" includes people never
 * verified at all (NULL): Data Health counts them as not verified, and its
 * "Verify Now" opens this filter, which listed only the literal 'unknown'
 * rows (audit 2026-10-20, P81).
 */
// The People filters live in services/peopleFilter.ts now (F30), read by the
// list and by the bulk actions on "all matching"; re-exported for the callers
// that import them from here.
export { emailStatusCondition } from "../services/peopleFilter";

/**
 * ORDER BY for the People list: the chosen column, then the id the same way
 * (audit 2026-10-20, R61). Most sorts tie — blank titles, a shared company,
 * one import's createdAt — and rows that tie came back in a different order
 * on each page, so paging could show a person twice and another never.
 */
export function peopleOrder(sortField?: string | null, sortDir?: string | null): SQL[] {
  const sdir = sortDir === "asc" ? asc : desc;
  // Number of employees is the person's company's (R96): it sorted by the
  // company NAME, under a label promising headcount.
  if (sortField === "employees") {
    return [sdir(sql`(SELECT ${accounts.employeeCount} FROM ${accounts} WHERE ${accounts.id} = ${prospects.accountId})`), sdir(prospects.id)];
  }
  // The industry is the company's for most people, and unknown for many: those
  // come last whichever way it runs, or A to Z would open on pages of blanks.
  if (sortField === "industry") return [asc(isNull(industrySql)), sdir(industrySql), sdir(prospects.id)];
  const col = ({
    fit: [prospects.confidenceScore], name: [prospects.firstName, prospects.lastName], title: [prospects.title],
    company: [prospects.company], email: [prospects.email], phone: [prospects.phone],
  } as Record<string, MySqlColumn[]>)[sortField ?? ""];
  return col ? [...col.map((c) => sdir(c)), sdir(prospects.id)] : [desc(prospects.createdAt), desc(prospects.id)];
}

/** People as the export's flat rows, the industry as the People list shows it. */
async function exportRows(db: NonNullable<Awaited<ReturnType<typeof getDb>>>, ws: number, ids: number[]) {
  const people = await db.select({
    firstName: prospects.firstName, lastName: prospects.lastName, title: prospects.title, company: prospects.company,
    email: prospects.email, phone: prospects.phone, linkedinUrl: prospects.linkedinUrl, city: prospects.city,
    state: prospects.state, country: prospects.country, industry: prospects.industry, seniority: prospects.seniority, accountId: prospects.accountId,
  }).from(prospects).where(and(eq(prospects.workspaceId, ws), inArray(prospects.id, ids)));
  const companyOf = await linkedCompanies(db, ws, people);
  return people.map(({ accountId, ...p }) => ({ ...p, industry: industryOf(p.industry, companyOf({ accountId })?.industry) }));
}

/**
 * Verify a set of People's emails as one background job (audit 2026-10-20,
 * F39): managers only, people with no address left out, the shared Reoon
 * key's daily allowance checked first. Shared by the selection's Verify and
 * by Verify on "all matching" (F30), so both keep the same checks and caps.
 * Of more than one run takes, it verifies the next 200 (nextToVerify), or as
 * many as today's allowance has room for.
 */
async function startPeopleVerify(ctx: { workspace: { id: number }; user: { id: number }; member: { role: string } }, idsIn: number[]) {
  requireMinRole(ctx.member.role, "manager", "Only managers and admins can verify people's emails.");
  const ids = Array.from(new Set(idsIn));
  const { people, ids: all } = await peopleWithEmail(ctx.workspace.id, ids);
  if (all.length === 0) throw new TRPCError({ code: "BAD_REQUEST", message: "None of these people has an email address to verify." });
  const apiKey = await getReoonKey(ctx.workspace.id);
  if (!apiKey) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Reoon verification is not configured or is turned off for this workspace (Settings → Data sources)." });
  const { sharedHeadroom } = await import("./emailVerification");
  const headroom = await sharedHeadroom(ctx.workspace.id, apiKey);
  const inTurn = all.length > PEOPLE_VERIFY_MAX;
  if (inTurn ? headroom === 0 : all.length > headroom) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: headroom === 0
        ? "This workspace has used today's allowance on the shared Reoon key."
        : `Today's allowance on the shared Reoon key has room for ${headroom.toLocaleString()} more addresses; this selection has ${all.length.toLocaleString()}. Select fewer, or try again tomorrow.`,
    });
  }
  const turn = inTurn ? await nextToVerify(ctx.workspace.id, all, Math.min(PEOPLE_VERIFY_MAX, headroom)) : { ids: all, left: 0 };
  if (turn.ids.length === 0) throw new TRPCError({ code: "CONFLICT", message: "All of these people are being verified already." });
  const q = await queuePeopleVerify(ctx.workspace.id, ctx.user.id, turn.ids);
  return { ...q, queued: turn.ids.length, left: turn.left, noEmail: ids.length - people };
}

export const prospectsRouter = router({
  /**
   * Where is each of these people right now? Active ARE campaigns and active
   * sequences, batched for a page of rows — the reverse link every person
   * surface was missing (seams audit, phase 2): you could put someone into
   * outreach and never see, from their row, that you had.
   */
  enrollmentsFor: workspaceProcedure
    .input(z.object({ ids: z.array(z.number().int().positive()).min(1).max(200) }))
    .query(async ({ ctx, input }) => {
      const { activeCampaignsForProspects, activeSequencesForProspects } = await import("../services/crossEngineEnrollment");
      const [campaigns, seqs] = await Promise.all([
        activeCampaignsForProspects(ctx.workspace.id, input.ids),
        activeSequencesForProspects(ctx.workspace.id, input.ids),
      ]);
      // queueId is the prospect_queue row id — the key the campaign
      // intelligence dossier is stored under (are.prospects.getIntelligence).
      // It was computed here and then dropped, which is why the person
      // record could never show the dossier (owner ask 2026-09-20).
      const out: Record<number, { campaigns: Array<{ campaignId: number; campaignName: string; sequenceStatus: string; queueId: number }>; sequences: Array<{ sequenceId: number; sequenceName: string; status: string; currentStep: number }> }> = {};
      for (const id of input.ids) {
        const c = campaigns.get(id) ?? [];
        const s = seqs.get(id) ?? [];
        if (c.length || s.length) out[id] = { campaigns: c.map(({ campaignId, campaignName, sequenceStatus, queueId }) => ({ campaignId, campaignName, sequenceStatus, queueId })), sequences: s };
      }
      return out;
    }),

  /**
   * Where one person stands with outreach: every campaign and sequence that
   * has, had or left them out (and why), what was sent, whether they answered,
   * and what keeps automatic outreach away (services/outreachStanding).
   */
  outreach: workspaceProcedure.input(z.object({ id: z.number().int().positive() })).query(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
    const { outreachFor } = await import("../services/outreachStanding");
    const found = await outreachFor(db, ctx.workspace.id, input.id);
    if (!found) throw new TRPCError({ code: "NOT_FOUND" });
    // Why a campaign left them out can name the source they came from.
    const { forViewer, seesVendorNames } = await import("../services/prospectPool");
    const why = await forViewer(found.places.map((p) => p.why), { seesNames: seesVendorNames(ctx) });
    return { ...found, places: found.places.map((p, i) => ({ ...p, why: why[i]! })) };
  }),

  /**
   * Of these people, who works at a company flagged "do not contact now"
   * (audit 2026-10-20, F36). The Add to… review asks before enrolling them.
   * A mutation only so up to 5,000 ids travel in a POST body rather than a
   * query string; it reads and writes nothing (AUTO_AUDIT_SKIP).
   */
  doNotContactCompanies: workspaceProcedure
    .input(z.object({
      prospectIds: z.array(z.number().int().positive()).max(5000).optional(),
      contactIds: z.array(z.number().int().positive()).max(5000).optional(),
      leadIds: z.array(z.number().int().positive()).max(5000).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const { doNotContactCompaniesFor } = await import("../services/doNotContactCompanies");
      return doNotContactCompaniesFor(ctx.workspace.id, input);
    }),

  /** Fetch a single prospect (powers the /prospects/:id detail page). */
  get: workspaceProcedure
    .input(z.object({ id: z.number().int() }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [row] = await db
        .select()
        .from(prospects)
        .where(and(eq(prospects.id, input.id), eq(prospects.workspaceId, ctx.workspace.id)))
        .limit(1);
      if (!row) throw new TRPCError({ code: "NOT_FOUND" });
      // Full profile only: attach resolved profile-image metadata (compliance
      // gate decides whether the URL is exposed). Search/list never get this.
      //
      // Lifecycle (phase 6, 2026-09-02): the owner's CRM spine is Prospect →
      // Lead → Opportunity → Customer, and every transition already exists
      // in the data — as nine separate mechanisms across four tables, with
      // no single place that says where a person IS. This derives the stage
      // from the linkages so the profile can show the spine.
      //
      // Their contact, whichever side names the other. The person's own link
      // means "Saved" and is never filled in for them (owner, 2026-08-12), so
      // most contacts are known by the contact's side only, and what was
      // logged on those showed nowhere (2027-01-01).
      const contactId = row.linkedContactId ?? (await db.select({ id: contacts.id }).from(contacts)
        .where(and(eq(contacts.workspaceId, ctx.workspace.id), eq(contacts.personProspectId, row.id))).orderBy(contacts.id).limit(1))[0]?.id ?? null;
      const lifecycle = await deriveLifecycle(db, ctx.workspace.id, { ...row, linkedContactId: contactId });
      const company = (await linkedCompanies(db, ctx.workspace.id, [row]))(row);
      return { ...row, contactId, companyIndustry: company?.industry ?? null, profile_image: resolveProspectProfileImage(row), lifecycle };
    }),

  /** What the Industry filter offers to pick from. */
  industries: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    return db ? commonIndustries(db, ctx.workspace.id) : [];
  }),

  /**
   * Field-change timeline for one prospect — first reader of the 0156 audit
   * table (written best-effort by every mergeAll consumer). Powers the History
   * section in the People drawer; newest first, capped so a heavily-enriched
   * row can't flood the panel.
   */
  fieldHistory: workspaceProcedure
    .input(z.object({ prospectId: z.number().int() }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      return db
        .select()
        .from(prospectFieldHistory)
        .where(and(
          eq(prospectFieldHistory.workspaceId, ctx.workspace.id),
          eq(prospectFieldHistory.prospectId, input.prospectId),
        ))
        .orderBy(desc(prospectFieldHistory.changedAt), desc(prospectFieldHistory.id))
        .limit(100);
    }),

  /**
   * Update a prospect's profile image from a PERMITTED source only.
   * Backs PATCH /api/people/{id}/profile-image and
   * POST /api/enrichment/person/{id}/profile-image.
   *
   * - `imageUrl` (when given) must be HTTPS and must not be a LinkedIn URL.
   * - `sourceType` is required whenever an image URL is set.
   * - Without an `imageUrl`, a `status` may be reported (e.g. failed_to_load
   *   from the client, or removed/blocked_by_policy for compliance).
   */
  updateProfileImage: workspaceProcedure
    .input(
      z
        .object({
          id: z.number().int(),
          imageUrl: z.string().max(2048).url().optional(),
          sourceType: z
            .enum(["enrichment_provider", "crm_import", "user_uploaded", "public_authorized_url"])
            .optional(),
          sourceUrl: z.string().max(2048).url().nullable().optional(),
          status: z
            .enum(["available", "unavailable", "failed_to_load", "removed", "blocked_by_policy"])
            .optional(),
        })
        .refine((v) => !v.imageUrl || v.imageUrl.startsWith("https://"), {
          message: "imageUrl must be HTTPS",
          path: ["imageUrl"],
        })
        .refine((v) => !v.imageUrl || !!v.sourceType, {
          message: "sourceType is required when imageUrl is set",
          path: ["sourceType"],
        })
        .refine(
          (v) => {
            if (!v.imageUrl) return true;
            try {
              return !/(^|\.)linkedin\.com$/i.test(new URL(v.imageUrl).hostname);
            } catch {
              return false;
            }
          },
          { message: "LinkedIn URLs are not a permitted image source — use an authorized provider", path: ["imageUrl"] },
        ),
    )
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [before] = await db
        .select()
        .from(prospects)
        .where(and(eq(prospects.id, input.id), eq(prospects.workspaceId, ctx.workspace.id)))
        .limit(1);
      if (!before) throw new TRPCError({ code: "NOT_FOUND" });

      const patch: Partial<typeof prospects.$inferInsert> = {};
      if (input.imageUrl) {
        patch.profileImageUrl = input.imageUrl;
        patch.profileImageSource = input.sourceType!;
        patch.profileImageSourceUrl = input.sourceUrl ?? null;
        patch.profileImageStatus = input.status ?? "available";
        patch.profileImageLastVerifiedAt = new Date();
      } else if (input.status) {
        patch.profileImageStatus = input.status;
        // Hard removal / policy block: drop the cached URL so it can't resurface.
        if (input.status === "removed" || input.status === "blocked_by_policy") {
          patch.profileImageUrl = null;
        }
      } else {
        return { ok: true, profile_image: resolveProspectProfileImage(before) };
      }

      await db
        .update(prospects)
        .set(patch)
        .where(and(eq(prospects.id, input.id), eq(prospects.workspaceId, ctx.workspace.id)));
      await recordAudit({
        workspaceId: ctx.workspace.id,
        actorUserId: ctx.user.id,
        action: "update",
        entityType: "prospect",
        entityId: input.id,
        before: { profileImageUrl: before.profileImageUrl, profileImageStatus: before.profileImageStatus, profileImageSource: before.profileImageSource },
        after: { ...before, ...patch },
      });
      return { ok: true, profile_image: resolveProspectProfileImage({ ...before, ...patch }) };
    }),

  /**
   * Store a USER-UPLOADED profile photo (the workspace's own content — no
   * third-party source). The client resizes the image to a small square and
   * sends it as a base64 image data URL, which we store inline (source =
   * user_uploaded). Capped well under the TEXT column limit.
   */
  uploadProfileImage: workspaceProcedure
    .input(
      z.object({
        id: z.number().int(),
        dataUrl: z
          .string()
          .max(60000, "Image is too large — use a smaller photo")
          .regex(
            /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/,
            "Must be a base64-encoded image data URL",
          ),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [before] = await db
        .select()
        .from(prospects)
        .where(and(eq(prospects.id, input.id), eq(prospects.workspaceId, ctx.workspace.id)))
        .limit(1);
      if (!before) throw new TRPCError({ code: "NOT_FOUND" });

      const patch: Partial<typeof prospects.$inferInsert> = {
        profileImageUrl: input.dataUrl,
        profileImageSource: "user_uploaded",
        profileImageSourceUrl: null,
        profileImageStatus: "available",
        profileImageLastVerifiedAt: new Date(),
      };
      await db
        .update(prospects)
        .set(patch)
        .where(and(eq(prospects.id, input.id), eq(prospects.workspaceId, ctx.workspace.id)));
      // Audit the change without dumping the (large) image payload.
      await recordAudit({
        workspaceId: ctx.workspace.id,
        actorUserId: ctx.user.id,
        action: "update",
        entityType: "prospect",
        entityId: input.id,
        before: { profileImageStatus: before.profileImageStatus, profileImageSource: before.profileImageSource },
        after: { profileImageStatus: "available", profileImageSource: "user_uploaded" },
      });
      return { ok: true, profile_image: resolveProspectProfileImage({ ...before, ...patch }) };
    }),

  /**
   * Batch-assign user-uploaded photos to many prospects in one request.
   * Each item is { prospect id, resized base64 image data URL }. Validates
   * ownership up front, applies in a loop, and reports per-row failures
   * (no silent drops). Capped at 50 per request.
   */
  bulkUploadProfileImages: workspaceProcedure
    .input(
      z.object({
        items: z
          .array(
            z.object({
              id: z.number().int(),
              dataUrl: z
                .string()
                .max(60000, "Image is too large — use a smaller photo")
                .regex(
                  /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/,
                  "Must be a base64-encoded image data URL",
                ),
            }),
          )
          .min(1)
          .max(50),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const ids = input.items.map((i) => i.id);
      const owned = await db
        .select({ id: prospects.id })
        .from(prospects)
        .where(and(eq(prospects.workspaceId, ctx.workspace.id), inArray(prospects.id, ids)));
      const ownedSet = new Set(owned.map((o) => o.id));

      let uploaded = 0;
      const failed: { id: number; reason: string }[] = [];
      for (const item of input.items) {
        if (!ownedSet.has(item.id)) {
          failed.push({ id: item.id, reason: "not_found" });
          continue;
        }
        await db
          .update(prospects)
          .set({
            profileImageUrl: item.dataUrl,
            profileImageSource: "user_uploaded",
            profileImageSourceUrl: null,
            profileImageStatus: "available",
            profileImageLastVerifiedAt: new Date(),
          })
          .where(and(eq(prospects.id, item.id), eq(prospects.workspaceId, ctx.workspace.id)));
        uploaded++;
      }
      // One aggregate audit entry (avoids dumping N image payloads).
      await recordAudit({
        workspaceId: ctx.workspace.id,
        actorUserId: ctx.user.id,
        action: "update",
        entityType: "prospect",
        entityId: ids[0] ?? 0,
        before: { batch: "profile_image_bulk" },
        after: { uploaded, failed: failed.length, source: "user_uploaded" },
      });
      return { uploaded, failed };
    }),

  /** Somebody typed in, one record each: services/addedByHand. */
  addByHand: repProcedure
    .input(z.object({
      firstName: z.string().trim().min(1, "Type their first name.").max(80),
      lastName: z.string().trim().max(80).optional(),
      email: z.string().trim().max(320).optional(),
      phone: z.string().trim().max(40).optional(),
      title: z.string().trim().max(120).optional(),
      linkedinUrl: z.string().trim().max(500).optional(),
      accountId: z.number().int().positive().optional(),
      company: z.string().trim().max(200).optional(),
      /** Somebody by this name is here, and this is another person. */
      anotherOne: z.boolean().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const r = await addPersonByHand(db, ctx.workspace.id, input);
      if (!r.existed) await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "create", entityType: "prospect", entityId: r.id, after: input });
      return r;
    }),

  /** Manual edit of any user-facing field. Persists who/when via audit log
   *  but does NOT touch confidence fields — those reflect pipeline truth and
   *  should only change via re-enrichment. The one exception is the email
   *  verdict: it belongs to the address it was given for (R51).
   *
   *  Limits are the columns' (R87): title allowed 200 against a 120 column,
   *  so a long title came back as the raw database error. */
  update: workspaceProcedure
    .input(z.object({
      id: z.number().int(),
      firstName: z.string().trim().min(1).max(80).optional(),
      /** Blank when nobody knows it (credentialForSurname). */
      lastName: z.string().trim().max(80).optional(),
      title: editText(120),
      company: editText(200),
      companyDomain: editText(200),
      linkedinUrl: editText(500),
      email: editText(320),
      phone: editText(40),
      city: editText(80),
      state: editText(80),
      country: editText(80),
      /** IANA zone, e.g. "Europe/London" (F18); blank clears it. */
      timezone: editText(64).refine((v) => v == null || validZone(v) !== null, "Not a time zone. Use a name like Europe/London or America/Chicago."),
      industry: editText(80),
      verificationStatus: z.enum(["verified", "needs_review", "rejected"]).optional(),
      verificationNotes: z.string().max(2000).nullable().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [before] = await db.select().from(prospects)
        .where(and(eq(prospects.id, input.id), eq(prospects.workspaceId, ctx.workspace.id)))
        .limit(1);
      if (!before) throw new TRPCError({ code: "NOT_FOUND" });
      const { id, ...rest } = input;
      const patch: Partial<typeof prospects.$inferInsert> = {};
      for (const [k, v] of Object.entries(rest)) {
        if (v !== undefined) (patch as any)[k] = v;
      }
      if (Object.keys(patch).length === 0) return { ok: true };
      // What is typed anew is checked the way it is when somebody is added; what
      // was there before holds nothing up (2027-01-01).
      const typed = (k: "email" | "linkedinUrl" | "companyDomain") => !!patch[k] && patch[k]!.toLowerCase() !== (before[k] ?? "").trim().toLowerCase();
      if (typed("email")) emailTyped(patch.email);
      if (typed("linkedinUrl")) Object.assign(patch, { linkedinUrl: profileTyped(patch.linkedinUrl), linkedinUrlVerified: false });
      if (typed("companyDomain")) patch.companyDomain = websiteTyped(patch.companyDomain);
      // A person's review is a human's call; discovery reads this and leaves
      // it alone (audit 2026-10-20, P3).
      if (patch.verificationStatus !== undefined) {
        Object.assign(patch, { verificationSetBy: "human", verificationSetByUserId: ctx.user.id, verificationSetAt: new Date() });
      }
      // A new address is unverified (audit 2026-10-20, R51). It kept the old
      // address's "valid", so the outreach gates passed an address nobody had
      // checked. The ledger entry loses its verdict for the same reason.
      const emailChanged = patch.email !== undefined
        && (patch.email ?? "").toLowerCase() !== (before.email ?? "").toLowerCase();
      if (emailChanged) {
        const ledger = { ...((before.fieldProvenance ?? {}) as Record<string, unknown>) };
        if (patch.email) ledger.email = { source: "user", confidence: CONFIDENCE.user, at: new Date().toISOString() };
        else delete ledger.email;
        Object.assign(patch, { emailStatus: null, emailVerifiedAt: null, fieldProvenance: ledger });
      }
      try {
        await db.update(prospects).set(patch)
          .where(and(eq(prospects.id, id), eq(prospects.workspaceId, ctx.workspace.id)));
      } catch (e) {
        // The reason, not the SQL (R87).
        const why = describeWriteError(e);
        console.error(`[prospects.update] ${id}:`, (e as Error)?.cause ?? e);
        throw new TRPCError({ code: why ? "BAD_REQUEST" : "INTERNAL_SERVER_ERROR", message: why ? `Couldn't save: ${why}.` : "Couldn't save this person. Try again." });
      }
      // Their contact, lead and campaign rows kept the old address (2026-12-25).
      if (emailChanged) await carryCorrectedAddress(db, ctx.workspace.id, { on: { personId: id }, from: before.email, to: patch.email, actorUserId: ctx.user.id });
      await carryCorrectedDetails(db, ctx.workspace.id, { on: { personId: id }, before, after: patch, actorUserId: ctx.user.id });
      if (patch.company !== undefined || patch.companyDomain !== undefined) await followCompanyEdit(before, { ...before, ...patch });
      await recordAudit({
        workspaceId: ctx.workspace.id,
        actorUserId: ctx.user.id,
        action: "update",
        entityType: "prospect",
        entityId: id,
        before,
        after: { ...before, ...patch },
      });
      return { ok: true, emailUnverified: emailChanged && !!patch.email };
    }),

  /**
   * One-shot repair: apply the People "Name" rule (owner 2026-08-25 — first
   * + last only, capitalization normalized) to every STORED row in the
   * workspace. The same normalizer now runs at the birth seams (personLink,
   * discovery consolidate), so this is the backfill for rows that predate
   * it. Admin-gated: it rewrites names in bulk. Returns the changed count
   * and a sample of before→after pairs so the caller can see what it did.
   * The "(unknown)" sentinel is load-bearing (isSyntheticNameProspect) and
   * is never touched.
   */
  normalizeNames: adminWsProcedure
    .mutation(async ({ ctx }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const rows = await db
        .select({ id: prospects.id, firstName: prospects.firstName, lastName: prospects.lastName })
        .from(prospects)
        .where(eq(prospects.workspaceId, ctx.workspace.id));
      let changed = 0;
      const samples: Array<{ id: number; before: string; after: string }> = [];
      for (const r of rows) {
        if (r.firstName === "(unknown)" || r.lastName === "(unknown)") continue;
        const pair = normalizePersonNamePair(r.firstName, r.lastName);
        const nf = (pair.firstName ?? "").slice(0, 80);
        const nl = (pair.lastName ?? "").slice(0, 80);
        if (!nf && !nl) continue;
        if (nf === (r.firstName ?? "") && nl === (r.lastName ?? "")) continue;
        await db.update(prospects)
          .set({ firstName: nf || r.firstName, lastName: nl || r.lastName })
          .where(and(eq(prospects.id, r.id), eq(prospects.workspaceId, ctx.workspace.id)));
        changed++;
        if (samples.length < 10) {
          samples.push({
            id: r.id,
            before: `${r.firstName ?? ""} ${r.lastName ?? ""}`.trim(),
            after: `${nf || r.firstName} ${nl || r.lastName}`.trim(),
          });
        }
      }
      await recordAudit({
        workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update",
        entityType: "prospect_names_normalize", entityId: 0,
        after: { scanned: rows.length, changed },
      });
      return { scanned: rows.length, changed, samples };
    }),

  /**
   * One-shot repair sibling of normalizeNames, for the COMPANY field (owner
   * ask 2026-08-25): normalize display capitalization of prospects.company
   * through the one company display normalizer. Placeholders pass through;
   * mixed-case names are never touched. Returns changed count + samples —
   * READ the samples (the person-name run's five defects all surfaced there).
   */
  normalizeCompanyNames: adminWsProcedure
    .mutation(async ({ ctx }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const { normalizeCompanyDisplayName } = await import("../services/company/normalize");
      const rows = await db
        .select({ id: prospects.id, company: prospects.company })
        .from(prospects)
        .where(eq(prospects.workspaceId, ctx.workspace.id));
      let changed = 0;
      const samples: Array<{ id: number; before: string; after: string }> = [];
      for (const r of rows) {
        const before = (r.company ?? "").trim();
        if (!before) continue;
        const after = (normalizeCompanyDisplayName(before) ?? before).slice(0, 200);
        if (after === before) continue;
        await db.update(prospects).set({ company: after })
          .where(and(eq(prospects.id, r.id), eq(prospects.workspaceId, ctx.workspace.id)));
        changed++;
        if (samples.length < 10) samples.push({ id: r.id, before, after });
      }
      await recordAudit({
        workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update",
        entityType: "prospect_company_names_normalize", entityId: 0,
        after: { scanned: rows.length, changed },
      });
      return { scanned: rows.length, changed, samples };
    }),

  /** Soft-archive — flips verificationStatus to 'rejected'. Keeps the row
   *  for audit/history; bulkDelete is still available for hard removal. */
  archive: workspaceProcedure
    .input(z.object({ id: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      await db.update(prospects)
        .set({ verificationStatus: "rejected", verificationSetBy: "human", verificationSetByUserId: ctx.user.id, verificationSetAt: new Date() } as never)
        .where(and(eq(prospects.id, input.id), eq(prospects.workspaceId, ctx.workspace.id)));
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "prospect_archive", entityId: input.id, after: { archived: true } });
      return { ok: true };
    }),

  /**
   * Undo an archive (audit 2026-10-20, R64). The person goes back to review —
   * "needs review", set by a human — rather than to a verdict nobody gave.
   * Only an archived person: this is not a way to clear a verified one.
   */
  unarchive: workspaceProcedure
    .input(z.object({ id: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [p] = await db.select({ id: prospects.id, verificationStatus: prospects.verificationStatus }).from(prospects)
        .where(and(eq(prospects.id, input.id), eq(prospects.workspaceId, ctx.workspace.id))).limit(1);
      if (!p) throw new TRPCError({ code: "NOT_FOUND" });
      if (p.verificationStatus !== "rejected") throw new TRPCError({ code: "BAD_REQUEST", message: "This person isn't archived." });
      await db.update(prospects)
        .set({ verificationStatus: "needs_review", verificationSetBy: "human", verificationSetByUserId: ctx.user.id, verificationSetAt: new Date() } as never)
        .where(and(eq(prospects.id, input.id), eq(prospects.workspaceId, ctx.workspace.id), eq(prospects.verificationStatus, "rejected")));
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "prospect_archive", entityId: input.id, after: { archived: false } });
      return { ok: true };
    }),

  /**
   * The Needs Review queue's decision, for one person or a page of them:
   * approve (verified) or archive (rejected), as a human (audit 2026-10-20,
   * P17: the queue had no actions and the person page offered only Archive).
   * Only rows still awaiting review move: one decided elsewhere since the
   * list loaded is counted as skipped, not overwritten.
   */
  review: workspaceProcedure
    .input(z.object({
      ids: z.array(z.number().int().positive()).min(1).max(200),
      decision: z.enum(["verified", "rejected"]),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const ids = Array.from(new Set(input.ids));
      const waiting = await db.select({ id: prospects.id }).from(prospects)
        .where(and(eq(prospects.workspaceId, ctx.workspace.id), inArray(prospects.id, ids), eq(prospects.verificationStatus, "needs_review")));
      const moved = waiting.map((r) => r.id);
      if (moved.length > 0) {
        await db.update(prospects)
          .set({ verificationStatus: input.decision, verificationSetBy: "human", verificationSetByUserId: ctx.user.id, verificationSetAt: new Date() } as never)
          .where(and(eq(prospects.workspaceId, ctx.workspace.id), inArray(prospects.id, moved), eq(prospects.verificationStatus, "needs_review")));
        await recordAudit({
          workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update",
          entityType: "prospect_review", entityId: 0,
          after: { decision: input.decision, ids: moved },
        });
      }
      return { updated: moved.length, skipped: ids.length - moved.length };
    }),

  /** Re-run discovery scoped to one prospect — uses their stored
   *  name+company to launch a focused person-mode search. The pipeline's
   *  merge-on-dedup logic updates this prospect's row in place rather
   *  than creating a duplicate. */
  /**
   * Verify ONE person's email with Reoon (power mode) and record the verdict
   * — on the current address, or on an address the user supplies (which
   * replaces the current one). People are the sitewide record (owner
   * directive 2026-08-17) and had no single-address verify while Contacts
   * did (`emailVerification.verifySingle`); this is that seam, closed.
   *
   * Writes emailStatus (Reoon's normalized verdict: valid / accept_all /
   * risky / invalid / unknown), emailVerifiedAt, and the email ledger entry
   * (a supplied address is a human source at `user`·100 with the verdict
   * attached; a re-verified one keeps its source and gets the new verdict).
   * Never clears the address on an invalid verdict — it reports it; the
   * person deciding sees the verdict and chooses. Other People rows here with
   * the same address get the verdict too: it is the address that was checked.
   */
  verifyEmail: workspaceProcedure
    .input(z.object({
      prospectId: z.number().int(),
      /** Replace the current address with this one, then verify it. */
      email: z.string().trim().email().max(320).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      requireMinRole(ctx.member.role, "manager", "Only managers and admins can verify a person's email.");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [p] = await db.select().from(prospects)
        .where(and(eq(prospects.id, input.prospectId), eq(prospects.workspaceId, ctx.workspace.id))).limit(1);
      if (!p) throw new TRPCError({ code: "NOT_FOUND" });
      const email = (input.email ?? p.email ?? "").toLowerCase();
      if (!email) throw new TRPCError({ code: "BAD_REQUEST", message: "This person has no email address to verify." });
      const apiKey = await getReoonKey(ctx.workspace.id);
      if (!apiKey) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Reoon verification is not configured or is turned off for this workspace (Settings → Data sources)." });

      const { reoonVerifySingle, reoonStatusToUsip } = await import("../services/reoon");
      const raw = await reoonVerifySingle(email, apiKey, "power", { workspaceId: ctx.workspace.id, feature: "prospects.verifyEmail" });
      const verdict = reoonStatusToUsip(raw.status);

      const at = new Date();
      const nowIso = at.toISOString();
      const replaced = !!input.email && input.email.toLowerCase() !== (p.email ?? "").toLowerCase();
      const { patch, confidence, returned } = afterVerdict(p.fieldProvenance, { status: verdict, at }, replaced);
      await db.update(prospects).set({ email, ...patch } as never)
        .where(and(eq(prospects.id, p.id), eq(prospects.workspaceId, ctx.workspace.id)));
      if (returned) await returnOldWorkAddress(db, ctx.workspace.id, p.id, { status: verdict, at });
      const alsoOn = await shareVerdict(db, ctx.workspace.id, { id: p.id, email }, { status: verdict, at });
      if (replaced) {
        await carryCorrectedAddress(db, ctx.workspace.id, {
          on: { personId: p.id }, from: p.email, to: email, actorUserId: ctx.user.id, verdict: { status: verdict, at },
        });
        const { recordFieldHistory } = await import("../services/enrichment/fieldHistory");
        void recordFieldHistory(ctx.workspace.id, p.id, [{
          field: "email", action: "replaced", value: email,
          previous: p.email ? { value: p.email, provenance: (p.fieldProvenance as Record<string, unknown> | null)?.email as never } : undefined,
          provenance: { source: "user", confidence, verification: verdict, at: nowIso },
        } as never], "verify_email");
      }
      await recordAudit({
        workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "prospect_email_verify",
        entityId: p.id, before: { email: p.email, emailStatus: p.emailStatus }, after: { email, emailStatus: verdict, reoon: raw.status, verifier: raw.decidedBy ?? "reoon", ...(alsoOn.length ? { alsoOn } : {}) },
      });
      // `verifier` says who decided: Reoon, or WarmySender when Reoon could not (services/secondVerifier).
      return { email, status: verdict, reoonStatus: raw.status, verifier: raw.decidedBy ?? "reoon", replaced, previousEmail: p.email ?? null };
    }),

  /**
   * Verify a selection of People (audit 2026-10-20, F39): a background job
   * that runs each one through verifyEmail above, so the Data health numbers,
   * which count People, can move. People with no address are left out and
   * cost nothing; the shared key's daily allowance is checked first, as the
   * contact bulk verify checks it. The page confirms the count first (F8).
   */
  verifyEmailBulk: workspaceProcedure
    .input(z.object({ ids: z.array(z.number().int().positive()).min(1).max(PEOPLE_MATCH_MAX) }))
    .mutation(async ({ ctx, input }) => startPeopleVerify(ctx, input.ids)),

  /** A bulk verify's progress, for the People toolbar (F39). */
  verifyJob: workspaceProcedure
    .input(z.object({ jobId: z.number().int().positive() }))
    .query(async ({ ctx, input }) => {
      const job = await getBulkJob(ctx.workspace.id, input.jobId);
      if (!job || job.kind !== PEOPLE_VERIFY_JOB) throw new TRPCError({ code: "NOT_FOUND" });
      return job;
    }),

  /**
   * "Select all N matching" (audit 2026-10-20, F30): the ids of everyone the
   * list shows under this filter, at most 5,000, and how many match. The Add
   * to… menu enrols them through its own procedures, every check included.
   */
  matchingIds: workspaceProcedure
    .input(z.object({ filter: PEOPLE_FILTER }))
    .query(async ({ ctx, input }) => {
      const r = await matchingPeopleIds(ctx.workspace.id, input.filter);
      return { ...r, capped: r.total > r.ids.length };
    }),

  /**
   * A bulk action on everyone matching the list's filter (F30), as a job.
   * `expectedTotal` is the count the confirmation stated: if the list no
   * longer matches that many, nothing runs and the person confirms again.
   * Verify keeps its credit checks (F39, F8) and spends on 200 at a time at
   * most: of more, on the next 200 (startPeopleVerify).
   */
  bulkByFilter: workspaceProcedure
    .input(z.object({
      action: z.enum(["delete", "optOut", "addToList", "tasks", "enrichFull", "verify"]),
      filter: PEOPLE_FILTER,
      expectedTotal: z.number().int().min(1),
      params: z.object({
        listId: z.number().int().positive().optional(),
        title: z.string().min(1).max(240).optional(),
        type: z.string().max(40).optional(),
        priority: z.enum(["low", "normal", "high", "urgent"]).optional(),
        dueInDays: z.number().int().min(0).max(60).optional(),
      }).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const cap = PEOPLE_MATCH_MAX;
      const { ids, total } = await matchingPeopleIds(ctx.workspace.id, input.filter);
      if (total !== input.expectedTotal) {
        throw new TRPCError({ code: "CONFLICT", message: `${total.toLocaleString()} ${total === 1 ? "person matches" : "people match"} these filters now, not ${input.expectedTotal.toLocaleString()}. Check the count and confirm again.` });
      }
      if (total > cap) {
        throw new TRPCError({ code: "BAD_REQUEST", message: `This acts on at most ${cap.toLocaleString()} people at a time; ${total.toLocaleString()} match. Narrow the filters.` });
      }
      if (total === 0) throw new TRPCError({ code: "BAD_REQUEST", message: "No one matches these filters." });
      if (input.action === "verify") return { ...(await startPeopleVerify(ctx, ids)), verify: true as const, total };
      if (input.action === "addToList" && !input.params?.listId) throw new TRPCError({ code: "BAD_REQUEST", message: "Pick a list." });
      // A list named at all must be this workspace's, whatever the action
      // (X1.1): the job carries it.
      if (input.params?.listId) {
        const { requireInWorkspace } = await import("../services/foreignIds");
        const db0 = await getDb();
        if (!db0) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
        const { recordLists } = await import("../../drizzle/schema");
        await requireInWorkspace(db0, recordLists, input.params.listId, ctx.workspace.id, "List");
      }
      if (input.action === "tasks" && !input.params?.title) throw new TRPCError({ code: "BAD_REQUEST", message: "Give the task a title." });
      // Only what the action uses rides in the job.
      const params = input.action === "addToList" ? { listId: input.params!.listId }
        : input.action === "tasks" ? { title: input.params!.title, type: input.params?.type, priority: input.params?.priority, dueInDays: input.params?.dueInDays }
          : undefined;
      const q = await queueBulk({
        workspaceId: ctx.workspace.id, userId: ctx.user.id, entity: "people", action: input.action, ids,
        params, scope: { filter: input.filter, matched: total },
      });
      return { ...q, verify: false as const };
    }),

  /**
   * Enrich fully for a selection (audit 2026-10-20, R66): a job on the server,
   * a person at a time under the vendors' caps, then one LinkedIn lookup job.
   * The page sent ten people a request from the browser, so closing the tab
   * stopped it part-way. The page states the most it can spend first (F8).
   */
  enrichFullBulk: workspaceProcedure
    .input(z.object({ ids: z.array(z.number().int().positive()).min(1).max(PEOPLE_MATCH_MAX) }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const wanted = Array.from(new Set(input.ids));
      // Only this workspace's people go into the job (X1.1).
      const here: number[] = [];
      for (let i = 0; i < wanted.length; i += 1000) {
        const rows = await db.select({ id: prospects.id }).from(prospects)
          .where(and(eq(prospects.workspaceId, ctx.workspace.id), inArray(prospects.id, wanted.slice(i, i + 1000))));
        here.push(...rows.map((r) => r.id));
      }
      if (here.length === 0) throw new TRPCError({ code: "NOT_FOUND", message: "None of these people are in this workspace." });
      return queueBulk({ workspaceId: ctx.workspace.id, userId: ctx.user.id, entity: "people", action: "enrichFull", ids: here.sort((a, b) => a - b), scope: "selection" });
    }),

  /** A bulk job's progress (F30, R66), for the People, Companies and Leads toolbars. */
  bulkJob: workspaceProcedure
    .input(z.object({ jobId: z.number().int().positive() }))
    .query(async ({ ctx, input }) => {
      const job = await getBulkJob(ctx.workspace.id, input.jobId);
      if (!job || job.kind !== BULK_JOB) throw new TRPCError({ code: "NOT_FOUND" });
      return job;
    }),

  /** The export rows for everyone matching (F30), at most 5,000; refused without export_data (R63). */
  exportMatching: workspaceProcedure
    .input(z.object({ filter: PEOPLE_FILTER }))
    .query(async ({ ctx, input }) => {
      await checkPermission(ctx, "export_data");
      const db = await getDb();
      if (!db) return [];
      const { ids, total } = await matchingPeopleIds(ctx.workspace.id, input.filter);
      if (total > ids.length) throw new TRPCError({ code: "BAD_REQUEST", message: `An export takes at most ${PEOPLE_MATCH_MAX.toLocaleString()} people; ${total.toLocaleString()} match. Narrow the filters.` });
      if (!ids.length) return [];
      const out: Array<Record<string, unknown>> = [];
      for (let i = 0; i < ids.length; i += 1000) {
        out.push(...(await exportRows(db, ctx.workspace.id, ids.slice(i, i + 1000))));
      }
      return out;
    }),

  reEnrich: workspaceProcedure
    .input(z.object({ id: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [p] = await db.select().from(prospects)
        .where(and(eq(prospects.id, input.id), eq(prospects.workspaceId, ctx.workspace.id)))
        .limit(1);
      if (!p) throw new TRPCError({ code: "NOT_FOUND" });
      // A background run like Find prospects' (audit 2026-10-20, P72): it
      // answers with the run id at once, and the same request already running
      // is joined rather than paid for again.
      const { queueDiscovery } = await import("../services/discovery");
      return queueDiscovery(ctx.workspace.id, ctx.user.id, "person", {
        jobTitle: p.title ?? undefined,
        industry: p.industry ?? undefined,
        companyName: p.company ?? undefined,
        location: [p.city, p.state, p.country].filter(Boolean).join(", ") || undefined,
        keywords: [`${p.firstName} ${p.lastName}`].filter(Boolean),
      });
    }),

  /** Home's "People to reach out to": the best fits nobody is working on yet. */
  suggested: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
    return suggestedPeople(db, ctx.workspace.id);
  }),

  list: workspaceProcedure
    .input(
      z.object({
        page: z.number().int().min(1).default(1),
        perPage: z.number().int().min(10).max(200).default(50),
        emailStatus: z.string().optional(),
        hasEmail: z.boolean().optional(),
        /** Whole-dataset contact-info filters — these were page-local client
         *  refinements, so ticking "has phone" filtered 25 visible rows while
         *  the count/pagination ignored it. A filter either narrows the whole
         *  view or it lies. */
        hasPhone: z.boolean().optional(),
        hasLinkedin: z.boolean().optional(),
        promoted: z.boolean().optional(),
        /** Discovery v2: filter by verification status to power the
         *  Needs Review queue and the verified-only feed. */
        verificationStatus: z.enum(["verified", "needs_review", "rejected"]).optional(),
        /** Filter by which discovery run produced/last-touched the row. */
        discoveryRunId: z.number().int().optional(),
        /** One company's people: /v2/people?companyId= (audit 2026-10-20, F36). */
        companyId: z.number().int().positive().optional(),
        /** Sequence membership: "yes" = enrolled in any sequence, "no" = not. */
        enrolled: z.enum(["yes", "no"]).optional(),
        /** Server-side text filters (case-insensitive contains). */
        search: z.string().trim().max(200).optional(),
        titleQ: z.string().trim().max(200).optional(),
        companyQ: z.string().trim().max(200).optional(),
        locationQ: z.string().trim().max(200).optional(),
        industryQ: z.string().trim().max(200).optional(),
        educationQ: z.string().trim().max(200).optional(),
        linkedinQ: z.string().trim().max(500).optional(),
        /** ICP confidence tier(s) — server-side (was a client-side page refinement). */
        tiers: z.array(z.enum(["high", "medium", "low"])).optional(),
        /** How good a fit by the workspace's own rules: any of these (services/peopleFilter.ts). */
        fits: PEOPLE_FILTER_SHAPE.fits,
        outreach: PEOPLE_FILTER_SHAPE.outreach,
        /** Seniority contains-match against ANY of these tokens (e.g. "vp"). */
        seniorities: z.array(z.string().trim().min(1).max(40)).max(12).optional(),
        /** Whole-dataset sort (replaces the client-side loaded-page sort). */
        sortField: z.enum(["created", "fit", "name", "title", "company", "email", "phone", "industry", "employees"]).optional(),
        sortDir: z.enum(["asc", "desc"]).optional(),
        /** Score filter/sort against the primary person Fit model (scoring). */
        scoreMinRating: z.enum(["fair", "good", "excellent"]).optional(),
        scoreDisqualified: z.boolean().optional(),
        scoreMissing: z.boolean().optional(),
        scoreMin: z.number().min(0).max(100).optional(),
        scoreMax: z.number().min(0).max(100).optional(),
        sortByScore: z.enum(["asc", "desc"]).optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      // The filters as SQL, shared with "Select all N matching" (audit
      // 2026-10-20, F30): services/peopleFilter.ts. `promotedConds` stays
      // apart so the Total/Net new/Saved tiles count the whole filtered set.
      const { conditions, promotedConds } = await peopleFilterConditions(db, ctx.workspace.id, input);
      // "At least good" is the fit filter with the ratings from there up.
      if (input.scoreMinRating) {
        conditions.push(fitCondition(db, ctx.workspace.id, FIT_RATINGS.slice(0, FIT_RATINGS.findIndex((r) => r.id === input.scoreMinRating) + 1).map((r) => r.id)));
      }

      const offset = (input.page - 1) * input.perPage;

      // Whole-dataset sort (Total + pagination follow it). Default: newest first.
      const sortExprs = peopleOrder(input.sortField, input.sortDir);

      // ── Score filter/sort against the primary person Fit model ───────────
      // Scores live in score_results, so a LEFT JOIN keeps unscored prospects
      // visible unless a positive score filter is applied. Only engages when a
      // score param is present AND a primary person model exists.
      const byScore = input.scoreDisqualified != null || input.scoreMissing != null || input.scoreMin != null || input.scoreMax != null;
      const wantsScore = byScore || !!input.sortByScore;
      let primaryModelId: number | null = null;
      if (wantsScore) {
        const [m] = await db.select({ id: scoreModels.id }).from(scoreModels)
          .where(and(eq(scoreModels.workspaceId, ctx.workspace.id), eq(scoreModels.objectType, "person"),
            eq(scoreModels.isPrimary, true), eq(scoreModels.status, "active"))).limit(1);
        primaryModelId = m?.id ?? null;
      }

      /**
       * READ-REPAIR for company name/domain — and credentialed names. The
       * People list renders prospects.company — but rows can hold a blank
       * while their LinkedIn enrichment row knows the employer (write-back
       * predated them, or the 0150 backfill was swallowed by the migration
       * runner, which logs and continues on failure). The list is the
       * surface the owner keeps catching this on, so the list is where it
       * self-heals: blanks are filled from the enrichment row for DISPLAY,
       * and the same values are persisted fill-if-empty (with provenance),
       * queued to be written once the list has answered (R86), so each page
       * render permanently repairs the rows it shows. Names stored
       * with vendor credential suffixes ("Flournoy, PSP") heal the same way.
       */
      const repairCompanyBlanks = async (rowsIn: (typeof prospects.$inferSelect)[]) => {
        const blanks = rowsIn.filter((r) => !r.company?.trim() || !r.companyDomain?.trim());
        const enrRows = blanks.length === 0 ? [] : await db
          .select({
            prospectId: prospectLinkedinEnrichments.prospectId,
            name: prospectLinkedinEnrichments.currentCompanyName,
            domain: prospectLinkedinEnrichments.currentCompanyDomain,
            headline: prospectLinkedinEnrichments.linkedinHeadline,
            title: prospectLinkedinEnrichments.currentTitle,
          })
          .from(prospectLinkedinEnrichments)
          .where(and(
            eq(prospectLinkedinEnrichments.workspaceId, ctx.workspace.id),
            inArray(prospectLinkedinEnrichments.prospectId, blanks.map((r) => r.id)),
          ));
        const byId = new Map(enrRows.map((e) => [e.prospectId, e]));
        for (const r of rowsIn) {
          const e = byId.get(r.id);
          const patch: Record<string, unknown> = {};
          // Per-field provenance so a headline guess is never dressed up as a
          // structured LinkedIn read — weaker sources stay correctable.
          const prov: Record<string, { source: string; confidence: number }> = {};
          if (!r.company?.trim()) {
            if (e?.name?.trim()) {
              patch.company = r.company = e.name.trim();
              prov.company = { source: "linkedin", confidence: CONFIDENCE.linkedinProfile };
            } else {
              // LinkedIn hid the structured fields; the headline still names
              // the employer for "CFO at Acme"-shaped profiles.
              const guessed = companyFromHeadline(e?.headline ?? e?.title);
              if (guessed) {
                patch.company = r.company = guessed;
                prov.company = { source: "headline_parse", confidence: CONFIDENCE.headlineParse };
              }
            }
          }
          if (!r.companyDomain?.trim()) {
            if (e?.domain?.trim()) {
              patch.companyDomain = r.companyDomain = e.domain.trim();
              prov.companyDomain = { source: "linkedin", confidence: CONFIDENCE.linkedinProfile };
            } else {
              // A found email carries its own domain (free-mail excluded) —
              // needs no enrichment row at all.
              const d = businessDomainFromEmail(r.email);
              if (d) {
                patch.companyDomain = r.companyDomain = d;
                prov.companyDomain = { source: "email_domain", confidence: CONFIDENCE.emailDomain };
              }
            }
          }
          // Stored names carry vendor credential suffixes from before the
          // owner's rule ("Flournoy, PSP") — heal them the same way blanks
          // heal: on the render that shows them. Repaired AS A PAIR: historic
          // last-space imports left firstName "Ron Flournoy" + lastName "PSP",
          // which no single-field strip can see. No ledger entries: names are
          // not enrichable fields, this is a normalization of the same value,
          // not a competing source.
          const pair = repairNamePair(r.firstName, r.lastName);
          if (pair.firstName && pair.firstName !== r.firstName) patch.firstName = r.firstName = pair.firstName;
          if (pair.lastName && pair.lastName !== r.lastName) patch.lastName = r.lastName = pair.lastName;
          if (Object.keys(patch).length > 0) {
            if (Object.keys(prov).length > 0) {
              const ledger = { ...((r.fieldProvenance ?? {}) as Record<string, unknown>) };
              for (const f of Object.keys(prov)) {
                ledger[f] = { ...prov[f], at: new Date().toISOString() };
              }
              patch.fieldProvenance = ledger;
            }
            // Persisted after the response, not inside it (R86).
            queueProspectRepair(ctx.workspace.id, r.id, patch);
          }
        }
        return rowsIn;
      };

      /** The headcount (R60/R96) and industry the company columns show, read
       *  from each row's linked account in one query. */
      const withCompany = async (rowsIn: Array<typeof prospects.$inferSelect>) => {
        const companyOf = await linkedCompanies(db, ctx.workspace.id, rowsIn);
        return (r: typeof prospects.$inferSelect) => {
          const c = companyOf(r);
          return { ...withResolvedImg(r), companyEmployees: c?.employeeCount ?? null, companyIndustry: c?.industry ?? null };
        };
      };

      // List rows never expose the raw image columns; they carry only the
      // resolved, policy-gated profile_image (same gate as prospects.get) so
      // the People table can render permitted avatars with initials fallback.
      const withResolvedImg = (r: typeof prospects.$inferSelect) => {
        const { profileImageUrl: _u, profileImageSource: _s, profileImageSourceUrl: _su,
          profileImageLastVerifiedAt: _v, profileImageStatus: _st, ...rest } = r;
        return { ...rest, profile_image: resolveProspectProfileImage(r) };
      };

      /** Tile counts for the stats strip: Total / Net new / Saved across the
       *  WHOLE filtered dataset — deliberately excluding the saved-status
       *  filter itself, so the three tiles partition the same population and
       *  clicking one shows exactly the number it promised. (The old strip
       *  computed Net new/Saved on the loaded page only: "Net new 50" was
       *  just the page size.) Score-join filters are not reflected here. */
      const [tileAgg] = await db
        .select({
          all: sql<number>`count(*)`,
          saved: sql<number>`coalesce(sum(case when ${prospects.linkedLeadId} is not null or ${prospects.linkedContactId} is not null then 1 else 0 end), 0)`,
        })
        .from(prospects)
        .where(and(...conditions));
      const savedCount = Number(tileAgg?.saved ?? 0);
      const netNewCount = Number(tileAgg?.all ?? 0) - savedCount;

      // A filter holds without rules too: nobody has a score then. Only the sort has nothing to go by.
      if (byScore || primaryModelId != null) {
        const joinCond = and(
          eq(scoreResults.objectId, prospects.id),
          eq(scoreResults.objectType, "person"),
          eq(scoreResults.workspaceId, ctx.workspace.id),
          eq(scoreResults.scoreModelId, primaryModelId ?? 0),
        );
        const scoreConds = [...conditions, ...promotedConds];
        if (input.scoreMissing === true) scoreConds.push(isNull(scoreResults.id));
        if (input.scoreMissing === false) scoreConds.push(isNotNull(scoreResults.id));
        if (input.scoreDisqualified === true) scoreConds.push(eq(scoreResults.isDisqualified, true));
        if (input.scoreDisqualified === false) scoreConds.push(or(eq(scoreResults.isDisqualified, false), isNull(scoreResults.id))!);
        if (input.scoreMin != null) scoreConds.push(sql`${scoreResults.normalizedScore} >= ${input.scoreMin}`);
        if (input.scoreMax != null) scoreConds.push(sql`${scoreResults.normalizedScore} <= ${input.scoreMax}`);

        // The id breaks ties here too (R61): many people share a score.
        // Whoever has no score comes last, whichever way it runs.
        const unscoredLast = asc(isNull(scoreResults.id));
        const orderBy = input.sortByScore === "asc" ? [unscoredLast, asc(scoreResults.normalizedScore), asc(prospects.id)]
          : input.sortByScore === "desc" ? [unscoredLast, desc(scoreResults.normalizedScore), desc(prospects.id)]
            : sortExprs;

        const joined = await db.select().from(prospects).leftJoin(scoreResults, joinCond)
          .where(and(...scoreConds)).orderBy(...orderBy).limit(input.perPage).offset(offset);
        const [{ total }] = await db.select({ total: sql<number>`count(*)` })
          .from(prospects).leftJoin(scoreResults, joinCond).where(and(...scoreConds));

        await repairCompanyBlanks(joined.map((row) => row.prospects));
        const toRow = await withCompany(joined.map((row) => row.prospects));
        const data = joined.map((row) => ({
          ...toRow(row.prospects),
          fitScore: row.score_results ? Number(row.score_results.normalizedScore) : null,
          fitRating: row.score_results?.rating ?? null,
        }));
        return { data, total: Number(total), page: input.page, perPage: input.perPage, savedCount, netNewCount };
      }

      const rows = await db
        .select()
        .from(prospects)
        .where(and(...conditions, ...promotedConds))
        .orderBy(...sortExprs)
        .limit(input.perPage)
        .offset(offset);

      const [{ total }] = await db
        .select({ total: sql<number>`count(*)` })
        .from(prospects)
        .where(and(...conditions, ...promotedConds));

      await repairCompanyBlanks(rows);
      // Raw image columns stay server-side; rows carry the resolved image only.
      const data = rows.map(await withCompany(rows));

      return { data, total: Number(total), page: input.page, perPage: input.perPage, savedCount, netNewCount };
    }),

  /**
   * Delete a single prospect. If they were promoted, the contact row stays
   * untouched (delete via contacts.delete if you want it gone too).
   */
  delete: workspaceProcedure
    .input(z.object({ prospectId: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [before] = await db
        .select()
        .from(prospects)
        .where(
          and(
            eq(prospects.id, input.prospectId),
            eq(prospects.workspaceId, ctx.workspace.id),
          ),
        )
        .limit(1);
      if (!before) throw new TRPCError({ code: "NOT_FOUND" });
      await db
        .delete(prospects)
        .where(
          and(
            eq(prospects.id, input.prospectId),
            eq(prospects.workspaceId, ctx.workspace.id),
          ),
        );
      await recordAudit({
        workspaceId: ctx.workspace.id,
        actorUserId: ctx.user.id,
        action: "delete",
        entityType: "prospect",
        entityId: input.prospectId,
        before,
      });
      const also = await letGoOf(db, { workspaceId: ctx.workspace.id, actorUserId: ctx.user.id }, { prospect: [before.id] });
      return { ok: true, hadLinkedContact: Boolean(before.linkedContactId), ...also };
    }),

  /** Selected people → flat rows for CSV export (CSV built client-side). */
  exportSelected: workspaceProcedure
    .input(z.object({ prospectIds: z.array(z.number().int().positive()).min(1).max(5000) }))
    .query(async ({ ctx, input }) => {
      // This read exists only to build the People export, so it can be refused,
      // not just hidden (audit 2026-10-20, R63): up to 5,000 people's addresses
      // and phones at once.
      await checkPermission(ctx, "export_data");
      const db = await getDb();
      if (!db) return [];
      return exportRows(db, ctx.workspace.id, input.prospectIds);
    }),

  bulkDelete: workspaceProcedure
    .input(z.object({ prospectIds: z.array(z.number().int()).min(1).max(500) }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      // Full rows, not just ids: the audit `before` below is the ONLY copy of
      // a hard-deleted person. On 2026-08-17 a bulk delete of 24 People stored
      // ids alone, and undoing it meant a rebuild from enrichment leftovers
      // instead of a restore. Single `delete` already captured the row; the
      // bulk path is what people actually use.
      const rows = await db
        .select()
        .from(prospects)
        .where(
          and(
            eq(prospects.workspaceId, ctx.workspace.id),
            inArray(prospects.id, input.prospectIds),
          ),
        );
      if (rows.length === 0) return { deleted: 0, hadLinkedContacts: 0, tasksCancelled: 0, sequencesStopped: 0 };
      await db
        .delete(prospects)
        .where(
          and(
            eq(prospects.workspaceId, ctx.workspace.id),
            inArray(prospects.id, rows.map((r) => r.id)),
          ),
        );
      await recordAudit({
        workspaceId: ctx.workspace.id,
        actorUserId: ctx.user.id,
        action: "delete",
        entityType: "prospect_bulk",
        entityId: 0,
        // `before` carries the rows so this is restorable; `after.ids` stays
        // for anything that reads the old shape.
        before: { rows },
        after: { ids: rows.map((r) => r.id) },
      });
      return {
        deleted: rows.length,
        hadLinkedContacts: rows.filter((r) => r.linkedContactId).length,
        ...(await letGoOf(db, { workspaceId: ctx.workspace.id, actorUserId: ctx.user.id }, { prospect: rows.map((r) => r.id) })),
      };
    }),

  /**
   * Promote a prospect to a contact. Idempotent:
   *   - If already linked, returns the existing contact id.
   *   - If a contact with the same email already exists, links to it.
   *   - Otherwise inserts a new contact and links.
   */
  /**
   * Manual promotion from the People page.
   *
   * DELEGATES. This used to carry its own copy of the promotion — find the
   * contact by email, create it, link it back — which was then duplicated by
   * services/prospectPromotion when the sweeper needed the same thing. Two
   * implementations of "put this prospect in the CRM" is how one of them
   * silently stops linking an account, or stops recovering a stale link.
   *
   * `requireVerified: false` is the difference that matters and it is
   * deliberate: a human looking at one prospect and pressing Promote has made
   * a judgement the unattended sweeper cannot. The sweeper keeps the default
   * (verified only), so an unverified address still cannot reach a campaign on
   * its own.
   */
  promoteToContact: workspaceProcedure
    .input(z.object({ prospectId: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      const outcome = await promoteProspectRow(ctx.workspace.id, input.prospectId, {
        requireVerified: false,
        ownerUserId: ctx.user.id,
      });
      if (!outcome.promoted) {
        if (outcome.reason === "not_found") {
          throw new TRPCError({ code: "NOT_FOUND", message: "Prospect not found" });
        }
        if (outcome.reason === "db_unavailable") {
          throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
        }
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            outcome.reason === "no_email"
              ? "This prospect has no email address yet."
              : "This prospect has no company, so there is nothing to file the contact under.",
        });
      }
      /**
       * Fired from the ROUTER, never from services/prospectPromotion — that
       * helper is shared with services/enrichmentSweeper, which drives it on a
       * cron over every unpromoted prospect in the workspace. A fire inside the
       * helper would turn one nightly sweep into a bulk fan-out.
       *
       * `alreadyLinked` is the closest honest signal available: it is false
       * when this prospect had no contact of its own, which still includes the
       * case where the helper matched an existing contact by email. Narrower
       * than the old "fire on every click", and it errs toward the human
       * gesture that just happened.
       */
      if (!outcome.alreadyLinked) {
        const newContactId = outcome.contactId;
        void import("../services/workflowEngine")
          .then((m) => m.fireRecordCreated(ctx.workspace.id, "contact", newContactId, {
            accountId: outcome.accountId, source: "prospect_promotion",
          }, ctx.user.id))
          .catch(() => { /* workflow firing is best-effort */ });
      }
      // Response shape preserved for the People page: it reads `created`.
      return { contactId: outcome.contactId, created: !outcome.alreadyLinked };
    }),

  promoteToLead: workspaceProcedure
    .input(z.object({ prospectId: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const [prospect] = await db
        .select()
        .from(prospects)
        .where(and(eq(prospects.id, input.prospectId), eq(prospects.workspaceId, ctx.workspace.id)))
        .limit(1);
      if (!prospect) throw new TRPCError({ code: "NOT_FOUND", message: "Prospect not found" });

      if (prospect.linkedLeadId) {
        const [stillThere] = await db
          .select({ id: leads.id })
          .from(leads)
          .where(and(eq(leads.id, prospect.linkedLeadId), eq(leads.workspaceId, ctx.workspace.id)))
          .limit(1);
        if (stillThere) {
          return { leadId: prospect.linkedLeadId, created: false };
        }
        await db
          .update(prospects)
          .set({ linkedLeadId: null })
          .where(and(eq(prospects.id, input.prospectId), eq(prospects.workspaceId, ctx.workspace.id)));
      }

      let leadId: number | null = null;
      if (prospect.email) {
        const [existing] = await db
          .select({ id: leads.id })
          .from(leads)
          .where(and(eq(leads.workspaceId, ctx.workspace.id), eq(leads.email, prospect.email)))
          .limit(1);
        if (existing) leadId = existing.id;
      }

      let createdLead = false;
      if (!leadId) {
        createdLead = true;
        const [inserted] = await db.insert(leads).values({
          workspaceId: ctx.workspace.id,
          firstName: prospect.firstName,
          lastName: prospect.lastName,
          email: prospect.email ?? null,
          phone: prospect.phone ?? null,
          company: prospect.company ?? null,
          title: prospect.title ?? null,
          source: "Prospecting",
          status: "new",
          ownerUserId: ctx.user.id,
        } as never);
        leadId = (inserted as { insertId: number }).insertId;
      }

      await db
        .update(prospects)
        .set({ linkedLeadId: leadId! })
        .where(and(eq(prospects.id, input.prospectId), eq(prospects.workspaceId, ctx.workspace.id)));

      await recordAudit({
        workspaceId: ctx.workspace.id,
        actorUserId: ctx.user.id,
        action: "create",
        entityType: "lead_from_prospect",
        entityId: leadId!,
        after: { prospectId: input.prospectId },
      });

      /**
       * Gated on an actual INSERT, not on the optimistic flag this returns.
       * promoteToLead is idempotent three ways — an existing link, an
       * existing lead matched by email, and only then an insert — so firing
       * unconditionally would announce a new lead every time a user re-clicks
       * Save on a person who has been in the CRM for months.
       */
      if (createdLead) {
        const newLeadId = leadId!;
        void import("../services/workflowEngine")
          .then((m) => m.fireRecordCreated(ctx.workspace.id, "lead", newLeadId, {
            email: prospect.email ?? null, company: prospect.company ?? null,
            title: prospect.title ?? null, source: "Prospecting", status: "new",
          }, ctx.user.id))
          .catch(() => { /* workflow firing is best-effort */ });
        // Scored when made, off the request (audit 2026-10-20, F33): the lead
        // sat at the default score until someone pressed Recompute.
        void import("./leadScoring").then((m) => m.scoreNewLeadInBackground(ctx.workspace.id, newLeadId)).catch(() => {});
      }

      // Whether a lead was made, not whether the click worked (R56): an
      // existing lead matched by email is not a new one.
      return { leadId: leadId!, created: createdLead };
    }),

  /**
   * Find contact info for a single prospect.
   *
   * Pipeline (see server/services/scraper):
   *   1. Resolve company domain
   *   2. Scrape company website (cached 30d per domain)
   *   3. Generate up to 3 email patterns + Reoon-verify (early-stop on valid)
   *   4. Pick winning email by status, write back to prospect row
   *
   * Synchronous — call site should expect ~5–10s of latency per call.
   * Returns the full LookupResult so the UI can show what was found.
   */
  /**
   * The comprehensive pass — one event, the whole funnel. Every source that
   * applies (LinkedIn profile data, Apollo domain, QuickEnrich, pattern +
   * Reoon, site scrape), reconciled field-by-field with provenance and
   * confidence, never downgrading stronger data. Queues the compliant
   * LinkedIn profile job when the prospect has a URL but no profile yet.
   */
  enrichFull: workspaceProcedure
    .input(z.object({ prospectId: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      // This workspace's person, before any enrichment is spent (audit
      // 2026-10-20, X1.1).
      const db0 = await getDb();
      if (!db0) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const { requireInWorkspace } = await import("../services/foreignIds");
      await requireInWorkspace(db0, prospects, input.prospectId, ctx.workspace.id, "Prospect");
      const result = await runComprehensiveEnrichment({
        workspaceId: ctx.workspace.id,
        prospectId: input.prospectId,
        userId: ctx.user.id,
        isAdmin: isAdminRole(ctx.member.role),
        trigger: "manual_full",
        queueLinkedInJob: true,
      });
      await recordAudit({
        workspaceId: ctx.workspace.id,
        actorUserId: ctx.user.id,
        action: "update",
        entityType: "prospect",
        entityId: input.prospectId,
        after: { enrichFull: result.phases },
      });
      return result;
    }),

  findContactInfo: workspaceProcedure
    .input(
      z.object({
        prospectId: z.number().int(),
        /** If true, won't overwrite existing prospect.email. Default true. */
        skipIfHasEmail: z.boolean().default(true),
      }),
    )
    .mutation(async ({ ctx, input }): Promise<LookupResult> => {
      // Roadmap P1.2: this legacy single-prospect path now routes through
      // the ONE comprehensive pass (merge rules + provenance ledger)
      // instead of calling the scraper directly — the last unprovenance
      // write path to prospects is closed. The wire contract (LookupResult)
      // is preserved for the existing UI; every live caller sends
      // skipIfHasEmail:true, whose "don't clobber an existing email"
      // intent is now enforced by fieldMerge's never-downgrade rules.
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [p] = await db
        .select()
        .from(prospects)
        .where(
          and(
            eq(prospects.id, input.prospectId),
            eq(prospects.workspaceId, ctx.workspace.id),
          ),
        )
        .limit(1);
      if (!p) throw new TRPCError({ code: "NOT_FOUND" });

      const { runComprehensiveEnrichment } = await import("../services/enrichment/comprehensivePass");
      const pass = await runComprehensiveEnrichment({
        workspaceId: ctx.workspace.id,
        prospectId: p.id,
        userId: ctx.user.id,
        isAdmin: isAdminRole(ctx.member.role),
        trigger: "find_contact_info",
      });

      // Re-read for the fields the pass persisted (phone via scrape step,
      // enrichmentData written by the scraper inside the pass).
      const [after] = await db.select().from(prospects)
        .where(and(eq(prospects.id, p.id), eq(prospects.workspaceId, ctx.workspace.id)))
        .limit(1);

      await recordAudit({
        workspaceId: ctx.workspace.id,
        actorUserId: ctx.user.id,
        action: "update",
        entityType: "prospect",
        entityId: p.id,
        after: {
          enrichment: "comprehensivePass.findContactInfo",
          foundEmail: pass.email,
          phases: pass.phases,
          reoonCreditsQuick: pass.credits.quick,
          reoonCreditsPower: pass.credits.power,
        },
      });

      const skipped = pass.skipped === "suppressed"
        ? "Prospect is suppressed — not enriched"
        : pass.skipped === "not_found" ? "Prospect not found" : null;
      const message = skipped
        ?? (pass.email
          ? `Found ${pass.emailStatus ?? "unverified"} email`
          : `No deliverable email (${pass.phases.pattern ?? pass.phases.quickenrich ?? "no source produced one"})`);

      return {
        ok: pass.ok,
        email: pass.email,
        emailStatus: (pass.emailStatus ?? null) as LookupResult["emailStatus"],
        phone: after?.phone ?? null,
        enrichment: (after?.enrichmentData ?? {}) as LookupResult["enrichment"],
        reoonCredits: pass.credits.quick + pass.credits.power,
        reoonCreditsQuick: pass.credits.quick,
        reoonCreditsPower: pass.credits.power,
        message,
      };
    }),

  /**
   * Find contact info for up to 25 prospects in one shot.
   *
   * Runs lookups serially (NOT Promise.all — we want the per-domain rate
   * limiter inside companySite.ts to work properly, and we don't want to
   * flood Reoon with parallel requests that might hit per-second caps).
   * For larger batches, the right answer is a background-job system — TODO.
   */
  findContactInfoBatch: workspaceProcedure
    .input(
      z.object({
        prospectIds: z.array(z.number().int()).min(1).max(25),
        skipIfHasEmail: z.boolean().default(true),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const rows = await db
        .select()
        .from(prospects)
        .where(
          and(
            eq(prospects.workspaceId, ctx.workspace.id),
            inArray(prospects.id, input.prospectIds),
          ),
        );

      const results: Array<{ prospectId: number; result: LookupResult }> = [];
      let creditsQuick = 0;
      let creditsPower = 0;
      let withEmail = 0;
      let withoutEmail = 0;

      // The comprehensive pass below deliberately skips LinkedIn (25 rows must
      // not drain the 100/day lookup cap mid-request) — but "enrich fully"
      // still owes the caller profile data + photos. Report which rows have a
      // LinkedIn URL and no fresh profile, so the CLIENT can queue ONE async
      // orchestrator job for the union of its chunks (cap-aware, match-gated)
      // instead of each chunk spawning its own.
      const FRESH_MS = 30 * 86_400_000;
      const enrRows = await db
        .select({
          prospectId: prospectLinkedinEnrichments.prospectId,
          status: prospectLinkedinEnrichments.linkedinDataStatus,
          at: prospectLinkedinEnrichments.linkedinLastRetrievedAt,
        })
        .from(prospectLinkedinEnrichments)
        .where(and(
          eq(prospectLinkedinEnrichments.workspaceId, ctx.workspace.id),
          inArray(prospectLinkedinEnrichments.prospectId, input.prospectIds),
        ));
      const freshIds = new Set(
        enrRows
          .filter((e) => e.status === "enriched" && e.at && Date.now() - new Date(e.at).getTime() < FRESH_MS)
          .map((e) => e.prospectId),
      );
      const needsLinkedIn = rows
        .filter((p) => !!p.linkedinUrl?.trim() && !freshIds.has(p.id) && p.verificationStatus !== "rejected")
        .map((p) => p.id);

      for (const p of rows) {
        try {
          // Comprehensive pass — every trigger runs the whole funnel now
          // (LinkedIn data on file, Apollo domain, QuickEnrich, pattern+
          // Reoon, scrape) with field-level provenance. queueLinkedInJob
          // false: one batch must not spawn 25 async jobs.
          const comp = await runComprehensiveEnrichment({
            workspaceId: ctx.workspace.id,
            prospectId: p.id,
            userId: ctx.user.id,
            trigger: "people_batch",
            queueLinkedInJob: false,
          });
          creditsQuick += comp.credits.quick;
          creditsPower += comp.credits.power;
          if (comp.email) withEmail++;
          else withoutEmail++;
          results.push({ prospectId: p.id, result: {
            ok: comp.ok, email: comp.email, emailStatus: comp.emailStatus, phone: null,
            enrichment: { scrapedDomain: null, scrapedAt: null, emailsFound: [], phonesFound: [], socialUrls: [], patternsVerified: [] },
            reoonCredits: comp.credits.quick + comp.credits.power,
            reoonCreditsQuick: comp.credits.quick, reoonCreditsPower: comp.credits.power,
            message: Object.entries(comp.phases).map(([k, v]) => `${k}: ${v}`).join(" · "),
          } as unknown as LookupResult });
        } catch (e) {
          // One prospect's failure shouldn't kill the batch
          withoutEmail++;
          results.push({
            prospectId: p.id,
            result: {
              ok: false,
              email: null,
              emailStatus: null,
              phone: null,
              enrichment: {
                scrapedDomain: null,
                scrapedAt: new Date().toISOString(),
                emailsFound: [],
                phonesFound: [],
                socialUrls: [],
                patternsVerified: [],
                skipReason: "exception",
              },
              reoonCredits: 0,
              reoonCreditsQuick: 0,
              reoonCreditsPower: 0,
              message: (e as Error).message,
            },
          });
        }
      }

      const totalCredits = creditsQuick + creditsPower;
      await recordAudit({
        workspaceId: ctx.workspace.id,
        actorUserId: ctx.user.id,
        action: "update",
        entityType: "prospect_bulk",
        entityId: 0,
        after: {
          enrichment: "scraper.findContactInfoBatch",
          processed: rows.length,
          withEmail,
          withoutEmail,
          reoonCredits: totalCredits,
          reoonCreditsQuick: creditsQuick,
          reoonCreditsPower: creditsPower,
        },
      });

      return {
        processed: rows.length,
        withEmail,
        withoutEmail,
        reoonCredits: totalCredits,
        reoonCreditsQuick: creditsQuick,
        reoonCreditsPower: creditsPower,
        results,
        needsLinkedIn,
      };
    }),

  /** Check remaining Reoon daily/instant credits. Used by the UI header. */
  /* ── Backlog enrichment sweeper ───────────────────────────────────────── */

  /**
   * Everything the sweep card needs BEFORE anyone spends a credit: how many
   * prospects are actually waiting, and whether a key exists to spend at all.
   */
  sweepStatus: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const [s] = await db
      .select({
        mode: workspaceSettings.enrichmentSweepMode,
        dailyCap: workspaceSettings.enrichmentSweepDailyCap,
        lastRunAt: workspaceSettings.enrichmentSweepLastRunAt,
        lastResult: workspaceSettings.enrichmentSweepLastResult,
      })
      .from(workspaceSettings)
      .where(eq(workspaceSettings.workspaceId, ctx.workspace.id))
      .limit(1);
    const [mod, key, qeMod] = await Promise.all([
      import("../services/enrichmentSweeper"),
      getReoonKey(ctx.workspace.id),
      import("../services/quickenrich"),
    ]);
    const { countCandidates, countQuickenrichCandidates, queueDiagnostics } = mod;
    const qeKey = await qeMod.getQuickEnrichKey(ctx.workspace.id);
    return {
      mode: (s?.mode ?? "off") as "off" | "approval" | "auto",
      dailyCap: s?.dailyCap ?? 50,
      lastRunAt: s?.lastRunAt ?? null,
      /** Full SweepResult of the most recent run (+ `at` ISO timestamp), or null before the first post-0147 run. */
      lastResult: (s?.lastResult ?? null) as (Record<string, unknown> & { at?: string }) | null,
      candidates: await countCandidates(ctx.workspace.id),
      /** Retryable = already attempted; surfaced separately so "0 waiting" is unambiguous. */
      attemptedAlready: Math.max(0, (await countCandidates(ctx.workspace.id, true)) - (await countCandidates(ctx.workspace.id))),
      reoonConfigured: key.length > 0,
      /**
       * Rows only the QuickEnrich pass can reach (LinkedIn URL, no domain).
       * Zero when no key is configured, because the pass will not run —
       * reporting reachable rows a missing key makes unreachable would be the
       * sweep-button lie over again.
       */
      quickenrichReady: qeKey ? await countQuickenrichCandidates(ctx.workspace.id) : 0,
      /** Why the count is what it is — see queueDiagnostics. */
      queue: await queueDiagnostics(ctx.workspace.id),
    };
  }),

  /** Dedicated setter — keeps these columns off the settings.save allowlist. */
  /**
   * Admin-gated: this switch spends REOON CREDITS unattended. Every other
   * autonomy control on the Autonomy Control Center is adminWsProcedure — these
   * two were workspaceProcedure with no role check of any kind, so any rep could
   * turn on unattended spend against the workspace's BYOK key.
   */
  setSweepSettings: adminWsProcedure
    .input(z.object({
      mode: z.enum(["off", "approval", "auto"]).optional(),
      dailyCap: z.number().int().min(SWEEP_DAILY_CAP_MIN).max(SWEEP_DAILY_CAP_MAX).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const set: Record<string, unknown> = {};
      if (input.mode !== undefined) set.enrichmentSweepMode = input.mode;
      if (input.dailyCap !== undefined) set.enrichmentSweepDailyCap = input.dailyCap;
      if (Object.keys(set).length === 0) return { ok: true as const };
      await assertOwnSettings(ctx.workspace.id, set);
      await db.update(workspaceSettings).set(set as never)
        .where(eq(workspaceSettings.workspaceId, ctx.workspace.id));
      return { ok: true as const };
    }),

  /**
   * Run a sweep now (the `approval`-mode path, and a manual override in any
   * mode except off). Synchronous and bounded — each prospect is a live scrape
   * plus verification, so the cap is what keeps this a request rather than a job.
   */
  runSweep: workspaceProcedure
    .input(z.object({
      limit: z.number().int().min(1).max(200).default(25),
      retryFailed: z.boolean().default(false),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [s] = await db
        .select({ mode: workspaceSettings.enrichmentSweepMode })
        .from(workspaceSettings)
        .where(eq(workspaceSettings.workspaceId, ctx.workspace.id))
        .limit(1);
      if ((s?.mode ?? "off") === "off") {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "Enrichment sweeping is off for this workspace. Set it to Approve or Autonomous first.",
        });
      }
      const { sweepWorkspace } = await import("../services/enrichmentSweeper");
      return sweepWorkspace(ctx.workspace.id, { limit: input.limit, retryFailed: input.retryFailed });
    }),

  /**
   * Fill missing company names on ARE queue prospects from LinkedIn.
   *
   * Separate from runSweep on purpose: this spends LinkedIn lookups (own hard
   * daily cap, via the user's connected account), not Reoon credits.
   */
  backfillCompanies: workspaceProcedure
    .input(z.object({ limit: z.number().int().min(1).max(100).default(25) }))
    .mutation(async ({ ctx, input }) => {
      const { backfillQueueCompanies } = await import("../services/enrichmentSweeper");
      const isAdmin = isAdminRole(ctx.member.role);
      return backfillQueueCompanies({
        workspaceId: ctx.workspace.id,
        userId: ctx.user.id,
        isAdmin,
        limit: input.limit,
      });
    }),

  /** Backfill schedule + how many rows are still missing a company name. */
  backfillStatus: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const [s] = await db
      .select({
        mode: workspaceSettings.companyBackfillMode,
        dailyCap: workspaceSettings.companyBackfillDailyCap,
        lastRunAt: workspaceSettings.companyBackfillLastRunAt,
      })
      .from(workspaceSettings)
      .where(eq(workspaceSettings.workspaceId, ctx.workspace.id))
      .limit(1);
    const { queueDiagnostics } = await import("../services/enrichmentSweeper");
    const q = await queueDiagnostics(ctx.workspace.id);
    return {
      mode: (s?.mode ?? "off") as "off" | "approval" | "auto",
      dailyCap: s?.dailyCap ?? 50,
      lastRunAt: s?.lastRunAt ?? null,
      // The backfill's real candidate set, not needsDomain — a row can have a
      // company and still lack a domain, so the two counts are not the same.
      needsCompany: q.needsCompanyWithLinkedIn,
    };
  }),

  /** Dedicated setter — keeps these off the settings.save allowlist. */
  /**
   * Admin-gated for the same reason, and a sharper one: this spends the
   * connected LinkedIn account's daily lookup allowance (~100/day). Burning
   * that does not just cost money, it risks the account the whole social and
   * enrichment surface depends on.
   */
  setBackfillSettings: adminWsProcedure
    .input(z.object({
      mode: z.enum(["off", "approval", "auto"]).optional(),
      dailyCap: z.number().int().min(1).max(100).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const set: Record<string, unknown> = {};
      if (input.mode !== undefined) set.companyBackfillMode = input.mode;
      if (input.dailyCap !== undefined) set.companyBackfillDailyCap = input.dailyCap;
      if (Object.keys(set).length === 0) return { ok: true as const };
      await assertOwnSettings(ctx.workspace.id, set);
      await db.update(workspaceSettings).set(set as never)
        .where(eq(workspaceSettings.workspaceId, ctx.workspace.id));
      return { ok: true as const };
    }),

  reoonBalance: workspaceProcedure.query(async ({ ctx }) => {
    try {
      const apiKey = await getReoonKey(ctx.workspace.id);
      if (!apiKey) throw new Error("No Reoon API key configured.");
      return await reoonCheckBalance(apiKey);
    } catch (e) {
      // Don't fail the page render if Reoon is unconfigured / down
      return {
        api_status: "error",
        status: "error",
        remaining_daily_credits: 0,
        remaining_instant_credits: 0,
        error: (e as Error).message,
      };
    }
  }),
});
