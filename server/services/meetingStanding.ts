/**
 * meetingStanding.ts — who a meeting should not be proposed to, and why.
 *
 * Found 2026-12-26 going through one workspace's 61 open proposals:
 *
 *   1. Dismissing a proposal deleted the row, so nothing remembered it and
 *      the next autopilot run proposed the same person again. The row is kept
 *      now (cancelled, disposition DISMISSED_PROPOSAL) and can be put back.
 *   2. Someone who had declined was proposed again. Their "no" had arrived as
 *      a calendar answer by email ("Declined: ..."), which was filed with the
 *      rest of the mailbox and read by nothing. The check asked only for the
 *      Decline button on a proposal's own page, and forgot that after 90 days.
 *   3. Addresses already marked invalid were proposed and could be sent to.
 *
 * Owner, 2026-12-27: "meeting invites should only go to valid addresses", the
 * rule campaign email already follows (are/emailGate). One nobody has
 * confirmed is held here, and Approve cannot get past it. The person's valid
 * address, once People has one, is used instead of the copy the proposal was
 * written with, so a held one is not stuck.
 *
 * Asked by the autopilot's pick, by sendMeetingInvite and by the Meetings
 * page, so the three cannot disagree about a person.
 */
import { and, eq, inArray, isNull, like, ne, or, type SQL } from "drizzle-orm";
import { DECLINED_BY_PROSPECT, DISMISSED_PROPOSAL } from "@shared/meetingStatus";
import { usableEmailOrNull } from "@shared/fieldHygiene";
import { isGenericInboxEmail } from "@shared/genericEmail";
import { contacts, emailReplies, leads, meetings, prospects, voiceCalls } from "../../drizzle/schema";
import type { getDb } from "../db";
import { normalizeSuppressionEmail } from "../unsubscribe";
import { isBadPeopleEmail, newestEmailVerdicts } from "./personStanding";
import { recordSuppressionTarget, suppressionBlockingNewEmail } from "./suppression";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

/** Drizzle condition: not a proposal someone here dismissed. It was never sent, so it is no part of anyone's history. */
export function notDismissed(): SQL {
  return or(isNull(meetings.disposition), ne(meetings.disposition, DISMISSED_PROPOSAL))!;
}

/** A calendar app's answer to an invite, from the subject it writes: "Declined: Intro call @ Fri ...". Null for any other mail. */
export function calendarAnswer(subject: string | null | undefined): "accepted" | "declined" | "tentative" | null {
  const m = /^\s*(accepted|declined|tentative)(?: accepted|ly accepted)?:\s/i.exec(String(subject ?? ""));
  return m ? (m[1].toLowerCase() as "accepted" | "declined" | "tentative") : null;
}

const saidNo = (m: { status: string; disposition: string | null; attendeeResponse: string | null }): boolean =>
  m.status === "cancelled" && (m.disposition === DECLINED_BY_PROSPECT || m.attendeeResponse === "declined");

/**
 * Everyone whose proposal was dismissed here, or who declined a meeting
 * Velocity has a record of: by person and by address, since one person can be
 * several People rows. The autopilot leaves them out of its query, not only
 * out of its loop: it reads the top few dozen people, and a page of dismissed
 * ones would leave it finding nobody.
 */
export async function closedToAutopilot(db: Db, workspaceId: number): Promise<{ prospectIds: Set<number>; emails: Set<string> }> {
  const rows = await db.select({
    relatedType: meetings.relatedType, relatedId: meetings.relatedId, contactEmail: meetings.contactEmail,
    status: meetings.status, disposition: meetings.disposition, attendeeResponse: meetings.attendeeResponse,
  }).from(meetings).where(and(
    eq(meetings.workspaceId, workspaceId),
    eq(meetings.status, "cancelled"),
    or(inArray(meetings.disposition, [DISMISSED_PROPOSAL, DECLINED_BY_PROSPECT]), eq(meetings.attendeeResponse, "declined")),
  ));
  const out = { prospectIds: new Set<number>(), emails: new Set<string>() };
  for (const r of rows) {
    if (!saidNo(r) && !(r.status === "cancelled" && r.disposition === DISMISSED_PROPOSAL)) continue;
    if (r.relatedType === "prospect" && r.relatedId) out.prospectIds.add(r.relatedId);
    const e = normalizeSuppressionEmail(r.contactEmail);
    if (e) out.emails.add(e);
  }
  return out;
}

