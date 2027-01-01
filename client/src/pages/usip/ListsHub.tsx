/**
 * Lists — one page with tabs (2026-12-07, owner: "incorporate/distribute the
 * widgets in All tools that aren't in the various sections, combine tools
 * and/or eliminate redundant functions").
 *
 * Segments was a card on All tools with no row in the sidebar, and Auto-enroll
 * rules a link on its strip. Both are about who you target, as Lists is: a
 * list is a set you keep by hand, a segment a rule that stays current, and an
 * auto-enroll rule puts a segment's people into a sequence. They are the tabs
 * of the Lists row now. The old addresses redirect here (lib/moduleRoutes);
 * a list's own page keeps /v2/lists/:id and a segment's keeps /segments/:id.
 * Autopilots still shows the auto-enroll rules with their switches.
 */
import { lazyChunk } from "@/lib/lazyChunk";
import { ModuleHub, type ModuleTab } from "@/components/usip/ModuleHub";
import { LISTS_HOME } from "@/lib/moduleRoutes";

export const LISTS_TABS: readonly ModuleTab[] = [
  { id: "lists", label: "Lists", title: "People and company lists you keep by hand", Page: lazyChunk(() => import("@/pages/usip/Lists")), byProduct: true },
  { id: "segments", label: "Segments", title: "Rules that pick people from People and stay current", Page: lazyChunk(() => import("@/pages/usip/Segments")), byProduct: true },
  { id: "auto-enroll", label: "Auto-enroll rules", title: "Enrol a segment's people into a sequence every hour", Page: lazyChunk(() => import("@/pages/usip/SegmentRules")) },
];

export default function ListsHub({ tab }: { tab?: string }) {
  return <ModuleHub name="Lists" home={LISTS_HOME} tabs={LISTS_TABS} tab={tab} />;
}
