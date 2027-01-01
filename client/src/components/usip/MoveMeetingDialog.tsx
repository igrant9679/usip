/**
 * Move a booked meeting to another time (2027-01-01). The server moved the
 * calendar invite along with a meeting all along, but only the assistant could
 * ask it to: the page offered Cancel, which tells the other person it is off.
 */
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { invalidateMeetingReads } from "@/lib/entityCache";
import { Field, FormDialog } from "@/components/usip/Common";
import { movedSaid, toLocalInput } from "@/lib/meetingMove";

export type Movable = { id: number; title: string; scheduledAt?: string | Date | null; contactName?: string | null; contactEmail?: string | null; inviteSent?: boolean | null };

export function MoveMeetingDialog({ meeting, onClose }: { meeting: Movable | null; onClose: () => void }) {
  const utils = trpc.useUtils();
  const who = meeting?.contactName || meeting?.contactEmail || "the attendee";
  const move = trpc.meetings.reschedule.useMutation({
    onSuccess: (r) => { void invalidateMeetingReads(utils); onClose(); toast.success("Meeting moved", { description: movedSaid(r.calendar, who) }); },
    onError: (e) => toast.error(e.message),
  });
  if (!meeting?.scheduledAt) return null;
  const was = toLocalInput(meeting.scheduledAt);
  return (
    <FormDialog key={meeting.id} open onOpenChange={(o) => { if (!o) onClose(); }} title="Move this meeting" submitLabel={move.isPending ? "Moving…" : "Move it"} isPending={move.isPending}
      onSubmit={(f) => {
        const at = String(f.get("at") ?? "");
        if (at === was) { onClose(); return; }
        move.mutate({ id: meeting.id, scheduledAt: new Date(at).toISOString() });
      }}>
      <p className="text-sm text-muted-foreground">
        <span className="text-foreground">{meeting.title}</span>. {meeting.inviteSent ? `The calendar sends ${who} the new time.` : `It isn't on a calendar, so tell ${who} yourself.`}
      </p>
      <Field name="at" label="New time" type="datetime-local" required defaultValue={was} min={toLocalInput(new Date())} />
    </FormDialog>
  );
}
