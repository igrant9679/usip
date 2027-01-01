/**
 * mailboxHealth.ts — a mailbox that can't sign in is rested, so it can't hold
 * up the others (sweep 2026-12-12, item 21).
 *
 * The campaign pool always picks the mailbox that has sent the least today,
 * and a mailbox whose login is refused has always sent the least. One broken
 * password therefore took every campaign email of its workspace, failed each,
 * and stayed first in line.
 *
 * Every account-attributed send goes through createEmailAdapter, which
 * reports here. Two kinds of fault, both meaning nothing was sent:
 *   login   the mailbox is refused (a wrong password, a revoked key, a
 *           disconnected account). Saved on the row as connectionStatus
 *           "error", which Settings already shows; its workspace is told once;
 *           and it rests for an hour before one more try.
 *   server  the mail server could not be reached, or is taking nothing from
 *           this address just now. Often the network or a spent quota, not the
 *           mailbox's settings, so nothing is saved or said: it rests ten
 *           minutes, in this process's memory.
 * A send that works clears the fault, as does a passing connection test.
 */
import { and, eq, ne } from "drizzle-orm";
import { notifications, sendingAccounts } from "../../drizzle/schema";
import { affectedRowsOf } from "../_core/claim";
import { workspaceNotifyUserId } from "../_core/activeMembers";
import { getDb } from "../db";

export const LOGIN_REST_MS = 60 * 60_000;
export const SERVER_REST_MS = 10 * 60_000;

export type MailboxFault = "login" | "server";

const LOGIN_MESSAGE = /^SMTP not configured|^Invalid ciphertext|^No SendGrid API key|SendGrid rejected the API key|verified Sender Identity|authorization grant is invalid|^Unipile \S+ \S+ → 40[13]:|disconnected_account|invalid_credentials|expired_credentials/i;
const SERVER_MESSAGE = /^SendGrid rate limit hit|^Unipile \S+ \S+ → 429:|^Not sent: .+ (?:no longer shares|has switched) this mailbox/i;

/**
 * Which fault of the MAILBOX this error is, or null when the fault is the
 * message's or the recipient's, or when the email may have gone. Trying
 * another mailbox is safe only on a fault: nothing left this one, and a
 * refused recipient would be refused by every mailbox in turn.
 */
export function mailboxFaultOf(err: unknown): MailboxFault | null {
  const e = err as { code?: unknown; command?: unknown; message?: unknown } | null;
  if (!e || typeof e !== "object") return null;
  const code = String(e.code ?? "");
  const command = String(e.command ?? "").toUpperCase();
  const message = String(e.message ?? "");
  if (code === "EAUTH" || command.startsWith("AUTH")) return "login";
  if (LOGIN_MESSAGE.test(message)) return "login";
  if (["ECONNECTION", "EDNS", "ECONNREFUSED", "ENOTFOUND"].includes(code)) return "server";
  if (["CONN", "EHLO", "HELO", "STARTTLS"].includes(command)) return "server";
  // The server won't take mail from this address (a spent quota, an address it
  // may not send as); 552 is about this one message's size.
  if (command === "MAIL FROM" && Number((e as { responseCode?: unknown }).responseCode) !== 552) return "server";
  return SERVER_MESSAGE.test(message) ? "server" : null;
}

/** Mailboxes whose server could not be reached: account id → when to try again. */
const unreachableUntil = new Map<number, number>();

/** Is this mailbox resting after a fault? Once the rest ends it gets one more try. */
export function isMailboxResting(
  account: { id: number; connectionStatus?: string | null; lastTestedAt?: Date | string | null },
  now = Date.now(),
): boolean {
  if ((unreachableUntil.get(account.id) ?? 0) > now) return true;
  if (account.connectionStatus !== "error" || !account.lastTestedAt) return false;
  return now - new Date(account.lastTestedAt).getTime() < LOGIN_REST_MS;
}

type FaultAccount = { id: number; workspaceId: number; fromEmail?: string | null; connectionStatus?: string | null };

/** Record a failed send's fault, if it is the mailbox's. Never throws: the send's own error is what the caller reports. */
export async function noteMailboxFault(account: FaultAccount, err: unknown): Promise<void> {
  const fault = mailboxFaultOf(err);
  if (!fault) return;
  if (fault === "server") {
    unreachableUntil.set(account.id, Date.now() + SERVER_REST_MS);
    return;
  }
  try {
    const db = await getDb();
    if (!db) return;
    const reason = (err as Error).message ?? String(err);
    const set = { connectionStatus: "error" as const, lastTestedAt: new Date(), lastTestError: reason.slice(0, 1000) };
    // Conditional, so two sends failing at once tell the workspace once.
    const turned = affectedRowsOf(await db.update(sendingAccounts).set(set).where(and(
      eq(sendingAccounts.id, account.id),
      eq(sendingAccounts.workspaceId, account.workspaceId),
      ne(sendingAccounts.connectionStatus, "error"),
    ))) === 1;
    if (!turned) {
      await db.update(sendingAccounts).set(set).where(and(eq(sendingAccounts.id, account.id), eq(sendingAccounts.workspaceId, account.workspaceId)));
      return;
    }
    const userId = await workspaceNotifyUserId(account.workspaceId);
    if (!userId) return;
    const { lenderOf } = await import("./lentMailboxes");
    const lender = await lenderOf(account.id);
    await db.insert(notifications).values({
      workspaceId: account.workspaceId,
      userId,
      kind: "system",
      title: `${account.fromEmail ?? "A mailbox"} can't sign in`.slice(0, 240),
      body: `Velocity skips this mailbox and tries it again every hour. ${lender ? `${lender} shares it with this workspace, so its sign-in details are fixed there.` : "To fix it, open Settings → Sending accounts and update its sign-in details."} Its mail server said: ${reason.slice(0, 300)}`,
      relatedType: "sending_account",
      relatedId: account.id,
    });
  } catch (e) {
    console.error(`[mailboxHealth] could not record account ${account.id}'s fault:`, (e as Error).message);
  }
}

/** A send went through: whatever was wrong no longer is. Never throws. */
export async function noteMailboxWorked(account: FaultAccount): Promise<void> {
  unreachableUntil.delete(account.id);
  if (account.connectionStatus !== "error") return;
  try {
    const db = await getDb();
    if (!db) return;
    await db.update(sendingAccounts)
      .set({ connectionStatus: "connected", lastTestedAt: new Date(), lastTestError: null })
      .where(and(eq(sendingAccounts.id, account.id), eq(sendingAccounts.workspaceId, account.workspaceId)));
  } catch (e) {
    console.error(`[mailboxHealth] could not clear account ${account.id}'s fault:`, (e as Error).message);
  }
}

/** For tests. */
export function resetMailboxRests(): void { unreachableUntil.clear(); }
