/**
 * What a workspace has set up, as the client shows it (layout step 6,
 * 2026-12-07). The server answers with booleans (setup.status,
 * server/services/setupState); this file says what each one means on screen.
 *
 *   SETUP_STEPS — the four-step checklist Home shows an admin until every
 *     step is done.
 *   TUCKABLE — the rail rows that wait under "Not set up yet" until their
 *     page is in use: Calls, LinkedIn, Customers and Inbound.
 */
export type SetupChecklist = { mailbox: boolean; dataSource: boolean; icp: boolean; campaign: boolean };
export type PagesInUse = { calls: boolean; linkedin: boolean; customers: boolean; inbound: boolean };

export type SetupStep = { key: keyof SetupChecklist; title: string; why: string; href: string; action: string };

export const SETUP_STEPS: readonly SetupStep[] = [
  {
    key: "mailbox",
    title: "Connect a mailbox",
    why: "Campaigns and sequences send from it, and replies come back to it.",
    href: "/v2/settings/mailboxes",
    action: "Connect a mailbox",
  },
  {
    key: "dataSource",
    title: "Add a data source",
    why: "A prospect source finds people and fills in their details: add your own key, or use one shared with this workspace.",
    href: "/v2/settings/data-sources",
    action: "Add a source",
  },
  {
    key: "icp",
    title: "Say who you sell to",
    why: "Describe your ideal customer once; campaigns search for them and write to them.",
    href: "/are/icp",
    action: "Describe your customer",
  },
  {
    key: "campaign",
    title: "Launch a campaign",
    why: "A campaign finds prospects, researches them and writes to them, asking you first.",
    href: "/are/campaigns",
    action: "Open Campaigns",
  },
];

export function setupProgress(c: SetupChecklist): { done: number; total: number } {
  return { done: SETUP_STEPS.filter((s) => c[s.key]).length, total: SETUP_STEPS.length };
}

/** Rail row → the page it waits for. A row not listed here is never tucked away. */
export const TUCKABLE: Readonly<Record<string, keyof PagesInUse>> = {
  "/v2/calls": "calls",
  "/social": "linkedin",
  "/customers": "customers",
  "/v2/inbound": "inbound",
};

/**
 * The rail rows to tuck away. Nothing until the answer has loaded: a page
 * is shown, not hidden, when we do not know.
 */
export function tuckedAway(inUse: PagesInUse | null | undefined): Set<string> {
  const out = new Set<string>();
  if (!inUse) return out;
  for (const [href, key] of Object.entries(TUCKABLE)) if (!inUse[key]) out.add(href);
  return out;
}

/** Where Home remembers, per workspace and in this browser, that an admin hid the checklist. */
export const checklistHiddenKey = (workspaceId: number | string | null | undefined) => `velocity_setup_checklist_hidden_${workspaceId ?? "none"}`;
