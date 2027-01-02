/**
 * What to do in the stage a deal is in (owner, 2027-01-01): its goal, the steps
 * to tick off, and the move to the next stage once they are done. An admin
 * writes them per stage in Settings → Pipelines; a stage without any shows
 * nothing here, so a team that wants no guidance sees no extra steps.
 */
import { useRef, useState } from "react";
import { ArrowRight, ListChecks, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, fmtDate, FormDialog, TextareaField } from "@/components/usip/Common";
import { DetailSection } from "@/components/usip/DetailShell";
import { invalidateDealReads } from "@/lib/entityCache";
import { trpc } from "@/lib/trpc";
import { MAX_GOAL, MAX_STEPS, sameStep, storedSteps, stepsProblem, SUGGESTED_GUIDE, typedSteps } from "@shared/stageGuide";

/** On the deal's page. `onMove` is the page's own stage move. */
export function StageGuideCard({ dealId, moving, onMove }: { dealId: number; moving: boolean; onMove: (stage: string) => void }) {
  const utils = trpc.useUtils();
  const { data: guide } = trpc.opportunities.guide.useQuery({ id: dealId });
  // Several ticked quickly: what the server says counts once the last is saved.
  const saving = useRef(0);
  const mark = trpc.opportunities.markStep.useMutation({
    onMutate: async (v) => {
      saving.current++;
      await utils.opportunities.guide.cancel({ id: v.id });
      utils.opportunities.guide.setData({ id: v.id }, (g) => g && {
        ...g, steps: g.steps.map((s) => (g.stage === v.stage && sameStep(s.step, v.step) ? { ...s, done: v.done ? { at: new Date(), by: null } : null } : s)),
      });
    },
    onError: (e) => toast.error(e.message),
    onSettled: () => {
      if (--saving.current === 0) void invalidateDealReads(utils);
    },
  });
  if (!guide || (!guide.goal && !guide.steps.length)) return null;
  const done = guide.steps.filter((s) => s.done).length;
  const ready = done === guide.steps.length;
  const { next } = guide;
  return (
    <DetailSection title={`This stage: ${guide.label}`} tag={guide.steps.length > 0 ? `${done} of ${guide.steps.length} done` : undefined}>
      <div className="space-y-3 text-sm">
        {guide.goal && <p>{guide.goal}</p>}
        {guide.steps.length > 0 && (
          <ul className="space-y-2">
            {guide.steps.map((s) => (
              <li key={s.step}>
                <label className="flex items-start gap-2.5">
                  <Checkbox className="mt-0.5" checked={!!s.done} onCheckedChange={(v) => mark.mutate({ id: dealId, stage: guide.stage, step: s.step, done: v === true })} />
                  <span className={s.done ? "min-w-0 text-muted-foreground" : "min-w-0"}>
                    {s.step}
                    {s.done?.by && <span className="text-xs"> · {s.done.by}, {fmtDate(s.done.at)}</span>}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        )}
        {next && (
          <Button size="sm" variant={ready ? "default" : "outline"} className="gap-1.5" disabled={moving} onClick={() => onMove(next.key)}>
            {moving ? <Loader2 className="size-3.5 animate-spin" /> : <ArrowRight className="size-3.5" />} Move to {next.label}
          </Button>
        )}
      </div>
    </DetailSection>
  );
}

/** On a board's card: how many of its stage's steps are done. */
export const StepsDone = ({ steps }: { steps: { done: number; of: number } | null | undefined }) => steps ? (
  <div className="mt-1.5 flex items-center gap-1 text-[11px] text-muted-foreground"><ListChecks className="size-3 shrink-0" /> {steps.done} of {steps.of} steps done</div>
) : null;

/** Settings → Pipelines: one stage's goal and steps. Mounted per opening. */
export function StageGuideDialog({ stage, saving, onClose, onSave }: {
  stage: { key: string; label: string; goal: string | null; steps: unknown };
  saving: boolean; onClose: () => void; onSave: (guide: { goal: string; steps: string[] }) => void;
}) {
  const [goal, setGoal] = useState(stage.goal ?? "");
  const [text, setText] = useState(() => storedSteps(stage.steps).join("\n"));
  const ours = SUGGESTED_GUIDE[stage.key];
  const problem = goal.trim().length > MAX_GOAL ? `What the stage is for is too long: keep it under ${MAX_GOAL} characters.` : stepsProblem(text);
  return (
    <FormDialog open onOpenChange={(o) => { if (!o) onClose(); }} title={`What to do in "${stage.label}"`} isPending={saving}
      onSubmit={(f) => { if (problem) toast.error(problem); else onSave({ goal: String(f.get("goal") ?? "").trim(), steps: typedSteps(String(f.get("steps") ?? "")) }); }}>
      <p className="text-sm text-muted-foreground">Everybody sees this on a deal in this stage, and ticks the steps off as they go.</p>
      <Field name="goal" label="What this stage is for" placeholder="e.g. Show it working on their own case" value={goal} onChange={(e) => setGoal(e.target.value)} />
      <TextareaField name="steps" label="Steps, one on each line" rows={6} value={text} onChange={(e) => setText(e.target.value)} />
      <p role={problem ? "alert" : undefined} className={problem ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
        {problem ?? `Up to ${MAX_STEPS}. A step you reword starts again as not done on the deals in this stage.`}
      </p>
      {ours && !goal.trim() && !text.trim() && (
        <Button type="button" size="sm" variant="outline" onClick={() => { setGoal(ours.goal); setText(ours.steps.join("\n")); }}>Start from our suggestion</Button>
      )}
    </FormDialog>
  );
}
