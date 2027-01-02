/** The page a text was taken from has changed since: a person looks whether the text still holds. */
import { AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { fmtDate } from "@/components/usip/Common";
import { trpc } from "@/lib/trpc";

export function Outdated({ id, by, about, canWrite }: { id: number; by: { title: string | null; at: string | Date }; about: string; canWrite: boolean }) {
  const utils = trpc.useUtils();
  const still = trpc.knowledgeBase.stillRight.useMutation({ onSuccess: () => void utils.knowledgeBase.facts.invalidate(), onError: (e) => toast.error(e.message) });
  return (
    <p className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground">
      <AlertTriangle className="size-3.5 shrink-0 text-amber-500" />
      <span className="min-w-0 break-words">{by.title ?? "The page it came from"} changed on {fmtDate(by.at)}. Check that this still holds.</span>
      {canWrite && <button type="button" className="tap underline disabled:opacity-50" aria-label={`Still right: ${about}`} disabled={still.isPending} onClick={() => still.mutate({ id })}>It does</button>}
    </p>
  );
}
