/**
 * Owner, 2026-12-08: empty states with one next step, and empty widgets that
 * shrink.
 *
 * Home's Pipeline view was mostly blank: a flat $0 revenue chart 260px tall,
 * "No closed deals yet" in a box sized for a donut, "No open pipeline data"
 * in one sized for a bar chart. The Pipeline board with no deals was a row of
 * empty columns each 60% of the window tall. Now an empty widget is a short
 * EmptyNote with one step, and the empty board is one prompt over short
 * columns.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

describe("EmptyNote: small, with one step", () => {
  const shell = read("client/src/components/usip/Shell.tsx");
  const note = shell.slice(shell.indexOf("export function EmptyNote("), shell.indexOf("/** Skeleton placeholder"));

  it("is compact and offers a link or a button, never both", () => {
    expect(note).toContain('"flex flex-col items-center text-center py-6 px-4"');
    expect(note).toContain("const step = actionLabel && (actionHref || onAction);");
    expect(note).toMatch(/\{step && \(actionHref\s+\? <Link href=\{actionHref\}[\s\S]*: <button type="button" onClick=\{onAction\}/);
  });
});

describe("Home's Pipeline view", () => {
  const dash = read("client/src/pages/usip/Dashboard.tsx");

  it("a revenue chart with nothing won or forecast is a note, not a flat line", () => {
    expect(dash).toContain("const chartEmpty = (chartData ?? []).every((d: any) => !Number(d.revenue) && !Number(d.forecast));");
    const at = dash.indexOf(") : chartEmpty ? (");
    expect(at).toBeGreaterThan(-1);
    const branch = dash.slice(at, dash.indexOf("<ResponsiveContainer", at));
    expect(branch).toContain('<EmptyNote icon={TrendingUp} title="No revenue yet"');
    expect(branch).toContain('actionHref="/pipeline"');
  });

  it("the other empty widgets are notes with a step", () => {
    expect(dash).toContain('<EmptyNote icon={Target} title="No closed deals yet"');
    expect(dash).toContain('<EmptyNote icon={Zap} title="No open deals" description="Each open deal is counted under its stage." actionLabel="Add a deal" actionHref="/pipeline?new=1" />');
    expect(dash).toContain('<EmptyNote icon={Briefcase} title="No deals yet" actionLabel="Add a deal" actionHref="/pipeline?new=1" />');
    for (const old of ["No open pipeline data.", '"text-sm text-muted-foreground py-8">No closed deals yet.', "No opportunities yet."]) {
      expect(dash, old).not.toContain(old);
    }
  });
});

describe("Analytics", () => {
  const a = read("client/src/pages/usip/AnalyticsV2.tsx");
  it("its empty funnel, stages and reps are notes", () => {
    expect(a).toContain('title="No campaign prospects yet"');
    expect(a).toContain('actionHref="/are/campaigns?new=1"');
    expect(a).toContain('<EmptyNote icon={Trophy} title="No open deals"');
    expect(a).not.toContain("No open pipeline.</div>");
  });
});

describe("the Pipeline board", () => {
  const p = read("client/src/pages/usip/Pipeline.tsx");

  it("with no deal anywhere: one prompt, and short columns", () => {
    expect(p).toContain("STAGES.every((s) => (totalsByStage.get(s.id)?.count ?? 0) === 0 && (grouped[s.id]?.length ?? 0) === 0)");
    expect(p).toContain('const columnHeight = boardEmpty ? "min-h-24" : "min-h-[60vh]";');
    expect(p).not.toContain('space-y-2 min-h-[60vh]"');
    expect((p.match(/\$\{columnHeight\}/g) ?? []).length).toBe(2);
    expect(p).toContain('title="No deals yet" description="A deal shows here when you add one or convert a qualified lead." actionLabel="New opportunity" onAction={() => setAddOpen(true)}');
  });

  it("filtered to nothing, the step clears the filters instead", () => {
    expect(p).toContain("const filtered = !!ownerUserId || !!closeParam;");
    expect(p).toContain('title="No deals match these filters" actionLabel="Clear the filters"');
  });

  it("?new=1 opens New opportunity once and leaves the address", () => {
    expect(p).toContain('const [newParam, setNewParam] = useUrlState("new", urlParam.string());');
    expect(p).toMatch(/if \(newParam !== "1"\) return;\s+setAddOpen\(true\);\s+setNewParam\(""\);/);
  });
});
