/**
 * Add a company by hand, or change one (2027-01-01). Nothing in the app could
 * do either: a company came with an import, and its name, website, phone and
 * owner stayed what the import said.
 */
import { useRef, useState } from "react";
import { Link } from "wouter";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Field, FormDialog, TextareaField } from "@/components/usip/Common";
import { companyEditPatch, newCompanyInput, type CompanyEdited } from "@/lib/companyEdit";
import { invalidateCompanyReads, invalidateDealReads, invalidatePeopleReads } from "@/lib/entityCache";

/** "It is here already": the record it is, and, when only the name is the same, the way to add another. */
export function AlreadyHere({ children, href, open, onOpen, another, onAnother, busy }: {
  children: React.ReactNode; href: string; open: string; onOpen: () => void;
  /** Undefined when it is surely the same one. */
  another?: string; onAnother?: () => void; busy?: boolean;
}) {
  return (
    <div role="alert" className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
      <p>{children}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button asChild type="button" size="sm" variant="outline"><Link href={href} onClick={onOpen}>{open}</Link></Button>
        {/* Not a submit button: Enter in a box presses a form's first one, and would have answered this unread. */}
        {another && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={(e) => { onAnother?.(); e.currentTarget.form?.requestSubmit(); }}>{another}</Button>}
      </div>
    </div>
  );
}

export function CompanyDialog({ company, startName, onClose, onAdded }: {
  /** The company to change; left out, one is added. */
  company?: CompanyEdited & { id: number };
  startName?: string;
  onClose: () => void;
  /** Called with the new company, or with the one that was here and is opened instead. */
  onAdded?: (c: { id: number; name: string }) => void;
}) {
  const utils = trpc.useUtils();
  const { data: team = [] } = trpc.team.list.useQuery(undefined, { enabled: !!company });
  const [here, setHere] = useState<{ id: number; name: string; sure: boolean } | null>(null);
  const anotherOne = useRef(false);
  const add = trpc.accounts.create.useMutation({
    onSuccess: (r) => {
      if (r.existed) { setHere(r); return; }
      void invalidateCompanyReads(utils);
      toast.success(`${r.name} added to Companies`);
      onAdded?.(r); onClose();
    },
    onError: (e) => toast.error(e.message),
  });
  const save = trpc.accounts.update.useMutation({
    onSuccess: (r) => {
      // Its name stands on its people's and its deals' pages too.
      void invalidateCompanyReads(utils); void invalidatePeopleReads(utils); void invalidateDealReads(utils);
      toast.success("Company saved", r.twin ? { description: `${r.twin.name} has this website too. If they are one company, merge them with Review duplicates on Companies.` } : undefined);
      onClose();
    },
    onError: (e) => toast.error(e.message),
  });
  const busy = add.isPending || save.isPending;
  const owners = team.filter((m) => !m.deactivatedAt || m.userId === company?.ownerUserId);
  const text = (name: keyof CompanyEdited & string, label: string, placeholder?: string) =>
    <Field name={name} label={label} placeholder={placeholder} defaultValue={String(company?.[name] ?? "") || undefined} />;
  return (
    <FormDialog
      open onOpenChange={(o) => { if (!o) onClose(); }}
      title={company ? "Edit company" : "Add a company"} submitLabel={busy ? "Saving…" : company ? "Save" : "Add company"} isPending={busy}
      onSubmit={(f) => {
        if (!company) {
          add.mutate({ ...newCompanyInput(f), anotherOne: anotherOne.current || undefined });
          anotherOne.current = false;
          return;
        }
        const patch = companyEditPatch(f, company);
        if (Object.keys(patch).length) save.mutate({ id: company.id, patch }); else onClose();
      }}
    >
      <Field name="name" label="Name" required defaultValue={company?.name ?? startName} />
      <div className="grid gap-3 sm:grid-cols-2">
        {text("domain", "Website", "example.org")}
        {text("industry", "Industry")}
        {text("companyPhone", "Phone")}
        {text("linkedinCompanyUrl", "LinkedIn page", "linkedin.com/company/…")}
        {text("hqCity", "City")}
        {text("hqState", "State or region")}
        {text("hqCountry", "Country")}
        {company && <Field name="employeeCount" label="Employees" type="number" min={0} defaultValue={company.employeeCount ?? undefined} />}
      </div>
      {company && <>
        <TextareaField name="description" label="What they do" rows={3} defaultValue={company.description ?? ""} />
        {owners.length > 0 && (
          <div className="space-y-1">
            <Label htmlFor="ownerUserId">Owner</Label>
            <select id="ownerUserId" name="ownerUserId" className="w-full text-sm rounded-md border bg-background px-3 py-2 h-10" defaultValue={company.ownerUserId ?? ""}>
              {!owners.some((m) => m.userId === company.ownerUserId) && <option value="">Nobody</option>}
              {owners.map((m) => <option key={m.userId} value={m.userId}>{m.name ?? m.email ?? `User ${m.userId}`}{m.deactivatedAt ? " (no longer here)" : ""}</option>)}
            </select>
          </div>
        )}
      </>}
      {here && (
        <AlreadyHere
          href={`/v2/companies/${here.id}`} open={`Open ${here.name}`} onOpen={onClose} busy={busy}
          another={here.sure ? undefined : "It's another one: add it"} onAnother={() => { anotherOne.current = true; }}
        >
          {here.sure ? <><strong>{here.name}</strong> is in Companies already, with this website or LinkedIn page.</> : <>There is a <strong>{here.name}</strong> in Companies already.</>}
        </AlreadyHere>
      )}
    </FormDialog>
  );
}
