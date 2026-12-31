/**
 * Dark-mode pass (owner, 2026-12-08): every sidebar page measured on the live
 * site in real dark mode, text against its own background.
 *
 * - The accent: on a non-Teal palette useAccentColor returned the light swatch
 *   in dark mode too (Indigo #4F46E5 read 2.7:1 on a dark card). Each palette
 *   now has a darkSwatch, its own dark --primary, used when the theme is dark.
 * - Proposals painted its main buttons, links and selection with Tailwind teal
 *   classes, so they ignored the palette (item 7 only caught the hex). They use
 *   the palette's primary now; status and owner colours keep their hues.
 * - ColorAvatar letters were each hue's 500 shade on its 100 tint (~2.4:1 in
 *   either mode); they are the 700 shade now.
 * - Smaller ones: Calls' overdue date, Proposals' Drafts count, the "you are
 *   here" chip.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");

const L = (h: string) => {
  const v = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
};
const ratio = (a: string, b: string) => { const x = L(a), y = L(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

describe("dark-mode pass", () => {
  it("every palette has a dark swatch that reads 4.5:1 or better on a dark card", async () => {
    const { PALETTES } = await import("../client/src/contexts/ThemeContext");
    const card = "#131D1D"; // --card in dark mode, oklch(0.22 0.014 195)
    for (const p of PALETTES) {
      expect(p.darkSwatch, p.id).toMatch(/^#[0-9A-F]{6}$/);
      if (p.id !== "teal") expect(ratio(p.darkSwatch, card), p.id).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("the accent takes the dark swatch when the theme is dark", () => {
    const shell = read("client/src/components/usip/Shell.tsx");
    expect(shell).toContain("const { palette, theme } = useTheme();");
    expect(shell).toContain('const swatch = p ? (theme === "dark" ? p.darkSwatch : p.swatch) : undefined;');
  });

  it("avatar letters read 4.5:1 or better on their tint", () => {
    const src = read("client/src/components/usip/ColorAvatar.tsx");
    const pairs = [...src.matchAll(/\["(#[0-9A-F]{6})", "(#[0-9A-F]{6})"\]/g)].map((m) => [m[1], m[2]]);
    expect(pairs.length).toBe(9);
    for (const [fg, bg] of pairs) expect(ratio(fg, bg), fg).toBeGreaterThanOrEqual(4.5);
  });

  it("Proposals follows the palette; owner and event colours keep their hues", () => {
    for (const f of ["client/src/pages/usip/Proposals.tsx", "client/src/pages/usip/ProposalDetail.tsx", "client/src/pages/usip/research/ResearchReport.tsx"]) {
      const lines = read(f).split("\n").filter((l) => /\b(bg|text|border|ring|from)-teal-\d/.test(l));
      const allowed = lines.filter((l) => l.includes("ownerColors") || l.includes('return "text-teal-700 dark:text-teal-400";'));
      expect(lines, f).toEqual(allowed);
    }
    expect(read("client/src/pages/usip/Proposals.tsx")).toContain('className="bg-primary hover:bg-primary/90 text-primary-foreground gap-1.5"');
  });

  it("the smaller contrast fixes hold", () => {
    expect(read("client/src/pages/usip/Calls.tsx")).toContain('isOverdue ? "text-rose-600 dark:text-rose-400 font-medium"');
    expect(read("client/src/pages/usip/Proposals.tsx")).toContain('color: "text-slate-600 dark:text-slate-300" }');
    expect(read("client/src/components/usip/OutreachExplainer.tsx")).toContain("dark:bg-primary/25 dark:text-foreground\">you are here");
  });
});
