/**
 * Owner, 2026-12-08: one page-header pattern everywhere. The title and the
 * main action on one row, a one-line description, then the tabs.
 *
 * There were three: PageHeader (description under the title, actions on a row
 * of their own when the description was long), the list kit's compact row,
 * and sixteen hand-copied versions of it. Campaigns' New Campaign sat alone on
 * a second row, People's Import wrapped, and the module hubs (Analytics and
 * the rest) drew their tabs above the page's title. Now PageHeader and
 * ListPageHeader both draw PageTitleRow, the hand-built rows are gone, and a
 * hub's tabs are drawn by the page's header, under its title row.
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { createElement as el } from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("@/lib/trpc", () => ({
  trpc: {
    pageDescriptions: {
      get: { useQuery: () => ({ data: undefined }) },
      update: { useMutation: () => ({ mutateAsync: async () => {} }) },
    },
  },
}));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: 1, role: "user" } }) }));

import { PageTitleRow } from "../client/src/components/usip/PageTitleRow";
import { HeaderTabsContext } from "../client/src/components/usip/HeaderTabs";

const ROOT = join(__dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith(".tsx") ? [p] : [];
  });
}

describe("one header component", () => {
  it("PageHeader and ListPageHeader both draw PageTitleRow", () => {
    const shell = read("client/src/components/usip/Shell.tsx");
    const header = shell.slice(shell.indexOf("export function PageHeader("), shell.indexOf("export function StatCard("));
    expect(header).toContain("<PageTitleRow title={title} description={description} pageKey={pageKey} icon={icon} accent={accent} tabs={tabs}");
    expect(header).not.toContain("<h1");
    const kit = read("client/src/components/usip/ListKit.tsx");
    const list = kit.slice(kit.indexOf("export function ListPageHeader("), kit.indexOf("export function ListViews"));
    expect(list).toContain("<PageTitleRow icon={<Icon className=\"size-4\" />} title={title} accent={accent} description={purpose}");
    expect(list).not.toContain("<h1");
  });

  it("no page builds a title row of its own any more", () => {
    // The hand-copied rows all carried this heading. Detail pages (a list, a
    // sequence) keep their editable name rows, which use other markup.
    const offenders = walk(join(ROOT, "client/src/pages")).filter((f) => {
      const s = readFileSync(f, "utf8");
      return /<h1 className="text-\[1[57]px\] font-semibold tracking-tight/.test(s);
    });
    expect(offenders.map((f) => f.slice(ROOT.length + 1))).toEqual([]);
  });

  it("the converted pages use the shared header", () => {
    for (const p of ["Home", "InboxWorkspace", "DataEnrichment", "AIAssistant", "AnalyticsV2", "ConversationsV2", "DealsV2", "Deliverability", "FormsV2", "LinkedInLimits", "Lists", "People", "Reports", "TasksV2", "WebsiteVisitors", "WorkflowsV2"]) {
      const s = read(`client/src/pages/usip/${p}.tsx`);
      expect(/<(ListPageHeader|PageTitleRow|PageHeader)\b/.test(s), p).toBe(true);
    }
    // People keeps its link to Leads in the description, and its test id.
    expect(read("client/src/pages/usip/People.tsx")).toMatch(/purposeTestId="people-purpose"\s+purpose=\{<>/);
  });
});

describe("the row: title and actions on one line, then tabs", () => {
  const row = read("client/src/components/usip/PageTitleRow.tsx");

  it("the description never moves the actions; they take a line of their own only when they don't fit", () => {
    // 2026-12-30: with lg:flex-nowrap and lg:shrink-0 the actions ran off the
    // right edge instead: seven on Connected Accounts, Archive on a campaign.
    expect(row).toContain('PAGE_TITLE_ROW = "flex flex-wrap items-center');
    expect(row).not.toMatch(/className="[^"]*lg:flex-nowrap/);
    // The description takes the slack from no width of its own (flex-1) and truncates.
    expect(row).toContain('<div className="flex-1 min-w-0 flex items-center gap-1.5 group/desc">');
    expect(row).toContain('<p className="hidden lg:block min-w-0 truncate text-xs text-muted-foreground"');
    expect(row).toContain('<div className="flex flex-wrap items-center gap-2 min-w-0 lg:ml-auto lg:justify-end" data-page-actions>');
    expect(row).not.toMatch(/shrink-0"? data-page-actions/);
  });

  it("draws title, description, actions, then the tab row, in that order", () => {
    const html = renderToStaticMarkup(
      el(PageTitleRow, { title: "Campaigns", description: "What the page is for", accent: "#123456", tabs: el("nav", { id: "TABS" }, "tabs") },
        el("button", { id: "ACTION" }, "New Campaign")),
    );
    const at = (s: string) => html.indexOf(s);
    expect(at(">Campaigns</h1>")).toBeGreaterThan(-1);
    expect(at("What the page is for")).toBeGreaterThan(at(">Campaigns</h1>"));
    expect(at('id="ACTION"')).toBeGreaterThan(at("What the page is for"));
    expect(at('id="TABS"')).toBeGreaterThan(at('id="ACTION"'));
  });

  it("inside a module hub it draws the hub's tab row; its own tabs win", () => {
    const offer = { tabs: el("nav", { id: "HUB-TABS" }, "hub"), claim: () => () => {} };
    const hub = renderToStaticMarkup(el(HeaderTabsContext.Provider, { value: offer }, el(PageTitleRow, { title: "Reports", accent: "#123456" })));
    expect(hub).toContain('id="HUB-TABS"');
    expect(hub.indexOf('id="HUB-TABS"')).toBeGreaterThan(hub.indexOf(">Reports</h1>"));
    const own = renderToStaticMarkup(el(HeaderTabsContext.Provider, { value: offer }, el(PageTitleRow, { title: "Inbox", accent: "#123456", tabs: el("nav", { id: "OWN" }) })));
    expect(own).toContain('id="OWN"');
    expect(own).not.toContain('id="HUB-TABS"');
    // Outside a hub there is no tab row at all.
    expect(renderToStaticMarkup(el(PageTitleRow, { title: "Tasks", accent: "#123456" }))).not.toContain("<nav");
  });
});

describe("module hubs hand their tabs to the page's header", () => {
  const hub = read("client/src/components/usip/ModuleHub.tsx");
  const tabs = read("client/src/components/usip/HeaderTabs.tsx");

  it("the hub draws its own tab row only while no header has claimed it", () => {
    expect(hub).toContain("{shown && claims === 0 && <ModuleTabBar name={name} home={home} tabs={visible} current={shown} />}");
    expect(hub).toContain("<HeaderTabsContext.Provider value={offer}>");
    const provider = hub.slice(hub.indexOf("<HeaderTabsContext.Provider value={offer}>"), hub.indexOf("</HeaderTabsContext.Provider>"));
    expect(provider).toContain("<shown.Page />");
    expect(hub).toContain("<ModuleTabBar name={name} home={home} tabs={visible} current={shown} inHeader />");
  });

  it("claiming is counted, released on unmount, and cannot loop", () => {
    expect(hub).toContain("const claim = useCallback(() => {\n    setClaims((c) => c + 1);\n    return () => setClaims((c) => c - 1);\n  }, []);");
    // A layout effect, so the row is never painted twice; keyed on the stable
    // claim function, not on the tab row, which is new on every render.
    expect(tabs).toContain("useLayoutEffect(() => (claim ? claim() : undefined), [claim]);");
  });
});
