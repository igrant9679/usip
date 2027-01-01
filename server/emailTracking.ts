/**
 * Email Tracking Routes (Feature 47)
 *
 * GET /api/track/open/:token
 *   - Returns a 1×1 transparent GIF
 *   - Inserts an "open" event into email_tracking_events, CLASSIFIED as a
 *     person or a machine (migration 0165 — @shared/openTracking). Apple Mail
 *     Privacy Protection and mail-security scanners fetch this pixel at
 *     delivery time for messages nobody has looked at.
 *   - Increments emailDrafts.openCount + lastOpenedAt for a human open, or
 *     machineOpenCount for a fetch
 *
 * GET /api/track/click/:token?url=...
 *   - Inserts a "click" event into email_tracking_events, classified by the
 *     same rule: scanners follow links as well as fetching images
 *   - Increments emailDrafts.clickCount, sets lastClickedAt, for a person's
 *     click only
 *   - Redirects the browser to the original URL when the link carries our
 *     signature (`sig`, services/trackedLinks.ts); otherwise shows where it
 *     goes and lets the reader choose (G43)
 */

import { csvCell } from "@shared/csvCell";
import type { Express, Request, Response } from "express";
import { openExtensionRequest } from "@shared/proposalExtension";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { activeTaskStatuses } from "@shared/taskStatus";
import { classifyOpen, type OpenSignal } from "@shared/openTracking";
import { getDb } from "./db";
import { appUrl } from "./appUrl";
import { activities, contacts, emailDrafts, emailLog, emailSuppressions, emailTrackingEvents, prospects } from "../drizzle/schema";
import { normalizeSuppressionEmail } from "./unsubscribe";
import { suppressionPersonId } from "./services/suppression";
import { escapeHtml } from "@shared/escapeHtml";
import { requireScheduledSecret } from "./scheduledTaskAuth";
import { activeOwnerOrNull, recordOwnerOrNotifyUser, workspaceNotifyUserId } from "./_core/activeMembers";
import { noteLeadEngagement } from "./services/leadRescoreQueue";
import { isSignedClick } from "./services/trackedLinks";
import { mayFileAutoTask } from "./services/autoTaskCap";
import { softBouncesBlock } from "./services/softBounce";
import { claimRow } from "./_core/claim";
import { memberMessage } from "./_core/memberError";

// 1×1 transparent GIF (43 bytes)
const TRACKING_PIXEL = Buffer.from(
  "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
  "base64",
);

const TRACK_UNSUB_STYLE = `<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow">
<style>body{font-family:-apple-system,Segoe UI,Roboto,sans-serif;max-width:480px;margin:80px auto;padding:0 16px;text-align:center;color:#333}
h1{color:#111;font-size:20px}p{color:#666;line-height:1.5}button{margin-top:16px;background:#dc2626;color:#fff;border:0;border-radius:8px;padding:12px 22px;font-size:15px;font-weight:600;cursor:pointer}</style>`;

const TRACK_UNSUB_CONFIRM = (email: string, token: string) => `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Unsubscribe</title>${TRACK_UNSUB_STYLE}</head>
<body><h1>Unsubscribe <strong>${escapeHtml(email)}</strong>?</h1>
<p>You'll stop receiving emails from this sender at this address.</p>
<form method="POST" action="/api/track/unsubscribe/${encodeURIComponent(token)}"><button type="submit">Yes, unsubscribe me</button></form>
<p style="margin-top:24px;font-size:13px;color:#999">Didn't mean to click this? Just close the page — nothing has changed.</p>
</body></html>`;

const TRACK_UNSUB_DONE = (email: string) => `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Unsubscribed</title>${TRACK_UNSUB_STYLE}</head>
<body><h1>You have been unsubscribed</h1>
<p>The address <strong>${escapeHtml(email)}</strong> has been removed from our mailing list.</p>
<p>You will no longer receive emails from this sender.</p>
<p style="margin-top:40px;font-size:12px;color:#999">If this was a mistake, please contact the sender directly.</p>
</body></html>`;

/** An unsigned tracked link: say where it goes, and let the reader decide (G43). */
const TRACK_CLICK_CONFIRM = (url: string) => `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Leaving this email</title>${TRACK_UNSUB_STYLE}</head>
<body><h1>This link goes to another site</h1>
<p style="word-break:break-all"><strong>${escapeHtml(url)}</strong></p>
<p><a href="${escapeHtml(url)}" rel="noopener noreferrer">Continue to that page</a></p>
<p style="margin-top:24px;font-size:13px;color:#999">If you don't recognise the address, close this page.</p>
</body></html>`;

const TRACK_UNSUB_INVALID =`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Invalid link</title>${TRACK_UNSUB_STYLE}</head>
<body><h1>This unsubscribe link is not valid</h1><p>Reply to any message from the sender and ask to be removed.</p></body></html>`;

/**
 * One fetch of a draft's open image, whichever pixel saw it: ours, or the one
 * a connected mailbox adds to what it sends. Returns whether a person opened it.
 *
 * Is this a person, or an image prefetch? (Migration 0165.)
 *
 * Apple Mail Privacy Protection fetches every remote image at DELIVERY
 * for every Apple Mail recipient on the default setting; mail-security
 * scanners fetch to scan. Counting those as opens is what made the open
 * rate on this product a measure of how many recipients use Apple Mail.
 * @shared/openTracking owns the rule, so no path can drift into its own
 * idea of what an open is. The connected mailbox's had none: every fetch it
 * reported was an open, and moved people down "If opened".
 */
export async function recordDraftOpen(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  draft: { id: number; workspaceId: number; sentAt: Date | null; lastOpenedAt: Date | null; toLeadId: number | null },
  signal: OpenSignal & { ip?: string | null },
  at: Date = new Date(),
): Promise<boolean> {
  const verdict = classifyOpen({
    ...signal,
    msSinceSend: draft.sentAt ? at.getTime() - new Date(draft.sentAt).getTime() : null,
    msSinceLastOpen: draft.lastOpenedAt ? at.getTime() - new Date(draft.lastOpenedAt).getTime() : null,
  });

  // The raw event either way — the classification is stored beside it, so
  // a wrong call can be found and the rule corrected against real data.
  await db.insert(emailTrackingEvents).values({
    workspaceId: draft.workspaceId,
    draftId: draft.id,
    type: "open",
    userAgent: signal.userAgent?.slice(0, 512) ?? null,
    ip: signal.ip?.slice(0, 64) ?? null,
    isMachine: verdict.machine,
    machineReason: verdict.reason,
  });

  if (verdict.machine) {
    await db
      .update(emailDrafts)
      .set({ machineOpenCount: sql`${emailDrafts.machineOpenCount} + 1` })
      .where(eq(emailDrafts.id, draft.id));
    return false;
  }

  // Increment counter + set lastOpenedAt
  await db
    .update(emailDrafts)
    .set({
      openCount: sql`${emailDrafts.openCount} + 1`,
      lastOpenedAt: at,
    })
    .where(eq(emailDrafts.id, draft.id));
  // A person's open moves the lead's score on the next hourly re-score
  // (audit P12); a machine open returned above and does not.
  noteLeadEngagement(draft.workspaceId, draft.toLeadId);
  return true;
}

/**
 * One visit to a draft's tracked link, whichever tracker saw it: ours, or a
 * connected mailbox's. Returns whether a person clicked.
 *
 * Mail-security scanners follow links as well as fetching images, and every
 * visit counted as the person clicking: it moved them down the Yes path of an
 * "If clicked" step, and moved their lead's score (2026-12-26). The rule is
 * the one opens go through (@shared/openTracking).
 */
