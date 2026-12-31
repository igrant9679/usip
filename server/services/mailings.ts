/**
 * Whether a person wrote this email to be answered (2026-12-31).
 *
 * On one live day 44 of 50 unread notifications said "Reply from …" and nearly
 * all were newsletters; four of the five emails "Waiting on you" listed in two
 * workspaces were mass mailings or system notices. An address that takes no
 * answers says so in its name, and a mass mailing carries a link to stop it.
 *
 * Both rules look only at mail that answers nothing: a person's reply quotes
 * our own email, unsubscribe link and all. And "please unsubscribe me" is a
 * person asking, so the word alone is never enough: the link or the footer's
 * own phrases are.
 */
import { replyText } from "./emailText";

const NO_REPLY =
  /(^|[._+-])(no-?reply|do-?not-?reply)([._+-]|@)|^(notifications?|mailer-daemon|postmaster|bounces?|alerts?|calendar-notification|microsoftexchange[0-9a-f]+)([+._-]|@)/i;

/** An address nobody reads: noreply@, partners-noreply@, a mail system's own. */
export const isNoReplyAddress = (email: string | null | undefined) => NO_REPLY.test(String(email ?? "").trim());

const ANSWER_SUBJECT = /^\s*(re|fwd?|aw|wg|sv|tr|rv)(\[\d+\])?\s*:/i;
const STOP_LINK = /unsub|opt-?out|(email|manage|subscription|preference)[-_]?(preferences|subscriptions?|cent(er|re))/i;
const STOP_WORDS = /unsubscribe|opt[ -]?out|(e-?mail|communication|subscription) (preferences|settings)|manage (your )?(preferences|subscriptions?)/i;
const FOOTER_WORDS =
  /(e-?mail|subscription|communication) preference(s| cent(er|re))|(manage|update|change) (your )?(e-?mail |subscription |communication )*(preferences|subscriptions?)|unsubscribe (here|at any time)|click (here )?to unsubscribe|receiving this (e-?mail|message|newsletter)|in (your|a) (web )?browser|this (e-?mail|message|newsletter) was sent to (you because|members|subscribers|everyone)|to (change or )?turn off [^.\n]{0,60}(e-?mails|notifications)|if you (no longer|don['’]?t|do not) (want|wish) to receive/i;

/** Sent to a list, not to you. Never true of an email that answers one. */
export function isMailing(m: { subject?: string | null; inReplyTo?: string | null; bodyText?: string | null; bodyHtml?: string | null }): boolean {
  if (String(m.inReplyTo ?? "").trim() || ANSWER_SUBJECT.test(String(m.subject ?? ""))) return false;
  const html = String(m.bodyHtml ?? "");
  // Each link's own tag and words. The lengths are capped because a stranger wrote it.
  for (const link of html.matchAll(/<a\s[^>]{0,3000}>/gi)) {
    if (STOP_LINK.test(link[0])) return true;
    const after = html.slice(link.index + link[0].length, link.index + link[0].length + 400);
    if (STOP_WORDS.test(after.split(/<\/a/i)[0].replace(/<[^>]{0,400}>/g, " "))) return true;
  }
  return FOOTER_WORDS.test(replyText(m).slice(-1500));
}
