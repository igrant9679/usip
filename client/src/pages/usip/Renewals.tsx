import { fmt$, StatusPill } from "@/components/usip/Common";
import { formatCalendarDate } from "@shared/calendarDate";
import { CUSTOMERS_STRIP } from "@/lib/pageStrips";
import { NoCustomersYet } from "@/components/usip/NoCustomersYet";
import { PageHeader, QueryError, Shell, TableSkeleton, SubNav } from "@/components/usip/Shell";
import { trpc } from "@/lib/trpc";
import { invalidateCustomerReads } from "@/lib/crmCache";
import { RecordRenewalOrChurn } from "@/components/usip/RecordRenewalOrChurn";
import { RENEWAL_STAGES, RENEWAL_STAGE_LABELS, type RenewalStage } from "@shared/renewalStage";
import { RefreshCw, RotateCw, Sparkles, AlertTriangle } from "lucide-react";
import { healthShown, isChurnEstimate, isUnscored } from "@shared/customerHealth";
import { useMemo } from "react";
import { Link } from "wouter";
import { toast } from "sonner";

/**
 * Column ids and their ORDER come from the customers.renewalStage enum, via
 * @shared/renewalStage — schema order IS the ladder.
 *
 * The first column used to be `"secure"`, which is not a value the enum can
 * ever hold. The real first value, `"early"`, is the column DEFAULT and is set
 * on every newly-won deal (wonToCustomer.ts), so `buckets["early"]` was
 * undefined and `?.push()` silently dropped every new customer — they appeared
 * in no column at all, while "Secure" sat permanently empty. Reps were
 * systematically undercounting their book.
 *
 * 2026-09-20: the hand-written list that replaced it then rendered early / 30 /
 * 60 / 90, so a card advancing through its contract travelled right, then left,
 * then left again. Reading RENEWAL_STAGES makes that reorder impossible to
 * re-introduce. cs.renewalsBoard now DERIVES the stage from contractEnd, so
 * "Past due" (the enum's `at_risk`) means the end date has passed with no
 * outcome recorded — not that the customer looks unhealthy, which is the
 * separate health pill on every card.
 */
// Urgency rises with the ladder and never falls back (audit 2026-10-20, R93):
// 90 days was amber while 60 and 30 were blue, so the nearest renewals looked
// calmer than the far ones.
const TONE: Record<RenewalStage, "success" | "info" | "warning" | "danger" | "muted"> = {
  early: "success",
  ninety: "info",
  sixty: "warning",
  thirty: "danger",
  at_risk: "danger",
  renewed: "muted",
  churned: "muted",
};

const STAGES = RENEWAL_STAGES.map((id) => ({ id, label: RENEWAL_STAGE_LABELS[id], tone: TONE[id] }));

