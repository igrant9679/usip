/**
 * Analytics — one page with tabs (layout step 4, owner 2026-12-06).
 *
 * Overview is the funnel page that was /v2/analytics. Campaign results was
 * /are/performance ("What's working"), and Reports, Dashboards and Quota
 * were pages of their own on a strip. Their old addresses redirect here
 * (lib/moduleRoutes.ts). Email (/email-analytics) was a tab until
 * 2026-12-07; it is the Email section at the foot of Overview now, and its
 * old addresses open Overview at #email. Forecast is part of Pipeline.
 */
import { lazyChunk } from "@/lib/lazyChunk";
import { ModuleHub, type ModuleTab } from "@/components/usip/ModuleHub";
import { ANALYTICS_HOME } from "@/lib/moduleRoutes";

export const ANALYTICS_TABS: readonly ModuleTab[] = [
  { id: "overview", label: "Overview", title: "The one funnel: outreach, meetings, pipeline and wins", Page: lazyChunk(() => import("@/pages/usip/AnalyticsV2")) },
  { id: "campaign-results", label: "Campaign results", title: "What the campaigns sent, booked and learned", Page: lazyChunk(() => import("@/pages/usip/AREPerformance")) },
  { id: "reports", label: "Reports", title: "Row-level reports over any object, exportable", Page: lazyChunk(() => import("@/pages/usip/Reports")) },
  { id: "dashboards", label: "Dashboards", title: "Your own CRM metric dashboards", Page: lazyChunk(() => import("@/pages/usip/Dashboards")) },
  { id: "quota", label: "Quota", title: "Set per-rep quotas and see attainment", Page: lazyChunk(() => import("@/pages/usip/Quota")) },
  { id: "monday-brief", label: "Monday brief", title: "Last week's numbers, what's going quiet, this week's deadlines, everyone's top three", Page: lazyChunk(() => import("@/pages/usip/MondayBrief")) },
];

export default function AnalyticsHub() {
  return <ModuleHub name="Analytics" home={ANALYTICS_HOME} tabs={ANALYTICS_TABS} />;
}
