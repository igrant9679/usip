/**
 * Coloured words can be read (2026-12-31). A sweep of the live app's text found
 * three kinds that could not: status, score and agent colours picked on a dark
 * page and used as text on cream (1.7 to 2.7 to 1, 236 "confidence" labels on
 * the Audience page alone), Tailwind's pale 300 and 400 steps with no light
 * theme partner (every status on Proposals), and see-through pale panels with
 * no dark version, which turn to grey murk under dark words.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { CHIP_TEXT_HUE, chipStyle, chipText } from "../client/src/lib/chipText";
import { contrastRatio } from "../client/src/lib/accentFill";

const ROOT = join(__dirname, "..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");
const sources: string[] = [];
(function walk(d: string) {
  for (const f of readdirSync(join(ROOT, d))) {
    const p = `${d}/${f}`;
    if (statSync(join(ROOT, p)).isDirectory()) walk(p); else if (/\.tsx?$/.test(f)) sources.push(p);
  }
})("client/src");

const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const mix = (a: string, b: string, t: number) => "#" + rgb(a).map((v, i) => Math.round(v * t + rgb(b)[i] * (1 - t)).toString(16).padStart(2, "0")).join("");
/** The theme's text, card and page, as sRGB (index.css --foreground, --card, --background). */
const LIGHT = { ink: "#182020", card: "#fdfcf9", page: "#f8f6ee" };
const DARK = { ink: "#e6e5df", card: "#131d1d", page: "#0b1313" };

