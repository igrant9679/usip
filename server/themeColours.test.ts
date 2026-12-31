/**
 * The theme's colours are whole colours (2026-12-31). index.css holds values like
 * `oklch(0.5 0.012 200)`, and more than forty places wrapped one in `hsl(…)`, the form for
 * themes that store bare hue parts. A browser ignores the result: chart labels
 * fell back to black, so on the dark theme they could not be seen, gridlines
 * and tooltip backgrounds were missing, and an "off" autopilot's circle was
 * empty. Nothing failed and nothing logged, so this looks for the form itself.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = join(__dirname, "..", "client", "src");
const files = (readdirSync(root, { recursive: true }) as string[]).filter((f) => /\.(tsx?|css)$/.test(f));
const read = (f: string) => readFileSync(join(root, f), "utf8");

describe("theme colours", () => {
  it("every token the pages use is a whole colour in both themes", () => {
    const css = read("index.css");
    for (const token of ["border", "card", "card-foreground", "foreground", "muted", "muted-foreground", "secondary"]) {
      const values = [...css.matchAll(new RegExp(`^\\s*--${token}:\\s*([^;]+);`, "gm"))].map((m) => m[1]);
      expect(values.length, token).toBeGreaterThanOrEqual(2); // light and dark
      for (const v of values) expect(v, token).toMatch(/^(oklch\(|#|var\(|color-mix\()/);
    }
  });

  it("no page wraps one in a colour function that wants bare numbers", () => {
    expect(files.length).toBeGreaterThan(200);
    const wrapped = files.flatMap((f) => [...read(f).matchAll(/(?:hsla?|rgba?|oklch)\(var\(--[a-z-]+\)[^)]*\)/g)].map((m) => `${f}: ${m[0]}`));
    expect(wrapped).toEqual([]);
  });

  it("every chart axis says what colour its labels are", () => {
    const bare = files.filter((f) => f.endsWith(".tsx")).flatMap((f) => [...read(f).matchAll(/tick=\{\{[^}]*\}\}/g)].filter((m) => !m[0].includes("fill:")).map((m) => `${f}: ${m[0]}`));
    expect(bare).toEqual([]);
    expect(read("components/usip/DashboardChartRenderer.tsx")).toContain('const axisTick = { fontSize: 10, fill: "var(--muted-foreground)" };');
  });
});
