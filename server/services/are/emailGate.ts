/**
 * emailGate.ts — a campaign emails an address only when it is marked valid.
 *
 * 🔴 WHY (owner decision 2026-12-24). Every address was checked and the answer
 * was not used: a campaign emailed "accepts everything", "unknown" and even
 * "invalid" addresses exactly as it emailed valid ones. Of the first campaigns'
 * mail, none to a valid address bounced, and about one in four to an
 * "accepts everything" address did.
 *
 * The rule, in one place, for enrolment and for every send after it:
 *
 *   sendable   the address is marked valid on the person's record
 *              or, when that record holds another address or no verdict on
 *              this one, on another record of the same address
 *              or a manager let this exact address through by hand
 *   held       there is an address and it is not sendable. The person waits
 *              where they are: approved people are not enrolled, and the due
 *              email steps of enrolled people stay scheduled. LinkedIn steps
 *              go on. Nothing is skipped or failed, so the moment the address
 *              is confirmed or released, sending carries on.
 *
 * An address marked invalid cannot be let through by hand.
 *
 * It is SQL, not a check in the engine's loop: rows the page can never send
 * would fill the page and starve the ones behind them (areEnrollPage.test).
 * The one-row check before a send runs the same SQL, so the two cannot
 * disagree.
 *
 * Also here: a campaign row keeps its own copy of the address, made when the
 * person was added. When People has since got a verified one,
 * adoptVerifiedAddresses brings the copy up to date before anything is held
 * or sent.
 */
import { and, eq, exists, inArray, isNotNull, isNull, ne, not, notExists, or, sql, type SQL } from "drizzle-orm";
import { areCampaigns, contacts, prospectIntelligence, prospectQueue, prospects } from "../../../drizzle/schema";
import { campaignChannelOn } from "@shared/areSequenceSteps";
import { isGenericInboxEmail } from "@shared/genericEmail";
import { affectedRowsOf } from "../../_core/claim";
import type { getDb } from "../../db";
import { suppressionBlockingNewEmail } from "../suppression";
import { withIdentityRekey } from "./queueIdentity";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

/** Verdicts that say something about the address. Anything else (none yet, unknown) leaves it open to another record's. */
const ANSWERED = ["valid", "accept_all", "risky", "invalid"];
const NOT_VALID = ["accept_all", "risky", "invalid"];

/** Statuses in which a held address stops something. */
export const ADDRESS_HOLD_STATUSES = ["approved", "enrolled", "paused"] as const;

const hasAddress = () => and(isNotNull(prospectQueue.email), ne(prospectQueue.email, ""))!;

/** The verdicts on record for a campaign row's own address, each as an EXISTS beside the row. */
function verdicts(db: Db) {
  const people = (...more: SQL[]) => db.select({ one: sql`1` }).from(prospects)
    .where(and(eq(prospects.workspaceId, prospectQueue.workspaceId), eq(prospects.email, prospectQueue.email), ...more));
  const contact = (...more: SQL[]) => db.select({ one: sql`1` }).from(contacts)
    .where(and(eq(contacts.personProspectId, prospectQueue.personProspectId), eq(contacts.workspaceId, prospectQueue.workspaceId), eq(contacts.email, prospectQueue.email), ...more));
  const own = eq(prospects.id, prospectQueue.personProspectId);
  return {
    /** The person's own record, about this same address. */
    ownValid: people(own, eq(prospects.emailStatus, "valid")),
    ownNotValid: people(own, inArray(prospects.emailStatus, NOT_VALID)),
    ownAnswered: people(own, inArray(prospects.emailStatus, ANSWERED)),
    /** Any People row with the address, and the person's contact. */
    anyValid: people(eq(prospects.emailStatus, "valid")),
    anyInvalid: people(eq(prospects.emailStatus, "invalid")),
    contactValid: contact(eq(contacts.emailVerificationStatus, "valid")),
    contactInvalid: contact(eq(contacts.emailVerificationStatus, "invalid")),
  };
}

const released = () => and(isNotNull(prospectQueue.addressReleasedFor), eq(prospectQueue.addressReleasedFor, prospectQueue.email))!;

/** Drizzle condition over prospect_queue: this row's address may be emailed. */
export function addressSendable(db: Db): SQL {
  const v = verdicts(db);
  const nobodySaysInvalid = and(notExists(v.anyInvalid), notExists(v.contactInvalid))!;
  return and(hasAddress(), or(
    exists(v.ownValid),
    and(notExists(v.ownAnswered), or(exists(v.anyValid), exists(v.contactValid)), nobodySaysInvalid),
    and(released(), nobodySaysInvalid),
  ))!;
}

/**
 * Drizzle condition over prospect_queue: there is an address, and it waits.
 * Written out rather than NOT(sendable): in SQL, NOT of an unknown is unknown,
 * and a row that is neither would be neither sent to nor shown as held.
 * emailGate.test.ts runs every combination through both.
 */
