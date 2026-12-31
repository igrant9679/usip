/**
 * emailAdapter.ts — Unified email adapter for Rep Mailbox (Feature 73)
 *
 * ImapSmtpAdapter: Mailpool own SMTP/IMAP, generic IMAP/SMTP (imapflow + nodemailer)
 */

import nodemailer from "nodemailer";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import type { SendingAccount } from "../drizzle/schema";
import { senderDisplayName } from "./mergeVars";
import { applyAccountSendDefaults } from "./services/sending/accountDefaults";
import { noteMailboxFault, noteMailboxWorked } from "./services/mailboxHealth";
import type { EmailLogMeta } from "./services/email/logSend";
import type { TrackingChoice } from "./services/email/trackingChoice";
import { recordEmailsSent } from "./usageCounters";
import { textOrWords } from "./services/emailText";
import { createDecipheriv, createCipheriv, randomBytes, randomUUID } from "crypto";

/* ─── Encryption helpers ─────────────────────────────────────────────────── */
function getEncKey(): Buffer {
  const secret = process.env.JWT_SECRET ?? "fallback-dev-secret-32-bytes!!!";
  return Buffer.from(secret.padEnd(32, "0").slice(0, 32));
}
export function encryptField(plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", getEncKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}
export function decryptField(ciphertext: string): string {
  const [ivHex, tagHex, encHex] = ciphertext.split(":");
  if (!ivHex || !tagHex || !encHex) throw new Error("Invalid ciphertext format");
  const decipher = createDecipheriv("aes-256-gcm", getEncKey(), Buffer.from(ivHex, "hex"));
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  return decipher.update(Buffer.from(encHex, "hex")).toString("utf8") + decipher.final("utf8");
}

/**
 * A stored mailbox secret, readable whether it was written encrypted or not.
 *
 * Mailbox passwords are encrypted when written from 2026-10-24 (audit
 * 2026-10-20, C4: every SMTP and IMAP password sat in plaintext — the
 * schema's "AES-256-GCM encrypted" note on imapPassword described the reader,
 * not the writers), and OAuth tokens from 2026-11-06. Rows saved before that
 * are encrypted in place at boot (services/secretBackfill); until that has
 * run they still read as they are.
 */
export function readStoredSecret(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    return decryptField(value);
  } catch {
    return value;
  }
}

/* ─── Shared types ───────────────────────────────────────────────────────── */

export interface EmailThread {
  threadId: string;
  subject: string;
  snippet: string;
  fromEmail: string;
  fromName: string;
  date: Date;
  unread: boolean;
  messageCount: number;
  labels: string[];
}

export interface EmailMessage {
  messageId: string;
  threadId: string;
  subject: string;
  fromEmail: string;
  fromName: string;
  toEmail: string;
  ccEmail?: string;
  date: Date;
  bodyText: string;
  bodyHtml: string;
  /** attachmentId: the provider's id (Unipile); IMAP attachments are fetched by position. */
  attachments: Array<{ filename: string; contentType: string; size: number; attachmentId?: string }>;
  inReplyTo?: string;
  references?: string;
  unread: boolean;
  /** Part of the conversation, but not in the folder it was opened from: your own answer, say. */
  elsewhere?: boolean;
}

export interface EmailFolder {
  name: string;
  path: string;
  unreadCount: number;
  totalCount: number;
}

