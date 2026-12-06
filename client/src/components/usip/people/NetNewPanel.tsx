/**
 * NetNewPanel — the People page's Net new tab (layout step 2, owner
 * 2026-12-06: "go ahead with step 2").
 *
 * People in the prospect sources who are not in the workspace yet. Before
 * this step there were five ways in: Find prospects and Source search (two
 * Data tools tabs), the name panel (a dialog on People, a card on Find
 * prospects), LinkedIn search and web discovery inside Find prospects. Now:
 *
 *   1. ONE search (SourceSearchPanel): a rail with two ways to ask, by name
 *      or by role, company and place, and one results table for whichever
 *      was asked last.
 *   2. More ways to search, folded underneath: web discovery and LinkedIn
 *      search, with the discovery review queue. It opens by itself while
 *      finds are waiting for review, so they are never hidden.
 *
 * Nothing a search does changed: each still asks before it spends, and saving
 * is still a press. The Saved tab is everyone already in the workspace.
 */
import { trpc } from "@/lib/trpc";
import { SourceSearchPanel } from "@/pages/usip/SourceSearch";
import { FindProspectsPanel } from "@/pages/usip/FindProspects";
import { Radar } from "lucide-react";

export function NetNewPanel() {
  // The same read as the tab's badge on People, so it is answered from the cache.
  const needsReviewQ = trpc.prospects.list.useQuery({ verificationStatus: "needs_review", perPage: 10, page: 1 });
  const needsReview = Number((needsReviewQ.data as { total?: number } | undefined)?.total ?? 0);
  return (
    <div className="flex-1 min-h-0 overflow-auto p-4 md:p-6" data-net-new>
      <div className="max-w-7xl mx-auto space-y-6">
        <p className="text-[12.5px] text-muted-foreground" data-net-new-purpose>
          People in your prospect sources who are not in this workspace yet. Looking is free where a source allows it; nothing is bought until you save, and a save that spends asks first. Everyone you already have is on the Saved tab.
        </p>

        <SourceSearchPanel />

        {/* key: remount when the queue fills, so a waiting find opens it even after it was folded. */}
        <details key={needsReview > 0 ? "waiting" : "clear"} open={needsReview > 0} className="group rounded-xl border border-border/70 bg-card" data-net-new-more>
          <summary className="flex cursor-pointer list-none items-start gap-2.5 p-4">
            <Radar className="size-4 mt-0.5 shrink-0 text-violet-500" aria-hidden="true" />
            <span className="flex-1">
              <span className="block text-[14px] font-semibold">More ways to search: web discovery and LinkedIn search</span>
              <span className="mt-0.5 block text-[12.5px] text-muted-foreground">
                A discovery run asks the web sources at once and scores what they agree on; LinkedIn search uses your own connected account. Finds that need a look wait in Needs Review at the foot of this section.
                {needsReview > 0 ? ` ${needsReview} waiting now.` : ""}
              </span>
            </span>
            <span className="text-[12px] text-muted-foreground group-open:hidden">Show</span>
            <span className="hidden text-[12px] text-muted-foreground group-open:inline">Hide</span>
          </summary>
          <div className="border-t border-border/60 p-4">
            <FindProspectsPanel />
          </div>
        </details>
      </div>
    </div>
  );
}
