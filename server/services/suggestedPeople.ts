/**
 * suggestedPeople.ts — Home's "People to reach out to": the best fits nobody
 * is working on yet, then the newest people without a fit score.
 *
 * The card was called "Suggested leads" and listed the five newest rows of
 * People, whoever they were: in a campaign already, without an address, or
 * opted out (2026-12-31). READ ONLY: it puts nobody in anything.
 *
 * Someone is suggested when they have an address marked valid and pass the
 * screen every playbook uses (stop lists, archived or set aside, "do not
 * contact now" companies), and nobody has begun: they are not saved as a lead
 * or contact (linked or under the same address), have never been in a campaign
 * or sequence (someone a campaign screened out stays out), have no task that is
 * open or done, no meeting whatever became of it, and no call, meeting or email
 * on their timeline, and have had no email from Velocity or a connected mailbox,
 * nor sent one, at any address they have had (services/formerAddresses.ts).
 */
import { and, count, desc, eq, inArray, isNotNull, isNull, ne, type SQL } from "drizzle-orm";
import { activities, contacts, emailLog, emailReplies, enrollments, leads, meetings, prospectQueue, prospects, scoreResults, tasks } from "../../drizzle/schema";
import type { getDb } from "../db";
import { normalizeSuppressionEmail } from "../unsubscribe";
import { repairNamePair } from "./enrichment/personName";
import { formerAddresses, thatArrived } from "./formerAddresses";
import { peopleFilterConditions, type PeopleFilter } from "./peopleFilter";
import { screenForSequence, type SequenceCandidate } from "./playbooks";
import { getPrimaryModel } from "./scoring/modelService";
import { SENT_LOOKBACK_DAYS, mailboxRecipients } from "./sentFromMailbox";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
export type Fit = "excellent" | "good" | "fair";
export type SuggestedPerson = { id: number; name: string; title: string | null; company: string | null; fit: Fit | null };
/** "fit": best fits, best first. "newest": nobody scored is free, so the newest people without a score. "both": fits, then those. */
export type Suggestions = {
  basis: "fit" | "newest" | "both"; people: SuggestedPerson[];
  /** Good fits nothing is suggested about, and no campaign writes to, only because their address isn't confirmed. */
  unconfirmed: number;
  /** Those of them nobody ever checked. The others were checked, and no answer came: 166 of LSI Media's 229 (2026-12-31). */
  unchecked: number;
  /**
   * No good fit is left to suggest: how many have a confirmed address and have
   * had no email all the same. None of them is new, or they would be above, but
   * "nobody" was where the card ended (2026-12-31). 0 while fits are suggested.
   */
  unwritten: number;
};

/** Those, as People's own filter, so the number is the list it opens (lib/homeCards.ts, UNCONFIRMED_FITS_HREF). */
export const UNCONFIRMED_FITS = { fits: ["excellent", "good"], emailStatus: "unknown", hasEmail: true } satisfies PeopleFilter;
/** And these (UNWRITTEN_FITS_HREF). */
export const UNWRITTEN_FITS = { fits: ["excellent", "good"], emailStatus: "valid", outreach: ["untouched"] } satisfies PeopleFilter;
async function howMany(db: Db, workspaceId: number, filter: PeopleFilter, ...more: SQL[]): Promise<number> {
  const { conditions } = await peopleFilterConditions(db, workspaceId, filter);
  return Number((await db.select({ n: count() }).from(prospects).where(and(...conditions, ...more)))[0]?.n ?? 0);
}
async function unconfirmedFits(db: Db, workspaceId: number): Promise<Pick<Suggestions, "unconfirmed" | "unchecked">> {
  const [unconfirmed, unchecked] = await Promise.all([howMany(db, workspaceId, UNCONFIRMED_FITS), howMany(db, workspaceId, UNCONFIRMED_FITS, isNull(prospects.emailVerifiedAt))]);
  return { unconfirmed, unchecked };
}

const FITS: Fit[] = ["excellent", "good", "fair"];
/** How far down the ranking is read, and how many of those nobody has begun with are screened at once. */
const READ = 2000, SCREEN = 100;
const DAY = 86_400_000;

type Row = { id: number; firstName: string | null; lastName: string | null; title: string | null; company: string | null; companyDomain: string | null; email: string | null; linkedinUrl: string | null; fit?: string | null };

