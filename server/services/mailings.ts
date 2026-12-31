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
  /(^|[._+-])(no[._-]?reply|do[._-]?not[._-]?reply)([._+-]|@)|^(notifications?|mailer-daemon|postmaster|bounces?|alerts?|calendar-notification|microsoftexchange[0-9a-f]+)([+._-]|@)/i;

/** An address nobody reads: noreply@, partners-noreply@, a mail system's own. */
export const isNoReplyAddress = (email: string | null | undefined) => NO_REPLY.test(String(email ?? "").trim());

/** "Re:" and "Fwd:" in the languages mail programs write them in. */
const ANSWER = String.raw`(?:re|fwd?|aw|wg|sv|tr|rv|antw|vs)(?:\[\d+\])?\s*:`;
/** What a company's mail system puts in front of mail from outside: "[EXTERNAL] Re: …". */
const OUTSIDE_TAG = String.raw`\[(?:external|ext|outside|caution)\b[^\]]{0,40}\]|(?:external|ext)\s*:`;
const LEAD = new RegExp(String.raw`^(?:\s*(?:${ANSWER}|${OUTSIDE_TAG}))+`, "i");
const ANSWER_SUBJECT = new RegExp(String.raw`^\s*(?:\[[^\]]{1,40}\]\s*|(?:external|ext)\s*:\s*)*${ANSWER}`, "i");

/** A subject without the "Re:", "Fwd:" and "[EXTERNAL]" in front, which come and go within one conversation. */
export const bareSubject = (subject: string | null | undefined) => String(subject ?? "").replace(LEAD, "").replace(/\s+/g, " ").trim();

/**
 * An invitation, or a person's answer to one. The calendar program writes the
 * email, "You are receiving this email because you are the event organizer"
 * and all, but a person pressed the button.
 */
const CALENDAR_ANSWER = /^\s*(accepted|declined|tentative(ly accepted)?|new time proposed)\s*:/i;
const CALENDAR_INVITE = /^\s*((updated )?invitation( from [^:]{1,80})?|cancell?ed( event)?)\s*:/i;

/** "Accepted: Intro call": a yes to an invitation of ours, with nothing left to answer. */
export const isAcceptance = (subject: string | null | undefined) => /^\s*(accepted|tentative(ly accepted)?)\s*:/i.test(String(subject ?? ""));

const STOP_LINK = /unsub|opt-?out|preference[-_]?cent(er|re)|(e?mail|manage|subscription)[-_]?preferences|e?mail[-_]?subscriptions?|subscription[-_]?cent(er|re)/i;
const STOP_WORDS = /unsubscribe|opt[ -]?out|(e-?mail|communication|subscription) (preferences|settings)|manage (your )?(preferences|subscriptions?)/i;
/**
 * A footer's own sentences. Each is one that a person writing to you doesn't
 * write: "we need to change our subscription", "how do I turn off the emails?"
 * and "it won't open in my browser" are customers asking for something.
 */
const FOOTER_WORDS = [
  /\bpreference cent(er|re)\b/i,
  /\b(manage|update|change|edit) your (e-?mail |subscription |communication |newsletter |notification )*preferences\b/i,
  /(^|[\n|•·])\s*(manage )?(e-?mail|subscription|communication) preferences\s*($|[\n|•·])/i,
  /\bunsubscribe (here|at any time)\b|\bclick (here )?to unsubscribe\b/i,
  /\byou( are|['’]re|['’]ve| have|) (receiving|received|getting) this (e-?mail|message|newsletter) (because|as|since)\b/i,
  /\bthis (e-?mail|message|newsletter) was sent to (you because|members|subscribers|everyone)\b/i,
  /\bview (this |the |our )?(e-?mail |message |newsletter )?(online )?in (your |a )?(web )?browser\b/i,
  /(^|[.!\n])\s*to (change or )?turn off [^.\n]{0,60}(e-?mails|notifications)\b/i,
  /\bif you (no longer|don['’]?t|do not) (want|wish) to (receive|get) (these|such|(this|our|future|further|more|marketing|any (more|further|future)) [^.\n]{0,30}(e-?mails?|messages?|newsletters?|updates|mailings?|communications))\b/i,
];

/** Sent to a list, not to you. Never true of an email that answers one, nor of a calendar's. */
export function isMailing(m: { subject?: string | null; inReplyTo?: string | null; bodyText?: string | null; bodyHtml?: string | null }): boolean {
  const subject = String(m.subject ?? "");
  if (String(m.inReplyTo ?? "").trim() || ANSWER_SUBJECT.test(subject) || CALENDAR_ANSWER.test(subject)) return false;
  const words = replyText(m);
  if (CALENDAR_INVITE.test(subject) && /google calendar|microsoft teams|event organi[sz]er/i.test(words)) return false;
  const html = String(m.bodyHtml ?? "");
  // Each link's own tag and words. The lengths are capped because a stranger wrote it.
  for (const link of html.matchAll(/<a\s[^>]{0,3000}>/gi)) {
    if (STOP_LINK.test(link[0])) return true;
    const after = html.slice(link.index + link[0].length, link.index + link[0].length + 400);
    if (STOP_WORDS.test(after.split(/<\/a/i)[0].replace(/<[^>]{0,400}>/g, " "))) return true;
  }
  const end = words.slice(-1500);
  return FOOTER_WORDS.some((re) => re.test(end));
}
