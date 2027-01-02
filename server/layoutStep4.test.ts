/**
 * Layout step 4 (owner, 2026-12-06: "proceed"): one Analytics, one Inbound,
 * Calendar in Meetings.
 *
 * Step 1 left Analytics, Capture and Meetings as groups of separate pages
 * tied together by link strips (Capture as five sidebar rows). Each is one
 * page with tabs now: ModuleHub draws the tabs and embeds the same page
 * components inside ShellEmbedContext. Each old address redirects to its tab
 * with the query string and the hash kept. Forecast stays with Pipeline.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { ANALYTICS_HOME, COMPANIES_HOME, INBOUND_HOME, LISTS_HOME, MEETINGS_HOME, MODULE_MOVES, moduleTabHref, movedModuleUrl, pickModuleTab } from "../client/src/lib/moduleRoutes";
import { CARD_TOOLS, PRIMARY_TOOLS, TOOLS, tabsOf } from "../client/src/lib/toolRegistry";
import { STRIP_PAGES } from "../client/src/lib/pageStrips";
import { navHelpFor } from "../client/src/lib/helpText";
import { describeScreen } from "../shared/assistantScreen";

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const app = read("client/src/App.tsx");
const hubSrc = read("client/src/components/usip/ModuleHub.tsx");

/** A hub file's tabs, in order: [id, page file]. */
function tabsIn(file: string): Array<[string, string]> {
  const s = read(`client/src/pages/usip/${file}`);
  return Array.from(s.matchAll(/\{ id: "([a-z-]+)", label: "[^"]+", title: "[^"]+", Page: lazyChunk\(\(\) => import\("@\/pages\/usip\/([A-Za-z0-9]+)"\)\)/g)).map((m) => [m[1], m[2]]);
}

describe("old addresses land on their tab, with what they carried", () => {
  it("keeps the query string and the hash", () => {
    expect(movedModuleUrl("/reports", "?report=12")).toBe("/v2/analytics/reports?report=12");
    expect(movedModuleUrl("/v2/chat", "session=abc")).toBe("/v2/inbound/chat-agents?session=abc");
    expect(movedModuleUrl("/leads", "?status=new", "#top")).toBe("/v2/inbound/leads?status=new#top");
    expect(movedModuleUrl("/calendar/", "?", "#")).toBe("/v2/meetings/calendar");
  });

  it("an address that did not move is left alone, the lead page and Forecast included", () => {
    expect(movedModuleUrl("/leads/12")).toBeNull();
    // /forecast is a retired route (lib/retiredRoutes), not a tab move.
    expect(movedModuleUrl("/forecast")).toBeNull();
    expect(movedModuleUrl("/v2/analytics")).toBeNull();
  });

  it("each old address names a tab its hub has", () => {
    const tabs: Record<string, string[]> = {
      [ANALYTICS_HOME]: tabsIn("AnalyticsHub.tsx").map(([id]) => id),
      [INBOUND_HOME]: tabsIn("InboundHub.tsx").map(([id]) => id),
      [MEETINGS_HOME]: tabsIn("MeetingsHub.tsx").map(([id]) => id),
      // Lists joined on 2026-12-07 (Segments and Auto-enroll rules).
      [LISTS_HOME]: tabsIn("ListsHub.tsx").map(([id]) => id),
      // Companies joined the same day (Mindmaps).
      [COMPANIES_HOME]: tabsIn("CompaniesHub.tsx").map(([id]) => id),
    };
    expect(Object.keys(MODULE_MOVES).sort()).toEqual([
      "/are/performance", "/calendar", "/dashboards", "/email-analytics", "/leads", "/mindmaps", "/quota", "/reports",
      "/segment-rules", "/segments",
      "/v2/analytics/email", "/v2/chat", "/v2/forms", "/v2/landing-pages", "/v2/website-visitors",
    ]);
    for (const [from, to] of Object.entries(MODULE_MOVES)) {
      // A hub's own address is its first tab (Email became a section of Overview).
      if (tabs[to]) continue;
      const home = to.slice(0, to.lastIndexOf("/"));
      expect(tabs[home], from).toContain(to.slice(to.lastIndexOf("/") + 1));
    }
  });

  it("the router sends each old address to the redirect, and each hub takes a tab", () => {
    for (const from of Object.keys(MODULE_MOVES)) {
      expect(app, from).toContain(`<Route path="${from}"><MovedToTab from="${from}" /></Route>`);
    }
    expect(app).toContain('navigate(movedModuleUrl(from, window.location.search, window.location.hash) ?? "/", { replace: true });');
    expect(app).toContain('<Route path="/v2/analytics/:tab?"><AuthGate><AnalyticsHub /></AuthGate></Route>');
    expect(app).toContain('<Route path="/v2/inbound/:tab?"><AuthGate><InboundHub /></AuthGate></Route>');
    expect(app).toContain('<Route path="/v2/meetings/:tab?"><AuthGate><MeetingsHub /></AuthGate></Route>');
    expect(app).toContain('<Route path="/leads/:id"><AuthGate><LeadDetail /></AuthGate></Route>');
    expect(app).toContain('<Route path="/forecast"><AuthGate><RetiredRedirect from="/forecast" /></AuthGate></Route>');
    // The Email tab's address is matched before the hub's :tab route.
    expect(app.indexOf('<Route path="/v2/analytics/email">')).toBeGreaterThan(-1);
    expect(app.slice(app.indexOf('<Route path="/v2/analytics/email">'))).toContain('<Route path="/v2/analytics/:tab?">');
  });
});

describe("the hubs", () => {
  it("Analytics has the review's tabs, Overview first, and Quota with them", () => {
    expect(tabsIn("AnalyticsHub.tsx")).toEqual([
      ["overview", "AnalyticsV2"], ["campaign-results", "AREPerformance"],
      ["reports", "Reports"], ["dashboards", "Dashboards"], ["quota", "Quota"], ["monday-brief", "MondayBrief"],
    ]);
  });

  it("Inbound holds the five Capture pages, Leads first, two of them for admins", () => {
    expect(tabsIn("InboundHub.tsx")).toEqual([
      ["leads", "Leads"], ["website-visitors", "WebsiteVisitors"], ["forms", "FormsV2"], ["landing-pages", "LandingPages"], ["chat-agents", "ChatAgents"],
    ]);
    const s = read("client/src/pages/usip/InboundHub.tsx");
    expect(s).toMatch(/id: "landing-pages"[^\n]*adminOnly: true/);
    expect(s).toMatch(/id: "chat-agents"[^\n]*adminOnly: true/);
    expect(s).not.toMatch(/id: "(leads|website-visitors|forms)"[^\n]*adminOnly/);
  });

  it("Meetings has the list and the calendar", () => {
    expect(tabsIn("MeetingsHub.tsx")).toEqual([["meetings", "MeetingsV2"], ["calendar", "Calendar"]]);
  });

  it("a hub embeds its page inside the Shell's embed context, under one row of tabs", () => {
    expect(hubSrc).toContain("<Shell title={name} byProduct={shown?.byProduct}>");
    expect(hubSrc).toContain("<ShellEmbedContext.Provider value={true}>");
    expect(hubSrc).toContain("<shown.Page />");
    // A member never sees an admin tab listed, and a name that is no tab goes home.
    expect(hubSrc).toContain("const visible = tabs.filter((t) => !t.adminOnly || isAdmin);");
    expect(hubSrc).toContain("navigate(`${home}${window.location.search}`, { replace: true });");
    // The panel remounts on a workspace switch, so nothing crosses workspaces.
    expect(hubSrc).toContain("key={`${currentWorkspace?.id ?? 0}:${shown.id}`}");
  });

  it("the tab rule: the first visible tab with no name, the named one, nothing for an unknown or forbidden name", () => {
        const P = () => null;
    const tabs = [
      { id: "a", label: "A", title: "", Page: P },
      { id: "b", label: "B", title: "", Page: P, adminOnly: true },
      { id: "c", label: "C", title: "", Page: P },
    ];
    expect(pickModuleTab(tabs, undefined, false)?.id).toBe("a");
    expect(pickModuleTab(tabs, "c", false)?.id).toBe("c");
    expect(pickModuleTab(tabs, "b", true)?.id).toBe("b");
    expect(pickModuleTab(tabs, "b", false)).toBeNull();
    expect(pickModuleTab(tabs, "zzz", true)).toBeNull();
    // With no name, a member lands on the first tab they may see, not an admin one.
    const adminFirst = [tabs[1], tabs[0]];
    expect(pickModuleTab(adminFirst, undefined, false)?.id).toBe("a");
    expect(pickModuleTab(adminFirst, undefined, true)?.id).toBe("b");
    expect(moduleTabHref("/m", tabs, tabs[0])).toBe("/m");
    expect(moduleTabHref("/m", tabs, tabs[2])).toBe("/m/c");
  });

  it("the pages that became tabs no longer draw the strips the tabs replaced", () => {
    const strips = read("client/src/lib/pageStrips.ts");
    expect(strips).not.toContain("ANALYTICS_STRIP");
    expect(strips).not.toContain("MEETINGS_STRIP");
    for (const f of ["AnalyticsV2", "Reports", "Dashboards", "Quota", "EmailAnalytics", "MeetingsV2", "Calendar"]) {
      expect(read(`client/src/pages/usip/${f}.tsx`), f).not.toContain("<SubNav");
    }
  });

  it("pages that navigate to themselves use their tab's address, not the old one", () => {
    expect(read("client/src/pages/usip/Reports.tsx")).toContain('navigate("/v2/analytics/reports", { replace: true });');
    expect(read("client/src/lib/reportLinks.ts")).not.toMatch(/[`"]\/reports[?`"]/);
    expect(read("client/src/pages/usip/LeadDetail.tsx")).toContain('back={{ href: "/v2/inbound/leads", label: "Leads" }}');
  });
});

describe("Forecast is part of Pipeline", () => {
  // Since 2026-12-07 the forecast call is the top of the board's Forecast
  // view (server/redundantThree.test.ts); no strip is needed to join them.
  it("no strip, and the registry points at the view", () => {
    expect(STRIP_PAGES["pages/usip/Pipeline.tsx"]).toBeUndefined();
    expect(STRIP_PAGES["pages/usip/Forecast.tsx"]).toBeUndefined();
    expect(read("client/src/pages/usip/Pipeline.tsx")).not.toContain("SubNav");
    expect(TOOLS.find((t) => t.href === "/pipeline?view=forecast")?.tabOf).toBe("/pipeline");
  });
});

describe("every way in points at the tabs", () => {
  it("Capture is one sidebar row, and each tab is listed on its card", () => {
    expect(PRIMARY_TOOLS.filter((t) => t.group === "Capture").map((t) => t.href)).toEqual(["/v2/inbound"]);
    expect(tabsOf("/v2/inbound").map((t) => t.href)).toEqual([
      "/v2/inbound/leads", "/v2/inbound/website-visitors", "/v2/inbound/forms", "/v2/inbound/landing-pages", "/v2/inbound/chat-agents",
    ]);
    for (const h of ["/v2/analytics/campaign-results", "/v2/analytics#email", "/v2/analytics/reports", "/v2/analytics/dashboards", "/v2/analytics/quota"]) {
      expect(tabsOf("/v2/analytics").map((t) => t.href), h).toContain(h);
    }
    expect(tabsOf("/v2/meetings").map((t) => t.href)).toEqual(["/v2/meetings/calendar"]);
    expect(CARD_TOOLS.some((t) => t.href === "/v2/inbound")).toBe(true);
  });

  it("no tool, help entry or screen name keeps an old address", () => {
    const old = new Set(Object.keys(MODULE_MOVES));
    for (const t of TOOLS) expect(old.has(t.href.split(/[?#]/)[0]), t.label).toBe(false);
    for (const t of TOOLS.filter((x) => x.href.startsWith("/v2/inbound") || x.href.startsWith("/v2/analytics"))) {
      expect(navHelpFor(t.href), t.href).toBeTruthy();
    }
    expect(describeScreen("/v2/inbound/forms")?.page).toBe("Forms");
    expect(describeScreen("/v2/inbound")?.page).toBe("Inbound");
    expect(describeScreen("/v2/analytics/campaign-results")?.page).toBe("Campaign results");
  });

  it("server links, tours and Elsie's map use the new addresses", async () => {
    expect(read("server/routers/chatAgents.ts")).toContain("appUrl(`/v2/inbound/chat-agents?session=${token}`)");
    expect(read("server/services/reportScheduler.ts")).toContain('appUrl("/v2/analytics/reports")');
    const help = read("server/seedHelpContent.ts");
    for (const from of Object.keys(MODULE_MOVES)) {
      expect(help, from).not.toContain(`route: "${from}"`);
      expect(help, from).not.toContain(`routeTo: "${from}"`);
    }
    expect(read("server/seedTours.ts")).not.toContain('routeTo: "/leads"');
    const { PRODUCT_KNOWLEDGE } = await import("./productKnowledge");
    expect(PRODUCT_KNOWLEDGE).toContain("Capture → Inbound /v2/inbound (tabs /v2/inbound/ID:");
    expect(PRODUCT_KNOWLEDGE).toContain("Analytics /v2/analytics (tabs /v2/analytics/ID: overview, campaign-results, reports, dashboards, quota, monday-brief; Email section /v2/analytics#email on Overview)");
    expect(PRODUCT_KNOWLEDGE).toContain("tab Calendar /v2/meetings/calendar");
    for (const from of Object.keys(MODULE_MOVES)) expect(PRODUCT_KNOWLEDGE, from).not.toMatch(new RegExp(`[ (]${from.replace(/\//g, "\\/")}[ ,;).]`));
    // The limit and its reasons are kept in productKnowledge.test.ts.
    expect(PRODUCT_KNOWLEDGE.length).toBeLessThan(16570);
  });
});