const cols = {
  id: prospects.id, firstName: prospects.firstName, lastName: prospects.lastName, title: prospects.title, company: prospects.company,
  companyDomain: prospects.companyDomain, email: prospects.email, linkedinUrl: prospects.linkedinUrl,
};
const usable = (workspaceId: number) => [
  eq(prospects.workspaceId, workspaceId), eq(prospects.emailStatus, "valid"), isNotNull(prospects.email),
  isNull(prospects.linkedLeadId), isNull(prospects.linkedContactId),
];
const resultOf = (workspaceId: number, modelId: number) =>
  and(eq(scoreResults.objectId, prospects.id), eq(scoreResults.workspaceId, workspaceId), eq(scoreResults.scoreModelId, modelId), eq(scoreResults.objectType, "person"));

const bestFits = (db: Db, workspaceId: number, modelId: number): Promise<Row[]> =>
  db.select({ ...cols, fit: scoreResults.rating }).from(prospects).innerJoin(scoreResults, resultOf(workspaceId, modelId))
    .where(and(eq(scoreResults.isDisqualified, false), inArray(scoreResults.rating, FITS), ...usable(workspaceId)))
    .orderBy(desc(scoreResults.normalizedScore), desc(prospects.id)).limit(READ);

/** Nobody has scored these. Someone scored "not a fit" is not among them. */
const newestUnscored = (db: Db, workspaceId: number, modelId: number | null): Promise<Row[]> =>
  modelId === null
    ? db.select(cols).from(prospects).where(and(...usable(workspaceId))).orderBy(desc(prospects.id)).limit(READ)
    : db.select(cols).from(prospects).leftJoin(scoreResults, resultOf(workspaceId, modelId))
      .where(and(isNull(scoreResults.id), ...usable(workspaceId))).orderBy(desc(prospects.id)).limit(READ);

/** Everyone who is or was in a campaign or a sequence, as a person or by address. */
async function everEngaged(db: Db, workspaceId: number): Promise<(r: Row) => boolean> {
  const [queue, enrolled] = await Promise.all([
    db.select({ personId: prospectQueue.personProspectId, email: prospectQueue.email }).from(prospectQueue).where(eq(prospectQueue.workspaceId, workspaceId)),
    db.select({ personId: enrollments.prospectId }).from(enrollments).where(and(eq(enrollments.workspaceId, workspaceId), isNotNull(enrollments.prospectId))),
  ]);
  const ids = new Set([...queue, ...enrolled].map((r) => Number(r.personId)));
  const emails = new Set(queue.map((r) => normalizeSuppressionEmail(r.email)).filter(Boolean));
  return (r) => ids.has(r.id) || emails.has(normalizeSuppressionEmail(r.email));
}

/**
 * Of these, the ones somebody has begun with outside the engines: an email
 * either way, a contact or lead under their address, a task that is open or
 * done, a meeting (one still waiting for a yes, and one that was dismissed,
 * are both somebody's decision), or a call, meeting or email written on their
 * timeline.
 */
async function alreadyBegun(db: Db, workspaceId: number, rows: Row[], writtenByHand: () => Promise<Array<{ to: string; at: Date }>>): Promise<Set<number>> {
  if (!rows.length) return new Set();
  const ids = rows.map((r) => r.id), before = await formerAddresses(db, workspaceId, "prospect", ids);
  const emails = [...new Set([...rows.map((r) => normalizeSuppressionEmail(r.email)), ...[...before.values()].flat()])];
  const [sent, answered, byHand, asContact, asLead, tasked, met, metByAddress, logged] = await Promise.all([
    db.select({ email: emailLog.toEmail, bouncedAt: emailLog.bouncedAt }).from(emailLog).where(and(eq(emailLog.workspaceId, workspaceId), inArray(emailLog.toEmail, emails))),
    db.select({ email: emailReplies.fromEmail }).from(emailReplies).where(and(eq(emailReplies.workspaceId, workspaceId), inArray(emailReplies.fromEmail, emails))),
    writtenByHand(),
    db.select({ email: contacts.email }).from(contacts).where(and(eq(contacts.workspaceId, workspaceId), inArray(contacts.email, emails))),
    db.select({ email: leads.email }).from(leads).where(and(eq(leads.workspaceId, workspaceId), inArray(leads.email, emails))),
    db.select({ id: tasks.relatedId }).from(tasks)
      .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.relatedType, "prospect"), inArray(tasks.relatedId, ids), ne(tasks.status, "cancelled"))),
    db.select({ id: meetings.relatedId }).from(meetings)
      .where(and(eq(meetings.workspaceId, workspaceId), eq(meetings.relatedType, "prospect"), inArray(meetings.relatedId, ids))),
    db.select({ email: meetings.contactEmail }).from(meetings).where(and(eq(meetings.workspaceId, workspaceId), inArray(meetings.contactEmail, emails))),
    // Not "linkedin": a profile looked up and a job change noticed are written there too.
    db.select({ id: activities.relatedId }).from(activities)
      .where(and(eq(activities.workspaceId, workspaceId), eq(activities.relatedType, "prospect"), inArray(activities.relatedId, ids), inArray(activities.type, ["call", "meeting", "email"]))),
  ]);
  const begun = (mails: typeof sent, hand: typeof byHand) =>
    new Set([...mails, ...answered, ...asContact, ...asLead, ...metByAddress, ...hand.map((m) => ({ email: m.to }))].map((r) => normalizeSuppressionEmail(r.email)));
  // An email that came back is why many an address was corrected: nobody has reached them yet.
  const then = new Set([...before.values()].flat());
  const known = begun(sent, byHand), knownThen = begun(sent.filter((r) => !r.bouncedAt), await thatArrived(db, workspaceId, byHand.filter((m) => then.has(m.to))));
  const busy = new Set([...tasked, ...met, ...logged].map((r) => Number(r.id)));
  return new Set(rows.filter((r) => busy.has(r.id) || known.has(normalizeSuppressionEmail(r.email)) || before.get(r.id)?.some((e) => knownThen.has(e))).map((r) => r.id));
}

