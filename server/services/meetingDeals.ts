/**
 * meetingDeals.ts — the deal a meeting is about, and a deal started from one
 * (2027-01-01).
 *
 * A meeting knew its person and not their deal. So one workspace had agreed
 * meetings and no deal at all: nothing led from "It took place" to one. Its
 * minutes went on the person, where the deal never showed them.
 */
import { TRPCError } from "@trpc/server";
import { and, desc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { activities, areCampaigns, areExecutionQueue, contacts, leads, meetings, opportunities, opportunityContactRoles, prospectQueue, prospects } from "../../drizzle/schema";
import { bookedMeetingStatuses } from "@shared/meetingStatus";
import type { getDb } from "../db";
import { stageResolver } from "../_core/stageSemantics";
import { firstLiveAccount } from "./crmMatching";
import { companyBehind, personBehind, withContact, withNamed, withPerson, type DealWith } from "./dealWith";
import { dealsOfPerson, NO_DEALS, openDealsAt } from "./pageDeals";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
export type MeetingDeal = { id: number; name: string; stage: string; closed: boolean };
type MeetingRef = { id: number; relatedType: string | null; relatedId: number | null; contactEmail: string | null; scheduledAt: Date | null; createdAt: Date };

/** A meeting typed in by hand is linked to nobody and has only an address. */
const addressOf = (m: Pick<MeetingRef, "relatedId" | "contactEmail">) => (m.relatedId ? "" : (m.contactEmail ?? "").trim().toLowerCase());

/** Asked for 200 or more at once, MySQL guesses what the index saves instead of looking. */
const AT_ONCE = 150;
async function inParts<T, K>(ids: Iterable<K>, read: (part: K[]) => Promise<T[]>): Promise<T[]> {
  const all = Array.from(new Set(ids)), out: T[] = [];
  for (let i = 0; i < all.length; i += AT_ONCE) out.push(...await read(all.slice(i, i + AT_ONCE)));
  return out;
}
class Many { // one key, several values
  private m = new Map<number, Set<number>>();
  add(k: number | null, v: number | null) { if (k && v) (this.m.get(k) ?? this.m.set(k, new Set()).get(k)!).add(v); }
  of(k: number) { return Array.from(this.m.get(k) ?? []); }
  values() { return Array.from(this.m.values()).flatMap((s) => Array.from(s)); }
}

/**
 * The deal each of these meetings is about. Told by its record: the deal
 * itself, or the deals its person is on, its lead became or its company has.
 * Of several, the newest that was open at the meeting; else the first made
 * after it, which is what came of it. None when there is neither: a deal
 * closed before the meeting has nothing to do with it.
 */
export async function dealsOfMeetings(db: Db, workspaceId: number, rows: MeetingRef[]): Promise<Map<number, MeetingDeal>> {
  const out = new Map<number, MeetingDeal>();
  const idsOf = (type: string) => rows.filter((m) => m.relatedType === type && m.relatedId).map((m) => m.relatedId!);
  const ofPerson = new Many(), ofLead = new Many(), ofProspect = new Many(), ofContact = new Many(), ofAccount = new Many();
  const leadContact = new Many(), byAddress = new Map<string, number[]>();

  for (const l of await inParts(idsOf("lead"), (ids) => db.select({ id: leads.id, deal: leads.convertedOpportunityId, contact: leads.convertedContactId }).from(leads)
    .where(and(eq(leads.workspaceId, workspaceId), inArray(leads.id, ids))))) { ofLead.add(l.id, l.deal); leadContact.add(l.id, l.contact); }

  const people = idsOf("prospect");
  for (const c of await inParts(people, (ids) => db.select({ id: contacts.id, person: contacts.personProspectId }).from(contacts)
    .where(and(eq(contacts.workspaceId, workspaceId), inArray(contacts.personProspectId, ids))))) ofPerson.add(c.person, c.id);
  for (const p of await inParts(people, (ids) => db.select({ id: prospects.id, contact: prospects.linkedContactId }).from(prospects)
    .where(and(eq(prospects.workspaceId, workspaceId), inArray(prospects.id, ids), isNotNull(prospects.linkedContactId))))) ofPerson.add(p.id, p.contact);
  // A campaign's own deal for them.
  for (const q of await inParts(people, (ids) => db.select({ person: prospectQueue.personProspectId, deal: prospectQueue.linkedOpportunityId }).from(prospectQueue)
    .where(and(eq(prospectQueue.workspaceId, workspaceId), inArray(prospectQueue.personProspectId, ids), isNotNull(prospectQueue.linkedOpportunityId))))) ofProspect.add(q.person, q.deal);

  for (const c of await inParts(rows.map(addressOf).filter(Boolean), (part) => db.select({ id: contacts.id, email: contacts.email }).from(contacts)
    .where(and(eq(contacts.workspaceId, workspaceId), inArray(contacts.email, part))))) {
    const at = c.email!.trim().toLowerCase();
    byAddress.set(at, [...(byAddress.get(at) ?? []), c.id]);
  }

  for (const r of await inParts([...idsOf("contact"), ...ofPerson.values(), ...leadContact.values(), ...Array.from(byAddress.values()).flat()], (ids) => db.select({ contact: opportunityContactRoles.contactId, deal: opportunityContactRoles.opportunityId })
    .from(opportunityContactRoles).where(and(eq(opportunityContactRoles.workspaceId, workspaceId), inArray(opportunityContactRoles.contactId, ids))))) ofContact.add(r.contact, r.deal);
  for (const o of await inParts(idsOf("account"), (ids) => db.select({ id: opportunities.id, account: opportunities.accountId }).from(opportunities)
    .where(and(eq(opportunities.workspaceId, workspaceId), inArray(opportunities.accountId, ids))))) ofAccount.add(o.account, o.id);

  const found = (m: MeetingRef): number[] => {
    const id = m.relatedId;
    if (!id) return (byAddress.get(addressOf(m)) ?? []).flatMap((c) => ofContact.of(c));
    switch (m.relatedType) {
      case "opportunity": return [id];
      case "contact": return ofContact.of(id);
      case "account": return ofAccount.of(id);
      case "lead": return [...ofLead.of(id), ...leadContact.of(id).flatMap((c) => ofContact.of(c))];
      case "prospect": return [...ofProspect.of(id), ...ofPerson.of(id).flatMap((c) => ofContact.of(c))];
      default: return [];
    }
  };
  const byMeeting = rows.map((m) => [m, found(m)] as const).filter(([, ids]) => ids.length);
  if (!byMeeting.length) return out;
  const stages = await stageResolver(db, workspaceId);
  const deals = new Map((await inParts(byMeeting.flatMap(([, ids]) => ids), (ids) => db.select({
    id: opportunities.id, name: opportunities.name, stage: opportunities.stage, pipelineId: opportunities.pipelineId,
    createdAt: opportunities.createdAt, wonAt: opportunities.wonAt, lostAt: opportunities.lostAt,
  }).from(opportunities).where(and(eq(opportunities.workspaceId, workspaceId), inArray(opportunities.id, ids))))).map((d) => {
    const meta = stages.resolve(d.pipelineId ?? null, d.stage);
    const closed = meta.isWon || meta.isLost;
    return [d.id, { ...d, closed, closedAt: closed ? +new Date(d.wonAt ?? d.lostAt ?? d.createdAt) : Infinity, madeAt: +new Date(d.createdAt) }] as const;
  }));
  for (const [m, ids] of byMeeting) {
    const at = +new Date(m.scheduledAt ?? m.createdAt);
    const those = Array.from(new Set(ids)).flatMap((id) => deals.get(id) ?? []).sort((a, b) => b.madeAt - a.madeAt || b.id - a.id);
    const deal = m.relatedType === "opportunity" ? those[0]
      : those.find((d) => d.madeAt <= at && d.closedAt > at) ?? those.filter((d) => d.madeAt > at).at(-1);
    if (deal) out.set(m.id, { id: deal.id, name: deal.name, stage: deal.stage, closed: deal.closed });
  }
  return out;
}

/** The meetings about a deal, latest first: its own, and its people's that are about this deal and no other. */
export async function meetingsOfDeal(db: Db, workspaceId: number, opportunityId: number) {
  const on = (await db.select({ id: opportunityContactRoles.contactId }).from(opportunityContactRoles)
    .where(and(eq(opportunityContactRoles.workspaceId, workspaceId), eq(opportunityContactRoles.opportunityId, opportunityId)))).map((r) => r.id);
  const [asPeople, linked, queued, asLeads, [deal]] = await Promise.all([
    on.length ? db.select({ person: contacts.personProspectId, email: contacts.email }).from(contacts).where(and(eq(contacts.workspaceId, workspaceId), inArray(contacts.id, on))) : [],
    on.length ? db.select({ person: prospects.id }).from(prospects).where(and(eq(prospects.workspaceId, workspaceId), inArray(prospects.linkedContactId, on))) : [],
    db.select({ person: prospectQueue.personProspectId }).from(prospectQueue).where(and(eq(prospectQueue.workspaceId, workspaceId), eq(prospectQueue.linkedOpportunityId, opportunityId))),
    db.select({ id: leads.id }).from(leads).where(and(eq(leads.workspaceId, workspaceId),
      on.length ? or(eq(leads.convertedOpportunityId, opportunityId), inArray(leads.convertedContactId, on)) : eq(leads.convertedOpportunityId, opportunityId))),
    db.select({ accountId: opportunities.accountId }).from(opportunities).where(and(eq(opportunities.workspaceId, workspaceId), eq(opportunities.id, opportunityId))).limit(1),
  ]);
  if (!deal) return [];
  const people = Array.from(new Set([...asPeople, ...linked, ...queued].flatMap((p) => p.person ?? [])));
  const emails = asPeople.flatMap((p) => p.email?.trim().toLowerCase() || []);
  const about = (type: string, ids: number[]) => (ids.length ? [and(eq(meetings.relatedType, type), inArray(meetings.relatedId, ids))] : []);
  const rows = await db.select({
    id: meetings.id, title: meetings.title, status: meetings.status, scheduledAt: meetings.scheduledAt, createdAt: meetings.createdAt,
    contactName: meetings.contactName, meetingUrl: meetings.meetingUrl, contactEmail: meetings.contactEmail, minutes: meetings.minutes, relatedType: meetings.relatedType, relatedId: meetings.relatedId,
  }).from(meetings).where(and(
    eq(meetings.workspaceId, workspaceId),
    // Agreed or held. A proposal nobody answered is not a meeting yet.
    inArray(meetings.status, bookedMeetingStatuses()),
    or(...about("opportunity", [opportunityId]), ...about("contact", on), ...about("prospect", people), ...about("lead", asLeads.map((l) => l.id)), ...about("account", [deal.accountId]),
      ...(emails.length ? [and(isNull(meetings.relatedId), inArray(meetings.contactEmail, emails))] : [])),
  )).orderBy(desc(meetings.scheduledAt)).limit(50);
  const whose = await dealsOfMeetings(db, workspaceId, rows);
  return rows.filter((m) => whose.get(m.id)?.id === opportunityId).map(({ minutes, relatedType: _t, relatedId: _i, contactEmail: _e, ...m }) => ({
    ...m, hasMinutes: minutes != null, summary: String((minutes as { summary?: unknown } | null)?.summary ?? "").trim().slice(0, 400) || null,
  }));
}

/** Which of these leads have become nothing yet. */
export async function unconvertedLeads(db: Db, workspaceId: number, leadIds: number[]): Promise<Set<number>> {
  return new Set((await inParts(leadIds, (ids) => db.select({ id: leads.id }).from(leads)
    .where(and(eq(leads.workspaceId, workspaceId), inArray(leads.id, ids), isNull(leads.convertedContactId))))).map((l) => l.id));
}

/**
 * The minutes of this person's meetings that went on the deal. They are the
 * deal's news, and still what was said with this person (2027-01-01).
 */
export async function minutesOnTimeline(db: Db, workspaceId: number, relatedType: string, relatedId: number): Promise<Array<typeof activities.$inferSelect>> {
  if (!["contact", "prospect", "lead", "account"].includes(relatedType)) return [];
  const held = await db.select({ id: meetings.id, title: meetings.title, relatedType: meetings.relatedType, relatedId: meetings.relatedId, contactEmail: meetings.contactEmail, scheduledAt: meetings.scheduledAt, createdAt: meetings.createdAt })
    .from(meetings).where(and(eq(meetings.workspaceId, workspaceId), eq(meetings.relatedType, relatedType), eq(meetings.relatedId, relatedId), isNotNull(meetings.minutes)))
    .orderBy(desc(meetings.id)).limit(20);
  if (!held.length) return [];
  const deals = Array.from(new Set(Array.from((await dealsOfMeetings(db, workspaceId, held)).values()).map((d) => d.id)));
  if (!deals.length) return [];
  return db.select().from(activities).where(and(
    eq(activities.workspaceId, workspaceId), eq(activities.type, "meeting"), eq(activities.relatedType, "opportunity"), inArray(activities.relatedId, deals),
    inArray(activities.subject, held.map((m) => minutesSubject(m.title))),
  )).limit(20);
}
/** What saved minutes are filed as. */
export const minutesSubject = (title: string) => `Minutes: ${title}`;

/**
 * What the box that starts a deal from a meeting needs to know first: their
 * company, which it asked for though their page named it, and the deals open
 * there already, which the same box on that page shows. READ ONLY.
 */
export async function beforeADeal(db: Db, workspaceId: number, m: Pick<MeetingRef, "relatedType" | "relatedId" | "contactEmail">): Promise<{ company: string | null; open: Array<{ id: number; name: string }> }> {
  const by = m.relatedType === "contact" ? { contactId: m.relatedId } : { address: addressOf(m) };
  const personId = m.relatedType === "prospect" ? m.relatedId : await personBehind(db, workspaceId, by);
  const { company, theirs, atCompany } = personId ? await dealsOfPerson(db, workspaceId, personId) : NO_DEALS;
  const open = [...theirs.filter((d) => !d.closed), ...atCompany].map((d) => ({ id: d.id, name: d.name }));
  if (company) return { company: company.name, open };
  // A contact who isn't in People yet: the box asked for their company, and the
  // deal then went to the one on their record whatever was typed (2027-01-01).
  const at = m.relatedType === "account" ? await firstLiveAccount(db, workspaceId, [m.relatedId]) : await companyBehind(db, workspaceId, by);
  return at ? { company: at.name, open: (await openDealsAt(db, workspaceId, [at.id])).map((d) => ({ id: d.id, name: d.name })) } : { company: null, open };
}

/** The company and person a deal from this meeting is with (dealWith). */
export async function whoTheyMet(db: Db, workspaceId: number, userId: number, m: Pick<typeof meetings.$inferSelect, "relatedType" | "relatedId" | "contactEmail" | "contactName">, company: string): Promise<DealWith> {
  if (m.relatedType === "account" && m.relatedId) return { accountId: m.relatedId, contactId: null };
  if (m.relatedType === "contact" && m.relatedId) return withContact(db, workspaceId, userId, m.relatedId);
  if (m.relatedType === "prospect" && m.relatedId) return withPerson(db, workspaceId, userId, m.relatedId);
  if (m.relatedType === "lead" && m.relatedId) {
    const [l] = await db.select({ contact: leads.convertedContactId }).from(leads).where(and(eq(leads.workspaceId, workspaceId), eq(leads.id, m.relatedId))).limit(1);
    if (!l?.contact) throw new TRPCError({ code: "BAD_REQUEST", message: l ? "Convert this lead first: that makes its company, its person and the deal." : "This lead was deleted, so there is nobody to start a deal with. Start it on their company's page." });
    return withContact(db, workspaceId, userId, l.contact);
  }
  return withNamed(db, workspaceId, userId, m, company);
}

/**
 * The campaign a deal with this person counts for: the last one that wrote to
 * them. Of two they stood in, it went to the newest, which may have sent them
 * nothing (2027-01-01).
 */
async function campaignThatWrote(db: Db, workspaceId: number, personId: number): Promise<number | null> {
  const [sent] = await db.select({ id: areExecutionQueue.prospectQueueId }).from(areExecutionQueue)
    .innerJoin(prospectQueue, eq(prospectQueue.id, areExecutionQueue.prospectQueueId))
    .where(and(eq(prospectQueue.workspaceId, workspaceId), eq(prospectQueue.personProspectId, personId), eq(areExecutionQueue.status, "sent")))
    .orderBy(desc(areExecutionQueue.executedAt), desc(areExecutionQueue.id)).limit(1);
  return sent?.id ?? null;
}

/**
 * That campaign counts the deal, as it does one it opens itself, once. `orFound`:
 * a meeting with somebody no campaign wrote to is still the doing of the one
 * that found them, their latest.
 */
export async function creditTheCampaign(db: Db, workspaceId: number, m: { relatedType: string | null; relatedId: number | null }, deal: { id: number; contactId: number | null }, orFound = false): Promise<void> {
  if (m.relatedType !== "prospect" || !m.relatedId) return;
  const wrote = await campaignThatWrote(db, workspaceId, m.relatedId);
  if (!wrote && !orFound) return;
  const [q] = await db.select({ id: prospectQueue.id, campaignId: prospectQueue.campaignId, deal: prospectQueue.linkedOpportunityId, contact: prospectQueue.linkedContactId }).from(prospectQueue)
    .where(and(eq(prospectQueue.workspaceId, workspaceId), wrote ? eq(prospectQueue.id, wrote) : eq(prospectQueue.personProspectId, m.relatedId))).orderBy(desc(prospectQueue.id)).limit(1);
  if (!q || q.deal) return;
  await db.update(prospectQueue).set({ linkedOpportunityId: deal.id, ...(q.contact ? {} : { linkedContactId: deal.contactId }) })
    .where(and(eq(prospectQueue.workspaceId, workspaceId), eq(prospectQueue.id, q.id)));
  await db.update(opportunities).set({ campaignId: q.campaignId }).where(and(eq(opportunities.workspaceId, workspaceId), eq(opportunities.id, deal.id)));
  await db.update(areCampaigns).set({ opportunitiesCreated: sql`${areCampaigns.opportunitiesCreated} + 1` }).where(and(eq(areCampaigns.workspaceId, workspaceId), eq(areCampaigns.id, q.campaignId)));
}
