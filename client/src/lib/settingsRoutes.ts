/**
 * One Settings (layout step 3, owner 2026-12-06: "go ahead").
 *
 * Until step 3 about fifteen configuration pages lived outside the Settings
 * hub, each at its own address, and four more had a hub section AND a page of
 * their own. They render inside the hub now (SettingsHub embeds the same page
 * components), and their old addresses redirect to the hub section with the
 * query string and the hash kept: an OAuth return (/connected-accounts?graph=
 * connected), a bookmark or an email link still lands where it meant.
 *
 * Dependency-free so the redirect contract is testable without a DOM.
 */

/** The hub's address. With no section it opens the overview. */
export const SETTINGS_HOME = "/v2/settings";

/** A hub section's address. */
export function settingsPath(sectionId: string): string {
  return `${SETTINGS_HOME}/${sectionId}`;
}

/** Old page address → the hub section that shows it now. */
export const SETTINGS_MOVES: Readonly<Record<string, string>> = {
  // Sending
  "/sending-accounts": "sending-accounts",
  "/sender-pools": "sender-pools",
  "/v2/deliverability": "deliverability",
  "/email-suppressions": "suppressions",
  "/connected-accounts": "connected-accounts",
  "/settings/linkedin-limits": "linkedin-limits",
  // Sales setup
  "/settings/pipelines": "pipelines",
  "/lead-scoring": "lead-scoring",
  "/lead-routing": "lead-routing",
  "/territories": "territories",
  "/custom-fields": "custom-fields",
  // AI
  "/brand-voice": "brand-voice",
  "/prompt-templates": "prompt-templates",
  // Workspace and team (these four had a hub section and a page of their own)
  "/team": "users-teams",
  "/scim": "scim",
  "/audit": "system-activity",
  "/engine-status": "engine-status",
  // You
  "/notification-prefs": "notifications",
};

/** Where an old address goes now, with what it carried. Null for an address that did not move. */
export function movedSettingsUrl(path: string, search = "", hash = ""): string | null {
  const id = SETTINGS_MOVES[path.replace(/\/+$/, "") || "/"];
  if (!id) return null;
  const q = search && search !== "?" ? (search.startsWith("?") ? search : `?${search}`) : "";
  const h = hash && hash !== "#" ? (hash.startsWith("#") ? hash : `#${hash}`) : "";
  return `${settingsPath(id)}${q}${h}`;
}
