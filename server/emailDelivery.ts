/**
 * emailDelivery.ts
 *
 * Shared helper for sending transactional emails (invites, notifications,
 * expiry warnings, pipeline alerts) via the workspace's configured SMTP
 * delivery settings (smtp_configs table / Settings → Email Delivery).
 *
 * This is intentionally separate from the sendingAccounts table, which is
 * used for outbound sales sequences via Unipile/IMAP.
 *
 * Usage:
 *   const result = await sendWorkspaceEmail(workspaceId, {
 *     to: "alice@acme.com",
 *     subject: "You've been invited",
 *     html: "<p>…</p>",
 *   });
 *   if (!result.ok) console.warn("Email not sent:", result.reason);
 */

import { and, eq, inArray, sql } from "drizzle-orm";
import {
  sendingAccounts,
  smtpConfigs,
  workspaceSettings,
  senderPools,
  senderPoolMembers,
  sendingAccountDailyStats,
} from "../drizzle/schema";
import { getDb } from "./db";
import { isDefinitelyNotSent } from "./services/draftSend";
import { logEmailSend, type EmailLogMeta, type EmailLogSource } from "./services/email/logSend";
import { recordEmailsSent } from "./usageCounters";
import { buildTransporter, decrypt } from "./routers/smtpConfig";
import { resolveSenderTokens, scrubForSend, senderDisplayName } from "./mergeVars";
import { isMailboxResting, mailboxFaultOf } from "./services/mailboxHealth";

export interface SendEmailOptions {
  to: string | string[];
  subject: string;
  html: string;
  text?: string;
  replyTo?: string;
  /**
   * How this message should be classified on the Emails page (migration 0163).
   * Defaults to `transactional`, which is what everything on this path is
   * unless the caller says otherwise.
   */
  logSource?: EmailLogSource | string;
  /** Human label for the source — "Weekly pipeline report", a campaign name. */
  logLabel?: string | null;
  /**
   * Extra RFC 5322 headers, carried to the adapter (pool path) or nodemailer
   * (SMTP path) verbatim. Campaign mail uses this for the RFC 8058
   * List-Unsubscribe pair; senders that never set it are unchanged.
   */
  headers?: Record<string, string>;
  /**
   * Logged instead of the body (see SendEmailInput.logPreview in emailAdapter):
   * for mail whose body is a credential, such as a password-reset link.
   */
  logPreview?: string;
}

export interface SendEmailResult {
  ok: boolean;
  reason?: string;
  /**
   * On a failure: the server may have taken the email before the error, so
   * sending it again could deliver it twice.
   */
  maybeSent?: boolean;
  /** How many of the recipients it went to, when it was sent one message each. */
  delivered?: number;
}

/**
 * Every function in this file carries template-rendered content (campaign
 * steps, notifications, reports) — never human-composed mail, which goes
 * through emailAdapter and must NOT be scrubbed. So the no-braces-on-the-wire
 * guarantee is enforced here once, at the shared boundary, rather than hoped
 * for in every renderer upstream (they deliberately disagree — see
 * scrubUnresolvedMergeTags). Idempotent, so the pool's fallback into
 * sendWorkspaceEmail scrubbing twice is harmless.
 */
function scrubTemplateOpts<T extends SendEmailOptions>(opts: T, where: string): T {
  return {
    ...opts,
    subject: scrubForSend(opts.subject, `${where}.subject`),
    html: scrubForSend(opts.html, `${where}.html`),
    ...(opts.text !== undefined ? { text: scrubForSend(opts.text, `${where}.text`) } : {}),
  };
}

/**
 * Fill {{senderName}} / {{senderFirstName}} / {{senderLastName}} / {{senderEmail}}
 * against the mailbox that is about to send. Must run BEFORE the scrub: the
 * scrub deletes any brace token left on the wire, and until the pool has
 * chosen an account these four cannot be filled. (Owner report 2026-09-03:
 * campaign sign-offs went out "Best," / blank line / "CommunityForce".)
 */
