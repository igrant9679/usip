/**
 * linkedinStep.ts — dispatching a campaign's LinkedIn steps.
 *
 * Until now `areEngine` skipped every non-email step with "Channel 'linkedin'
 * not wired — ARE engine v1 sends email only". That was honest but expensive:
 * on campaign 13, 57 of 126 steps were skipped, so a sequence designed as a
 * multi-channel cadence ran as email-only and roughly 45% of it never happened.
 *
 * ⚠️ EVERY send here goes through the LinkedIn activity gate (migration 0167).
 * That is the whole reason this is safe to wire now and was not before: the
 * gate holds the weekly invite ceiling, the shared per-account daily budget,
 * the spacing between actions and the working-hours window. Without it, adding
 * a second automated source of LinkedIn activity to an account that already
 * has Social Autopilot on it is how accounts get restricted.
 *
 * INVITE OR MESSAGE. You cannot message someone you are not connected to, so
 * the step's meaning depends on the relationship, not on the sequence:
 *   • no invitation on record  → send the connection request, or the message
 *                                when the two are connected already
 *   • invitation still pending → wait; the step fires when they accept
 *   • invitation accepted      → send the message
 *   • a colleague invited them → that connection is the colleague's: message
 *                                them only when this account is connected too,
 *                                else skip, as sequences do (nobody is asked
 *                                twice by one workspace)
 * The state comes from `unipile_invites`, which the accept webhook already
 * maintains, and from what is on file about the connection (alreadyConnected).
 */
import { and, asc, desc, eq, notExists, or, type SQL } from "drizzle-orm";
import {
  prospectLinkedinEnrichments,
  prospectQueue,
  unipileAccounts,
  unipileInvites,
  unipileMessages,
} from "../../../drizzle/schema";
import { getDb } from "../../db";
import { sendLinkedInInvitation, sendMessage } from "../../lib/unipile";
import { chatText } from "@shared/emailBody";
import { extractLinkedInIdentifier } from "../linkedinLookup";
import { checkLinkedInAction, recordLinkedInAction } from "../linkedin/activityGate";

/** LinkedIn caps a connection note well below any email body's length. */
export const INVITE_NOTE_MAX = 195;

/** A prospect with no LinkedIn URL yet — healable once enrichment finds one. */
export const HEALABLE_NO_LINKEDIN = "Prospect has no LinkedIn profile";

/** Why a step stops at someone a colleague's LinkedIn account has invited. */
export const ALREADY_INVITED_BY_COLLEAGUE = "A colleague has already invited them on LinkedIn, and this account isn't connected to them";

/**
 * How long a step waits for its connection request to be accepted (audit
 * 2026-10-20, A5). It used to wait for ever, and a step that never resolves
 * keeps its place in the dispatcher's queue for ever too.
 */
export const INVITE_ACCEPT_TIMEOUT_DAYS = 21;

export type LinkedInStepOutcome =
  | { kind: "sent"; via: "invite" | "message"; note: string }
  /** Terminal for this step. */
  | { kind: "skipped"; reason: string }
  | { kind: "failed"; reason: string }
  /**
   * Leave the row SCHEDULED and try again later. `stopChannel` means every
   * remaining LinkedIn step this tick would hit the same wall (throttled, or
   * no account connected), so the caller should stop rather than re-ask once
   * per queued step.
   */
  | { kind: "deferred"; reason: string; stopChannel: boolean };

/**
 * Trim a step body down to a connection note.
 *
 * ANY sentence boundary inside the limit wins, even an early one that spends
 * far less of the allowance. The first draft required the break to use at
 * least half the budget, on the reasoning that a 40-character note wastes 155
 * available characters — but that trades a visible "…" for a few more words,
 * and a trailing ellipsis in a connection request is exactly what an automated
 * request looks like to the person receiving it. A short complete thought
 * reads as a person being brief. The word-boundary fallback is only for copy
 * with no sentence break at all.
 *
 * No LLM call: the engine already paid for this copy, and generating a second
 * version here would put a model round-trip inside every LinkedIn step.
 */
