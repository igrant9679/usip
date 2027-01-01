/**
 * A deal's meetings: the agreed ones and those that took place, with their
 * minutes (2027-01-01). The deal's page named none, so whoever opened it could
 * not see that its people had been met, or what was said. Nothing is shown for
 * a deal without any.
 */
import { useState } from "react";
import { Video } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { invalidateMeetingReads } from "@/lib/entityCache";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { fmtDateTime } from "@/components/usip/Common";
import { DetailSection } from "@/components/usip/DetailShell";
import { MinutesDialog } from "@/components/usip/MinutesDialog";
import { isOver } from "@shared/pastMeetings";

/** What a deal's page calls it: a meeting whose hour has gone by with nobody saying how it went is no "upcoming" one. */
export function meetingWord(m: { id: number; status: string; scheduledAt: string | Date | null }, now: number): string {
  if (m.status === "completed") return "Took place";
  if (m.status === "no_show") return "They didn't come";
  return isOver(m, now) ? "Did it take place?" : "Agreed";
}

export function RecordMeetings({ opportunityId }: { opportunityId: number }) {
  const utils = trpc.useUtils();
  const { data } = trpc.meetings.ofDeal.useQuery({ opportunityId });
  const [minutesFor, setMinutesFor] = useState<{ id: number; title: string } | null>(null);
  const now = Date.now();
  if (!data?.length) return null;
  return (
    <DetailSection title="Meetings">
      <ul className="divide-y rounded-md border" data-record-meetings="">
        {data.map((m) => (
          <li key={m.id} className="p-3 text-xs space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-foreground">{m.title}</span>
              <Badge variant="outline">{meetingWord(m, now)}</Badge>
              <span className="ml-auto flex shrink-0 gap-1.5">
                {m.meetingUrl && !isOver(m, now) && m.status !== "completed" && (
                  <Button asChild size="sm" variant="outline" className="h-7 gap-1"><a href={m.meetingUrl} target="_blank" rel="noreferrer"><Video className="size-3.5" /> Join</a></Button>
                )}
                {m.status !== "no_show" && isOver(m, now) && (
                  <Button size="sm" variant="outline" className="h-7" onClick={() => setMinutesFor({ id: m.id, title: m.title })}>{m.hasMinutes ? "Minutes ✓" : "Add minutes"}</Button>
                )}
              </span>
            </div>
            <p className="text-muted-foreground">{[m.scheduledAt && fmtDateTime(m.scheduledAt), m.contactName].filter(Boolean).join(" · ")}</p>
            {m.summary && <p className="whitespace-pre-wrap text-foreground">{m.summary}</p>}
          </li>
        ))}
      </ul>
      <MinutesDialog meeting={minutesFor} onClose={() => setMinutesFor(null)} onSaved={() => invalidateMeetingReads(utils)} />
    </DetailSection>
  );
}
