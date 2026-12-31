/**
 * A page's wide columns go by the room it has, not by the window (2026-12-31).
 *
 * Elsie's pane sits beside the page from 1280 px on and takes 320 of it, and
 * "extra wide" layouts started at that same 1280: Home's five number cards were
 * 120 px each, with their names cut to "PIPELIN…". A page is now a container of
 * its own (`@container/page`), and its wide columns ask that.
 */
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (f: string) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");
function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(`${dir}/${e.name}`) : e.name.endsWith(".tsx") ? [`${dir}/${e.name}`] : []);
}
const PAGES = [...files("client/src/pages"), ...files("client/src/components/usip")];
/** Columns that start with an extra-wide window. `@2xl:` and `@5xl/page:` ask a container, so they are fine. */
const BY_WINDOW = /(?<![\w@/-])(xl|2xl):(grid-cols|col-span)-/;

describe("a page beside Elsie's pane", () => {
  it("is a container its columns can ask", () => {
    expect(read("client/src/components/PageTransition.tsx")).toMatch(/data-page-body=""\s+className="@container\/page"/);
  });

  it("has no columns that start at the width where the pane opens", () => {
    expect(BY_WINDOW.test('className="grid xl:grid-cols-5"')).toBe(true);
    expect(BY_WINDOW.test('className="xl:col-span-2"')).toBe(true);
    expect(BY_WINDOW.test('className="grid @2xl:grid-cols-4 @5xl/page:grid-cols-5"')).toBe(false);
    expect(PAGES.length).toBeGreaterThan(100);
    expect(PAGES.filter((f) => BY_WINDOW.test(read(f)))).toEqual([]);
  });

  it("the top bar keeps the workspace's name whole and lets the search box give way", () => {
    const shell = read("client/src/components/usip/Shell.tsx");
    const bar = shell.slice(shell.indexOf("{/* Topbar */}"), shell.indexOf("</header>"));
    expect(bar).toContain('<div className="relative min-w-0 max-w-[55vw] md:shrink-0 md:max-w-48 2xl:max-w-80" title={current?.name}>');
    // Huge on purpose: with 400 the page's name lost a tenth of a pixel, which already cuts it with "…".
    expect(bar).toContain("w-72 min-w-24 shrink-[1000000]");
    expect(bar).toMatch(/hidden md:block [^"]*truncate" title=\{title\}>\/ \{title\}/);
  });

  it("Home shows its five numbers three to a row until there is room for five", () => {
    const home = read("client/src/pages/usip/Dashboard.tsx");
    expect(home).toContain('sm:grid-cols-2 @2xl/page:grid-cols-3 @5xl/page:grid-cols-5 gap-4" data-tour-id="dashboard-kpi-grid"');
    expect(home).toContain("grid grid-cols-1 @3xl/page:grid-cols-3 gap-4");
    expect(home).toContain('@3xl/page:col-span-2 rounded-xl border bg-card" data-tour-id="dashboard-revenue-chart"');
  });
});