describe("chipText: words in a colour, or on their own tint", () => {
  const files = sources.filter((f) => read(f).includes('from "@/lib/chipText"'));
  const colours = [...new Set(files.flatMap((f) => [...read(f).matchAll(/"(#[0-9A-Fa-f]{6})"/g)].map((m) => m[1].toUpperCase())))];

  it("is used by the pages that carry those colours", () => {
    expect(files.map((f) => f.split("/").pop()).sort()).toEqual(["AREHub.tsx", "AREIcpAgent.tsx", "ARECampaignDetail.tsx", "LinkedInLimits.tsx", "SequenceCanvas.tsx"].sort());
    expect(colours.length).toBeGreaterThan(12);
  });

  it("reads at 4.5 to 1 or better for every colour on those pages, in both themes, plain or tinted", () => {
    for (const c of colours) for (const [name, t] of Object.entries({ LIGHT, DARK })) {
      const text = mix(c, t.ink, CHIP_TEXT_HUE / 100);
      for (const back of [t.card, t.page, mix(c, t.card, 0x22 / 255), mix(c, t.page, 0x22 / 255)]) {
        expect(contrastRatio(text, back), `${c} ${name} on ${back}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    // What it was: green, amber and red as they are, on the cream card.
    for (const c of ["#34D399", "#F59E0B", "#F87171", "#60A5FA", "#A78BFA"]) expect(contrastRatio(c, LIGHT.card), c).toBeLessThan(2.8);
  });

  it("keeps the hue and the tint", () => {
    expect(chipText("#34D399")).toBe("color-mix(in srgb, #34D399 40%, var(--foreground))");
    expect(chipStyle("#34D399")).toEqual({ backgroundColor: "#34D39922", color: "color-mix(in srgb, #34D399 40%, var(--foreground))" });
  });
});

/** Each quoted string in a source that holds classes, with its line. */
function* classStrings(f: string) {
  let n = 0;
  for (const line of read(f).split("\n")) { n++; for (const m of line.matchAll(/(["'`])((?:(?!\1).)*?)\1/g)) yield { at: `${f}:${n}`, c: m[2] }; }
}
const HUE = "(?:slate|gray|zinc|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)";

describe("the whole app", () => {
  it("no words wear a colour on its own tint without chipText", () => {
    const hits: string[] = [];
    for (const f of sources) {
      const s = read(f);
      for (const m of s.matchAll(/backgroundColor: (?:`\$\{(\w+(?:\.\w+)?)\}22`|(\w+(?:\.\w+)?) \+ "22"), color(?:: (\w+(?:\.\w+)?))? \}/g)) {
        // An icon alone on its tint is a picture, not words.
        const after = s.slice(m.index! + m[0].length, m.index! + m[0].length + 160);
        if (/^\}\s*(?:title=\{[^}]*\}\s*)?>\s*<(?:Icon|\w+\.icon)\b/.test(after)) continue;
        hits.push(`${f}:${s.slice(0, m.index).split("\n").length}`);
      }
    }
    expect(hits, "use chipStyle(color)").toEqual([]);
  });

  it("no pale text (300, 400) without a partner for the light theme", () => {
    // These are drawn on a dark ground in either theme: the sign-in and link pages, and the mailbox wizard's rail.
    const ALWAYS_DARK = /\/(App|LinkPage|GuidedMailboxSetup)\.tsx$/;
    const hits: string[] = [];
    for (const f of sources) {
      if (ALWAYS_DARK.test(f)) continue;
      for (const { at, c } of classStrings(f)) {
        if (/\bsize-|\bh-\d(?:\.\d)? w-\d/.test(c) || /dark:text-/.test(c)) continue; // an icon, or has its partner
        if (new RegExp(`(?<![\\w:-])text-${HUE}-(?:300|400)(?![\\w-])`).test(c)) hits.push(`${at} ${c.slice(0, 80)}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it("no see-through pale panel without a dark version", () => {
    const hits: string[] = [];
    for (const f of sources) for (const { at, c } of classStrings(f)) {
      if (new RegExp(`(?<![\\w:-])bg-${HUE}-(?:50|100)/\\d`).test(c) && !/dark:bg-/.test(c)) hits.push(`${at} ${c.slice(0, 80)}`);
    }
    expect(hits).toEqual([]);
  });

  it("no words in a mid-tone (500, or 600 of the light hues), which measure 1.8 to 4.3 to 1 on a light page", () => {
    // A string that sets a text size or weight, or sits on a text element, is on words.
    // The help tours' cards and the mailbox wizard's rail keep one ground in both themes.
    const OWN_GROUND = /\/(App|LinkPage|GuidedMailboxSetup|TourEngine)\.tsx$/;
    const MID = /(?<![\w:-])text-(?:(?:orange|amber|yellow|lime|green|emerald|teal|cyan|sky)-(?:500|600)|(?:red|rose|violet|purple|fuchsia|pink|indigo|blue)-500)(?![\w-])/;
    const hits: string[] = [];
    for (const f of sources) {
      if (OWN_GROUND.test(f)) continue;
      for (const { at, c } of classStrings(f)) {
        if (!MID.test(c) || /\bsize-|\bh-\d(?:\.\d)? w-\d/.test(c)) continue;
        if (/(?<![\w:-])(?:text-(?:xs|sm|base|lg|\d?xl|\[\d)|font-(?:medium|semibold|bold|mono)|hover:underline)/.test(c)) hits.push(`${at} ${c.slice(0, 90)}`);
      }
      read(f).split("\n").forEach((l, i) => { for (const m of l.matchAll(/<(?:span|p|b|strong|td|a|Link|Badge) (?:[^<>]*? )?className="([^"]*)"[^>]*>\s*[\w{"“(]/g)) if (MID.test(m[1])) hits.push(`${f}:${i + 1} ${m[1].slice(0, 90)}`); });
    }
    expect([...new Set(hits)]).toEqual([]);
  });
});

describe("the default teal, as words (owner's yes, 2026-12-31)", () => {
  const css = read("client/src/index.css");
  const deep = css.match(/^  --primary-text: (#[0-9a-f]{6});$/m)?.[1] ?? "";
  const TEAL = "#00b28b"; // --primary, as the browser draws it

  it("reads at 4.5 to 1 or better on a light page, a card and its own tints", () => {
    expect(deep).toBe("#007058");
    for (const under of [LIGHT.page, LIGHT.card]) {
      for (const tint of [0, 0.05, 0.1, 0.15, 0.2]) expect(contrastRatio(deep, mix(TEAL, under, tint)), `${under} with ${tint} teal`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(TEAL, under)).toBeLessThan(3);
    }
  });

  it("is what text-primary draws; buttons, fills and lines keep the teal", () => {
    expect(css).toContain("  --text-color-primary: var(--primary-text);\n");
    expect(css).toContain("  --color-primary: var(--primary);\n");
    expect(css).toMatch(/^  --primary: oklch\(0\.68 0\.135 170\);/m);
  });

  it("an icon keeps the teal, with a class of its own", () => {
    expect(css).toMatch(/@layer utilities \{\n  svg\.text-primary \{ color: var\(--primary\); \}\n\}/);
    // A tile holding only an icon says so on the icon, or the icon turns with the words.
    for (const f of sources) expect(read(f), f).not.toMatch(/bg-primary\/10 (?:p-2 )?text-primary[^"]*"><[A-Z]\w* className="size-\d"/);
  });

  it("a dark page, the other palettes and a workspace's own colour keep theirs", () => {
    const at = css.indexOf(".dark, [data-theme] { --primary-text: var(--primary); }");
    expect(at).toBeGreaterThan(css.indexOf("--primary-text: #007058;"));
    // The third is .paper, white in every theme: the deep teal is the one that reads there.
    expect(css.match(/--primary-text:/g)).toHaveLength(3);
    expect(css.split(".paper {")[1]!.split("}")[0]).toContain("--primary-text: #007058;");
    expect(read("client/src/components/usip/WorkspaceBrandingSync.tsx")).toContain('const BRAND_PROPS = ["--primary", "--primary-text",');
  });
});
