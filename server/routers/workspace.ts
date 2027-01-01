import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { protectedProcedure, router } from "../_core/trpc";
import { workspaceAbsenceReason, workspaceProcedure } from "../_core/workspace";
import { ensureUserHasWorkspace, mayBootstrapOwnWorkspace } from "../seed";
import {
  getDb,
  getUserWorkspaces,
  getWorkspaceCounts,
  getWorkspaceMembers,
} from "../db";
import { eq } from "drizzle-orm";
import { stageIndexFor } from "../_core/stageSemantics";
import { workspaces, workspaceSettings, brandVoiceProfiles } from "../../drizzle/schema";
import type { NewWorkspaceAllowance } from "../services/workspaceCreation";

export const workspaceRouter = router({
  /**
   * Returns workspaces the current user is a member of.
   * Bootstraps a demo workspace + seed data for someone with none, only where
   * the sign-up policy allows it (seed.ts mayBootstrapOwnWorkspace, G10).
   */
  list: protectedProcedure.query(async ({ ctx }) => {
    let mine = await getUserWorkspaces(ctx.user.id);
    if (mine.length === 0 && (await mayBootstrapOwnWorkspace(ctx.user))) {
      await ensureUserHasWorkspace(ctx.user.id, ctx.user.name);
      mine = await getUserWorkspaces(ctx.user.id);
    }
    return mine;
  }),

  /**
   * Why someone signed in has no workspace to work in, for the screen that
   * says so instead of a shell that never finishes loading (audit 2026-10-20,
   * G35). "member" when they have one.
   */
  access: protectedProcedure.query(async ({ ctx }) => {
    const mine = await getUserWorkspaces(ctx.user.id);
    if (mine.length > 0) return { state: "member" as const };
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
    return { state: await workspaceAbsenceReason(db, ctx.user.id) };
  }),

  /**
   * Whether the app will make this person a workspace of their own (owner,
   * 2026-11-26: sign up "from within the app itself"), why not when it will
   * not, and where plans are bought. Read by the screen someone with no
   * workspace lands on.
   */
  signUp: protectedProcedure.query(async ({ ctx }) => {
    const { selfServeStateFor } = await import("../services/membership");
    const { membershipSiteUrl, trialOfferLine, SELF_SERVE_BLOCK_MESSAGE } = await import("@shared/membership");
    const state = await selfServeStateFor(ctx.user);
    return {
      open: state.open,
      block: state.block,
      message: state.block ? SELF_SERVE_BLOCK_MESSAGE[state.block] : null,
      offer: trialOfferLine(),
      membershipSiteUrl: membershipSiteUrl(process.env),
    };
  }),

  /**
   * Make the signed-in person their own workspace, on the Trial plan. Only
   * for someone with no workspace, a confirmed address, and only while the
   * platform owner has opened sign-up (SELF_SERVE_SIGNUP). One per account:
   * services/membership.createOwnWorkspace claims before it makes.
   */
  createOwn: protectedProcedure
    .input(z.object({
      name: z.string().trim().min(2).max(120),
      /** The browser's time zone. One the server doesn't know is read as UTC, never refused. */
      timezone: z.string().max(64).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const { createOwnWorkspace, MembershipError } = await import("../services/membership");
      try {
        return await createOwnWorkspace(ctx.user, input.name, input.timezone);
      } catch (e) {
        if (e instanceof MembershipError) {
          throw new TRPCError({
            code: e.status === 403 ? "FORBIDDEN" : e.status === 409 ? "CONFLICT" : e.status === 503 ? "SERVICE_UNAVAILABLE" : "INTERNAL_SERVER_ERROR",
            message: e.message,
          });
        }
        throw e;
      }
    }),

  /** `readOnly` is set while the workspace's membership is over: since when, until which day, and the words the banner shows. */
  current: workspaceProcedure.query(async ({ ctx }) => {
    const { readOnlyWindowOf } = await import("../services/endedMembership");
    const { DEFAULT_MEMBERSHIP_SITE_URL, membershipSiteUrl, readOnlyMessage } = await import("@shared/membership");
    // A failed read hides the banner, never the workspace; the write gate reads for itself.
    const window = await readOnlyWindowOf(ctx.workspace).catch((e: unknown) => {
      console.error("[workspace] could not read the ended membership:", (e as Error).message);
      return null;
    });
    return {
      workspace: ctx.workspace,
      member: ctx.member,
      readOnly: window && { ...window, message: readOnlyMessage(window), renewUrl: membershipSiteUrl(process.env) ?? DEFAULT_MEMBERSHIP_SITE_URL },
    };
  }),

  /**
   * Create a new workspace. **super_admin only.**
   *
   * Until now a `workspaces` row could only come into existence from seed.ts —
   * there was no in-product path at all, which is awkward for anything keyed on
   * a workspace (the Reoon/Apollo keys, autopilot modes, ICP profiles all are).
   *
   * The gate is deliberately "super_admin of a workspace you are already in",
   * not "any authenticated user": this is the agency shape, one workspace per
   * client, spun up by the operator — not self-serve tenant signup.
   *
   * `seedDemoData` defaults FALSE. A client workspace full of invented accounts
   * and [Demo] campaigns is worse than an empty one, and several engines read
   * those rows as real (the enrichment sweeper has to filter them out by name).
   * Help Center content is always seeded — it is enablement, not demo data.
   * Pipelines self-heal via ensureDefaultPipeline, so an empty workspace works.
   *
   * Its monthly prospect data (owner, 2026-12-29): one a member makes shares
   * the amount of the workspace it is made from, so more workspaces are never
   * more data; one the platform owner makes stays unlimited. And none is made
   * from a membership that has ended: its owner can still open the archived
   * workspace, and this would be a way to go on without renewing.
   */
  create: workspaceProcedure
    .input(z.object({
      name: z.string().trim().min(2).max(120),
      seedDemoData: z.boolean().default(false),
    }))
    .mutation(async ({ ctx, input }) => {
      if (ctx.member.role !== "super_admin") {
        throw new TRPCError({ code: "FORBIDDEN", message: "Only super admins can create workspaces." });
      }
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const { isPlatformOwner } = await import("../services/prospectPool");
      let allowance: NewWorkspaceAllowance = { kind: "unlimited" };
      if (!isPlatformOwner(ctx.user)) {
        const { allowanceAccountOf } = await import("../services/allowanceSharing");
        const { accountId } = await allowanceAccountOf(ctx.workspace.id);
        const { membershipEnded } = await import("../services/membership");
        if (await membershipEnded(accountId)) {
          const { MEMBERSHIP_ENDED_CREATE_MESSAGE } = await import("@shared/membership");
          throw new TRPCError({ code: "FORBIDDEN", message: MEMBERSHIP_ENDED_CREATE_MESSAGE });
        }
        allowance = { kind: "shared", sharesWith: accountId };
      }

      // The making of it is shared with the two sign-up doors
      // (services/workspaceCreation.ts): slug, owner, settings row, content.
      const { createWorkspace, WorkspaceCreationError } = await import("../services/workspaceCreation");
      const { getWorkspaceTimezone } = await import("../services/workspaceTimezone");
      try {
        return await createWorkspace(db, {
          name: input.name,
          allowance,
          owner: { userId: ctx.user.id, title: "Owner" },
          seedDemoData: input.seedDemoData,
          // The clock of the workspace it is made from; change it in its settings.
          timezone: await getWorkspaceTimezone(ctx.workspace.id),
          logTag: "workspace.create",
        });
      } catch (e) {
        if (e instanceof WorkspaceCreationError) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: e.message });
        throw e;
      }
    }),

  /**
   * Rename the workspace (admin+). The name is tenant-facing: it brands
   * proposal emails, AI prompts, and the workspace switcher — there was
   * previously no way to change it at all.
   */
  rename: workspaceProcedure
    .input(z.object({ name: z.string().trim().min(2).max(120) }))
    .mutation(async ({ ctx, input }) => {
      if (ctx.member.role !== "admin" && ctx.member.role !== "super_admin") {
        throw new TRPCError({ code: "FORBIDDEN", message: "Requires admin role" });
      }
      const { getDb } = await import("../db");
      const { workspaces } = await import("../../drizzle/schema");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      await db
        .update(workspaces)
        .set({ name: input.name })
        .where(eq(workspaces.id, ctx.workspace.id));
      return { ok: true, name: input.name };
    }),

  /**
   * Aggregated per-workspace branding for the Branding settings section:
   * logo + display name (workspaces), colours + company profile
   * (workspace_settings), and brand voice (brand_voice_profiles) in one read.
   * Colours + company fields are ALSO editable via settings.save; voice via
   * brandVoice.save; the logo via updateBranding below. This is a read-only
   * convenience aggregator so the section renders from a single query.
   */
  getBranding: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const [ws] = await db
      .select({ id: workspaces.id, name: workspaces.name, logoUrl: workspaces.logoUrl })
      .from(workspaces)
      .where(eq(workspaces.id, ctx.workspace.id));
    const [s] = await db
      .select()
      .from(workspaceSettings)
      .where(eq(workspaceSettings.workspaceId, ctx.workspace.id));
    const [voice] = await db
      .select()
      .from(brandVoiceProfiles)
      .where(eq(brandVoiceProfiles.workspaceId, ctx.workspace.id));
    return {
      name: ws?.name ?? "",
      logoUrl: ws?.logoUrl ?? null,
      brandPrimary: s?.brandPrimary ?? "#14B89A",
      brandAccent: s?.brandAccent ?? "#0F766E",
      companyDescription: s?.companyDescription ?? "",
      valueProposition: s?.valueProposition ?? "",
      companyIndustry: s?.companyIndustry ?? "",
      companyWebsite: s?.companyWebsite ?? "",
      companyKeywords: Array.isArray(s?.companyKeywords) ? (s!.companyKeywords as string[]) : [],
      companyTopics: Array.isArray(s?.companyTopics) ? (s!.companyTopics as string[]) : [],
      voice: voice
        ? { tone: voice.tone, vocabulary: voice.vocabulary ?? [], avoidWords: voice.avoidWords ?? [], applyToAI: voice.applyToAI }
        : null,
    };
  }),

  /**
   * Set the workspace logo URL (admin+). The logo lives on workspaces.logoUrl
   * and is rendered in the Shell + workspace switcher. Pass null to clear.
   */
  updateBranding: workspaceProcedure
    .input(z.object({ logoUrl: z.string().url().max(1000).nullable() }))
    .mutation(async ({ ctx, input }) => {
      if (ctx.member.role !== "admin" && ctx.member.role !== "super_admin") {
        throw new TRPCError({ code: "FORBIDDEN", message: "Requires admin role" });
      }
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      await db
        .update(workspaces)
        .set({ logoUrl: input.logoUrl })
        .where(eq(workspaces.id, ctx.workspace.id));
      return { ok: true, logoUrl: input.logoUrl };
    }),

  members: workspaceProcedure.query(async ({ ctx }) => {
    return getWorkspaceMembers(ctx.workspace.id);
  }),

  summary: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return null;
    const stages = await stageIndexFor(db, ctx.workspace.id);
    return getWorkspaceCounts(ctx.workspace.id, { closed: stages.closedKeys(), won: stages.wonKeys() });
  }),

  /**
   * Honest 7-day daily series for the Home hero sparklines: activities logged,
   * meetings with a time, and genuine replies received, per WORKSPACE day
   * (audit 2026-10-20, F44). They were UTC days, so an Eastern evening's
   * replies sat on tomorrow's bar and "Meetings today" read the UTC day.
   * The definitions are the metrics module's (activitiesPerDay,
   * meetingsPerDay, repliesPerDay).
   */
  trend7d: workspaceProcedure.query(async ({ ctx }) => {
    const { getDb } = await import("../db");
    const { dailyCounts } = await import("../services/activityMetrics");
    const { getWorkspaceTimezone } = await import("../services/workspaceTimezone");
    const db = await getDb();
    const empty = Array.from({ length: 7 }, () => 0);
    if (!db) return { activities: empty, meetings: empty, replies: empty };
    const nowMs = Date.now();
    const tz = await getWorkspaceTimezone(ctx.workspace.id, nowMs);
    const [activities, meetings, replies] = await Promise.all([
      dailyCounts(db, ctx.workspace.id, "activities", 7, tz, nowMs),
      dailyCounts(db, ctx.workspace.id, "meetings", 7, tz, nowMs),
      // Genuine replies only — unscoped, this sparkline counted every synced
      // inbound message (the owner's private mail) as a "reply".
      dailyCounts(db, ctx.workspace.id, "replies", 7, tz, nowMs),
    ]);
    return { activities, meetings, replies };
  }),
});
