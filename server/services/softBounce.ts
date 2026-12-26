/**
 * softBounce.ts — when a temporary delivery failure blocks an address.
 *
 * 🔴 WHY (2026-12-25). A full mailbox, a server that was down or "try again
 * later" was treated as a dead address: the first one put the address on the
 * stop list for good and took the person out of their campaign. A temporary
 * failure is about that day, not the address.
 *
 * Now one is recorded on the email it happened to and nothing else. When
 * separate emails to the same address keep failing that way, nobody is reading
 * it, and it is blocked like any other bounce: SOFT_BOUNCE_LIMIT of them within
 * SOFT_BOUNCE_WINDOW_DAYS. Counted by email, not by notice: a mail system may
 * send several notices about one.
 */
import { and, count, eq, gte } from "drizzle-orm";
import { emailLog } from "../../drizzle/schema";
import type { getDb } from "../db";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

export const SOFT_BOUNCE_LIMIT = 3;
export const SOFT_BOUNCE_WINDOW_DAYS = 90;

/** Whether this address has failed often enough lately to stop trying. The failure being filed must already be on its email_log row. */
export async function softBouncesBlock(db: Db, workspaceId: number, email: string, at: Date): Promise<boolean> {
  const [r] = await db.select({ n: count() }).from(emailLog).where(and(
    eq(emailLog.workspaceId, workspaceId),
    eq(emailLog.toEmail, email),
    eq(emailLog.bounceType, "soft"),
    gte(emailLog.bouncedAt, new Date(at.getTime() - SOFT_BOUNCE_WINDOW_DAYS * 86_400_000)),
  ));
  return Number(r?.n ?? 0) >= SOFT_BOUNCE_LIMIT;
}
