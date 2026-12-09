/**
 * Agreements on a company or deal (MissionForge review section 4, step 6):
 * NDAs and contracts with their dates, a signing link, and the record of who
 * signed. Mark as sent makes the link and sends nothing; the owner copies it
 * and sends it the way they choose. Reminders come to the owner in Velocity:
 * 10 days unsigned, 30 days before the end date.
 */
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ConfirmButton, Field, FormDialog, SelectField, TextareaField } from "@/components/usip/Common";
import { trpc } from "@/lib/trpc";
import { Copy, FileSignature, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

const KIND_LABEL: Record<string, string> = { nda: "NDA", msa: "Master agreement", sow: "Statement of work", contract: "Contract", other: "Other" };
const STATUS_STYLE: Record<string, string> = {
  draft: "bg-muted text-muted-foreground",
  sent: "bg-amber-500/15 text-amber-600 dark:text-amber-400",
  signed: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
  expired: "bg-red-500/15 text-red-600 dark:text-red-400",
  cancelled: "bg-muted text-muted-foreground line-through",
};
const day = (d: string | Date | null | undefined) => (d ? new Date(d).toISOString().slice(0, 10) : "");
const DAY = 86_400_000;

export function AgreementsPanel({ accountId, opportunityId }: { accountId?: number; opportunityId?: number }) {
  const utils = trpc.useUtils();
  const { data: rows = [], isLoading } = trpc.agreements.list.useQuery({ accountId, opportunityId });
  const [adding, setAdding] = useState(false);
  const [signing, setSigning] = useState<number | null>(null);
  const [signedName, setSignedName] = useState("");
  const refresh = () => utils.agreements.list.invalidate();
  const err = (e: { message: string }) => toast.error(e.message);
  const create = trpc.agreements.create.useMutation({ onSuccess: () => { toast.success("Agreement added"); setAdding(false); refresh(); }, onError: err });
  const markSent = trpc.agreements.markSent.useMutation({
    onSuccess: async (d) => { refresh(); try { await navigator.clipboard.writeText(d.signUrl); toast.success("Marked sent; signing link copied"); } catch { toast.success("Marked sent"); } },
    onError: err,
  });
  const markSigned = trpc.agreements.markSigned.useMutation({ onSuccess: () => { toast.success("Recorded as signed"); setSigning(null); setSignedName(""); refresh(); }, onError: err });
  const cancel = trpc.agreements.cancel.useMutation({ onSuccess: () => { toast.success("Cancelled; the link no longer works"); refresh(); }, onError: err });
  const remove = trpc.agreements.remove.useMutation({ onSuccess: () => { toast.success("Deleted"); refresh(); }, onError: err });
  const setEnd = trpc.agreements.update.useMutation({ onSuccess: () => { toast.success("End date saved"); refresh(); }, onError: err });

  return (
    <div className="space-y-2" data-agreements="">
      <div className="flex items-center justify-between">
        <p className="text-xs text-muted-foreground">NDAs and contracts, with a link the other side signs on.</p>
        <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setAdding(true)}><Plus className="size-3.5" /> Add</Button>
      </div>
      {isLoading ? <p className="text-xs text-muted-foreground">Loading…</p> : rows.length === 0 ? (
        <p className="text-xs text-muted-foreground">No agreements yet.</p>
      ) : (
        <ul className="divide-y rounded-md border">
          {rows.map((a) => {
            const ending = a.status === "signed" && a.endDate && new Date(a.endDate).getTime() - Date.now() < 30 * DAY;
            return (
              <li key={a.id} className="space-y-1.5 p-3 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <FileSignature className="size-3.5 text-muted-foreground" />
                  <span className="font-medium text-foreground">{a.title}</span>
                  <span className="text-muted-foreground">{KIND_LABEL[a.kind] ?? a.kind}</span>
                  <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${STATUS_STYLE[a.status] ?? ""}`}>{a.status}</span>
                  {ending && <span className="text-[11px] text-amber-600 dark:text-amber-400">ends soon</span>}
                </div>
                <p className="text-muted-foreground">
                  {[a.sentAt && `Sent ${day(a.sentAt)}`, a.signedAt && `Signed ${day(a.signedAt)}${a.signedName ? ` by ${a.signedName}` : ""}`,
                    a.startDate && `From ${day(a.startDate)}`, a.endDate && `Ends ${day(a.endDate)}`].filter(Boolean).join(" · ") || "Draft"}
                </p>
                <div className="flex flex-wrap items-center gap-1.5">
                  {a.status === "draft" && (
                    <Button size="sm" variant="outline" disabled={markSent.isPending} onClick={() => markSent.mutate({ id: a.id })}
                      title="Makes the signing link and copies it. Nothing is emailed.">Mark as sent</Button>
                  )}
                  {a.signUrl && (
                    <Button size="sm" variant="ghost" className="gap-1" onClick={() => navigator.clipboard.writeText(a.signUrl!).then(() => toast.success("Signing link copied"), () => toast.error("Couldn't copy"))}>
                      <Copy className="size-3.5" /> Copy link
                    </Button>
                  )}
                  {(a.status === "draft" || a.status === "sent") && (
                    signing === a.id ? (
                      <span className="flex items-center gap-1">
                        <Input aria-label="Who signed" value={signedName} onChange={(e) => setSignedName(e.target.value)} placeholder="Who signed" className="h-7 w-40 text-xs" maxLength={200} />
                        <Button size="sm" disabled={!signedName.trim() || markSigned.isPending} onClick={() => markSigned.mutate({ id: a.id, signedName: signedName.trim() })}>Record</Button>
                        <Button size="sm" variant="ghost" onClick={() => setSigning(null)}>Cancel</Button>
                      </span>
                    ) : <Button size="sm" variant="ghost" onClick={() => { setSigning(a.id); setSignedName(a.signerName ?? ""); }}>Signed elsewhere</Button>
                  )}
                  {(a.status === "signed" || a.status === "expired") && (
                    <label className="flex items-center gap-1 text-muted-foreground">
                      End date
                      <input type="date" aria-label={`End date of ${a.title}`} defaultValue={day(a.endDate)} className="h-7 rounded-md border bg-background px-1.5 text-xs text-foreground"
                        onBlur={(e) => { if (e.target.value !== day(a.endDate)) setEnd.mutate({ id: a.id, endDate: e.target.value || null }); }} />
                    </label>
                  )}
                  {(a.status === "draft" || a.status === "sent") && (
                    <ConfirmButton size="sm" variant="ghost" ariaLabel={`Cancel ${a.title}`} title={`Cancel "${a.title}"?`} confirmLabel="Cancel it"
                      description={a.status === "sent" ? "The signing link stops working. The record stays." : "It stays as a cancelled record; you can delete it after."}
                      onConfirm={() => cancel.mutate({ id: a.id })}>Cancel</ConfirmButton>
                  )}
                  {(a.status === "draft" || a.status === "cancelled") && (
                    <ConfirmButton size="sm" variant="ghost" ariaLabel={`Delete ${a.title}`} title={`Delete "${a.title}"?`} confirmLabel="Delete"
                      description="It is removed for good. Only drafts and cancelled agreements can be deleted." onConfirm={() => remove.mutate({ id: a.id })}>
                      <Trash2 className="size-3.5" />
                    </ConfirmButton>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <FormDialog open={adding} onOpenChange={setAdding} title="New agreement" submitLabel="Add" isPending={create.isPending}
        onSubmit={(f) => {
          const s = (k: string) => String(f.get(k) ?? "").trim();
          create.mutate({
            accountId, opportunityId, title: s("title"), kind: (s("kind") || "nda") as "nda",
            body: s("body") || null, documentUrl: s("documentUrl") || null, signerName: s("signerName") || null, signerEmail: s("signerEmail") || null,
            startDate: s("startDate") || null, endDate: s("endDate") || null,
          });
        }}>
        <Field name="title" label="Title" required placeholder="Mutual NDA" />
        <SelectField name="kind" label="Kind" defaultValue="nda" options={Object.entries(KIND_LABEL).map(([value, label]) => ({ value, label }))} />
        <TextareaField name="body" label="The text they agree to (or give a link below)" rows={6} />
        <Field name="documentUrl" label="Link to the document (optional)" placeholder="https://" />
        <Field name="signerName" label="Who signs (optional)" />
        <Field name="signerEmail" label="Their email (optional)" type="email" />
        <div className="grid grid-cols-2 gap-2">
          <Field name="startDate" label="Starts" type="date" />
          <Field name="endDate" label="Ends" type="date" />
        </div>
      </FormDialog>
    </div>
  );
}
