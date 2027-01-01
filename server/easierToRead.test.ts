/**
 * Easier to read (2027-01-01). Every page was opened in the light and the dark
 * theme and its text measured against what is behind it, its neighbours and its
 * own box. What that found, and what keeps it from coming back:
 *   - words in a page's accent colour (figures, links, the open tab) at 2.1 to
 *     4.2 to 1, and status words with no shade for the dark theme at 2.3 to 3.6
 *   - boxes that lost their words while they faded out
 *   - names cut off with no way to read them
 *   - a sentence with a bold part laid out as columns, and cards at the page edge
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { accentFill, accentText, contrastRatio, deeper, labelOn, wordShare } from "../client/src/lib/accentFill";
import { cutElement, isCut, showCutOffTitles } from "../client/src/lib/cutOffTitles";
import { BoxOpenProvider, keepLast, useLastShown } from "../client/src/components/ui/lastShown";
import { PALETTES } from "../client/src/contexts/ThemeContext";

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
const PAGE = { light: { ink: "#182020", under: ["#fdfcf9", "#f8f6ee"] }, dark: { ink: "#e6e5df", under: ["#131d1d", "#0b1313"] } } as const;

describe("words in the accent colour", () => {
  const shell = read("client/src/components/usip/Shell.tsx");
  const colours = new Set([...shell.matchAll(/"(#[0-9A-Fa-f]{6})"/g)].map((m) => m[1].toUpperCase()));
  for (const p of PALETTES) { colours.add(p.swatch.toUpperCase()); colours.add(p.darkSwatch.toUpperCase()); }

  it("read at 4.5 to 1 or better in both themes, plain or on their own tint", () => {
    expect(colours.size).toBeGreaterThan(25);
    for (const c of colours) for (const theme of ["light", "dark"] as const) {
      const words = mix(c, PAGE[theme].ink, wordShare(c, theme) / 100);
      for (const u of PAGE[theme].under) for (const back of [u, mix(c, u, 0x1f / 255)]) {
        expect(contrastRatio(words, back), `${c} ${theme} on ${back}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("keep the whole colour where it reads, and as much as reads where it doesn't", () => {
    expect(wordShare("#1D4ED8", "light")).toBe(100);
    expect(wordShare("#93C5FD", "dark")).toBe(100);
    expect(wordShare("#F59E0B", "dark")).toBe(100);
    for (const [c, theme] of [["#3B82F6", "light"], ["#F59E0B", "light"], ["#1D4ED8", "dark"]] as const) {
      const pct = wordShare(c, theme);
      expect(pct, c).toBeLessThan(100);
      expect(pct, c).toBeGreaterThanOrEqual(35);
      const more = mix(c, PAGE[theme].ink, (pct + 5) / 100);
      expect(Math.min(...PAGE[theme].under.flatMap((u) => [u, mix(c, u, 0x1f / 255)]).map((b) => contrastRatio(more, b)))).toBeLessThan(4.5);
    }
    // What it was: the plain colours.
    expect(contrastRatio("#F59E0B", "#fdfcf9")).toBeLessThan(2.2);
    expect(contrastRatio("#1D4ED8", "#131d1d")).toBeLessThan(2.7);
  });

  it("say both themes' shades in one value, and leave a colour that can't be measured alone", () => {
    expect(accentText("#F59E0B")).toMatch(/^light-dark\(color-mix\(in srgb, #F59E0B \d+%, var\(--foreground\)\), #F59E0B\)$/);
    expect(accentText("#1D4ED8")).toMatch(/^light-dark\(#1D4ED8, color-mix\(in srgb, #1D4ED8 \d+%, var\(--foreground\)\)\)$/);
    for (const c of ["var(--list-accent)", "red", ""]) expect(accentText(c)).toBe(c);
    // light-dark() follows color-scheme, so each theme has to say which it is.
    const css = read("client/src/index.css");
    expect(css).toMatch(/:root \{[^}]*\n  color-scheme: light;\n/);
    expect(css).toMatch(/\n\.dark \{[^}]*\n  color-scheme: dark;\n/);
  });

  it("are what every page writes: no figure, link or tab in the plain accent", () => {
    const hits: string[] = []; let good = 0;
    for (const f of sources) {
      if (/\/(ChatPage|LandingPage|EmailBuilder|MindmapCanvas)\.tsx$/.test(f)) continue;
      const s = read(f);
      good += [...s.matchAll(/\baccentText\(/g)].length;
      for (const m of s.matchAll(/<(div|span|p|a|h\d|button|Link) [^<>]*?className=(?:"([^"]*)"|\{cn\("([^"]*)"[^<>]*?)[^<>]*?style=\{[^<>]*?\bcolor(?:: (?:accent|hue|color|barColor|stageColor|ACCENT))?(?: \?\? ACCENT)? \}/g)) {
        const cls = m[2] ?? m[3] ?? "";
        if (/(?<![\w-])(?:text-(?:xs|sm|base|lg|\d?xl|\[\d)|font-|underline)/.test(cls)) hits.push(`${f}:${s.slice(0, m.index).split("\n").length} ${cls.slice(0, 60)}`);
      }
    }
    expect(good).toBeGreaterThan(40);
    expect(hits, "use accentText(colour)").toEqual([]);
  });

  it("a page that asks for its accent above the frame gets the dark blue's light version in the dark theme", () => {
    expect(shell).toContain('const AccentContext = createContext<string | null>(null);');
    expect(shell).toContain('const BRAND_BLUE = { c: "#1D4ED8", d: "#93C5FD" };');
    expect(shell).toContain('const sectionAccent = useContext(AccentContext) ?? BRAND_BLUE[theme === "dark" ? "d" : "c"];');
  });

  it("a deeper button brings the label for its own shade", () => {
    const d = deeper("#3B82F6");
    expect(d).toBe(mix("#3B82F6", "#000000", 0.85));
    expect(accentFill(d)).toEqual({ backgroundColor: d, color: labelOn(d) });
    expect(contrastRatio(d, labelOn(d))).toBeGreaterThanOrEqual(4.5);
    expect(deeper("var(--x)")).toBe("var(--x)");
  });
});

describe("status words in the dark theme", () => {
  it("have a shade of their own, unless they sit on a light panel that stays light", () => {
    const OWN_GROUND = /\/(App|LinkPage|GuidedMailboxSetup|TourEngine|LandingPage|ProposalPortal|EmailClientPreview|Sequences)\.tsx$/;
    const HUE = "(?:red|rose|amber|orange|yellow|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|lime|slate|zinc|gray|stone|neutral)";
    const DEEP = new RegExp(`(?<![\\w:-])text-${HUE}-(?:600|700|800|900)(?![\\w/-])`);
    const PANEL = new RegExp(`(?<![\\w:-])bg-${HUE}-(?:50|100|200|300)(?![\\w/])|(?<![\\w:-])bg-white(?![\\w/])`);
    const ICON = /(?<![\w-])size-|(?<![\w-])h-\d(?:\.\d)? w-\d/;
    const hits: string[] = [];
    for (const f of sources) {
      if (OWN_GROUND.test(f)) continue;
      read(f).split("\n").forEach((line, i) => {
        for (const m of line.matchAll(/(["'`])((?:(?!\1).)*?)\1/g)) {
          const c = m[2];
          if (DEEP.test(c) && !/dark:text-/.test(c) && !PANEL.test(c) && !ICON.test(c)) hits.push(`${f}:${i + 1} ${c.slice(0, 80)}`);
        }
      });
    }
    expect(hits, "add dark:text-…-400").toEqual([]);
  });

  it("no small grey words are faded further", () => {
    const hits: string[] = [];
    for (const f of sources) for (const m of read(f).matchAll(/["'`][^"'`\n]*(?<![\w-])text-\[1[01]px\][^"'`\n]*(?<![\w:-])text-muted-foreground\/\d+[^"'`\n]*["'`]/g)) hits.push(`${f} ${m[0].slice(0, 90)}`);
    expect(hits).toEqual([]);
  });
});

describe("a box keeps its words while it closes", () => {
  it("shows what it last showed when open, and takes no second click on the way out", () => {
    const ref: { current: unknown } = { current: undefined };
    expect(keepLast(ref as any, true, "Delete Ann?")).toEqual({ shown: "Delete Ann?", whileClosing: undefined });
    const shut = keepLast(ref as any, false, "");
    expect(shut.shown).toBe("Delete Ann?");
    const click = { preventDefault: vi.fn(), stopPropagation: vi.fn() };
    shut.whileClosing!.onClickCapture(click as any); // on the way in to the button, so it never hears it
    expect(click.preventDefault).toHaveBeenCalledTimes(1);
    expect(click.stopPropagation).toHaveBeenCalledTimes(1);
    expect(keepLast(ref as any, true, "Delete Ben?")).toEqual({ shown: "Delete Ben?", whileClosing: undefined });
  });

  it("leaves a box alone that was never open, or that opens by its own trigger", () => {
    expect(keepLast({ current: undefined }, false, "soon")).toEqual({ shown: "soon", whileClosing: undefined });
    const ref = { current: undefined };
    keepLast(ref, undefined, "one");
    expect(keepLast(ref, undefined, "two")).toEqual({ shown: "two", whileClosing: undefined });
    const Probe = () => { const { shown, whileClosing } = useLastShown("words"); return createElement("i", null, shown, whileClosing ? "closing" : "live"); };
    expect(renderToStaticMarkup(createElement(BoxOpenProvider, { value: false }, createElement(Probe)))).toBe("<i>wordslive</i>");
  });

  it("is how all three kinds of box work, each told by its own `open`", () => {
    for (const [f, tag] of [["dialog", "DialogPrimitive"], ["alert-dialog", "AlertDialogPrimitive"], ["sheet", "SheetPrimitive"]]) {
      const s = read(`client/src/components/ui/${f}.tsx`);
      expect(s, f).toMatch(new RegExp(`<BoxOpenProvider value=\\{props\\.open\\}>\\s*<${tag}\\.Root`));
      const content = s.slice(s.indexOf(`<${tag}.Content`), s.indexOf(`</${tag}.Content>`));
      expect(content, f).toMatch(/\{\.\.\.props\}\s*\{\.\.\.whileClosing\}\s*>/); // after the page's own props
      expect(content, f).toContain("{shown}");
      expect(content, f).not.toContain("{children}");
    }
  });
});

describe("words cut off with an ellipsis", () => {
  const box = (scrollWidth: number, clientWidth: number, scrollHeight = 10, clientHeight = 10) => ({ scrollWidth, clientWidth, scrollHeight, clientHeight });

  it("are told from words that fit", () => {
    expect(isCut(box(200, 100), { textOverflow: "ellipsis" })).toBe(true);
    expect(isCut(box(101, 100), { textOverflow: "ellipsis" })).toBe(false); // rounding
    expect(isCut(box(200, 100), { textOverflow: "clip" })).toBe(false);
    expect(isCut(box(100, 100, 60, 30), { textOverflow: "clip", webkitLineClamp: "2" })).toBe(true);
    expect(isCut(box(100, 100, 60, 30), { textOverflow: "clip", webkitLineClamp: "none" })).toBe(false);
  });

  const el = (o: { cut?: boolean; text?: string; own?: boolean; parent?: any }) => ({
    ...box(o.cut ? 200 : 50, 100), textContent: o.text ?? "Assistant Superintendent for Curriculum", parentElement: o.parent ?? null,
    closest: () => (o.own ? {} : null), look: { textOverflow: o.cut ? "ellipsis" : "clip" },
  }) as any;
  const look = (e: any) => e.look;

  it("give their tooltip to the element that is cut, from the word the pointer is on", () => {
    const row = el({ cut: true });
    expect(cutElement(el({ parent: row }), look)).toBe(row);
    expect(cutElement(el({}), look)).toBeNull();
    expect(cutElement(null, look)).toBeNull();
    expect(cutElement(el({ cut: true, text: "  " }), look)).toBeNull();
  });

  it("leave a tooltip the page set itself", () => {
    expect(cutElement(el({ cut: true, own: true }), look)).toBeNull();
  });

  it("are listened for once, for the whole app, and the listener can be taken off", () => {
    const calls: string[] = [];
    const stop = showCutOffTitles({ addEventListener: (t: string) => calls.push(`+${t}`), removeEventListener: (t: string) => calls.push(`-${t}`) } as any);
    stop();
    expect(calls).toEqual(["+mouseover", "-mouseover"]);
    expect(read("client/src/main.tsx")).toMatch(/^showCutOffTitles\(\);$/m);
  });
});

describe("layout", () => {
  it("a sentence with a bold part or an icon is not split into columns", () => {
    const hits: string[] = [];
    for (const f of sources) for (const m of read(f).matchAll(/<p className="([^"]*)">\s*<\w+ className="[^"]*size-[\d.]+[^"]*"[^>]*\/>\s*([A-Z][^<{]{2,})<(span|kbd|b|strong)/g)) {
      if (/(?<![\w-])(?:inline-)?flex(?![\w-])/.test(m[1])) hits.push(`${f}: ${m[2].trim().slice(0, 50)}`);
    }
    expect(hits).toEqual([]);
  });

  it("the cards of these pages keep a margin to the page's edge", () => {
    const after = (f: string, mark: string) => { const s = read(f); return s.slice(s.indexOf(mark) - 90, s.indexOf(mark)); };
    for (const [f, mark] of [
      ["EmailSuppressions", "{/* Summary Cards */}"], ["SenderPools", "{/* Info banner if not enough accounts */}"], ["SendingAccounts", "{/* Summary KPIs */}"], ["Dashboards", "{/* Sidebar */}"],
    ]) expect(after(`client/src/pages/usip/${f}.tsx`, mark), f).toMatch(/className="[^"]*(?:p-4 md:p-6|px-4 pb-6 md:px-6)[^"]*">\s*$/);
    expect(read("client/src/pages/usip/SettingsHub.tsx")).toContain('<div className="space-y-4 p-4 md:p-6" data-tour-id="settings-data-sources">');
  });
});
