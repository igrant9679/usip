/**
 * ListKit — the parts every list page is built from (layout step 5, owner
 * 2026-12-06: "proceed with step 5").
 *
 * The layout review found People already had the shape a list page should
 * have — a title row, filters on the left, one toolbar, a table, a bar of
 * actions that appears when rows are ticked, and a pager stuck under the
 * table — and every other list page had its own arrangement of the same
 * things. These are People's pieces, lifted out so the other pages draw the
 * same ones:
 *
 *   <ListPage accent={accent}>
 *     <ListPageHeader icon={Users} title="People" accent={accent} purpose="…">buttons</ListPageHeader>
 *     <ListViews …/>   (where the page has views: Saved | Net new, Campaigns | Archived)
 *     <div className="flex flex-1 min-h-0">
 *       <FilterRail …><FilterGroup …><CheckRow …/></FilterGroup></FilterRail>
 *       <section className={LIST_SECTION}>
 *         <ListToolbar …/>
 *         {ticked && <BulkBar count={n} onClear={…}>actions</BulkBar>}
 *         <SelectAllMatching …/>
 *         <div className={LIST_BODY}>{loading ? <ListLoading/> : error ? <ListError …/> : …table}</div>
 *         <ListPager …/>
 *       </section>
 *     </div>
 *   </ListPage>
 *
 * The filter counts use the page's accent through --list-accent, which
 * ListPage sets (People sets --people-accent, which it falls back to).
 */
import { accentText, ACCENT_VAR as ACCENT, accentFill, accentVarFill, accentVars } from "@/lib/accentFill";
import { useState, type CSSProperties, type ReactNode } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, Filter, Lock, Pin, PinOff, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { ResponsiveRail } from "@/components/usip/ResponsiveRail";
import { PageTitleRow } from "@/components/usip/PageTitleRow";
import { pageRange } from "@/lib/listPaging";
import { tabProps, tablistProps } from "@/lib/tabs";
import { cn } from "@/lib/utils";


/** The column beside the filter rail: toolbar, bars, results, pager. */
export const LIST_SECTION = "flex-1 min-w-0 flex flex-col min-h-0";
/** The scrolling results area under the toolbar. */
export const LIST_BODY = "flex-1 min-h-0 overflow-auto";

/** The page's frame: full height, and the accent the filter counts use. */
export function ListPage({ accent, tourId, children }: { accent: string; tourId?: string; children: ReactNode }) {
  return (
    <div data-tour-id={tourId} data-list-page className="flex flex-col h-full min-h-0" style={accentVars("list", accent)}>
      {children}
    </div>
  );
}

/**
 * The page header, as every page draws it since 2026-12-08 (PageTitleRow):
 * accent rule, icon, name, one line on what the page is for, the page's own
 * buttons on the right, and tabs under it when there are any. With a pageKey
 * the line is the description an admin saved for the page, when there is
 * one, and the header is the page's tour anchor (page-<key>).
 */
export function ListPageHeader({ icon: Icon, title, accent, purpose, pageKey, purposeTestId, tabs, children }: {
  icon: React.ComponentType<{ className?: string; style?: CSSProperties }>;
  title: string;
  accent: string;
  purpose?: ReactNode;
  pageKey?: string;
  purposeTestId?: string;
  tabs?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <PageTitleRow icon={<Icon className="size-4" />} title={title} accent={accent} description={purpose} pageKey={pageKey} descriptionTestId={purposeTestId} tabs={tabs}>
      {children}
    </PageTitleRow>
  );
}

/**
 * The view switcher under the title row, People's Saved | Net new: one row
 * of tabs, the chosen one in the accent with a rule under it, and a count
 * beside a label when there is one. `badge` is a count that wants attention
 * (waiting for review), drawn as a filled pill.
 */
