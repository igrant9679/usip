/**
 * The deal qualification scorecard (MissionForge review section 5, step 6):
 * six weighted questions scored 0-5, worked out to 0-100 as you go. Go at 70,
 * Review at 55. "Suggest from the records" (AI, on a click) fills in what the
 * deal's records support, with a reason each; nothing is kept until Save.
 */
import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { trpc } from "@/lib/trpc";
import { useFormFrom } from "@/hooks/useFormFrom";
import { useUnsavedChangesGuard } from "@/lib/leaveGuard";
import { cn } from "@/lib/utils";
import { BAND_LABEL, GO_AT, QUALIFICATION_CRITERIA, REVIEW_AT, qualificationBand, qualificationScore, type QualificationScores } from "@shared/qualification";
import { Sparkles } from "lucide-react";
import { toast } from "sonner";

const BAND_STYLE = {
  go: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400",
  review: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
  no_go: "bg-rose-500/15 text-rose-600 dark:text-rose-400",
} as const;

const NOT_SCORED: { scores: QualificationScores; notes: Record<string, string> } = { scores: {}, notes: {} };

export function QualificationPanel({ opportunityId }: { opportunityId: number }) {
  const utils = trpc.useUtils();
  const { data, isLoading } = trpc.qualification.get.useQuery({ opportunityId });
  const { form, setForm, dirty, fill, saved, discard } = useFormFrom<{ scores: QualificationScores; notes: Record<string, string> }>(NOT_SCORED, opportunityId);
  const { scores, notes } = form;
  useUnsavedChangesGuard(dirty, "This deal's scorecard has changes that aren't saved yet. Leave without saving them?");
  useEffect(() => {
    if (data !== undefined) fill({ scores: data?.scores ?? {}, notes: data?.notes ?? {} });
  }, [data, fill]);
  const suggest = trpc.qualification.suggest.useMutation({
    onSuccess: (d) => {
      const n = Object.keys(d.scores).length;
      if (!n) { toast.info("The records don't say enough to suggest scores yet"); return; }
      setForm((f) => ({ scores: { ...f.scores, ...d.scores }, notes: { ...f.notes, ...d.notes } }));
      toast.success(`${n} ${n === 1 ? "answer" : "answers"} suggested. Check them, then save.`);
    },
    onError: (e) => toast.error(e.message),
  });
  const save = trpc.qualification.save.useMutation({
    onSuccess: () => { toast.success("Scorecard saved"); utils.qualification.get.invalidate({ opportunityId }); },
    onError: (e) => toast.error(e.message),
  });
  if (isLoading) return <p className="text-xs text-muted-foreground">Loading…</p>;
  const score = qualificationScore(scores);
  const band = qualificationBand(score);
  return (
    <div className="space-y-3" data-qualification={band ?? "none"}>
      <div className="flex flex-wrap items-center gap-2">
        {score != null && band ? (
          <span className={cn("rounded px-2 py-0.5 text-xs font-semibold", BAND_STYLE[band])}>{score} · {BAND_LABEL[band]}</span>
        ) : <span className="text-xs text-muted-foreground">Not scored yet</span>}
        <span className="text-[11px] text-muted-foreground">Go at {GO_AT}, review at {REVIEW_AT}</span>
        <Button size="sm" variant="outline" className="ml-auto gap-1.5" disabled={suggest.isPending} onClick={() => suggest.mutate({ opportunityId })}>
          <Sparkles className="size-3.5" /> {suggest.isPending ? "Reading…" : "Suggest from the records"}
        </Button>
      </div>
      <ul className="space-y-2">
        {QUALIFICATION_CRITERIA.map((c) => (
          <li key={c.key}>
            <div className="flex flex-wrap items-center gap-2">
              <div className="min-w-0 flex-1">
                <p className="text-xs font-medium text-foreground">{c.label} <span className="font-normal text-muted-foreground">· weight {c.weight}</span></p>
                <p className="text-[11px] text-muted-foreground">{c.question}</p>
              </div>
              <div role="radiogroup" aria-label={c.label} className="inline-flex rounded-md border bg-card p-0.5">
                {[0, 1, 2, 3, 4, 5].map((n) => (
                  <button key={n} type="button" role="radio" aria-checked={scores[c.key] === n}
                    onClick={() => setForm((f) => ({ ...f, scores: { ...f.scores, [c.key]: n } }))}
                    className={cn("h-6 w-6 rounded text-xs font-medium", scores[c.key] === n ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>
                    {n}
                  </button>
                ))}
              </div>
            </div>
            <Input aria-label={`${c.label} note`} value={notes[c.key] ?? ""} maxLength={300} placeholder="Why (optional)" className="mt-1 h-7 text-xs"
              onChange={(e) => { const why = e.target.value; setForm((f) => ({ ...f, notes: { ...f.notes, [c.key]: why } })); }} />
          </li>
        ))}
      </ul>
      {dirty && (
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={discard}>Discard</Button>
          <Button size="sm" disabled={save.isPending} onClick={() => save.mutate({ opportunityId, scores: scores as Record<string, number>, notes }, { onSuccess: () => saved(form) })}>
            {save.isPending ? "Saving…" : "Save scorecard"}
          </Button>
        </div>
      )}
    </div>
  );
}
