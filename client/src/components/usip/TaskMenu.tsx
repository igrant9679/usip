/**
 * Snooze or delete a task, wherever one is listed (owner, 2027-01-02). Only
 * the Tasks page had both; a person's, a company's and a deal's page could
 * cancel one, This week could put it off, and Home and Calls neither.
 */
import { useState } from "react";
import { MoreHorizontal, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { DISMISSED_SUGGESTION_DAYS } from "@shared/taskStatus";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { confirmAction } from "@/components/usip/Common";
import { SnoozeDay, SnoozeItems, dayOf, taskWaits, dayWords, morningOf } from "@/components/usip/SnoozeItems";
import { invalidateTaskReads } from "@/lib/entityCache";
import { trpc } from "@/lib/trpc";

export type MenuTask = { id: number; title: string; source?: string | null };

/** What deleting one says first: it can't be undone, and an autopilot may make its own again. */
export const deleteQuestion = (t: MenuTask) => ({
  title: "Delete this task?",
  description: `"${t.title}" will be permanently deleted, also from your history. If the work was done, mark it done instead.${t.source === "ai" ? ` An autopilot suggested it and may suggest it again; cancel it instead to keep that from happening for up to ${DISMISSED_SUGGESTION_DAYS} days.` : ""}`,
  confirmLabel: "Delete",
  destructive: true as const,
});

export function useTaskPutAway() {
  const utils = trpc.useUtils();
  const snooze = trpc.tasks.snooze.useMutation({
    // Said here, not where it is pressed: the menu is gone by then.
    onSuccess: (_r, v) => { toast.success(`Snoozed until ${dayWords(dayOf(new Date(v.snoozedUntil)))}`); return invalidateTaskReads(utils); },
    onError: (e) => toast.error(e.message),
  });
  const remove = trpc.tasks.delete.useMutation({
    onSuccess: () => { toast.success("Task deleted"); return invalidateTaskReads(utils); },
    onError: (e) => toast.error(e.message),
  });
  return {
    snoozeTo: (t: MenuTask, day: string) => snooze.mutate({ id: t.id, snoozedUntil: morningOf(day) }),
    askDelete: (t: MenuTask) => confirmAction(deleteQuestion(t), () => remove.mutate({ id: t.id })),
  };
}

/** The two lines by themselves, for a "…" that holds more. */
export function TaskSnoozeItem({ task, onOwnDay }: { task: MenuTask; onOwnDay: () => void }) {
  const { snoozeTo } = useTaskPutAway();
  return <SnoozeItems waits={taskWaits()} onPick={(day) => snoozeTo(task, day)} onOwnDay={onOwnDay} />;
}

export function TaskDeleteItem({ task }: { task: MenuTask }) {
  const { askDelete } = useTaskPutAway();
  return <DropdownMenuItem className="text-destructive focus:text-destructive" onClick={() => askDelete(task)}><Trash2 className="mr-2 size-3.5" /> Delete task</DropdownMenuItem>;
}

export function TaskSnoozeDay({ task, onClose }: { task: MenuTask; onClose: () => void }) {
  const { snoozeTo } = useTaskPutAway();
  return <SnoozeDay what={`“${task.title}”`} onPick={(day) => snoozeTo(task, day)} onClose={onClose} />;
}

/** A whole "…" for a row that has no menu of its own; `children` are its other lines. A closed task has nothing to snooze. */
export function TaskMenu({ task, closed = false, children, className = "" }: { task: MenuTask; closed?: boolean; children?: React.ReactNode; className?: string }) {
  const [ownDay, setOwnDay] = useState(false);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" aria-label={`${closed ? "Delete" : "Snooze or delete"} “${task.title}”`} variant="ghost" size="icon" className={`tap size-7 shrink-0 ${className}`}><MoreHorizontal className="size-4" /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48">
          {!closed && <><TaskSnoozeItem task={task} onOwnDay={() => setOwnDay(true)} />{children}<DropdownMenuSeparator /></>}
          <TaskDeleteItem task={task} />
        </DropdownMenuContent>
      </DropdownMenu>
      {ownDay && <TaskSnoozeDay task={task} onClose={() => setOwnDay(false)} />}
    </>
  );
}
