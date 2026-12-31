/**
 * lentMailboxes.ts — a workspace lends its email senders to another (owner,
 * 2026-12-31: CommunityForce shares its settings, "including email senders",
 * with the new FundMyOrg workspace).
 *
 * The borrower gets a `sending_accounts` row of its own, so everything that
 * lists, picks, pools or logs a mailbox by workspace works as it does for any
 * other. `workspace_mailbox_shares` ties that row to the lender's:
 *
 *   The key is never copied. Every send reads the lender's row at that moment
 *     (`asLent`, called by createEmailAdapter), so a new key works at once and
 *     a mailbox switched off, deleted or in an archived workspace stops.
 *   Address, limits and on/off are the lender's (`keepInStep`).
 *   Name, signature, opt-out line and Reply-To start as the lender's and are
 *     then the borrower's own.
 *   The limits count what every workspace sent through the mailbox together
 *     (`otherRowsOf`, read by sendLimits): it is one address to the outside.
 *   Someone who told one of the workspaces to stop is left alone by the others
 *     while they share a mailbox (`workspacesSharingWith`, read by
 *     findSuppression), for the same reason.
 *   Each workspace's own pause decides for its own email.
 *
 * A mailbox whose inbox Velocity reads is read once, with the lender's sign-in,
 * and each answer is filed with the workspace that sent what it answers
 * (services/sharedInbox). Somebody's own connected mailbox is never lent
 * (`whyNotLendable`).
 *
 * A borrowed mailbox cannot be lent on.
 */
import { and, eq, inArray } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { senderPoolMembers, sendingAccounts, workspaceMailboxPastShares, workspaceMailboxShares, workspaceSettings, workspaces, type SendingAccount, type WorkspaceMailboxShare } from "../../drizzle/schema";
import { encryptSecret, tryDecryptSecret } from "../_core/crypto";
import { getDb } from "../db";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

/* ─── who shares what ────────────────────────────────────────────────────── */

/** The table holds a handful of rows and every send asks, so it is kept for a moment. */
const FRESH_MS = 30_000;
let kept: { at: number; rows: WorkspaceMailboxShare[] } | null = null;

/** After a change, and for tests. */
export function forgetMailboxShares(): void { kept = null; }

/** The table arrives a few seconds after a release starts serving; until then nothing is shared. */
export const isMissingTable = (e: unknown): boolean => {
  const x = e as { code?: unknown; errno?: unknown; cause?: unknown } | null;
  return !!x && (x.code === "ER_NO_SUCH_TABLE" || x.errno === 1146 || (!!x.cause && isMissingTable(x.cause)));
};

/** Every mailbox share there is. Throws when they can't be read: a sender must not guess. */
export async function mailboxShares(): Promise<WorkspaceMailboxShare[]> {
  if (kept && Date.now() - kept.at < FRESH_MS) return kept.rows;
  const db = await getDb();
  if (!db) return kept?.rows ?? [];
  try {
    const rows = await db.select().from(workspaceMailboxShares);
    kept = { at: Date.now(), rows: Array.isArray(rows) ? rows : [] };
    return kept.rows;
  } catch (e) {
    if (isMissingTable(e)) return [];
    throw e;
  }
}

/** The share behind this row of the borrower's, or null when the mailbox is its own. */
export async function shareOf(accountId: number): Promise<WorkspaceMailboxShare | null> {
  return (await mailboxShares()).find((s) => s.targetAccountId === accountId) ?? null;
}

/** The name of the workspace that lends this mailbox, or null when it is the workspace's own. */
export async function lenderOf(accountId: number): Promise<string | null> {
  const share = await shareOf(accountId);
  return share ? (await namesOf([share.ownerWorkspaceId])).get(share.ownerWorkspaceId) ?? "Another workspace" : null;
}

export async function namesOf(ids: number[]): Promise<Map<number, string>> {
  const db = await getDb();
  if (!db || ids.length === 0) return new Map();
  const rows = await db.select({ id: workspaces.id, name: workspaces.name }).from(workspaces).where(inArray(workspaces.id, ids));
  return new Map(rows.map((w) => [w.id, w.name]));
}

