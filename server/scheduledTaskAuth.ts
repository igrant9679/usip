/**
 * One gate for the `/api/scheduled/*` cron entry points.
 *
 * These are not user surfaces. Each one iterates EVERY workspace, and between
 * them they create tasks, write activities, send mail to a client's real inbox,
 * flip proposals to `not_accepted`, and run an LLM call per workspace. None of
 * that should be reachable by anyone who can spell the URL.
 *
 * `icp-regen` learned this already — its own comment records that it "was
 * completely unauthenticated — anyone could run up the bill" — and grew a
 * SCHEDULED_TASK_SECRET check. Its two siblings, registered by the same
 * function in the same file, never got one. The same job three times with one
 * of them right is the shape this repo keeps producing, so this is a helper
 * rather than a third copy.
 *
 * CLOSED whether or not SCHEDULED_TASK_SECRET is set (2026-12-16). It used to
 * FAIL OPEN when the variable was unset, because an external scheduler (Manus)
 * was the only trigger for two of the three endpoints and demanding a secret
 * nobody had configured would have stopped the client follow-up mail. That
 * scheduler is gone: the app now calls all three on its own clock
 * (`_core/index.ts`, through `callOwnScheduledRoute` below). Production never
 * set the variable, so for months the gate let everyone through.
 *
 * With no variable set, the secret is a random value made once per process.
 * The app's own calls carry it, and nothing outside the process can know it.
 * A value set on the host replaces it, for an external scheduler that still
 * wants to call in. A random value rather than "trust 127.0.0.1": behind
 * Railway's proxy the caller's address is whatever the proxy says it is.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { Request, Response } from "express";

/** Header a scheduled call presents. */
export const SCHEDULED_SECRET_HEADER = "x-scheduled-secret";

/** Made once per process; never logged, never sent anywhere but 127.0.0.1. */
const PROCESS_SECRET = randomBytes(32).toString("hex");

/** The value a scheduled call must present: the host's setting, else this process's own. */
export function scheduledSecret(env: NodeJS.ProcessEnv = process.env): string {
  return env.SCHEDULED_TASK_SECRET || PROCESS_SECRET;
}

/**
 * Constant-time compare. A length mismatch short-circuits — timingSafeEqual
 * throws on unequal lengths, and the length of a shared secret is not the part
 * worth hiding.
 */
function secretMatches(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Returns true when the caller may proceed.
 *
 * On refusal it has ALREADY written the 401, so every caller must `return`
 * immediately — and must call this BEFORE it touches the database. A check
 * that runs after the work is not a check.
 */
export function requireScheduledSecret(req: Request, res: Response, routeName: string): boolean {
  const raw = req.headers[SCHEDULED_SECRET_HEADER];
  const provided = String((Array.isArray(raw) ? raw[0] : raw) ?? "");
  if (!secretMatches(provided, scheduledSecret())) {
    console.warn(`[ScheduledTask] rejected a call to ${routeName} with a missing/incorrect secret`);
    res.status(401).json({ ok: false, error: "Unauthorized" });
    return false;
  }
  return true;
}

/**
 * The app calling one of its own scheduled endpoints, with the secret this
 * process will accept. The only caller is the scheduler in `_core/index.ts`;
 * it goes through the endpoint rather than the function behind it so the gate
 * and the rate limit stay the single way in.
 */
export function callOwnScheduledRoute(port: number, route: string): Promise<globalThis.Response> {
  return fetch(`http://127.0.0.1:${port}/api/scheduled/${route}`, {
    method: "POST",
    headers: { "content-type": "application/json", [SCHEDULED_SECRET_HEADER]: scheduledSecret() },
    body: "{}",
  });
}
