/**
 * A customer's contract: what it is worth, its dates and who looks after them
 * (2027-01-01). A won deal made the customer with the deal's amount and a year
 * from that day, nothing showed who looks after them, and a wrong figure could
 * only be put right by recording a renewal that never was. A company you
 * already worked with could not be a customer without a made-up deal.
 */
import { useState } from "react";
import { Link } from "wouter";
import { Pencil, Plus } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { invalidateCustomerReads } from "@/lib/crmCache";
import { contractPatch, newCustomerInput, type Contract } from "@/lib/customerContract";
import { useReadOnlyWorkspace } from "@/hooks/useReadOnlyWorkspace";
import { useWorkspaceTimezone } from "@/hooks/useWorkspaceTimezone";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Field, FormDialog, Section } from "@/components/usip/Common";
import { CompanyPick } from "@/components/usip/CompanyPick";
import { formatCalendarDate, storedToCalendarDate } from "@shared/calendarDate";
import { dealAmount } from "@shared/money";
import { RENEWAL_STAGE_LABELS, type RenewalStage } from "@shared/renewalStage";
import { zonedDayKey } from "@shared/availability";

type Customer = Contract & { id: number; renewalStage: string; accountId: number };

function useTeam(enabled = true) {
  const { data: team = [] } = trpc.team.list.useQuery(undefined, { enabled });
  return team;
}
const nameOf = (m: { name?: string | null; email?: string | null; userId: number }) => m.name ?? m.email ?? `User ${m.userId}`;

function ContractFields({ contract }: { contract: Contract }) {
  const team = useTeam();
  const keepers = team.filter((m) => !m.deactivatedAt || m.userId === contract.cmUserId);
  return (
    <>
      <Field name="arr" label="Worth a year ($)" type="money" placeholder="If known" defaultValue={Number(contract.arr ?? 0) || undefined} />
      <div className="grid grid-cols-2 gap-3">
        <Field name="contractStart" label="Contract starts" type="date" defaultValue={storedToCalendarDate(contract.contractStart) ?? undefined} />
        <Field name="contractEnd" label="Contract ends" type="date" defaultValue={storedToCalendarDate(contract.contractEnd) ?? undefined} />
      </div>
      {keepers.length > 0 && (
        <div className="space-y-1">
          <Label htmlFor="cmUserId">Looked after by</Label>
          <select id="cmUserId" name="cmUserId" className="w-full text-sm rounded-md border bg-background px-3 py-2 h-10" defaultValue={contract.cmUserId ?? ""}>
            <option value="">Nobody yet</option>
            {keepers.map((m) => <option key={m.userId} value={m.userId}>{nameOf(m)}{m.deactivatedAt ? " (no longer here)" : ""}</option>)}
          </select>
        </div>
      )}
    </>
  );
}

/** "Edit contract": hidden for a churned customer, whose way back is a renewal. */
export function EditContract({ customer }: { customer: Customer }) {
  const utils = trpc.useUtils();
  const [open, setOpen] = useState(false);
  const readOnly = useReadOnlyWorkspace();
  const save = trpc.cs.updateContract.useMutation({
    onSuccess: () => { void invalidateCustomerReads(utils); setOpen(false); toast.success("Contract saved"); },
    onError: (e) => toast.error(e.message),
  });
  if (readOnly || customer.renewalStage === "churned") return null;
  return (
    <>
      <Button type="button" size="sm" variant="outline" className="bg-card" onClick={() => setOpen(true)}><Pencil className="size-3.5" /> Edit contract</Button>
      {open && (
        <FormDialog open onOpenChange={setOpen} title="Edit contract" submitLabel={save.isPending ? "Saving…" : "Save"} isPending={save.isPending}
          onSubmit={(f) => {
            const patch = contractPatch(f, customer);
            if (Object.keys(patch).length) save.mutate({ id: customer.id, ...patch }); else setOpen(false);
          }}>
          <p className="text-sm text-muted-foreground">To put a figure or a day right. When they stay for another term or leave, use Record renewal or churn.</p>
          <ContractFields contract={customer} />
        </FormDialog>
      )}
    </>
  );
}

/** The contract on the customer's own page. */
export function CustomerContract({ customer }: { customer: Customer }) {
  const team = useTeam(!!customer.cmUserId);
  const keeper = team.find((m) => m.userId === customer.cmUserId);
  const rows: Array<[string, React.ReactNode]> = [
    ["Worth a year", dealAmount(customer.arr as string)],
    ["Started", customer.contractStart ? formatCalendarDate(customer.contractStart) : "—"],
    ["Ends", customer.contractEnd ? formatCalendarDate(customer.contractEnd) : "No end date"],
    ["Renewal", RENEWAL_STAGE_LABELS[customer.renewalStage as RenewalStage] ?? customer.renewalStage],
    ["Looked after by", keeper ? `${nameOf(keeper)}${keeper.deactivatedAt ? " (no longer here)" : ""}` : customer.cmUserId ? "…" : "Nobody yet"],
  ];
  return (
    <Section title="Contract" right={<EditContract customer={customer} />}>
      <dl className="p-3 space-y-1.5 text-xs">
        {rows.map(([label, value]) => (
          <div key={label} className="flex items-baseline justify-between gap-3"><dt className="text-muted-foreground">{label}</dt><dd className="min-w-0 truncate text-right text-foreground">{value}</dd></div>
        ))}
      </dl>
      <div className="border-t px-3 py-2 text-xs"><Link href={`/v2/companies/${customer.accountId}`} className="text-blue-600 dark:text-blue-400 hover:underline">Open the company's page</Link></div>
    </Section>
  );
}

/** A company you already work with, made a customer without a deal. */
export function AddCustomer({ onAdded, variant }: { onAdded: (id: number) => void; variant?: "outline" }) {
  const utils = trpc.useUtils();
  const { timezone } = useWorkspaceTimezone();
  const [open, setOpen] = useState(false);
  const readOnly = useReadOnlyWorkspace();
  const add = trpc.cs.add.useMutation({
    onSuccess: (r) => {
      void invalidateCustomerReads(utils);
      setOpen(false);
      toast.success(r.existed ? `${r.name} is a customer already` : `${r.name} added to Customers`);
      onAdded(r.id);
    },
    onError: (e) => toast.error(e.message),
  });
  if (readOnly) return null;
  return (
    <>
      <Button type="button" size="sm" variant={variant} onClick={() => setOpen(true)}><Plus className="size-3.5" /> Add a customer</Button>
      {open && (
        <FormDialog open onOpenChange={setOpen} title="Add a customer" submitLabel={add.isPending ? "Adding…" : "Add customer"} isPending={add.isPending}
          onSubmit={(f) => {
            const input = newCustomerInput(f);
            if (!input.accountId) { toast.error("Choose the company."); return; }
            add.mutate(input);
          }}>
          <p className="text-sm text-muted-foreground">For a company you work with already. Winning a deal makes its company a customer by itself.</p>
          <CompanyPick />
          <ContractFields contract={{ contractStart: zonedDayKey(timezone, Date.now()) }} />
        </FormDialog>
      )}
    </>
  );
}
