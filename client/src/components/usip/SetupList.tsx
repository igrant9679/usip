/**
 * The card a set-up list is drawn in: how far along it is, each step with why
 * and the way in, and Hide. An admin's list for the workspace (SetupChecklist)
 * and a new member's own (MyFirstSteps).
 */
import type { ComponentType, ReactNode } from "react";
import { Link } from "wouter";
import { CheckCircle2, ChevronRight, Circle } from "lucide-react";
import { useAccentColor } from "@/components/usip/Shell";

export type ListStep = { key: string; title: string; why: string; href: string; action: string };

export function SetupList({ name, title, icon: Icon, steps, isDone, onHide, children }: {
  /** In the markup, so that the two are told apart: data-setup-checklist="workspace". */
  name: string;
  title: string;
  icon: ComponentType<{ className?: string }>;
  steps: readonly ListStep[];
  isDone: (key: string) => boolean;
  onHide: () => void;
  children?: ReactNode;
}) {
  const accent = useAccentColor();
  const total = steps.length, done = steps.filter((s) => isDone(s.key)).length;
  return (
    <section aria-label={title} data-setup-checklist={name} className="rounded-xl border bg-card p-4 space-y-3">
      <div className="flex items-center gap-2 flex-wrap">
        <span className="size-7 rounded-lg flex items-center justify-center shrink-0" style={{ backgroundColor: `${accent}1f`, color: accent }}>
          <Icon className="size-4" />
        </span>
        <h2 className="text-sm font-semibold text-foreground">{title}</h2>
        <span className="text-xs text-muted-foreground tabular-nums">{done} of {total} done</span>
        <div className="flex-1" />
        <button type="button" onClick={onHide} className="text-xs text-muted-foreground hover:text-foreground hover:underline">Hide</button>
      </div>
      <div className="h-1.5 rounded-full bg-muted overflow-hidden" role="progressbar" aria-label="Setup progress" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
        <div className="h-full rounded-full transition-all" style={{ width: `${(done / total) * 100}%`, backgroundColor: accent }} />
      </div>
      {children}
      <ol className="divide-y divide-border/60">
        {steps.map((s, i) => {
          const ticked = isDone(s.key);
          return (
            <li key={s.key} data-setup-step={s.key} data-done={ticked ? "true" : "false"} className="flex flex-wrap items-start gap-x-3 gap-y-1.5 py-2.5 sm:flex-nowrap">
              {ticked
                ? <CheckCircle2 className="size-5 shrink-0 mt-0.5 text-emerald-600" aria-label="Done" />
                : <Circle className="size-5 shrink-0 mt-0.5 text-muted-foreground/60" aria-label="Not done" />}
              <div className="min-w-0 flex-1">
                <div className={ticked ? "text-sm text-muted-foreground line-through" : "text-sm font-medium text-foreground"}>
                  {i + 1}. {s.title}
                </div>
                {!ticked && <div className="text-xs text-muted-foreground mt-0.5">{s.why}</div>}
              </div>
              {!ticked && (
                /* On a phone the way in goes below its sentence, which it squeezed. */
                <Link href={s.href} className="ml-8 basis-full shrink-0 sm:ml-0 sm:basis-auto inline-flex items-center gap-1 text-xs font-medium hover:underline mt-0.5" style={{ color: `color-mix(in srgb, ${accent} 60%, var(--foreground))` }}>
                  {s.action} <ChevronRight className="size-3" />
                </Link>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