export async function recordDraftClick(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  draft: { id: number; workspaceId: number; sentAt: Date | null; lastClickedAt: Date | null; toLeadId: number | null },
  signal: OpenSignal & { ip?: string | null; url?: string | null },
  at: Date = new Date(),
): Promise<boolean> {
  const verdict = classifyOpen({
    ...signal,
    msSinceSend: draft.sentAt ? at.getTime() - new Date(draft.sentAt).getTime() : null,
    msSinceLastOpen: draft.lastClickedAt ? at.getTime() - new Date(draft.lastClickedAt).getTime() : null,
  });

  // Kept either way, with the verdict beside it, as an open is.
  await db.insert(emailTrackingEvents).values({
    workspaceId: draft.workspaceId,
    draftId: draft.id,
    type: "click",
    url: signal.url?.slice(0, 2048) ?? null,
    userAgent: signal.userAgent?.slice(0, 512) ?? null,
    ip: signal.ip?.slice(0, 64) ?? null,
    isMachine: verdict.machine,
    machineReason: verdict.reason,
  });
  if (verdict.machine) return false;

  await db
    .update(emailDrafts)
    .set({
      clickCount: sql`${emailDrafts.clickCount} + 1`,
      lastClickedAt: at,
    })
    .where(eq(emailDrafts.id, draft.id));
  noteLeadEngagement(draft.workspaceId, draft.toLeadId);
  return true;
}

const PROPOSAL_OPENED = "Client opened the proposal email";
const PROPOSAL_CLICKED = "Client clicked the proposal link";

/**
 * Whether a hit on a proposal email's image or button was a mail scanner or a
 * delivery-time prefetch, by the rules every other email's opens go through
 * (@shared/openTracking). Before 2026-12-25 any fetch was "Client opened the
 * proposal email", which can also push back the expiry date. One that arrives
 * before the send is recorded cannot be a reader.
 */
async function proposalHitByMachine(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  proposal: { id: number; workspaceId: number; sentAt: Date | null },
  signal: { userAgent: string | null; method: string; at: number },
  subject: string,
): Promise<boolean> {
  if (!proposal.sentAt) return true;
  const [last] = await db.select({ at: activities.occurredAt }).from(activities)
    .where(and(eq(activities.workspaceId, proposal.workspaceId), eq(activities.relatedType, "proposal"), eq(activities.relatedId, proposal.id), eq(activities.subject, subject)))
    .orderBy(desc(activities.occurredAt)).limit(1);
  return classifyOpen({
    userAgent: signal.userAgent,
    method: signal.method,
    msSinceSend: signal.at - new Date(proposal.sentAt).getTime(),
    msSinceLastOpen: last ? signal.at - new Date(last.at).getTime() : null,
  }).machine;
}

