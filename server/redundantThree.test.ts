/**
 * Three redundant tools (2026-12-07, owner: "do the three redundant tools").
 *
 * 1. Prompt templates: a library of prompts no AI generator read. The Settings
 *    section, its page and its router are gone; the email_prompt_templates
 *    rows stay in the database. /prompt-templates opens Brand voice, which is
 *    what shapes AI-written email.
 * 2. Analytics' Email tab: Overview already gave the open and click rates.
 *    What only the tab had (the split by send path, bounce health, the daily
 *    chart, the per-send table) is the Email section at the foot of Overview;
 *    /email-analytics and /v2/analytics/email open Overview at #email.
 * 3. Two forecasts: the /forecast page (the call by fiscal period) and the
 *    board's Forecast view (the weighted pipeline). One view now holds both,
 *    the call first; /forecast opens /pipeline?view=forecast.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SETTINGS_MOVES, movedSettingsUrl } from "../client/src/lib/settingsRoutes";
import { HUB_SECTION_ALIASES } from "../client/src/lib/settingsSearch";
import { ANALYTICS_HOME, MODULE_ANCHORS, movedModuleUrl } from "../client/src/lib/moduleRoutes";
import { RETIRED_ROUTES, retiredRedirectUrl } from "../client/src/lib/retiredRoutes";
import { STRIP_PAGES } from "../client/src/lib/pageStrips";
import { TOOLS } from "../client/src/lib/toolRegistry";
import { NAV_HELP } from "../client/src/lib/helpText";

const root = join(__dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8").replace(/\r\n/g, "\n");
/** The text between two markers, both required, so a missing one fails instead of passing on -1. */
function block(src: string, from: string, to: string): string {
  const i = src.indexOf(from);
  expect(i, from).toBeGreaterThan(-1);
  const j = src.indexOf(to, i + from.length);
  expect(j, to).toBeGreaterThan(-1);
  return src.slice(i, j);
}

describe("1. Prompt templates are removed; the data stays", () => {
  it("no page, Settings section, router or assistant action is left", () => {
    expect(existsSync(join(root, "client/src/pages/usip/PromptTemplates.tsx"))).toBe(false);
    const hub = read("client/src/pages/usip/SettingsHub.tsx");
    expect(hub).not.toContain('id: "prompt-templates"');
    expect(hub).not.toContain("PromptTemplates");
    const routers = read("server/routers.ts");
    expect(routers).not.toContain("promptTemplates:");
    expect(routers).not.toContain("emailPromptTemplatesRouter");
    expect(read("server/routers/emailBuilder.ts")).not.toContain("emailPromptTemplates");
    expect(read("server/services/assistantActionCatalog.ts")).not.toContain("promptTemplates.");
    expect(TOOLS.some((t) => t.href.includes("prompt-templates"))).toBe(false);
    expect(read("client/src/pages/usip/BrandVoice.tsx")).not.toContain("prompt-templates");
  });

  it("the table and its rows are kept", () => {
    expect(read("drizzle/schema.ts")).toContain("export const emailPromptTemplates");
  });

  it("the old address and the old section id open Brand voice", () => {
    expect(SETTINGS_MOVES["/prompt-templates"]).toBe("brand-voice");
    expect(movedSettingsUrl("/prompt-templates")).toBe("/v2/settings/brand-voice");
    expect(HUB_SECTION_ALIASES["prompt-templates"]).toBe("brand-voice");
    expect(read("client/src/App.tsx")).toContain('<Route path="/prompt-templates"><MovedToSettings from="/prompt-templates" /></Route>');
  });

  it("the help says it was removed and where to go instead", async () => {
    const help = read("server/seedHelpContent.ts");
    const article = block(help, 'slug: "prompt-templates",', "`,\n  },");
    expect(article).toContain('title: "Prompt Templates (removed)"');
    expect(article).toContain("**Prompt Templates was removed on 7 December 2026.**");
    expect(article).toContain("**Brand voice**");
    expect(article).not.toContain("**New Template**");
    const { PRODUCT_KNOWLEDGE } = await import("./productKnowledge");
    expect(PRODUCT_KNOWLEDGE).not.toContain("prompt-templates");
    expect(read("server/seedHelpOperatorManual.ts")).not.toMatch(/prompt templates/i);
  });
});

