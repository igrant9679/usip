/** A proposal's status as its team sees it: the list, a deal and a company show the same words and colours. */
import { CheckCircle2, Clock, Eye, FileText, RotateCcw, XCircle } from "lucide-react";
import { cn } from "@/lib/utils";

export const PROPOSAL_STATUS = {
  draft: { label: "Draft", color: "bg-slate-500/15 text-slate-600 dark:text-slate-400 border-slate-500/30", icon: FileText },
  sent: { label: "Sent", color: "bg-blue-500/15 text-blue-700 dark:text-blue-400 border-blue-500/30", icon: Eye },
  under_review: { label: "Under Review", color: "bg-amber-500/15 text-amber-800 dark:text-amber-400 border-amber-500/30", icon: Clock },
  accepted: { label: "Accepted", color: "bg-emerald-500/15 text-emerald-800 dark:text-emerald-400 border-emerald-500/30", icon: CheckCircle2 },
  not_accepted: { label: "Not Accepted", color: "bg-red-500/15 text-red-700 dark:text-red-400 border-red-500/30", icon: XCircle },
  revision_requested: { label: "Revision Requested", color: "bg-orange-500/15 text-orange-800 dark:text-orange-400 border-orange-500/30", icon: RotateCcw },
} as const;

export type ProposalStatus = keyof typeof PROPOSAL_STATUS;

export function ProposalStatusBadge({ status }: { status: ProposalStatus }) {
  const cfg = PROPOSAL_STATUS[status] ?? PROPOSAL_STATUS.draft;
  const Icon = cfg.icon;
  return (
    <span className={cn("inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium border", cfg.color)}>
      <Icon className="size-3" />
      {cfg.label}
    </span>
  );
}
