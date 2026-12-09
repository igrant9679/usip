/**
 * Admin router — workspace Settings + Team management.
 *
 * Provides:
 *   - settings.get / settings.save           (General, Branding, Security, Notifications)
 *   - usage.currentMonth                     (Billing tab counters)
 *   - team.list                              (Members + deactivated + lastActive)
 *   - team.invite                            (create-or-link user to workspace)
 *   - team.changeRole                        (role-rank guarded; prevents self-demotion of sole super_admin)
 *   - team.setQuota / team.setTitle
 *   - team.deactivate                        (requires reassignTo; moves owned leads/opps/tasks to target)
 *   - team.reactivate
 *   - team.bulkChangeRole                    (admin+ only)
 */
import { TRPCError } from "@trpc/server";
import { and, count, desc, eq, gt, gte, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import { z } from "zod";
import bcrypt from "bcryptjs";
import crypto from "crypto";
import {
  auditLog,
  bookingLinks,
  leads,
  loginHistory,
  memberPermissions,
  opportunities,
  reportSchedules,
  savedReports,
  tasks,
  usageCounters,
  users,
  workspaceInviteLinks,
  workspaceMembers,
  workspaces,
  workspaceSettings,
} from "../../drizzle/schema";
import { checkPermission, getDb, resolvePermissionMap } from "../db";
import { assertAccountEditableHere } from "../_core/accountScope";
import { revokeAllSessions } from "../_core/sessionRevocation";
import { settingsForMember } from "../_core/safeProjections";
import { adminWsProcedure, assertOutranks, isAdminRole, leavesNoActiveSuperAdmin, roleRank, workspaceProcedure } from "../_core/workspace";
import { invalidateSecurityPolicyCache } from "../_core/securityPolicy";
import { clientIpOf } from "../_core/clientIp";
import { IP_ALLOWLIST_MAX, invalidAllowlistEntries, ipMatchesAllowlist, isInternalIp, normalizeAllowlist, readStoredAllowlist, storeAllowlist } from "@shared/ipAllowlist";
import { getRevenueSettings, invalidateRevenueSettings } from "../services/workspaceRevenue";
import { isSupportedCurrency } from "@shared/revenueSettings";
import { getRequestClientIp } from "../_core/requestContext";
import { publicProcedure, protectedProcedure, router } from "../_core/trpc";
import { recordAudit } from "../audit";
import { PRIMARY_SOURCE_CHOICES, normalizeSources } from "@shared/areSources";
import { appBaseUrl as publicAppOrigin } from "../appUrl";
import { activeTaskStatuses } from "@shared/taskStatus";
import {
  OWNABLE_TABLES,
  describeOwnedWork,
  totalOwnedWork,
  zeroOwnedWork,
  type OwnableScope,
  type OwnedWork,
} from "@shared/ownedWork";
import { isPermissionKey } from "@shared/permissions";
import { liveMeetingStatuses } from "@shared/meetingStatus";
import { defaultMemberNotifyPrefs, defaultNotifyPolicy, memberWantsEmail, memberWantsInApp, pickKnownNotifyPrefs } from "@shared/notifyPolicy";
import { invalidateArchivedWorkspaceCache } from "../_core/workspaceArchive";
import { formatSendDays } from "@shared/sendWindow";
import { invalidateSendWindowCache } from "../services/sendWindow";
import { dayRangeBounds } from "../services/calendarDeadline";
import { getWorkspaceTimezone } from "../services/workspaceTimezone";
import { escapeHtml } from "@shared/escapeHtml";
import { isValidTimezone } from "@shared/availability";
import { affectedRowsOf } from "../_core/claim";

/**
 * `status IN (…)` over the LIVE-work set, as bound parameters.
 *
 * Offboarding counted and reassigned `status = 'open'` only. 9f2e78f
 * established that live work is four statuses — open, draft, in_progress,
 * snoozed — and that `eq(tasks.status, "open")` is not a synonym for "live".
 * These four call sites said the same thing in RAW SQL, where that guard's
 * scan could not see them, so they kept the old meaning:
 *
 *   · delete's owned-work COUNT — a member whose work is all in_progress or
 *     snoozed reported ZERO owned tasks, so no reassignment was demanded and
 *     the delete went through. team.delete removes the user row when no
 *     memberships remain, so those tasks were left pointing at a DELETED user.
 *   · all three reassignments — even when reassignment did happen, only the
 *     `open` ones moved. in_progress is the task somebody is doing right now;
 *     snoozed is the user having said "later" in the most explicit way the UI
 *     offers.
 *
 * Bound rather than interpolated. The values come from a const tuple, not from
 * input, but a hand-built IN list is how the next one stops being bound.
 */
function liveTaskStatuses() {
  return sql`status IN (${sql.join(activeTaskStatuses().map((s) => sql`${s}`), sql`, `)})`;
}

/**
 * Reassignment of owned work. The LIST lives in `@shared/ownedWork` because the
 * three confirm dialogs describe it to the user and must not drift from what
 * these statements actually move — see the header there.
 *
 * There were three copies of the statements — deactivate, delete and
 * bulkDeactivate each spelled out its own UPDATEs — which is the shape this
 * codebase keeps finding drifted (seven task-status enumerations, five
 * slugifys, four merge-field renderers). Adding accounts, contacts and
 * campaigns would have made it eighteen statements across three sites.
 *
 * `tasks` is the only table with a status condition: reassigning a CLOSED task
 * would rewrite history, and `liveTaskStatuses()` is what "still work" means —
 * open, draft, in_progress and snoozed, not just `open` (9f2e78f).
 *
 * ⚠️ NOT atomic, and deliberately not dressed up as if it were. These are
 * separate statements with no surrounding transaction, matching what the three
 * call sites already did. A failure part-way leaves some rows moved and the
 * member still present, which is a re-runnable state; the alternative — a
 * transaction spanning a multi-table UPDATE over what may be tens of thousands
 * of contact rows — is a lock this admin action does not need to hold.
 *
 * 🔒 The table name is interpolated with `sql.raw`, so it must never come from
 * input. It comes from the frozen OWNABLE_TABLES array and is asserted against
 * /^[a-z_]+$/ below — the same belt-and-braces as dangerZone.tableStatus.
 */
/** How much live work `userId` owns in this workspace, per table. */
async function countOwnedWork(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  workspaceId: number,
  userId: number,
): Promise<OwnedWork> {
  const out = zeroOwnedWork();
  const now = new Date();
  for (const o of OWNABLE_TABLES) {
    const [rows] = (await db.execute(
      sql`SELECT COUNT(*) AS n FROM ${sql.raw(`\`${safeTable(o.table)}\``)}
          WHERE workspaceId = ${workspaceId} AND ${sql.raw(`\`${safeColumn(o.column)}\``)} = ${userId}
          ${scopeCondition(o.scope, now)}`,
    )) as any;
    out[o.key] = Number(rows?.[0]?.n ?? 0);
  }
  return out;
}

/** Move every ownable row from one member to another. Returns rows moved. */
async function reassignOwnedWork(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  workspaceId: number,
  fromUserId: number,
  toUserId: number,
): Promise<OwnedWork> {
  const out = zeroOwnedWork();
  const now = new Date();
  for (const o of OWNABLE_TABLES) {
    const [res] = (await db.execute(
      sql`UPDATE ${sql.raw(`\`${safeTable(o.table)}\``)} SET ${sql.raw(`\`${safeColumn(o.column)}\``)} = ${toUserId}
          ${RESET_ON_REASSIGN[o.key] ?? sql``}
          WHERE workspaceId = ${workspaceId} AND ${sql.raw(`\`${safeColumn(o.column)}\``)} = ${fromUserId}
          ${scopeCondition(o.scope, now)}`,
    )) as any;
    out[o.key] = affectedRowsOf(res);
  }
  return out;
}

/**
 * Defence in depth for the identifiers that cannot be bound parameters.
 *
 * Both come from the frozen OWNABLE_TABLES array and can never be caller
 * input, which is why this is defence in depth rather than the defence — the
 * same belt-and-braces as dangerZone.tableStatus.
 */
function safeTable(t: string): string {
  if (!/^[a-z_]+$/.test(t)) throw new Error(`refusing to interpolate table name: ${t}`);
  return t;
}

function safeColumn(c: string): string {
  if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(c)) throw new Error(`refusing to interpolate column name: ${c}`);
  return c;
}

/**
 * The WHERE fragment for each scope. Lives here rather than in the shared list
 * because it is SQL, and @shared/ownedWork is imported by the client.
 *
 * `future_meetings` binds `now` rather than using MySQL's NOW(): NOW() reads
 * the session timezone, and this repo has already been bitten once by a
 * cron comparing times in a zone nobody chose (d682552).
 */
function scopeCondition(scope: OwnableScope, now: Date) {
  switch (scope) {
    case "all":
      return sql``;
    case "live_tasks":
      return sql`AND ${liveTaskStatuses()}`;
    case "future_meetings":
      // A live meeting with no scheduledAt is a proposal holding candidate
      // times — still ahead of us, so it moves too.
      return sql`AND status IN (${sql.join(liveMeetingStatuses().map((s) => sql`${s}`), sql`, `)})
                 AND (scheduledAt IS NULL OR scheduledAt >= ${now})`;
  }
}

/**
 * Columns reset when a row changes hands, keyed by OWNABLE_TABLES entry key.
 *
 * Keyed by `key`, not `table`: `sequences` appears twice (once per owner
 * column), and a reset keyed on the table name would fire for both passes.
 *
 * Only meetings need this, and the reason is the one recorded in
 * @shared/ownedWork: the provider calendar event and the attendee's invite both
 * still belong to the person leaving, and this UPDATE cannot move either. So
 * the new host's row must not claim to have it on their calendar.
 * `inviteSent = 0` is the honest flag and the actionable one — it is what the
 * Meetings UI reads to offer "send invite", which re-books on the NEW owner's
 * calendar through the ordinary path.
 *
 * Nothing re-sends automatically: the meeting autopilot only creates meetings
 * for prospects that have none, so clearing this cannot trigger a surprise
 * invite. Checked before relying on it.
 */
const RESET_ON_REASSIGN: Record<string, ReturnType<typeof sql> | undefined> = {
  meetings: sql`, calendarEventId = NULL, calendarAccountId = NULL, inviteSent = 0`,
};

const ROLE_ENUM = z.enum(["super_admin", "admin", "manager", "rep"]);
/**
 * Was a local literal, and it DISAGREED with the Settings tab's own copy:
 * this one seeded `salesReadyCrossed` and `mention` with `email: true` while
 * the client defaulted every unset key to `email: false`. A workspace that had
 * never saved showed one thing and stored another — invisible only because
 * nothing consumed the value, which is the condition under which drift
 * accumulates. One definition now, in @shared/notifyPolicy.
 */
const DEFAULT_NOTIFY_POLICY = defaultNotifyPolicy();

export async function getOrSeedSettings(workspaceId: number) {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
  const [row] = await db.select().from(workspaceSettings).where(eq(workspaceSettings.workspaceId, workspaceId));
  if (row) return row;
  await db.insert(workspaceSettings).values({
    workspaceId,
    timezone: "UTC",
    brandPrimary: "#14B89A",
    brandAccent: "#0F766E",
    emailFromName: null,
    emailSignature: null,
    sessionTimeoutMin: 10080,
    ipAllowlist: [],
    enforce2fa: false,
    notifyPolicy: DEFAULT_NOTIFY_POLICY,
  });
  const [fresh] = await db.select().from(workspaceSettings).where(eq(workspaceSettings.workspaceId, workspaceId));
  return fresh!;
}

/**
 * What an admin sees of a sign-in: everything but the session it started
 * (migration 0311, F3). A token id is no credential, but nothing here needs
 * it, and it is the handle "sign out this session" acts on.
 */
const LOGIN_HISTORY_COLUMNS = {
  id: loginHistory.id,
  userId: loginHistory.userId,
  workspaceId: loginHistory.workspaceId,
  ipAddress: loginHistory.ipAddress,
  userAgent: loginHistory.userAgent,
  outcome: loginHistory.outcome,
  createdAt: loginHistory.createdAt,
};

/**
 * Which of a member's sign-ins this workspace's admins may see (audit
 * 2026-10-20): those recorded against THIS workspace. The Team page used to
 * show every sign-in of the account — when, from which address and browser —
 * in every workspace the person belongs to. Rows recorded against no
 * workspace (registration) are shown only when this is the account's only
 * workspace.
 */
async function loginHistoryScope(db: NonNullable<Awaited<ReturnType<typeof getDb>>>, workspaceId: number, userId: number) {
  const { accountLivesOnlyHere } = await import("../_core/accountScope");
  return (await accountLivesOnlyHere(db, workspaceId, userId))
    ? or(eq(loginHistory.workspaceId, workspaceId), isNull(loginHistory.workspaceId))
    : eq(loginHistory.workspaceId, workspaceId);
}

export const settingsRouter = router({
  /**
   * The workspace's fiscal year start, currency and time zone (audit
   * 2026-10-20, F29/R41), for every member: every screen that shows money or
   * a quarter reads these, without the rest of the settings row.
   */
  revenue: workspaceProcedure.query(async ({ ctx }) => getRevenueSettings(ctx.workspace.id)),

  get: workspaceProcedure.query(async ({ ctx }) => {
    const s = await getOrSeedSettings(ctx.workspace.id);
    // Not a spread of the row (audit 2026-10-20): every member used to receive
    // the Slack and Teams webhook URLs, the SendGrid inbound token and the
    // ciphertext of every BYOK key. See _core/safeProjections.ts.
    return {
      ...settingsForMember(s, { isAdmin: isAdminRole(ctx.member.role) }),
      ipAllowlist: readStoredAllowlist(s.ipAllowlist).entries,
      /** False for a list saved before enforcement began: nothing checks it until it is saved again. */
      ipAllowlistEnforced: readStoredAllowlist(s.ipAllowlist).enforced,
      /**
       * The address THIS request arrived from, shown beside the IP allowlist
       * (enforced since 2026-12-09). It is the same derivation the gate uses
       * (clientIpOf), so the address the page shows is the one it is judged by.
       */
      currentClientIp: getRequestClientIp() ?? null,
      notifyPolicy: (s.notifyPolicy as Record<string, any>) ?? DEFAULT_NOTIFY_POLICY,
      companyKeywords: Array.isArray(s.companyKeywords) ? s.companyKeywords : [],
      companyTopics: Array.isArray(s.companyTopics) ? s.companyTopics : [],
    };
  }),

  save: adminWsProcedure
    .input(
      z.object({
        // A real IANA zone (audit 2026-10-20, G68): free text was stored as
        // typed, and every reader then fell back to UTC without a word.
        timezone: z.string().max(64).refine(isValidTimezone, "Choose a time zone such as America/New_York or Europe/London").optional(),
        // The fiscal calendar and the currency amounts show in (migration
        // 0403, audit 2026-10-20, F29/R41). January and USD by default.
        fiscalYearStartMonth: z.number().int().min(1).max(12).optional(),
        currency: z.string().refine(isSupportedCurrency, "Choose one of the listed currencies").optional(),
        brandPrimary: z.string().regex(/^#([0-9A-Fa-f]{3,8})$/).optional(),
        brandAccent: z.string().regex(/^#([0-9A-Fa-f]{3,8})$/).optional(),
        emailFromName: z.string().max(120).nullable().optional(),
        emailSignature: z.string().max(4000).nullable().optional(),
        sessionTimeoutMin: z.number().int().min(15).max(60 * 24 * 7).optional(),
        ipAllowlist: z.array(z.string()).optional(),
        enforce2fa: z.boolean().optional(),
        blockInvalidEmailsFromSequences: z.boolean().optional(),
        /**
         * Monthly LLM token budget (migration 0143). `null` clears it back to
         * unlimited, which is the default — so `.nullable()` is load-bearing:
         * without it there would be no way to turn a cap back off.
         */
        llmMonthlyTokenCap: z.number().int().min(0).nullable().optional(),
        notifyPolicy: z
          .record(
            z.string(),
            z.object({ inApp: z.boolean(), email: z.boolean() }),
          )
          .optional(),
        slackWebhookUrl: z.string().url().nullable().optional(),
        teamsWebhookUrl: z.string().url().nullable().optional(),
        systemSenderAccountId: z.number().int().nullable().optional(),
        autoExtendOnOpen: z.boolean().optional(),
        autoExtendDays: z.number().int().min(1).max(365).optional(),
        emailOpenTracking: z.boolean().optional(),
        emailClickTracking: z.boolean().optional(),
        emailUnsubscribeHeader: z.boolean().optional(),
        emailSequenceOptOutEnabled: z.boolean().optional(),
        emailSequenceOptOutMessage: z.string().max(2000).nullable().optional(),
        // These two were written by the Settings General tab and consumed by
        // nightlyBatch.ts, but were never listed here — so zod stripped them,
        // the patch came out empty, the mutation returned ok:true and showed a
        // success toast, and the AI Nightly Pipeline toggle reverted on every
        // reload. It could not be switched on at all.
        //
        // This allowlist is the single gate on every workspace_settings write:
        // ANY column missing from it is silently dropped, with a success
        // response. Add the key here whenever you add a setting.
        nightlyPipelineEnabled: z.boolean().optional(),
        nightlyScoreThreshold: z.number().int().min(0).max(100).optional(),
        // Per-workspace company/branding profile (Migration 0125). Consumed by
        // buildBrandContext (AI outreach generation) + the Branding settings
        // section. Must be listed here or the save silently drops them.
        companyDescription: z.string().max(4000).nullable().optional(),
        valueProposition: z.string().max(2000).nullable().optional(),
        companyIndustry: z.string().max(120).nullable().optional(),
        companyWebsite: z.string().max(255).nullable().optional(),
        companyKeywords: z.array(z.string().max(80)).max(50).nullable().optional(),
        companyTopics: z.array(z.string().max(80)).max(50).nullable().optional(),
        // The send window (Migration 0191, owner ask 2026-09-25). Validated
        // together below: start before end, at least one day.
        sendWindowStartHour: z.number().int().min(0).max(23).optional(),
        sendWindowEndHour: z.number().int().min(1).max(24).optional(),
        sendWindowDays: z.array(z.number().int().min(0).max(6)).min(1).max(7).optional(),
        // Pause all outbound (Migration 0192): stored as the moment it was
        // paused, so the card can say since when.
        outboundPaused: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      // The person switching enforce2fa on must never be the first one it
      // blocks. This mutation is adminWsProcedure, i.e. behind the very gate
      // they would be turning on, so an unenrolled admin who saved this would
      // lock themselves out of the screen that turns it back off. Free: the
      // MFA column is already on ctx.user (full `users` row from the session).
      if (input.enforce2fa === true && !ctx.user.mfaTotpEnabledAt) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "Connect your own authenticator app first (Settings → Profile → Security). " +
            "Turning this on without it would lock you out.",
        });
      }
      /**
       * The IP allowlist, enforced since 2026-12-09 (workspaceGateRefusal).
       * Checked before it is stored, so it cannot become a lockout or a
       * placebo: an entry the gate cannot read is refused rather than left to
       * match nothing; a list is refused while the app reads THIS request as
       * coming from an internal address (a miscounted proxy hop: every member
       * would be compared against that same address); and an admin may not
       * save a list that leaves out the address they are saving from. A
       * super admin is never blocked, so they may.
       */
      let allowlist: string[] | undefined;
      if (input.ipAllowlist !== undefined) {
        allowlist = normalizeAllowlist(input.ipAllowlist);
        const bad = invalidAllowlistEntries(allowlist);
        if (bad.length > 0) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `${bad.length === 1 ? "This isn't an address or range" : "These aren't addresses or ranges"}: ${bad.slice(0, 5).join(", ")}. Use one per line, like 203.0.113.42 or 203.0.113.0/24.`,
          });
        }
        if (allowlist.length > IP_ALLOWLIST_MAX) {
          throw new TRPCError({ code: "BAD_REQUEST", message: `The list can hold up to ${IP_ALLOWLIST_MAX} entries. Use ranges to cover more.` });
        }
        if (allowlist.length > 0) {
          const mine = clientIpOf(ctx.req);
          if (isInternalIp(mine)) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: `The app reads this request as coming from ${mine}, an internal network address rather than yours, so an allowlist would treat everyone alike. It can't be turned on until that is fixed.`,
            });
          }
          if (ctx.member.role !== "super_admin" && !ipMatchesAllowlist(mine, allowlist)) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: `Your own address (${mine}) isn't on the list, so saving it would lock you out. Add it first.`,
            });
          }
        }
      }
      const current = await getOrSeedSettings(ctx.workspace.id); // ensure row exists
      // The system sender is one of this workspace's mailboxes (audit
      // 2026-10-20, X1.1). sendSystemEmail re-checks at send time; this stops
      // another tenant's mailbox id being stored at all.
      if (input.systemSenderAccountId != null) {
        const { assertRowInWorkspace } = await import("../services/foreignIds");
        await assertRowInWorkspace(db, "sending account", input.systemSenderAccountId, ctx.workspace.id);
      }
      // The send window's two hours are checked TOGETHER, against whichever
      // half is not being changed: saving an end hour of 5 must not leave a
      // start of 6 behind it and a window that never opens.
      if (input.sendWindowStartHour !== undefined || input.sendWindowEndHour !== undefined) {
        const start = input.sendWindowStartHour ?? current.sendWindowStartHour;
        const end = input.sendWindowEndHour ?? current.sendWindowEndHour;
        if (!(start < end)) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "The send window must start before it ends." });
        }
      }
      const patch: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(input)) {
        if (v !== undefined) patch[k] = v;
      }
      // Stored as "1,2,3,4,5" (JS weekdays, 0 = Sunday).
      if (input.sendWindowDays !== undefined) patch.sendWindowDays = formatSendDays(input.sendWindowDays);
      if (allowlist !== undefined) patch.ipAllowlist = storeAllowlist(allowlist);
      if (input.outboundPaused !== undefined) {
        delete patch.outboundPaused;
        patch.outboundPausedAt = input.outboundPaused ? new Date() : null;
      }
      if (Object.keys(patch).length === 0) return { ok: true };
      await db.update(workspaceSettings).set(patch).where(eq(workspaceSettings.workspaceId, ctx.workspace.id));
      // The middleware's policy cache is 60s; without this the Security tab
      // would report a change that does not take effect for another minute.
      invalidateSecurityPolicyCache(ctx.workspace.id);
      // The engines cache the window (and its time zone) for a minute.
      invalidateSendWindowCache(ctx.workspace.id);
      // The forecast and quota read the fiscal start and currency from a cache.
      invalidateRevenueSettings(ctx.workspace.id);
      await recordAudit({
        workspaceId: ctx.workspace.id,
        actorUserId: ctx.user.id,
        action: "update",
        entityType: "workspace_settings",
        entityId: ctx.workspace.id,
        after: patch,
      });
      return { ok: true };
    }),

  getAreSettings: workspaceProcedure.query(async ({ ctx }) => {
    const s = await getOrSeedSettings(ctx.workspace.id);
    return {
      areDefaultAutonomyMode: s.areDefaultAutonomyMode,
      areDefaultDailySendCap: s.areDefaultDailySendCap,
      areDefaultAutoApproveThreshold: s.areDefaultAutoApproveThreshold ?? null,
      areDefaultSignalToOpportunity: s.areDefaultSignalToOpportunity,
      areDefaultChannels: (s.areDefaultChannels as Record<string, boolean>) ?? { email: true, linkedin: false, sms: false, voice: false },
      areDefaultSequenceTemplate: s.areDefaultSequenceTemplate,
      areMaxConcurrentCampaigns: s.areMaxConcurrentCampaigns,
      areNotifyOnMeetingBooked: s.areNotifyOnMeetingBooked,
      areNotifyOnAutoApprove: s.areNotifyOnAutoApprove,
      areNotifyOnIcpUpdate: s.areNotifyOnIcpUpdate,
      areScraperSources: (s as any).areScraperSources ?? null,
      areSourceOrder: (s as any).areSourceOrder ?? null,
      areIcpRegenSchedule: (s as any).areIcpRegenSchedule ?? null,
      areSequenceQualityThreshold: (s as any).areSequenceQualityThreshold ?? null,
    };
  }),

  /**
   * The workspace's primary prospect source (owner, 2026-11-24): the picker on
   * Settings -> Data sources. It writes the ONE checking order
   * (areSourceOrder) with the choice moved to the front, so the engine, Source
   * search and the Search box lookup all try it first and fall back to the
   * rest in the order they already had. It switches nothing on or off, and it
   * does not opt a source that bills its previews into searches that did not
   * tick it.
   */
  setPrimarySource: adminWsProcedure
    .input(z.object({ source: z.enum(PRIMARY_SOURCE_CHOICES) }))
    .mutation(async ({ ctx, input }) => {
      await getOrSeedSettings(ctx.workspace.id);
      const { setPrimarySource } = await import("../services/primarySource");
      return setPrimarySource(ctx.workspace.id, ctx.user.id, input.source);
    }),

  // Workspace-wide ARE config (autonomy mode, daily cap, auto-approve
  // thresholds, notifications) — admin-only to match the rest of the
  // workspace-settings router.
  updateAreSettings: adminWsProcedure
    .input(z.object({
      areDefaultAutonomyMode: z.enum(["full", "batch_approval", "review_release"]).optional(),
      areDefaultDailySendCap: z.number().int().min(1).max(500).optional(),
      areDefaultAutoApproveThreshold: z.number().int().min(0).max(100).nullable().optional(),
      areDefaultSignalToOpportunity: z.boolean().optional(),
      areDefaultChannels: z.record(z.string(), z.boolean()).optional(),
      areDefaultSequenceTemplate: z.string().max(64).optional(),
      areMaxConcurrentCampaigns: z.number().int().min(1).max(50).optional(),
      areNotifyOnMeetingBooked: z.boolean().optional(),
      areNotifyOnAutoApprove: z.boolean().optional(),
      areNotifyOnIcpUpdate: z.boolean().optional(),
      areScraperSources: z.record(z.string(), z.boolean()).optional(),
      areSourceOrder: z.array(z.string()).max(20).optional(),
      // Closed domain since 2026-09-20, when the ICP cron started branching on
      // this value: an open string meant anything 20 chars long ("off",
      // "Manual", "weekly ") stored fine and fell through to the daily arm,
      // which is the same quiet lie the wiring was fixed to remove.
      areIcpRegenSchedule: z.enum(["daily", "weekly", "on_new_deal", "manual"]).optional(),
      areSequenceQualityThreshold: z.number().int().min(0).max(100).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      await getOrSeedSettings(ctx.workspace.id);
      const patch: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(input)) {
        if (v !== undefined) patch[k] = v;
      }
      // The order is normalized at the WRITE — unknown/retired source ids
      // never enter the row (resolveSourceOrder would drop them at the read
      // anyway, but a clean row beats a defended one).
      if (patch.areSourceOrder !== undefined) patch.areSourceOrder = normalizeSources(patch.areSourceOrder);
      if (Object.keys(patch).length === 0) return { ok: true };
      await db.update(workspaceSettings).set(patch).where(eq(workspaceSettings.workspaceId, ctx.workspace.id));
      return { ok: true };
    }),
});

