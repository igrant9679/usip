/**
 * Why a campaign can't be started yet, in the words the server refuses with and
 * the page that mends it. A first launch from the New campaign box was refused
 * in a message that went away by itself and named no place to go: the box keeps
 * the words now, with a button to that page (2027-01-01).
 */
export const CANT_START = "This campaign can't start yet: ";

export const NO_SENDER = "No sending account and no Email-Delivery settings, so every email step would fail. Add a mailbox first.";
export const NO_LINKEDIN = "The campaign owner has no LinkedIn account connected, and LinkedIn is this campaign's only channel, so nothing could be sent.";

/** Discovery has sources and nobody to look for: no Targeting, and the workspace has not said who it sells to. */
export const NO_AUDIENCE = "It has nobody to look for: no job titles, industries, places, company size or keywords under its Targeting, and the workspace hasn't said who it sells to either. Add some, or add people to it.";

export const SENDER_HREF = "/v2/settings/mailboxes";
export const LINKEDIN_HREF = "/v2/settings/connected-accounts";

/** Another page, or an earlier step of the New campaign box. */
export type StartFix = { label: string; href: string } | { label: string; step: number };

export type StartRefusal = {
  /** What is missing, without the opening words. */
  why: string;
  /** Where to put it right, what the box itself can mend first. */
  fixes: StartFix[];
};

/** The Targeting step of the New campaign box. */
export const TARGETING_STEP = 2;

/** A refused start, read from the server's message; null when the message is about something else. */
export function startRefusal(message: string): StartRefusal | null {
  if (!message.startsWith(CANT_START)) return null;
  const why = message.slice(CANT_START.length);
  const fixes: StartFix[] = [];
  if (why.includes(NO_AUDIENCE)) fixes.push({ label: "Add targeting", step: TARGETING_STEP });
  if (why.includes(NO_SENDER)) fixes.push({ label: "add a mailbox", href: SENDER_HREF });
  if (why.includes(NO_LINKEDIN)) fixes.push({ label: "connect LinkedIn", href: LINKEDIN_HREF });
  return { why, fixes };
}
