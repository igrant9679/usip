/**
 * The clean-up list (MissionForge review section 5, step 6): companies with
 * no owner or no people, and open deals with no owner or no next step. An
 * owner who has left the workspace counts as no owner. Duplicates and merges
 * already live on the Data Health page; this is the other half.
 */
import { and, eq, isNull } from "drizzle-orm";
import { accounts, contacts, opportunities, workspaceMembers } from "../../drizzle/schema";
import type { getDb } from "../db";
import { stageIndexFor } from "../_core/stageSemantics";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
export const MISSING_LIST_CAP = 25;

type Item = { id: number; name: string };
export type MissingBasics = {
  companiesNoOwner: { count: number; items: Item[] };
  companiesNoPeople: { count: number; items: Item[] };
  dealsNoOwner: { count: number; items: Item[] };
  dealsNoNextStep: { count: number; items: Item[] };
};

export async function missingBasics(db: Db, workspaceId: number): Promise<MissingBasics> {
  const [members, companies, people, deals, stages] = await Promise.all([
    db.select({ userId: workspaceMembers.userId }).from(workspaceMembers).where(and(eq(workspaceMembers.workspaceId, workspaceId), isNull(workspaceMembers.deactivatedAt))),
    db.select({ id: accounts.id, name: accounts.name, ownerUserId: accounts.ownerUserId }).from(accounts).where(and(eq(accounts.workspaceId, workspaceId), isNull(accounts.archivedAt))).limit(20000),
    db.select({ accountId: contacts.accountId }).from(contacts).where(eq(contacts.workspaceId, workspaceId)).limit(100000),
    db.select({ id: opportunities.id, name: opportunities.name, ownerUserId: opportunities.ownerUserId, nextStep: opportunities.nextStep, stage: opportunities.stage })
      .from(opportunities).where(eq(opportunities.workspaceId, workspaceId)).limit(20000),
    stageIndexFor(db, workspaceId),
  ]);
  const active = new Set(members.map((m) => m.userId));
  const withPeople = new Set(people.map((p) => p.accountId).filter((x): x is number => x != null));
  const noOwner = (uid: number | null) => uid == null || !active.has(uid);
  const list = (rows: Array<{ id: number; name: string | null }>) => ({
    count: rows.length,
    items: rows.slice(0, MISSING_LIST_CAP).map((r) => ({ id: r.id, name: r.name || `#${r.id}` })),
  });
  const open = deals.filter((d) => !stages.isClosed(d.stage));
  return {
    companiesNoOwner: list(companies.filter((c) => noOwner(c.ownerUserId))),
    companiesNoPeople: list(companies.filter((c) => !withPeople.has(c.id))),
    dealsNoOwner: list(open.filter((d) => noOwner(d.ownerUserId))),
    dealsNoNextStep: list(open.filter((d) => !String(d.nextStep ?? "").trim())),
  };
}
