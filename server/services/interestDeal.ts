/**
 * interestDeal.ts — an answer that shows interest starts the deal (owner,
 * 2027-01-01: whoever answers with interest moves into the sale).
 *
 * Off until an admin switches it on. It makes what "Start a deal" beside the
 * answer makes, through the same procedure, for the same people. Where a deal
 * is open already, theirs or their company's, or something is missing for one,
 * it is left to a person, who reads that beside the answer.
 */
import { and, eq } from "drizzle-orm";
import { areCampaigns, workspaceSettings } from "../../drizzle/schema";
import type { getDb } from "../db";
import { recordOwnerOrNotifyUser } from "../_core/activeMembers";
import { inviteAnswerOf } from "./inviteAnswers";
import { callerContextFor } from "./jobs/runner";
import { notifyIfEnabled } from "./policyNotify";
import { dealOfReply } from "./replyDeal";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Answer = { id: number; draftId?: number | null; campaignId?: number | null; userId?: number | null; receivedAt: Date | string; subject?: string | null; bodyText?: string | null; bodyHtml?: string | null };

/** Older than this, a person looks first: switching it on makes no deals of last spring's mail. */
const STILL_WARM_MS = 30 * 86_400_000;

/** The deal this answer started, or null where it starts none. Called once per answer, when it has been sorted for the first time. */
export async function dealFromInterest(db: Db, workspaceId: number, reply: Answer, replyClass: string): Promise<number | null> {
  // Only to our outreach, and in words: a calendar's "accepted" is a booked meeting, which has its own switch.
  if (replyClass !== "willing_to_meet" || !(reply.draftId || reply.campaignId) || inviteAnswerOf(reply)) return null;
  if (Date.now() - new Date(reply.receivedAt).getTime() > STILL_WARM_MS) return null;
  const [s] = await db.select({ on: workspaceSettings.replyStartsDeal }).from(workspaceSettings).where(eq(workspaceSettings.workspaceId, workspaceId)).limit(1);
  if (!s?.on) return null;
  const known = await dealOfReply(db, workspaceId, reply.id);
  if (!known || known.lacks.length || known.atCompany.length || known.theirs.some((d) => !d.closed)) return null;
  // Whoever runs the campaign they answer, as for its other deals; else whose mailbox it came to.
  const [c] = reply.campaignId ? await db.select({ owner: areCampaigns.ownerUserId }).from(areCampaigns)
    .where(and(eq(areCampaigns.id, reply.campaignId), eq(areCampaigns.workspaceId, workspaceId))).limit(1) : [];
  const userId = await recordOwnerOrNotifyUser(workspaceId, c?.owner ?? reply.userId);
  if (!userId) return null;
  const { appRouter } = await import("../routers");
  const { person, company } = known;
  const made = await appRouter.createCaller((await callerContextFor({ workspaceId, userId })) as never)
    .opportunities.start({ person: { kind: "prospect", id: person.id }, name: (company?.name ?? person.name).slice(0, 200) });
  await notifyIfEnabled({
    workspaceId, userId, event: "dealMoved", kind: "system", relatedType: "opportunity", relatedId: made.id,
    title: `${person.name} answered with interest: a deal has started`.slice(0, 240),
    body: "It is in the first stage of your pipeline. Delete it if this isn't one.",
  });
  return made.id;
}
