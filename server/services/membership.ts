/**
 * membership — a workspace that exists because of a membership (owner,
 * 2026-11-26; the contract and every sentence are in shared/membership.ts).
 *
 * THE TWO DOORS
 *   provisionMembership   the membership site sold one: make the workspace
 *                         and its owner (server/membershipApi.ts, signed).
 *   createOwnWorkspace    someone registered in the app and has no workspace:
 *                         make them one on the Trial plan, when that is open.
 *
 * AFTERWARDS (the site only)
 *   updateMembership      the plan changed, or the membership ended or came
 *                         back.
 *   membershipState       what Velocity holds for a membership.
 *   reissueActivation     a fresh first-sign-in link for an owner who has
 *                         not used theirs.
 *   correctOwnerAddress   the owner's address was typed wrong at the sale:
 *                         the membership moves to the right one, until they
 *                         have signed in.
 *
 * ONE SIGN-UP, ONE WORKSPACE. The link row is claimed FIRST, under the unique
 * key (source, externalId), and the workspace is made only by the request
 * that won the claim. A sign-up sent twice, or twice at once, finds the first
 * one's workspace; it never makes a second. A claim whose workspace could not
 * be made is deleted again, so a retry starts clean.
 *
 * WHAT THE SITE CAN REACH. Every function that takes an externalId looks the
 * workspace up through its link row, and only rows the site itself made
 * (source "meyousocial"). A workspace nobody signed up for through the site
 * (the operator's own, a client's) has no such row and cannot be renamed,
 * re-planned or archived from outside, whatever is sent.
 *
 * AN ENDED MEMBERSHIP archives its workspace with the archive that already
 * exists (_core/workspaceArchive): engines skip it, members below super_admin
 * are refused, nothing is deleted. The owner can still open it and read their
 * data but cannot restore it (admin.unarchiveWorkspace asks membershipEnded);
 * an active membership restores it.
 *
 * THE WORKSPACES MADE FROM IT share its plan's prospect data (owner,
 * 2026-12-29; services/allowanceSharing), so its plan changes theirs at once,
 * and they close and reopen with it.
 */
import crypto from "node:crypto";
import { and, eq, inArray, isNotNull, isNull, like, notExists, sql } from "drizzle-orm";
import { membershipLinks, users, workspaceMembers, workspaces } from "../../drizzle/schema";
import { getDb } from "../db";
import { affectedRowsOf, claimRow } from "../_core/claim";
import { insertIdOf } from "../_core/insertId";
import { invalidateArchivedWorkspaceCache } from "../_core/workspaceArchive";
import { recordAudit } from "../audit";
import { appUrl } from "../appUrl";
import {
  ACTIVATION_LINK_DAYS, SELF_SERVE_BLOCK_MESSAGE, SELF_SERVE_PLAN, SITE_SOURCE, defaultWorkspaceName,
  selfServeBlock, selfServeMode,
  type AddressInput, type MembershipSource, type MembershipStatus, type ProvisionInput, type SelfServeBlock, type UpdateInput,
} from "@shared/membership";
import type { MembershipPlan } from "@shared/prospectAllowance";
import { createWorkspace } from "./workspaceCreation";
import { allowanceAccountOf, closeSharingWorkspaces, reopenSharingWorkspaces } from "./allowanceSharing";
import { allowanceFor, membershipPlanOf, setMembershipPlan } from "./prospectAllowance";
import { isEmailVerificationPending } from "./accountEmailVerification";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

/** A failure the caller should say, with the HTTP status that fits it. */
export class MembershipError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
    this.name = "MembershipError";
  }
}

export type MembershipView = {
  externalId: string;
  workspaceId: number;
  workspaceName: string;
  plan: MembershipPlan | null;
  status: MembershipStatus;
  /** The address on the owner's Velocity account: the only place an activation link may be sent. */
  ownerEmail: string | null;
  /** True while the owner has not yet set a password: they still need the activation link. */
  activationPending: boolean;
  /** The owner's first-sign-in link while activationPending and the link is live; null otherwise. */
  activationUrl: string | null;
  signInUrl: string;
};

