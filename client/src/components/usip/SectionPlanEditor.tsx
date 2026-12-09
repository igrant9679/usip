/**
 * Edit a list of proposal sections (templates, proposals step 1): each
 * section's name, what the AI should write in it, about how long, and what
 * else it reads. Used by a template on the Proposal library page and by a
 * proposal's own Sections dialog. Keys stay with their section when it is
 * renamed or moved, so text already written stays where it was.
 */
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import {
  MAX_PLAN_SECTIONS, SECTION_USES, SECTION_USE_LABELS, sectionKeyFor,
  type ProposalSectionDef, type SectionUse,
} from "@shared/proposalSections";

export function SectionPlanEditor({ value, onChange, lockedKeys }: {
  value: ProposalSectionDef[];
  onChange: (next: ProposalSectionDef[]) => void;
  /** Sections that have text: they can be renamed and moved, not removed. */
  lockedKeys?: Set<string>;
}) {
  const set = (i: number, patch: Partial<ProposalSectionDef>) => onChange(value.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= value.length) return;
    const next = [...value];
    [next[i], next[j]] = [next[j], next[i]];
    onChange(next);
  };
  const toggleUse = (i: number, u: SectionUse) => {
    const cur = new Set(value[i].uses ?? []);
    if (cur.has(u)) cur.delete(u); else cur.add(u);
    set(i, { uses: SECTION_USES.filter((x) => cur.has(x)) });
  };
  const add = () => onChange([
    ...value,
    { key: sectionKeyFor("New section", value.map((s) => s.key)), label: "New section", instruction: "", targetWords: 250 },
  ]);

  return (
    <div className="space-y-3" data-section-plan-editor="">
      <ol className="space-y-3">
        {value.map((s, i) => {
          const locked = lockedKeys?.has(s.key) ?? false;
          return (
            <li key={s.key} className="rounded-xl border bg-card p-3 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs tabular-nums text-muted-foreground w-5">{i + 1}.</span>
                <Input aria-label={`Section ${i + 1} name`} value={s.label} maxLength={120}
                  onChange={(e) => set(i, { label: e.target.value })} className="h-9 flex-1 min-w-[10rem]" />
                <label className="flex items-center gap-1 text-xs text-muted-foreground">
                  about
                  <Input aria-label={`Section ${i + 1} length in words`} type="number" min={50} max={3000} step={50}
                    value={s.targetWords} onChange={(e) => set(i, { targetWords: Number(e.target.value) || 250 })} className="h-9 w-20" />
                  words
                </label>
                <div className="flex items-center">
                  <Button type="button" size="sm" variant="ghost" className="tap" aria-label={`Move ${s.label} up`} disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp className="size-3.5" /></Button>
                  <Button type="button" size="sm" variant="ghost" className="tap" aria-label={`Move ${s.label} down`} disabled={i === value.length - 1} onClick={() => move(i, 1)}><ArrowDown className="size-3.5" /></Button>
                  <Button type="button" size="sm" variant="ghost" className="tap" aria-label={`Remove ${s.label}`}
                    title={locked ? "This section has text. Clear it before removing the section." : undefined}
                    disabled={locked || value.length <= 1} onClick={() => onChange(value.filter((_, j) => j !== i))}><Trash2 className="size-3.5" /></Button>
                </div>
              </div>
              <Textarea aria-label={`What the AI should write in ${s.label}`} rows={2} maxLength={2000} value={s.instruction}
                placeholder="What this section must do, e.g. Show how each phase meets a requirement, with what the client gets from it."
                onChange={(e) => set(i, { instruction: e.target.value })} className="text-sm" />
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span>Also reads:</span>
                {SECTION_USES.map((u) => (
                  <label key={u} className="inline-flex items-center gap-1">
                    <input type="checkbox" checked={(s.uses ?? []).includes(u)} onChange={() => toggleUse(i, u)} />
                    {SECTION_USE_LABELS[u]}
                  </label>
                ))}
              </div>
            </li>
          );
        })}
      </ol>
      <Button type="button" size="sm" variant="outline" onClick={add} disabled={value.length >= MAX_PLAN_SECTIONS}>
        <Plus className="size-3.5" /> Add section
      </Button>
    </div>
  );
}
