/**
 * Look-and-layout item 7 (owner, 2026-12-08): the chosen palette applies
 * everywhere. Nothing in the app's own chrome paints the default teal by hex;
 * it uses the palette's `primary` token, so a workspace on Indigo, Plum, Rose,
 * Amber or Ocean sees its own colour on Pipeline's Board toggle, the record
 * drawer, Sequences' tabs and the sign-in screens. The palette itself is
 * unchanged.
 *
 * The hex stays only where it is a value rather than chrome: a workspace's
 * brand colour and its default, chat and landing-page theme defaults, email
 * blocks (an email cannot read CSS variables), the palette picker's swatch,
 * categorical series and node colours, and status colours.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const root = resolve(__dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(tsx?|css)$/.test(name)) out.push(relative(root, p).split("\\").join("/"));
  }
  return out;
}
const sources = walk(join(root, "client/src"));

/** Files where the teal hex is a stored or outbound value, not chrome. */
const VALUE_SITES = new Set([
  "client/src/index.css", // the Teal palette's own definition
  "client/src/contexts/ThemeContext.tsx", // the picker's swatch
  "client/src/components/ChatLauncher.tsx",
  "client/src/components/usip/WorkspaceBrandingSync.tsx",
  "client/src/components/usip/settings/BrandingSection.tsx",
  "client/src/pages/usip/Settings.tsx",
  "client/src/pages/usip/BrandVoice.tsx",
  "client/src/pages/ChatPage.tsx",
  "client/src/pages/LandingPage.tsx",
  "client/src/pages/usip/ChatAgents.tsx",
  "client/src/pages/usip/LandingPages.tsx",
  "client/src/pages/usip/EmailBuilder.tsx",
  "client/src/components/usip/DashboardChartRenderer.tsx", // series palette
  "client/src/pages/usip/SequenceCanvas.tsx", // node-type colours
  "client/src/components/usip/canvas/NodeEditPanel.tsx",
  "client/src/components/usip/detail/OpportunityOverview.tsx", // win-probability status
  "client/src/components/usip/detail/AccountOverview.tsx", // account colour default, alpha-suffixed
]);

describe("the chosen palette applies everywhere", () => {
  it("no class paints the teal or its hover shades by hex", () => {
    const hits = sources.filter((f) => /\[#(14b89a|0fa086|12a589|0e8a72)\]/i.test(read(f)));
    expect(hits).toEqual([]);
  });

  it("the teal hex appears only where it is a value, not chrome", () => {
    const hits = sources.filter((f) => /#14b89a/i.test(read(f)) && !VALUE_SITES.has(f));
    expect(hits).toEqual([]);
  });

  it("solid primary fills use the palette's own foreground", () => {
    expect(read("client/src/pages/usip/Pipeline.tsx")).toContain('? "bg-primary text-primary-foreground border-primary"');
    expect(read("client/src/components/usip/RecordDrawer.tsx")).toContain('className="bg-primary hover:bg-primary/90 text-primary-foreground shrink-0"');
    expect(read("client/src/App.tsx")).toContain('className="w-full bg-primary hover:bg-primary/90 text-primary-foreground font-semibold"');
  });

  it("single-colour charts follow the palette", () => {
    expect(read("client/src/pages/usip/Customers.tsx")).toContain('stroke="var(--primary)"');
    expect(read("client/src/components/usip/DashboardChartRenderer.tsx")).toContain('fill: "var(--primary)"');
    expect(read("client/src/components/usip/DashboardWidgets.tsx")).toContain('?? "var(--primary)"');
  });
});
