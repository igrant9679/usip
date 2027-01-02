/**
 * The deal an answer belongs to, in the box where it is read, or the way to
 * start one there (owner, 2027-01-01). Nothing for somebody who said no, asked
 * to be left alone, is away or has left, unless they are on an open deal.
 */
import { useState } from "react";
import { Link } from "wouter";
import { KanbanSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StartDealHereDialog } from "@/components/usip/StartDealDialog";
import { useReadOnlyWorkspace } from "@/hooks/useReadOnlyWorkspace";
import { useStageLabel } from "@/lib/stageLabels";
import { trpc } from "@/lib/trpc";

/** Answers a new deal may come of: interest, a question, or one nobody has sorted yet. */
export const maySell = (replyClass: string | null | undefined) => !replyClass || ["willing_to_meet", "follow_up_question", "none_of_the_above"].includes(replyClass);

export function ReplyDeal({ replyId, replyClass }: { replyId: number; replyClass?: string | null }) {
  const readOnly = useReadOnlyWorkspace();
  const stageLabel = useStageLabel();
  const [starting, setStarting] = useState(false);
  const { data } = trpc.conversations.dealOf.useQuery({ id: replyId });
  if (!data) return null;
  // `near` is open at their company, but not theirs: told apart, so nobody takes it for this conversation's.
  const { person, company, atCompany: near } = data;
  const open = data.theirs.filter((d) => !d.closed);
  const offer = !open.length && !readOnly && maySell(replyClass);
  if (!open.length && !near.length && !offer) return null;
  const line = (d: { id: number; name: string; stage: string }) => <><Link href={`/opportunities/${d.id}`} className="font-medium hover:underline">{d.name}</Link><span className="text-muted-foreground"> · {stageLabel(d.stage)}</span></>;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-2 rounded-md border p-3 text-sm">
      <KanbanSquare className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <div className="min-w-0 flex-1 basis-48 [overflow-wrap:anywhere]">
        {open.length > 0 ? <>Deal: {line(open[0])}{open.length > 1 && <span className="text-muted-foreground"> and {open.length - 1} more</span>}</>
          : near.length > 0 ? <>Open at {company?.name ?? "their company"}: {line(near[0])}{near.length > 1 && <span className="text-muted-foreground"> and {near.length - 1} more</span>}</>
          : data.lacks.length > 0 ? <span className="text-muted-foreground">No open deal. Add their {data.lacks.join(" and their ")} on <Link href={`/prospects/${person.id}`} className="underline">their page</Link> to start one.</span>
          : <span className="text-muted-foreground">No open deal with {person.name}.</span>}
      </div>
      {offer && data.lacks.length === 0 && <Button size="sm" variant="outline" onClick={() => setStarting(true)}>Start a deal</Button>}
      {starting && (
        <StartDealHereDialog person={{ kind: "prospect", ...person }} company={{ name: company?.name ?? "" }} joins={!data.isContact || !company?.id} openDeals={near} onClose={() => setStarting(false)} />
      )}
    </div>
  );
}
