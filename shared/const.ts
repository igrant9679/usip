export const COOKIE_NAME = "app_session_id";
export const ONE_YEAR_MS = 1000 * 60 * 60 * 24 * 365;
export const AXIOS_TIMEOUT_MS = 30_000;
export const UNAUTHED_ERR_MSG = 'Please login (10001)';
export const NOT_ADMIN_ERR_MSG = 'You do not have required permission (10002)';
/**
 * Workspace-wide `enforce2fa` refused this request. 10003 and not 10002: the
 * client keys the full-screen enrolment interstitial off this exact string,
 * and reusing the NOT_ADMIN code would have shown it to anyone lacking a role.
 */
export const MFA_REQUIRED_ERR_MSG = 'Two-factor authentication is required (10003)';
/**
 * The workspace a tab asked for (`x-workspace-id`) is not one this person may
 * use any more, so the request is refused rather than answered from another
 * workspace (audit 2026-10-20, G11). The client reloads its workspace list on
 * this exact string and moves the tab somewhere the person still belongs.
 */
export const WORKSPACE_UNAVAILABLE_ERR_MSG = "This tab's workspace is no longer available to you (10004)";
/**
 * The database did not answer, so the server could not tell whether this
 * session is good (2026-12-27). Not 10001: that one signs the person out. The
 * request is refused before it does anything, and the client tries again.
 */
export const SESSION_CHECK_ERR_MSG = "Velocity couldn't check your sign-in just now, so nothing was done. Try again in a moment. (10005)";
/** A failure nobody wrote a message for: said plainly, with the detail in the server log (2026-12-27). */
export const UNEXPECTED_ERR_MSG = "Something went wrong on our side. Try again in a moment.";
