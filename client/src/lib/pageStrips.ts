/**
 * pageStrips — the link strips (SubNav) that tie a sidebar page to the pages
 * that left the sidebar for it in layout step 1 (owner, 2026-12-06).
 *
 * The rail went from product sections to five modules with one row per page
 * you work in. A page that lost its row — Reports, Dashboards, My Calendar,
 * Renewals, Product catalog, LinkedIn limits, Workflow rules — is a strip link
 * on the page it belongs with, both ways, so nothing moved further than one
 * click from the rail. Each strip renders on EVERY page it names
 * (server/layoutStep1.test.ts pins that), and each label is the label the
 * page has in lib/toolRegistry.
 *
 * Step 4 turned the Analytics and Meetings strips into tabs (ModuleHub), and
 * gave Pipeline a strip to the forecast call, which stays with the deals.
 */
export type StripItem = { href: string; label: string; title?: string };

/** The forecast call stays with the deals (layout step 4, owner 2026-12-06). */
export const PIPELINE_STRIP: StripItem[] = [
  { href: "/pipeline", label: "Pipeline", title: "Every deal by stage, with the weighted forecast" },
  { href: "/forecast", label: "Forecast", title: "The forecast call by fiscal quarter, per rep" },
];

export const PROPOSALS_STRIP: StripItem[] = [
  { href: "/proposals", label: "Proposals", title: "Client-facing proposals and their pricing" },
  { href: "/products", label: "Product catalog", title: "What you sell, used to price proposals" },
];

export const CUSTOMERS_STRIP: StripItem[] = [
  { href: "/customers", label: "Customers", title: "Won accounts: health, notes and expansion" },
  { href: "/renewals", label: "Renewals", title: "Every customer by how soon their contract ends" },
  { href: "/qbrs", label: "QBRs", title: "Quarterly business reviews" },
];

export const LINKEDIN_STRIP: StripItem[] = [
  { href: "/social", label: "LinkedIn", title: "Invites, messages and replies" },
  { href: "/v2/settings/linkedin-limits", label: "LinkedIn limits", title: "Per-account caps, pacing and the Paused switch" },
];

export const AUTOPILOTS_STRIP: StripItem[] = [
  { href: "/v2/workflows", label: "Autopilots", title: "Every Off / Approve / Auto dial" },
  { href: "/workflows", label: "Workflow rules", title: "If-this-then-that automations on CRM events" },
];

/** Which page renders which strip — the test walks this. */
export const STRIP_PAGES: Record<string, { strip: StripItem[]; name: string }> = {
  "pages/usip/Pipeline.tsx": { strip: PIPELINE_STRIP, name: "PIPELINE_STRIP" },
  "pages/usip/Forecast.tsx": { strip: PIPELINE_STRIP, name: "PIPELINE_STRIP" },
  "pages/usip/Proposals.tsx": { strip: PROPOSALS_STRIP, name: "PROPOSALS_STRIP" },
  "pages/usip/Products.tsx": { strip: PROPOSALS_STRIP, name: "PROPOSALS_STRIP" },
  "pages/usip/Customers.tsx": { strip: CUSTOMERS_STRIP, name: "CUSTOMERS_STRIP" },
  "pages/usip/Renewals.tsx": { strip: CUSTOMERS_STRIP, name: "CUSTOMERS_STRIP" },
  "pages/usip/QBRs.tsx": { strip: CUSTOMERS_STRIP, name: "CUSTOMERS_STRIP" },
  "pages/usip/Social.tsx": { strip: LINKEDIN_STRIP, name: "LINKEDIN_STRIP" },
  "pages/usip/LinkedInLimits.tsx": { strip: LINKEDIN_STRIP, name: "LINKEDIN_STRIP" },
  "pages/usip/WorkflowsV2.tsx": { strip: AUTOPILOTS_STRIP, name: "AUTOPILOTS_STRIP" },
  "pages/usip/Workflows.tsx": { strip: AUTOPILOTS_STRIP, name: "AUTOPILOTS_STRIP" },
};
