/**
 * Social Autopilot — the LinkedIn/social channel of Velocity's autonomous
 * meeting-booking engine.
 *
 * The highest-leverage moment in social selling is the instant a prospect
 * ACCEPTS your connection request: the channel is open and intent is warm.
 * Unipile surfaces that moment via the `users` webhook `new_relation` event
 * (LinkedIn has no accept-invitation API — acceptance can only be *detected*,
 * never performed, so everything here stays inside the authorized/compliant
 * layer). On that event we autonomously send a personalized opener DM, which
 * then flows back through the inbound messaging webhook → Conversation
 * Autopilot → meeting proposal. End-to-end, no rep touch.
 *
 * Governed by workspace_settings.socialAutopilotMode:
 *   off      — do nothing (default)
 *   approval — draft the opener into a task for the rep to review + send
 *   auto     — send the opener immediately (subject to the daily cap),
 *              inside the send window and never while outbound is paused
 *              (autoSendHold, 2026-10-06; held openers become tasks)
 *
 * Per-user identity: the opener is sent from the REP'S OWN connected account
 * (the one that received the acceptance), never a shared/system identity.
 */
import { archivedWorkspaceIds, isWorkspaceLive } from "../_core/workspaceArchive";
import { and, desc, eq, gte, inArray, isNull, like, lt, ne, notInArray, or, sql } from "drizzle-orm";
import { printableName } from "@shared/fieldHygiene";
import { activeTaskStatuses } from "@shared/taskStatus";
import {
  activities,
  areEngineLogs,
  contacts,
  leads,
  prospectQueue,
  tasks,
  unipileAccounts,
  unipileInvites,
  unipileMessages,
  workspaceSettings,
} from "../../drizzle/schema";
import { getDb } from "../db";
import { checkLinkedInAction, recordLinkedInAction } from "./linkedin/activityGate";
import { invitesFrom } from "./are/linkedinStep";
import { invokeLLM } from "../_core/llm";
import { HUMAN_COPY_RULES, humanizeAiCopy } from "./humanCopy";
import { listUserPosts, reactToPost, sendLinkedInInvitation, sendMessage } from "../lib/unipile";
import { utcDayStart } from "@shared/timeWindows";
import { inSendWindow } from "./sendWindow";
import { isOutboundPaused, OUTBOUND_PAUSED_MESSAGE } from "./outboundPause";
import { researchUseFor, type RecipientRef } from "./research/recipient";
import { describeSuppression, findSuppression, leadLinkedinUrl, recordSuppressionTarget } from "./suppression";

/**
 * Why Velocity may not message prospects on its own here right now, or null
 * when it may. Auto mode sends openers, invites and likes with no person
 * involved, so it waits like every other automated sender: never while
 * Pause all outbound is on, and only inside the workspace send window
 * (it ignored both until 2026-10-06).
 */
async function autoSendHold(workspaceId: number): Promise<{ label: string; message: string } | null> {
  if (await isOutboundPaused(workspaceId)) return { label: "held: outbound is paused", message: OUTBOUND_PAUSED_MESSAGE };
  if (!(await inSendWindow(workspaceId))) {
    return { label: "held: outside the send window", message: "Outside the workspace send window (Settings → Workspace overview → Send window)." };
  }
  return null;
}

interface NewRelationPayload {
  account_id?: string;
  account_type?: string;
  user_full_name?: string;
  user_provider_id?: string;
  user_public_identifier?: string;
  user_profile_url?: string;
  user_picture_url?: string;
}

