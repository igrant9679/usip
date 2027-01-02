/**
 * dealProduct.ts — which of the workspace's products a deal is about (owner,
 * 2027-01-01).
 *
 * A deal named a company and an amount, so a company selling two things had
 * one pile of deals. What a new one is about is known before it is made: the
 * campaign that wrote to them sells something, or their sequence, or the form
 * they filled in. Nothing to say so leaves it empty, never guessed.
 */
import { and, desc, eq } from "drizzle-orm";
import { areExecutionQueue, prospectQueue } from "../../drizzle/schema";
import type { getDb } from "../db";
import { personBehind } from "./dealWith";
import { recipientRefByEmail, refFromRelated, soldTo } from "./research/recipient";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

/**
 * The campaign a deal with this person counts for: the last one that wrote to
 * them. Of two they stood in, it went to the newest, which may have sent them
 * nothing (2027-01-01).
 */
export async function campaignThatWrote(db: Db, workspaceId: number, personId: number): Promise<number | null> {
  const [sent] = await db.select({ id: areExecutionQueue.prospectQueueId }).from(areExecutionQueue)
    .innerJoin(prospectQueue, eq(prospectQueue.id, areExecutionQueue.prospectQueueId))
    .where(and(eq(prospectQueue.workspaceId, workspaceId), eq(prospectQueue.personProspectId, personId), eq(areExecutionQueue.status, "sent")))
    .orderBy(desc(areExecutionQueue.executedAt), desc(areExecutionQueue.id)).limit(1);
  return sent?.id ?? null;
}

/**
 * What a deal with them would be about: what the campaign it counts for
 * sells, else what their sequence or the way they came in does. Null when
 * nothing says, or on a failed lookup: less is known, and the deal is made.
 */
export async function dealIsAbout(db: Db, workspaceId: number, who: { relatedType: string | null; relatedId: number | null; contactEmail?: string | null }): Promise<number | null> {
  try {
    const ref = who.relatedId ? refFromRelated(who.relatedType, who.relatedId) : await recipientRefByEmail(workspaceId, who.contactEmail);
    const person = ref.prospectId ?? (ref.contactId ? await personBehind(db, workspaceId, { contactId: ref.contactId }) : null);
    const wrote = person ? await campaignThatWrote(db, workspaceId, person) : null;
    return await soldTo(workspaceId, { ...ref, prospectId: person, prospectQueueId: wrote ?? ref.prospectQueueId });
  } catch (e) {
    console.error("[deals] what a new one is about:", (e as Error).message);
    return null;
  }
}
