/**
 * DetailShell — the v2 detail-page vocabulary, shared (phase 5, 2026-09-02).
 *
 * Every v2 list page (People, Companies, Deals, Leads…) uses the compact,
 * accent-topped shell — and every detail page they opened (Prospect,
 * Lead, Opportunity, Account) still used the old banner header and
 * card-grid layout, so the design language flipped on nearly every click
 * (seams audit, cause 5). This file is the ONE definition of a v2 detail
 * page's header and sections; CompanyProfile is its reference design.
 *
 *   <DetailHeader back={{ href: "/v2/inbound/leads", label: "Leads" }} icon={…}
 *     title="Ada Lovelace" badges={…} meta={…} actions={…} />
 *   <DetailSection title="Profile">…</DetailSection>
 */
import type { ReactNode } from "react";
import { useLocation } from "wouter";
import { ArrowLeft } from "lucide-react";
import { useAccentColor } from "@/components/usip/Shell";
import { cn } from "@/lib/utils";
import { accentFill, accentText } from "@/lib/accentFill";

export function DetailHeader({
  back, icon, avatar, title, badges, meta, actions, tourId,
}: {
  back: { href: string; label: string };
  /** A lucide icon element — rendered in an accent tile when no avatar. */
  icon?: ReactNode;
  /** A ready avatar element (person / company) — wins over `icon`. */
  avatar?: ReactNode;
  title: string;
  badges?: ReactNode;
  /** One line of facts under the title: links, title, company, location. */
  meta?: ReactNode;
  actions?: ReactNode;
  tourId?: string;
}) {
  const accent = useAccentColor();
  const [, setLocation] = useLocation();
  return (
    <div className="relative shrink-0 border-b border-border bg-card/40 px-5 py-4" data-tour-id={tourId}>
      <span aria-hidden className="absolute inset-x-0 top-0 h-0.5" style={{ backgroundColor: accent }} />
      <button type="button" onClick={() => setLocation(back.href)} className="tap text-xs text-muted-foreground hover:text-foreground inline-flex items-center gap-1 mb-3">
        <ArrowLeft className="size-3.5" /> {back.label}
      </button>
      {/* On a phone the actions take their own row under the name (record
          phone sweep, 2026-12-08): beside it they kept their full width and
          squeezed the name to nothing and the facts to a 90px column. */}
      <div className="flex flex-col gap-3 md:flex-row md:items-start md:gap-4" data-detail-header-row="">
        <div className="flex items-start gap-4 min-w-0 flex-1">
          {avatar ?? (icon ? (
            <span className="shrink-0 size-12 rounded-xl flex items-center justify-center [&_svg]:size-6" style={{ backgroundColor: `${accent}1f`, color: accent }}>{icon}</span>
          ) : null)}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-xl font-semibold tracking-tight truncate max-w-full">{title}</h1>
              {badges}
            </div>
            {meta && <div className="mt-1 flex items-center gap-3 text-[13px] text-muted-foreground flex-wrap">{meta}</div>}
          </div>
        </div>
        {actions && <div className="flex items-center gap-2 flex-wrap md:shrink-0 md:justify-end">{actions}</div>}
      </div>
    </div>
  );
}

/** A titled panel — the uppercase-label section every v2 profile uses. */
export function DetailSection({ title, tag, action, children, className }: { title: string; tag?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn("rounded-lg border border-border p-4", className)}>
      <div className="flex items-center gap-2 mb-3">
        <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</div>
        {tag && <span className="text-[11px] text-muted-foreground">{tag}</span>}
        <div className="flex-1" />
        {action}
      </div>
      {children}
    </section>
  );
}

/** Label / value pair for a details grid. */
export function DetailFact({ icon: Icon, label, value }: { icon?: any; label: string; value: ReactNode }) {
  if (value == null || value === "") return null;
  return (
    <div className="min-w-0">
      <div className="text-[11px] text-muted-foreground flex items-center gap-1">{Icon ? <Icon className="size-3" /> : null}{label}</div>
      <div className="text-[13px] truncate">{value}</div>
    </div>
  );
}

/**
 * The CRM spine, as a stepper (phase 6): Prospect → Lead → Opportunity →
 * Customer. Rendered from the server-derived lifecycle so it can never
 * disagree with the data. Reached stages link to the record that proves it.
 */
export type LifecycleStage = "prospect" | "lead" | "opportunity" | "customer";
export function LifecycleStepper({ stage, hrefs }: { stage: LifecycleStage; hrefs?: Partial<Record<LifecycleStage, string>> }) {
  const accent = useAccentColor();
  const [, setLocation] = useLocation();
  const order: LifecycleStage[] = ["prospect", "lead", "opportunity", "customer"];
  const labels: Record<LifecycleStage, string> = { prospect: "Prospect", lead: "Lead", opportunity: "Opportunity", customer: "Customer" };
  const reached = order.indexOf(stage);
  return (
    <div className="inline-flex flex-wrap items-center gap-1" role="list" aria-label={`Lifecycle: ${labels[stage]}`} title={`This person is at the ${labels[stage]} stage`}>
      {order.map((s, i) => {
        const done = i <= reached;
        const href = hrefs?.[s];
        const cls = cn("text-[11px] font-medium rounded-full px-2 py-0.5 border transition-colors", done ? "border-transparent" : "text-muted-foreground border-border bg-transparent");
        const el = (
          <span key={s} role="listitem" className={cls} style={done ? (i === reached ? accentFill(accent) : { backgroundColor: `${accent}1f`, color: accentText(accent) }) : undefined}>
            {labels[s]}
          </span>
        );
        return (
          <span key={s} className="inline-flex items-center gap-1">
            {href && done ? <button type="button" onClick={() => setLocation(href)} className="contents">{el}</button> : el}
            {i < order.length - 1 && <span aria-hidden className="text-muted-foreground text-[10px]">›</span>}
          </span>
        );
      })}
    </div>
  );
}

/**
 * The record layout (layout step 5 part 3, 2026-12-07): one arrangement for
 * a person and a company. The facts sit in a column on the left, the
 * activity fills the centre, and the actions stay in the DetailHeader above.
 * On a wide screen each column scrolls on its own; narrower, the facts stack
 * above the activity and the page scrolls as one.
 *
 *   <DetailHeader … actions={…} />
 *   <RecordLayout factsLabel="About Ada" facts={<DetailSection title="Contact">…</DetailSection>}>
 *     <EntityDetailTabs … />
 *   </RecordLayout>
 */
export function RecordLayout({ facts, factsLabel, children }: { facts: ReactNode; factsLabel: string; children: ReactNode }) {
  return (
    <div data-record-layout className="flex-1 min-h-0 overflow-y-auto lg:overflow-hidden lg:grid lg:grid-cols-[minmax(280px,340px)_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)]">
      <aside aria-label={factsLabel} data-record-facts className="space-y-4 p-4 border-b border-border lg:border-b-0 lg:border-r lg:overflow-y-auto lg:min-h-0">
        {facts}
      </aside>
      <div data-record-main className="min-w-0 p-5 lg:overflow-y-auto lg:min-h-0">
        {children}
      </div>
    </div>
  );
}

/** The scrolling body under a DetailHeader. */
export function DetailBody({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("flex-1 min-h-0 overflow-y-auto p-5 space-y-5", className)}>{children}</div>;
}