export function ListViews<V extends string>({ label, views, value, onChange, accent }: {
  label: string;
  views: readonly { id: V; label: string; hint?: string; count?: number; badge?: number }[];
  value: V;
  onChange: (v: V) => void;
  accent: string;
}) {
  return (
    <div {...tablistProps(label)} className="shrink-0 border-b border-border px-4 flex items-center gap-1 bg-card/40 overflow-x-auto" data-list-views={label}>
      {views.map((t) => (
        <button {...tabProps(value === t.id)} key={t.id} type="button" title={t.hint} onClick={() => onChange(t.id)}
          className={cn("relative px-3 py-2 text-[13px] whitespace-nowrap transition-colors", value === t.id ? "font-semibold" : "text-muted-foreground hover:text-foreground")}
          style={value === t.id ? { color: accentText(accent) } : undefined}>
          <span className="inline-flex items-center gap-1.5">
            {t.label}
            {t.count != null && t.count > 0 && <span className="text-[11px] font-normal tabular-nums text-muted-foreground">{t.count.toLocaleString()}</span>}
            {t.badge != null && t.badge > 0 && (
              <span className="text-[10px] font-semibold px-1 py-0.5 rounded-full tabular-nums" style={accentFill(accent)}>{t.badge}</span>
            )}
          </span>
          {value === t.id && <span className="absolute inset-x-2 bottom-0 h-0.5 rounded-full" style={{ backgroundColor: accent }} />}
        </button>
      ))}
    </div>
  );
}

/* ─────────────────────────── filter rail ──────────────────────────────── */

/**
 * The filter column: People's width and look, the same column in a sheet on
 * a phone (ResponsiveRail), an optional row of figures at the top, the
 * groups in a scrolling middle, and Clear all at the foot.
 */
export function FilterRail({ open, onOpenChange, stats, accent, activeCount, onClearAll, children }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  stats?: { label: string; value: ReactNode }[];
  accent?: string;
  activeCount: number;
  onClearAll: () => void;
  children: ReactNode;
}) {
  return (
    <ResponsiveRail title="Filters" open={open} onOpenChange={onOpenChange} className="w-72 shrink-0 border-r border-border flex-col min-h-0 bg-card/30">
      {stats && stats.length > 0 && (
        <div className="grid gap-px bg-border/60 shrink-0" style={{ gridTemplateColumns: `repeat(${stats.length <= 3 ? stats.length : 2}, minmax(0, 1fr))` }} data-list-stats>
          {stats.map((s) => (
            <div key={s.label} className="bg-card px-2 py-1.5 text-center" style={accent ? { backgroundImage: `linear-gradient(180deg, ${accent}1f, transparent)` } : undefined}>
              <div className="text-[13px] font-bold tabular-nums" style={{ color: accentText(accent ?? ACCENT) }}>{s.value}</div>
              <div className="text-[10px] uppercase tracking-wide text-muted-foreground">{s.label}</div>
            </div>
          ))}
        </div>
      )}
      <div className="flex-1 min-h-0 overflow-y-auto">{children}</div>
      <div className="shrink-0 border-t border-border flex items-center px-3 py-2 bg-card">
        <button type="button" onClick={onClearAll} disabled={!activeCount} className="text-xs text-muted-foreground hover:text-foreground disabled:opacity-40 inline-flex items-center gap-1">
          <X className="size-3.5" /> Clear all{activeCount ? ` (${activeCount})` : ""}
        </button>
      </div>
    </ResponsiveRail>
  );
}

/** A single collapsible filter group in the left rail; pinnable where the page keeps pins. */
export function FilterGroup({
  id,
  label,
  icon: Icon,
  count,
  open,
  pinned,
  locked,
  onToggle,
  onPin,
  children,
}: {
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  count?: number;
  open: boolean;
  pinned?: boolean;
  locked?: boolean;
  onToggle: (id: string) => void;
  onPin?: (id: string) => void;
  children?: ReactNode;
}) {
  return (
    <div className="border-b border-border/60" data-filter-group={id}>
      <div className="group/grp flex items-center gap-1.5 px-3 py-1.5">
        <button
          type="button"
          onClick={() => !locked && onToggle(id)}
          className="flex flex-1 items-center gap-2 text-[13px] font-medium text-foreground min-w-0"
          aria-expanded={open}
        >
          <Icon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate text-left">{label}</span>
          {count ? (
            <span
              className="ml-0.5 inline-flex items-center justify-center rounded-full text-[10px] font-semibold size-4 shrink-0"
              style={accentVarFill}
            >
              {count}
            </span>
          ) : null}
        </button>
        {locked ? (
          <Lock className="size-3.5 shrink-0 text-muted-foreground/70" />
        ) : (
          <>
            {onPin && (
              <button
                type="button"
                onClick={() => onPin(id)}
                title={pinned ? "Unpin filter" : "Pin filter"}
                className={cn(
                  "shrink-0 p-0.5 rounded text-muted-foreground hover:text-foreground transition-opacity",
                  pinned ? "opacity-100 text-foreground" : "opacity-0 group-hover/grp:opacity-100",
                )}
              >
                {pinned ? <Pin className="size-3.5" /> : <PinOff className="size-3.5" />}
              </button>
            )}
            <button
              type="button"
              onClick={() => onToggle(id)}
              className="shrink-0 p-0.5 text-muted-foreground hover:text-foreground"
              aria-label={open ? "Collapse" : "Expand"}
            >
              <ChevronDown className={cn("size-4 transition-transform", !open && "-rotate-90")} />
            </button>
          </>
        )}
      </div>
      {open && !locked && children && <div className="px-3 pb-2 pt-0 space-y-1.5">{children}</div>}
    </div>
  );
}

