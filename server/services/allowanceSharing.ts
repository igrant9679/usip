/**
 * allowanceSharing — whose monthly prospect data a workspace uses (owner,
 * 2026-12-29: extra workspaces "share the first workspace's monthly amount").
 *
 * THE GAP THIS CLOSED. A plan's number belongs to one workspace, and a
 * workspace with no plan is unlimited: right for the platform owner's own.
 * But any super admin may make another workspace (workspace.create, one per
 * client), and it was made with no plan, so a Trial member's second workspace
 * had no limit at all.
 *
 * THE RULE. A workspace made by a member is linked to the workspace whose
 * amount it uses (workspace_shared_allowance, one row, written before anyone
 * can open it). The ACCOUNT of a workspace is
 *   1. itself, when it is on a plan of its own;
 *   2. else the account of the workspace it is linked to;
 *   3. else itself, on no plan: the platform owner's own, unlimited.
 * The plan is read through the link each time and never copied, so an
 * upgrade, a downgrade or a cleared plan reaches every workspace at once, and
 * making more workspaces never gets anyone more data.
 *
 * WHEN THE MEMBERSHIP ENDS its workspace is archived (services/membership).
 * The workspaces sharing its amount close with it, each marked `closedWith`,
 * and a renewal reopens exactly the marked ones: one its owner had archived
 * themselves stays archived. A workspace the platform owner put on a plan of
 * its own shares nothing and is left alone. Their super admin can still open
 * them, so shared data is stopped by the membership itself (membershipEnded),
 * not by the archive (owner, 2026-12-29).
 *
 * A FAILED READ IS NOT AN ANSWER: everything here throws when it cannot be
 * read, and services/prospectAllowance then grants nothing shared. The one
 * exception is a database without the table yet (a deploy whose migration has
 * not landed): with no table no link was ever written, so nobody is linked.
 */
import { and, eq, inArray, isNull } from "drizzle-orm";
import { membershipLinks, workspaceSettings, workspaceSharedAllowance, workspaces } from "../../drizzle/schema";
import { getDb } from "../db";
import { affectedRowsOf } from "../_core/claim";
import { driverErrorOf } from "../_core/dbErrorText";
import { isMembershipPlan, type MembershipPlan } from "@shared/prospectAllowance";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

/** The stored plan holds a value no setter writes: read as unknown, never as "no plan". */
export class UnknownPlanError extends Error {
  constructor(workspaceId: number, value: string) {
    super(`workspace ${workspaceId} has membershipPlan "${value.slice(0, 40)}", which is not a plan`);
    this.name = "UnknownPlanError";
  }
}

/** Whose monthly amount a workspace uses, and the plan that sets it (null = unlimited, uncounted). */
export type AllowanceAccount = { accountId: number; plan: MembershipPlan | null };

/** What a read of the link table answers, or `none` while the table does not exist yet. Any other failure throws. */
async function whenTableExists<T>(read: () => PromiseLike<T>, none: T): Promise<T> {
  try {
    return await read();
  } catch (e) {
    if (driverErrorOf(e)?.code === "ER_NO_SUCH_TABLE") return none;
    throw e;
  }
}

/** The plan stored on this workspace itself, or null. Throws when it cannot be read or is not a plan. */
async function ownPlanOf(db: Db, workspaceId: number): Promise<MembershipPlan | null> {
  // Read by itself: a select naming a column the table does not have yet
  // (before migration 0444 lands) fails whole, and that failure must stay here.
  const [row] = await db
    .select({ plan: workspaceSettings.membershipPlan })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.workspaceId, workspaceId))
    .limit(1);
  const v = row?.plan;
  if (v == null || v === "") return null;
  if (isMembershipPlan(v)) return v;
  throw new UnknownPlanError(workspaceId, String(v));
}

async function linkedTo(db: Db, workspaceId: number): Promise<number | null> {
  const rows = await whenTableExists(
    () => db
      .select({ sharesWith: workspaceSharedAllowance.sharesWith })
      .from(workspaceSharedAllowance)
      .where(eq(workspaceSharedAllowance.workspaceId, workspaceId))
      .limit(1),
    [],
  );
  return rows[0]?.sharesWith ?? null;
}

/**
 * The account of a workspace (the rule above). No database configured reads
 * as no plan: nothing can be stored or counted without one.
 */
export async function allowanceAccountOf(workspaceId: number): Promise<AllowanceAccount> {
  const db = workspaceId ? await getDb() : null;
  if (!db) return { accountId: workspaceId, plan: null };
  const seen = new Set<number>();
  let at = workspaceId;
  for (;;) {
    // Links only ever point at a workspace that was there first, so a loop is
    // a row somebody wrote by hand: unknown, never unlimited.
    if (seen.has(at)) throw new Error(`the shared prospect data of workspace ${workspaceId} goes round in a circle at ${at}`);
    seen.add(at);
    const plan = await ownPlanOf(db, at);
    if (plan) return { accountId: at, plan };
    const next = await linkedTo(db, at);
    if (!next) break;
    at = next;
  }
  if (at !== workspaceId) {
    // On no plan because the platform owner's own workspace made it: unlimited
    // too. But only while that workspace is there: a row that is gone also
    // reads as "no plan", and must not turn into no limit.
    const [w] = await db.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, at)).limit(1);
    if (!w) throw new Error(`workspace ${workspaceId} shares the prospect data of workspace ${at}, which does not exist`);
  }
  return { accountId: at, plan: null };
}

