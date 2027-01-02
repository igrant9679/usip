/**
 * pageDeals.ts — the deals of a person, and a deal started from a person's or
 * a company's page (2027-01-01).
 *
 * A deal could be started on the Pipeline, by finding the company again in a
 * list, or from a meeting in the past. Somebody who said yes on the phone had
 * their page open, and nothing there led to a deal or said they were on one.
 */
import { and, desc, eq, inArray, isNotNull, or } from "drizzle-orm";
import { opportunities, opportunityContactRoles, prospectQueue } from "../../drizzle/schema";
import type { getDb } from "../db";
import { stageResolver } from "../_core/stageSemantics";
import { personForADeal } from "./dealWith";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
export type PageDeal = { id: number; name: string; stage: string; value: string; closed: boolean };

export type PersonsDeals = {
  theirs: PageDeal[]; atCompany: PageDeal[];
  /** What a new one would be with, as starting it settles that (dealWith). */
  company: { id: number | null; name: string } | null;
  /** They are among the contacts already. */
  isContact: boolean;
  /** What has to be added to them first. */
  lacks: string[];
};
export const NO_DEALS: PersonsDeals = { theirs: [], atCompany: [], company: null, isContact: false, lacks: [] };

/** The open deals at these companies, the newest first. */
export async function openDealsAt(db: Db, workspaceId: number, accountIds: number[]): Promise<Array<{ id: number; name: string; accountId: number }>> {
  if (!accountIds.length) return [];
  const rows = await db.select({ id: opportunities.id, name: opportunities.name, accountId: opportunities.accountId, stage: opportunities.stage, pipelineId: opportunities.pipelineId })
    .from(opportunities).where(and(eq(opportunities.workspaceId, workspaceId), inArray(opportunities.accountId, accountIds))).orderBy(desc(opportunities.id)).limit(100);
  const stages = await stageResolver(db, workspaceId);
  return rows.filter((d) => { const meta = stages.resolve(d.pipelineId ?? null, d.stage); return !meta.isWon && !meta.isLost; })
    .map(({ id, name, accountId }) => ({ id, name, accountId }));
}

/** The newest open deal this contact is on, or the one named, while it is open. Null when there is none. */
export async function openDealWith(db: Db, workspaceId: number, contactId: number, dealId?: number | null): Promise<number | null> {
  const on = await db.select({ id: opportunityContactRoles.opportunityId }).from(opportunityContactRoles)
    .where(and(eq(opportunityContactRoles.workspaceId, workspaceId), eq(opportunityContactRoles.contactId, contactId)));
  const ids = Array.from(new Set([...on.map((d) => d.id), dealId].filter((x): x is number => !!x)));
  if (!ids.length) return null;
  const rows = await db.select({ id: opportunities.id, stage: opportunities.stage, pipelineId: opportunities.pipelineId }).from(opportunities)
    .where(and(eq(opportunities.workspaceId, workspaceId), inArray(opportunities.id, ids))).orderBy(desc(opportunities.id)).limit(100);
  const stages = await stageResolver(db, workspaceId);
  return rows.find((d) => { const meta = stages.resolve(d.pipelineId ?? null, d.stage); return !meta.isWon && !meta.isLost; })?.id ?? null;
}

/** The deals this person is on, and the open ones at their company they aren't on. The newest first. */
export async function dealsOfPerson(db: Db, workspaceId: number, personId: number): Promise<PersonsDeals> {
  const who = await personForADeal(db, workspaceId, personId);
  if (!who) return NO_DEALS;
  const asContact = who.contacts;
  const around = { company: who.company ?? (who.named ? { id: null, name: who.named } : null), isContact: asContact.length > 0, lacks: who.lacks };
  const none = { theirs: [], atCompany: [], ...around };
  const [on, campaigns] = await Promise.all([
    asContact.length ? db.select({ id: opportunityContactRoles.opportunityId }).from(opportunityContactRoles)
      .where(and(eq(opportunityContactRoles.workspaceId, workspaceId), inArray(opportunityContactRoles.contactId, asContact.map((c) => c.id)))) : [],
    db.select({ id: prospectQueue.linkedOpportunityId }).from(prospectQueue)
      .where(and(eq(prospectQueue.workspaceId, workspaceId), eq(prospectQueue.personProspectId, personId), isNotNull(prospectQueue.linkedOpportunityId))),
  ]);
  const theirs = new Set([...on, ...campaigns].map((d) => d.id!));
  const companies = Array.from(new Set([who.company?.id, ...asContact.map((c) => c.accountId)].filter((x): x is number => !!x)));
  const which = [
    ...(theirs.size ? [inArray(opportunities.id, Array.from(theirs))] : []),
    ...(companies.length ? [inArray(opportunities.accountId, companies)] : []),
  ];
  if (!which.length) return none;
  const rows = await db.select({ id: opportunities.id, name: opportunities.name, stage: opportunities.stage, value: opportunities.value, pipelineId: opportunities.pipelineId })
    .from(opportunities).where(and(eq(opportunities.workspaceId, workspaceId), or(...which))).orderBy(desc(opportunities.id)).limit(100);
  const stages = await stageResolver(db, workspaceId);
  const deals = rows.map(({ pipelineId, ...d }) => {
    const meta = stages.resolve(pipelineId ?? null, d.stage);
    return { ...d, value: String(d.value ?? "0"), closed: meta.isWon || meta.isLost };
  });
  return { ...around, theirs: deals.filter((d) => theirs.has(d.id)), atCompany: deals.filter((d) => !theirs.has(d.id) && !d.closed) };
}