/** For a list of a workspace's mailboxes: who lends each borrowed one, and who borrows each lent one. */
export async function sharingOf(workspaceId: number): Promise<{ from: Map<number, string>; to: Map<number, string[]> }> {
  const shares = (await mailboxShares()).filter((s) => s.ownerWorkspaceId === workspaceId || s.targetWorkspaceId === workspaceId);
  const names = await namesOf(Array.from(new Set(shares.flatMap((s) => [s.ownerWorkspaceId, s.targetWorkspaceId]))));
  const name = (id: number) => names.get(id) ?? "Another workspace";
  const from = new Map<number, string>();
  const to = new Map<number, string[]>();
  for (const s of shares) {
    if (s.targetWorkspaceId === workspaceId) from.set(s.targetAccountId, name(s.ownerWorkspaceId));
    else to.set(s.ownerAccountId, [...(to.get(s.ownerAccountId) ?? []), name(s.targetWorkspaceId)]);
  }
  return { from, to };
}

export type MailboxRow = { workspaceId: number; accountId: number };

/** The other rows that are the same mailbox, for each of these ones: the lender's and every borrower's. */
export async function otherRowsOf(accountIds: number[]): Promise<Map<number, MailboxRow[]>> {
  const shares = await mailboxShares();
  const out = new Map<number, MailboxRow[]>();
  for (const id of accountIds) {
    const owner = shares.find((s) => s.targetAccountId === id)?.ownerAccountId ?? id;
    const same = shares.filter((s) => s.ownerAccountId === owner);
    if (same.length === 0) continue;
    const rows = [{ workspaceId: same[0]!.ownerWorkspaceId, accountId: owner }, ...same.map((s) => ({ workspaceId: s.targetWorkspaceId, accountId: s.targetAccountId }))];
    out.set(id, rows.filter((r) => r.accountId !== id));
  }
  return out;
}

/** The other workspaces that send from a mailbox this one sends from. */
export async function workspacesSharingWith(workspaceId: number): Promise<number[]> {
  const shares = await mailboxShares();
  const owners = new Set(shares.filter((s) => s.ownerWorkspaceId === workspaceId || s.targetWorkspaceId === workspaceId).map((s) => s.ownerAccountId));
  const all = shares.filter((s) => owners.has(s.ownerAccountId)).flatMap((s) => [s.ownerWorkspaceId, s.targetWorkspaceId]);
  return Array.from(new Set(all)).filter((id) => id !== workspaceId);
}

/* ─── sending ────────────────────────────────────────────────────────────── */

const SECRETS = ["oauthAccessToken", "oauthRefreshToken", "oauthTokenExpiry", "smtpHost", "smtpPort", "smtpSecure", "smtpUsername", "smtpPassword", "sesRegion"] as const;

/**
 * A borrowed mailbox as it can send right now, with the lender's sign-in; null
 * when the mailbox is the workspace's own. Throws, saying why, when the lender
 * no longer lets it send. Never store or return what this gives.
 */
export async function asLent<T extends Pick<SendingAccount, "id" | "workspaceId">>(account: T): Promise<(T & SendingAccount) | null> {
  const share = await shareOf(account.id);
  if (!share) return null;
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  const [own] = await db.select().from(sendingAccounts)
    .where(and(eq(sendingAccounts.id, share.ownerAccountId), eq(sendingAccounts.workspaceId, share.ownerWorkspaceId))).limit(1);
  const [lender] = await db.select({ name: workspaces.name, archivedAt: workspaces.archivedAt }).from(workspaces).where(eq(workspaces.id, share.ownerWorkspaceId)).limit(1);
  const who = lender?.name ?? "The workspace that shared it";
  const why = !own || !lender || lender.archivedAt ? "no longer shares this mailbox" : !own.enabled ? "has switched this mailbox off" : null;
  if (why || !own) {
    // The borrower's row was behind: put it right, so the next email picks another mailbox.
    await keepInStep(share.ownerWorkspaceId).catch((e) => console.error("[lentMailboxes] could not bring a mailbox in line:", (e as Error).message));
    throw new Error(`Not sent: ${who} ${why}.`);
  }
  const out = { ...account, provider: own.provider, fromEmail: own.fromEmail } as T & SendingAccount;
  for (const k of SECRETS) (out as Record<string, unknown>)[k] = own[k];
  out.sendgridApiKeyEnc = own.sendgridApiKeyEnc;
  if (own.provider === "sendgrid" && !tryDecryptSecret(own.sendgridApiKeyEnc)) {
    // The lender's one key from its Integrations page. Never the borrower's:
    // it cannot send from the lender's address.
    const { getWorkspaceSendgridKey } = await import("./sendgridKey");
    const key = await getWorkspaceSendgridKey(share.ownerWorkspaceId);
    if (!key) throw new Error(`No SendGrid API key is saved in ${who}, which shares this mailbox.`);
    out.sendgridApiKeyEnc = encryptSecret(key);
  }
  return out;
}

