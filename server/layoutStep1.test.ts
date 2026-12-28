/**
 * Layout step 1 (owner, 2026-12-06: "go ahead with step 1" of the Velocity
 * layout review). The sidebar became five modules named as verbs, All Tools
 * became one card per page, labels match the headings of the pages they open,
 * and the top bar lost colour theme and dark mode to the person's own menu.
 *
 * What these pins hold, so the next change cannot quietly undo it:
 *  - the rail is the daily three, then Find → Capture → Engage → Close →
 *    Automate and measure, then All tools, Help Center and Settings;
 *  - a page that left the rail is still one click from it: a strip on the
 *    page it belongs with renders on BOTH pages, and its labels are the
 *    registry's labels;
 *  - a tab entry points at a card, so All Tools never lists a link under a
 *    card that is not there;
 *  - each renamed rail row opens a page headed with the same words.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CARD_TOOLS, PRIMARY_TOOLS, TOOLS, TOOL_GROUPS, tabsOf } from "../client/src/lib/toolRegistry";
import { STRIP_PAGES } from "../client/src/lib/pageStrips";

const client = (...p: string[]) => readFileSync(join(__dirname, "..", "client", "src", ...p), "utf8");
const byHref = new Map(TOOLS.map((t) => [t.href, t]));

describe("the rail is five modules between the daily links and Settings", () => {
  it("rail rows, module by module, in the order the work happens", () => {
    const rail = (g: string) => PRIMARY_TOOLS.filter((t) => t.group === g).map((t) => t.label);
    expect(rail("Daily")).toEqual(["Home", "Inbox", "Tasks"]);
    // Layout step 2 (2026-12-06) folded Find prospects into People's Net new tab.
    expect(rail("Find")).toEqual(["People", "Companies", "Lists", "Data tools"]);
    // Layout step 4 (2026-12-06) made the five Capture rows one Inbound page with tabs.
    expect(rail("Capture")).toEqual(["Inbound"]);
    expect(rail("Engage")).toEqual(["Campaigns", "Playbooks", "Sequences", "Emails", "Calls", "LinkedIn"]);
    expect(rail("Close")).toEqual(["Meetings", "Pipeline", "Proposals", "Customers"]);
    expect(rail("Automate and measure")).toEqual(["Autopilots", "Research", "Analytics"]);
    expect(rail("Settings and help")).toEqual([]);
    expect(TOOL_GROUPS).toEqual(["Daily", "Find", "Capture", "Engage", "Close", "Automate and measure", "Settings and help"]);
  });

  it("the Shell's daily row is the registry's daily rail, in the same order", () => {
    const shell = client("components", "usip", "Shell.tsx");
    const top = shell.slice(shell.indexOf("const TOP_LINKS"), shell.indexOf("// THE RAIL IS A BUDGET"));
    const hrefs = [...top.matchAll(/href: "([^"]+)"/g)].map((m) => m[1]);
    expect(hrefs).toEqual(PRIMARY_TOOLS.filter((t) => t.group === "Daily").map((t) => t.href));
  });

  it("a row for a page yields to a rail row for one of its tabs", () => {
    // Data tools (/v2/data-enrichment) and Find prospects (its ?tab=) were both
    // rail rows until layout step 2; the rule stays for the next such pair.
    const shell = client("components", "usip", "Shell.tsx");
    const fn = shell.slice(shell.indexOf("const renderNavLink = "), shell.indexOf("const renderSection = "));
    expect(fn).toContain("const tabRowActive = !hrefQuery && PRIMARY_TOOLS.some((t) => {");
    expect(fn).toContain(": !tabRowActive && (location === l.href");
  });
});

describe("All Tools is one card per page", () => {
  it("every tab entry points at a card", () => {
    const cards = new Set(CARD_TOOLS.map((t) => t.href));
    const orphans = TOOLS.filter((t) => t.tabOf && !cards.has(t.tabOf)).map((t) => `${t.label} → ${t.tabOf}`);
    expect(orphans).toEqual([]);
  });

  it("no two entries share a label or an address", () => {
    const labels = TOOLS.map((t) => t.label);
    expect(labels.filter((l, i) => labels.indexOf(l) !== i)).toEqual([]);
    const hrefs = TOOLS.map((t) => t.href);
    expect(hrefs.filter((h, i) => hrefs.indexOf(h) !== i)).toEqual([]);
  });

  it("the cards that opened another card's page are links on that page's card now", () => {
    for (const [href, parent] of [
      ["/v2/home?view=pipeline", "/v2/home"],
      // Find prospects and Source search are People's Net new tab since step 2.
      ["/v2/people?tab=net-new", "/v2/people"],
      ["/v2/data-enrichment?tab=import-contacts", "/v2/data-enrichment"],
      ["/v2/data-enrichment?tab=data-health-center", "/v2/data-enrichment"],
      ["/v2/lists?type=people", "/v2/lists"],
      ["/v2/lists?type=companies", "/v2/lists"],
      ["/pipeline#alerts", "/pipeline"],
      ["/v2/emails?status=awaiting&source=ai_draft", "/v2/emails"],
      ["/v2/emails?status=awaiting&source=sequence", "/v2/emails"],
    ] as const) {
      expect(byHref.get(href)?.tabOf, href).toBe(parent);
      expect(tabsOf(parent).map((t) => t.href), parent).toContain(href);
    }
  });

  it("pages that had no card have one", () => {
    for (const href of ["/are/approvals", "/are/settings", "/v2/settings/pipelines", "/v2/settings/territories", "/v2/analytics/quota", "/v2/settings/scim", "/v2/settings/notifications"]) {
      expect(byHref.has(href), href).toBe(true);
    }
  });

  it("the page renders cards from CARD_TOOLS with each card's tabs on it, under the name All tools", () => {
    const page = client("pages", "usip", "Library.tsx");
    expect(page).toContain("CARD_TOOLS.filter(");
    expect(page).toContain("const tabs = tabsOf(t.href).filter((c) => !c.adminOnly || isAdmin);");
    expect(page).toContain('<Shell title="All tools">');
    expect(page).toContain('title="All tools"');
    // A search that matches only a tab still finds its page's card.
    expect(page).toContain("tabsOf(t.href).some((c) => matched.has(c.href))");
  });
});

describe("nothing that left the rail is more than one click from it", () => {
  it("every strip renders on every page it names, both ways", () => {
    for (const [file, { name, strip }] of Object.entries(STRIP_PAGES)) {
      expect(client(...file.split("/")), file).toContain(`<SubNav items={${name}} />`);
      expect(client(...file.split("/")), file).toContain(`import { ${name} } from "@/lib/pageStrips";`);
      expect(strip.length, name).toBeGreaterThan(1);
    }
  });

  it("each strip names real pages by their registry labels", () => {
    for (const { name, strip } of Object.values(STRIP_PAGES)) {
      for (const item of strip) {
        const t = byHref.get(item.href);
        expect(t, `${name}: ${item.href}`).toBeTruthy();
        expect(item.label, `${name}: ${item.href}`).toBe(t!.label);
      }
    }
  });

  it("every page that left the rail is a tab of a rail page, or on a strip, or in Settings and help", () => {
    const left = ["/v2/home?view=pipeline", "/v2/ai-assistant", "/v2/meetings/calendar", "/are", "/v2/settings/linkedin-limits", "/v2/analytics/reports", "/v2/analytics/dashboards", "/v2/analytics/campaign-results", "/pipeline?view=forecast", "/v2/inbound/leads", "/v2/inbound/forms"];
    const stripped = new Set(Object.values(STRIP_PAGES).flatMap(({ strip }) => strip.map((i) => i.href)));
    for (const href of left) {
      const t = byHref.get(href)!;
      expect(t, href).toBeTruthy();
      expect(t.primary, href).toBeFalsy();
      const reachable = (t.tabOf && byHref.get(t.tabOf)?.primary) || stripped.has(href) || href === "/v2/ai-assistant";
      expect(reachable, href).toBeTruthy();
    }
    // Elsie is the top-bar button on every page.
    expect(client("components", "usip", "Shell.tsx")).toContain("<ElsieButton />");
  });
});

describe("a rail row opens a page headed with the same words", () => {
  it.each([
    // Since 2026-12-08 the heading is drawn by the one page header.
    ["Home.tsx", '<PageTitleRow title="Home" accent={accent} tabs={viewBar} />'],
    ["DataEnrichment.tsx", '<ListPageHeader icon={Database} title="Data tools" accent={accent}>'],
    ["WorkflowsV2.tsx", '<ListPageHeader icon={Workflow} title="Autopilots" accent={accent}'],
    ["Social.tsx", '        title="LinkedIn"'],
    ["ARECampaigns.tsx", '          title="Campaigns"\n          accent={accent}\n          pageKey="are-campaigns"'],
    ["Pipeline.tsx", '<PageHeader title="Pipeline"'],
    ["AREPerformance.tsx", '        title="Campaign results"'],
    ["Workflows.tsx", '<PageHeader title="Workflow rules"'],
    ["SegmentRules.tsx", '<PageHeader title="Auto-enroll rules"'],
    ["EmailSuppressions.tsx", '<PageHeader title="Suppressions"'],
    ["LinkedInLimits.tsx", '<ListPageHeader icon={Linkedin} title="LinkedIn limits" accent={accent} />'],
  ])("%s", (file, heading) => {
    expect(client("pages", "usip", file)).toContain(heading);
  });

  it("the strips that name those pages use the same words", () => {
    expect(client("components", "usip", "are", "AreSubNav.tsx")).toContain('label: "Campaign results"');
    // Segments' strip became the Auto-enroll rules tab of Lists (2026-12-07).
    expect(client("pages", "usip", "ListsHub.tsx")).toContain('label: "Auto-enroll rules"');
    expect(client("pages", "usip", "SendingAccounts.tsx")).toContain('label: "Suppressions"');
  });
});
