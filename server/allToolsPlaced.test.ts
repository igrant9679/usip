/**
 * Every All tools card has a place (owner, 2026-12-07: "incorporate/distribute
 * the widgets in the ALL tools that aren't in the various sections, combine
 * tools and/or eliminate redundant functions").
 *
 * Four cards had no row in the sidebar: Segments (with Auto-enroll rules on
 * its strip), LinkedIn enrichment import and Mindmaps, besides Elsie, whose
 * button is in the top bar. Now:
 *   - Lists is one page with tabs: Lists, Segments, Auto-enroll rules
 *     (pages/usip/ListsHub). /segments and /segment-rules redirect.
 *   - The LinkedIn import is a tab of Data tools; its old address redirects
 *     with ?batch=. Data tools' CRM tab, which only said outside-CRM sync is
 *     not available, is gone.
 *   - Mindmaps is a tab of Companies (owner, the same day: "move Mindmaps to
 *     Companies instead"; it was a tab of Research for an afternoon).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CARD_TOOLS, PRIMARY_TOOLS, TOOLS, tabsOf } from "../client/src/lib/toolRegistry";
import { COMPANIES_HOME, LISTS_HOME, MODULE_MOVES, movedModuleUrl, moduleTabHref, pickModuleTab } from "../client/src/lib/moduleRoutes";
import { DATA_ENRICHMENT_TABS, DEFAULT_TAB, tabFromSlug, tabRedirectUrl, tabSlug } from "../client/src/pages/usip/dataEnrichmentTabs";
import { NAV_HELP } from "../client/src/lib/helpText";

const read = (p: string) => readFileSync(join(__dirname, "..", p), "utf8").replace(/\r\n/g, "\n");
const app = read("client/src/App.tsx");
const tool = (label: string) => TOOLS.find((t) => t.label === label);

/** The slice of `src` from `start` up to `end`, failing when either is missing. */
function between(src: string, start: string, end: string): string {
  const i = src.indexOf(start);
  expect(i, `start: ${start}`).toBeGreaterThan(-1);
  const j = src.indexOf(end, i + start.length);
  expect(j, `end: ${end}`).toBeGreaterThan(-1);
  return src.slice(i, j);
}

describe("every All tools card has a place", () => {
  it("a card is a sidebar row, or one of the three the shell shows elsewhere", () => {
    // Elsie: the top-bar button. Settings and Help Center: pinned at the foot of the rail.
    const elsewhere = new Set(["/v2/ai-assistant", "/v2/settings", "/help"]);
    const offRail = CARD_TOOLS.filter((t) => !t.primary && !elsewhere.has(t.href)).map((t) => t.label);
    expect(offRail).toEqual([]);
    const shell = read("client/src/components/usip/Shell.tsx");
    expect(shell).toContain('{ href: "/help", label: "Help Center"');
    expect(shell).toContain('{ href: "/v2/settings", label: "Settings"');
  });

  it("every tab or strip link names a page that is a card", () => {
    const cards = new Set(CARD_TOOLS.map((t) => t.href));
    for (const t of TOOLS.filter((x) => x.tabOf)) expect(cards.has(t.tabOf!), `${t.label} → ${t.tabOf}`).toBe(true);
  });

  it("Segments and Auto-enroll rules are tabs of Lists", () => {
    expect(tool("Segments")).toMatchObject({ href: "/v2/lists/segments", tabOf: "/v2/lists" });
    expect(tool("Auto-enroll rules")).toMatchObject({ href: "/v2/lists/auto-enroll", tabOf: "/v2/lists" });
    expect(tabsOf("/v2/lists").map((t) => t.label)).toEqual(["Saved people", "Saved companies", "Segments", "Auto-enroll rules"]);
    expect(tool("Lists")!.description).toContain("segments that stay current");
  });

  it("the LinkedIn import is a tab of Data tools, and Mindmaps a tab of Companies", () => {
    expect(tool("LinkedIn import")).toMatchObject({ href: "/v2/data-enrichment?tab=linkedin-import", tabOf: "/v2/data-enrichment" });
    expect(tool("LinkedIn import")!.keywords).toContain("linkedin enrichment import");
    expect(tool("LinkedIn enrichment import")).toBeUndefined();
    expect(tool("Mindmaps")).toMatchObject({ href: "/v2/companies/mindmaps", tabOf: "/v2/companies", group: "Find" });
    expect(tool("Research")!.description).not.toContain("canvases");
  });

  it("the sidebar is unchanged: none of the moved pages became a row", () => {
    expect(PRIMARY_TOOLS.map((t) => t.label)).toEqual([
      "Home", "Inbox", "Tasks", "People", "Companies", "Lists", "Data tools", "Inbound",
      "Campaigns", "Playbooks", "Sequences", "Emails", "Calls", "LinkedIn", "Meetings", "Pipeline", "Proposals", "Customers",
      "Autopilots", "Research", "Analytics",
    ]);
  });

  it("each moved tab has hover help", () => {
    for (const href of ["/v2/lists/segments", "/v2/lists/auto-enroll", "/v2/data-enrichment?tab=linkedin-import", "/v2/companies/mindmaps"]) {
      expect(NAV_HELP[href]?.body, href).toBeTruthy();
    }
    expect(NAV_HELP["/segments"]).toBeUndefined();
  });
});

