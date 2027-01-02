/**
 * Who a reply tells you to write to instead (2026-12-31).
 *
 * "I'm no longer with the school. Please contact Dana Reyes at dreyes@…" is
 * the warmest lead there is, and it was lost: only a reply the classifier
 * filed as a referral was followed up, while the same sentence arrives as
 * "left the company" and as an away note. Of 22 real replies, five named a
 * colleague and their address.
 *
 * Read from the words of the reply, without AI: an address that is written
 * there, and the name written beside it. Never one of our own addresses, the
 * quoted history, a shared inbox or the sender themself, and never a guess
 * shown as a fact: where only the address is there, the name is left to the
 * person who adds them.
 */
import { and, eq, inArray } from "drizzle-orm";
import { accounts, activities, contacts, prospects, type emailReplies } from "../../drizzle/schema";
import { isGenericInboxEmail } from "../../shared/genericEmail";
import type { getDb } from "../db";
import { businessDomainFromEmail, normalizeDomain } from "./company/normalize";
import { replyText } from "./emailText";
import { normalizePersonNamePair } from "./enrichment/personName";
import { isAutomatedAddress, ownMailboxEmails } from "./introductions";
import { upsertPersonForRow } from "./personLink";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
export type ReplyRow = Pick<typeof emailReplies.$inferSelect,
  "id" | "fromEmail" | "fromName" | "bodyText" | "bodyHtml" | "replyClass" | "receivedAt" | "prospectId" | "contactId" | "leadId" | "accountId"> & { subject?: string | null };
/** Someone a reply names. `written`: their name stands there; otherwise it is "" or spelled from the address, for a person to check. `said` is their sentence. */
export type Named = { email: string; firstName: string; lastName: string; written: boolean; said: string };