export type ProvisionResult = MembershipView & {
  /** False when this membership had its workspace already and nothing was made. */
  created: boolean;
  /** Whether the email belonged to a Velocity account already. */
  account: "new" | "existing";
};

const PENDING_METHODS = ["invite", "expired_invite"];

/** Someone who has never signed in: no password, and still marked as invited. */
function isPlaceholder(u: { passwordHash: string | null; loginMethod: string | null }): boolean {
  return !u.passwordHash && PENDING_METHODS.includes(u.loginMethod ?? "");
}

function activationUrlFor(token: string): string {
  return appUrl(`/invite/accept?token=${token}`);
}

function newInvite(): { token: string; expiresAt: Date } {
  return { token: crypto.randomBytes(32).toString("hex"), expiresAt: new Date(Date.now() + ACTIVATION_LINK_DAYS * 86_400_000) };
}

async function requireDb(): Promise<Db> {
  const db = await getDb();
  if (!db) throw new MembershipError(503, "unavailable", "The database is unavailable. Try again shortly.");
  return db;
}

async function linkOf(db: Db, source: MembershipSource, externalId: string) {
  const [row] = await db
    .select()
    .from(membershipLinks)
    .where(and(eq(membershipLinks.source, source), eq(membershipLinks.externalId, externalId)))
    .limit(1);
  return row ?? null;
}

/** The link of a membership the site made, with its workspace: 404 when there is none, 409 while it is still being made. */
async function siteLink(db: Db, externalId: string) {
  const link = await linkOf(db, SITE_SOURCE, externalId);
  if (!link) throw new MembershipError(404, "not_found", "No workspace was made for this membership. Provision it first.");
  if (!link.workspaceId) throw new MembershipError(409, "in_progress", "This membership's workspace is still being made. Try again in a few seconds.");
  return link;
}

/** What Velocity holds for a link, as the site reads it. A plan that cannot be read is said as null, never guessed. */
async function viewOf(db: Db, link: { externalId: string; workspaceId: number; userId: number; status: string }): Promise<MembershipView> {
  const [ws] = await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, link.workspaceId)).limit(1);
  const [owner] = await db.select({ email: users.email }).from(users).where(eq(users.id, link.userId)).limit(1);
  const [member] = await db
    .select({ inviteToken: workspaceMembers.inviteToken, inviteExpiresAt: workspaceMembers.inviteExpiresAt })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, link.workspaceId), eq(workspaceMembers.userId, link.userId)))
    .limit(1);
  let plan: MembershipPlan | null = null;
  try {
    plan = await membershipPlanOf(link.workspaceId);
  } catch (e) {
    console.error(`[membership] plan unreadable for workspace ${link.workspaceId}:`, e instanceof Error ? e.message : e);
  }
  const token = member?.inviteToken ?? null;
  const live = !!token && (!member?.inviteExpiresAt || member.inviteExpiresAt.getTime() > Date.now());
  return {
    externalId: link.externalId,
    workspaceId: link.workspaceId,
    workspaceName: ws?.name ?? "",
    plan,
    status: link.status === "ended" ? "ended" : "active",
    ownerEmail: owner?.email ?? null,
    activationPending: !!token,
    activationUrl: live && token ? activationUrlFor(token) : null,
    signInUrl: appUrl("/"),
  };
}

/**
 * The account an email belongs to: a real one when there is one, else a
 * placeholder someone's invitation made, else none. Email is not unique on
 * users, so a real account is preferred over a placeholder of the same address.
 */
async function accountFor(db: Db, email: string) {
  const rows = await db
    .select({
      id: users.id, passwordHash: users.passwordHash, loginMethod: users.loginMethod, name: users.name,
      emailVerifiedAt: users.emailVerifiedAt, emailVerifyTokenHash: users.emailVerifyTokenHash,
    })
    .from(users)
    .where(eq(users.email, email));
  rows.sort((a, b) => a.id - b.id);
  return rows.find((u) => !isPlaceholder(u)) ?? rows[0] ?? null;
}