describe("Lists is one page with tabs", () => {
  const hub = read("client/src/pages/usip/ListsHub.tsx");

  it("draws Lists, Segments and Auto-enroll rules with the module hub", () => {
    expect(hub).toContain('{ id: "lists", label: "Lists"');
    expect(hub).toContain('{ id: "segments", label: "Segments"');
    expect(hub).toContain('{ id: "auto-enroll", label: "Auto-enroll rules"');
    expect(hub).toContain('import("@/pages/usip/Lists")');
    expect(hub).toContain('import("@/pages/usip/Segments")');
    expect(hub).toContain('import("@/pages/usip/SegmentRules")');
    expect(hub).toContain("<ModuleHub name=\"Lists\" home={LISTS_HOME} tabs={LISTS_TABS} tab={tab} />");
    expect(LISTS_HOME).toBe("/v2/lists");
  });

  it("the hub takes its tab from the route when the address has no :tab", () => {
    const src = read("client/src/components/usip/ModuleHub.tsx");
    expect(src).toContain("const asked = fixedTab ?? params.tab;");
    expect(src).toContain("const tab = pickModuleTab(tabs, asked, isAdmin);");
    expect(src).toContain("const unknown = !tab && !!asked;");
    const tabs = [{ id: "lists" }, { id: "segments" }, { id: "auto-enroll" }];
    expect(pickModuleTab(tabs, "segments", false)).toEqual({ id: "segments" });
    expect(pickModuleTab(tabs, undefined, false)).toEqual({ id: "lists" });
    expect(moduleTabHref(LISTS_HOME, tabs, tabs[0]!)).toBe("/v2/lists");
    expect(moduleTabHref(LISTS_HOME, tabs, tabs[2]!)).toBe("/v2/lists/auto-enroll");
  });

  it("the tabs' routes come before a list's own page, which keeps /v2/lists/:id", () => {
    const routes = between(app, '<Route path="/v2/lists/segments">', '<Route path="/v2/data-enrichment"><AuthGate>');
    expect(routes).toContain('<Route path="/v2/lists/segments"><AuthGate><ListsHub tab="segments" /></AuthGate></Route>');
    expect(routes).toContain('<Route path="/v2/lists/auto-enroll"><AuthGate><ListsHub tab="auto-enroll" /></AuthGate></Route>');
    expect(routes).toContain('<Route path="/v2/lists/:id"><AuthGate><ListDetail /></AuthGate></Route>');
    expect(routes).toContain('<Route path="/v2/lists"><AuthGate><ListsHub /></AuthGate></Route>');
    // The two tab routes sit inside the slice that ends at /v2/lists/:id.
    const beforeDetail = between(app, '<Route path="/v2/lists/segments">', '<Route path="/v2/lists/:id">');
    expect(beforeDetail).toContain('path="/v2/lists/auto-enroll"');
  });

  it("the old addresses redirect with what they carried; a segment's page keeps its address", () => {
    expect(MODULE_MOVES["/segments"]).toBe("/v2/lists/segments");
    expect(MODULE_MOVES["/segment-rules"]).toBe("/v2/lists/auto-enroll");
    expect(movedModuleUrl("/segments", "?q=x", "#top")).toBe("/v2/lists/segments?q=x#top");
    expect(app).toContain('<Route path="/segments"><MovedToTab from="/segments" /></Route>');
    expect(app).toContain('<Route path="/segment-rules"><MovedToTab from="/segment-rules" /></Route>');
    expect(app).toContain('<Route path="/segments/:id"><AuthGate><Segments /></AuthGate></Route>');
  });

  it("Segments links back to its tab and draws no strip of its own", () => {
    const seg = read("client/src/pages/usip/Segments.tsx");
    expect(seg).toContain('backHref="/v2/lists/segments" backLabel="All segments"');
    expect(seg).toContain('<Link href="/v2/lists/segments">All segments</Link>');
    expect(seg).not.toContain("<SubNav");
    expect(seg).not.toMatch(/href[=:] ?"\/segments"/);
  });

  it("help and Elsie know the new addresses", () => {
    const elsie = read("client/src/components/usip/Elsie.tsx");
    expect(elsie).toContain('["/v2/lists/segments", "segments"],');
    expect(elsie).toContain('["/v2/lists/auto-enroll", "segment-rules"],');
    const pk = read("server/productKnowledge.ts");
    expect(pk).toContain("Lists /v2/lists (tabs Lists, Segments /v2/lists/segments, Auto-enroll rules /v2/lists/auto-enroll");
    expect(pk).not.toContain("Segments /segments (");
  });
});