export const usageRouter = router({
  currentMonth: workspaceProcedure.query(async ({ ctx }) => {
    // 2026-09-20: the only enforcement point for access_billing, and the only
    // reader is the Settings → Billing and credits panel. Gateable ONLY because
    // the key stopped being restricted-by-default in the same change
    // (shared/permissions.ts) — enforcing it under the old default would have
    // removed that page from every manager and rep in every workspace.
    //
    // The blast radius is not zero: a member carrying a deny ROW written by the
    // old Team.tsx "Mgr"/"Rep" presets loses this panel here. Production had no
    // such rows when this shipped (checked, all workspaces), so no backfill was
    // written — see shared/permissions.ts for the cleanup if that changes.
    await checkPermission(ctx, "access_billing");
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const month = new Date().toISOString().slice(0, 7); // YYYY-MM
    const [row] = await db
      .select()
      .from(usageCounters)
      .where(and(eq(usageCounters.workspaceId, ctx.workspace.id), eq(usageCounters.month, month)));
    return {
      month,
      llmTokens: Number(row?.llmTokens ?? 0),
      emailsSent: Number(row?.emailsSent ?? 0),
      // Deactivated members hold no seat (audit 2026-10-20, G68).
      seatsUsed: (await db.select({ c: count() }).from(workspaceMembers).where(and(eq(workspaceMembers.workspaceId, ctx.workspace.id), isNull(workspaceMembers.deactivatedAt))))[0]?.c ?? 0,
    };
  }),
});

/* ─── Team ─────────────────────────────────────────────────────────────── */

/** The member a team procedure acts on, in this workspace, or NOT_FOUND. */
async function teamTarget(db: NonNullable<Awaited<ReturnType<typeof getDb>>>, workspaceId: number, memberId: number) {
  const [target] = await db
    .select({ userId: workspaceMembers.userId, role: workspaceMembers.role })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.id, memberId), eq(workspaceMembers.workspaceId, workspaceId)));
  if (!target) throw new TRPCError({ code: "NOT_FOUND", message: "Member not found" });
  return target;
}

/**
 * Accept the invitation a token names, for the signed-in user (the body of
 * team.finaliseAcceptance, shared since 2026-11-08 so the pending-invites
 * inbox goes through the same path: audit U10). Checks the token is live and
 * is this user's own membership row, marks an account waiting on its sign-up
 * link verified (F1: the token was emailed to the address), clears the token,
 * and records the acceptance.
 */