/** The account that will own a membership's workspace: the address's own, else a placeholder made for it. */
async function ownerAccount(db: Db, email: string, name: string | null) {
  const found = await accountFor(db, email);
  if (found) return { account: found, isNew: false };
  try {
    const r = await db.insert(users).values({
      openId: `invite:${email}`,
      name: name ?? email.split("@")[0],
      email,
      loginMethod: "invite",
    });
    return { account: { id: insertIdOf(r), passwordHash: null, loginMethod: "invite", name, emailVerifiedAt: null, emailVerifyTokenHash: null }, isNew: true };
  } catch (e) {
    // Two sign-ups for one new address at once: the other made the row.
    const other = await accountFor(db, email);
    if (!other) throw e;
    return { account: other, isNew: true };
  }
}

/**
 * Whether this owner must open a link emailed to their address before the
 * workspace is theirs: someone who has never signed in, and someone who
 * registered the address but never confirmed it. Anyone can register an
 * address that is not theirs, so a paid workspace is not given to an
 * unconfirmed account until the link sent to the address has been opened.
 */
function mustActivate(u: { passwordHash: string | null; loginMethod: string | null; emailVerifiedAt: Date | null; emailVerifyTokenHash: string | null }): boolean {
  return isPlaceholder(u) || isEmailVerificationPending(u);
}

/** A lapsed invitation elsewhere marked this placeholder expired; it has a live link again. */
async function markInvited(db: Db, userId: number): Promise<void> {
  await db.update(users).set({ loginMethod: "invite" }).where(and(eq(users.id, userId), eq(users.loginMethod, "expired_invite")));
}

/**
 * Remove a placeholder nothing points at any more. Left behind, it would
 * refuse the person who really has that address when they register ("You've
 * been invited"), with no invitation to open. One statement, so a row that
 * gained a password, a membership or a sale in the meantime is kept.
 */
async function dropUnusedPlaceholder(db: Db, userId: number): Promise<void> {
  try {
    await db.delete(users).where(and(
      eq(users.id, userId),
      isNull(users.passwordHash),
      inArray(users.loginMethod, PENDING_METHODS),
      like(users.openId, "invite:%"),
      notExists(db.select({ one: sql`1` }).from(workspaceMembers).where(eq(workspaceMembers.userId, userId))),
      notExists(db.select({ one: sql`1` }).from(membershipLinks).where(eq(membershipLinks.userId, userId))),
    ));
  } catch (e) {
    console.error(`[membership] could not remove unused placeholder ${userId}:`, e instanceof Error ? e.message : e);
  }
}

/** Take the link row for this membership. True when this call made it; false when it was there already. */
async function claimLink(db: Db, source: MembershipSource, externalId: string, userId: number, email: string): Promise<boolean> {
  try {
    await db.insert(membershipLinks).values({ source, externalId, workspaceId: 0, userId, email, status: "active" });
    return true;
  } catch (e) {
    // The unique key refused it: another request has this membership.
    if (await linkOf(db, source, externalId)) return false;
    throw e;
  }
}

async function releaseClaim(db: Db, source: MembershipSource, externalId: string): Promise<void> {
  await db
    .delete(membershipLinks)
    .where(and(eq(membershipLinks.source, source), eq(membershipLinks.externalId, externalId), eq(membershipLinks.workspaceId, 0)));
}

/**
 * Make the workspace a claimed link is for, put it on its plan and point the
 * link at it. All three or none: a workspace with no plan is unmetered, so one
 * that was made but could not be finished is closed to everyone (its member
 * row removed, the workspace archived) before the claim is given back.
 */
