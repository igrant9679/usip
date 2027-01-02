/**
 * Unipile multichannel tRPC router
 * Handles account connection, inbox, messaging, LinkedIn invitations.
 */

import { TRPCError } from "@trpc/server";
import { and, count, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "../db";
import {
  activities,
  sendingAccounts,
  unipileAccounts,
  unipileInvites,
  unipileMessages,
  workspaceSettings,
} from "../../drizzle/schema";
import {
  cancelSentInvitation,
  commentOnPost,
  createPost,
  deleteUnipileAccount,
  generateHostedAuthLink,
  getChatMessages,
  listChats,
  listRelations,
  listSentInvitations,
  listUnipileAccounts,
  listUserPosts,
  patchChat,
  reactToPost,
  registerWebhook,
  resolveLinkedInSearchParameter,
  searchLinkedIn,
  sendLinkedInInvitation,
  sendMessage,
  type UnipileChat,
  type UnipileLinkedInSearchHit,
} from "../lib/unipile";
import { router } from "../_core/trpc";
import { adminWsProcedure, workspaceProcedure } from "../_core/workspace";
import { stripNameCredentials } from "../services/enrichment/personName";
import { genuineSocialReplyScope } from "../services/replyScope";
import { markChatAnswered } from "../services/questionTask";
import { assertOutboundNotPaused } from "../services/outboundPause";
import { extractLinkedInIdentifier } from "../services/linkedinLookup";
import { describeSuppression, findSuppression, recordSuppressionTarget } from "../services/suppression";
import { affectedRowsOf } from "../_core/claim";
import { assertOwnSettings } from "../services/sharedSettings";

/**
 * Who a hand-sent LinkedIn action is for: the slug of a profile URL, or an id
 * given as is (a provider id such as "ACoAA…" or a bare slug). Null for a URL
 * that is not a LinkedIn profile.
 */
export function linkedInRecipient(input: string): string | null {
  const s = input.trim();
  if (!s) return null;
  if (/linkedin\.com/i.test(s) || /^https?:\/\//i.test(s)) return extractLinkedInIdentifier(s);
  return /^[A-Za-z0-9_-]{2,200}$/.test(s) ? s : null;
}

/**
 * Refuses a hand-sent invite or first message to someone on either stop list
 * (app-wide review 2026-12-24): an email by hand to the same person was
 * refused, and these two asked nothing. By person, address and profile, not
 * company domain, as the one-off email (O34). A reply in a conversation that
 * already exists isn't asked: the rep is answering what is on the screen.
 */
async function assertNotSuppressedOnLinkedIn(
  workspaceId: number,
  who: { contactId?: number; leadId?: number; profile?: string | null },
): Promise<void> {
  const target = await recordSuppressionTarget(workspaceId, {
    relatedType: who.contactId ? "contact" : who.leadId ? "lead" : null,
    relatedId: who.contactId ?? who.leadId ?? null,
  });
  // The profile typed may not be the record's own: both count.
  for (const linkedinUrl of new Set([who.profile ?? null, target.linkedinUrl ?? null])) {
    const hit = await findSuppression(workspaceId, { ...target, linkedinUrl }, "linkedin", { domain: false });
    if (hit) throw new TRPCError({ code: "BAD_REQUEST", message: `Not sent: this person's ${describeSuppression(hit)}.` });
  }
}

// ─── Provider metadata ────────────────────────────────────────────────────────

export const PROVIDER_META: Record<
  string,
  { label: string; color: string; icon: string }
> = {
  LINKEDIN: { label: "LinkedIn", color: "#0A66C2", icon: "linkedin" },
  WHATSAPP: { label: "WhatsApp", color: "#25D366", icon: "whatsapp" },
  INSTAGRAM: { label: "Instagram", color: "#E1306C", icon: "instagram" },
  MESSENGER: { label: "Messenger", color: "#0084FF", icon: "messenger" },
  TELEGRAM: { label: "Telegram", color: "#2AABEE", icon: "telegram" },
  TWITTER: { label: "X (Twitter)", color: "#000000", icon: "twitter" },
  MICROSOFT: { label: "Outlook", color: "#0078D4", icon: "outlook" },
  IMAP: { label: "IMAP Email", color: "#6B7280", icon: "mail" },
};

const ALL_PROVIDERS = [
  "LINKEDIN",
  "WHATSAPP",
  "INSTAGRAM",
  "MESSENGER",
  "TELEGRAM",
  "TWITTER",
  "MICROSOFT",
  "IMAP",
];

/** A search with keywords, or with at least one filter that holds a value (P149). */
export function linkedInSearchHasTerms(keywords: string | undefined, filters: Record<string, unknown> | undefined): boolean {
  if (keywords?.trim()) return true;
  const holds = (v: unknown): boolean =>
    Array.isArray(v) ? v.some(holds) : v && typeof v === "object" ? Object.values(v).some(holds)
      : typeof v === "number" ? Number.isFinite(v) : typeof v === "string" ? v.trim() !== "" : v === true;
  return Object.values(filters ?? {}).some(holds);
}

/**
 * One LinkedIn search hit as the vendor sent it → the fields an import uses,
 * or null when it is not a hit at all (P75). Tolerant per field: null is
 * absent, a number is text, `company` may be `{ name }`, and an over-long
 * value is cut, so one odd field never fails the rest.
 */
export function searchHitFields(raw: unknown): {
  name?: string; first_name?: string; last_name?: string; title?: string; headline?: string;
  occupation?: string; company?: string; location?: string; url?: string;
} | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const h = raw as Record<string, unknown>;
  const text = (v: unknown, max = 300): string | undefined => {
    const s = typeof v === "string" ? v : typeof v === "number" && Number.isFinite(v) ? String(v) : "";
    return s.trim().slice(0, max) || undefined;
  };
  const company = text(h.company, 200)
    ?? (h.company && typeof h.company === "object" ? text((h.company as Record<string, unknown>).name, 200) : undefined);
  // Only a LinkedIn address is a profile URL.
  const url = [text(h.public_profile_url, 500), text(h.profile_url, 500)].find((u) => !!u && /(^|\.|\/\/)linkedin\.com\//i.test(u));
  return {
    name: text(h.name), first_name: text(h.first_name, 80), last_name: text(h.last_name, 80),
    title: text(h.title, 200), headline: text(h.headline, 200), occupation: text(h.occupation, 200),
    company, location: text(h.location, 200), url,
  };
}

// ─── Router ───────────────────────────────────────────────────────────────────

export const unipileRouter = router({
  /**
   * Generate a Hosted Auth Wizard link for the current user.
   * The frontend redirects the user to the returned URL.
   */
  generateConnectLink: workspaceProcedure
    .input(
      z.object({
        providers: z.array(z.string()).optional(), // defaults to all
        reconnectAccountId: z.string().optional(),
        origin: z.string().optional(), // window.location.origin from frontend
        // Which in-app page the hosted wizard returns to on success. A closed
        // enum mapped to a fixed path below — never an arbitrary URL, so this
        // can't be abused as an open redirect.
        returnTo: z.enum(["connected-accounts", "settings"]).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      // Use MANUS_APP_URL (deployed app URL) so Unipile can reach our webhook.
      // Fall back to the origin passed by the frontend, then to VITE_FRONTEND_FORGE_API_URL.
      const appBase = (
        process.env.MANUS_APP_URL ||
        input.origin ||
        process.env.VITE_FRONTEND_FORGE_API_URL ||
        ""
      ).replace(/\/$/, "");
      const notifyUrl = `${appBase}/api/unipile/account-webhook?userId=${ctx.user.id}&workspaceId=${ctx.workspace.id}`;
      const returnPath =
        input.returnTo === "settings" ? "/v2/settings/social-accounts" : "/v2/settings/connected-accounts";
      const successRedirectUrl = `${appBase}${returnPath}?connected=1`;
      const expiresOn = new Date(Date.now() + 30 * 60 * 1000).toISOString(); // 30 min

      // Unipile's hosted-auth-link endpoint accepts `providers` as a single
      // string. Their docs / SDK example only verifies "*" (all providers)
      // — sending a specific provider name like "MICROSOFT" still triggers
      // "Expected union value" against their schema. Going with "*" for now
      // and letting the user pick the channel inside the hosted wizard;
      // the UI multi-select serves as an in-app shortlist hint only.
      //
      // The frontend's input.providers array is currently ignored; revisit
      // if Unipile clarifies the per-provider request shape (it may need to
      // be `[{ provider: "MICROSOFT", scopes: [...] }]` or similar).
      const providerArg: string = "*";

      const result = await generateHostedAuthLink({
        type: input.reconnectAccountId ? "reconnect" : "create",
        providers: providerArg,
        expiresOn,
        notifyUrl,
        successRedirectUrl,
        name: String(ctx.user.id),
        reconnectAccount: input.reconnectAccountId,
      });
      return { url: result.url };
    }),

  /**
   * List all Unipile accounts connected by the current user.
   */
  listConnectedAccounts: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
    const rows = await db
      .select()
      .from(unipileAccounts)
      .where(
        and(
          eq(unipileAccounts.workspaceId, ctx.workspace.id),
          eq(unipileAccounts.userId, ctx.user.id),
        ),
      )
      .orderBy(desc(unipileAccounts.createdAt));
    return rows;
  }),

  /**
   * Disconnect (delete) a Unipile account.
   */
  disconnectAccount: workspaceProcedure
    .input(z.object({ unipileAccountId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      // Verify ownership — the caller's, in this workspace, which is the only
      // row the delete below can remove (audit 2026-10-20, O32).
      const [row] = await db
        .select()
        .from(unipileAccounts)
        .where(
          and(
            eq(unipileAccounts.unipileAccountId, input.unipileAccountId),
            eq(unipileAccounts.userId, ctx.user.id),
            eq(unipileAccounts.workspaceId, ctx.workspace.id),
          ),
        )
        .limit(1);
      if (!row) throw new TRPCError({ code: "NOT_FOUND" });

      try {
        await deleteUnipileAccount(input.unipileAccountId);
      } catch {
        // If already removed from Unipile, continue with local cleanup
      }

      await db
        .delete(unipileAccounts)
        .where(and(
          eq(unipileAccounts.unipileAccountId, input.unipileAccountId),
          eq(unipileAccounts.workspaceId, ctx.workspace.id),
        ));
      // Its bridged mailbox stops sending (audit 2026-10-20, O33): left enabled,
      // a sequence or the send fallback could still pick a mailbox whose account
      // is gone. Disabled, not deleted, so its history and settings stay; a
      // reconnect makes a new bridge and leaves this one off.
      await db
        .update(sendingAccounts)
        .set({ enabled: false })
        .where(and(
          eq(sendingAccounts.unipileAccountId, input.unipileAccountId),
          eq(sendingAccounts.workspaceId, ctx.workspace.id),
        ));

      return { success: true };
    }),

  /**
   * Get the unified inbox: recent chats across all connected accounts.
   */
  getInbox: workspaceProcedure
    .input(
      z.object({
        provider: z.string().optional(),
        cursor: z.string().optional(),
        limit: z.number().min(1).max(50).default(20),
      }),
    )
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      // Get user's connected accounts
      const accounts = await db
        .select()
        .from(unipileAccounts)
        .where(
          and(
            eq(unipileAccounts.workspaceId, ctx.workspace.id),
            eq(unipileAccounts.userId, ctx.user.id),
          ),
        );

      if (!accounts.length) return { chats: [], hasMore: false, failed: [] as string[] };

      // Filter by provider if requested
      const targetAccounts = input.provider
        ? accounts.filter((a) => a.provider === input.provider)
        : accounts;

      if (!targetAccounts.length) return { chats: [], hasMore: false, failed: [] as string[] };

      const chatResults = await Promise.allSettled(
        targetAccounts.map((acc) =>
          listChats({
            accountId: acc.unipileAccountId,
            limit: input.limit,
            cursor: input.cursor,
          }),
        ),
      );

      /**
       * Newest first across every account, THEN cut (sweep 2026-12-12). The
       * lists were joined account by account and cut, so one busy account
       * filled the page and the next never appeared. An account that could not
       * be read is named, instead of looking like one with no conversations.
       */
      const movedAt = (c: UnipileChat) => Date.parse(c.timestamp ?? c.last_message?.created_at ?? "") || 0;
      const allChats = chatResults
        .flatMap((r) => (r.status === "fulfilled" ? r.value.items : []))
        .sort((a, b) => movedAt(b) - movedAt(a));
      const failed = targetAccounts.filter((_, i) => chatResults[i]!.status === "rejected").map((a) => a.displayName || a.provider);
      const chats = allChats.slice(0, input.limit);
      return { chats, hasMore: allChats.length > input.limit, failed };
    }),

  /**
   * Get messages for a specific chat.
   */
  getChatMessages: workspaceProcedure
    .input(
      z.object({
        chatId: z.string(),
        cursor: z.string().optional(),
        limit: z.number().min(1).max(100).default(30),
      }),
    )
    .query(async ({ ctx, input }) => {
      // Only a chat on one of the caller's own accounts here (audit 2026-10-20,
      // O32): the vendor answers for any chat id under the platform's key, so
      // any member could read any workspace's conversation by its id.
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const own = await db
        .select({ id: unipileAccounts.unipileAccountId })
        .from(unipileAccounts)
        .where(and(eq(unipileAccounts.workspaceId, ctx.workspace.id), eq(unipileAccounts.userId, ctx.user.id)));
      if (own.length === 0) return { items: [] };
      const result = await getChatMessages(input.chatId, {
        cursor: input.cursor,
        limit: input.limit,
      });
      const mine = new Set(own.map((a) => a.id));
      if (result.items.some((m) => !mine.has(m.account_id))) {
        throw new TRPCError({ code: "FORBIDDEN", message: "That chat isn't on one of your connected accounts." });
      }
      return result;
    }),

  /**
   * Mark a chat read/unread via the vendor (PATCH setReadStatus — supported
   * for LinkedIn + WhatsApp per Unipile's reference; other providers may
   * reject, surfaced as a friendly error). The chat's account must be one of
   * the caller's own connected accounts.
   *
   * NOTE: archive was deliberately NOT built — Unipile's setArchiveStatus is
   * WhatsApp-only, and this inbox is primarily LinkedIn.
   */
  setChatRead: workspaceProcedure
    .input(z.object({
      unipileAccountId: z.string().min(1).max(200),
      chatId: z.string().min(1).max(500),
      read: z.boolean().default(true),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const [own] = await db
        .select({ id: unipileAccounts.id })
        .from(unipileAccounts)
        .where(and(
          eq(unipileAccounts.workspaceId, ctx.workspace.id),
          eq(unipileAccounts.userId, ctx.user.id),
          eq(unipileAccounts.unipileAccountId, input.unipileAccountId),
        ));
      if (!own) throw new TRPCError({ code: "FORBIDDEN", message: "That chat isn't on one of your connected accounts." });
      try {
        await patchChat(input.chatId, { action: "setReadStatus", value: input.read });
      } catch (e) {
        const msg = (e as Error).message ?? "";
        throw new TRPCError({
          code: "BAD_GATEWAY",
          message: /not.?supported|invalid/i.test(msg)
            ? "Read status isn't supported for this provider."
            : "Couldn't update the chat — try again.",
        });
      }
      return { ok: true as const };
    }),

  /**
   * Send a message via Unipile (to existing chat or new chat).
   */
  sendMessage: workspaceProcedure
    .input(
      z.object({
        chatId: z.string().optional(),
        unipileAccountId: z.string(),
        attendeesIds: z.array(z.string()).optional(),
        /** A LinkedIn profile URL or id to start a conversation with (R44). */
        recipientProfile: z.string().trim().min(1).max(500).optional(),
        text: z.string().min(1).max(4000),
        linkedContactId: z.number().optional(),
        linkedLeadId: z.number().optional(),
        linkedOpportunityId: z.number().optional(),
        linkedinInmail: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      // Pause all outbound holds person sends too (owner, 2026-10-06: "Block everything").
      await assertOutboundNotPaused(ctx.workspace.id);
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      // Verify account ownership — in THIS workspace, as sendLinkedInInvite
      // does: the same user's account connected elsewhere is not this one's.
      const [account] = await db
        .select()
        .from(unipileAccounts)
        .where(
          and(
            eq(unipileAccounts.unipileAccountId, input.unipileAccountId),
            eq(unipileAccounts.userId, ctx.user.id),
            eq(unipileAccounts.workspaceId, ctx.workspace.id),
          ),
        )
        .limit(1);
      if (!account) throw new TRPCError({ code: "NOT_FOUND", message: "Account not found" });

      // A profile starts a new conversation with that person as the attendee,
      // as the sequence engine does (R44). The drawer put the profile URL in
      // chatId, which names an EXISTING conversation, so no DM ever started.
      let attendeesIds = input.attendeesIds;
      if (!input.chatId && !attendeesIds?.length && input.recipientProfile) {
        const who = linkedInRecipient(input.recipientProfile);
        if (!who) throw new TRPCError({ code: "BAD_REQUEST", message: "That isn't a LinkedIn profile URL or id." });
        attendeesIds = [who];
      }
      if (!input.chatId && !attendeesIds?.length) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Say who the message is to." });
      }
      if (!input.chatId) {
        await assertNotSuppressedOnLinkedIn(ctx.workspace.id, {
          contactId: input.linkedContactId, leadId: input.linkedLeadId,
          profile: String(account.provider).toUpperCase() === "LINKEDIN" ? attendeesIds?.[0] ?? null : null,
        });
      }

      // The LinkedIn limit gate (audit 2026-10-20, O11): a person's own DM is
      // still activity on the account the gate protects. Person-initiated, so
      // it may go while the account's automation is switched off; the caps,
      // spacing and hours still apply, and it counts.
      const isLinkedIn = String(account.provider).toUpperCase() === "LINKEDIN";
      const { checkLinkedInAction, recordLinkedInAction } = await import("../services/linkedin/activityGate");
      if (isLinkedIn) {
        const gate = await checkLinkedInAction({ workspaceId: ctx.workspace.id, unipileAccountId: input.unipileAccountId, kind: "message", personInitiated: true });
        if (!gate.allowed) throw new TRPCError({ code: "BAD_REQUEST", message: `Held by LinkedIn limits: ${gate.message ?? gate.reason ?? "cap reached"}` });
      }

      const result = await sendMessage({
        chatId: input.chatId,
        accountId: input.unipileAccountId,
        attendeesIds,
        text: input.text,
        linkedinInmail: input.linkedinInmail,
      });
      if (isLinkedIn) {
        await recordLinkedInAction({ workspaceId: ctx.workspace.id, unipileAccountId: input.unipileAccountId, kind: "message", source: "manual", targetIdentifier: attendeesIds?.[0] ?? null });
      }

      // Store message record. recipientProviderId is not decoration: it is one
      // of the three facts genuineSocialReplyScope() asks about, so a rep's
      // hand-sent opener that omits it makes the eventual reply unmatchable
      // and the reply then reads as a stranger's DM (2026-09-20).
      await db.insert(unipileMessages).values({
        workspaceId: ctx.workspace.id,
        unipileAccountId: input.unipileAccountId,
        provider: account.provider,
        chatId: input.chatId ?? result.chatId ?? result.id,
        messageId: result.id,
        direction: "outbound",
        senderName: ctx.user.name ?? undefined,
        recipientProviderId: attendeesIds?.[0] ?? null,
        text: input.text,
        linkedContactId: input.linkedContactId,
        linkedLeadId: input.linkedLeadId,
        linkedOpportunityId: input.linkedOpportunityId,
      });
      // It is on its way: a failure here must not read as a message that wasn't sent.
      if (input.chatId) await markChatAnswered(db, ctx.workspace.id, input.chatId).catch((e) => console.error("[unipile] marking a question answered failed:", (e as Error)?.message ?? e));

      // Create activity record
      const relatedId = input.linkedOpportunityId ?? input.linkedLeadId ?? input.linkedContactId;
      const relatedType = input.linkedOpportunityId ? "opportunity" : input.linkedLeadId ? "lead" : "contact";
      if (relatedId) {
        await db.insert(activities).values({
          workspaceId: ctx.workspace.id,
          type: "email",
          relatedType,
          relatedId,
          subject: `${PROVIDER_META[account.provider]?.label ?? account.provider} message`,
          body: input.text,
          actorUserId: ctx.user.id,
        });
      }

      return { messageId: result.id };
    }),

  /**
   * Send a LinkedIn connection invitation.
   */
  sendLinkedInInvite: workspaceProcedure
    .input(
      z.object({
        unipileAccountId: z.string(),
        recipientProviderId: z.string(),
        recipientName: z.string().optional(),
        message: z.string().max(300).optional(),
        linkedContactId: z.number().optional(),
        linkedLeadId: z.number().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      // Pause all outbound holds person sends too (owner, 2026-10-06: "Block everything").
      await assertOutboundNotPaused(ctx.workspace.id);
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      // Verify account ownership — scoped to the CURRENT workspace
      // (2026-09-20): this proc could previously send from an account the
      // same user connected in a DIFFERENT workspace.
      const [account] = await db
        .select()
        .from(unipileAccounts)
        .where(
          and(
            eq(unipileAccounts.unipileAccountId, input.unipileAccountId),
            eq(unipileAccounts.userId, ctx.user.id),
            eq(unipileAccounts.workspaceId, ctx.workspace.id),
          ),
        )
        .limit(1);
      if (!account) throw new TRPCError({ code: "NOT_FOUND" });
      await assertNotSuppressedOnLinkedIn(ctx.workspace.id, {
        contactId: input.linkedContactId, leadId: input.linkedLeadId, profile: linkedInRecipient(input.recipientProviderId),
      });

      // The same safety gate every automated invite path obeys (daily and
      // weekly caps, spacing, warmup). A manual click is still LinkedIn
      // activity on the account the gate is protecting.
      const { checkLinkedInAction, recordLinkedInAction } = await import("../services/linkedin/activityGate");
      const inviteGate = await checkLinkedInAction({ workspaceId: ctx.workspace.id, unipileAccountId: input.unipileAccountId, kind: "invite" });
      if (!inviteGate.allowed) {
        throw new TRPCError({ code: "BAD_REQUEST", message: `Held by LinkedIn limits: ${inviteGate.reason ?? "cap reached"}` });
      }

      // The drawer sends the profile as typed; a URL is not a provider id (R44).
      const recipientProviderId = linkedInRecipient(input.recipientProviderId);
      if (!recipientProviderId) throw new TRPCError({ code: "BAD_REQUEST", message: "That isn't a LinkedIn profile URL or id." });
      await sendLinkedInInvitation({
        accountId: input.unipileAccountId,
        providerId: recipientProviderId,
        message: input.message,
      });
      await recordLinkedInAction({ workspaceId: ctx.workspace.id, unipileAccountId: input.unipileAccountId, kind: "invite" });

      // Store invite record
      await db.insert(unipileInvites).values({
        workspaceId: ctx.workspace.id,
        userId: ctx.user.id,
        unipileAccountId: input.unipileAccountId,
        recipientProviderId,
        recipientName: input.recipientName,
        message: input.message,
        status: "pending",
        linkedContactId: input.linkedContactId,
        linkedLeadId: input.linkedLeadId,
      });

      // Create activity
      const invRelatedId = input.linkedLeadId ?? input.linkedContactId;
      const invRelatedType = input.linkedLeadId ? "lead" : "contact";
      if (invRelatedId) {
        await db.insert(activities).values({
          workspaceId: ctx.workspace.id,
          type: "linkedin",
          relatedType: invRelatedType,
          relatedId: invRelatedId,
          subject: `LinkedIn connection request sent to ${input.recipientName ?? input.recipientProviderId}`,
          actorUserId: ctx.user.id,
        });
      }

      return { success: true };
    }),

  /**
   * Get stored messages for a contact/lead/opportunity (from DB, not Unipile API).
   */
  getStoredMessages: workspaceProcedure
    .input(
      z.object({
        linkedContactId: z.number().optional(),
        linkedLeadId: z.number().optional(),
        linkedOpportunityId: z.number().optional(),
        limit: z.number().default(50),
      }),
    )
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const conditions = [eq(unipileMessages.workspaceId, ctx.workspace.id)];
      if (input.linkedContactId)
        conditions.push(eq(unipileMessages.linkedContactId, input.linkedContactId));
      if (input.linkedLeadId)
        conditions.push(eq(unipileMessages.linkedLeadId, input.linkedLeadId));
      if (input.linkedOpportunityId)
        conditions.push(eq(unipileMessages.linkedOpportunityId, input.linkedOpportunityId));

      return db
        .select()
        .from(unipileMessages)
        .where(and(...conditions))
        .orderBy(desc(unipileMessages.createdAt))
        .limit(input.limit);
    }),

  /**
   * Get stored LinkedIn invites for a contact/lead.
   */
  getStoredInvites: workspaceProcedure
    .input(
      z.object({
        linkedContactId: z.number().optional(),
        linkedLeadId: z.number().optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const conditions = [eq(unipileInvites.workspaceId, ctx.workspace.id)];
      if (input.linkedContactId)
        conditions.push(eq(unipileInvites.linkedContactId, input.linkedContactId));
      if (input.linkedLeadId)
        conditions.push(eq(unipileInvites.linkedLeadId, input.linkedLeadId));

      return db
        .select()
        .from(unipileInvites)
        .where(and(...conditions))
        .orderBy(desc(unipileInvites.sentAt))
        .limit(20);
    }),

  /**
   * Aggregate Unipile multichannel metrics for the Dashboard widget.
   * Returns: messages sent (last 30d), connections made (accepted invites),
   * acceptance rate %, and messages-by-provider breakdown.
   */
  metrics: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
    const since30d = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

    // Total outbound messages in last 30 days
    const [msgRow] = await db
      .select({ total: count() })
      .from(unipileMessages)
      .where(
        and(
          eq(unipileMessages.workspaceId, ctx.workspace.id),
          eq(unipileMessages.direction, "outbound"),
          gte(unipileMessages.createdAt, since30d),
        ),
      );
    const messagesSent = Number(msgRow?.total ?? 0);

    // Total invites sent (all time for denominator, last 30d for numerator)
    const [invTotalRow] = await db
      .select({ total: count() })
      .from(unipileInvites)
      .where(eq(unipileInvites.workspaceId, ctx.workspace.id));
    const invitesTotal = Number(invTotalRow?.total ?? 0);

    const [invAcceptedRow] = await db
      .select({ total: count() })
      .from(unipileInvites)
      .where(
        and(
          eq(unipileInvites.workspaceId, ctx.workspace.id),
          eq(unipileInvites.status, "accepted"),
        ),
      );
    const connectionsAccepted = Number(invAcceptedRow?.total ?? 0);
    const acceptanceRate =
      invitesTotal > 0 ? Math.round((connectionsAccepted / invitesTotal) * 100) : 0;

    // Messages by provider (last 30d)
    const byProviderRows = await db
      .select({
        provider: unipileMessages.provider,
        total: count(),
      })
      .from(unipileMessages)
      .where(
        and(
          eq(unipileMessages.workspaceId, ctx.workspace.id),
          eq(unipileMessages.direction, "outbound"),
          gte(unipileMessages.createdAt, since30d),
        ),
      )
      .groupBy(unipileMessages.provider)
      .orderBy(sql`count(*) desc`);

    const byProvider = byProviderRows.map((r) => ({
      provider: r.provider,
      count: Number(r.total),
    }));

    return {
      messagesSent,
      connectionsAccepted,
      invitesTotal,
      acceptanceRate,
      byProvider,
    };
  }),

  /**
   * One-time admin action: register Unipile's mail webhook to point at our
   * /api/unipile/mail-webhook endpoint. Returns the Unipile webhook id.
   *
   * Idempotent on Unipile's side per request_url+source; if you call this
   * twice you may get back two webhook ids — list/delete via Unipile
   * dashboard if you need to clean up.
   *
   * Admin-only because it affects every account connected to this DSN.
   */
  registerMailWebhook: adminWsProcedure
    .input(z.object({ origin: z.string().optional() }).default({}))
    .mutation(async ({ input }) => {
      const appBase = (
        process.env.MANUS_APP_URL ||
        input.origin ||
        process.env.VITE_FRONTEND_FORGE_API_URL ||
        ""
      ).replace(/\/$/, "");
      if (!appBase) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "Velocity doesn't know its own web address here, so nothing was registered.",
        });
      }
      const requestUrl = `${appBase}/api/unipile/mail-webhook`;
      const result = await registerWebhook({
        requestUrl,
        source: "email",
        // Unipile echoes this back as a Unipile-Auth header on every
        // delivery; the webhook endpoints verify it when the env var is set.
        secretKey: process.env.UNIPILE_WEBHOOK_SECRET || undefined,
      });
      // result.id may be null if Unipile's response shape doesn't include
      // one (we've observed at least three variants). The toast on the
      // client handles that gracefully.
      return { webhookId: result.id, requestUrl, raw: result.raw };
    }),

  /**
   * One-time admin action: register Unipile's messaging webhook so inbound
   * social/chat messages (LinkedIn DMs, etc.) arrive in real time and feed the
   * Conversation Autopilot (classify → book meeting).
   */
  registerMessagingWebhook: adminWsProcedure
    .input(z.object({ origin: z.string().optional() }).default({}))
    .mutation(async ({ input }) => {
      const appBase = (
        process.env.MANUS_APP_URL ||
        input.origin ||
        process.env.VITE_FRONTEND_FORGE_API_URL ||
        ""
      ).replace(/\/$/, "");
      if (!appBase) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "Velocity doesn't know its own web address here, so nothing was registered.",
        });
      }
      const requestUrl = `${appBase}/api/unipile/messaging-webhook`;
      const result = await registerWebhook({
        requestUrl,
        source: "messaging",
        secretKey: process.env.UNIPILE_WEBHOOK_SECRET || undefined,
      });
      return { webhookId: result.id, requestUrl, raw: result.raw };
    }),

  /**
   * One-time admin action: register Unipile's `users` webhook so new_relation
   * (invitation-accepted) events reach /api/unipile/users-webhook and trigger
   * the Social Autopilot opener.
   */
  registerUsersWebhook: adminWsProcedure
    .input(z.object({ origin: z.string().optional() }).default({}))
    .mutation(async ({ input }) => {
      const appBase = (
        process.env.MANUS_APP_URL ||
        input.origin ||
        process.env.VITE_FRONTEND_FORGE_API_URL ||
        ""
      ).replace(/\/$/, "");
      if (!appBase) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "Velocity doesn't know its own web address here, so nothing was registered.",
        });
      }
      const requestUrl = `${appBase}/api/unipile/users-webhook`;
      const result = await registerWebhook({
        requestUrl,
        source: "users",
        secretKey: process.env.UNIPILE_WEBHOOK_SECRET || undefined,
      });
      return { webhookId: result.id, requestUrl, raw: result.raw };
    }),

  /**
   * One-time admin action: register Unipile's calendar_event webhook so
   * calendar_event_created / _updated / _deleted events stream into
   * /api/unipile/calendar-webhook. Same idempotency caveat as mail.
   */
  registerCalendarWebhook: adminWsProcedure
    .input(z.object({ origin: z.string().optional() }).default({}))
    .mutation(async ({ input }) => {
      const appBase = (
        process.env.MANUS_APP_URL ||
        input.origin ||
        process.env.VITE_FRONTEND_FORGE_API_URL ||
        ""
      ).replace(/\/$/, "");
      if (!appBase) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "Velocity doesn't know its own web address here, so nothing was registered.",
        });
      }
      const requestUrl = `${appBase}/api/unipile/calendar-webhook`;
      const result = await registerWebhook({
        requestUrl,
        source: "calendar_event",
        secretKey: process.env.UNIPILE_WEBHOOK_SECRET || undefined,
      });
      return { webhookId: result.id, requestUrl, raw: result.raw };
    }),

  /**
   * One-time admin action: register Unipile's email_tracking webhook for
   * open + click events. Includes the field list we need on the payload
   * (tracking_id is the key we match back to emailDrafts.trackingToken).
   */
  registerEmailTrackingWebhook: adminWsProcedure
    .input(z.object({ origin: z.string().optional() }).default({}))
    .mutation(async ({ input }) => {
      const appBase = (
        process.env.MANUS_APP_URL ||
        input.origin ||
        process.env.VITE_FRONTEND_FORGE_API_URL ||
        ""
      ).replace(/\/$/, "");
      if (!appBase) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "Velocity doesn't know its own web address here, so nothing was registered.",
        });
      }
      const requestUrl = `${appBase}/api/unipile/email-tracking-webhook`;
      const result = await registerWebhook({
        requestUrl,
        source: "email_tracking",
        secretKey: process.env.UNIPILE_WEBHOOK_SECRET || undefined,
        events: ["mail_opened", "mail_link_clicked"],
        // Field names on the LEFT (what we read in the webhook handler)
        // mirror the Unipile data keys on the RIGHT (their internal field).
        data: [
          { name: "type", key: "type" },
          { name: "tracking_id", key: "tracking_id" },
          { name: "date", key: "date" },
          { name: "email_id", key: "email_id" },
          { name: "account_id", key: "account_id" },
          { name: "url", key: "url" },
          { name: "label", key: "label" },
          { name: "ip", key: "ip" },
          { name: "user_agent", key: "user_agent" },
        ],
      });
      return { webhookId: result.id, requestUrl, raw: result.raw };
    }),

  // ─── Social Autopilot settings ──────────────────────────────────────────
  // Off/Approve/Auto governs autonomous LinkedIn opener DMs on invite-accept.
  getSocialAutopilotSettings: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return { mode: "off" as const, dailyCap: 50, lastRunAt: null as Date | null };
    const [row] = await db
      .select({
        mode: workspaceSettings.socialAutopilotMode,
        dailyCap: workspaceSettings.socialAutopilotDailyCap,
        lastRunAt: workspaceSettings.socialAutopilotLastRunAt,
      })
      .from(workspaceSettings)
      .where(eq(workspaceSettings.workspaceId, ctx.workspace.id));
    return row ?? { mode: "off" as const, dailyCap: 50, lastRunAt: null };
  }),

  setSocialAutopilotSettings: adminWsProcedure
    .input(
      z.object({
        mode: z.enum(["off", "approval", "auto"]),
        dailyCap: z.number().int().min(1).max(500).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const set: any = { socialAutopilotMode: input.mode };
      if (input.dailyCap !== undefined) set.socialAutopilotDailyCap = input.dailyCap;
      await assertOwnSettings(ctx.workspace.id, set);
      await db
        .insert(workspaceSettings)
        .values({ workspaceId: ctx.workspace.id, ...set } as never)
        .onDuplicateKeyUpdate({ set });
      return { ok: true };
    }),

  // ─── LinkedIn invitations / relations (per-user, compliant reads) ────────
  // Resolve the caller's OWN LinkedIn account. Optional unipileAccountId picks
  // a specific one when the rep has connected more than one.
  listSentInvitations: workspaceProcedure
    .input(z.object({ unipileAccountId: z.string().optional(), limit: z.number().int().min(1).max(250).optional() }).default({}))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) return { items: [] as any[] };
      const acct = await resolveOwnLinkedInAccount(db, ctx.workspace.id, ctx.user.id, input.unipileAccountId);
      if (!acct) return { items: [] as any[] };
      const res = await listSentInvitations({ accountId: acct, limit: input.limit ?? 100 });
      return { items: res.items ?? [], cursor: res.cursor };
    }),

  withdrawInvitation: workspaceProcedure
    .input(z.object({
      invitationId: z.string(),
      unipileAccountId: z.string().optional(),
      /** The invitee as our invite rows name them: their public id and/or provider id. */
      recipient: z.array(z.string().trim().min(1).max(500)).max(4).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const acct = await resolveOwnLinkedInAccount(db, ctx.workspace.id, ctx.user.id, input.unipileAccountId);
      if (!acct) throw new TRPCError({ code: "NOT_FOUND", message: "No connected LinkedIn account." });
      await cancelSentInvitation({ accountId: acct, invitationId: input.invitationId });
      // The stored invite stayed "pending" after a withdraw (audit 2026-10-20,
      // O49), so the Revenue Engine's LinkedIn step kept waiting for an accept
      // that could not come. Only this account's pending rows for this person.
      let withdrawn = 0;
      if (input.recipient?.length) {
        const res = await db.update(unipileInvites).set({ status: "withdrawn" } as never).where(and(
          eq(unipileInvites.workspaceId, ctx.workspace.id),
          eq(unipileInvites.unipileAccountId, acct),
          eq(unipileInvites.status, "pending"),
          inArray(unipileInvites.recipientProviderId, input.recipient),
        ));
        withdrawn = affectedRowsOf(res);
      }
      return { ok: true, withdrawn };
    }),

  listRelations: workspaceProcedure
    .input(z.object({ unipileAccountId: z.string().optional(), limit: z.number().int().min(1).max(250).optional() }).default({}))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) return { items: [] as any[] };
      const acct = await resolveOwnLinkedInAccount(db, ctx.workspace.id, ctx.user.id, input.unipileAccountId);
      if (!acct) return { items: [] as any[] };
      const res = await listRelations({ accountId: acct, limit: input.limit ?? 100 });
      return { items: res.items ?? [], cursor: res.cursor };
    }),

  // ─── LinkedIn / Sales Navigator search (per-user) ───────────────────────
  // Widens the top of the autonomous funnel: search → import to People →
  // sequences send invites → accepts fire the Social Autopilot opener → meeting.
  searchLinkedIn: workspaceProcedure
    .input(z.object({
      api: z.enum(["classic", "sales_navigator"]).default("classic"),
      category: z.enum(["people", "companies"]).default("people"),
      keywords: z.string().optional(),
      filters: z.record(z.string(), z.any()).optional(),
      limit: z.number().int().min(1).max(25).optional(),
      unipileAccountId: z.string().optional(),
      /** The next page: the cursor the previous page came back with (audit F43). Each page is a search on the account, gated like the first. */
      cursor: z.string().min(1).max(4000).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      // A search with nothing in it is not an audience, and it still counts
      // against the account's daily search cap (audit 2026-10-20, P149: Sales
      // Navigator sent one when every field was blank).
      if (!linkedInSearchHasTerms(input.keywords, input.filters)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Enter keywords, or add a location, industry or tenure filter." });
      }
      const db = await getDb();
      if (!db) return { items: [] as UnipileLinkedInSearchHit[] };
      const acct = await resolveOwnLinkedInAccount(db, ctx.workspace.id, ctx.user.id, input.unipileAccountId);
      if (!acct) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Connect your LinkedIn account on Connected Accounts to search — searches run through your own account." });
      // The same gate every automated search now passes (Paused, daily search
      // cap, pacing, hours). A click on the Social page is still a search on
      // the account LinkedIn is watching — and the action it pauses search over.
      const { checkLinkedInAction, recordLinkedInAction } = await import("../services/linkedin/activityGate");
      const searchGate = await checkLinkedInAction({ workspaceId: ctx.workspace.id, unipileAccountId: acct, kind: "search" });
      if (!searchGate.allowed) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: `Held by LinkedIn limits: ${searchGate.message}` });
      }
      const res = await searchLinkedIn(acct, {
        api: input.api, category: input.category, keywords: input.keywords,
        filters: input.filters, limit: input.limit ?? 10,
        ...(input.cursor ? { cursor: input.cursor } : {}),
      });
      await recordLinkedInAction({
        workspaceId: ctx.workspace.id, unipileAccountId: acct, kind: "search", source: "manual",
        targetIdentifier: input.keywords ?? null,
      });
      return { items: res.items, cursor: res.cursor };
    }),

  /** Resolve a Sales-Navigator filter term (LOCATION/INDUSTRY/COMPANY/…) → entity IDs. */
  resolveSearchParam: workspaceProcedure
    .input(z.object({
      type: z.string(),
      keywords: z.string().min(1),
      unipileAccountId: z.string().optional(),
    }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) return { items: [] as any[] };
      const acct = await resolveOwnLinkedInAccount(db, ctx.workspace.id, ctx.user.id, input.unipileAccountId);
      if (!acct) return { items: [] as any[] };
      const res = await resolveLinkedInSearchParameter(acct, input.type, input.keywords, 10);
      return { items: res.items };
    }),

  /**
   * Save LinkedIn search hits to People, the table the rest of Find prospects
   * writes (audit 2026-10-20, P76: these became CRM Leads, which nothing else
   * on the tab makes). They go through the discovery save, so the same
   * identity match (P64), suppression and free-mail rules (P74), provenance
   * and company linking apply, and the import shows as a run in Recent runs.
   *
   * Each hit is checked on its own (P75): the page sends the vendor's rows as
   * they came, and one null or object-valued field used to reject the whole
   * import. A hit with nothing usable is counted as skipped.
   */
  importSearchHitsToPeople: workspaceProcedure
    .input(z.object({ hits: z.array(z.unknown()).min(1).max(25) }))
    .mutation(async ({ ctx, input }) => {
      let invalid = 0;
      const finds: Array<Record<string, unknown>> = [];
      // NO record_created fire, deliberately: a bulk path (up to 25 hits in
      // one gesture), and a rule with a webhook action would POST once per
      // hit. See the do-not-fire list in services/workflowEngine.ts.
      for (const raw of input.hits) {
        const h = searchHitFields(raw);
        if (!h) { invalid++; continue; }
        // Credentials come off BEFORE the space split — "Jane Doe, MBA" must
        // not land as lastName "Doe, MBA" (owner rule: no LinkedIn suffixes).
        const cleanName = stripNameCredentials(h.name) ?? "";
        const first = (stripNameCredentials(h.first_name) || cleanName.split(/\s+/)[0] || "").slice(0, 80).trim();
        const last = (stripNameCredentials(h.last_name) || cleanName.split(/\s+/).slice(1).join(" ") || "").slice(0, 80).trim();
        if (!first || !last) { invalid++; continue; }
        finds.push({
          firstName: first, lastName: last,
          title: h.title || h.headline || h.occupation || null,
          companyName: h.company ?? null,
          linkedinUrl: h.url ?? null,
          sourceUrl: h.url ?? null,
          geography: h.location ?? null,
        });
      }
      if (finds.length === 0) return { created: 0, updated: 0, skipped: invalid, runId: null as number | null };
      const { saveFindsAsPeople } = await import("../services/discovery");
      const r = await saveFindsAsPeople(ctx.workspace.id, ctx.user.id, "linkedin_search", finds, { fromLinkedInSearch: true, hits: finds.length });
      return { created: r.prospectsCreated, updated: r.prospectsUpdated, skipped: invalid + r.prospectsSkipped, runId: r.runId };
    }),

  // ─── LinkedIn post engagement (per-user, social warming) ────────────────
  listUserPosts: workspaceProcedure
    .input(z.object({ identifier: z.string().min(1), limit: z.number().int().min(1).max(25).optional(), unipileAccountId: z.string().optional() }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) return { items: [] as any[] };
      const acct = await resolveOwnLinkedInAccount(db, ctx.workspace.id, ctx.user.id, input.unipileAccountId);
      if (!acct) return { items: [] as any[] };
      const res = await listUserPosts(acct, input.identifier, { limit: input.limit ?? 5 });
      return { items: res.items, cursor: res.cursor };
    }),

  reactToPost: workspaceProcedure
    .input(z.object({ socialId: z.string().min(1), reactionType: z.string().default("like"), unipileAccountId: z.string().optional() }))
    .mutation(async ({ ctx, input }) => {
      // Pause all outbound holds person sends too (owner, 2026-10-06: "Block everything").
      await assertOutboundNotPaused(ctx.workspace.id);
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const acct = await resolveOwnLinkedInAccount(db, ctx.workspace.id, ctx.user.id, input.unipileAccountId);
      if (!acct) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Connect a LinkedIn account first." });
      // Gated and counted like every LinkedIn action (O11).
      const { checkLinkedInAction, recordLinkedInAction } = await import("../services/linkedin/activityGate");
      const gate = await checkLinkedInAction({ workspaceId: ctx.workspace.id, unipileAccountId: acct, kind: "reaction", personInitiated: true });
      if (!gate.allowed) throw new TRPCError({ code: "BAD_REQUEST", message: `Held by LinkedIn limits: ${gate.message ?? gate.reason ?? "cap reached"}` });
      await reactToPost(acct, input.socialId, input.reactionType);
      await recordLinkedInAction({ workspaceId: ctx.workspace.id, unipileAccountId: acct, kind: "reaction", source: "manual", targetIdentifier: input.socialId });
      return { ok: true };
    }),

  commentOnPost: workspaceProcedure
    .input(z.object({ socialId: z.string().min(1), text: z.string().min(1).max(1200), unipileAccountId: z.string().optional() }))
    .mutation(async ({ ctx, input }) => {
      // Pause all outbound holds person sends too (owner, 2026-10-06: "Block everything").
      await assertOutboundNotPaused(ctx.workspace.id);
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const acct = await resolveOwnLinkedInAccount(db, ctx.workspace.id, ctx.user.id, input.unipileAccountId);
      if (!acct) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Connect a LinkedIn account first." });
      // Gated and counted like every LinkedIn action (O11); a comment is a
      // public reaction to a post.
      const { checkLinkedInAction, recordLinkedInAction } = await import("../services/linkedin/activityGate");
      const gate = await checkLinkedInAction({ workspaceId: ctx.workspace.id, unipileAccountId: acct, kind: "reaction", personInitiated: true });
      if (!gate.allowed) throw new TRPCError({ code: "BAD_REQUEST", message: `Held by LinkedIn limits: ${gate.message ?? gate.reason ?? "cap reached"}` });
      const res = await commentOnPost(acct, input.socialId, input.text);
      await recordLinkedInAction({ workspaceId: ctx.workspace.id, unipileAccountId: acct, kind: "reaction", source: "manual", targetIdentifier: input.socialId });
      return { ok: true, id: res.id };
    }),

  createPost: workspaceProcedure
    .input(z.object({ text: z.string().min(1).max(3000), unipileAccountId: z.string().optional() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const acct = await resolveOwnLinkedInAccount(db, ctx.workspace.id, ctx.user.id, input.unipileAccountId);
      if (!acct) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Connect a LinkedIn account first." });
      const res = await createPost(acct, input.text);
      return { ok: true, id: res.id ?? res.social_id };
    }),

  // ─── Social funnel metrics (for Analytics) ──────────────────────────────
  socialFunnelStats: workspaceProcedure.query(async ({ ctx }) => {
    const empty = { invitesSent: 0, invitesAccepted: 0, openersSent: 0, inboundReplies: 0, willingToMeet: 0, meetingsFromSocial: 0 };
    const db = await getDb();
    if (!db) return empty;
    const ws = ctx.workspace.id;
    const [inv] = await db
      .select({
        sent: sql<number>`count(*)`,
        accepted: sql<number>`sum(case when \`acceptedAt\` is not null or \`status\` = 'accepted' then 1 else 0 end)`,
      })
      .from(unipileInvites)
      .where(eq(unipileInvites.workspaceId, ws));
    const [msg] = await db
      .select({
        openers: sql<number>`sum(case when \`direction\` = 'outbound' then 1 else 0 end)`,
        // The two inbound legs carry the shared social scope (replyScope.ts):
        // a funnel whose "replies" step counts strangers' DMs reports a
        // reply rate the outreach never earned (2026-09-20).
        inbound: sql<number>`sum(case when \`direction\` = 'inbound' and ${genuineSocialReplyScope()} then 1 else 0 end)`,
        willing: sql<number>`sum(case when \`direction\` = 'inbound' and \`replyClass\` = 'willing_to_meet' and ${genuineSocialReplyScope()} then 1 else 0 end)`,
        // Counted by the meeting itself, not by the action string: a row whose
        // action became 'booking_link_sent' (replyClassifier) DID create a
        // proposal, and testing the string dropped every one of them.
        meetings: sql<number>`sum(case when \`meetingId\` is not null then 1 else 0 end)`,
      })
      .from(unipileMessages)
      .where(eq(unipileMessages.workspaceId, ws));
    return {
      invitesSent: Number(inv?.sent ?? 0),
      invitesAccepted: Number(inv?.accepted ?? 0),
      openersSent: Number(msg?.openers ?? 0),
      inboundReplies: Number(msg?.inbound ?? 0),
      willingToMeet: Number(msg?.willing ?? 0),
      meetingsFromSocial: Number(msg?.meetings ?? 0),
    };
  }),
});

