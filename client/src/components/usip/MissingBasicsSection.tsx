/**
 * Clean-up (MissionForge review section 5, step 6): companies with no owner
 * or no people, open deals with no owner or no next step, each linking to
 * the record to fix. Duplicates and merges are further down the page.
 */
import { useState } from "react";
import { Link } from "wouter";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { ROLE_RANK, rankOf } from "@shared/roleRank";
import { AssignOwnersDialog } from "./AssignOwnersDialog";

type Group = { count: number; items: Array<{ id: number; name: string }> };

function Block({ title, hint, group, href, onAssign }: { title: string; hint: string; group: Group; href: (id: number) => string; onAssign?: () => void }) {
  return (
    <div className="min-w-0 rounded-xl border bg-card p-3" data-missing={title}>
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-sm font-medium text-foreground">{title}</p>
        <span className={group.count ? "text-sm font-semibold text-amber-700 dark:text-amber-400" : "text-sm text-emerald-700 dark:text-emerald-400"}>{group.count}</span>
      </div>
      <p className="text-[11px] text-muted-foreground">{hint}</p>
      {group.items.length > 0 && (
        <ul className="mt-2 space-y-0.5 text-xs">
          {group.items.map((r) => (
            <li key={r.id} className="truncate"><Link href={href(r.id)} className="text-blue-600 hover:underline dark:text-blue-400">{r.name}</Link></li>
          ))}
          {group.count > group.items.length && <li className="text-muted-foreground">and {group.count - group.items.length} more</li>}
        </ul>
      )}
      {onAssign && group.count > 0 && (
        <Button size="sm" variant="outline" className="mt-2 h-7 text-xs" onClick={onAssign} data-assign-owners-open="">Assign owners</Button>
      )}
    </div>
  );
}

export function MissingBasicsSection() {
  const { data, isLoading } = trpc.dataHealth.missingBasics.useQuery();
  const { current } = useWorkspace();
  const canAssign = rankOf(current?.role) >= ROLE_RANK.manager;
  const [assigning, setAssigning] = useState<"companies" | "deals" | null>(null);
  return (
    <section data-missing-basics="">
      <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground mb-3">Missing basics</h2>
      {isLoading || !data ? <p className="text-xs text-muted-foreground">Loading…</p> : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Block title="Companies with no owner" hint="Nobody is responsible, or the owner has left." group={data.companiesNoOwner} href={(id) => `/v2/companies/${id}`} onAssign={canAssign ? () => setAssigning("companies") : undefined} />
          <Block title="Companies with no people" hint="No contact to reach at the company." group={data.companiesNoPeople} href={(id) => `/v2/companies/${id}`} />
          <Block title="Open deals with no owner" hint="Nobody is working it, or the owner has left." group={data.dealsNoOwner} href={(id) => `/opportunities/${id}`} onAssign={canAssign ? () => setAssigning("deals") : undefined} />
          <Block title="Open deals with no next step" hint="Nothing written down for what happens next." group={data.dealsNoNextStep} href={(id) => `/opportunities/${id}`} />
        </div>
      )}
      {data && assigning && (
        <AssignOwnersDialog kind={assigning} count={assigning === "companies" ? data.companiesNoOwner.count : data.dealsNoOwner.count}
          open onOpenChange={(v) => { if (!v) setAssigning(null); }} />
      )}
    </section>
  );
}