/**
 * True when the membership this workspace runs on is over: its own, or that
 * of the workspace whose amount it shares. Until it is renewed nothing shared
 * is used here (services/prospectAllowance.holdAllowance and
 * prospectSources/registry.eligibleFor ask this), nobody but the platform
 * owner restores it, no workspace is made from it, and nothing in it can be
 * changed (services/endedMembership). False for a workspace no membership is
 * behind. `accountId`: the account, when the caller has just read it. Throws
 * when it cannot be read.
 */
export async function membershipEnded(workspaceId: number, accountId?: number): Promise<boolean> {
  return (await endedMembershipOf(workspaceId, accountId)) !== null;
}

/** The ended membership behind a workspace: when it ended, and whose it was. */
export type EndedMembership = { endedAt: Date; userId: number };

/** The ended membership behind a workspace (membershipEnded above), or null. Throws when it cannot be read. */
export async function endedMembershipOf(workspaceId: number, accountId?: number): Promise<EndedMembership | null> {
  const db = await getDb();
  if (!db) return null;
  const linksOf = (id: number) => db
    .select({ status: membershipLinks.status, endedAt: membershipLinks.endedAt, updatedAt: membershipLinks.updatedAt, userId: membershipLinks.userId })
    .from(membershipLinks)
    .where(eq(membershipLinks.workspaceId, id));
  let rows = await linksOf(workspaceId);
  if (rows.length === 0) {
    const account = accountId ?? (await allowanceAccountOf(workspaceId)).accountId;
    if (account !== workspaceId) rows = await linksOf(account);
  }
  if (rows.length === 0 || rows.some((r) => r.status !== "ended")) return null;
  // With several, the workspace was paid for until the last of them ended.
  return rows
    .map((r) => ({ endedAt: new Date(r.endedAt ?? r.updatedAt), userId: r.userId }))
    .reduce((a, b) => (b.endedAt > a.endedAt ? b : a));
}

/** The workspace whose amount this one uses when it is on no plan of its own, or null for one that is linked to none. */
export async function sharesWhenOnNoPlan(workspaceId: number): Promise<number | null> {
  const db = await getDb();
  if (!db) return null;
  const next = await linkedTo(db, workspaceId);
  return next ? (await allowanceAccountOf(next)).accountId : null;
}

/** Every other workspace that uses this account's amount: linked to it, or to one that is, and on no plan of its own. */
export async function workspacesSharing(accountId: number): Promise<number[]> {
  const db = await getDb();
  if (!db || !accountId) return [];
  const found = new Set<number>();
  let from = [accountId];
  while (from.length > 0) {
    const links = await whenTableExists(
      () => db
        .select({ workspaceId: workspaceSharedAllowance.workspaceId })
        .from(workspaceSharedAllowance)
        .where(inArray(workspaceSharedAllowance.sharesWith, from)),
      [],
    );
    const next = links.map((l) => l.workspaceId).filter((id) => id !== accountId && !found.has(id));
    if (next.length === 0) break;
    const onTheirOwn = new Set(
      (await db
        .select({ workspaceId: workspaceSettings.workspaceId, plan: workspaceSettings.membershipPlan })
        .from(workspaceSettings)
        .where(inArray(workspaceSettings.workspaceId, next)))
        .filter((s) => !!s.plan)
        .map((s) => s.workspaceId),
    );
    from = next.filter((id) => !onTheirOwn.has(id));
    for (const id of from) found.add(id);
  }
  return Array.from(found);
}

/** Link a workspace just made to the one whose amount it uses. Throws when it cannot be written: its maker must then not open it. */
export async function linkSharedAllowance(db: Db, input: { workspaceId: number; sharesWith: number }): Promise<void> {
  await db.insert(workspaceSharedAllowance).values(input);
}

/**
 * The membership behind `accountId` ended: archive every workspace sharing
 * its amount, and mark the ones this archived. Returns them. Archived first,
 * then marked: cut off in between, a workspace is closed without a mark (its
 * owner restores it after the renewal), never marked and still running.
 */
export async function closeSharingWorkspaces(accountId: number): Promise<number[]> {
  const db = await getDb();
  if (!db) return [];
  const closed: number[] = [];
  for (const id of await workspacesSharing(accountId)) {
    const res = await db.update(workspaces).set({ archivedAt: new Date() }).where(and(eq(workspaces.id, id), isNull(workspaces.archivedAt)));
    if (affectedRowsOf(res) === 0) continue; // its owner had archived it: not ours to reopen
    await db.update(workspaceSharedAllowance).set({ closedWith: accountId }).where(eq(workspaceSharedAllowance.workspaceId, id));
    closed.push(id);
  }
  return closed;
}

/** That membership is active again: reopen the workspaces its ending closed, and only those. Returns them. */
export async function reopenSharingWorkspaces(accountId: number): Promise<number[]> {
  const db = await getDb();
  if (!db) return [];
  const marked = await whenTableExists(
    () => db
      .select({ workspaceId: workspaceSharedAllowance.workspaceId })
      .from(workspaceSharedAllowance)
      .where(eq(workspaceSharedAllowance.closedWith, accountId)),
    [],
  );
  const ids = marked.map((m) => m.workspaceId);
  for (const id of ids) {
    await db.update(workspaces).set({ archivedAt: null }).where(eq(workspaces.id, id));
    await forgetClosedWith(id);
  }
  return ids;
}

/** A workspace was restored by hand: a later renewal has nothing to reopen here, even if its owner archives it again. */
export async function forgetClosedWith(workspaceId: number): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await whenTableExists<unknown>(
    () => db.update(workspaceSharedAllowance).set({ closedWith: null }).where(eq(workspaceSharedAllowance.workspaceId, workspaceId)),
    null,
  );
}
