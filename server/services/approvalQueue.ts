/** What is waiting for an answer, for the autopilots that stop at a full list (@shared/approvalQueue). */
import { and, eq, isNull, sql } from "drizzle-orm";
import { meetings, tasks } from "../../drizzle/schema";
import type { getDb } from "../db";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

/** The autopilot's own proposals. One with an agreed time waits for nobody's answer. */
export async function proposalsWaiting(db: Db, workspaceId: number): Promise<number> {
  const [row] = await db.select({ n: sql<number>`count(*)` }).from(meetings)
    .where(and(eq(meetings.workspaceId, workspaceId), eq(meetings.source, "ai"), eq(meetings.status, "proposed"), isNull(meetings.scheduledAt)));
  return Number(row?.n ?? 0);
}

/** Every AI-drafted task awaiting approval: they share one list, whichever autopilot wrote them. */
export async function taskDraftsWaiting(db: Db, workspaceId: number): Promise<number> {
  const [row] = await db.select({ n: sql<number>`count(*)` }).from(tasks)
    .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.source, "ai"), eq(tasks.status, "draft")));
  return Number(row?.n ?? 0);
}
