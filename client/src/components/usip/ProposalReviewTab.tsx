/**
 * A proposal's Review tab (MissionForge review P5 and P6, step 6):
 *  - Ready to send? what must be true before it goes to the client;
 *  - Reviewers: the AI reads the draft as the economic buyer, the technical
 *    evaluator or procurement, and ties each finding to a section;
 *  - Won or lost: why, and for a win, its sections kept as winning examples
 *    and a case study drafted for the library.
 * Review and Draft a case study spend AI, on a click only. Nothing here
 * changes a section or sends anything.
 */
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { trpc } from "@/lib/trpc";
import { invalidateProposalReads } from "@/lib/entityCache";
import { proposalSectionLabel, sectionPlanOf } from "@shared/proposalSections";
import { OUTCOME_REASON_LABELS, outcomeReasonsFor } from "@shared/proposalOutcome";
import { CheckCircle2, AlertTriangle, Ban, Sparkles, Trophy, BookOpen } from "lucide-react";
import { toast } from "sonner";

type Lens = "economic" | "technical" | "procurement";
const LENSES: Array<{ key: Lens; label: string; asks: string }> = [
  { key: "economic", label: "Economic buyer", asks: "Is the value worth the price, and why you?" },
  { key: "technical", label: "Technical evaluator", asks: "Is the approach sound, and is every requirement met?" },
  { key: "procurement", label: "Procurement", asks: "Are price, scope and terms clear and complete?" },
];
type Finding = { sectionKey: string | null; kind: "strength" | "weakness" | "fix"; text: string };
type Review = { lens: Lens; reviewedAt: string; verdict: string; findings: Finding[] };

