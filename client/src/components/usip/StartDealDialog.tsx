/**
 * A deal from a meeting that took place (2027-01-01). The meeting knows who it
 * was with; only a name, and an amount where one was said, are asked for.
 */
import { useLocation } from "wouter";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { invalidateCompanyReads, invalidateDealReads, invalidateMeetingReads, invalidatePeopleReads } from "@/lib/entityCache";
import { Field, FormDialog } from "@/components/usip/Common";

export type MetWith = { id: number; title: string; contactName?: string | null; company?: string | null; relatedType?: string | null };

export function StartDealDialog({ meeting, onClose }: { meeting: MetWith | null; onClose: () => void }) {
  const utils = trpc.useUtils();
  const [, setLocation] = useLocation();
  const start = trpc.meetings.startDeal.useMutation({
    onSuccess: (r) => {
      void invalidateDealReads(utils);
      void invalidateMeetingReads(utils);
      // Somebody who was only in People is now a contact, at a company.
      void invalidatePeopleReads(utils);
      void invalidateCompanyReads(utils);
      onClose();
      toast.success(r.already ? "They are on a deal already" : "Deal started", { action: { label: "Open deal", onClick: () => setLocation(`/opportunities/${r.id}`) } });
    },
    onError: (e) => toast.error(e.message),
  });
  if (!meeting) return null;
  // Somebody in People, or typed in by hand, may not be a contact yet; only the second can lack a company.
  const unlinked = !meeting.relatedType;
  const joins = unlinked || meeting.relatedType === "prospect";
  const who = [meeting.contactName, meeting.company].filter(Boolean).join(" at ");
  return (
    <FormDialog
      key={meeting.id} open onOpenChange={(o) => { if (!o) onClose(); }}
      title="Start a deal" submitLabel={start.isPending ? "Starting…" : "Start deal"} isPending={start.isPending}
      onSubmit={(f) => start.mutate({
        id: meeting.id, name: String(f.get("name") ?? "").trim(),
        company: String(f.get("company") ?? "").trim() || undefined,
        value: Number(f.get("value") ?? 0), closeDate: String(f.get("closeDate") ?? "") || undefined,
      })}
    >
      <p className="text-sm text-muted-foreground">
        {who ? <>With <span className="text-foreground">{who}</span>. </> : null}It starts in the first stage of your pipeline
        {joins ? ", and they join your contacts and companies if they aren't there yet" : ""}.
      </p>
      <Field name="name" label="Name" required defaultValue={meeting.company || meeting.contactName || meeting.title} />
      {unlinked && (
        <div className="space-y-1">
          <Field name="company" label="Company" required defaultValue={meeting.company ?? undefined} />
          <p className="text-xs text-muted-foreground">If they are a contact already, the deal is with the company on their page.</p>
        </div>
      )}
      <div className="grid grid-cols-2 gap-3">
        <Field name="value" label="Value ($)" type="money" placeholder="If known" />
        <Field name="closeDate" label="Expected close date" type="date" />
      </div>
    </FormDialog>
  );
}
