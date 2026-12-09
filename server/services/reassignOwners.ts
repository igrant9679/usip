/**
 * Assign owners to the "no owner" lists on Data Health, Missing basics:
 * companies with no owner and open deals with no owner (none, or someone who
 * has left). One person takes them all, or they are shared out evenly in
 * turn. Follow-up to MissionForge step 6 (owner, 2026-12-09).
 *
 * The list is worked out again on the server at the moment of assigning, and
 * each update only touches a row that still has no owner, so a record someone
 * claimed in the meantime keeps its owner. Assignees must be active members
 * who have accepted their invite. Nobody is notified: a bulk run would send
 * hundreds of messages.
 */
import { and, eq, inArray, isNull, notInArray, or } from "drizzle-orm";
import { accounts, opportunities, workspaceMembers } from "../../drizzle/schema";
import type { getDb } from "../db";
import { stageIndexFor } from "../_core/stageSemantics";
import { affectedRowsOf } from "../_core/claim";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
export type OwnerlessKind = "companies" | "deals";
export const REASSIGN_CAP = 5000;
const CHUNK = 500;

/** Records shared out in turn: the first to the first person, the second to the second, and round again. */
export function shareOut(ids: number[], userIds: number[]): Map<number, number[]> {
  const out = new Map<number, number[]>(userIds.map((u) => [u, []]));
  ids.forEach((id, i) => out.get(userIds[i % userIds.length])!.push(id));
  return out;
}

async function activeMembers(db: Db, workspaceId: number) {
  return db.select({ userId: workspaceMembers.userId, inviteToken: workspaceMembers.inviteToken }).from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), isNull(workspaceMembers.deactivatedAt)));
}

/** The ids on the list right now, oldest first, and who counts as an owner. */
export async function ownerlessIds(db: Db, workspaceId: number, kind: OwnerlessKind): Promise<{ ids: number[]; active: number[] }> {
  const active = (await activeMembers(db, workspaceId)).map((m) => m.userId);
  const set = new Set(active);
  const noOwner = (uid: number | null) => uid == null || !set.has(uid);
  if (kind === "companies") {
    const rows = await db.select({ id: accounts.id, ownerUserId: accounts.ownerUserId }).from(accounts)
      .where(and(eq(accounts.workspaceId, workspaceId), isNull(accounts.archivedAt))).limit(20000);
    return { ids: rows.filter((r) => noOwner(r.ownerUserId)).map((r) => r.id).sort((a, b) => a - b), active };
  }
  const [rows, stages] = await Promise.all([
    db.select({ id: opportunities.id, ownerUserId: opportunities.ownerUserId, stage: opportunities.stage }).from(opportunities)
      .where(eq(opportunities.workspaceId, workspaceId)).limit(20000),
    stageIndexFor(db, workspaceId),
  ]);
  return { ids: rows.filter((r) => !stages.isClosed(r.stage) && noOwner(r.ownerUserId)).map((r) => r.id).sort((a, b) => a - b), active };
}

export class ReassignError extends Error {}

export type ReassignResult = { assigned: number; perPerson: Record<number, number>; left: number; skipped: number };

export async function reassignOwners(db: Db, workspaceId: number, kind: OwnerlessKind, userIds: number[]): Promise<ReassignResult> {
  const wanted = userIds.filter((u, i) => userIds.indexOf(u) === i);
  if (!wanted.length) throw new ReassignError("Choose at least one person.");
  const members = await activeMembers(db, workspaceId);
  const ok = new Set(members.filter((m) => m.inviteToken == null).map((m) => m.userId));
  const bad = wanted.filter((u) => !ok.has(u));
  if (bad.length) throw new ReassignError("Everyone you choose must be an active member of this workspace who has accepted their invite.");

  const { ids, active } = await ownerlessIds(db, workspaceId, kind);
  const batch = ids.slice(0, REASSIGN_CAP);
  const table = kind === "companies" ? accounts : opportunities;
  const perPerson: Record<number, number> = {};
  let assigned = 0;
  for (const [userId, mine] of shareOut(batch, wanted)) {
    perPerson[userId] = 0;
    for (let i = 0; i < mine.length; i += CHUNK) {
      const chunk = mine.slice(i, i + CHUNK);
      // Still no owner: unset, or someone not active. A row claimed since the list was read keeps its owner.
      const stillOwnerless = active.length ? or(isNull(table.ownerUserId), notInArray(table.ownerUserId, active)) : undefined;
      const res = await db.update(table).set({ ownerUserId: userId } as never)
        .where(and(eq(table.workspaceId, workspaceId), inArray(table.id, chunk), stillOwnerless));
      const n = affectedRowsOf(res);
      perPerson[userId] += n;
      assigned += n;
    }
  }
  return { assigned, perPerson, left: ids.length - batch.length, skipped: batch.length - assigned };
}
