/**
 * A company's account plan (MissionForge review section 4, step 6): generated
 * from the records on a click, then the team's to edit. Each fact is public
 * (fine for the client to see) or internal; actions can become tasks; the
 * plan exports to Word, whole or for the client.
 */
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { trpc } from "@/lib/trpc";
import { useFormFrom } from "@/hooks/useFormFrom";
import { useUnsavedChangesGuard } from "@/lib/leaveGuard";
import { invalidateTaskReads } from "@/lib/entityCache";
import { downloadAccountPlanDocx, type PlanForExport } from "@/lib/accountPlanDocx";
import { CheckSquare, FileText, Plus, Sparkles, X } from "lucide-react";
import { toast } from "sonner";

type Plan = Omit<PlanForExport, "actions"> & { actions: Array<{ title: string; dueInDays: number | null; taskId: number | null }> };
const EMPTY: Plan = { summary: "", objectives: [], stakeholders: [], facts: [], risks: [], actions: [] };

function ListEditor({ label, items, onChange, max }: { label: string; items: string[]; onChange: (v: string[]) => void; max: number }) {
  return (
    <div>
      <p className="text-xs font-semibold text-foreground">{label}</p>
      <ul className="mt-1 space-y-1">
        {items.map((v, i) => (
          <li key={i} className="flex items-center gap-1">
            <Input aria-label={`${label} ${i + 1}`} value={v} maxLength={400} className="h-7 text-xs" onChange={(e) => onChange(items.map((x, j) => (j === i ? e.target.value : x)))} />
            <Button size="icon" variant="ghost" className="size-7" aria-label={`Remove ${label} ${i + 1}`} onClick={() => onChange(items.filter((_, j) => j !== i))}><X className="size-3.5" /></Button>
          </li>
        ))}
      </ul>
      {items.length < max && <Button size="sm" variant="ghost" className="mt-1 h-7 gap-1 text-xs" onClick={() => onChange([...items, ""])}><Plus className="size-3" /> Add</Button>}
    </div>
  );
}

