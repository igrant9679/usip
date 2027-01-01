/**
 * businessBegins.ts — a campaign stands aside once business begins
 * (2027-01-01).
 *
 * A campaign never finds a customer, or anyone at a company with a deal open,
 * by itself (existingBusiness.ts). Nobody asked that again of the people it
 * had already: a rep started a deal with somebody, and the campaign went on
 * sending them, and their colleagues, the emails it writes to strangers.
 *
 * Asked at the moment a deal or a customer is made, by every path that makes
 * one, and only then. So whoever a person puts back afterwards, or adds
 * knowing of the deal, stays in.
 *
 * Nothing is lost: somebody the campaign was writing to is on hold and can be
 * resumed, and somebody it hadn't begun with can be restored under Rejections.
 */
import { and, eq, inArray } from "drizzle-orm";
import { areEngineLogs, opportunities, opportunityContactRoles, prospectQueue, prospects } from "../../../drizzle/schema";
import { affectedRowsOf } from "../../_core/claim";
import { stageIndexFor } from "../../_core/stageSemantics";
import type { getDb } from "../../db";
import { EXISTING_BUSINESS_REASON, businessOf, existingBusinessKind, type BusinessKind } from "./existingBusiness";
import { HELD_PREFIX, holdProspectSteps, stopProspectSteps } from "./stepHold";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

export type Begun =
  /** A deal, or only one person who was put on it. */
  | { deal: number; onlyContact?: number }
  /** The company that is a customer now. */
  | { customer: number };

/** In a campaign that hasn't written to them yet, and would once it may. */
const NOT_BEGUN = ["sourcing", "pending", "approved"] as const;

/** Which companies and people this is about, or null where there is no business: a deal that is closed already. */
async function aboutWhom(db: Db, workspaceId: number, begun: Begun): Promise<{ accounts: Map<number, BusinessKind>; contacts: Set<number> } | null> {
  if ("customer" in begun) return { accounts: new Map([[begun.customer, "customer"]]), contacts: new Set() };
  const [deal] = await db.select({ accountId: opportunities.accountId, stage: opportunities.stage }).from(opportunities)
    .where(and(eq(opportunities.id, begun.deal), eq(opportunities.workspaceId, workspaceId))).limit(1);
  if (!deal || (await stageIndexFor(db, workspaceId)).closedKeys().includes(deal.stage)) return null;
  if (begun.onlyContact) return { accounts: new Map(), contacts: new Set([begun.onlyContact]) };
  const on = await db.select({ id: opportunityContactRoles.contactId }).from(opportunityContactRoles)
    .where(and(eq(opportunityContactRoles.workspaceId, workspaceId), eq(opportunityContactRoles.opportunityId, begun.deal)));
  return { accounts: new Map(deal.accountId ? [[deal.accountId, "open_deal"]] : []), contacts: new Set(on.map((c) => c.id)) };
}

/**
 * Take the people this is about out of line, in every campaign. Returns how
 * many. Never throws: what began stands, whatever happens here.
 */
export async function stopCampaignsFor(db: Db, workspaceId: number, begun: Begun): Promise<number> {
  try {
    const whom = await aboutWhom(db, workspaceId, begun);
    if (!whom) return 0;
    const inLine = await db.select({
      id: prospectQueue.id, campaignId: prospectQueue.campaignId, status: prospectQueue.sequenceStatus,
      email: prospectQueue.email, linkedinUrl: prospectQueue.linkedinUrl, companyName: prospectQueue.companyName, companyDomain: prospectQueue.companyDomain,
      linkedContactId: prospectQueue.linkedContactId, accountId: prospects.accountId,
    }).from(prospectQueue)
      .leftJoin(prospects, and(eq(prospects.id, prospectQueue.personProspectId), eq(prospects.workspaceId, prospectQueue.workspaceId)))
      .where(and(eq(prospectQueue.workspaceId, workspaceId), inArray(prospectQueue.sequenceStatus, ["enrolled", ...NOT_BEGUN])));
    if (!inLine.length) return 0;
    const business = await businessOf(db, workspaceId, whom);
    const stopped = new Map<number, number>();
    for (const p of inLine) {
      const kind = existingBusinessKind(business, p);
      if (!kind || !(await takeOutOfLine(db, workspaceId, p, EXISTING_BUSINESS_REASON[kind]))) continue;
      stopped.set(p.campaignId, (stopped.get(p.campaignId) ?? 0) + 1);
    }
    const why = EXISTING_BUSINESS_REASON["customer" in begun ? "customer" : "open_deal"];
    for (const [campaignId, n] of stopped) {
      await db.insert(areEngineLogs).values({
        workspaceId, campaignId, phase: "business", level: "info",
        message: `${n} ${n === 1 ? "person gets" : "people get"} no more from this campaign: ${why.charAt(0).toLowerCase()}${why.slice(1)}. To go on with somebody, press Resume on the Sequences tab, or restore them under Rejections.`,
      });
    }
    return Array.from(stopped.values()).reduce((a, n) => a + n, 0);
  } catch (e) {
    console.error(`[businessBegins] campaigns were not stopped for ${JSON.stringify(begun)} in workspace ${workspaceId}:`, e);
    return 0;
  }
}

/** On hold where the campaign writes to them already, out of it where it hasn't begun. Only from the state they were read in. */
async function takeOutOfLine(db: Db, workspaceId: number, p: { id: number; status: typeof prospectQueue.$inferSelect["sequenceStatus"] }, reason: string): Promise<boolean> {
  const res = await db.update(prospectQueue)
    .set(p.status === "enrolled" ? { sequenceStatus: "paused" } : { sequenceStatus: "skipped", rejectedAt: new Date(), rejectionKind: "business", rejectionReason: reason })
    .where(and(eq(prospectQueue.id, p.id), eq(prospectQueue.workspaceId, workspaceId), eq(prospectQueue.sequenceStatus, p.status)));
  if (affectedRowsOf(res) !== 1) return false;
  if (p.status === "enrolled") await holdProspectSteps(db, workspaceId, p.id, `${HELD_PREFIX}${reason.charAt(0).toLowerCase()}${reason.slice(1)}`);
  else await stopProspectSteps(db, workspaceId, p.id, reason);
  return true;
}
