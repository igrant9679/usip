/**
 * sequenceClicks.ts — whether an "If clicked" step can ever hear of a click.
 *
 * 🔴 WHY (owner, 2026-12-26). Only a mailbox someone signed in to (Outlook,
 * say) reports clicks. One set up with its mail server's details or with
 * SendGrid reports none, and we leave its links as written on purpose
 * (openImage.ts). So "If clicked" sent everybody down No there, and only a
 * help page said so. The step now says it, from this answer.
 *
 * The mailbox is looked for in the order the send takes it
 * (routers/sequences sendClaimedDraft): the live campaign's sender, then the
 * rep's own mailbox, then the workspace's. A workspace mailbox never reports
 * clicks, but whoever presses Send by hand sends from their own first, so a
 * colleague with a signed-in mailbox makes it "some".
 */
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import type { ClickReporting } from "@shared/sequenceBranch";
import { senderPoolMembers, sendingAccounts, workspaceSettings } from "../../../drizzle/schema";
import type { getDb } from "../../db";
import { ownMailbox, sequenceCampaignSender } from "../mailboxChoice";
import { mailboxReportsOpens } from "./openImage";
import { trackingChoice } from "./trackingChoice";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Box = { provider: string | null; unipileAccountId: string | null };

/** The service that reports opens reports clicks too: they are one setting on the send. */
const reportsClicks = (box: Box) => mailboxReportsOpens(box);

const box = { provider: sendingAccounts.provider, unipileAccountId: sendingAccounts.unipileAccountId };

/** The switched-on mailboxes of the live campaign's sender; none when no campaign uses the sequence. */
async function campaignMailboxes(db: Db, workspaceId: number, sequenceId: number): Promise<Box[]> {
  const camp = await sequenceCampaignSender(db, workspaceId, sequenceId);
  if (!camp) return [];
  let ids: number[] = [];
  if (camp.senderType === "account" && camp.sendingAccountId) ids = [camp.sendingAccountId];
  else if (camp.senderType === "pool" && camp.senderPoolId) {
    const members = await db.select({ accountId: senderPoolMembers.accountId }).from(senderPoolMembers).where(eq(senderPoolMembers.poolId, camp.senderPoolId));
    ids = members.map((m) => m.accountId);
  }
  if (ids.length === 0) return [];
  return db.select(box).from(sendingAccounts)
    .where(and(eq(sendingAccounts.workspaceId, workspaceId), inArray(sendingAccounts.id, ids), eq(sendingAccounts.enabled, true)));
}

async function mailboxAnswer(db: Db, workspaceId: number, seq: { id: number; assignedToUserId: number | null; ownerUserId: number | null }): Promise<Exclude<ClickReporting, "off">> {
  const campaign = await campaignMailboxes(db, workspaceId, seq.id);
  if (campaign.length > 0) {
    const n = campaign.filter(reportsClicks).length;
    return n === 0 ? "none" : n === campaign.length ? "counted" : "some";
  }
  // The rep the sequence sends as (sequenceEngine: createdByUserId).
  const own = await ownMailbox(db, workspaceId, seq.assignedToUserId ?? seq.ownerUserId);
  if (own && reportsClicks(own)) return "counted";
  const signedIn = await db.select(box).from(sendingAccounts)
    .where(and(eq(sendingAccounts.workspaceId, workspaceId), eq(sendingAccounts.enabled, true), isNotNull(sendingAccounts.unipileAccountId)));
  return signedIn.some(reportsClicks) ? "some" : "none";
}

/** What this sequence's "If clicked" can know. The mailbox comes before the switch: turning it on changes nothing where no mailbox reports. */
export async function sequenceClickReporting(
  db: Db,
  workspaceId: number,
  seq: { id: number; assignedToUserId: number | null; ownerUserId: number | null },
): Promise<ClickReporting> {
  const answer = await mailboxAnswer(db, workspaceId, seq);
  if (answer === "none") return "none";
  const [settings] = await db
    .select({ emailOpenTracking: workspaceSettings.emailOpenTracking, emailClickTracking: workspaceSettings.emailClickTracking })
    .from(workspaceSettings).where(eq(workspaceSettings.workspaceId, workspaceId)).limit(1);
  const track = trackingChoice(settings);
  return track && track.links ? answer : "off";
}