/** The readiness list, also shown in the Send dialog. */
export function ReadinessList({ proposalId, compact }: { proposalId: number; compact?: boolean }) {
  const { data, isLoading } = trpc.proposalReview.readiness.useQuery({ proposalId });
  if (isLoading || !data) return <p className="text-xs text-muted-foreground">Checking…</p>;
  const shown = compact ? data.checks.filter((c) => !c.ok) : data.checks;
  if (compact && !shown.length) return null;
  return (
    <ul className="space-y-1.5" data-readiness={data.blocked ? "blocked" : data.ready ? "ready" : "warnings"}>
      {shown.map((c) => (
        <li key={c.key} className="flex items-start gap-2 text-xs">
          {c.ok ? <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-emerald-500" />
            : c.blocks ? <Ban className="mt-0.5 size-3.5 shrink-0 text-destructive" />
            : <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-500" />}
          <span><span className="font-medium text-foreground">{c.label}</span> <span className="text-muted-foreground">· {c.detail}</span>
            {!c.ok && c.blocks && <span className="text-destructive"> (blocks sending)</span>}</span>
        </li>
      ))}
    </ul>
  );
}

export function ProposalReviewTab({ proposal, onRefetch }: { proposal: any; onRefetch: () => void }) {
  const plan = sectionPlanOf(proposal.sectionPlan);
  const reviews = (proposal.reviews ?? {}) as Partial<Record<Lens, Review>>;
  const [lens, setLens] = useState<Lens>((Object.keys(reviews)[0] as Lens) ?? "economic");
  const utils = trpc.useUtils();
  const review = trpc.proposalReview.review.useMutation({
    onSuccess: () => { toast.success("Review ready"); onRefetch(); },
    onError: (e) => toast.error(e.message),
  });
  const current = reviews[lens];
  const reasons = outcomeReasonsFor(proposal.status);

  return (
    <div className="max-w-3xl space-y-6">
      <section className="rounded-xl border bg-card p-4">
        <h3 className="text-sm font-semibold text-foreground">Ready to send?</h3>
        <p className="mb-3 text-xs text-muted-foreground">An unanswered [CONFIRM] stops the send; the rest are for you to weigh.</p>
        <ReadinessList proposalId={proposal.id} />
      </section>

      <section className="rounded-xl border bg-card p-4" data-proposal-reviewers="">
        <h3 className="text-sm font-semibold text-foreground">Read it as the client would</h3>
        <p className="mb-3 text-xs text-muted-foreground">The AI reads the draft as one of the client's buyers and ties each point to a section. It changes nothing.</p>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Reviewer">
          {LENSES.map((l) => (
            <button key={l.key} type="button" role="radio" aria-checked={lens === l.key} onClick={() => setLens(l.key)}
              className={`rounded-md border px-3 py-1.5 text-left text-xs ${lens === l.key ? "border-primary bg-primary/10 text-foreground" : "text-muted-foreground hover:bg-muted"}`}>
              <span className="block font-medium">{l.label}{reviews[l.key] ? " ✓" : ""}</span>
              <span className="block text-[11px]">{l.asks}</span>
            </button>
          ))}
        </div>
        <div className="mt-3 flex items-center gap-2">
          <Button size="sm" variant="outline" className="gap-1.5" disabled={review.isPending}
            onClick={() => review.mutate({ proposalId: proposal.id, lens })}>
            <Sparkles className="size-3.5" />
            {review.isPending ? "Reading…" : current ? "Review again" : `Review as ${LENSES.find((l) => l.key === lens)!.label.toLowerCase()}`}
          </Button>
          {current && <span className="text-[11px] text-muted-foreground">Last read {new Date(current.reviewedAt).toLocaleString()}</span>}
        </div>
        {current && (
          <div className="mt-3 space-y-3">
            {current.verdict && <p className="rounded-md bg-muted/50 px-3 py-2 text-sm text-foreground">{current.verdict}</p>}
            {(["fix", "weakness", "strength"] as const).map((kind) => {
              const rows = current.findings.filter((f) => f.kind === kind);
              if (!rows.length) return null;
              return (
                <div key={kind}>
                  <p className="text-xs font-semibold text-foreground">{kind === "fix" ? "Fixes to make" : kind === "weakness" ? "Weak spots" : "Keep"}</p>
                  <ul className="mt-1 space-y-1">
                    {rows.map((f, i) => (
                      <li key={i} className="text-xs text-foreground/90">
                        <span className="text-muted-foreground">{f.sectionKey ? proposalSectionLabel(f.sectionKey, plan) : "Whole proposal"}:</span> {f.text}
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {reasons.length > 0 && <OutcomeSection proposal={proposal} reasons={reasons} onRefetch={onRefetch} />}
      {proposal.status === "accepted" && <WinSection proposal={proposal} plan={plan} onSaved={() => { utils.proposalLibrary.list.invalidate(); }} />}
    </div>
  );
}

function OutcomeSection({ proposal, reasons, onRefetch }: { proposal: any; reasons: readonly string[]; onRefetch: () => void }) {
  const utils = trpc.useUtils();
  const [reason, setReason] = useState<string>(reasons.includes(proposal.outcomeReason) ? proposal.outcomeReason : "");
  const [note, setNote] = useState<string>(proposal.outcomeNote ?? "");
  const save = trpc.proposalReview.recordOutcome.useMutation({
    onSuccess: () => { toast.success("Saved"); invalidateProposalReads(utils); utils.proposalReview.winLoss.invalidate(); onRefetch(); },
    onError: (e) => toast.error(e.message),
  });
  const won = proposal.status === "accepted";
  return (
    <section className="rounded-xl border bg-card p-4" data-proposal-outcome="">
      <h3 className="text-sm font-semibold text-foreground">{won ? "Why we won" : "Why we lost"}</h3>
      <p className="mb-3 text-xs text-muted-foreground">It adds up on the Proposals page, so you can see what wins and what loses.</p>
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label={won ? "Why it was won" : "Why it was lost"} value={reason} onChange={(e) => setReason(e.target.value)}
          className="h-8 rounded-md border bg-background px-2 text-xs text-foreground">
          <option value="">Pick a reason</option>
          {reasons.map((r) => <option key={r} value={r}>{OUTCOME_REASON_LABELS[r] ?? r}</option>)}
        </select>
      </div>
      <Textarea aria-label="Note" value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={2000} className="mt-2 text-xs"
        placeholder={won ? "What tipped it (optional)" : "What they said (optional)"} />
      <div className="mt-2 flex justify-end">
        <Button size="sm" disabled={!reason || save.isPending} onClick={() => save.mutate({ proposalId: proposal.id, reason, note: note.trim() || null })}>
          {save.isPending ? "Saving…" : "Save reason"}
        </Button>
      </div>
    </section>
  );
}

function WinSection({ proposal, plan, onSaved }: { proposal: any; plan: ReturnType<typeof sectionPlanOf>; onSaved: () => void }) {
  const [picked, setPicked] = useState<string[]>([]);
  const [cs, setCs] = useState<{ title: string; subtitle: string; body: string; outcome: string; tags: string } | null>(null);
  const keep = trpc.proposalReview.saveWinningExamples.useMutation({
    onSuccess: (d) => { toast.success(d.saved ? `${d.saved} kept as winning ${d.saved === 1 ? "example" : "examples"}` : "Already in the library"); setPicked([]); onSaved(); },
    onError: (e) => toast.error(e.message),
  });
  const draft = trpc.proposalReview.draftCaseStudy.useMutation({ onSuccess: (d) => setCs(d), onError: (e) => toast.error(e.message) });
  const add = trpc.proposalLibrary.create.useMutation({
    onSuccess: () => { toast.success("Case study added to the library"); setCs(null); onSaved(); },
    onError: (e) => toast.error(e.message),
  });
  return (
    <section className="rounded-xl border bg-card p-4" data-proposal-win="">
      <h3 className="flex items-center gap-1.5 text-sm font-semibold text-foreground"><Trophy className="size-4 text-amber-500" /> Use this win</h3>
      <p className="mb-2 text-xs text-muted-foreground">Keep the sections that won it: the AI follows their structure and tone when it writes the same section next time, never their facts.</p>
      <ul className="grid gap-1 sm:grid-cols-2">
        {plan.map((s) => (
          <li key={s.key}>
            <label className="flex items-center gap-2 text-xs text-foreground">
              <input type="checkbox" checked={picked.includes(s.key)}
                onChange={(e) => setPicked((p) => e.target.checked ? [...p, s.key] : p.filter((k) => k !== s.key))} />
              {s.label}
            </label>
          </li>
        ))}
      </ul>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button size="sm" variant="outline" className="gap-1.5" disabled={!picked.length || keep.isPending}
          onClick={() => keep.mutate({ proposalId: proposal.id, sectionKeys: picked })}>
          <BookOpen className="size-3.5" /> {keep.isPending ? "Keeping…" : "Keep as winning examples"}
        </Button>
        <Button size="sm" variant="outline" className="gap-1.5" disabled={draft.isPending} onClick={() => draft.mutate({ proposalId: proposal.id })}>
          <Sparkles className="size-3.5" /> {draft.isPending ? "Drafting…" : "Draft a case study"}
        </Button>
      </div>
      {cs && (
        <div className="mt-3 space-y-2 rounded-md border p-3" data-case-study-draft="">
          <p className="text-xs text-muted-foreground">Check it, fill in any [CONFIRM], then add it. Nothing is saved until you do.</p>
          <Input aria-label="Headline" value={cs.title} onChange={(e) => setCs({ ...cs, title: e.target.value })} maxLength={255} className="text-sm" />
          <Input aria-label="Client" value={cs.subtitle} onChange={(e) => setCs({ ...cs, subtitle: e.target.value })} maxLength={255} className="text-xs" />
          <Textarea aria-label="The challenge and what you did" value={cs.body} onChange={(e) => setCs({ ...cs, body: e.target.value })} rows={4} className="text-xs" />
          <Input aria-label="Result" value={cs.outcome} onChange={(e) => setCs({ ...cs, outcome: e.target.value })} maxLength={1000} className="text-xs" />
          <Input aria-label="Tags" value={cs.tags} onChange={(e) => setCs({ ...cs, tags: e.target.value })} maxLength={500} className="text-xs" />
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setCs(null)}>Discard</Button>
            <Button size="sm" disabled={!cs.title.trim() || /\[CONFIRM/i.test(`${cs.body} ${cs.outcome}`) || add.isPending}
              onClick={() => add.mutate({ kind: "case_study", title: cs.title.trim(), subtitle: cs.subtitle || undefined, body: cs.body || undefined, outcome: cs.outcome || undefined, tags: cs.tags || undefined })}>
              {add.isPending ? "Adding…" : "Add to library"}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
