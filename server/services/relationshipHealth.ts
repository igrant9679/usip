/**
 * The facts relationship health is scored from (shared/relationshipHealth.ts),
 * read for many companies at once (step 4). A touch is anything either way:
 * an activity on the company, its people or its deals, an email or an enquiry from them,
 * or an email to them, from Velocity or from the mailbox itself.
 */
import { and, desc, eq, gte, inArray, isNotNull, isNull, ne, or, type SQL } from "drizzle-orm";
import { accounts, activities, contacts, emailLog, emailReplies, meetings, opportunities, opportunityContactRoles, proposals, tasks } from "../../drizzle/schema";
import { contentText, invokeLLM } from "../_core/llm";
import { openSlotsForOwner } from "./meetingScheduler";
import { researchUseForRecipient } from "./research/recipient";
import { replyAccountFor, slotLabel, type ReplyDraft } from "./introductions";
import type { getDb } from "../db";
import { stageIndexFor } from "../_core/stageSemantics";
import { notABounce, notACopy } from "./replyScope";
import { formerAddresses } from "./formerAddresses";
import { sentFromMailboxes } from "./sentFromMailbox";
import { cameToUsAt } from "./enquiries";
import { activeTaskStatuses } from "@shared/taskStatus";
import { printableName } from "@shared/fieldHygiene";
import { heldMeetingStatuses } from "@shared/meetingStatus";
import { relationshipHealth, type Health, type HealthInputs } from "@shared/relationshipHealth";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
const DAY = 86_400_000;

export type CompanyHealth = Health & {
  accountId: number;
  accountName: string;
  daysSinceTouch: number | null;
  /** When that was, as a time (services/checkInHolds.ts). */
  lastTouchAt: number | null;
  deal: { id: number; name: string; stage: string; ownerUserId: number | null } | null;
  inputs: HealthInputs;
};

const newest = (a: number | null, b: Date | string | null | undefined) => {
  const t = b ? new Date(b).getTime() : NaN;
  return Number.isFinite(t) && (a == null || t > a) ? t : a;
};

