/**
 * Data Enrichment tab vocabulary — pure and dependency-free so server-side
 * tests can import it by relative path (the jobFlow pattern).
 *
 * The tab now lives in the URL (?tab=…): the Find Prospects page folded into
 * this page (owner ask 2026-08-21) and moved on to People → Net new in layout
 * step 2 (2026-12-06), and its deep links — ProspectDetail's
 * "Run #N" (?runId=…), People's typed discovery query (?q=…) — only work if
 * the fold's redirect can name the tab AND carry the old params through.
 * A tab held only in component state made every one of those links land on
 * the default tab with the params ignored.
 */

/**
 * 2026-12-07 (owner: "combine tools and/or eliminate redundant functions"):
 * the LinkedIn URL import, a card of its own on All tools at
 * /v2/data-enrichment/linkedin, is a tab here; its old address redirects with
 * its ?batch=. The CRM tab is gone: it only said that syncing with an outside
 * CRM is not available and linked to Import contacts and the sweep, both
 * already one click away. An old ?tab=crm opens the first tab.
 */
export const DATA_ENRICHMENT_TABS = [
  "Data health center",
  "Import contacts",
  "LinkedIn import",
  "Job change alerts",
  "Form enrichment",
] as const;
export type DataEnrichmentTab = (typeof DATA_ENRICHMENT_TABS)[number];

export const DEFAULT_TAB: DataEnrichmentTab = "Data health center";

/** URL slug for a tab — stable, human-readable, kebab-case. */
export function tabSlug(tab: DataEnrichmentTab): string {
  return tab.toLowerCase().replace(/\s+/g, "-");
}

/** Resolve a ?tab= slug back to a tab; unknown/absent → the default. */
export function tabFromSlug(slug: string | null | undefined): DataEnrichmentTab {
  if (!slug) return DEFAULT_TAB;
  const s = slug.toLowerCase();
  return DATA_ENRICHMENT_TABS.find((t) => tabSlug(t) === s) ?? DEFAULT_TAB;
}

/**
 * Where a folded page sends its visitors: this page, with the named tab and
 * every OLD query param carried through — a fold must not orphan the deep
 * links that already point at the retired route.
 */
export function tabRedirectUrl(tab: DataEnrichmentTab, search: string): string {
  const sp = new URLSearchParams(search || "");
  sp.set("tab", tabSlug(tab));
  return `/v2/data-enrichment?${sp.toString()}`;
}

/**
 * LAYOUT STEP 2 (owner, 2026-12-06: "go ahead with step 2"). Finding people
 * who are not in the workspace yet is the People page's Net new tab. The
 * "Find prospects" and "Source search" tabs left this page, so their slugs,
 * and the old /find-prospects route, send the visitor there.
 */
export const PEOPLE_NET_NEW = "/v2/people?tab=net-new";
/** The slugs of the tabs that moved to People → Net new. */
export const NET_NEW_SLUGS = ["find-prospects", "source-search"] as const;

/** True when a ?tab= slug names a tab that moved to People → Net new. */
export function isNetNewSlug(slug: string | null | undefined): boolean {
  return !!slug && (NET_NEW_SLUGS as readonly string[]).includes(slug.toLowerCase());
}

/**
 * People → Net new, with the old deep links carried through: ?runId= (a
 * discovery run, ProspectDetail's "Run #N") and ?searchRun= (a source search)
 * as they are. ?q= was the discovery keywords; People's own ?q= searches the
 * Saved list, so it travels as ?discover= instead. ?tab= is replaced.
 */
export function netNewUrl(search: string): string {
  const old = new URLSearchParams(search || "");
  const sp = new URLSearchParams();
  sp.set("tab", "net-new");
  for (const [k, v] of old) {
    if (k === "tab") continue;
    if (k === "q") { if (v && !old.has("discover")) sp.set("discover", v); continue; }
    sp.set(k, v);
  }
  return `/v2/people?${sp.toString()}`;
}

/** The Find Prospects fold's redirect (kept by name — first of the folds). */
export function foldRedirectUrl(search: string): string {
  return netNewUrl(search);
}
