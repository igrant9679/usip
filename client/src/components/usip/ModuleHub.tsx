/**
 * ModuleHub — one page with tabs, each tab an existing page (layout step 4,
 * owner 2026-12-06: "proceed").
 *
 * Analytics, Inbound and Meetings were each a group of separate pages tied
 * together by a link strip. The hub draws the module's name, one row of tabs,
 * and the chosen page under them. Each page renders inside
 * ShellEmbedContext, the same way the Settings hub embeds its sections: the
 * page's own Shell steps aside, so there is one sidebar, one top bar and one
 * row of tabs, and a strip the page carried is not drawn twice.
 *
 * The tab is the last part of the address (/v2/inbound/forms). The module's
 * own address opens its first tab. A tab for admins is listed only for them;
 * asked for by anyone else, or asked for by a name that is no tab, the hub
 * goes to its first tab instead of showing an empty panel.
 */
import { Suspense, useEffect, type ComponentType } from "react";
import { useLocation, useParams } from "wouter";
import { Shell, ShellEmbedContext, ShellTitleOwnedContext, SubNavPill, useAccentColor } from "@/components/usip/Shell";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { isAdminRole } from "@shared/roleRank";
import { moduleTabHref, pickModuleTab } from "@/lib/moduleRoutes";

export type ModuleTab = {
  /** The last part of the address. */
  id: string;
  label: string;
  /** Hover text: what the tab holds. */
  title: string;
  Page: ComponentType;
  adminOnly?: boolean;
};

function ModuleTabBar({ name, home, tabs, current }: { name: string; home: string; tabs: readonly ModuleTab[]; current: ModuleTab }) {
  const accent = useAccentColor();
  return (
    <nav className="flex items-center gap-2 px-4 md:px-6 pt-3.5 pb-1 flex-wrap shrink-0" aria-label={`${name} tabs`} data-module-tabs={name}>
      {tabs.map((t) => (
        <SubNavPill key={t.id} href={moduleTabHref(home, tabs, t)} label={t.label} title={t.title} active={t.id === current.id} accent={accent} />
      ))}
    </nav>
  );
}

/**
 * `tab` names the tab when the route cannot carry it as a :tab segment: Lists
 * (2026-12-07) keeps /v2/lists/:id for a list's own page, so each of its tabs
 * has a route of its own that says which tab it is.
 */
export function ModuleHub({ name, home, tabs, tab: fixedTab }: { name: string; home: string; tabs: readonly ModuleTab[]; tab?: string }) {
  const params = useParams<{ tab?: string }>();
  const asked = fixedTab ?? params.tab;
  const [, navigate] = useLocation();
  const { current: currentWorkspace } = useWorkspace();
  const isAdmin = isAdminRole(currentWorkspace?.role);
  const tab = pickModuleTab(tabs, asked, isAdmin);
  // A name that is no tab (or an admin tab asked for by a member) goes to the
  // module's own address, keeping the query string. Wait for the workspace
  // before judging, or an admin's link would bounce while their role loads.
  const unknown = !tab && !!asked;
  useEffect(() => {
    if (!unknown || !currentWorkspace) return;
    navigate(`${home}${window.location.search}`, { replace: true });
  }, [unknown, currentWorkspace, home, navigate]);

  const visible = tabs.filter((t) => !t.adminOnly || isAdmin);
  const shown = tab ?? visible[0];
  return (
    <Shell title={name}>
      <div className="flex-1 min-h-0 flex flex-col" data-module-hub={name}>
        {shown && <ModuleTabBar name={name} home={home} tabs={visible} current={shown} />}
        {shown && (
          // The hub names the browser tab: the module's name, as on the rail.
          <ShellEmbedContext.Provider value={true}>
            <ShellTitleOwnedContext.Provider value={true}>
              <Suspense fallback={<div className="p-6"><div className="h-40 rounded-xl bg-muted/50 animate-pulse" /></div>}>
                <div key={`${currentWorkspace?.id ?? 0}:${shown.id}`} className="flex-1 min-h-0 flex flex-col">
                  <shown.Page />
                </div>
              </Suspense>
            </ShellTitleOwnedContext.Provider>
          </ShellEmbedContext.Provider>
        )}
      </div>
    </Shell>
  );
}
