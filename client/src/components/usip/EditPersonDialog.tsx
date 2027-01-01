/**
 * A person's details, put right by hand (2027-01-01). The labels were the
 * columns' names ("linkedin Url"), Enter saved nothing, and every field was
 * sent on each save, over whatever a colleague had changed meanwhile.
 */
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { Field, FormDialog } from "@/components/usip/Common";
import { invalidateCompanyReads, invalidateDealReads, invalidateLeadReads, invalidatePeopleReads } from "@/lib/entityCache";
import { PERSON_FIELDS, personEditPatch, type PersonEdited } from "@/lib/personEdit";

export function EditPersonDialog({ person, onClose }: { person: PersonEdited & { id: number }; onClose: () => void }) {
  const utils = trpc.useUtils();
  const save = trpc.prospects.update.useMutation({
    onSuccess: (r) => {
      // Their name stands on their company's, their deals' and their lead's pages too.
      void invalidatePeopleReads(utils); void invalidateCompanyReads(utils); void invalidateDealReads(utils); void invalidateLeadReads(utils);
      // A changed address comes back unverified (R51); said where Verify is.
      toast.success("Saved", { description: r.emailUnverified ? "The new email is unverified until you verify it." : undefined });
      onClose();
    },
    onError: (e) => toast.error(e.message),
  });
  return (
    <FormDialog
      open onOpenChange={(o) => { if (!o) onClose(); }}
      title="Edit person" submitLabel={save.isPending ? "Saving…" : "Save"} isPending={save.isPending}
      onSubmit={(f) => {
        const patch = personEditPatch(f, person);
        if (Object.keys(patch).length) save.mutate({ id: person.id, ...patch }); else onClose();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        {PERSON_FIELDS.map(({ name, label, type, placeholder }) => (
          <Field key={name} name={name} label={label} type={type} placeholder={placeholder} required={name === "firstName"} defaultValue={person[name] ?? undefined} />
        ))}
      </div>
    </FormDialog>
  );
}
