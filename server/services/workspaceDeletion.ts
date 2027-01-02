/**
 * workspaceDeletion — deleting a workspace whose membership ended (Terms,
 * section 17; owner, 2026-12-29).
 *
 * NOTHING HERE STARTS BY ITSELF. The platform owner picks one workspace and
 * types its name (spend.deleteWorkspace). Every condition is checked again on
 * the server, under a lock, at that moment (deletionBlock).
 *
 * THE ORDER, so that a stop half way is never a workspace people can use:
 *   1. In one transaction: write the record (workspace_deletions), and take
 *      out its ended membership, its link to a shared plan and its members.
 *      From here a renewal cannot reopen it and nobody can open it.
 *   2. Disconnect its LinkedIn and mail accounts, while we still know them.
 *   3. Erase its stored files, while we still know where they are.
 *   4. Delete its rows, in batches, from every table in workspaceTables, then
 *      the workspace itself, and look again until nothing is left.
 *   5. Mark it finished, and only then email its owner.
 * Every step can be run twice, so a deletion that stopped (a restart, a file
 * the store would not erase) carries on from the platform owner's Continue.
 *
 * A person's account is not the workspace's: they keep their sign-in.
 */
import { and, asc, count, eq, inArray, isNotNull, isNull, lt, ne, or, type SQL } from "drizzle-orm";
import type { MySqlTable } from "drizzle-orm/mysql-core";
import { accountBriefs, accounts, attachments, contacts, linkedinDailyUsage, membershipLinks, opportunities, prospects, quotes, unipileAccounts, users, workspaceDeletions, workspaceMembers, workspaceMailboxPastShares, workspaceSettingShares, workspaceSharedAllowance, workspaces } from "../../drizzle/schema";
import { DELETE_WARNING_DAYS, dueForDeletion, membershipDay, readOnlyWindow } from "@shared/membership";
import { escapeHtml } from "@shared/escapeHtml";
import { getDb } from "../db";
import { affectedRowsOf, claimRow } from "../_core/claim";
import { invalidateArchivedWorkspaceCache } from "../_core/workspaceArchive";
import { storageErase } from "../storage";
import { allowanceAccountOf, workspacesSharing } from "./allowanceSharing";
import { isDuplicateKeyError } from "./dbWriteError";
import { endedWorkspaces } from "./endedMembership";
import { deletableFrom, noticesSent, platformSender, reachable } from "./membershipNotices";
import { LSI_MEDIA_WORKSPACE_ID, poolConfig } from "./prospectPool";
import { idBatches, isOwnFile, storedFiles, type StoredFile } from "./workspaceExport";
import { endSharesOf } from "./lentMailboxes";
import { endAgentSharesOf } from "./lentVoiceAgents";
import { endSettingSharesOf } from "./sharedSettings";
import { CHILD_TABLES, TWO_SIDED, WORKSPACE_TABLES } from "./workspaceTables";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

/** Rows deleted in one statement: small, so no table is locked for long. */
const DELETE_BATCH = 1000;
const FILES_AT_ONCE = 5;
/** With no sign of life for this long, the server that was deleting is gone and another may carry on. */
const STALLED_MS = 10 * 60 * 1000;

/** A reason not to delete, in words for the platform owner. */
export class DeletionRefused extends Error {}

/** Typed as the workspace is named; spaces at the ends are forgiven, nothing else is. */
export const nameMatches = (typed: string, name: string) => typed.trim() === name.trim();

/* ─── May it be deleted? ────────────────────────────────────────────────── */

type Candidate = { id: number; name: string; people: Array<{ email: string; name: string | null }> };