export function registerEmailTrackingRoutes(app: Express) {
  /**
   * Open pixel — called when the email client loads images
   */
  /**
   * Record an open against an ARE campaign send (are_execution_queue).
   *
   * Deliberately fires the ARE `email_open` signal ONLY on the first HUMAN
   * open of a given message. Two reasons, both cost/noise:
   *   • processSignal("email_open") runs the Signal Enhancement Agent, which
   *     makes an LLM call — and Apple Mail Privacy Protection plus security
   *     scanners prefetch pixels, so a single send can produce many hits.
   *   • It also notifies the campaign owner. Per-hit firing would spam them.
   *
   * Since migration 0165 the prefetches do not reach that point at all: they
   * are classified first and counted as machine fetches. Before, "first open"
   * meant "first fetch", which for any Apple Mail recipient was a delivery
   * prefetch — so the owner was told a prospect had opened their email, and an
   * LLM ran, on the strength of nobody having read anything.
   */
  async function recordAreOpen(db: any, token: string, signal: OpenSignal & { ip?: string | null }): Promise<void> {
    const { areExecutionQueue, emailTrackingEvents: events } = await import("../drizzle/schema");
    const [row] = await db
      .select({
        id: areExecutionQueue.id,
        workspaceId: areExecutionQueue.workspaceId,
        campaignId: areExecutionQueue.campaignId,
        prospectQueueId: areExecutionQueue.prospectQueueId,
        stepIndex: areExecutionQueue.stepIndex,
        openedAt: areExecutionQueue.openedAt,
        executedAt: areExecutionQueue.executedAt,
      })
      .from(areExecutionQueue)
      .where(eq(areExecutionQueue.trackingToken, token))
      .limit(1);
    if (!row) return; // unknown token — nothing to attribute

    /**
     * Classify BEFORE counting (migration 0165). Apple Mail Privacy Protection
     * fetches this pixel at delivery for every Apple Mail recipient on the
     * default setting, and mail-security scanners fetch it to scan the
     * message. Both used to land here as "opened", set openedAt, and — worse —
     * fire the ARE signal below, which runs an LLM and notifies the campaign
     * owner about an open that never happened.
     */
    const verdict = classifyOpen({
      ...signal,
      msSinceSend: row.executedAt ? Date.now() - new Date(row.executedAt).getTime() : null,
      msSinceLastOpen: row.openedAt ? Date.now() - new Date(row.openedAt).getTime() : null,
    });

    // The raw event, machine or not. ARE opens produced no event row at all
    // before 0165, so nothing recorded WHO fetched a campaign pixel.
    await db.insert(events).values({
      workspaceId: row.workspaceId,
      executionQueueId: row.id,
      type: "open",
      userAgent: signal.userAgent?.slice(0, 512) ?? null,
      ip: signal.ip?.slice(0, 64) ?? null,
      isMachine: verdict.machine,
      machineReason: verdict.reason,
    });

    if (verdict.machine) {
      await db
        .update(areExecutionQueue)
        .set({ machineOpenCount: sql`${areExecutionQueue.machineOpenCount} + 1` })
        .where(eq(areExecutionQueue.id, row.id));
      return;
    }

    const isFirstOpen = !row.openedAt;
    await db
      .update(areExecutionQueue)
      .set({
        openCount: sql`${areExecutionQueue.openCount} + 1`,
        ...(isFirstOpen ? { openedAt: new Date() } : {}),
      })
      .where(eq(areExecutionQueue.id, row.id));

    if (!isFirstOpen) return;
    try {
      const { processSignal } = await import("./routers/are/execution");
      await processSignal(
        row.workspaceId,
        row.prospectQueueId,
        row.campaignId,
        "email_open",
        { stepIndex: row.stepIndex, source: "tracking_pixel" },
        row.id,
      );
    } catch (e) {
      // Never let signal processing break the pixel response path.
      console.error(`[EmailTracking] ARE open signal failed for exec ${row.id}:`, (e as Error).message);
    }
  }

  app.get("/api/track/open/:token", async (req: Request, res: Response) => {
    // Always return the pixel immediately so the email client doesn't hang
    res.setHeader("Content-Type", "image/gif");
    res.setHeader("Content-Length", TRACKING_PIXEL.length);
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
    res.setHeader("Pragma", "no-cache");
    res.end(TRACKING_PIXEL);

    // Record the event asynchronously (don't block the response)
    const { token } = req.params;
    if (!token) return;

    // What the classifier gets to work with. Captured before any await, since
    // the response has already been sent.
    const signal = {
      userAgent: req.headers["user-agent"] ?? null,
      method: req.method,
      ip: req.ip || req.socket.remoteAddress || null,
    };

    try {
      const db = await getDb();
      if (!db) return;

      // Look up the draft by tracking token
      const [draft] = await db
        .select({
          id: emailDrafts.id,
          workspaceId: emailDrafts.workspaceId,
          // Migration 0141 — needed to attribute this open to an A/B variant,
          // and openCount to tell a first open from a re-open.
          abVariantId: emailDrafts.abVariantId,
          openCount: emailDrafts.openCount,
          sentAt: emailDrafts.sentAt,
          lastOpenedAt: emailDrafts.lastOpenedAt,
          toLeadId: emailDrafts.toLeadId,
        })
        .from(emailDrafts)
        .where(eq(emailDrafts.trackingToken, token))
        .limit(1);

      if (!draft) {
        // Not a draft token — it may be an ARE campaign send (migration 0129).
        // ARE mail goes out through the sending pool, not email_drafts, so it
        // carries its own token on are_execution_queue.
        await recordAreOpen(db, token, signal);
        return;
      }

      await recordDraftOpen(db, draft, signal);

      /**
       * No A/B counter is bumped here. sequence_ab_variants' counters are dead
       * columns, matching the decision already made for are_ab_variants on the
       * ARE side of this feature. Variant performance is DERIVED on read by
       * performanceMetrics.getSequenceAbVariantStats, which counts drafts opened
       * at least once — the same "distinct messages opened, not raw pixel hits"
       * rule the ARE version uses, because mail privacy proxies prefetch images.
       *
       * The two writes above (openCount on the draft, plus abVariantId written at
       * draft creation in migration 0141) are the source rows that derivation
       * reads. Keeping a counter here as well would be a second opinion about the
       * same number.
       */
    } catch (e) {
      console.error("[EmailTracking] open event failed:", e);
    }
  });

  /**
   * Click redirect — wraps outbound links in tracked emails
   */
  app.get("/api/track/click/:token", async (req: Request, res: Response) => {
    const { token } = req.params;
    const targetUrl = req.query.url as string | undefined;

    // Validate target URL before redirecting
    if (!targetUrl) {
      res.status(400).send("Missing url parameter");
      return;
    }

    let safeUrl: string;
    try {
      const parsed = new URL(targetUrl);
      // Only allow http/https redirects
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        res.status(400).send("Invalid URL");
        return;
      }
      safeUrl = parsed.toString();
    } catch {
      res.status(400).send("Invalid URL");
      return;
    }

    /**
     * Only a link we signed is redirected (audit 2026-10-20, G43); anything
     * else, an old email's link or a URL someone wrote by hand, gets a page
     * that names the destination and lets the reader choose. Not a redirect,
     * so our domain can't be used to bounce a stranger somewhere else.
     */
    if (!token || !isSignedClick(token, targetUrl, req.query.sig)) {
      res.status(200).set("Content-Type", "text/html; charset=utf-8").set("Referrer-Policy", "no-referrer").send(TRACK_CLICK_CONFIRM(safeUrl));
    } else {
      res.redirect(302, safeUrl);
    }

    // Record the event asynchronously
    if (!token) return;
    const at = new Date();

    try {
      const db = await getDb();
      if (!db) return;

      const [draft] = await db
        .select({
          id: emailDrafts.id, workspaceId: emailDrafts.workspaceId, toLeadId: emailDrafts.toLeadId,
          sentAt: emailDrafts.sentAt, lastClickedAt: emailDrafts.lastClickedAt,
        })
        .from(emailDrafts)
        .where(eq(emailDrafts.trackingToken, token))
        .limit(1);

      if (!draft) return;

      await recordDraftClick(db, draft, {
        userAgent: req.headers["user-agent"] ?? null,
        // Express answers a scanner's HEAD probe with this same route.
        method: req.method,
        ip: req.ip || req.socket.remoteAddress || null,
        url: safeUrl,
      }, at);
    } catch (e) {
      console.error("[EmailTracking] click event failed:", e);
    }
  });

  /**
   * POST — the act. Two callers: the confirmation form the GET below shows,
   * and the recipient's mail client via RFC 8058 one-click (the
   * List-Unsubscribe / List-Unsubscribe-Post headers), which posts the body
   * `List-Unsubscribe=One-Click`.
   */
  app.post("/api/track/unsubscribe/:token", async (req: Request, res: Response) => {
    const { token } = req.params;
    if (!token) { res.status(400).send("Invalid token"); return; }
    const body = req.body as Record<string, unknown> | undefined;
    const oneClick = String(body?.["List-Unsubscribe"] ?? "").trim() === "One-Click";
    try {
      const { recordUnsubscribeByToken } = await import("./routers/emailSuppressions");
      const result = await recordUnsubscribeByToken(token, req.headers["user-agent"], oneClick ? "one_click_header" : "link_confirmed");
      if (!result.ok) { res.status(404).type("html").send(TRACK_UNSUB_INVALID); return; }
      // RFC 8058 clients want a 200 and ignore the body; a person gets the page.
      res.status(200).type("html").send(TRACK_UNSUB_DONE(result.email ?? ""));
    } catch (e) {
      console.error("[EmailTracking] unsubscribe failed:", e);
      res.status(500).send("Error");
    }
  });

  /**
   * GET /api/track/unsubscribe/:token — ASKS, never acts (audit 2026-10-20,
   * O15). This unsubscribed on sight, and corporate mail security fetches
   * every link in an inbound message to scan it, so a scanner unsubscribed
   * people who had clicked nothing. The page it showed also printed the
   * address unescaped. Same rule as /api/unsubscribe (unsubscribe.ts): a
   * scanner issues GET and stops; it does not submit forms.
   */
  app.get("/api/track/unsubscribe/:token", async (req: Request, res: Response) => {
    const { token } = req.params;
    if (!token) {
      return res.status(400).type("html").send(TRACK_UNSUB_INVALID);
    }
    try {
      const { unsubscribeTargetByToken } = await import("./routers/emailSuppressions");
      const target = await unsubscribeTargetByToken(token);
      if (!target) return res.status(400).type("html").send(TRACK_UNSUB_INVALID);
      return res.status(200).type("html").send(TRACK_UNSUB_CONFIRM(target.email, token));
    } catch (e) {
      console.error("[EmailTracking] unsubscribe page failed:", e);
      return res.status(500).send("<h2>An error occurred. Please try again later.</h2>");
    }
  });

  /**
   * Bounce webhook — accepts bounce notifications from Mailgun, SendGrid, Postmark, or generic
   * POST /api/track/bounce
   *
   * Providers configure this URL in their dashboard:
   *   Mailgun:  Webhooks → Permanent Failure + Temporary Failure + Spam Complaints
   *   SendGrid: Mail Settings → Event Webhook (bounce, spamreport)
   *   Postmark: Servers → Webhooks → Bounce + SpamComplaint
   *
   * Signature verification:
   *   Mailgun:  MAILGUN_WEBHOOK_KEY env var (HMAC-SHA256 of timestamp+token)
   *   Postmark: POSTMARK_WEBHOOK_KEY env var (HMAC-SHA256 of body)
   *   SendGrid: ECDSA verification skipped (use IP allowlist in production)
   *
   * Set BOUNCE_WEBHOOK_SKIP_VERIFY=true to bypass signature checks in development.
   */
  app.post("/api/track/bounce", async (req: Request, res: Response) => {
    // Respond immediately to prevent provider retries
    res.status(200).json({ ok: true });

    try {
      const provider = detectBounceProvider(req);
      const events = parseBouncePayload(provider, req.body);
      if (events.length === 0) return;

      const skipVerify = process.env.BOUNCE_WEBHOOK_SKIP_VERIFY === "true";
      if (!skipVerify) {
        const valid = verifyBounceSignature(provider, req);
        if (!valid) {
          console.warn("[BounceWebhook] Invalid signature from provider:", provider);
          return;
        }
      }

      const db = await getDb();
      if (!db) return;

      for (const event of events) {
        try {
          await processBounceEvent(db, event);
        } catch (e) {
          console.error("[BounceWebhook] Failed to process event:", event.email, e);
        }
      }
    } catch (e) {
      console.error("[BounceWebhook] Unhandled error:", e);
    }
  });

  /**
   * Proposal email open pixel — called when the client loads the proposal email.
   * Logs a "Client opened the proposal email" activity and sets emailOpenedAt,
   * unless a mail scanner fetched it (proposalHitByMachine).
   * Uses the proposal shareToken as the tracking token.
   */
  app.get("/api/track/proposal-open/:token", async (req: Request, res: Response) => {
    // Return the pixel immediately
    res.setHeader("Content-Type", "image/gif");
    res.setHeader("Content-Length", TRACKING_PIXEL.length);
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
    res.setHeader("Pragma", "no-cache");
    res.end(TRACKING_PIXEL);
    const { token } = req.params;
    if (!token) return;
    const signal = { userAgent: req.headers["user-agent"] ?? null, method: req.method, at: Date.now() };
    try {
      const db = await getDb();
      if (!db) return;
      const { proposals } = await import("../drizzle/schema");
      const { eq } = await import("drizzle-orm");
      // Look up the proposal by shareToken
      const [proposal] = await db
        .select({
          id: proposals.id,
          workspaceId: proposals.workspaceId,
          title: proposals.title,
          sentAt: proposals.sentAt,
          emailOpenedAt: proposals.emailOpenedAt,
          expiresAt: proposals.expiresAt,
          skipAutoExtend: proposals.skipAutoExtend,
        })
        .from(proposals)
        .where(eq(proposals.shareToken, token))
        .limit(1);
      if (!proposal) return;
      if (await proposalHitByMachine(db, proposal, signal, PROPOSAL_OPENED)) return;
      // Set emailOpenedAt only on first open
      if (!proposal.emailOpenedAt) {
        await db
          .update(proposals)
          .set({ emailOpenedAt: new Date() })
          .where(eq(proposals.id, proposal.id));
      }
      // ── Auto-extend expiresAt if workspace setting is enabled ──────────────
      try {
        const { workspaceSettings } = await import("../drizzle/schema");
        const [ws] = await db
          .select({ autoExtendOnOpen: workspaceSettings.autoExtendOnOpen, autoExtendDays: workspaceSettings.autoExtendDays })
          .from(workspaceSettings)
          .where(eq(workspaceSettings.workspaceId, proposal.workspaceId))
          .limit(1);
        if (ws?.autoExtendOnOpen && proposal.expiresAt && !proposal.skipAutoExtend) {
          const msLeft = new Date(proposal.expiresAt).getTime() - Date.now();
          const sevenDays = 7 * 24 * 60 * 60 * 1000;
          // Only auto-extend if expiry is within 7 days (and not already expired)
          if (msLeft > 0 && msLeft <= sevenDays) {
            const extendDays = ws.autoExtendDays ?? 7;
            const newExpiry = new Date(new Date(proposal.expiresAt).getTime() + extendDays * 24 * 60 * 60 * 1000);
            await db
              .update(proposals)
              .set({ expiresAt: newExpiry, updatedAt: new Date() })
              .where(eq(proposals.id, proposal.id));
            // Log the auto-extension as an activity
            await db.insert(activities).values({
              workspaceId: proposal.workspaceId,
              relatedType: "proposal",
              relatedId: proposal.id,
              type: "system",
              subject: `Expiry auto-extended by ${extendDays} days (client opened email)`,
              body: `The client opened the proposal email. The expiry date was automatically extended by ${extendDays} days to ${newExpiry.toLocaleDateString()}.`,
              actorUserId: null,
              occurredAt: new Date(),
            });
          }
        }
      } catch (_extErr) {
        // Non-fatal — auto-extend failure should not break the open tracking
      }
      // Always log the open event as an activity
      await db.insert(activities).values({
        workspaceId: proposal.workspaceId,
        relatedType: "proposal",
        relatedId: proposal.id,
        type: "system",
        subject: PROPOSAL_OPENED,
        body: `The client opened the email for "${proposal.title}".`,
        actorUserId: null,
        occurredAt: new Date(),
      });
    } catch (e) {
      console.error("[ProposalTracking] open event failed:", e);
    }
  });

  /**
   * Proposal email click tracker — called when the client clicks the "View Proposal" CTA.
   * Logs a "Client clicked the proposal link" activity, sets emailClickedAt on first click
   * (neither when a mail scanner followed the link), then redirects to the actual portal URL.
   */
  app.get("/api/track/proposal-click/:token", async (req: Request, res: Response) => {
    const { token } = req.params;
    // Redirect immediately — tracking is best-effort. Always to this proposal's
    // own portal page (audit 2026-10-20, G43): it redirected to whatever
    // `dest` said, an open redirect on our domain. Links already sent carry
    // a `dest` that is this same page, so they land where they always did.
    res.redirect(302, `/p/${encodeURIComponent(token ?? "")}`);
    if (!token) return;
    const signal = { userAgent: req.headers["user-agent"] ?? null, method: req.method, at: Date.now() };
    try {
      const db = await getDb();
      if (!db) return;
      const { proposals } = await import("../drizzle/schema");
      const { eq } = await import("drizzle-orm");
      const [proposal] = await db
        .select({
          id: proposals.id,
          workspaceId: proposals.workspaceId,
          title: proposals.title,
          sentAt: proposals.sentAt,
          emailClickedAt: proposals.emailClickedAt,
        })
        .from(proposals)
        .where(eq(proposals.shareToken, token))
        .limit(1);
      if (!proposal) return;
      if (await proposalHitByMachine(db, proposal, signal, PROPOSAL_CLICKED)) return;
      // Set emailClickedAt only on first click
      if (!proposal.emailClickedAt) {
        await db
          .update(proposals)
          .set({ emailClickedAt: new Date() })
          .where(eq(proposals.id, proposal.id));
      }
      // Log the click event as an activity
      await db.insert(activities).values({
        workspaceId: proposal.workspaceId,
        relatedType: "proposal",
        relatedId: proposal.id,
        type: "system",
        subject: PROPOSAL_CLICKED,
        body: `The client clicked the "View Proposal" button in the email for "${proposal.title}".`,
        actorUserId: null,
        occurredAt: new Date(),
      });
    } catch (e) {
      console.error("[ProposalTracking] click event failed:", e);
    }
  });

  /* ── Scheduled: proposal follow-up reminder ──────────────────────────────
     POST /api/scheduled/proposal-followup
     Runs every 24h (_core/index.ts). Four separate jobs; one having nothing
     to do never stops the others (sweep 2026-12-12, item 13):
       • a proposal sent 48+ hours ago and not opened: a follow-up task and a
         notification for the workspace;
       • one past its expiry date: marked Not Accepted;
       • an extension request waiting 48 hours: a notification;
       • one waiting 72 hours: a task.
  ─────────────────────────────────────────────────────────────────────────── */
  app.post("/api/scheduled/proposal-followup", async (req: any, res: any) => {
    try {
      // Gate FIRST, before any DB work. This endpoint runs across every
      // workspace: it creates tasks, MAILS CLIENTS an expiry reminder, and
      // flips proposals to not_accepted. Its icp-regen sibling was gated on
      // this same secret; this one and rejection-digest were left open.
      if (!requireScheduledSecret(req, res, "proposal-followup")) return;
      const db = await getDb();
      if (!db) return res.status(503).json({ ok: false, error: "DB unavailable" });

      const { proposals, tasks, notifications, activities } = await import("../drizzle/schema");
      const { and, isNull, lt } = await import("drizzle-orm");

      const cutoff = new Date(Date.now() - 48 * 60 * 60 * 1000); // 48 hours ago

      // Find sent proposals with no emailOpenedAt, sent before the cutoff
      const staleProposals = await db
        .select()
        .from(proposals)
        .where(
          and(
            eq(proposals.status, "sent"),
            isNull(proposals.emailOpenedAt),
            lt(proposals.sentAt, cutoff),
          ),
        );

      let processed = 0;
      for (const proposal of staleProposals) {
        try {
          /**
           * Who to raise this on. `workspaces.ownerUserId` was read raw in
           * five places in this file, none of which checked the owner still
           * works here — so every follow-up task and alert this unattended cron
           * produces could be assigned to a deleted user. A task owned by
           * nobody still occupies the dedupe check below, so the follow-up is
           * not merely unseen: it is also never re-raised for anyone else.
           */
          // Its author first (2027-01-01): the follow-up is theirs to do.
          const ownerUserId = await recordOwnerOrNotifyUser(proposal.workspaceId, proposal.createdBy);
          if (!ownerUserId) continue;

          // Check if a follow-up task already exists for this proposal.
          // Any LIVE status counts, not just "open": this runs daily, so with
          // `status = open` a rep who moved the task to in_progress — or
          // snoozed it — got a fresh duplicate follow-up every single day
          // while they were working on it. A dedupe must count every task
          // that still exists as work.
          const existingTask = await db
            .select({ id: tasks.id })
            .from(tasks)
            .where(
              and(
                eq(tasks.workspaceId, proposal.workspaceId),
                eq(tasks.relatedType, "proposal"),
                eq(tasks.relatedId, proposal.id),
                eq(tasks.type, "follow_up"),
                inArray(tasks.status, activeTaskStatuses()),
              ),
            )
            .limit(1);

          if (existingTask.length > 0) continue; // already has an open follow-up
          // The workspace's daily cap for these (audit L15): skipped, and recorded.
          if (!(await mayFileAutoTask(db, proposal.workspaceId, "proposal_followup"))) continue;

          const dueAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // due in 24h

          // Create follow-up task
          await db.insert(tasks).values({
            workspaceId: proposal.workspaceId,
            autoSource: "proposal_followup",
            title: `Follow up: "${proposal.title}" — client hasn't opened the email`,
            description: `Proposal sent to ${proposal.clientEmail ?? proposal.clientName} on ${proposal.sentAt?.toLocaleDateString() ?? "unknown date"}. No email open detected after 48 hours. Consider reaching out directly.`,
            type: "follow_up",
            priority: "high",
            status: "open",
            dueAt,
            ownerUserId,
            relatedType: "proposal",
            relatedId: proposal.id,
          });

          // Create in-app notification
          await db.insert(notifications).values({
            workspaceId: proposal.workspaceId,
            userId: ownerUserId,
            kind: "system",
            title: `Follow-up needed: "${proposal.title}"`,
            body: `This proposal was sent 48+ hours ago but the client hasn't opened the email yet. A follow-up task has been created.`,
            relatedType: "proposal",
            relatedId: proposal.id,
            // unread = readAt NULL (default); the old isRead key doesn't exist on the table
          });

          // Log activity
          await db.insert(activities).values({
            workspaceId: proposal.workspaceId,
            type: "system",
            relatedType: "proposal",
            relatedId: proposal.id,
            subject: "Automated follow-up task created (no email open after 48h)",
            body: "The system detected no email open after 48 hours and created a follow-up task.",
            actorUserId: null,
            occurredAt: new Date(),
          });

          processed++;
        } catch (e) {
          console.error(`[ProposalFollowup] Failed for proposal ${proposal.id}:`, e);
        }
      }

      // The client's expiry reminder is its own hourly job: services/proposalExpiryReminder.

      // ── Auto-expire: set status=not_accepted for proposals past their expiresAt ──
      const { isNotNull, lte, inArray: inArrayOp } = await import("drizzle-orm");
      const now = new Date();
      const expiredProposals = await db
        .select({ id: proposals.id, workspaceId: proposals.workspaceId, title: proposals.title, clientName: proposals.clientName, clientEmail: proposals.clientEmail })
        .from(proposals)
        .where(
          and(
            isNotNull(proposals.expiresAt),
            lte(proposals.expiresAt, now),
            inArrayOp(proposals.status, ["sent", "under_review"]),
          ),
        );
      let autoExpired = 0;
      for (const ep of expiredProposals) {
        try {
          // Still out, and still past its date: the client may have accepted,
          // or been given longer, since the read above.
          const won = await claimRow(db
            .update(proposals)
            .set({ status: "not_accepted", updatedAt: new Date() })
            .where(and(
              eq(proposals.id, ep.id),
              eq(proposals.workspaceId, ep.workspaceId),
              lte(proposals.expiresAt, now),
              inArrayOp(proposals.status, ["sent", "under_review"]),
            )));
          if (!won) continue;
          // Log activity
          await db.insert(activities).values({
            workspaceId: ep.workspaceId,
            type: "system",
            relatedType: "proposal",
            relatedId: ep.id,
            subject: "Proposal auto-expired",
            body: `Proposal "${ep.title}" has passed its expiry date and was automatically marked as Not Accepted.`,
            actorUserId: null,
            occurredAt: new Date(),
          });
          autoExpired++;
        } catch (e2) {
          console.error(`[ProposalFollowup] Auto-expire failed for proposal ${ep.id}:`, e2);
        }
      }
      // ── SLA overdue: notify owner when extension request has been pending >48h without resolution ──
      const slaOverdueCutoff = new Date(Date.now() - 48 * 60 * 60 * 1000);
      // Find all extension_requested activities older than 48h
      const { gt: gtOp, like: likeOp } = await import("drizzle-orm");
      const pendingExtActivities = await db
        .select({
          id: activities.id,
          workspaceId: activities.workspaceId,
          relatedId: activities.relatedId,
          subject: activities.subject,
          occurredAt: activities.occurredAt,
        })
        .from(activities)
        .where(
          and(
            likeOp(activities.subject, "%Extension requested%"),
            lt(activities.occurredAt, slaOverdueCutoff),
          ),
        );
      let slaNotifsent = 0;
      for (const pendingAct of pendingExtActivities) {
        try {
          // Still open only if this request is the proposal's latest
          // extension event (R23). This selected only ids and then read
          // .subject, so it never saw a resolution and nagged forever.
          const proposalActs = await db
            .select({ id: activities.id, subject: activities.subject, occurredAt: activities.occurredAt })
            .from(activities)
            .where(
              and(
                eq(activities.relatedId, pendingAct.relatedId!),
                eq(activities.relatedType, "proposal"),
              ),
            );
          if (openExtensionRequest(proposalActs)?.id !== pendingAct.id) continue;
          // Check if we already sent an SLA overdue notification for this activity
          const alreadyNotified = await db
            .select({ id: activities.id })
            .from(activities)
            .where(
              and(
                eq(activities.relatedId, pendingAct.relatedId!),
                eq(activities.relatedType, "proposal"),
                likeOp(activities.subject, "%Extension SLA overdue%"),
              ),
            );
          if (alreadyNotified.length > 0) continue;
          const ownerUserId = await workspaceNotifyUserId(pendingAct.workspaceId);
          if (!ownerUserId) continue;
          // Get proposal title
          const propRow = await db
            .select({ title: proposals.title, status: proposals.status })
            .from(proposals)
            .where(eq(proposals.id, pendingAct.relatedId!))
            .limit(1);
          // A proposal since deleted or accepted needs no more time.
          if (!propRow[0] || propRow[0].status === "accepted") continue;
          const propTitle = propRow[0].title;
          // Send in-app notification to owner
          await db.insert(notifications).values({
            workspaceId: pendingAct.workspaceId,
            userId: ownerUserId,
            kind: "system",
            title: "Extension request overdue",
            body: `The extension request for "${propTitle}" has been pending for over 48 hours without a response.`,
            relatedType: "proposal",
            relatedId: pendingAct.relatedId!,
            // unread = readAt NULL (default); the old `read` key doesn't exist on the table
            createdAt: new Date(),
          });
          // Log a dedup marker activity
          await db.insert(activities).values({
            workspaceId: pendingAct.workspaceId,
            type: "system",
            relatedType: "proposal",
            relatedId: pendingAct.relatedId!,
            subject: "Extension SLA overdue — owner notified",
            body: `Extension request pending for over 48h. Owner notified via in-app notification.`,
            actorUserId: null,
            occurredAt: new Date(),
          });
          slaNotifsent++;
        } catch (e4) {
          console.error(`[ProposalFollowup] SLA overdue notification failed for activity ${pendingAct.id}:`, e4);
        }
      }
      // ── 72h SLA escalation: create a task for the rep if extension request still unresolved after 72h ──
      const sla72Cutoff = new Date(Date.now() - 72 * 60 * 60 * 1000);
      const { gt: gt72Op } = await import("drizzle-orm");
      const overdue72Acts = await db
        .select({
          id: activities.id,
          workspaceId: activities.workspaceId,
          relatedId: activities.relatedId,
          occurredAt: activities.occurredAt,
        })
        .from(activities)
        .where(
          and(
            likeOp(activities.subject, "%Extension requested%"),
            lt(activities.occurredAt, sla72Cutoff),
          ),
        );
      let slaTasksCreated = 0;
      for (const act72 of overdue72Acts) {
        try {
          // Skip unless this request is still the latest extension event (R23).
          const resActs = await db
            .select({ id: activities.id, subject: activities.subject, occurredAt: activities.occurredAt })
            .from(activities)
            .where(
              and(
                eq(activities.relatedId, act72.relatedId!),
                eq(activities.relatedType, "proposal"),
              ),
            );
          if (openExtensionRequest(resActs)?.id !== act72.id) continue;
          // Check if a 72h escalation task already exists for this proposal
          const existingEscalation = await db
            .select({ id: tasks.id })
            .from(tasks)
            .where(
              and(
                eq(tasks.workspaceId, act72.workspaceId),
                eq(tasks.relatedType, "proposal"),
                eq(tasks.relatedId, act72.relatedId!),
                likeOp(tasks.title, "%Extension request overdue%"),
              ),
            );
          if (existingEscalation.length > 0) continue;
          if (!(await mayFileAutoTask(db, act72.workspaceId, "proposal_escalation"))) continue; // daily cap (L15)
          const ownerUserId72 = await workspaceNotifyUserId(act72.workspaceId);
          if (!ownerUserId72) continue;
          // Get proposal title
          const prop72Row = await db
            .select({ title: proposals.title, status: proposals.status })
            .from(proposals)
            .where(eq(proposals.id, act72.relatedId!))
            .limit(1);
          if (!prop72Row[0] || prop72Row[0].status === "accepted") continue;
          const propTitle72 = prop72Row[0].title;
          // Create escalation task
          await db.insert(tasks).values({
            workspaceId: act72.workspaceId,
            autoSource: "proposal_escalation",
            ownerUserId: ownerUserId72,
            relatedType: "proposal",
            relatedId: act72.relatedId!,
            title: `Extension request overdue — action required: "${propTitle72}"`,
            description: `A client extension request for proposal "${propTitle72}" has been pending for over 72 hours without a response. Please approve or decline the request.`,
            status: "open",
            priority: "high",
            dueAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
          });
          slaTasksCreated++;
        } catch (e5) {
          console.error(`[ProposalFollowup] 72h escalation task failed for activity ${act72.id}:`, e5);
        }
      }
      return res.json({ ok: true, processed, total: staleProposals.length, autoExpired, slaNotifsent, slaTasksCreated });
    } catch (e) {
      console.error("[ProposalFollowup] Endpoint error:", e);
      return res.status(500).json({ ok: false, error: memberMessage(e) });
    }
  });

  /* -- Scheduled: ARE ICP re-inference --
     POST /api/scheduled/icp-regen
     External trigger for the same pass the internal cron runs.
     It used to walk every workspace calling runIcpInference DIRECTLY, which
     meant it obeyed none of that pass's gates: it ran archived workspaces,
     ran workspaces with no evidence, ignored the freshness floor, and — once
     the schedule became real — would have ignored "Manual Only" too. A caller
     hitting it on a tight loop bought one LLM call per workspace per request.
     Delegating is what makes the two entry points behave the same (2026-09-20).
  ----------------------------------------------------------------- */
  app.post("/api/scheduled/icp-regen", async (req: any, res: any) => {
    try {
      // This endpoint triggers an LLM call per workspace and was completely
      // unauthenticated — anyone could run up the bill. The internal daily
      // cron (index.ts → runIcpInferenceAllWorkspaces) is the primary trigger;
      // this stays for external schedulers. The check itself now lives in
      // scheduledTaskAuth so its two siblings share it instead of going
      // without — the inline copy that used to sit here was the only one.
      if (!requireScheduledSecret(req, res, "icp-regen")) return;
      const db = await getDb();
      if (!db) return res.status(503).json({ ok: false, error: "DB unavailable" });
      const { runIcpInferenceAllWorkspaces } = await import("./routers/are/icp");
      const r = await runIcpInferenceAllWorkspaces();
      console.log("[IcpRegen] Completed: regenerated=" + r.regenerated + " skipped=" + r.skipped + " failed=" + r.failed);
      return res.json({ ok: true, regenerated: r.regenerated, skipped: r.skipped, failed: r.failed });
    } catch (e) {
      console.error("[IcpRegen] Endpoint error:", e);
      return res.status(500).json({ ok: false, error: memberMessage(e) });
    }
  });

  /* -----------------------------------------------------------------
     POST /api/scheduled/rejection-digest
     Called by the app's own hourly tick (_core/index.ts), which acts only on
     Mondays between 09:00 and 10:00 UTC. (The Manus scheduler that used to
     call it is gone.)
     For every active campaign across all workspaces, builds a CSV of
     prospects rejected in the past 7 days and sends an in-app
     notification to the campaign owner (or workspace owner as fallback).
  ----------------------------------------------------------------- */
  app.post("/api/scheduled/rejection-digest", async (req: any, res: any) => {
    try {
      // Gate FIRST. Walks every active campaign in every workspace and
      // notifies each owner, with no dedupe marker of its own — so unlike its
      // siblings, repeat calls repeat the whole digest.
      if (!requireScheduledSecret(req, res, "rejection-digest")) return;
      const db = await getDb();
      if (!db) return res.status(503).json({ ok: false, error: "DB unavailable" });
      const {
        areCampaigns: areCampaignsT,
        prospectQueue: prospectQueueT,
        workspaces: workspacesT,
        notifications: notificationsT,
      } = await import("../drizzle/schema");
      const { and: andR, eq: eqR, gte: gteR, desc: descR } = await import("drizzle-orm");
      const { forViewer } = await import("./services/prospectPool");

      const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
      const activeCampaigns = await db
        .select({
          id: areCampaignsT.id,
          name: areCampaignsT.name,
          workspaceId: areCampaignsT.workspaceId,
          ownerUserId: areCampaignsT.ownerUserId,
        })
        .from(areCampaignsT)
        .where(eqR(areCampaignsT.status, "active"));

      let digestsSent = 0;
      const errors: string[] = [];

      for (const campaign of activeCampaigns) {
        try {
          const found = await db
            .select({
              id: prospectQueueT.id,
              firstName: prospectQueueT.firstName,
              lastName: prospectQueueT.lastName,
              title: prospectQueueT.title,
              companyName: prospectQueueT.companyName,
              industry: prospectQueueT.industry,
              icpMatchScore: prospectQueueT.icpMatchScore,
              rejectionReason: prospectQueueT.rejectionReason,
              rejectedAt: prospectQueueT.rejectedAt,
            })
            .from(prospectQueueT)
            .where(andR(
              eqR(prospectQueueT.campaignId, campaign.id),
              eqR(prospectQueueT.workspaceId, campaign.workspaceId),
              eqR(prospectQueueT.sequenceStatus, "skipped"),
              gteR(prospectQueueT.rejectedAt, sevenDaysAgo),
            ))
            .orderBy(descR(prospectQueueT.rejectedAt));

          if (found.length === 0) continue;
          // A reason can name the source somebody came from, which members don't read.
          const reasons = await forViewer(found.map((r) => r.rejectionReason), { seesNames: false });
          const rejected = found.map((r, i) => ({ ...r, rejectionReason: reasons[i] }));

          // Build CSV
          // Formula cells neutralised too (audit 2026-10-20, G49).
          const escape = csvCell;
          const headers = ["ID", "First Name", "Last Name", "Title", "Company", "Industry", "ICP Score", "Rejection Reason", "Rejected At"];
          const rows = rejected.map((r) => [
            r.id, r.firstName, r.lastName, r.title, r.companyName, r.industry,
            r.icpMatchScore, r.rejectionReason,
            r.rejectedAt ? new Date(r.rejectedAt).toISOString() : "",
          ].map(escape).join(","));
          const csvContent = [headers.join(","), ...rows].join("\n");

          // Determine recipient — campaign owner or workspace owner.
          // `workspaces.ownerId` does not exist; the column is `ownerUserId`,
          // as every other read of it in this file already has it. Drizzle
          // resolved the typo to `undefined` and threw when the select was
          // built, so the fallback for a campaign with no owner — the only
          // reason this branch exists — crashed the digest for that campaign.
          // Runtime-only, and tsc had been flagging it among ~500 others.
          //
          // BOTH sides are membership-checked now: a campaign whose owner has
          // left falls through to the workspace resolver exactly as one with no
          // owner does, rather than mailing a digest to a deleted user.
          let recipientUserId = await activeOwnerOrNull(campaign.workspaceId, campaign.ownerUserId);
          if (!recipientUserId) {
            recipientUserId = await workspaceNotifyUserId(campaign.workspaceId);
          }

          // Write in-app notification with CSV inline
          if (recipientUserId) {
            await db.insert(notificationsT).values({
              workspaceId: campaign.workspaceId,
              userId: recipientUserId,
              kind: "are_event",
              title: `Weekly Rejection Digest — ${campaign.name}`,
              body: `${rejected.length} prospect${rejected.length !== 1 ? "s" : ""} rejected in the past 7 days.\n\n` +
                `Top rejections:\n` +
                rejected.slice(0, 5).map((r) =>
                  `• ${[r.firstName, r.lastName].filter(Boolean).join(" ") || "Unknown"} (${r.companyName ?? "—"}) — ${r.rejectionReason ?? "No reason"}`
                ).join("\n") +
                `\n\nFull CSV:\n${csvContent.slice(0, 3500)}`,
              relatedType: "are_campaign",
              relatedId: campaign.id,
            });
          }

          // The in-app notice above is the digest. A second copy went through
          // notifyOwner to the platform operator, outside this workspace, with
          // the prospects' names (audit 2026-10-20, R2).
          digestsSent++;
        } catch (e) {
          errors.push(`campaign ${campaign.id}: ${String(e).slice(0, 120)}`);
          console.error("[RejectionDigest] Failed for campaign", campaign.id, e);
        }
      }

      console.log(`[RejectionDigest] Sent ${digestsSent} digests, ${errors.length} errors`);
      return res.json({ ok: true, digestsSent, errors });
    } catch (e) {
      console.error("[RejectionDigest] Endpoint error:", e);
      return res.status(500).json({ ok: false, error: memberMessage(e) });
    }
  });
}

