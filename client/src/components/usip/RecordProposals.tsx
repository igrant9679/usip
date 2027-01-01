/**
 * The proposals for a deal or a company, and a new one started from it
 * (2027-01-01). Neither page said whether one had gone out, and a proposal
 * for a deal was started on another page, typing in what the deal knew.
 */
import { useState } from "react";
import { Link, useLocation } from "wouter";
import { Plus } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { fmtDate } from "@/components/usip/Common";
import { NewProposalDialog, type ProposalStart } from "@/components/usip/NewProposalDialog";
import { ProposalStatusBadge } from "@/components/usip/ProposalStatus";
import { formatAmount } from "@shared/money";

export function RecordProposals({ opportunityId, accountId, start }: {
  opportunityId?: number; accountId?: number;
  /** What a new one starts with; none where nothing should be started (a closed deal). */
  start?: ProposalStart;
}) {
  const [, setLocation] = useLocation();
  const [adding, setAdding] = useState(false);
  const { data, isLoading, error } = trpc.proposals.ofRecord.useQuery(opportunityId ? { opportunityId } : { accountId });
  const rows = data?.rows ?? [];
  const others = data?.others ?? 0;
  return (
    <div className="space-y-2" data-record-proposals="">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">{opportunityId && start ? "Accepting one closes this deal as won." : "What has been offered, and how it went."}</p>
        {start && <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setAdding(true)}><Plus className="size-3.5" /> New proposal</Button>}
      </div>
      {isLoading ? <p className="text-xs text-muted-foreground">Loading…</p>
        : error && !data ? <p className="text-xs text-red-600 dark:text-red-400">Couldn't load the proposals: {error.message}</p>
        : rows.length === 0 && !others ? <p className="text-xs text-muted-foreground">No proposals yet.</p> : (
          <>
            {rows.length > 0 && (
              <ul className="divide-y rounded-md border">
                {rows.map((p) => (
                  <li key={p.id} className="p-3 text-xs space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link href={`/proposals/${p.id}`} className="font-medium text-foreground underline-offset-2 hover:underline">{p.title}</Link>
                      <ProposalStatusBadge status={p.status} />
                    </div>
                    <p className="text-muted-foreground">
                      {[Number(p.budget) > 0 && formatAmount(Number(p.budget)), p.sentAt ? `Sent ${fmtDate(p.sentAt)}` : `Started ${fmtDate(p.createdAt)}, not sent yet`].filter(Boolean).join(" · ")}
                    </p>
                  </li>
                ))}
              </ul>
            )}
            {others > 0 && <p className="text-xs text-muted-foreground">{rows.length ? "And " : ""}{others} by {others === 1 ? "a colleague" : "colleagues"}, which a manager can open.</p>}
          </>
        )}
      {adding && start && <NewProposalDialog open start={start} onClose={() => setAdding(false)} onCreated={(id) => setLocation(`/proposals/${id}`)} />}
    </div>
  );
}