describe("2. Analytics' Email tab is the Email section of Overview", () => {
  it("Analytics has no Email tab", () => {
    const hub = read("client/src/pages/usip/AnalyticsHub.tsx");
    expect(block(hub, "export const ANALYTICS_TABS", "];")).not.toContain('id: "email"');
  });

  it("Overview renders the section, lazily, at its foot", () => {
    const ov = read("client/src/pages/usip/AnalyticsV2.tsx");
    expect(ov).toContain('const EmailSection = lazyChunk(() => import("@/pages/usip/EmailAnalytics"));');
    const foot = block(ov, "Outreach performance", "</Shell>");
    expect(foot).toContain("<EmailSection />");
    expect(foot).toContain("<Suspense");
  });

  it("the section keeps what only the tab had, without a page frame of its own", () => {
    const em = read("client/src/pages/usip/EmailAnalytics.tsx");
    expect(em).toContain('<section id="email"');
    expect(em).not.toMatch(/<Shell\b|<PageHeader\b/);
    for (const q of ["getAnalyticsSummary", "getBounceStats", "getTrackingTimeSeries", "getTrackingOverview"]) {
      expect(em, q).toContain(`trpc.smtpConfig.${q}.useQuery`);
    }
    expect(em).toContain("Bounce Health");
    // The cards fit the section's width, not the window's (2026-12-08): five
    // to a row at a 1024px window left each card's text ~40px wide.
    const cards = block(em, '<StatCard\n          label="Emails Sent"', "Bounce Health Card");
    expect(em.slice(em.indexOf("grid-cols-[repeat(auto-fit,minmax(14rem,1fr))]"))).toContain(cards);
    expect(em).not.toMatch(/lg:grid-cols-5/);
    expect(em).toContain('window.location.hash === "#email"');
  });

  it("the old addresses open Overview at #email, keeping a query and a hash of their own", () => {
    expect(MODULE_ANCHORS["/email-analytics"]).toBe("email");
    expect(movedModuleUrl("/email-analytics")).toBe(`${ANALYTICS_HOME}#email`);
    expect(movedModuleUrl("/email-analytics", "?days=7")).toBe("/v2/analytics?days=7#email");
    expect(movedModuleUrl("/email-analytics", "", "#bounces")).toBe("/v2/analytics#bounces");
    expect(movedModuleUrl("/v2/analytics/email/")).toBe("/v2/analytics#email");
    // A tab that moved keeps no anchor it did not ask for.
    expect(movedModuleUrl("/reports")).toBe("/v2/analytics/reports");
    const app = read("client/src/App.tsx");
    expect(app).toContain('<Route path="/email-analytics"><MovedToTab from="/email-analytics" /></Route>');
    const email = app.indexOf('<Route path="/v2/analytics/email"><MovedToTab from="/v2/analytics/email" /></Route>');
    expect(email).toBeGreaterThan(-1);
    expect(app.slice(email)).toContain('<Route path="/v2/analytics/:tab?">');
  });

  it("every way in names the section", () => {
    const t = TOOLS.find((x) => x.label === "Email" && x.tabOf === "/v2/analytics");
    expect(t?.href).toBe("/v2/analytics#email");
    expect(NAV_HELP["/v2/analytics#email"]?.body).toBeTruthy();
    expect(NAV_HELP["/v2/analytics/email"]).toBeUndefined();
    expect(read("client/src/pages/usip/Sequences.tsx")).toContain('href: "/v2/analytics#email"');
    for (const f of ["client/src/lib/toolRegistry.ts", "client/src/lib/helpText.ts", "shared/assistantScreen.ts", "server/productKnowledge.ts", "server/seedHelpOperatorManual.ts", "server/seedHelpContent.ts"]) {
      expect(read(f), f).not.toContain("/v2/analytics/email");
    }
  });
});