function fillSenderTokens<T extends SendEmailOptions>(
  opts: T,
  sender: { fromName?: string | null; name?: string | null; fromEmail?: string | null },
): T {
  return {
    ...opts,
    subject: resolveSenderTokens(opts.subject, sender),
    html: resolveSenderTokens(opts.html, sender),
    ...(opts.text !== undefined ? { text: resolveSenderTokens(opts.text, sender) } : {}),
  };
}

/**
 * Send an OUTBOUND campaign email through the workspace's sender POOL, spreading
 * volume across the connected sending accounts with per-account daily-limit
 * enforcement — the deliverability-correct path for cold outreach (ARE engine).
 *
 * Selection: prefer the workspace's first sender pool's members; if no pool
 * exists, rotate across ALL enabled sending accounts. Among eligible accounts
 * (under their dailySendLimit today) it picks the LEAST-used one, which evenly
 * balances load and naturally round-robins. A mailbox that can't sign in is
 * skipped while it rests (services/mailboxHealth). "Used today" is
 * sendLimits.accountsSentToday — the same number the sequence, CRM, Inbox and
 * warmup paths spend, so the mailbox has ONE budget rather than one per engine.
 * The send is also recorded in sending_account_daily_stats, which is now a
 * reporting series (and the home of bounceCount), not the gate.
 *
 * `fromName` overrides the display name (e.g. "Jane Doe | Acme Inc.") while
 * the From address rotates with the account.
 *
 * Falls back to the single Email-Delivery config (sendWorkspaceEmail) when the
 * workspace has no usable sending accounts at all.
 */
