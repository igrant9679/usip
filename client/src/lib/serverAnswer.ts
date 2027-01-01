/**
 * What a person reads when the server doesn't answer as it should (2027-01-01).
 *
 * Every screen shows a failed action's message as it comes, and with the
 * connection down, or a release going live, that was the browser's own words:
 * "Failed to fetch", "Unexpected token '<', "<!DOCTYPE "... is not valid JSON",
 * "Unable to transform response from server". The limits on the public pages
 * have words of their own, and they read as the last of those too.
 */
export const NO_ANSWER = "No answer from the server. Check your connection and try again.";
export const SERVER_BUSY = "The server is busy or restarting. Try again in a moment.";
export const TOO_MUCH_AT_ONCE = "That was a lot at once. Wait a minute and try again.";
export const TOO_BIG = "That is too big to send in one go.";

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object";

/** One of our procedures answered, with a result or a refusal: its own words stand. */
function isOurs(body: unknown): boolean {
  const parts = Array.isArray(body) ? body : [body];
  return parts.length > 0 && parts.every((p) => isObject(p) && ("result" in p || (isObject(p.error) && "json" in p.error)));
}

/** The answer, or an error in words a person can act on. A request the page gave up on stays as it is. `wants` is the kind of answer asked for. */
export async function answerOf(ask: () => Promise<Response>, wants: "json" | "event-stream" = "json"): Promise<Response> {
  let res: Response;
  try {
    res = await ask();
  } catch (e) {
    if ((e as { name?: unknown } | null)?.name === "AbortError") throw e;
    throw new Error(NO_ANSWER);
  }
  if (res.ok && (res.headers.get("content-type") ?? "").includes(wants)) return res;
  let body: unknown;
  try { body = JSON.parse(await res.clone().text()); } catch { /* a page, not an answer */ }
  if (isOurs(body)) return res;
  // { error: { message } } from a limit, { error: "…" } from a route of its own.
  const said = isObject(body) ? (isObject(body.error) ? body.error.message : body.error) : null;
  if (typeof said === "string" && said.trim()) throw new Error(said);
  throw new Error(res.status === 429 ? TOO_MUCH_AT_ONCE : res.status === 413 ? TOO_BIG : SERVER_BUSY);
}
