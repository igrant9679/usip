/**
 * A dialog's contents stay inside the dialog (owner screenshot, 2026-11-14:
 * AI research settings, where the model dropdown, the description and the
 * buttons ran about 35px past the right edge).
 *
 * The cause was in the shared components, not that dialog. DialogContent is a
 * one-column grid, and a grid column is never narrower than its widest item
 * unless told it may be. One long unbreakable item (a dropdown showing
 * "Claude Opus 5.5 ($4 in / $20 out). Most thorough. The default.") widened
 * the column, and every row in the dialog followed it out. Three classes
 * hold the line; a local copy of the layout with the live stylesheet showed
 * the overflow without them and none with them:
 *
 *   - the dialog's column may shrink to the dialog:  grid-cols-[minmax(0,1fr)]
 *   - a dropdown is never wider than its container:  max-w-full
 *   - its value may shrink, so it clips before the chevron:  min-w-0
 *
 * Source pins, because the suite has no browser. If a class is renamed,
 * re-check the layout at a 640px-wide window before changing the pin.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");

/** Every .tsx file under a folder, by its path from the repository's root. */
const tsxFiles = (dir: string): string[] => readdirSync(join(__dirname, "..", dir), { withFileTypes: true })
  .flatMap((e) => e.isDirectory() ? tsxFiles(`${dir}/${e.name}`) : e.name.endsWith(".tsx") ? [`${dir}/${e.name}`] : []);

/** The class string that carries `marker`, so a pin reads one element's classes and not the whole file. */
function classesWith(src: string, marker: string): string {
  const at = src.indexOf(marker);
  expect(at, `"${marker}" not found`).toBeGreaterThan(-1);
  const start = src.lastIndexOf('"', at);
  const end = src.indexOf('"', at);
  return src.slice(start + 1, end);
}

