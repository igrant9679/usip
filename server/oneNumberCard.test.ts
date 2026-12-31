/**
 * Owner, 2026-12-08: one number-card component in two sizes.
 *
 * There were at least five designs for a labelled figure: StatCard (an
 * accent edge and a monospace figure), Home's goal cards (a sentence-case
 * label, an icon box, a change line that wrapped into its hint), the funnel
 * boxes, Pipeline's plain cards, Analytics' left-edge cards and the Email
 * cards with an icon box and no edge. Now StatCard is the one card, "sm" or
 * "md", and the others draw it.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith(".tsx") ? [p] : [];
  });
}

const shell = read("client/src/components/usip/Shell.tsx");
const card = shell.slice(shell.indexOf("export function StatCard("), shell.indexOf("export function EmptyState("));

describe("the one number card", () => {
  it("has two sizes, an optional icon, a colour of its own and a footer", () => {
    expect(card).toContain('size = "md"');
    expect(card).toContain('size?: "sm" | "md";');
    expect(card).toContain('size === "sm" ? "p-3" : "p-4"');
    expect(card).toContain('size === "sm" ? "text-xl" : "text-xl @[14rem]:text-2xl"');
    expect(card).toContain("const c = color ?? accent;");
    expect(card).toContain("{footer && <div className=\"mt-2\">{footer}</div>}");
    expect(card).toContain("data-stat-card={size}");
  });

  it("the figure is the app's type, not monospace, and nothing in the card wraps by accident", () => {
    expect(card).not.toContain("font-mono");
    expect(card).toContain("font-semibold tabular-nums tracking-tight mt-1 truncate");
    // From 640 px the label truncates with the full text on hover; the hint too, unless
    // asked to wrap. A phone has no hover, so there both wrap.
    expect(card).toContain('sm:truncate sm:leading-normal sm:tracking-wider" title={label}>{label}</div>');
    expect(card).toContain('hintWrap ? "leading-snug" : "break-words leading-snug sm:truncate sm:leading-normal"');
    // The card is its own container, so the figure grows with the card, not the window.
    expect(card).toContain('"@container rounded-xl border bg-card min-w-0 overflow-hidden"');
  });
});

describe("the other designs draw it", () => {
  it("Analytics: no local card, ten small StatCards", () => {
    const a = read("client/src/pages/usip/AnalyticsV2.tsx");
    expect(a).not.toMatch(/const Stat = \(/);
    expect((a.match(/<StatCard size="sm"/g) ?? []).length).toBe(10);
  });

  it("Pipeline's header numbers and Home's funnel boxes", () => {
    expect(read("client/src/pages/usip/Pipeline.tsx")).toContain('<StatCard key={c.label} size="sm" label={c.label} value={c.value} />');
    const dash = read("client/src/pages/usip/Dashboard.tsx");
    expect(dash).toContain('<StatCard size="sm" label={s.label} value={(s.count ?? 0).toLocaleString()} />');
  });

  it("Home's goal cards: the change and the goal are the footer, the hint its own line", () => {
    const dash = read("client/src/pages/usip/Dashboard.tsx");
    const mb = dash.slice(dash.indexOf("function MBStatCard("), dash.indexOf("/* ─── Custom tooltips"));
    expect(mb).toContain("<StatCard");
    expect(mb).toContain("hint={hint}");
    expect(mb).toContain("footer={<>");
    expect(mb).toContain("<GoalBar");
    expect(mb).not.toContain('className="rounded-xl border bg-card p-5');
  });

  it("the Email cards and Data health's cards", () => {
    const em = read("client/src/pages/usip/EmailAnalytics.tsx");
    expect(em).not.toContain("KpiCard");
    expect((em.match(/<StatCard\n/g) ?? []).length).toBe(5);
    const dh = read("client/src/pages/usip/DataHealth.tsx");
    const metric = dh.slice(dh.indexOf("function MetricCard("), dh.indexOf("function FieldCoverageBar("));
    expect(metric).toContain("<StatCard");
    expect(metric).not.toContain("rounded-xl border p-4");
  });

  it("no page defines a number card of its own again", () => {
    const offenders = walk(join(ROOT, "client/src/pages")).filter((f) =>
      /function KpiCard\(|const Stat = \(\{ label, value/.test(readFileSync(f, "utf8")),
    );
    expect(offenders.map((f) => f.slice(ROOT.length + 1))).toEqual([]);
  });
});
