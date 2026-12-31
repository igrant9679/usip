/**
 * workspaceSharing.ts — what one workspace shares with another besides its
 * keys (owner, 2026-12-31: "I'd like for CommunityForce workspace to be able
 * to share it's settings (including email senders) with the new FundMyOrg
 * workspace"). The mailboxes themselves: services/lentMailboxes.
 *
 * Who may do what, as for keys (routers/keyShares): lending takes an admin of
 * BOTH workspaces, since it changes what the borrower sends from; taking back
 * takes the lender's admin; giving up takes the borrower's
 * (`sendingAccounts.delete` on the borrowed mailbox).
 */
import { TRPCError } from "@trpc/server";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { sendingAccounts, workspaceSettings } from "../../drizzle/schema";
import { recordAudit } from "../audit";
import { getDb } from "../db";
import { router } from "../_core/trpc";
import { adminWsProcedure } from "../_core/workspace";
import { endMailboxShare, lendMailbox, mailboxShares, namesOf, whyNotLendable } from "../services/lentMailboxes";
import { tokenFromRecipient } from "../sendgridInbound";
import { adminWorkspacesOf } from "./keyShares";

async function requireDb() {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  return db;
}

export const workspaceSharingRouter = router({
  /** This workspace's mailboxes, whom each is lent to, and the ones it borrows. No sign-in details. */
  mailboxes: adminWsProcedure.query(async ({ ctx }) => {
    const db = await requireDb();
    const here = ctx.workspace.id;
    const [candidates, shares, rows] = await Promise.all([
      adminWorkspacesOf(ctx.user.id, here),
      mailboxShares(),
      db.select().from(sendingAccounts)
        .where(and(eq(sendingAccounts.workspaceId, here), isNull(sendingAccounts.unipileAccountId)))
        .orderBy(asc(sendingAccounts.fromEmail)),
    ]);
    const lent = shares.filter((s) => s.ownerWorkspaceId === here);
    const borrowed = shares.filter((s) => s.targetWorkspaceId === here);
    // A borrower this admin does not administer is still named: they lent it.
    const names = await namesOf(Array.from(new Set([...lent.map((s) => s.targetWorkspaceId), ...borrowed.map((s) => s.ownerWorkspaceId)])));
    const ids = [here, ...candidates.map((w) => w.id)];
    const held = await db.select({ id: workspaceSettings.workspaceId, at: workspaceSettings.outboundPausedAt, answers: workspaceSettings.sendgridInboundDomain }).from(workspaceSettings).where(inArray(workspaceSettings.workspaceId, ids));
    const takesAnswers = held.some((r) => r.id === here && r.answers);
    const paused = new Set(held.filter((r) => r.at).map((r) => r.id));
    return {
      /** This workspace's own email is on hold; that does not hold the others'. */
      pausedHere: paused.has(here),
      workspaces: candidates.map((w) => ({ ...w, paused: paused.has(w.id) })),
      own: rows.filter((r) => !borrowed.some((s) => s.targetAccountId === r.id)).map((r) => ({
        id: r.id,
        fromEmail: r.fromEmail,
        enabled: r.enabled,
        dailySendLimit: r.dailySendLimit,
        /** Where answers to the borrower's email go: an address the mailbox names, the borrower's own Inbox, or the mailbox itself. */
        answers: r.replyTo && !tokenFromRecipient(r.replyTo) ? { to: "address" as const, address: r.replyTo }
          : r.provider === "sendgrid" && takesAnswers ? { to: "inbox" as const } : { to: "itself" as const },
        cannot: whyNotLendable(r),
        sharedWith: lent.filter((s) => s.ownerAccountId === r.id).map((s) => ({ workspaceId: s.targetWorkspaceId, name: names.get(s.targetWorkspaceId) ?? "A workspace" })),
      })),
      borrowed: rows.flatMap((r) => {
        const s = borrowed.find((b) => b.targetAccountId === r.id);
        return s ? [{ id: r.id, fromEmail: r.fromEmail, enabled: r.enabled, dailySendLimit: r.dailySendLimit, from: names.get(s.ownerWorkspaceId) ?? "Another workspace" }] : [];
      }),
    };
  }),

  /** Lend mailboxes of this workspace to another one. Says which could not be, and why. */
  shareMailboxes: adminWsProcedure
    .input(z.object({ accountIds: z.array(z.number().int().positive()).min(1).max(100), targetWorkspaceId: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      if (input.targetWorkspaceId === ctx.workspace.id) throw new TRPCError({ code: "BAD_REQUEST", message: "A workspace cannot share a mailbox with itself." });
      const target = (await adminWorkspacesOf(ctx.user.id, ctx.workspace.id)).find((w) => w.id === input.targetWorkspaceId);
      if (!target) throw new TRPCError({ code: "FORBIDDEN", message: "You can share a mailbox only with a workspace you are an admin of." });
      const shared: string[] = [];
      const refused: string[] = [];
      for (const accountId of Array.from(new Set(input.accountIds))) {
        try {
          const done = await lendMailbox({ ownerWorkspaceId: ctx.workspace.id, accountId, targetWorkspaceId: target.id, targetName: target.name, userId: ctx.user.id });
          if (!done.already) shared.push(done.fromEmail);
        } catch (e) {
          if (!(e instanceof TRPCError)) throw e;
          refused.push(e.message);
        }
      }
      if (shared.length > 0) {
        await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "mailbox_share", entityId: target.id, after: { sharedWithWorkspaceId: target.id, sharedWith: target.name, mailboxes: shared } });
        await recordAudit({ workspaceId: target.id, actorUserId: ctx.user.id, action: "update", entityType: "mailbox_share", entityId: ctx.workspace.id, after: { sharedFromWorkspaceId: ctx.workspace.id, sharedFrom: ctx.workspace.name, mailboxes: shared } });
      }
      return { shared, refused };
    }),

  /** Take back a mailbox this workspace lends. */
  unshareMailbox: adminWsProcedure
    .input(z.object({ accountId: z.number().int().positive(), targetWorkspaceId: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const share = (await mailboxShares()).find((s) => s.ownerWorkspaceId === ctx.workspace.id && s.ownerAccountId === input.accountId && s.targetWorkspaceId === input.targetWorkspaceId);
      if (!share) return { ok: true as const, removed: false };
      await endMailboxShare(share);
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "mailbox_share", entityId: share.targetWorkspaceId, after: { mailboxId: share.ownerAccountId, sharedWithWorkspaceId: share.targetWorkspaceId, stopped: true } });
      await recordAudit({ workspaceId: share.targetWorkspaceId, actorUserId: ctx.user.id, action: "update", entityType: "mailbox_share", entityId: ctx.workspace.id, after: { sharedFromWorkspaceId: ctx.workspace.id, stopped: true } });
      return { ok: true as const, removed: true };
    }),
});