/**
 * Which of these addresses last said no to a meeting, and when: on a
 * proposal's page, on the owner's calendar, or in a calendar answer sent by
 * email. The newest answer wins, so someone who declined Tuesday and accepted
 * Thursday has not declined.
 */
export async function declinedMeetings(db: Db, workspaceId: number, emails: Array<string | null | undefined>): Promise<Map<string, Date>> {
  const addrs = Array.from(new Set(emails.map((e) => normalizeSuppressionEmail(e)).filter(Boolean)));
  const newest = new Map<string, { at: number; no: boolean }>();
  const note = (email: string | null, at: Date | string | null, no: boolean) => {
    const key = normalizeSuppressionEmail(email);
    const ms = at ? new Date(at).getTime() || 0 : 0;
    const prior = newest.get(key);
    if (key && (!prior || ms > prior.at)) newest.set(key, { at: ms, no });
  };
  for (let i = 0; i < addrs.length; i += 500) {
    const part = addrs.slice(i, i + 500);
    const [rows, mail] = await Promise.all([
      db.select({
        email: meetings.contactEmail, status: meetings.status, disposition: meetings.disposition,
        attendeeResponse: meetings.attendeeResponse, answeredAt: meetings.attendeeRespondedAt, updatedAt: meetings.updatedAt,
      }).from(meetings).where(and(
        eq(meetings.workspaceId, workspaceId),
        inArray(meetings.contactEmail, part),
        eq(meetings.status, "cancelled"),
        or(eq(meetings.disposition, DECLINED_BY_PROSPECT), eq(meetings.attendeeResponse, "declined")),
      )),
      db.select({ email: emailReplies.fromEmail, subject: emailReplies.subject, at: emailReplies.receivedAt }).from(emailReplies).where(and(
        eq(emailReplies.workspaceId, workspaceId),
        inArray(emailReplies.fromEmail, part),
        or(like(emailReplies.subject, "Declined:%"), like(emailReplies.subject, "Accepted:%")),
      )),
    ]);
    for (const r of rows) if (saidNo(r)) note(r.email, r.answeredAt ?? r.updatedAt, true);
    for (const r of mail) {
      const answer = calendarAnswer(r.subject);
      if (answer) note(r.email, r.at, answer === "declined");
    }
  }
  const asked = new Set(addrs);
  return new Map(Array.from(newest).filter(([k, v]) => v.no && asked.has(k)).map(([k, v]) => [k, new Date(v.at)]));
}

export interface ProposalStanding {
  /** The address the invite would go to: the proposal's own or, when that one can't be used, the person's valid one. */
  email: string | null;
  /** Not an address, or one the last check marked invalid: an invite would not arrive. */
  addressInvalid: boolean;
  /** Not marked valid, so the invite is held: what the last check said ("accept_all", "risky"), or "unchecked". */
  addressUnconfirmed: string | null;
  /** When they last said no to a meeting, if they have. */
  declinedAt: Date | null;
}

type OpenProposal = {
  id: number; source?: string | null; scheduledAt?: Date | string | null; contactEmail?: string | null;
  relatedType?: string | null; relatedId?: number | null;
};

/** Anything here means no invite goes to the address the proposal has. */
export function addressHeld(s: ProposalStanding | undefined): boolean {
  return !!s && (s.addressInvalid || !!s.addressUnconfirmed);
}

/** The address on the record each proposal is about, as it is now. */
async function addressesOnRecord(db: Db, workspaceId: number, rows: OpenProposal[]): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  for (const [type, table] of [["prospect", prospects], ["contact", contacts], ["lead", leads]] as const) {
    const mine = rows.filter((m) => m.relatedType === type && m.relatedId);
    if (!mine.length) continue;
    const found = await db.select({ id: table.id, email: table.email }).from(table)
      .where(and(eq(table.workspaceId, workspaceId), inArray(table.id, mine.map((m) => m.relatedId!))));
    const byId = new Map(found.map((r) => [r.id, r.email]));
    for (const m of mine) {
      const email = usableEmailOrNull(byId.get(m.relatedId!));
      if (email) out.set(m.id, email);
    }
  }
  return out;
}