/** The workspace, when everything about it says it may be deleted now. Throws DeletionRefused with the reason otherwise. */
export async function deletable(workspaceId: number, now: Date = new Date()): Promise<Candidate> {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  const [ws] = await db
    .select({ id: workspaces.id, name: workspaces.name, archivedAt: workspaces.archivedAt, ownerUserId: workspaces.ownerUserId })
    .from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
  if (!ws) throw new DeletionRefused("There is no such workspace.");

  // The platform's own, whatever their membership says.
  const [owner] = await db.select({ role: users.role }).from(users).where(eq(users.id, ws.ownerUserId)).limit(1);
  const pool = await poolConfig();
  if (ws.id === LSI_MEDIA_WORKSPACE_ID || ws.id === pool.poolWorkspaceId || owner?.role === "admin") {
    throw new DeletionRefused("This is the platform's own workspace, so it cannot be deleted here.");
  }

  const entry = (await endedWorkspaces(now)).find((w) => w.id === workspaceId);
  if (!entry) throw new DeletionRefused("Its membership has not ended, or it has been reopened, so it cannot be deleted.");
  if (!entry.due) throw new DeletionRefused(`It is read-only until ${membershipDay(entry.window.until)}. It can be deleted after that.`);

  // Extra workspaces first: which membership they run on is known only through this one.
  const sharing = await workspacesSharing(workspaceId);
  if (sharing.length > 0) {
    const names = await db.select({ name: workspaces.name }).from(workspaces).where(inArray(workspaces.id, sharing)).orderBy(asc(workspaces.id));
    throw new DeletionRefused(`Other workspaces share its membership: ${names.map((n) => n.name).join(", ")}. Delete those first.`);
  }

  // Seven days' warning, counted from the day the email really went out.
  const people = entry.people.filter((p) => reachable(p.email));
  if (people.length > 0) {
    const told = (await noticesSent([entry])).get(workspaceId)?.deleteSoon ?? null;
    if (!told) throw new DeletionRefused(`Its owner has not had the ${DELETE_WARNING_DAYS}-day warning email yet. Velocity tries to send it every hour.`);
    const from = deletableFrom(entry.window, told);
    if (now < from) throw new DeletionRefused(`Its owner was warned on ${membershipDay(told)}, so it can be deleted from ${membershipDay(from)}.`);
  }
  return { id: ws.id, name: ws.name, people };
}

/** What the platform owner sees before typing the name: why not, or what goes. */
export async function deletionPreview(workspaceId: number, now: Date = new Date()) {
  let blocked: string | null = null;
  let candidate: Candidate | null = null;
  try {
    candidate = await deletable(workspaceId, now);
  } catch (e) {
    if (!(e instanceof DeletionRefused)) throw e;
    blocked = e.message;
  }
  const db = (await getDb())!;
  // Workspaces that use a key, a mailbox or a voice agent of this one's lose it with the deletion, so they are named. Settings they follow stay with them, and a share that ended is gone already.
  const lent: Array<{ id: number }> = [];
  for (const t of TWO_SIDED) if (t !== workspaceSettingShares && t !== workspaceMailboxPastShares) lent.push(...await db.select({ id: t.targetWorkspaceId }).from(t).where(eq(t.ownerWorkspaceId, workspaceId)));
  const borrowers = lent.length
    ? await db.select({ name: workspaces.name }).from(workspaces).where(inArray(workspaces.id, [...new Set(lent.map((l) => l.id))])).orderBy(asc(workspaces.id))
    : [];
  const howMany = async (t: MySqlTable & { workspaceId: typeof prospects.workspaceId }) =>
    Number((await db.select({ n: count() }).from(t).where(eq(t.workspaceId, workspaceId)))[0]?.n ?? 0);
  return {
    blocked,
    emails: candidate?.people.map((p) => p.email) ?? [],
    usingItsKeys: borrowers.map((b) => b.name),
    holds: {
      people: await howMany(prospects as never) + await howMany(contacts as never),
      companies: await howMany(accounts as never),
      deals: await howMany(opportunities as never),
      files: (await storedFiles(db, workspaceId)).length,
      connections: await howMany(unipileAccounts as never),
    },
  };
}

/* ─── The deletion ──────────────────────────────────────────────────────── */

/**
 * Take the workspace away from everyone and write the record. The memberships
 * behind it are read again under a lock, so a renewal either comes first and
 * stops this, or finds nothing to reopen.
 */