async function makeLinkedWorkspace(
  db: Db,
  source: MembershipSource,
  externalId: string,
  plan: MembershipPlan,
  make: Omit<Parameters<typeof createWorkspace>[1], "allowance">,
): Promise<{ id: number; name: string }> {
  let made = 0;
  try {
    const workspace = await createWorkspace(db, { ...make, allowance: { kind: "own-plan" } });
    made = workspace.id;
    await setMembershipPlan(workspace.id, plan);
    await db
      .update(membershipLinks)
      .set({ workspaceId: workspace.id })
      .where(and(eq(membershipLinks.source, source), eq(membershipLinks.externalId, externalId)));
    return workspace;
  } catch (e) {
    console.error(`[${make.logTag}] failed${made ? ` after making workspace ${made}` : ""}:`, e instanceof Error ? e.message : e);
    if (made) {
      try {
        await db.delete(workspaceMembers).where(eq(workspaceMembers.workspaceId, made));
        await db.update(workspaces).set({ archivedAt: new Date() }).where(eq(workspaces.id, made));
        invalidateArchivedWorkspaceCache();
      } catch (closeErr) {
        console.error(`[${make.logTag}] could not close half-made workspace ${made}:`, closeErr instanceof Error ? closeErr.message : closeErr);
      }
    }
    await releaseClaim(db, source, externalId).catch(() => {});
    throw e;
  }
}

/**
 * The membership site sold a membership: make its workspace and its owner.
 * Sent again for the same externalId it changes nothing and answers with what
 * is there (`created: false`); a plan change goes through updateMembership.
 */
export async function provisionMembership(input: ProvisionInput): Promise<ProvisionResult> {
  const db = await requireDb();

  const found = await linkOf(db, SITE_SOURCE, input.externalId);
  if (found) {
    if (!found.workspaceId) throw new MembershipError(409, "in_progress", "This membership's workspace is still being made. Try again in a few seconds.");
    return { ...(await viewOf(db, found)), created: false, account: "existing" };
  }

  // The owner: their own account when the address has one, else a placeholder
  // that their activation link turns into an account (team.invite's shape).
  const { account, isNew: isNewAccount } = await ownerAccount(db, input.email, input.name);
  const userId = account.id;

  if (!(await claimLink(db, SITE_SOURCE, input.externalId, userId, input.email))) {
    const other = await linkOf(db, SITE_SOURCE, input.externalId);
    if (!other?.workspaceId) throw new MembershipError(409, "in_progress", "This membership's workspace is still being made. Try again in a few seconds.");
    return { ...(await viewOf(db, other)), created: false, account: "existing" };
  }

  const pending = mustActivate(account);
  const invite = pending ? newInvite() : null;
  let workspace: { id: number; name: string };
  try {
    workspace = await makeLinkedWorkspace(db, SITE_SOURCE, input.externalId, input.plan, {
      name: input.workspaceName ?? defaultWorkspaceName(input.name, input.email),
      owner: { userId, title: "Owner", invite },
      logTag: "membership.provision",
    });
  } catch {
    throw new MembershipError(500, "failed", "The workspace could not be made. Nothing was left open; send the sign-up again.");
  }
  if (pending) await markInvited(db, userId);

  await recordAudit({
    workspaceId: workspace.id,
    actorUserId: null,
    action: "create",
    entityType: "workspace",
    entityId: workspace.id,
    after: { via: "membership_site", externalId: input.externalId, plan: input.plan, ownerUserId: userId },
  });

  return {
    externalId: input.externalId,
    workspaceId: workspace.id,
    workspaceName: workspace.name,
    plan: input.plan,
    status: "active",
    ownerEmail: input.email,
    activationPending: pending,
    activationUrl: invite ? activationUrlFor(invite.token) : null,
    signInUrl: appUrl("/"),
    created: true,
    account: isNewAccount ? "new" : "existing",
  };
}

