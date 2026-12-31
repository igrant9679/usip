/**
 * Unipile Webhook Handlers
 *
 * POST /api/unipile/account-webhook?userId=<id>&workspaceId=<id>
 *   Called by Unipile's Hosted Auth Wizard notify_url after a user successfully
 *   connects or reconnects an account.
 *   Payload: { status: "CREATION_SUCCESS" | "RECONNECTED", account_id: string, name: string }
 *
 * POST /api/unipile/status-webhook
 *   Called by a registered Unipile account_status webhook for any account
 *   status change across all connected accounts.
 *   Payload: { AccountStatus: { account_id: string, account_type: string, message: string } }
 *   Relevant message values:
 *     "OK"          — account is healthy
 *     "CREDENTIALS" — token expired / needs re-authentication
 *     "ERROR"       — synchronisation error
 *     "STOPPED"     — account synchronisation stopped
 */
import type { Express, Request, Response } from "express";
import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "./db";
import {
  calendarAccounts,
  emailDrafts,
  emailReplies,
  sendingAccounts,
  unipileAccounts,
  unipileEmailsCache,
  unipileMessages,
  users,
  workspaceMembers,
  workspaceSettings,
} from "../drizzle/schema";
import { processInboundReply } from "./inboundReplyPoller";
import { recordBridgedSendMessageId } from "./services/email/messageIds";
import { invalidateMailboxCache } from "./services/mailboxCache";
import { escapeHtml } from "@shared/escapeHtml";
import { ensureMicrosoftBridge } from "./services/microsoftBridge";
import { handleBounceNotice } from "./services/bounceNotice";
import { handledOrRetried } from "./services/handledOrRetried";
import { storableBodies } from "./services/emailText";
import { isDuplicateKeyError } from "./services/dbWriteError";
import { bumpCampaignCounter } from "./campaignCounters";
import { recordDraftClick, recordDraftOpen } from "./emailTracking";

import {
  generateHostedAuthLink,
  getUnipileAccount,
  type CalendarWebhookPayload,
  type EmailTrackingWebhookPayload,
  type MailWebhookPayload,
} from "./lib/unipile";

const attendees = (list: MailWebhookPayload["to_attendees"]) =>
  (list ?? []).filter((a) => a?.identifier).map((a) => ({ name: a.display_name ?? "", email: a.identifier }));

// Statuses that mean the account needs re-authentication
const EXPIRED_STATUSES = new Set(["CREDENTIALS", "ERROR", "STOPPED"]);

/**
 * Shared-secret guard for every Unipile webhook endpoint. The endpoints
 * mutate state (suppressions, sequence pauses, campaign counters) from
 * unauthenticated POSTs, so anyone who learns the URL can forge events.
 *
 * Opt-in: set UNIPILE_WEBHOOK_SECRET on the server AND re-register the
 * webhooks (the register* admin actions pass it as Unipile's secretKey,
 * which Unipile then echoes back as a `Unipile-Auth` header on every
 * delivery). When the env var is unset, behavior is unchanged (open) so
 * existing registrations keep working until re-registered.
 */
let warnedNoWebhookSecret = false;
function unipileWebhookAuthorized(req: Request): boolean {
  const secret = process.env.UNIPILE_WEBHOOK_SECRET;
  if (!secret) {
    if (!warnedNoWebhookSecret) {
      warnedNoWebhookSecret = true;
      console.warn(
        "[UnipileWebhook] UNIPILE_WEBHOOK_SECRET is not set — webhook endpoints accept unauthenticated POSTs. Set it and re-register the webhooks to enable verification.",
      );
    }
    return true;
  }
  return req.headers["unipile-auth"] === secret;
}

/** A date as the service sent it, or none when it can't be read: an unreadable one failed the whole email. */
function readableDate(v: string | null | undefined): Date | null {
  const d = v ? new Date(v) : null;
  return d && Number.isFinite(d.getTime()) ? d : null;
}

