/**
 * The setup checklist on Home (layout step 6, 2026-12-07): four steps for a
 * new account — connect a mailbox, add a data source, say who you sell to,
 * launch a campaign — above the attention panel until every one is done.
 *
 * Admins only: each step is done in an admin's settings or decided by one.
 * Each step opens the page where it is done; the page's own guided tours are
 * under the ? in the top bar. Hide puts it away for this workspace in this
 * browser.
 *
 * On both of Home's views since 2026-12-31: a new account opens on Pipeline,
 * which had only zeros to show it. And while the workspace is still on the
 * UTC default, one line offers this computer's time zone: a workspace bought
 * on the website is made without a browser to ask.
 */
import { useState } from "react";
import { Link } from "wouter";
import { CheckCircle2, Circle, ChevronRight, Clock, Rocket } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useWorkspaceRole } from "@/hooks/useWorkspaceRole";
import { useAccentColor } from "@/components/usip/Shell";
import { browserTimezone, sameClock } from "@/lib/browserTimezone";
import { SETUP_STEPS, checklistHiddenKey, setupProgress } from "@/lib/setupState";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";

function readHidden(key: string): boolean {
  try { return localStorage.getItem(key) === "1"; } catch { return false; }
}

/** "Use this computer's time zone", while the workspace is on the UTC nobody chose. */
function TimezoneOffer() {
  const utils = trpc.useUtils();
  const settings = trpc.settings.get.useQuery(undefined, { staleTime: 60_000 });
  const save = trpc.settings.save.useMutation({
    onSuccess: (_r, v) => {
      toast.success(`The workspace is on ${v.timezone} now.`);
      // The zone is in the send window, today's counts and every day shown.
      utils.invalidate();
    },
    onError: (e) => toast.error(e.message),
  });
  const here = browserTimezone();
  if (settings.data?.timezone !== "UTC" || !here || sameClock("UTC", here)) return null;
  return (
    <div data-setup-timezone className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border bg-muted/30 px-3 py-2">
      <Clock className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <p className="text-xs text-foreground min-w-48 flex-1">
        This workspace runs on UTC and your computer on {here}. Emails go out, and days are counted, by the workspace's clock.
      </p>
      <Button size="sm" variant="outline" disabled={save.isPending} onClick={() => save.mutate({ timezone: here })}>
        Use {here}
      </Button>
    </div>
  );
}

export function SetupChecklist() {
  const { current } = useWorkspace();
  const { isAdmin } = useWorkspaceRole();
  const accent = useAccentColor();
  const key = checklistHiddenKey(current?.id);
  const [hidden, setHidden] = useState(() => readHidden(key));
  const q = trpc.setup.status.useQuery(undefined, { enabled: isAdmin && !!current, staleTime: 60_000 });

  if (!isAdmin || hidden || readHidden(key) || !q.data) return null;
  const { done, total } = setupProgress(q.data.checklist);
  if (done === total) return null;

  const hide = () => {
    try { localStorage.setItem(key, "1"); } catch { /* the state below still hides it */ }
    setHidden(true);
  };

  return (
    <section aria-label="Set up Velocity" data-setup-checklist className="rounded-xl border bg-card p-4 space-y-3">
      <div className="flex items-center gap-2 flex-wrap">
        <span className="size-7 rounded-lg flex items-center justify-center shrink-0" style={{ backgroundColor: `${accent}1f`, color: accent }}>
          <Rocket className="size-4" />
        </span>
        <h2 className="text-sm font-semibold text-foreground">Set up Velocity</h2>
        <span className="text-xs text-muted-foreground tabular-nums">{done} of {total} done</span>
        <div className="flex-1" />
        <button type="button" onClick={hide} className="text-xs text-muted-foreground hover:text-foreground hover:underline">Hide</button>
      </div>
      <div className="h-1.5 rounded-full bg-muted overflow-hidden" role="progressbar" aria-label="Setup progress" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
        <div className="h-full rounded-full transition-all" style={{ width: `${(done / total) * 100}%`, backgroundColor: accent }} />
      </div>
      <TimezoneOffer />
      <ol className="divide-y divide-border/60">
        {SETUP_STEPS.map((s, i) => {
          const isDone = q.data!.checklist[s.key];
          return (
            <li key={s.key} data-setup-step={s.key} data-done={isDone ? "true" : "false"} className="flex flex-wrap items-start gap-x-3 gap-y-1.5 py-2.5 sm:flex-nowrap">
              {isDone
                ? <CheckCircle2 className="size-5 shrink-0 mt-0.5 text-emerald-600" aria-label="Done" />
                : <Circle className="size-5 shrink-0 mt-0.5 text-muted-foreground/60" aria-label="Not done" />}
              <div className="min-w-0 flex-1">
                <div className={isDone ? "text-sm text-muted-foreground line-through" : "text-sm font-medium text-foreground"}>
                  {i + 1}. {s.title}
                </div>
                {!isDone && <div className="text-xs text-muted-foreground mt-0.5">{s.why}</div>}
              </div>
              {!isDone && (
                /* On a phone the way in goes below its sentence, which it squeezed. */
                <Link href={s.href} className="ml-8 basis-full shrink-0 sm:ml-0 sm:basis-auto inline-flex items-center gap-1 text-xs font-medium hover:underline mt-0.5" style={{ color: `color-mix(in srgb, ${accent} 60%, var(--foreground))` }}>
                  {s.action} <ChevronRight className="size-3" />
                </Link>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
