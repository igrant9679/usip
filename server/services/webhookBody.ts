/**
 * The body a workflow's "Call webhook" action posts (sweep 2026-12-12).
 *
 * The editor fills the body in with `{}`, and the stored text was stringified
 * again, so a receiver got the two characters "{}" in quotes and never the
 * event the test run said it would post. A blank or empty body means the event;
 * typed JSON is sent as that JSON; any other text goes as a JSON string, as it
 * always has.
 */
export function customWebhookBody(raw: unknown): string | null {
  if (raw == null) return null;
  if (typeof raw !== "string") return isEmpty(raw) ? null : JSON.stringify(raw);
  const text = raw.trim();
  if (!text) return null;
  try {
    const parsed = JSON.parse(text);
    return isEmpty(parsed) ? null : JSON.stringify(parsed);
  } catch {
    return JSON.stringify(text);
  }
}

const isEmpty = (v: unknown) => v === null || (typeof v === "object" && Object.keys(v as object).length === 0);
