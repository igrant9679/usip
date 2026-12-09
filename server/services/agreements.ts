/**
 * Agreements (MissionForge review section 4, step 6): NDA and contract
 * records on a company or deal, with sent, signed, start and end dates; a
 * light e-sign page (the signer reads the text, types their name and ticks
 * that they agree); and reminders to the owner, in Velocity only, 10 days
 * after one was sent and not signed and 30 days before a signed one ends.
 * Nothing here emails the other side: the owner copies the signing link and
 * sends it the way they choose.
 */
import crypto from "crypto";
import { and, eq, inArray, isNotNull, isNull, lte } from "drizzle-orm";
import { agreements, notifications } from "../../drizzle/schema";
import type { getDb } from "../db";
import { getDb as getDbFn } from "../db";
import { activeOwnerOrNull, workspaceNotifyUserId } from "../_core/activeMembers";
import { archivedWorkspaceIds } from "../_core/workspaceArchive";
import { affectedRowsOf as affected } from "../_core/claim";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

export const AGREEMENT_KINDS = ["nda", "msa", "sow", "contract", "other"] as const;
export const AGREEMENT_STATUSES = ["draft", "sent", "signed", "expired", "cancelled"] as const;
export const UNSIGNED_REMIND_DAYS = 10;
export const EXPIRY_REMIND_DAYS = 30;
const DAY = 86_400_000;

export function newSigningToken(): string {
  return crypto.randomBytes(24).toString("base64url");
}

/** Who hears about an agreement: its owner while they are a member, else the workspace's standing recipient. */
async function recipientFor(a: { workspaceId: number; ownerUserId: number | null }): Promise<number | null> {
  return (await activeOwnerOrNull(a.workspaceId, a.ownerUserId)) ?? (await workspaceNotifyUserId(a.workspaceId));
}

async function notify(db: Db, a: typeof agreements.$inferSelect, title: string, body: string): Promise<boolean> {
  const userId = await recipientFor(a);
  if (!userId) return false;
  await db.insert(notifications).values({
    workspaceId: a.workspaceId, userId, kind: "system", title: title.slice(0, 240), body, relatedType: "agreement", relatedId: a.id,
  } as never);
  return true;
}

/**
 * One workspace's reminders. Each is sent once (the column records it), and
 * the update names the empty column so two runs can't both send it.
 */
export async function runAgreementReminders(db: Db, workspaceId: number, now = new Date()): Promise<{ unsigned: number; expiring: number; expired: number }> {
  const out = { unsigned: 0, expiring: 0, expired: 0 };
  // Sent and not signed for 10 days.
  const stale = await db.select().from(agreements).where(and(
    eq(agreements.workspaceId, workspaceId), eq(agreements.status, "sent"), isNull(agreements.remindedUnsignedAt),
    lte(agreements.sentAt, new Date(now.getTime() - UNSIGNED_REMIND_DAYS * DAY)),
  ));
  for (const a of stale) {
    const r = await db.update(agreements).set({ remindedUnsignedAt: now } as never)
      .where(and(eq(agreements.id, a.id), eq(agreements.workspaceId, workspaceId), eq(agreements.status, "sent"), isNull(agreements.remindedUnsignedAt)));
    if (!affected(r)) continue;
    if (await notify(db, a, `Not signed yet: ${a.title}`, `Sent ${UNSIGNED_REMIND_DAYS}+ days ago and not signed. Follow up, or resend the signing link.`)) out.unsigned++;
  }
  // Signed and ending within 30 days.
  const ending = await db.select().from(agreements).where(and(
    eq(agreements.workspaceId, workspaceId), eq(agreements.status, "signed"), isNull(agreements.remindedExpiryAt), isNotNull(agreements.endDate),
    lte(agreements.endDate, new Date(now.getTime() + EXPIRY_REMIND_DAYS * DAY)),
  ));
  for (const a of ending) {
    const r = await db.update(agreements).set({ remindedExpiryAt: now } as never)
      .where(and(eq(agreements.id, a.id), eq(agreements.workspaceId, workspaceId), eq(agreements.status, "signed"), isNull(agreements.remindedExpiryAt)));
    if (!affected(r)) continue;
    const ends = a.endDate ? new Date(a.endDate).toISOString().slice(0, 10) : "soon";
    if (await notify(db, a, `Ending ${ends}: ${a.title}`, `This agreement ends on ${ends}. Renew it, or let it end.`)) out.expiring++;
  }
  // Signed and past the end date.
  const r = await db.update(agreements).set({ status: "expired" } as never).where(and(
    eq(agreements.workspaceId, workspaceId), eq(agreements.status, "signed"), isNotNull(agreements.endDate), lte(agreements.endDate, now),
  ));
  out.expired = affected(r);
  return out;
}

/** Every live workspace with an agreement to watch. Daily. */
export async function runAgreementRemindersAllWorkspaces(now = new Date()): Promise<number> {
  const db = await getDbFn();
  if (!db) return 0;
  const rows = await db.select({ workspaceId: agreements.workspaceId }).from(agreements)
    .where(inArray(agreements.status, ["sent", "signed"]));
  const archivedWs = await archivedWorkspaceIds();
  let n = 0;
  for (const workspaceId of new Set(rows.map((r) => r.workspaceId))) {
    if (archivedWs.has(workspaceId)) continue; // archived workspaces are frozen
    const r = await runAgreementReminders(db, workspaceId, now).catch(() => null);
    if (r) n += r.unsigned + r.expiring;
  }
  return n;
}
