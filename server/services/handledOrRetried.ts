/** Five seconds, a minute, five minutes: a deadlock, a slow table change, a database restart. */
export const RETRY_AFTER_MS = [5_000, 60_000, 300_000];

/**
 * Do it, and again later if it fails. The mail service was answered "ok"
 * before anything was saved, so it never sends the email a second time: one
 * lost connection used to mean a customer's reply Velocity never saw, and a
 * sequence that went on writing to them (2026-12-31). Handling an email twice
 * is safe: it is saved under its own key once (inboundReplyPoller.ts). For the
 * same reason a second try stops at an email that is already saved, so what
 * has to follow from it (their sequences stopping, somebody being told) is
 * given to this function on its own there.
 */
export async function handledOrRetried(what: string, handle: () => Promise<void>, tries = 0): Promise<void> {
  try {
    await handle();
    if (tries) console.log(`${what}: went through on try ${tries + 1}`);
  } catch (err) {
    const wait = RETRY_AFTER_MS[tries];
    // The message only, and its start: a failed save's error can hold the whole email.
    const why = String((err as Error)?.message ?? err).split("\nparams:")[0].slice(0, 300);
    console.error(`${what} failed${wait ? `; trying again in ${wait / 1000} s` : ` ${tries + 1} times; given up`}: ${why}`);
    // A restart ends the wait: this must never keep the server from stopping.
    if (wait) setTimeout(() => { void handledOrRetried(what, handle, tries + 1); }, wait).unref?.();
  }
}
