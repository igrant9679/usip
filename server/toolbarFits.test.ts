/**
 * Look-and-layout item 5 (owner, 2026-12-08): toolbars that fit.
 *
 * People's table toolbar ran off the right edge at 1024 ("Sort: Relev…",
 * "Create w…") with five actions beside its search. HeaderActions now folds
 * from md up too when a page asks (`desktopKeep`), and People keeps Sort and
 * Research with AI in the row with the rest behind More.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");

describe("toolbars that fit", () => {
  const ha = read("client/src/components/usip/HeaderActions.tsx");

  it("HeaderActions folds from md up when a page sets desktopKeep", () => {
    expect(ha).toContain("desktopKeep?: number;");
    expect(ha).toContain("const desktopFold = !phone && desktopKeep !== undefined && items.length > desktopKeep + 1;");
    expect(ha).toContain("{items.slice(0, desktopKeep)}<OverflowMenu label={label} items={items.slice(desktopKeep)} />");
    // The desktop branch is checked before the show-everything branch.
    const fold = ha.indexOf("if (desktopFold) {");
    const all = ha.indexOf("if (!phone || items.length <= keep + 1) {");
    expect(fold).toBeGreaterThan(-1);
    expect(all).toBeGreaterThan(-1);
    expect(fold).toBeLessThan(all);
  });

  it("phone and desktop share one More menu", () => {
    expect(ha).toContain("<OverflowMenu label={label} items={items.slice(keep)} />");
    expect(ha.match(/<Popover>/g)?.length).toBe(1);
  });

  it("People keeps Sort and Research with AI and folds the rest", () => {
    const people = read("client/src/pages/usip/People.tsx");
    const start = people.indexOf('<HeaderActions bare keep={0} desktopKeep={2} label="More people actions">');
    expect(start).toBeGreaterThan(-1);
    const block = people.slice(start, people.indexOf("</HeaderActions>", start));
    const order = ["<SortMenu", "<ResearchAiMenu />", "<CreateWorkflowMenu />", "Save as new search", "Search settings"];
    const at = order.map((s) => block.indexOf(s));
    for (const i of at) expect(i).toBeGreaterThan(-1);
    for (let i = 1; i < at.length; i++) expect(at[i]).toBeGreaterThan(at[i - 1]);
  });
});