export interface SendEmailInput {
  to: string;
  subject: string;
  bodyHtml: string;
  bodyText?: string;
  cc?: string;
  bcc?: string;
  inReplyTo?: string;
  references?: string;
  replyToThreadId?: string;
  fromName?: string;
  fromEmail: string;
  /**
   * Reply-To. `sendCampaignEmailViaPool` has always passed this — through an
   * `as any` cast, which is why the interface never listed it. Declared now
   * because the SendGrid adapter genuinely depends on it: with no inbox behind
   * an API key, Reply-To is the ONLY way a reply reaches a human.
   */
  replyTo?: string;
  /** Base64-encoded file attachments */
  attachments?: Array<{ filename: string; contentType: string; content: string }>;
  /**
   * Enable open/click tracking via the provider (Unipile only — IMAP path
   * has no equivalent). Defaults to false to preserve the "personal
   * mailbox doesn't get tracked" rule; sales touches (sendAdHocEmail,
   * sequence sends) pass the workspace's own choice, trackingChoice().
   */
  track?: TrackingChoice;
  /**
   * Where this send came from, for the sitewide email log (migration 0163).
   *
   * Optional on purpose: the wrapper in `createEmailAdapter` logs the send
   * either way, so an untagged caller appears as `other` rather than
   * disappearing. Tagging it is what puts the campaign, sequence, contact or
   * proposal beside the row on the Emails page.
   *
   * Adapters ignore this field — every implementation maps the wire fields
   * explicitly.
   */
  logMeta?: EmailLogMeta;
  /**
   * What the email log records INSTEAD of the body. For mail whose body is a
   * credential — a password-reset link — because the log is a workspace's
   * Emails page, and the workspace that sent a reset mail is not the account's
   * owner (audit 2026-10-20, C1). Unset: the body is logged as always.
   */
  logPreview?: string;
  /**
   * Extra RFC 5322 headers.
   *
   * Exists for List-Unsubscribe + List-Unsubscribe-Post (RFC 8058): Gmail and
   * Yahoo require one-click unsubscribe from bulk senders, and without the
   * headers a recipient using their mail client's own Unsubscribe button
   * either achieves nothing or is offered "report spam" instead — which we
   * never see and which costs domain reputation. With them, the opt-out lands
   * in our suppression list as the deliberate act it was.
   *
   * Honoured by the SMTP and SendGrid adapters. Unipile's send API takes no
   * custom headers, so bridged mailboxes silently keep the in-body link only.
   */
  headers?: Record<string, string>;
}

/**
 * What a send returns. `messageId` is the provider's id for the send (the SMTP
 * Message-ID, SendGrid's X-Message-Id, Unipile's tracking id) and is what the
 * callers have always stored. `rfcMessageId` is the RFC 5322 Message-ID header
 * the email carried, when the adapter knows it at send time (audit
 * 2026-10-20, F5): a reply names it in In-Reply-To and References, so it is
 * what ties a reply to the exact send. Unipile does not report it here; its
 * mail_sent webhook does, and is recorded there.
 */
export interface SendEmailResult {
  messageId: string;
  threadId?: string;
  rfcMessageId?: string;
}

/** A Message-ID for a send whose provider takes one from us: <uuid@sender-domain>. */
export function newRfcMessageId(fromEmail: string | null | undefined): string {
  const at = String(fromEmail ?? "").lastIndexOf("@");
  const domain = at > 0 ? String(fromEmail).slice(at + 1).trim().toLowerCase().replace(/[^a-z0-9.-]/g, "") : "";
  return `<${randomUUID()}@${domain || "velocity.local"}>`;
}

export interface EmailAdapter {
  listThreads(folder: string, pageToken?: string, maxResults?: number): Promise<{ threads: EmailThread[]; nextPageToken?: string }>;
  /** `more`: there are matches older than these. */
  searchThreads(query: string, folder?: string, maxResults?: number): Promise<{ threads: EmailThread[]; more?: boolean }>;
  getThread(threadId: string, folder?: string): Promise<EmailMessage[]>;
  getAttachment(messageId: string, attachmentId: string): Promise<{ data: Buffer; contentType: string; filename: string }>;
  sendEmail(input: SendEmailInput): Promise<SendEmailResult>;
  markRead(messageId: string, read: boolean): Promise<void>;
  moveToTrash(messageId: string): Promise<void>;
  moveToFolder(messageId: string, destFolder: string, currentFolder?: string): Promise<void>;
  listFolders(): Promise<EmailFolder[]>;
}

/* ─── IMAP/SMTP Adapter (Mailpool own servers, generic IMAP) ─────────────── */

export class ImapSmtpAdapter implements EmailAdapter {
  private account: SendingAccount;

  constructor(account: SendingAccount) {
    this.account = account;
  }

