/**
 * Where answers to a SendGrid mailbox's email go, as the form stands now. The
 * form said both "leave blank to collect replies inside Velocity" and, in an
 * amber box, "Replies won't appear in Velocity" (seen 2026-12-31).
 */
export type InboundReplies = { configured: boolean; replyAddress: string | null } | undefined;

export function sendgridAnswers(replyTo: string, inbound: InboundReplies, readsInbox = false): { here: boolean; text: string } | null {
  if (!inbound) return null;
  const to = replyTo.trim();
  const mine = !!inbound.replyAddress && to.toLowerCase() === inbound.replyAddress.toLowerCase();
  if (mine || (!to && inbound.configured)) return { here: true, text: "Answers come to your Inbox in Velocity." };
  if (to) {
    return { here: false, text: `Answers go to ${to}. They show in Velocity only if that is a mailbox Velocity reads. To get them in your Inbox, leave Reply-to blank${inbound.configured ? "" : " and set a reply domain in the Inbound replies card on this page"}.` };
  }
  // The form's IMAP part works for this provider too: the poller reads any mailbox that has one.
  if (readsInbox) return { here: true, text: "Answers go to the From address. Velocity reads the inbox entered below, so they come to your Inbox if it is that address's." };
  return { here: false, text: "SendGrid has no inbox, so answers go to the From address, wherever that is read. Give a Reply-to, or set a reply domain in the Inbound replies card on this page to get them in your Inbox." };
}

export function SendgridAnswers({ replyTo, inbound, readsInbox }: { replyTo: string; inbound: InboundReplies; readsInbox: boolean }) {
  const a = sendgridAnswers(replyTo, inbound, readsInbox);
  if (!a) return null;
  return a.here
    ? <p className="text-xs text-muted-foreground">{a.text}</p>
    : <p className="rounded-md border border-amber-300/60 bg-amber-50 p-2.5 text-xs text-amber-900 dark:bg-amber-950/20 dark:text-amber-200">{a.text}</p>;
}