/* ─────────────────────────────────────────────────────────────────────────
   Bounce webhook helpers
   ───────────────────────────────────────────────────────────────────────── */

type BounceProvider = "mailgun" | "sendgrid" | "postmark" | "generic";

interface BounceEvent {
  email: string;
  bounceType: "hard" | "soft" | "spam";
  message?: string;
  timestamp?: Date;
  /**
   * Workspace this bounce belongs to. The Unipile path knows it (looked up
   * via the bridged account). Provider webhooks (Mailgun / SendGrid /
   * Postmark) don't pass tenant info, so it's inferred below by finding
   * the most-recent sent draft to this recipient.
   */
  workspaceId?: number;
  /**
   * The send this is about, when the caller knows it (services/bounceNotice
   * finds it by Message-ID). Left out, the last email to the address is taken.
   * All null: a known send that is not itself bounced (a copied-in address
   * failed), so only the address is blocked.
   */
  send?: { draftId: number | null; logId: number | null; queue: { id: number; campaignId: number } | null };
}

export function detectBounceProvider(req: Request): BounceProvider {
  if (req.headers["x-mailgun-signature-v2"]) return "mailgun";
  if (req.headers["x-twilio-email-event-webhook-signature"]) return "sendgrid";
  if (req.headers["x-postmark-signature"]) return "postmark";
  return "generic";
}

