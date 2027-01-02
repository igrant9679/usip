/**
 * Edit a deal: its name, amount, next step and owner (2027-01-01). No screen
 * could change any of them once the deal was made, and a deal is often started
 * before anybody knows what it is worth.
 */
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { Field, FormDialog, TextareaField } from "@/components/usip/Common";
import { Label } from "@/components/ui/label";
import { dealEditPatch, type DealEdited } from "@/lib/dealEdit";
import { DealProductField } from "@/components/usip/DealProduct";
import { invalidateDealReads } from "@/lib/entityCache";
import { formatAmount } from "@shared/money";

export function EditDealDialog({ deal, lines, onClose }: {
  deal: DealEdited & { id: number };
  /** How many product lines it has: with any, its amount is their sum. */
  lines: number;
  onClose: () => void;
}) {
  const utils = trpc.useUtils();
  const { data: team = [] } = trpc.team.list.useQuery();
  const save = trpc.opportunities.update.useMutation({
    onSuccess: (r) => { void invalidateDealReads(utils); toast.success(r.movedTo ? `Deal saved, and moved to ${r.movedTo}` : "Deal saved"); onClose(); },
    onError: (e) => toast.error(e.message),
  });
  // Somebody who left is offered only while the deal is still theirs.
  const owners = team.filter((m) => !m.deactivatedAt || m.userId === deal.ownerUserId);
  return (
    <FormDialog
      open onOpenChange={(o) => { if (!o) onClose(); }}
      title="Edit deal" submitLabel={save.isPending ? "Saving…" : "Save"} isPending={save.isPending}
      onSubmit={(f) => {
        const patch = dealEditPatch(f, deal);
        if (Object.keys(patch).length) save.mutate({ id: deal.id, patch }); else onClose();
      }}
    >
      <Field name="name" label="Name" required defaultValue={deal.name} />
      {lines > 0 ? (
        <p className="text-sm text-muted-foreground">
          Its amount, <span className="text-foreground">{formatAmount(Number(deal.value ?? 0))}</span>, is the sum of its {lines === 1 ? "line" : `${lines} lines`}. Change it under Related.
        </p>
      ) : (
        <Field name="value" label="Value ($)" type="money" placeholder="If known" defaultValue={Number(deal.value) > 0 ? Number(deal.value) : undefined} />
      )}
      <DealProductField suggested={deal.productId ?? null}>One with a pipeline of its own takes the deal there.</DealProductField>
      <TextareaField name="nextStep" label="Next step" rows={2} placeholder="What happens next, and when" defaultValue={deal.nextStep ?? ""} />
      {owners.length > 0 && (
        <div className="space-y-1">
          <Label htmlFor="ownerUserId">Owner</Label>
          <select id="ownerUserId" name="ownerUserId" className="w-full text-sm rounded-md border bg-background px-3 py-2 h-10" defaultValue={deal.ownerUserId ?? ""}>
            {!owners.some((m) => m.userId === deal.ownerUserId) && <option value="">Nobody</option>}
            {owners.map((m) => <option key={m.userId} value={m.userId}>{m.name ?? m.email ?? `User ${m.userId}`}{m.deactivatedAt ? " (no longer here)" : ""}</option>)}
          </select>
        </div>
      )}
    </FormDialog>
  );
}
