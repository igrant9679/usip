/**
 * buildCheck — does this tab run the build the server now serves? (2026-12-08,
 * owner: "build the update bar").
 *
 * A tab keeps the code it loaded. After a deploy it reloads by itself only when
 * it asks for a code chunk that no longer exists (lib/lazyChunk), so a page it
 * had already opened stays on the old version for as long as the tab is open,
 * and a button whose server procedure was removed fails there.
 *
 * The question is answered by the app's entry script: Vite names it after its
 * content (/assets/index-<hash>.js), so the one this page loaded and the one
 * index.html names now differ exactly when the client code changed. A deploy
 * that changes only the server leaves them equal, and nobody is asked to
 * reload for it. In development the entry is /src/main.tsx, so there is
 * nothing to compare and the check stays off.
 *
 * Dependency-free so the rule is testable without a DOM.
 */

const ENTRY = /\/assets\/index-[A-Za-z0-9_-]+\.js/;

/** The entry script named in an HTML document, or null (development, or not our page). */
export function entryScriptIn(html: string): string | null {
  return html.match(ENTRY)?.[0] ?? null;
}

/** The entry script this page loaded, from its script tags' src attributes. */
export function runningEntry(srcs: readonly (string | null)[]): string | null {
  for (const s of srcs) {
    const m = s?.match(ENTRY)?.[0];
    if (m) return m;
  }
  return null;
}

/** Checks, at most once a minute, whether a newer build is served; stops once it finds one. */
export const CHECK_EVERY_MS = 5 * 60_000;
export const MIN_GAP_MS = 60_000;

export interface BuildWatcher {
  /** Ask the server, unless asked within the last minute or already answered. */
  check(): Promise<void>;
}

export function createBuildWatcher(opts: {
  running: string | null;
  fetchHtml: () => Promise<string>;
  onNewer: (served: string) => void;
  now?: () => number;
}): BuildWatcher {
  const now = opts.now ?? Date.now;
  let last = -Infinity;
  let found = false;
  let inFlight = false;
  return {
    async check() {
      if (!opts.running || found || inFlight) return;
      const t = now();
      if (t - last < MIN_GAP_MS) return;
      last = t;
      inFlight = true;
      try {
        const served = entryScriptIn(await opts.fetchHtml());
        // A page that names no entry (an error page, a sign-in redirect from a
        // proxy) says nothing about the build: wait for the next check.
        if (served && served !== opts.running) {
          found = true;
          opts.onNewer(served);
        }
      } catch {
        // Offline or the server restarting mid-deploy: try again later.
      } finally {
        inFlight = false;
      }
    },
  };
}

/** "Later" hides the bar for this build only; a newer one asks again. */
export const DISMISSED_KEY = "velocity_update_dismissed";
export function isDismissed(served: string, stored: string | null): boolean {
  return stored === served;
}
