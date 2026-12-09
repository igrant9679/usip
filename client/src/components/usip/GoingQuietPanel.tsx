/**
 * Going quiet (MissionForge review section 4, step 4): companies with an open
 * deal and no touch in 21 days, quietest first, each with its health score
 * and a drafted check-in that you read, change and send. Shown under
 * Waiting on you: they wrote last there, nobody has written here.
 */
import { useState } from "react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import { ReplyComposer, type ReplyDraft } from "@/components/usip/ReplyComposer";
import { BAND_LABEL, BAND_STYLE } from "@/components/usip/RelationshipHealthCard";
import { Sparkles } from "lucide-react";
import { toast } from "sonner";

export function GoingQuietPanel() {
  const [all, setAll] = useState(false);
  const utils = trpc.useUtils();
  const list = trpc.relationshipHealth.goingQuiet.useQuery({ all });
  const [drafts, setDrafts] = useState<Record<number, ReplyDraft>>({});
  const [busy, setBusy] = useState<number | null>(null);
  const checkIn = trpc.relationshipHealth.draftCheckIn.useMutation({
    onSuccess: (d, v) => setDrafts((m) => ({ ...m, [v.accountId]: d as ReplyDraft })),
    onError: (e) => toast.error(e.message),
    onSettled: () => setBusy(null),
  });
  const rows = list.data ?? [];
  const drop = (id: number) => setDrafts((m) => { const n = { ...m }; delete n[id]; return n; });
  return (
    <section className="space-y-2" data-going-quiet-list="" aria-labelledby="going-quiet-title">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id="going-quiet-title" className="text-sm font-semibold text-foreground">Going quiet</h3>
        <div role="radiogroup" aria-label="Whose deals" className="inline-flex rounded-md border bg-card p-0.5">
          {([false, true] as const).map((v) => (
            <button key={String(v)} type="button" role="radio" aria-checked={all === v} onClick={() => setAll(v)}
              className={cn("h-6 px-2.5 rounded text-xs font-medium", all === v ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>
              {v ? "Everyone's" : "Mine"}
            </button>
          ))}
        </div>
        <span className="text-[11px] text-muted-foreground">Companies with an open deal and no contact either way in 21 days.</span>
      </div>
      {list.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : rows.length === 0 ? (
        <p className="text-xs text-muted-foreground">No open deal has gone quiet.</p>
      ) : (
        <ul className="space-y-2">
          {rows.map((r) => (
            <li key={r.accountId} className="rounded-xl border bg-card p-3 space-y-2">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-foreground truncate">
                    <Link href={`/accounts/${r.accountId}`} className="hover:underline">{r.accountName}</Link>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {r.daysSinceTouch == null ? "No contact on record" : `Last contact ${r.daysSinceTouch} days ago`}
                    {r.nextStep ? ` · Next step: ${r.nextStep}` : ""}
                  </p>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1 text-[11px]">
                  <span className={cn("rounded-full px-2 py-0.5 font-medium", BAND_STYLE[r.band])}>{r.score} · {BAND_LABEL[r.band]}</span>
                  {r.deal && <Link href={`/opportunities/${r.deal.id}`} className="rounded bg-muted px-1.5 py-0.5 text-foreground hover:underline">{r.deal.name} · {r.deal.stage}</Link>}
                </div>
              </div>
              {drafts[r.accountId] ? (
                <ReplyComposer draft={drafts[r.accountId]} onCancel={() => drop(r.accountId)}
                  onSent={() => { drop(r.accountId); void utils.relationshipHealth.goingQuiet.invalidate(); }} />
              ) : (
                <Button size="sm" variant="outline" disabled={busy === r.accountId} onClick={() => { setBusy(r.accountId); checkIn.mutate({ accountId: r.accountId }); }}>
                  <Sparkles className="size-3.5" /> {busy === r.accountId ? "Drafting…" : "Draft a check-in"}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
