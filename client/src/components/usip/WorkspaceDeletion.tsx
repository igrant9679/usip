/**
 * The platform owner deleting a workspace whose membership ended (Settings →
 * Billing, Ended memberships; services/workspaceDeletion). The panel says why
 * it cannot be deleted yet, or what goes with it, and needs the name typed.
 * Below it, every deletion begun: how far it is, or why it stopped.
 */
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { trpc } from "@/lib/trpc";
import { membershipDay } from "@shared/membership";

const n = (v: number, one: string, many = `${one}s`) => `${v.toLocaleString()} ${v === 1 ? one : many}`;

export function DeleteWorkspacePanel({ workspaceId, name, onClose }: { workspaceId: number; name: string; onClose: () => void }) {
  const [typed, setTyped] = useState("");
  const utils = trpc.useUtils();
  const q = trpc.spend.deletionPreview.useQuery({ workspaceId });
  const del = trpc.spend.deleteWorkspace.useMutation({
    onSuccess: () => {
      toast.success(`Deleting ${name}`);
      utils.spend.endedMemberships.invalidate();
      utils.spend.deletions.invalidate();
      utils.spend.platform.invalidate();
      onClose();
    },
    onError: (e) => { toast.error(e.message); utils.spend.deletionPreview.invalidate({ workspaceId }); },
  });
  const d = q.data;
  return (
    <div className="m-3 space-y-2 rounded-md border border-rose-200 bg-rose-50 p-3 text-xs dark:border-rose-900 dark:bg-rose-950/20" data-testid="delete-workspace-panel">
      {q.isLoading && <Loader2 className="size-4 animate-spin" />}
      {q.error && <p className="text-rose-700 dark:text-rose-300">{q.error.message}</p>}
      {d?.blocked && <p>{name} cannot be deleted yet. {d.blocked}</p>}
      {d && !d.blocked && (
        <>
          <p>
            This deletes {name} for good: {n(d.holds.people, "person", "people")}, {n(d.holds.companies, "company", "companies")}, {n(d.holds.deals, "deal")}, {n(d.holds.files, "stored file")}, {n(d.holds.connections, "connected account")}, and
            everything else in it, including its keys. It cannot be undone or stopped part way.
          </p>
          {d.usingItsKeys.length > 0 && <p className="font-medium">These workspaces use something it shares (a key, a mailbox or settings) and will lose it: {d.usingItsKeys.join(", ")}.</p>}
          <p>{d.emails.length ? `When it is finished, Velocity emails ${d.emails.join(", ")}.` : "It has no owner Velocity can email."}</p>
          <label className="block" htmlFor={`delete-${workspaceId}`}>Type <strong>{name}</strong> to confirm:</label>
          <div className="flex flex-wrap gap-2">
            <Input id={`delete-${workspaceId}`} className="h-8 max-w-xs text-sm" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
            <Button size="sm" variant="destructive" disabled={typed.trim() !== name.trim() || del.isPending} onClick={() => del.mutate({ workspaceId, typedName: typed })}>
              {del.isPending && <Loader2 className="size-4 animate-spin" />}
              Delete this workspace
            </Button>
            <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
          </div>
        </>
      )}
      {(d?.blocked || q.error) && <Button size="sm" variant="ghost" onClick={onClose}>Close</Button>}
    </div>
  );
}

export function DeletionsList() {
  const utils = trpc.useUtils();
  const q = trpc.spend.deletions.useQuery(undefined, { refetchInterval: (query) => (query.state.data?.some((d) => !d.finishedAt) ? 3000 : false) });
  const go = trpc.spend.continueDeletion.useMutation({
    onSuccess: () => utils.spend.deletions.invalidate(),
    onError: (e) => toast.error(e.message),
  });
  if (q.error) return <p className="p-3 text-xs text-rose-700 dark:text-rose-300">Deletions could not load: {q.error.message}</p>;
  if (!q.data?.length) return null;
  return (
    <ul className="border-t text-xs" data-testid="deletions">
      {q.data.map((d) => (
        <li key={d.workspaceId} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-2 last:border-0">
          <span className="font-medium">{d.name} <span className="font-normal text-muted-foreground">#{d.workspaceId}</span></span>
          {d.finishedAt ? (
            <span className="text-muted-foreground">
              Deleted on {membershipDay(d.finishedAt)}: {n(d.rowsRemoved, "record")}, {n(d.filesErased, "file")}.{" "}
              {d.emailedAt ? `Owner emailed on ${membershipDay(d.emailedAt)}.` : d.emailWaiting ? "The email to its owner has not gone out yet; Velocity tries every hour." : "No owner to email."}
            </span>
          ) : d.working ? (
            <span className="inline-flex items-center gap-1.5"><Loader2 className="size-3.5 animate-spin" /> Deleting: {n(d.rowsRemoved, "record")} and {n(d.filesErased, "file")} so far</span>
          ) : (
            <>
              <span className="text-rose-700 dark:text-rose-300">Deletion not finished, and nobody can open this workspace. {d.problem ?? "It was interrupted."}</span>
              <Button size="sm" variant="outline" className="h-7" disabled={go.isPending} onClick={() => go.mutate({ workspaceId: d.workspaceId })}>Continue</Button>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}
