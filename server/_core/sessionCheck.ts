/**
 * "Not signed in" and "could not check" are different answers (2026-12-27).
 *
 * Every place that reads the session cookie caught whatever
 * `sdk.authenticateRequest` threw and called it signed out. The check reads the
 * database, so a moment when the database did not answer told every signed-in
 * person "Please login" and put the sign-in form in front of them, although
 * nothing was wrong with their session.
 *
 * `sdk.authenticateRequest` now throws this error, and only this error, when it
 * could not read what it needed. Nobody is let in either way: the caller
 * answers 503 (try again) instead of 401 (sign in). Any other error is still a
 * refusal, so a new failure nobody thought of stays on the strict side.
 */
import { SESSION_CHECK_ERR_MSG } from "@shared/const";

/** The driver's code for what went wrong, never the statement or its values. */
export function dbFaultLabel(e: unknown): string {
  const at = (x: unknown) => (x as { code?: unknown } | null | undefined)?.code;
  const code = at((e as { cause?: unknown } | null)?.cause) ?? at(e);
  return typeof code === "string" && code ? code : e instanceof Error ? e.name : "unknown";
}

export class SessionCheckError extends Error {
  constructor(cause?: unknown) {
    super(SESSION_CHECK_ERR_MSG, { cause });
    this.name = "SessionCheckError";
  }
}

export function couldNotCheckSession(e: unknown): boolean {
  return e instanceof SessionCheckError;
}

/** One database read the session check depends on. */
export async function readForSession<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (e) {
    console.warn(`[Auth] session not checked, the database did not answer (${dbFaultLabel(e)})`);
    throw new SessionCheckError(e);
  }
}
