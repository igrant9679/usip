/**
 * The deals of a person, on their page, and the way to start one there or on
 * a company's page (2027-01-01).
 * Their page said where they were on the way to a customer and named no deal;
 * starting one meant finding their company again on the Pipeline.
 */
import { useState } from "react";
import { Link } from "wouter";
import { Plus } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { useStageLabel } from "@/lib/stageLabels";
import { useReadOnlyWorkspace } from "@/hooks/useReadOnlyWorkspace";
import { Button } from "@/components/ui/button";
import { DetailSection } from "@/components/usip/DetailShell";
import { StartDealHereDialog, type PersonHere } from "@/components/usip/StartDealDialog";
import { companyOutreachTargets, type CompanyPersonRow } from "@/lib/companyPeople";
import { printableName } from "@shared/fieldHygiene";
import { formatAmount } from "@shared/money";

type Deal = { id: number; name: string; stage: string; value: string; closed: boolean };

/** What they lack before a deal can name them. A contact is complete. */
export function missingForADeal(p: { linkedContactId?: number | null; email?: string | null; company?: string | null; companyDomain?: string | null }): string | null {
  if (p.linkedContactId) return null;
  const lacks = [!p.email && "email address", !p.company && !p.companyDomain && "company"].filter(Boolean);
  return lacks.length ? `To start a deal with them, add their ${lacks.join(" and their ")} first: press Edit above.` : null;
}

function DealLine({ d }: { d: Deal }) {
  const stageLabel = useStageLabel();
  const amount = Number(d.value) > 0 ? ` · ${formatAmount(Math.round(Number(d.value)))}` : "";
  return (
    <li className="min-w-0">
      <Link href={`/opportunities/${d.id}`} className="block truncate text-[13px] font-medium hover:underline">{d.name}</Link>
      <div className="text-xs text-muted-foreground">{stageLabel(d.stage)}{amount}</div>
    </li>
  );
}

export function PersonDeals({ person, name }: { person: { id: number; email?: string | null; company?: string | null; companyDomain?: string | null; linkedContactId?: number | null }; name: string }) {
  const readOnly = useReadOnlyWorkspace();
  const [open, setOpen] = useState(false);
  const { data } = trpc.opportunities.ofPerson.useQuery({ prospectId: person.id });
  if (!data) return null;
  const { theirs, atCompany } = data;
  const missing = missingForADeal(person);
  // Nothing to read and nothing they may do.
  if (readOnly && !theirs.length && !atCompany.length) return null;
  return (
    <DetailSection title="Deals">
      {theirs.length > 0
        ? <ul className="space-y-2">{theirs.map((d) => <DealLine key={d.id} d={d} />)}</ul>
        : <p className="text-[13px] text-muted-foreground">{atCompany.length ? "They aren't on a deal." : "No deal yet."}</p>}
      {atCompany.length > 0 && (
        <div className="mt-3">
          <p className="mb-1 text-xs text-muted-foreground">Open at {person.company || "their company"}</p>
          <ul className="space-y-2">{atCompany.slice(0, 3).map((d) => <DealLine key={d.id} d={d} />)}</ul>
          {atCompany.length > 3 && <p className="mt-1 text-xs text-muted-foreground">and {atCompany.length - 3} more</p>}
        </div>
      )}
      {!readOnly && (missing
        ? <p className="mt-3 text-xs text-muted-foreground">{missing}</p>
        : <Button size="sm" variant="outline" className="mt-3 gap-1.5" onClick={() => setOpen(true)}><Plus className="size-3.5" /> Start a deal</Button>)}
      {open && (
        <StartDealHereDialog
          person={{ kind: "prospect", id: person.id, name }} company={{ name: person.company || "" }} joins={!person.linkedContactId}
          openDeals={[...theirs.filter((d) => !d.closed), ...atCompany]} onClose={() => setOpen(false)}
        />
      )}
    </DetailSection>
  );
}

type CompanyPerson = CompanyPersonRow & { firstName?: string | null; lastName?: string | null; title?: string | null; email?: string | null };

/** Who a deal with this company can name: each person once, and only those who can be a contact. */
export function peopleForADeal(rows: readonly CompanyPerson[]): PersonHere[] {
  const { prospectIds, contactIds } = companyOutreachTargets(rows);
  const once = new Set([...prospectIds.map((id) => `prospect:${id}`), ...contactIds.map((id) => `contact:${id}`)]);
  return rows.filter((r) => once.delete(`${r.kind}:${r.id}`) && (r.kind === "contact" || r.linkedContactId || r.email))
    .map((r) => ({ kind: r.kind as PersonHere["kind"], id: r.id, name: [printableName(r.firstName, r.lastName) || r.email, r.title].filter(Boolean).join(", ") }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** "Start a deal" on a company's page. */
export function CompanyStartDeal({ company, people }: { company: { id: number; name: string }; people: readonly CompanyPerson[] }) {
  const readOnly = useReadOnlyWorkspace();
  const [open, setOpen] = useState(false);
  const { data: openDeals } = trpc.opportunities.list.useQuery({ accountId: company.id, openOnly: true, limit: 20 }, { enabled: open });
  if (readOnly) return null;
  return (
    <>
      <Button size="sm" variant="outline" className="h-7 gap-1 text-xs" onClick={() => setOpen(true)}><Plus className="size-3.5" /> Start a deal</Button>
      {open && <StartDealHereDialog company={company} people={peopleForADeal(people)} openDeals={openDeals ?? []} onClose={() => setOpen(false)} />}
    </>
  );
}
