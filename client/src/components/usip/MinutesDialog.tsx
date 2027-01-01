/**
 * Meeting minutes (MissionForge review, step 5): a transcript or notes read
 * into minutes, decisions and actions; nothing kept until ticked. Opened from
 * the Meetings page and from a deal's meetings.
 */
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DebriefPanel } from "@/components/usip/DebriefPanel";

export function MinutesDialog({ meeting, onClose, onSaved }: {
  /** The meeting to write up; null keeps it closed. */
  meeting: { id: number; title: string } | null;
  onClose: () => void;
  onSaved?: () => void;
}) {
  return (
    <Dialog open={!!meeting} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-2xl max-h-[85dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Minutes: {meeting?.title}</DialogTitle>
          <DialogDescription>Paste or upload the transcript, or type your notes. You choose what is kept.</DialogDescription>
        </DialogHeader>
        {meeting && <DebriefPanel meetingId={meeting.id} onSaved={onSaved} />}
      </DialogContent>
    </Dialog>
  );
}