/** A labelled checkbox row inside a filter group. */
export function CheckRow({ checked, onChange, label, hint }: { checked: boolean; onChange: () => void; label: string; hint?: string }) {
  return (
    <label className="flex items-center gap-2 cursor-pointer text-[13px] text-foreground py-0.5">
      <Checkbox checked={checked} onCheckedChange={onChange} className="size-3.5" />
      <span className="flex-1 truncate" title={label}>{label}</span>
      {hint && <span className="text-[11px] text-muted-foreground tabular-nums">{hint}</span>}
    </label>
  );
}

/** One choice of several (Any / Good or better / …) as check rows. */
export function ChoiceRows<V extends string>({ value, options, onChange }: { value: V; options: readonly (readonly [V, string])[]; onChange: (v: V) => void }) {
  return (
    <>
      {options.map(([v, l]) => (
        <CheckRow key={v || "any"} checked={value === v} onChange={() => onChange(v)} label={l} />
      ))}
    </>
  );
}

/** A facet's values with their counts, ticked to filter; a search box once there are more than six. */
export function FacetList({ options, selected, onToggle, empty, labelOf }: {
  options: [string, number][];
  selected: Set<string>;
  onToggle: (v: string) => void;
  empty: string;
  labelOf?: (v: string) => string;
}) {
  const [q, setQ] = useState("");
  if (!options.length) return <p className="text-xs text-muted-foreground">{empty}</p>;
  const label = (v: string) => (labelOf ? labelOf(v) : v);
  const filtered = q ? options.filter(([v]) => label(v).toLowerCase().includes(q.toLowerCase())) : options;
  return (
    <div className="space-y-1.5">
      {options.length > 6 && <Input aria-label="Filter options" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter…" className="h-7 text-[13px]" />}
      <div className="max-h-44 overflow-y-auto space-y-0.5 pr-0.5">
        {filtered.map(([v, c]) => (
          <CheckRow key={v} checked={selected.has(v)} onChange={() => onToggle(v)} label={label(v)} hint={c > 0 ? String(c) : undefined} />
        ))}
      </div>
    </div>
  );
}

/* ─────────────────────────── toolbar and bars ─────────────────────────── */

/**
 * The row above the table: show or hide the filters (on a phone, open them),
 * the search box, then the page's own controls (sort, views) on the right.
 */
export function ListToolbar({ phone, filtersHidden, onFilters, activeCount, search, onSearch, searchLabel, children }: {
  phone: boolean;
  filtersHidden: boolean;
  onFilters: () => void;
  activeCount: number;
  /** Left out where the list has no search on the server. */
  search?: string;
  onSearch?: (v: string) => void;
  searchLabel?: string;
  children?: ReactNode;
}) {
  return (
    <div className="shrink-0 border-b border-border px-3 py-1.5 flex items-center gap-1.5 flex-wrap bg-card/40 [&_button]:h-7" data-list-toolbar>
      <Button variant="ghost" size="sm" className="gap-1.5" onClick={onFilters}>
        <Filter className="size-4" /> {phone ? "Filters" : `${filtersHidden ? "Show" : "Hide"} filters`}{activeCount ? ` (${activeCount})` : ""}
      </Button>
      {onSearch && (
        <div className="flex items-center gap-2 px-2.5 h-7 rounded-md border bg-background text-sm min-w-44 flex-1 max-w-xs">
          <Search className="size-4 text-muted-foreground shrink-0" />
          <input aria-label={searchLabel} value={search ?? ""} onChange={(e) => onSearch(e.target.value)} className="bg-transparent outline-none flex-1 min-w-0 text-[13px]" placeholder={searchLabel} />
          {search && <button type="button" aria-label="Clear search" onClick={() => onSearch("")}><X className="size-3.5 text-muted-foreground" /></button>}
        </div>
      )}
      <div className="flex-1" />
      {children}
    </div>
  );
}

/**
 * The bar of actions that appears when rows are ticked, as on People: Clear
 * N selected, a divider, then the page's actions. One row that scrolls
 * sideways rather than wrapping.
 */
export function BulkBar({ count, onClear, children }: { count: number; onClear: () => void; children?: ReactNode }) {
  return (
    <div className="shrink-0 border-b border-border bg-card px-3 py-1.5 flex items-center gap-0.5 flex-nowrap overflow-x-auto min-w-0 [&_button]:h-8 [&_button]:shrink-0 [&_button]:whitespace-nowrap [&_button]:text-[13px]" data-bulk-bar>
      <Button variant="ghost" size="sm" className="gap-1.5" onClick={onClear}>
        <X className="size-3.5" /> Clear {count.toLocaleString()} selected
      </Button>
      <span className="mx-1 h-5 w-px bg-border shrink-0" />
      {children}
    </div>
  );
}

/**
 * "Select all N matching" (audit 2026-10-20, F30): offered once the whole
 * page is ticked and more match than the page shows; once taken, says so and
 * offers to clear. `scope` finishes "…matching ___ are selected".
 */
export function SelectAllMatching({ matchingAll, pageAllTicked, pageCount, total, noun, scope, onSelectAll, onClear }: {
  matchingAll: boolean;
  pageAllTicked: boolean;
  pageCount: number;
  total: number;
  noun: string;
  scope: string;
  onSelectAll: () => void;
  onClear: () => void;
}) {
  if (!matchingAll && !(pageAllTicked && total > pageCount)) return null;
  return (
    <div className="shrink-0 border-b border-border bg-muted/40 px-3 py-1.5 text-center text-xs" role="status">
      {matchingAll ? (
        <>
          All <strong>{total.toLocaleString()}</strong> {noun} matching {scope} are selected.{" "}
          <button type="button" className="font-medium underline underline-offset-2" onClick={onClear}>Clear the selection</button>
        </>
      ) : (
        <>
          All {pageCount} {noun} on this page are selected.{" "}
          <button type="button" className="font-medium underline underline-offset-2" onClick={onSelectAll}>Select all {total.toLocaleString()} matching</button>
        </>
      )}
    </div>
  );
}

/* ─────────────────────────────── states ───────────────────────────────── */

export function ListLoading() {
  return (
    <div className="p-3 space-y-2" aria-busy="true">
      {Array.from({ length: 8 }).map((_, i) => <div key={i} className="h-12 rounded-md bg-muted/50 animate-pulse" />)}
    </div>
  );
}

export function ListError({ noun, message, onRetry }: { noun: string; message: string; onRetry: () => void }) {
  return (
    <div className="text-center py-20 px-4" role="alert">
      <p className="text-sm text-muted-foreground">Couldn’t load {noun}. {message}</p>
      <Button variant="outline" size="sm" className="mt-3" onClick={onRetry}>Retry</Button>
    </div>
  );
}

/** Nothing to show: no rows yet, or none matching the filters (the page says which). */
export function ListEmpty({ icon: Icon, title, body, children }: { icon: React.ComponentType<{ className?: string }>; title: string; body?: ReactNode; children?: ReactNode }) {
  return (
    <div className="text-center py-20 px-4">
      <div className="mx-auto size-12 rounded-full bg-secondary flex items-center justify-center mb-3"><Icon className="size-5 text-muted-foreground" /></div>
      <h3 className="text-sm font-semibold">{title}</h3>
      {body && <p className="text-sm text-muted-foreground mt-1">{body}</p>}
      {children}
    </div>
  );
}

/* ─────────────────────────────── table ────────────────────────────────── */

/** The table, dimmed while the next page loads over the last. */
export function ListTable({ busy, children }: { busy?: boolean; children: ReactNode }) {
  return (
    <table className={cn("w-full text-sm transition-opacity", busy && "opacity-60")} aria-busy={busy}>
      {children}
    </table>
  );
}

/** The sticky header row, with the tick-all box first on a list whose rows can be ticked. */
export function ListHead({ allTicked, onTickAll, children }: { allTicked?: boolean; onTickAll?: () => void; children: ReactNode }) {
  return (
    <thead className="sticky top-0 z-10 bg-card border-b border-border">
      <tr className="text-left text-[11px] uppercase tracking-wide text-muted-foreground">
        {onTickAll && <th className="w-10 px-3 py-1.5"><Checkbox aria-label="Select all on this page" checked={!!allTicked} onCheckedChange={onTickAll} className="size-3.5" /></th>}
        {children}
      </tr>
    </thead>
  );
}

export const LIST_TH = "px-2 py-1.5 font-medium";
export const LIST_TD = "px-2 py-1.5";
export const LIST_ROW = "group/row border-b border-border/60 hover:bg-muted/50 cursor-pointer";

/**
 * A row's buttons stay at the right edge while the columns scroll under them
 * (2027-01-01). Campaigns was 1,100 px wide in a 750 px space, so Activate,
 * Archive and Delete were out of sight with nothing to say so. Keep them few:
 * the one action used most, and the rest in a "⋯" menu. Needs the solid
 * background of what it lies on, `bg-card` in a card.
 */
export const PINNED_ACTIONS = "sticky right-0 z-[1] border-l border-border/60 whitespace-nowrap text-right";
export const LIST_ACTIONS_TH = cn(LIST_TH, PINNED_ACTIONS, "bg-card");
/** As solid as the page, and as grey as the row under the pointer. */
export const LIST_ACTIONS_TD = cn(LIST_TD, PINNED_ACTIONS, "bg-background group-hover/row:bg-[color-mix(in_srgb,var(--muted)_50%,var(--background))]");

/** A row's tick box; a click on it does not open the row. */
export function ListTickCell({ label, checked, onChange }: { label: string; checked: boolean; onChange: () => void }) {
  return (
    <td className="px-3 py-1.5" onClick={(e) => e.stopPropagation()}>
      <Checkbox aria-label={label} checked={checked} onCheckedChange={onChange} className="size-3.5" />
    </td>
  );
}

/* ─────────────────────────────── pager ────────────────────────────────── */

/**
 * For a list read a page at a time with no count (the email log): Prev ·
 * Page N · Next, shown once there is more than one page.
 */
export function ListPagerMore({ page, hasMore, shown, onPage }: { page: number; hasMore: boolean; shown: number; onPage: (page: number) => void }) {
  if (page <= 1 && !hasMore) return null;
  return (
    <div className="shrink-0 flex h-10 items-center justify-between border-t border-border bg-card/40 px-3 text-xs" data-list-pager>
      <span className="text-muted-foreground tabular-nums">Page {page} · {shown} shown</span>
      <div className="flex items-center gap-1">
        <Button variant="outline" size="sm" className="h-7 gap-1 px-2 text-xs" disabled={page <= 1} onClick={() => onPage(Math.max(1, page - 1))}>
          <ChevronLeft className="size-3.5" /> Prev
        </Button>
        <Button variant="outline" size="sm" className="h-7 gap-1 px-2 text-xs" disabled={!hasMore} onClick={() => onPage(page + 1)}>
          Next <ChevronRight className="size-3.5" />
        </Button>
      </div>
    </div>
  );
}

/** Count on the left, Prev · page / pages · Next on the right, stuck under the table. */
export function ListPager({ page, totalPages, perPage, shown, total, onPage, note }: {
  page: number;
  totalPages: number;
  perPage: number;
  shown: number;
  total: number;
  onPage: (page: number) => void;
  note?: ReactNode;
}) {
  if (total <= 0) return null;
  const { start, end } = pageRange(page, perPage, shown, total);
  return (
    <div className="shrink-0 flex h-10 items-center justify-between border-t border-border bg-card/40 px-3 text-xs" data-list-pager>
      <span className="text-muted-foreground tabular-nums">
        {start} - {end} of {total.toLocaleString()}
        {note}
      </span>
      <div className="flex items-center gap-1">
        <Button variant="outline" size="sm" className="h-7 gap-1 px-2 text-xs" disabled={page <= 1} onClick={() => onPage(Math.max(1, page - 1))}>
          <ChevronLeft className="size-3.5" /> Prev
        </Button>
        <span className="min-w-12 text-center text-muted-foreground tabular-nums">{page} / {totalPages}</span>
        <Button variant="outline" size="sm" className="h-7 gap-1 px-2 text-xs" disabled={page >= totalPages} onClick={() => onPage(Math.min(totalPages, page + 1))}>
          Next <ChevronRight className="size-3.5" />
        </Button>
      </div>
    </div>
  );
}