export async function beginDeletion(input: { workspaceId: number; typedName: string; userId: number; now?: Date }): Promise<void> {
  const now = input.now ?? new Date();
  const ws = await deletable(input.workspaceId, now);
  if (!nameMatches(input.typedName, ws.name)) throw new DeletionRefused("That is not the workspace's name. Type it exactly as it is shown.");
  const db = (await getDb())!;
  const account = (await allowanceAccountOf(ws.id)).accountId;
  try {
    await db.transaction(async (tx) => {
      const links = await tx.select({ id: membershipLinks.id, workspaceId: membershipLinks.workspaceId, status: membershipLinks.status, endedAt: membershipLinks.endedAt })
        .from(membershipLinks).where(inArray(membershipLinks.workspaceId, [ws.id, account])).for("update");
      // Only a deletion takes the links away, so somebody else's came first.
      if (links.length === 0) throw new DeletionRefused("It is already being deleted.");
      const [row] = await tx.select({ archivedAt: workspaces.archivedAt }).from(workspaces).where(eq(workspaces.id, ws.id)).for("update");
      const stillOver = links.every((l) => l.status === "ended")
        && !!row?.archivedAt
        && links.every((l) => !l.endedAt || dueForDeletion(readOnlyWindow(new Date(l.endedAt), new Date(row.archivedAt!)), now));
      if (!stillOver) throw new DeletionRefused("Its membership was renewed just now, so nothing was deleted.");
      await tx.insert(workspaceDeletions).values({
        workspaceId: ws.id, workspaceName: ws.name, requestedByUserId: input.userId, rowsRemoved: 0, filesErased: 0,
        notifyTo: ws.people.length ? ws.people.map((p) => ({ email: p.email, name: p.name })) : null,
      });
      await tx.delete(membershipLinks).where(eq(membershipLinks.workspaceId, ws.id));
      await tx.delete(workspaceSharedAllowance).where(eq(workspaceSharedAllowance.workspaceId, ws.id));
      await tx.delete(workspaceMembers).where(eq(workspaceMembers.workspaceId, ws.id));
    });
  } catch (e) {
    if (isDuplicateKeyError(e)) throw new DeletionRefused("It is already being deleted.");
    throw e;
  }
  invalidateArchivedWorkspaceCache();
}

const notWorking = (now: Date) => or(isNull(workspaceDeletions.workingAt), lt(workspaceDeletions.workingAt, new Date(now.getTime() - STALLED_MS)));

/** The deletion is running on some server right now. */
export const isWorking = (d: { finishedAt: Date | null; workingAt: Date | null }, now: Date = new Date()) =>
  !d.finishedAt && !!d.workingAt && now.getTime() - new Date(d.workingAt).getTime() < STALLED_MS;

/**
 * Carry a begun deletion to its end. Only for a workspace beginDeletion
 * recorded: without that row it does nothing. False when it is finished, was
 * never begun, or another server is on it. A failure is kept on the record
 * for the platform owner and nothing is emailed.
 */
