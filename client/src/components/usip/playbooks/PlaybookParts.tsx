/** The pieces every playbook's window is made of. */
import type { ReactNode } from "react";
import { useId } from "react";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { QueryError } from "@/components/usip/Shell";
import { HELD_REASONS, type HeldBack, type HeldReason } from "@shared/playbooks";
import { Loader2 } from "lucide-react";

export type StartedPlaybook = { message: string; href?: string | null; linkLabel?: string };
export type PlaybookPanelProps = { onStarted: (r: StartedPlaybook) => void; onClose: () => void };

export const peopleN = (n: number) => `${n.toLocaleString()} ${n === 1 ? "person" : "people"}`;

/** A short choice, labelled. Values travel as strings and come back as they went in. */
export function Choice<V extends string | number>({ label, value, options, onChange, hint }: {
  label: string; value: V; options: ReadonlyArray<{ value: V; label: string }>; onChange: (v: V) => void; hint?: string;
}) {
  const id = useId();
  return (
    <div className="space-y-1.5 min-w-0">
      <Label htmlFor={id}>{label}</Label>
      <Select value={String(value)} onValueChange={(v) => { const o = options.find((x) => String(x.value) === v); if (o) onChange(o.value); }}>
        <SelectTrigger id={id} className="w-full"><SelectValue placeholder="Choose one" /></SelectTrigger>
        <SelectContent>{options.map((o) => <SelectItem key={String(o.value)} value={String(o.value)}>{o.label}</SelectItem>)}</SelectContent>
      </Select>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

/** What the preview found: loading, failed, or the numbers. */
export function PreviewBox({ loading, error, onRetry, children }: { loading: boolean; error?: string | null; onRetry: () => void; children: ReactNode }) {
  if (error) return <QueryError compact what="the preview" message={error} onRetry={onRetry} />;
  if (loading) return <div className="space-y-2" aria-busy="true"><Skeleton className="h-5 w-2/3" /><Skeleton className="h-24 w-full" /></div>;
  return <div className="space-y-3">{children}</div>;
}

/** Who is left out, and why, in one place. */
export function HeldBackList({ heldBack }: { heldBack: HeldBack[] }) {
  if (heldBack.length === 0) return null;
  const n = heldBack.reduce((a, h) => a + h.count, 0);
  return (
    <div className="rounded-md border p-3 text-sm">
      <div className="font-medium">{peopleN(n)} left out</div>
      <ul className="mt-1.5 space-y-1 text-muted-foreground">
        {heldBack.map((h) => (
          <li key={h.reason} className="flex justify-between gap-3">
            <span>{HELD_REASONS[h.reason]}</span>
            <span className="tabular-nums shrink-0">{h.count.toLocaleString()}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export type PersonLine = { key: string; name: string; detail: string; note?: string; status?: "ready" | HeldReason };

/** The people themselves, first ones shown, so a wrong audience is spotted before it is used. */
export function PeopleList({ people, total, empty }: { people: PersonLine[]; total: number; empty: string }) {
  if (people.length === 0) return <p className="text-sm text-muted-foreground">{empty}</p>;
  return (
    <div className="rounded-md border">
      <ul className="max-h-56 overflow-y-auto divide-y" tabIndex={0} aria-label="People">
        {people.map((p) => (
          <li key={p.key} className="px-3 py-2 text-sm flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="font-medium break-words">{p.name}</div>
              {p.detail && <div className="text-xs text-muted-foreground break-words">{p.detail}</div>}
            </div>
            <div className="text-xs text-right shrink-0 max-w-[45%]">
              {p.status && p.status !== "ready" ? <span className="text-muted-foreground">{HELD_REASONS[p.status]}</span>
                : p.status === "ready" ? <span className="text-emerald-700 dark:text-emerald-400">Ready</span>
                : <span className="text-muted-foreground">{p.note}</span>}
            </div>
          </li>
        ))}
      </ul>
      {total > people.length && <div className="border-t px-3 py-1.5 text-xs text-muted-foreground">Showing the first {people.length.toLocaleString()} of {total.toLocaleString()}</div>}
    </div>
  );
}

export function PlaybookFooter({ onClose, onStart, label, busy, disabled, note }: { onClose: () => void; onStart: () => void; label: string; busy: boolean; disabled: boolean; note: string }) {
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">{note}</p>
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>Cancel</Button>
        <Button onClick={onStart} disabled={disabled || busy}>{busy && <Loader2 className="size-4 mr-1.5 animate-spin" />}{label}</Button>
      </DialogFooter>
    </div>
  );
}