describe("Data tools: LinkedIn import in, CRM out", () => {
  const de = read("client/src/pages/usip/DataEnrichment.tsx");

  it("the tabs are the five that do something", () => {
    expect([...DATA_ENRICHMENT_TABS]).toEqual(["Data health center", "Import contacts", "LinkedIn import", "Job change alerts", "Form enrichment"]);
    expect(tabSlug("LinkedIn import")).toBe("linkedin-import");
    expect(tabFromSlug("linkedin-import")).toBe("LinkedIn import");
    // An old ?tab=crm link opens the first tab rather than an empty panel.
    expect(tabFromSlug("crm")).toBe(DEFAULT_TAB);
    expect(de).not.toContain('tab === "CRM"');
    expect(de).not.toContain("Syncing with an outside CRM");
  });

  it("the LinkedIn tab embeds the import page, whose own shell steps aside", () => {
    const panel = between(de, '{tab === "LinkedIn import" && (', '{tab === "Job change alerts" && (');
    expect(panel).toContain("<ShellEmbedContext.Provider value={true}>");
    expect(panel).toContain("<LinkedInEnrichmentImport />");
    expect(de).toContain('const LinkedInEnrichmentImport = lazyChunk(() => import("@/pages/usip/LinkedInEnrichmentImport"));');
    const page = read("client/src/pages/usip/LinkedInEnrichmentImport.tsx");
    expect(page).not.toContain("<h1");
    expect(page).not.toContain('setLocation("/v2/data-enrichment")');
  });

  it("the menu, the job-change empty state and People open the tab", () => {
    expect(de).toContain('setTab("LinkedIn import")}><Upload className="size-4 mr-2" /> Import LinkedIn URLs');
    expect(de).toContain('<JobChangeEmptyState accent={accent} onEnrich={() => setTab("LinkedIn import")} />');
    expect(read("client/src/pages/usip/People.tsx")).toContain('setLocation("/v2/data-enrichment?tab=linkedin-import")');
  });

  it("the old address redirects to the tab with its batch", () => {
    expect(app).toContain('<Route path="/v2/data-enrichment/linkedin"><AuthGate><LinkedInImportRedirect /></AuthGate></Route>');
    const redirect = between(app, "function LinkedInImportRedirect() {", "function AuthGate(");
    expect(redirect).toContain('sp.set("tab", "linkedin-import");');
    expect(redirect).toContain("navigate(`/v2/data-enrichment?${sp.toString()}`, { replace: true });");
    // The slug written there is the tab's own, and the shape is the helper's.
    expect(tabSlug("LinkedIn import")).toBe("linkedin-import");
    expect(tabRedirectUrl("LinkedIn import", "?batch=7")).toBe("/v2/data-enrichment?batch=7&tab=linkedin-import");
    // Nothing else in the app links to the old address.
    const clientFiles = ["client/src/pages/usip/DataEnrichment.tsx", "client/src/pages/usip/People.tsx", "client/src/lib/toolRegistry.ts", "client/src/lib/helpText.ts"];
    for (const f of clientFiles) expect(read(f), f).not.toContain('"/v2/data-enrichment/linkedin"');
  });
});

