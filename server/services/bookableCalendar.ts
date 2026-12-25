/**
 * bookableCalendar.ts — which of a member's connected calendars Velocity can
 * read live and put a meeting on.
 *
 * 🔴 WHY (2026-12-25). Connecting Microsoft 365 for OneDrive and calendar
 * viewing leaves a calendar_accounts row that only labels the synced events
 * (services/graphCalendarSync, oauthScope "msgraph"). It holds no way to
 * write: createCalendarAdapter treats it as a CalDAV calendar with no address,
 * and every call on it throws. The booking code took the member's first row,
 * whatever it was, so a member with both kinds had proposals emailed and then
 * refused when the prospect pressed Confirm, and times offered over meetings
 * the live read could not see.
 *
 * The rule is createCalendarAdapter's own: a mailbox connected through the
 * bridge, or a CalDAV calendar with its address and sign-in. Every place that
 * picks "the owner's calendar" picks it here, lowest id first, so the calendar
 * a time is checked against is the one the meeting goes on.
 */
import { and, asc, eq } from "drizzle-orm";
import { calendarAccounts, type CalendarAccount } from "../../drizzle/schema";
import type { getDb } from "../db";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

export type CalendarCredentials = Pick<CalendarAccount, "unipileAccountId" | "caldavUrl" | "caldavUsername" | "caldavPassword">;

/** Whether Velocity can read this calendar live and create events on it. */
export function canBookOn(acc: Partial<CalendarCredentials>): boolean {
  return !!acc.unipileAccountId || !!(acc.caldavUrl && acc.caldavUsername && acc.caldavPassword);
}

/** The first of these calendars that can be booked on, lowest id first. */
export function firstBookable<T extends Partial<CalendarCredentials> & { id: number }>(rows: T[]): T | null {
  return rows.filter(canBookOn).sort((a, b) => a.id - b.id)[0] ?? null;
}

/** The calendar a member's meetings are checked against and booked on, or null when they have none that can be. */
export async function bookableCalendarFor(db: Db, workspaceId: number, userId: number): Promise<CalendarAccount | null> {
  const rows = await db.select().from(calendarAccounts)
    .where(and(eq(calendarAccounts.workspaceId, workspaceId), eq(calendarAccounts.userId, userId)))
    .orderBy(asc(calendarAccounts.id));
  return firstBookable(rows);
}
