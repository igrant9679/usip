/**
 * Phone sweep (owner, 2026-12-08): every sidebar page and tab measured on the
 * live site at 375 wide. No page scrolled sideways; two things were wrong.
 *
 * 1. Meetings > Calendar: the 224px side panel left the calendar 119px, and
 *    its Month/Week/Day/List switch was cut off. On a phone the panel sits
 *    above, the switch is under the grid, and the list view opens first.
 * 2. Small icon controls (checkboxes, LinkedIn chips, row icons, Calls' tick)
 *    were 14 to 22px. `tap` gives them a 24px+ hit area on touch screens only.
 *    People's Copy email showed only on hover, which a phone never does.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");

describe("phone sweep", () => {
  it("the calendar's panel stacks above it on a phone, and its view switch moves under the grid", () => {
    const cal = read("client/src/pages/usip/Calendar.tsx");
    expect(cal).toContain('<div className="h-[calc(100vh-8.5rem)] flex flex-col md:flex-row overflow-hidden">');
    expect(cal).toContain('<div className="w-full max-h-52 md:max-h-none md:w-56 shrink-0 border-b md:border-b-0 md:border-r');
    expect(cal).not.toContain('<div className="w-56 shrink-0 border-r');
    expect(cal).toContain('initialView={phone ? "listWeek" : "timeGridWeek"}');
    expect(cal).toContain('? { left: "prev,next", center: "title", right: "today" }');
    expect(cal).toContain('footerToolbar={phone ? { center: "dayGridMonth,timeGridWeek,timeGridDay,listWeek" } : undefined}');
    expect(cal).toContain("const phone = useIsMobile();");
  });

  it("tap enlarges the hit area on touch screens only", () => {
    const css = read("client/src/index.css");
    const at = css.indexOf("@utility tap {");
    expect(at).toBeGreaterThan(-1);
    const block = css.slice(at, css.indexOf("\n}", at));
    expect(block).toContain("@media (pointer: coarse)");
    expect(block).toContain("inset: -6px;");
  });

  it("the small controls the sweep found use it", () => {
    expect(read("client/src/components/ui/checkbox.tsx")).toContain("aria-invalid:border-destructive tap size-4 shrink-0");
    const shared = read("client/src/components/usip/people/peopleShared.tsx");
    expect(shared).toContain('"tap inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[3px] bg-[#0A66C2]');
    expect(shared.match(/className="tap inline-flex rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"/g)?.length).toBe(2);
    expect(read("client/src/pages/usip/Calls.tsx")).toContain('className={cn("tap shrink-0 size-5 rounded-full border');
    expect(read("client/src/pages/usip/Social.tsx").match(/title="Open on LinkedIn" className="tap /g)?.length).toBe(2);
    expect(read("client/src/pages/usip/People.tsx")).toContain('className="tap inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[3px] bg-[#0A66C2]');
  });

  it("Copy email shows on a touch screen, which has no hover", () => {
    expect(read("client/src/components/usip/people/peopleShared.tsx")).toContain("opacity-0 pointer-coarse:opacity-100 transition-opacity hover:text-foreground group-hover/email:opacity-100");
  });
});
