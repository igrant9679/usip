/**
 * When an unauthorized error should send the browser to the login page — and,
 * critically, when it should NOT.
 *
 * 🔴 THE SIGN-IN PAGE FLICKER. `main.tsx` subscribes to the react-query cache
 * and navigates to `getLoginUrl()` on any error carrying UNAUTHED_ERR_MSG.
 * `getLoginUrl()` returns "/" — the app root, which renders the sign-in form
 * when logged out. So on the sign-in page itself the redirect was a FULL RELOAD
 * OF THE PAGE YOU WERE ALREADY ON. The reloaded page fired the same protected
 * query, which failed the same way, which reloaded again: the screen
 * disappearing and reappearing several times a second, with the form unusable.
 *
 * `useAuth` has always had this guard —
 *     if (window.location.pathname === redirectPath) return;
 * — and the cache subscriber, doing the same job, never got it. Same defect
 * class as the rest of this codebase's duplicate-rule bugs: two
 * implementations, one of them right.
 *
 * Pure, so every case is testable without a browser or a router.
 */
import { ipFromNotAllowedMessage } from "@shared/ipAllowlist";
import { MFA_REQUIRED_ERR_MSG } from "@shared/const";
import { safeReturnPath } from "@shared/returnPath";

/**
 * Where to send someone after they sign in, from the page the sign-in form is
 * on (audit 2026-10-20, G33).
 *
 * A deep link opened while signed out renders the form in place (AuthGate) at
 * that URL, and an expired session is sent to "/" by main.tsx; both used to
 * land on "/" after sign-in, because only an explicit ?returnPath= was read and
 * neither path set one. An explicit returnPath still wins; otherwise the
 * current page is the way back. Always passed through safeReturnPath.
 */
export function returnPathFor(loc: { pathname: string; search: string; hash: string }): string {
  const asked = new URLSearchParams(loc.search).get("returnPath");
  if (asked != null) return safeReturnPath(asked);
  if (!loc.pathname || loc.pathname === "/") return "/";
  return safeReturnPath(loc.pathname + loc.search + loc.hash);
}

/**
 * Which form the sign-in page opens on. `?signup=1` opens "Create account",
 * so the membership site can link straight to registering (owner, 2026-11-26:
 * sign up "from within the app itself"). Anything else is the sign-in form.
 */
export function initialAuthMode(search: string): "signin" | "signup" {
  return new URLSearchParams(search).get("signup") === "1" ? "signup" : "signin";
}

/**
 * The pathname part of a login URL, which may carry a `?returnPath=` query.
 *
 * Deliberately string-only — `new URL()` needs a base and would throw on the
 * relative values `getLoginUrl()` returns.
 */
export function loginPathnameOf(loginUrl: string): string {
  const noHash = loginUrl.split("#")[0];
  const path = noHash.split("?")[0];
  return path || "/";
}

/**
 * True when the browser should be sent to `loginUrl`.
 *
 * Compares PATHNAMES, not full URLs: at `/?returnPath=%2Fpeople` the visitor is
 * already looking at the sign-in form, so navigating to `/` would reload it for
 * no reason and re-run whatever query just failed.
 */
export function shouldRedirectToLogin(currentPathname: string, loginUrl: string): boolean {
  return currentPathname !== loginPathnameOf(loginUrl);
}

/**
 * The workspace requires an authenticator app and this member has not
 * enrolled (2026-09-20, `enforce2fa` enforcement).
 *
 * Keyed off the exact message, not the tRPC code: main.tsx batches every call
 * through one httpBatchLink, so a gated procedure and an exempt one share a
 * single HTTP response and only the individual error distinguishes them.
 * FORBIDDEN alone would also catch every ordinary role refusal.
 *
 * Signing out is NOT the answer here — the member's credentials are fine and
 * signing back in changes nothing — so this deliberately does not feed
 * shouldRedirectToLogin. It raises a full-screen enrolment interstitial.
 */
export function isMfaRequiredError(message: string): boolean {
  return message === MFA_REQUIRED_ERR_MSG;
}

/**
 * Window event main.tsx raises on that error and MfaRequiredGate listens for.
 * Lives here, beside the predicate, rather than on the component: main.tsx is
 * the entry module and should not have to import a React tree to learn a
 * string.
 */
export const MFA_REQUIRED_EVENT = "usip:mfa-required";

/**
 * The workspace's IP allowlist refused this call (2026-12-09). Matched by
 * prefix because the refusal ends with the caller's address. Like the 2FA
 * refusal it does not send anyone to the login page: signing in again from
 * the same network changes nothing.
 */
export function isIpNotAllowedError(message: string): boolean {
  return ipFromNotAllowedMessage(message) !== null;
}

/** Window event main.tsx raises on that error; IpNotAllowedGate listens. Its detail is the message. */
export const IP_NOT_ALLOWED_EVENT = "usip:ip-not-allowed";
