/**
 * A client asks for more time: said at the top of the proposal, with the
 * answer beside it (2027-01-01). It was a line at the foot of the activity
 * list, whose two buttons stayed after the answer, so a second press told the
 * client again.
 */
import { useState } from "react";
import { CalendarClock } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Field, FormDialog, TextareaField } from "@/components/usip/Common";
import { useWorkspaceTimezone } from "@/hooks/useWorkspaceTimezone";
import { invalidateProposalReads } from "@/lib/entityCache";
import { extensionAnswered } from "@/lib/extensionAnswered";
import { extendedExpiry } from "@/lib/localDay";
import { zonedDayKey } from "@shared/availability";
import { clientLabel } from "@shared/proposalClient";
import { extensionReason, openExtensionRequest } from "@shared/proposalExtension";

type Asked = { id: number; status: string; clientName: string | null; orgAbbr?: string | null; expiresAt: Date | string | null };

export function ExtensionAsk({ proposal }: { proposal: Asked }) {
  const utils = trpc.useUtils();
  const { timezone } = useWorkspaceTimezone();
  const [answer, setAnswer] = useState<"more" | "no" | null>(null);
  // Once they have accepted, there is nothing left to give time for.
  const waiting = proposal.status !== "accepted";
  const { data: events } = trpc.proposals.listExtensionDetails.useQuery({ proposalId: proposal.id }, { enabled: waiting });
  const answered = (given: boolean, r: Parameters<typeof extensionAnswered>[1]) => {
    const said = extensionAnswered(given, r);
    toast[said.ok ? "success" : "warning"](said.text);
    setAnswer(null);
    invalidateProposalReads(utils);
  };
  const more = trpc.proposals.approveExtension.useMutation({ onSuccess: (r) => answered(true, r), onError: (e) => toast.error(e.message) });
  const no = trpc.proposals.denyExtension.useMutation({ onSuccess: (r) => answered(false, r), onError: (e) => toast.error(e.message) });
  const ask = waiting ? openExtensionRequest(events ?? []) : null;
  if (!ask) return null;
  const why = extensionReason(ask.body);
  return (
    <section aria-label="Request for more time" className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-56">
          <p className="flex items-start gap-2 text-sm font-medium"><CalendarClock className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400" /> {clientLabel(proposal) || "The client"} asks for more time</p>
          {why && <p className="mt-1 whitespace-pre-line break-words text-sm">“{why}”</p>}
          <p className="mt-1 text-xs text-muted-foreground">Asked {new Date(ask.occurredAt).toLocaleString()}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => setAnswer("more")}>Give more time</Button>
          <Button size="sm" variant="outline" onClick={() => setAnswer("no")}>Decline</Button>
        </div>
      </div>
      {answer === "more" && (
        <FormDialog open onOpenChange={(o) => !o && setAnswer(null)} title="Give more time" submitLabel="Give time and tell the client" isPending={more.isPending}
          onSubmit={(f) => more.mutate({ proposalId: proposal.id, newExpiresAt: String(f.get("until") ?? ""), note: String(f.get("note") ?? "").trim() || undefined })}>
          <Field name="until" label="Open until" type="date" required min={zonedDayKey(timezone, Date.now())} defaultValue={extendedExpiry(proposal.expiresAt, timezone)} />
          <TextareaField name="note" label="Note to the client (optional)" rows={3} />
        </FormDialog>
      )}
      {answer === "no" && (
        <FormDialog open onOpenChange={(o) => !o && setAnswer(null)} title="Decline the request" submitLabel="Decline and tell the client" isPending={no.isPending}
          onSubmit={(f) => no.mutate({ proposalId: proposal.id, reason: String(f.get("reason") ?? "").trim() || undefined })}>
          <TextareaField name="reason" label="Reason for the client (optional)" rows={3} />
        </FormDialog>
      )}
    </section>
  );
}
