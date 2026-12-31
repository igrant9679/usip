/**
 * On a phone (375 px) some rows kept their text beside a button or a date that
 * would not shrink, which left the text 55 to 85 px: one sentence on Autopilots
 * ran to 21 lines. Drawn and measured when it was fixed; this keeps the pieces
 * that let each row wrap. A row wraps only when BOTH hold: the row may wrap, and
 * its text asks for a least width (with min-w-0 it shrinks instead of wrapping).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { tourTarget } from "../client/src/components/usip/TourEngine";

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
/** The class list of the last element opened before `marker`, `back` elements up. */
function classesBefore(src: string, marker: string, back: number): string {
  const at = src.indexOf(marker);
  expect(at, `"${marker}" is in the file`).toBeGreaterThan(-1);
  const all = [...src.slice(0, at).matchAll(/<(?:div|span|button)\b[^>]*?className="([^"]+)"/g)].map((m) => m[1]);
  return all[all.length - back] ?? "";
}

const replies = read("client/src/pages/usip/ConversationsV2.tsx");
const autopilots = read("client/src/pages/usip/WorkflowsV2.tsx");
const fields = read("client/src/components/usip/research/ResearchFields.tsx");
const settings = read("client/src/pages/usip/Settings.tsx");
const engine = read("client/src/pages/usip/ARESettings.tsx");
const status = read("client/src/pages/usip/EngineStatus.tsx");
const banner = read("client/src/components/usip/WhatsNew.tsx");

describe("the menu leaves the page its room below 1024 px", () => {
  const shell = read("client/src/components/usip/Shell.tsx");

  it("is a drawer below 1024 px, and always open from there", () => {
    const aside = shell.slice(shell.indexOf('<aside data-tour-id="sidebar-nav"'), shell.indexOf("mobileOpen ? \"translate-x-0\""));
    expect(aside).toContain("fixed inset-y-0 left-0");
    expect(aside).toContain("lg:translate-x-0 lg:static lg:transform-none");
    expect(aside).not.toMatch(/\b(?:sm|md):/);
  });

  it("while closed its links are out of the Tab order, and Esc closes it", () => {
    expect(shell).toContain('mobileOpen ? "translate-x-0" : "-translate-x-full invisible lg:visible"');
    expect(shell).toContain('if (e.key === "Escape") setMobileOpen(false);');
  });

  it("a tour step about the menu points at the button while the menu is closed", () => {
    const menu = { is: "menu" } as unknown as Element, button = { is: "button" } as unknown as Element, list = { is: "list" } as unknown as Element;
    const find = (s: string) => ({ '[data-tour-id="sidebar-nav"]': menu, '[data-tour-id="open-menu"]': button, '[data-tour-id="tasks-list"]': list, ".x": list } as Record<string, Element>)[s] ?? null;
    expect(tourTarget({ targetDataTourId: "sidebar-nav" }, find, () => true)).toBe(button);
    expect(tourTarget({ targetDataTourId: "sidebar-nav" }, find, () => false)).toBe(menu);
    expect(tourTarget({ targetDataTourId: "tasks-list" }, find, () => true), "only the menu has a stand-in").toBe(list);
    expect(tourTarget({ targetSelector: ".x" }, find, () => false)).toBe(list);
    expect(tourTarget({}, find, () => false)).toBeNull();
    const at = shell.indexOf('data-tour-id="open-menu"');
    expect(shell.slice(at, at + 260)).toContain("setMobileOpen((v) => !v)");
  });

  it("the button that opens it, the one that closes it and the backdrop go at the same width", () => {
    // Any one of them at another width leaves a menu nobody can open, or a dimmed page.
    const near = (marker: string, before: number, after = 0) => { const at = shell.indexOf(marker); expect(at, marker).toBeGreaterThan(-1); return shell.slice(at - before, at + after); };
    for (const part of [near('aria-label={mobileOpen ? "Close menu" : "Open menu"}', 160), near('title="Close menu"', 160), near('aria-hidden="true"', 140)]) {
      expect(part).toContain("lg:hidden");
      expect(part).not.toContain("md:hidden");
    }
  });

  it("the Emails figures take as many to a row as fit", () => {
    expect(read("client/src/pages/usip/EmailsV2.tsx")).toContain("grid-cols-[repeat(auto-fit,minmax(7.5rem,1fr))]");
  });
});

