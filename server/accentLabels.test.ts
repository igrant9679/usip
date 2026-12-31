/**
 * A label on the page's accent colour can be read (2026-12-31). The accent is
 * the section's colour, the member's palette or a colour a customer picked; the
 * label came from the light or dark theme, which knows none of them. On the
 * default theme it was dark ink, so the main button on every blue, violet,
 * slate or teal page was dark on dark (2.4 to 3.4 to 1; 4.5 is readable).
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FILL_INK, FILL_WHITE, accentFill, accentVarFill, accentVars, contrastRatio, labelOn } from "../client/src/lib/accentFill";
import { PALETTES } from "../client/src/contexts/ThemeContext";

const ROOT = join(__dirname, "..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

describe("the label on a fill", () => {
  it("reads on every colour a section or a palette can have, in light and dark", () => {
    const shell = read("client/src/components/usip/Shell.tsx");
    const colours = new Set<string>([...shell.matchAll(/"(#[0-9A-Fa-f]{6})"/g)].map((m) => m[1].toUpperCase()));
    for (const p of PALETTES) { colours.add(p.swatch.toUpperCase()); colours.add(p.darkSwatch.toUpperCase()); }
    expect(colours.size).toBeGreaterThan(25);
    // The violet swatch is the one colour on which neither reaches 4.5 (white 4.2, ink 4.4).
    const poor = [...colours].filter((c) => contrastRatio(c, labelOn(c)) < 4.5);
    expect(poor).toEqual(["#8B5CF6"]);
    // White, like that theme's other buttons (a dark label beside white ones, for 0.2 more, was wrong).
    expect(labelOn("#8B5CF6")).toBe(FILL_WHITE);
    expect(contrastRatio("#8B5CF6", FILL_WHITE)).toBeGreaterThan(4.2);
    expect(read("client/src/index.css")).toMatch(/\[data-theme="violet"\] \{\n[^}]*--primary-foreground: oklch\(0\.9\d/);
  });

  it("is white on blue and ink on amber, and the measure is the standard one", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrastRatio("#fff", "#FFFFFF")).toBeCloseTo(1, 5);
    expect(labelOn("#1D4ED8")).toBe(FILL_WHITE);
    expect(contrastRatio("#1D4ED8", FILL_INK)).toBeLessThan(3); // what it was
    expect(labelOn("#F59E0B")).toBe(FILL_INK);
    expect(contrastRatio("#F59E0B", FILL_WHITE)).toBeLessThan(3); // what "text-white" was
    expect(labelOn("#93C5FD")).toBe(FILL_INK); // the dark theme's blue
  });

  it("comes with the fill; a colour that can't be measured keeps the label the element had", () => {
    expect(accentFill("#1D4ED8")).toEqual({ backgroundColor: "#1D4ED8", color: "#ffffff" });
    expect(accentFill("#1D4ED8", true)).toEqual({ backgroundColor: "#1D4ED8", color: "#ffffff", borderColor: "#1D4ED8" });
    expect(accentFill("rebeccapurple")).toEqual({ backgroundColor: "rebeccapurple" });
    expect(accentVars("list", "#1D4ED8")).toEqual({ "--list-accent": "#1D4ED8", "--list-accent-label": "#ffffff" });
    expect(accentVars("people", "red")).toEqual({ "--people-accent": "red" });
    const html = renderToStaticMarkup(createElement("div", { style: accentVars("people", "#F59E0B") }, createElement("b", { style: accentVarFill }, "3")));
    expect(html).toContain(`--people-accent-label:${FILL_INK}`);
    expect(html).toContain("color:var(--list-accent-label, var(--people-accent-label, var(--background)))");
  });
});

describe("everything painted with the accent", () => {
  /** Where the JSX tag that holds position `i` ends, and whether it closes itself (a bar or a dot, with nothing on it). */
  const tagAround = (s: string, i: number) => {
    let start = s.lastIndexOf("<", i);
    while (start > 0 && !/[A-Za-z]/.test(s[start + 1])) start = s.lastIndexOf("<", start - 1);
    let depth = 0, quote = "";
    for (let k = start; k < s.length; k++) {
      const c = s[k];
      if (quote) { if (c === quote) quote = ""; continue; }
      if (c === '"' || c === "`" || (c === "'" && depth > 0)) quote = c;
      else if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (c === ">" && depth === 0) return { empty: s[k - 1] === "/" };
    }
    return { empty: false };
  };

  it("takes its label from the fill, unless nothing is written on it", () => {
    const hits: string[] = []; let bars = 0;
    const walk = (d: string) => {
      for (const f of readdirSync(join(ROOT, d))) {
        const p = `${d}/${f}`;
        if (statSync(join(ROOT, p)).isDirectory()) { walk(p); continue; }
        if (!/\.tsx$/.test(f)) continue;
        const s = read(p);
        for (const m of s.matchAll(/backgroundColor: (?:accent|ACCENT|color|"var\(--(?:people|list)-accent[^"]*")(?=\s*[,}])/g)) {
          if (tagAround(s, m.index!).empty) { bars++; continue; }
          hits.push(`${p}:${s.slice(0, m.index).split("\n").length}`);
        }
      }
    };
    walk("client/src");
    expect(bars).toBeGreaterThan(10); // the scan sees them
    expect(hits, "use accentFill(accent), or accentVarFill where the accent comes by CSS variable").toEqual([]);
  });
});