export function toInviteNote(body: string, max = INVITE_NOTE_MAX): string {
  // Markup first: it would use up the room there is.
  const flat = chatText(body).replace(/\s+/g, " ").trim();
  if (!flat) return "";
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const lastStop = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  if (lastStop > 0) return cut.slice(0, lastStop + 1).trim();
  const lastSpace = cut.lastIndexOf(" ");
  return (lastSpace > max * 0.5 ? cut.slice(0, lastSpace) : cut).trim() + "…";
}

/**
 * Which LinkedIn account should carry this step: the campaign owner's own,
 * else any connected one in the workspace — or, with `ownerOnly`, the owner's
 * or none. Oldest first either way, so the choice does not depend on the
 * order the database happens to return rows in (audit 2026-10-20, O12).
 *
 * Owner-first matters for more than attribution — an invitation arrives from a
 * person, and a prospect researched by one rep receiving a request from
 * another is a worse first impression than the sequence is worth.
 */
export async function pickLinkedInAccount(
  workspaceId: number,
  ownerUserId: number | null,
  opts: { ownerOnly?: boolean } = {},
): Promise<{ unipileAccountId: string; userId: number | null } | null> {
  const db = await getDb();
  if (!db) return null;
  const accts = await db
    .select({ id: unipileAccounts.unipileAccountId, userId: unipileAccounts.userId })
    .from(unipileAccounts)
    .where(and(
      eq(unipileAccounts.workspaceId, workspaceId),
      eq(unipileAccounts.provider, "LINKEDIN"),
    ))
    .orderBy(asc(unipileAccounts.id));
  if (!accts.length) return null;
  const own = ownerUserId ? accts.find((a) => a.userId === ownerUserId) : undefined;
  const chosen = opts.ownerOnly ? own : own ?? accts[0];
  return chosen ? { unipileAccountId: chosen.id, userId: chosen.userId ?? null } : null;
}

/**
 * The invitations one LinkedIn account sent (2026-12-26). A connection is
 * between two people: the invitation a colleague's account sent, or its being
 * accepted, says nothing about this one. A rep who disconnects LinkedIn and
 * connects it again can come back under a new account id, so an invitation from
 * an account of theirs that is no longer connected is still theirs.
 */
export function invitesFrom(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  account: { unipileAccountId: string; userId: number | null },
): SQL {
  const mine = eq(unipileInvites.unipileAccountId, account.unipileAccountId);
  if (!account.userId) return mine;
  return or(mine, and(
    eq(unipileInvites.userId, account.userId),
    notExists(db.select({ id: unipileAccounts.id }).from(unipileAccounts).where(eq(unipileAccounts.unipileAccountId, unipileInvites.unipileAccountId))),
  ))!;
}

/**
 * Whether a stored LinkedIn network distance means a 1st-degree connection.
 * Unipile spells it FIRST_DEGREE, DISTANCE_1 or 1 depending on the endpoint.
 */
export function isFirstDegree(degree: string | number | null | undefined): boolean {
  const d = String(degree ?? "").trim().toUpperCase();
  return d === "1" || d === "1ST" || d === "FIRST" || d === "FIRST_DEGREE" || d === "DISTANCE_1";
}

/**
 * Whether this person is already a 1st-degree connection of the sending
 * account, from what Velocity has on record (audit 2026-10-20, O12): a DM
 * this account sent them (LinkedIn only lets you message a connection), or
 * a profile read through this account that said 1st degree. Asked before an
 * invite, which LinkedIn refuses for a connection and counts against the
 * account all the same. No call to LinkedIn: a profile view is an action too.
 * Campaigns ask it as well as sequences since 2026-12-25.
 */
