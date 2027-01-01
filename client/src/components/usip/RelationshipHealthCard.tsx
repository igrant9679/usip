/**
 * Relationship health on a company's page (MissionForge review section 4,
 * step 4): the 0-100 score, each part that lost points and why, and the one
 * next step. A company going quiet (an open deal and no touch in 21 days)
 * gets a drafted check-in that you read, change and send.
 */
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import { ReplyComposer, type ReplyDraft } from "@/components/usip/ReplyComposer";
import { HeartPulse, Sparkles } from "lucide-react";
import { toast } from "sonner";

export const BAND_LABEL = { healthy: "Healthy", watch: "Watch", at_risk: "At risk" } as const;
export const BAND_STYLE = {
  healthy: "bg-emerald-500/15 text-emerald-800 dark:text-emerald-300",
  watch: "bg-amber-500/15 text-amber-800 dark:text-amber-300",
  at_risk: "bg-red-500/15 text-red-700 dark:text-red-300",
} as const;

export function RelationshipHealthCard({ accountId }: { accountId: number }) {
  const q = trpc.relationshipHealth.forAccount.useQuery({ accountId }, { enabled: accountId > 0 });
  const [draft, setDraft] = useState<ReplyDraft | null>(null);
  const checkIn = trpc.relationshipHealth.draftCheckIn.useMutation({
    onSuccess: (d) => setDraft(d as ReplyDraft),
    onError: (e) => toast.error(e.message),
  });
  const utils = trpc.useUtils();
  const h = q.data;
  if (!h) return null;
  // Nobody has been in touch and no deal is open: "0 · At risk … we wrote last" said what never was (2027-01-01).
  const fresh = h.daysSinceTouch == null && !h.quiet;
  return (
    <section className="rounded-xl border bg-card p-4 space-y-3" data-relationship-health="" aria-labelledby="relationship-health-title">
      <div className="flex items-center justify-between gap-2">
        <h3 id="relationship-health-title" className="inline-flex items-center gap-1.5 text-sm font-semibold text-foreground">
          <HeartPulse className="size-4 text-muted-foreground" /> Relationship health
        </h3>
        {!fresh && <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-medium", BAND_STYLE[h.band])}>
          {h.score} · {BAND_LABEL[h.band]}
        </span>}
      </div>
      {fresh ? <p className="text-xs text-muted-foreground">No contact with them yet. Once somebody writes, calls or meets them, this says how the relationship is doing.</p> : <>
      <ul className="space-y-1.5">
        {h.parts.map((p) => (
          <li key={p.key} className="text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-foreground">{p.label}</span>
              <span className="tabular-nums text-muted-foreground">{p.points}/{p.max}</span>
            </div>
            <div className="mt-0.5 h-1.5 rounded-full bg-muted" aria-hidden="true">
              <div className="h-1.5 rounded-full bg-primary" style={{ width: `${Math.round((p.points / p.max) * 100)}%` }} />
            </div>
            {p.reason && <p className="mt-0.5 text-[11px] text-muted-foreground">{p.reason}</p>}
          </li>
        ))}
      </ul>
      {h.nextStep && <p className="text-xs text-foreground"><span className="font-medium">Next step:</span> {h.nextStep}</p>}
      </>}
      {h.quiet && (
        <div className="space-y-2" data-going-quiet="">
          <p className="text-xs text-amber-700 dark:text-amber-300">
            Going quiet: {h.daysSinceTouch == null ? "no contact on record" : `no contact for ${h.daysSinceTouch} days`} on an open deal.
          </p>
          {draft ? (
            <ReplyComposer draft={draft} onCancel={() => setDraft(null)}
              onSent={() => { setDraft(null); void utils.relationshipHealth.invalidate(); }} />
          ) : (
            <Button size="sm" variant="outline" disabled={checkIn.isPending} onClick={() => checkIn.mutate({ accountId })}>
              <Sparkles className="size-3.5" /> {checkIn.isPending ? "Drafting…" : "Draft a check-in"}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