/** The plan changed, or the membership ended or came back. Changes only what was sent. */
export async function updateMembership(input: UpdateInput): Promise<MembershipView & { previous: { plan: string | null; status: MembershipStatus } }> {
  const db = await requireDb();
  const link = await siteLink(db, input.externalId);
  const before: { plan: string | null; status: MembershipStatus } = { plan: null, status: link.status === "ended" ? "ended" : "active" };

  if (input.plan) {
    const r = await setMembershipPlan(link.workspaceId, input.plan);
    before.plan = r.previous;
  } else {
    before.plan = await membershipPlanOf(link.workspaceId).catch(() => null);
  }

  if (input.status && input.status !== before.status) {
    if (input.status === "ended") {
      // Archive first, so "ended" is never recorded for a workspace still
      // running. Only a live workspace: one its owner archived keeps its date.
      // The write changes nothing a second time, so it needs no claim.
      await db.update(workspaces).set({ archivedAt: new Date() }).where(and(eq(workspaces.id, link.workspaceId), isNull(workspaces.archivedAt)));
      // The workspaces sharing its plan too, before "ended" is recorded: a
      // failure here is answered as one, and the site's retry finishes it.
      await auditSharing(await closeSharingWorkspaces(link.workspaceId), link.workspaceId, true);
      await claimRow(db.update(membershipLinks).set({ status: "ended", endedAt: new Date() })
        .where(and(eq(membershipLinks.id, link.id), eq(membershipLinks.status, "active"))));
    } else {
      // Restore only for the request that took the link out of "ended": a
      // workspace is un-archived because ITS membership came back, never
      // because an "active" arrived for one that was active all along and
      // that its owner had archived themselves.
      const won = await claimRow(db.update(membershipLinks).set({ status: "active", endedAt: null })
        .where(and(eq(membershipLinks.id, link.id), eq(membershipLinks.status, "ended"))));
      if (won) {
        await db.update(workspaces).set({ archivedAt: null }).where(eq(workspaces.id, link.workspaceId));
        await auditSharing(await reopenSharingWorkspaces(link.workspaceId), link.workspaceId, false);
      }
    }
    invalidateArchivedWorkspaceCache();
  }

  const after = await viewOf(db, { ...link, status: input.status ?? link.status });
  if (after.plan !== before.plan || after.status !== before.status) {
    await recordAudit({
      workspaceId: link.workspaceId,
      actorUserId: null,
      action: "update",
      entityType: "workspace",
      entityId: link.workspaceId,
      before,
      after: { via: "membership_site", externalId: input.externalId, plan: after.plan, status: after.status },
    });
  }
  return { ...after, previous: before };
}

/** Say in each workspace's own audit log why it closed or reopened: nobody in it did that. */
async function auditSharing(workspaceIds: number[], sharesWith: number, archived: boolean): Promise<void> {
  for (const id of workspaceIds) {
    await recordAudit({
      workspaceId: id,
      actorUserId: null,
      action: "update",
      entityType: "workspace",
      entityId: id,
      after: { via: "membership_site", archived, sharesPlanOfWorkspace: sharesWith },
    });
  }
}

/** What Velocity holds for a membership, with this month's prospect-data use. */
export async function membershipState(externalId: string): Promise<MembershipView & { usage: { used: number; limit: number; resetsOn: string } | null }> {
  const db = await requireDb();
  const link = await siteLink(db, externalId);
  const view = await viewOf(db, link);
  let usage: { used: number; limit: number; resetsOn: string } | null = null;
  try {
    const a = await allowanceFor(link.workspaceId);
    if (a.plan) usage = { used: a.used, limit: a.limit, resetsOn: a.resetsOn };
  } catch {
    // Unreadable is said as null, never as zero used.
  }
  return { ...view, usage };
}

/**
 * A fresh first-sign-in link for an owner who has not used theirs (it lapsed,
 * or the email was lost). The old link stops working. An owner who has
 * already set a password gets no link: they sign in, or use Forgot password.
 */
export async function reissueActivation(externalId: string): Promise<MembershipView> {
  const db = await requireDb();
  const link = await siteLink(db, externalId);
  const invite = newInvite();
  // Only a membership still waiting is given a new token: the token column is
  // what "not accepted yet" means, so it must never be set on an accepted one.
  const res = await db
    .update(workspaceMembers)
    .set({ inviteToken: invite.token, inviteExpiresAt: invite.expiresAt })
    .where(and(
      eq(workspaceMembers.workspaceId, link.workspaceId),
      eq(workspaceMembers.userId, link.userId),
      isNotNull(workspaceMembers.inviteToken),
    ));
  if (affectedRowsOf(res) > 0) await markInvited(db, link.userId);
  return viewOf(db, link);
}