/* ─── lending ────────────────────────────────────────────────────────────── */

/** Why a mailbox can't be lent, in words for its row; null when it can. */
export function whyNotLendable(a: Pick<SendingAccount, "provider" | "unipileAccountId">): string | null {
  return a.unipileAccountId || a.provider === "outlook_oauth" || a.provider === "google_oauth" ? "Somebody's own mailbox: only they send from it." : null;
}

/** What the borrower's row always takes from the lender's. */
const followed = (own: SendingAccount, offInTarget: boolean, archived: boolean) => ({
  provider: own.provider,
  fromEmail: own.fromEmail,
  dailySendLimit: own.dailySendLimit,
  hourlySendLimit: own.hourlySendLimit,
  sendingLimitsCompleted: own.sendingLimitsCompleted,
  warmupStatus: own.warmupStatus,
  warmupStartedAt: own.warmupStartedAt,
  enabled: own.enabled && !offInTarget && !archived,
});

/** What somebody may change on a borrowed mailbox in the workspace that borrows it. */
const BORROWERS_OWN_FIELDS = new Set(["name", "fromName", "replyTo", "signature", "signatureCompleted", "optOutCompleted", "optOutEnabled", "optOutMessage", "isDefault"]);

/**
 * A change to a borrowed mailbox, less the fields the form sends back as they
 * were. Throws when one that is the lender's would really change.
 */
export function borrowersPart(row: Record<string, unknown>, patch: Record<string, unknown>, lender: string): Record<string, unknown> {
  const none = (v: unknown) => v === undefined || v === null || v === "";
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) {
    if (BORROWERS_OWN_FIELDS.has(k)) { out[k] = v; continue; }
    if (v === row[k] || (none(v) && none(row[k]))) continue;
    throw new TRPCError({ code: "FORBIDDEN", message: `${lender} shares this mailbox, so its address, sign-in, limits and warmup are set there. Here you can change its name, From name, Reply-To, signature and opt-out line.` });
  }
  return out;
}

/**
 * Velocity's own reply address in the lender's workspace. Answers sent there
 * are filed with the lender, so the borrower gets one of its own.
 */
async function isVelocityReplyAddress(replyTo: string | null | undefined): Promise<boolean> {
  if (!replyTo) return true;
  const { tokenFromRecipient } = await import("../sendgridInbound");
  return !!tokenFromRecipient(replyTo);
}

const replyDomainOf = async (db: Db, id: number) => (await db.select({ domain: workspaceSettings.sendgridInboundDomain, token: workspaceSettings.sendgridInboundToken })
  .from(workspaceSettings).where(eq(workspaceSettings.workspaceId, id)).limit(1))[0];
const setReplyDomain = (db: Db, id: number, set: { sendgridInboundDomain: string | null; sendgridInboundToken?: string }) =>
  db.update(workspaceSettings).set(set as never).where(eq(workspaceSettings.workspaceId, id));

/**
 * Answers to the borrower's email come to its own Inbox, on the domain the
 * lender already set up for that. A domain of the borrower's own stays. True
 * when it was given.
 */
async function giveReplyDomain(db: Db, ownerWorkspaceId: number, targetWorkspaceId: number): Promise<boolean> {
  const theirs = await replyDomainOf(db, ownerWorkspaceId);
  const mine = await replyDomainOf(db, targetWorkspaceId);
  if (!theirs?.domain || !mine || mine.domain) return false;
  await setReplyDomain(db, targetWorkspaceId, { sendgridInboundDomain: theirs.domain, sendgridInboundToken: mine.token ?? randomBytes(16).toString("hex") });
  return true;
}

/** The workspace chose its own domain for answers: no share gives or takes it from now on. */
export async function replyDomainIsItsOwn(workspaceId: number): Promise<void> {
  const db = await getDb();
  if (!db || !(await mailboxShares()).some((s) => s.targetWorkspaceId === workspaceId && s.gaveReplyDomain)) return;
  await db.update(workspaceMailboxShares).set({ gaveReplyDomain: false }).where(eq(workspaceMailboxShares.targetWorkspaceId, workspaceId));
  forgetMailboxShares();
}