async function acceptInviteByToken(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  user: typeof users.$inferSelect,
  token: string,
): Promise<{ ok: true; workspaceName: string; role: string }> {
  const { workspaces } = await import("../../drizzle/schema");
  const [row] = await db
    .select({
      memberId: workspaceMembers.id,
      workspaceId: workspaceMembers.workspaceId,
      workspaceName: workspaces.name,
      userId: workspaceMembers.userId,
      role: workspaceMembers.role,
      inviteExpiresAt: workspaceMembers.inviteExpiresAt,
      loginMethod: users.loginMethod,
      userEmail: users.email,
    })
    .from(workspaceMembers)
    .innerJoin(users, eq(workspaceMembers.userId, users.id))
    .innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
    .where(eq(workspaceMembers.inviteToken, token));
  if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Invite link is invalid or has already been used." });
  const now = new Date();
  if (row.inviteExpiresAt && row.inviteExpiresAt <= now) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "This invitation link has expired. Please ask an admin to resend your invitation." });
  }
  // Verify the signed-in user IS the invitee — the same row, not merely
  // the same email. Email is not unique on users, so an email match alone
  // let another account accept on the invitee's behalf (and this procedure
  // then rewrote the invitee's openId). With OAuth gone, the invitee only
  // ever signs in as their own row.
  if (user.id !== row.userId || user.email?.toLowerCase() !== row.userEmail?.toLowerCase()) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: `This invite was sent to ${row.userEmail}. Please sign in with that email address.`,
    });
  }
  // The invitation's token was emailed to this address, so holding it
  // proves the address: an account still waiting on its sign-up link is
  // verified now (audit 2026-10-20, F1). user IS row.userId (checked
  // just above) and is the full users row, so no extra read; an account
  // that is not waiting is not written to.
  const { isEmailVerificationPending, markEmailVerified } = await import("../services/accountEmailVerification");
  if (isEmailVerificationPending(user)) await markEmailVerified(db, row.userId);
  // If the member's loginMethod is already a real method (oauth, google, etc.),
  // the OAuth merge already handled the acceptance — just clear the token and return.
  // This covers: (a) the invite-placeholder merge in the OAuth callback, and
  // (b) the resendPasswordSetup flow where loginMethod is already "oauth".
  const pendingMethods = ["invite", "expired_invite"];
  if (!pendingMethods.includes(row.loginMethod ?? "")) {
    // Already accepted — just clear the token if it's still set
    await db.update(workspaceMembers)
      .set({ inviteToken: null, inviteExpiresAt: null })
      .where(eq(workspaceMembers.id, row.memberId));
    return { ok: true, workspaceName: row.workspaceName, role: row.role };
  }
  // Mark accepted: update users.loginMethod, clear invite token
  await db.update(users)
    .set({ loginMethod: "oauth", openId: user.openId })
    .where(eq(users.id, row.userId));
  await db.update(workspaceMembers)
    .set({ inviteToken: null, inviteExpiresAt: null })
    .where(eq(workspaceMembers.id, row.memberId));
  // Record login history
  try {
    await db.insert(loginHistory).values({
      userId: row.userId,
      workspaceId: row.workspaceId,
      outcome: "success",
    });
  } catch (_) { /* non-fatal */ }
  await recordAudit({
    workspaceId: row.workspaceId,
    actorUserId: row.userId,
    action: "update",
    entityType: "workspace_member",
    entityId: row.memberId,
    after: { loginMethod: "oauth", inviteAccepted: true },
  });
  return { ok: true, workspaceName: row.workspaceName, role: row.role };
}