/** Health for each of these companies (at most 300), in the given order. */
export async function healthForAccounts(db: Db, workspaceId: number, accountIds: number[], now = Date.now()): Promise<CompanyHealth[]> {
  const ids = [...new Set(accountIds)].slice(0, 300);
  if (!ids.length) return [];
  const since60 = new Date(now - 60 * DAY);
  const since365 = new Date(now - 365 * DAY);
  const since90 = new Date(now - 90 * DAY);
  const stages = await stageIndexFor(db, workspaceId);

  const [companyRows, people, deals] = await Promise.all([
    db.select({ id: accounts.id, name: accounts.name }).from(accounts).where(and(eq(accounts.workspaceId, workspaceId), inArray(accounts.id, ids))),
    db.select({ id: contacts.id, accountId: contacts.accountId, email: contacts.email }).from(contacts).where(and(eq(contacts.workspaceId, workspaceId), inArray(contacts.accountId, ids))),
    db.select({ id: opportunities.id, accountId: opportunities.accountId, name: opportunities.name, stage: opportunities.stage, ownerUserId: opportunities.ownerUserId,
      daysInStage: opportunities.daysInStage, stageEnteredAt: opportunities.stageEnteredAt, nextStep: opportunities.nextStep })
      .from(opportunities).where(and(eq(opportunities.workspaceId, workspaceId), inArray(opportunities.accountId, ids))).orderBy(desc(opportunities.id)),
  ]);
  const openDeals = deals.filter((d) => !stages.isClosed(d.stage));
  const contactIds = people.map((p) => p.id);
  const dealIds = openDeals.map((d) => d.id);
  const allDealIds = deals.map((d) => d.id);
  const current = new Set(people.map((p) => String(p.email ?? "").toLowerCase()).filter(Boolean));
  // What went to an address since put right still went to them.
  const before = new Map([...await formerAddresses(db, workspaceId, "contact", contactIds)].flatMap(([id, had]) => had.filter((e) => !current.has(e)).map((e) => [e, id] as const)));
  const emails = [...current, ...before.keys()];
  const accountOfContact = new Map(people.map((p) => [p.id, p.accountId as number]));
  const accountOfDeal = new Map(deals.map((d) => [d.id, d.accountId as number]));
  const accountOfEmail = new Map([...[...before].map(([e, id]) => [e, accountOfContact.get(id)!] as const), ...people.filter((p) => p.email).map((p) => [String(p.email).toLowerCase(), p.accountId as number] as const)]);

  const relatedTo = (t: typeof activities | typeof tasks | typeof meetings) => or(
    and(eq(t.relatedType, "account"), inArray(t.relatedId, ids)),
    contactIds.length ? and(eq(t.relatedType, "contact"), inArray(t.relatedId, contactIds)) : undefined,
    allDealIds.length ? and(eq(t.relatedType, "opportunity"), inArray(t.relatedId, allDealIds)) : undefined,
  );
  const accountOf = (type: string | null, id: number | null) =>
    type === "account" ? id : type === "contact" ? accountOfContact.get(id ?? 0) ?? null : type === "opportunity" ? accountOfDeal.get(id ?? 0) ?? null : null;

  // Asked twice, once by company and once by person: "either" can use neither
  // index, and read a year of the workspace's mail for one company's page.
  const mail = (whose: SQL) => db.select({ accountId: emailReplies.accountId, contactId: emailReplies.contactId, at: emailReplies.receivedAt }).from(emailReplies)
    .where(and(eq(emailReplies.workspaceId, workspaceId), gte(emailReplies.receivedAt, since365), notABounce(), notACopy(), whose)).limit(5000);

  const [acts, byCompany, byPerson, outbound, elsewhere, enquired, meets, openTasks, props] = await Promise.all([
    db.select({ relatedType: activities.relatedType, relatedId: activities.relatedId, type: activities.type, at: activities.occurredAt })
      .from(activities).where(and(eq(activities.workspaceId, workspaceId), gte(activities.occurredAt, since365), relatedTo(activities))).limit(5000),
    mail(inArray(emailReplies.accountId, ids)),
    // Of mail that names no company: what does counts for that company, asked for above.
    contactIds.length ? mail(and(inArray(emailReplies.contactId, contactIds), isNull(emailReplies.accountId))!) : Promise.resolve([]),
    emails.length
      ? db.select({ to: emailLog.toEmail, at: emailLog.sentAt, bouncedAt: emailLog.bouncedAt }).from(emailLog)
        .where(and(eq(emailLog.workspaceId, workspaceId), eq(emailLog.status, "sent"), gte(emailLog.sentAt, since365), inArray(emailLog.toEmail, emails))).limit(5000)
      : Promise.resolve([] as Array<{ to: string | null; at: Date; bouncedAt: Date | null }>),
    sentFromMailboxes(db, workspaceId, emails, since365),
    cameToUsAt(db, workspaceId, ids, since365),
    db.select({ relatedType: meetings.relatedType, relatedId: meetings.relatedId, at: meetings.scheduledAt }).from(meetings)
      .where(and(eq(meetings.workspaceId, workspaceId), gte(meetings.scheduledAt, since60), inArray(meetings.status, heldMeetingStatuses()), relatedTo(meetings))).limit(2000),
    db.select({ relatedType: tasks.relatedType, relatedId: tasks.relatedId }).from(tasks)
      .where(and(eq(tasks.workspaceId, workspaceId), inArray(tasks.status, activeTaskStatuses()), relatedTo(tasks))).limit(2000),
    db.select({ accountId: proposals.accountId }).from(proposals)
      .where(and(eq(proposals.workspaceId, workspaceId), inArray(proposals.accountId, ids), inArray(proposals.status, ["sent", "under_review", "accepted", "revision_requested"]), isNotNull(proposals.sentAt), gte(proposals.sentAt, since90))),
  ]);

  type Acc = { last: number | null; touches60: number; meet: boolean; lastIn: number | null; lastOut: number | null; task: boolean; proposal: boolean };
  const per = new Map<number, Acc>(ids.map((id) => [id, { last: null, touches60: 0, meet: false, lastIn: null, lastOut: null, task: false, proposal: false }]));
  const touch = (acc: number | null | undefined, at: Date | string | null | undefined, dir?: "in" | "out") => {
    const a = acc != null ? per.get(acc) : undefined;
    if (!a || !at) return;
    a.last = newest(a.last, at);
    if (new Date(at).getTime() >= since60.getTime()) a.touches60++;
    if (dir === "in") a.lastIn = newest(a.lastIn, at);
    if (dir === "out") a.lastOut = newest(a.lastOut, at);
  };
  for (const x of acts) {
    const acc = accountOf(x.relatedType, x.relatedId);
    touch(acc, x.at);
    if ((x.type === "meeting" || x.type === "call") && x.at && new Date(x.at).getTime() >= since60.getTime() && acc != null) per.get(acc)!.meet = true;
  }
  for (const x of [...byCompany, ...byPerson]) touch(x.accountId ?? accountOfContact.get(x.contactId ?? 0), x.at, "in");
  // A form, a page, a chat or a booking of theirs is them writing to us (2027-01-01).
  for (const x of enquired) touch(x.accountId, x.at, "in");
  // What Velocity sent through a connected mailbox is in both, a moment apart: one touch.
  const sentAt = new Set(outbound.map((x) => `${String(x.to ?? "").toLowerCase()}|${Math.round(new Date(x.at).getTime() / 600_000)}`));
  const alreadyCounted = (x: { to: string; at: Date }) => { const t = Math.round(new Date(x.at).getTime() / 600_000); return [t - 1, t, t + 1].some((k) => sentAt.has(`${x.to}|${k}`)); };
  // One that came back from the old address is why it was put right: it reached nobody.
  const reached = outbound.filter((x) => !x.bouncedAt || !before.has(String(x.to ?? "").toLowerCase()));
  for (const x of [...reached, ...elsewhere.filter((e) => !alreadyCounted(e))]) touch(accountOfEmail.get(String(x.to ?? "").toLowerCase()), x.at, "out");
  for (const x of meets) {
    const acc = accountOf(x.relatedType, x.relatedId);
    if (acc != null && x.at && new Date(x.at).getTime() <= now) per.get(acc)!.meet = true;
  }
  for (const x of openTasks) { const acc = accountOf(x.relatedType, x.relatedId); if (acc != null) per.get(acc)!.task = true; }
  for (const x of props) if (x.accountId != null && per.has(x.accountId)) per.get(x.accountId)!.proposal = true;

  const out: CompanyHealth[] = [];
  for (const id of ids) {
    const company = companyRows.find((c) => c.id === id);
    if (!company) continue;
    const a = per.get(id)!;
    const deal = openDeals.find((d) => d.accountId === id) ?? null;
    const daysInStage = deal
      ? (deal.stageEnteredAt ? Math.floor((now - new Date(deal.stageEnteredAt).getTime()) / DAY) : Number(deal.daysInStage ?? 0))
      : null;
    const daysSinceTouch = a.last == null ? null : Math.max(0, Math.floor((now - a.last) / DAY));
    const inputs: HealthInputs = {
      daysSinceTouch,
      touches60d: a.touches60,
      meetingOrCall60d: a.meet,
      theyWroteLast: a.lastIn != null && (a.lastOut == null || a.lastIn > a.lastOut),
      openDealDaysInStage: daysInStage,
      proposal90d: a.proposal,
      hasNextStep: a.task || !!String(deal?.nextStep ?? "").trim(),
    };
    out.push({
      ...relationshipHealth(inputs),
      accountId: id,
      accountName: company.name,
      daysSinceTouch,
      lastTouchAt: a.last,
      deal: deal ? { id: deal.id, name: deal.name, stage: deal.stage, ownerUserId: deal.ownerUserId ?? null } : null,
      inputs,
    });
  }
  return out;
}