export async function alreadyConnected(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  workspaceId: number,
  unipileAccountId: string,
  identifier: string,
  prospectId: number | null,
): Promise<boolean> {
  const [messaged] = await db
    .select({ id: unipileMessages.id })
    .from(unipileMessages)
    .where(and(
      eq(unipileMessages.workspaceId, workspaceId),
      eq(unipileMessages.unipileAccountId, unipileAccountId),
      eq(unipileMessages.direction, "outbound"),
      eq(unipileMessages.recipientProviderId, identifier),
    ))
    .limit(1);
  if (messaged) return true;
  const profiles = await db
    .select({ degree: prospectLinkedinEnrichments.linkedinConnectionDegree })
    .from(prospectLinkedinEnrichments)
    .where(and(
      eq(prospectLinkedinEnrichments.workspaceId, workspaceId),
      eq(prospectLinkedinEnrichments.linkedinSourceAccountId, unipileAccountId),
      prospectId != null
        ? or(eq(prospectLinkedinEnrichments.prospectId, prospectId), eq(prospectLinkedinEnrichments.linkedinProfileIdentifier, identifier))
        : eq(prospectLinkedinEnrichments.linkedinProfileIdentifier, identifier),
    ))
    .limit(5);
  return profiles.some((p) => isFirstDegree(p.degree));
}

/**
 * Send one LinkedIn step. Returns what happened; the caller owns the row
 * update, so this module never writes execution state.
 */