const ADDRESS = /[a-z0-9][a-z0-9._%+'-]{0,63}@[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63}){1,5}/gi;

/** What the sender wrote: the email they answer, quoted below it, is cut off. */
export function ownWords(text: string): string {
  const s = String(text ?? "").slice(0, 8_000).replace(/\r\n?/g, "\n").split("\n").filter((l) => !/^[ \t]*>/.test(l)).join("\n");
  const marks = [
    /^[ \t]*On [^\n]{5,200}(?:\n[^\n]{0,200})?wrote:[ \t]*$/m,
    /^[ \t]*-{2,}[ \t]*(?:Original|Forwarded) (?:Message|Appointment)/im,
    /^[ \t]*_{10,}[ \t]*$/m,
    /^[ \t]*\*?From:\*?[ \t]+\S/m,
  ].map((re) => s.search(re)).filter((i) => i > 0);
  return marks.length ? s.slice(0, Math.min(...marks)) : s;
}

const words = (s: string) => new Set(s.split(" "));
/** Capitalised words beside a name that are not part of it: "please contact Principal Dana Reyes at". */
const BEFORE_A_NAME = words(
  "please kindly contact email e-mail call ask reach write see direct forward for to with our my the your his her their new interim acting assistant associate deputy vice "
  + "senior junior executive chief general managing head director manager president principal superintendent dean coach pastor father sister rabbi reverend officer coordinator "
  + "administrator secretary treasurer chair chairman chairwoman chairperson partner founder owner colleague coworker successor replacement supervisor boss "
  + "ceo cfo coo cto cio cmo chro cpo cro cso ciso evp svp vp avp md cgmo hr it dr mr mrs ms miss mx prof professor sir hon rev and or is at via by if i we you they he she thanks thank hello hi dear regards",
);
/** Words that make it a desk and not a person: "contact the Admissions Office at". */
const NOT_A_PERSON = words(
  "office team department dept desk support service services admissions relations resources school schools academy university college institute inc llc ltd plc corp corporation company "
  + "group foundation association society trust bank center centre church ministry agency council committee board help public media press human customer client general front main accounts accounting "
  + "operations finance marketing sales communications enquiries inquiries information technology program programs grants development facilities security reception hotline "
  + "monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december holiday thanksgiving christmas",
);
const PARTICLE = words("van von der den de del della di da dos du la le el al bin ibn ter ten st st.");
const CAPITALISED = /^\p{Lu}[\p{L}\p{M}'’.-]*$/u;
const bare = (w: string) => w.replace(/[.,;:!?"“”()<>[\]]+$/g, "").replace(/^["“”()<>[\]]+/, "");
const key = (w: string) => w.normalize("NFD").replace(/[^\p{L}]/gu, "").toLowerCase();

/** The names in a stretch of one sentence, in order. A comma or a bracket ends a name. */
function namesIn(stretch: string): string[][] {
  const out: string[][] = [];
  let run: string[] = [];
  const flush = () => {
    let r = run;
    run = [];
    while (r.length && (BEFORE_A_NAME.has(key(r[0]!)) || PARTICLE.has(r[0]!.toLowerCase()))) r = r.slice(1);
    while (r.length && (PARTICLE.has(r[r.length - 1]!.toLowerCase()) || BEFORE_A_NAME.has(key(r[r.length - 1]!)))) r = r.slice(0, -1);
    const full = r.filter((w) => key(w).length > 1);
    if (full.length < 2 || r.length > 5 || r.some((w) => NOT_A_PERSON.has(key(w)) || BEFORE_A_NAME.has(key(w)))) return;
    out.push(r);
  };
  for (const raw of stretch.split(" ")) {
    if (!raw) continue;
    if (/^["“”(<[]/.test(raw)) flush();
    const w = bare(raw);
    if (CAPITALISED.test(w) || (run.length > 0 && PARTICLE.has(w.toLowerCase()))) run.push(w);
    else flush();
    // An initial keeps its full stop: "Dana M. Reyes".
    if (/[,;:!?)>\]"”]$/.test(raw) || (/\.$/.test(raw) && key(raw).length > 2)) flush();
  }
  flush();
  return out;
}

/** Does this name belong to this address: the surname or the first name is in it, or initials and surname are. */
function fitsAddress(name: string[], email: string): boolean {
  const local = key(email.split("@")[0]!);
  const first = key(name[0]!), last = key(name[name.length - 1]!);
  return (last.length > 2 && local.includes(last)) || (first.length > 2 && local.includes(first)) || local === first[0]! + last[0]!;
}

/** Only "at", "by email", a title or a bracket stands between the name and the address. */
const BESIDE = /^[\s,(<[:–—-]*(?:\([^()]{0,60}\)|,? ?[^,.;:]{2,60},)?\s*(?:(?:at|on|via|by|using|is|e-?mail|address|her|his|their|the|new|following|directly)\b[\s:,]*)*[<(["'\s:–—-]*$/i;
const standsBeside = (name: string[], before: string) => {
  const last = name[name.length - 1]!, i = before.lastIndexOf(last);
  return i >= 0 && BESIDE.test(before.slice(i + last.length).replace(/^\./, ""));
};

const nameKeys = (...names: Array<string | null | undefined>) =>
  new Set(names.flatMap((n) => String(n ?? "").split(/[\s,]+/)).map(key).filter((k) => k.length > 2));
const isSender = (name: string[], sender: Set<string>) => sender.has(key(name[name.length - 1]!)) && sender.has(key(name[0]!));

/** "dana.reyes@" spells a name; "front.desk@" doesn't. Offered for the person to check, never used by itself. */
function spelledByAddress(email: string): string[] {
  const m = /^([a-z]{2,})[._]([a-z]{3,})$/i.exec(email.split("@")[0]!);
  const parts = m ? [m[1]!, m[2]!] : [];
  return parts.some((p) => NOT_A_PERSON.has(p.toLowerCase()) || BEFORE_A_NAME.has(p.toLowerCase())) ? [] : parts.map((p) => p[0]!.toUpperCase() + p.slice(1).toLowerCase());
}

const SENTENCE_END = /(?<!\b(?:Dr|Mr|Mrs|Ms|Prof|St|Jr|Sr|\p{Lu}))[.!?]\s+(?=\p{Lu})/gu;
const sameHouse = (a: string, b: string) => !!a && !!b && (a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`));

/** Replies that say "write to somebody else": there an address counts without a name beside it. */
const POINTS_ELSEWHERE = ["person_referral", "already_left_company_or_not_right_person"];

/**
 * The people a reply names, at most three. In a reply that points elsewhere,
 * any address counts; in every other one, an away note above all, only
 * somebody at the sender's own company whose name is written there.
 */
export function namedInReply(reply: Pick<ReplyRow, "fromEmail" | "fromName" | "bodyText" | "bodyHtml" | "replyClass">, ownEmails: string[]): Named[] {
  const from = String(reply.fromEmail ?? "").trim().toLowerCase();
  const own = new Set(ownEmails.map((e) => e.toLowerCase()));
  const ownDomains = ownEmails.map((e) => businessDomainFromEmail(e)).filter(Boolean);
  const sender = nameKeys(reply.fromName);
  const elsewhere = POINTS_ELSEWHERE.includes(String(reply.replyClass ?? ""));
  const seen = new Set<string>();
  const out: Named[] = [];
  for (const block of ownWords(replyText(reply)).split(/\n[ \t]*\n/)) {
    const p = block.replace(/\s+/g, " ").trim();
    let read = 0;
    for (const m of Array.from(p.matchAll(ADDRESS))) {
      const email = m[0].toLowerCase().replace(/^mailto:/, "");
      const at = m.index!, start = Math.max(read, at - 240);
      read = at + m[0].length;
      const domain = email.split("@")[1]!;
      if (seen.has(email) || email === from || own.has(email) || ownDomains.some((d) => sameHouse(d, domain)) || isAutomatedAddress(email) || isGenericInboxEmail(email)) continue;
      seen.add(email);
      let before = p.slice(start, at);
      const ends = Array.from(before.matchAll(SENTENCE_END));
      const cut = ends.length ? ends[ends.length - 1]!.index! + ends[ends.length - 1]![0].length : 0;
      before = before.slice(cut);
      const found = namesIn(before).filter((n) => !isSender(n, sender));
      const after = /^[>\])]*\s*\(([^()]{3,60})\)/.exec(p.slice(read));
      const name = found.filter((n) => fitsAddress(n, email)).pop() ?? found.filter((n) => standsBeside(n, before)).pop() ?? (after ? namesIn(after[1]!).filter((n) => !isSender(n, sender))[0] : undefined);
      if (!name && !elsewhere) continue;
      if (!elsewhere && !sameHouse(domain, from.split("@")[1] ?? "")) continue;
      const spelled = name ?? spelledByAddress(email);
      if (spelled.length && isSender(spelled, sender)) continue;
      const pair = spelled.length ? normalizePersonNamePair(spelled[0]!, spelled.slice(1).join(" ")) : { firstName: "", lastName: "" };
      const rest = p.slice(read);
      const stop = rest.search(/[.!?](?:\s|$)/);
      out.push({
        email: email.slice(0, 320),
        firstName: (pair.firstName ?? "").slice(0, 80), lastName: (pair.lastName ?? "").slice(0, 80), written: !!name,
        said: `${before}${m[0]}${rest.slice(0, stop < 0 ? 0 : Math.min(stop + 1, 120))}`.trim().slice(0, 300),
      });
      if (out.length >= 3) return out;
    }
  }
  return out;
}

/** Words that say the sender's own address is another one now. */
const ADDRESS_CHANGED = /\bnew (?:work |personal |business |private )?(?:e-?mail|address|inbox|mailbox)\b|\b(?:e-?mail(?: address)?|address) (?:(?:has|have|is|was|will|be|been|now|recently) )*chang(?:ed|ing)\b|\bupdate your (?:records|address book|contacts?|contact list)\b/i;
const MINE = /\bmy (?:new|work|personal|business|private|e-?mail|address)\b|\b(?:reach|contact|e-?mail|write(?: to)?|send (?:(?:it|this|them|e-?mails?) )?to) me\b/i;
/** "ann@… is my new email". */
const IS_MY_NEW = /^[>\])'"]*,? (?:is|will be) my new\b/i;

/**
 * The address the sender gives for themselves in place of the one they wrote
 * from (2027-01-02): "From now on, use my new address, ann@…". Null where the
 * reply gives a colleague's, or only repeats one in its signature.
 */
export function newAddressIn(reply: Pick<ReplyRow, "fromEmail" | "fromName" | "bodyText" | "bodyHtml">): string | null {
  const from = String(reply.fromEmail ?? "").trim().toLowerCase();
  const sender = nameKeys(reply.fromName);
  const senderName = String(reply.fromName ?? "").split(/[\s,]+/).filter((w) => key(w).length > 1);
  for (const block of ownWords(replyText(reply)).split(/\n[ \t]*\n/)) {
    const p = block.replace(/\s+/g, " ").trim();
    let read = 0;
    for (const m of Array.from(p.matchAll(ADDRESS))) {
      const email = m[0].toLowerCase();
      const at = m.index!, before = p.slice(Math.max(read, at - 240), at);
      read = at + m[0].length;
      if (email === from || isAutomatedAddress(email) || isGenericInboxEmail(email)) continue;
      if (IS_MY_NEW.test(p.slice(read))) return email.slice(0, 320);
      if (!ADDRESS_CHANGED.test(before)) continue;
      if (namesIn(before).some((n) => !isSender(n, sender) && (fitsAddress(n, email) || standsBeside(n, before)))) continue;
      if (MINE.test(before) || (senderName.length > 1 && fitsAddress(senderName, email))) return email.slice(0, 320);
    }
  }
  return null;
}

/** For each reply, the new address its sender gives, unless our record of them has it already. */
export async function newAddresses(db: Db, workspaceId: number, replies: Array<Pick<ReplyRow, "id" | "fromEmail" | "fromName" | "bodyText" | "bodyHtml" | "prospectId" | "contactId">>): Promise<Map<number, string>> {
  const given = replies.flatMap((r) => { const to = newAddressIn(r); return to ? [{ r, to }] : []; });
  const out = new Map(given.map((g) => [g.r.id, g.to]));
  const ids = (k: "prospectId" | "contactId") => Array.from(new Set(given.map((g) => g.r[k]).filter((x): x is number => !!x)));
  const [people, known] = await Promise.all([
    ids("prospectId").length ? db.select({ id: prospects.id, email: prospects.email }).from(prospects).where(and(eq(prospects.workspaceId, workspaceId), inArray(prospects.id, ids("prospectId")))) : [],
    ids("contactId").length ? db.select({ id: contacts.id, email: contacts.email }).from(contacts).where(and(eq(contacts.workspaceId, workspaceId), inArray(contacts.id, ids("contactId")))) : [],
  ]);
  for (const { r, to } of given) {
    const has = (rows: Array<{ id: number; email: string | null }>, id: number | null) => rows.some((x) => x.id === id && String(x.email ?? "").trim().toLowerCase() === to);
    if (has(people, r.prospectId) || has(known, r.contactId)) out.delete(r.id);
  }
  return out;
}

/** Either way of writing a word's first letter: a pattern that tells a name by its capital can't ignore case. */
const eitherCase = (words: string) => words.replace(/(^|[| ])(\p{Ll})/gu, (_all, before: string, first: string) => `${before}[${first.toUpperCase()}${first}]`);
const NOT_A_JOB = eitherCase(String.raw`committee|subcommittee|project|team|program|programme|initiative|task force|working group|panel|process|effort|campaign|list|account|vendor|provider|supplier|carrier|location|branch|campus|board(?! of\b)`);
/**
 * "No longer part of the purchasing committee", "no longer with that vendor":
 * something given up, not the job. Taken for leaving, it marked an address that
 * still works as invalid (2026-12-31).
 */
const GIVEN_UP = String.raw`(?! (?:(?:with|of|at|for|by) )?(?:[Yy]our\b|(?:that )?(?:(?!(?:and|or|but|so|as|since|because|that|which|who|at|on|in|for|to|from)\b)[\p{L}\p{N}'’&-]+ ){0,4}(?:${NOT_A_JOB})(?:e?s)?\b))`;
const EMPLOYER = String.raw`(?:company|organi[sz]ation|firm|school|district|college|university|agency|foundation|bank|business)`;
const NO_LONGER = String.raw`no longer (?:be )?(?:with\b|employed\b|(?:work|works|working) (?:at\b(?! (?:home|night|weekends|the moment|this time)\b)|for\b|here\b|with\b(?= (?:us|them|(?:(?:the|this|our) )?${EMPLOYER})\b))|(?:a )?part of\b|affiliated\b|associated\b)${GIVEN_UP}`;
/** "I have left the school for the holidays" is an away note. */
const FOR_A_WHILE = String.raw`(?! (?:early|today|now for|until|on|for (?:the |a |my |our )?(?:day|night|evening|week|weekend|month|summer|winter|spring|fall|autumn|year|holidays?|break|vacation|leave|few|christmas|thanksgiving))\b)`;
const LEFT_JOB = String.raw`left (?:(?:my|his|her|their|the) (?:role|position|job|post)\b|(?:the |our )?${EMPLOYER}\b)${FOR_A_WHILE}`;
const I_LEFT = new RegExp(String.raw`\bI(?:[’']m| am| will| have|[’']ve)? (?:now |recently |since )?(?:${NO_LONGER}|${LEFT_JOB}|retired\b)`, "iu");
const THEY_LEFT = new RegExp(String.raw`(\p{Lu}[\p{L}'’-]+(?: \p{Lu}[\p{L}'’.-]*){0,3}) (?:is |has |will )?(?:now |recently |since )?(?:${NO_LONGER}|${LEFT_JOB}|retired\b)`, "gu");

/**
 * Does the reply say that the person we wrote to has left? "I am no longer
 * with …", or the same about somebody of their name. "Sam is no longer here,
 * I took over" says nothing about the one who writes it.
 */
export function saysTheyLeft(text: string, ...names: Array<string | null | undefined>): boolean {
  const s = ownWords(text).replace(/\s+/g, " ");
  if (I_LEFT.test(s)) return true;
  const them = nameKeys(...names);
  return Array.from(s.matchAll(THEY_LEFT)).some((m) => {
    const said = m[1]!.split(" ").map(key).filter((k) => k.length > 2 && !BEFORE_A_NAME.has(k));
    return said.length > 0 && them.has(said[said.length - 1]!);
  });
}

/** A mail program can put it in front of the subject, and leave the text empty: "No longer with Pine County Re: …". */
const SUBJECT_LEFT = new RegExp(String.raw`^[^\p{L}]*(?:I(?:[’']m| am) )?${NO_LONGER}`, "iu");

/** The same of an email as it is stored: does it say that its sender no longer works there? */
export const saysItsSenderLeft = (r: { fromName?: string | null; subject?: string | null; bodyText?: string | null; bodyHtml?: string | null }): boolean =>
  SUBJECT_LEFT.test(String(r.subject ?? "").replace(/\s+/g, " ")) || saysTheyLeft(replyText(r), r.fromName);

/** For each reply, the people it names and who of them is in People already. */
export async function namedPeople(db: Db, workspaceId: number, replies: ReplyRow[]): Promise<Map<number, Array<Named & { personId: number | null }>>> {
  const out = new Map<number, Array<Named & { personId: number | null }>>();
  // Most replies hold no second address: nothing is asked for those.
  const own = replies.some((r) => namedInReply(r, []).length > 0) ? await ownMailboxEmails(db, workspaceId) : [];
  const found = replies.map((r) => [r.id, namedInReply(r, own)] as const).filter(([, n]) => n.length > 0);
  const emails = Array.from(new Set(found.flatMap(([, n]) => n.map((x) => x.email))));
  if (!emails.length) return out;
  const known = await db.select({ id: prospects.id, email: prospects.email }).from(prospects)
    .where(and(eq(prospects.workspaceId, workspaceId), inArray(prospects.email, emails)));
  const idOf = new Map(known.map((p) => [String(p.email ?? "").toLowerCase(), p.id]));
  for (const [id, named] of found) out.set(id, named.map((n) => ({ ...n, personId: idOf.get(n.email) ?? null })));
  return out;
}

/** The company the sender works for, as our records have it. */
export async function employerOf(db: Db, workspaceId: number, reply: Pick<ReplyRow, "prospectId" | "contactId" | "accountId" | "fromEmail">): Promise<{ name: string | null; domain: string | null }> {
  if (reply.prospectId) {
    const [p] = await db.select({ name: prospects.company, domain: prospects.companyDomain }).from(prospects)
      .where(and(eq(prospects.workspaceId, workspaceId), eq(prospects.id, reply.prospectId))).limit(1);
    if (p?.name) return p;
  }
  let accountId = reply.accountId ?? null;
  if (!accountId && reply.contactId) {
    const [c] = await db.select({ accountId: contacts.accountId }).from(contacts)
      .where(and(eq(contacts.workspaceId, workspaceId), eq(contacts.id, reply.contactId))).limit(1);
    accountId = c?.accountId ?? null;
  }
  if (accountId) {
    const [a] = await db.select({ name: accounts.name, domain: accounts.domain }).from(accounts)
      .where(and(eq(accounts.workspaceId, workspaceId), eq(accounts.id, accountId))).limit(1);
    if (a) return a;
  }
  return { name: null, domain: null };
}

/**
 * Put someone a reply names into People, at the sender's company when their
 * address is there, with the sentence that named them on their timeline.
 * Nobody is written to. Null when the pair of names is no name.
 */
export async function addNamedPerson(
  db: Db, workspaceId: number, reply: ReplyRow,
  who: Pick<Named, "email" | "firstName" | "lastName" | "said">, actorUserId: number | null,
): Promise<{ personId: number; created: boolean; name: string } | null> {
  const firstName = who.firstName.trim(), lastName = who.lastName.trim();
  if (!firstName) return null;
  const domain = businessDomainFromEmail(who.email);
  const atSenders = sameHouse(domain, businessDomainFromEmail(reply.fromEmail));
  const employer = atSenders ? await employerOf(db, workspaceId, reply) : null;
  const person = await upsertPersonForRow(workspaceId, {
    firstName, lastName, email: who.email, linkedinUrl: null, phone: null, title: null,
    companyName: employer?.name ?? null, companyDomain: normalizeDomain(employer?.domain) || domain || null,
  } as never, { source: "referral", confidence: 70 }, { allowNameOnly: true });
  if (!person) return null;
  const by = reply.fromName?.trim() || reply.fromEmail;
  const subject = `Named by ${by} in a reply`.slice(0, 240);
  // Added by hand and then again by "Apply": it is on their timeline once.
  const [told] = await db.select({ id: activities.id }).from(activities).where(and(
    eq(activities.workspaceId, workspaceId), eq(activities.relatedType, "prospect"), eq(activities.relatedId, person.personId), eq(activities.subject, subject),
  )).limit(1);
  if (!told) {
    await db.insert(activities).values({
      workspaceId, type: "system", relatedType: "prospect", relatedId: person.personId, actorUserId, occurredAt: new Date(),
      subject, body: `${by} wrote: "${who.said}"`,
    } as never);
  }
  return { personId: person.personId, created: person.created, name: [firstName, lastName].filter(Boolean).join(" ") };
}