export function parseBouncePayload(provider: BounceProvider, body: unknown): BounceEvent[] {
  if (!body || typeof body !== "object") return [];
  const events: BounceEvent[] = [];

  if (provider === "mailgun") {
    const data = (body as Record<string, unknown>)["event-data"] as Record<string, unknown> | undefined;
    if (!data) return [];
    const eventType = data["event"] as string;
    const recipient = data["recipient"] as string;
    if (!recipient) return [];
    if (eventType === "failed") {
      const severity = (data["severity"] as string) ?? "permanent";
      events.push({
        email: normalizeSuppressionEmail(recipient),
        bounceType: severity === "permanent" ? "hard" : "soft",
        message: (data["delivery-status"] as Record<string, string>)?.["message"] ?? undefined,
        timestamp: data["timestamp"] ? new Date((data["timestamp"] as number) * 1000) : new Date(),
      });
    } else if (eventType === "complained") {
      events.push({ email: normalizeSuppressionEmail(recipient), bounceType: "spam", timestamp: new Date() });
    }
  } else if (provider === "sendgrid") {
    const arr = Array.isArray(body) ? body : [body];
    for (const item of arr) {
      const ev = item as Record<string, unknown>;
      const email = (ev["email"] as string)?.toLowerCase();
      if (!email) continue;
      const eventType = ev["event"] as string;
      if (eventType === "bounce" || eventType === "blocked") {
        const bounceType = (ev["type"] as string) === "bounce" ? "hard" : "soft";
        events.push({
          email,
          bounceType,
          message: (ev["reason"] as string) ?? undefined,
          timestamp: ev["timestamp"] ? new Date((ev["timestamp"] as number) * 1000) : new Date(),
        });
      } else if (eventType === "spamreport") {
        events.push({ email, bounceType: "spam", timestamp: new Date() });
      }
    }
  } else if (provider === "postmark") {
    const ev = body as Record<string, unknown>;
    const email = (ev["Email"] as string)?.toLowerCase();
    if (!email) return [];
    const recordType = ev["RecordType"] as string;
    if (recordType === "Bounce") {
      const typeCode = ev["Type"] as string;
      const bounceType: BounceEvent["bounceType"] =
        typeCode === "HardBounce" ? "hard" :
        typeCode === "SpamComplaint" ? "spam" : "soft";
      events.push({
        email,
        bounceType,
        message: (ev["Description"] as string) ?? undefined,
        timestamp: ev["BouncedAt"] ? new Date(ev["BouncedAt"] as string) : new Date(),
      });
    } else if (recordType === "SpamComplaint") {
      events.push({ email, bounceType: "spam", timestamp: new Date() });
    }
  } else {
    // Generic: expect { email, type: 'hard'|'soft'|'spam', message? }
    const ev = body as Record<string, unknown>;
    const email = (ev["email"] as string)?.toLowerCase();
    const type = ev["type"] as string;
    if (email && ["hard", "soft", "spam"].includes(type)) {
      events.push({
        email,
        bounceType: type as BounceEvent["bounceType"],
        message: ev["message"] as string | undefined,
      });
    }
  }

  return events;
}

