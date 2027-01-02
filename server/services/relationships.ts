/**
 * relationships.ts — every live relationship with its health, the weakest
 * first (owner, 2027-01-01: relationships tracked in one view).
 *
 * A company's page said how its relationship was doing and the Inbox listed
 * deals gone quiet; nobody could see all of them at once, and a customer
 * nobody had called in months stood nowhere. READ ONLY, without AI: the score
 * is the one on the company's page (relationshipHealth.ts).
 *
 * Live is a company with an open deal, a customer who hasn't left, one that
 * answered us with interest or a question, or one we met, in 90 days.
 */
import { and, desc, eq, gte, inArray, isNotNull, ne, or } from "drizzle-orm";
import { accounts, contacts, customers, emailReplies, meetings } from "../../drizzle/schema";
import type { getDb } from "../db";
import { heldMeetingStatuses } from "@shared/meetingStatus";
import { NEW_DEAL_DAYS, type Health } from "@shared/relationshipHealth";
import { attachableAccount } from "./crmMatching";
import { checkInsAway, type CheckInHold } from "./checkInHolds";
import { accountsWithOpenDeals, healthForAccounts } from "./relationshipHealth";
import { genuineReplyScope } from "./replyScope";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
const DAY = 86_400_000;
/** How long an answer or a meeting keeps a company here with no deal and no contract. */
export const LIVE_DAYS = 90;
/** As many as the score is worked out for at once. */
export const MOST = 300;

export type Relationship = {
  accountId: number; name: string; score: number;
  /** "new" where nobody has been in touch yet, with nothing overdue about it. */
  band: Health["band"] | "new";
  daysSinceTouch: number | null;
  customer: boolean;
  deal: { id: number; name: string; stage: string } | null;
  ownerUserId: number | null;
  /** What else costs it points, beside how long ago it was (`daysSinceTouch`), the worst first. */
  reasons: string[];
  /** The one thing to do, and which part of the score it mends. */
  next: { key: string; text: string } | null;
  /** Somebody snoozed or deleted its check-in: it waits under "Put away". */
  away: CheckInHold | null;
};
export type Relationships = { rows: Relationship[]; /** Live ones beyond the most that are scored. */ more: number };

export async function liveRelationships(db: Db, workspaceId: number, userId: number | null, now = Date.now()): Promise<Relationships> {
  const since = new Date(now - LIVE_DAYS * DAY);
  const [selling, clients, answered, met] = await Promise.all([
    accountsWithOpenDeals(db, workspaceId, 1000),
    db.select({ accountId: customers.accountId, cmUserId: customers.cmUserId }).from(customers)
      .where(and(eq(customers.workspaceId, workspaceId), ne(customers.renewalStage, "churned"))).orderBy(desc(customers.id)).limit(1000),
    db.select({ accountId: emailReplies.accountId, contactId: emailReplies.contactId }).from(emailReplies)
      .where(and(eq(emailReplies.workspaceId, workspaceId), gte(emailReplies.receivedAt, since), genuineReplyScope(), inArray(emailReplies.replyClass, ["willing_to_meet", "follow_up_question"]),
        or(isNotNull(emailReplies.accountId), isNotNull(emailReplies.contactId)))).orderBy(desc(emailReplies.receivedAt)).limit(1000),
    db.select({ type: meetings.relatedType, id: meetings.relatedId, at: meetings.scheduledAt }).from(meetings)
      .where(and(eq(meetings.workspaceId, workspaceId), gte(meetings.scheduledAt, since), inArray(meetings.status, heldMeetingStatuses()), inArray(meetings.relatedType, ["account", "contact"])))
      .orderBy(desc(meetings.scheduledAt)).limit(1000),
  ]);
  const talked = met.filter((m) => m.at && new Date(m.at).getTime() <= now);
  const people = Array.from(new Set([...answered.filter((r) => !r.accountId).map((r) => r.contactId!), ...talked.filter((m) => m.type === "contact").map((m) => m.id!)]));
  const at = new Map<number, number | null>();
  for (let i = 0; i < people.length; i += 150)
    for (const c of await db.select({ id: contacts.id, accountId: contacts.accountId }).from(contacts).where(and(eq(contacts.workspaceId, workspaceId), inArray(contacts.id, people.slice(i, i + 150))))) at.set(c.id, c.accountId);
  const managerOf = new Map(clients.map((c) => [c.accountId, c.cmUserId]));
  const wanted = Array.from(new Set([
    ...selling, ...clients.map((c) => c.accountId),
    ...answered.map((r) => r.accountId ?? at.get(r.contactId!)), ...talked.map((m) => m.type === "account" ? m.id : at.get(m.id!)),
  ].filter((id): id is number => !!id)));
  // An archived company is nobody's to look after.
  const ownerOf = new Map<number, number | null>();
  for (let i = 0; i < wanted.length; i += 150)
    for (const a of await db.select({ id: accounts.id, ownerUserId: accounts.ownerUserId }).from(accounts).where(and(attachableAccount(workspaceId), inArray(accounts.id, wanted.slice(i, i + 150))))) ownerOf.set(a.id, a.ownerUserId);
  const live = wanted.filter((id) => ownerOf.has(id));
  const rows: Relationship[] = [];
  const scored = await healthForAccounts(db, workspaceId, live.slice(0, MOST), now);
  const away = await checkInsAway(db, workspaceId, scored, now);
  for (const h of scored) {
    const customer = managerOf.has(h.accountId);
    // Whose: the deal's owner, else whoever looks after the customer, else the company's own.
    const ownerUserId = h.deal?.ownerUserId ?? managerOf.get(h.accountId) ?? ownerOf.get(h.accountId) ?? null;
    if (userId !== null && ownerUserId !== userId) continue;
    const isNew = h.daysSinceTouch === null && (h.inputs.openDealDaysInStage ?? 0) < NEW_DEAL_DAYS && !customer;
    const lost = h.parts.filter((p) => p.reason && p.nextStep && p.points < p.max).sort((a, b) => (b.max - b.points) - (a.max - a.points));
    rows.push({
      accountId: h.accountId, name: h.accountName, score: h.score, band: isNew ? "new" : h.band, daysSinceTouch: h.daysSinceTouch, customer, ownerUserId,
      deal: h.deal && { id: h.deal.id, name: h.deal.name, stage: h.deal.stage },
      reasons: lost.filter((p) => p.key !== "recency").slice(0, 3).map((p) => p.reason!), next: lost[0] ? { key: lost[0].key, text: lost[0].nextStep! } : null,
      away: away.get(h.accountId) ?? null,
    });
  }
  const order = (r: Relationship) => (r.band === "new" ? 1000 : r.score);
  rows.sort((a, b) => order(a) - order(b) || (b.daysSinceTouch ?? 9999) - (a.daysSinceTouch ?? 9999) || a.name.localeCompare(b.name));
  return { rows, more: Math.max(0, live.length - MOST) };
}
