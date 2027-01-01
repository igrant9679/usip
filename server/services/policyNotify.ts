/**
 * In-app notifications that honour the workspace notification policy.
 *
 * 🔴 THE FIVE SWITCHES IN Settings → Notifications WERE DECORATIVE. The policy
 * was written and read back to render the same switches; no send path consulted
 * it. `997ba40` wired the first event and left the other four marked
 * `wired: false` rather than implying coverage. This is the rest, and the four
 * were not all the same shape:
 *
 *   salesReadyCrossed  ALREADY SENT — but gated on a SECOND, different toggle
 *                      (`lead_score_config.notifyOnSalesReady`), so an admin
 *                      could switch it off in Settings and keep receiving them.
 *   mention            ALREADY SENT — ignoring the policy, and addressed from a
 *                      member list that never filtered deactivated members.
 *   dealMoved          no dispatch site at all.
 *   taskOverdue        no dispatch site at all. The cron of that name fires
 *                      WORKFLOW RULES; it never told the task's owner anything.
 *
 * One gate, so a sixth event cannot be added with a fifth spelling of it.
 */
import { and, eq } from "drizzle-orm";
import { isEmailEnabled, isInAppEnabled, memberWantsEmail, memberWantsInApp } from "@shared/notifyPolicy";
import { escapeHtml } from "@shared/escapeHtml";
import { readableMentions } from "@shared/mentions";
import { theyWrote } from "@shared/enquiry";
import { notifications, users, workspaceMembers, workspaceSettings } from "../../drizzle/schema";
import { getDb } from "../db";
import { appUrl } from "../appUrl";
import { sendSystemEmail } from "../emailDelivery";
import { activeOwnerOrNull } from "../_core/activeMembers";

/**
 * Values of the `notifications.kind` enum.
 *
 * Typed rather than `string` because inventing a value fails at RUNTIME, not at
 * compile time — the `as never` insert class (d3aefe0, a278a39). Adding a kind
 * means a migration; this union is what makes forgetting that a type error.
 */
export type NotificationKind =
  | "mention" | "task_assigned" | "task_due" | "deal_won" | "deal_lost"
  | "renewal_due" | "churn_risk" | "approval_request" | "workflow_fired"
  | "system" | "email_reply" | "are_event";

export interface PolicyNotice {
  workspaceId: number;
  /** Recipient. Re-checked for active membership before anything is written. */
  userId: number | null | undefined;
  /** Key in @shared/notifyPolicy. */
  event: string;
  kind: NotificationKind;
  title: string;
  body?: string | null;
  relatedType?: string | null;
  relatedId?: number | null;
  /**
   * Extra veto, ANDed with the policy. For events that also carry an older,
   * separate switch of their own — see salesReadyCrossed.
   */
  alsoRequire?: boolean;
}

/**
 * Write one in-app notification if the workspace policy allows it.
 *
 * BEST-EFFORT AND NON-THROWING. Several call sites are public submit handlers
 * or unattended crons; a notification failing must never break the thing that
 * triggered it. Returns whether ANY channel dispatched (in-app row written
 * and/or email queued), so a caller (or a test) can tell "policy said no"
 * from "it worked".
 */
export async function notifyIfEnabled(notice: PolicyNotice): Promise<boolean> {
  try {
    return await notifyOrThrow(notice);
  } catch (e) {
    console.error(`[policyNotify] ${notice.event} failed:`, (e as Error).message);
    return false;
  }
}

/** The same, for a caller that tries again when it fails (services/handledOrRetried.ts): nothing is written before it throws. */
export async function notifyOrThrow(notice: PolicyNotice): Promise<boolean> {
  if (notice.alsoRequire === false) return false;

  const db = await getDb();
  if (!db) return false;

  /**
   * The recipient is re-resolved here rather than trusted from the caller.
   * Every call site should already have done it, but this function inserts a
   * row keyed on a user id, and a notification addressed to somebody who has
   * left is exactly the class be56c02 closed. One place that cannot get it
   * wrong beats five that must remember.
   */
  const userId = await activeOwnerOrNull(notice.workspaceId, notice.userId ?? null);
  if (!userId) return false;

  const [settings] = await db
    .select({ policy: workspaceSettings.notifyPolicy })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.workspaceId, notice.workspaceId))
    .limit(1);

  /**
   * The member's own switches, which can only NARROW the workspace policy —
   * ANDed under it, so muting is possible and un-muting is not. Absent
   * defers to the policy, which is what makes the old stored vocabulary
   * (`sequence_reply` and friends) harmless rather than an accidental mute.
   *
   * PER CHANNEL since 2026-08-12 (owner-approved): the page grew the second
   * column, so "in-app but no email" — and its mirror — are now real
   * states. A legacy boolean false still mutes both.
   */
  const [member] = await db
    .select({ prefs: workspaceMembers.notifPrefs })
    .from(workspaceMembers)
    .where(and(
      eq(workspaceMembers.workspaceId, notice.workspaceId),
      eq(workspaceMembers.userId, userId),
    ))
    .limit(1);

  const wantInApp = isInAppEnabled(settings?.policy, notice.event)
    && memberWantsInApp(member?.prefs, notice.event);
  const wantEmail = isEmailEnabled(settings?.policy, notice.event)
    && memberWantsEmail(member?.prefs, notice.event);
  if (!wantInApp && !wantEmail) return false;

  if (wantInApp) {
    await db.insert(notifications).values({
      workspaceId: notice.workspaceId,
      userId,
      kind: notice.kind,
      title: notice.title.slice(0, 240),
      body: notice.body ?? null,
      relatedType: notice.relatedType ?? null,
      relatedId: notice.relatedId ?? null,
    } as never);
  }

  /**
   * The email column — still fire-and-forget so SMTP latency and failures
   * never touch the caller. Historically it only ever sent after an in-app
   * row existed; with per-channel prefs a member may choose email-only, so
   * the ordering guarantee is now "in-app write, when wanted, happens
   * first", not "always precedes".
   */
  if (wantEmail) {
    void sendPolicyEmail(notice, userId).catch((e) =>
      console.error(`[policyNotify] ${notice.event} email failed:`, (e as Error).message),
    );
  }
  return true;
}