export default function Renewals() {
  const utils = trpc.useUtils();
  const { data, isLoading, error, refetch } = trpc.cs.renewalsBoard.useQuery();
  const scoreChurn = trpc.csAi.scoreChurnRisk.useMutation({
    onSuccess: () => invalidateCustomerReads(utils),
    onError: (e: any) => toast.error(e.message),
  });
  const grouped = useMemo(() => {
    const buckets: Record<string, any[]> = {};
    STAGES.forEach((s) => (buckets[s.id] = []));
    // Safety net: a stage with no column lands in `_unbucketed` instead of
    // being silently discarded, so if the enum gains a value the board hasn't
    // been taught about, the records stay visible instead of vanishing.
    buckets._unbucketed = [];
    (data ?? []).forEach((c: any) => {
      (buckets[c.renewalStage] ?? buckets._unbucketed).push(c);
    });
    return buckets;
  }, [data]);
  const unbucketed = grouped._unbucketed ?? [];

  return (
    <Shell title="Renewals">
      <PageHeader title="Renewal pipeline" description="Every customer in a column by how soon their contract ends, from more than 90 days out to past due, with their health and an AI churn-risk score you can run. Record a renewal (new term and ARR) or a churn (day and reason) from any card." pageKey="renewals"
        icon={<RefreshCw className="size-5" />}
      />
      <SubNav items={CUSTOMERS_STRIP} />
      {error ? <QueryError message={error.message} onRetry={() => refetch()} /> : isLoading ? <TableSkeleton rows={6} className="p-4" /> : (data ?? []).length === 0 ? <div data-tour-id="renewals-board"><NoCustomersYet /></div> : (
      <div className="p-4 overflow-x-auto">
        <div className="flex gap-3 min-w-max" data-tour-id="renewals-board">
          {STAGES.map((s) => {
            const items = grouped[s.id] ?? [];
            const total = items.reduce((sum, c) => sum + Number(c.arr ?? 0), 0);
            return (
              <div key={s.id} className="w-72 shrink-0 bg-secondary/40 border rounded-lg flex flex-col">
                <div className="px-3 py-2 border-b flex items-center">
                  <StatusPill tone={s.tone}>{s.label}</StatusPill>
                  <div className="ml-auto text-[11px] text-muted-foreground">{items.length} · {fmt$(total)}</div>
                </div>
                <div className="flex-1 p-2 space-y-2 min-h-[60vh]">
                  {items.map((c) => (
                    <div key={c.id} className="bg-card border rounded p-2.5">
                      <Link href={`/customers?customer=${c.id}`} className="block truncate text-sm font-medium hover:underline">{c.account?.name ?? "—"}</Link>
                      <div className="flex items-center justify-between mt-1.5">
                        <div className="font-mono text-sm tabular-nums whitespace-nowrap">{fmt$(Number(c.arr ?? 0))}</div>
                        <StatusPill tone={healthShown(c).tone}>
                          {isUnscored(c) ? healthShown(c).label : c.healthScore}
                        </StatusPill>
                      </div>
                      {/* The column is contractEnd — customers has no
                          renewalDate field, so this line rendered "—" on
                          every card (audit 2026-09-20). */}
                      <div className="text-[11px] text-muted-foreground mt-1">Renewal {formatCalendarDate(c.contractEnd)}</div>
                      {c.renewalStage === "churned" && c.churnReason && <div className="text-[11px] text-muted-foreground mt-0.5 truncate" title={c.churnReason}>Why: {c.churnReason}</div>}
                      {/* The outcome, recorded from the card (F36). */}
                      <RecordRenewalOrChurn customer={c} accountName={c.account?.name ?? null} size="xs" className="mt-1.5" />

                      {/* AI churn-risk score */}
                      {(c as any).churnRiskScore != null ? (
                        <div className={`mt-1.5 flex items-center gap-1 text-[11px] font-medium ${
                          (c as any).churnRiskScore >= 70 ? "text-rose-600 dark:text-rose-400" :
                          (c as any).churnRiskScore >= 40 ? "text-amber-700 dark:text-amber-400" :
                          "text-emerald-700 dark:text-emerald-400"
                        }`}>
                          <AlertTriangle className="size-3" />
                          {/* An estimate from the health score when the AI
                              call failed is not labelled AI (R74). */}
                          {isChurnEstimate((c as any).churnRiskRationale) ? "Churn risk (estimate)" : "AI churn risk"}: {(c as any).churnRiskScore}%
                          {(c as any).churnRiskRationale && (
                            <span className="text-muted-foreground font-normal truncate ml-1" title={(c as any).churnRiskRationale}>
                              · {(c as any).churnRiskRationale.slice(0, 40)}{(c as any).churnRiskRationale.length > 40 ? "…" : ""}
                            </span>
                          )}
                          {/* Re-score stays reachable (R93): once a score
                              existed the only button went away for good. */}
                          <button
                            type="button"
                            aria-label="Re-score churn risk"
                            title="Re-score churn risk"
                            className="ml-auto shrink-0 text-muted-foreground hover:text-foreground"
                            onClick={() => scoreChurn.mutate({ customerId: c.id })}
                            disabled={scoreChurn.isPending}
                          >
                            <RotateCw className="size-3" />
                          </button>
                        </div>
                      ) : (
                        <button
                          data-tour-id="renewals-score-churn"
                          className="mt-1.5 flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground transition-colors"
                          onClick={() => scoreChurn.mutate({ customerId: c.id })}
                          disabled={scoreChurn.isPending}
                        >
                          <Sparkles className="size-3" /> Score churn risk
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
          {/* Only renders when a renewalStage has no matching column — a
              visible signal that the board is out of date with the enum,
              rather than the records disappearing. */}
          {unbucketed.length > 0 && (
            <div className="w-72 shrink-0 bg-secondary/40 border border-dashed rounded-lg flex flex-col">
              <div className="px-3 py-2 border-b flex items-center">
                <StatusPill tone="warning">Unrecognised stage</StatusPill>
                <div className="ml-auto text-[11px] text-muted-foreground">{unbucketed.length}</div>
              </div>
              <div className="flex-1 p-2 space-y-2 min-h-[60vh]">
                {unbucketed.map((c: any) => (
                  <div key={c.id} className="bg-card border rounded p-2.5">
                    <div className="text-sm font-medium truncate">{c.account?.name ?? "—"}</div>
                    <div className="text-[11px] text-muted-foreground mt-1">
                      Stage: <code>{String(c.renewalStage)}</code>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
      )}
    </Shell>
  );
}
