/**
 * Check-ins somebody snoozed or deleted (owner, 2027-01-02).
 *
 * A check-in is worked out from how long nobody has been in touch, so there is
 * no record of one to delete. What is kept is that a company's is put away:
 *
 *   snoozed    until the day chosen
 *   deleted    until somebody is in touch with the company after that; when it
 *              goes quiet again then, that is another check-in
 *
 * For the whole workspace, as deleting a task is: a company has one check-in.
 * Its health score stays what it is.
 */
import { and, eq, inArray } from "drizzle-orm";
import { checkInHolds } from "../../drizzle/schema";
import type { getDb } from "../db";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
/** `until` null: deleted, so away until somebody is in touch. */
export type CheckInHold = { until: Date | null; byUserId: number | null };

const at = (d: Date | string) => new Date(d).getTime();

/** Is it still away? `lastTouchAt` is when anybody was last in touch, either way. */
export function stillAway(hold: { until: Date | string | null; heldAt: Date | string }, lastTouchAt: number | null, now = Date.now()): boolean {
  return hold.until ? at(hold.until) > now : lastTouchAt == null || lastTouchAt <= at(hold.heldAt);
}

/** Which of these companies' check-ins are put away. */
export async function checkInsAway(db: Db, workspaceId: number, companies: Array<{ accountId: number; lastTouchAt: number | null }>, now = Date.now()): Promise<Map<number, CheckInHold>> {
  const away = new Map<number, CheckInHold>();
  if (!companies.length) return away;
  const touched = new Map(companies.map((c) => [c.accountId, c.lastTouchAt]));
  const rows = await db.select().from(checkInHolds).where(and(eq(checkInHolds.workspaceId, workspaceId), inArray(checkInHolds.accountId, [...touched.keys()])));
  for (const r of rows) if (stillAway(r, touched.get(r.accountId) ?? null, now)) away.set(r.accountId, { until: r.until ? new Date(r.until) : null, byUserId: r.byUserId });
  return away;
}

/** Put one away: until a day, or with null until somebody is in touch. The last word counts. */
export async function putCheckInAway(db: Db, workspaceId: number, accountId: number, until: Date | null, byUserId: number): Promise<void> {
  const heldAt = new Date();
  await db.insert(checkInHolds).values({ workspaceId, accountId, until, heldAt, byUserId }).onDuplicateKeyUpdate({ set: { until, heldAt, byUserId } });
}

export async function bringCheckInBack(db: Db, workspaceId: number, accountId: number): Promise<void> {
  await db.delete(checkInHolds).where(and(eq(checkInHolds.workspaceId, workspaceId), eq(checkInHolds.accountId, accountId)));
}