/**
 * Resolve the caller's own connected LinkedIn Unipile accountId. Honors an
 * explicit unipileAccountId (verifying ownership), else picks their first
 * LinkedIn account. Returns null if the rep has none connected.
 */
async function resolveOwnLinkedInAccount(
  db: any,
  workspaceId: number,
  userId: number,
  explicitId?: string,
): Promise<string | null> {
  if (explicitId) {
    // This workspace's row too (audit 2026-10-20, O32): by user alone, an
    // account connected in another workspace — a paused one included — could
    // react, comment, search and withdraw from here.
    const [row] = await db
      .select({ id: unipileAccounts.unipileAccountId })
      .from(unipileAccounts)
      .where(and(
        eq(unipileAccounts.unipileAccountId, explicitId),
        eq(unipileAccounts.userId, userId),
        eq(unipileAccounts.workspaceId, workspaceId),
      ))
      .limit(1);
    return row?.id ?? null;
  }
  const [row] = await db
    .select({ id: unipileAccounts.unipileAccountId })
    .from(unipileAccounts)
    .where(
      and(
        eq(unipileAccounts.workspaceId, workspaceId),
        eq(unipileAccounts.userId, userId),
        eq(unipileAccounts.provider, "LINKEDIN"),
      ),
    )
    .limit(1);
  return row?.id ?? null;
}
