/**
 * The page around a tab names the browser tab (2026-12-07, owner: "fix the tab
 * title too").
 *
 * Data tools' LinkedIn import tab read "LinkedIn enrichment · … · Velocity":
 * the embedded page's Shell set the title after Data tools' had, because it
 * loads later. The module hubs had the same race, and leaving a tab ran the
 * embedded page's cleanup, which put the default title back. A host now says
 * it owns the title (ShellTitleOwnedContext), and a Shell inside it sets none.
 *
 * There is no DOM in this suite: the hook is run with React's useEffect
 * replaced by one that runs at once, against a stand-in `document`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const cleanups: Array<() => void> = [];
vi.mock("react", async (orig) => {
  const real = await orig<typeof import("react")>();
  return {
    ...real,
    useEffect: (fn: () => void | (() => void)) => {
      const c = fn();
      if (typeof c === "function") cleanups.push(c);
    },
  };
});
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ current: { name: "LSI Media" } }) }));

const read = (p: string) => readFileSync(join(__dirname, "..", p), "utf8").replace(/\r\n/g, "\n");
const DEFAULT = "Velocity — Unified Revenue Intelligence";

describe("usePageTitle", () => {
  beforeEach(() => {
    (globalThis as any).document = { title: DEFAULT };
    cleanups.length = 0;
  });
  afterEach(() => {
    delete (globalThis as any).document;
  });

  it("names the tab, and puts the default back when the page goes", async () => {
    const { usePageTitle } = await import("../client/src/lib/usePageTitle");
    usePageTitle("Data tools");
    expect(document.title).toBe("Data tools · LSI Media · Velocity");
    cleanups.forEach((c) => c());
    expect(document.title).toBe(DEFAULT);
  });

  it("an embedded page sets no title and, leaving, resets nothing", async () => {
    const { usePageTitle } = await import("../client/src/lib/usePageTitle");
    usePageTitle("Data tools");
    usePageTitle("LinkedIn enrichment", false);
    expect(document.title).toBe("Data tools · LSI Media · Velocity");
    expect(cleanups).toHaveLength(1);
    // Control: the same page with the title its own, as before the fix, wins.
    usePageTitle("LinkedIn enrichment", true);
    expect(document.title).toBe("LinkedIn enrichment · LSI Media · Velocity");
  });
});

describe("who owns the title", () => {
  it("Shell sets the title unless the page around it owns it", () => {
    const shell = read("client/src/components/usip/Shell.tsx");
    expect(shell).toContain("export const ShellTitleOwnedContext = createContext(false);");
    expect(shell).toContain("const titleOwned = useContext(ShellTitleOwnedContext);\n  usePageTitle(title, !titleOwned);");
  });

  it("the module hubs and Data tools' LinkedIn tab own it; the Settings hub does not", () => {
    const hub = read("client/src/components/usip/ModuleHub.tsx");
    const hubBody = hub.slice(hub.indexOf("<ShellEmbedContext.Provider value={true}>"), hub.indexOf("</ShellEmbedContext.Provider>"));
    expect(hubBody).toContain("<ShellTitleOwnedContext.Provider value={true}>");
    expect(hubBody).toContain("<shown.Page />");
    const de = read("client/src/pages/usip/DataEnrichment.tsx");
    const start = de.indexOf('{tab === "LinkedIn import" && (');
    expect(start).toBeGreaterThan(-1);
    const panel = de.slice(start, de.indexOf('{tab === "Job change alerts" && (', start));
    expect(panel).toContain("<ShellTitleOwnedContext.Provider value={true}>");
    expect(panel).toContain("<LinkedInEnrichmentImport />");
    // The Settings hub has no Shell of its own, so its sections must keep naming the tab.
    expect(read("client/src/pages/usip/SettingsHub.tsx")).not.toContain("ShellTitleOwnedContext");
  });
});