export async function dispatchLinkedInStep(input: {
  workspaceId: number;
  campaignId: number;
  campaignOwnerUserId: number | null;
  prospect: typeof prospectQueue.$inferSelect;
  /** The step's rendered copy. Subject is meaningless on this channel. */
  body: string;
  stepIndex: number;
}): Promise<LinkedInStepOutcome> {
  const db = await getDb();
  if (!db) return { kind: "deferred", reason: "Database unavailable", stopChannel: true };

  const identifier = input.prospect.linkedinUrl
    ? extractLinkedInIdentifier(input.prospect.linkedinUrl)
    : null;
  if (!identifier) {
    // Healable: enrichment adds LinkedIn URLs continuously, and the heal in
    // areEngine re-schedules these once one appears.
    return { kind: "failed", reason: HEALABLE_NO_LINKEDIN };
  }

  // The CAMPAIGN OWNER's account and nobody else's, as sequences do (audit
  // 2026-10-20, O12). This fell back to the workspace's oldest account when
  // the owner had none, so a rep's campaign invited people as a colleague.
  const account = await pickLinkedInAccount(input.workspaceId, input.campaignOwnerUserId, { ownerOnly: true });
  if (!account) {
    // A configuration gap, not a fact about this prospect — so the step waits
    // rather than dying, and every other LinkedIn step in this campaign would
    // hit it. The reason reaches the campaign log.
    return {
      kind: "deferred",
      reason: input.campaignOwnerUserId
        ? "The campaign owner has no LinkedIn account connected"
        : "The campaign has no owner to send as",
      stopChannel: true,
    };
  }

  // Where is this account with this person? The accept webhook maintains the
  // row. Its own invitation only: the newest from anyone was read, so once a
  // colleague's was accepted the step sent a message from an account that
  // isn't connected to them, and LinkedIn refused it (2026-12-26).
  const toThem = and(eq(unipileInvites.workspaceId, input.workspaceId), eq(unipileInvites.recipientProviderId, identifier));
  const [invite] = await db
    .select({ status: unipileInvites.status, sentAt: unipileInvites.sentAt })
    .from(unipileInvites)
    .where(and(toThem, invitesFrom(db, account)))
    .orderBy(desc(unipileInvites.sentAt))
    .limit(1);

  // Never invited from here, but connected before Velocity: LinkedIn refuses
  // that request and counts it against the account, so the step is the message.
  const wantsMessage = invite
    ? invite.status === "accepted"
    : await alreadyConnected(db, input.workspaceId, account.unipileAccountId, identifier, input.prospect.personProspectId ?? null);
  if (!invite && !wantsMessage) {
    const [colleague] = await db.select({ id: unipileInvites.id }).from(unipileInvites).where(toThem).limit(1);
    if (colleague) return { kind: "skipped", reason: ALREADY_INVITED_BY_COLLEAGUE };
  }
  if (invite && invite.status === "pending" && invite.sentAt
      && Date.now() - new Date(invite.sentAt).getTime() > INVITE_ACCEPT_TIMEOUT_DAYS * 86_400_000) {
    return { kind: "skipped", reason: `Connection request not accepted within ${INVITE_ACCEPT_TIMEOUT_DAYS} days` };
  }
  if (invite && invite.status !== "pending" && !wantsMessage) {
    return { kind: "skipped", reason: `Connection request ${invite.status}` };
  }
  if (invite && !wantsMessage) {
    // Pending. Re-inviting is a duplicate request and a real risk signal, and
    // messaging is impossible until they accept — so the step waits for them.
    return {
      kind: "deferred",
      reason: "Connection request still pending — this step fires when it is accepted",
      stopChannel: false,
    };
  }

  const kind = wantsMessage ? "message" as const : "invite" as const;

  /**
   * THE GATE. Weekly invite ceiling, shared daily budget across every action
   * type on this account, spacing, working hours, warm-up. A refusal defers
   * the step and stops the channel for this tick — the next step would get the
   * identical verdict.
   */
  const gate = await checkLinkedInAction({
    workspaceId: input.workspaceId,
    unipileAccountId: account.unipileAccountId,
    kind,
  });
  if (!gate.allowed) {
    return { kind: "deferred", reason: gate.message, stopChannel: true };
  }

  const name = [input.prospect.firstName, input.prospect.lastName].filter(Boolean).join(" ").trim()
    || input.prospect.email
    || identifier;

  try {
    if (kind === "invite") {
      const note = toInviteNote(input.body);
      await sendLinkedInInvitation({
        accountId: account.unipileAccountId,
        providerId: identifier,
        message: note,
      });
      await recordLinkedInAction({
        workspaceId: input.workspaceId,
        unipileAccountId: account.unipileAccountId,
        kind: "invite",
        source: "are_engine",
        targetIdentifier: identifier,
      });
      // Recorded so the accept webhook can find it, the next step knows the
      // state, and Social Autopilot does not invite the same person again.
      await db.insert(unipileInvites).values({
        workspaceId: input.workspaceId,
        userId: account.userId ?? 0,
        unipileAccountId: account.unipileAccountId,
        recipientProviderId: identifier,
        recipientName: name,
        message: note,
        status: "pending",
      } as never);
      return { kind: "sent", via: "invite", note };
    }

    const text = chatText(input.body).trim();
    if (!text) return { kind: "skipped", reason: "Step has no message body" };
    const sent = await sendMessage({
      accountId: account.unipileAccountId,
      attendeesIds: [identifier],
      text,
    });
    await recordLinkedInAction({
      workspaceId: input.workspaceId,
      unipileAccountId: account.unipileAccountId,
      kind: "message",
      source: "are_engine",
      targetIdentifier: identifier,
    });
    await db.insert(unipileMessages).values({
      workspaceId: input.workspaceId,
      unipileAccountId: account.unipileAccountId,
      provider: "linkedin",
      // `identifier` is a PUBLIC SLUG (extractLinkedInIdentifier), while the
      // inbound webhook stores a LinkedIn URN as senderProviderId — the two
      // namespaces never meet, so the recipientProviderId tier below cannot
      // match an ARE reply. Unipile's chat_id is the key that can, which is
      // why it is preferred here and the slug is only the fallback.
      chatId: sent.chatId || sent.id || identifier,
      messageId: sent.id || `are-${input.campaignId}-${input.stepIndex}-${identifier}`,
      direction: "outbound",
      recipientName: name,
      recipientProviderId: identifier,
      text,
    } as never);
    return { kind: "sent", via: "message", note: text };
  } catch (e) {
    const msg = (e as Error)?.message ?? String(e);
    // Provider failures are about this moment or this account, not about the
    // prospect — but they are not auto-healed, because a repeated invite is a
    // reputation cost rather than a retryable no-op.
    return { kind: "failed", reason: `LinkedIn ${kind} failed: ${msg}`.slice(0, 500) };
  }
}
