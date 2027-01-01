/**
 * Layout step 3 (owner, 2026-12-06: "go ahead"): one Settings.
 *
 * About fifteen configuration pages lived outside the Settings hub, the hub
 * replaced the app's whole frame, and it opened on Profile. Now every
 * configuration page is a hub section, the hub sits inside the Shell, it
 * opens on an overview of seven groups, and each old address redirects to its
 * section with the query string kept (an OAuth return carries its result).
 *
 * The redirect rule is pure (lib/settingsRoutes.ts); the rest are source pins
 * on the hub, the router, the registry and the server's own links.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { SETTINGS_HOME, SETTINGS_MOVES, movedSettingsUrl, settingsPath } from "../client/src/lib/settingsRoutes";
import { CARD_TOOLS, TOOLS, tabsOf } from "../client/src/lib/toolRegistry";

const read = (p: string) => readFileSync(p, "utf8");
const hub = read("client/src/pages/usip/SettingsHub.tsx");
const app = read("client/src/App.tsx");
const shell = read("client/src/components/usip/Shell.tsx");

/** The hub's section ids, from its registry source. */
const hubIds = Array.from(hub.slice(hub.indexOf("const GROUPS: HubGroup[] = ["), hub.indexOf("/** The registry, for its tests")).matchAll(/\{ id: "([a-z-]+)"/g)).map((m) => m[1]);
const internalIds = Array.from(hub.matchAll(/\{ id: "([a-z-]+)", label: "[^"]+", icon: \w+, internal: true/g)).map((m) => m[1]);

describe("old addresses land on their section, with what they carried", () => {
  it("keeps the query string and the hash", () => {
    expect(movedSettingsUrl("/connected-accounts", "?graph=connected")).toBe("/v2/settings/connected-accounts?graph=connected");
    expect(movedSettingsUrl("/sending-accounts", "?edit=4", "#pools")).toBe("/v2/settings/sending-accounts?edit=4#pools");
    expect(movedSettingsUrl("/team", "tab=links")).toBe("/v2/settings/users-teams?tab=links");
    expect(movedSettingsUrl("/v2/deliverability", "?", "#")).toBe("/v2/settings/deliverability");
    expect(movedSettingsUrl("/lead-scoring/")).toBe("/v2/settings/lead-scoring");
  });

  it("an address that did not move is left alone", () => {
    expect(movedSettingsUrl("/social")).toBeNull();
    expect(movedSettingsUrl("/v2/settings/profile")).toBeNull();
    expect(settingsPath("pipelines")).toBe(`${SETTINGS_HOME}/pipelines`);
  });

  it("every old address names a section the hub renders inside itself", () => {
    for (const [from, id] of Object.entries(SETTINGS_MOVES)) expect(internalIds, from).toContain(id);
    expect(Object.keys(SETTINGS_MOVES).sort()).toEqual([
      "/audit", "/brand-voice", "/connected-accounts", "/custom-fields", "/email-suppressions", "/engine-status", "/lead-routing", "/lead-scoring",
      "/notification-prefs", "/prompt-templates", "/scim", "/sender-pools", "/sending-accounts", "/settings/linkedin-limits", "/settings/pipelines", "/team",
      "/territories", "/v2/deliverability",
    ]);
  });

  it("the router sends each old address to the redirect, not to the page", () => {
    for (const from of Object.keys(SETTINGS_MOVES)) {
      expect(app, from).toContain(`<Route path="${from}"><MovedToSettings from="${from}" /></Route>`);
    }
    expect(app).toContain("navigate(movedSettingsUrl(from, window.location.search, window.location.hash) ?? SETTINGS_HOME, { replace: true });");
    // The pages themselves are reached only through the hub now.
    for (const page of ["SendingAccounts", "LeadScoring", "BrandVoice", "EngineStatus", "ConnectedAccounts"]) {
      expect(app, page).not.toContain(`<${page} />`);
      expect(hub, page).toContain(`import("@/pages/usip/${page}")`);
    }
  });
});

describe("the hub", () => {
  it("has seven groups, in the order the review set out", () => {
    const labels = Array.from(hub.matchAll(/^    label: "([^"]+)",\n    description:/gm)).map((m) => m[1]);
    expect(labels).toEqual(["You", "Workspace and team", "Sending", "Data and sources", "AI", "Sales setup", "Billing and plan"]);
  });

  it("each section id is unique, and every embedded page has a section", () => {
    expect(new Set(hubIds).size).toBe(hubIds.length);
    const embedded = Array.from(hub.slice(hub.indexOf("const EMBEDDED_PAGES"), hub.indexOf("export const EMBEDDED_SECTION_IDS")).matchAll(/^  "([a-z-]+)": Embedded/gm)).map((m) => m[1]);
    // 17 since Prompt templates was removed (2026-12-07); 18 with Fit rules (2026-12-31).
    expect(embedded.length).toBe(18);
    for (const id of embedded) expect(internalIds, id).toContain(id);
  });

  it("SCIM and Engine status are listed for admins only", () => {
    expect(hub).toMatch(/\{ id: "scim", [^\n]*adminOnly: true/);
    expect(hub).toMatch(/\{ id: "engine-status", [^\n]*adminOnly: true/);
    expect(hub).toContain("(!i.adminOnly || isAdmin)");
  });

  it("opens on the overview, inside the app's Shell, with the Shell's own workspace switcher", () => {
    expect(hub).toContain('const section = askedItem?.internal ? askedItem.id : "overview";');
    expect(hub).toContain('section === "overview" ? <SettingsOverview groups={visibleGroups} onOpen={go} />');
    expect(hub).toContain('<Shell title="Settings">');
    expect(hub).not.toContain("h-screen");
    expect(hub).not.toContain("SettingsWorkspaceSwitcher");
    expect(hub).toContain('<main key={currentWorkspace?.id ?? 0}');
  });

  it("an id that is no section says so, and offers the overview", () => {
    expect(hub).toContain("There is no settings section called");
    expect(hub).toContain("Open the Settings overview");
  });

  it("inside the hub a page's strip is not drawn: the rail is the navigation", () => {
    const subNav = shell.slice(shell.indexOf("export function SubNav("), shell.indexOf("export function SubNav(") + 600);
    expect(subNav).toContain("const embedded = useContext(ShellEmbedContext);");
    expect(subNav).toContain("if (embedded) return null;");
  });
});

describe("every way in points at the hub", () => {
  it("the sidebar's Settings row and the registry open the overview", () => {
    expect(shell).toContain('{ href: "/v2/settings", label: "Settings", icon: Settings,');
    const settings = TOOLS.find((t) => t.label === "Settings")!;
    expect(settings.href).toBe("/v2/settings");
  });

  it("no tool keeps an old address, and each settings page is listed on the Settings card", () => {
    const old = new Set(Object.keys(SETTINGS_MOVES));
    for (const t of TOOLS) expect(old.has(t.href.split("?")[0]), t.label).toBe(false);
    const onSettings = tabsOf("/v2/settings").map((t) => t.href);
    for (const id of Object.values(SETTINGS_MOVES)) expect(onSettings, id).toContain(settingsPath(id));
    expect(CARD_TOOLS.filter((t) => t.href.startsWith("/v2/settings")).map((t) => t.label)).toEqual(["Settings"]);
  });

  it("the server's own links and redirects use the new addresses", () => {
    expect(read("server/graphOAuth.ts")).toContain('return res.redirect(302, "/v2/settings/connected-accounts?graph=connected");');
    expect(read("server/services/sendingStatus.ts")).toContain('href: "/v2/settings/linkedin-limits",');
    expect(read("shared/startRefusal.ts")).toContain('LINKEDIN_HREF = "/v2/settings/connected-accounts";');
    expect(read("server/services/are/campaignPreflight.ts")).toContain("href: LINKEDIN_HREF,");
    expect(read("server/routers/unipile.ts")).toContain('"/v2/settings/social-accounts" : "/v2/settings/connected-accounts"');
  });

  it("Elsie's map and the help say where everything is now", async () => {
    const { PRODUCT_KNOWLEDGE } = await import("./productKnowledge");
    expect(PRODUCT_KNOWLEDGE).toContain("/v2/settings opens on an overview of the groups");
    for (const g of ["You:", "Workspace and team:", "Sending:", "Data and sources:", "AI:", "Sales setup:", "Billing:"]) expect(PRODUCT_KNOWLEDGE, g).toContain(g);
    for (const from of Object.keys(SETTINGS_MOVES)) expect(PRODUCT_KNOWLEDGE, from).not.toMatch(new RegExp(`[ (]${from.replace(/\//g, "\\/")}[ ,;)]`));
    const help = read("server/seedHelpContent.ts");
    expect(help).toContain("- **Sending**: Mailboxes, Sending accounts, Sender pools, Deliverability, Suppressions, Connected accounts, Email delivery, LinkedIn limits, and Voice agents and numbers.");
    for (const r of ['route: "/brand-voice"', 'route: "/lead-scoring"', 'route: "/lead-routing"', 'route: "/v2/deliverability"']) expect(help, r).not.toContain(r);
  });
});