export async function lendMailbox(input: { ownerWorkspaceId: number; accountId: number; targetWorkspaceId: number; targetName: string; userId: number }): Promise<{ accountId: number; already: boolean; fromEmail: string }> {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  const { ownerWorkspaceId, targetWorkspaceId } = input;
  forgetMailboxShares();
  const shares = await mailboxShares();
  const [own] = await db.select().from(sendingAccounts)
    .where(and(eq(sendingAccounts.id, input.accountId), eq(sendingAccounts.workspaceId, ownerWorkspaceId))).limit(1);
  if (!own) throw new TRPCError({ code: "NOT_FOUND", message: "That mailbox is not in this workspace." });
  if (shares.some((s) => s.targetAccountId === own.id)) throw new TRPCError({ code: "BAD_REQUEST", message: "This mailbox is shared with this workspace by another one, so it can't be passed on." });
  const not = whyNotLendable(own);
  if (not) throw new TRPCError({ code: "BAD_REQUEST", message: `${own.fromEmail} can't be shared. ${not}` });
  const before = shares.find((s) => s.ownerAccountId === own.id && s.targetWorkspaceId === targetWorkspaceId);
  if (before) return { accountId: before.targetAccountId, already: true, fromEmail: own.fromEmail };
  const [clash] = await db.select({ id: sendingAccounts.id }).from(sendingAccounts)
    .where(and(eq(sendingAccounts.workspaceId, targetWorkspaceId), eq(sendingAccounts.fromEmail, own.fromEmail))).limit(1);
  if (clash) throw new TRPCError({ code: "CONFLICT", message: `${input.targetName} already has a mailbox for ${own.fromEmail}.` });

  const velocityReplies = await isVelocityReplyAddress(own.replyTo);
  const [res] = await db.insert(sendingAccounts).values({
    workspaceId: targetWorkspaceId,
    name: own.name,
    fromName: own.fromName,
    replyTo: velocityReplies ? null : own.replyTo,
    signature: own.signature,
    signatureCompleted: own.signatureCompleted,
    optOutCompleted: own.optOutCompleted,
    optOutEnabled: own.optOutEnabled,
    optOutMessage: own.optOutMessage,
    connectionStatus: own.connectionStatus,
    ...followed(own, false, false),
  } as never);
  const targetAccountId = Number((res as { insertId?: number })?.insertId ?? 0);
  try {
    // Also when it names an address: once the borrower empties that, answers come to its own Inbox.
    const gaveReplyDomain = own.provider === "sendgrid" ? await giveReplyDomain(db, ownerWorkspaceId, targetWorkspaceId) : false;
    await db.insert(workspaceMailboxShares).values({ ownerWorkspaceId, ownerAccountId: own.id, targetWorkspaceId, targetAccountId, gaveReplyDomain, createdByUserId: input.userId });
  } catch (e) {
    // Two clicks at once: the first one's share stands, and this row goes again.
    await db.delete(sendingAccounts).where(and(eq(sendingAccounts.id, targetAccountId), eq(sendingAccounts.workspaceId, targetWorkspaceId)));
    throw e;
  } finally {
    forgetMailboxShares();
  }
  return { accountId: targetAccountId, already: false, fromEmail: own.fromEmail };
}

/** Answers to what the borrower sent still come into this inbox, and are still its own (services/sharedInbox). */
async function rememberPastShare(db: Db, share: WorkspaceMailboxShare): Promise<void> {
  const [own] = await db.select({ imapHost: sendingAccounts.imapHost }).from(sendingAccounts)
    .where(and(eq(sendingAccounts.id, share.ownerAccountId), eq(sendingAccounts.workspaceId, share.ownerWorkspaceId))).limit(1);
  if (!own?.imapHost) return;
  const { ownerWorkspaceId, ownerAccountId, targetWorkspaceId, targetAccountId } = share;
  await db.insert(workspaceMailboxPastShares).values({ ownerWorkspaceId, ownerAccountId, targetWorkspaceId, targetAccountId });
}