export function addressHeld(db: Db): SQL {
  const v = verdicts(db);
  const someoneSaysInvalid = or(exists(v.anyInvalid), exists(v.contactInvalid))!;
  return and(
    hasAddress(),
    notExists(v.ownValid),
    or(exists(v.ownNotValid), and(notExists(v.anyValid), notExists(v.contactValid)), someoneSaysInvalid),
    or(isNull(prospectQueue.addressReleasedFor), ne(prospectQueue.addressReleasedFor, prospectQueue.email), someoneSaysInvalid),
  )!;
}

/**
 * The row's person was deleted from People, and nobody there holds its address:
 * the same answer as services/suppression's `deleted`. Their verdict went with
 * them, so the row would wait for an address nobody can confirm. The engine
 * lets it through to that check instead, which stops it and says why.
 * Never unknown, so NOT of it can be asked.
 */
export function deletedFromPeople(db: Db): SQL {
  const people = (c: SQL) => db.select({ one: sql`1` }).from(prospects).where(and(eq(prospects.workspaceId, prospectQueue.workspaceId), c));
  return and(
    isNotNull(prospectQueue.personProspectId),
    notExists(people(eq(prospects.id, prospectQueue.personProspectId))),
    notExists(people(and(hasAddress(), eq(prospects.email, prospectQueue.email))!)),
  )!;
}

/**
 * The written sequence has an email step. Agrees with normalizeSequence, which
 * reads a step with no channel as email: JSON_SEARCH finds the ones that say
 * "email", the length compare the ones that say nothing.
 */
export function sequenceNeedsEmail(): SQL {
  return or(
    sql`JSON_SEARCH(${prospectIntelligence.generatedSequence}, 'one', 'email', NULL, '$[*].channel') IS NOT NULL`,
    sql`COALESCE(JSON_LENGTH(JSON_EXTRACT(${prospectIntelligence.generatedSequence}, '$[*].channel')), 0) < JSON_LENGTH(${prospectIntelligence.generatedSequence})`,
  )!;
}

/** Drizzle condition for the enrolment page: no email step to hold, or an address that may be emailed. */
export function addressReady(db: Db): SQL {
  return or(sql`NOT (${sequenceNeedsEmail()})`, addressSendable(db))!;
}

/** Drizzle condition over a joined prospect_queue + prospect_intelligence: written, has an email step, and its address waits. */
export function enrolmentHeldForAddress(db: Db): SQL {
  return and(isNotNull(prospectIntelligence.generatedSequence), sequenceNeedsEmail(), addressHeld(db), not(deletedFromPeople(db)))!;
}

/**
 * The campaign's people whose email waits for their address, as the campaign
 * page counts and lists them: approved or in a sequence, and with an email to
 * send (or no sequence written yet, which will have one). Needs a LEFT JOIN of
 * prospect_intelligence.
 */
export function addressHoldRows(db: Db): SQL {
  return and(
    inArray(prospectQueue.sequenceStatus, [...ADDRESS_HOLD_STATUSES]),
    or(isNull(prospectIntelligence.generatedSequence), sequenceNeedsEmail()),
    addressHeld(db),
  )!;
}

/** Which of these campaign rows are on hold: the badge on a list's page. */
export async function heldAmong(db: Db, workspaceId: number, queueRowIds: number[]): Promise<Set<number>> {
  if (!queueRowIds.length) return new Set();
  const rows = await db.select({ id: prospectQueue.id }).from(prospectQueue)
    .leftJoin(prospectIntelligence, and(eq(prospectIntelligence.prospectQueueId, prospectQueue.id), eq(prospectIntelligence.workspaceId, prospectQueue.workspaceId)))
    .where(and(eq(prospectQueue.workspaceId, workspaceId), inArray(prospectQueue.id, queueRowIds), addressHoldRows(db)));
  return new Set(rows.map((r) => r.id));
}

/** Whether a campaign emails at all: with the channel off, no address is held. */
export async function campaignEmails(db: Db, workspaceId: number, campaignId: number): Promise<boolean> {
  const [c] = await db.select({ channels: areCampaigns.channelsEnabled }).from(areCampaigns)
    .where(and(eq(areCampaigns.id, campaignId), eq(areCampaigns.workspaceId, workspaceId))).limit(1);
  return !!c && campaignChannelOn(c.channels, "email");
}

/** The same question for one campaign row, asked right before its email goes. */
export async function isAddressHeld(db: Db, workspaceId: number, queueRowId: number): Promise<boolean> {
  const [r] = await db.select({ id: prospectQueue.id }).from(prospectQueue)
    .where(and(eq(prospectQueue.id, queueRowId), eq(prospectQueue.workspaceId, workspaceId), addressHeld(db))).limit(1);
  return !!r;
}

/** The campaign rows let through, the ones that were not on hold, and the ones that stay on hold because the address is marked invalid. */
export type ReleaseResult = { released: number[]; notHeld: number[]; invalid: number[] };

