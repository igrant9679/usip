/**
 * Suggested stage moves on a deal (MissionForge review E4, step 5): a client
 * email that agreed to a meeting, asked for a proposal or accepted terms,
 * with the sentence that shows it. Accept moves the deal the usual way.
 */
import { Button } from "@/components/ui/button";
import { trpc } from "@/lib/trpc";
import { invalidateDealReads } from "@/lib/entityCache";
import { ArrowRight, Check, X } from "lucide-react";
import { toast } from "sonner";

export function StageSuggestions({ opportunityId }: { opportunityId: number }) {
  const utils = trpc.useUtils();
  const list = trpc.debrief.suggestionsForDeal.useQuery({ opportunityId });
  const done = () => { void utils.debrief.suggestionsForDeal.invalidate(); invalidateDealReads(utils); };
  const accept = trpc.debrief.acceptSuggestion.useMutation({ onSuccess: () => { toast.success("Deal moved"); done(); }, onError: (e) => { toast.error(e.message); done(); } });
  const dismiss = trpc.debrief.dismissSuggestion.useMutation({ onSuccess: done, onError: (e) => toast.error(e.message) });
  const rows = list.data ?? [];
  if (!rows.length) return null;
  return (
    <div className="space-y-2" data-stage-suggestions="">
      {rows.map((s) => (
        <div key={s.id} className="rounded-xl border border-primary/30 bg-primary/5 p-3 flex flex-wrap items-center gap-3">
          <div className="min-w-0 flex-1 text-sm">
            <p className="text-foreground">
              Suggested move: {s.fromStage} <ArrowRight className="inline size-3.5" /> <span className="font-medium">{s.toStage}</span>
            </p>
            {s.quote && <p className="text-xs text-muted-foreground">From their email: "{s.quote}"</p>}
          </div>
          <Button size="sm" disabled={accept.isPending} onClick={() => accept.mutate({ id: s.id })}><Check className="size-3.5" /> Move it</Button>
          <Button size="sm" variant="ghost" disabled={dismiss.isPending} onClick={() => dismiss.mutate({ id: s.id })}><X className="size-3.5" /> Dismiss</Button>
        </div>
      ))}
    </div>
  );
}