export function verifyBounceSignature(provider: BounceProvider, req: Request): boolean {
  try {
    if (provider === "mailgun") {
      const key = process.env.MAILGUN_WEBHOOK_KEY;
      if (!key) return true; // key not configured, skip
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const crypto = require("crypto");
      const sig = (req.body as Record<string, Record<string, string>>)?.["signature"];
      if (!sig) return false;
      const { timestamp, token, signature } = sig;
      if (!timestamp || !token || !signature) return false;
      const expected = crypto.createHmac("sha256", key).update(timestamp + token).digest("hex");
      return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
    }
    if (provider === "postmark") {
      const key = process.env.POSTMARK_WEBHOOK_KEY;
      if (!key) return true;
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const crypto = require("crypto");
      const signature = req.headers["x-postmark-signature"] as string;
      if (!signature) return false;
      const rawBody = JSON.stringify(req.body);
      const expected = crypto.createHmac("sha256", key).update(rawBody).digest("base64");
      return signature === expected;
    }
    // SendGrid ECDSA — complex; use IP allowlist in production
    return true;
  } catch {
    return false;
  }
}

/**
 * Record one bounce or spam complaint: THE recorder, for the provider
 * webhooks and for the notices that arrive in a mailbox (services/bounceNotice).
 *
 *   1. the send it is about is marked: its draft, or for campaign mail (which
 *      has no draft) its row in the email log
 *   2. the address goes on the suppression list, so nothing is sent to it again.
 *      A temporary failure does not, until several emails have failed that
 *      way (services/softBounce)
 *   3. a hard bounce marks the address invalid on People and on contacts. Only
 *      contacts were marked, by one of the doors, so People went on showing a
 *      dead address as valid
 *   4. a campaign is told its address is blocked, which takes the person out of it
 *
 * Safe to run twice for the same bounce.
 */