export async function runDeletion(workspaceId: number): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;
  const won = await claimRow(db.update(workspaceDeletions).set({ workingAt: new Date(), lastError: null })
    .where(and(eq(workspaceDeletions.workspaceId, workspaceId), isNull(workspaceDeletions.finishedAt), notWorking(new Date()))));
  if (!won) return false;
  const [before] = await db.select().from(workspaceDeletions).where(eq(workspaceDeletions.workspaceId, workspaceId)).limit(1);
  let rows = before.rowsRemoved;
  let files = before.filesErased;
  /** Says "still here" as it goes, and how far it is. */
  const progress = () => db.update(workspaceDeletions).set({ workingAt: new Date(), rowsRemoved: rows, filesErased: files }).where(eq(workspaceDeletions.workspaceId, workspaceId));
  try {
    // Whoever borrows a mailbox of this workspace loses it first: without its
    // share, their row would look like a mailbox of their own that can't send.
    await endSharesOf(workspaceId);
    // The same for its voice agents.
    await endAgentSharesOf(workspaceId);
    // Whoever follows its settings keeps them, as its own.
    await endSettingSharesOf(workspaceId);
    await disconnectAccounts(db, workspaceId, progress);
    const had = files;
    await eraseFiles(db, workspaceId, async (n) => { files = had + n; await progress(); });
    const remove = async (t: MySqlTable, where: SQL | undefined) => {
      for (;;) {
        const n = affectedRowsOf(await db.delete(t).where(where).limit(DELETE_BATCH));
        rows += n;
        if (n > 0) await progress();
        if (n < DELETE_BATCH) return n;
      }
    };
    // Again until a pass finds nothing: a webhook that was half way through may
    // have written a row after its table was done.
    for (let pass = 0; ; pass++) {
      if (pass === 10) throw new Error("rows keep arriving in this workspace");
      const start = rows;
      for (const c of CHILD_TABLES) {
        for await (const ids of idBatches(db, c.parent, eq(c.parent.workspaceId, workspaceId))) await remove(c.table, inArray(c.column, ids));
      }
      for (const t of WORKSPACE_TABLES) await remove(t, eq(t.workspaceId, workspaceId));
      for (const t of TWO_SIDED) await remove(t, or(eq(t.ownerWorkspaceId, workspaceId), eq(t.targetWorkspaceId, workspaceId)));
      await remove(workspaces, eq(workspaces.id, workspaceId));
      if (rows === start) break;
    }
    await db.update(workspaceDeletions).set({ finishedAt: new Date(), workingAt: null, rowsRemoved: rows, filesErased: files }).where(eq(workspaceDeletions.workspaceId, workspaceId));
    invalidateArchivedWorkspaceCache();
  } catch (e) {
    const reason = (e as Error).message || "unknown";
    console.error(`[WorkspaceDeletion] workspace ${workspaceId} stopped:`, reason);
    await db.update(workspaceDeletions).set({ workingAt: null, rowsRemoved: rows, filesErased: files, lastError: reason.slice(0, 500) }).where(eq(workspaceDeletions.workspaceId, workspaceId));
    return false;
  }
  await sendDeletionEmails();
  return true;
}

/** Take its connected LinkedIn and mail accounts off the platform's connection, unless another workspace uses the same one. */
async function disconnectAccounts(db: Db, workspaceId: number, progress: () => PromiseLike<unknown>): Promise<void> {
  const list = await db.select({ id: unipileAccounts.id, account: unipileAccounts.unipileAccountId }).from(unipileAccounts).where(eq(unipileAccounts.workspaceId, workspaceId));
  const { deleteUnipileAccount } = await import("../lib/unipile");
  for (const { id, account } of list) {
    const [elsewhere] = await db.select({ id: unipileAccounts.id }).from(unipileAccounts)
      .where(and(eq(unipileAccounts.unipileAccountId, account), ne(unipileAccounts.workspaceId, workspaceId))).limit(1);
    if (!elsewhere) {
      try {
        await deleteUnipileAccount(account);
      } catch (e) {
        // Already gone there is what we want; anything else must not be taken for it.
        if (!/→ 404\b/.test((e as Error).message)) throw new Error(`A connected account could not be disconnected. ${(e as Error).message}`);
      }
      await db.delete(linkedinDailyUsage).where(eq(linkedinDailyUsage.unipileAccountId, account));
    }
    await db.delete(unipileAccounts).where(eq(unipileAccounts.id, id));
    await progress();
  }
}

/** Forget where a file was, once it is erased, so a second run does not erase it again. */
async function forgetFile(db: Db, f: StoredFile): Promise<void> {
  if (f.kind === "attachment") await db.delete(attachments).where(eq(attachments.id, f.id));
  else if (f.kind === "quote") await db.update(quotes).set({ pdfFileKey: null, pdfUrl: null }).where(eq(quotes.id, f.id));
  else await db.update(accountBriefs).set({ pdfUrl: null }).where(eq(accountBriefs.id, f.id));
}

/** Erase its stored files. Throws at the first that cannot be, so it is never called deleted while a file is left. */
async function eraseFiles(db: Db, workspaceId: number, progress: (done: number) => PromiseLike<unknown>): Promise<void> {
  const list = await storedFiles(db, workspaceId);
  const strange = list.find((f) => !isOwnFile(f.key, workspaceId));
  if (strange) throw new Error(`The file of ${strange.kind} ${strange.id} is not stored under this workspace, so it was not erased.`);
  let done = 0;
  for (let i = 0; i < list.length; i += FILES_AT_ONCE) {
    const results = await Promise.allSettled(list.slice(i, i + FILES_AT_ONCE).map(async (f) => { await storageErase(f.key); await forgetFile(db, f); }));
    done += results.filter((r) => r.status === "fulfilled").length;
    await progress(done);
    const failed = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
    if (failed) throw new Error(`A stored file could not be erased. ${(failed.reason as Error).message}`);
  }
}