export async function sendCampaignEmailViaPool(
  workspaceId: number,
  opts: SendEmailOptions & { fromName?: string; logMeta?: EmailLogMeta },
): Promise<SendEmailResult & { accountId?: number; fromEmail?: string; blocked?: "daily" | "hourly"; messageId?: string }> {
  // The scrub runs AFTER the account is chosen (step 3c below) so the sender
  // tokens can be filled from it first. The no-accounts fallback scrubs
  // inside sendWorkspaceEmail, after filling them from the SMTP config.
  try {
    const db = await getDb();
    if (!db) return { ok: false, reason: "DB unavailable" };

    // A mailbox whose login is refused sent nothing, so the email goes to the
    // next one (sweep 2026-12-12, item 21). After three it waits its turn.
    const template = opts;
    const refused = new Set<number>();
    for (;;) {
      // 1–3. Which mailbox sends — the ONE selection rule (choosePoolAccount),
      //      shared with the message preview so "will send from" names the
      //      pool's real pick rather than a guess.
      const pick = await choosePoolAccount(workspaceId, refused);
      // No sending accounts at all → fall back to the single Email-Delivery config.
      // The classification travels with it: a campaign email that went out
      // through the fallback is still a campaign email on the Emails page.
      if (pick.kind === "no_accounts") {
        const r = await sendWorkspaceEmail(workspaceId, {
          ...opts,
          logSource: opts.logMeta?.source ?? opts.logSource ?? "campaign",
          logLabel: opts.logMeta?.sourceLabel ?? opts.logLabel ?? null,
        });
        return r;
      }
      if (pick.kind === "blocked") return { ok: false, reason: pick.reason, blocked: pick.blocked };
      const chosen = pick.account;
      const today = new Date().toISOString().slice(0, 10);

      // 3c. Now the sender is known: fill the sender tokens, THEN scrub whatever
      //     is still unresolved so no brace reaches the wire.
      opts = scrubTemplateOpts(fillSenderTokens(template, chosen), "emailDelivery.pool");

      // 4. Send via the account's adapter (SMTP/IMAP/OAuth).
      const { createEmailAdapter } = await import("./emailAdapter");
      const adapter = createEmailAdapter(chosen as any);
      /**
       * An error FROM THE SEND is classified, not assumed (audit 2026-10-20,
       * A4). Every error here used to become "Pool send failed: …", which the
       * engine's heal retries — so a timeout after the server had accepted the
       * message sent it twice. Only an error that proves nothing left (a
       * refused connection, login or recipient) keeps the retryable prefix; any
       * other is "Send state unknown", which nothing retries by itself.
       */
      // The sent email's Message-ID (the RFC header where the adapter knows it,
      // else the provider's id), for the engine to keep on its queue row so a
      // reply names this exact send (audit 2026-10-20, F5).
      let sentMessageId: string | undefined;
      try {
        const sent = await adapter.sendEmail({
          to: Array.isArray(opts.to) ? opts.to[0] : opts.to,
          subject: opts.subject,
          bodyHtml: opts.html,
          bodyText: opts.text,
          fromEmail: (chosen as any).fromEmail,
          // A mailbox linked by address has no fromName; the From header then
          // showed a bare address. One rule (senderDisplayName) for the header
          // and the signature, so they cannot disagree.
          fromName: opts.fromName ?? (senderDisplayName(chosen) || undefined),
          replyTo: opts.replyTo ?? (chosen as any).replyTo ?? undefined,
          headers: opts.headers,
          // Carried through to the email_log row the adapter writes, so campaign
          // mail lands on the Emails page naming its campaign, step and prospect
          // rather than as an anonymous "other".
          logMeta: opts.logMeta ?? { source: opts.logSource ?? "campaign", sourceLabel: opts.logLabel ?? null },
        } as any);
        sentMessageId = (sent?.rfcMessageId || sent?.messageId) || undefined;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (mailboxFaultOf(err)) {
          refused.add(chosen.id);
          if (refused.size < MAX_MAILBOX_TRIES) continue;
          return { ok: false, reason: `${NO_MAILBOX_ANSWERS} The last one tried, ${chosen.fromEmail}, said: ${msg}`, blocked: "hourly" };
        }
        return isDefinitelyNotSent(err)
          ? { ok: false, reason: `Pool send failed: ${msg}` }
          : { ok: false, reason: `${SEND_STATE_UNKNOWN}: ${msg}` };
      }

      // The email has gone. Nothing below may turn that into a failure: the
      // caller would record it failed, and the heal would send it again (A4).
      try {
        // 5. Record usage for REPORTING (no unique key on the table → read-then-write).
        //    This is no longer the gate — sendLimits.accountsSentToday over
        //    email_log is (audit 2026-09-20). The row survives because it is the
        //    only per-day home for bounceCount/spamCount and the only multi-day
        //    series behind sendingAccounts.getDailyStats.
        const [existing] = await db
          .select({ id: sendingAccountDailyStats.id, sentCount: sendingAccountDailyStats.sentCount })
          .from(sendingAccountDailyStats)
          .where(and(eq(sendingAccountDailyStats.accountId, chosen.id), eq(sendingAccountDailyStats.date, today)))
          .limit(1);
        if (existing) {
          // Atomic in SQL. `existing.sentCount + 1` computed in JS is a lost-update
          // race: two concurrent sends both read 5 and both write 6, so two sends
          // are recorded as one — which, for the deliverability number the
          // Mailboxes and Deliverability pages plot, is a silently wrong history.
          await db.update(sendingAccountDailyStats)
            .set({ sentCount: sql`${sendingAccountDailyStats.sentCount} + 1` } as never)
            .where(eq(sendingAccountDailyStats.id, existing.id));
        } else {
          await db.insert(sendingAccountDailyStats)
            .values({ workspaceId, accountId: chosen.id, date: today, sentCount: 1 });
        }
      } catch (e) {
        console.error(`[emailDelivery] sent via account ${chosen.id}; recording the daily stat failed:`, e);
      }

      return { ok: true, accountId: chosen.id, fromEmail: (chosen as any).fromEmail, messageId: sentMessageId };
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, reason: `Pool send failed: ${msg}` };
  }
}

/** The failure reason for a send whose outcome is unknown — never healed by itself. */
export const SEND_STATE_UNKNOWN = "Send state unknown";

/** How many mailboxes one campaign email may try before it waits. */
const MAX_MAILBOX_TRIES = 3;
/** Why campaign email is held while every mailbox's login is refused. */
export const NO_MAILBOX_ANSWERS = "No mailbox can sign in right now; check Settings → Sending accounts. Velocity tries again within the hour.";

