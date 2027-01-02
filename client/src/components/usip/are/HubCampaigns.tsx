/** The campaigns on the Revenue Engine hub, one row each. */
import { useState, type ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import { Link } from "wouter";
import type { RouterOutputs } from "@/lib/trpc";
import { CampaignProductButton } from "./CampaignProductDialog";

export type HubCampaignRow = RouterOutputs["are"]["campaigns"]["list"][number];

/**
 * One campaign: the row is its link, and what it sells a button of its own
 * beside it (owner, 2027-01-02). Under the name on a phone, and everywhere in
 * a row with figures of its own: beside them it left the name a few letters.
 */
export function HubCampaign({ c, under = false, className = "", children }: { c: HubCampaignRow; under?: boolean; className?: string; children: ReactNode }) {
  return (
    <div className={`group flex flex-col ${under ? "" : "sm:flex-row sm:items-center"} rounded-xl border hover:border-primary/30 transition-all ${className}`}>
      <Link href={`/are/campaigns/${c.id}`} className="flex flex-1 min-w-0 items-center gap-3 px-4 py-3">{children}</Link>
      <CampaignProductButton campaign={c} className={`mb-2 ml-7 self-start ${under ? "" : "sm:mb-0 sm:ml-0 sm:mr-3 sm:self-center"}`} />
    </div>
  );
}

/** The campaigns that aren't running: the newest three of each kind, and the rest on asking. */
export function HubGroup({ title, campaigns, mark, said, dashed = false }: { title: string; campaigns: HubCampaignRow[]; mark: ReactNode; said: (c: HubCampaignRow) => string; dashed?: boolean }) {
  const [all, setAll] = useState(false);
  if (campaigns.length === 0) return null;
  return (
    <div className="mt-4 space-y-2">
      <div className="text-xs text-muted-foreground uppercase tracking-wider">{title} ({campaigns.length})</div>
      {(all ? campaigns : campaigns.slice(0, 3)).map((c) => (
        <HubCampaign key={c.id} c={c} className={`bg-card/50 ${dashed ? "border-dashed" : ""}`}>
          {mark}
          <div className="flex-1 min-w-0">
            <div className="text-sm font-medium truncate">{c.name}</div>
            <div className="text-xs text-muted-foreground">{said(c)}</div>
          </div>
          <ArrowRight className="size-4 text-muted-foreground shrink-0" />
        </HubCampaign>
      ))}
      {campaigns.length > 3 && (
        <button type="button" aria-expanded={all} onClick={() => setAll(!all)} className="w-full py-2 text-center text-xs text-muted-foreground hover:text-foreground transition-colors">
          {all ? "Show the newest three" : `Show all ${campaigns.length}`}
        </button>
      )}
    </div>
  );
}