/* ─── Telling its owner ─────────────────────────────────────────────────── */

export function deletedMail(input: { name: string | null; workspaceName: string; day: string }): { subject: string; html: string; text: string } {
  const paras = [
    `Hi ${input.name?.trim() || "there"},`,
    `Your Velocity workspace "${input.workspaceName}" was deleted on ${input.day}, because its membership ended and its read-only days are over.`,
    "Its records, its stored files and every key saved in it are gone, and we cannot bring them back.",
    "Your own sign-in was not deleted. If you join again, you start with a new, empty workspace.",
  ];
  return {
    subject: `Your Velocity workspace "${input.workspaceName}" has been deleted`,
    text: paras.join("\n\n"),
    html: `
<div style="font-family:system-ui,Segoe UI,Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#0f172a">
  ${paras.map((t) => `<p style="margin:0 0 16px;color:#475569;font-size:14px">${escapeHtml(t)}</p>`).join("\n  ")}
</div>`,
  };
}

/**
 * Email the owner of each finished deletion who has not been told. Runs as one
 * finishes, and hourly for any that did not go out. An address is kept only
 * until its email has gone.
 */
export async function sendDeletionEmails(): Promise<{ sent: number; failed: number }> {
  const out = { sent: 0, failed: 0 };
  const db = await getDb();
  if (!db) return out;
  const waiting = await db.select().from(workspaceDeletions)
    .where(and(isNotNull(workspaceDeletions.finishedAt), isNull(workspaceDeletions.emailedAt), isNotNull(workspaceDeletions.notifyTo)));
  if (waiting.length === 0) return out;
  const sender = await platformSender(db);
  if (sender == null) return out;
  const { sendSystemEmail } = await import("../emailDelivery");
  for (const d of waiting) {
    if (!(await claimRow(db.update(workspaceDeletions).set({ workingAt: new Date() }).where(and(eq(workspaceDeletions.id, d.id), isNull(workspaceDeletions.emailedAt), notWorking(new Date())))))) continue;
    const left: Array<{ email: string; name: string | null }> = [];
    for (const person of d.notifyTo as Array<{ email: string; name: string | null }>) {
      const mail = deletedMail({ name: person.name, workspaceName: d.workspaceName, day: membershipDay(d.finishedAt!) });
      const res = await sendSystemEmail(sender, { to: person.email, ...mail, logLabel: "Workspace deleted" })
        .catch((e: unknown) => ({ ok: false as const, reason: (e as Error).message }));
      if (res.ok) { out.sent++; continue; }
      out.failed++;
      left.push(person);
      console.error(`[WorkspaceDeletion] the email about workspace ${d.workspaceId} did not go out:`, res.reason);
    }
    await db.update(workspaceDeletions)
      .set(left.length ? { workingAt: null, notifyTo: left } : { workingAt: null, notifyTo: null, emailedAt: new Date() })
      .where(eq(workspaceDeletions.id, d.id));
  }
  return out;
}

/** Every deletion on record, the unfinished first, for the platform owner. Addresses are not shown. */
export async function deletionList(now: Date = new Date()) {
  const db = await getDb();
  if (!db) return [];
  const list = await db.select().from(workspaceDeletions).orderBy(asc(workspaceDeletions.id));
  return list
    .map((d) => ({
      workspaceId: d.workspaceId,
      name: d.workspaceName,
      startedAt: d.createdAt,
      finishedAt: d.finishedAt,
      working: isWorking(d, now),
      rowsRemoved: d.rowsRemoved,
      filesErased: d.filesErased,
      problem: d.finishedAt ? null : d.lastError,
      emailedAt: d.emailedAt,
      emailWaiting: !!d.finishedAt && !d.emailedAt && d.notifyTo != null,
    }))
    .sort((a, b) => Number(!!a.finishedAt) - Number(!!b.finishedAt) || b.workspaceId - a.workspaceId);
}
