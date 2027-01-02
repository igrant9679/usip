/**
 * "Snooze" in a "…" menu (owner, 2027-01-02): the usual waits, or a day of
 * one's own. Nine in the morning of that day, on the clock of who chose it.
 */
import { useState } from "react";
import { Clock } from "lucide-react";
import { clearYear } from "@shared/clearYear";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export type Wait = { label: string; days: number };
/** For a task, the soonest first. Next Monday only where it isn't one of the others already. */
export const taskWaits = (now = new Date()): Wait[] => {
  const monday = (8 - now.getDay()) % 7 || 7;
  return [{ label: "Tomorrow", days: 1 }, { label: "In 3 days", days: 3 }, { label: "Next Monday", days: monday }, { label: "In a week", days: 7 }].filter((w, i) => i !== 2 || ![1, 3, 7].includes(monday)).sort((a, b) => a.days - b.days);
};
/** A company that has been quiet for weeks isn't asked about again tomorrow. */
export const CHECK_IN_WAITS: readonly Wait[] = [{ label: "For a week", days: 7 }, { label: "For two weeks", days: 14 }, { label: "For a month", days: 30 }];

const pad = (n: number) => String(n).padStart(2, "0");
export const dayOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** So many days from today, as "YYYY-MM-DD". */
export const dayIn = (days: number, now = new Date()) => dayOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() + days));
/** Nine in the morning of a day, as the server takes it. */
export const morningOf = (day: string) => { const [y, m, d] = day.split("-").map(Number); return new Date(y, m - 1, d, 9).toISOString(); };
/** "Mon, Jan 11", with the year where it is another one. */
export const dayWords = (day: string) => {
  const [y, m, d] = day.split("-").map(Number), on = new Date(y, m - 1, d);
  return on.toLocaleDateString("en-US", { ...clearYear(on), weekday: "short", month: "short", day: "numeric" });
};

export function SnoozeItems({ waits, onPick, onOwnDay }: { waits: readonly Wait[]; onPick: (day: string) => void; onOwnDay: () => void }) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger><Clock className="mr-2 size-3.5" /> Snooze</DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-40">
        {waits.map((w) => <DropdownMenuItem key={w.days} onClick={() => onPick(dayIn(w.days))}>{w.label}</DropdownMenuItem>)}
        <DropdownMenuItem onClick={onOwnDay}>Choose a day…</DropdownMenuItem>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/** The day of one's own. Draw it only while it is being chosen. */
export function SnoozeDay({ what, onPick, onClose }: { what: string; onPick: (day: string) => void; onClose: () => void }) {
  const first = dayIn(1);
  const [day, setDay] = useState(first);
  const ok = /^\d{4}-\d{2}-\d{2}$/.test(day) && day >= first;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-sm" aria-describedby={undefined}>
        <DialogHeader><DialogTitle className="break-words">Snooze {what}</DialogTitle></DialogHeader>
        <form id="snooze-day" onSubmit={(e) => { e.preventDefault(); if (ok) { onPick(day); onClose(); } }}>
          <Label htmlFor="snooze-until" className="mb-1.5 text-[13px]">Until the morning of</Label>
          <Input id="snooze-until" type="date" min={first} value={day} onChange={(e) => setDay(e.target.value)} />
        </form>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" form="snooze-day" disabled={!ok}>Snooze</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
