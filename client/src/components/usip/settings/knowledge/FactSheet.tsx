/**
 * What the company's own people wrote, topic by topic: about one product, or
 * about the company (owner, 2027-01-02). A topic is one question and one text;
 * the writers are given all of them (server/services/knowledgeFacts.ts).
 */
import { useEffect, useRef } from "react";
import { Loader2, Pencil } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Outdated } from "@/components/usip/settings/knowledge/Outdated";
import { Suggestion } from "@/components/usip/settings/knowledge/Suggestion";
import { trpc } from "@/lib/trpc";
import { topicsFor, TOPIC_MAX_CHARS } from "@shared/knowledgeTopics";

/** What is being typed, by topic, for the product or the company shown. Kept by the page, so another tab or product doesn't lose it. */
export type Drafts = Record<string, string>;

export function FactSheet({ productId, canWrite, drafts, setDraft, go, went }: {
  productId: number | null;
  canWrite: boolean;
  drafts: Drafts;
  setDraft: (topic: string, text: string | null) => void;
  /** The topic to open and bring into view, and word that it has been. */
  go: string | null;
  went: () => void;
}) {
  const utils = trpc.useUtils();
  const q = trpc.knowledgeBase.facts.useQuery({ productId });
  const save = trpc.knowledgeBase.saveTopic.useMutation({
    onSuccess: (_r, sent) => {
      toast.success(sent.body.trim() ? "Saved. The AI uses it from now on." : "Taken out");
      setDraft(sent.topic, null);
      void utils.knowledgeBase.facts.invalidate();
      void utils.knowledgeBase.coverage.invalidate();
    },
    onError: (e) => toast.error(e.message),
  });
  const found = new Map((canWrite ? q.data?.suggestions ?? [] : []).map((s) => [s.topic, s]));
  const written = new Map((q.data?.topics ?? []).map((t) => [t.topic, t]));
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!go || !q.data) return;
    box.current?.querySelector(`[data-topic="${go}"]`)?.scrollIntoView({ block: "center" });
    box.current?.querySelector<HTMLTextAreaElement>(`[data-topic="${go}"] textarea`)?.focus({ preventScroll: true });
    went();
  }, [go, q.data, went]);

  if (q.isLoading) return <div className="h-40 animate-pulse rounded-lg bg-muted/60" />;
  if (q.error) return <p className="text-sm text-muted-foreground">This could not be read just now. <button type="button" className="underline" onClick={() => void q.refetch()}>Try again</button></p>;
  return (
    <div ref={box} className="divide-y divide-border/60">
      {topicsFor(productId != null).map((t) => {
        const has = written.get(t.key);
        const draft = drafts[t.key];
        const suggested = draft === undefined && !has ? found.get(t.key) : undefined;
        const saving = save.isPending && save.variables?.topic === t.key;
        const unchanged = draft === undefined || draft.trim() === (has?.body ?? "");
        return (
          <section key={t.key} data-topic={t.key} className="py-4 first:pt-0 last:pb-0" aria-label={t.label}>
            <div className="flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <h3 className="text-[13px] font-semibold">{t.label}</h3>
                {(!has || draft !== undefined) && <p className="mt-0.5 text-xs text-muted-foreground">{t.ask}</p>}
              </div>
              {canWrite && draft === undefined && !suggested && (
                <Button size="sm" variant={has ? "ghost" : "outline"} className="tap shrink-0 gap-1.5" aria-label={has ? `Change ${t.label}` : `Write ${t.label}`} onClick={() => setDraft(t.key, has?.body ?? "")}>
                  {has && <Pencil className="size-3.5" />} {has ? "Change" : "Write it"}
                </Button>
              )}
            </div>
            {draft !== undefined ? (
              <div className="mt-2 space-y-2">
                <Textarea aria-label={t.label} value={draft} maxLength={TOPIC_MAX_CHARS} rows={4} onChange={(e) => setDraft(t.key, e.target.value)} className="min-h-24" />
                <div className="flex flex-wrap items-center gap-2">
                  <Button size="sm" disabled={unchanged || save.isPending} onClick={() => save.mutate({ productId, topic: t.key, body: draft })}>{saving && <Loader2 className="mr-1 size-3.5 animate-spin" />}{has && !draft.trim() ? "Take it out" : "Save"}</Button>
                  <Button size="sm" variant="ghost" disabled={saving} onClick={() => setDraft(t.key, null)}>Cancel</Button>
                  <span className="text-[11px] text-muted-foreground tabular-nums">{draft.length}/{TOPIC_MAX_CHARS}</span>
                </div>
              </div>
            ) : suggested ? <Suggestion of={suggested} about={t.label} onChange={() => setDraft(t.key, suggested.body)} />
              : has ? <>
                <p className="mt-1.5 whitespace-pre-wrap break-words text-sm leading-relaxed">{has.body}</p>
                {has.outdated && <Outdated id={has.id} by={has.outdated} about={t.label} canWrite={canWrite} />}
              </> : !canWrite && <p className="mt-1 text-xs text-muted-foreground">Nothing written yet. An admin can.</p>}
          </section>
        );
      })}
    </div>
  );
}