/** Proposals made on a phone call: the person gave us the address themselves. */
async function madeOnACall(db: Db, workspaceId: number, ids: number[]): Promise<Set<number>> {
  if (!ids.length) return new Set();
  const calls = await db.select({ meetingId: voiceCalls.meetingId }).from(voiceCalls)
    .where(and(eq(voiceCalls.workspaceId, workspaceId), inArray(voiceCalls.meetingId, ids)));
  return new Set(calls.map((c) => Number(c.meetingId)));
}

/**
 * What stands against sending each of these proposals. Nothing does for a time
 * the person already agreed (scheduledAt), nor for one made from their own
 * reply (source "inbound"): they wrote from that address, and asked. One they
 * gave on a phone call need not be marked valid either, but one known to be
 * dead is still refused. `gaveAddress` is that call, while it is going on.
 *
 * Reads only. sendMeetingInvite is what puts a new address on the proposal.
 */
export async function proposalStanding(
  db: Db,
  workspaceId: number,
  rows: OpenProposal[],
  opts: { gaveAddress?: boolean } = {},
): Promise<Map<number, ProposalStanding>> {
  const asked = rows.filter((m) => !m.scheduledAt && m.source !== "inbound");
  if (!asked.length) return new Map();
  const verdicts = await newestEmailVerdicts(db, workspaceId, asked.map((m) => m.contactEmail));
  const verdictOf = (email: string | null | undefined) => verdicts.get(normalizeSuppressionEmail(email));
  const confirmed = (email: string | null | undefined) => !!usableEmailOrNull(email) && verdictOf(email) === "valid";

  const unsure = asked.filter((m) => !confirmed(m.contactEmail));
  const gave = opts.gaveAddress ? new Set(unsure.map((m) => m.id)) : await madeOnACall(db, workspaceId, unsure.map((m) => m.id));
  // The person's address now, for the ones that can't go to the old copy.
  const instead = await addressesOnRecord(db, workspaceId, unsure.filter((m) => !gave.has(m.id)));
  for (const [id, email] of Array.from(instead)) {
    const m = unsure.find((x) => x.id === id)!;
    if (isGenericInboxEmail(email) || normalizeSuppressionEmail(email) === normalizeSuppressionEmail(m.contactEmail)) instead.delete(id);
  }
  if (instead.size) (await newestEmailVerdicts(db, workspaceId, Array.from(instead.values()))).forEach((v, k) => verdicts.set(k, v));
  for (const [id, email] of Array.from(instead)) {
    const m = unsure.find((x) => x.id === id)!;
    // As a campaign taking a newer address does (are/emailGate): an opt-out at
    // the old one, or against the person, is not lost with it (P86).
    if (!confirmed(email) || (await suppressionBlockingNewEmail(workspaceId, await recordSuppressionTarget(workspaceId, { relatedType: m.relatedType, relatedId: m.relatedId, email: m.contactEmail })))) instead.delete(id);
  }

  const declined = await declinedMeetings(db, workspaceId, [...asked.map((m) => m.contactEmail), ...Array.from(instead.values())]);
  return new Map(asked.map((m) => {
    const email = instead.get(m.id) ?? (m.contactEmail?.trim() || null);
    const verdict = verdictOf(email);
    const addressInvalid = !!email && (!usableEmailOrNull(email) || isBadPeopleEmail(verdict));
    // A no given at the old address is still theirs.
    const noes = [email, m.contactEmail].map((e) => declined.get(normalizeSuppressionEmail(e))).filter((d): d is Date => !!d);
    return [m.id, {
      email, addressInvalid,
      addressUnconfirmed: !email || addressInvalid || verdict === "valid" || gave.has(m.id) ? null : verdict ?? "unchecked",
      declinedAt: noes.length ? new Date(Math.max(...noes.map((d) => d.getTime()))) : null,
    }];
  }));
}
