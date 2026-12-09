/**
 * Settings → Security, for the controls that now actually bite.
 *
 * Until 2026-09-20 `sessionTimeoutMin`, `enforce2fa` and `ipAllowlist` were
 * stored and read by nothing at all — the tab carried an honest "Not enforced
 * yet" banner saying so. Two of the three are enforced from here:
 *
 *   · `enforce2fa` — one gate in `workspaceProcedure`, which is the single
 *     choke point every authenticated request already crosses.
 *   · `sessionTimeoutMin` — NOT enforced per request. jose already refuses an
 *     expired token inside `jwtVerify`, so the lifetime is simply set on the
 *     token and the cookie at the two mint sites in `passwordAuth.ts`. That
 *     keeps the whole feature out of `sdk.ts` and `context.ts`.
 *
 * `ipAllowlist` — ENFORCED since 2026-12-09 (rough-edges review), in the
 * same gate as `enforce2fa`. It waited on the proxy hop count: until
 * 2026-10-24 nothing set `trust proxy`, so `x-forwarded-for` was whatever the
 * caller wrote. `_core/clientIp.ts` trusts one hop, and the live responses
 * carry Railway's edge headers (`Server: railway-hikari`, `x-railway-edge`)
 * and no CDN's, so `req.ip` is the address that edge saw. The ways a wrong
 * count could still fail are each guarded:
 *   · too few hops reads the edge's own, internal address for everyone —
 *     `settings.save` refuses a list while the saver's address is internal;
 *   · a list that leaves out the admin saving it is refused, and a
 *     super_admin is never blocked, so somebody can always fix the list;
 *   · a database fault suspends it, like the 2FA rule (below).
 * Calls made inside the server (background jobs) carry no address and are
 * not judged by it; the Claude connector passes its caller's address in.
 *
 * Deliberately FAIL-OPEN, mirroring `_core/workspaceArchive`: a database fault
 * must not lock a workspace out of its own product. That is also why a policy
 * read that throws leaves the cache empty rather than caching a null.
 */
import { enforcedAllowlist } from "@shared/ipAllowlist";
import { eq } from "drizzle-orm";
import { workspaceSettings } from "../../drizzle/schema";
import { getDb } from "../db";

/**
 * `enforce2fa` and `ipAllowlist`, the two the gate reads on every request.
 * `sessionTimeoutMin` is deliberately not in here because
 * nothing reads it per request: it is resolved once at sign-in, from the
 * member's own workspaces, by `sessionLifetimeForUser` in passwordAuth. A
 * field on this object that no caller consults would be exactly the inert
 * setting this change exists to remove.
 */
export type WsSecurityPolicy = { enforce2fa: boolean; ipAllowlist: string[] };

const cache = new Map<number, { at: number; policy: WsSecurityPolicy }>();
const TTL_MS = 60_000;

/**
 * This workspace's security policy, cached ~60s. `null` means "no answer" —
 * either the settings row was never seeded or the read failed — and every
 * caller must treat that as "no restriction".
 */
export async function securityPolicyFor(workspaceId: number): Promise<WsSecurityPolicy | null> {
  const hit = cache.get(workspaceId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.policy;
  try {
    // getDb(), the chain construction AND the await all sit inside the try:
    // the fake databases in the middleware suites throw SYNCHRONOUSLY from
    // `.then`, so a try that only wraps the await would not catch them and
    // six existing suites would go red instead of failing open.
    const db = await getDb();
    if (!db) return null;
    const rows = await db
      .select({ enforce2fa: workspaceSettings.enforce2fa, ipAllowlist: workspaceSettings.ipAllowlist })
      .from(workspaceSettings)
      .where(eq(workspaceSettings.workspaceId, workspaceId))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    const policy: WsSecurityPolicy = {
      enforce2fa: !!row.enforce2fa,
      // Only a list saved since enforcement began, and only its readable
      // entries (@shared/ipAllowlist enforcedAllowlist): a list left from when
      // nothing checked it, or one nothing in can be read, enforces nothing.
      ipAllowlist: enforcedAllowlist(row.ipAllowlist),
    };
    cache.set(workspaceId, { at: Date.now(), policy });
    return policy;
  } catch (e) {
    // Named, because a sustained db fault silently SUSPENDS both controls and
    // the only evidence would otherwise be that nobody is being challenged.
    console.error("[securityPolicy] policy read failed:", (e as Error).message);
    return null;
  }
}

/** settings.save just wrote — without this the Security tab tells a 60s lie. */
export function invalidateSecurityPolicyCache(workspaceId?: number): void {
  if (workspaceId === undefined) cache.clear();
  else cache.delete(workspaceId);
}

/** The shortest session we will ever mint. A corrupt or absurd stored value
 *  must not be able to lock a tenant into a re-login loop. */
export const MIN_SESSION_LIFETIME_MS = 15 * 60_000;

/**
 * Absolute token lifetime for a stored `sessionTimeoutMin`. PURE.
 *
 * Clamped at both ends: below `MIN_SESSION_LIFETIME_MS` a bad row would sign
 * people out faster than they can work, and above `fallbackMs` it would hand
 * out a token longer-lived than the cookie the caller is about to set.
 */
export function sessionLifetimeMs(
  timeoutMin: number | null | undefined,
  fallbackMs: number,
): number {
  const n = Number(timeoutMin);
  if (!Number.isFinite(n) || n <= 0) return fallbackMs;
  const ms = n * 60_000;
  if (ms < MIN_SESSION_LIFETIME_MS) return MIN_SESSION_LIFETIME_MS;
  if (ms > fallbackMs) return fallbackMs;
  return ms;
}

/**
 * The four procedures a member blocked by `enforce2fa` must still reach, or
 * the gate is a guaranteed lockout: they are themselves `workspaceProcedure`,
 * so without this exemption the enrolment screen cannot load the state it
 * needs to enrol. Deliberately minimal — everything else a blocked user would
 * have seen is replaced by a full-screen interstitial, so there is no second
 * list of "keep the app half-alive" paths to maintain.
 */
export const MFA_EXEMPT_PATHS: string[] = [
  "profile.getMfaStatus",
  "profile.startTotpEnrollment",
  "profile.confirmTotpEnrollment",
  "profile.disableTotp",
];

/** PURE. `indexOf` rather than a Set: the build targets ES5 and iterating a
 *  Set literal is a compile error here (TS2802). */
export function mfaGateExemptPath(path: string): boolean {
  return MFA_EXEMPT_PATHS.indexOf(path) !== -1;
}
