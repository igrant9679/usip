/**
 * openImage.ts — our own open image, for a mailbox that reports no opens.
 *
 * 🔴 WHY (2026-12-25). A connected Google or Microsoft mailbox tells Velocity
 * when an email was opened. One set up with its own mail server (SMTP) or with
 * SendGrid tells it nothing, and the Sequences and one-off senders asked for
 * open tracking without anything to do it with. So every email from those
 * mailboxes counted as never opened, and a sequence's "If opened" step always
 * took the No path. Campaigns have carried this image all along.
 *
 * Opens only, and only while the workspace has open tracking on. Links are
 * left as written: sending every link through our address is a known spam
 * signal (the same choice as campaigns).
 */
import { randomUUID } from "crypto";
import { appBaseUrl } from "../../appUrl";
import { injectTracking } from "../../mergeVars";
import type { TrackingChoice } from "./trackingChoice";

/** Whether the mailbox's own service reports opens (as emailAdapter's buildEmailAdapter picks it). */
export function mailboxReportsOpens(account: { provider?: string | null; unipileAccountId?: string | null }): boolean {
  return account.provider !== "sendgrid" && !!account.unipileAccountId;
}

/**
 * The email with our open image in it, and the token to keep on its draft
 * (`email_drafts.trackingToken`, which /api/track/open looks up). `token` is
 * null when nothing was added; the draft then keeps the provider's id.
 */
export function withOpenImage(
  account: { provider?: string | null; unipileAccountId?: string | null },
  track: TrackingChoice,
  html: string,
): { html: string; token: string | null } {
  if (!track || !track.opens || !html.trim() || mailboxReportsOpens(account)) return { html, token: null };
  const token = randomUUID().replace(/-/g, "");
  return { html: injectTracking(html, token, appBaseUrl(), { open: true, click: false }), token };
}