/** Credentials saved in a name ("Ada Example, PMP") are left off, as everywhere. */
function nameOf(r: Row): string {
  const { firstName, lastName } = repairNamePair(r.firstName ?? "", r.lastName ?? "");
  return `${firstName ?? ""} ${lastName ?? ""}`.trim() || r.email!;
}

export async function suggestedPeople(db: Db, workspaceId: number, limit = 5, now = Date.now()): Promise<Suggestions> {
  const model = await getPrimaryModel(workspaceId, "person");
  const [engaged, fitsLeftOut] = await Promise.all([everEngaged(db, workspaceId), model ? unconfirmedFits(db, workspaceId) : { unconfirmed: 0, unchecked: 0 }]);
  const people: SuggestedPerson[] = [];
  const addresses = new Set<string>();
  // What the connected mailboxes sent: read once, for the fits and for the newest.
  let byHand: ReturnType<typeof mailboxRecipients> | undefined;
  const writtenByHand = () => (byHand ??= mailboxRecipients(db, workspaceId, new Date(now - SENT_LOOKBACK_DAYS * DAY)));
  const take = async (rows: Row[]) => {
    const never = rows.filter((r) => normalizeSuppressionEmail(r.email) && !engaged(r));
    // Asked of all of them at once, before the screen: it read 200 at most, so
    // with 200 of the best begun already nobody further down ever came up.
    const begun = await alreadyBegun(db, workspaceId, never, writtenByHand);
    const fresh = never.filter((r) => !begun.has(r.id));
    for (let at = 0; at < fresh.length && people.length < limit; at += SCREEN) {
      const part = fresh.slice(at, at + SCREEN);
      const candidates = part.map((r): SequenceCandidate => ({
        type: "prospect", id: r.id, personId: r.id, name: nameOf(r),
        title: r.title, company: r.company, email: r.email, linkedinUrl: r.linkedinUrl, companyDomain: r.companyDomain,
      }));
      const verdicts = await screenForSequence(db, workspaceId, candidates);
      candidates.forEach((c, i) => {
        const address = normalizeSuppressionEmail(c.email);
        if (people.length >= limit || verdicts.get(c) !== "ready" || addresses.has(address)) return;
        addresses.add(address);
        people.push({ id: c.id, name: c.name, title: c.title, company: c.company, fit: (part[i]!.fit as Fit | undefined) ?? null });
      });
    }
  };
  // Of LSI Media's 732 usable people, 63 had been scored (2026-12-31): the
  // best fits alone would run out with hundreds of people waiting.
  if (model) await take(await bestFits(db, workspaceId, model.id));
  const fits = people.length;
  if (fits < limit) await take(await newestUnscored(db, workspaceId, model?.id ?? null));
  const unwritten = model && fits === 0 ? await howMany(db, workspaceId, UNWRITTEN_FITS) : 0;
  return { basis: fits === 0 ? "newest" : fits === people.length ? "fit" : "both", people, ...fitsLeftOut, unwritten };
}
