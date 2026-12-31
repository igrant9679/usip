/**
 * The proposal library (proposals step 1, 2026-12-08): the case studies,
 * services and team bios the AI drafter draws on, and the standing
 * instructions it follows on every proposal. Modelled on MissionForge's
 * Library. The drafter picks the entries that share the most words with the
 * proposal, so tags help it choose.
 */
import { useEffect, useState } from "react";
import { useFormFrom } from "@/hooks/useFormFrom";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ConfirmButton, Field, FormDialog, Section, TextareaField } from "@/components/usip/Common";
import { PROPOSALS_STRIP } from "@/lib/pageStrips";
import { EmptyState, PageHeader, QueryError, Shell, SubNav, TableSkeleton } from "@/components/usip/Shell";
import { trpc } from "@/lib/trpc";
import { useUnsavedChangesGuard } from "@/lib/leaveGuard";
import { BookOpen, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  DEFAULT_PROPOSAL_SECTIONS, PROPOSAL_LIBRARY_KINDS, PROPOSAL_LIBRARY_LABELS,
  type ProposalLibraryKind, type ProposalSectionDef,
} from "@shared/proposalSections";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SectionPlanEditor } from "@/components/usip/SectionPlanEditor";
import { useWorkspaceRole } from "@/hooks/useWorkspaceRole";

type Entry = {
  id: number; kind: string; title: string; subtitle: string | null; body: string | null; outcome: string | null; tags: string | null;
};

/** How each kind's fields are named in its form. */
const FORM: Record<ProposalLibraryKind, { one: string; title: string; subtitle: string; body: string; outcome?: string; help: string }> = {
  case_study: {
    one: "case study", title: "Headline", subtitle: "Client", body: "The challenge and what you did", outcome: "Result (with the number, if there is one)",
    help: "Past work the drafter can cite: the client, the problem, what you did and the measurable result. It never invents one.",
  },
  winning_example: {
    one: "winning example", title: "Name", subtitle: "Client", body: "The section as it was won",
    help: "Sections of proposals you won, saved from a won proposal's Review tab. The drafter reads one as an example when it writes the same section (the section's key is its tag).",
  },
  service: {
    one: "service", title: "Service", subtitle: "Short label (optional)", body: "What it is and what the client gets",
    help: "What you sell, in the client's terms. Firm Overview and Our Approach draw on these.",
  },
  team: {
    one: "team member", title: "Name", subtitle: "Role", body: "Experience relevant to client work",
    help: "The people a proposal can name. Firm Overview draws on these.",
  },
};

function fieldsOf(f: FormData, kind: ProposalLibraryKind) {
  const s = (k: string) => String(f.get(k) ?? "").trim() || null;
  return { kind, title: String(f.get("title") ?? "").trim(), subtitle: s("subtitle"), body: s("body"), outcome: s("outcome"), tags: s("tags") };
}

const NO_TEXT = { text: "" };

