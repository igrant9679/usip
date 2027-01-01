import { SESSION_CHECK_ERR_MSG } from "@shared/const";

/**
 * When a failed query is worth trying again (audit 2026-10-20, Phase 4, X1.6).
 *
 * React Query retried every failure three times, a few seconds apart, and a
 * page shows its loading state the whole time. A record that is not there,
 * not this workspace's, or not allowed answers the same on every try, so the
 * page spun for several seconds before it could say so (L4, L5): the ARE
 * campaign page and a bad proposal link looked like they would never load.
 * The server's answer to a 4xx is final; a network failure or a 5xx may not be.
 */
export const MAX_QUERY_RETRIES = 3;
/**
 * The server could not check the session because the database did not answer
 * (2026-12-27). Tried for longer, about half a minute in all: the outage this
 * comes from lasted up to twenty seconds, and three tries give up after seven.
 */
export const MAX_SESSION_CHECK_RETRIES = 5;

export function isSessionCheckError(error: unknown): boolean {
  return (error as { message?: unknown } | null)?.message === SESSION_CHECK_ERR_MSG;
}

export function httpStatusOf(error: unknown): number | null {
  const status = (error as { data?: { httpStatus?: unknown } } | null)?.data?.httpStatus;
  return typeof status === "number" ? status : null;
}

/**
 * A dropped connection or a busy server, as against an answer: the link is
 * wrong, closed or gone. The public pages told a visitor "paused or removed" or
 * "invalid or has expired" for both, and the visitor left (2027-01-01).
 */
export function isPassingFault(error: unknown): boolean {
  if (!error) return false;
  const status = httpStatusOf(error);
  return status === null || status >= 500 || status === 408 || status === 429;
}

export function shouldRetryQuery(failureCount: number, error: unknown): boolean {
  const status = httpStatusOf(error);
  if (status !== null && status >= 400 && status < 500) return false;
  return failureCount < (isSessionCheckError(error) ? MAX_SESSION_CHECK_RETRIES : MAX_QUERY_RETRIES);
}
