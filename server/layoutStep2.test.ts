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

describe("Net new is one place, in the order a rep reaches for it", () => {
  it("name, then role and place, then web discovery and LinkedIn", () => {
    const body = netNew.slice(netNew.indexOf("export function NetNewPanel()"));
    const at = ["<NameLookupCard />", "<SourceSearchPanel />", "<FindProspectsPanel withNameLookup={false} />"].map((m) => body.indexOf(m));
    expect(at.every((i) => i > -1)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it("says what it is and that looking does not spend", () => {
    expect(netNew).toContain("People in your prospect sources who are not in this workspace yet. Looking is free where a source allows it; nothing is bought until you save, and a save that spends asks first.");
  });
});

describe("the finding tabs left Data tools and the rail", () => {
  it("Data tools keeps five tabs", () => {
    expect([...DATA_ENRICHMENT_TABS]).toEqual(["Data health center", "Import contacts", "CRM", "Job change alerts", "Form enrichment"]);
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
