/**
 * OutsideHours — send outside business hours for a while (owner, 2027-01-02:
 * "an override button to be able to test calls and send emails or run
 * campaigns outside of normal business hours"). See @shared/outsideHours.
 *
 * Drawn three ways, over one read and one pair of writes:
 *   · OutsideHoursHeaderButton — in the top bar, only when it has something to
 *     say: outside the window (an admin can switch it on) or while it is on;
 *   · OutsideHoursLink — in the sending status bar, beside "Outside send window";
 *   · OutsideHoursCard — Settings → Workspace overview → Send window, always.
 * Switching it on asks first, and says how much would go at once.
 */
import { useState } from "react";
import { Moon } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { OUTSIDE_HOURS_CHOICES, OUTSIDE_HOURS_EFFECT, OUTSIDE_HOURS_KEEPS, clockAt, type OutsideHoursChoice } from "@shared/outsideHours";

const plural = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

function useOutsideHours() {
  const utils = trpc.useUtils();
  // Re-read each minute: the window opens and this runs out on the clock.
  const q = trpc.outsideHours.status.useQuery(undefined, { staleTime: 15_000, refetchInterval: 60_000, retry: false });
  const [open, setOpen] = useState(false);
  const [hours, setHours] = useState<OutsideHoursChoice>(2);
  const s = q.data;
  const waiting = trpc.outsideHours.waiting.useQuery(undefined, { enabled: open && !!s?.canChange && !s?.until, staleTime: 0, retry: false });
  const changed = () => {
    void utils.outsideHours.invalidate();
    void utils.sendingStatus.current.invalidate();
    void utils.settings.get.invalidate();
  };
  const start = trpc.outsideHours.start.useMutation({
    onSuccess: (r) => { toast.success(`Sending outside hours until ${clockAt(new Date(r.until), s?.timezone ?? "UTC")}.`); changed(); },
    onError: (e) => toast.error(e.message),
  });
  const stop = trpc.outsideHours.stop.useMutation({
    onSuccess: () => { toast.success("Sending waits for the send window again."); changed(); },
    onError: (e) => toast.error(e.message),
  });
  const until = s?.until ? clockAt(new Date(s.until), s.timezone) : null;
  const w = waiting.data;
  const due = [
    w?.campaignSteps ? plural(w.campaignSteps, "campaign step", "campaign steps") : "",
    w?.sequencePeople ? plural(w.sequencePeople, "person in a sequence", "people in sequences") : "",
  ].filter(Boolean).join(" and ");
  const dialog = (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogContent data-outside-hours-confirm={until ? "on" : "off"}>
        <AlertDialogHeader>
          <AlertDialogTitle>{until ? `Sending outside hours until ${until}` : "Send outside business hours?"}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2 text-sm text-muted-foreground">
              {until ? (
                <p>Campaigns and other automatic sends are not waiting for the send window. They wait again at {until}, or as soon as you stop it here. What has gone stays gone.</p>
              ) : (
                <>
                  <p>{OUTSIDE_HOURS_EFFECT}</p>
                  <p className="font-medium text-foreground" role="status">
                    {waiting.isLoading ? "Checking what is waiting…"
                      : waiting.isError ? "What is waiting could not be read. Anything due would start going."
                      : due ? `Due now: ${due}. These start going within a few minutes.`
                      : "No campaign or sequence step is due right now. Any that comes due goes straight away."}
                  </p>
                  <p>{OUTSIDE_HOURS_KEEPS}</p>
                </>
              )}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        {until ? null : (
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="For how long">
            <span className="mr-1 text-sm">For</span>
            {OUTSIDE_HOURS_CHOICES.map((h) => (
              <Button key={h} type="button" size="sm" variant={h === hours ? "default" : "outline"} aria-pressed={h === hours} onClick={() => setHours(h)}>
                {plural(h, "hour", "hours")}
              </Button>
            ))}
          </div>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>{until ? "Keep it on" : "Cancel"}</AlertDialogCancel>
          {until
            ? <AlertDialogAction onClick={() => stop.mutate()}>Stop now</AlertDialogAction>
            : <AlertDialogAction onClick={() => start.mutate({ hours })}>Send for {plural(hours, "hour", "hours")}</AlertDialogAction>}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
  return { s, until, canChange: !!s?.canChange, pending: start.isPending || stop.isPending, ask: () => setOpen(true), dialog };
}

/** The top bar: nothing during the window, when there is nothing to override. */
export function OutsideHoursHeaderButton() {
  const o = useOutsideHours();
  if (!o.s || o.s.paused) return null;
  if (!o.until && (o.s.inHours || !o.canChange)) return null;
  const label = o.until ? `Sending outside hours until ${o.until}` : "Outside the send window. Send anyway";
  return (
    <>
      <button
        type="button"
        data-outside-hours="header"
        onClick={o.ask}
        disabled={o.pending || !o.canChange}
        title={label}
        aria-label={label}
        className={cn("flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1.5 text-sm transition-colors",
          o.until ? "bg-amber-100 text-amber-900 hover:bg-amber-200 dark:bg-amber-500/15 dark:text-amber-200" : "text-muted-foreground hover:bg-secondary hover:text-foreground")}
      >
        <Moon className="size-4" />
        <span className={cn("whitespace-nowrap font-medium", o.until ? "inline" : "hidden xl:inline")}>{o.until ? `Until ${o.until}` : "Send outside hours"}</span>
      </button>
      {o.dialog}
    </>
  );
}

/** In the sending status bar, beside "Outside send window". */
export function OutsideHoursLink() {
  const o = useOutsideHours();
  if (!o.canChange || o.until || o.s?.paused) return null;
  return (
    <>
      <button type="button" data-outside-hours="status-bar" onClick={o.ask} disabled={o.pending} className="tap font-semibold underline underline-offset-2">Send anyway</button>
      {o.dialog}
    </>
  );
}

/** Settings → Workspace overview → Send window. */
export function OutsideHoursCard() {
  const o = useOutsideHours();
  if (!o.s) return null;
  return (
    <div data-outside-hours="card" className={cn("flex flex-wrap items-center gap-3 rounded-md border p-3", o.until ? "border-amber-300 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/30" : "border-border")}>
      <div className="min-w-0 flex-1 basis-56">
        <div className="text-sm font-medium">{o.until ? `Sending outside hours until ${o.until}` : "Send outside business hours"}</div>
        <div className="text-xs text-muted-foreground">
          {o.until ? "Campaigns and other automatic sends are not waiting for the window below."
            : o.s.paused ? "Outbound is paused, so nothing would go. Resume it first."
            : "For an evening or a weekend: opens the window for 1 to 8 hours, then closes it by itself."}
        </div>
      </div>
      {o.canChange
        ? <Button size="sm" variant="outline" disabled={o.pending || (o.s.paused && !o.until)} onClick={o.ask}>{o.until ? "Stop" : "Send outside hours"}</Button>
        : <span className="text-xs text-muted-foreground">An admin can change this.</span>}
      {o.dialog}
    </div>
  );
}