export function AccountPlanPanel({ accountId, companyName }: { accountId: number; companyName: string }) {
  const utils = trpc.useUtils();
  const { data, isLoading } = trpc.accountPlans.get.useQuery({ accountId });
  const { form: plan, setForm, dirty, fill, saved, discard } = useFormFrom<Plan>(EMPTY, accountId);
  useUnsavedChangesGuard(dirty, "Your changes to this company's plan aren't saved yet. Leave without saving them?");
  const [picked, setPicked] = useState<number[]>([]);
  useEffect(() => { if (data !== undefined) fill((data?.content as Plan | undefined) ?? EMPTY); }, [data, fill]);
  useEffect(() => { setPicked([]); }, [accountId]);
  const edit = (p: Partial<Plan>) => setForm((x) => ({ ...x, ...p }));
  const refresh = () => utils.accountPlans.get.invalidate({ accountId });
  const generate = trpc.accountPlans.generate.useMutation({
    onSuccess: () => { toast.success("Plan written from the records"); refresh(); },
    onError: (e) => toast.error(e.message),
  });
  const save = trpc.accountPlans.save.useMutation({ onSuccess: () => { toast.success("Plan saved"); refresh(); }, onError: (e) => toast.error(e.message) });
  const toTasks = trpc.accountPlans.toTasks.useMutation({
    onSuccess: (d) => { toast.success(d.made ? `${d.made} ${d.made === 1 ? "task" : "tasks"} added` : "Those are already tasks"); setPicked([]); refresh(); invalidateTaskReads(utils); },
    onError: (e) => toast.error(e.message),
  });
  async function exportDocx(audience: "internal" | "client") {
    try { toast.success(`Downloaded ${await downloadAccountPlanDocx(companyName, plan, audience)}`); }
    catch (e) { toast.error(`Word export failed: ${(e as Error).message}`); }
  }

  if (isLoading) return <p className="text-xs text-muted-foreground">Loading…</p>;
  const has = !!data;
  return (
    <div className="space-y-3" data-account-plan={has ? "yes" : "none"}>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" className="gap-1.5" disabled={generate.isPending || dirty}
          title={dirty ? "Save or discard your edits first" : undefined}
          onClick={() => { if (!has || window.confirm("Write the plan again from the records? It replaces the current plan, edits included.")) generate.mutate({ accountId }); }}>
          <Sparkles className="size-3.5" /> {generate.isPending ? "Writing…" : has ? "Write it again" : "Write the plan"}
        </Button>
        {has && <>
          <Button size="sm" variant="ghost" className="gap-1" onClick={() => exportDocx("internal")}><FileText className="size-3.5" /> Word</Button>
          <Button size="sm" variant="ghost" className="gap-1" onClick={() => exportDocx("client")} title="Leaves out internal facts, stance and risks"><FileText className="size-3.5" /> Word, for the client</Button>
        </>}
        {data?.generatedAt && <span className="text-[11px] text-muted-foreground">Written {new Date(data.generatedAt).toLocaleDateString()}</span>}
      </div>
      {!has ? (
        <p className="text-xs text-muted-foreground">No plan yet. It is written from this company's people, deals, activity, meeting minutes, proposals and agreements; you edit it after.</p>
      ) : (
        <>
          <div>
            <p className="text-xs font-semibold text-foreground">Summary</p>
            <Textarea aria-label="Summary" value={plan.summary} rows={3} maxLength={2000} className="mt-1 text-xs" onChange={(e) => edit({ summary: e.target.value })} />
          </div>
          <ListEditor label="Objectives" items={plan.objectives} max={10} onChange={(objectives) => edit({ objectives })} />
          <div>
            <p className="text-xs font-semibold text-foreground">People</p>
            <ul className="mt-1 space-y-1">
              {plan.stakeholders.map((s, i) => (
                <li key={i} className="text-xs text-foreground"><span className="font-medium">{s.name}</span>{s.role && ` · ${s.role}`}{s.stance && <span className="text-muted-foreground"> · {s.stance}</span>}</li>
              ))}
            </ul>
          </div>
          <div>
            <p className="text-xs font-semibold text-foreground">Facts <span className="font-normal text-muted-foreground">(public ones go in the client's copy)</span></p>
            <ul className="mt-1 space-y-1">
              {plan.facts.map((f, i) => (
                <li key={i} className="flex items-center gap-1.5">
                  <button type="button" aria-label={`Fact ${i + 1} is ${f.visibility}; switch`} onClick={() => edit({ facts: plan.facts.map((x, j) => (j === i ? { ...x, visibility: x.visibility === "public" ? "internal" : "public" } : x)) })}
                    className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${f.visibility === "public" ? "bg-emerald-500/15 text-emerald-800 dark:text-emerald-400" : "bg-muted text-muted-foreground"}`}>
                    {f.visibility}
                  </button>
                  <Input aria-label={`Fact ${i + 1}`} value={f.text} maxLength={400} className="h-7 text-xs" onChange={(e) => edit({ facts: plan.facts.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)) })} />
                  <Button size="icon" variant="ghost" className="size-7" aria-label={`Remove fact ${i + 1}`} onClick={() => edit({ facts: plan.facts.filter((_, j) => j !== i) })}><X className="size-3.5" /></Button>
                </li>
              ))}
            </ul>
          </div>
          <ListEditor label="Risks" items={plan.risks} max={10} onChange={(risks) => edit({ risks })} />
          <div>
            <p className="text-xs font-semibold text-foreground">Next steps</p>
            <ul className="mt-1 space-y-1">
              {plan.actions.map((a, i) => (
                <li key={i} className="flex items-center gap-2 text-xs">
                  {a.taskId ? <CheckSquare className="size-3.5 text-emerald-500" aria-label="Already a task" /> : (
                    <input type="checkbox" aria-label={`Make "${a.title}" a task`} checked={picked.includes(i)} disabled={dirty}
                      onChange={(e) => setPicked((p) => (e.target.checked ? [...p, i] : p.filter((x) => x !== i)))} />
                  )}
                  <span className="text-foreground">{a.title}</span>
                  {a.dueInDays != null && <span className="text-muted-foreground">within {a.dueInDays} days</span>}
                </li>
              ))}
            </ul>
            {plan.actions.some((a) => !a.taskId) && (
              <Button size="sm" variant="outline" className="mt-1.5" disabled={!picked.length || dirty || toTasks.isPending} onClick={() => toTasks.mutate({ accountId, indexes: picked })}>
                {toTasks.isPending ? "Adding…" : "Make the ticked ones tasks"}
              </Button>
            )}
          </div>
          {dirty && (
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={discard}>Discard</Button>
              <Button size="sm" disabled={save.isPending} onClick={() => save.mutate({ accountId, content: { ...plan, objectives: plan.objectives.filter((x) => x.trim()), risks: plan.risks.filter((x) => x.trim()) } }, { onSuccess: () => saved(plan) })}>
                {save.isPending ? "Saving…" : "Save plan"}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
