/**
 * pageDeals.ts — the deals of a person, and a deal started from a person's or
 * a company's page (2027-01-01).
 *
 * A deal could be started on the Pipeline, by finding the company again in a
 * list, or from a meeting in the past. Somebody who said yes on the phone had
 * their page open, and nothing there led to a deal or said they were on one.
 */
import { TRPCError } from "@trpc/server";
import { and, desc, eq, inArray, isNotNull, or } from "drizzle-orm";
import { areExecutionQueue, contacts, opportunities, opportunityContactRoles, prospectQueue, prospects } from "../../drizzle/schema";
import type { getDb } from "../db";
import { stageResolver } from "../_core/stageSemantics";
import { findAccount } from "./crmMatching";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
export type PageDeal = { id: number; name: string; stage: string; value: string; closed: boolean };

/** The deals this person is on, and the open ones at their company they aren't on. The newest first. */
export async function dealsOfPerson(db: Db, workspaceId: number, personId: number): Promise<{ theirs: PageDeal[]; atCompany: PageDeal[] }> {
  const none = { theirs: [], atCompany: [] };
  const [p] = await db.select({ accountId: prospects.accountId, contact: prospects.linkedContactId, company: prospects.company, domain: prospects.companyDomain }).from(prospects)
    .where(and(eq(prospects.workspaceId, workspaceId), eq(prospects.id, personId))).limit(1);
  if (!p) return none;
  const asContact = await db.select({ id: contacts.id, accountId: contacts.accountId }).from(contacts)
    .where(and(eq(contacts.workspaceId, workspaceId), p.contact ? or(eq(contacts.personProspectId, personId), eq(contacts.id, p.contact)) : eq(contacts.personProspectId, personId)));
  const [on, campaigns] = await Promise.all([
    asContact.length ? db.select({ id: opportunityContactRoles.opportunityId }).from(opportunityContactRoles)
      .where(and(eq(opportunityContactRoles.workspaceId, workspaceId), inArray(opportunityContactRoles.contactId, asContact.map((c) => c.id)))) : [],
    db.select({ id: prospectQueue.linkedOpportunityId }).from(prospectQueue)
      .where(and(eq(prospectQueue.workspaceId, workspaceId), eq(prospectQueue.personProspectId, personId), isNotNull(prospectQueue.linkedOpportunityId))),
  ]);
  const theirs = new Set([...on, ...campaigns].map((d) => d.id!));
  const linked = [p.accountId, ...asContact.map((c) => c.accountId)].filter((x): x is number => !!x);
  // Somebody not linked to a company yet is matched to one as starting the deal would.
  const named = linked.length ? null : await findAccount(db, workspaceId, { companyName: (p.company ?? "").trim() || p.domain, companyDomain: p.domain });
  const companies = Array.from(new Set(named ? [named] : linked));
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
  return { theirs: deals.filter((d) => theirs.has(d.id)), atCompany: deals.filter((d) => !theirs.has(d.id) && !d.closed) };
}

/** Has a campaign written to this person? Only then is a deal with them the campaign's too. */
export async function aCampaignWroteTo(db: Db, workspaceId: number, personId: number): Promise<boolean> {
  const [sent] = await db.select({ id: areExecutionQueue.id }).from(areExecutionQueue)
    .innerJoin(prospectQueue, eq(prospectQueue.id, areExecutionQueue.prospectQueueId))
    .where(and(eq(prospectQueue.workspaceId, workspaceId), eq(prospectQueue.personProspectId, personId), eq(areExecutionQueue.status, "sent"))).limit(1);
  return !!sent;
}

/** A person picked from a company's list has to be at that company once they are a contact. */
export function atThisCompany(accountId: number | undefined, found: { accountId: number }): void {
  if (accountId && found.accountId !== accountId) throw new TRPCError({ code: "BAD_REQUEST", message: "That person is at another company in your contacts. Start the deal from their own page, or leave the person empty." });
}
