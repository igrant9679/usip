/**
 * FormsV2 — the Grow → "Forms" surface (/v2/forms).
 *
 * Lead-capture forms with autonomous handling: each submission can auto-create a
 * lead, auto-route it to a rep, and auto-enroll it in a sequence (feeding the top
 * of the pipeline). Backed by the new `forms` router; the public fill page lives
 * at /f/:publicId.
 */
import { useState } from "react";
import { toast } from "sonner";
import { Shell, useAccentColor } from "@/components/usip/Shell";
import { ListPageHeader } from "@/components/usip/ListKit";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { confirmAction } from "@/components/usip/Common";
import { SubmissionExtras } from "@/components/usip/SubmissionExtras";
import { conversionRate } from "@shared/publicForm";
import { ProductField, ProductMark } from "@/components/usip/ProductSelect";
import { ProductSwitchHere } from "@/components/usip/ProductSwitch";
import { useProductView } from "@/hooks/useProductView";
import {
  Select, SelectTrigger, SelectValue, SelectContent, SelectItem,
} from "@/components/ui/select";
import {
  FileText, Plus, Copy, ExternalLink, Trash2, Inbox, Zap, Route as RouteIcon, UserPlus, Send, Pencil,
} from "lucide-react";

type Form = {
  id: number; publicId: string; title: string; description?: string | null;
  fields?: any; status: string; autoCreateLead?: boolean; autoRoute?: boolean;
  autoEnrollSequenceId?: number | null; submitCount?: number | null; viewCount?: number | null; updatedAt?: string | Date | null;
  redirectUrl?: string | null; productId?: number | null;
};

const FIELD_PALETTE = [
  { key: "firstName", label: "First name" },
  { key: "lastName", label: "Last name" },
  { key: "email", label: "Email" },
  { key: "phone", label: "Phone" },
  { key: "company", label: "Company" },
  { key: "title", label: "Job title" },
  { key: "message", label: "Message" },
];

function publicUrl(publicId: string): string {
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  return `${origin}/f/${publicId}`;
}

/**
 * An iframe that puts the form on another site (G71: there was no way to embed
 * one from the app). /f/ pages are served frameable on purpose
 * (server/_core/securityHeaders.ts EMBEDDABLE).
 */
export function formEmbedCode(publicId: string, title: string): string {
  const safeTitle = title.replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c]!);
  return `<iframe src="${publicUrl(publicId)}" title="${safeTitle}" width="100%" height="640" style="border:0" loading="lazy"></iframe>`;
}

