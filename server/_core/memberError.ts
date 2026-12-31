/**
 * What leaves the server when something fails (2026-12-27).
 *
 * A message somebody wrote reaches the member as they wrote it, whichever kind
 * of error carries it. Two kinds nobody wrote do not: database text
 * (dbErrorText.ts rewords it where it starts; this is the check at the door)
 * and the language's own complaints, such as "Cannot read properties of
 * undefined". The log keeps what was replaced.
 */
import { TRPCError } from "@trpc/server";
import { UNEXPECTED_ERR_MSG } from "@shared/const";
import type { InputIssue } from "@shared/inputMessage";
import { driverErrorOf, framesOf, plainDatabaseMessage } from "./dbErrorText";

const FAILED_QUERY = /\bFailed query: /;
const LANGUAGE_ERRORS = new Set(["TypeError", "ReferenceError", "RangeError", "SyntaxError"]);

/**
 * A mistake in our code or a reply we could not read. One with a code is Node
 * answering a question instead: "Invalid URL" is about what somebody typed.
 */
function isLanguageError(e: unknown): boolean {
  return e instanceof Error && LANGUAGE_ERRORS.has(e.name) && typeof (e as { code?: unknown }).code !== "string";
}

/** The error tRPC wrapped, when it added no words of its own. */
function unwrapped(e: unknown): unknown {
  if (!(e instanceof TRPCError) || e.code !== "INTERNAL_SERVER_ERROR") return e;
  return e.cause && e.cause.message === e.message ? e.cause : e;
}

/** The message to send, or `fallback` when the error has none. */
export function memberMessage(e: unknown, fallback: string = UNEXPECTED_ERR_MSG): string {
  const text = e instanceof Error ? e.message : "";
  if (!text.trim()) return fallback;
  const driver = driverErrorOf(e);
  const driverText = typeof driver?.message === "string" ? driver.message.trim() : "";
  if (FAILED_QUERY.test(text) || (driverText && text.includes(driverText))) return plainDatabaseMessage(driver ?? e);
  return isLanguageError(unwrapped(e)) ? UNEXPECTED_ERR_MSG : text;
}

/**
 * The checker's own list, when that is all an error has to say (2026-12-31).
 * `refused` is true for a call whose input failed its check, which the member
 * can put right; false for a check that failed inside our code, which they
 * can't. memberMessage leaves the list alone, because the assistant and the
 * connector read it too and correct their next call by it.
 */
export function checkerIssues(e: unknown): { issues: InputIssue[]; refused: boolean } | null {
  if (!(e instanceof TRPCError) || !e.cause || e.cause.message !== e.message) return null;
  const issues = (e.cause as { issues?: unknown }).issues;
  return Array.isArray(issues) && issues.length ? { issues, refused: e.code === "BAD_REQUEST" } : null;
}

/**
 * The same failure for the list an admin reads (failedCalls.ts), or null when
 * somebody pressed Stop. A reply that could not be read as JSON is quoted in
 * the error itself; that text can be a prospect's email, so it stays out.
 */
export function failureWords(e: unknown): { what: string; frames: string[] } | null {
  const source = unwrapped(e);
  if (!(source instanceof Error)) return { what: String(source).slice(0, 300), frames: [] };
  if (source.name === "AbortError") return null;
  const driver = driverErrorOf(source);
  // The checker's own list is JSON; which fields it was about is what helps.
  const checked = checkerIssues(e)?.issues.map((i) => i.path?.join(".") || "the whole answer");
  const said = source.message.replace(/,?\s*(?:\.\.\.)?"[\s\S]*"(?:\.\.\.)? is not valid JSON/, " in a reply that is not valid JSON").trim();
  const what = driver || FAILED_QUERY.test(source.message)
    ? `The database refused it (${String(driver?.code ?? "no code")})`
    : checked ? `A check in our own code failed on ${Array.from(new Set(checked)).slice(0, 5).join(", ")}`
    : isLanguageError(source) ? `${source.name}: ${said}` : said || source.name;
  return { what, frames: framesOf(source, 8).split(" < ").filter(Boolean) };
}

/** One line for the log: what failed, why and where in our code. */
export function noteFailure(where: string, e: unknown): void {
  const source = unwrapped(e);
  if (!(source instanceof Error)) return void console.error(`${where} failed (${String(source).slice(0, 300)})`);
  // Somebody pressed Stop or left the page.
  if (source.name === "AbortError") return;
  const driver = driverErrorOf(source);
  // The statement and MySQL's reason are on the [Database] line just above.
  const what = driver ? `database, ${String(driver.code ?? "no code")}` : FAILED_QUERY.test(source.message) ? "database" : `${source.name}: ${source.message.slice(0, 300)}`;
  console.error(`${where} failed (${what}) | ${framesOf(source)}`);
}

/** The message to send from a place onError does not see. What it replaced goes to the log. */
export function tellMember(where: string, e: unknown, fallback?: string): string {
  const message = memberMessage(e, fallback);
  if (e instanceof Error && message !== e.message) noteFailure(where, e);
  return message;
}

/** tRPC's onError: a failure on our side used to leave no trace in the log at all. */
export function noteFailedCall({ error, path }: { error: TRPCError; path?: string }): void {
  if (error.code === "INTERNAL_SERVER_ERROR") noteFailure(`[tRPC] ${path ?? "unknown"}`, error);
}