  private async withImap<T>(folder: string, fn: (client: ImapFlow) => Promise<T>): Promise<T> {
    const acc = this.account;
    if (!acc.imapHost || !acc.imapUsername || !acc.imapPassword) throw new Error("IMAP not configured for this account");
    let password: string;
    password = readStoredSecret(acc.imapPassword) ?? "";
    const client = new ImapFlow({
      host: acc.imapHost, port: acc.imapPort ?? 993, secure: acc.imapSecure ?? true,
      auth: { user: acc.imapUsername, pass: password }, logger: false,
    });
    await client.connect();
    try { return await fn(client); }
    finally { await client.logout().catch(() => {}); }
  }

  async listFolders(): Promise<EmailFolder[]> {
    return this.withImap("INBOX", async (client) => {
      const list = await client.list();
      const folders: EmailFolder[] = [];
      for (const mb of list) {
        try {
          const status = await client.status(mb.path, { messages: true, unseen: true });
          folders.push({ name: mb.name, path: mb.path, unreadCount: status.unseen ?? 0, totalCount: status.messages ?? 0 });
        } catch { folders.push({ name: mb.name, path: mb.path, unreadCount: 0, totalCount: 0 }); }
      }
      return folders;
    });
  }

  async listThreads(folder = "INBOX", pageToken?: string, maxResults = 50): Promise<{ threads: EmailThread[]; nextPageToken?: string }> {
    return this.withImap(folder, async (client) => {
      const lock = await client.getMailboxLock(folder);
      try {
        // The newest messages hold the highest sequence numbers, so fetch that
        // range. It first searched for every UID in the folder, which on a big
        // mailbox was most of the Mailbox page's wait (audit 2026-10-20, L8).
        const exists = client.mailbox ? client.mailbox.exists : 0;
        if (!exists) return { threads: [] };
        // Paged (L8): a later page ends just below the one before it, whose
        // first sequence number is the token. The token was ignored, so the
        // list stopped at the newest page and older mail could not be reached.
        const before = pageToken ? Number(pageToken) : exists + 1;
        if (!Number.isInteger(before) || before <= 1) return { threads: [] };
        const last = Math.min(before - 1, exists);
        const first = Math.max(1, last - maxResults + 1);
        const threads: EmailThread[] = [];
        for await (const msg of client.fetch(last === exists ? `${first}:*` : `${first}:${last}`, { uid: true, flags: true, envelope: true })) {
          const env = msg.envelope;
          const from = env?.from?.[0];
          threads.push({
            threadId: String(msg.uid), subject: env?.subject ?? "(no subject)", snippet: "",
            fromEmail: from?.address ?? "", fromName: from?.name ?? "",
            date: env?.date ?? new Date(), unread: !msg.flags?.has("\\Seen"),
            messageCount: 1, labels: [...(msg.flags ?? [])],
          });
        }
        threads.sort((a, b) => Number(b.threadId) - Number(a.threadId)); // newest first
        return { threads, nextPageToken: first > 1 ? String(first) : undefined };
      } finally { lock.release(); }
    });
  }

  async getThread(threadId: string, folder = "INBOX"): Promise<EmailMessage[]> {
    return this.withImap(folder, async (client) => {
      const lock = await client.getMailboxLock(folder);
      try {
        const msgs: EmailMessage[] = [];
        for await (const msg of client.fetch(threadId, { uid: true, flags: true, envelope: true, source: true }, { uid: true })) {
          if (!msg.source) continue;
          const parsed = await simpleParser(msg.source);
          const toVal = parsed.to;
          const ccVal = parsed.cc;
          msgs.push({
            messageId: String(msg.uid), threadId,
            subject: parsed.subject ?? "(no subject)",
            fromEmail: parsed.from?.value?.[0]?.address ?? "",
            fromName: parsed.from?.value?.[0]?.name ?? "",
            toEmail: toVal ? (Array.isArray(toVal) ? toVal.map((a: any) => a.text).join(", ") : (toVal as any).text) : "",
            ccEmail: ccVal ? (Array.isArray(ccVal) ? ccVal.map((a: any) => a.text).join(", ") : (ccVal as any).text) : undefined,
            date: parsed.date ?? new Date(),
            bodyText: textOrWords(parsed.text, parsed.html || ""), bodyHtml: parsed.html || parsed.textAsHtml || "",
            attachments: (parsed.attachments ?? []).map((a) => ({ filename: a.filename ?? "attachment", contentType: a.contentType, size: a.size ?? 0 })),
            inReplyTo: parsed.inReplyTo ?? undefined,
            references: Array.isArray(parsed.references) ? parsed.references.join(" ") : (parsed.references ?? undefined),
            unread: !msg.flags?.has("\\Seen"),
          });
        }
        return msgs;
      } finally { lock.release(); }
    });
  }

