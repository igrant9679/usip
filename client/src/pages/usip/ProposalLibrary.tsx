/**
 * The proposal library (proposals step 1, 2026-12-08): the case studies,
 * services and team bios the AI drafter draws on, and the standing
 * instructions it follows on every proposal. Modelled on MissionForge's
 * Library. The drafter picks the entries that share the most words with the
 * proposal, so tags help it choose.
 */
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ConfirmButton, Field, FormDialog, Section, TextareaField } from "@/components/usip/Common";
import { PROPOSALS_STRIP } from "@/lib/pageStrips";
import { EmptyState, PageHeader, QueryError, Shell, SubNav, TableSkeleton } from "@/components/usip/Shell";
import { trpc } from "@/lib/trpc";
import { BookOpen, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { PROPOSAL_LIBRARY_KINDS, PROPOSAL_LIBRARY_LABELS, type ProposalLibraryKind } from "@shared/proposalSections";

type Entry = {
  id: number; kind: string; title: string; subtitle: string | null; body: string | null; outcome: string | null; tags: string | null;
};

/** How each kind's fields are named in its form. */
const FORM: Record<ProposalLibraryKind, { one: string; title: string; subtitle: string; body: string; outcome?: string; help: string }> = {
  case_study: {
    one: "case study", title: "Headline", subtitle: "Client", body: "The challenge and what you did", outcome: "Result (with the number, if there is one)",
    help: "Past work the drafter can cite: the client, the problem, what you did and the measurable result. It never invents one.",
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

export default function ProposalLibrary() {
  const utils = trpc.useUtils();
  const { data, isLoading, error, refetch } = trpc.proposalLibrary.list.useQuery();
  const [adding, setAdding] = useState<ProposalLibraryKind | null>(null);
  const [editing, setEditing] = useState<Entry | null>(null);
  const [instructions, setInstructions] = useState("");
  useEffect(() => { if (data) setInstructions(data.instructions); }, [data?.instructions]);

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
                onChange={(e) => setInstructions(e.target.value)}
                rows={4}
                maxLength={4000}
                placeholder="Instructions the AI follows on every proposal"
              />
              <div className="mt-2 flex justify-end">
                <Button size="sm" disabled={saveInstructions.isPending || instructions === (data?.instructions ?? "")} onClick={() => saveInstructions.mutate({ text: instructions })}>
                  {saveInstructions.isPending ? "Saving..." : "Save instructions"}
                </Button>
              </div>
              </div>
            </Section>

            {PROPOSAL_LIBRARY_KINDS.map((kind) => {
              const rows = entries.filter((e) => e.kind === kind);
              return (
                <Section key={kind} title={`${PROPOSAL_LIBRARY_LABELS[kind]} (${rows.length})`}
                  description={FORM[kind].help}
                  right={<Button size="sm" variant="outline" onClick={() => setAdding(kind)}><Plus className="size-3.5" /> Add {FORM[kind].one}</Button>}>
                  <div className="p-4">
                  {isLoading ? <TableSkeleton rows={3} /> : rows.length === 0 ? (
                    <EmptyState icon={BookOpen} title={`No ${PROPOSAL_LIBRARY_LABELS[kind].toLowerCase()} yet`} description={FORM[kind].help} />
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
