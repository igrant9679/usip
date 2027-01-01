/**
 * What a campaign step says to the person it is for.
 *
 * A step is kept with its placeholders and filled in when it goes out. The
 * engine fills it here, and so does every place that shows a step that hasn't
 * gone yet (2026-12-31): the Emails list and the message preview showed
 * "Best of luck with {{company}}'s next chapter", so nobody could tell from
 * them what the person was going to read.
 */
import { prospectQueue, prospects } from "../../../drizzle/schema";
import { cleanScrapedField, isPlaceholderToken, printableName } from "@shared/fieldHygiene";
import { buildMergeLookup, isEmptyLinkToken, normalizeMergeKey, parseMergeToken, resolveMergeName, stripEmptyLinkCarriers } from "@shared/mergeKeys";
import { isDeferredSenderToken } from "../../mergeVars";
import { fillKnownGaps } from "./stepGaps";

/** What a step's text can name about its person. */
export type StepReader = Pick<typeof prospectQueue.$inferSelect, "firstName" | "lastName" | "companyName" | "title">;

/** The row under the name People holds now, when it holds one: a corrected name corrects the greeting too. */
export function underCurrentName<T extends Pick<StepReader, "firstName" | "lastName">>(p: T, person: { firstName: string | null; lastName: string | null } | null | undefined): T {
  const firstName = cleanScrapedField(person?.firstName, 100);
  return firstName ? { ...p, firstName, lastName: cleanScrapedField(person?.lastName, 100) ?? p.lastName } : p;
}

/** The subject an email goes out under. Six said "<UNKNOWN>", which is none (2027-01-01). */
export function stepSubject(subject: string | null | undefined, p: Pick<StepReader, "firstName">): string {
  return isPlaceholderToken(subject) ? `A quick note for ${printableName(p.firstName) || "you"}` : String(subject);
}

/**
 * Resolve {{merge tags}} in an outreach body against the real prospect.
 *
 * Matching is @shared/mergeKeys, the same rule as every other substitution
 * path. The literal `firstName`/`lastName` regexes this used to carry were
 * case-insensitive but not separator-tolerant, so `{{first_name}}` — which the
 * sibling renderers resolve — fell through to the strip pass below and left a
 * hole in the sentence. This body is written by an LLM and mailed to a stranger
 * without a human in the loop, so it is the worst of the four places to
 * disagree about what a token means.
 *
 * The STRIP policy on unresolved tags is kept: it is the one implementation
 * that cannot leak braces to a prospect, and that is deliberate.
 */
export function applyMerge(text: string, p: StepReader, bookingUrl = ""): string {
  /**
   * Placeholder hygiene at the merge seam (owner-approved fix 2026-08-21,
   * after a live send). The queue row's companyName held the literal scraper
   * token "<UNKNOWN>" — truthy, so `?? "your company"` waved it through and a
   * prospect received "Grants administration at <UNKNOWN>" as a subject line.
   * An EMPTY string is the same class from the other side: not null, so no
   * fallback, and the tag vanishes leaving a hole mid-sentence ("…at .").
   * The ONE cleaner (shared/fieldHygiene) decides what counts as data;
   * placeholders and empties now fall back exactly like null. Substitution
   * happens at send time, so this covers every already-queued step too —
   * 20 in-sequence prospects carried an empty or placeholder company when
   * this shipped.
   */
  const firstName = printableName(p.firstName).slice(0, 100);
  const lastName = printableName(p.lastName).slice(0, 100);
  const company = cleanScrapedField(p.companyName, 200);
  const title = cleanScrapedField(p.title, 200);
  const lookup = buildMergeLookup(Object.entries({
    firstName: firstName || "there",
    lastName,
    company: company ?? "your company",
    companyName: company ?? "your company",
    title: title ?? "",
    bookingLink: bookingUrl,
  }));
  /**
   * A dead {{bookingLink}} takes its sentence with it, rather than sending a
   * stranger "Book a time here: ". Runs BEFORE substitution — afterwards the
   * token is gone and its carrier can no longer be found.
   */
  const carried = stripEmptyLinkCarriers(fillKnownGaps(text), (tok) =>
    isEmptyLinkToken(tok, lookup),
  );

  return carried.replace(/\{\{([^}]+)\}\}/g, (match, inner: string) => {
    const { name, fallback } = parseMergeToken(inner);
    const hit = name ? resolveMergeName(lookup, name) : undefined;
    // Sender tokens are DEFERRED, not stripped: which mailbox sends is the
    // pool's decision at send time, and emailDelivery fills them against
    // the chosen account. Stripping them here is what signed every campaign
    // email "Best," / blank line / "CommunityForce" (owner report
    // 2026-09-03). Every other unresolved tag is still stripped.
    if (hit === undefined) return name && isDeferredSenderToken(name) ? match : "";
    return hit || fallback || hit;
  });
}

/** What a query showing steps selects about the person, with `prospects` joined on prospectQueue.personProspectId. */
export const readerColumns = {
  readerFirstName: prospectQueue.firstName, readerLastName: prospectQueue.lastName, readerCompany: prospectQueue.companyName, readerTitle: prospectQueue.title,
  nowFirstName: prospects.firstName, nowLastName: prospects.lastName,
};
export function readerOf(r: { [K in keyof typeof readerColumns]: string | null }): StepReader {
  return underCurrentName({ firstName: r.readerFirstName, lastName: r.readerLastName, companyName: r.readerCompany, title: r.readerTitle }, { firstName: r.nowFirstName, lastName: r.nowLastName });
}

/** Stands where a rep's booking link will: looking one up can make one, which showing an email must not. */
export const BOOKING_LINK_SHOWN = "[booking link]";

/** The text for somebody looking at it before it goes. Who signs it stays open: the mailbox is picked at sending. */
export function stepAsRead(text: string | null | undefined, p: StepReader): string | null {
  return text ? applyMerge(text, p, BOOKING_LINK_SHOWN) : null;
}

/** Its subject, likewise. A message without one, as on LinkedIn, has none to show. */
export function subjectAsRead(subject: string | null | undefined, p: StepReader): string | null {
  return subject ? stepAsRead(stepSubject(subject, p), p) : null;
}

/**
 * The same in a list of emails, which doesn't ask the pool whose turn it is:
 * the words of the mailbox say so (237 emails on the Emails page ended in
 * "{{senderName}}", 2026-12-31). Only those are left by now.
 */
export function stepAsListed(text: string | null | undefined, p: StepReader): string | null {
  return withoutSender(stepAsRead(text, p));
}
export function subjectAsListed(subject: string | null | undefined, p: StepReader): string | null {
  return withoutSender(subjectAsRead(subject, p));
}
function withoutSender(text: string | null): string | null {
  return text?.replace(/\{\{([^}]+)\}\}/g, (_, inner: string) =>
    normalizeMergeKey(parseMergeToken(inner).name ?? "") === normalizeMergeKey("senderEmail") ? "[sender's address]" : "[sender's name]") ?? null;
}
