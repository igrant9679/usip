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
import { ConfirmButton, fmtDate } from "@/components/usip/Common";
import { AgreementForm, AgreementView, KIND_LABEL, STATUS_LABEL, agreementDay as day, copyAgreementLink } from "@/components/usip/AgreementDialogs";
import { trpc } from "@/lib/trpc";
import { urlParam, useUrlState } from "@/lib/urlState";
import { Copy, FileSignature, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

const STATUS_STYLE: Record<string, string> = {
  draft: "bg-muted text-muted-foreground",
  sent: "bg-amber-500/15 text-amber-800 dark:text-amber-400",
  signed: "bg-emerald-500/15 text-emerald-800 dark:text-emerald-400",
  expired: "bg-red-500/15 text-red-600 dark:text-red-400",
  cancelled: "bg-muted text-muted-foreground line-through",
};
const DAY = 86_400_000;
/** Today where the reader is, as a date box takes it. */
const today = () => new Date().toLocaleDateString("en-CA");

export function AgreementsPanel({ accountId, opportunityId }: { accountId?: number; opportunityId?: number }) {
  const utils = trpc.useUtils();
  const { data: rows = [], isLoading } = trpc.agreements.list.useQuery({ accountId, opportunityId });
  const [adding, setAdding] = useState(false);
  const [signing, setSigning] = useState<number | null>(null);
  const [signedName, setSignedName] = useState("");
  const [signedOn, setSignedOn] = useState("");
  // The one that is open is in the address, so a notice can open it (/agreements/:id).
  const [openId, setOpenId] = useUrlState("agreement", urlParam.id());
  const [editing, setEditing] = useState<number | null>(null);
  const draft = trpc.agreements.get.useQuery({ id: editing ?? 0 }, { enabled: editing != null });
  const refresh = () => utils.agreements.invalidate();
  const err = (e: { message: string }) => toast.error(e.message);
  const create = trpc.agreements.create.useMutation({ onSuccess: () => { toast.success("Agreement added"); setAdding(false); refresh(); }, onError: err });
  const markSent = trpc.agreements.markSent.useMutation({
    onSuccess: async (d) => { refresh(); try { await navigator.clipboard.writeText(d.signUrl); toast.success("Marked sent; signing link copied"); } catch { toast.success("Marked sent"); } },
    onError: err,
  });
  const markSigned = trpc.agreements.markSigned.useMutation({ onSuccess: () => { toast.success("Recorded as signed"); setSigning(null); setSignedName(""); refresh(); }, onError: err });
  const cancel = trpc.agreements.cancel.useMutation({ onSuccess: () => { toast.success("Cancelled; the link no longer works"); refresh(); }, onError: err });
  const remove = trpc.agreements.remove.useMutation({ onSuccess: () => { toast.success("Deleted"); refresh(); }, onError: err });
  const saveDraft = trpc.agreements.update.useMutation({ onSuccess: () => { toast.success("Draft saved"); setEditing(null); refresh(); }, onError: err });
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
                  <button type="button" className="text-left font-medium text-foreground underline-offset-2 hover:underline" onClick={() => setOpenId(a.id)}>{a.title}</button>
                  <span className="text-muted-foreground">{KIND_LABEL[a.kind] ?? a.kind}</span>
                  <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${STATUS_STYLE[a.status] ?? ""}`}>{STATUS_LABEL[a.status] ?? a.status}</span>
                  {ending && <span className="text-[11px] text-amber-700 dark:text-amber-400">ends soon</span>}
                </div>
                <p className="text-muted-foreground">
                  {[a.sentAt && `Sent ${fmtDate(a.sentAt)}`, a.signedAt && `Signed ${fmtDate(a.signedAt)}${a.signedName ? ` by ${a.signedName}` : ""}`,
                    a.startDate && `From ${fmtDate(a.startDate)}`, a.endDate && `${a.status === "expired" ? "Ended" : "Ends"} ${fmtDate(a.endDate)}`].filter(Boolean).join(" · ") || "Not sent yet"}
                </p>
                {signing === a.id ? (
                  <form className="flex flex-wrap items-center gap-1.5" data-signed-elsewhere="" onSubmit={(e) => { e.preventDefault(); markSigned.mutate({ id: a.id, signedName: signedName.trim(), signedOn: signedOn || null }); }}>
                    <Input aria-label="Who signed" value={signedName} onChange={(e) => setSignedName(e.target.value)} placeholder="Who signed" className="h-7 w-56 text-xs" maxLength={200} />
                    <label className="flex items-center gap-1 text-muted-foreground">
                      on
                      <input type="date" aria-label="The day it was signed" value={signedOn} max={today()} onChange={(e) => setSignedOn(e.target.value)} className="h-7 rounded-md border bg-background px-1.5 text-xs text-foreground" />
                    </label>
                    <Button type="submit" size="sm" disabled={!signedName.trim() || markSigned.isPending}>Record</Button>
                    <Button type="button" size="sm" variant="ghost" onClick={() => setSigning(null)}>Back</Button>
                  </form>
                ) : <div className="flex flex-wrap items-center gap-1.5">
                  <Button size="sm" variant="ghost" aria-label={`Read ${a.title}`} onClick={() => setOpenId(a.id)}>Read</Button>
                  {a.status === "draft" && <Button size="sm" variant="ghost" aria-label={`Change ${a.title}`} disabled={editing === a.id && draft.isLoading} onClick={() => setEditing(a.id)}>Change</Button>}
                  {a.status === "draft" && (
                    <Button size="sm" variant="outline" disabled={markSent.isPending} onClick={() => markSent.mutate({ id: a.id })}
                      title="Makes the signing link and copies it. Nothing is emailed.">Mark as sent</Button>
                  )}
                  {a.signUrl && (
                    <Button size="sm" variant="ghost" className="gap-1" onClick={() => copyAgreementLink(a.signUrl!, "Signing link copied")}>
                      <Copy className="size-3.5" /> Copy link
                    </Button>
                  )}
                  {(a.status === "draft" || a.status === "sent") && (
                    <Button size="sm" variant="ghost" onClick={() => { setSigning(a.id); setSignedName(a.signerName ?? ""); setSignedOn(today()); }}>Signed elsewhere</Button>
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
                </div>}
              </li>
            );
          })}
        </ul>
      )}

      <AgreementForm open={adding} onOpenChange={setAdding} isPending={create.isPending} onSave={(f) => create.mutate({ accountId, opportunityId, ...f })} />
      {editing != null && draft.data && (
        <AgreementForm key={editing} open onOpenChange={(v) => { if (!v) setEditing(null); }} values={draft.data} isPending={saveDraft.isPending} onSave={(f) => saveDraft.mutate({ id: editing, ...f })} />
      )}
      {openId != null && <AgreementView id={openId} onClose={() => setOpenId(null)} onEdit={() => { setEditing(openId); setOpenId(null); }} />}
    </div>
  );
}
