/**
 * What an AI helper is shown of a chat so far: its last messages, oldest first.
 *
 * Both helpers asked for the FIRST so many (ordered by time, then cut), so in a
 * chat longer than that they went on rereading how it began and had never seen
 * the last answer, which is what the next question is about (2027-01-01).
 */
import { desc, eq } from "drizzle-orm";
import { aiHelpMessages } from "../../drizzle/schema";
import type { getDb } from "../db";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
export type ChatTurn = { role: "user" | "assistant"; content: string };

/** `cut`: there is more above these. By id: two messages of one second have no order in time. */
export async function lastMessages(db: Db, conversationId: number, most: number): Promise<{ turns: ChatTurn[]; cut: boolean }> {
  const rows = await db.select({ role: aiHelpMessages.role, body: aiHelpMessages.body }).from(aiHelpMessages)
    .where(eq(aiHelpMessages.conversationId, conversationId))
    .orderBy(desc(aiHelpMessages.id)).limit(most + 1);
  const turns = rows.slice(0, most).reverse().map((m) => ({ role: m.role, content: m.body }));
  // An answer whose question was cut off says nothing, and some models refuse a chat that opens with one.
  while (turns[0]?.role === "assistant") turns.shift();
  return { turns, cut: rows.length > most };
}

/** Said to the helper where the beginning is missing, so it asks instead of guessing. */
export const CHAT_CUT = "This is a long chat and you see only its last part. If the user means something from before it, say you can't see that far back and ask them to say it again.";
