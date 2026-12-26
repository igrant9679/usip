/**
 * dealLastActivity.ts — when a deal was last touched, one rule for everyone
 * who asks: the Deal Autopilot, the report builder and the assistant's data
 * questions.
 *
 * `opportunities.lastActivityAt` is written only when a client's email reply is
 * matched to the deal, so on its own it says a deal with a call yesterday has
 * been quiet for months. The answer is the newer of that and the newest thing
 * logged on the deal. The app's own notes ("system") are nobody's activity, and
 * something logged for a future date hasn't happened yet.
 *
 * In SQL it is a join on a small summary, not a subquery per deal: the reports
 * group by it, and MySQL only accepts a grouped expression made of columns.
 */
import { and, eq, lte, max, ne, sql, type SQL } from "drizzle-orm";
import { activities, opportunities } from "../../drizzle/schema";
import type { getDb } from "../db";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

/** The rows of `activities` that count as someone touching a deal of this workspace. */
export const touchesOnDeals = (workspaceId: number, now = new Date()): SQL =>
  and(
    eq(activities.workspaceId, workspaceId),
    eq(activities.relatedType, "opportunity"),
    ne(activities.type, "system"),
    lte(activities.occurredAt, now),
  )!;

const TOUCHES = "deal_touches";
const touchedAt = sql`${sql.identifier(TOUCHES)}.${sql.identifier("touchedAt")}`;

/** One row per touched deal, to LEFT JOIN on `onDeal` wherever DEAL_LAST_ACTIVITY is read. */
export const dealTouches = (db: Db, workspaceId: number, now = new Date()) =>
  db.select({ relatedId: activities.relatedId, touchedAt: max(activities.occurredAt).as("touchedAt") })
    .from(activities)
    .where(touchesOnDeals(workspaceId, now))
    .groupBy(activities.relatedId)
    .as(TOUCHES);

export const onDeal: SQL = sql`${sql.identifier(TOUCHES)}.${sql.identifier("relatedId")} = ${opportunities.id}`;

/**
 * The newer of the two dates; null when neither is there. Read back as the
 * column is. No OR in it: a report groups by this, and MySQL must see that the
 * expression selected is the one grouped by.
 */
export const DEAL_LAST_ACTIVITY = sql<Date | null>`(case when ${opportunities.lastActivityAt} is null then ${touchedAt} when ${touchedAt} > ${opportunities.lastActivityAt} then ${touchedAt} else ${opportunities.lastActivityAt} end)`
  .mapWith(opportunities.lastActivityAt);
