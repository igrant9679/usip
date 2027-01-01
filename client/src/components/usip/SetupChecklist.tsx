/**
 * The setup checklist on Home (layout step 6, 2026-12-07): four steps for a
 * new account — connect a mailbox, add a data source, say who you sell to,
 * launch a campaign — above the attention panel until every one is done.
 *
 * Admins only: each step is done in an admin's settings or decided by one.
 * Somebody new in the workspace who has no such list, or has done it, gets
 * their own steps instead (MyFirstSteps, 2027-01-01).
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
import { Clock, Rocket } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useWorkspaceRole } from "@/hooks/useWorkspaceRole";
import { MyFirstSteps } from "@/components/usip/MyFirstSteps";
import { SetupList } from "@/components/usip/SetupList";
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
  const key = checklistHiddenKey(current?.id);
  const [hidden, setHidden] = useState(() => readHidden(key));
  const q = trpc.setup.status.useQuery(undefined, { enabled: isAdmin && !!current, staleTime: 60_000 });

  if (!isAdmin || hidden || readHidden(key)) return <MyFirstSteps />;
  if (!q.data) return null;
  const { checklist } = q.data;
  const { done, total } = setupProgress(checklist);
  if (done === total) return <MyFirstSteps />;

  const hide = () => {
    try { localStorage.setItem(key, "1"); } catch { /* the state below still hides it */ }
    setHidden(true);
  };

  return (
    <SetupList name="workspace" title="Set up Velocity" icon={Rocket} steps={SETUP_STEPS} onHide={hide}
      isDone={(k) => checklist[k as keyof typeof checklist]}>
      <TimezoneOffer />
    </SetupList>
  );
}
