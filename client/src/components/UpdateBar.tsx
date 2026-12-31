/**
 * UpdateBar — "Velocity was updated" (2026-12-08, owner: "build the update bar").
 *
 * When the server serves a newer build than this tab runs (lib/buildCheck),
 * a small bar offers Reload. It never reloads by itself: someone may be halfway
 * through an email or a form. Later hides it for that build; a newer one asks
 * again. Checked when the tab comes back into view and every five minutes
 * while it is visible, never more than once a minute.
 */
import { useEffect, useState } from "react";
import { RefreshCw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { reloadKeepingDrafts } from "@/lib/keptDrafts";
import {
  CHECK_EVERY_MS, DISMISSED_KEY, createBuildWatcher, isDismissed, runningEntry,
} from "@/lib/buildCheck";

function storedDismissal(): string | null {
  try { return sessionStorage.getItem(DISMISSED_KEY); } catch { return null; }
}

export function UpdateBar() {
  const [served, setServed] = useState<string | null>(null);

  useEffect(() => {
    const running = runningEntry(Array.from(document.scripts, (s) => s.getAttribute("src")));
    if (!running) return; // development: no built entry to compare
    const watcher = createBuildWatcher({
      running,
      fetchHtml: () => fetch(`/?build-check=${Date.now()}`, { cache: "no-store", credentials: "same-origin", headers: { Accept: "text/html" } }).then((r) => (r.ok ? r.text() : "")),
      onNewer: (s) => { if (!isDismissed(s, storedDismissal())) setServed(s); },
    });
    const onVisible = () => { if (document.visibilityState === "visible") void watcher.check(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    const timer = window.setInterval(onVisible, CHECK_EVERY_MS);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
      window.clearInterval(timer);
    };
  }, []);

  if (!served) return null;
  return (
    <div role="status" aria-live="polite" className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[1000] flex items-center gap-3 rounded-lg border bg-card px-4 py-2.5 text-sm shadow-lg">
      <RefreshCw className="size-4 shrink-0 text-primary" aria-hidden="true" />
      <span>Velocity was updated. Reload to get the latest.</span>
      <Button size="sm" onClick={reloadKeepingDrafts}>Reload</Button>
      <button
        type="button"
        aria-label="Later"
        title="Later: hide this until the next update"
        className="rounded-md p-1 text-muted-foreground hover:bg-muted"
        onClick={() => {
          try { sessionStorage.setItem(DISMISSED_KEY, served); } catch { /* hide for this page only */ }
          setServed(null);
        }}
      >
        <X className="size-4" />
      </button>
    </div>
  );
}
