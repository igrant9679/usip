/**
 * Owner (2026-09-04): "Add the Dashboard and some of the other menus (that
 * are still relevant and working properly) back to the main navigation
 * (where appropriate)."
 *
 * What came back, and where: Dashboard at the top (Daily), Lists + Tasks
 * under CRM, Campaigns + Social under Outreach, and Analytics as a rail
 * section again (Analytics, Reports, Dashboards, Engine Performance,
 * Forecast). What stayed off, and why: Email Analytics reads drafts only
 * (audit 2026-09-02) and would understate every campaign; Broadcasts does
 * not send. The rail still renders ONLY from the registry, and the Daily
 * row from TOP_LINKS — both are pinned so the two cannot drift.
 *
 * Owner again (2026-09-20): "also bring back the traditional Sales Pipeline
 * page". Same failure, narrower: /pipeline was never deleted or broken — it
 * had simply lost its registry entry, so the rail, the Library and Ctrl+K
 * could not see it and only a typed URL reached it.
 *
 * Owner again (2026-12-06, "go ahead with step 1" of the layout review): the
 * rail became five modules with one row per page you work in. Each page the
 * owner brought back is still one click from the rail, which is what these
 * pins now hold: Dashboard is Home's Pipeline view, Reports, Dashboards,
 * Forecast and Campaign results are the Analytics strip, and Pipeline (the
 * Sales Pipeline page) is a rail row of its own in Close.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PRIMARY_TOOLS, TOOLS } from "../client/src/lib/toolRegistry";
import { NAV_HELP } from "../client/src/lib/helpText";

const client = (...p: string[]) => readFileSync(join(__dirname, "..", "client", "src", ...p), "utf8");
const primaryHrefs = new Set(PRIMARY_TOOLS.map((t) => t.href));
const tool = (href: string) => TOOLS.find((t) => t.href === href)!;

describe("what came back to the rail is still one click from it", () => {
  it("Dashboard: Home's Pipeline view, a link on Home's card, found by its old name", () => {
    const DASH = "/v2/home?view=pipeline";
    expect(tool(DASH)).toBeTruthy();
    expect(tool(DASH).tabOf).toBe("/v2/home");
    expect(tool(DASH).keywords).toContain("dashboard");
    expect(primaryHrefs.has("/v2/home")).toBe(true);
    const shell = client("components", "usip", "Shell.tsx");
    const top = shell.slice(shell.indexOf("const TOP_LINKS"), shell.indexOf("// THE RAIL IS A BUDGET"));
    expect(top).toContain('{ href: "/v2/home", label: "Home", icon: Home');
    // The Home page's view switch is the one click.
    expect(client("pages", "usip", "Home.tsx")).toContain('<Shell title="Home">');
    expect(NAV_HELP["/v2/home"]?.body).toBeTruthy();
  });

  it("Lists in Find, Tasks with the daily links, Campaigns and LinkedIn in Engage", () => {
    for (const [href, group] of [["/v2/lists", "Find"], ["/v2/tasks", "Daily"], ["/are/campaigns", "Engage"], ["/social", "Engage"]] as const) {
      expect(tool(href).group, href).toBe(group);
      expect(primaryHrefs.has(href), href).toBe(true);
      expect(NAV_HELP[href]?.body, href).toBeTruthy();
    }
    // One "Campaigns" in the palette: the engine's list. Broadcasts (/campaigns)
    // was retired on 2026-10-27 (phase 5 item 2).
    expect(tool("/are/campaigns").label).toBe("Campaigns");
    expect(TOOLS.filter((t) => t.label === "Campaigns")).toHaveLength(1);
  });

  // Since layout step 4 (2026-12-06) the working pages are Analytics' tabs
  // (pages/usip/AnalyticsHub). Forecast was on a Pipeline strip; since
  // 2026-12-07 it is the board's Forecast view, the one forecast.
  it("Analytics is on the rail, and its working pages are its tabs", () => {
    expect(primaryHrefs.has("/v2/analytics")).toBe(true);
    expect(tool("/v2/analytics").group).toBe("Automate and measure");
    for (const href of ["/v2/analytics/reports", "/v2/analytics/dashboards", "/v2/analytics/campaign-results"]) {
      expect(tool(href).tabOf, href).toBe("/v2/analytics");
      expect(NAV_HELP[href]?.body, href).toBeTruthy();
    }
    expect(tool("/pipeline?view=forecast").tabOf).toBe("/pipeline");
    expect(client("pages", "usip", "Pipeline.tsx")).toContain("<ForecastCall />");
  });

  it("Pipeline (the Sales Pipeline page): a rail row in Close with help copy, route and page intact", () => {
    // 2026-09-20: the restore was a registry entry, nothing else. Pinning the
    // route and the page file too, because the diagnosis that made this a
    // one-line fix ("the page still works, it is only invisible") is exactly
    // the thing a later deletion would silently invalidate.
    expect(tool("/pipeline")).toBeTruthy();
    expect(tool("/pipeline").group).toBe("Close");
    // Named as its page is headed since layout step 1; the old name searches.
    expect(tool("/pipeline").label).toBe("Pipeline");
    expect(tool("/pipeline").keywords).toContain("sales pipeline");
    expect(primaryHrefs.has("/pipeline")).toBe(true);
    expect(NAV_HELP["/pipeline"]?.body).toBeTruthy();
    expect(client("App.tsx")).toContain('path="/pipeline"');
    expect(existsSync(join(__dirname, "..", "client", "src", "pages", "usip", "Pipeline.tsx"))).toBe(true);
  });

  // 2026-11-08 (batch CONB, U13): the pair is one board now. /v2/deals folded
  // into /pipeline (autopilot, alerts, Move menu came across) and redirects.
  it("Pipeline is THE deal board: one row with the autopilot, the alerts and the forecast", () => {
    expect(TOOLS.some((t) => t.href === "/v2/deals")).toBe(false);
    expect(tool("/pipeline").description).toMatch(/autopilot/i);
    expect(tool("/pipeline").description).toMatch(/alerts/i);
    expect(tool("/pipeline").description).toMatch(/forecast/i);
    expect(tool("/pipeline").keywords).toContain("deals");
  });
});

describe("what stayed off, on purpose", () => {
  // Email Analytics counts campaign email too since the metrics module
  // (F44/O42); since 2026-12-07 it is a section of Analytics Overview.
  it("Email Analytics stays off the rail: it is the Email section of Overview", () => {
    expect(primaryHrefs.has("/v2/analytics#email")).toBe(false);
    expect(tool("/v2/analytics#email").tabOf).toBe("/v2/analytics");
    expect(tool("/v2/analytics#email").description).toContain("section of Overview");
  });
  it("Broadcasts is gone from the palette entirely, not merely off the rail", () => {
    expect(primaryHrefs.has("/campaigns")).toBe(false);
    expect(TOOLS.some((t) => t.href === "/campaigns")).toBe(false);
    expect(TOOLS.some((t) => t.label === "Broadcasts")).toBe(false);
  });
  it("the rail is still a budget: under 30 entries, every one from the registry", () => {
    expect(PRIMARY_TOOLS.length).toBeLessThan(30);
    const shell = client("components", "usip", "Shell.tsx");
    expect(shell).toContain('items: PRIMARY_TOOLS.filter((t) => t.group === m.group && t.group !== "Daily")');
  });
});