describe("text keeps its width on a phone", () => {
  it.each([
    ["the Replies autopilot card", replies, "{MODE_META[mode]?.label}</div>", 4, 2],
    ["the autonomy card", autopilots, "Autonomous operation</div>", 4, 2],
    ["an autopilot's dial", autopilots, "<Link href={a.href}", 3, 1],
    ["the engine's dial", autopilots, "Engine autonomy (all campaigns)</span>", 4, 2],
    ["a Research section's heading", fields, "{title}</CardTitle>", 2, 1],
    ["an integration", settings, "{meta.name}</span>", 4, 3],
    ["an AI provider", settings, "{p.name}</span>", 5, 3],
    ["Download everything", settings, "Download everything</div>", 3, 2],
    ["Remove sample data", settings, "Remove sample data</div>", 3, 2],
    ["Transfer ownership", settings, "Transfer ownership</div>", 3, 2],
    ["Archive", settings, "Archive workspace</div>", 3, 2],
  ] as const)("%s wraps instead of squeezing", (_name, src, marker, row, text) => {
    expect(classesBefore(src, marker, row).split(" ")).toEqual(expect.arrayContaining(["flex", "flex-wrap"]));
    const t = classesBefore(src, marker, text).split(" ");
    expect(t).toContain("flex-1");
    expect(t.some((c) => /^min-w-4[48]$/.test(c)), t.join(" ")).toBe(true);
  });

  it("a reply puts its label and date on a line of their own, and beside the text from 640 px", () => {
    const row = replies.slice(replies.indexOf("<button key={r.id} onClick={() => open(r)}"), replies.indexOf("{fmtDate(r.receivedAt)}</span>"));
    expect(row).toContain("flex flex-wrap sm:flex-nowrap");
    expect(row).toContain('<span className="flex w-full shrink-0 items-center gap-3 pl-11 sm:w-auto sm:pl-0">');
    expect(row.indexOf("<ClassChip"), "the label is in that line").toBeGreaterThan(row.indexOf("flex w-full shrink-0"));
  });

  it("a call does the same", () => {
    const row = replies.slice(replies.indexOf("onClick={() => setExpandedId((cur)"), replies.indexOf("{fmtDate(c.createdAt)}</span>"));
    expect(row).toContain("flex-wrap sm:flex-nowrap");
    expect(row).toContain('<span className="flex w-full shrink-0 items-center gap-3 pl-11 sm:w-auto sm:pl-0">');
  });

  it("a call to make gives its title the whole line, with the priority and due date under it, as on Tasks", () => {
    const calls = read("client/src/pages/usip/Calls.tsx");
    const row = calls.slice(calls.indexOf("<div data-call-row={c.id}"), calls.indexOf("{fmtDue(c.dueAt)}"));
    expect(row).toContain("flex flex-wrap items-center");
    expect(row).toContain("sm:flex-nowrap");
    expect(row).toContain('<div className="min-w-48 flex-1 sm:min-w-0">');
    expect(row, "a long title wraps on a phone and is cut from 640 px").toContain("break-words sm:truncate");
    const line = row.indexOf('<div className="flex w-full shrink-0 items-center gap-3 pl-[4.5rem] sm:w-auto sm:pl-0">');
    expect(line).toBeGreaterThan(-1);
    expect(row.indexOf("{c.priority &&"), "the priority is in that line").toBeGreaterThan(line);
  });

  it("the engine's choices stand one per line, and two side by side from 640 px", () => {
    expect(engine.match(/grid grid-cols-1 gap-2 sm:grid-cols-2/g)).toHaveLength(3);
    expect(engine).not.toMatch(/"grid grid-cols-2/);
  });

  it("a queue's name keeps its width, and the table scrolls sideways", () => {
    expect(classesBefore(status, "{row.label}</div>", 1)).toContain("min-w-44");
    expect(classesBefore(status, '<th className="text-left px-3 py-2">Queue</th>', 1)).toContain("overflow-x-auto");
  });

  it("the banner's heading stays on one line, with the list below it", () => {
    const line = banner.slice(banner.indexOf('data-whats-new-banner=""'), banner.indexOf("See what's new</Button>"));
    expect(line).toContain("max-w-full flex-wrap");
    expect(line).toContain('<span className="shrink-0 font-medium">');
    expect(line).toContain("basis-full truncate sm:basis-auto");
  });
});