describe("a dialog's contents stay inside it", () => {
  it("the dialog and the alert dialog let their one column shrink to their width", () => {
    for (const f of ["client/src/components/ui/dialog.tsx", "client/src/components/ui/alert-dialog.tsx"]) {
      const cls = classesWith(read(f), "max-w-[calc(100%-2rem)]").split(/\s+/);
      expect(cls, f).toContain("grid");
      expect(cls, f).toContain("grid-cols-[minmax(0,1fr)]");
    }
  });

  it("a dropdown is never wider than what holds it, and its value clips first", () => {
    const cls = classesWith(read("client/src/components/ui/select.tsx"), "w-fit").split(/\s+/);
    expect(cls).toContain("max-w-full");
    expect(cls).toContain("*:data-[slot=select-value]:min-w-0");
  });

  // Owner ask 2026-11-15: a label that is cut short ends in "…". The value used to be a flex box
  // (for options that pair an icon with text; the app has none), and a flex box clips its text
  // with no ellipsis whatever text-overflow says. As a block it truncates properly. Seen on the
  // live dialog at a 375px-wide window before the change.
  it("a dropdown value that is cut short ends in an ellipsis", () => {
    const cls = classesWith(read("client/src/components/ui/select.tsx"), "w-fit").split(/\s+/);
    expect(cls).toContain("*:data-[slot=select-value]:block");
    expect(cls).toContain("*:data-[slot=select-value]:truncate");
    expect(cls).not.toContain("*:data-[slot=select-value]:flex");
    expect(cls).not.toContain("*:data-[slot=select-value]:line-clamp-1");
    // The classes after it are still their own words (an edit once ran "truncate" into the next class).
    expect(cls).toContain("[&_svg]:pointer-events-none");
    expect(cls).toContain("[&_svg]:shrink-0");
  });

  // 2026-12-31: the shared dialog had no height limit and didn't scroll. On a phone held
  // sideways (667 by 375) New Event ran 110 px past the top and the bottom, so Create could not
  // be reached; the same happens on a laptop zoomed to 200%.
  it("a dialog is never taller than the screen, and scrolls past that", () => {
    for (const f of ["client/src/components/ui/dialog.tsx", "client/src/components/ui/alert-dialog.tsx"]) {
      const cls = classesWith(read(f), "max-w-[calc(100%-2rem)]").split(/\s+/);
      expect(cls, f).toContain("max-h-[calc(100dvh-2rem)]");
      expect(cls, f).toContain("overflow-y-auto");
      // sm:max-w-2xl replaces the max-w above, and is wider than a phone held sideways: the
      // width itself leaves 16 px at each side.
      expect(cls, f).toContain("w-[calc(100%-2rem)]");
      expect(cls, f).not.toContain("w-full");
    }
    const pop = classesWith(read("client/src/components/ui/popover.tsx"), "origin-(--radix-popover-content-transform-origin)").split(/\s+/);
    expect(pop).toContain("max-h-(--radix-popover-content-available-height)");
    expect(pop).toContain("overflow-y-auto");
  });

  it("no dialog undoes that, or the margin at a phone's edges", () => {
    const wrong: string[] = [];
    let seen = 0;
    for (const file of tsxFiles("client/src")) {
      for (const [tag] of read(file).matchAll(/<(?:Alert)?DialogContent\b[^>]*>/g)) {
        seen++;
        const cls = [...tag.matchAll(/"([^"]*)"/g)].flatMap((m) => m[1].split(/\s+/));
        // A command box is one short list that scrolls inside itself.
        if (cls.some((c) => c === "overflow-hidden" || c === "overflow-visible") && !/(?:CommandPalette|ui\/command)\.tsx$/.test(file)) wrong.push(`${file}: hides or spills what doesn't fit`);
        // vh counts the space behind a phone's browser bars; dvh doesn't.
        if (cls.some((c) => /^max-h-\[\d+vh\]$/.test(c) || c === "max-h-none")) wrong.push(`${file}: height not in dvh`);
        // A bare max-w replaces the shared one, which is what leaves 16 px at each side.
        if (cls.some((c) => /^max-w-/.test(c) && c !== "max-w-[calc(100%-2rem)]")) wrong.push(`${file}: a width without sm:`);
      }
    }
    expect(seen).toBeGreaterThan(120);
    expect(wrong).toEqual([]);
  });

  it("a list that scrolls inside a dialog keeps 160 px, so on a short screen the dialog scrolls instead", () => {
    const wrong: string[] = [];
    let seen = 0;
    for (const file of tsxFiles("client/src")) {
      const src = read(file);
      for (const m of src.matchAll(/<DialogContent className="[^"]*\bflex flex-col\b[^"]*"/g)) {
        const body = src.slice(m.index!, src.indexOf("</DialogContent>", m.index!));
        for (const [, cls] of body.matchAll(/className="([^"]*)"/g)) {
          const c = cls.split(/\s+/);
          if (!c.includes("flex-1") || !c.some((x) => /^overflow-(y-)?auto$/.test(x))) continue;
          seen++;
          if (!c.includes("min-h-40")) wrong.push(`${file}: ${cls}`);
        }
      }
    }
    expect(seen).toBeGreaterThanOrEqual(6);
    expect(wrong).toEqual([]);
  });

  it("the two full-screen notices scroll when they don't fit", () => {
    for (const f of ["MfaRequiredGate", "IpNotAllowedGate"]) {
      const src = read(`client/src/components/usip/${f}.tsx`);
      expect(src, f).toContain("fixed inset-0 z-[100] flex overflow-y-auto");
      // Centred by its own margins: items-center would cut the top off, out of reach of scrolling.
      expect(src, f).toContain('<div className="m-auto w-full max-w-md');
    }
  });

  it("the AI research settings dropdown fills the dialog, which is wide enough for its longest label", () => {
    const src = read("client/src/components/usip/research/ResearchRuns.tsx");
    const from = src.indexOf("<DialogTitle>AI research settings</DialogTitle>");
    expect(from).toBeGreaterThan(-1);
    const head = src.slice(src.lastIndexOf("<DialogContent", from), from);
    expect(head).toContain('className="max-w-[calc(100%-2rem)] sm:max-w-lg"');
    const body = src.slice(from, src.indexOf("</DialogContent>", from));
    expect(body).toContain('<SelectTrigger className="w-full"><SelectValue placeholder="Choose a model" /></SelectTrigger>');
  });
});