export type PoolPick =
  | { kind: "account"; account: typeof sendingAccounts.$inferSelect }
  | { kind: "no_accounts" }
  /**
   * `blocked` means NOTHING was transmitted and the capacity comes back — by
   * tomorrow for `daily`, within the hour for `hourly`. Callers that own a
   * queue must defer rather than fail, so the discriminant is typed rather
   * than recovered by matching the prose in `reason`.
   */
  | { kind: "blocked"; blocked: "daily" | "hourly"; reason: string };

/**
 * The mailbox the pool sends from RIGHT NOW. Extracted from
 * sendCampaignEmailViaPool (2026-09-03) so the message preview can name the
 * sender a not-yet-sent step will go out from — through the same rule, not a
 * copy of it. Read-only: usage is recorded by the send, not the pick.
 *
 * Selection: prefer the workspace's first sender pool's members; if no pool
 * exists, rotate across ALL enabled sending accounts. Among eligible accounts
 * (under their dailySendLimit today, counted by sendLimits.accountsSentToday
 * across EVERY sender this mailbox serves) it picks the LEAST-used one, which
 * evenly balances load and naturally round-robins; then skips any whose
 * owner-set hourly limit is spent.
 *
 * A mailbox that can't sign in is skipped while it rests: having sent
 * nothing, it was always the least used, so one broken password took every
 * campaign email of its workspace (sweep 2026-12-12, item 21). `except` adds
 * the ones the current email has already tried. With none left the email is
 * held, not failed, and not moved outside a pool someone chose.
 */
export async function choosePoolAccount(workspaceId: number, except: ReadonlySet<number> = new Set()): Promise<PoolPick> {
  const db = await getDb();
  // `daily`, not a bare failure: a database blip is a reason to hold the step
  // and try again next tick, never to mark cold outreach permanently failed.
  if (!db) return { kind: "blocked", blocked: "daily", reason: "DB unavailable" };

  // 1. Candidate accounts — pool members first, else all enabled accounts.
  const [pool] = await db
    .select()
    .from(senderPools)
    .where(and(eq(senderPools.workspaceId, workspaceId), eq(senderPools.enabled, true)))
    .orderBy(senderPools.id)
    .limit(1);

  let accounts: (typeof sendingAccounts.$inferSelect)[] = [];
  if (pool) {
    const members = await db
      .select({ accountId: senderPoolMembers.accountId })
      .from(senderPoolMembers)
      .where(eq(senderPoolMembers.poolId, pool.id));
    const ids = members.map((m) => m.accountId);
    if (ids.length > 0) {
      accounts = await db
        .select()
        .from(sendingAccounts)
        .where(and(
          eq(sendingAccounts.workspaceId, workspaceId),
          inArray(sendingAccounts.id, ids),
          eq(sendingAccounts.enabled, true),
        ));
    }
  }
  if (accounts.length === 0) {
    accounts = await db
      .select()
      .from(sendingAccounts)
      .where(and(eq(sendingAccounts.workspaceId, workspaceId), eq(sendingAccounts.enabled, true)));
  }
  if (accounts.length === 0) return { kind: "no_accounts" };
  accounts = accounts.filter((a) => !except.has(a.id) && !isMailboxResting(a));
  if (accounts.length === 0) return { kind: "blocked", blocked: "hourly", reason: NO_MAILBOX_ANSWERS };

  // 2. Today's per-account usage — ONE counter, shared with every other
  //    sender (sendLimits.accountsSentToday). This used to read
  //    sending_account_daily_stats, which only this function writes, so the
  //    sequence/CRM path's volume through the same mailbox was invisible here
  //    and this function's volume was invisible there: each could spend the
  //    mailbox's whole daily limit (audit 2026-09-20).
  const ids = accounts.map((a) => a.id);
  const { accountsSentToday, getAccountSentLastHour } = await import("./sendLimits");
  const usedMap = await accountsSentToday(workspaceId, ids);

  // 3. Eligible = under daily limit; pick the least-used (balances + rotates).
  const eligible = accounts
    .map((a) => ({ a, used: usedMap.get(a.id) ?? 0 }))
    .filter((x) => x.used < (x.a.dailySendLimit ?? 500))
    .sort((x, y) => x.used - y.used || x.a.id - y.a.id);
  if (eligible.length === 0) {
    return { kind: "blocked", blocked: "daily", reason: "All sending accounts have hit their daily limit" };
  }

  // 3b. …and under its HOURLY limit, for accounts whose owner configured one
  //     (owner ask 2026-08-14: inbox sending limits are global defaults for
  //     that inbox). Campaign sends pick their account HERE, so a limit
  //     enforced only in sendLimits.assertSendAllowed never reached them.
  //     Skipping the account is better than failing the send — that is what
  //     a pool is for.
  let chosen = eligible[0].a;
  let hourlyBlocked = 0;
  for (const cand of eligible) {
    const limit = (cand.a as { hourlySendLimit?: number }).hourlySendLimit ?? 0;
    const configured = (cand.a as { sendingLimitsCompleted?: boolean }).sendingLimitsCompleted === true;
    if (!configured || limit <= 0) { chosen = cand.a; break; }
    const lastHour = await getAccountSentLastHour(cand.a.id, workspaceId);
    if (lastHour < limit) { chosen = cand.a; break; }
    hourlyBlocked++;
  }
  if (hourlyBlocked === eligible.length) {
    return { kind: "blocked", blocked: "hourly", reason: "Every eligible sending account has hit its hourly limit — it will resume within the hour" };
  }
  return { kind: "account", account: chosen };
}

