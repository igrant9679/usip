/**
 * workspaceSharing.ts — what one workspace shares with another besides its
 * keys (owner, 2026-12-31: "I'd like for CommunityForce workspace to be able
 * to share it's settings (including email senders) with the new FundMyOrg
 * workspace"). The mailboxes themselves: services/lentMailboxes; the settings:
 * services/sharedSettings; the voice agents (owner, 2027-01-02):
 * services/lentVoiceAgents.
 *
 * Who may do what, as for keys (routers/keyShares): lending takes an admin of
 * BOTH workspaces, since it changes what the borrower sends from; taking back
 * takes the lender's admin; giving up takes the borrower's
 * (`sendingAccounts.delete` on the borrowed mailbox, `voiceAgents.remove` on
 * the borrowed agent, `stopFollowing`).
 */
import { TRPCError } from "@trpc/server";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { sendingAccounts, voiceAgents, workspaceSettings } from "../../drizzle/schema";
import { recordAudit } from "../audit";
import { getDb } from "../db";
import { router } from "../_core/trpc";
import { adminWsProcedure, workspaceProcedure } from "../_core/workspace";
import { endMailboxShare, lendMailbox, mailboxShares, namesOf, whyNotLendable } from "../services/lentMailboxes";
import { agentNames, agentShares, endAgentShare, lendAgent, whyAgentNotLendable } from "../services/lentVoiceAgents";
import { ownKeyKinds } from "../services/keyShares";
import { plivoCreds } from "../services/plivo";
import { agentNumbers } from "@shared/voiceCapacity";
import { borrowedGroups, compareSettings, endSettingShare, lendSettings, settingShares } from "../services/sharedSettings";
import { groupInText, SETTING_GROUP_IDS, SETTING_GROUPS, settingGroup } from "@shared/settingGroups";
import { tokenFromRecipient } from "../sendgridInbound";
import { adminWorkspacesOf } from "./keyShares";

async function requireDb() {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  return db;
}

