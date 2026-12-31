/**
 * Every Settings section shows which workspace it belongs to and can switch
 * it (owner ask 2026-09-24: "most, if not all settings should have a
 * workspace switcher").
 *
 * Until layout step 3 (2026-12-06) the hub rendered outside the main Shell,
 * so it carried a switcher of its own in its rail and its mobile bar. Now the
 * hub renders inside the Shell, whose top bar holds the app's one switcher,
 * and the hub's copy is gone: one control, one place, on every page.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const hub = read("client/src/pages/usip/SettingsHub.tsx");
const shell = read("client/src/components/usip/Shell.tsx");
const legacy = read("client/src/pages/usip/Settings.tsx");

describe("Settings switches workspace through the Shell's top bar", () => {
  it("the hub renders inside the Shell and draws no switcher of its own", () => {
    expect(hub).toContain('import { Shell, ShellEmbedContext, ShellTitleOwnedContext } from "@/components/usip/Shell";');
    expect(hub).toContain('<Shell title="Settings">');
    expect(hub).not.toContain("SettingsWorkspaceSwitcher");
    expect(hub).not.toContain("<WorkspaceSwitchList");
  });

  it("the Shell's switcher switches through the shared context", () => {
    expect(shell).toContain("<WorkspaceSwitchList\n                  detailed");
    expect(shell).toContain("const { workspaces, current, switchTo, isLoading } = useWorkspace();");
  });

  it("remounts the content on a switch so no draft crosses workspaces", () => {
    expect(hub).toContain("const { current: currentWorkspace } = useWorkspace();");
    expect(hub).toContain('<main key={currentWorkspace?.id ?? 0} className="flex-1 min-w-0 flex flex-col min-h-0 overflow-y-auto">');
  });

  it("the old /settings route still lands in the hub", () => {
    expect(legacy).toContain("return <Redirect to={`/v2/settings/");
  });
});