/**
 * Send a transactional email using the workspace's Email Delivery SMTP config.
 *
 * Returns { ok: true } on success.
 * Returns { ok: false, reason } if no SMTP config is set, config is disabled,
 * or the send fails — callers should treat this as non-fatal.
 */
export async function sendWorkspaceEmail(
  workspaceId: number,
  opts: SendEmailOptions,
): Promise<SendEmailResult> {
  // Scrubbed below, once the config's sender is known (see fillSenderTokens).
  try {
    const db = await getDb();
    if (!db) return { ok: false, reason: "DB unavailable" };

    const [cfg] = await db
      .select()
      .from(smtpConfigs)
      .where(eq(smtpConfigs.workspaceId, workspaceId));

    if (!cfg) return { ok: false, reason: "No SMTP config found for workspace" };
    if (!cfg.enabled) return { ok: false, reason: "SMTP delivery is disabled for this workspace" };
    if (!cfg.host || !cfg.username || !cfg.encryptedPassword) {
      return { ok: false, reason: "Incomplete SMTP config (missing host, username, or password)" };
    }

    let password: string;
    try {
      password = decrypt(cfg.encryptedPassword);
    } catch {
      return { ok: false, reason: "Failed to decrypt SMTP password" };
    }

    const transporter = buildTransporter({
      host: cfg.host,
      port: cfg.port,
      secure: cfg.secure,
      username: cfg.username,
      password,
    });

    const fromEmail = cfg.fromEmail ?? cfg.username;
    const fromName = senderDisplayName({ fromName: cfg.fromName, fromEmail }) || cfg.username;
    opts = scrubTemplateOpts(fillSenderTokens(opts, { fromName: cfg.fromName, fromEmail }), "emailDelivery.workspace");

    await transporter.sendMail({
      from: `"${fromName}" <${fromEmail}>`,
      to: Array.isArray(opts.to) ? opts.to.join(", ") : opts.to,
      subject: opts.subject,
      html: opts.html,
      text: opts.text,
      replyTo: opts.replyTo ?? cfg.replyTo ?? undefined,
      headers: opts.headers,
    });

    /**
     * Transmission point 2 of 3. This branch builds its own nodemailer
     * transporter from the workspace's SMTP config and never touches
     * createEmailAdapter, so the meter inside that factory cannot see it.
     *
     * The adapter branch of this same function (sendCampaignEmailViaPool) is
     * already counted by the factory — counting again here would double every
     * pooled send.
     *
     * The email_log row (migration 0163) is written for exactly the same
     * reason and with the same split: this branch logs itself, the adapter
     * branch is logged by the factory.
     */
    await recordEmailsSent(workspaceId, 1);
    await logEmailSend({
      workspaceId,
      meta: { source: opts.logSource ?? "transactional", sourceLabel: opts.logLabel ?? null },
      fromEmail,
      fromName,
      to: opts.to,
      subject: opts.subject,
      bodyHtml: opts.logPreview != null ? null : opts.html,
      bodyText: opts.logPreview ?? opts.text,
      status: "sent",
    });
    return { ok: true };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    // Logged as a failure so "the invite never arrived" is answerable from the
    // Emails page instead of only from the server console.
    await logEmailSend({
      workspaceId,
      meta: { source: opts.logSource ?? "transactional", sourceLabel: opts.logLabel ?? null },
      to: opts.to,
      subject: opts.subject,
      bodyHtml: opts.logPreview != null ? null : opts.html,
      bodyText: opts.logPreview ?? opts.text,
      status: "failed",
      failureReason: msg,
    });
    return { ok: false, reason: `SMTP send failed: ${msg}`, maybeSent: !isDefinitelyNotSent(err) };
  }
}