/** End one share: the borrower's row goes, out of its pools too. What it sent stays in its Emails. */
export async function endMailboxShare(share: WorkspaceMailboxShare): Promise<void> {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  // The row first: without its share it would look like a mailbox of the borrower's own.
  await db.delete(senderPoolMembers).where(and(eq(senderPoolMembers.accountId, share.targetAccountId), eq(senderPoolMembers.workspaceId, share.targetWorkspaceId)));
  await db.delete(sendingAccounts).where(and(eq(sendingAccounts.id, share.targetAccountId), eq(sendingAccounts.workspaceId, share.targetWorkspaceId)));
  // Before the share goes: between the two, an answer to the borrower's email would be read as the lender's.
  await rememberPastShare(db, share);
  await db.delete(workspaceMailboxShares).where(and(eq(workspaceMailboxShares.id, share.id), eq(workspaceMailboxShares.targetWorkspaceId, share.targetWorkspaceId)));
  forgetMailboxShares();
  if (!share.gaveReplyDomain) return;
  // The lender's domain for answers goes back with the last mailbox it came with.
  const next = (await mailboxShares()).find((s) => s.targetWorkspaceId === share.targetWorkspaceId && s.ownerWorkspaceId === share.ownerWorkspaceId);
  if (next) {
    await db.update(workspaceMailboxShares).set({ gaveReplyDomain: true }).where(and(eq(workspaceMailboxShares.id, next.id), eq(workspaceMailboxShares.targetWorkspaceId, next.targetWorkspaceId)));
    forgetMailboxShares();
  } else {
    await setReplyDomain(db, share.targetWorkspaceId, { sendgridInboundDomain: null });
  }
}

/** The lender deleted a mailbox, or itself: it ends for everyone who borrowed it. */
export async function endSharesOf(ownerWorkspaceId: number, ownerAccountId?: number): Promise<number> {
  forgetMailboxShares();
  const mine = (await mailboxShares()).filter((s) => s.ownerWorkspaceId === ownerWorkspaceId && (ownerAccountId === undefined || s.ownerAccountId === ownerAccountId));
  for (const s of mine) await endMailboxShare(s);
  return mine.length;
}

/** Bring every borrower's row of these mailboxes in line with the lender's. Called after the lender changes one. */
export async function keepInStep(ownerWorkspaceId: number): Promise<void> {
  const shares = (await mailboxShares()).filter((s) => s.ownerWorkspaceId === ownerWorkspaceId);
  if (shares.length === 0) return;
  const db = await getDb();
  if (!db) return;
  const [ws] = await db.select({ archivedAt: workspaces.archivedAt }).from(workspaces).where(eq(workspaces.id, ownerWorkspaceId)).limit(1);
  const owns = await db.select().from(sendingAccounts)
    .where(and(eq(sendingAccounts.workspaceId, ownerWorkspaceId), inArray(sendingAccounts.id, Array.from(new Set(shares.map((s) => s.ownerAccountId))))));
  const answers = shares.some((s) => s.gaveReplyDomain) ? await replyDomainOf(db, ownerWorkspaceId) : null;
  for (const s of shares) {
    const own = owns.find((o) => o.id === s.ownerAccountId);
    if (!own) { await endMailboxShare(s); continue; }
    if (s.gaveReplyDomain && answers) await setReplyDomain(db, s.targetWorkspaceId, { sendgridInboundDomain: answers.domain });
    await db.update(sendingAccounts).set(followed(own, s.offInTarget, !!ws?.archivedAt))
      .where(and(eq(sendingAccounts.id, s.targetAccountId), eq(sendingAccounts.workspaceId, s.targetWorkspaceId)));
  }
}

/** Every lender's, on a timer: whatever changed a mailbox without saying so here (an archived workspace, a finished warmup). */
export async function keepAllInStep(): Promise<void> {
  forgetMailboxShares();
  for (const id of Array.from(new Set((await mailboxShares()).map((s) => s.ownerWorkspaceId)))) await keepInStep(id);
}

/** The borrower switches its own use on or off. On only while the lender's is on. */
export async function switchBorrowed(share: WorkspaceMailboxShare, on: boolean): Promise<void> {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  if (on) {
    try { await asLent({ id: share.targetAccountId, workspaceId: share.targetWorkspaceId }); }
    catch (e) { throw new TRPCError({ code: "PRECONDITION_FAILED", message: (e as Error).message.replace(/^Not sent: /, "") }); }
  }
  await db.update(workspaceMailboxShares).set({ offInTarget: !on })
    .where(and(eq(workspaceMailboxShares.id, share.id), eq(workspaceMailboxShares.targetWorkspaceId, share.targetWorkspaceId)));
  await db.update(sendingAccounts).set({ enabled: on })
    .where(and(eq(sendingAccounts.id, share.targetAccountId), eq(sendingAccounts.workspaceId, share.targetWorkspaceId)));
  forgetMailboxShares();
}