describe("3. One forecast: the call is part of Pipeline's Forecast view", () => {
  it("/forecast is a retired route to the view, keeping the query", () => {
    expect(RETIRED_ROUTES["/forecast"]).toBe("/pipeline?view=forecast");
    expect(retiredRedirectUrl("/forecast")).toBe("/pipeline?view=forecast");
    expect(retiredRedirectUrl("/forecast", { search: "?owner=3" })).toBe("/pipeline?view=forecast&owner=3");
    // The target's own key wins: an old link cannot land on the board.
    expect(retiredRedirectUrl("/forecast", { search: "view=board" })).toBe("/pipeline?view=forecast");
    const app = read("client/src/App.tsx");
    expect(app).toContain('<Route path="/forecast"><AuthGate><RetiredRedirect from="/forecast" /></AuthGate></Route>');
    expect(app).not.toContain('import("@/pages/usip/Forecast")');
  });

  it("the call is a section, not a page", () => {
    const fc = read("client/src/pages/usip/Forecast.tsx");
    expect(fc).toContain("export function ForecastCall()");
    expect(fc).not.toContain("export default");
    expect(fc).not.toMatch(/<Shell\b|<PageHeader\b|<SubNav\b/);
    expect(fc).toContain('<section aria-labelledby="forecast-call-heading"');
    expect(fc).toContain("trpc.opportunities.forecastCall.useQuery({ period })");
  });

  it("the Forecast view shows the call, then the weighted pipeline", () => {
    const pl = read("client/src/pages/usip/Pipeline.tsx");
    expect(pl).toContain('import { ForecastCall } from "@/pages/usip/Forecast";');
    const view = block(pl, "function ForecastView(", "function WeightedPipeline(");
    const call = block(view, "<ForecastCall />", "<WeightedPipeline ");
    expect(call).toContain('id="weighted-pipeline-heading"');
    expect(view).toContain("<WeightedPipeline scope={scope} scopeLabel={scopeLabel} />");
    expect(block(pl, "function WeightedPipeline(", "/* ─── ")).toContain("trpc.forecastAi.generateCommentary.useMutation");
    expect(pl).toContain('{view === "forecast" ? (\n        <ForecastView scope={boardInput} scopeLabel={scopeLabel} />');
  });

  it("no strip joins two forecasts any more, and the registry points at the view", () => {
    expect(Object.keys(STRIP_PAGES).filter((p) => /Pipeline|Forecast/.test(p))).toEqual([]);
    expect(read("client/src/lib/pageStrips.ts")).not.toContain("PIPELINE_STRIP");
    expect(read("client/src/pages/usip/Pipeline.tsx")).not.toContain("SubNav");
    const t = TOOLS.find((x) => x.label === "Forecast");
    expect(t?.href).toBe("/pipeline?view=forecast");
    expect(t?.tabOf).toBe("/pipeline");
    expect(TOOLS.some((x) => x.href === "/forecast")).toBe(false);
    expect(NAV_HELP["/pipeline?view=forecast"]?.body).toBeTruthy();
  });

  it("the help describes one forecast", () => {
    const help = read("server/seedHelpContent.ts");
    const article = block(help, 'slug: "forecast-page",', "`,\n  },");
    expect(article).toContain("switch from **Board** to **Forecast**");
    expect(article).toContain("**The weighted pipeline.**");
    expect(article).not.toContain("on its strip");
    expect(help).not.toContain("the **Forecast** page");
    expect(read("server/seedHelpOperatorManual.ts")).not.toContain("(/forecast) shows");
  });
});