export function registerUnipileWebhookRoutes(app: Express) {
  // ─── 1. Hosted Auth Wizard notify_url ─────────────────────────────────────
  /**
   * Called by Unipile after the user completes the Hosted Auth Wizard.
   * userId and workspaceId are embedded in the notify_url query params.
   */
  app.post(
    "/api/unipile/account-webhook",
    async (req: Request, res: Response) => {
      // Respond 200 immediately so Unipile doesn't retry
      res.status(200).json({ ok: true });

      try {
        const userId = parseInt(String(req.query.userId ?? ""), 10);
        const workspaceId = parseInt(String(req.query.workspaceId ?? ""), 10);

        if (!userId || !workspaceId) {
          console.warn("[UnipileWebhook] Missing userId or workspaceId in query params");
          return;
        }

        /**
         * 🔴 THE TENANT COMES FROM THE QUERY STRING, so it must be VERIFIED.
         *
         * This is the only handler in this file that takes its workspace from
         * the caller — the other six resolve it by looking up unipile_accounts
         * by the provider's account_id, i.e. from a row we already own. This
         * one is a `notify_url` we mint ourselves, which is exactly why it read
         * as trustworthy and was not.
         *
         * Unauthenticated and unsigned, it wrote `workspaceId` straight into
         * unipile_accounts AND the sending_accounts / calendar_accounts
         * bridges below — so a POST naming someone else's workspace planted a
         * MAILBOX AND A CALENDAR in it, and the victim's outbound engine can
         * send through a sending account. Same shape as the public beacon that
         * put another tenant's contact on a stranger's dashboard (24c720e):
         * an id crossing the trust boundary and being believed.
         *
         * The barrier that stopped it being trivial is real but thin:
         * getUnipileAccount() below needs `account_id` to exist in OUR Unipile
         * tenant. Every user who has connected an account knows one of those —
         * their own.
         *
         * Verifying the pair is enough, and does not disturb the legitimate
         * flow: we build the notify_url at connect time from the real row's
         * userId + workspaceId, so a genuine callback always passes.
         */
        const dbCheck = await getDb();
        if (!dbCheck) {
          console.error("[UnipileWebhook] REFUSED account-webhook: DB unavailable, cannot verify tenancy");
          return;
        }
        const [membership] = await dbCheck
          .select({ id: workspaceMembers.id })
          .from(workspaceMembers)
          .where(
            and(
              eq(workspaceMembers.userId, userId),
              eq(workspaceMembers.workspaceId, workspaceId),
              // A deactivated member may not connect an account either.
              isNull(workspaceMembers.deactivatedAt),
            ),
          )
          .limit(1);
        if (!membership) {
          // The 200 has already been sent (above, so Unipile does not retry),
          // so refusing can only be logged — loudly.
          console.error(
            `[UnipileWebhook] REFUSED account-webhook: user ${userId} is not a member of workspace ${workspaceId}`,
          );
          return;
        }

        const body = req.body as {
          status?: string;
          account_id?: string;
          name?: string;
        };

        const { status, account_id } = body;

        if (!account_id) {
          console.warn("[UnipileWebhook] Missing account_id in webhook body:", body);
          return;
        }

        if (status !== "CREATION_SUCCESS" && status !== "RECONNECTED") {
          console.log(`[UnipileWebhook] Ignoring status=${status} for account ${account_id}`);
          return;
        }

        console.log(
          `[UnipileWebhook] ${status} for account ${account_id} (userId=${userId}, workspaceId=${workspaceId})`,
        );

        // Fetch full account details from Unipile
        const acct = await getUnipileAccount(account_id);

        // Extract display name and profile picture from connection_params
        let displayName: string | null = acct.name ?? null;
        let profilePicture: string | null = null;

        if (acct.connection_params) {
          const providerKey = Object.keys(acct.connection_params)[0];
          if (providerKey) {
            const params = acct.connection_params[providerKey] as Record<string, unknown>;
            if (typeof params.username === "string" && params.username) {
              displayName = params.username;
            }
            if (typeof params.profile_picture_url === "string" && params.profile_picture_url) {
              profilePicture = params.profile_picture_url;
            }
          }
        }

        const db = await getDb();
        if (!db) throw new Error("Database unavailable");

        const [existing] = await db
          .select({ id: unipileAccounts.id })
          .from(unipileAccounts)
          .where(
            and(
              eq(unipileAccounts.unipileAccountId, account_id),
              eq(unipileAccounts.userId, userId),
            ),
          )
          .limit(1);

        if (existing) {
          await db
            .update(unipileAccounts)
            .set({
              status: "OK",
              displayName: displayName ?? undefined,
              profilePicture: profilePicture ?? undefined,
              connectedAt: new Date(),
            })
            .where(eq(unipileAccounts.id, existing.id));

          console.log(`[UnipileWebhook] Updated existing account row id=${existing.id}`);
        } else {
          await db.insert(unipileAccounts).values({
            workspaceId,
            userId,
            unipileAccountId: account_id,
            provider: acct.type,
            displayName,
            profilePicture,
            status: "OK",
            connectedAt: new Date(),
          });

          console.log(
            `[UnipileWebhook] Inserted new account ${account_id} (${acct.type}) for userId=${userId}`,
          );
        }

        // ── Auto-bridge for Microsoft (mail + calendar) ─────────────────
        // Only Microsoft accounts get bridged into sending_accounts +
        // calendar_accounts so the standard /mailbox and /calendar UIs can
        // surface them. LinkedIn / WhatsApp / etc. are left alone.
        //
        // Unipile uses "OUTLOOK" as the type label for Microsoft 365
        // accounts (verified via webhook log); "MICROSOFT" is accepted to be
        // safe against renames. The bridge itself lives in
        // services/microsoftBridge — ONE implementation shared with the
        // boot-time backfill, because when this logic was inline here it ran
        // only at connect time and every account connected before it shipped
        // sat unbridged forever (empty /mailbox while Connected Accounts
        // said "connected").
        if (acct.type === "OUTLOOK" || acct.type === "MICROSOFT") {
          await ensureMicrosoftBridge({
            workspaceId,
            userId,
            unipileAccountId: account_id,
            displayName,
          });
        }
      } catch (err) {
        console.error("[UnipileWebhook] Error processing account-webhook:", err);
      }
    },
  );

  // ─── 2. Account status webhook (CREDENTIALS / ERROR / STOPPED) ────────────
  /**
   * Registered as a Unipile account_status webhook.
   * Receives status change events for all accounts connected to this Unipile DSN.
   *
   * On CREDENTIALS / ERROR / STOPPED:
   *   1. Mark the local unipile_accounts row as disabled (status = message)
   *   2. Send a re-authentication email to the account owner with a fresh reconnect link
   */
  app.post(
    "/api/unipile/status-webhook",
    async (req: Request, res: Response) => {
      res.status(200).json({ ok: true });
      if (!unipileWebhookAuthorized(req)) {
        console.warn("[UnipileWebhook] status-webhook: bad/missing Unipile-Auth header — dropped");
        return;
      }

      try {
        const body = req.body as {
          AccountStatus?: {
            account_id?: string;
            account_type?: string;
            message?: string;
          };
        };

        const event = body?.AccountStatus;
        if (!event?.account_id || !event?.message) {
          console.warn("[UnipileStatusWebhook] Unexpected payload shape:", body);
          return;
        }

        const { account_id, message: statusMsg } = event;

        console.log(`[UnipileStatusWebhook] account=${account_id} status=${statusMsg}`);

        const db = await getDb();
        if (!db) throw new Error("Database unavailable");

        // Find the local row for this Unipile account
        const [row] = await db
          .select()
          .from(unipileAccounts)
          .where(eq(unipileAccounts.unipileAccountId, account_id))
          .limit(1);

        if (!row) {
          console.warn(`[UnipileStatusWebhook] No local row for account_id=${account_id}`);
          return;
        }

        // Always update the status so the UI can reflect the current state
        await db
          .update(unipileAccounts)
          .set({ status: statusMsg })
          .where(eq(unipileAccounts.id, row.id));

        console.log(`[UnipileStatusWebhook] Updated account id=${row.id} status → ${statusMsg}`);

        // Only send re-auth email for expired/broken statuses
        if (!EXPIRED_STATUSES.has(statusMsg)) {
          return;
        }

        // Look up the user's email address
        const [user] = await db
          .select({ id: users.id, name: users.name, email: users.email })
          .from(users)
          .where(eq(users.id, row.userId))
          .limit(1);

        if (!user?.email) {
          console.warn(`[UnipileStatusWebhook] No email for userId=${row.userId}`);
          return;
        }

        // Generate a fresh reconnect link
        const appBase = (process.env.MANUS_APP_URL ?? "").replace(/\/$/, "");
        if (!appBase) {
          console.warn("[UnipileStatusWebhook] MANUS_APP_URL not set — skipping reconnect email");
          return;
        }

        const notifyUrl = `${appBase}/api/unipile/account-webhook?userId=${row.userId}&workspaceId=${row.workspaceId}`;
        const successRedirectUrl = `${appBase}/connected-accounts?connected=1`;
        const expiresOn = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(); // 24h

        let reconnectUrl: string;
        try {
          const result = await generateHostedAuthLink({
            type: "reconnect",
            // A string: Unipile rejects an array here ("Expected union value"),
            // so every reconnect link this sweep asked for failed (lib/unipile.ts).
            providers: row.provider,
            expiresOn,
            notifyUrl,
            successRedirectUrl,
            name: String(row.userId),
            reconnectAccount: account_id,
          });
          reconnectUrl = result.url;
        } catch (linkErr) {
          console.error("[UnipileStatusWebhook] Failed to generate reconnect link:", linkErr);
          return;
        }

        const providerLabel = row.provider ?? "social";
        const accountLabel = row.displayName ?? account_id;
        const statusLabel =
          statusMsg === "CREDENTIALS"
            ? "expired credentials"
            : statusMsg === "ERROR"
              ? "a synchronisation error"
              : "being stopped";

        const { sendSystemEmail } = await import("./emailDelivery");
        await sendSystemEmail(row.workspaceId, {
          to: user.email,
          subject: `Action required: Reconnect your ${providerLabel} account`,
          html: `
<div style="font-family:sans-serif;max-width:520px;margin:0 auto;padding:24px">
  <h2 style="margin-bottom:8px">Your ${providerLabel} account needs attention</h2>
  <p>Hi ${escapeHtml(user.name ?? user.email.split("@")[0])},</p>
  <p>Your <strong>${escapeHtml(providerLabel)}</strong> account <em>${escapeHtml(accountLabel)}</em> has been disconnected due to ${statusLabel}.</p>
  <p>To restore access and continue receiving messages and updates, please reconnect your account:</p>
  <p style="margin:24px 0">
    <a href="${reconnectUrl}"
       style="background:#2563eb;color:#fff;padding:10px 20px;border-radius:6px;text-decoration:none;font-weight:600">
      Reconnect ${providerLabel} account
    </a>
  </p>
  <p style="color:#6b7280;font-size:13px">Or copy this link: <a href="${reconnectUrl}">${reconnectUrl}</a></p>
  <p style="color:#6b7280;font-size:13px">This link expires in 24 hours. If you need a new link, visit <a href="${appBase}/connected-accounts">Connected Accounts</a> and click Reconnect.</p>
  <p style="color:#9ca3af;font-size:12px">If you did not expect this email, you can safely ignore it.</p>
</div>`,
          text: `Your ${providerLabel} account (${accountLabel}) needs to be reconnected. Visit: ${reconnectUrl}`,
        });

        console.log(
          `[UnipileStatusWebhook] Sent re-auth email to ${user.email} for account ${account_id}`,
        );
      } catch (err) {
        console.error("[UnipileStatusWebhook] Error processing status-webhook:", err);
      }
    },
  );

  // ─── 3. Email events webhook (mail_received / mail_sent / mail_moved) ─────
  /**
   * POST /api/unipile/mail-webhook
   *
   * Registered against Unipile as a source=email webhook. Fires in real time
   * whenever a connected account receives, sends, or moves an email.
   *
   * On every event we upsert into `unipile_emails_cache` keyed on `email_id`.
   * UnipileMailAdapter reads from this cache as a fallback when /emails
   * returns 0 items (the "sync hasn't indexed history" failure mode).
   *
   * The webhook owner is identified by looking up `account_id` in our
   * `unipile_accounts` table — that gives us workspaceId for tenancy.
   */
  /**
   * POST /api/unipile/messaging-webhook  (source=messaging)
   *
   * Fires on new messages in connected social/chat accounts (LinkedIn, WhatsApp,
   * etc.). We process INBOUND messages (is_sender falsy), store them in
   * unipile_messages, and — when the workspace's conversationAutopilotMode != 'off'
   * — classify + act: a "willing to meet" reply spawns a meeting proposal owned by
   * the rep whose OWN connected account received it (per-user social identity).
   */
  app.post(
    "/api/unipile/messaging-webhook",
    async (req: Request, res: Response) => {
      res.status(200).json({ ok: true });
      if (!unipileWebhookAuthorized(req)) {
        console.warn("[UnipileMsgWebhook] bad/missing Unipile-Auth header — dropped");
        return;
      }
      // Tried again as a whole until the message is on file; after that each
      // part looks after itself, because a second try stops at the saved row.
      const handle = async () => {
        const payload: any = req.body ?? {};
        const m: any = payload.message ?? payload;
        const accountId: string | undefined = payload.account_id ?? m.account_id;
        const messageId: string | undefined = m.id ?? m.message_id ?? payload.message_id;
        const isSender = m.is_sender;
        const chatId: string = m.chat_id ?? payload.chat_id ?? "";
        const text: string = m.text ?? m.message ?? m.body ?? "";
        const subject: string | null = m.subject ?? null;
        const provider: string = String(m.account_type ?? payload.account_type ?? m.provider ?? "linkedin").toLowerCase();
        const senderProviderId: string | null = m.sender_id ?? m.sender_attendee_id ?? null;
        const senderName: string | null = payload.sender?.attendee_name ?? m.sender_attendee_name ?? m.attendee_name ?? null;
        if (!accountId || !messageId) {
          console.warn("[UnipileMsgWebhook] missing account_id/message_id:", JSON.stringify(payload).slice(0, 300));
          return;
        }
        // Only inbound (from the other party). is_sender truthy = our own outbound.
        if (isSender === 1 || isSender === true) return;

        const db = await getDb();
        if (!db) throw new Error("Database unavailable");
        const [acct] = await db
          .select({ id: unipileAccounts.id, workspaceId: unipileAccounts.workspaceId, userId: unipileAccounts.userId })
          .from(unipileAccounts)
          .where(eq(unipileAccounts.unipileAccountId, accountId))
          .limit(1);
        if (!acct) { console.warn(`[UnipileMsgWebhook] no local account for ${accountId}`); return; }

        // Dedupe on messageId, WITHIN the tenant: messageId is a provider
        // string, not ours, so an unscoped lookup let one workspace's message
        // suppress another's (2026-09-20).
        const [dup] = await db.select({ id: unipileMessages.id }).from(unipileMessages)
          .where(and(eq(unipileMessages.workspaceId, acct.workspaceId), eq(unipileMessages.messageId, messageId))).limit(1);
        if (dup) return;

        // Did WE open this conversation? Decided once, here, because it gates
        // everything below: an autopilot acting on a stranger's DM sent the
        // rep's booking link to someone we never contacted. It also recovers
        // the CRM linkage from the outbound row that proves it — the inbound
        // row has never carried one, so social meeting proposals were filed
        // against nothing (2026-09-20, services/replyScope.ts).
        const { resolveSocialOutreachScope } = await import("./services/replyScope");
        const sc = await resolveSocialOutreachScope(db, {
          workspaceId: acct.workspaceId,
          chatId: chatId || messageId,
          senderProviderId,
        });

        // An archived workspace stops ACTING, not recording. The gate sits
        // after the insert for that reason, and it was missing entirely here:
        // only the autopilot CRON consulted the freeze, so a webhook could
        // still classify and DM out of a frozen tenant (2026-09-20). Asked
        // before the insert, so that a failed answer is asked for again.
        const { archivedWorkspaceIds } = await import("./_core/workspaceArchive");
        const archivedWs = await archivedWorkspaceIds();

        // Stored either way. Out of scope means "never acted on", never
        // "never recorded" — the rep still sees it under Not our outreach.
        const ins = await db.insert(unipileMessages).values({
          workspaceId: acct.workspaceId, unipileAccountId: accountId, provider,
          chatId: chatId || messageId, messageId, direction: "inbound",
          senderName: senderName ? String(senderName).slice(0, 200) : null, senderProviderId: senderProviderId ?? null,
          linkedContactId: sc.linkedContactId, linkedLeadId: sc.linkedLeadId,
          text: text || subject || null,
        } as never);
        const rowId = Number((ins as any)[0]?.insertId ?? 0) || null;
        console.log(`[UnipileMsgWebhook] inbound ${provider} msg stored (account ${accountId}, msg ${messageId}, outreach ${sc.tier ?? "none"})`);

        if (archivedWs.has(acct.workspaceId)) return;

        // A reply to our outreach stops the person's sequences — before any
        // classifier, in every autopilot mode, Off included (audit 2026-10-20,
        // O6). Tried again by itself when it fails (2026-12-31).
        const chat = { workspaceId: acct.workspaceId, chatId: chatId || messageId, senderProviderId };
        let queued: Array<{ id: number; campaignId: number }> | null = null;
        if (sc.tier) {
          await handledOrRetried(`[UnipileMsgWebhook] pausing the sequences of whoever sent ${messageId}`, async () => {
            const { pauseEnrollmentsForSocialReply, socialReplyProfileUrls } = await import("./sequenceEngine");
            await pauseEnrollmentsForSocialReply({
              ...chat,
              linkedContactId: sc.linkedContactId,
              linkedLeadId: sc.linkedLeadId,
            });
            // …and the Revenue Engine's: a campaign prospect who answers its
            // LinkedIn step is a reply like any other (A1). Nothing produced
            // a linkedin_reply signal, so these prospects kept being followed
            // up. Every one is stopped first, then the engine reads the message.
            // The list is kept for a second try, which would no longer find them.
            const urls = await socialReplyProfileUrls({ ...chat });
            if (urls.length > 0) {
              const { prospectQueue } = await import("../drizzle/schema");
              const { inArray } = await import("drizzle-orm");
              queued ??= await db.select({ id: prospectQueue.id, campaignId: prospectQueue.campaignId })
                .from(prospectQueue)
                .where(and(
                  eq(prospectQueue.workspaceId, acct.workspaceId),
                  inArray(prospectQueue.linkedinUrl, urls),
                  inArray(prospectQueue.sequenceStatus, ["enrolled", "paused", "approved"]),
                ));
              const { markAreProspectReplied } = await import("./services/are/stepHold");
              for (const q of queued) await markAreProspectReplied(db, acct.workspaceId, q.id);
              const { processSignal } = await import("./routers/are/execution");
              for (const q of queued) {
                void processSignal(acct.workspaceId, q.id, q.campaignId, "linkedin_reply", { text: text || subject || "" })
                  .catch((e) => console.error(`[UnipileMsgWebhook] ARE processSignal failed for queue row ${q.id}:`, (e as Error)?.message ?? e));
              }
            }
          });
        }

        // Once only: this part can write to them.
        if (rowId) try {
          const [ws] = await db.select({ mode: workspaceSettings.conversationAutopilotMode })
            .from(workspaceSettings).where(eq(workspaceSettings.workspaceId, acct.workspaceId)).limit(1);
          if (sc.tier && ws?.mode && ws.mode !== "off") {
            const [row] = await db.select().from(unipileMessages).where(eq(unipileMessages.id, rowId)).limit(1);
            if (row) {
              const { classifyAndHandleSocialMessage } = await import("./services/replyClassifier");
              await classifyAndHandleSocialMessage(acct.workspaceId, row, acct.userId ?? null, ws.mode as "approval" | "auto", sc.tier);
            }
          }
        } catch (err) {
          console.error("[UnipileMsgWebhook] reading the message failed:", (err as Error)?.message ?? err);
        }
      };
      await handledOrRetried("[UnipileMsgWebhook] storing a message", handle);
    },
  );

  /**
   * POST /api/unipile/users-webhook  (source=users, event=new_relation)
   *
   * Fires (with up to ~8h delay — LinkedIn has no real-time relation events)
   * when a sent connection invitation is ACCEPTED. This is the warmest moment
   * in social selling, so we hand it straight to the Social Autopilot, which
   * sends a personalized opener DM from the rep's OWN account (or drafts a
   * task, per socialAutopilotMode). The opener's eventual reply re-enters the
   * messaging webhook → Conversation Autopilot → meeting.
   */
  app.post(
    "/api/unipile/users-webhook",
    async (req: Request, res: Response) => {
      res.status(200).json({ ok: true });
      if (!unipileWebhookAuthorized(req)) {
        console.warn("[UnipileUsersWebhook] bad/missing Unipile-Auth header — dropped");
        return;
      }
      try {
        const payload: any = req.body ?? {};
        const event: string = payload.event ?? payload.type ?? "";
        if (event && event !== "new_relation") {
          // Other users-source events (if any) are ignored for now.
          return;
        }
        const { handleNewRelation } = await import("./services/socialAutopilot");
        const status = await handleNewRelation(payload);
        console.log(`[UnipileUsersWebhook] new_relation handled → ${status}`);
      } catch (err) {
        console.error("[UnipileUsersWebhook] error:", err);
      }
    },
  );

  app.post(
    "/api/unipile/mail-webhook",
    async (req: Request, res: Response) => {
      // Ack immediately so Unipile doesn't retry.
      res.status(200).json({ ok: true });
      if (!unipileWebhookAuthorized(req)) {
        console.warn("[UnipileMailWebhook] bad/missing Unipile-Auth header — dropped");
        return;
      }

      const handle = async () => {
        const payload = req.body as MailWebhookPayload;
        if (!payload?.email_id || !payload?.account_id || !payload?.event) {
          console.warn(
            "[UnipileMailWebhook] Missing required fields:",
            JSON.stringify(payload).slice(0, 300),
          );
          return;
        }

        const { email_id, account_id, event } = payload;

        const db = await getDb();
        if (!db) throw new Error("Database unavailable");

        // Resolve the local unipile_accounts row for tenancy.
        const [acct] = await db
          .select({
            id: unipileAccounts.id,
            workspaceId: unipileAccounts.workspaceId,
          })
          .from(unipileAccounts)
          .where(eq(unipileAccounts.unipileAccountId, account_id))
          .limit(1);

        if (!acct) {
          console.warn(
            `[UnipileMailWebhook] No local unipile_accounts row for account_id=${account_id} (email_id=${email_id} event=${event})`,
          );
          return;
        }

        const emailDate = readableDate(payload.date);
        const readDate = readableDate(payload.read_date);
        const fromName = payload.from_attendee?.display_name ?? null;
        const fromEmail = payload.from_attendee?.identifier ?? null;

        // Upsert by email_id. We can't use INSERT ... ON DUPLICATE here via
        // Drizzle's typed builder cleanly, so check-then-update is fine — the
        // unique constraint on emailId guards against races.
        //
        // This copy only helps the Mailbox list. Whatever goes wrong with it,
        // the reply below is still handled: a very long email didn't fit its
        // columns, and a second event for the same email then stopped here on
        // every try (2026-12-31). The reason is logged without the error
        // itself, which holds the whole email.
        const kept = storableBodies({ bodyText: payload.body_plain ?? "", bodyHtml: payload.body ?? "" });
        try {
          const [existing] = await db
            .select({ id: unipileEmailsCache.id })
            .from(unipileEmailsCache)
            .where(eq(unipileEmailsCache.emailId, email_id))
            .limit(1);

          const baseFields = {
            workspaceId: acct.workspaceId,
            unipileAccountId: account_id,
            providerMessageId: payload.message_id ?? null,
            subject: payload.subject ?? null,
            fromName,
            fromEmail,
            toJson: payload.to_attendees ?? null,
            ccJson: payload.cc_attendees ?? null,
            bccJson: payload.bcc_attendees ?? null,
            replyToJson: payload.reply_to_attendees ?? null,
            bodyHtml: payload.body ? kept.bodyHtml : null,
            bodyPlain: payload.body_plain ? kept.bodyText : null,
            attachmentsJson: payload.attachments ?? null,
            foldersJson: payload.folders ?? null,
            role: payload.role ?? null,
            hasAttachments: Boolean(payload.has_attachments),
            readDate,
            inReplyToId: payload.in_reply_to?.id ?? null,
            emailDate,
            origin: payload.origin ?? null,
            trackingId: payload.tracking_id ?? null,
            lastEvent: event,
            rawJson: payload,
          };

          if (existing) {
            // On mail_moved we mostly care about folders/role; on mail_received
            // and mail_sent we still want body/subject etc. (in case the first
            // event was incomplete and a later one fills it in).
            await db
              .update(unipileEmailsCache)
              .set(baseFields)
              .where(eq(unipileEmailsCache.id, existing.id));
            console.log(
              `[UnipileMailWebhook] ${event} updated cache id=${existing.id} email_id=${email_id}`,
            );
          } else {
            await db.insert(unipileEmailsCache).values({
              emailId: email_id,
              ...baseFields,
            });
            console.log(
              `[UnipileMailWebhook] ${event} inserted cache email_id=${email_id} from=${fromEmail ?? "(none)"} subject="${(payload.subject ?? "").slice(0, 60)}"`,
            );
          }
        } catch (cacheErr) {
          if (isDuplicateKeyError(cacheErr)) console.log(`[UnipileMailWebhook] email_id=${email_id} was cached by another event at the same time`);
          else console.error(`[UnipileMailWebhook] could not cache email_id=${email_id}:`, (cacheErr as Error)?.message ?? cacheErr);
        }

        // New, sent or moved mail changes this mailbox's lists: drop what My
        // Mailbox kept for it, so the next read shows it (audit 2026-10-20, L8).
        invalidateMailboxCache({ unipileAccountId: account_id });

        // ── The sent copy's Message-ID (mail_sent) ────────────────────
        // Unipile's send answer carries only a tracking id; the sent copy
        // carries the Message-ID a reply will quote. Recorded on the draft
        // and log row of that send, so the reply matches it (audit
        // 2026-10-20, F5). Best effort: a miss leaves the older matching.
        if (event === "mail_sent" && payload.tracking_id && payload.message_id) {
          await recordBridgedSendMessageId(db, acct.workspaceId, payload.tracking_id, payload.message_id).catch((e) =>
            console.warn(`[UnipileMailWebhook] could not record the Message-ID for email_id=${email_id}:`, (e as Error)?.message ?? e),
          );
        }

        // ── Bounce detection (mail_received only) ─────────────────────
        // Run before reply attachment — a delivery notice looks like a reply
        // at the envelope level. The same rule and recorder every mailbox uses
        // (services/bounceNotice.ts); run here as well as inside
        // processInboundReply because a connected mailbox with no sending
        // account never reaches that.
        if (event === "mail_received") {
          try {
            const filed = await handleBounceNotice(db, acct.workspaceId, {
              fromEmail: payload.from_attendee?.identifier ?? null,
              subject: payload.subject ?? null,
              bodyText: payload.body_plain ?? null,
              bodyHtml: payload.body ?? null,
              inReplyTo: payload.in_reply_to?.message_id ?? null,
              receivedAt: emailDate ?? new Date(),
            });
            if (filed) {
              console.log(`[UnipileMailWebhook] bounce for ${filed.addresses.join(", ") || "an unnamed address"} (from=${fromEmail ?? "?"} subj="${(payload.subject ?? "").slice(0, 60)}")`);
              return; // Handled — never also a reply.
            }
          } catch (bounceErr) {
            console.error("[UnipileMailWebhook] could not file a delivery notice:", (bounceErr as Error)?.message ?? bounceErr);
          }
        }

        // ── Inbound reply attachment (mail_received only) ─────────────
        // Hand off to the shared processInboundReply helper so the
        // Unipile-bridged path produces the same email_replies row +
        // Timeline activity + sequence-pause + notification as the IMAP
        // poller. Skip if:
        //   - not a received event (sent/moved don't represent replies)
        //   - the sender is one of our own sending accounts (own outbound
        //     showing up because the user sent from another device)
        //   - we already processed this email_id (re-fire / duplicate webhook)
        if (event === "mail_received" && fromEmail) {
          // Resolve the bridged sendingAccounts row — email_replies
          // requires sendingAccountId NOT NULL.
          const [sendAcct] = await db
            .select({ id: sendingAccounts.id, fromEmail: sendingAccounts.fromEmail })
            .from(sendingAccounts)
            .where(
              and(
                eq(sendingAccounts.workspaceId, acct.workspaceId),
                eq(sendingAccounts.unipileAccountId, account_id),
              ),
            )
            .limit(1);

          if (!sendAcct) {
            // No bridge row — likely a Unipile account that hasn't been
            // bridged into sending_accounts. Reply tracking would need
            // an account id; skip silently.
          } else if (
            fromEmail.toLowerCase() === (sendAcct.fromEmail ?? "").toLowerCase()
          ) {
            // Our own outbound flowing back in (e.g. user sent from
            // Outlook desktop). Don't process as a reply.
          } else {
            // Dedup on provider message_id within this workspace.
            const providerMsgId = payload.message_id ?? "";
            if (providerMsgId) {
              const [dup] = await db
                .select({ id: emailReplies.id })
                .from(emailReplies)
                .where(
                  and(
                    eq(emailReplies.workspaceId, acct.workspaceId),
                    eq(emailReplies.messageId, providerMsgId),
                  ),
                )
                .limit(1);
              if (dup) {
                // Already recorded this reply; skip.
                return;
              }
            }

            // Find a workspace user to attribute the activity to —
            // prefer the user who owns the bridged Unipile account.
            const [acctRow] = await db
              .select({ userId: unipileAccounts.userId })
              .from(unipileAccounts)
              .where(eq(unipileAccounts.unipileAccountId, account_id))
              .limit(1);

            await processInboundReply({
              workspaceId: acct.workspaceId,
              sendingAccountId: sendAcct.id,
              userId: acctRow?.userId,
              fromEmail,
              fromName: fromName ?? "",
              subject: payload.subject ?? "",
              bodyText: payload.body_plain ?? "",
              bodyHtml: payload.body ?? "",
              messageId: providerMsgId,
              inReplyTo: payload.in_reply_to?.message_id ?? "",
              references: "",
              unipileEmailId: email_id,
              receivedAt: emailDate ?? new Date(),
              // Who else is on it, as the IMAP poll passes: how an introduction is spotted.
              to: attendees(payload.to_attendees),
              cc: attendees(payload.cc_attendees),
            });
            console.log(
              `[UnipileMailWebhook] mail_received → processInboundReply email_id=${email_id} from=${fromEmail}`,
            );
          }
        }
      };
      await handledOrRetried(`[UnipileMailWebhook] email_id=${req.body?.email_id}`, handle);
    },
  );

  // ─── 4. Calendar events webhook ───────────────────────────────────────────
  /**
   * POST /api/unipile/calendar-webhook
   *
   * Registered against Unipile as a source=calendar_event webhook. Fires
   * on calendar_event_created / calendar_event_updated / calendar_event_deleted.
   *
   * For now the handler just logs — calendar reads come live from
   * /api/v1/calendars/{id}/events via UnipileCalendarAdapter, so there's no
   * cache fallback to maintain. We resolve the account_id to a local
   * unipile_accounts row to confirm ownership before logging, then bail
   * if it's not ours.
   *
   * If we ever see the same indexing failure mode here that we saw on the
   * email API, we can layer a unipile_events_cache table on this handler
   * the same way Track 2 layered unipile_emails_cache on mail-webhook.
   */
  app.post(
    "/api/unipile/calendar-webhook",
    async (req: Request, res: Response) => {
      res.status(200).json({ ok: true });
      if (!unipileWebhookAuthorized(req)) {
        console.warn("[UnipileCalendarWebhook] bad/missing Unipile-Auth header — dropped");
        return;
      }

      try {
        const payload = req.body as CalendarWebhookPayload;
        if (!payload?.event || !payload?.account_id) {
          console.warn(
            "[UnipileCalendarWebhook] Missing required fields:",
            JSON.stringify(payload).slice(0, 300),
          );
          return;
        }

        const db = await getDb();
        if (!db) throw new Error("Database unavailable");
        const [acct] = await db
          .select({
            id: unipileAccounts.id,
            workspaceId: unipileAccounts.workspaceId,
          })
          .from(unipileAccounts)
          .where(eq(unipileAccounts.unipileAccountId, payload.account_id))
          .limit(1);

        if (!acct) {
          console.warn(
            `[UnipileCalendarWebhook] No local unipile_accounts row for account_id=${payload.account_id} (event=${payload.event})`,
          );
          return;
        }

        if (payload.event === "calendar_event_deleted") {
          console.log(
            `[UnipileCalendarWebhook] ${payload.event} cal=${payload.calendar_id} event=${payload.id} (workspace=${acct.workspaceId})`,
          );
        } else {
          const titleSnippet = (payload.title ?? "").slice(0, 60);
          console.log(
            `[UnipileCalendarWebhook] ${payload.event} cal=${payload.calendar_id ?? "?"} event=${payload.id} title="${titleSnippet}" (workspace=${acct.workspaceId})`,
          );
        }
      } catch (err) {
        console.error("[UnipileCalendarWebhook] Error processing calendar-webhook:", err);
      }
    },
  );

  // ─── 5. Email tracking webhook (opens / clicks) ───────────────────────────
  /**
   * POST /api/unipile/email-tracking-webhook
   *
   * Registered against Unipile as a source=email_tracking webhook with
   * events=[mail_opened, mail_link_clicked]. Fires once per recipient
   * open and once per recipient click.
   *
   * Matching: at send time crm.sendAdHocEmail persists the Unipile
   * `tracking_id` returned by POST /emails into emailDrafts.trackingToken.
   * We look the row up by that token and hand the event to recordDraftOpen or
   * recordDraftClick (emailTracking.ts), which count it only when a person,
   * not a mail scanner, was behind it.
   *
   * Event-type matching is forgiving — Unipile has used "mail_opened" /
   * "mail_link_clicked" in the spec but we also accept shorter variants
   * just in case the runtime field differs.
   */
  app.post(
    "/api/unipile/email-tracking-webhook",
    async (req: Request, res: Response) => {
      res.status(200).json({ ok: true });
      if (!unipileWebhookAuthorized(req)) {
        console.warn("[UnipileEmailTrackingWebhook] bad/missing Unipile-Auth header — dropped");
        return;
      }

      try {
        const payload = req.body as EmailTrackingWebhookPayload;
        // Unipile's runtime payload uses `event` for the event type;
        // when we register via our tRPC helper we also map a `type`
        // alias. Accept either so dashboard-registered webhooks work.
        const rawType = payload?.type ?? payload?.event;
        if (!payload?.tracking_id || !rawType) {
          console.warn(
            "[UnipileTrackingWebhook] Missing tracking_id or event/type:",
            JSON.stringify(payload).slice(0, 300),
          );
          return;
        }

        const type = rawType.toLowerCase();
        const isOpen = /open/.test(type); // mail_opened / opened / open
        const isClick = /click/.test(type); // mail_link_clicked / link_clicked / click
        if (!isOpen && !isClick) {
          console.warn(
            `[UnipileTrackingWebhook] Unknown event type "${payload.type}" — ignoring`,
          );
          return;
        }

        const eventDate = payload.date ? new Date(payload.date) : new Date();
        const db = await getDb();
        if (!db) throw new Error("Database unavailable");

        // Look up the draft FIRST so we can also bump the parent
        // campaign's counter after the draft counter goes up.
        const [draft] = await db
          .select({
            id: emailDrafts.id,
            workspaceId: emailDrafts.workspaceId,
            sequenceId: emailDrafts.sequenceId,
            sentAt: emailDrafts.sentAt,
            lastOpenedAt: emailDrafts.lastOpenedAt,
            lastClickedAt: emailDrafts.lastClickedAt,
            toLeadId: emailDrafts.toLeadId,
          })
          .from(emailDrafts)
          .where(eq(emailDrafts.trackingToken, payload.tracking_id))
          .limit(1);

        if (!draft) {
          console.warn(
            `[UnipileTrackingWebhook] ${isOpen ? "open" : "click"} with no matching emailDrafts row (tracking_id=${payload.tracking_id})`,
          );
          return;
        }
        // The rule our own pixel and links use (I4). Judged by when it
        // happened, and by the client only when the event names one.
        const at = Number.isNaN(eventDate.getTime()) ? new Date() : eventDate;
        const signal = {
          userAgent: payload.user_agent ?? null,
          userAgentReported: !!payload.user_agent,
          ip: payload.ip ?? null,
        };
        if (isOpen) {
          const byPerson = await recordDraftOpen(db, draft, signal, at);
          console.log(
            `[UnipileTrackingWebhook] open tracking_id=${payload.tracking_id} → ${byPerson ? "opened by a person" : "an automatic fetch, not an open"}${payload.ip ? ` ip=${payload.ip}` : ""}`,
          );
          if (byPerson && draft.sequenceId) {
            await bumpCampaignCounter(draft.workspaceId, draft.sequenceId, "totalOpened");
          }
        } else {
          const byPerson = await recordDraftClick(db, draft, { ...signal, url: payload.url ?? null }, at);
          console.log(
            `[UnipileTrackingWebhook] click tracking_id=${payload.tracking_id} url=${payload.url ?? "?"} → ${byPerson ? "clicked by a person" : "an automatic visit, not a click"}`,
          );
          if (byPerson && draft.sequenceId) {
            await bumpCampaignCounter(draft.workspaceId, draft.sequenceId, "totalClicked");
          }
        }
      } catch (err) {
        console.error(
          "[UnipileTrackingWebhook] Error processing email-tracking-webhook:",
          err,
        );
      }
    },
  );
}
