/**
 * meetings router — the /v2/meetings CRM surface + AI meeting scheduler.
 *
 * A meeting is a first-class object (drizzle `meetings`), distinct from raw
 * calendarEvents. The AI proposes meetings (status 'proposed' with candidate
 * times + a drafted invite); approving one books it — sending a real calendar
 * invite when the owner has a connected calendar (via meetingScheduler), else
 * recording it locally. The autopilot mode (off/approval/auto) lives on
 * workspace_settings and governs autonomous proposing + sending.
 */
import { TRPCError } from "@trpc/server";
import { activeTaskStatuses } from "@shared/taskStatus";
import { and, desc, eq, getTableColumns, gt, gte, inArray, isNull, like, lt, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import { calendarAccounts, calendarEvents, meetings, products, prospects, tasks, users, workspaceMembers, workspaceSettings } from "../../drizzle/schema";
import { getDb } from "../db";
import { recordAudit } from "../audit";
import { activeMemberIds } from "../_core/activeMembers";
import { router } from "../_core/trpc";
import { adminWsProcedure, repProcedure, workspaceProcedure } from "../_core/workspace";
import { previewMeetingCandidates, proposeMeetingForProspect, regenerateMeetingProposal, regenerateProposalsNotSince, regenerateStaleProposals, runMeetingAutopilotForWorkspace, sendMeetingInvite, startsInProposalWindow } from "../services/meetingScheduler";
import { getWorkspaceTimezone } from "../services/workspaceTimezone";
import { assertOutboundNotPaused, assertOutboundNotPausedFor, isOutboundPaused } from "../services/outboundPause";
import { deleteMeetingEvent, hasCalendarEvent, moveMeetingEvent, type CalendarOutcome } from "../services/meetingCalendarEvent";
import { cancelSentInvites } from "../services/cancelInvites";
import { firstBookable } from "../services/bookableCalendar";
import { BOOKED_MEETING_STATUSES, CLOSED_MEETING_STATUSES, DISMISSED_PROPOSAL, liveMeetingStatuses, MEETING_STATUSES, remindableMeetingStatuses } from "@shared/meetingStatus";
import { INVITE_OVERRIDES } from "@shared/meetingInviteRefusal";
import { nameOnlyOffered } from "@shared/proposalDates";
import { publicHolidayAt } from "@shared/publicHolidays";
import { usableEmailOrNull } from "@shared/fieldHygiene";
import { approvalHold, type ApprovalHold } from "@shared/approvalQueue";
import { proposalsWaiting } from "../services/approvalQueue";
import { emailedAnswersFor } from "../services/inviteAnswers";
import { beforeADeal, creditTheCampaign, dealsOfMeetings, meetingsOfDeal, unconvertedLeads, whoTheyMet } from "../services/meetingDeals";
import { dealIsAbout } from "../services/dealProduct";
import { assertInWorkspace } from "../services/foreignIds";
import { openingStageFor } from "../_core/stageSemantics";
import { addressHeld, notDismissed, proposalStanding } from "../services/meetingStanding";
import { normalizeSuppressionEmail } from "../unsubscribe";
import { newestEmailVerdicts, isBadPeopleEmail } from "../services/personStanding";
import { stopSequencesForBooking } from "../sequenceConditions";
import { assertOwnSettings } from "../services/sharedSettings";

// Was a fourth hand-written copy of the enum, for this router's z.enum(). The
// anti-drift scanner found it on its first run — exactly as the task-status
// guard turned up activities.ts (9f2e78f). Repointed at the shared definition,
// which is a const tuple so z.enum() takes it directly.

/**
 * Create a recovery task for a meeting that didn't happen.
 *
 * Was inline in the no-show branch only. A cancelled meeting got nothing at
 * all — no task, no notification, no re-engagement — even though a cancel is
 * usually "not right now" rather than "not interested", so it's often the more
 * recoverable of the two. Shared so both paths behave the same and neither can
 * drift again.
 *
 * Deduped per linked record so repeated cancels don't pile up tasks. Returns
 * the new task id, or null if one already existed / there was nothing to link.
 * Never throws: losing the rebound task must not fail the status update the
 * user actually asked for.
 */
async function createMeetingReboundTask(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  workspaceId: number,
  m: typeof meetings.$inferSelect,
  kind: "no_show" | "cancelled",
): Promise<number | null> {
  try {
    const name = m.contactName?.trim() || "the prospect";
    const prefix = kind === "no_show" ? "Re-book no-show" : "Re-book cancelled meeting";
    if (m.relatedType && m.relatedId) {
      const existing = await db.select({ id: tasks.id }).from(tasks).where(and(
        eq(tasks.workspaceId, workspaceId),
        eq(tasks.relatedType, m.relatedType),
        eq(tasks.relatedId, m.relatedId),
        like(tasks.title, `${prefix}:%`),
        inArray(tasks.status, activeTaskStatuses()),
      )).limit(1);
      if (existing.length > 0) return null;
    }
    const description = kind === "no_show"
      ? `${name} didn't attend "${m.title}". Reach out to reschedule — share your booking link so they can self-book a new time.`
      : `${name} cancelled "${m.title}". Follow up to find a better time — share your booking link so they can self-book.`;
    const ins = await db.insert(tasks).values({
      workspaceId,
      title: `${prefix}: ${name}`.slice(0, 240),
      description,
      type: "follow_up",
      priority: "high",
      status: "open",
      dueAt: new Date(Date.now() + 86400000),
      ownerUserId: m.ownerUserId ?? null,
      relatedType: m.relatedType ?? null,
      relatedId: m.relatedId ?? null,
      source: "ai",
      aiReasoning: kind === "no_show"
        ? "Auto-created after a no-show to recover the meeting."
        : "Auto-created after a cancellation to recover the meeting.",
      aiConfidence: 90,
    } as never);
    return Number((ins as any)[0]?.insertId ?? 0) || null;
  } catch (e) {
    console.error(`[meetings] ${kind} rebound task failed:`, (e as Error).message);
    return null;
  }
}

/**
 * Between the queue and Dismissed. The rows are read first so the count and
 * the audit entry name what moved, and the update names the state it moves
 * them from again, so a proposal someone else sent in between is not closed.
 */
async function moveProposals(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  ctx: { workspace: { id: number }; user: { id: number } },
  ids: number[],
  to: "dismiss" | "restore",
): Promise<{ ids: number[] }> {
  const movable = and(
    isNull(meetings.scheduledAt),
    ...(to === "dismiss"
      ? [eq(meetings.status, "proposed")]
      : [eq(meetings.status, "cancelled"), eq(meetings.disposition, DISMISSED_PROPOSAL)]),
  );
  const rows = await db.select({ id: meetings.id }).from(meetings)
    .where(and(eq(meetings.workspaceId, ctx.workspace.id), inArray(meetings.id, ids), movable));
  if (!rows.length) {
    const { noteNothingToAudit } = await import("../_core/requestContext");
    noteNothingToAudit();
    return { ids: [] };
  }
  await db.update(meetings)
    .set((to === "dismiss" ? { status: "cancelled", disposition: DISMISSED_PROPOSAL } : { status: "proposed", disposition: null }) as never)
    .where(and(eq(meetings.workspaceId, ctx.workspace.id), inArray(meetings.id, rows.map((r) => r.id)), movable));
  const moved = rows.map((r) => r.id);
  await recordAudit({
    workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "meeting",
    entityId: moved.length === 1 ? moved[0] : 0,
    after: to === "dismiss" ? { dismissedProposals: moved } : { restoredProposals: moved },
  });
  return { ids: moved };
}

/** How many meetings are asked about at once, under the 200 from which MySQL only guesses. */
const SOURCES_AT_ONCE = 150;

export const meetingsRouter = router({
  list: workspaceProcedure
    .input(z.object({
      status: z.enum(MEETING_STATUSES).optional(),
      /** Several at once: the Meetings page reads the live ones, and the closed ones it shows. */
      statuses: z.array(z.enum(MEETING_STATUSES)).optional(),
      ownerOnly: z.boolean().optional(),
      /** Only meetings scheduled in [from, to): the weeks the Calendar shows. */
      scheduledFrom: z.date().optional(),
      scheduledTo: z.date().optional(),
      /**
       * Only proposals someone here dismissed. Otherwise they are left out:
       * they were never sent, so they are no part of the past meetings a
       * status of "cancelled" asks for.
       */
      dismissed: z.boolean().optional(),
      limit: z.number().int().min(1).max(1000).default(1000),
    }).optional())
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) return [];
      // Filtered and bounded in SQL (audit 2026-10-20, O41): this read every
      // meeting the workspace ever had and filtered in JS, for a page that
      // shows the live ones and fifteen past, and a calendar that shows weeks.
      const statuses = input?.statuses ?? (input?.status ? [input.status] : null);
      if (statuses && !statuses.length) return [];
      const over = !input?.dismissed && !!statuses?.every((s) => CLOSED_MEETING_STATUSES.includes(s));
      // Not the transcript (up to 500 KB a meeting): the list only needs to
      // know there are minutes (step 5).
      const { transcript: _transcript, ...listColumns } = getTableColumns(meetings);
      const rows = await db.select(listColumns).from(meetings)
        .where(and(
          eq(meetings.workspaceId, ctx.workspace.id),
          statuses ? inArray(meetings.status, statuses) : undefined,
          input?.ownerOnly ? eq(meetings.ownerUserId, ctx.user.id) : undefined,
          input?.scheduledFrom ? gte(meetings.scheduledAt, input.scheduledFrom) : undefined,
          input?.scheduledTo ? lt(meetings.scheduledAt, input.scheduledTo) : undefined,
          input?.dismissed ? eq(meetings.disposition, DISMISSED_PROPOSAL) : notDismissed(),
        ))
        // Past ones by when they were to take place: one proposed in October and
        // held yesterday was below the fifteen the page asks for (2027-01-01).
        .orderBy(...(over ? [desc(sql`COALESCE(${meetings.scheduledAt}, ${meetings.createdAt})`)] : []), desc(meetings.createdAt))
        .limit(input?.limit ?? 1000);
      // The reply that produced each meeting (emailReplies.meetingId is set
      // when a positive reply's action books one). A meeting with no way back
      // to the conversation was one of the audit's missing next-step links.
      const { emailReplies } = await import("../../drizzle/schema");
      const { inArray: inArr } = await import("drizzle-orm");
      const ids = rows.map((m) => m.id);
      const sourceByMeeting = new Map<number, number>();
      // In parts: asked for 200 or more at once, MySQL guesses what the index
      // saves instead of looking, and read all 61,000 replies for a list of
      // 206 meetings (0.8 s, 2026-12-31).
      for (let i = 0; i < ids.length; i += SOURCES_AT_ONCE) {
        const links = await db.select({ id: emailReplies.id, meetingId: emailReplies.meetingId })
          .from(emailReplies)
          .where(and(eq(emailReplies.workspaceId, ctx.workspace.id), inArr(emailReplies.meetingId, ids.slice(i, i + SOURCES_AT_ONCE))));
        for (const l of links) if (l.meetingId && !sourceByMeeting.has(l.meetingId)) sourceByMeeting.set(l.meetingId, l.id);
      }
      // What the card says before anyone presses Approve (2026-12-26): the
      // same answers sending would give, and which offered times are on a
      // public holiday. Asked for open proposals only.
      const open = rows.filter((m) => m.status === "proposed" && !m.scheduledAt);
      const standing = await proposalStanding(db, ctx.workspace.id, open);
      const tz = open.length ? await getWorkspaceTimezone(ctx.workspace.id) : null;
      const holidays = new Map(open.map((m) => [m.id, (Array.isArray(m.proposedTimes) ? (m.proposedTimes as string[]) : [])
        .flatMap((time) => { const name = publicHolidayAt(time, tz); return name ? [{ time, name }] : []; })]));
      // The text as it would go out now, where that differs: a time with no link is not named.
      const asSent = new Map(open.flatMap((m) => {
        const times = Array.isArray(m.proposedTimes) ? (m.proposedTimes as string[]) : [];
        const offered = times.filter((t) => +new Date(t) > Date.now() && startsInProposalWindow(t, tz!) && !publicHolidayAt(t, tz));
        const text = m.inviteMessage && offered.length ? nameOnlyOffered(m.inviteMessage, times, offered, tz!) : null;
        return text && text !== m.inviteMessage ? [[m.id, text] as const] : [];
      }));
      // Invites whose time went by unanswered on the calendar: their email may have the answer (2026-12-31).
      const answered = await emailedAnswersFor(db, ctx.workspace.id,
        rows.filter((m) => m.status === "invited" && m.scheduledAt && +new Date(m.scheduledAt) < Date.now()));
      // What an agreed or held meeting is about, and whether its lead has to be converted first (2027-01-01).
      const agreed = rows.filter((m) => m.scheduledAt && BOOKED_MEETING_STATUSES.includes(m.status));
      const deals = await dealsOfMeetings(db, ctx.workspace.id, agreed);
      const unconverted = await unconvertedLeads(db, ctx.workspace.id, agreed.filter((m) => m.relatedType === "lead" && !deals.has(m.id)).map((m) => m.relatedId!));
      return rows.map(({ minutes, ...m }) => ({
        ...m, hasMinutes: minutes != null, sourceReplyId: sourceByMeeting.get(m.id) ?? null,
        deal: deals.get(m.id) ?? null,
        convertFirst: m.relatedType === "lead" && unconverted.has(m.relatedId!),
        answeredByEmail: answered.get(m.id) ?? null,
        // Where the invite would go: their valid address in People, when the
        // proposal's own can't be used (sending puts it on the proposal).
        contactEmail: standing.get(m.id)?.email ?? m.contactEmail,
        writtenForEmail: m.contactEmail,
        addressInvalid: standing.get(m.id)?.addressInvalid ?? false,
        addressUnconfirmed: standing.get(m.id)?.addressUnconfirmed ?? null,
        declinedAt: standing.get(m.id)?.declinedAt ?? null,
        holidayTimes: holidays.get(m.id) ?? [],
        inviteAsSent: asSent.get(m.id) ?? null,
      }));
    }),

  stats: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return { proposed: 0, upcoming: 0, completed: 0, noShow: 0, booked: 0 };
    const rows = await db.select({ status: meetings.status, scheduledAt: meetings.scheduledAt })
      .from(meetings).where(eq(meetings.workspaceId, ctx.workspace.id));
    const now = Date.now();
    const s = { proposed: 0, upcoming: 0, completed: 0, noShow: 0, booked: 0 };
    for (const r of rows) {
      if (r.status === "proposed") s.proposed++;
      else if (r.status === "completed") s.completed++;
      else if (r.status === "no_show") s.noShow++;
      // Booked = accepted (or agreed); an invite awaiting an answer is upcoming
      // but not booked (owner ask 2026-09-24).
      if (r.status === "scheduled" || r.status === "rescheduled") s.booked++;
      if ((r.status === "scheduled" || r.status === "rescheduled" || r.status === "invited")
        && r.scheduledAt && new Date(r.scheduledAt).getTime() >= now) s.upcoming++;
    }
    return s;
  }),

  /** AI-draft a meeting proposal for one prospect. */
  propose: repProcedure
    .input(z.object({ relatedId: z.number(), relatedType: z.string().default("prospect") }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [p] = await db.select().from(prospects)
        .where(and(eq(prospects.id, input.relatedId), eq(prospects.workspaceId, ctx.workspace.id)));
      if (!p) throw new TRPCError({ code: "NOT_FOUND", message: "Prospect not found" });
      if (!p.email?.trim()) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "This prospect has no email address, so a meeting invite can't be sent. Add one first." });
      }
      const addr = usableEmailOrNull(p.email);
      const verdict = addr ? (await newestEmailVerdicts(db, ctx.workspace.id, [addr])).get(normalizeSuppressionEmail(addr)) : undefined;
      if (!addr || isBadPeopleEmail(verdict)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: `${p.email.trim()} is marked as an address that doesn't work, so a meeting invite wouldn't arrive. Add a working one first.` });
      }
      // Valid addresses only (owner, 2026-12-27): drafting one that can't be sent helps nobody.
      if (verdict !== "valid") {
        throw new TRPCError({ code: "BAD_REQUEST", message: `${addr} is not marked valid, and meeting invites go only to valid addresses. Check it with Verify on their page first, or add another one.` });
      }
      // One open offer per person: a second would be refused on sending anyway (2026-12-31).
      const now = new Date();
      const [open] = await db.select({ id: meetings.id, status: meetings.status }).from(meetings).where(and(
        eq(meetings.workspaceId, ctx.workspace.id), eq(meetings.relatedType, "prospect"), eq(meetings.relatedId, p.id),
        inArray(meetings.status, liveMeetingStatuses()), or(isNull(meetings.scheduledAt), gte(meetings.scheduledAt, now)),
      )).limit(1);
      if (open) {
        throw new TRPCError({ code: "CONFLICT", message: open.status === "proposed" ? "A proposal for this person is already waiting under Proposals." : "This person already has a meeting or an open invite. It is under Upcoming." });
      }
      const id = await proposeMeetingForProspect(ctx.workspace.id, p as any, ctx.user.id, "manual");
      if (!id) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Could not draft meeting" });
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "create", entityType: "meeting", entityId: id, after: { relatedId: input.relatedId, proposed: true } });
      return { id };
    }),

  /**
   * On-demand: propose meetings for the best-fit prospects. Every find is a
   * reviewable proposal: meeting proposals are approval-only (owner ask
   * 2026-09-24, which replaced the 2026-08-26 ask that made this button send
   * in 'auto'). In Autonomous it does send what it finds, except while
   * outbound is paused: then it drafts proposals for approval (2026-10-06).
   */
  generateProposals: repProcedure
    .input(z.object({
      limit: z.number().int().min(1).max(20).optional(),
      /**
       * The confirm before an Autonomous send (audit 2026-10-20, O29): the
       * Meetings page names who it would send to (previewFindMeetings) and
       * passes those people, so the run proposes to no one else, and
       * `allowSend: false` when the person did not confirm a send, so a
       * mode switched to Autonomous in between drafts instead of sending.
       */
      prospectIds: z.array(z.number().int()).max(20).optional(),
      allowSend: z.boolean().optional(),
    }).optional())
    .mutation(async ({ ctx, input }) => {
      // Honours the workspace's mode like the 45-minute cron: in Autonomous
      // what the button finds is sent at once (every send guard still
      // applies); in Approve it waits for approval.
      const db = await getDb();
      const [s] = db ? await db.select({ mode: workspaceSettings.meetingAutopilotMode })
        .from(workspaceSettings).where(eq(workspaceSettings.workspaceId, ctx.workspace.id)).limit(1) : [];
      // Paused: draft for approval instead of sending (owner, 2026-10-06: "Block everything").
      const paused = await isOutboundPaused(ctx.workspace.id);
      const send = s?.mode === "auto" && !paused && input?.allowSend !== false;
      const res = await runMeetingAutopilotForWorkspace(ctx.workspace.id, input?.limit ?? 8, ctx.user.id, { send, onlyProspectIds: input?.prospectIds });
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "create", entityType: "meeting", entityId: 0, after: { ...res, send, findMeetings: true } });
      return { ...res, send, paused };
    }),

  /**
   * What Find meetings would do, before it does it (audit 2026-10-20, O29):
   * whether it would send (Autonomous, not paused) and to whom. Reads only.
   * In Autonomous the button sent up to 8 invites on one click, with only a
   * toast afterwards.
   */
  previewFindMeetings: repProcedure
    .input(z.object({ limit: z.number().int().min(1).max(20).optional() }).optional())
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      const [s] = db ? await db.select({ mode: workspaceSettings.meetingAutopilotMode })
        .from(workspaceSettings).where(eq(workspaceSettings.workspaceId, ctx.workspace.id)).limit(1) : [];
      const paused = await isOutboundPaused(ctx.workspace.id);
      const candidates = await previewMeetingCandidates(ctx.workspace.id, input?.limit ?? 8);
      return { send: s?.mode === "auto" && !paused, paused, candidates };
    }),

  /**
   * Edit a proposal before approving it (owner ask 2026-09-24: proposals
   * "should require approval and/or edits"). Title, invite text and offered
   * times; only an open proposal without an agreed time. Offered times must
   * all be in the future, deduped and sorted, at most five. The invite text
   * is what the calendar invite carries when it is approved.
   */
  updateProposal: repProcedure
    .input(z.object({
      id: z.number(),
      title: z.string().trim().min(1).max(240).optional(),
      inviteMessage: z.string().trim().min(1).max(1500).optional(),
      proposedTimes: z.array(z.string().datetime()).min(1).max(5).optional(),
      /** Alternate join link (Zoom, Meet, …); "" clears it, and the invite then carries a Teams link. */
      meetingUrl: z.union([z.string().trim().url().max(1000).refine((u) => /^https:\/\//i.test(u), "Use an https:// meeting link"), z.literal("")]).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [m] = await db.select({ status: meetings.status, scheduledAt: meetings.scheduledAt, proposedTimes: meetings.proposedTimes, inviteMessage: meetings.inviteMessage }).from(meetings)
        .where(and(eq(meetings.workspaceId, ctx.workspace.id), eq(meetings.id, input.id))).limit(1);
      if (!m) throw new TRPCError({ code: "NOT_FOUND", message: "Proposal not found." });
      if (m.status !== "proposed" || m.scheduledAt) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Only an open proposal can be edited." });
      }
      const set: Record<string, unknown> = {};
      if (input.title !== undefined) set.title = input.title;
      if (input.inviteMessage !== undefined) set.inviteMessage = input.inviteMessage;
      if (input.meetingUrl !== undefined) set.meetingUrl = input.meetingUrl === "" ? null : input.meetingUrl;
      if (input.proposedTimes !== undefined) {
        const nowMs = Date.now();
        const times = Array.from(new Set(input.proposedTimes.map((t) => new Date(t).toISOString()))).sort();
        if (times.some((t) => new Date(t).getTime() <= nowMs)) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Every offered time must be in the future." });
        }
        // The same window sending enforces: a time saved outside it could
        // never be sent.
        const tz = await getWorkspaceTimezone(ctx.workspace.id);
        if (times.some((t) => !startsInProposalWindow(t, tz))) {
          throw new TRPCError({ code: "BAD_REQUEST", message: `Every offered time must start between 9:00 AM and 4:00 PM ${tz.replace(/_/g, " ")} time.` });
        }
        set.proposedTimes = times;
        // A time changed or taken out goes from the text too.
        const words = input.inviteMessage ?? m.inviteMessage;
        const was = Array.isArray(m.proposedTimes) ? (m.proposedTimes as string[]) : [];
        if (words && was.some((t) => !times.some((n) => +new Date(n) === +new Date(t)))) set.inviteMessage = nameOnlyOffered(words, was, times, tz);
      }
      if (Object.keys(set).length === 0) return { ok: true };
      await db.update(meetings).set(set as never)
        .where(and(eq(meetings.workspaceId, ctx.workspace.id), eq(meetings.id, input.id)));
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "meeting", entityId: input.id, after: { edited: Object.keys(set) } });
      return { ok: true };
    }),

  /**
   * Who can own a proposal, and what an invite would send from: the
   * workspace's active members, each with the calendar sendMeetingInvite
   * would use (the owner's first one that can be booked on). Only a Unipile-bridged
   * calendar (Microsoft 365) can generate the Teams link; a CalDAV one sends
   * without it. Owner ask 2026-09-24: CommunityForce's proposals should send
   * from Khaja Syed's calendar.
   */
  proposalOwners: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return [];
    const members = await db.select({ userId: workspaceMembers.userId, name: users.name, email: users.email })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(and(eq(workspaceMembers.workspaceId, ctx.workspace.id), isNull(workspaceMembers.deactivatedAt)));
    const cals = await db.select({
      id: calendarAccounts.id, userId: calendarAccounts.userId, unipileAccountId: calendarAccounts.unipileAccountId,
      caldavUrl: calendarAccounts.caldavUrl, caldavUsername: calendarAccounts.caldavUsername, caldavPassword: calendarAccounts.caldavPassword,
    })
      .from(calendarAccounts)
      .where(eq(calendarAccounts.workspaceId, ctx.workspace.id));
    return members.map((mb) => {
      const cal = firstBookable(cals.filter((c) => c.userId === mb.userId));
      const calendar: "teams" | "no_teams" | "none" = !cal ? "none" : cal.unipileAccountId ? "teams" : "no_teams";
      return { userId: mb.userId, name: mb.name?.trim() || mb.email || `User ${mb.userId}`, calendar };
    });
  }),

  /**
   * Move open proposals to another member, so their invites send from THAT
   * member's calendar (sendMeetingInvite books on the owner's). `ids`
   * omitted = every open proposal in the workspace. Sends nothing and
   * rewrites nothing: the invite text never names the sender. updatedAt is
   * kept as it was, because a Regenerate all pass walks proposals by
   * updatedAt and would otherwise skip every row reassigned mid-pass.
   */
  reassignProposals: repProcedure
    .input(z.object({
      toUserId: z.number().int(),
      ids: z.array(z.number().int()).min(1).max(500).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const active = await activeMemberIds(ctx.workspace.id, [input.toUserId]);
      if (!active.has(input.toUserId)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Choose an active member of this workspace." });
      }
      const open = and(
        eq(meetings.workspaceId, ctx.workspace.id),
        eq(meetings.status, "proposed"),
        or(isNull(meetings.ownerUserId), ne(meetings.ownerUserId, input.toUserId)),
        input.ids ? inArray(meetings.id, input.ids) : undefined,
      );
      const rows = await db.select({ id: meetings.id, ownerUserId: meetings.ownerUserId }).from(meetings).where(open);
      if (rows.length === 0) {
        // Nothing moved, so nothing is logged (G49 adds no automatic entry).
        const { noteNothingToAudit } = await import("../_core/requestContext");
        noteNothingToAudit();
        return { reassigned: 0 };
      }
      await db.update(meetings)
        .set({ ownerUserId: input.toUserId, updatedAt: sql`${meetings.updatedAt}` } as never)
        .where(and(open, inArray(meetings.id, rows.map((r) => r.id))));
      await recordAudit({
        workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "meeting",
        entityId: rows.length === 1 ? rows[0].id : 0,
        before: { owners: rows.map((r) => ({ id: r.id, ownerUserId: r.ownerUserId })) },
        after: { reassignedTo: input.toUserId, count: rows.length },
      });
      return { reassigned: rows.length };
    }),

  /** Manually create a meeting (already agreed or being scheduled). */
  create: repProcedure
    .input(z.object({
      title: z.string().min(1),
      relatedType: z.string().optional(),
      relatedId: z.number().optional(),
      contactName: z.string().optional(),
      contactEmail: z.string().email().optional(),
      company: z.string().optional(),
      scheduledAt: z.string().optional(),
      durationMin: z.number().int().min(5).max(480).default(30),
      meetingUrl: z.string().optional(),
      location: z.string().optional(),
      inviteMessage: z.string().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      // About a record of this workspace, when it is about one (X1.1).
      const { assertRecordInWorkspace } = await import("../services/foreignIds");
      await assertRecordInWorkspace(db, input.relatedType, input.relatedId, ctx.workspace.id);
      const scheduledAt = input.scheduledAt ? new Date(input.scheduledAt) : null;
      const ins = await db.insert(meetings).values({
        workspaceId: ctx.workspace.id,
        ownerUserId: ctx.user.id,
        relatedType: input.relatedType ?? null,
        relatedId: input.relatedId ?? null,
        contactName: input.contactName ?? null,
        contactEmail: input.contactEmail ?? null,
        company: input.company ?? null,
        title: input.title,
        status: scheduledAt ? "scheduled" : "proposed",
        proposedTimes: scheduledAt ? [scheduledAt.toISOString()] : [],
        scheduledAt,
        durationMin: input.durationMin,
        meetingUrl: input.meetingUrl ?? null,
        location: input.location ?? null,
        inviteMessage: input.inviteMessage ?? null,
        source: "manual",
      } as never);
      const id = Number((ins as any)[0]?.insertId ?? 0);
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "create", entityType: "meeting", entityId: id, after: input });
      if (scheduledAt) await stopSequencesForBooking(db, ctx.workspace.id, id);
      return { id };
    }),

  /** Approve a proposal & book it — sends the calendar invite when possible. */
  approveAndSend: repProcedure
    .input(z.object({
      id: z.number(),
      chosenTime: z.string().optional(),
      /** What the page's confirm said stands against it, and the person set aside. */
      anyway: z.array(z.enum(INVITE_OVERRIDES)).max(INVITE_OVERRIDES.length).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      await assertOutboundNotPaused(ctx.workspace.id);
      const res = await sendMeetingInvite(ctx.workspace.id, input.id, input.chosenTime, { anyway: input.anyway });
      // "update" + book: true, as Approve & send all records it. The action
      // column is a database enum; "book" was rejected there and swallowed,
      // so single approvals went unrecorded until 2026-09-25.
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "meeting", entityId: input.id, after: { ...res, book: true, chosenTime: input.chosenTime ?? null, ...(input.anyway?.length ? { anyway: input.anyway } : {}) } });
      return res;
    }),

  /**
   * Approve & send EVERY pending proposal (owner ask 2026-09-08: "approve
   * all" on every approvals screen). Each one books its earliest FUTURE
   * slot — the same default the single approve uses when no time is chosen —
   * so a proposal whose times have all passed is skipped and reported, not
   * silently booked in the past. Bounded at 50 per call; each send is
   * audited exactly like a single approve.
   *
   * People whose address can't be written to are counted and passed over
   * before the 50 are taken (2026-12-27): the newest 50 could all be held, and
   * the ones behind them would never be reached.
   */
  approveAllProposed: repProcedure.mutation(async ({ ctx }) => {
    await assertOutboundNotPaused(ctx.workspace.id);
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const open = await db.select({
      id: meetings.id, source: meetings.source, scheduledAt: meetings.scheduledAt, contactEmail: meetings.contactEmail,
      relatedType: meetings.relatedType, relatedId: meetings.relatedId,
    }).from(meetings)
      .where(and(eq(meetings.workspaceId, ctx.workspace.id), eq(meetings.status, "proposed")))
      .orderBy(desc(meetings.createdAt)).limit(1000);
    const standing = await proposalStanding(db, ctx.workspace.id, open);
    let sent = 0;
    const skipped: Record<string, number> = {};
    const rows: typeof open = [];
    for (const m of open) {
      const s = standing.get(m.id);
      if (!addressHeld(s)) { rows.push(m); continue; }
      const k = s!.addressInvalid ? "invalid_address" : "unconfirmed_address";
      skipped[k] = (skipped[k] ?? 0) + 1;
    }
    const held = open.length - rows.length;
    for (const m of rows.slice(0, 50)) {
      try {
        const res = await sendMeetingInvite(ctx.workspace.id, m.id);
        await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "meeting", entityId: m.id, after: { ...res, bulk: true, book: true } });
        if (res.sent) sent++; else { const k = res.reason ?? "unknown"; skipped[k] = (skipped[k] ?? 0) + 1; }
      } catch (e) {
        const k = (e as Error).message || "error"; skipped[k] = (skipped[k] ?? 0) + 1;
      }
    }
    return { sent, attempted: held + Math.min(rows.length, 50), skipped };
  }),

  /**
   * Fresh times + fresh invite for one stale proposal, in place (owner ask
   * 2026-09-20 — four surfaces promised this button before it existed). The
   * autopilot also regenerates stale proposals unattended each tick.
   */
  regenerateProposal: repProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const res = await regenerateMeetingProposal(ctx.workspace.id, input.id);
      if (!res.ok) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: res.reason === "not_a_proposal" ? "Only proposals can be regenerated." : "Proposal not found.",
        });
      }
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "meeting", entityId: input.id, after: { regenerated: true } });
      return { ok: true };
    }),

  /**
   * Every OUTDATED proposal in the queue — times all past, or any time outside
   * the 9:00–16:00 window or on a public holiday — freshened, whatever its source (the button is
   * attended; owner ask 2026-09-24). Bounded at 10 per click so a pass of LLM
   * drafts finishes well inside the client's request timeout; `remaining`
   * tells the page whether to offer another pass. Never sends anything.
   */
  regenerateAllOutdated: repProcedure.mutation(async ({ ctx }) => {
    const res = await regenerateStaleProposals(ctx.workspace.id, 10, { anySource: true });
    await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "meeting", entityId: 0, after: { regenerateAllOutdated: res.regenerated, remaining: res.remaining } });
    return res;
  }),

  /**
   * Rewrite every open proposal — times AND invite text — with the current
   * brand profile, 10 per call (owner ask 2026-09-24). The first call anchors
   * the pass (`since` omitted = now on the server, whose clock the rows'
   * updatedAt shares far better than the browser's) and returns it; the page
   * sends it back until `remaining` is 0. Overwrites edits. Never sends.
   */
  regenerateAllProposals: repProcedure
    .input(z.object({ since: z.string().datetime().optional() }).optional())
    .mutation(async ({ ctx, input }) => {
      const since = input?.since ? new Date(input.since) : new Date();
      const res = await regenerateProposalsNotSince(ctx.workspace.id, since, 10);
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "meeting", entityId: 0, after: { regenerateAllProposals: res.regenerated, remaining: res.remaining } });
      return { ...res, since: since.toISOString() };
    }),

  reschedule: repProcedure
    .input(z.object({ id: z.number(), scheduledAt: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [m] = await db.select().from(meetings)
        .where(and(eq(meetings.id, input.id), eq(meetings.workspaceId, ctx.workspace.id)));
      if (!m) throw new TRPCError({ code: "NOT_FOUND" });
      const newStart = new Date(input.scheduledAt);
      if (!Number.isFinite(newStart.getTime())) throw new TRPCError({ code: "BAD_REQUEST", message: "That is not a valid time." });
      if (newStart.getTime() < Date.now()) throw new TRPCError({ code: "BAD_REQUEST", message: "Pick a time that is still ahead." });
      if ((CLOSED_MEETING_STATUSES as readonly string[]).includes(m.status)) throw new TRPCError({ code: "BAD_REQUEST", message: "This meeting is over or cancelled, so it can't be moved." });
      // An invite they haven't accepted is still one at its new time. Moved, it
      // counted as booked (owner ask 2026-09-24: only when the prospect accepts).
      const unanswered = m.status === "invited" && !!m.scheduledAt;
      /**
       * The invite moves with the meeting (audit 2026-10-20, O28). The row
       * used to move alone: the attendee's calendar kept the old time while
       * the reminder named the new one. Moving the provider event sends the
       * attendee an update, which is a calendar event to an outside attendee,
       * so it is held while outbound is paused (the help text lists those);
       * a meeting with no event on a calendar sends nothing and moves as
       * before. A calendar that refuses leaves the meeting where it was.
       */
      let calendar: CalendarOutcome = { kind: "none" };
      if (await hasCalendarEvent(db, ctx.workspace.id, m)) {
        await assertOutboundNotPausedFor(ctx.workspace.id, [m.contactEmail]);
        calendar = await moveMeetingEvent(db, ctx.workspace.id, m, newStart);
        if (calendar.kind === "failed") {
          throw new TRPCError({
            code: "BAD_GATEWAY",
            message: `The calendar refused to move the invite, so the meeting was not moved: ${calendar.detail}`,
          });
        }
      }
      /**
       * `reminderSentAt` is cleared, because it records "we have reminded them
       * about THIS meeting" and the meeting has just moved. Left stamped, the
       * attendee got a reminder for the time they abandoned and none for the
       * time they chose — the reminder cron only ever considers rows where it
       * is NULL. A state transition that changes the date has to reset what was
       * said about the old one.
       */
      await db.update(meetings).set({
        ...(unanswered ? { attendeeResponse: null, attendeeRespondedAt: null } : { status: "rescheduled" }),
        scheduledAt: newStart,
        reminderSentAt: null,
        // Removed from the calendar by hand: there is no event left to point at.
        ...(calendar.kind === "gone" ? { calendarEventId: null } : {}),
      } as never)
        .where(and(eq(meetings.id, input.id), eq(meetings.workspaceId, ctx.workspace.id)));
      await stopSequencesForBooking(db, ctx.workspace.id, input.id); // none for an invite still waiting for its yes
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "meeting", entityId: m.id, before: { scheduledAt: m.scheduledAt }, after: { scheduledAt: newStart, calendar: calendar.kind } });
      return { ok: true, calendar: calendar.kind };
    }),

  complete: repProcedure
    .input(z.object({ id: z.number(), disposition: z.string().max(48).optional() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const status = input.disposition === "no_show" ? "no_show" : "completed";
      const [m] = await db.select().from(meetings)
        .where(and(eq(meetings.id, input.id), eq(meetings.workspaceId, ctx.workspace.id)));
      if (!m) throw new TRPCError({ code: "NOT_FOUND" });
      await db.update(meetings).set({ status, disposition: input.disposition ?? null } as never)
        .where(and(eq(meetings.id, input.id), eq(meetings.workspaceId, ctx.workspace.id)));
      await stopSequencesForBooking(db, ctx.workspace.id, input.id);

      const reboundTaskId = status === "no_show"
        ? await createMeetingReboundTask(db, ctx.workspace.id, m, "no_show")
        : null;
      return { ok: true, reboundTaskId };
    }),

  /** A deal from a meeting: with the company and person they met, in the pipeline's first stage (2027-01-01). */
  startDeal: repProcedure
    .input(z.object({ id: z.number().int().positive(), name: z.string().trim().min(1).max(200), value: z.number().min(0).default(0), closeDate: z.string().max(40).optional(),
      /** For a meeting linked to nobody: the company it was with. */
      company: z.string().trim().max(200).optional(),
      /** What it is about. Absent: what they are being sold; null: nothing in particular. */
      productId: z.number().int().positive().nullable().optional() }))
    // Its type is written out: it calls the router this one is part of.
    .mutation(async ({ ctx, input }): Promise<{ id: number; already: boolean; stopped: number }> => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const ws = ctx.workspace.id;
      const [m] = await db.select().from(meetings).where(and(eq(meetings.id, input.id), eq(meetings.workspaceId, ws))).limit(1);
      if (!m) throw new TRPCError({ code: "NOT_FOUND", message: "Meeting not found" });
      // A colleague started it, or the campaign did: one open deal is enough.
      const there = (await dealsOfMeetings(db, ws, [m])).get(m.id);
      if (there && !there.closed) return { id: there.id, already: true, stopped: 0 };
      await assertInWorkspace(db, products, input.productId, ws, "Product");
      const productId = input.productId !== undefined ? input.productId : await dealIsAbout(db, ws, m);
      const first = await openingStageFor(db, ws, productId);
      if (!first) throw new TRPCError({ code: "BAD_REQUEST", message: "Your pipeline has no open stage to start a deal in. An admin can add one in Settings." });
      const { accountId, contactId } = await whoTheyMet(db, ws, ctx.user.id, m, input.company ?? "");
      // Through the one place a deal is made: its checks, its record, its rules.
      const { appRouter } = await import("../routers");
      const { id, stopped } = await appRouter.createCaller(ctx).opportunities.create({
        name: input.name, accountId, contactId: contactId ?? undefined, value: input.value, productId,
        stage: first.key, pipelineId: first.pipelineId ?? undefined, closeDate: input.closeDate,
      });
      // Typed in by hand, it is linked to nobody: to its deal from now on, so a second press finds it.
      if (!m.relatedId) await db.update(meetings).set({ relatedType: "opportunity", relatedId: id }).where(and(eq(meetings.id, m.id), eq(meetings.workspaceId, ws)));
      await creditTheCampaign(db, ws, m, { id, contactId }, true).catch((e) => console.error("[meetings] the campaign's count of deals:", (e as Error).message));
      return { id, already: false, stopped };
    }),

  /** What is known before a deal is started from this meeting: their company, and the deals open there. */
  beforeDeal: workspaceProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      const [m] = db ? await db.select({ relatedType: meetings.relatedType, relatedId: meetings.relatedId, contactEmail: meetings.contactEmail }).from(meetings)
        .where(and(eq(meetings.id, input.id), eq(meetings.workspaceId, ctx.workspace.id))).limit(1) : [];
      if (!db || !m) return { company: null, open: [], productId: null };
      const [before, productId] = await Promise.all([beforeADeal(db, ctx.workspace.id, m), dealIsAbout(db, ctx.workspace.id, m)]);
      return { ...before, productId };
    }),

  /** The meetings about one deal, latest first. */
  ofDeal: workspaceProcedure
    .input(z.object({ opportunityId: z.number().int().positive() }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      return db ? meetingsOfDeal(db, ctx.workspace.id, input.opportunityId) : [];
    }),

  cancel: repProcedure.input(z.object({ id: z.number() })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const [m] = await db.select().from(meetings)
      .where(and(eq(meetings.id, input.id), eq(meetings.workspaceId, ctx.workspace.id)));
    if (!m) throw new TRPCError({ code: "NOT_FOUND" });

    /**
     * The invite is cancelled with the meeting (audit 2026-10-20, O28). This
     * used to set a status and leave the event on the owner's calendar, so
     * the attendee was never told and turned up to a meeting nobody else
     * expected. Deleting the event is what sends them the cancellation, as
     * cancelInvites.ts does. Not held by the outbound pause: cancelling a
     * meeting is one of the things the pause allows. A calendar that refuses
     * leaves the meeting as it was, so it can be tried again.
     */
    const calendar = await deleteMeetingEvent(db, ctx.workspace.id, m);
    if (calendar.kind === "failed") {
      throw new TRPCError({
        code: "BAD_GATEWAY",
        message: `The calendar refused to cancel the invite, so the meeting is unchanged: ${calendar.detail}`,
      });
    }
    await db.update(meetings).set({
      status: "cancelled",
      ...(calendar.kind === "none" ? {} : { calendarEventId: null }),
    } as never)
      .where(and(eq(meetings.id, input.id), eq(meetings.workspaceId, ctx.workspace.id)));

    // A cancelled meeting used to be three lines that set a status and nothing
    // else — while a no-show, twenty lines above, got an automatic recovery
    // task. So a prospect who silently didn't turn up was chased and one who
    // actively cancelled (often meaning "not this time", i.e. still
    // interested) just vanished. Same rebound treatment now.
    const reboundTaskId = await createMeetingReboundTask(db, ctx.workspace.id, m, "cancelled");
    return { ok: true, reboundTaskId, calendar: calendar.kind };
  }),

  /**
   * Cancel invites that went out, for real (owner ask 2026-10-06: "Cancel all
   * 9" after a bulk Approve & send all while outbound was paused). Unlike
   * removeBookings, this DOES delete the event on the owner's calendar, which
   * is what sends each attendee a cancellation; the owner chose that. Marks
   * each meeting cancelled, drops Velocity's copy of the event, and creates
   * no rebound task (a cleanup, not a prospect cancelling). Dry run by
   * default; admins only; audited per meeting.
   */
  cancelSentInvites: adminWsProcedure
    .input(z.object({ ids: z.array(z.number().int()).min(1).max(100), dryRun: z.boolean().default(true) }))
    .mutation(async ({ ctx, input }) => {
      const results = await cancelSentInvites(ctx.workspace.id, input.ids, { dryRun: input.dryRun, actorUserId: ctx.user.id });
      return { dryRun: input.dryRun, results };
    }),

  /**
   * Take booked meetings out of Velocity (owner ask 2026-09-24, after a bulk
   * approve booked 33 CommunityForce prospects into one 2 PM slot: "remove
   * any booked meetings from velocity. I'll remove [them] from his outlook
   * calendar"). Marks each cancelled and drops Velocity's stored copy of the
   * calendar event. Never touches the provider calendar: deleting the event
   * there is what emails each attendee a cancellation, so that stays the
   * calendar owner's call. No rebound task: a cleanup, not a prospect
   * cancelling. `ids` omitted = every upcoming booked meeting in the
   * workspace. Dry run by default.
   */
  removeBookings: adminWsProcedure
    .input(z.object({
      ids: z.array(z.number().int()).min(1).max(500).optional(),
      dryRun: z.boolean().default(true),
    }).optional())
    .mutation(async ({ ctx, input }) => {
      const dryRun = input?.dryRun ?? true;
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const ws = ctx.workspace.id;
      const booked = and(
        eq(meetings.workspaceId, ws),
        inArray(meetings.status, remindableMeetingStatuses()),
        // Upcoming only: a past meeting still marked scheduled is history (LSI
        // had four from July and August), not part of any pile-up.
        gt(meetings.scheduledAt, new Date()),
        input?.ids ? inArray(meetings.id, input.ids) : undefined,
      );
      const rows = await db.select({
        id: meetings.id, status: meetings.status, calendarEventId: meetings.calendarEventId,
        contactName: meetings.contactName, scheduledAt: meetings.scheduledAt,
      }).from(meetings).where(booked);
      const listed = rows.map((r) => ({ id: r.id, contactName: r.contactName, scheduledAt: r.scheduledAt }));
      if (dryRun || rows.length === 0) return { dryRun, removed: 0, meetings: listed };
      const ids = rows.map((r) => r.id);
      const eventIds = rows.map((r) => r.calendarEventId).filter((x): x is number => typeof x === "number" && x > 0);
      if (eventIds.length > 0) {
        await db.delete(calendarEvents).where(and(eq(calendarEvents.workspaceId, ws), inArray(calendarEvents.id, eventIds)));
      }
      await db.update(meetings)
        .set({ status: "cancelled", calendarEventId: null } as never)
        .where(and(booked, inArray(meetings.id, ids)));
      await recordAudit({
        workspaceId: ws, actorUserId: ctx.user.id, action: "update", entityType: "meeting", entityId: 0,
        before: { meetings: rows.map((r) => ({ id: r.id, status: r.status, calendarEventId: r.calendarEventId })) },
        after: { removedFromVelocity: ids.length, status: "cancelled", providerCalendarTouched: false },
      });
      return { dryRun, removed: ids.length, meetings: listed };
    }),

  /**
   * Undo the ARE "meeting booked" effects of invites nobody accepted (owner
   * ask 2026-09-24): restores the sequence, revives the steps the fake
   * booking skipped (spaced, never a burst), corrects the campaign count and
   * deletes the signal. Reports, never deletes, the CRM records it created.
   * Dry run by default. See services/are/undoInviteBookings.
   */
  undoInviteBookingSignals: adminWsProcedure
    .input(z.object({ dryRun: z.boolean().default(true) }).optional())
    .mutation(async ({ ctx, input }) => {
      const { undoInviteBookingSignals } = await import("../services/are/undoInviteBookings");
      const res = await undoInviteBookingSignals(ctx.workspace.id, { dryRun: input?.dryRun ?? true });
      if (!res.dryRun && res.undone > 0) {
        await recordAudit({
          workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "are_signal", entityId: 0,
          before: { signals: res.rows.map((r) => ({ signalId: r.signalId, prospectQueueId: r.prospectQueueId, campaignId: r.campaignId, statusBefore: r.statusBefore })) },
          after: { undoneMeetingBooked: res.undone, statusesRestored: res.rows.filter((r) => r.restoresStatus).length, stepsRevived: res.rows.reduce((a, r) => a + r.stepsRevived, 0) },
        });
      }
      return res;
    }),

  /**
   * Dismiss proposals, one or many (2026-12-26). This deleted the row, so the
   * autopilot had nothing to remember it by and proposed the same person
   * again. The row is kept, closed and marked, and restoreProposals puts it
   * back. Only an open proposal without an agreed time; anything else in the
   * list is left alone and not counted. Sends nothing.
   */
  dismissProposals: repProcedure
    .input(z.object({ ids: z.array(z.number().int()).min(1).max(500) }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      return moveProposals(db, ctx, input.ids, "dismiss");
    }),

  /** Put dismissed proposals back in the queue as they were. Sends nothing. */
  restoreProposals: repProcedure
    .input(z.object({ ids: z.array(z.number().int()).min(1).max(500) }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      return moveProposals(db, ctx, input.ids, "restore");
    }),

  getAutopilotSettings: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return { mode: "off" as const, dailyCap: 10, lastRunAt: null as Date | null, proposalOwnerUserId: null as number | null, hold: null as ApprovalHold | null };
    const [row] = await db.select({
      mode: workspaceSettings.meetingAutopilotMode,
      dailyCap: workspaceSettings.meetingAutopilotDailyCap,
      lastRunAt: workspaceSettings.meetingAutopilotLastRunAt,
      proposalOwnerUserId: workspaceSettings.meetingProposalOwnerUserId,
    }).from(workspaceSettings).where(eq(workspaceSettings.workspaceId, ctx.workspace.id));
    if (!row) return { mode: "off" as const, dailyCap: 10, lastRunAt: null, proposalOwnerUserId: null, hold: null };
    // Why nothing new arrives while the list is full (@shared/approvalQueue).
    const hold = row.mode === "approval" ? approvalHold(row.mode, row.dailyCap, await proposalsWaiting(db, ctx.workspace.id)) : null;
    return { ...row, mode: row.mode as "off" | "approval" | "auto", hold };
  }),

  /**
   * Off, Approve or Autonomous. Autonomous was removed and restored on
   * 2026-09-24 (owner: "I want to turn that on for meeting proposals"): it
   * sends each NEW proposal's invite as soon as it is drafted; proposals
   * already waiting in the queue still need Approve & send.
   */
  setAutopilotSettings: adminWsProcedure
    .input(z.object({ mode: z.enum(["off", "approval", "auto"]), dailyCap: z.number().int().min(1).max(200).optional() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const set: any = { meetingAutopilotMode: input.mode };
      if (input.dailyCap !== undefined) set.meetingAutopilotDailyCap = input.dailyCap;
      await assertOwnSettings(ctx.workspace.id, set);
      await db.insert(workspaceSettings)
        .values({ workspaceId: ctx.workspace.id, ...set } as never)
        .onDuplicateKeyUpdate({ set });
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "meeting_autopilot_settings", entityId: ctx.workspace.id, after: input });
      return { ok: true };
    }),

  /**
   * Who owns every NEW proposal (owner ask 2026-09-24), so its invite sends
   * from that member's calendar; null = each prospect's rep. Applied in
   * createMeetingProposal, the one path every proposal takes. Existing
   * proposals are not moved: that is reassignProposals.
   */
  setProposalOwner: adminWsProcedure
    .input(z.object({ userId: z.number().int().nullable() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      if (input.userId !== null) {
        const active = await activeMemberIds(ctx.workspace.id, [input.userId]);
        if (!active.has(input.userId)) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Choose an active member of this workspace." });
        }
      }
      const set = { meetingProposalOwnerUserId: input.userId };
      await db.insert(workspaceSettings)
        .values({ workspaceId: ctx.workspace.id, ...set } as never)
        .onDuplicateKeyUpdate({ set });
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "meeting_autopilot_settings", entityId: ctx.workspace.id, after: { proposalOwnerUserId: input.userId } });
      return { ok: true };
    }),
});
