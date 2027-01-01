/**
 * mailboxChoice.ts — which mailbox an email leaves from, outside the campaign
 * pool (sweep 2026-12-12, items 22 and 23).
 *
 * Contact, lead and bulk emails took the workspace's first mailbox with no
 * filter: one an admin had switched off, or the personal Microsoft mailbox of
 * a colleague. Proposals and meeting emails filtered "switched off" but could
 * still take a colleague's. And "Set as default" was saved and read by nothing.
 *
 * One order, for every one of them:
 *   1. the mailbox the caller named, if it may be used;
 *   2. the sender's own mailbox (the one they signed in to with Microsoft);
 *   3. the workspace's default mailbox;
 *   4. its oldest other workspace mailbox.
 * Never one that is switched off, never a colleague's. A workspace mailbox
 * that can't sign in (services/mailboxHealth) goes to the back of the line.
 *
 * Campaign email doesn't ask here: it is spread across the pool
 * (emailDelivery.choosePoolAccount).
 */
import { and, asc, desc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { campaigns, sendingAccounts, unipileAccounts } from "../../drizzle/schema";
import type { getDb } from "../db";
import type { SendEmailInput } from "../emailAdapter";
import { isMailboxResting, mailboxFaultOf } from "./mailboxHealth";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
export type Mailbox = typeof sendingAccounts.$inferSelect;

/** This person's own switched-on mailboxes in this workspace, the oldest first. */
export async function ownMailboxes(db: Db, workspaceId: number, userId: number | null | undefined): Promise<Mailbox[]> {
  if (!userId) return [];
  const rows = await db
    .select({ sa: sendingAccounts })
    .from(sendingAccounts)
    .innerJoin(unipileAccounts, eq(sendingAccounts.unipileAccountId, unipileAccounts.unipileAccountId))
    .where(and(
      eq(sendingAccounts.workspaceId, workspaceId),
      // Their account in THIS workspace (audit 2026-10-20, O33), not one they
      // connected in another.
      eq(unipileAccounts.workspaceId, workspaceId),
      eq(unipileAccounts.userId, userId),
      isNotNull(sendingAccounts.unipileAccountId),
      eq(sendingAccounts.enabled, true),
    ))
    .orderBy(asc(sendingAccounts.id));
  return rows.map((r) => r.sa);
}

/** The one of them an email takes when nobody chose, or null. */
export async function ownMailbox(db: Db, workspaceId: number, userId: number | null | undefined): Promise<Mailbox | null> {
  return (await ownMailboxes(db, workspaceId, userId))[0] ?? null;
}

/**
 * The sender chosen on the newest live or scheduled campaign that uses this
 * sequence, or null when none does. Its emails go from that sender first
 * (routers/sequences pickAccountForSequenceDraft).
 */
export async function sequenceCampaignSender(db: Db, workspaceId: number, sequenceId: number) {
  const [camp] = await db
    .select({
      senderType: campaigns.senderType,
      sendingAccountId: campaigns.sendingAccountId,
      senderPoolId: campaigns.senderPoolId,
    })
    .from(campaigns)
    .where(
      and(
        eq(campaigns.workspaceId, workspaceId),
        eq(campaigns.sequenceId, sequenceId),
        inArray(campaigns.status, ["live", "scheduled"]),
      ),
    )
    .orderBy(desc(campaigns.id))
    .limit(1);
  return camp ?? null;
}

const rank = (a: Mailbox) => (isMailboxResting(a) ? 2 : 0) + (a.isDefault ? 0 : 1);
const inOrder = (rows: Mailbox[]) => [...rows].sort((a, b) => rank(a) - rank(b) || a.id - b.id);

/** The workspace's switched-on mailboxes, in the order an email takes them: the default, then the oldest; ones that can't sign in last. */
export async function sharedMailboxes(db: Db, workspaceId: number): Promise<Mailbox[]> {
  const rows: Mailbox[] = await db
    .select()
    .from(sendingAccounts)
    .where(and(eq(sendingAccounts.workspaceId, workspaceId), eq(sendingAccounts.enabled, true), isNull(sendingAccounts.unipileAccountId)))
    .orderBy(asc(sendingAccounts.id));
  return inOrder(rows);
}

/**
 * The mailboxes this person may send a workspace email (a proposal, an
 * extension answer) from, in the order "Auto" takes them: the workspace's and
 * their own, never a colleague's.
 */
export async function mailboxesFor(db: Db, workspaceId: number, userId: number | null | undefined): Promise<Mailbox[]> {
  const own = await ownMailbox(db, workspaceId, userId);
  return inOrder([...(await sharedMailboxes(db, workspaceId)), ...(own ? [own] : [])]);
}

/** The mailbox an email nobody in particular sends leaves from, or null. */
export async function sharedMailbox(db: Db, workspaceId: number): Promise<Mailbox | null> {
  return (await sharedMailboxes(db, workspaceId))[0] ?? null;
}

export const NO_MAILBOX =
  "No sending account available. Connect your personal mailbox in Connected Accounts, or have an admin add a workspace mailbox in Settings → Mailboxes.";
export const ALL_MAILBOXES_OFF =
  "Not sent: every mailbox in this workspace is switched off. An admin can switch one on in Settings → Sending accounts.";

/** The mailbox an email this person sends leaves from. Throws, saying why, when there is none they may use. */
export async function mailboxForPerson(
  db: Db,
  opts: { workspaceId: number; userId: number; accountId?: number | null },
): Promise<Mailbox> {
  const { workspaceId, userId, accountId } = opts;
  if (accountId) {
    const [named] = await db.select().from(sendingAccounts)
      .where(and(eq(sendingAccounts.id, accountId), eq(sendingAccounts.workspaceId, workspaceId)))
      .limit(1);
    if (!named) throw new TRPCError({ code: "NOT_FOUND", message: "Specified sending account not found in this workspace." });
    if (!named.enabled) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: `Not sent: ${named.fromEmail} is switched off. An admin can switch it on in Settings → Sending accounts.` });
    }
    if (named.unipileAccountId) {
      const [holder] = await db.select({ userId: unipileAccounts.userId }).from(unipileAccounts)
        .where(and(eq(unipileAccounts.unipileAccountId, named.unipileAccountId), eq(unipileAccounts.workspaceId, workspaceId)))
        .limit(1);
      if (holder?.userId !== userId) {
        throw new TRPCError({ code: "FORBIDDEN", message: `Not sent: ${named.fromEmail} is a colleague's own mailbox. Send from yours, or from a workspace mailbox.` });
      }
    }
    return named;
  }
  const mailbox = (await ownMailbox(db, workspaceId, userId)) ?? (await sharedMailbox(db, workspaceId));
  if (mailbox) return mailbox;
  const [off] = await db.select({ id: sendingAccounts.id }).from(sendingAccounts)
    .where(and(eq(sendingAccounts.workspaceId, workspaceId), eq(sendingAccounts.enabled, false), isNull(sendingAccounts.unipileAccountId)))
    .limit(1);
  throw new TRPCError({ code: "PRECONDITION_FAILED", message: off ? ALL_MAILBOXES_OFF : NO_MAILBOX });
}

const MAX_TRIES = 3;

/**
 * Send a workspace email (a proposal reminder, an extension answer) from
 * `mailboxesFor`, moving to the next one when a mailbox can't sign in. Returns
 * the mailbox it left from, or null when there is none: the caller then uses
 * the Email Delivery settings. Any other failure is thrown.
 */
export async function sendFromWorkspaceMailbox(
  db: Db,
  workspaceId: number,
  userId: number | null,
  build: (mailbox: Mailbox) => SendEmailInput,
): Promise<Mailbox | null> {
  const candidates = (await mailboxesFor(db, workspaceId, userId)).slice(0, MAX_TRIES);
  const { createEmailAdapter } = await import("../emailAdapter");
  for (const [i, mailbox] of candidates.entries()) {
    try {
      await createEmailAdapter(mailbox).sendEmail(build(mailbox));
      return mailbox;
    } catch (e) {
      if (!mailboxFaultOf(e) || i === candidates.length - 1) throw e;
    }
  }
  return null;
}