/**
 * Send a SYSTEM / notification email (team invitations, invite-expiry warnings,
 * internal alerts) from the workspace's DEDICATED system sender account
 * (workspace_settings.systemSenderAccountId) when configured — so these are
 * never sent from a rep's own Outlook/sending account. Multi-user requirement.
 *
 * Falls back to the SMTP Email-Delivery config (sendWorkspaceEmail) when no
 * system sender is set or the account send fails — preserving prior behavior.
 * Non-fatal on failure.
 */
export async function sendSystemEmail(
  workspaceId: number,
  opts: SendEmailOptions,
): Promise<SendEmailResult> {
  opts = scrubTemplateOpts(opts, "emailDelivery.system");
  try {
    const db = await getDb();
    if (!db) return { ok: false, reason: "DB unavailable" };

    const [ws] = await db
      .select({ systemSenderAccountId: workspaceSettings.systemSenderAccountId })
      .from(workspaceSettings)
      .where(eq(workspaceSettings.workspaceId, workspaceId));

    // One message each: the system sender took only the first address on the
    // list, so a report scheduled for three people reached one (2026-12-13).
    const recipients = Array.from(new Set((Array.isArray(opts.to) ? opts.to : [opts.to]).map((t) => t.trim()).filter(Boolean)));
    let left = recipients;
    if (ws?.systemSenderAccountId) {
      const [account] = await db
        .select()
        .from(sendingAccounts)
        .where(and(
          eq(sendingAccounts.id, ws.systemSenderAccountId),
          eq(sendingAccounts.workspaceId, workspaceId),
          eq(sendingAccounts.enabled, true),
        ));
      if (account) {
        const { createEmailAdapter } = await import("./emailAdapter");
        const adapter = createEmailAdapter(account);
        left = [];
        for (const to of recipients) {
          try {
            await adapter.sendEmail({
              to,
              subject: opts.subject,
              bodyHtml: opts.html,
              bodyText: opts.text,
              fromEmail: account.fromEmail,
              fromName: account.fromName ?? undefined,
              replyTo: opts.replyTo,
              headers: opts.headers,
              logPreview: opts.logPreview,
              logMeta: { source: opts.logSource ?? "transactional", sourceLabel: opts.logLabel ?? null },
            });
          } catch (e) {
            // System-account send failed — this one falls through to the SMTP fallback below.
            console.error(`[sendSystemEmail] system sender account failed (ws ${workspaceId}):`, e instanceof Error ? e.message : String(e));
            left.push(to);
          }
        }
      }
    }

    // No system sender configured (or it failed) — use the SMTP Email-Delivery config.
    let failed: SendEmailResult | null = null;
    let delivered = recipients.length - left.length;
    for (const to of left) {
      const r = await sendWorkspaceEmail(workspaceId, { ...opts, to });
      if (!r.ok) failed ??= r;
      else delivered++;
    }
    // Sent if it reached anyone: a retry would mail the others twice.
    return delivered > 0 ? { ok: true, delivered } : failed ?? { ok: false, reason: "No recipient" };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, reason: `System email failed: ${msg}` };
  }
}