  async sendEmail(input: SendEmailInput): Promise<SendEmailResult> {
    const acc = this.account;
    if (!acc.smtpHost || !acc.smtpUsername || !acc.smtpPassword) throw new Error("SMTP not configured");
    let smtpPassword: string;
    smtpPassword = readStoredSecret(acc.smtpPassword) ?? "";
    const transporter = nodemailer.createTransport({
      host: acc.smtpHost, port: acc.smtpPort ?? 587, secure: acc.smtpSecure ?? false,
      auth: { user: acc.smtpUsername, pass: smtpPassword },
    });
    const info = await transporter.sendMail({
      from: input.fromName ? `"${input.fromName}" <${input.fromEmail}>` : input.fromEmail,
      to: input.to, cc: input.cc, bcc: input.bcc,
      subject: input.subject, text: input.bodyText, html: input.bodyHtml,
      inReplyTo: input.inReplyTo, references: input.references,
      headers: input.headers,
      attachments: input.attachments?.map((a) => ({
        filename: a.filename,
        content: Buffer.from(a.content, "base64"),
        contentType: a.contentType,
      })),
    });
    // nodemailer's messageId IS the Message-ID header it wrote (F5).
    return { messageId: info.messageId, rfcMessageId: info.messageId };
  }

  async markRead(messageId: string, read: boolean): Promise<void> {
    return this.withImap("INBOX", async (client) => {
      const lock = await client.getMailboxLock("INBOX");
      try {
        if (read) await client.messageFlagsAdd(messageId, ["\\Seen"], { uid: true });
        else await client.messageFlagsRemove(messageId, ["\\Seen"], { uid: true });
      } finally { lock.release(); }
    });
  }

  async moveToTrash(messageId: string): Promise<void> {
    return this.withImap("INBOX", async (client) => {
      const lock = await client.getMailboxLock("INBOX");
      try { await client.messageMove(messageId, "Trash", { uid: true }); }
      finally { lock.release(); }
    });
  }

  async moveToFolder(messageId: string, destFolder: string, currentFolder = "INBOX"): Promise<void> {
    return this.withImap(currentFolder, async (client) => {
      const lock = await client.getMailboxLock(currentFolder);
      try { await client.messageMove(messageId, destFolder, { uid: true }); }
      finally { lock.release(); }
    });
  }

  async searchThreads(query: string, folder = "INBOX", maxResults = 20): Promise<{ threads: EmailThread[]; more?: boolean }> {
    return this.withImap(folder, async (client) => {
      const lock = await client.getMailboxLock(folder);
      try {
        // search() answers false, not [], when nothing matches (X3.8).
        const uids = (await client.search({ text: query }, { uid: true })) || [];
        const recent = uids.slice(-maxResults).reverse();
        if (recent.length === 0) return { threads: [] };
        const threads: EmailThread[] = [];
        for await (const msg of client.fetch(recent.join(","), { uid: true, flags: true, envelope: true }, { uid: true })) {
          const env = msg.envelope;
          const from = env?.from?.[0];
          threads.push({
            threadId: String(msg.uid), subject: env?.subject ?? "(no subject)", snippet: "",
            fromEmail: from?.address ?? "", fromName: from?.name ?? "",
            date: env?.date ?? new Date(), unread: !msg.flags?.has("\\Seen"),
            messageCount: 1, labels: [...(msg.flags ?? [])],
          });
        }
        threads.sort((a, b) => Number(b.threadId) - Number(a.threadId)); // newest first, whatever order they came in
        return { threads, more: uids.length > recent.length };
      } finally { lock.release(); }
    });
  }