/**
 * A manager lets held addresses through: this campaign, this exact address.
 * If the person's address changes, the new one is held again until it is
 * confirmed. One marked invalid stays held.
 */
export async function releaseAddresses(db: Db, workspaceId: number, campaignId: number, queueRowIds: number[]): Promise<ReleaseResult> {
  const ids = Array.from(new Set(queueRowIds));
  if (!ids.length) return { released: [], notHeld: [], invalid: [] };
  const mine = and(eq(prospectQueue.workspaceId, workspaceId), eq(prospectQueue.campaignId, campaignId), inArray(prospectQueue.id, ids));
  const held = await db.select({ id: prospectQueue.id, email: prospectQueue.email }).from(prospectQueue).where(and(mine, addressHeld(db)));
  const v = verdicts(db);
  const bad = new Set((await db.select({ id: prospectQueue.id }).from(prospectQueue)
    .where(and(mine, or(exists(v.anyInvalid), exists(v.contactInvalid))))).map((r) => r.id));
  const done: number[] = [];
  for (const r of held) {
    if (bad.has(r.id) || !r.email) continue;
    const res = await db.update(prospectQueue).set({ addressReleasedFor: r.email })
      // Only the address the manager was looking at: one that changed meanwhile is not released.
      .where(and(eq(prospectQueue.id, r.id), eq(prospectQueue.workspaceId, workspaceId), eq(prospectQueue.email, r.email)));
    if (affectedRowsOf(res) === 1) done.push(r.id);
  }
  const onHold = new Set(held.map((r) => r.id));
  return { released: done, notHeld: ids.filter((id) => !onHold.has(id)), invalid: held.filter((r) => bad.has(r.id)).map((r) => r.id) };
}

/* ── The verified address from People ─────────────────────────────────── */

/**
 * The person's address to use instead of the campaign row's copy, or null:
 * only one marked valid, only the person's own (never info@ or office@), and
 * only when it is a different address.
 */
export function verifiedAddressFor(
  person: { email: string | null; emailStatus: string | null },
  queueEmail: string | null,
): string | null {
  const e = person.email?.trim();
  if (!e || person.emailStatus !== "valid" || isGenericInboxEmail(e)) return null;
  return queueEmail?.trim().toLowerCase() === e.toLowerCase() ? null : e;
}

/**
 * Bring a campaign's copies of its people's addresses up to date with the
 * verified ones in People. Free: it reads what is already known.
 *
 * Not for someone who has opted out: a new address must not put them back in
 * reach (P86). And not when the verified address is already being emailed for
 * another campaign row, or one person would get two sequences.
 */
export async function adoptVerifiedAddresses(db: Db, workspaceId: number, campaignId: number): Promise<number[]> {
  const rows = await db
    .select({
      id: prospectQueue.id, email: prospectQueue.email, linkedinUrl: prospectQueue.linkedinUrl, companyDomain: prospectQueue.companyDomain,
      personProspectId: prospectQueue.personProspectId, personEmail: prospects.email, personStatus: prospects.emailStatus,
    })
    .from(prospectQueue)
    .innerJoin(prospects, and(eq(prospects.id, prospectQueue.personProspectId), eq(prospects.workspaceId, prospectQueue.workspaceId)))
    .where(and(
      eq(prospectQueue.workspaceId, workspaceId),
      eq(prospectQueue.campaignId, campaignId),
      inArray(prospectQueue.sequenceStatus, [...ADDRESS_HOLD_STATUSES]),
      eq(prospects.emailStatus, "valid"),
      isNotNull(prospects.email),
      or(isNull(prospectQueue.email), ne(prospectQueue.email, prospects.email)),
    ))
    // No page: the rows that can never change (an opt-out, a shared inbox)
    // would fill one. Those left to do are few, and get fewer.
    .orderBy(prospectQueue.id);

  const adopted: number[] = [];
  for (const r of rows) {
    const next = verifiedAddressFor({ email: r.personEmail, emailStatus: r.personStatus }, r.email);
    if (!next) continue;
    if (await suppressionBlockingNewEmail(workspaceId, r)) continue;
    const [twin] = await db.select({ id: prospectQueue.id }).from(prospectQueue)
      .where(and(eq(prospectQueue.workspaceId, workspaceId), ne(prospectQueue.id, r.id), eq(prospectQueue.email, next), inArray(prospectQueue.sequenceStatus, ["enrolled", "paused"]))).limit(1);
    if (twin) continue;
    const res = await db.update(prospectQueue).set(withIdentityRekey({ email: next.slice(0, 320) }) as never)
      .where(and(eq(prospectQueue.id, r.id), eq(prospectQueue.workspaceId, workspaceId), r.email == null ? isNull(prospectQueue.email) : eq(prospectQueue.email, r.email)));
    if (affectedRowsOf(res) === 1) adopted.push(r.id);
  }
  return adopted;
}
