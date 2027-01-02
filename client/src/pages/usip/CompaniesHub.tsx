/**
 * Companies — one page with tabs: Companies, Relationships (2027-01-01: how
 * each live one is doing) and Mindmaps (2026-12-07, owner:
 * "move Mindmaps to Companies instead").
 *
 * Mindmaps was a card on All tools with no sidebar row, then a tab of
 * Research for an afternoon. Its maps are account maps — org charts, buying
 * committees, deal plans — so it sits with the companies they are about.
 * /mindmaps redirects to the tab (lib/moduleRoutes); a company's own page
 * keeps /v2/companies/:id and a map's canvas keeps /mindmaps/:id.
 */
import { lazyChunk } from "@/lib/lazyChunk";
import { ModuleHub, type ModuleTab } from "@/components/usip/ModuleHub";
import { COMPANIES_HOME } from "@/lib/moduleRoutes";

export const COMPANIES_TABS: readonly ModuleTab[] = [
  { id: "companies", label: "Companies", title: "Every company record with its people and activity", Page: lazyChunk(() => import("@/pages/usip/Companies")) },
  { id: "relationships", label: "Relationships", title: "How each live relationship is doing, the weakest first, and the one thing to do about it", Page: lazyChunk(() => import("@/pages/usip/Relationships")) },
  { id: "mindmaps", label: "Mindmaps", title: "Account maps: org charts, buying committees and deal plans, with tasks and notes made from them", Page: lazyChunk(() => import("@/pages/usip/Mindmaps")) },
];

export default function CompaniesHub({ tab }: { tab?: string }) {
  return <ModuleHub name="Companies" home={COMPANIES_HOME} tabs={COMPANIES_TABS} tab={tab} />;
}