  async getAttachment(messageId: string, attachmentIndex: string): Promise<{ data: Buffer; contentType: string; filename: string }> {
    return this.withImap("INBOX", async (client) => {
      const lock = await client.getMailboxLock("INBOX");
      try {
        let result: { data: Buffer; contentType: string; filename: string } | null = null;
        for await (const msg of client.fetch(messageId, { source: true }, { uid: true })) {
          if (!msg.source) continue;
          const parsed = await simpleParser(msg.source);
          const idx = parseInt(attachmentIndex, 10);
          const att = parsed.attachments?.[isNaN(idx) ? 0 : idx];
          if (att) result = { data: att.content as Buffer, contentType: att.contentType, filename: att.filename ?? "attachment" };
        }
        return result ?? { data: Buffer.alloc(0), contentType: "application/octet-stream", filename: "attachment" };
      } finally { lock.release(); }
    });
  }
}

/* ─── SendGrid Adapter (Migration 0140) — SEND ONLY ──────────────────────── */

/**
 * A SendGrid API key can send mail and nothing else: there is no mailbox behind
 * it to read. Rather than pretend, this adapter splits the interface in two.
 *
 *  - LISTING reads (`listThreads`, `searchThreads`, `listFolders`) return EMPTY.
 *    These get polled by reply detection and inbox UI across every account; an
 *    empty inbox is the literal truth here, and throwing on a poll would fill
 *    the logs with an error that is really a fact about the provider.
 *  - PER-MESSAGE operations THROW. They can only be reached with a message id,
 *    and no listing here ever yields one, so arriving with one means a genuine
 *    bug upstream — a silent no-op would hide it.
 *
 * The consequence a workspace must understand: replies to a SendGrid campaign
 * land at the account's Reply-To and are invisible to Velocity unless that
 * address is a mailbox connected separately. The Settings card says this.
 */
const SEND_ONLY = "This is a SendGrid sending account — it can send mail but has no inbox to read. Connect the Reply-To address as a mailbox to see replies.";

export class SendGridAdapter implements EmailAdapter {
  private account: SendingAccount;
  constructor(account: SendingAccount) {
    this.account = account;
  }

  async sendEmail(input: SendEmailInput): Promise<SendEmailResult> {
    const { sendViaSendGrid } = await import("./services/sendgrid");
    const { tryDecryptSecret } = await import("./_core/crypto");
    // The account's own key, else the workspace's single key from Settings →
    // Integrations. Without this fallback a mailbox linked from the sender
    // picker would depend on a copy of the key taken at link time, and
    // rotating the key in one place would silently break sending.
    let apiKey = tryDecryptSecret((this.account as any).sendgridApiKeyEnc);
    if (!apiKey) {
      const { getWorkspaceSendgridKey } = await import("./services/sendgridKey");
      apiKey = (await getWorkspaceSendgridKey(this.account.workspaceId)) ?? "";
    }
    if (!apiKey) throw new Error("No SendGrid API key is configured. Add one in Settings → Integrations.");

    // Reply-To precedence: explicit input → the account's stored Reply-To →
    // the workspace's INBOUND reply address (owner ask 2026-08-13: replies
    // collect only in Velocity, no human inbox required). Resolved per send
    // because the inbound config is a workspace setting the admin can add
    // or clear at any time.
    let replyTo = input.replyTo ?? this.account.replyTo ?? null;
    if (!replyTo) {
      try {
        const { getDb } = await import("./db");
        const db = await getDb();
        if (db) {
          const { workspaceSettings } = await import("../drizzle/schema");
          const { eq } = await import("drizzle-orm");
          const [ws] = await db
            .select({ domain: workspaceSettings.sendgridInboundDomain, token: workspaceSettings.sendgridInboundToken })
            .from(workspaceSettings)
            .where(eq(workspaceSettings.workspaceId, this.account.workspaceId))
            .limit(1);
          if (ws?.domain && ws?.token) {
            const { inboundReplyAddress } = await import("./sendgridInbound");
            replyTo = inboundReplyAddress(ws.token, ws.domain);
          }
        }
      } catch (e) {
        console.error("[SendGridAdapter] inbound reply-to lookup failed:", (e as Error).message);
      }
    }

    const supplied = Object.entries(input.headers ?? {}).find(([k]) => k.toLowerCase() === "message-id")?.[1];
    const rfcMessageId = supplied || newRfcMessageId(input.fromEmail || this.account.fromEmail);
    const res = await sendViaSendGrid(apiKey, {
      to: input.to,
      subject: input.subject,
      html: input.bodyHtml,
      text: input.bodyText,
      fromEmail: input.fromEmail || this.account.fromEmail,
      // An address-linked sender has no fromName; fall back to the one rule
      // the pool and the signature use, so From never shows a bare address.
      fromName: input.fromName ?? (senderDisplayName(this.account) || null),
      replyTo,
      // List-Unsubscribe / List-Unsubscribe-Post (RFC 8058) travel here, and
      // our own Message-ID (F5): SendGrid's API answers with its X-Message-Id,
      // not the header a reply will quote, so the header is set here and kept.
      headers: { ...(input.headers ?? {}), "Message-ID": rfcMessageId },
    });
    // Throw rather than return a sentinel: the pool sender counts a resolved
    // sendEmail as a delivered send and increments the daily quota on it.
    if (!res.ok) throw new Error(res.reason ?? "SendGrid send failed");
    return { messageId: res.messageId || rfcMessageId, rfcMessageId };
  }