export const teamRouter = router({
  list: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return [];
    return db
      .select({
        memberId: workspaceMembers.id,
        userId: users.id,
        openId: users.openId,
        name: users.name,
        email: users.email,
        avatarUrl: users.avatarUrl,
        loginMethod: users.loginMethod,
        hasPassword: sql<number>`CASE WHEN ${users.passwordHash} IS NOT NULL THEN 1 ELSE 0 END`,
        // Whether the member signs in with an authenticator app — the Team
        // page's 2FA badge and its Reset 2FA button read it (audit
        // 2026-10-20, G15). A flag, never the secret.
        mfaEnabled: sql<number>`CASE WHEN ${users.mfaTotpEnabledAt} IS NOT NULL THEN 1 ELSE 0 END`,
        role: workspaceMembers.role,
        title: workspaceMembers.title,
        quota: workspaceMembers.quota,
        deactivatedAt: workspaceMembers.deactivatedAt,
        lastActiveAt: workspaceMembers.lastActiveAt,
        notifEmail: workspaceMembers.notifEmail,
        // Invitation lifecycle. invitedAt = when the membership row was
        // created (the invite was sent). invitePending is 1 only while the
        // invite token is outstanding (cleared to null on acceptance), so it
        // distinguishes a not-yet-accepted invite from an active member. The
        // raw token is intentionally NOT returned — it's an acceptance secret.
        invitedAt: workspaceMembers.createdAt,
        inviteExpiresAt: workspaceMembers.inviteExpiresAt,
        invitePending: sql<number>`CASE WHEN ${workspaceMembers.inviteToken} IS NOT NULL THEN 1 ELSE 0 END`,
      })
      .from(workspaceMembers)
      .innerJoin(users, eq(workspaceMembers.userId, users.id))
      .where(eq(workspaceMembers.workspaceId, ctx.workspace.id))
      .orderBy(desc(workspaceMembers.createdAt));
  }),

  /**
   * Invite a user to the workspace.
   * If `email` matches an existing user, we link that user; otherwise a
   * placeholder `users` row is created (openId = `invite:<email>`) so the
   * workspace membership is immediately usable for assignment even before
   * the invitee signs in.
   */
  invite: adminWsProcedure
    .input(
      z.object({
        email: z.string().email(),
        name: z.string().min(1).max(120).optional(),
        role: ROLE_ENUM.default("rep"),
        title: z.string().max(120).optional(),
        quota: z.number().nonnegative().optional(),
        origin: z.string().url().optional(),
        /** Whether to email the invitation. Off when the admin only wants a
         *  shareable activation link (e.g. email delivery isn't configured). */
        sendEmail: z.boolean().default(true),
        /** Return the activation link in the response so the admin can copy and
         *  share it manually. The link is the same acceptance secret exposed by
         *  copyInviteLink, so it's only handed back to the admin who created it. */
        returnLink: z.boolean().default(false),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      // Guard: a rep cannot be promoted beyond your own role
      if (roleRank(input.role) > roleRank(ctx.member.role)) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Cannot assign a role higher than your own" });
      }

      // Find or create user
      const [existingUser] = await db.select().from(users).where(eq(users.email, input.email));
      let userId: number;
      if (existingUser) {
        userId = existingUser.id;
      } else {
        const inserted = await db.insert(users).values({
          openId: `invite:${input.email.toLowerCase()}`,
          name: input.name ?? input.email.split("@")[0],
          email: input.email,
          loginMethod: "invite",
        });
        userId = Number((inserted as any)[0]?.insertId ?? 0);
      }

      // Existing membership? Distinguish a *pending* invite (never accepted)
      // from a genuinely active member. A membership's invite token is set at
      // invite time and cleared to null only when the invitee accepts (see
      // finaliseAcceptance). So a non-null inviteToken == "invited but never
      // activated" — re-inviting should re-issue the invite (fresh token +
      // expiry, resend the email), NOT error. Previously ANY membership row
      // threw CONFLICT, which permanently locked out anyone who let their
      // first invite lapse without accepting.
      const [existingMember] = await db
        .select()
        .from(workspaceMembers)
        .where(and(eq(workspaceMembers.workspaceId, ctx.workspace.id), eq(workspaceMembers.userId, userId)));
      let reIssueMemberId: number | null = null;
      if (existingMember) {
        if (existingMember.deactivatedAt) {
          throw new TRPCError({
            code: "CONFLICT",
            message: "This person was previously a member and is deactivated. Reactivate them from the team list instead of re-inviting.",
          });
        }
        if (existingMember.inviteToken) {
          // Pending invite, never accepted — re-issue below.
          reIssueMemberId = existingMember.id;
        } else {
          throw new TRPCError({ code: "CONFLICT", message: "User is already an active member of this workspace" });
        }
      }

      // Generate invite token and expiry
      const inviteToken = crypto.randomBytes(32).toString("hex");
      const [wsSettings] = await db
        .select({ inviteExpiryDays: workspaceSettings.inviteExpiryDays })
        .from(workspaceSettings)
        .where(eq(workspaceSettings.workspaceId, ctx.workspace.id));
      const expiryDays = wsSettings?.inviteExpiryDays ?? 7;
      const inviteExpiresAt = expiryDays && expiryDays > 0
        ? new Date(Date.now() + expiryDays * 86400_000)
        : null;
      if (reIssueMemberId !== null) {
        // Refresh the pending invite in place: new token/expiry, and apply any
        // role/title/quota the admin set on this re-invite.
        await db.update(workspaceMembers)
          .set({
            role: input.role,
            title: input.title ?? null,
            quota: input.quota !== undefined ? String(input.quota) : null,
            inviteToken,
            inviteExpiresAt,
          })
          .where(eq(workspaceMembers.id, reIssueMemberId));
        // If the prior invite had expired, revive it to pending so the UI and
        // accept flow treat the fresh token as a live invitation.
        if (existingUser && (existingUser.loginMethod === "expired_invite")) {
          await db.update(users).set({ loginMethod: "invite" }).where(eq(users.id, userId));
        }
      } else {
        await db.insert(workspaceMembers).values({
          workspaceId: ctx.workspace.id,
          userId,
          role: input.role,
          title: input.title ?? null,
          quota: input.quota !== undefined ? String(input.quota) : null,
          inviteToken,
          inviteExpiresAt,
        });
      }

      await recordAudit({
        workspaceId: ctx.workspace.id,
        actorUserId: ctx.user.id,
        action: reIssueMemberId !== null ? "update" : "create",
        entityType: "workspace_member",
        entityId: userId,
        after: { email: input.email, role: input.role, reInvited: reIssueMemberId !== null },
      });
      // Build the activation link once — used by both the email and the
      // optional returnLink response. Falls back to the configured origin only
      // when the caller didn't pass one (the UI always passes window.origin).
      const appOrigin = input.origin ?? publicAppOrigin();
      const inviteUrl = `${appOrigin}/invite/accept?token=${inviteToken}`;

      // Send invitation email via workspace SMTP (Email Delivery settings),
      // unless the admin opted to only generate a shareable link.
      //
      // `emailSent` is what happened, not what was asked for (audit 2026-10-20,
      // G47): sendSystemEmail reports a failure in its result rather than
      // throwing, and the response used to echo input.sendEmail, so the Team
      // page said "Invitation email sent" when nothing went out.
      let emailSent = false;
      let emailError: string | null = null;
      if (input.sendEmail) {
       try {
        const { sendSystemEmail } = await import("../emailDelivery");
        // Names are escaped (audit 2026-10-20, G68): both are typed by people.
        const recipientName = escapeHtml(input.name ?? input.email.split("@")[0]);
        const sent = await sendSystemEmail(ctx.workspace.id, {
          to: input.email,
          subject: `You've been invited to join ${ctx.workspace.name}`,
          html: `
<div style="font-family:sans-serif;max-width:520px;margin:0 auto;padding:24px">
  <h2 style="margin-bottom:8px">You're invited!</h2>
  <p>Hi ${recipientName},</p>
  <p><strong>${escapeHtml(ctx.workspace.name)}</strong> has invited you to join their workspace on USIP as a <strong>${input.role}</strong>.</p>
  <p style="margin:24px 0">
    <a href="${inviteUrl}" style="background:#2563eb;color:#fff;padding:10px 20px;border-radius:6px;text-decoration:none;font-weight:600">Accept invitation</a>
  </p>
  <p style="color:#6b7280;font-size:13px">Or copy this link: <a href="${inviteUrl}">${inviteUrl}</a></p>
  ${inviteExpiresAt ? `<p style="color:#6b7280;font-size:13px">This invitation expires on ${inviteExpiresAt.toLocaleDateString()}.</p>` : ""}
  <p style="color:#9ca3af;font-size:12px">If you did not expect this invitation, you can safely ignore this email.</p>
</div>`,
        });
        emailSent = sent.ok;
        if (!sent.ok) emailError = sent.reason ?? "The email could not be sent.";
       } catch (e) {
        // Non-fatal: invitation email failure should not block the invite
        emailError = e instanceof Error ? e.message : String(e);
       }
      }
      return {
        ok: true,
        userId,
        reInvited: reIssueMemberId !== null,
        emailSent,
        emailError,
        // Only handed back when explicitly requested, so the response isn't a
        // token leak by default.
        inviteUrl: input.returnLink ? inviteUrl : null,
      };
    }),

  changeRole: adminWsProcedure
    .input(z.object({ memberId: z.number().int(), role: ROLE_ENUM }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const [target] = await db.select().from(workspaceMembers).where(
        and(eq(workspaceMembers.id, input.memberId), eq(workspaceMembers.workspaceId, ctx.workspace.id)),
      );
      if (!target) throw new TRPCError({ code: "NOT_FOUND" });

      // Role-rank guards: cannot set a role higher than yours, and cannot modify a peer at >= your rank
      // (a super_admin can always act)
      if (roleRank(input.role) > roleRank(ctx.member.role)) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Cannot assign a role higher than your own" });
      }
      assertOutranks(ctx, target, "Cannot change role of a peer or higher", { allowSelf: true });

      // Prevent demoting the last ACTIVE super_admin — a deactivated one
      // can't sign in to fix anything (audit 2026-10-20, G13).
      if (input.role !== "super_admin" && await leavesNoActiveSuperAdmin(db, ctx.workspace.id, [target])) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Cannot demote the sole super_admin" });
      }

      await db
        .update(workspaceMembers)
        .set({ role: input.role })
        .where(and(eq(workspaceMembers.id, input.memberId), eq(workspaceMembers.workspaceId, ctx.workspace.id)));
      await recordAudit({
        workspaceId: ctx.workspace.id,
        actorUserId: ctx.user.id,
        action: "update",
        entityType: "workspace_member",
        entityId: target.userId,
        after: { role: input.role },
      });
      return { ok: true };
    }),

  setQuota: adminWsProcedure
    .input(z.object({ memberId: z.number().int(), quota: z.number().nonnegative().nullable() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const target = await teamTarget(db, ctx.workspace.id, input.memberId);
      assertOutranks(ctx, target, "Cannot change the quota of a peer or higher", { allowSelf: true });
      await db
        .update(workspaceMembers)
        .set({ quota: input.quota === null ? null : String(input.quota) })
        .where(and(eq(workspaceMembers.id, input.memberId), eq(workspaceMembers.workspaceId, ctx.workspace.id)));
      await recordAudit({
        workspaceId: ctx.workspace.id,
        actorUserId: ctx.user.id,
        action: "update",
        entityType: "workspace_member",
        entityId: target.userId,
        after: { quota: input.quota },
      });
      return { ok: true };
    }),

  setTitle: adminWsProcedure
    .input(z.object({ memberId: z.number().int(), title: z.string().max(120).nullable() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const target = await teamTarget(db, ctx.workspace.id, input.memberId);
      assertOutranks(ctx, target, "Cannot change the title of a peer or higher", { allowSelf: true });
      await db
        .update(workspaceMembers)
        .set({ title: input.title })
        .where(and(eq(workspaceMembers.id, input.memberId), eq(workspaceMembers.workspaceId, ctx.workspace.id)));
      await recordAudit({
        workspaceId: ctx.workspace.id,
        actorUserId: ctx.user.id,
        action: "update",
        entityType: "workspace_member",
        entityId: target.userId,
        after: { title: input.title },
      });
      return { ok: true };
    }),

  /**
   * Deactivate a member and reassign their owned leads / opportunities / open tasks.
   * Cannot deactivate the sole super_admin. Cannot deactivate yourself.
   */
  deactivate: adminWsProcedure
    .input(z.object({ memberId: z.number().int(), reassignToUserId: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const [target] = await db
        .select()
        .from(workspaceMembers)
        .where(and(eq(workspaceMembers.id, input.memberId), eq(workspaceMembers.workspaceId, ctx.workspace.id)));
      if (!target) throw new TRPCError({ code: "NOT_FOUND" });
      if (target.userId === ctx.user.id) throw new TRPCError({ code: "BAD_REQUEST", message: "Cannot deactivate yourself" });
      assertOutranks(ctx, target, "Cannot deactivate a peer or higher");

      // Sole ACTIVE super_admin guard (audit 2026-10-20, G13).
      if (await leavesNoActiveSuperAdmin(db, ctx.workspace.id, [target])) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Cannot deactivate the sole super_admin" });
      }
      /**
       * Nor the workspace's owner, as team.delete already refuses (audit
       * 2026-10-20, G13): the owner is who the engines report to with nobody
       * present, and transferOwnership is the deliberate way to change that.
       */
      if (ctx.workspace.ownerUserId != null && ctx.workspace.ownerUserId === target.userId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "This member owns the workspace. Transfer ownership to someone else before deactivating them.",
        });
      }

      // Verify reassign target is an active member
      const [rcpt] = await db
        .select()
        .from(workspaceMembers)
        .where(and(eq(workspaceMembers.workspaceId, ctx.workspace.id), eq(workspaceMembers.userId, input.reassignToUserId)));
      if (!rcpt) throw new TRPCError({ code: "BAD_REQUEST", message: "Reassign target is not a workspace member" });
      if (rcpt.deactivatedAt) throw new TRPCError({ code: "BAD_REQUEST", message: "Reassign target is deactivated" });

      // Reassign owned work — one shared definition of what "owned" covers.
      const reassigned = await reassignOwnedWork(db, ctx.workspace.id, target.userId, input.reassignToUserId);

      await db
        .update(workspaceMembers)
        .set({ deactivatedAt: new Date() })
        .where(and(eq(workspaceMembers.id, input.memberId), eq(workspaceMembers.workspaceId, ctx.workspace.id)));

      await recordAudit({
        workspaceId: ctx.workspace.id,
        actorUserId: ctx.user.id,
        action: "update",
        entityType: "workspace_member",
        entityId: target.userId,
        after: { deactivated: true, reassignedTo: input.reassignToUserId, reassigned },
      });
      return { ok: true, reassigned };
    }),

  reactivate: adminWsProcedure
    .input(z.object({ memberId: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      // Reactivating gives back sign-in and the role they held, so it takes
      // the same rank as deactivating did (audit 2026-10-20, G46).
      const target = await teamTarget(db, ctx.workspace.id, input.memberId);
      assertOutranks(ctx, target, "Cannot reactivate a peer or higher");
      await db
        .update(workspaceMembers)
        .set({ deactivatedAt: null })
        .where(and(eq(workspaceMembers.id, input.memberId), eq(workspaceMembers.workspaceId, ctx.workspace.id)));
      await recordAudit({
        workspaceId: ctx.workspace.id,
        actorUserId: ctx.user.id,
        action: "update",
        entityType: "workspace_member",
        entityId: target.userId,
        after: { reactivated: true },
      });
      return { ok: true };
    }),

  /**
   * Hard-delete a member — "as if they were never invited". Unlike deactivate
   * (a reversible soft state), this removes the membership row outright, and
   * deletes the underlying users row when that user has no remaining memberships
   * anywhere (covers invite placeholders and single-workspace accounts), so a
   * future invite to the same email starts completely fresh.
   *
   * Same authority guards as deactivate (no self, no peer/higher unless
   * super_admin, never the sole super_admin). Owned leads / opportunities /
   * open tasks must be reassigned first — if the member owns any and no
   * reassign target is given, the call fails with the counts so the UI can
   * prompt. There are no DB-level foreign keys, so historical references
   * (audit, closed tasks) simply keep the old id; nothing cascades.
   */
  delete: adminWsProcedure
    .input(z.object({ memberId: z.number().int(), reassignToUserId: z.number().int().optional() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const [target] = await db
        .select()
        .from(workspaceMembers)
        .where(and(eq(workspaceMembers.id, input.memberId), eq(workspaceMembers.workspaceId, ctx.workspace.id)));
      if (!target) throw new TRPCError({ code: "NOT_FOUND" });
      if (target.userId === ctx.user.id) throw new TRPCError({ code: "BAD_REQUEST", message: "Cannot delete yourself" });
      assertOutranks(ctx, target, "Cannot delete a peer or higher");
      // Sole ACTIVE super_admin guard (audit 2026-10-20, G13).
      if (await leavesNoActiveSuperAdmin(db, ctx.workspace.id, [target])) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Cannot delete the sole super_admin" });
      }
      /**
       * 🔴 THE SOLE-SUPER_ADMIN GUARD ABOVE PROTECTS THE ROLE, NOT THE OWNER
       * COLUMN. With a second super_admin present, this procedure would happily
       * delete the member named by `workspaces.ownerUserId` — and nothing else
       * in the codebase ever rewrites that column except `transferOwnership`.
       *
       * It is the standing recipient for every notification an autonomous
       * engine raises with no user present: all six areNotify event types and
       * the five owner-addressed writes in the proposal-followup cron. Left
       * dangling, the whole unattended reporting channel addresses a deleted
       * user and the workspace hears nothing from its own automation.
       *
       * Refused rather than auto-transferred: picking the next owner is a
       * decision with consequences (billing, the ARE inbox, who gets paged),
       * and `transferOwnership` already exists to make it deliberately.
       */
      const [ownerRow] = await db
        .select({ ownerUserId: workspaces.ownerUserId })
        .from(workspaces)
        .where(eq(workspaces.id, ctx.workspace.id))
        .limit(1);
      if (ownerRow && ownerRow.ownerUserId === target.userId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "This member owns the workspace. Transfer ownership to someone else before deleting them.",
        });
      }

      // Owned-work guard — the same definition deactivate reassigns by.
      const owned = await countOwnedWork(db, ctx.workspace.id, target.userId);

      let reassigned = zeroOwnedWork();
      if (totalOwnedWork(owned) > 0) {
        if (!input.reassignToUserId) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `This member still owns ${describeOwnedWork(owned)}. Choose a member to reassign their work to before deleting.`,
          });
        }
        if (input.reassignToUserId === target.userId) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Cannot reassign work to the member being deleted" });
        }
        const [rcpt] = await db
          .select()
          .from(workspaceMembers)
          .where(and(eq(workspaceMembers.workspaceId, ctx.workspace.id), eq(workspaceMembers.userId, input.reassignToUserId)));
        if (!rcpt) throw new TRPCError({ code: "BAD_REQUEST", message: "Reassign target is not a workspace member" });
        if (rcpt.deactivatedAt) throw new TRPCError({ code: "BAD_REQUEST", message: "Reassign target is deactivated" });

        reassigned = await reassignOwnedWork(db, ctx.workspace.id, target.userId, input.reassignToUserId);
      }

      // Capture identity for the audit trail before the rows are gone.
      const [tgtUser] = await db.select().from(users).where(eq(users.id, target.userId));

      /**
       * Stop mailing them the workspace's data.
       *
       * `saved_reports.scheduleRecipients` is free text, so nothing connected
       * it to membership: the hourly report cron kept emailing a removed
       * member the pipeline every week, indefinitely. Access was revoked;
       * delivery was not — the 3366f4b shape one layer out.
       *
       * Stripped HERE rather than filtered at send time (which is how the
       * deactivated case is handled) because this procedure deletes the
       * membership row, and the user row too when no memberships remain — so
       * afterwards there is nothing left to recognise the address by.
       *
       * Only this workspace's schedules, and only this one address: other
       * recipients, including external ones with no account, are untouched.
       */
      let strippedFromReports = 0;
      const tgtEmail = (tgtUser?.email ?? "").trim().toLowerCase();
      if (tgtEmail) {
        const scheduled = await db
          .select({ id: savedReports.id, recipients: savedReports.scheduleRecipients })
          .from(savedReports)
          .where(and(eq(savedReports.workspaceId, ctx.workspace.id), isNotNull(savedReports.scheduleRecipients)));
        for (const row of scheduled) {
          const kept = String(row.recipients ?? "")
            .split(/[,;\s]+/)
            .map((e) => e.trim())
            .filter(Boolean)
            .filter((e) => e.toLowerCase() !== tgtEmail);
          if (kept.length === String(row.recipients ?? "").split(/[,;\s]+/).map((e) => e.trim()).filter(Boolean).length) continue;
          // Last recipient gone → the schedule has nobody to send to. Turn it
          // off rather than leave it running and failing every hour.
          await db.update(savedReports)
            .set(kept.length > 0
              ? { scheduleRecipients: kept.join(", ") }
              : { scheduleRecipients: null, scheduleFreq: "none" })
            .where(and(eq(savedReports.id, row.id), eq(savedReports.workspaceId, ctx.workspace.id)));
          strippedFromReports++;
        }
        // Dashboard schedules too (audit 2026-10-20, G26): the same free list,
        // and once the member row is gone the address reads as an outside one.
        const dashSchedules = await db
          .select({ id: reportSchedules.id, recipients: reportSchedules.recipients })
          .from(reportSchedules)
          .where(eq(reportSchedules.workspaceId, ctx.workspace.id));
        for (const row of dashSchedules) {
          const all = Array.isArray(row.recipients) ? (row.recipients as string[]) : [];
          const kept = all.filter((e) => String(e).trim().toLowerCase() !== tgtEmail);
          if (kept.length === all.length) continue;
          await db.update(reportSchedules)
            .set(kept.length > 0 ? { recipients: kept } : { recipients: kept, enabled: false })
            .where(and(eq(reportSchedules.id, row.id), eq(reportSchedules.workspaceId, ctx.workspace.id)));
          strippedFromReports++;
        }
      }

      /**
       * Turn off their public booking page.
       *
       * The reader-side gate (`_core/activeMembers`) already refuses to serve
       * or book a link whose host is not an active member, so this is not what
       * closes the hole — it is what keeps the STORED state honest. After this
       * procedure there is no membership row and often no user row, so a
       * `booking_links` row left `active: true` describes a bookable page for a
       * person the workspace can no longer name. Same reasoning as the saved-
       * report strip above: hard delete leaves nothing behind to recognise them
       * by later.
       */
      let bookingLinksDeactivated = 0;
      try {
        const [res] = (await db
          .update(bookingLinks)
          .set({ active: false })
          .where(and(
            eq(bookingLinks.workspaceId, ctx.workspace.id),
            eq(bookingLinks.userId, target.userId),
            eq(bookingLinks.active, true),
          ))) as any;
        bookingLinksDeactivated = affectedRowsOf(res);
      } catch (e) {
        console.error("[team.delete] booking link deactivate failed:", (e as Error).message);
      }

      /**
       * Drop their permission overrides.
       *
       * Nothing in the repo has ever deleted a `member_permissions` row — the
       * only writes are `setPermissions`, the only reads are `getPermissions`
       * and the resolver in db.ts. So deleting a member and re-inviting the
       * same person silently resurrected every deny an admin had set on them
       * months earlier, on an account the UI presents as brand new. Same
       * reasoning as the saved-report strip above: hard delete must not leave
       * state keyed to a person the workspace can no longer name.
       *
       * Deliberately NOT done on `deactivate` — that is reversible, and a
       * reactivated member should come back with their overrides intact.
       */
      await db.delete(memberPermissions).where(and(
        eq(memberPermissions.workspaceId, ctx.workspace.id),
        eq(memberPermissions.userId, target.userId),
      ));

      // Remove the membership row.
      await db.delete(workspaceMembers).where(eq(workspaceMembers.id, target.id));

      // Delete the user row only when no memberships remain anywhere — so a
      // multi-workspace user keeps their account but a placeholder / single-
      // workspace account is fully removed (fresh re-invite next time).
      let deletedUser = false;
      const [{ remaining }] = await db
        .select({ remaining: count() })
        .from(workspaceMembers)
        .where(eq(workspaceMembers.userId, target.userId));
      if (Number(remaining) === 0 && tgtUser) {
        await db.delete(users).where(eq(users.id, target.userId));
        deletedUser = true;
      }

      await recordAudit({
        workspaceId: ctx.workspace.id,
        actorUserId: ctx.user.id,
        action: "delete",
        entityType: "workspace_member",
        entityId: target.userId,
        before: { email: tgtUser?.email, role: target.role },
        after: { deleted: true, deletedUser, reassignedTo: input.reassignToUserId ?? null, strippedFromReports, bookingLinksDeactivated },
      });
      return { ok: true, deletedUser, reassigned, strippedFromReports, bookingLinksDeactivated };
    }),

  bulkChangeRole: adminWsProcedure
    .input(z.object({ memberIds: z.array(z.number().int()).min(1).max(200), role: ROLE_ENUM }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      if (roleRank(input.role) > roleRank(ctx.member.role)) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Cannot assign a role higher than your own" });
      }
      /**
       * The same rules as changeRole, for every member in the batch (audit
       * 2026-10-20): the bulk path checked only the role being handed out, so
       * an admin could select their fellow admins — or the workspace's only
       * super_admin — and demote them all in one call.
       */
      const ids = Array.from(new Set(input.memberIds));
      const targets = await db
        .select({
          id: workspaceMembers.id, userId: workspaceMembers.userId, role: workspaceMembers.role,
          deactivatedAt: workspaceMembers.deactivatedAt, inviteToken: workspaceMembers.inviteToken,
        })
        .from(workspaceMembers)
        .where(and(eq(workspaceMembers.workspaceId, ctx.workspace.id), inArray(workspaceMembers.id, ids)));
      if (targets.length !== ids.length) throw new TRPCError({ code: "NOT_FOUND", message: "Some of those members were not found" });
      for (const t of targets) assertOutranks(ctx, t, "Cannot change role of a peer or higher", { allowSelf: true });
      if (input.role !== "super_admin" && await leavesNoActiveSuperAdmin(db, ctx.workspace.id, targets)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Cannot demote the sole super_admin" });
      }
      await db
        .update(workspaceMembers)
        .set({ role: input.role })
        .where(and(eq(workspaceMembers.workspaceId, ctx.workspace.id), inArray(workspaceMembers.id, ids)));
      await recordAudit({
        workspaceId: ctx.workspace.id,
        actorUserId: ctx.user.id,
        action: "update",
        entityType: "workspace_member",
        entityId: 0,
        after: { bulkRole: input.role, memberIds: ids },
      });
      return { ok: true, count: ids.length };
    }),

  /**
   * Bulk deactivate multiple members with a single reassign target.
   * Applies the same guards as single deactivate per member.
   */
  bulkDeactivate: adminWsProcedure
    .input(z.object({ memberIds: z.array(z.number().int()).min(1).max(50), reassignToUserId: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      // Verify reassign target is an active member
      const [rcpt] = await db.select().from(workspaceMembers)
        .where(and(eq(workspaceMembers.workspaceId, ctx.workspace.id), eq(workspaceMembers.userId, input.reassignToUserId)));
      if (!rcpt) throw new TRPCError({ code: "BAD_REQUEST", message: "Reassign target is not a workspace member" });
      if (rcpt.deactivatedAt) throw new TRPCError({ code: "BAD_REQUEST", message: "Reassign target is deactivated" });

      const targets = await db.select().from(workspaceMembers)
        .where(and(eq(workspaceMembers.workspaceId, ctx.workspace.id), inArray(workspaceMembers.id, input.memberIds)));

      let deactivated = 0;
      let skipped = 0;
      // Count active super_admins to protect sole super_admin
      const [{ superAdminCount }] = await db.select({ superAdminCount: count() }).from(workspaceMembers)
        .where(and(eq(workspaceMembers.workspaceId, ctx.workspace.id), eq(workspaceMembers.role, "super_admin"), isNull(workspaceMembers.deactivatedAt)));
      const activeSuperAdmins = Number(superAdminCount ?? 0);
      const targetSuperAdminIds = new Set(targets.filter((t) => t.role === "super_admin" && !t.deactivatedAt).map((t) => t.userId));
      const wouldRemoveSoleSuperAdmin = activeSuperAdmins - targetSuperAdminIds.size < 1;
      if (wouldRemoveSoleSuperAdmin) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Cannot deactivate the sole super_admin. Promote another member first." });
      }

      for (const target of targets) {
        // Skip self, already deactivated, peer-rank violations
        if (target.userId === ctx.user.id) { skipped++; continue; }
        if (target.deactivatedAt) { skipped++; continue; }
        if (ctx.member.role !== "super_admin" && roleRank(target.role) >= roleRank(ctx.member.role)) { skipped++; continue; }
        // The workspace owner, as single deactivate refuses (audit 2026-10-20, G13).
        if (ctx.workspace.ownerUserId != null && target.userId === ctx.workspace.ownerUserId) { skipped++; continue; }

        // Reassign owned work — same definition as the single-member paths.
        await reassignOwnedWork(db, ctx.workspace.id, target.userId, input.reassignToUserId);

        await db.update(workspaceMembers).set({ deactivatedAt: new Date() }).where(eq(workspaceMembers.id, target.id));
        deactivated++;
      }

      await recordAudit({
        workspaceId: ctx.workspace.id,
        actorUserId: ctx.user.id,
        action: "update",
        entityType: "workspace_member",
        entityId: 0,
        after: { bulkDeactivated: deactivated, skipped, reassignedTo: input.reassignToUserId },
      });
       return { ok: true, deactivated, skipped };
    }),

  /** Update the calling member's notification email and preferences. */
  updateNotifPrefs: workspaceProcedure
    .input(
      z.object({
        notifEmail: z.string().email().nullable().optional(),
        /**
         * Keyed by the FIVE notification events (@shared/notifyPolicy), which
         * is the vocabulary the rest of the product uses. It used to be
         * `sequence_reply / social_response / workflow_alert / system` — a set
         * the UI never sent and nothing ever read, so every save wrote `{}`.
         *
         * A value is either the legacy both-channel boolean or the
         * per-channel object (2026-08-12). A record rather than a fixed
         * object so the list can grow in one place; `pickKnownNotifyPrefs`
         * is the allowlist that keeps it from becoming the arbitrary-key
         * hole `a278a39` closed on customFields.
         */
        notifPrefs: z.record(z.string(), z.union([
          z.boolean(),
          z.object({ inApp: z.boolean().optional(), email: z.boolean().optional() }).strict(),
        ])).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const patch: Record<string, unknown> = {};
      if (input.notifEmail !== undefined) patch.notifEmail = input.notifEmail;
      if (input.notifPrefs !== undefined) patch.notifPrefs = pickKnownNotifyPrefs(input.notifPrefs);
      if (Object.keys(patch).length === 0) return { ok: true };
      await db
        .update(workspaceMembers)
        .set(patch)
        .where(
          and(
            eq(workspaceMembers.workspaceId, ctx.workspace.id),
            eq(workspaceMembers.userId, ctx.user.id),
          ),
        );
      return { ok: true };
    }),

  /**
   * Set (or reset) a team member's local password.
   * Only admins can set passwords for members below their rank.
   * The password is hashed with bcrypt (cost 12) and stored in users.passwordHash.
   */
  setMemberPassword: adminWsProcedure
    .input(
      z.object({
        memberId: z.number().int(),
        password: z.string().min(8, "Password must be at least 8 characters"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [member] = await db
        .select({ userId: workspaceMembers.userId, role: workspaceMembers.role })
        .from(workspaceMembers)
        .where(and(eq(workspaceMembers.id, input.memberId), eq(workspaceMembers.workspaceId, ctx.workspace.id)));
      if (!member) throw new TRPCError({ code: "NOT_FOUND", message: "Member not found" });
      if (ctx.member.role !== "super_admin" && roleRank(member.role) >= roleRank(ctx.member.role)) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Cannot set password for a member at or above your role" });
      }
      // The password is the ACCOUNT's, shared by every workspace the person is
      // in — see _core/accountScope.ts (audit 2026-10-20, C1).
      await assertAccountEditableHere(db, ctx.workspace.id, member.userId, "password");
      const hash = await bcrypt.hash(input.password, 12);
      await db.update(users).set({ passwordHash: hash }).where(eq(users.id, member.userId));
      // The member's existing sessions end with the old password.
      await revokeAllSessions(db, member.userId);
      await recordAudit({
        workspaceId: ctx.workspace.id,
        actorUserId: ctx.user.id,
        action: "update",
        entityType: "workspace_member",
        entityId: member.userId,
        after: { action: "password_set" },
      });
      return { ok: true };
    }),

  /**
   * Email a member a password-reset link at their OWN address.
   *
   * What an admin does instead of setMemberPassword when the account is not
   * theirs to set (it lives in another workspace too, or the person has not
   * accepted yet): the person chooses the password, from their own inbox.
   * Same rank rule as the rest of the Team page.
   */
  sendPasswordReset: adminWsProcedure
    .input(z.object({ memberId: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [member] = await db
        .select({ userId: workspaceMembers.userId, role: workspaceMembers.role })
        .from(workspaceMembers)
        .where(and(eq(workspaceMembers.id, input.memberId), eq(workspaceMembers.workspaceId, ctx.workspace.id)));
      if (!member) throw new TRPCError({ code: "NOT_FOUND", message: "Member not found" });
      if (ctx.member.role !== "super_admin" && roleRank(member.role) >= roleRank(ctx.member.role)) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Cannot reset the password of a member at or above your role" });
      }
      const { emailPasswordReset } = await import("../passwordAuth");
      const sent = await emailPasswordReset(db, member.userId);
      await recordAudit({
        workspaceId: ctx.workspace.id,
        actorUserId: ctx.user.id,
        action: "update",
        entityType: "workspace_member",
        entityId: member.userId,
        after: { action: "password_reset_link_sent", sent },
      });
      if (!sent) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "The reset email could not be sent — check that a system sender is set in Settings → Messaging." });
      }
      return { ok: true };
    }),

  /**
   * Resend the invitation email to a pending (not-yet-accepted) member.
   * Guard: user must still have loginMethod = "invite".
   */
  resendInvitation: adminWsProcedure
    .input(z.object({ memberId: z.number().int(), origin: z.string().url().optional() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [row] = await db
        .select({
          userId: workspaceMembers.userId,
          role: workspaceMembers.role,
          deactivatedAt: workspaceMembers.deactivatedAt,
          email: users.email,
          name: users.name,
          loginMethod: users.loginMethod,
        })
        .from(workspaceMembers)
        .innerJoin(users, eq(workspaceMembers.userId, users.id))
        .where(and(eq(workspaceMembers.id, input.memberId), eq(workspaceMembers.workspaceId, ctx.workspace.id)));
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Member not found" });
      // A pending invite is either still "invite" or has been flipped to
      // "expired_invite" by the nightly expiry job. BOTH are resendable —
      // an expired invite is precisely the one you need to resend. Only a
      // genuinely accepted member (a real loginMethod) is blocked.
      if (!["invite", "expired_invite"].includes(row.loginMethod ?? "")) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Member has already accepted their invitation and signed in" });
      }
      if (row.deactivatedAt) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Cannot resend invitation to a deactivated member" });
      }
      // Regenerate invite token and reset expiry
      const newToken = crypto.randomBytes(32).toString("hex");
      const [wsSettings2] = await db
        .select({ inviteExpiryDays: workspaceSettings.inviteExpiryDays })
        .from(workspaceSettings)
        .where(eq(workspaceSettings.workspaceId, ctx.workspace.id));
      const expiryDays2 = wsSettings2?.inviteExpiryDays ?? 7;
      const newExpiresAt = expiryDays2 && expiryDays2 > 0
        ? new Date(Date.now() + expiryDays2 * 86400_000)
        : null;
      await db.update(workspaceMembers)
        .set({ inviteToken: newToken, inviteExpiresAt: newExpiresAt })
        .where(and(eq(workspaceMembers.id, input.memberId), eq(workspaceMembers.workspaceId, ctx.workspace.id)));
      // Revive an expired invite back to pending so the UI shows it correctly
      // and the fresh token/expiry actually mean something.
      if (row.loginMethod === "expired_invite") {
        await db.update(users).set({ loginMethod: "invite" }).where(eq(users.id, row.userId));
      }
      // Resend invitation email via workspace SMTP (Email Delivery settings)
      let emailSent = false;
      let emailError: string | null = null;
      try {
        const { sendSystemEmail } = await import("../emailDelivery");
        const appOrigin = input.origin ?? publicAppOrigin();
        const resendUrl = `${appOrigin}/invite/accept?token=${newToken}`;
        const recipientName = escapeHtml(row.name ?? row.email?.split("@")[0]);
        const sent = await sendSystemEmail(ctx.workspace.id, {
          to: row.email!,
          subject: `Reminder: You've been invited to join ${ctx.workspace.name}`,
          html: `
<div style="font-family:sans-serif;max-width:520px;margin:0 auto;padding:24px">
  <h2 style="margin-bottom:8px">Invitation reminder</h2>
  <p>Hi ${recipientName},</p>
  <p>This is a reminder that you have been invited to join <strong>${escapeHtml(ctx.workspace.name)}</strong> on USIP as a <strong>${row.role}</strong>.</p>
  <p style="margin:24px 0">
    <a href="${resendUrl}" style="background:#2563eb;color:#fff;padding:10px 20px;border-radius:6px;text-decoration:none;font-weight:600">Accept invitation</a>
  </p>
  <p style="color:#6b7280;font-size:13px">Or copy this link: <a href="${resendUrl}">${resendUrl}</a></p>
  ${newExpiresAt ? `<p style="color:#6b7280;font-size:13px">This invitation expires on ${newExpiresAt.toLocaleDateString()}.</p>` : ""}
  <p style="color:#9ca3af;font-size:12px">If you did not expect this invitation, you can safely ignore this email.</p>
</div>`,
        });
        emailSent = sent.ok;
        if (!sent.ok) emailError = sent.reason ?? "The email could not be sent.";
      } catch (e) { emailError = e instanceof Error ? e.message : String(e); }
      await recordAudit({
        workspaceId: ctx.workspace.id,
        actorUserId: ctx.user.id,
        action: "update",
        entityType: "workspace_member",
        entityId: row.userId,
        after: { action: "invitation_resent", email: row.email, emailSent },
      });
      // What happened, not what was attempted (G47, as team.invite).
      return { ok: true, emailSent, emailError };
    }),

  /**
   * Clear a stale invite token for a member whose account is already real
   * (has a password or a non-invite loginMethod). Heals rows left "Pending"
   * by acceptance paths that bypassed finaliseAcceptance — e.g. registering
   * directly with the invited email. Guarded: refuses genuinely pending
   * members so an admin can't fake an acceptance.
   */
  markInviteAccepted: adminWsProcedure
    .input(z.object({ memberId: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [row] = await db
        .select({
          userId: workspaceMembers.userId,
          inviteToken: workspaceMembers.inviteToken,
          email: users.email,
          loginMethod: users.loginMethod,
          passwordHash: users.passwordHash,
        })
        .from(workspaceMembers)
        .innerJoin(users, eq(workspaceMembers.userId, users.id))
        .where(and(eq(workspaceMembers.id, input.memberId), eq(workspaceMembers.workspaceId, ctx.workspace.id)));
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Member not found" });
      const genuinelyPending =
        ["invite", "expired_invite"].includes(row.loginMethod ?? "") && !row.passwordHash;
      if (genuinelyPending) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Member has not accepted yet — resend the invitation instead." });
      }
      if (!row.inviteToken) return { ok: true, alreadyClear: true };
      // An account with a password elsewhere is a real person's, and clearing
      // the token here would make them a member of this workspace without
      // their saying so (audit 2026-10-20, C1). The heal is for the one case
      // it was written for: someone whose only membership is this one.
      const memberships = await db
        .select({ id: workspaceMembers.id })
        .from(workspaceMembers)
        .where(eq(workspaceMembers.userId, row.userId));
      if (memberships.length !== 1) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "This person also belongs to another workspace — they accept with their invitation link. Resend the invitation instead." });
      }
      await db.update(workspaceMembers)
        .set({ inviteToken: null, inviteExpiresAt: null })
        .where(and(eq(workspaceMembers.id, input.memberId), eq(workspaceMembers.workspaceId, ctx.workspace.id)));
      await recordAudit({
        workspaceId: ctx.workspace.id,
        actorUserId: ctx.user.id,
        action: "update",
        entityType: "workspace_member",
        entityId: row.userId,
        after: { action: "stale_invite_token_cleared", email: row.email },
      });
      return { ok: true };
    }),

  /**
   * Send a "set your password" email to a member who completed OAuth
   * but skipped the password-creation step (loginMethod = "oauth", passwordHash = null).
   *
   * Generates a fresh invite token so the member can revisit /invite/accept?token=...
   * and set their password without going through the full invite flow again.
   * The token is scoped to password setup only — finaliseAcceptance will be a no-op
   * because loginMethod is already "oauth".
   */
  resendPasswordSetup: adminWsProcedure
    .input(z.object({ memberId: z.number().int(), origin: z.string().url().optional() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [row] = await db
        .select({
          userId: workspaceMembers.userId,
          role: workspaceMembers.role,
          deactivatedAt: workspaceMembers.deactivatedAt,
          email: users.email,
          name: users.name,
          loginMethod: users.loginMethod,
          passwordHash: users.passwordHash,
        })
        .from(workspaceMembers)
        .innerJoin(users, eq(workspaceMembers.userId, users.id))
        .where(and(eq(workspaceMembers.id, input.memberId), eq(workspaceMembers.workspaceId, ctx.workspace.id)));
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Member not found" });
      if (row.deactivatedAt) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Cannot send password setup to a deactivated member" });
      }
      // Allow any real loginMethod ("oauth", "google", "facebook", "microsoft", "apple", "email", etc.)
      // Pending invite methods ("invite", "expired_invite") mean the member hasn't signed in yet.
      const pendingInviteMethods = ["invite", "expired_invite"];
      if (pendingInviteMethods.includes(row.loginMethod ?? "")) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Member has not yet accepted their invitation. Use \"Resend Invite\" instead." });
      }
      if (row.passwordHash) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Member has already set a password" });
      }
      // Issue a fresh invite token so the member can reach /invite/accept?token=...
      // The InviteAccept page shows the password-creation step when the user is already
      // signed in (loginMethod = oauth) and the token is still valid.
      const newToken = crypto.randomBytes(32).toString("hex");
      const [wsSettings3] = await db
        .select({ inviteExpiryDays: workspaceSettings.inviteExpiryDays })
        .from(workspaceSettings)
        .where(eq(workspaceSettings.workspaceId, ctx.workspace.id));
      const expiryDays3 = wsSettings3?.inviteExpiryDays ?? 7;
      const newExpiresAt3 = expiryDays3 && expiryDays3 > 0
        ? new Date(Date.now() + expiryDays3 * 86400_000)
        : null;
      await db.update(workspaceMembers)
        .set({ inviteToken: newToken, inviteExpiresAt: newExpiresAt3 })
        .where(and(eq(workspaceMembers.id, input.memberId), eq(workspaceMembers.workspaceId, ctx.workspace.id)));
      // Send password-setup email
      let emailSent = false;
      let emailError: string | null = null;
      try {
        const { sendSystemEmail } = await import("../emailDelivery");
        const appOrigin = input.origin ?? publicAppOrigin();
        const setupUrl = `${appOrigin}/invite/accept?token=${newToken}`;
        const recipientName = escapeHtml(row.name ?? row.email?.split("@")[0]);
        const sent = await sendSystemEmail(ctx.workspace.id, {
          to: row.email!,
          subject: `Action required: Set your password for ${ctx.workspace.name}`,
          html: `
<div style="font-family:sans-serif;max-width:520px;margin:0 auto;padding:24px">
  <h2 style="margin-bottom:8px">Set your password</h2>
  <p>Hi ${recipientName},</p>
  <p>You joined <strong>${escapeHtml(ctx.workspace.name)}</strong> on USIP but haven't set a local password yet.</p>
  <p>Setting a password lets you sign in directly at <em>usipsales-8xkycm4e.manus.space/login</em> without needing to go through the Manus sign-in portal every time.</p>
  <p style="margin:24px 0">
    <a href="${setupUrl}" style="background:#2563eb;color:#fff;padding:10px 20px;border-radius:6px;text-decoration:none;font-weight:600">Set my password</a>
  </p>
  <p style="color:#6b7280;font-size:13px">Or copy this link: <a href="${setupUrl}">${setupUrl}</a></p>
  ${newExpiresAt3 ? `<p style="color:#6b7280;font-size:13px">This link expires on ${newExpiresAt3.toLocaleDateString()}.</p>` : ""}
  <p style="color:#9ca3af;font-size:12px">If you did not expect this email, you can safely ignore it.</p>
</div>`,
        });
        emailSent = sent.ok;
        if (!sent.ok) emailError = sent.reason ?? "The email could not be sent.";
      } catch (e) { emailError = e instanceof Error ? e.message : String(e); }
      await recordAudit({
        workspaceId: ctx.workspace.id,
        actorUserId: ctx.user.id,
        action: "update",
        entityType: "workspace_member",
        entityId: row.userId,
        after: { action: "password_setup_email_sent", email: row.email, emailSent },
      });
      return { ok: true, emailSent, emailError };
    }),

  /**
   * Return the invite link URL for a pending member.
   * Regenerates the token if it is expired or missing.
   * Guard: member must still have loginMethod = "invite".
   */
  copyInviteLink: adminWsProcedure
    .input(z.object({ memberId: z.number().int(), origin: z.string().url() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [row] = await db
        .select({
          userId: workspaceMembers.userId,
          loginMethod: users.loginMethod,
          deactivatedAt: workspaceMembers.deactivatedAt,
          inviteToken: workspaceMembers.inviteToken,
          inviteExpiresAt: workspaceMembers.inviteExpiresAt,
        })
        .from(workspaceMembers)
        .innerJoin(users, eq(workspaceMembers.userId, users.id))
        .where(and(eq(workspaceMembers.id, input.memberId), eq(workspaceMembers.workspaceId, ctx.workspace.id)));
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Member not found" });
      // Both "invite" and "expired_invite" are pending (un-accepted) — allow
      // copying a link for either. Only a genuinely accepted member is blocked.
      if (!["invite", "expired_invite"].includes(row.loginMethod ?? "")) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Member has already accepted their invitation" });
      }
      if (row.deactivatedAt) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Cannot get invite link for a deactivated member" });
      }
      // Regenerate token if missing or expired
      const now = new Date();
      let token = row.inviteToken;
      if (!token || (row.inviteExpiresAt && row.inviteExpiresAt <= now)) {
        token = crypto.randomBytes(32).toString("hex");
        const [settings] = await db
          .select({ inviteExpiryDays: workspaceSettings.inviteExpiryDays })
          .from(workspaceSettings)
          .where(eq(workspaceSettings.workspaceId, ctx.workspace.id));
        const expiryDays = settings?.inviteExpiryDays ?? 7;
        const expiresAt = expiryDays > 0 ? new Date(now.getTime() + expiryDays * 86400_000) : null;
        await db.update(workspaceMembers)
          .set({ inviteToken: token, inviteExpiresAt: expiresAt })
          .where(and(eq(workspaceMembers.id, input.memberId), eq(workspaceMembers.workspaceId, ctx.workspace.id)));
        // Revive an expired invite to pending so a freshly-issued link works.
        if (row.loginMethod === "expired_invite") {
          await db.update(users).set({ loginMethod: "invite" }).where(eq(users.id, row.userId));
        }
      }
      return { url: `${input.origin}/invite/accept?token=${token}` };
    }),

  /**
   * Generate an email-less, single-use activation link bound to a role. Anyone
   * who opens it registers their own email + password and is added to THIS
   * workspace at `role`. Role cannot exceed the creator's own role. Expiry
   * mirrors the workspace invite-expiry setting (0 = never).
   */
  createInviteLink: adminWsProcedure
    .input(z.object({
      role: ROLE_ENUM.default("rep"),
      title: z.string().max(120).optional(),
      quota: z.number().nonnegative().optional(),
      origin: z.string().url(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      if (roleRank(input.role) > roleRank(ctx.member.role)) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Cannot create a link for a role higher than your own" });
      }
      const token = crypto.randomBytes(32).toString("hex");
      const [settings] = await db
        .select({ inviteExpiryDays: workspaceSettings.inviteExpiryDays })
        .from(workspaceSettings)
        .where(eq(workspaceSettings.workspaceId, ctx.workspace.id));
      const expiryDays = settings?.inviteExpiryDays ?? 7;
      const expiresAt = expiryDays && expiryDays > 0 ? new Date(Date.now() + expiryDays * 86400_000) : null;
      await db.insert(workspaceInviteLinks).values({
        workspaceId: ctx.workspace.id,
        token,
        role: input.role,
        title: input.title ?? null,
        quota: input.quota !== undefined ? String(input.quota) : null,
        createdByUserId: ctx.user.id,
        expiresAt,
      });
      await recordAudit({
        workspaceId: ctx.workspace.id,
        actorUserId: ctx.user.id,
        action: "create",
        entityType: "workspace_member",
        after: { activationLink: true, role: input.role },
      });
      return { url: `${input.origin}/join?token=${token}`, token, role: input.role, expiresAt };
    }),

  /**
   * Public preview for the /join page: validate an activation-link token and
   * return just enough to render the registration screen. Never leaks the token
   * or any PII beyond the workspace name + role being offered.
   */
  inviteLinkPreview: publicProcedure
    .input(z.object({ token: z.string().min(10) }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return { valid: false as const, reason: "unavailable" };
      const [link] = await db
        .select({
          workspaceId: workspaceInviteLinks.workspaceId,
          role: workspaceInviteLinks.role,
          expiresAt: workspaceInviteLinks.expiresAt,
          usedAt: workspaceInviteLinks.usedAt,
        })
        .from(workspaceInviteLinks)
        .where(eq(workspaceInviteLinks.token, input.token));
      if (!link) return { valid: false as const, reason: "not_found" };
      if (link.usedAt) return { valid: false as const, reason: "used" };
      if (link.expiresAt && link.expiresAt <= new Date()) return { valid: false as const, reason: "expired" };
      const [ws] = await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, link.workspaceId));
      return { valid: true as const, workspaceName: ws?.name ?? "the workspace", role: link.role };
    }),

  /**
   * List active (unused, unexpired) activation links for monitoring. The token
   * is folded into a ready-to-share url; the raw token isn't returned alone.
   */
  listInviteLinks: adminWsProcedure
    .input(z.object({ origin: z.string().url() }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const now = new Date();
      const rows = await db
        .select({
          id: workspaceInviteLinks.id,
          token: workspaceInviteLinks.token,
          role: workspaceInviteLinks.role,
          createdAt: workspaceInviteLinks.createdAt,
          expiresAt: workspaceInviteLinks.expiresAt,
          createdByName: users.name,
          createdByEmail: users.email,
        })
        .from(workspaceInviteLinks)
        .leftJoin(users, eq(users.id, workspaceInviteLinks.createdByUserId))
        .where(and(
          eq(workspaceInviteLinks.workspaceId, ctx.workspace.id),
          isNull(workspaceInviteLinks.usedAt),
          or(isNull(workspaceInviteLinks.expiresAt), gt(workspaceInviteLinks.expiresAt, now)),
        ))
        .orderBy(desc(workspaceInviteLinks.createdAt));
      return rows.map((r) => ({
        id: r.id,
        role: r.role,
        createdAt: r.createdAt,
        expiresAt: r.expiresAt,
        createdBy: r.createdByName ?? r.createdByEmail ?? "—",
        url: `${input.origin}/join?token=${r.token}`,
      }));
    }),

  /**
   * Revoke an activation link by consuming it — the single-use machinery treats
   * a set usedAt as spent, so the link immediately stops working and drops out
   * of listInviteLinks. No schema change needed (usedByUserId stays null,
   * distinguishing a revoke from a real registration).
   */
  revokeInviteLink: adminWsProcedure
    .input(z.object({ id: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      await db
        .update(workspaceInviteLinks)
        .set({ usedAt: new Date() })
        .where(and(
          eq(workspaceInviteLinks.id, input.id),
          eq(workspaceInviteLinks.workspaceId, ctx.workspace.id),
          isNull(workspaceInviteLinks.usedAt),
        ));
      await recordAudit({
        workspaceId: ctx.workspace.id,
        actorUserId: ctx.user.id,
        action: "delete",
        entityType: "workspace_member",
        entityId: input.id,
        after: { activationLinkRevoked: true },
      });
      return { ok: true };
    }),

  /**
   * Return recent login history for a specific workspace member.
   * Returns up to 50 most recent entries.
   */
  getLoginHistory: adminWsProcedure
    .input(z.object({ memberId: z.number().int() }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      // Resolve userId from memberId
      const [member] = await db
        .select({ userId: workspaceMembers.userId })
        .from(workspaceMembers)
        .where(and(eq(workspaceMembers.id, input.memberId), eq(workspaceMembers.workspaceId, ctx.workspace.id)));
      if (!member) throw new TRPCError({ code: "NOT_FOUND", message: "Member not found" });
      return db
        .select(LOGIN_HISTORY_COLUMNS)
        .from(loginHistory)
        .where(and(eq(loginHistory.userId, member.userId), await loginHistoryScope(db, ctx.workspace.id, member.userId)))
        .orderBy(desc(loginHistory.createdAt))
        .limit(50);
    }),

  /**
   * Update the invitation expiry days setting for this workspace.
   * 0 = no expiry.
   */
  updateInviteExpiry: adminWsProcedure
    .input(z.object({ days: z.number().int().min(0).max(365) }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      await getOrSeedSettings(ctx.workspace.id);
      // 0 is stored as 0, which every reader treats as "never". It used to be
      // stored as null, which every reader turned into 7 days (audit
      // 2026-10-20, G47).
      await db.update(workspaceSettings)
        .set({ inviteExpiryDays: input.days })
        .where(eq(workspaceSettings.workspaceId, ctx.workspace.id));
      await recordAudit({
        workspaceId: ctx.workspace.id,
        actorUserId: ctx.user.id,
        action: "update",
        entityType: "workspace_settings",
        entityId: ctx.workspace.id,
        after: { inviteExpiryDays: input.days },
      });
      return { ok: true };
    }),

  /**
   * Public: look up an invite token and return workspace/role info for the acceptance page.
   * Does not accept the invite — just validates the token and returns display info.
   */
  acceptInvitePreview: publicProcedure
    .input(z.object({ token: z.string().min(1) }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const { workspaces } = await import("../../drizzle/schema");
      const [row] = await db
        .select({
          memberId: workspaceMembers.id,
          workspaceId: workspaceMembers.workspaceId,
          workspaceName: workspaces.name,
          role: workspaceMembers.role,
          inviteExpiresAt: workspaceMembers.inviteExpiresAt,
          loginMethod: users.loginMethod,
          userName: users.name,
          userEmail: users.email,
        })
        .from(workspaceMembers)
        .innerJoin(users, eq(workspaceMembers.userId, users.id))
        .innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
        .where(eq(workspaceMembers.inviteToken, input.token));
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Invite link is invalid or has already been used." });
      // "invite" / "expired_invite" = pending invite, needs full acceptance flow.
      // Any other loginMethod = member already accepted (via OAuth merge or resendPasswordSetup);
      // the token was re-issued by an admin so the member can set a password — treat as
      // password-setup-only (skip finaliseAcceptance, just set password then go to dashboard).
      const pendingMethods = ["invite", "expired_invite"];
      const passwordSetupOnly = !pendingMethods.includes(row.loginMethod ?? "");
      const now = new Date();
      if (row.inviteExpiresAt && row.inviteExpiresAt <= now) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "This invitation link has expired. Please ask an admin to resend your invitation." });
      }
      return {
        workspaceName: row.workspaceName,
        role: row.role,
        userName: row.userName,
        userEmail: row.userEmail,
        expiresAt: row.inviteExpiresAt,
        // Signal to the client that this is a password-setup-only flow
        passwordSetupOnly,
      };
    }),

  /**
   * Protected: finalise invite acceptance after the user has signed in via OAuth.
   * Matches the calling user's email to the pending invite token, then marks accepted.
   */
  finaliseAcceptance: protectedProcedure
    .input(z.object({ token: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      return acceptInviteByToken(db, ctx.user, input.token);
    }),

  /**
   * Invitations waiting for the signed-in user (audit 2026-10-20, U10): every
   * workspace that invited this account and has not been joined yet. They were
   * listed nowhere, so an existing user invited to a second workspace had
   * only the email to go on. Live ones only (not expired, not deactivated, the
   * workspace not archived). Never the token: accepting goes through
   * acceptMyInvitation, which reads it on the server.
   */
  myInvitations: protectedProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return [];
    const { workspaces } = await import("../../drizzle/schema");
    const now = new Date();
    const rows = await db
      .select({
        memberId: workspaceMembers.id,
        workspaceId: workspaceMembers.workspaceId,
        workspaceName: workspaces.name,
        role: workspaceMembers.role,
        invitedAt: workspaceMembers.createdAt,
        expiresAt: workspaceMembers.inviteExpiresAt,
      })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
      .where(and(
        eq(workspaceMembers.userId, ctx.user.id),
        isNotNull(workspaceMembers.inviteToken),
        isNull(workspaceMembers.deactivatedAt),
        isNull(workspaces.archivedAt),
        or(isNull(workspaceMembers.inviteExpiresAt), gt(workspaceMembers.inviteExpiresAt, now)),
      ))
      .orderBy(desc(workspaceMembers.createdAt));
    return rows;
  }),

  /**
   * Accept one of those invitations from inside the app (U10). The same path
   * as the emailed link (acceptInviteByToken), with the token read here, never
   * sent to the browser. One thing the link proves and this does not: that
   * the person holds the address. So an account still waiting on its sign-up
   * link (F1) is refused and pointed at the invitation email, which proves
   * it; anyone already verified accepts here.
   */
  acceptMyInvitation: protectedProcedure
    .input(z.object({ memberId: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [row] = await db
        .select({ token: workspaceMembers.inviteToken, workspaceId: workspaceMembers.workspaceId })
        .from(workspaceMembers)
        .where(and(
          eq(workspaceMembers.id, input.memberId),
          eq(workspaceMembers.userId, ctx.user.id),
          isNotNull(workspaceMembers.inviteToken),
          isNull(workspaceMembers.deactivatedAt),
        ));
      if (!row?.token) throw new TRPCError({ code: "NOT_FOUND", message: "That invitation is no longer waiting for you." });
      const { isEmailVerificationPending } = await import("../services/accountEmailVerification");
      if (isEmailVerificationPending(ctx.user)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Confirm your email address first: open the invitation email and accept from there, which confirms it too.",
        });
      }
      const res = await acceptInviteByToken(db, ctx.user, row.token);
      // Joined from inside the app: said in the joined workspace's log.
      await recordAudit({
        workspaceId: row.workspaceId,
        actorUserId: ctx.user.id,
        action: "update",
        entityType: "workspace_member",
        entityId: input.memberId,
        after: { inviteAccepted: true, via: "pending_invitations" },
      });
      return { ...res, workspaceId: row.workspaceId };
    }),

  /**
   * Protected: set a password for a pending invite user.
   * Called from the InviteAccept page after OAuth sign-in but before
   * finaliseAcceptance. Token is re-validated; password hashed with bcrypt.
   * Skippable — user can proceed without setting a password.
   */
  setInvitePassword: protectedProcedure
    .input(z.object({
      token: z.string().min(1),
      password: z.string().min(8, "Password must be at least 8 characters"),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const { workspaces } = await import("../../drizzle/schema");
      const [row] = await db
        .select({
          memberId: workspaceMembers.id,
          workspaceId: workspaceMembers.workspaceId,
          userId: workspaceMembers.userId,
          loginMethod: users.loginMethod,
          userEmail: users.email,
          inviteExpiresAt: workspaceMembers.inviteExpiresAt,
        })
        .from(workspaceMembers)
        .innerJoin(users, eq(workspaceMembers.userId, users.id))
        .innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
        .where(eq(workspaceMembers.inviteToken, input.token));
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Invite link is invalid or has already been used." });
      // Any loginMethod is allowed here: "invite", "expired_invite", "oauth", "google", etc.
      // The token was issued by an admin specifically to let this member set a password.
      // No loginMethod guard needed — the token itself is the authorisation.
      const now = new Date();
      if (row.inviteExpiresAt && row.inviteExpiresAt <= now) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "This invitation link has expired." });
      }
      // The same row, not merely the same email: this writes row.userId's
      // password, and two accounts can carry one address (audit 2026-10-20).
      if (ctx.user.id !== row.userId || ctx.user.email?.toLowerCase() !== row.userEmail?.toLowerCase()) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: `This invite was sent to ${row.userEmail}. Please sign in with that email address.`,
        });
      }
      const hash = await bcrypt.hash(input.password, 12);
      await db.update(users)
        .set({ passwordHash: hash })
        .where(eq(users.id, row.userId));
      await recordAudit({
        workspaceId: row.workspaceId,
        actorUserId: row.userId,
        action: "update",
        entityType: "user",
        entityId: row.userId,
        after: { action: "invite_password_set" },
      });
      return { ok: true };
    }),

  /**
   * Return filtered login history for a specific workspace member.
   * Supports optional outcome filter and date range. Returns up to 200 rows.
   */
  getLoginHistoryFiltered: adminWsProcedure
    .input(z.object({
      memberId: z.number().int(),
      outcome: z.enum(["success", "failed", "expired_invite"]).optional(),
      /** YYYY-MM-DD, days in the workspace's zone. The browser used to turn them into instants itself, the first at midnight UTC and the last on its own clock. */
      from: z.string().optional(),
      to: z.string().optional(),
      limit: z.number().int().min(1).max(500).default(200),
    }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [member] = await db
        .select({ userId: workspaceMembers.userId })
        .from(workspaceMembers)
        .where(and(eq(workspaceMembers.id, input.memberId), eq(workspaceMembers.workspaceId, ctx.workspace.id)));
      if (!member) throw new TRPCError({ code: "NOT_FOUND", message: "Member not found" });
      const conditions: ReturnType<typeof eq>[] = [eq(loginHistory.userId, member.userId) as any, (await loginHistoryScope(db, ctx.workspace.id, member.userId)) as any];
      if (input.outcome) conditions.push(eq(loginHistory.outcome, input.outcome) as any);
      if (input.from || input.to) {
        const range = dayRangeBounds(input.from, input.to, await getWorkspaceTimezone(ctx.workspace.id));
        if (range.from) conditions.push(gte(loginHistory.createdAt, range.from) as any);
        if (range.to) conditions.push(lte(loginHistory.createdAt, range.to) as any);
      }
      return db
        .select(LOGIN_HISTORY_COLUMNS)
        .from(loginHistory)
        .where(and(...conditions))
        .orderBy(desc(loginHistory.createdAt))
        .limit(input.limit);
    }),

  /**
   * Clear a member's authenticator enrolment so they can re-enrol.
   *
   * For someone who lost their phone AND their backup codes (G15, 2026-11-07:
   * the codes now exist, but a lost phone often means lost codes too). With
   * workspace `enforce2fa` switched on that member is otherwise locked out of
   * the product entirely, not merely inconvenienced at sign-in. Same rank rule as the
   * rest of the Team page: you can only act on someone below you, or be a
   * super admin, because clearing a peer's second factor is a way past it.
   */
  resetMemberMfa: adminWsProcedure
    .input(z.object({ memberId: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [member] = await db
        .select({ userId: workspaceMembers.userId, role: workspaceMembers.role })
        .from(workspaceMembers)
        .where(and(eq(workspaceMembers.id, input.memberId), eq(workspaceMembers.workspaceId, ctx.workspace.id)));
      if (!member) throw new TRPCError({ code: "NOT_FOUND", message: "Member not found" });
      if (ctx.member.role !== "super_admin" && roleRank(member.role) >= roleRank(ctx.member.role)) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Cannot reset 2FA for a member at or above your role" });
      }
      // The second factor is the ACCOUNT's (audit 2026-10-20, C1): clearing it
      // from a workspace the account merely visits strips it everywhere.
      await assertAccountEditableHere(db, ctx.workspace.id, member.userId, "two-factor sign-in");
      await db
        .update(users)
        .set({ mfaTotpSecret: null, mfaTotpEnabledAt: null })
        .where(eq(users.id, member.userId));
      // The backup codes go with the authenticator (G15): they would otherwise
      // still sign in past a second factor that is being reset.
      const { clearBackupCodes } = await import("../services/mfaBackupCodes");
      await clearBackupCodes(db, member.userId);
      // Sessions minted under the old second factor end with it.
      await revokeAllSessions(db, member.userId);
      await recordAudit({
        workspaceId: ctx.workspace.id,
        actorUserId: ctx.user.id,
        action: "update",
        entityType: "member",
        entityId: input.memberId,
        after: { mfaReset: true },
      });
      return { ok: true };
    }),

  /**
   * Who turning on "Require 2FA" would block (audit 2026-10-20, U21): the
   * active members without an authenticator, so Settings → Security can say
   * "N members have no authenticator" before an admin switches it on. Counts
   * exactly whom the gate stops (workspaceGateRefusal): accepted, not
   * deactivated, and not super_admin, who is never blocked.
   */
  mfaCoverage: adminWsProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const rows = await db
      .select({
        name: users.name,
        email: users.email,
        role: workspaceMembers.role,
        mfaEnabledAt: users.mfaTotpEnabledAt,
      })
      .from(workspaceMembers)
      .innerJoin(users, eq(workspaceMembers.userId, users.id))
      .where(and(
        eq(workspaceMembers.workspaceId, ctx.workspace.id),
        isNull(workspaceMembers.deactivatedAt),
        isNull(workspaceMembers.inviteToken),
      ));
    const gated = rows.filter((r) => r.role !== "super_admin");
    const without = gated.filter((r) => !r.mfaEnabledAt);
    return {
      gated: gated.length,
      withoutAuthenticator: without.length,
      // A short list to name names; the Team page has the rest (its 2FA column).
      names: without.slice(0, 10).map((r) => r.name?.trim() || r.email || "A member"),
    };
  }),

  /** Return the calling member's notification prefs. */
  getNotifPrefs: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const [row] = await db
      .select({ notifEmail: workspaceMembers.notifEmail, notifPrefs: workspaceMembers.notifPrefs })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, ctx.workspace.id),
          eq(workspaceMembers.userId, ctx.user.id),
        ),
      );
    /**
     * Normalised to the five events × two channels before it leaves the
     * server, so the page renders two switches per real event whatever the
     * row happens to contain: a legacy boolean fans out to both channels, an
     * absent key means "follow the workspace" (both on), and a stored blob
     * full of the old `sequence_reply` keys simply produces all defaults.
     */
    const stored = (row?.notifPrefs as Record<string, unknown> | null) ?? {};
    const prefs = defaultMemberNotifyPrefs();
    for (const key of Object.keys(prefs)) {
      prefs[key] = {
        inApp: memberWantsInApp(stored, key),
        email: memberWantsEmail(stored, key),
      };
    }
    return { notifEmail: row?.notifEmail ?? null, notifPrefs: prefs };
  }),

  /**
   * Update editable fields for a team member.
   * Admins can edit members below their rank.
   * Editable fields: name, email (users table), title, role, quota, notifEmail (workspaceMembers table).
   */
  updateMember: adminWsProcedure
    .input(
      z.object({
        memberId: z.number().int(),
        name: z.string().min(1).max(120).optional(),
        email: z.string().email().optional(),
        title: z.string().max(120).nullable().optional(),
        role: z.enum(["super_admin", "admin", "manager", "rep"]).optional(),
        quota: z.number().min(0).nullable().optional(),
        notifEmail: z.string().email().nullable().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      // Resolve the member row
      const [member] = await db
        .select({ userId: workspaceMembers.userId, role: workspaceMembers.role, name: users.name, email: users.email })
        .from(workspaceMembers)
        .innerJoin(users, eq(workspaceMembers.userId, users.id))
        .where(and(eq(workspaceMembers.id, input.memberId), eq(workspaceMembers.workspaceId, ctx.workspace.id)));
      if (!member) throw new TRPCError({ code: "NOT_FOUND", message: "Member not found" });

      // Role-rank guard: cannot edit a member at or above your own rank
      assertOutranks(ctx, member, "Cannot edit a member at or above your role");

      // If promoting to a role above the caller's rank, block it
      if (input.role && ctx.member.role !== "super_admin" && roleRank(input.role) >= roleRank(ctx.member.role)) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Cannot promote a member to a role at or above your own" });
      }

      // Update users table (name, email) — ACCOUNT fields, shared with every
      // other workspace the person is in. Changing the login email of an
      // account reachable from another workspace and then asking for a reset
      // link was a takeover (audit 2026-10-20, C1). Only an actual change
      // counts: the Team dialog sends both fields on every save, and a role
      // edit must not trip the account rule.
      const userPatch: Record<string, unknown> = {};
      if (input.name !== undefined && input.name !== member.name) userPatch.name = input.name;
      const newEmail = input.email?.trim().toLowerCase();
      if (newEmail !== undefined && newEmail !== (member.email ?? "").trim().toLowerCase()) userPatch.email = newEmail;
      if (Object.keys(userPatch).length > 0) {
        await assertAccountEditableHere(db, ctx.workspace.id, member.userId, "name or login email");
        if (userPatch.email) {
          const [taken] = await db.select({ id: users.id }).from(users).where(eq(users.email, newEmail!)).limit(1);
          if (taken && taken.id !== member.userId) {
            throw new TRPCError({ code: "BAD_REQUEST", message: "That email is already in use." });
          }
        }
        await db.update(users).set(userPatch).where(eq(users.id, member.userId));
      }

      // Update workspaceMembers table (title, role, quota, notifEmail)
      const memberPatch: Record<string, unknown> = {};
      if (input.title !== undefined) memberPatch.title = input.title;
      if (input.role !== undefined) memberPatch.role = input.role;
      if (input.quota !== undefined) memberPatch.quota = input.quota !== null ? String(input.quota) : null;
      if (input.notifEmail !== undefined) memberPatch.notifEmail = input.notifEmail;
      if (Object.keys(memberPatch).length > 0) {
        await db.update(workspaceMembers).set(memberPatch)
          .where(and(eq(workspaceMembers.id, input.memberId), eq(workspaceMembers.workspaceId, ctx.workspace.id)));
      }

      await recordAudit({
        workspaceId: ctx.workspace.id,
        actorUserId: ctx.user.id,
        action: "update",
        entityType: "workspace_member",
        entityId: member.userId,
        after: { ...userPatch, ...memberPatch },
      });

      return { ok: true };
    }),

  /**
   * What the CALLER may do, resolved — rows layered over the role defaults.
   *
   * The client needs this to decide what to render: without it the permission
   * work lands as unexplained FORBIDDEN toasts on buttons that look enabled.
   */
  myPermissions: workspaceProcedure.query(async ({ ctx }) => resolvePermissionMap(ctx)),

  /**
   * A member's permission overrides AND their effective state.
   *
   * `rows` is what has been explicitly set; `effective` is what the server
   * would actually answer, resolved against THAT MEMBER's role rather than the
   * admin's. Before 2026-09-20 this returned the raw rows only and Team.tsx
   * rendered a missing key as off — so a brand-new rep, whom the server grants
   * manage_sequences / view_all_leads / manage_integrations, was displayed with
   * all six switches off. An admin reading that page believed a restriction
   * that did not exist, which is the worse half of a permissions bug.
   */
  getPermissions: adminWsProcedure
    .input(z.object({ memberId: z.number().int() }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const [member] = await db
        .select({ userId: workspaceMembers.userId, role: workspaceMembers.role })
        .from(workspaceMembers)
        .where(and(eq(workspaceMembers.id, input.memberId), eq(workspaceMembers.workspaceId, ctx.workspace.id)));
      if (!member) throw new TRPCError({ code: "NOT_FOUND", message: "Member not found" });

      const rows = await db
        .select()
        .from(memberPermissions)
        .where(and(eq(memberPermissions.workspaceId, ctx.workspace.id), eq(memberPermissions.userId, member.userId)));

      // Return as a map: { feature: granted }
      const perms: Record<string, boolean> = {};
      for (const row of rows) perms[row.feature] = row.granted;

      const effective = await resolvePermissionMap({
        workspace: { id: ctx.workspace.id },
        user: { id: member.userId },
        member: { role: member.role as string },
      });
      return { rows: perms, effective };
    }),

  /** Upsert permission overrides for a member */
  setPermissions: adminWsProcedure
    .input(z.object({
      memberId: z.number().int(),
      permissions: z.record(z.string().max(80), z.boolean()),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const [member] = await db
        .select({ userId: workspaceMembers.userId, role: workspaceMembers.role })
        .from(workspaceMembers)
        .where(and(eq(workspaceMembers.id, input.memberId), eq(workspaceMembers.workspaceId, ctx.workspace.id)));
      if (!member) throw new TRPCError({ code: "NOT_FOUND", message: "Member not found" });
      // An admin could grant or deny a fellow admin's (or their own) rights
      // (audit 2026-10-20, G46).
      assertOutranks(ctx, member, "Cannot change the permissions of a member at or above your role");

      /**
       * Reject unknown keys rather than storing them. The schema accepted any
       * string ≤80 chars, so a typo was written to member_permissions, read by
       * nothing, and reported to the admin as saved — the toast said the
       * restriction was applied and it never was.
       */
      const unknown = Object.keys(input.permissions).filter((k) => !isPermissionKey(k));
      if (unknown.length > 0) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Unknown permission key(s): ${unknown.join(", ")}`,
        });
      }

      const entries = Object.entries(input.permissions);
      if (entries.length === 0) return { ok: true };

      // Upsert each feature permission
      for (const [feature, granted] of entries) {
        await db
          .insert(memberPermissions)
          .values({ workspaceId: ctx.workspace.id, userId: member.userId, feature, granted, grantedBy: ctx.user.id })
          .onDuplicateKeyUpdate({ set: { granted, grantedBy: ctx.user.id } });
      }

      await recordAudit({
        workspaceId: ctx.workspace.id,
        actorUserId: ctx.user.id,
        action: "update",
        entityType: "workspace_member",
        entityId: member.userId,
        after: { permissions: input.permissions },
      });

      return { ok: true };
    }),

  /** Return recent audit log entries for a specific member */
  getMemberActivityLog: adminWsProcedure
    .input(z.object({
      memberId: z.number().int(),
      limit: z.number().int().min(1).max(100).default(50),
    }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const [member] = await db
        .select({ userId: workspaceMembers.userId })
        .from(workspaceMembers)
        .where(and(eq(workspaceMembers.id, input.memberId), eq(workspaceMembers.workspaceId, ctx.workspace.id)));
      if (!member) throw new TRPCError({ code: "NOT_FOUND", message: "Member not found" });

      const rows = await db
        .select()
        .from(auditLog)
        .where(
          and(
            eq(auditLog.workspaceId, ctx.workspace.id),
            or(
              and(eq(auditLog.entityType, "workspace_member"), eq(auditLog.entityId, member.userId)),
              and(eq(auditLog.entityType, "user"), eq(auditLog.entityId, member.userId)),
              and(eq(auditLog.action, "login"), eq(auditLog.actorUserId, member.userId)),
            ),
          ),
        )
        .orderBy(desc(auditLog.createdAt))
        .limit(input.limit);

      return rows;
    }),
});
/* ─── Danger Zone ───────────────────────────────────────────────────────── */

export const dangerZoneRouter = router({
  /**
   * Report whether specific physical tables still exist in the live database,
   * with an exact row count for any that do.
   *
   * Why this exists: rawMigrations.ts SWALLOWS a failed migration — it logs
   * "[RawMigrations] FAILED <name>" and continues to the next one, so the app
   * boots perfectly whether or not a migration actually applied. That makes
   * schema/prod drift invisible from outside (a recurring problem in this
   * repo). This proc is the read path that makes a DDL migration verifiable,
   * and lets you see what a table holds BEFORE dropping it.
   *
   * Safety: admin-only, read-only, and every table name is validated against
   * /^[a-z0-9_]+$/ before it can reach the COUNT(*) — no injection surface.
   *
   * The row counts are of the WHOLE table, every workspace's rows, so they go
   * to the platform owner only (`users.role = "admin"`); a workspace admin
   * still learns whether the table exists, which is what verifying a migration
   * needs (audit 2026-10-20, G68: any workspace's admin read platform-wide
   * counts).
   */
  tableStatus: adminWsProcedure
    .input(z.object({ tables: z.array(z.string().regex(/^[a-z0-9_]+$/)).min(1).max(25) }))
    .query(async ({ ctx, input }) => {
      const platformOwner = ctx.user.role === "admin";
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const out: Array<{ table: string; exists: boolean; rows: number | null }> = [];
      for (const t of input.tables) {
        // Defence in depth — the zod regex already guarantees this shape.
        if (!/^[a-z0-9_]+$/.test(t)) continue;
        const [existsRows] = (await db.execute(
          sql`SELECT COUNT(*) AS n FROM information_schema.TABLES
              WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ${t}`,
        )) as unknown as [Array<{ n: number }>];
        const exists = Number(existsRows?.[0]?.n ?? 0) > 0;
        let rows: number | null = null;
        if (exists && platformOwner) {
          const [cnt] = (await db.execute(
            sql.raw(`SELECT COUNT(*) AS n FROM \`${t}\``),
          )) as unknown as [Array<{ n: number }>];
          rows = Number(cnt?.[0]?.n ?? 0);
        }
        out.push({ table: t, exists, rows });
      }
      return out;
    }),

  /**
   * Archive the workspace — ENFORCED since 2026-08-12 (owner-approved).
   * Stamps `workspaces.archivedAt`; from the next request every member below
   * super_admin is refused by the workspaceProcedure middleware, and every
   * autonomous engine skips the workspace (_core/workspaceArchive). Shipped
   * in the same change as unarchiveWorkspace, per the standing rule that
   * enforcement without a way back is a one-way lockout. Super-admin only.
   */
  archiveWorkspace: adminWsProcedure.mutation(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    // Only super_admin can archive
    if (ctx.member.role !== "super_admin") {
      throw new TRPCError({ code: "FORBIDDEN", message: "Only super admins can archive a workspace" });
    }
    const { workspaces } = await import("../../drizzle/schema");
    await db.update(workspaces).set({ archivedAt: new Date() }).where(eq(workspaces.id, ctx.workspace.id));
    invalidateArchivedWorkspaceCache();
    await recordAudit({
      workspaceId: ctx.workspace.id,
      actorUserId: ctx.user.id,
      action: "update",
      entityType: "workspace",
      entityId: ctx.workspace.id,
      after: { archived: true },
    });
    return { ok: true };
  }),

  /**
   * The way back — restores member access and lets the engines resume on
   * their next tick. Super-admin only, same bar as archiving: this re-opens
   * outbound sending and credit spend for the whole workspace.
   */
  unarchiveWorkspace: adminWsProcedure.mutation(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    if (ctx.member.role !== "super_admin") {
      throw new TRPCError({ code: "FORBIDDEN", message: "Only super admins can restore a workspace" });
    }
    // A workspace archived because its membership ended is restored by the
    // membership becoming active again (services/membership.updateMembership),
    // not from here. The platform owner still can: it is their deployment.
    if (ctx.user.role !== "admin") {
      const { membershipEnded } = await import("../services/membership");
      if (await membershipEnded(ctx.workspace.id)) {
        const { MEMBERSHIP_ENDED_RESTORE_MESSAGE } = await import("@shared/membership");
        throw new TRPCError({ code: "FORBIDDEN", message: MEMBERSHIP_ENDED_RESTORE_MESSAGE });
      }
    }
    const { workspaces } = await import("../../drizzle/schema");
    await db.update(workspaces).set({ archivedAt: null }).where(eq(workspaces.id, ctx.workspace.id));
    invalidateArchivedWorkspaceCache();
    await recordAudit({
      workspaceId: ctx.workspace.id,
      actorUserId: ctx.user.id,
      action: "update",
      entityType: "workspace",
      entityId: ctx.workspace.id,
      after: { archived: false },
    });
    return { ok: true };
  }),

  /**
   * Transfer workspace ownership to another active super_admin member.
   * The current owner's role is not changed; the new owner's ownerUserId is set.
   */
  transferOwnership: adminWsProcedure
    .input(z.object({ newOwnerUserId: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      if (ctx.member.role !== "super_admin") {
        throw new TRPCError({ code: "FORBIDDEN", message: "Only super admins can transfer ownership" });
      }
      if (input.newOwnerUserId === ctx.user.id) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "You are already the owner" });
      }
      // Verify new owner is an active member
      const [newOwnerMember] = await db.select().from(workspaceMembers)
        .where(and(eq(workspaceMembers.workspaceId, ctx.workspace.id), eq(workspaceMembers.userId, input.newOwnerUserId)));
      if (!newOwnerMember) throw new TRPCError({ code: "NOT_FOUND", message: "New owner is not a workspace member" });
      if (newOwnerMember.deactivatedAt) throw new TRPCError({ code: "BAD_REQUEST", message: "New owner is deactivated" });

      const { workspaces } = await import("../../drizzle/schema");
      await db.update(workspaces).set({ ownerUserId: input.newOwnerUserId }).where(eq(workspaces.id, ctx.workspace.id));
      // Ensure new owner has super_admin role
      await db.update(workspaceMembers).set({ role: "super_admin" }).where(eq(workspaceMembers.id, newOwnerMember.id));

      await recordAudit({
        workspaceId: ctx.workspace.id,
        actorUserId: ctx.user.id,
        action: "update",
        entityType: "workspace",
        entityId: ctx.workspace.id,
        after: { ownerTransferredTo: input.newOwnerUserId },
      });
      return { ok: true };
    }),

  /**
   * What the sample-data remover WOULD delete — powers the Danger-zone card
   * so the destructive button states its blast radius before it's pressed.
   */
  /**
   * Seed the demo EXTRAS (owner ask 2026-09-07): everything the base sample
   * data and the ARE demo campaign leave empty. Super-admin only, idempotent
   * (audit-row guard), never sends. Runs the ARE demo seeder first so the
   * campaign exists for the sent steps to hang off.
   */
  seedDemoExtras: adminWsProcedure
    .input(z.object({ ownerName: z.string().max(120).optional(), ownerEmail: z.string().email().optional(), ownerUserId: z.number().int().positive().optional() }).optional())
    .mutation(async ({ ctx, input }) => {
      if (ctx.member.role !== "super_admin") throw new TRPCError({ code: "FORBIDDEN", message: "Only super admins can seed demo data" });
      // The demo persona (booking link, inbox, meetings) can be a DIFFERENT
      // member than the super admin running this — but must be a member here.
      let ownerUserId = ctx.user.id;
      if (input?.ownerUserId && input.ownerUserId !== ctx.user.id) {
        const db = await getDb();
        const [m] = db ? await db.select({ id: workspaceMembers.id }).from(workspaceMembers).where(and(eq(workspaceMembers.workspaceId, ctx.workspace.id), eq(workspaceMembers.userId, input.ownerUserId))).limit(1) : [];
        if (!m) throw new TRPCError({ code: "BAD_REQUEST", message: "ownerUserId is not a member of this workspace" });
        ownerUserId = input.ownerUserId;
      }
      const { seedAreDemoForAllWorkspaces } = await import("../seedAreDemo");
      await seedAreDemoForAllWorkspaces();
      const { seedDemoExtras } = await import("../demoSeedExtras");
      const r = await seedDemoExtras(ctx.workspace.id, ownerUserId, { ownerName: input?.ownerName, ownerEmail: input?.ownerEmail });
      return r;
    }),

  sampleDataStatus: adminWsProcedure.query(async ({ ctx }) => {
    const { sampleDataStatus } = await import("../services/sampleData");
    return sampleDataStatus(ctx.workspace.id);
  }),

  /**
   * Delete every row the demo seeders created (CRM demo + "[demo]" ARE
   * campaign), recognized by the seed's own fingerprint. Super-admin only.
   * The audit row written here is ALSO the re-seed guard: seed.ts checks for
   * it, otherwise emptying the demo accounts would mark the workspace
   * "unseeded" and the next login would bring everything back.
   */
  removeSampleData: adminWsProcedure.mutation(async ({ ctx }) => {
    if (ctx.member.role !== "super_admin") {
      throw new TRPCError({ code: "FORBIDDEN", message: "Only super admins can remove sample data" });
    }
    const { removeSampleData } = await import("../services/sampleData");
    const counts = await removeSampleData(ctx.workspace.id);
    await recordAudit({
      workspaceId: ctx.workspace.id,
      actorUserId: ctx.user.id,
      action: "delete",
      entityType: "sample_data",
      entityId: ctx.workspace.id,
      after: counts,
    });
    return { ok: true as const, counts };
  }),

  /**
   * A JSON summary of the workspace: how many of each record type it holds.
   * Counts only, no records — the Danger zone card says so (audit 2026-10-20,
   * G48: it was labelled "Export all workspace data"). A full export would
   * need streaming per entity.
   */
  exportData: adminWsProcedure.mutation(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    // Role guard: super_admin only (existing), plus per-member permission override
    if (ctx.member.role !== "super_admin") {
      throw new TRPCError({ code: "FORBIDDEN", message: "Only super admins can export workspace data" });
    }
    await checkPermission(ctx, "export_data");

    const { contacts, leads, accounts, opportunities, customers, tasks: tasksTable } = await import("../../drizzle/schema");

    const [contactCount] = await db.select({ c: count() }).from(contacts).where(eq(contacts.workspaceId, ctx.workspace.id));
    const [leadCount] = await db.select({ c: count() }).from(leads).where(eq(leads.workspaceId, ctx.workspace.id));
    const [accountCount] = await db.select({ c: count() }).from(accounts).where(eq(accounts.workspaceId, ctx.workspace.id));
    const [oppCount] = await db.select({ c: count() }).from(opportunities).where(eq(opportunities.workspaceId, ctx.workspace.id));
    const [customerCount] = await db.select({ c: count() }).from(customers).where(eq(customers.workspaceId, ctx.workspace.id));
    const [taskCount] = await db.select({ c: count() }).from(tasksTable).where(eq(tasksTable.workspaceId, ctx.workspace.id));

    const exportData = {
      exportedAt: new Date().toISOString(),
      workspaceId: ctx.workspace.id,
      workspaceName: ctx.workspace.name,
      summary: {
        contacts: Number(contactCount?.c ?? 0),
        leads: Number(leadCount?.c ?? 0),
        accounts: Number(accountCount?.c ?? 0),
        opportunities: Number(oppCount?.c ?? 0),
        customers: Number(customerCount?.c ?? 0),
        tasks: Number(taskCount?.c ?? 0),
      },
    };

    await recordAudit({
      workspaceId: ctx.workspace.id,
      actorUserId: ctx.user.id,
      action: "create",
      entityType: "data_export",
      entityId: ctx.workspace.id,
      after: exportData.summary,
    });

    return exportData;
  }),
});
