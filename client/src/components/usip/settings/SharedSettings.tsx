/**
 * The settings half of Settings → Sharing (owner, 2026-12-31;
 * services/sharedSettings): which groups of settings another workspace
 * follows, and which ones this workspace follows itself.
 */
import { useState } from "react";
import { Loader2, SlidersHorizontal } from "lucide-react";
import { toast } from "sonner";
import { trpc, type RouterOutputs } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ShareGrid } from "./ShareGrid";

type Group = RouterOutputs["workspaceSharing"]["settings"][number];
type Target = { id: number; name: string };
type Change = RouterOutputs["workspaceSharing"]["compareSettings"][number]["changes"][number];

const DIALOG = "w-[calc(100%-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg";
const count = (n: number) => `${n} group${n === 1 ? "" : "s"} of settings`;

/** Everything a followed setting is read by: any page may show one. */
function useSettingsRefresh() {
  const utils = trpc.useUtils();
  return () => utils.invalidate();
}

/** Groups to share with, or take back from, one workspace. */
type Asked = { target: Target; groups: Group[] };

export function SettingsSharingCard({ here, workspaces }: { here: string; workspaces: Target[] }) {
  const refresh = useSettingsRefresh();
  const q = trpc.workspaceSharing.settings.useQuery();
  const [asking, setAsking] = useState<Asked | null>(null);
  const [stopping, setStopping] = useState<Asked | null>(null);
  const share = trpc.workspaceSharing.shareSettings.useMutation({
    onSuccess: (r) => {
      if (r.shared.length > 0) toast.success(`${asking?.target.name ?? "The other workspace"} now follows ${r.shared.length === 1 ? `“${r.shared[0]}”` : count(r.shared.length)}`);
      for (const why of r.refused) toast.error(why);
      setAsking(null);
      void refresh();
    },
    onError: (e) => toast.error(e.message || "Could not share"),
  });
  const stop = trpc.workspaceSharing.unshareSettings.useMutation({
    onSuccess: () => { setStopping(null); void refresh(); toast.success("Sharing stopped"); },
    onError: (e) => toast.error(e.message || "Could not stop sharing"),
  });
  const groups = Array.isArray(q.data) ? q.data : [];

  return (
    <section className="max-w-3xl rounded-xl border border-border/70 bg-card p-5 shadow-sm space-y-4" aria-labelledby="share-settings">
      <div className="flex items-start gap-3">
        <div className="mt-0.5 rounded-lg bg-primary/10 p-2"><SlidersHorizontal className="size-4 text-primary" /></div>
        <div className="min-w-0 flex-1">
          <h2 id="share-settings" className="text-sm font-semibold">Settings</h2>
          <p className="text-xs text-muted-foreground">
            Tick a workspace to let it follow a group of settings: it gets {here}'s now, and every later change by itself.
            Pausing, security, billing and members always stay each workspace's own.
          </p>
        </div>
      </div>
      {q.isLoading ? (
        <p className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="size-3.5 animate-spin" /> Loading the settings</p>
      ) : q.error ? (
        <p role="alert" className="text-xs text-destructive">Could not load the settings: {q.error.message}</p>
      ) : (
        <ShareGrid
          id="setting" heading="Settings" all={`All ${groups.length} groups`} workspaces={workspaces} busy={share.isPending || stop.isPending}
          rows={groups.map((g) => ({
            id: g.id, title: g.label,
            note: g.from ? `Follows ${g.from} here, so it can't be passed on.` : [g.what, ...g.cannot.map((c) => c.why)].join(" "),
            on: (w) => g.sharedWith.some((s) => s.workspaceId === w.id),
            whyNot: (w) => g.from ? `Follows ${g.from} here, so it can't be passed on.` : g.cannot.find((c) => c.workspaceId === w.id)?.why ?? null,
          }))}
          onTick={(target, ids, on) => (on ? setAsking : setStopping)({ target, groups: groups.filter((g) => ids.includes(g.id)) })}
        />
      )}
      {asking && <ShareDialog here={here} target={asking.target} groups={asking.groups} busy={share.isPending} onClose={() => setAsking(null)} onShare={() => share.mutate({ groups: asking.groups.map((g) => g.id), targetWorkspaceId: asking.target.id })} />}
      {stopping && (
        <StopDialog title={`Stop sharing ${stopping.groups.length === 1 ? stopping.groups[0]!.inText : count(stopping.groups.length)} with ${stopping.target.name}?`} who={stopping.target.name} busy={stop.isPending} onClose={() => setStopping(null)}
          onStop={(keep) => stop.mutate({ groups: stopping.groups.map((g) => g.id), targetWorkspaceId: stopping.target.id, keep })} />
      )}
    </section>
  );
}

