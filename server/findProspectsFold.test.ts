/**
 * Find Prospects → Data Enrichment fold (owner ask 2026-08-21), and on to
 * People → Net new (layout step 2, owner 2026-12-06: "go ahead with step 2").
 *
 * A fold has two failure directions (the dead-wiring class): the new home
 * renders the surface but old links 404 or drop their params, or the links
 * work but some nav surface still points at a page that no longer exists.
 * Both directions are asserted here; the slug/URL rules are pure
 * (dataEnrichmentTabs.ts, dependency-free) so the redirect contract is
 * testable without a DOM.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  DATA_ENRICHMENT_TABS, DEFAULT_TAB, PEOPLE_NET_NEW, foldRedirectUrl, isNetNewSlug, netNewUrl, tabFromSlug, tabSlug,
} from "../client/src/pages/usip/dataEnrichmentTabs";

describe("tab slugs — the URL vocabulary", () => {
  it("every tab round-trips through its slug", () => {
    for (const t of DATA_ENRICHMENT_TABS) expect(tabFromSlug(tabSlug(t))).toBe(t);
  });
  it("unknown or absent slugs land on the default tab, never a blank page", () => {
    expect(tabFromSlug(null)).toBe(DEFAULT_TAB);
    expect(tabFromSlug("nonsense")).toBe(DEFAULT_TAB);
  });
  it("Data tools no longer has the two tabs that moved to People", () => {
    expect(DATA_ENRICHMENT_TABS as readonly string[]).not.toContain("Find prospects");
    expect(DATA_ENRICHMENT_TABS as readonly string[]).not.toContain("Source search");
    expect(isNetNewSlug("find-prospects")).toBe(true);
    expect(isNetNewSlug("Source-Search")).toBe(true);
    expect(isNetNewSlug("import-contacts")).toBe(false);
    expect(isNetNewSlug(null)).toBe(false);
  });
});

describe("old deep links land on People → Net new with what they named", () => {
  it("carries runId through (ProspectDetail's Run #N link)", () => {
    expect(foldRedirectUrl("?runId=42")).toBe("/v2/people?tab=net-new&runId=42");
  });
  it("carries a source search's run through", () => {
    expect(netNewUrl("?tab=source-search&searchRun=7")).toBe("/v2/people?tab=net-new&searchRun=7");
  });
  it("the discovery keywords travel as ?discover=, not People's own ?q=", () => {
    const url = netNewUrl("?tab=find-prospects&q=healthcare%20CFOs");
    expect(url).toBe("/v2/people?tab=net-new&discover=healthcare+CFOs");
    expect(new URLSearchParams(url.split("?")[1]).has("q")).toBe(false);
  });
  it("bare visits get just the tab", () => {
    expect(foldRedirectUrl("")).toBe(PEOPLE_NET_NEW);
    expect(netNewUrl("?tab=find-prospects")).toBe(PEOPLE_NET_NEW);
  });
  it("the panel reads ?discover= first, and an old ?q= still", () => {
    const finder = readFileSync("client/src/pages/usip/FindProspects.tsx", "utf8");
    expect(finder).toContain('q: (sp.get("discover") ?? sp.get("q") ?? "").slice(0, 200),');
  });
});

describe("wiring — both directions of the fold", () => {
  const page = readFileSync("client/src/pages/usip/DataEnrichment.tsx", "utf8");
  const finder = readFileSync("client/src/pages/usip/FindProspects.tsx", "utf8");
  const people = readFileSync("client/src/pages/usip/People.tsx", "utf8");
  const netNew = readFileSync("client/src/components/usip/people/NetNewPanel.tsx", "utf8");
  const app = readFileSync("client/src/App.tsx", "utf8");
  const shell = readFileSync("client/src/components/usip/Shell.tsx", "utf8");
  const registry = readFileSync("client/src/lib/toolRegistry.ts", "utf8");

  it("People renders Net new from the address, and Net new renders both search panels", () => {
    expect(people).toContain('const [tab, setTab] = useUrlState("tab", urlParam.oneOf(["saved", "net-new"] as const, "saved"));');
    expect(people).toContain('{tab === "net-new" ? <NetNewPanel /> : (');
    expect(netNew).toContain("<SourceSearchPanel />");
    expect(netNew).toContain("<FindProspectsPanel withNameLookup={false} />");
  });

  it("Data tools renders neither panel, and sends an old ?tab= to People", () => {
    expect(page).not.toContain("FindProspectsPanel");
    expect(page).not.toContain("SourceSearchPanel");
    expect(page).toContain("if (isNetNewSlug(slug)) { setLocation(netNewUrl(window.location.search), { replace: true }); return; }");
    expect(page).toContain("tabFromSlug(new URLSearchParams(window.location.search).get(\"tab\"))");
    expect(page).toContain("window.history.replaceState");
  });

  it("/find-prospects still routes — to a param-preserving redirect, not a 404", () => {
    expect(app).toContain('path="/find-prospects"');
    expect(finder).toContain("export default function FindProspectsRedirect");
    expect(finder).toContain("foldRedirectUrl(window.location.search)");
  });

  it("the panel is exported and the run history consumes discovery.listRuns (which had NO consumer)", () => {
    expect(finder).toContain("export function FindProspectsPanel(");
    expect(finder).toContain("trpc.discovery.listRuns.useQuery");
  });

  it("no sidebar item points at a retired page; the registry row is a tab of People", () => {
    expect(shell).not.toContain('href: "/find-prospects"');
    expect(registry).not.toContain("tab=find-prospects");
    expect(registry).not.toContain("tab=source-search");
    expect(registry).toContain('{ href: "/v2/people?tab=net-new", label: "Net new", icon: Radar, group: "Find", tabOf: "/v2/people",');
  });

  it("every referring link spells People → Net new instead of riding a redirect", () => {
    const detail = readFileSync("client/src/pages/usip/ProspectDetail.tsx", "utf8");
    const social = readFileSync("client/src/components/usip/settings/SocialAccountsSection.tsx", "utf8");
    const hub = readFileSync("client/src/pages/usip/SettingsHub.tsx", "utf8");
    for (const [name, src] of [["People", people], ["ProspectDetail", detail], ["SocialAccountsSection", social], ["SettingsHub", hub]] as const) {
      expect(src, name).not.toContain("tab=find-prospects");
      expect(src, name).not.toContain('"/find-prospects');
      expect(src, name).not.toContain("`/find-prospects");
    }
    expect(people).toContain("`/v2/people?tab=net-new&discover=${encodeURIComponent(q)}`");
    expect(detail).toContain("`/v2/people?tab=net-new&runId=${p.lastDiscoveryRunId}`");
    expect(detail).toContain("`/v2/people?tab=net-new&runId=${r.runId}`");
    expect(social).toContain('navigate("/v2/people?tab=net-new")');
  });

  it("a failed metrics load says so with a retry, instead of rendering error-zeros", () => {
    expect(page).toContain("metricsError");
    expect(page).toContain("Data health metrics failed to load");
    expect(page).toContain("refetchMetrics()");
  });
});
