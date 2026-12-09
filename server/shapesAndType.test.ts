/**
 * Look-and-layout item 6 (owner, 2026-12-08): tidy shapes and type.
 *
 * Type: no half-pixel sizes and nothing under 10px. The only made-up sizes
 * left are 10px (badges, counts), 11px (labels, meta), 13px (dense rows) and
 * 15px (page titles); everything else uses the named steps (xs 12, sm 14,
 * base 16, lg 18, xl 20, 2xl 24).
 *
 * Shapes: a card (a bordered bg-card box with padding) is rounded-xl, like the
 * Card component and the number card; a hand-made button or field is
 * rounded-md, like Button and Input.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const root = resolve(__dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (name.endsWith(".tsx")) out.push(relative(root, p).split("\\").join("/"));
  }
  return out;
}
const sources = walk(join(root, "client/src"));
const ALLOWED_SIZES = new Set(["10px", "11px", "13px", "15px"]);

describe("shapes and type", () => {
  it("made-up text sizes are only 10, 11, 13 and 15px", () => {
    const bad: string[] = [];
    for (const f of sources) {
      for (const m of read(f).matchAll(/text-\[([0-9.]+(?:px|rem))\]/g)) {
        if (!ALLOWED_SIZES.has(m[1])) bad.push(`${f}: text-[${m[1]}]`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("a padded card box is rounded-xl", () => {
    const bad: string[] = [];
    for (const f of sources) {
      for (const m of read(f).matchAll(/className="([^"]*)"/g)) {
        const c = m[1];
        const card = /(?<![\w:-])bg-card(?![\w-])/.test(c) && /(?<![\w:-])border(?![\w-])/.test(c) && /(?<![\w-])(p-[3-6]|overflow-hidden)(?![\w-])/.test(c);
        if (card && /(?<![\w:-])(rounded|rounded-sm|rounded-md|rounded-lg)(?![\w-])/.test(c)) bad.push(`${f}: ${c.slice(0, 80)}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("a hand-made button or field is not squarer than rounded-md", () => {
    const bad: string[] = [];
    for (const f of sources) {
      for (const m of read(f).matchAll(/<(button|input|select|textarea)\b[^>]*?className="([^"]*)"/gs)) {
        if (/(?<![\w:-])(rounded|rounded-sm)(?![\w-])/.test(m[2])) bad.push(`${f}: <${m[1]} ${m[2].slice(0, 60)}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("the number card has the card radius", () => {
    expect(read("client/src/components/usip/Shell.tsx")).toContain('"@container rounded-xl border bg-card min-w-0 overflow-hidden"');
    expect(read("client/src/components/ui/card.tsx")).toContain("rounded-xl");
  });
});
