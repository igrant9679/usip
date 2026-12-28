/**
 * The "In the news" playbook's shared pieces (owner, 2026-12-27: "then In the
 * news"): the kinds of news, how a search is worded, and the sentence an email
 * opens on. Pure; the search and the people are server/services/companyNews.ts.
 */

export const NEWS_KINDS = ["funding", "launch", "leader"] as const;
export type NewsKind = (typeof NEWS_KINDS)[number];

export const NEWS_KIND_INFO: Record<NewsKind, { label: string; means: string; terms: string }> = {
  funding: { label: "Got funding", means: "the company itself received money: a grant, an award of funds, an investment or a loan. Not a company that gave money to others, offered a grant, or asked for applications, proposals or bids.", terms: "(raises OR funding OR grant OR awarded OR investment OR receives)" },
  launch: { label: "Launched something", means: "the company itself launched, opened or introduced a product, service, program or location.", terms: "(launches OR unveils OR introduces OR opens OR announces)" },
  leader: { label: "Has a new leader", means: "the company itself appointed, hired or named a new senior leader, such as a chief executive, president, director or department head. Not an honor, a ranking or a sports award.", terms: "(\"new CEO\" OR appoints OR names OR hires OR \"executive director\" OR \"new president\")" },
};

export const NEWS_WITHIN_DAYS = [14, 30, 60] as const;
/** The most people written to at one company: the closest matches, not everyone. */
export const NEWS_PEOPLE_PER_COMPANY = 2;
/** The most companies one press looks for people at. */
export const NEWS_LOOKUP_COMPANIES = 25;
/** The most companies one campaign is started for. */
export const NEWS_COMPANIES_MAX = 60;

export const NEWS_TOPICS_MAX = 5;

/** What someone typed to search for, as separate phrases: "credit unions, community banks" is two. */
export function newsTopics(raw: string | null | undefined): string[] {
  const out: string[] = [];
  for (const part of String(raw ?? "").split(/[,;\n]+/)) {
    // Letters, figures and the marks names use: a quote, bracket or colon would be read as a search command.
    const topic = part.replace(/[^\p{L}\p{N}&'. -]+/gu, " ").replace(/\s+/g, " ").replace(/^[-. ]+|[-. ]+$/g, "").slice(0, 60).trim();
    if (topic.length >= 3 && !out.some((x) => x.toLowerCase() === topic.toLowerCase())) out.push(topic);
  }
  return out.slice(0, NEWS_TOPICS_MAX);
}

/** "credit unions" also finds "credit union", and the other way round. */
function bothForms(topic: string): string[] {
  if (/[^s]s$/i.test(topic)) return [topic, /ies$/i.test(topic) ? `${topic.slice(0, -3)}y` : topic.slice(0, -1)];
  return /s$/i.test(topic) ? [topic] : [topic, /[^aeiou]y$/i.test(topic) ? `${topic.slice(0, -1)}ies` : `${topic}s`];
}

/** One search of the news feed: these topics, this kind of news, this recent. */
export function newsQuery(topics: readonly string[], kind: NewsKind, days: number): string {
  return `(${topics.flatMap(bothForms).map((t) => `"${t}"`).join(" OR ")}) ${NEWS_KIND_INFO[kind].terms} when:${Math.max(1, Math.floor(days))}d`;
}

/**
 * What the search box starts with for an audience: its name when it is a
 * sector, else its industries. A headline says "Pine County names…", hardly
 * ever "county government": on 2026-12-27 the one word found 100 stories
 * where the phrase found 31, and more of them about a county.
 */
export function suggestedTopics(audience: { name: string; industries: readonly string[] }, isSector: boolean): string {
  const from = isSector || audience.industries.length === 0 ? [audience.name] : audience.industries.slice(0, 3);
  return newsTopics(from.map((x) => x.trim().replace(/^(county|city|town|township|village|borough|parish) governments?$/i, "$1")).join(", ")).join(", ");
}

export type NewsFact = { headline: string; publisher: string | null; publishedAt: Date | string };

/** "December 4, 2026", by the calendar day the story was dated. */
function storyDay(at: Date | string): string {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? "" : new Intl.DateTimeFormat("en-US", { timeZone: "UTC", dateStyle: "long" }).format(d);
}

/**
 * The news as the fact an email opens on. It is the headline as it was
 * printed, with where and when: the writer puts it in its own words, and has
 * nothing beyond it to claim.
 */
export function newsHook(n: NewsFact): string {
  const when = storyDay(n.publishedAt);
  return `In the news${when ? ` on ${when}` : ""}: "${n.headline.replace(/"/g, "'").slice(0, 260)}"${n.publisher ? ` (${n.publisher.slice(0, 80)})` : ""}`;
}

/** The writers' guidance for a campaign that opens with news. */
export function inTheNewsGuidance(offer: string | null | undefined): string {
  const what = String(offer ?? "").replace(/\s+/g, " ").trim();
  return [
    "Open the first email with the news about their company given as the primary hook, in one plain sentence of your own. Say only what the headline says: add no detail, amount or opinion it doesn't give.",
    "If the person you are writing to is the one the news is about, congratulate them directly. Otherwise mention it as news about their organization.",
    "Then say in one line who we are and why the news made us think of them.",
    what ? `What we offer them: ${what}` : null,
    "Later emails can refer back to the news once, briefly. Keep each email short. End with one easy question. Never invent a result, a client or a number.",
  ].filter(Boolean).join("\n");
}

/** "begins accepting funding proposals", "opens grant applications": it is asking others to apply. */
const ASKS_OTHERS = /\b(?:(?:accept|seek|invit|request|solicit|tak)(?:s|es|ing)?\b[^.;:]{0,60}|call(?:s|ing)? for\b[^.;:]{0,40}|open(?:s|ing)?\s(?:\w+\s){0,3})\b(?:applications|proposals|bids)\b/i;
/** "awards $2M to nonprofits": it is the one giving. Read after its name; "awarded $2M" is money it received. */
const GIVES = /\b(?:awards|gives|donates|distributes|provides|offers|hands out)\b(?!\s(?:an?\s)?(?:update|look|preview|overview|report|details|thanks|tips))[^.;]{0,50}?(?:\$\s?\d|\b(?:grants?|funding|funds|scholarships?|loans?|donations?)\b)/i;

/** Is the story about the company giving money, or asking others to apply for it? Then it has no news to be congratulated on. */
export function givesMoneyAway(headline: string, company: string): boolean {
  const at = headline.toLowerCase().indexOf(company.toLowerCase());
  return ASKS_OTHERS.test(headline) || (at >= 0 && GIVES.test(headline.slice(at + company.length)));
}

/* ─── Where a company in the news stands ───────────────────────────────── */

export const NEWS_COMPANY_STATUS = {
  ready: "Ready",
  needs_state: "Choose its state first",
  outside: "Outside this audience's states",
  needs_people: "Nobody here in this role yet",
  nobody_found: "Looked, and found nobody in this role",
  people_held: "The people here can't be added",
  customer: "Already a customer",
  open_deal: "Has a deal open",
  do_not_contact: "Marked do not contact now",
} as const;
export type NewsCompanyStatus = keyof typeof NEWS_COMPANY_STATUS;

/** The states an audience keeps to, in a sentence: named when they are few. */
export function statesInWords(states: readonly string[]): string {
  if (states.length > 4) return `this audience's ${states.length} states`;
  return states.length < 2 ? states.join("") : `${states.slice(0, -1).join(", ")} and ${states[states.length - 1]}`;
}

/** Statuses a search for people can change. */
export const canLookForPeople = (s: NewsCompanyStatus): boolean => s === "needs_people";
