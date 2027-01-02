/**
 * Questions people ask, with the answer to give (owner, 2027-01-02). A writer
 * and the phone agent are given the ones that match what was asked.
 */
import { useState } from "react";
import { Loader2, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { confirmAction } from "@/components/usip/Common";
import { ProductSelect } from "@/components/usip/ProductSelect";
import { Outdated } from "@/components/usip/settings/knowledge/Outdated";
import { Suggestion } from "@/components/usip/settings/knowledge/Suggestion";
import { trpc } from "@/lib/trpc";
import { ANSWER_MAX_CHARS, QUESTION_MAX_CHARS, QUESTION_TOPIC } from "@shared/knowledgeTopics";

/** The one being written or changed (`id`). Kept by the page, so another tab doesn't lose it. */
export type QuestionDraft = { id?: number; productId: number | null; question: string; answer: string };

export function Questions({ productId, name, canWrite, anyProducts, draft, setDraft }: {
  productId: number | null;
  /** The product's, where one is chosen. */
  name?: string;
  canWrite: boolean;
  anyProducts: boolean;
  draft: QuestionDraft | null;
  setDraft: (d: QuestionDraft | null) => void;
}) {
  const utils = trpc.useUtils();
  const q = trpc.knowledgeBase.facts.useQuery({ productId });
  const [find, setFind] = useState("");
  const refresh = () => { void utils.knowledgeBase.facts.invalidate(); void utils.knowledgeBase.coverage.invalidate(); void utils.knowledgeBase.search.invalidate(); };
  const save = trpc.knowledgeBase.saveQuestion.useMutation({
    onSuccess: (_r, sent) => { toast.success(sent.id ? "Saved" : "Added. The AI gives this answer from now on."); setDraft(null); refresh(); },
    onError: (e) => toast.error(e.message),
  });
  const turn = trpc.knowledgeBase.setQuestion.useMutation({ onSuccess: refresh, onError: (e) => toast.error(e.message) });
  const remove = trpc.knowledgeBase.removeQuestion.useMutation({ onSuccess: () => { toast.success("Question deleted"); refresh(); }, onError: (e) => toast.error(e.message) });
  const all = q.data?.questions ?? [];
  const found = (canWrite ? q.data?.suggestions ?? [] : []).filter((s) => s.topic === QUESTION_TOPIC && s.id !== draft?.id);
  const words = find.trim().toLowerCase();
  const shown = words ? all.filter((x) => `${x.question} ${x.answer}`.toLowerCase().includes(words)) : all;

  const form = draft && (
    <form className="space-y-3 rounded-lg border border-border bg-muted/20 p-3.5" onSubmit={(e) => { e.preventDefault(); save.mutate(draft); }}>
      <div>
        <label htmlFor="kb-question" className="text-xs font-medium">What they ask</label>
        <Input id="kb-question" className="mt-1" value={draft.question} maxLength={QUESTION_MAX_CHARS} placeholder="Can we pay by purchase order?" onChange={(e) => setDraft({ ...draft, question: e.target.value })} />
      </div>
      <div>
        <label htmlFor="kb-answer" className="text-xs font-medium">The answer to give</label>
        <Textarea id="kb-answer" className="mt-1 min-h-24" rows={4} value={draft.answer} maxLength={ANSWER_MAX_CHARS} onChange={(e) => setDraft({ ...draft, answer: e.target.value })} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {anyProducts && <ProductSelect value={draft.productId} none="The whole company" label="What the question is about" className="h-8 w-full text-xs sm:w-44" onChange={(id) => setDraft({ ...draft, productId: id })} />}
        <span className="flex-1" />
        <Button type="button" size="sm" variant="ghost" disabled={save.isPending} onClick={() => setDraft(null)}>Cancel</Button>
        <Button type="submit" size="sm" disabled={!draft.question.trim() || !draft.answer.trim() || save.isPending}>{save.isPending && <Loader2 className="mr-1 size-3.5 animate-spin" />}{draft.id ? "Save" : "Add"}</Button>
      </div>
    </form>
  );

  if (q.isLoading) return <div className="h-40 animate-pulse rounded-lg bg-muted/60" />;
  if (q.error) return <p className="text-sm text-muted-foreground">This could not be read just now. <button type="button" className="underline" onClick={() => void q.refetch()}>Try again</button></p>;
  return (
    <div className="space-y-4">
      {(canWrite || all.length > 8) && (
        <div className="flex flex-wrap items-center gap-2">
          {canWrite && !draft && <Button size="sm" className="gap-1.5" onClick={() => setDraft({ productId, question: "", answer: "" })}><Plus className="size-3.5" /> Add a question</Button>}
          {all.length > 8 && <Input aria-label="Find a question" className="h-8 w-full sm:ml-auto sm:w-56" placeholder="Find a question" value={find} onChange={(e) => setFind(e.target.value)} />}
        </div>
      )}
      {/* One being changed that isn't in this list (another product's) still shows, or nothing here could be added. */}
      {draft && !all.some((x) => x.id === draft.id) && form}
      {found.length > 0 && (
        <ul className="space-y-3" aria-label="Found in the documents">
          {found.map((s) => (
            <li key={s.id}>
              <div className="break-words text-[13px] font-medium">{s.question}</div>
              <Suggestion of={s} about={s.question ?? ""} onChange={() => setDraft({ id: s.id, productId, question: s.question ?? "", answer: s.body })} />
            </li>
          ))}
        </ul>
      )}
      {all.length === 0 && !draft && found.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border px-4 py-8 text-center text-xs text-muted-foreground">
          No questions yet.{canWrite ? ` Start with the ones ${name ? `people ask about ${name}` : "people ask you"} every week.` : " An admin can add them."}
        </div>
      ) : all.length === 0 ? null : shown.length === 0 ? <p className="text-xs text-muted-foreground">No question matches that.</p> : (
        <ul className="divide-y divide-border/60">
          {shown.map((x) => draft?.id === x.id ? <li key={x.id} className="py-3">{form}</li> : (
            <li key={x.id} className="flex flex-wrap items-start gap-x-3 gap-y-1 py-3 sm:flex-nowrap">
              <div className={`min-w-0 flex-1 basis-full sm:basis-0 ${x.on ? "" : "opacity-60"}`}>
                <div className="break-words text-[13px] font-medium">{x.question}</div>
                <p className="mt-0.5 whitespace-pre-wrap break-words text-sm leading-relaxed text-muted-foreground">{x.answer}</p>
                {x.outdated && <Outdated id={x.id} by={x.outdated} about={x.question} canWrite={canWrite} />}
              </div>
              {canWrite && (
                <div className="flex shrink-0 items-center gap-1">
                  <label className="mr-1 flex items-center gap-1.5 text-xs text-muted-foreground" title="Off: kept, but no AI uses it">
                    <Switch checked={x.on} disabled={turn.isPending} aria-label={`Use the answer to ${x.question}`} onCheckedChange={(on) => turn.mutate({ id: x.id, on })} />
                    {x.on ? "In use" : "Off"}
                  </label>
                  <button type="button" aria-label={`Change ${x.question}`} className="tap rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground" onClick={() => setDraft({ id: x.id, productId, question: x.question, answer: x.answer })}><Pencil className="size-4" /></button>
                  <button type="button" aria-label={`Delete ${x.question}`} className="tap rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-rose-600 dark:hover:text-rose-400"
                    onClick={() => confirmAction({ title: "Delete this question?", description: `"${x.question}" and its answer. The AI stops using it.`, confirmLabel: "Delete" }, () => remove.mutate({ id: x.id }))}><Trash2 className="size-4" /></button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
