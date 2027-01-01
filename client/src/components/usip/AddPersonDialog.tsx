/**
 * Add a person by hand (2027-01-01): somebody met, or named on the phone.
 * People came only by an import, a search, a form or a reply.
 */
import { useId, useRef, useState } from "react";
import { useLocation } from "wouter";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Field, FormDialog } from "@/components/usip/Common";
import { AlreadyHere } from "@/components/usip/CompanyDialog";
import { invalidateCompanyReads, invalidatePeopleReads } from "@/lib/entityCache";

/** The company typed, when exactly one here has that name. */
export function companyTyped<C extends { id: number; name: string; archivedAt?: unknown }>(text: string, found: readonly C[]): C | null {
  const name = text.trim().toLowerCase();
  const same = found.filter((c) => !c.archivedAt && c.name.trim().toLowerCase() === name);
  return name && same.length === 1 ? same[0] : null;
}

export function AddPersonDialog({ company, onClose }: {
  /** Opened on a company's page: they are added there. */
  company?: { id: number; name: string };
  onClose: () => void;
}) {
  const utils = trpc.useUtils();
  const [, setLocation] = useLocation();
  const listId = useId();
  const [at, setAt] = useState("");
  const q = useDebouncedValue(at.trim());
  const { data: found = [], isFetched } = trpc.accounts.list.useQuery({ search: q, limit: 20 }, { enabled: !company && q.length > 1 });
  const known = companyTyped(at, found);
  const [here, setHere] = useState<{ id: number; name: string; sure: boolean; archived: boolean } | null>(null);
  const anotherOne = useRef(false);
  const add = trpc.prospects.addByHand.useMutation({
    onSuccess: (r) => {
      if (r.existed) { setHere(r); return; }
      // They may have brought a new company.
      void invalidatePeopleReads(utils); void invalidateCompanyReads(utils);
      toast.success(`${r.name} added to People`, {
        description: r.doNotEmail ? "Their address is on a do-not-email list, so they won't be emailed." : undefined,
        action: { label: "Open", onClick: () => setLocation(`/prospects/${r.id}`) },
      });
      onClose();
    },
    onError: (e) => toast.error(e.message),
  });
  return (
    <FormDialog
      open onOpenChange={(o) => { if (!o) onClose(); }}
      title={company ? `Add a person at ${company.name}` : "Add a person"} submitLabel={add.isPending ? "Adding…" : "Add person"} isPending={add.isPending}
      onSubmit={(f) => {
        const v = (name: string) => String(f.get(name) ?? "").trim() || undefined;
        add.mutate({
          firstName: v("firstName") ?? "", lastName: v("lastName"), email: v("email"), phone: v("phone"), title: v("title"), linkedinUrl: v("linkedinUrl"),
          accountId: company?.id ?? known?.id, company: company || known ? undefined : v("company"), anotherOne: anotherOne.current || undefined,
        });
        anotherOne.current = false;
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field name="firstName" label="First name" required />
        <Field name="lastName" label="Last name" />
        <Field name="email" label="Email" type="email" />
        <Field name="phone" label="Phone" type="tel" />
        <Field name="title" label="Job title" />
        <Field name="linkedinUrl" label="LinkedIn profile" placeholder="linkedin.com/in/…" />
      </div>
      {!company && (
        <div className="space-y-1">
          <Label htmlFor="company">Company</Label>
          <Input id="company" name="company" list={listId} autoComplete="off" value={at} onChange={(e) => setAt(e.target.value)} />
          <datalist id={listId}>{found.filter((c) => !c.archivedAt).map((c) => <option key={c.id} value={c.name}>{c.domain ?? ""}</option>)}</datalist>
          {at.trim().length > 1 && isFetched && q === at.trim() && !known && (
            <p className="text-xs text-muted-foreground">No company by that name yet. It will be added too.</p>
          )}
        </div>
      )}
      {here && (
        <AlreadyHere
          href={`/prospects/${here.id}`} open={`Open ${here.name}`} onOpen={onClose} busy={add.isPending}
          another={here.sure ? undefined : "It's somebody else: add them"} onAnother={() => { anotherOne.current = true; }}
        >
          <strong>{here.name}</strong> is in People already{here.sure ? ", with this address or profile" : ", at this company"}{here.archived ? " (archived)" : ""}.
        </AlreadyHere>
      )}
    </FormDialog>
  );
}