export async function processBounceEvent(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  event: BounceEvent
): Promise<void> {
  // 1. The send. When the caller does not name it, the last email sent to the
  //    address — in the caller's workspace when it knows one, else in any: the
  //    provider webhooks at /api/track/bounce don't know tenancy, and the
  //    newest send is the closest guess. The email log holds every send,
  //    campaign mail included (audit 2026-09-20); a draft that went out before
  //    the log existed is found by its own address.
  const logColumns = {
    id: emailLog.id, workspaceId: emailLog.workspaceId, draftId: emailLog.draftId, bouncedAt: emailLog.bouncedAt, bounceType: emailLog.bounceType,
    prospectQueueId: emailLog.prospectQueueId, campaignId: emailLog.campaignId,
  };
  let log: { id: number; workspaceId: number; draftId: number | null; bouncedAt: Date | null; bounceType: string | null; prospectQueueId: number | null; campaignId: number | null } | undefined;
  if (event.send?.logId) {
    [log] = await db.select(logColumns).from(emailLog)
      .where(event.workspaceId ? and(eq(emailLog.id, event.send.logId), eq(emailLog.workspaceId, event.workspaceId)) : eq(emailLog.id, event.send.logId))
      .limit(1);
  } else if (!event.send) {
    [log] = await db.select(logColumns).from(emailLog)
      .where(event.workspaceId
        ? and(eq(emailLog.toEmail, event.email), eq(emailLog.status, "sent"), eq(emailLog.workspaceId, event.workspaceId))
        : and(eq(emailLog.toEmail, event.email), eq(emailLog.status, "sent")))
      .orderBy(desc(emailLog.sentAt))
      .limit(1);
  }
  const logWorkspaceId = log?.workspaceId;

  const draftColumns = {
    id: emailDrafts.id, workspaceId: emailDrafts.workspaceId, sequenceId: emailDrafts.sequenceId, bouncedAt: emailDrafts.bouncedAt, bounceType: emailDrafts.bounceType,
    toProspectId: emailDrafts.toProspectId, toContactId: emailDrafts.toContactId,
  };
  const knownDraftId = event.send ? event.send.draftId : log ? log.draftId : undefined;
  let draft: { id: number; workspaceId: number; sequenceId: number | null; bouncedAt: Date | null; bounceType: string | null; toProspectId: number | null; toContactId: number | null } | undefined;
  if (knownDraftId) {
    [draft] = await db.select(draftColumns).from(emailDrafts)
      .where(event.workspaceId ? and(eq(emailDrafts.id, knownDraftId), eq(emailDrafts.workspaceId, event.workspaceId)) : eq(emailDrafts.id, knownDraftId))
      .limit(1);
  } else if (knownDraftId === undefined) {
    [draft] = await db.select(draftColumns).from(emailDrafts)
      .where(event.workspaceId
        ? and(eq(emailDrafts.toEmail, event.email), eq(emailDrafts.workspaceId, event.workspaceId))
        : eq(emailDrafts.toEmail, event.email))
      .orderBy(desc(emailDrafts.sentAt))
      .limit(1);
  }
  const workspaceId = event.workspaceId ?? draft?.workspaceId ?? logWorkspaceId ?? 0;
  const at = event.timestamp ?? new Date();

  // A late "still trying" does not soften a final answer already on file.
  const softens = (sent: { bouncedAt: Date | null; bounceType: string | null }) =>
    event.bounceType === "soft" && !!sent.bouncedAt && sent.bounceType !== "soft";
  if (draft && !softens(draft)) {
    await db
      .update(emailDrafts)
      .set({ bouncedAt: at, bounceType: event.bounceType, bounceMessage: event.message?.slice(0, 512) ?? null })
      .where(eq(emailDrafts.id, draft.id));
  }
  if (log && !softens(log)) {
    await db.update(emailLog).set({ bouncedAt: at, bounceType: event.bounceType }).where(eq(emailLog.id, log.id));
  }

  // A temporary failure is about that day, not the address (2026-12-25).
  const blocks = event.bounceType !== "soft"
    || (workspaceId > 0 && await softBouncesBlock(db, workspaceId, normalizeSuppressionEmail(event.email), at));

  if (workspaceId > 0 && blocks) {
    // 2. The suppression row, if not already there (hard-deleted when removed, so just look).
    const suppressionReason = event.bounceType === "spam" ? "spam_complaint" : "bounce";
    const existing = await db
      .select({ id: emailSuppressions.id })
      .from(emailSuppressions)
      .where(
        and(
          eq(emailSuppressions.workspaceId, workspaceId),
          // Must use the SAME normalisation as the insert below, or the check
          // looks for a form that is never stored: it would miss every time and
          // insert a duplicate row on every repeat bounce for that address.
          eq(emailSuppressions.email, normalizeSuppressionEmail(event.email)),
          eq(emailSuppressions.reason, suppressionReason)
        )
      )
      .limit(1);

    if (existing.length === 0) {
      await db.insert(emailSuppressions).values({
        workspaceId,
        // Raw webhook value — normalise, or a bounce/complaint for
        // " user@host " is written in a form no reader can match.
        email: normalizeSuppressionEmail(event.email),
        reason: suppressionReason,
        draftId: draft?.id ?? null,
        // A complaint is the person saying no (F7); a bounce stays the address's.
        prospectId: suppressionReason === "bounce" ? null : await suppressionPersonId(workspaceId, {
          reason: suppressionReason, prospectId: draft?.toProspectId ?? null, contactId: draft?.toContactId ?? null,
          prospectQueueId: log?.prospectQueueId ?? null, email: event.email,
        }),
        notes: event.message?.slice(0, 512) ?? null,
      });
    }

    // 3. The verdict, everywhere the address is kept in this workspace: a hard
    //    bounce in one workspace says nothing about another's own checks.
    if (event.bounceType === "hard") {
      await db.update(contacts).set({ emailVerificationStatus: "invalid", emailVerifiedAt: at })
        .where(and(eq(contacts.workspaceId, workspaceId), eq(contacts.email, event.email)));
      await db.update(prospects).set({ emailStatus: "invalid", emailVerifiedAt: at })
        .where(and(eq(prospects.workspaceId, workspaceId), eq(prospects.email, event.email)));
    }
  }

  // Bump the parent campaign's totalBounced if this draft was part of a
  // campaign-driven sequence, once per send. Spam complaints count too —
  // they're the worst kind of negative engagement.
  if (draft?.sequenceId && !draft.bouncedAt && workspaceId > 0) {
    const { bumpCampaignCounter } = await import("./campaignCounters");
    await bumpCampaignCounter(workspaceId, draft.sequenceId, "totalBounced");
  }

  // 4. A Revenue Engine campaign's own record. A complaint is not a bounce:
  //    the suppression above already stops the person on every channel.
  const queue = event.send
    ? event.send.queue
    : log?.prospectQueueId && log.campaignId ? { id: log.prospectQueueId, campaignId: log.campaignId } : null;
  //    Told once a send, and again only when a temporary failure turned final.
  const told = !!log?.bouncedAt && (log.bounceType !== "soft" || event.bounceType === "soft");
  if (queue && blocks && !told && event.bounceType !== "spam" && workspaceId > 0) {
    const { processSignal } = await import("./routers/are/execution");
    await processSignal(workspaceId, queue.id, queue.campaignId, "email_bounce", {
      email: event.email, bounceType: event.bounceType, message: event.message ?? null,
    });
  }

  console.log(`[BounceWebhook] Processed ${event.bounceType} bounce for ${event.email}`);
}