  async listThreads(): Promise<{ threads: EmailThread[]; nextPageToken?: string }> {
    return { threads: [] };
  }
  async searchThreads(): Promise<{ threads: EmailThread[] }> {
    return { threads: [] };
  }
  async listFolders(): Promise<EmailFolder[]> {
    return [];
  }
  async getThread(): Promise<EmailMessage[]> {
    throw new Error(SEND_ONLY);
  }
  async getAttachment(): Promise<{ data: Buffer; contentType: string; filename: string }> {
    throw new Error(SEND_ONLY);
  }
  async markRead(): Promise<void> {
    throw new Error(SEND_ONLY);
  }
  async moveToTrash(): Promise<void> {
    throw new Error(SEND_ONLY);
  }
  async moveToFolder(): Promise<void> {
    throw new Error(SEND_ONLY);
  }
}

/* ─── Factory ────────────────────────────────────────────────────────────── */

function buildEmailAdapter(account: SendingAccount): EmailAdapter {
  // Checked before the Unipile bridge: a SendGrid account never has a
  // unipileAccountId, but ordering this first makes the send-only path
  // unambiguous rather than dependent on another column being empty.
  if (account.provider === "sendgrid") return new SendGridAdapter(account);
  // Bridged Unipile-managed accounts are detected by the unipileAccountId
  // column being set (regardless of the legacy provider value, in case this
  // row was migrated from a stub `outlook_oauth` provider).
  if (account.unipileAccountId) {
    // Lazy import to avoid pulling Unipile types into IMAP-only call sites.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { UnipileMailAdapter } = require("./unipileMailAdapter") as typeof import("./unipileMailAdapter");
    return new UnipileMailAdapter(account);
  }
  return new ImapSmtpAdapter(account);
}

/**
 * A mailbox another workspace lends this one (services/lentMailboxes) sends
 * with the lender's sign-in as it is at that moment. The signature, the log
 * and the counts stay this workspace's.
 */
function throughLender(account: SendingAccount, adapter: EmailAdapter): EmailAdapter {
  const sendOwn = adapter.sendEmail.bind(adapter);
  adapter.sendEmail = async (input) => {
    const { asLent } = await import("./services/lentMailboxes");
    const lent = await asLent(account);
    return lent ? buildEmailAdapter(lent).sendEmail({ ...input, fromEmail: lent.fromEmail }) : sendOwn(input);
  };
  return adapter;
}