export default function ProposalLibrary() {
  const utils = trpc.useUtils();
  const { data, isLoading, error, refetch } = trpc.proposalLibrary.list.useQuery();
  const [adding, setAdding] = useState<ProposalLibraryKind | null>(null);
  const [editing, setEditing] = useState<Entry | null>(null);
  const standing = useFormFrom(NO_TEXT);
  const instructions = standing.form.text;
  useEffect(() => { if (data) standing.fill({ text: data.instructions }); }, [data, standing.fill]);
  useUnsavedChangesGuard(!!data && instructions !== data.instructions);

  const done = (msg: string) => () => { utils.proposalLibrary.list.invalidate(); toast.success(msg); };
  const create = trpc.proposalLibrary.create.useMutation({ onSuccess: () => { done("Added to the library")(); setAdding(null); }, onError: (e) => toast.error(e.message) });
  const update = trpc.proposalLibrary.update.useMutation({ onSuccess: () => { done("Saved")(); setEditing(null); }, onError: (e) => toast.error(e.message) });
  const remove = trpc.proposalLibrary.remove.useMutation({ onSuccess: done("Removed from the library"), onError: (e) => toast.error(e.message) });
  const saveInstructions = trpc.proposalLibrary.setInstructions.useMutation({ onSuccess: done("Instructions saved"), onError: (e) => toast.error(e.message) });

  const entries = (data?.entries ?? []) as Entry[];
  const formKind = (adding ?? (editing?.kind as ProposalLibraryKind | undefined)) ?? "case_study";
  const form = FORM[formKind];

  return (
    <Shell title="Proposal Library">
      <PageHeader
        title="Proposal library"
        description="What the AI may use when it drafts a proposal section: your case studies, services and team, and the instructions it follows every time. Anything it needs and can't find here, it marks [CONFIRM: …] for you to fill in."
        pageKey="proposal-library"
        icon={<BookOpen className="size-5" />}
      />
      <SubNav items={PROPOSALS_STRIP} />
      <div className="p-4 md:p-5 space-y-5">
        {error ? <QueryError message={error.message} onRetry={() => refetch()} /> : (
          <>
            <Section title="Standing instructions"
              description={'Read before everything else on every proposal, e.g. "Write in British English" or "Never promise a delivery date". A proposal can add its own in its brief.'}>
              <div className="p-4">
              <Textarea
                aria-label="Standing instructions for the proposal drafter"
                value={instructions}
                onChange={(e) => standing.set("text", e.target.value)}
                rows={4}
                maxLength={4000}
                placeholder="Instructions the AI follows on every proposal"
              />
              <div className="mt-2 flex justify-end">
                <Button size="sm" disabled={saveInstructions.isPending || instructions === (data?.instructions ?? "")} onClick={() => saveInstructions.mutate({ text: instructions }, { onSuccess: () => standing.saved({ text: instructions }) })}>
                  {saveInstructions.isPending ? "Saving..." : "Save instructions"}
                </Button>
              </div>
              </div>
            </Section>

            <TemplatesSection />

            {PROPOSAL_LIBRARY_KINDS.map((kind) => {
              const rows = entries.filter((e) => e.kind === kind);
              return (
                <Section key={kind} title={`${PROPOSAL_LIBRARY_LABELS[kind]} (${rows.length})`}
                  description={FORM[kind].help}
                  right={<Button size="sm" variant="outline" onClick={() => setAdding(kind)}><Plus className="size-3.5" /> Add {FORM[kind].one}</Button>}>
                  <div className="p-4">
                  {isLoading ? <TableSkeleton rows={3} /> : rows.length === 0 ? (
                    <EmptyState icon={BookOpen} title={`No ${PROPOSAL_LIBRARY_LABELS[kind].toLowerCase()} yet`} description={`Use Add ${FORM[kind].one} above. The more here, the less the AI leaves to confirm.`} />
                  ) : (
                    <ul className="divide-y rounded-md border" data-library-kind={kind}>
                      {rows.map((e) => (
                        <li key={e.id} className="flex items-start gap-3 p-3">
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-medium text-foreground">{e.title}{e.subtitle && <span className="font-normal text-muted-foreground"> · {e.subtitle}</span>}</p>
                            {e.body && <p className="mt-0.5 text-xs text-muted-foreground line-clamp-2">{e.body}</p>}
                            {e.outcome && <p className="mt-0.5 text-xs text-foreground/80"><span className="font-medium">Result:</span> {e.outcome}</p>}
                            {e.tags && <p className="mt-1 text-[11px] text-muted-foreground">Tags: {e.tags}</p>}
                          </div>
                          <div className="flex shrink-0 items-center">
                            <Button aria-label={`Edit ${e.title}`} size="sm" variant="ghost" className="tap" onClick={() => setEditing(e)}><Pencil className="size-3.5" /></Button>
                            <ConfirmButton size="sm" variant="ghost" ariaLabel={`Remove ${e.title}`} title={`Remove "${e.title}" from the library?`}
                              description="Drafts already written keep their text. New drafts won't use it."
                              confirmLabel="Remove" onConfirm={() => remove.mutate({ id: e.id })}><Trash2 className="size-3.5" /></ConfirmButton>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                  </div>
                </Section>
              );
            })}
          </>
        )}
      </div>

      {/* One dialog for adding and editing; keyed so each opens with its own values. */}
      <FormDialog
        key={editing ? `e${editing.id}` : `a${adding ?? ""}`}
        open={!!adding || !!editing}
        onOpenChange={(v) => { if (!v) { setAdding(null); setEditing(null); } }}
        title={editing ? `Edit ${editing.title}` : `New ${form.one}`}
        submitLabel={editing ? "Save" : "Add"}
        isPending={create.isPending || update.isPending}
        onSubmit={(f) => {
          const v = fieldsOf(f, formKind);
          if (editing) update.mutate({ id: editing.id, ...v }); else create.mutate(v);
        }}
      >
        <Field name="title" label={form.title} required defaultValue={editing?.title} />
        <Field name="subtitle" label={form.subtitle} defaultValue={editing?.subtitle ?? ""} />
        <TextareaField name="body" label={form.body} rows={5} defaultValue={editing?.body ?? ""} />
        {form.outcome && <Field name="outcome" label={form.outcome} defaultValue={editing?.outcome ?? ""} />}
        <Field name="tags" label="Tags: words that say when it's relevant (industry, service, size)" defaultValue={editing?.tags ?? ""} />
      </FormDialog>
    </Shell>
  );
}

type TemplateRow = { id: number; name: string; description: string | null; sections: ProposalSectionDef[] };

/**
 * Proposal templates (proposals step 1, PR B): a named list of sections a new
 * proposal starts with, each with what the AI writes in it. A manager's to
 * edit; anyone can pick one when making a proposal.
 */
function TemplatesSection() {
  const canEdit = useWorkspaceRole().isManager;
  const utils = trpc.useUtils();
  const list = trpc.proposalLibrary.templates.useQuery();
  const [editing, setEditing] = useState<{ id?: number; name: string; description: string; sections: ProposalSectionDef[] } | null>(null);
  const save = trpc.proposalLibrary.saveTemplate.useMutation({
    onSuccess: () => { utils.proposalLibrary.templates.invalidate(); setEditing(null); toast.success("Template saved"); },
    onError: (e) => toast.error(e.message),
  });
  const remove = trpc.proposalLibrary.removeTemplate.useMutation({
    onSuccess: () => { utils.proposalLibrary.templates.invalidate(); toast.success("Template removed"); },
    onError: (e) => toast.error(e.message),
  });
  const fresh = () => ({ name: "", description: "", sections: DEFAULT_PROPOSAL_SECTIONS.map((s) => ({ ...s, uses: s.uses ? [...s.uses] : undefined })) });
  const rows = (list.data ?? []) as TemplateRow[];

  return (
    <Section title={`Templates (${rows.length})`}
      description="The sections a new proposal starts with, and what the AI writes in each. Without one, a proposal gets the standard eight."
      right={canEdit ? <Button size="sm" variant="outline" onClick={() => setEditing(fresh())}><Plus className="size-3.5" /> New template</Button> : undefined}>
      <div className="p-4">
        {list.error ? <QueryError message={list.error.message} onRetry={() => list.refetch()} /> : list.isLoading ? <TableSkeleton rows={2} /> : rows.length === 0 ? (
          <EmptyState icon={BookOpen} title="No templates yet" description="Make one for each kind of proposal you send, starting from the standard eight sections." />
        ) : (
          <ul className="divide-y rounded-md border" data-library-kind="templates">
            {rows.map((t) => (
              <li key={t.id} className="flex items-start gap-3 p-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-foreground">{t.name}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground line-clamp-2">{t.sections.map((s) => s.label).join(" · ")}</p>
                  {t.description && <p className="mt-0.5 text-xs text-muted-foreground">{t.description}</p>}
                </div>
                {canEdit && (
                  <div className="flex shrink-0 items-center">
                    <Button aria-label={`Edit ${t.name}`} size="sm" variant="ghost" className="tap"
                      onClick={() => setEditing({ id: t.id, name: t.name, description: t.description ?? "", sections: t.sections })}><Pencil className="size-3.5" /></Button>
                    <ConfirmButton size="sm" variant="ghost" ariaLabel={`Remove ${t.name}`} title={`Remove the template "${t.name}"?`}
                      description="Proposals already made from it keep their sections."
                      confirmLabel="Remove" onConfirm={() => remove.mutate({ id: t.id })}><Trash2 className="size-3.5" /></ConfirmButton>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      <Dialog open={!!editing} onOpenChange={(v) => { if (!v) setEditing(null); }}>
        <DialogContent className="sm:max-w-2xl max-h-[85dvh] overflow-y-auto">
          <DialogHeader><DialogTitle>{editing?.id ? `Edit ${editing.name || "template"}` : "New template"}</DialogTitle></DialogHeader>
          {editing && (
            <div className="space-y-3">
              <Input aria-label="Template name" placeholder="Name, e.g. Website redesign" value={editing.name} maxLength={160}
                onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
              <Input aria-label="Template description" placeholder="When to use it (optional)" value={editing.description} maxLength={2000}
                onChange={(e) => setEditing({ ...editing, description: e.target.value })} />
              <SectionPlanEditor value={editing.sections} onChange={(sections) => setEditing({ ...editing, sections })} />
            </div>
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
            <Button disabled={!editing?.name.trim() || save.isPending}
              onClick={() => editing && save.mutate({ id: editing.id, name: editing.name.trim(), description: editing.description.trim() || null, sections: editing.sections })}>
              {save.isPending ? "Saving..." : "Save template"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Section>
  );
}