/**
 * The owner's address was typed wrong at the sale (owner, 2026-12-14: "yes,
 * build the email address correction"). Until they have signed in, the
 * workspace moves to the account of the right address, as if the sale had
 * carried it: a new address gets a fresh first-sign-in link, and one with
 * a Velocity account gets the workspace at once.
 *
 * WHAT MAKES IT SAFE
 *   · Only while the owner's link is unused. Once they are in, the address is
 *     theirs, and they change it in their own profile.
 *   · It moves the MEMBERSHIP, never an account's address. Rewriting the
 *     address on the old account would hand whatever else waits there (an
 *     invitation to another workspace) to the new address.
 *   · The old link stops working in the same write: whoever holds the
 *     mistyped address may have received it.
 *   · The workspace, its link row and its owner change together or not at all.
 *
 * Sent again for the address it already has, it changes nothing and answers
 * with what is there (`changed: false`), so a lost answer can be asked for
 * again.
 */
export async function correctOwnerAddress(input: AddressInput): Promise<MembershipView & { changed: boolean }> {
  const db = await requireDb();
  const link = await siteLink(db, input.externalId);
  const [old] = await db.select({ email: users.email, name: users.name }).from(users).where(eq(users.id, link.userId)).limit(1);
  const oldEmail = (old?.email ?? link.email).toLowerCase();
  if (oldEmail === input.email) return { ...(await viewOf(db, link)), changed: false };

  const [member] = await db
    .select({ id: workspaceMembers.id, inviteToken: workspaceMembers.inviteToken })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, link.workspaceId), eq(workspaceMembers.userId, link.userId)))
    .limit(1);
  // 422, not 409: a 409 here means "busy, send it again", and this never will work.
  if (!member?.inviteToken) {
    throw new MembershipError(422, "already_activated", "The owner has already signed in to this workspace, so its address can't be corrected here. They change it in Velocity, in their profile.");
  }

  // A name the sale did not carry was taken from the old address: take it from the new one instead.
  const name = old?.name && old.name !== oldEmail.split("@")[0] ? old.name : null;
  const { account, isNew } = await ownerAccount(db, input.email, name);
  const pending = mustActivate(account);
  const invite = pending ? newInvite() : null;
  try {
    const [already] = await db
      .select({ id: workspaceMembers.id })
      .from(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, link.workspaceId), eq(workspaceMembers.userId, account.id)))
      .limit(1);
    if (already) throw new MembershipError(422, "already_member", "That address already belongs to someone in this workspace.");
    await db.transaction(async (tx) => {
      // The claim: lost when the owner signed in, or another correction landed, since the read above.
      const won = await claimRow(tx.update(workspaceMembers)
        .set({ userId: account.id, inviteToken: invite?.token ?? null, inviteExpiresAt: invite?.expiresAt ?? null })
        .where(and(eq(workspaceMembers.id, member.id), eq(workspaceMembers.userId, link.userId), isNotNull(workspaceMembers.inviteToken))));
      if (!won) throw new MembershipError(409, "in_progress", "This membership is being changed right now. Try again in a few seconds.");
      await tx.update(membershipLinks).set({ userId: account.id, email: input.email }).where(eq(membershipLinks.id, link.id));
      await tx.update(workspaces).set({ ownerUserId: account.id }).where(and(eq(workspaces.id, link.workspaceId), eq(workspaces.ownerUserId, link.userId)));
    });
  } catch (e) {
    if (isNew) await dropUnusedPlaceholder(db, account.id);
    throw e;
  }
  if (pending) await markInvited(db, account.id);
  await dropUnusedPlaceholder(db, link.userId);

  await recordAudit({
    workspaceId: link.workspaceId,
    actorUserId: null,
    action: "update",
    entityType: "workspace_member",
    entityId: member.id,
    before: { ownerEmail: oldEmail },
    after: { via: "membership_site", externalId: input.externalId, ownerEmail: input.email, ownerUserId: account.id },
  });
  return { ...(await viewOf(db, { ...link, userId: account.id })), changed: true };
}

