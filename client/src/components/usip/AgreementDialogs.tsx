/**
 * An agreement opened to read (2027-01-01): what it says, who signed it and
 * when, and the link its signer has. Until now its text could be read only by
 * the person signing it. A draft opens in the same fields it was made in.
 */
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Field, FormDialog, SelectField, TextareaField, fmtDate, fmtDateTime } from "@/components/usip/Common";
import { QueryError } from "@/components/usip/Shell";
import { trpc } from "@/lib/trpc";
import { Copy, ExternalLink } from "lucide-react";
import type { ReactNode } from "react";
import { toast } from "sonner";

export const KIND_LABEL: Record<string, string> = { nda: "NDA", msa: "Master agreement", sow: "Statement of work", contract: "Contract", other: "Other" };
export const STATUS_LABEL: Record<string, string> = { draft: "Draft", sent: "Waiting for a signature", signed: "Signed", expired: "Ended", cancelled: "Cancelled" };
/** As a date box takes it. */
export const agreementDay = (d: string | Date | null | undefined) => (d ? new Date(d).toISOString().slice(0, 10) : "");

export async function copyAgreementLink(url: string, said: string): Promise<void> {
  try { await navigator.clipboard.writeText(url); toast.success(said); } catch { toast.error("Couldn't copy the link"); }
}

/** The fields of a new agreement and of a draft being changed. */
export type AgreementFields = ReturnType<typeof agreementFields>;
export function agreementFields(f: FormData) {
  const s = (k: string) => String(f.get(k) ?? "").trim();
  return {
    title: s("title"), kind: (s("kind") || "nda") as "nda",
    body: s("body") || null, documentUrl: s("documentUrl") || null, signerName: s("signerName") || null, signerEmail: s("signerEmail") || null,
    startDate: s("startDate") || null, endDate: s("endDate") || null,
  };
}

type Values = { title?: string; kind?: string; body?: string | null; documentUrl?: string | null; signerName?: string | null; signerEmail?: string | null; startDate?: string | Date | null; endDate?: string | Date | null };

export function AgreementForm({ open, onOpenChange, values, isPending, onSave }: { open: boolean; onOpenChange: (v: boolean) => void; values?: Values; isPending: boolean; onSave: (f: AgreementFields) => void }) {
  return (
    <FormDialog open={open} onOpenChange={onOpenChange} title={values ? "Change the draft" : "New agreement"} submitLabel={values ? "Save" : "Add"} isPending={isPending}
      onSubmit={(f) => onSave(agreementFields(f))}>
      <Field name="title" label="Title" required placeholder="Mutual NDA" defaultValue={values?.title} />
      <SelectField name="kind" label="Kind" defaultValue={values?.kind ?? "nda"} options={Object.entries(KIND_LABEL).map(([value, label]) => ({ value, label }))} />
      <TextareaField name="body" label="The text they agree to (or give a link below)" rows={6} defaultValue={values?.body ?? ""} />
      <Field name="documentUrl" label="Link to the document (optional)" type="url" placeholder="https://" defaultValue={values?.documentUrl ?? ""} />
      <Field name="signerName" label="Who signs (optional)" defaultValue={values?.signerName ?? ""} />
      <Field name="signerEmail" label="Their email (optional)" type="email" defaultValue={values?.signerEmail ?? ""} />
      <div className="grid grid-cols-2 gap-2">
        <Field name="startDate" label="Starts" type="date" defaultValue={agreementDay(values?.startDate)} />
        <Field name="endDate" label="Ends" type="date" defaultValue={agreementDay(values?.endDate)} />
      </div>
    </FormDialog>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return <div className="flex flex-wrap gap-x-2"><dt className="w-28 shrink-0 text-muted-foreground">{label}</dt><dd className="min-w-0 flex-1 break-words text-foreground">{children}</dd></div>;
}

export function AgreementView({ id, onClose, onEdit }: { id: number; onClose: () => void; onEdit: () => void }) {
  const q = trpc.agreements.get.useQuery({ id });
  const a = q.data;
  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="sm:max-w-2xl" data-agreement-open="">
        <DialogHeader>
          <DialogTitle>{a?.title ?? "Agreement"}</DialogTitle>
          <DialogDescription>{a ? `${KIND_LABEL[a.kind] ?? a.kind} · ${STATUS_LABEL[a.status] ?? a.status}` : "Its text and who signed it."}</DialogDescription>
        </DialogHeader>
        {q.isLoading ? <Skeleton className="h-40 w-full" /> : !a ? (
          <QueryError what="this agreement" message={q.error?.message} onRetry={() => q.refetch()} />
        ) : (
          <div className="space-y-4 text-sm">
            <dl className="space-y-1">
              {(a.signerName || a.signerEmail) && !a.signedAt && <Row label="Who signs">{[a.signerName, a.signerEmail].filter(Boolean).join(", ")}</Row>}
              {a.sentAt && <Row label="Marked sent">{fmtDateTime(a.sentAt)}</Row>}
              {a.signedAt && <Row label="Signed by">{[a.signedName, a.signedEmail].filter(Boolean).join(", ")}</Row>}
              {a.signedAt && <Row label="Signed on">{a.signedIp ? `${fmtDateTime(a.signedAt)}, from the address ${a.signedIp}` : `${fmtDate(a.signedAt)}, recorded by hand`}</Row>}
              {a.startDate && <Row label="Starts">{fmtDate(a.startDate)}</Row>}
              {a.endDate && <Row label={a.status === "expired" ? "Ended" : "Ends"}>{fmtDate(a.endDate)}</Row>}
            </dl>
            {a.documentUrl && (
              <a href={a.documentUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-primary underline">
                Read the document <ExternalLink className="size-3.5" />
              </a>
            )}
            {a.body && <div className="max-h-[50vh] overflow-y-auto whitespace-pre-wrap break-words rounded-md border bg-background p-4" tabIndex={0} role="region" aria-label="What it says">{a.body}</div>}
            {!a.body && !a.documentUrl && <p className="text-muted-foreground">It has no text and no document yet.</p>}
          </div>
        )}
        <DialogFooter>
          {a?.signUrl && <Button variant="outline" className="gap-1.5" onClick={() => copyAgreementLink(a.signUrl!, "Signing link copied")}><Copy className="size-3.5" /> Copy the signing link</Button>}
          {a?.copyUrl && <Button variant="outline" className="gap-1.5" onClick={() => copyAgreementLink(a.copyUrl!, "Link to the signed copy copied")}><Copy className="size-3.5" /> Copy the link to the signed copy</Button>}
          {a?.status === "draft" && <Button variant="outline" onClick={onEdit}>Change it</Button>}
          <Button variant="ghost" onClick={onClose}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