describe("Mindmaps is a tab of Companies", () => {
  it("Companies draws Companies and Mindmaps with the module hub", () => {
    const hub = read("client/src/pages/usip/CompaniesHub.tsx");
    expect(hub).toContain('{ id: "companies", label: "Companies"');
    expect(hub).toContain('{ id: "mindmaps", label: "Mindmaps"');
    expect(hub).toContain('import("@/pages/usip/Companies")');
    expect(hub).toContain('import("@/pages/usip/Mindmaps")');
    expect(hub).toContain('<ModuleHub name="Companies" home={COMPANIES_HOME} tabs={COMPANIES_TABS} tab={tab} />');
    expect(COMPANIES_HOME).toBe("/v2/companies");
  });

  it("the tab's route comes before a company's own page, which keeps /v2/companies/:id", () => {
    const routes = between(app, '<Route path="/v2/companies/mindmaps">', '<Route path="/v2/companies"><AuthGate>');
    expect(routes).toContain('<Route path="/v2/companies/mindmaps"><AuthGate><CompaniesHub tab="mindmaps" /></AuthGate></Route>');
    expect(routes).toContain('<Route path="/v2/companies/:id"><AuthGate><CompanyProfile /></AuthGate></Route>');
    expect(app).toContain('<Route path="/v2/companies"><AuthGate><CompaniesHub /></AuthGate></Route>');
  });

  it("/mindmaps redirects to the tab; a map's canvas keeps its address and links back to the tab", () => {
    expect(MODULE_MOVES["/mindmaps"]).toBe("/v2/companies/mindmaps");
    expect(movedModuleUrl("/mindmaps/3")).toBeNull();
    expect(app).toContain('<Route path="/mindmaps"><MovedToTab from="/mindmaps" /></Route>');
    expect(app).toContain('<Route path="/mindmaps/:id"><AuthGate><MindmapCanvas /></AuthGate></Route>');
    const canvas = read("client/src/pages/usip/MindmapCanvas.tsx");
    expect(canvas).toContain('<Link href="/v2/companies/mindmaps" className="text-sm underline text-muted-foreground">Back to mind maps</Link>');
    expect(canvas).not.toContain('href="/mindmaps"');
  });

  it("is no longer on Research's strip, and Mindmaps draws no strip of its own", () => {
    const fields = read("client/src/components/usip/research/ResearchFields.tsx");
    expect(between(fields, "export const RESEARCH_TABS = [", "];")).not.toContain("/mindmaps");
    const mm = read("client/src/pages/usip/Mindmaps.tsx");
    expect(mm).not.toContain("ResearchSubNav");
    const pk = read("server/productKnowledge.ts");
    expect(pk).toContain("Companies /v2/companies (tabs Relationships /v2/companies/relationships, Mindmaps /v2/companies/mindmaps)");
    expect(pk).toContain("Research /research (tabs /personas, /are/icp)");
  });
});
