/**
 * questionTask.ts: a question stays open until it has its answer (2027-01-02).
 *
 * A reply that asks something got a task "Answer X's question", and the same
 * step marked the reply handled. It left "Need an answer" that second, and the
 * answer the AI had drafted no longer stood in it, so whoever took the task had
 * neither. The reply waits now. Its task names it (tasks.autoSource), so the
 * two close together: answering or marking the reply handled finishes the task,
 * and ticking the task off takes the reply from the list.
 */
import { and, eq, inArray, isNull } from "drizzle-orm";
import { emailReplies, tasks, unipileMessages } from "../../drizzle/schema";
import type { getDb } from "../db";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

export const QUESTION_CLASS = "follow_up_question";

/** Where somebody asked: an email reply, or a LinkedIn (or other chat) message. */
export type AskedIn = "reply" | "message";

/** What the task carries in tasks.autoSource. The client reads it in lib/taskRecord.ts taskReplyHref. */
export const askedRef = (where: AskedIn, id: number) => `${where}:${id}`;
function askedFrom(ref: string | null | undefined): { where: AskedIn; id: number } | null {
  const m = /^(reply|message):(\d+)$/.exec(ref ?? "");
  return m ? { where: m[1] as AskedIn, id: Number(m[2]) } : null;
}

/** A task that still waits to be done. */
const WAITING = ["open", "in_progress", "snoozed"] as const;

/** Is somebody already asked to answer this one? */
export async function hasAnswerTask(db: Db, workspaceId: number, where: AskedIn, id: number): Promise<boolean> {
  const [t] = await db.select({ id: tasks.id }).from(tasks)
    .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.source, "ai"), inArray(tasks.status, [...WAITING]), eq(tasks.autoSource, askedRef(where, id)))).limit(1);
  return !!t;
}

/** These were answered, or marked handled: the tasks to answer them are done. A failure must not undo the answer, so it is only logged. */
export async function finishAnswerTasks(db: Db, workspaceId: number, where: AskedIn, ids: number[]): Promise<void> {
  if (!ids.length) return;
  try {
    await db.update(tasks).set({ status: "done", completedAt: new Date(), snoozedUntil: null } as never)
      .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.source, "ai"), inArray(tasks.status, [...WAITING]), inArray(tasks.autoSource, ids.map((id) => askedRef(where, id)))));
  } catch (e) {
    console.error("[questionTask] finishing the task of an answered question failed:", (e as Error)?.message ?? e);
  }
}

/**
 * Called before a task's status changes. Done: the question it was about is
 * dealt with. Opened again after it was done: the question waits again, with its
 * draft. A cancelled task answers nobody, so its question goes on waiting.
 */
export async function questionFollowsTask(db: Db, workspaceId: number, taskId: number, to: "open" | "done" | "cancelled"): Promise<void> {
  if (to === "cancelled") return;
  try {
    const [t] = await db.select({ status: tasks.status, ref: tasks.autoSource }).from(tasks)
      .where(and(eq(tasks.id, taskId), eq(tasks.workspaceId, workspaceId))).limit(1);
    const asked = askedFrom(t?.ref);
    if (!t || !asked || (to === "open" && t.status !== "done")) return;
    const now = new Date();
    if (asked.where === "message") {
      if (to === "done") await db.update(unipileMessages).set({ handledAt: now, readAt: now } as never).where(and(eq(unipileMessages.id, asked.id), eq(unipileMessages.workspaceId, workspaceId), isNull(unipileMessages.handledAt)));
      else await db.update(unipileMessages).set({ handledAt: null } as never).where(and(eq(unipileMessages.id, asked.id), eq(unipileMessages.workspaceId, workspaceId), eq(unipileMessages.replyClass, QUESTION_CLASS)));
    } else if (to === "done") {
      await db.update(emailReplies).set({ handledAt: now, handledBy: "user", readAt: now } as never).where(and(eq(emailReplies.id, asked.id), eq(emailReplies.workspaceId, workspaceId), isNull(emailReplies.handledAt)));
    } else {
      await db.update(emailReplies).set({ handledAt: null, handledBy: null } as never).where(and(eq(emailReplies.id, asked.id), eq(emailReplies.workspaceId, workspaceId), eq(emailReplies.replyClass, QUESTION_CLASS)));
    }
  } catch (e) {
    console.error(`[questionTask] the question of task ${taskId} did not follow it:`, (e as Error)?.message ?? e);
  }
}

/** Somebody here wrote in this chat: what they were asked in it has its answer. */
export async function markChatAnswered(db: Db, workspaceId: number, chatId: string): Promise<void> {
  const asked = and(eq(unipileMessages.chatId, chatId), eq(unipileMessages.direction, "inbound"), eq(unipileMessages.replyClass, QUESTION_CLASS), isNull(unipileMessages.handledAt));
  const ids = (await db.select({ id: unipileMessages.id }).from(unipileMessages).where(and(eq(unipileMessages.workspaceId, workspaceId), asked))).map((m) => m.id);
  if (!ids.length) return;
  const now = new Date();
  await db.update(unipileMessages).set({ handledAt: now, readAt: now } as never).where(and(eq(unipileMessages.workspaceId, workspaceId), inArray(unipileMessages.id, ids)));
  await finishAnswerTasks(db, workspaceId, "message", ids);
}