export default function FormsV2() {
  const accent = useAccentColor();
  const utils = trpc.useUtils();
  const [createOpen, setCreateOpen] = useState(false);
  const [subsFor, setSubsFor] = useState<Form | null>(null);

  const list = trpc.forms.list.useQuery(undefined as any, { retry: false });
  const seqs = trpc.sequences.list.useQuery(undefined as any, { retry: false });

  const invalidate = () => { void utils.products.get.invalidate(); return utils.forms.list.invalidate(); };
  // One product's forms, or all (owner, 2027-01-01).
  const view = useProductView();
  const toggle = trpc.forms.toggle.useMutation({ onSuccess: invalidate, onError: (e) => toast.error(e.message) });
  const del = trpc.forms.delete.useMutation({ onSuccess: () => { invalidate(); toast.success("Form deleted"); }, onError: (e) => toast.error(e.message) });
  const create = trpc.forms.create.useMutation({
    onSuccess: () => { invalidate(); toast.success("Form created"); setCreateOpen(false); },
    onError: (e) => toast.error(e.message),
  });
  // Editing after creation (G71): forms.update existed with nothing calling it,
  // so a typo in a live form's title meant deleting it and its capture link.
  const [editing, setEditing] = useState<Form | null>(null);
  const update = trpc.forms.update.useMutation({
    onSuccess: () => { invalidate(); toast.success("Form saved"); setEditing(null); },
    onError: (e) => toast.error(e.message),
  });

  const all = (list.data as Form[]) ?? [];
  const forms = view.productId == null ? all : all.filter((f) => f.productId === view.productId);
  const sequences = ((seqs.data as any[]) ?? []).map((s) => ({ id: s.id, name: s.name ?? `Sequence ${s.id}` }));

  const copyUrl = (publicId: string) => {
    const url = publicUrl(publicId);
    if (navigator?.clipboard) navigator.clipboard.writeText(url).then(() => toast.success("Public link copied")).catch(() => toast.message(url));
    else toast.message(url);
  };
  const copyEmbed = (f: Form) => {
    const code = formEmbedCode(f.publicId, f.title);
    if (navigator?.clipboard) navigator.clipboard.writeText(code).then(() => toast.success("Embed code copied — paste it into your site's HTML")).catch(() => toast.message(code));
    else toast.message(code);
  };

  return (
    <Shell title="Forms" byProduct>
      <div data-tour-id="forms-list" className="flex flex-col h-full min-h-0">
        <ListPageHeader icon={FileText} title="Forms" accent={accent}>
          <Button size="sm" className="h-7 gap-1.5" onClick={() => setCreateOpen(true)}><Plus className="size-3.5" /> New form</Button>
        </ListPageHeader>

        <div className="flex-1 min-h-0 overflow-auto p-4 md:p-6 space-y-4">
          <ProductSwitchHere />
          <div className="rounded-lg border bg-card px-4 py-2.5 flex items-center gap-3 shadow-sm">
            <span className="shrink-0 size-8 rounded-full flex items-center justify-center" style={{ backgroundColor: "#7c3aed1f", color: "#7c3aed" }}><Zap className="size-4" /></span>
            <div className="text-xs text-muted-foreground">Submissions run autonomously: a new lead is created, <b>auto-routed</b> to a rep, and (optionally) <b>auto-enrolled</b> into a sequence — no manual triage.</div>
          </div>

          {list.isLoading ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">{Array.from({ length: 4 }).map((_, i) => <div key={i} className="h-24 rounded-xl bg-muted/50 animate-pulse" />)}</div>
          ) : list.error ? (
            <div className="rounded-xl border bg-card text-center py-12 px-4">
              <p className="text-sm text-muted-foreground">Couldn’t load forms. {list.error.message}</p>
              <Button variant="outline" size="sm" className="mt-3" onClick={() => list.refetch()}>Retry</Button>
            </div>
          ) : forms.length === 0 && all.length > 0 ? (
            <div className="rounded-xl border bg-card text-center py-12 px-4">
              <p className="text-sm text-muted-foreground">No form sells {view.name} yet.</p>
              <div className="mt-3 flex flex-wrap justify-center gap-2">
                <Button variant="outline" size="sm" onClick={() => view.set(null)}>Show every form</Button>
                <Button size="sm" className="gap-1.5" onClick={() => setCreateOpen(true)}><Plus className="size-3.5" /> New form</Button>
              </div>
            </div>
          ) : forms.length === 0 ? (
            <div className="rounded-xl border bg-card text-center py-14 px-4">
              <FileText className="size-8 mx-auto text-muted-foreground opacity-50 mb-2" />
              <div className="text-sm font-medium">No forms yet</div>
              <p className="text-xs text-muted-foreground mt-1 max-w-sm mx-auto">Create a lead-capture form, share its link or embed it, and captured leads flow straight into your autonomous pipeline.</p>
              <Button size="sm" className="mt-3 gap-1.5" onClick={() => setCreateOpen(true)}><Plus className="size-3.5" /> New form</Button>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {forms.map((f) => (
                <div key={f.id} className="rounded-xl border bg-card p-3.5 shadow-sm">
                  <div className="flex items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium truncate flex items-center gap-2">
                        {f.title}
                        <span className={cn("shrink-0 rounded px-1.5 py-0.5 text-[10px]", f.status === "active" ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300" : "bg-secondary text-muted-foreground")}>{f.status}</span>
                      </div>
                      <ProductMark id={f.productId} />
                      {/* Views, submissions and the rate between them (F47). */}
                      <div className="text-[11px] text-muted-foreground mt-0.5">
                        {f.viewCount ?? 0} views · {f.submitCount ?? 0} submissions ·{" "}
                        <span title={conversionRate(f.viewCount, f.submitCount).title}>{conversionRate(f.viewCount, f.submitCount).label} converted</span>
                      </div>
                    </div>
                    <Switch aria-label={`${f.title} active`} checked={f.status === "active"} onCheckedChange={(v) => toggle.mutate({ id: f.id, status: v ? "active" : "inactive" })} />
                  </div>
                  <div className="flex items-center gap-1.5 mt-2 text-[10px] text-muted-foreground">
                    {f.autoCreateLead && <span className="inline-flex items-center gap-0.5 rounded bg-secondary px-1.5 py-0.5"><UserPlus className="size-3" /> lead</span>}
                    {f.autoRoute && <span className="inline-flex items-center gap-0.5 rounded bg-secondary px-1.5 py-0.5"><RouteIcon className="size-3" /> routed</span>}
                    {f.autoEnrollSequenceId && <span className="inline-flex items-center gap-0.5 rounded bg-secondary px-1.5 py-0.5"><Send className="size-3" /> enrolled</span>}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 mt-2.5 pt-2.5 border-t">
                    <Button size="sm" variant="outline" className="h-7 gap-1 text-[11px]" onClick={() => copyUrl(f.publicId)}><Copy className="size-3" /> Copy link</Button>
                    <Button size="sm" variant="outline" className="h-7 gap-1 text-[11px]" onClick={() => copyEmbed(f)}><Copy className="size-3" /> Embed</Button>
                    <a href={publicUrl(f.publicId)} target="_blank" rel="noreferrer"><Button size="sm" variant="ghost" className="h-7 gap-1 text-[11px]"><ExternalLink className="size-3" /> Preview</Button></a>
                    <Button size="sm" variant="ghost" className="h-7 gap-1 text-[11px]" onClick={() => setSubsFor(f)}><Inbox className="size-3" /> Submissions</Button>
                    <Button size="sm" variant="ghost" className="h-7 gap-1 text-[11px]" onClick={() => setEditing(f)}><Pencil className="size-3" /> Edit</Button>
                    <div className="flex-1" />
                    <Button size="icon" variant="ghost" className="size-7 text-muted-foreground hover:text-rose-600 dark:hover:text-rose-400" title="Delete" onClick={() => { confirmAction({ title: `Delete "${f.title}"?`, description: "This form and its capture link will be permanently deleted. This cannot be undone.", confirmLabel: "Delete" }, () => { del.mutate({ id: f.id }); }); }}><Trash2 className="size-3.5" /></Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <CreateFormDialog key={`new-${createOpen}`} open={createOpen} onOpenChange={setCreateOpen} startOn={view.startOn} sequences={sequences} onCreate={(v) => create.mutate(v as any)} pending={create.isPending} />
      {editing && (
        <CreateFormDialog key={editing.id} open onOpenChange={(o) => { if (!o) setEditing(null); }} sequences={sequences} pending={update.isPending}
          editing={editing} onCreate={(v) => update.mutate({ id: editing.id, patch: v })} />
      )}
      <SubmissionsDialog form={subsFor} onClose={() => setSubsFor(null)} />
    </Shell>
  );
}

type FormFieldDef = { key: string; label: string; required?: boolean };

/**
 * The fields a form will save: the palette's picks in palette order, each
 * with its required flag, then any field the form already had that the palette
 * does not know (made through the API), kept as it was. Exported for the tests.
 */
export function formFieldsFrom(selected: Record<string, boolean>, required: Record<string, boolean>, existing: FormFieldDef[] = []): FormFieldDef[] {
  const picked = FIELD_PALETTE.filter((f) => selected[f.key]).map((f) => ({ key: f.key, label: f.label, required: !!required[f.key] }));
  const custom = existing.filter((f) => !FIELD_PALETTE.some((p) => p.key === f.key));
  return [...picked, ...custom];
}

/**
 * New form, or (with `editing`) an existing one (G71: a form could not be
 * changed after it was made). Editing keeps the public link: only the fields
 * below change, through forms.update.
 */
function CreateFormDialog({ open, onOpenChange, sequences, onCreate, pending, editing, startOn }: {
  open: boolean; onOpenChange: (v: boolean) => void; sequences: { id: number; name: string }[];
  onCreate: (v: any) => void; pending: boolean; editing?: Form | null;
  /** What a new one sells until somebody says otherwise: the product being looked at. */
  startOn?: number | null;
}) {
  const [productId, setProductId] = useState<number | null>(editing ? editing.productId ?? null : startOn ?? null);
  const existing: FormFieldDef[] = Array.isArray(editing?.fields) ? (editing!.fields as FormFieldDef[]) : [];
  const [title, setTitle] = useState(editing?.title ?? "");
  const [description, setDescription] = useState(editing?.description ?? "");
  const [selected, setSelected] = useState<Record<string, boolean>>(
    editing ? Object.fromEntries(existing.map((f) => [f.key, true])) : { firstName: true, lastName: true, email: true, company: true },
  );
  const [required, setRequired] = useState<Record<string, boolean>>(
    editing ? Object.fromEntries(existing.map((f) => [f.key, !!f.required])) : { email: true },
  );
  const [autoCreateLead, setAutoCreateLead] = useState(editing?.autoCreateLead ?? true);
  const [autoRoute, setAutoRoute] = useState(editing?.autoRoute ?? true);
  const [enrollSeq, setEnrollSeq] = useState<string>(editing?.autoEnrollSequenceId ? String(editing.autoEnrollSequenceId) : "none");
  const [redirectUrl, setRedirectUrl] = useState(editing?.redirectUrl ?? "");

  const submit = () => {
    if (!title.trim()) return;
    const fields = formFieldsFrom(selected, required, existing);
    if (fields.length === 0) { toast.error("Pick at least one field"); return; }
    if (editing) {
      onCreate({
        title: title.trim(), description: description.trim() || null, fields,
        autoCreateLead, autoRoute,
        autoEnrollSequenceId: enrollSeq !== "none" ? Number(enrollSeq) : null,
        productId,
        redirectUrl: redirectUrl.trim() || null,
      });
      return;
    }
    onCreate({
      title: title.trim(), description: description.trim() || undefined, fields,
      autoCreateLead, autoRoute,
      autoEnrollSequenceId: enrollSeq !== "none" ? Number(enrollSeq) : null,
      productId,
      ...(redirectUrl.trim() ? { redirectUrl: redirectUrl.trim() } : {}),
    });
    setTitle(""); setDescription(""); setSelected({ firstName: true, lastName: true, email: true, company: true }); setRequired({ email: true }); setEnrollSeq("none"); setRedirectUrl("");
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{editing ? `Edit "${editing.title}"` : "New form"}</DialogTitle>
          <DialogDescription>{editing ? "Changes apply to the live form. Its link and embed code stay the same." : "Capture leads and hand them straight to the autonomous pipeline."}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3 max-h-[60vh] overflow-auto">
          <div className="space-y-1.5">
            <Label htmlFor="f-title">Title</Label>
            <Input id="f-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Request a demo" autoFocus />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="f-desc">Description</Label>
            <Textarea id="f-desc" value={description} onChange={(e) => setDescription(e.target.value)} rows={2} placeholder="Optional intro shown above the form" />
          </div>
          <ProductField id="f-product" value={productId} onChange={setProductId} labelClassName="text-sm">With one chosen, what the AI writes to whoever fills it in is about that product, unless they are in a campaign or sequence for another.</ProductField>
          <div className="space-y-1.5">
            <Label>Fields</Label>
            <div className="flex flex-wrap gap-1.5">
              {FIELD_PALETTE.map((f) => (
                <button key={f.key} type="button" aria-pressed={!!selected[f.key]} onClick={() => setSelected((s) => ({ ...s, [f.key]: !s[f.key] }))}
                  className={cn("rounded-full border px-2.5 py-1 text-[11px] transition-colors", selected[f.key] ? "text-white border-transparent" : "hover:bg-muted")}
                  style={selected[f.key] ? { backgroundColor: "var(--primary)" } : undefined}>
                  {f.label}{required[f.key] && selected[f.key] ? " *" : ""}
                </button>
              ))}
            </div>
            {/* Which picked fields must be filled. The server enforces it (G41). */}
            <div className="flex flex-wrap gap-x-3 gap-y-1 pt-1">
              {FIELD_PALETTE.filter((f) => selected[f.key]).map((f) => (
                <label key={f.key} className="inline-flex items-center gap-1 text-[11px] text-muted-foreground cursor-pointer">
                  <input type="checkbox" checked={!!required[f.key]} onChange={(e) => setRequired((r) => ({ ...r, [f.key]: e.target.checked }))} />
                  {f.label} required
                </label>
              ))}
            </div>
            {existing.filter((f) => !FIELD_PALETTE.some((p) => p.key === f.key)).length > 0 && (
              <p className="text-[11px] text-muted-foreground">
                Also kept: {existing.filter((f) => !FIELD_PALETTE.some((p) => p.key === f.key)).map((f) => f.label || f.key).join(", ")}.
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="f-redirect">After submitting, go to (optional)</Label>
            <Input id="f-redirect" value={redirectUrl} onChange={(e) => setRedirectUrl(e.target.value)} placeholder="https://… or leave blank for a thank-you message" />
          </div>
          <div className="rounded-lg border p-2.5 space-y-2.5">
            <div className="text-[11px] font-medium text-muted-foreground uppercase tracking-wide flex items-center gap-1"><Zap className="size-3" style={{ color: "#7c3aed" }} /> Autonomous handling</div>
            <label className="flex items-center justify-between text-sm cursor-pointer"><span>Auto-create a lead</span><Switch checked={autoCreateLead} onCheckedChange={setAutoCreateLead} /></label>
            <label className="flex items-center justify-between text-sm cursor-pointer"><span>Auto-route to a rep</span><Switch checked={autoRoute} onCheckedChange={setAutoRoute} disabled={!autoCreateLead} /></label>
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm">Auto-enroll in sequence</span>
              <Select value={enrollSeq} onValueChange={setEnrollSeq} disabled={!autoCreateLead}>
                <SelectTrigger className="h-7 w-[160px] text-xs"><SelectValue placeholder="None" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">None</SelectItem>
                  {sequences.map((s) => <SelectItem key={s.id} value={String(s.id)}>{s.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={pending || !title.trim()} onClick={submit}>{editing ? (pending ? "Saving…" : "Save changes") : (pending ? "Creating…" : "Create form")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SubmissionsDialog({ form, onClose }: { form: Form | null; onClose: () => void }) {
  const subs = trpc.forms.submissions.useQuery({ formId: form?.id ?? 0 }, { enabled: !!form, retry: false });
  const rows = (subs.data as any[]) ?? [];
  return (
    <Dialog open={!!form} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="truncate leading-snug">{form?.title} — submissions</DialogTitle>
          <DialogDescription>{rows.length} total · leads auto-created &amp; routed</DialogDescription>
        </DialogHeader>
        <div className="max-h-[55vh] overflow-auto rounded-lg border">
          {subs.isLoading ? (
            <div className="p-3 space-y-2">{Array.from({ length: 4 }).map((_, i) => <div key={i} className="h-9 rounded bg-muted/50 animate-pulse" />)}</div>
          ) : rows.length === 0 ? (
            <div className="text-center py-10 text-xs text-muted-foreground">No submissions yet. Share the form link to start capturing leads.</div>
          ) : rows.map((r: any) => (
            <div key={r.id} className="flex items-start gap-3 px-3 py-2 border-b border-border/60 last:border-0">
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium truncate">{r.name || r.email || "Anonymous"}</div>
                <div className="text-[11px] text-muted-foreground truncate">{[r.email, r.company].filter(Boolean).join(" · ")}</div>
                <SubmissionExtras data={r.data} />
              </div>
              {r.leadId && <span className="shrink-0 text-[10px] rounded px-1.5 py-0.5 bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300">lead #{r.leadId}</span>}
              <div className="shrink-0 text-[10px] text-muted-foreground tabular-nums">{r.createdAt ? new Date(r.createdAt).toLocaleDateString() : ""}</div>
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
