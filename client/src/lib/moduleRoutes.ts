/**
 * One Analytics, one Inbound, Calendar in Meetings (layout step 4, owner
 * 2026-12-06: "proceed").
 *
 * Step 1 left these as separate pages tied together by link strips: Analytics
 * with Reports, Dashboards, Quota, Campaign results and Email analytics;
 * Capture as five sidebar rows (Leads, Website visitors, Forms, Landing pages,
 * Chat agents); Meetings with My Calendar. Each group is one page with tabs
 * now (components/usip/ModuleHub embeds the same page components), and each
 * old address redirects to its tab with the query string and the hash kept,
 * so a bookmark, an email link or a notification still lands where it meant.
 *
 * Forecast is not here: since 2026-12-07 it is part of Pipeline's Forecast
 * view, and /forecast is a retired route (lib/retiredRoutes).
 * The lead detail page keeps its own address, /leads/:id.
 *
 * Dependency-free so the redirect contract is testable without a DOM.
 */

export const ANALYTICS_HOME = "/v2/analytics";
export const INBOUND_HOME = "/v2/inbound";
export const MEETINGS_HOME = "/v2/meetings";
/**
 * Lists, Segments and Auto-enroll rules are one page with tabs (2026-12-07,
 * owner: "incorporate/distribute the widgets in All tools that aren't in the
 * various sections"). Segments was a card with no sidebar row; a segment is a
 * list that stays current, and its rules enrol a segment into a sequence.
 * A segment's own page keeps its address, /segments/:id.
 */
export const LISTS_HOME = "/v2/lists";
/**
 * Companies and Mindmaps are one page with tabs (2026-12-07, owner: "move
 * Mindmaps to Companies instead"): its maps are account maps. A company's
 * own page keeps /v2/companies/:id and a map's canvas keeps /mindmaps/:id.
 */
export const COMPANIES_HOME = "/v2/companies";

/** Old page address → the tab that shows it now. */
export const MODULE_MOVES: Readonly<Record<string, string>> = {
  // Analytics. Email was a tab of its own; it is the Email section of
  // Overview now (2026-12-07), opened at #email (MODULE_ANCHORS).
  "/are/performance": `${ANALYTICS_HOME}/campaign-results`,
  "/email-analytics": ANALYTICS_HOME,
  "/v2/analytics/email": ANALYTICS_HOME,
  "/reports": `${ANALYTICS_HOME}/reports`,
  "/dashboards": `${ANALYTICS_HOME}/dashboards`,
  "/quota": `${ANALYTICS_HOME}/quota`,
  // Inbound
  "/leads": `${INBOUND_HOME}/leads`,
  "/v2/website-visitors": `${INBOUND_HOME}/website-visitors`,
  "/v2/forms": `${INBOUND_HOME}/forms`,
  "/v2/landing-pages": `${INBOUND_HOME}/landing-pages`,
  "/v2/chat": `${INBOUND_HOME}/chat-agents`,
  // Meetings
  "/calendar": `${MEETINGS_HOME}/calendar`,
  // Lists
  "/segments": `${LISTS_HOME}/segments`,
  "/segment-rules": `${LISTS_HOME}/auto-enroll`,
  // Companies
  "/mindmaps": `${COMPANIES_HOME}/mindmaps`,
};

/**
 * An old address that became a section of a page, not a tab: the anchor it
 * opens at when the link brought no hash of its own.
 */
export const MODULE_ANCHORS: Readonly<Record<string, string>> = {
  "/email-analytics": "email",
  "/v2/analytics/email": "email",
};

/** Where an old address goes now, with what it carried. Null for an address that did not move. */
export function movedModuleUrl(path: string, search = "", hash = ""): string | null {
  const key = path.replace(/\/+$/, "") || "/";
  const to = MODULE_MOVES[key];
  if (!to) return null;
  const q = search && search !== "?" ? (search.startsWith("?") ? search : `?${search}`) : "";
  const anchor = MODULE_ANCHORS[key];
  const h = hash && hash !== "#" ? (hash.startsWith("#") ? hash : `#${hash}`) : anchor ? `#${anchor}` : "";
  return `${to}${q}${h}`;
}

/** What the tab rule needs to know about a tab (ModuleHub's tabs carry more). */
export type TabLike = { id: string; adminOnly?: boolean };

/** The tab an address asks for, or null when the hub should go to its first tab. */
export function pickModuleTab<T extends TabLike>(tabs: readonly T[], asked: string | undefined, isAdmin: boolean): T | null {
  const visible = tabs.filter((t) => !t.adminOnly || isAdmin);
  if (!asked) return visible[0] ?? null;
  return visible.find((t) => t.id === asked) ?? null;
}

/** A tab's address. The first tab is the module's own address. */
export function moduleTabHref(home: string, tabs: readonly TabLike[], tab: TabLike): string {
  return tab.id === tabs[0]?.id ? home : `${home}/${tab.id}`;
}