/** Generate a short, human, first-touch LinkedIn opener. Plain text (no JSON). */
async function generateOpener(
  workspaceId: number,
  who: { name: string; title?: string | null; company?: string | null; ref?: RecipientRef },
): Promise<string> {
  const firstName = printableName(who.name).split(/\s+/)[0] || "there";
  const ctx = [
    who.title ? `their title is ${who.title}` : null,
    who.company ? `they work at ${who.company}` : null,
  ]
    .filter(Boolean)
    .join("; ");
  const prompt = `Write a warm, concise LinkedIn opening message to ${firstName}, who just accepted my connection request${ctx ? ` (${ctx})` : ""}.

Rules:
- 2 sentences max, under 40 words total.
- Sound like a real person, not a pitch. No "I hope this finds you well".
- Thank them for connecting, then one light, genuine, curiosity-driven line that opens a conversation. Do NOT ask for a meeting yet.
- No emojis, no hashtags, no links. Return ONLY the message text.

${HUMAN_COPY_RULES}`;

  // The record behind the profile, when there is one (2026-11-14): it brings
  // the person's campaign and their company's sector, not only a job title.
  const use = await researchUseFor(workspaceId, "outreach", who.ref ?? {});
  try {
    const res = await invokeLLM({
      task: "outreach",
      sendersBrand: true,
      workspaceId,
      research: { ...use, prospectTitle: who.title ?? use.prospectTitle ?? null },
      messages: [{ role: "user", content: prompt }],
      maxTokens: 200,
    } as never);
    const txt = (res as any)?.choices?.[0]?.message?.content;
    if (typeof txt === "string" && txt.trim()) {
      return humanizeAiCopy(txt.trim().replace(/^["']|["']$/g, ""));
    }
  } catch (err) {
    console.error("[SocialAutopilot] opener generation failed:", err);
  }
  // Deterministic fallback so the flow never stalls on an LLM hiccup.
  return `Thanks for connecting, ${firstName}! Curious what's keeping you busy these days — always glad to trade notes with people doing interesting work.`;
}

/**
 * The workspace's Revenue Engine prospect with this LinkedIn profile slug
 * whose sequence is running (enrolled) or held (paused), if any. The slug
 * must end the /in/ path, so "dana" does not match "dana-reyes".
 */
async function activeAreEnrolment(workspaceId: number, slug: string): Promise<{ id: number; campaignId: number } | null> {
  const db = await getDb();
  if (!db) return null;
  const s = slug.trim();
  if (!s) return null;
  const [row] = await db
    .select({ id: prospectQueue.id, campaignId: prospectQueue.campaignId })
    .from(prospectQueue)
    .where(and(
      eq(prospectQueue.workspaceId, workspaceId),
      inArray(prospectQueue.sequenceStatus, ["enrolled", "paused"]),
      or(
        like(prospectQueue.linkedinUrl, `%/in/${s}`),
        like(prospectQueue.linkedinUrl, `%/in/${s}/%`),
        like(prospectQueue.linkedinUrl, `%/in/${s}?%`),
      ),
    ))
    .limit(1);
  return row ?? null;
}

/**
 * Handle a single `new_relation` (invitation-accepted) event. Idempotent per
 * (account, provider_id): if we already have an outbound message to this
 * connection we skip, so Unipile's up-to-8h polling re-delivery can't double-send.
 * Returns a short status string for logging.
 */
export async function handleNewRelation(payload: NewRelationPayload): Promise<string> {
  const db = await getDb();
  if (!db) return "no_db";

  const accountId = payload.account_id;
  const providerId = payload.user_provider_id;
  const name = (payload.user_full_name || "there").trim();
  const publicId = payload.user_public_identifier || null;
  if (!accountId || !providerId) return "missing_ids";

  // Resolve the receiving rep's own account.
  const [acct] = await db
    .select({ workspaceId: unipileAccounts.workspaceId, userId: unipileAccounts.userId })
    .from(unipileAccounts)
    .where(eq(unipileAccounts.unipileAccountId, accountId))
    .limit(1);
  if (!acct) {
    console.warn(`[SocialAutopilot] new_relation for unknown account ${accountId}`);
    return "unknown_account";
  }
  const workspaceId = acct.workspaceId;
  const ownerUserId = acct.userId ?? null;
  // Archived workspaces are frozen: no opener, no task (2026-12-24).
  if (!(await isWorkspaceLive(workspaceId))) return "archived";

  // Record the acceptance against the original sent invite (best-effort) so the
  // social funnel can report accept rates — independent of autopilot mode.
  //
  // By either id (audit 2026-10-20, A6): the engine's LinkedIn step and the
  // hourly invites store the invite under the profile SLUG, and this event's
  // user_provider_id is the member URN, so matching the URN alone never found
  // them. The step waiting on the accept then sat until its 21-day timeout.
  //
  // This account's invitations only (2026-12-26): a colleague's to the same
  // person was marked accepted too, so their campaign's next step took them
  // for connected.
  const inviteKeys = publicId && publicId !== providerId ? [providerId, publicId] : [providerId];
  try {
    await db.update(unipileInvites)
      .set({ status: "accepted", acceptedAt: new Date() } as never)
      .where(and(
        eq(unipileInvites.workspaceId, workspaceId),
        inArray(unipileInvites.recipientProviderId, inviteKeys),
        invitesFrom(db, { unipileAccountId: accountId, userId: ownerUserId }),
        ne(unipileInvites.status, "accepted"),
      ));
  } catch (err) {
    console.debug?.("[SocialAutopilot] invite accept-mark skipped:", (err as Error)?.message);
  }

  const [ws] = await db
    .select({
      mode: workspaceSettings.socialAutopilotMode,
      cap: workspaceSettings.socialAutopilotDailyCap,
    })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.workspaceId, workspaceId))
    .limit(1);
  const mode = ws?.mode ?? "off";
  if (mode === "off") return "off";

  /**
   * Someone in a Revenue Engine sequence gets the campaign's follow-up only
   * (2026-11-06, with audit A6). Now that the accept finds the engine's
   * invite, the campaign's next LinkedIn step goes out on it — and this
   * handler, on Auto, sent its own opener too: two messages to one person
   * within minutes. On Approve it drafted a task that would do the same by
   * hand. Matched by the profile slug the engine stores (prospect_queue
   * linkedinUrl), enrolled or paused, in this workspace; the skip is written
   * to that campaign's log so the Logs tab says why no opener went.
   */
  const areRow = publicId ? await activeAreEnrolment(workspaceId, publicId) : null;
  if (areRow) {
    try {
      await db.insert(areEngineLogs).values({
        workspaceId,
        campaignId: areRow.campaignId,
        phase: "dispatch",
        level: "info",
        message: `Social Autopilot sent no opener to ${name} on their accepted connection request: they are in this campaign's sequence (prospect ${areRow.id}), so the follow-up is the campaign's.`,
        details: { prospectQueueId: areRow.id, unipileAccountId: accountId, mode },
      } as never);
    } catch (err) {
      console.debug?.("[SocialAutopilot] ARE skip log not written:", (err as Error)?.message);
    }
    console.log(`[SocialAutopilot] opener skipped for ${name}: in ARE campaign ${areRow.campaignId} (prospect ${areRow.id})`);
    return "are_enrolled";
  }

  // Dedupe: have we already messaged this connection from this account?
  const [existing] = await db
    .select({ id: unipileMessages.id })
    .from(unipileMessages)
    .where(
      and(
        eq(unipileMessages.unipileAccountId, accountId),
        eq(unipileMessages.recipientProviderId, providerId),
        eq(unipileMessages.direction, "outbound"),
      ),
    )
    .limit(1);
  if (existing) return "already_opened";

  // Best-effort match to a contact for personalization + CRM linkage.
  let linkedContactId: number | null = null;
  let title: string | null = null;
  let company: string | null = null;
  if (publicId) {
    const [c] = await db
      .select({ id: contacts.id, title: contacts.title, companyName: contacts.companyName })
      .from(contacts)
      .where(and(eq(contacts.workspaceId, workspaceId), like(contacts.linkedinUrl, `%${publicId}%`)))
      .limit(1);
    if (c) {
      linkedContactId = c.id;
      title = c.title ?? null;
      company = (c.companyName as string | null) ?? null;
    }
  }

  // Nothing to someone on either stop list, and no task suggesting it
  // (sweep 2026-12-12): the autopilot read neither list.
  const stopped = await findSuppression(
    workspaceId,
    { ...(await recordSuppressionTarget(workspaceId, { relatedType: linkedContactId ? "contact" : null, relatedId: linkedContactId })), linkedinUrl: publicId || providerId },
    "linkedin",
  );
  if (stopped) {
    console.log(`[SocialAutopilot] no opener to ${name}: their ${describeSuppression(stopped)}`);
    return "suppressed";
  }

  const opener = await generateOpener(workspaceId, { name, title, company, ref: { contactId: linkedContactId } });

  // Approval mode: draft into a task, let the rep send.
  if (mode === "approval") {
    await db.insert(tasks).values({
      workspaceId,
      title: `Send LinkedIn opener to ${name} (connection accepted)`,
      description: opener,
      type: "social_touch",
      priority: "high",
      status: "open",
      dueAt: new Date(Date.now() + 86400000),
      ownerUserId,
      relatedType: linkedContactId ? "contact" : null,
      relatedId: linkedContactId,
      source: "ai",
    } as never);
    return "approval_task";
  }

  // Paused or outside the send window: nothing goes to LinkedIn. The accept
  // is kept as a task for the rep, as when the limits below hold it.
  const hold = await autoSendHold(workspaceId);
  if (hold) {
    await db.insert(tasks).values({
      workspaceId,
      title: `Send LinkedIn opener to ${name} (${hold.label})`,
      description: `${opener}

— Held automatically: ${hold.message}`,
      type: "social_touch",
      priority: "normal",
      status: "open",
      dueAt: new Date(Date.now() + 86400000),
      ownerUserId,
      relatedType: linkedContactId ? "contact" : null,
      relatedId: linkedContactId,
      source: "ai",
    } as never);
    return "held_task";
  }

  /**
   * Account-level limits first (migration 0167). This governs the risk that
   * actually gets an account restricted — the trailing-week volume, the whole
   * day's activity across every action type, the spacing between actions and
   * the hours they run in — none of which the per-workspace daily count below
   * can see. That count stays as a second, workspace-wide ceiling.
   */
  const gate = await checkLinkedInAction({ workspaceId, unipileAccountId: accountId, kind: "message" });
  if (!gate.allowed) {
    await db.insert(tasks).values({
      workspaceId,
      title: `Send LinkedIn opener to ${name} (held by activity limits)`,
      description: `${opener}

— Held automatically: ${gate.message}`,
      type: "social_touch",
      priority: "normal",
      status: "open",
      dueAt: new Date(Date.now() + 86400000),
      ownerUserId,
      relatedType: linkedContactId ? "contact" : null,
      relatedId: linkedContactId,
      source: "ai",
    } as never);
    return "capped_task";
  }

  // Auto mode: enforce the per-workspace daily send cap.
  const cap = ws?.cap ?? 50;
  // UTC — LinkedIn sends are the account-risk path; the window must not move
  // with the host timezone. See shared/timeWindows.ts.
  const since = utcDayStart();
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)` })
    .from(unipileMessages)
    .where(
      and(
        eq(unipileMessages.workspaceId, workspaceId),
        eq(unipileMessages.direction, "outbound"),
        eq(unipileMessages.provider, "linkedin"),
        gte(unipileMessages.createdAt, since),
      ),
    );
  if (Number(n) >= cap) {
    // Fall back to a task so the accept isn't dropped silently.
    await db.insert(tasks).values({
      workspaceId,
      title: `Send LinkedIn opener to ${name} (daily auto-cap reached)`,
      description: opener,
      type: "social_touch",
      priority: "normal",
      status: "open",
      dueAt: new Date(Date.now() + 86400000),
      ownerUserId,
      relatedType: linkedContactId ? "contact" : null,
      relatedId: linkedContactId,
      source: "ai",
    } as never);
    return "capped_task";
  }

  try {
    const sent = await sendMessage({ accountId, attendeesIds: [providerId], text: opener });
    // Recorded AFTER the send: a refused or failed call is not activity
    // LinkedIn ever saw, and counting it would shrink the budget for nothing.
    await recordLinkedInAction({
      workspaceId, unipileAccountId: accountId, kind: "message",
      source: "social_autopilot", targetIdentifier: providerId,
    });
    await db.insert(unipileMessages).values({
      workspaceId,
      unipileAccountId: accountId,
      provider: "linkedin",
      // sendMessage now hands back Unipile's chat_id; the provider-id fallback
      // is a last resort only, because it is a key no inbound webhook repeats.
      chatId: sent.chatId || sent.id || providerId,
      messageId: sent.id || `opener-${providerId}`,
      direction: "outbound",
      recipientName: name,
      recipientProviderId: providerId,
      text: opener,
      linkedContactId,
    } as never);
    console.log(`[SocialAutopilot] auto opener sent to ${name} (account ${accountId})`);
    return "opener_sent";
  } catch (err) {
    console.error("[SocialAutopilot] opener send failed:", err);
    // Preserve the opportunity as a task on send failure.
    await db.insert(tasks).values({
      workspaceId,
      title: `Send LinkedIn opener to ${name} (auto-send failed)`,
      description: opener,
      type: "social_touch",
      priority: "high",
      status: "open",
      dueAt: new Date(Date.now() + 86400000),
      ownerUserId,
      relatedType: linkedContactId ? "contact" : null,
      relatedId: linkedContactId,
      source: "ai",
    } as never);
    return "send_failed_task";
  }
}

// ─── Outbound auto-invitations ────────────────────────────────────────────
// The proactive half of the Social Autopilot: instead of waiting for a rep to
// enroll leads in a sequence, auto-send connection invitations to un-invited
// LinkedIn leads (those imported via search carry customFields.linkedinUrl).
// Every accept then fires handleNewRelation → opener → meeting. Fully hands-off.
//
// Compliance/safety: uses the AUTHORIZED Unipile invite endpoint from the
// lead-owner's OWN account; hard-capped well under LinkedIn's invite ceiling;
// dedupes against unipile_invites; only active (new/working) leads; off by default.

const INVITE_HARD_CAP = 20; // per workspace/day — LinkedIn throttles invites hard
/** The suggested-invite tasks, as services/approvalTasks lists them. */
const INVITE_TASK_TITLE = "Send LinkedIn invite to %";

/** Short, personalized connection-request note (<200 chars, LinkedIn's limit). */
export async function generateInviteNote(
  workspaceId: number,
  who: { name: string; title?: string | null; company?: string | null; ref?: RecipientRef },
): Promise<string> {
  const firstName = printableName(who.name).split(/\s+/)[0] || "there";
  const ctx = [who.title ? `a ${who.title}` : null, who.company ? `at ${who.company}` : null].filter(Boolean).join(" ");
  const prompt = `Write a LinkedIn connection-request note to ${firstName}${ctx ? ` (${ctx})` : ""}.
Rules: under 180 characters, warm and specific, no pitch, no "I hope this finds you well", no emojis/links, and NEVER an em dash. Return ONLY the note text.`;
  const use = await researchUseFor(workspaceId, "outreach", who.ref ?? {});
  try {
    const res = await invokeLLM({ sendersBrand: true, workspaceId, task: "outreach", research: { ...use, prospectTitle: who.title ?? use.prospectTitle ?? null }, messages: [{ role: "user", content: prompt }], maxTokens: 120 } as never);
    const txt = (res as any)?.choices?.[0]?.message?.content;
    if (typeof txt === "string" && txt.trim()) return humanizeAiCopy(txt.trim().replace(/^["']|["']$/g, "")).slice(0, 195);
  } catch (err) {
    console.error("[SocialAutopilot] invite note generation failed:", err);
  }
  return `Hi ${firstName}, I come across a lot of teams in your space and would love to connect and trade notes.`.slice(0, 195);
}

/**
 * Best-effort social warming: like the target's most recent post so the invite
 * lands on a slightly warmer relationship. Never throws — any failure (no
 * posts, private profile, wrong id) is swallowed so it can't block the invite.
 */
async function warmBeforeInvite(workspaceId: number, accountId: string, identifier: string): Promise<void> {
  try {
    const { items } = await listUserPosts(accountId, identifier, { limit: 1 });
    const socialId = items[0]?.social_id;
    if (socialId) {
      await reactToPost(accountId, socialId, "like");
      // A like is activity LinkedIn sees. Left out of the ledger, the account's
      // real daily total would be understated by one per invite.
      await recordLinkedInAction({
        workspaceId, unipileAccountId: accountId, kind: "reaction",
        source: "social_autopilot", targetIdentifier: identifier,
      });
      console.log(`[SocialAutopilot] warmed ${identifier} (liked latest post)`);
    }
  } catch (err) {
    // Warming is optional — log at debug level and move on.
    console.debug?.(`[SocialAutopilot] warm skipped for ${identifier}:`, (err as Error)?.message);
  }
}

/** Leads read at a time, newest first. */
const LEAD_PAGE = 200;
/** On Approve, how many suggested invites may wait at once. */
const WAITING_INVITES_MAX = INVITE_HARD_CAP * 4;
/** How long a lead LinkedIn refused an invite to is left alone. */
const FAILED_LEAD_REST_MS = 24 * 60 * 60_000;
/** lead id → when it may be tried again. In this process's memory. */
const failedLeadUntil = new Map<number, number>();

type InviteLead = {
  id: number; firstName: string | null; lastName: string | null; title: string | null; company: string | null;
  ownerUserId: number | null; email: string | null; url: string; slug: string;
};

/** The profile's slug, what unipile_invites and the send call the person. */
const profileSlug = (url: string) => url.replace(/\/+$/, "").split("/").pop() || url;

/**
 * Every new or working lead with a LinkedIn profile who has not been invited,
 * newest first, however far back (sweep 2026-12-12, item 25). This read the
 * newest few dozen leads once: after those were invited, nobody older was
 * ever reached, whatever the day's allowance.
 *
 * A lead whose suggested invite a person has already dealt with is left out:
 * closing the suggestion was their answer. On Approve one still waiting is
 * left out too, so nobody is suggested twice.
 */
async function* leadsToInvite(workspaceId: number, mode: string): AsyncGenerator<InviteLead> {
  const db = await getDb();
  if (!db) return;
  const seen = new Set<string>();
  let before: number | null = null;
  for (;;) {
    const page = await db
      .select({
        id: leads.id, firstName: leads.firstName, lastName: leads.lastName,
        title: leads.title, company: leads.company, ownerUserId: leads.ownerUserId,
        email: leads.email, customFields: leads.customFields,
      })
      .from(leads)
      .where(and(
        eq(leads.workspaceId, workspaceId),
        sql`JSON_UNQUOTE(JSON_EXTRACT(${leads.customFields}, '$.linkedinUrl')) IS NOT NULL`,
        inArray(leads.status, ["new", "working"]),
        before === null ? undefined : lt(leads.id, before),
      ))
      .orderBy(desc(leads.id))
      .limit(LEAD_PAGE);
    if (!page.length) return;
    before = page[page.length - 1].id;

    const found = page.flatMap((l) => {
      const url = leadLinkedinUrl(l.customFields);
      return url ? [{ ...l, url, slug: profileSlug(url) }] : [];
    });
    if (found.length) {
      const invited = await db.select({ slug: unipileInvites.recipientProviderId }).from(unipileInvites)
        .where(and(eq(unipileInvites.workspaceId, workspaceId), inArray(unipileInvites.recipientProviderId, found.map((l) => l.slug))));
      for (const i of invited) seen.add(String(i.slug).toLowerCase());
      const suggested = await db.select({ leadId: tasks.relatedId }).from(tasks).where(and(
        eq(tasks.workspaceId, workspaceId),
        eq(tasks.relatedType, "lead"),
        inArray(tasks.relatedId, found.map((l) => l.id)),
        eq(tasks.type, "social_touch"),
        eq(tasks.source, "ai"),
        like(tasks.title, INVITE_TASK_TITLE),
        mode === "approval" ? undefined : notInArray(tasks.status, activeTaskStatuses()),
      ));
      const answered = new Set(suggested.map((t) => t.leadId));
      for (const l of found) {
        const key = l.slug.toLowerCase();
        if (seen.has(key) || answered.has(l.id)) continue;
        seen.add(key); // the same person on two leads is one invite
        yield l;
      }
    }
    if (page.length < LEAD_PAGE) return;
  }
}

/** Auto-send (or draft) connection invitations for one workspace. */
export async function runSocialAutopilotInvitesForWorkspace(
  workspaceId: number,
): Promise<{ sent: number; tasked: number; skipped: number }> {
  const out = { sent: 0, tasked: 0, skipped: 0 };
  const db = await getDb();
  if (!db) return out;

  const [ws] = await db
    .select({ mode: workspaceSettings.socialAutopilotMode, cap: workspaceSettings.socialAutopilotDailyCap })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.workspaceId, workspaceId))
    .limit(1);
  const mode = ws?.mode ?? "off";
  if (mode === "off") return out;
  // Auto mode invites (and likes posts) on its own: not while paused or
  // outside the send window; the next run picks up. Approval mode only drafts
  // tasks, so it carries on.
  if (mode === "auto" && (await autoSendHold(workspaceId))) return out;

  const cap = Math.min(ws?.cap ?? INVITE_HARD_CAP, INVITE_HARD_CAP);
  // UTC — LinkedIn sends are the account-risk path; the window must not move
  // with the host timezone. See shared/timeWindows.ts.
  const since = utcDayStart();
  const [{ n: sentToday }] = await db
    .select({ n: sql<number>`count(*)` })
    .from(unipileInvites)
    .where(and(eq(unipileInvites.workspaceId, workspaceId), gte(unipileInvites.sentAt, since)));
  let budget = cap - Number(sentToday ?? 0);
  if (mode === "approval") {
    // The day's suggestions count against the same cap, and only so many wait
    // at once: each run used to file a full day's worth again.
    const invite = and(
      eq(tasks.workspaceId, workspaceId), eq(tasks.type, "social_touch"), eq(tasks.source, "ai"),
      like(tasks.title, INVITE_TASK_TITLE),
    );
    const [{ n: filedToday }] = await db.select({ n: sql<number>`count(*)` }).from(tasks)
      // Not the ones already sent: they are in sentToday.
      .where(and(invite, gte(tasks.createdAt, since), or(isNull(tasks.disposition), ne(tasks.disposition, "sent"))));
    const [{ n: waiting }] = await db.select({ n: sql<number>`count(*)` }).from(tasks)
      .where(and(invite, inArray(tasks.status, activeTaskStatuses())));
    budget = Math.min(budget - Number(filedToday ?? 0), WAITING_INVITES_MAX - Number(waiting ?? 0));
  }
  if (budget <= 0) return out;

  // Workspace LinkedIn accounts, indexed by owning rep.
  const accts = await db
    .select({ userId: unipileAccounts.userId, id: unipileAccounts.unipileAccountId })
    .from(unipileAccounts)
    .where(and(eq(unipileAccounts.workspaceId, workspaceId), eq(unipileAccounts.provider, "LINKEDIN")));
  if (!accts.length) return out;
  const acctByUser = new Map<number, string>();
  for (const a of accts) if (a.userId != null) acctByUser.set(a.userId, a.id);
  const fallback = accts[0];

  /**
   * On Auto, the accounts that may invite right now (migration 0167): the
   * trailing WEEK, the day, the hours and the gap between actions are each
   * account's own. One that may not is held for this run, and the others
   * carry on (sweep 2026-12-12, item 25): the first refusal ended the run, so
   * the 90-second gap after one invite was the end of that hour.
   */
  const ready = new Set<string>();
  const checkAccount = async (unipileAccountId: string) => {
    const gate = await checkLinkedInAction({ workspaceId, unipileAccountId, kind: "invite" });
    if (gate.allowed) ready.add(unipileAccountId); else ready.delete(unipileAccountId);
  };
  if (mode === "auto") for (const id of new Set(accts.map((a) => a.id))) await checkAccount(id);

  if (mode === "approval" || ready.size > 0) {
    for await (const lead of leadsToInvite(workspaceId, mode)) {
      const name = printableName(lead.firstName, lead.lastName) || "there";
      const owned = lead.ownerUserId != null ? acctByUser.get(lead.ownerUserId) : undefined;
      const account = owned ?? fallback.id;
      if (mode === "auto" && (!ready.has(account) || (failedLeadUntil.get(lead.id) ?? 0) > Date.now())) continue;
      // Either stop list: no invite, no like on their posts, no task to approve (sweep 2026-12-12).
      if (await findSuppression(workspaceId, { email: lead.email, linkedinUrl: lead.url }, "linkedin")) { out.skipped++; continue; }

      if (mode === "approval") {
        await db.insert(tasks).values({
          workspaceId, title: `Send LinkedIn invite to ${name}`, description: lead.url,
          type: "social_touch", priority: "normal", status: "open",
          dueAt: new Date(Date.now() + 86400000), ownerUserId: lead.ownerUserId ?? null,
          relatedType: "lead", relatedId: lead.id, source: "ai",
        } as never);
        out.tasked++;
      } else if (await inviteLead(workspaceId, lead, name, account, owned ? lead.ownerUserId : fallback.userId)) {
        out.sent++;
        await checkAccount(account);
      } else {
        // Often the account, not the person: it stops for this run, and the
        // person is not tried again today, so one bad profile can't hold up the rest.
        out.skipped++;
        ready.delete(account);
        failedLeadUntil.set(lead.id, Date.now() + FAILED_LEAD_REST_MS);
      }
      if (out.sent + out.tasked >= budget || (mode === "auto" && ready.size === 0)) break;
    }
  }

  await db.update(workspaceSettings)
    .set({ socialAutopilotLastRunAt: new Date() } as never)
    .where(eq(workspaceSettings.workspaceId, workspaceId));
  return out;
}

/** Like their latest post, write the note and send one invite. False when LinkedIn refused it. */
async function inviteLead(workspaceId: number, lead: InviteLead, name: string, accountId: string, userId: number | null): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;
  // Warming touch: like the lead's most recent post just before inviting —
  // best-effort, never blocks the invite (wrong/absent post just no-ops).
  await warmBeforeInvite(workspaceId, accountId, lead.slug);
  const note = await generateInviteNote(workspaceId, { name, title: lead.title, company: lead.company, ref: { leadId: lead.id } });
  try {
    await sendLinkedInInvitation({ accountId, providerId: lead.slug, message: note });
  } catch (err) {
    console.error(`[SocialAutopilot] invite send failed for lead ${lead.id}:`, err);
    return false;
  }
  await recordLinkedInAction({
    workspaceId, unipileAccountId: accountId, kind: "invite",
    source: "social_autopilot", targetIdentifier: lead.slug,
  });
  try {
    await db.insert(unipileInvites).values({
      workspaceId, userId: userId ?? 0, unipileAccountId: accountId,
      recipientProviderId: lead.slug, recipientName: name, message: note, status: "pending",
      linkedLeadId: lead.id,
    } as never);
    await db.insert(activities).values({
      workspaceId, type: "linkedin", relatedType: "lead", relatedId: lead.id,
      subject: "LinkedIn connection request sent (Social Autopilot)", body: note,
    } as never);
  } catch (err) {
    // It went. With no row to say so, keep the next run from inviting them again.
    failedLeadUntil.set(lead.id, Date.now() + FAILED_LEAD_REST_MS);
    console.error(`[SocialAutopilot] invite to lead ${lead.id} sent; recording it failed:`, err);
  }
  return true;
}

/** Cron entry: run auto-invites for every workspace with Social Autopilot on. */
export async function runSocialAutopilotAllWorkspaces(): Promise<{ workspaces: number; sent: number; tasked: number }> {
  const db = await getDb();
  if (!db) return { workspaces: 0, sent: 0, tasked: 0 };
  const rows = await db
    .select({ workspaceId: workspaceSettings.workspaceId })
    .from(workspaceSettings)
    .where(ne(workspaceSettings.socialAutopilotMode, "off"));
  let workspaces = 0, sent = 0, tasked = 0;
    const archivedWs = await archivedWorkspaceIds();
  for (const r of rows) {
    if (archivedWs.has(r.workspaceId)) continue; // archived workspaces are frozen (2026-08-12)
    try {
      const res = await runSocialAutopilotInvitesForWorkspace(r.workspaceId);
      workspaces++; sent += res.sent; tasked += res.tasked;
    } catch (err) {
      console.error(`[SocialAutopilot] workspace ${r.workspaceId} invite run failed:`, err);
    }
  }
  if (sent || tasked) console.log(`[SocialAutopilot] invites — ${sent} sent, ${tasked} tasked across ${workspaces} workspace(s)`);
  return { workspaces, sent, tasked };
}
