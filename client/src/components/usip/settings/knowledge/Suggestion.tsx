/**
 * Something read out of a document, for a person to take, change or dismiss
 * (server/services/knowledgeDraft.ts). Nothing uses it before that.
 */
import { Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { trpc, type RouterOutputs } from "@/lib/trpc";

export type Suggested = RouterOutputs["knowledgeBase"]["facts"]["suggestions"][number];

export function Suggestion({ of: s, about, onChange }: {
  of: Suggested;
  /** What it answers, for the buttons' names. */
  about: string;
  /** Opens it in the box where such a thing is written. */
  onChange: () => void;
}) {
  const utils = trpc.useUtils();
  const refresh = () => { void utils.knowledgeBase.facts.invalidate(); void utils.knowledgeBase.coverage.invalidate(); void utils.knowledgeBase.search.invalidate(); };
  const use = trpc.knowledgeBase.useSuggestion.useMutation({
    onSuccess: () => { toast.success("Saved. The AI uses it from now on."); refresh(); },
    onError: (e) => { toast.error(e.message); refresh(); },
  });
  const dismiss = trpc.knowledgeBase.dismissSuggestion.useMutation({ onSuccess: refresh, onError: (e) => toast.error(e.message) });
  const busy = use.isPending || dismiss.isPending;
  return (
    <div className="mt-2 rounded-lg border border-dashed border-primary/40 bg-primary/5 p-3">
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground"><Sparkles className="size-3.5 shrink-0" /> <span className="min-w-0 break-words">Found in {s.documentTitle ?? "a document"}. Not used yet.</span></div>
      <p className="mt-1.5 whitespace-pre-wrap break-words text-sm leading-relaxed">{s.body}</p>
      {s.quote && <p className="mt-1.5 break-words border-l-2 border-border pl-2 text-xs text-muted-foreground">“{s.quote}”</p>}
      <div className="mt-2.5 flex flex-wrap gap-2">
        <Button size="sm" disabled={busy} aria-label={`Use it: ${about}`} onClick={() => use.mutate({ id: s.id })}>Use it</Button>
        <Button size="sm" variant="outline" disabled={busy} aria-label={`Change it first: ${about}`} onClick={onChange}>Change it first</Button>
        <Button size="sm" variant="ghost" disabled={busy} aria-label={`Dismiss: ${about}`} onClick={() => dismiss.mutate({ id: s.id })}>Dismiss</Button>
      </div>
    </div>
  );
}
