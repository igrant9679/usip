/**
 * On a phone (375 px) some rows kept their text beside a button or a date that
 * would not shrink, which left the text 55 to 85 px: one sentence on Autopilots
 * ran to 21 lines. Drawn and measured when it was fixed; this keeps the pieces
 * that let each row wrap. A row wraps only when BOTH hold: the row may wrap, and
 * its text asks for a least width (with min-w-0 it shrinks instead of wrapping).
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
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
    expect(row.indexOf("<ReplyChips"), "the label is in that line").toBeGreaterThan(row.indexOf("flex w-full shrink-0"));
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

  it("someone to approve: the name keeps its width, the buttons go under it, and the campaign is named", () => {
    const page = read("client/src/pages/usip/AREApprovals.tsx");
    const row = page.slice(page.indexOf("<div key={r.id} className={`flex flex-wrap sm:flex-nowrap"), page.indexOf("onClick={() => setRejectTarget({ id: r.id"));
    expect(row).toContain('<div className="min-w-48 flex-1 sm:min-w-0">');
    expect(row).toContain('<div className="ml-auto flex items-center gap-1 shrink-0">');
    // The campaign's own column shows from 768 px; below that it is said under the name.
    expect(row).toContain("hidden md:flex");
    expect(row).toMatch(/md:hidden" data-approval-campaign="">\{r\.campaignName\}/);
  });

  it("a campaign's Sequences rows and its funnel list keep the name's width", () => {
    const page = read("client/src/pages/usip/ARECampaignDetail.tsx");
    const row = page.slice(page.indexOf("data-sequence-row={r.prospectId}"), page.indexOf("title=\"Cancel sequence\""));
    expect(row).toContain("flex flex-wrap items-center gap-x-2 gap-y-1 text-xs sm:flex-nowrap");
    expect(row).toContain('<div className="min-w-60 flex-1 sm:min-w-0">');
    expect(row).toContain('<div className="ml-auto flex items-center gap-0.5 shrink-0"');
    const funnel = page.slice(page.indexOf("(funnelRows.data ?? []).map"), page.indexOf("Re-evaluate All confirmation"));
    expect(funnel).toContain("flex flex-wrap items-center gap-x-2 gap-y-1");
    expect(funnel).toContain('<div className="min-w-60 flex-1 sm:min-w-0">');
  });

  it("a sequence's step keeps its words' width, with its buttons under them", () => {
    const page = read("client/src/pages/usip/SequenceEditor.tsx");
    const row = page.slice(page.indexOf("<div data-step-row={i}"), page.indexOf('aria-label="Move step up"'));
    expect(row).toContain("flex flex-wrap items-center gap-x-3 gap-y-1");
    expect(row).toContain('<div className="min-w-48 flex-1 sm:min-w-0">');
    // Two lines at most: a LinkedIn step shows its whole message here.
    expect(row).toContain("break-words max-sm:line-clamp-2 sm:truncate");
    expect(row).toContain('<div className="ml-auto flex items-center gap-0.5 shrink-0"');
  });

  it("an audit entry puts who and when on a line of their own", () => {
    const page = read("client/src/pages/usip/Audit.tsx");
    expect(page).toContain("flex flex-wrap items-center gap-x-2 gap-y-1 sm:flex-nowrap");
    expect(page).toContain("flex w-full shrink-0 items-center gap-2 text-xs text-muted-foreground sm:ml-auto sm:w-auto");
  });

  it.each([
    ["the Forecast call's explanation", "client/src/pages/usip/Forecast.tsx", '<div className="flex flex-wrap items-start gap-3">\n        <div className="min-w-60 flex-1 sm:min-w-0">'],
    ["a persona", "client/src/pages/usip/Personas.tsx", 'flex flex-wrap items-start justify-between gap-2 border rounded p-3 sm:flex-nowrap">\n      <div className="min-w-48 flex-1 sm:min-w-0">'],
    ["a person's name, on a line of its own above its marks", "client/src/components/usip/people/peopleShared.tsx", '<div className="min-w-0 leading-tight">\n            <div className="truncate text-[13px] font-semibold text-foreground" title={fullName}>{fullName}</div>'],
  ])("%s keeps its width", (_n, file, markup) => { expect(read(file)).toContain(markup); });

  it("Data health's three lists wrap, with a least width for the text", () => {
    const page = read("client/src/pages/usip/DataHealth.tsx");
    expect(page.match(/className="py-3 flex flex-wrap items-start gap-3 sm:flex-nowrap"/g)).toHaveLength(3);
    expect(page.match(/className="flex-1 min-w-48 sm:min-w-0"/g)).toHaveLength(3);
    expect(page).not.toContain('className="py-3 flex items-start gap-3"');
  });

  it("a figure's label and note wrap on a phone, and are cut from 640 px", () => {
    const shell = read("client/src/components/usip/Shell.tsx");
    const card = shell.slice(shell.indexOf("data-stat-card={size}"), shell.indexOf("{hint}</div>"));
    expect(card).toContain("break-words hyphens-auto leading-tight sm:truncate");
    expect(card).toContain('hintWrap ? "leading-snug" : "break-words leading-snug sm:truncate');
  });

  it("a persona group's title goes above its buttons, and Outreach performance is two to a row", () => {
    const personas = read("client/src/pages/usip/Personas.tsx");
    const head = personas.slice(personas.indexOf("aria-expanded={!collapsed}") - 200, personas.indexOf("<ChevronDown className={`size-4 text-muted-foreground transition-transform shrink-0"));
    expect(head).toContain("flex w-full flex-wrap items-center gap-2 sm:flex-nowrap");
    expect(head).toContain("min-w-48 flex-1");
    expect(head).toContain("break-words sm:truncate");
    const a = read("client/src/pages/usip/AnalyticsV2.tsx");
    expect(a.match(/grid grid-cols-2 gap-3 sm:grid-cols-3/g)).toHaveLength(2);
    expect(a.match(/<StatCard size="sm" className="col-span-2 sm:col-span-1"/g)).toHaveLength(2);
  });

  it("Personas and Snippets have the margin every page has", () => {
    for (const f of ["Personas", "Snippets"]) {
      const page = read(`client/src/pages/usip/${f}.tsx`);
      const body = page.indexOf('<div className="shrink-0 p-4 md:p-6" data-page-body="">');
      expect(body, f).toBeGreaterThan(page.indexOf("</PageHeader>"));
      // Every card is inside it: none is a child of the page itself.
      expect(page.indexOf("<Card className=\"mb-4 shrink-0\">") === -1 || page.indexOf("<Card className=\"mb-4 shrink-0\">") > body, f).toBe(true);
      expect(page.slice(body)).toMatch(/\n      <\/div>\n\n      \{\/\* (?:Persona editor|Create \/ Edit) dialog/);
    }
  });

  it("the engine's choices stand one per line, and two side by side from 640 px", () => {
    expect(engine.match(/grid grid-cols-1 gap-2 sm:grid-cols-2/g)).toHaveLength(3);
    expect(engine).not.toMatch(/"grid grid-cols-2/);
  });

  it("a queue's name keeps its width, and the table scrolls sideways", () => {
    expect(classesBefore(status, "{row.label}</div>", 1)).toContain("min-w-44");
    expect(classesBefore(status, '<th className="text-left px-3 py-2">Queue</th>', 1)).toContain("overflow-x-auto");
  });

  // A scan of every page at 375 px (2026-12-31) found names with no width at
  // all: on a campaign the buttons took 199 of the row's 321 px.
  describe("a name is never squeezed to nothing", () => {
    const campaign = read("client/src/pages/usip/ARECampaignDetail.tsx");
    const between = (src: string, from: string, to: string) => {
      const a = src.indexOf(from); expect(a, from).toBeGreaterThan(-1);
      const b = src.indexOf(to, a); expect(b, to).toBeGreaterThan(a);
      return src.slice(a, b);
    };
    it("someone in a campaign, with the buttons under them", () => {
      const row = between(campaign, "className={`group flex", "/* ─── Intelligence dossier");
      expect(row.startsWith("className={`group flex flex-wrap sm:flex-nowrap items-center")).toBe(true);
      expect(classesBefore(row, '<div className="flex min-w-0 items-center gap-1.5">\n          <span className="text-sm font-medium truncate">{fullName}</span>', 1)).toBe("flex-1 min-w-44");
      expect(row).toContain('<div className="flex w-full items-center justify-end gap-1 shrink-0 sm:w-auto" onClick={(e) => e.stopPropagation()}>');
      expect(row, "the arrow would take a line of its own").toContain('<ChevronRight className="hidden sm:block');
      // The address, its checks and the phone number shared one line: the address got 48 px.
      expect(classesBefore(row, "{displayEmail}</span>", 1)).toBe("min-w-0 max-w-full truncate");
      expect(row).toContain('<div className="mt-0.5 flex min-w-0 flex-wrap sm:flex-nowrap items-center gap-x-2 text-[11px] text-muted-foreground">');
      expect(row).toContain('<span className="flex min-w-0 max-w-full flex-wrap sm:flex-nowrap items-center gap-x-1">');
    });
    it("someone a campaign rejected, with the reason under them", () => {
      const row = between(campaign, "className={`flex flex-wrap sm:flex-nowrap items-start gap-x-3 gap-y-1 rounded-xl border", "{rejectionKindLabel(item.rejectionKind)}</div>");
      expect(row).toContain('<div className="flex-1 min-w-44">');
      expect(row).toContain('<div className="flex w-full flex-wrap items-center gap-x-2 gap-y-0.5 pl-14 sm:block sm:w-auto');
      expect(classesBefore(campaign, "Use this log to refine", 1)).toContain("flex-wrap");
    });
    it("a list, with its count, date and menu under it", () => {
      const row = between(read("client/src/pages/usip/Lists.tsx"), '"group/row flex', "Delete list</DropdownMenuItem>");
      expect(row.startsWith('"group/row flex flex-wrap sm:flex-nowrap items-center')).toBe(true);
      expect(classesBefore(row, "{l.name}</div>", 2)).toBe("min-w-44 flex-1");
      const line = row.indexOf('<div className="flex w-full shrink-0 items-center gap-3 pl-[4.5rem] sm:w-auto sm:pl-0">');
      expect(line).toBeGreaterThan(-1);
      expect(row.indexOf("{(l.memberCount ?? 0).toLocaleString()}")).toBeGreaterThan(line);
      expect(row).toContain('sm:w-20 sm:text-right');
    });
    it("a task on a record", () => {
      const row = between(read("client/src/pages/usip/Tasks.tsx"), '<li className="p-3 flex', "{fmtDate(t.dueAt as any)}</div>");
      expect(row.startsWith('<li className="p-3 flex flex-wrap sm:flex-nowrap items-center')).toBe(true);
      expect(row).toContain('<div className="flex-1 min-w-44">');
      expect(row).toContain('sm:w-24 sm:text-right">');
    });
    it("a mind map, with the add buttons on a line of their own", () => {
      const bar = between(read("client/src/pages/usip/MindmapCanvas.tsx"), '<div className="flex flex-wrap items-center justify-between px-4 py-2 border-b', "{NODE_TYPE_LABELS[t]}");
      expect(bar).toContain('<div className="flex flex-1 md:flex-none items-center gap-2 min-w-44">');
      expect(bar).toContain('<div className="order-last md:order-none w-full md:w-auto flex items-center gap-1 flex-wrap">');
    });
    it("an imported file", () => {
      expect(read("client/src/pages/usip/ImportContacts.tsx")).toContain('<span className="min-w-44 flex-1 truncate font-medium">{h.filename}</span>');
    });
    it("a campaign's sources scroll sideways instead of sharing 300 px", () => {
      expect(read("client/src/components/usip/are/CampaignSourceHealth.tsx")).toMatch(/<div className="overflow-x-auto">\n\s*<table className="w-full min-w-\[640px\] text-left">/);
    });
  });

  it("no button runs off the edge: a form's, and the recommendations' heading", () => {
    expect(classesBefore(read("client/src/pages/usip/FormsV2.tsx"), "onClick={() => copyUrl(f.publicId)}", 1)).toContain("flex-wrap");
    const results = read("client/src/pages/usip/AREPerformance.tsx");
    const head = results.slice(results.indexOf('<CardTitle className="text-sm flex flex-wrap items-center gap-2">'), results.indexOf("Analyse now"));
    expect(head).toContain('<div className="ml-auto flex flex-wrap items-center gap-2">');
    expect(read("client/src/components/usip/MissingBasicsSection.tsx"), "a long company name made its card wider than the phone").toContain('<div className="min-w-0 rounded-xl border bg-card p-3" data-missing={title}>');
  });

  it("a search box keeps room for what is typed in it", () => {
    const boxes: string[] = [];
    for (const dir of ["client/src/pages/usip", "client/src/components/usip"]) {
      for (const f of readdirSync(dir).filter((n) => n.endsWith(".tsx"))) {
        for (const m of read(`${dir}/${f}`).matchAll(/className="([^"]*\bborder\b[^"]*\bflex-1\b[^"]*)">\n\s*<Search\b/g)) boxes.push(`${f}: ${m[1]}`);
      }
    }
    expect(boxes.length, boxes.join("\n")).toBeGreaterThanOrEqual(4);
    // 36 is People's, which shares its line with the view, the filters and the menu.
    expect(boxes.filter((b) => !/(?:^|\s)min-w-(?:36|44|48)(?:\s|$)/.test(b))).toEqual([]);
    const people = read("client/src/pages/usip/People.tsx");
    expect(people).toMatch(/@container\/tb[^"]*\bflex-wrap sm:flex-nowrap\b/);
  });

  it("the banner's heading stays on one line, with the list below it", () => {
    const line = banner.slice(banner.indexOf('data-whats-new-banner=""'), banner.indexOf("See what's new</Button>"));
    expect(line).toContain("max-w-full flex-wrap");
    expect(line).toContain('<span className="shrink-0 font-medium">');
    expect(line).toContain("basis-full truncate sm:basis-auto");
  });
});
