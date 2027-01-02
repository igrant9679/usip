/**
 * replyDeal.ts — the deal an answer belongs to (owner, 2027-01-01: whoever
 * answers with interest moves into the sale).
 *
 * Somebody wrote "yes, let's talk" and the Inbox offered a meeting and a reply.
 * The deal meant finding their page, and nothing said there was one already.
 */
import { and, eq } from "drizzle-orm";
import { emailReplies, prospectQueue, prospects } from "../../drizzle/schema";
import { printableName } from "@shared/fieldHygiene";
import type { getDb } from "../db";
import { personBehind } from "./dealWith";
import { dealsOfPerson, type PersonsDeals } from "./pageDeals";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

/** Whoever wrote it, in People: as it was matched on arrival, by the campaign it answers, or by their contact or address. */
async function writerOf(db: Db, workspaceId: number, r: { prospectId: number | null; prospectQueueId: number | null; contactId: number | null; fromEmail: string }): Promise<number | null> {
  if (r.prospectId) return r.prospectId;
  if (r.prospectQueueId) {
    const [q] = await db.select({ id: prospectQueue.personProspectId }).from(prospectQueue)
      .where(and(eq(prospectQueue.workspaceId, workspaceId), eq(prospectQueue.id, r.prospectQueueId))).limit(1);
    if (q?.id) return q.id;
  }
  return personBehind(db, workspaceId, { contactId: r.contactId, address: r.fromEmail });
}

/** Their deals, and who a new one would be with. Null where nobody in People wrote it. */
export async function dealOfReply(db: Db, workspaceId: number, replyId: number): Promise<(PersonsDeals & { person: { id: number; name: string } }) | null> {
  const [r] = await db.select({ prospectId: emailReplies.prospectId, prospectQueueId: emailReplies.prospectQueueId, contactId: emailReplies.contactId, fromEmail: emailReplies.fromEmail }).from(emailReplies)
    .where(and(eq(emailReplies.id, replyId), eq(emailReplies.workspaceId, workspaceId))).limit(1);
  const id = r ? await writerOf(db, workspaceId, r) : null;
  if (!id) return null;
  const [p] = await db.select({ firstName: prospects.firstName, lastName: prospects.lastName, email: prospects.email }).from(prospects)
    .where(and(eq(prospects.id, id), eq(prospects.workspaceId, workspaceId))).limit(1);
  if (!p) return null;
  return { ...(await dealsOfPerson(db, workspaceId, id)), person: { id, name: printableName(p.firstName, p.lastName) || p.email || r.fromEmail } };
}