/** Companies with an open deal (newest deals first), the ones health and going quiet watch. */
export async function accountsWithOpenDeals(db: Db, workspaceId: number, limit = 300): Promise<number[]> {
  const stages = await stageIndexFor(db, workspaceId);
  const rows = await db.select({ accountId: opportunities.accountId, stage: opportunities.stage }).from(opportunities)
    .where(and(eq(opportunities.workspaceId, workspaceId), ne(opportunities.accountId, 0))).orderBy(desc(opportunities.updatedAt)).limit(3000);
  const seen: number[] = [];
  for (const r of rows) {
    if (stages.isClosed(r.stage) || seen.includes(r.accountId)) continue;
    seen.push(r.accountId);
    if (seen.length >= limit) break;
  }
  return seen;
}

/**
 * A check-in to a company going quiet: from the deal's facts and the last
 * contact, offering three open times. Saved nowhere and sent by no one: the
 * person edits it and presses Send, which goes through the mailbox's checks.
 */
export async function draftCheckIn(db: Db, args: { workspaceId: number; userId: number; userName: string | null; accountId: number }): Promise<ReplyDraft> {
  const [h] = await healthForAccounts(db, args.workspaceId, [args.accountId]);
  if (!h) throw new Error("Company not found");
  const to = await dealRecipient(db, args.workspaceId, h);
  if (!to) throw new Error("No one at this company has an email address yet.");
  const { slots, timezone } = await openSlotsForOwner(args.workspaceId, args.userId, 3).catch(() => ({ slots: [] as string[], timezone: "UTC", durationMin: 30 }));
  const times = slots.map((iso) => slotLabel(iso, timezone));
  const q = (v: unknown) => String(v ?? "").replace(/"/g, "'");
  const facts = [
    `<company name="${q(h.accountName)}" days_since_contact="${h.daysSinceTouch ?? "never"}" />`,
    h.deal ? `<deal name="${q(h.deal.name)}" stage="${q(h.deal.stage)}" />` : "",
    `<recipient name="${q(to.name)}" />`,
    times.length ? `<open_times>\n${times.map((t) => `- ${t}`).join("\n")}\n</open_times>` : "<open_times>none found: ask what suits them</open_times>",
    args.userName ? `<sender>${q(args.userName)}</sender>` : "",
  ].filter(Boolean).join("\n");
  const res = await invokeLLM({
    task: "outreach",
    workspaceId: args.workspaceId,
    sendersBrand: true,
    research: await researchUseForRecipient(args.workspaceId, "reply", { contactId: to.id }, [to.email]).catch(() => undefined),
    max_tokens: 600,
    messages: [
      { role: "system", content: `${h.daysSinceTouch == null
        ? "Write a short first note to someone at a company we have an open deal with. No earlier contact is on record: don't speak of one, nor of time gone by. One line on why we are writing drawn only from the facts,"
        : "Write a short check-in to someone we haven't been in touch with for a while. One line of genuine reason to reconnect drawn only from the facts,"} an easy question, and the open times as a short list (or ask what suits them if there are none). Never invent a shared history, a result, a price or a date. Plain text. First line: "Subject: ..." then a blank line, then the body. Use [CONFIRM: what is needed] for a fact you need and don't have. Sign with the sender's first name.` },
      { role: "user", content: facts },
    ],
  });
  const text = contentText((res as any)?.choices?.[0]?.message?.content).trim();
  const m = /^subject:\s*(.+)\n+([\s\S]+)$/i.exec(text);
  const body = (m?.[2] ?? text).trim();
  if (!body) throw new Error("The draft came back empty. Try again.");
  return {
    to: to.email, cc: "", subject: (m?.[1] ?? `Checking in: ${h.accountName}`).trim().slice(0, 240), body,
    accountId: await replyAccountFor(db, args.workspaceId, args.userId, null),
    inReplyTo: null, threadId: null, times,
  };
}

/** Who a deal's check-in goes to: a person on the deal, else the company's first person with an email. */
export async function dealRecipient(db: Db, workspaceId: number, h: Pick<CompanyHealth, "accountId" | "deal">): Promise<{ id: number; email: string; name: string } | null> {
  if (h.deal) {
    const roles = await db.select({ contactId: opportunityContactRoles.contactId }).from(opportunityContactRoles)
      .where(and(eq(opportunityContactRoles.workspaceId, workspaceId), eq(opportunityContactRoles.opportunityId, h.deal.id)));
    if (roles.length) {
      const [c] = await db.select().from(contacts)
        .where(and(eq(contacts.workspaceId, workspaceId), inArray(contacts.id, roles.map((r) => r.contactId)), isNotNull(contacts.email))).limit(1);
      if (c?.email) return { id: c.id, email: c.email.toLowerCase(), name: printableName(c.firstName, c.lastName) };
    }
  }
  const [c] = await db.select().from(contacts)
    .where(and(eq(contacts.workspaceId, workspaceId), eq(contacts.accountId, h.accountId), isNotNull(contacts.email))).limit(1);
  return c?.email ? { id: c.id, email: c.email.toLowerCase(), name: printableName(c.firstName, c.lastName) } : null;
}