/**
 * Deliver the email half.
 *
 * Fire-and-forget from the caller's point of view: several dispatch sites are
 * public submit handlers and unattended crons, and SMTP is slow enough that
 * awaiting it would put a mail round-trip inside a prospect's form POST.
 *
 * Silently does nothing when the workspace has neither a System Sender nor
 * Email Delivery settings — `sendSystemEmail` returns `{ok:false}` rather than
 * throwing, which is the right shape here: email is opt-in infrastructure, not a requirement.
 */
async function sendPolicyEmail(notice: PolicyNotice, userId: number): Promise<void> {
  const db = await getDb();
  if (!db) return;

  /**
   * `workspace_members.notifEmail` is a personal notification address that may
   * differ from the login one; fall back to the account email. Both are read
   * through the membership row, so this cannot address somebody outside the
   * workspace even if a userId were wrong.
   */
  const [row] = await db
    .select({ notifEmail: workspaceMembers.notifEmail, loginEmail: users.email })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(and(
      eq(workspaceMembers.workspaceId, notice.workspaceId),
      eq(workspaceMembers.userId, userId),
    ))
    .limit(1);

  const to = (row?.notifEmail?.trim() || row?.loginEmail || "").trim();
  if (!to) return;

  /**
   * 🔒 EVERY INTERPOLATED VALUE IS ESCAPED. Titles and bodies carry prospect
   * names, note text and deal names — attacker-influenced strings on the public
   * capture paths. `textToHtml` in areEngine already had to learn this: a URL
   * with a double quote closed an attribute and everything after it parsed as
   * more attributes.
   */
  const title = escapeHtml(notice.title);
  // A prospect note's notice starts with the line the Inbox opens it by.
  const body = escapeHtml(readableMentions((notice.body ?? "").replace(/^\{"campaignId":[^\n]*\}\n/, "")).trim());
  // The Notifications tab, where the notice opens its record. "/notifications"
  // was never a page, so every alert email's link opened "not found".
  const link = appUrl("/v2/inbox?tab=notifications");

  // From the System Sender chosen in Settings, as invitations and reports are
  // (sweep 2026-12-12, item 34): this used the Email Delivery settings alone,
  // so a workspace with only a System Sender emailed no alerts at all.
  await sendSystemEmail(notice.workspaceId, {
    to,
    subject: notice.title.slice(0, 200),
    html:
      `<p><strong>${title}</strong></p>` +
      (body ? `<p>${body.replace(/\n/g, "<br>")}</p>` : "") +
      `<p><a href="${escapeHtml(link)}">Open in Velocity</a></p>` +
      `<p style="color:#6b7280;font-size:12px">You are receiving this because ` +
      `email is enabled for this event in Settings → Notifications.</p>`,
  });
}

export interface LeadRoutedNotice {
  workspaceId: number;
  ownerUserId: number | null | undefined;
  leadId: number | null | undefined;
  /** Display name of the person who submitted. */
  name: string;
  company?: string | null;
  /** `leads.source` — "webform", "landing:my-page", … */
  source: string;
  /** How it reached them, when "came in via <source>" isn't it. */
  how?: string;
  /** What they wrote, quoted in the notice: it said who, and never what they wanted (2027-01-01). */
  wrote?: string | null;
  /** False when nobody owns it and this goes to the workspace's own contact. */
  owned?: boolean;
}

/**
 * A form, landing page, website chat or routing rule gave a lead to somebody
 * who wasn't there — tell them.
 *
 * `kind` is "system" because the enum has no lead value; the deep link rides on
 * relatedType/relatedId, which is what the bell navigates on.
 */
export async function notifyLeadRouted(notice: LeadRoutedNotice): Promise<boolean> {
  if (!notice.leadId) return false;
  const who = notice.name.trim() || "Someone";
  const where = notice.company?.trim();
  return notifyIfEnabled({
    workspaceId: notice.workspaceId,
    userId: notice.ownerUserId,
    event: "newLeadRouted",
    kind: "system",
    title: notice.owned === false ? `New lead with no owner yet: ${who}` : `New lead routed to you: ${who}`,
    body: [
      `${who}${where ? ` from ${where}` : ""} ${notice.how ?? `came in via ${notice.source}`}${notice.owned === false ? ". Nobody owns this lead yet." : " and is now assigned to you."}`,
      theyWrote(notice.wrote),
    ].filter(Boolean).join(" "),
    relatedType: "lead",
    relatedId: notice.leadId,
  });
}
