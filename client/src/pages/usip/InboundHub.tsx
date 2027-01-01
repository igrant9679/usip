/**
 * Inbound — one page with tabs (layout step 4, owner 2026-12-06).
 *
 * The Capture module was five sidebar rows: Leads, Website visitors, Forms,
 * Landing pages and Chat agents. Everything about who came to you is one
 * page now, one row on the sidebar. The old addresses redirect here
 * (lib/moduleRoutes.ts); a lead's own page keeps its address, /leads/:id.
 * Landing pages and Chat agents are listed for admins only, as their rows
 * were.
 */
import { lazyChunk } from "@/lib/lazyChunk";
import { ModuleHub, type ModuleTab } from "@/components/usip/ModuleHub";
import { INBOUND_HOME } from "@/lib/moduleRoutes";

export const INBOUND_TABS: readonly ModuleTab[] = [
  { id: "leads", label: "Leads", title: "Inbound enquiries waiting to be qualified", Page: lazyChunk(() => import("@/pages/usip/Leads")) },
  { id: "website-visitors", label: "Website visitors", title: "Companies that visited your site", Page: lazyChunk(() => import("@/pages/usip/WebsiteVisitors")) },
  { id: "forms", label: "Forms", title: "Forms that create leads when someone submits", Page: lazyChunk(() => import("@/pages/usip/FormsV2")), byProduct: true },
  { id: "landing-pages", label: "Landing pages", title: "Hosted pages with a form or a booking link", Page: lazyChunk(() => import("@/pages/usip/LandingPages")), adminOnly: true, byProduct: true },
  { id: "chat-agents", label: "Chat agents", title: "The chat on your website, and what it may say", Page: lazyChunk(() => import("@/pages/usip/ChatAgents")), adminOnly: true, byProduct: true },
];

export default function InboundHub() {
  return <ModuleHub name="Inbound" home={INBOUND_HOME} tabs={INBOUND_TABS} />;
}
