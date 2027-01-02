/**
 * "Draft a check-in" and the box it opens, which you read, change and send:
 * on a company's page, under Going quiet and among the relationships.
 */
import { useState } from "react";
import { Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ReplyComposer, type ReplyDraft } from "@/components/usip/ReplyComposer";
import { trpc } from "@/lib/trpc";

export function CheckIn({ accountId }: { accountId: number }) {
  const utils = trpc.useUtils();
  const [draft, setDraft] = useState<ReplyDraft | null>(null);
  const write = trpc.relationshipHealth.draftCheckIn.useMutation({
    onSuccess: (d) => setDraft(d as ReplyDraft),
    onError: (e) => toast.error(e.message),
  });
  if (draft) return <div className="w-full"><ReplyComposer draft={draft} onCancel={() => setDraft(null)} onSent={() => { setDraft(null); void utils.relationshipHealth.invalidate(); }} /></div>;
  return (
    <Button size="sm" variant="outline" disabled={write.isPending} onClick={() => write.mutate({ accountId })}>
      <Sparkles className="size-3.5" /> {write.isPending ? "Drafting…" : "Draft a check-in"}
    </Button>
  );
}
