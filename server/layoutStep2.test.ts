/**
 * Layout step 2 (owner, 2026-12-06: "go ahead with step 2" of the Velocity
 * layout review): People is the one place to find a person.
 *
 * Saved is everyone already in the workspace. Net new is people in the
 * prospect sources who are not here yet: the name lookup, the prospect
 * databases and web discovery, which were Find prospects, Source search and a
 * name dialog. Redirects and links are pinned in findProspectsFold.test.ts;
 * these pins hold the page itself, so the next change cannot quietly split it
 * up again or bring back the collision between the tabs and the old filter.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CARD_TOOLS, PRIMARY_TOOLS, TOOLS, tabsOf } from "../client/src/lib/toolRegistry";
import { DATA_ENRICHMENT_TABS } from "../client/src/pages/usip/dataEnrichmentTabs";

const client = (...p: string[]) => readFileSync(join(__dirname, "..", "client", "src", ...p), "utf8");
const people = client("pages", "usip", "People.tsx");
const netNew = client("components", "usip", "people", "NetNewPanel.tsx");

describe("People has two tabs, in the address", () => {
  it("Saved and Net new, Saved by default, with ?tab= kept out of the view filters", () => {
    expect(people).toContain('urlParam.oneOf(["saved", "net-new"] as const, "saved")');
    expect(people).toContain('{ v: "saved" as const, l: "Saved", hint: "Everyone already in this workspace" },');
    expect(people).toContain('{ v: "net-new" as const, l: "Net new", hint: "People in your prospect sources who are not here yet" },');
    expect(people).toContain('const VIEW_FILTER_KEYS = PEOPLE_URL_KEYS.filter((k) => k !== "page" && k !== "person" && k !== "tab");');
  });

  it("the tab row is a tablist, and the Saved tab is the whole list as before", () => {
    expect(people).toContain('<div {...tablistProps("People")}');
    expect(people).toContain("<button {...tabProps(tab === t.v)}");
    expect(people).toContain('{tab === "net-new" ? <NetNewPanel /> : (');
  });

  it("discovery finds waiting for review are counted on Net new, where they are decided", () => {
    expect(people).toContain('trpc.prospects.list.useQuery({ verificationStatus: "needs_review", perPage: 10, page: 1 })');
    expect(people).toContain('{t.v === "net-new" && needsReview > 0 && (');
  });

  it("the heading is the sidebar row's word", () => {
    expect(people).toContain('<h1 className="text-[15px] font-semibold tracking-tight">People</h1>');
    expect(people).not.toContain(">Find people</h1>");
  });
});

describe("the old filter no longer says Saved or Net new", () => {
  it("it is named for what it counts: a lead or a contact", () => {
    expect(people).toContain('label="Lead or contact"');
    expect(people).toContain('{ v: "not", l: "Not yet a lead or contact" },');
    expect(people).toContain('{ l: "Lead/contact", v: fmtNum(savedCount), mode: "promoted" as const,');
    expect(people).toContain('{ l: "Not yet", v: fmtNum(netNewCount), mode: "not" as const,');
    expect(people).not.toContain('label="Saved status"');
    expect(people).not.toContain('l: "Net new (not yet saved)"');
  });
});

describe("Net new is one search and one table", () => {
  const search = client("pages", "usip", "SourceSearch.tsx");

  it("the search, then web discovery and LinkedIn folded underneath", () => {
    const body = netNew.slice(netNew.indexOf("export function NetNewPanel()"));
    const at = ["<SourceSearchPanel />", "<details", "More ways to search: web discovery and LinkedIn search", "<FindProspectsPanel />"].map((m) => body.indexOf(m));
    expect(at.every((i) => i > -1)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(netNew).not.toContain("NameLookupCard");
  });

  it("the fold opens by itself while discovery finds wait for review", () => {
    expect(netNew).toContain('trpc.prospects.list.useQuery({ verificationStatus: "needs_review", perPage: 10, page: 1 })');
    expect(netNew).toContain('<details key={needsReview > 0 ? "waiting" : "clear"} open={needsReview > 0}');
  });

  it("one rail asks by name or by role; one table answers whichever was asked last", () => {
    const rail = search.slice(search.indexOf('<aside className="space-y-5'), search.indexOf("</aside>"));
    expect(rail.indexOf("{nameForm}")).toBeGreaterThan(-1);
    expect(rail.indexOf("{nameForm}")).toBeLessThan(rail.indexOf("<RailHeading>Or by role, company and place</RailHeading>"));
    expect(rail.indexOf("<RailHeading>Or by role, company and place</RailHeading>")).toBeLessThan(rail.indexOf("{roleFilters()}"));
    expect(search).toContain('{shown === "name" ? nameResults() : roleResults()}');
    // Both searches draw the same six columns.
    expect(search.match(/\{tableHead\(/g)).toHaveLength(2);
    for (const col of ["Person", "Company", "Email", "Source", "Status"]) expect(search, col).toContain(`<th className="px-3 py-2 font-medium">${col}</th>`);
    // Asking switches the table to that search.
    expect(search).toContain('setOutside(null); setPicked(new Set()); setSaved({});\n    setShown("name");');
    expect(search).toContain('setRunId(r.runId); setSelected(new Set()); setShown("role");');
  });

  it("with no database connected the search by name still works", () => {
    const roleAt = search.indexOf("const roleFilters = () => {");
    const noSource = search.indexOf("No prospect-data vendor connected yet");
    expect(roleAt).toBeGreaterThan(-1);
    expect(noSource).toBeGreaterThan(roleAt);
    // The early returns are the role section's, not the panel's.
    const panelBody = search.slice(search.indexOf("export function SourceSearchPanel()"), roleAt);
    expect(panelBody).not.toMatch(/\n  if \(describe\./);
    expect(search).toContain("The search by name still asks LinkedIn.");
  });

  it("says what it is and that looking does not spend", () => {
    expect(netNew).toContain("People in your prospect sources who are not in this workspace yet. Looking is free where a source allows it; nothing is bought until you save, and a save that spends asks first.");
  });
});

describe("the finding tabs left Data tools and the rail", () => {
  it("Data tools keeps five tabs", () => {
    // 2026-12-07: LinkedIn import joined as a tab and the CRM placeholder left.
    expect([...DATA_ENRICHMENT_TABS]).toEqual(["Data health center", "Import contacts", "LinkedIn import", "Job change alerts", "Form enrichment"]);
  });

  it("no rail row and no card is a finding tab; Net new is listed on People's card", () => {
    expect(PRIMARY_TOOLS.some((t) => t.href.includes("tab=find-prospects"))).toBe(false);
    expect(TOOLS.some((t) => /tab=(find-prospects|source-search)/.test(t.href))).toBe(false);
    expect(CARD_TOOLS.some((t) => t.label === "Net new")).toBe(false);
    expect(tabsOf("/v2/people").map((t) => t.label)).toContain("Net new");
    const netNewTool = TOOLS.find((t) => t.href === "/v2/people?tab=net-new")!;
    for (const k of ["find prospects", "source search", "look up by name"]) expect(netNewTool.keywords, k).toContain(k);
  });
});
