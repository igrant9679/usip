/**
 * LandingPages — Admin-only builder for publicly-hosted marketing pages
 * (/v2/landing-pages). Create a page, edit its hero/sections/lead-form, publish
 * it, and share the public /l/:slug URL. Management is Admin-only (the router
 * enforces it too); non-admins see a gate.
 */
import { accentFill } from "@/lib/accentFill";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { Shell, useAccentColor } from "@/components/usip/Shell";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { trpc } from "@/lib/trpc";
import { useUnsavedChangesGuard } from "@/lib/leaveGuard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FieldLabelContext } from "@/components/ui/field-label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { confirmAction } from "@/components/usip/Common";
import { SubmissionExtras } from "@/components/usip/SubmissionExtras";
import {
  ArrowLeft, LayoutTemplate, Plus, Trash2, Copy, ExternalLink, Check, Globe, Eye, Send, Loader2, GripVertical,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { SaveTracker, confirmLeaveWhile } from "@/lib/saveTracker";
import { isAdminRole } from "@shared/roleRank";
import { conversionRate } from "@shared/publicForm";
import { FailedLoadsBanner } from "@/components/usip/QueryState";
import { ProductField, ProductMark } from "@/components/usip/ProductSelect";
import { ProductSwitchHere } from "@/components/usip/ProductSwitch";
import { useProductView } from "@/hooks/useProductView";

const ALL_FIELDS = [
  { key: "name", label: "Full name" },
  { key: "email", label: "Work email" },
  { key: "company", label: "Company" },
  { key: "phone", label: "Phone" },
  { key: "message", label: "Message" },
];

type Section = { heading: string; body: string };
type FormField = { key: string; label: string; required?: boolean };

export default function LandingPages() {
  const accent = useAccentColor();
  const { current } = useWorkspace();
  const isAdmin = isAdminRole(current?.role);

  const utils = trpc.useUtils();
  // One product's pages, or all (owner, 2027-01-01).
  const view = useProductView();
  const list = trpc.landingPages.list.useQuery(undefined as any, { retry: false, enabled: isAdmin });
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const detail = trpc.landingPages.get.useQuery({ id: selectedId! }, { enabled: isAdmin && !!selectedId, retry: false });
  const seqQ = trpc.sequences.list.useQuery(undefined as any, { enabled: isAdmin, retry: false });
  const sequences = ((seqQ.data as any[]) ?? []).filter((s) => s.status !== "archived");
  const subsQ = trpc.landingPages.submissions.useQuery({ id: selectedId! }, { enabled: isAdmin && !!selectedId, retry: false });
  const submissions = (subsQ.data as any[]) ?? [];

  const create = trpc.landingPages.create.useMutation({
    onSuccess: (r: any) => { utils.landingPages.list.invalidate(); setSelectedId(r.id); toast.success("Landing page created"); },
    onError: (e: any) => toast.error(e?.message ?? "Failed"),
  });
  const update = trpc.landingPages.update.useMutation({
    onSuccess: () => { utils.landingPages.list.invalidate(); utils.landingPages.get.invalidate(); utils.products.get.invalidate(); toast.success("Saved"); },
    onError: (e: any) => toast.error(e?.message ?? "Save failed"),
  });
  const setStatus = trpc.landingPages.setStatus.useMutation({
    onSuccess: () => { utils.landingPages.list.invalidate(); utils.landingPages.get.invalidate(); },
    onError: (e: any) => toast.error(e?.message ?? "Failed"),
  });
  const remove = trpc.landingPages.remove.useMutation({
    onSuccess: () => { utils.landingPages.list.invalidate(); tracker.reset(); setDirty(false); setSelectedId(null); toast.success("Deleted"); },
    onError: (e: any) => toast.error(e?.message ?? "Failed"),
  });

  // ── Editor local state ──
  const [form, setForm] = useState<any>(null);
  const [copied, setCopied] = useState(false);
  // Unsaved edits are counted (G60): a save clears only what it sent, a refetch
  // of the open page never replaces them, and leaving asks first.
  const tracker = useRef(new SaveTracker()).current;
  const [dirty, setDirty] = useState(false);
  useUnsavedChangesGuard(dirty);
  const formId = useRef<number | null>(null);
  useEffect(() => {
    const d = detail.data;
    if (!d) return;
    if (formId.current === d.id && tracker.dirty) return;
    formId.current = d.id;
    tracker.reset();
    setDirty(false);
    setForm({ ...d, sections: d.sections ?? [], formFields: d.formFields ?? [] });
  }, [detail.data, tracker]);
  useEffect(() => {
    const onBeforeUnload = confirmLeaveWhile(() => tracker.dirty);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [tracker]);
  /** Run `go` now, or after the admin agrees to drop this page's unsaved edits. */
  const leaveEditor = (go: () => void) => {
    if (!tracker.dirty) { go(); return; }
    confirmAction(
      { title: "Discard unsaved changes?", description: "Your edits to this page have not been saved.", confirmLabel: "Discard changes" },
      () => { tracker.reset(); setDirty(false); go(); },
    );
  };

  const all = (list.data as any[]) ?? [];
  const pages = view.productId == null ? all : all.filter((p) => p.productId === view.productId);
  /**
   * Submissions are only stored from migration 0145 onward, so a page whose
   * counter runs ahead of its stored rows captured those before the table
   * existed. Say so — an empty list otherwise reads as "nothing ever happened",
   * which is the same false reassurance the missing row caused in the first
   * place.
   */
  const olderThanStorage = !subsQ.isLoading && (form?.submitCount ?? 0) > submissions.length;
  const publicUrl = form?.slug ? `${window.location.origin}/l/${form.slug}` : "";
  const patch = (k: string, v: any) => {
    tracker.edit();
    setDirty(true);
    setForm((f: any) => ({ ...f, [k]: v }));
  };

  /** Save the form as it is now. Resolves false when the save failed (already toasted). */
  const save = async (): Promise<boolean> => {
    if (!form) return false;
    const upTo = tracker.begin();
    try {
      await update.mutateAsync({
        id: form.id,
        name: form.name, headline: form.headline, subheadline: form.subheadline,
        heroImageUrl: form.heroImageUrl, themeColor: form.themeColor,
        sections: (form.sections as Section[]).filter((s) => s.heading || s.body),
        seoDescription: form.seoDescription, formHeading: form.formHeading,
        ctaButtonLabel: form.ctaButtonLabel, formFields: form.formFields,
        autoCreateLead: form.autoCreateLead, autoRoute: form.autoRoute,
        autoEnrollSequenceId: form.autoEnrollSequenceId ?? null,
        productId: form.productId ?? null,
        redirectUrl: form.redirectUrl, showBookingCta: form.showBookingCta,
      } as any);
    } catch {
      return false;
    }
    tracker.saved(upTo);
    setDirty(tracker.dirty);
    return true;
  };

  /** Publish what is on screen: unsaved edits are saved first (G60: Publish put the stored version live). */
  const publish = async () => {
    if (tracker.dirty && !(await save())) return;
    setStatus.mutate({ id: form.id, status: "published" });
  };

  const toggleField = (key: string, label: string) => {
    const cur: FormField[] = form.formFields ?? [];
    const has = cur.some((f) => f.key === key);
    patch("formFields", has ? cur.filter((f) => f.key !== key) : [...cur, { key, label, required: key === "email" }]);
  };

  if (!isAdmin) {
    return (
      <Shell title="Landing Pages">
        <div className="h-full flex items-center justify-center p-6 text-center">
          <div>
            <Globe className="size-8 mx-auto text-muted-foreground opacity-50 mb-3" />
            <div className="text-sm font-semibold">Admins only</div>
            <p className="text-sm text-muted-foreground mt-1">Landing page creation is restricted to workspace admins.</p>
          </div>
        </div>
      </Shell>
    );
  }

  return (
    <Shell title="Landing Pages" byProduct>
      {/* A failed load says so instead of showing an empty page (audit X1.6). */}
      <div className="px-4 md:px-6 pt-2 empty:hidden"><FailedLoadsBanner /></div>
      <div data-tour-id="landing-pages-list" className="flex h-full min-h-0">
        {/* List */}
        {/* A phone shows the list or the open one, not both side by side (X5.5). */}
        <aside className={cn("w-full md:w-72 shrink-0 border-r border-border flex-col bg-card/40", selectedId ? "hidden md:flex" : "flex")}>
          <div className="h-11 shrink-0 flex items-center gap-2 px-3 border-b border-border">
            <LayoutTemplate className="size-4" style={{ color: accent }} />
            <span className="text-sm font-semibold">Landing Pages</span>
            <div className="flex-1" />
            <Button size="sm" className="h-7 gap-1" style={accentFill(accent)}
              disabled={create.isPending} onClick={() => leaveEditor(() => create.mutate({ name: "Untitled landing page", headline: "Your headline here", productId: view.startOn } as any))}>
              <Plus className="size-3.5" /> New
            </Button>
          </div>
          <div className="flex-1 overflow-auto p-2 space-y-1">
            <ProductSwitchHere />
            {pages.length === 0 && all.length > 0 ? (
              <p className="text-xs text-muted-foreground p-3">No page sells {view.name} yet. <button type="button" className="underline" onClick={() => view.set(null)}>Show every page</button></p>
            ) : pages.length === 0 ? (
              <p className="text-xs text-muted-foreground p-3">No landing pages yet. Click <b>New</b> to create one.</p>
            ) : pages.map((p) => (
              <button key={p.id} onClick={() => p.id !== selectedId && leaveEditor(() => setSelectedId(p.id))}
                className={`w-full text-left rounded-lg px-3 py-2 border transition-colors ${selectedId === p.id ? "border-primary bg-primary/5" : "border-transparent hover:bg-muted"}`}>
                <div className="flex items-center gap-2">
                  <span className="text-[13px] font-medium truncate flex-1">{p.name}</span>
                  <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-medium ${p.status === "published" ? "bg-emerald-100 text-emerald-700" : "bg-muted text-muted-foreground"}`}>{p.status}</span>
                </div>
                <ProductMark id={p.productId} />
                <div className="text-[11px] text-muted-foreground mt-0.5 flex items-center gap-2">
                  <span className="inline-flex items-center gap-0.5"><Eye className="size-3" /> {p.viewCount}</span>
                  <span className="inline-flex items-center gap-0.5"><Send className="size-3" /> {p.submitCount}</span>
                  {/* Per-page conversion (F47), with the counts behind it on hover. */}
                  <span className="inline-flex items-center gap-0.5" title={conversionRate(p.viewCount, p.submitCount).title}>
                    {conversionRate(p.viewCount, p.submitCount).label} converted
                  </span>
                </div>
              </button>
            ))}
          </div>
        </aside>

        {/* Editor */}
        <div className={cn("flex-1 min-w-0 overflow-auto", !selectedId && "hidden md:block")}>
          {!form ? (
            <div className="h-full flex items-center justify-center text-sm text-muted-foreground">
              {selectedId ? <Loader2 className="size-5 animate-spin" /> : "Select a page, or create a new one."}
            </div>
          ) : (
            <div className="max-w-2xl mx-auto p-4 sm:p-6 space-y-6">
              <Button variant="ghost" size="sm" className="md:hidden -ml-2 h-7 gap-1" onClick={() => leaveEditor(() => setSelectedId(null))}>
                <ArrowLeft className="size-3.5" /> All pages
              </Button>
              {/* Header actions */}
              <div className="flex flex-wrap items-center gap-2">
                <Input aria-label="Page name" value={form.name} onChange={(e) => patch("name", e.target.value)} className="h-9 text-base font-semibold flex-1 min-w-[12rem]" />
                {form.status === "published" ? (
                  <Button variant="outline" size="sm" className="h-8" onClick={() => setStatus.mutate({ id: form.id, status: "draft" })}>Unpublish</Button>
                ) : (
                  <Button size="sm" className="h-8 gap-1" style={accentFill(accent)} disabled={update.isPending || setStatus.isPending} onClick={() => void publish()}><Globe className="size-3.5" /> {dirty ? "Save & publish" : "Publish"}</Button>
                )}
                <Button size="sm" className="h-8" disabled={update.isPending} onClick={() => void save()}>{dirty ? "Save" : "Saved"}</Button>
              </div>

              {/* Public URL */}
              <div className="rounded-xl border bg-card p-3 flex items-center gap-2">
                <Globe className="size-4 shrink-0" style={{ color: accent }} />
                <code className="text-xs truncate flex-1">{publicUrl}</code>
                <Button variant="outline" size="sm" className="h-7 gap-1 shrink-0" onClick={() => { navigator.clipboard?.writeText(publicUrl); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>
                  {copied ? <><Check className="size-3.5" /> Copied</> : <><Copy className="size-3.5" /> Copy</>}
                </Button>
                <Button variant="ghost" size="sm" className="h-7 gap-1 shrink-0" disabled={form.status !== "published"} onClick={() => window.open(publicUrl, "_blank")}><ExternalLink className="size-3.5" /> View</Button>
              </div>

              <ProductField id="page-product" value={form.productId ?? null} onChange={(v) => patch("productId", v)}>With one chosen, what the AI writes to whoever fills in this page is about that product, unless they are in a campaign or sequence for another.</ProductField>

              {/* Hero */}
              <Section title="Hero">
                <Field label="Headline"><Input value={form.headline ?? ""} onChange={(e) => patch("headline", e.target.value)} /></Field>
                <Field label="Subheadline"><Textarea rows={2} value={form.subheadline ?? ""} onChange={(e) => patch("subheadline", e.target.value)} /></Field>
                <Field label="Hero image URL"><Input value={form.heroImageUrl ?? ""} onChange={(e) => patch("heroImageUrl", e.target.value)} placeholder="https://…" /></Field>
                <Field label="Theme color">
                  <div className="flex items-center gap-2">
                    <input aria-label="Accent color" type="color" value={form.themeColor ?? "#14B89A"} onChange={(e) => patch("themeColor", e.target.value)} className="h-9 w-14 rounded border" />
                    <Input value={form.themeColor ?? ""} onChange={(e) => patch("themeColor", e.target.value)} className="w-32" />
                  </div>
                </Field>
              </Section>

              {/* Content sections */}
              <Section title="Content sections">
                {(form.sections as Section[]).map((s, i) => (
                  <div key={i} className="rounded-lg border p-3 space-y-2 relative">
                    <div className="flex items-center gap-2">
                      <GripVertical className="size-4 text-muted-foreground" />
                      <Input aria-label={`Section ${i + 1} heading`} placeholder="Section heading" value={s.heading} onChange={(e) => { const n = [...form.sections]; n[i] = { ...s, heading: e.target.value }; patch("sections", n); }} className="flex-1" />
                      <Button aria-label="Remove section" variant="ghost" size="icon" className="size-8 text-muted-foreground" onClick={() => patch("sections", form.sections.filter((_: any, j: number) => j !== i))}><Trash2 className="size-4" /></Button>
                    </div>
                    <Textarea aria-label={`Section ${i + 1} body`} rows={3} placeholder="Section body" value={s.body} onChange={(e) => { const n = [...form.sections]; n[i] = { ...s, body: e.target.value }; patch("sections", n); }} />
                  </div>
                ))}
                <Button variant="outline" size="sm" className="gap-1" onClick={() => patch("sections", [...form.sections, { heading: "", body: "" }])}><Plus className="size-3.5" /> Add section</Button>
              </Section>

              {/* Lead form */}
              <Section title="Lead-capture form">
                <Field label="Form heading"><Input value={form.formHeading ?? ""} onChange={(e) => patch("formHeading", e.target.value)} /></Field>
                <Field label="Submit button label"><Input value={form.ctaButtonLabel ?? ""} onChange={(e) => patch("ctaButtonLabel", e.target.value)} /></Field>
                <Field label="Fields to collect">
                  <div className="flex flex-wrap gap-2">
                    {ALL_FIELDS.map((f) => {
                      const on = (form.formFields ?? []).some((x: FormField) => x.key === f.key);
                      return (
                        <button key={f.key} type="button" onClick={() => toggleField(f.key, f.label)}
                          className={`text-xs px-2.5 py-1 rounded-full border transition-colors ${on ? "border-transparent" : "text-muted-foreground hover:bg-muted"}`}
                          style={on ? accentFill(accent) : undefined}>{f.label}</button>
                      );
                    })}
                  </div>
                </Field>
                <div className="flex items-center justify-between">
                  <Label className="text-sm">Auto-create lead on submit</Label>
                  <Switch aria-label="Auto-create lead on submit" checked={!!form.autoCreateLead} onCheckedChange={(v) => patch("autoCreateLead", v)} />
                </div>
                <div className="flex items-center justify-between">
                  <Label className="text-sm">Auto-route to an owner</Label>
                  <Switch aria-label="Auto-route to an owner" checked={!!form.autoRoute} onCheckedChange={(v) => patch("autoRoute", v)} />
                </div>
                <Field label="Auto-enroll new leads into a sequence">
                  <select aria-label="Auto-enroll new leads"
                    className="h-9 w-full rounded-md border bg-background px-2 text-sm"
                    value={form.autoEnrollSequenceId ?? ""}
                    onChange={(e) => patch("autoEnrollSequenceId", e.target.value ? Number(e.target.value) : null)}
                  >
                    <option value="">None — capture only</option>
                    {sequences.map((s) => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                  </select>
                  <p className="text-[11px] text-muted-foreground">Captured leads are enrolled automatically → autonomous outreach → booked meeting.</p>
                </Field>
                <div className="flex items-center justify-between">
                  <div>
                    <Label className="text-sm">Show "Book a meeting" button</Label>
                    <p className="text-[11px] text-muted-foreground">Adds a CTA linking to your self-serve booking page.</p>
                  </div>
                  <Switch aria-label={`Show "Book a meeting" button`} checked={!!form.showBookingCta} onCheckedChange={(v) => patch("showBookingCta", v)} />
                </div>
                <Field label="Redirect URL after submit (optional)"><Input value={form.redirectUrl ?? ""} onChange={(e) => patch("redirectUrl", e.target.value)} placeholder="https://… (leave blank for a thank-you message)" /></Field>
              </Section>

              {/* SEO + danger */}
              <Section title="SEO & metadata">
                <Field label="Meta description"><Textarea rows={2} value={form.seoDescription ?? ""} onChange={(e) => patch("seoDescription", e.target.value)} /></Field>
              </Section>

              {/*
                Captured submissions.

                These were LEADS until migration 0145 — the list was derived
                from `leads.source = "landing:<slug>"`, so it could only show
                submissions that became leads and was blind to the ones that
                did not. Rows now come from `landing_page_submissions`, which
                is why the fields are `name`/`email` rather than
                `firstName`/`lastName`, and why a "no lead" badge exists at all.
              */}
              <Section title={`Submissions${submissions.length ? ` (${submissions.length})` : ""}`}>
                {olderThanStorage && (
                  <p className="text-[11px] text-muted-foreground rounded-md border bg-muted/40 px-2.5 py-2">
                    This page counted <b>{form.submitCount}</b> submissions but {submissions.length === 0 ? "none are" : `only ${submissions.length} are`} stored
                    here. Anything captured before submission storage shipped was kept only as a lead — find those on <b>Leads</b>, by source.
                  </p>
                )}
                {subsQ.isLoading ? (
                  <p className="text-xs text-muted-foreground">Loading…</p>
                ) : submissions.length === 0 ? (
                  <p className="text-xs text-muted-foreground">No submissions stored yet. Share the public URL to start capturing leads.</p>
                ) : (
                  <div className="rounded-lg border divide-y divide-border/60 max-h-64 overflow-auto">
                    {submissions.map((s) => (
                      <div key={s.id} className="px-3 py-2 text-[13px]">
                        <div className="flex items-center gap-2">
                          <span className="font-medium truncate">{s.name || s.email || "Anonymous"}</span>
                          {s.email && s.name && <span className="text-muted-foreground truncate">· {s.email}</span>}
                          {s.company && <span className="text-muted-foreground truncate hidden sm:inline">· {s.company}</span>}
                          <span className="flex-1" />
                          {/* The whole point of the row: a capture with no lead is now visible. */}
                          {s.leadId ? (
                            <span className="shrink-0 text-[10px] rounded px-1.5 py-0.5 bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300">lead #{s.leadId}</span>
                          ) : (
                            <span className="shrink-0 text-[10px] rounded px-1.5 py-0.5 bg-muted text-muted-foreground">no lead</span>
                          )}
                          <span className="text-[11px] text-muted-foreground shrink-0">{s.createdAt ? new Date(s.createdAt).toLocaleDateString() : ""}</span>
                        </div>
                        <SubmissionExtras data={s.data} />
                      </div>
                    ))}
                  </div>
                )}
              </Section>

              <div className="flex items-center justify-between pt-2 border-t">
                <Button variant="ghost" size="sm" className="text-rose-600 dark:text-rose-400 gap-1" onClick={() => { confirmAction({ title: "Delete this landing page?", description: "The page and its captured-lead link will be permanently deleted. This cannot be undone.", confirmLabel: "Delete" }, () => { remove.mutate({ id: form.id }); }); }}><Trash2 className="size-4" /> Delete page</Button>
                <Button size="sm" disabled={update.isPending} onClick={save} style={accentFill(accent)}>Save changes</Button>
              </div>
            </div>
          )}
        </div>
      </div>
    </Shell>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-3">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>
      {children}
    </div>
  );
}
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <Label id={id} className="text-[13px]">{label}</Label>
      <FieldLabelContext.Provider value={id}>{children}</FieldLabelContext.Provider>
    </div>
  );
}
