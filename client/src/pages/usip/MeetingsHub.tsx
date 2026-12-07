/**
 * Meetings — the meetings list and the calendar, as two tabs (layout step 4,
 * owner 2026-12-06).
 *
 * My Calendar was a page of its own (/calendar) on a strip with Meetings; it
 * is the Calendar tab now, and its old address redirects here
 * (lib/moduleRoutes.ts).
 */
import { lazyChunk } from "@/lib/lazyChunk";
import { ModuleHub, type ModuleTab } from "@/components/usip/ModuleHub";
import { MEETINGS_HOME } from "@/lib/moduleRoutes";

export const MEETINGS_TABS: readonly ModuleTab[] = [
  { id: "meetings", label: "Meetings", title: "Booked and proposed meetings", Page: lazyChunk(() => import("@/pages/usip/MeetingsV2")) },
  { id: "calendar", label: "Calendar", title: "Your schedule, synced with your calendar provider", Page: lazyChunk(() => import("@/pages/usip/Calendar")) },
];

export default function MeetingsHub() {
  return <ModuleHub name="Meetings" home={MEETINGS_HOME} tabs={MEETINGS_TABS} />;
}
