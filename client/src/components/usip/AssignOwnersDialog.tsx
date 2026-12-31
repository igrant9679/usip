/**
 * Assign owners to a "no owner" list from Missing basics: one person takes
 * them all, or they are shared out evenly in turn. Shows who gets how many
 * before anything changes. Managers and admins only (the server checks too).
 */
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { trpc } from "@/lib/trpc";
import { invalidateCompanyReads } from "@/lib/entityCache";
import { invalidateDealReads } from "@/lib/crmCache";
import { toast } from "sonner";

export const REASSIGN_CAP = 5000;
const n = (x: number) => x.toLocaleString();

/** How many each person gets when `count` records are shared out in turn: the same split the server makes. */
export function splitCounts(count: number, people: number): number[] {
  if (people <= 0) return [];
  const take = Math.min(count, REASSIGN_CAP);
  return Array.from({ length: people }, (_, i) => Math.floor(take / people) + (i < take % people ? 1 : 0));
}

type Kind = "companies" | "deals";
const NOUN: Record<Kind, [string, string]> = { companies: ["company", "companies"], deals: ["open deal", "open deals"] };

export function AssignOwnersDialog({ kind, count, open, onOpenChange }: { kind: Kind; count: number; open: boolean; onOpenChange: (v: boolean) => void }) {
  const utils = trpc.useUtils();
  const team = trpc.team.list.useQuery(undefined, { enabled: open });
  const people = useMemo(() => (team.data ?? []).filter((m) => !m.deactivatedAt && !m.invitePending)
    .map((m) => ({ userId: m.userId, name: m.name || m.email || `#${m.userId}` }))
    .sort((a, b) => a.name.localeCompare(b.name)), [team.data]);
  const [mode, setMode] = useState<"one" | "share">("one");
  const [one, setOne] = useState<number | null>(null);
  const [shared, setShared] = useState<number[]>([]);
  const chosen = mode === "one" ? (one != null ? [one] : []) : people.map((p) => p.userId).filter((u) => shared.includes(u));
  const split = splitCounts(count, chosen.length);
  const take = Math.min(count, REASSIGN_CAP);
  const noun = (x: number) => NOUN[kind][x === 1 ? 0 : 1];
  const nameOf = (u: number) => people.find((p) => p.userId === u)?.name ?? `#${u}`;

  const assign = trpc.dataHealth.reassignOwners.useMutation({
    onSuccess: async (r) => {
      const extra = [r.skipped ? `${n(r.skipped)} already had an owner by then and kept it` : "", r.left ? `${n(r.left)} left: run it again for the rest` : ""].filter(Boolean).join("; ");
      toast.success(`Assigned ${n(r.assigned)} ${noun(r.assigned)}.${extra ? ` ${extra}.` : ""}`);
      onOpenChange(false);
      await Promise.all([utils.dataHealth.missingBasics.invalidate(), kind === "companies" ? invalidateCompanyReads(utils) : invalidateDealReads(utils)]);
    },
    onError: (e) => toast.error(e.message),
  });

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!assign.isPending) onOpenChange(v); }}>
      <DialogContent className="sm:max-w-md" data-assign-owners={kind}>
        <DialogHeader>
          <DialogTitle>Assign owners to {n(count)} {noun(count)}</DialogTitle>
          <DialogDescription>Only records that still have no owner are changed, so anything claimed in the meantime keeps its owner. Nobody is notified.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          <div className="flex gap-4" role="radiogroup" aria-label="How to assign">
            <label className="flex items-center gap-1.5"><input type="radio" name={`assign-mode-${kind}`} checked={mode === "one"} onChange={() => setMode("one")} /> One person</label>
            <label className="flex items-center gap-1.5"><input type="radio" name={`assign-mode-${kind}`} checked={mode === "share"} onChange={() => setMode("share")} /> Share evenly</label>
          </div>
          {team.isLoading ? <p className="text-xs text-muted-foreground">Loading the team…</p> : mode === "one" ? (
            <select aria-label="Owner" className="block w-full rounded-md border bg-background px-2 py-1.5 text-sm" value={one ?? ""} onChange={(e) => setOne(e.target.value ? Number(e.target.value) : null)}>
              <option value="">Choose a person…</option>
              {people.map((p) => <option key={p.userId} value={p.userId}>{p.name}</option>)}
            </select>
          ) : (
            <div className="space-y-1">
              <div className="flex justify-end gap-2 text-xs">
                <button type="button" className="text-blue-600 hover:underline dark:text-blue-400" onClick={() => setShared(people.map((p) => p.userId))}>Everyone</button>
                <button type="button" className="text-blue-600 hover:underline dark:text-blue-400" onClick={() => setShared([])}>Nobody</button>
              </div>
              <ul className="max-h-48 overflow-y-auto rounded-md border p-2 space-y-1">
                {people.map((p) => (
                  <li key={p.userId}><label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={shared.includes(p.userId)} onChange={(e) => setShared((s) => (e.target.checked ? [...s, p.userId] : s.filter((u) => u !== p.userId)))} /> {p.name}
                  </label></li>
                ))}
              </ul>
            </div>
          )}
          {chosen.length > 0 && (
            <p className="text-xs text-muted-foreground" data-assign-preview="">
              {chosen.map((u, i) => `${nameOf(u)} ${n(split[i])}`).join(" · ")}
              {count > REASSIGN_CAP && <> · the first {n(REASSIGN_CAP)} now; run it again for the rest</>}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" disabled={assign.isPending} onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={!chosen.length || !take || assign.isPending} onClick={() => assign.mutate({ kind, userIds: chosen })}>
            {assign.isPending ? "Assigning…" : `Assign ${n(take)} ${noun(take)}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
