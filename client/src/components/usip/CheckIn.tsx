/**
 * "Draft a check-in" and the box it opens, which you read, change and send:
 * on a company's page, under Going quiet and among the relationships. Beside
 * it, a menu to snooze the check-in or delete it (owner, 2027-01-02).
 */
import { useState } from "react";
import { MoreHorizontal, Sparkles, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ReplyComposer, type ReplyDraft } from "@/components/usip/ReplyComposer";
import { CHECK_IN_WAITS, SnoozeDay, SnoozeItems, dayOf, dayWords, morningOf } from "@/components/usip/SnoozeItems";
import { trpc } from "@/lib/trpc";

/** Put away, and brought back. Every list of check-ins is asked again. */
function usePutAway() {
  const utils = trpc.useUtils();
  const onError = (e: { message: string }) => toast.error(e.message);
  const back = trpc.relationshipHealth.bringBackCheckIn.useMutation({
    onSuccess: () => { toast.success("The check-in is back"); return utils.relationshipHealth.invalidate(); },
    onError: (e) => onError(e),
  });
  const away = trpc.relationshipHealth.putAwayCheckIn.useMutation({
    onSuccess: (_r, v) => {
      toast.success(v.until ? `Check-in snoozed until ${dayWords(dayOf(new Date(v.until)))}` : "Check-in deleted", { action: { label: "Undo", onClick: () => back.mutate({ accountId: v.accountId }) } });
      return utils.relationshipHealth.invalidate();
    },
    onError: (e) => onError(e),
  });
  return { away, back };
}

/** The "…" beside a company's check-in. Nothing is asked first: both can be taken back. */
export function CheckInMenu({ accountId, name }: { accountId: number; name: string }) {
  const { away } = usePutAway();
  const [ownDay, setOwnDay] = useState(false);
  const snooze = (day: string) => away.mutate({ accountId, until: morningOf(day) });
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" aria-label={`Snooze or delete the check-in with ${name}`} variant="ghost" size="icon" className="tap size-7 shrink-0" disabled={away.isPending}><MoreHorizontal className="size-4" /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          <SnoozeItems waits={CHECK_IN_WAITS} onPick={snooze} onOwnDay={() => setOwnDay(true)} />
          <DropdownMenuSeparator />
          <DropdownMenuItem className="text-destructive focus:text-destructive" title="It stays away until somebody is in touch with them again" onClick={() => away.mutate({ accountId, until: null })}><Trash2 className="mr-2 size-3.5" /> Delete check-in</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {ownDay && <SnoozeDay what={`the check-in with ${name}`} onPick={snooze} onClose={() => setOwnDay(false)} />}
    </>
  );
}

/** What stands in its place while it is put away. */
export function CheckInAway({ accountId, until, readOnly = false }: { accountId: number; until: Date | string | null; readOnly?: boolean }) {
  const { back } = usePutAway();
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground" data-check-in-away="">
      <span>{until ? `Check-in snoozed until ${dayWords(dayOf(new Date(until)))}.` : "Check-in deleted. It comes back once somebody has been in touch and they go quiet again."}</span>
      {!readOnly && <Button type="button" size="sm" variant="outline" className="h-7 text-xs" disabled={back.isPending} onClick={() => back.mutate({ accountId })}>Bring it back</Button>}
    </div>
  );
}

export function CheckIn({ accountId, name }: { accountId: number; name: string }) {
  const utils = trpc.useUtils();
  const [draft, setDraft] = useState<ReplyDraft | null>(null);
  const write = trpc.relationshipHealth.draftCheckIn.useMutation({
    onSuccess: (d) => setDraft(d as ReplyDraft),
    onError: (e) => toast.error(e.message),
  });
  if (draft) return <div className="w-full"><ReplyComposer draft={draft} onCancel={() => setDraft(null)} onSent={() => { setDraft(null); void utils.relationshipHealth.invalidate(); }} /></div>;
  return (
    <div className="flex items-center gap-1">
      <Button size="sm" variant="outline" disabled={write.isPending} onClick={() => write.mutate({ accountId })}>
        <Sparkles className="size-3.5" /> {write.isPending ? "Drafting…" : "Draft a check-in"}
      </Button>
      <CheckInMenu accountId={accountId} name={name} />
    </div>
  );
}