/**
 * Every adapter, with its `sendEmail` metered.
 *
 * `usage_counters.emailsSent` is read by usage.currentMonth and rendered on
 * Settings → Billing as "Emails sent", and NOTHING WROTE IT — the tile showed
 * 0 for every workspace forever, exactly like `llmTokens` did before a1c1f99.
 *
 * Counted HERE rather than at the 11 `createEmailAdapter` call sites, for the
 * reason the LLM meter sits inside invokeLLM: a per-call-site counter misses
 * the twelfth. Every adapter is constructed through this factory, so wrapping
 * the instance covers all three implementations and every caller at once.
 *
 * ⚠️ This is ONE OF THREE transmission points, and the others must not also
 * count or a send would be counted twice. `sendWorkspaceEmail`'s raw
 * SMTP-config branch and `operations.sendScheduleNow` bypass the adapter
 * entirely and record their own; `sendSystemEmail` and
 * `sendCampaignEmailViaPool` are orchestrators that reach transmission through
 * exactly one of the three, so they count once without knowing about counting.
 *
 * Only SUCCESSFUL sends: a throw from the underlying adapter propagates before
 * the increment is reached, because nothing was delivered.
 *
 * `sendingAccountDailyStats.sentCount` is a DIFFERENT counter — per account,
 * per day, written only by the campaign pool. It no longer enforces anything
 * (audit 2026-09-20): `dailySendLimit` is now gated by
 * sendLimits.accountsSentToday, which counts the `email_log` rows THIS wrapper
 * writes, so the cap finally sees sequence, CRM, Inbox, proposal and
 * system-sender volume through the same mailbox. The stats row survives as the
 * multi-day reporting series and the home of bounceCount/spamCount.
 */
export function createEmailAdapter(account: SendingAccount): EmailAdapter {
  const adapter = throughLender(account, buildEmailAdapter(account));
  const send = adapter.sendEmail.bind(adapter);
  adapter.sendEmail = async (input) => {
    // The inbox's own signature and opt-out, applied to EVERY outreach email
    // sent through it (owner ask 2026-08-14). This wrapper is the one place
    // every account-attributed send already passes through, which is why the
    // defaults live here rather than in each of the callers.
    //
    // Deliberately NOT applied to transactional mail: sendWorkspaceEmail and
    // sendSystemEmail use the workspace SMTP config, never a sending account,
    // so invites and notifications keep coming through unchanged.
    const decorated = applyAccountSendDefaults(
      {
        signature: (account as { signature?: string | null }).signature ?? null,
        optOutEnabled: (account as { optOutEnabled?: boolean | null }).optOutEnabled ?? null,
        optOutMessage: (account as { optOutMessage?: string | null }).optOutMessage ?? null,
        fromEmail: input.fromEmail ?? account.fromEmail ?? null,
      },
      input,
    );
    /**
     * The email_log row (migration 0163). Written HERE for the reason the
     * usage meter is: every adapter is built by this factory, so one record
     * here covers all three implementations and every caller — including the
     * ones that keep no record of their own (Inbox composes, proposal mail),
     * which is why the Emails page could only ever show a minority of what
     * this workspace sent.
     *
     * FAILURES ARE LOGGED TOO, then rethrown unchanged. "It never went out,
     * and here is why" is the row a user most needs and the one an
     * only-on-success log would never write.
     */
    const logMeta = input.logMeta;
    const logCommon = {
      workspaceId: account.workspaceId,
      meta: logMeta,
      sendingAccountId: account.id,
      fromEmail: decorated.fromEmail ?? account.fromEmail,
      fromName: decorated.fromName ?? (senderDisplayName(account) || null),
      to: decorated.to,
      cc: decorated.cc,
      bcc: decorated.bcc,
      subject: decorated.subject,
      bodyHtml: input.logPreview != null ? null : decorated.bodyHtml,
      bodyText: input.logPreview ?? decorated.bodyText,
    };
    let result: Awaited<ReturnType<typeof send>>;
    try {
      result = await send(decorated);
    } catch (err) {
      const { logEmailSend } = await import("./services/email/logSend");
      await logEmailSend({
        ...logCommon,
        status: "failed",
        failureReason: err instanceof Error ? err.message : String(err),
      });
      // A login its server refused rests the mailbox, so the next email takes
      // another one (sweep 2026-12-12, item 21).
      await noteMailboxFault(account, err);
      throw err;
    }
    await noteMailboxWorked(account);
    await recordEmailsSent(account.workspaceId, 1);
    const { logEmailSend } = await import("./services/email/logSend");
    await logEmailSend({ ...logCommon, status: "sent", messageId: result?.messageId ?? null, rfcMessageId: result?.rfcMessageId ?? null });
    return result;
  };
  return adapter;
}