/** One setting that would change; a long value wraps under its name. */
function ChangeLine({ c }: { c: Change }) {
  return (
    <li className="text-[13px]">
      {c.label}{c.to ? <span className="text-muted-foreground">: {c.from} → <span className="font-medium text-foreground">{c.to}</span></span> : <span className="text-muted-foreground"> will change</span>}
    </li>
  );
}

function ShareDialog({ here, target, groups, busy, onClose, onShare }: { here: string; target: Target; groups: Group[]; busy: boolean; onClose: () => void; onShare: () => void }) {
  const diff = trpc.workspaceSharing.compareSettings.useQuery({ groups: groups.map((g) => g.id), targetWorkspaceId: target.id }, { staleTime: 0 });
  const parts = Array.isArray(diff.data) ? diff.data : [];
  const turnsOn = parts.flatMap((p) => p.turnsOn);
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent className={DIALOG}>
        <DialogHeader>
          <DialogTitle className="px-6 sm:pl-0">Share {groups.length === 1 ? groups[0]!.inText : count(groups.length)} with {target.name}?</DialogTitle>
          <DialogDescription>
            {target.name} uses {here}'s from now on, and every later change made in {here}. While it follows them, nobody can
            change them in {target.name}. You can stop at any time and put back what it had.
          </DialogDescription>
        </DialogHeader>
        {turnsOn.length > 0 && (
          <p className="rounded-lg border border-amber-300/60 bg-amber-50 px-3 py-2 text-[13px] text-amber-900 dark:border-amber-800/50 dark:bg-amber-950/30 dark:text-amber-200" data-turns-on>
            This switches on in {target.name}: {turnsOn.join(", ")}.
          </p>
        )}
        {diff.isLoading ? (
          <p className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="size-3.5 animate-spin" /> Comparing the two workspaces</p>
        ) : diff.error ? (
          <p role="alert" className="text-xs text-destructive">Could not compare the two workspaces: {diff.error.message}</p>
        ) : (
          <div className="space-y-3" data-changes>
            <p className="text-[13px] font-medium">What changes in {target.name} now</p>
            {parts.map((p) => (
              <div key={p.group}>
                {parts.length > 1 && <p className="text-xs font-semibold text-muted-foreground">{p.label}</p>}
                {p.changes.length > 0
                  ? <ul className="space-y-0.5 break-words">{p.changes.map((c) => <ChangeLine key={c.label} c={c} />)}</ul>
                  : <p className="text-[13px] text-muted-foreground">Nothing: both have the same.</p>}
              </div>
            ))}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button disabled={busy || !diff.data} onClick={onShare}>{busy && <Loader2 className="size-3.5 animate-spin" />} Share settings</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function StopDialog({ title, who, busy, onClose, onStop }: { title: string; who: string; busy: boolean; onClose: () => void; onStop: (keep: boolean) => void }) {
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent className={DIALOG}>
        <DialogHeader>
          <DialogTitle className="px-6 sm:pl-0">{title}</DialogTitle>
          <DialogDescription>
            {who} can keep these settings as its own, to change from there, or go back to the ones it had before.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button variant="outline" disabled={busy} onClick={() => onStop(false)}>Go back to the old ones</Button>
          <Button disabled={busy} onClick={() => onStop(true)}>Keep them</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The groups this workspace follows, each with a way out. */
export function FollowedSettingsCard({ here }: { here: string }) {
  const refresh = useSettingsRefresh();
  const q = trpc.workspaceSharing.settings.useQuery();
  const [stopping, setStopping] = useState<Group | null>(null);
  const stop = trpc.workspaceSharing.stopFollowing.useMutation({
    onSuccess: () => { setStopping(null); void refresh(); toast.success("No longer following"); },
    onError: (e) => toast.error(e.message || "Could not stop following"),
  });
  const followed = (Array.isArray(q.data) ? q.data : []).filter((g) => g.from);
  if (followed.length === 0) return null;
  return (
    <section className="max-w-3xl rounded-xl border border-border/70 bg-card p-5 shadow-sm space-y-3" aria-labelledby="followed-settings">
      <h2 id="followed-settings" className="text-sm font-semibold">Settings {here} follows</h2>
      <ul className="divide-y divide-border/60">
        {followed.map((g) => (
          <li key={g.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2.5">
            <div className="min-w-0 flex-1 basis-52">
              <p className="text-[13px] font-medium">{g.label}</p>
              <p className="text-xs text-muted-foreground">From {g.from} · changed there</p>
            </div>
            <Button variant="outline" size="sm" aria-label={`Stop following ${g.inText}`} disabled={stop.isPending} onClick={() => setStopping(g)}>Stop following</Button>
          </li>
        ))}
      </ul>
      {stopping && (
        <StopDialog title={`Stop following ${stopping.from}'s ${stopping.inText}?`} who={here} busy={stop.isPending} onClose={() => setStopping(null)}
          onStop={(keep) => stop.mutate({ group: stopping.id, keep })} />
      )}
    </section>
  );
}
