/**
 * Who was introduced, checked before they join your people (2027-01-01).
 * Confirm took what was read from the email as it was, so a missing address or
 * company could not be added: the page said "Add their email first" and had no
 * place for it.
 */
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { invalidateCompanyReads, invalidatePeopleReads } from "@/lib/entityCache";
import { Field, FormDialog } from "@/components/usip/Common";
import { joinedSaid } from "@/lib/introduced";

export type IntroducedRow = {
  id: number; status: string; introducerName: string | null; introducerEmail: string | null;
  introducedName: string | null; introducedEmail: string | null; introducedTitle: string | null; introducedCompany: string | null;
};

export function ConfirmIntroduced({ row, onClose }: { row: IntroducedRow | null; onClose: () => void }) {
  const utils = trpc.useUtils();
  const confirm = trpc.introductions.confirm.useMutation({
    onSuccess: (r) => {
      void utils.introductions.list.invalidate();
      void invalidatePeopleReads(utils);
      void invalidateCompanyReads(utils);
      onClose();
      toast.success(joinedSaid(r));
    },
    onError: (e) => toast.error(e.message),
  });
  if (!row) return null;
  return (
    <FormDialog key={row.id} open onOpenChange={(o) => { if (!o) onClose(); }} title="Add them to your people" isPending={confirm.isPending}
      submitLabel={confirm.isPending ? "Saving…" : "Confirm"}
      onSubmit={(f) => {
        const typed = (k: string) => String(f.get(k) ?? "").trim();
        confirm.mutate({ id: row.id, introducedName: typed("name"), introducedEmail: typed("email"), introducedTitle: typed("title"), introducedCompany: typed("company") });
      }}>
      <p className="text-sm text-muted-foreground">
        Introduced by <span className="text-foreground">{row.introducerName || row.introducerEmail || "someone"}</span>. They join People and your contacts, at their company. Nothing is sent.
      </p>
      <Field name="name" label="Name" required defaultValue={row.introducedName ?? ""} />
      <Field name="email" label="Email" type="email" placeholder="Without one they can't be a contact" defaultValue={row.introducedEmail ?? ""} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field name="title" label="Job title" defaultValue={row.introducedTitle ?? ""} />
        <Field name="company" label="Company" defaultValue={row.introducedCompany ?? ""} />
      </div>
    </FormDialog>
  );
}
