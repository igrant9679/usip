/**
 * "The server has not answered" is not "you are signed out" or "you have no
 * workspace" (2026-12-27).
 *
 * The two reads every page waits for (who am I, and which workspaces) were
 * read as empty when they failed: the first put the sign-in form up, and the
 * second a spinner that never ended. A failed read with nothing loaded yet now
 * shows Reconnecting and is tried again on its own until it answers.
 *
 * Once something has loaded, a later failure keeps it, so neither applies.
 */
export const RECONNECT_EVERY_MS = 4_000;

type Answer = { data: unknown; errorUpdateCount: number };

/** Nothing loaded, and at least one try has failed. Stays true while the next try runs. */
export function neverAnswered(q: Answer): boolean {
  return q.data === undefined && q.errorUpdateCount > 0;
}

/** A query's refetchInterval: only while it has never answered. */
export function reconnectInterval(query: { state: Answer }): number | false {
  return neverAnswered(query.state) ? RECONNECT_EVERY_MS : false;
}