const groupId = z.enum(SETTING_GROUP_IDS);
const sameAddress = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The other workspace, if this person is an admin there too. */
async function targetOf(userId: number, here: number, targetWorkspaceId: number) {
  if (targetWorkspaceId === here) throw new TRPCError({ code: "BAD_REQUEST", message: "A workspace cannot share its settings with itself." });
  const target = (await adminWorkspacesOf(userId, here)).find((w) => w.id === targetWorkspaceId);
  if (!target) throw new TRPCError({ code: "FORBIDDEN", message: "You can share settings only with a workspace you are an admin of." });
  return target;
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
        /** Where answers to the borrower's email go: an address the mailbox names (or the borrower's Inbox, once it empties that), the borrower's own Inbox, or the mailbox itself. */
        // Naming itself is no other address, unless it is a SendGrid mailbox nobody reads: that Reply-to
        // keeps answers out of the Inbox (the page said the opposite for an hour, 2026-12-31).
        answers: r.replyTo && !tokenFromRecipient(r.replyTo) && (!sameAddress(r.replyTo, r.fromEmail) || (r.provider === "sendgrid" && !r.imapHost)) ? { to: "address" as const, address: r.replyTo, orInbox: r.provider === "sendgrid" && takesAnswers }
          : r.imapHost || (r.provider === "sendgrid" && takesAnswers) ? { to: "inbox" as const } : { to: "itself" as const },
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
    .input(z.object({ accountIds: z.array(z.number().int().positive()).min(1).max(500), targetWorkspaceId: z.number().int().positive() }))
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

  /** Take back mailboxes this workspace lends to another one. Those it doesn't lend it are left out. */
  unshareMailboxes: adminWsProcedure
    .input(z.object({ accountIds: z.array(z.number().int().positive()).min(1).max(500), targetWorkspaceId: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const here = ctx.workspace.id;
      const mine = (await mailboxShares()).filter((s) => s.ownerWorkspaceId === here && s.targetWorkspaceId === input.targetWorkspaceId && input.accountIds.includes(s.ownerAccountId));
      for (const share of mine) await endMailboxShare(share);
      if (mine.length > 0) {
        await recordAudit({ workspaceId: here, actorUserId: ctx.user.id, action: "update", entityType: "mailbox_share", entityId: input.targetWorkspaceId, after: { mailboxIds: mine.map((s) => s.ownerAccountId), sharedWithWorkspaceId: input.targetWorkspaceId, stopped: true } });
        await recordAudit({ workspaceId: input.targetWorkspaceId, actorUserId: ctx.user.id, action: "update", entityType: "mailbox_share", entityId: here, after: { sharedFromWorkspaceId: here, mailboxes: mine.length, stopped: true } });
      }
      return { removed: mine.length };
    }),

  /** This workspace's voice agents, whom each is lent to, and the ones it borrows. No keys, no account details. */
  voiceAgents: adminWsProcedure.query(async ({ ctx }) => {
    const db = await requireDb();
    const here = ctx.workspace.id;
    const [candidates, shares, rows, keys, account] = await Promise.all([
      adminWorkspacesOf(ctx.user.id, here),
      agentShares(),
      db.select().from(voiceAgents).where(eq(voiceAgents.workspaceId, here)).orderBy(asc(voiceAgents.name)),
      ownKeyKinds(here),
      plivoCreds(here),
    ]);
    const lent = shares.filter((s) => s.ownerWorkspaceId === here);
    const borrowed = shares.filter((s) => s.targetWorkspaceId === here);
    const names = await namesOf(Array.from(new Set([...lent.map((s) => s.targetWorkspaceId), ...borrowed.map((s) => s.ownerWorkspaceId)])));
    const held = await db.select({ id: workspaceSettings.workspaceId, at: workspaceSettings.aiCallsPausedAt }).from(workspaceSettings).where(inArray(workspaceSettings.workspaceId, [here, ...candidates.map((w) => w.id)]));
    const paused = new Set(held.filter((r) => r.at).map((r) => r.id));
    return {
      /** This workspace's own AI calls are on hold; that does not hold the others'. */
      pausedHere: paused.has(here),
      /** What a shared agent would lack: it calls over this workspace's phone account and speaks with its own key, never a borrowed one. */
      lacks: { phoneAccount: !account, voiceKey: !keys.has("xai") },
      workspaces: candidates.map((w) => ({ ...w, paused: paused.has(w.id) })),
      own: rows.filter((r) => !borrowed.some((s) => s.targetAgentId === r.id)).map((r) => ({
        id: r.id,
        name: r.name,
        active: r.status === "active",
        numbers: agentNumbers(r),
        transferNumber: r.transferNumber,
        /** What it is told to say names this workspace, so another one will want to change it. */
        namesUs: agentNames(r, ctx.workspace.name),
        cannot: whyAgentNotLendable(r),
        sharedWith: lent.filter((s) => s.ownerAgentId === r.id).map((s) => ({ workspaceId: s.targetWorkspaceId, name: names.get(s.targetWorkspaceId) ?? "A workspace", ownWords: s.ownWords })),
      })),
      borrowed: rows.flatMap((r) => {
        const s = borrowed.find((b) => b.targetAgentId === r.id);
        return s ? [{ id: r.id, name: r.name, active: r.status === "active", numbers: agentNumbers(r), from: names.get(s.ownerWorkspaceId) ?? "Another workspace" }] : [];
      }),
    };
  }),

  /** Lend voice agents of this workspace to another one. Says which could not be, and why. */
  shareVoiceAgents: adminWsProcedure
    .input(z.object({ agentIds: z.array(z.number().int().positive()).min(1).max(200), targetWorkspaceId: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      if (input.targetWorkspaceId === ctx.workspace.id) throw new TRPCError({ code: "BAD_REQUEST", message: "A workspace cannot share a voice agent with itself." });
      const target = (await adminWorkspacesOf(ctx.user.id, ctx.workspace.id)).find((w) => w.id === input.targetWorkspaceId);
      if (!target) throw new TRPCError({ code: "FORBIDDEN", message: "You can share a voice agent only with a workspace you are an admin of." });
      const shared: string[] = [];
      const refused: string[] = [];
      for (const agentId of Array.from(new Set(input.agentIds))) {
        try {
          const done = await lendAgent({ ownerWorkspaceId: ctx.workspace.id, agentId, targetWorkspaceId: target.id, userId: ctx.user.id });
          if (!done.already) shared.push(done.name);
        } catch (e) {
          if (!(e instanceof TRPCError)) throw e;
          refused.push(e.message);
        }
      }
      if (shared.length > 0) {
        await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "voice_agent_share", entityId: target.id, after: { sharedWithWorkspaceId: target.id, sharedWith: target.name, agents: shared } });
        await recordAudit({ workspaceId: target.id, actorUserId: ctx.user.id, action: "update", entityType: "voice_agent_share", entityId: ctx.workspace.id, after: { sharedFromWorkspaceId: ctx.workspace.id, sharedFrom: ctx.workspace.name, agents: shared } });
      }
      return { shared, refused };
    }),

  /** Take back voice agents this workspace lends to another one. Those it doesn't lend it are left out. */
  unshareVoiceAgents: adminWsProcedure
    .input(z.object({ agentIds: z.array(z.number().int().positive()).min(1).max(200), targetWorkspaceId: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const here = ctx.workspace.id;
      const mine = (await agentShares()).filter((s) => s.ownerWorkspaceId === here && s.targetWorkspaceId === input.targetWorkspaceId && input.agentIds.includes(s.ownerAgentId));
      for (const share of mine) await endAgentShare(share);
      if (mine.length > 0) {
        await recordAudit({ workspaceId: here, actorUserId: ctx.user.id, action: "update", entityType: "voice_agent_share", entityId: input.targetWorkspaceId, after: { agentIds: mine.map((s) => s.ownerAgentId), sharedWithWorkspaceId: input.targetWorkspaceId, stopped: true } });
        await recordAudit({ workspaceId: input.targetWorkspaceId, actorUserId: ctx.user.id, action: "update", entityType: "voice_agent_share", entityId: here, after: { sharedFromWorkspaceId: here, agents: mine.length, stopped: true } });
      }
      return { removed: mine.length };
    }),

  /** What this workspace follows of another's settings, for the pages that edit them. Every member may know. */
  followed: workspaceProcedure.query(async ({ ctx }) =>
    (await borrowedGroups(ctx.workspace.id)).map(({ group, label, from }) => ({ group, label, from }))),

  /** Each group of settings: who follows it, whom it follows here, and which workspaces can't take it. */
  settings: adminWsProcedure.query(async ({ ctx }) => {
    const here = ctx.workspace.id;
    const [candidates, shares, mine] = await Promise.all([adminWorkspacesOf(ctx.user.id, here), settingShares(), borrowedGroups(here)]);
    const lent = shares.filter((s) => s.ownerWorkspaceId === here);
    const names = await namesOf(Array.from(new Set(lent.map((s) => s.targetWorkspaceId))));
    return SETTING_GROUPS.map((g) => {
      const same = shares.filter((s) => s.settingGroup === g.id && s.ownerWorkspaceId !== here);
      return {
        id: g.id, label: g.label, inText: groupInText(g), what: g.what,
        from: mine.find((m) => m.group === g.id)?.from ?? null,
        sharedWith: lent.filter((s) => s.settingGroup === g.id).map((s) => ({ workspaceId: s.targetWorkspaceId, name: names.get(s.targetWorkspaceId) ?? "A workspace" })),
        cannot: candidates.flatMap((w) =>
          same.some((s) => s.targetWorkspaceId === w.id) ? [{ workspaceId: w.id, why: `Follows another workspace in ${w.name} already.` }]
            : same.some((s) => s.ownerWorkspaceId === w.id) ? [{ workspaceId: w.id, why: `${w.name} shares its own with another workspace.` }] : []),
      };
    });
  }),

  /** What sharing these groups would change in the other workspace, before anything does. */
  compareSettings: adminWsProcedure
    .input(z.object({ groups: z.array(groupId).min(1), targetWorkspaceId: z.number().int().positive() }))
    .query(async ({ ctx, input }) => {
      const target = await targetOf(ctx.user.id, ctx.workspace.id, input.targetWorkspaceId);
      return compareSettings(ctx.workspace.id, target.id, input.groups);
    }),

  /** Let another workspace follow groups of this one's settings. Says which could not be, and why. */
  shareSettings: adminWsProcedure
    .input(z.object({ groups: z.array(groupId).min(1), targetWorkspaceId: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const target = await targetOf(ctx.user.id, ctx.workspace.id, input.targetWorkspaceId);
      const shared: string[] = [];
      const refused: string[] = [];
      for (const id of Array.from(new Set(input.groups))) {
        try {
          const done = await lendSettings({ ownerWorkspaceId: ctx.workspace.id, targetWorkspaceId: target.id, targetName: target.name, groupId: id, userId: ctx.user.id });
          if (!done.already) shared.push(settingGroup(id)!.label);
        } catch (e) {
          if (!(e instanceof TRPCError)) throw e;
          refused.push(e.message);
        }
      }
      if (shared.length > 0) {
        await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "settings_share", entityId: target.id, after: { sharedWithWorkspaceId: target.id, sharedWith: target.name, settings: shared } });
        await recordAudit({ workspaceId: target.id, actorUserId: ctx.user.id, action: "update", entityType: "settings_share", entityId: ctx.workspace.id, after: { followsWorkspaceId: ctx.workspace.id, follows: ctx.workspace.name, settings: shared } });
      }
      return { shared, refused };
    }),

  /** Stop lending groups: the other workspace keeps the settings as its own, or gets back what it had. */
  unshareSettings: adminWsProcedure
    .input(z.object({ groups: z.array(groupId).min(1), targetWorkspaceId: z.number().int().positive(), keep: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const here = ctx.workspace.id;
      const mine = (await settingShares()).filter((s) => s.ownerWorkspaceId === here && s.targetWorkspaceId === input.targetWorkspaceId && (input.groups as string[]).includes(s.settingGroup));
      for (const share of mine) await endSettingShare(share, { keep: input.keep });
      if (mine.length > 0) {
        const what = { settings: mine.map((s) => settingGroup(s.settingGroup)?.label ?? s.settingGroup), stopped: true, kept: input.keep };
        await recordAudit({ workspaceId: here, actorUserId: ctx.user.id, action: "update", entityType: "settings_share", entityId: input.targetWorkspaceId, after: { sharedWithWorkspaceId: input.targetWorkspaceId, ...what } });
        await recordAudit({ workspaceId: input.targetWorkspaceId, actorUserId: ctx.user.id, action: "update", entityType: "settings_share", entityId: here, after: { followsWorkspaceId: here, ...what } });
      }
      return { removed: mine.length };
    }),

  /** The follower's way out, with the same choice. */
  stopFollowing: adminWsProcedure
    .input(z.object({ group: groupId, keep: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const share = (await settingShares()).find((s) => s.targetWorkspaceId === ctx.workspace.id && s.settingGroup === input.group);
      if (!share) return { ok: true as const, removed: false };
      await endSettingShare(share, { keep: input.keep });
      const what = { settings: settingGroup(input.group)!.label, stopped: true, kept: input.keep };
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "settings_share", entityId: share.ownerWorkspaceId, after: { followsWorkspaceId: share.ownerWorkspaceId, ...what } });
      await recordAudit({ workspaceId: share.ownerWorkspaceId, actorUserId: ctx.user.id, action: "update", entityType: "settings_share", entityId: ctx.workspace.id, after: { sharedWithWorkspaceId: ctx.workspace.id, ...what } });
      return { ok: true as const, removed: true };
    }),
});