/**
 * True when the membership this workspace runs on is over, so only a renewal
 * (or the platform owner) restores it: its own, or that of the workspace
 * whose plan it shares.
 */
export async function membershipEnded(workspaceId: number): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;
  const statusOf = (id: number) => db.select({ status: membershipLinks.status }).from(membershipLinks).where(eq(membershipLinks.workspaceId, id));
  let rows = await statusOf(workspaceId);
  if (rows.length === 0) {
    const { accountId } = await allowanceAccountOf(workspaceId);
    if (accountId !== workspaceId) rows = await statusOf(accountId);
  }
  return rows.length > 0 && rows.every((r) => r.status === "ended");
}

/**
 * True when this workspace was made for this person by a membership bought on
 * the site: it is their own workspace, and the link to it went to their
 * address. passwordAuth.claimableInvite asks, so that link still works when
 * other invitations are waiting on the same address. A failed read is "no":
 * the stricter rule applies.
 */
export async function isSiteMembership(workspaceId: number, userId: number): Promise<boolean> {
  try {
    const db = await getDb();
    if (!db) return false;
    const [row] = await db
      .select({ id: membershipLinks.id })
      .from(membershipLinks)
      .where(and(eq(membershipLinks.source, SITE_SOURCE), eq(membershipLinks.workspaceId, workspaceId), eq(membershipLinks.userId, userId)))
      .limit(1);
    return !!row;
  } catch (e) {
    console.error("[membership] isSiteMembership failed:", e instanceof Error ? e.message : e);
    return false;
  }
}

/** Whether the app would make this person a workspace right now, and why not when it would not. */
export async function selfServeStateFor(user: { id: number; emailVerifiedAt?: unknown; emailVerifyTokenHash?: unknown }): Promise<{ open: boolean; block: SelfServeBlock | null }> {
  const db = await requireDb();
  const mine = await db
    .select({ id: workspaceMembers.id })
    .from(workspaceMembers)
    // An accepted membership, deactivated or not, as ensureUserHasWorkspace
    // reads it: offboarding must not turn into a new workspace.
    .where(and(eq(workspaceMembers.userId, user.id), isNull(workspaceMembers.inviteToken)))
    .limit(1);
  const block = selfServeBlock({
    mode: selfServeMode(process.env),
    hasWorkspace: mine.length > 0,
    emailConfirmed: !isEmailVerificationPending(user),
  });
  return { open: block === null, block };
}

/**
 * The app's own door: someone registered here, confirmed their address and
 * has no workspace. Makes them one on the Trial plan. One per account: the
 * link row (source "app", the account's id) is the claim.
 */
export async function createOwnWorkspace(
  user: { id: number; email: string | null; name: string | null; emailVerifiedAt?: unknown; emailVerifyTokenHash?: unknown },
  name: string,
): Promise<{ id: number; name: string }> {
  const db = await requireDb();
  const { block } = await selfServeStateFor(user);
  if (block) throw new MembershipError(403, block, SELF_SERVE_BLOCK_MESSAGE[block]);

  const externalId = `user-${user.id}`;
  if (!(await claimLink(db, "app", externalId, user.id, user.email ?? ""))) {
    throw new MembershipError(409, "has_workspace", SELF_SERVE_BLOCK_MESSAGE.has_workspace);
  }
  let workspace: { id: number; name: string };
  try {
    workspace = await makeLinkedWorkspace(db, "app", externalId, SELF_SERVE_PLAN, {
      name,
      owner: { userId: user.id, title: "Owner" },
      logTag: "membership.selfServe",
    });
  } catch {
    throw new MembershipError(500, "failed", "The workspace could not be made. Nothing was left open; try again.");
  }
  await recordAudit({
    workspaceId: workspace.id,
    actorUserId: user.id,
    action: "create",
    entityType: "workspace",
    entityId: workspace.id,
    after: { via: "app_sign_up", plan: SELF_SERVE_PLAN },
  });
  return workspace;
}
