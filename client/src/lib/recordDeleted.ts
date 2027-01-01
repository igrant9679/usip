/**
 * Say that a record is deleted, and what went with it (@shared/recordDelete).
 * The tasks and sequences it was in are read again wherever they are shown.
 */
import { toast } from "sonner";
import type { trpc } from "@/lib/trpc";
import { invalidateTaskReads } from "@/lib/entityCache";
import { invalidateEnrollmentReads } from "@/lib/enrollmentCache";
import { withLetGo, type LetGo } from "@shared/recordDelete";

export function recordDeleted(utils: ReturnType<typeof trpc.useUtils>, said: string, r: LetGo): void {
  toast.success(withLetGo(said, r));
  if (r.tasksCancelled) void invalidateTaskReads(utils);
  if (r.sequencesStopped) invalidateEnrollmentReads(utils);
}
