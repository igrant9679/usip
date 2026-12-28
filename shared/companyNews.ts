/**
 * The "In the news" playbook's shared pieces (owner, 2026-12-27: "then In the
 * news"): the kinds of news, how a search is worded, and the sentence an email
 * opens on. Pure; the search and the people are server/services/companyNews.ts.
 */

export const NEWS_KINDS = ["funding", "launch", "leader"] as const;
export type NewsKind = (typeof NEWS_KINDS)[number];

export const NEWS_KIND_INFO: Record<NewsKind, { label: string; means: string; terms: string }> = {
  funding: { label: "Got funding", means: "the company itself received money: a grant, an award of funds, an investment or a loan. A grant a governor or an agency announced for a county or city, or for a project of its own, counts as received by it. Not a company that gave money to others, offered a grant, or asked for applications, proposals or bids, and not a county or city saying what it will spend or whom it funds.", terms: "(raises|funding|grant|awarded|investment|receives)" },
  launch: { label: "Launched something", means: "the company itself launched, opened or introduced a product, service, program or location. Not a year in review, a schedule, a closure, a toy or food drive, an incident or an arrest.", terms: "(launches|unveils|introduces|opens|announces)" },
  leader: { label: "Has a new leader", means: "the company itself appointed, hired or named a new senior leader, such as a chief executive, president, director or department head. Not someone leaving, a vacancy, an honor or award someone won, a ranking or a sports award.", terms: "(\"new CEO\"|appoints|names|hires|\"executive director\"|\"new president\")" },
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

/* ─── How a search is worded ──────────────────────────────────────────── */

/** How newspapers shorten a state, where that isn't also a word ("Miss.", "Ill.", "Mass.") and isn't the name itself. */
const SHORT_STATE: Record<string, string> = {
  Alabama: "Ala.", Arizona: "Ariz.", California: "Calif.", Colorado: "Colo.", Connecticut: "Conn.", "District of Columbia": "D.C.", Florida: "Fla.",
  Georgia: "Ga.", Indiana: "Ind.", Kansas: "Kan.", Kentucky: "Ky.", Maryland: "Md.", Michigan: "Mich.", Minnesota: "Minn.", Missouri: "Mo.",
  Montana: "Mont.", Nebraska: "Neb.", Nevada: "Nev.", "New Hampshire": "N.H.", "New Jersey": "N.J.", "New Mexico": "N.M.", "New York": "N.Y.",
  "North Carolina": "N.C.", "North Dakota": "N.D.", Oklahoma: "Okla.", Pennsylvania: "Pa.", "Rhode Island": "R.I.", "South Carolina": "S.C.",
  "South Dakota": "S.D.", Tennessee: "Tenn.", Vermont: "Vt.", Virginia: "Va.", "West Virginia": "W.Va.", Wisconsin: "Wis.", Wyoming: "Wyo.",
};
/**
 * The feed reads only about 35 words of a search, counting each "or" as one,
 * and ignores the rest without saying so. Measured 2026-12-28: five topics in
 * one search lost its time limit, and 80 of the 100 stories were too old. So no
 * search is longer than this: what doesn't fit becomes another search.
 */
export const NEWS_SEARCH_ROOM = 34;
/** The most searches of the audience's own states for one kind of news. An audience wider than that is found by searching the country. */
const LOCAL_SEARCHES_MAX = 5;

/** The room a piece of a search takes: its words, and its "or"s. */
export const newsSearchSize = (s: string): number => (s.match(/[\p{L}\p{N}]+/gu)?.length ?? 0) + (s.match(/\|/g)?.length ?? 0);
const anyOf = (terms: readonly string[]): string => `(${terms.map((t) => `"${t}"`).join("|")})`;
const widest = (lists: readonly (readonly string[])[]): number => Math.max(...lists.map((l) => newsSearchSize(anyOf(l))));
/** The lists joined into as few as fit the room. A list is never split. */
function pack(lists: readonly (readonly string[])[], room: number): string[][] {
  const out: string[][] = [];
  for (const l of lists) {
    const last = out[out.length - 1];
    if (last && newsSearchSize(anyOf([...last, ...l])) <= room) last.push(...l);
    else out.push([...l]);
  }
  return out;
}

/**
 * The searches for one kind of news (owner, 2026-12-28: "build both searches
 * and combine them"): `country` finds a story wherever it is, `local` those
 * that say one of the audience's states. On that day the two together had 91
 * headlines naming a county in Virginia, Maryland or North Carolina, where
 * the country alone had 29. A state is written both ways: "Va." alone found
 * more counties but hardly a credit union, "Virginia" alone the other way round.
 */
export function newsSearches(topics: readonly string[], kind: NewsKind, days: number, states: readonly string[] | null): { country: string[]; local: string[] } {
  // First, so that nothing can push it out.
  const start = `when:${Math.max(1, Math.floor(days))}d`;
  const { terms } = NEWS_KIND_INFO[kind];
  const room = NEWS_SEARCH_ROOM - newsSearchSize(`${start} ${terms}`);
  const phrases = (most: number) => topics.map((t) => { const both = bothForms(t); return newsSearchSize(anyOf(both)) <= most ? both : [t]; });
  const country = pack(phrases(room), room).map((t) => `${start} ${anyOf(t)} ${terms}`);
  if (!states) return { country, local: [] };

  // "Virginia" is also in "West Virginia", which took up to 14 of the first 45 places.
  const not = states.includes("Virginia") && !states.includes("West Virginia") ? ' -"West Virginia"' : "";
  const left = room - newsSearchSize(not);
  const searches = (form: (state: string) => string[]) => {
    const what = phrases(Math.floor(left / 2));
    const where = pack(states.map(form), left - widest(what));
    return pack(what, left - widest(where)).flatMap((t) => where.map((s) => `${start} ${anyOf(t)} ${terms} ${anyOf(s)}${not}`));
  };
  const both = searches((s) => (s === "District of Columbia" || !SHORT_STATE[s] ? [SHORT_STATE[s] ?? s] : [s, SHORT_STATE[s]!]));
  if (both.length <= 2) return { country, local: both };
  const short = searches((s) => [SHORT_STATE[s] ?? s]);
  return { country, local: short.length <= LOCAL_SEARCHES_MAX ? short : [] };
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

/** "announces its community funding awards", "names grant recipients": the same, with nobody named. */
const NAMES_WHO_GETS_IT = /\b(?:announces|names|selects|approves|unveils)\b[^.;]{0,60}?\b(?:funding|grants?|scholarships?) (?:awards|awardees|recipients|winners)\b/i;
/** A county that "announces $20 million investment" is spending it, where a company that does has often raised it. */
const PLACE = /^(?:the )?(?:county|city|town|township|village|borough) of |\b(?:county|parish|borough|township)$/i;
const SPENDS = /\b(?:announces|approves|allocates|budgets|commits|earmarks|invests|pledges|proposes|sets aside)\b[^.;]{0,30}?\$\s?\d/i;
const COMES_FROM_ELSEWHERE = /\b(?:from|federal|state|grant|loan|award|awarded|receiv\w+)\b/i;

/** Some papers print "Pine Co." for Pine County. */
export const countyInFull = (headline: string): string => headline.replace(/\bCo\.(?![a-z])/g, "County");
/** What a headline says after a company's name; nothing when it doesn't name it. */
function afterName(headline: string, company: string): string {
  const text = countyInFull(headline), name = countyInFull(company);
  const at = text.toLowerCase().indexOf(name.toLowerCase());
  return at >= 0 ? text.slice(at + name.length) : "";
}
const isPlace = (company: string): boolean => PLACE.test(countyInFull(company).trim());

/** Is the story about the company giving or spending money, or asking others to apply for it? Then it has no news to be congratulated on. */
export function givesMoneyAway(headline: string, company: string): boolean {
  const after = afterName(headline, company);
  return ASKS_OTHERS.test(headline) || GIVES.test(after) || NAMES_WHO_GETS_IT.test(after) || (isPlace(company) && SPENDS.test(after) && !COMES_FROM_ELSEWHERE.test(after));
}

/** "Pine County Public Schools names superintendent" is the school district's news, not the county's. */
const SCHOOLS_NEXT = /^\s+(?:(?:public|area|city|community|unified)\s+){0,2}schools?\b/i;
export const isItsSchools = (headline: string, company: string): boolean => isPlace(company) && SCHOOLS_NEXT.test(afterName(headline, company));

/** "receives Inspector of the Year Award": an honor, not a new leader and not money, unless the headline speaks of money. */
const HONOR = /\b(?:receives?|received|wins?|won|earns?|earned|named|honou?red|recogni[sz]ed|nominated|finalists?)\b[^.;]{0,90}?\b(?:awards?|honou?rs|medals?|prizes?|certification|accreditation|of the year|hall of fame)\b/i;
const MONEY = /\$\s?\d|\b(?:grants?|fund(?:s|ed|ing)?|loans?|million|federal)\b/i;
const IN_REVIEW = /\b(?:year|month|week|20\d\d) in review\b/i;

/** "Police chief announces retirement": someone is going, and the headline names nobody who comes. */
const LEAVES = /\b(?:announces (?:(?:his|her|their) )?(?:retirement|resignation|departure)(?! (?:plan|saving|communit|home|benefit|program|fund|cent|living|village|account|service))|to retire|retires|retiring|resigns|step(?:s|ping) down)\b/i;
const COMES = /\b(?:names?|named|appoint(?:s|ed)?|hire[sd]?|taps|select(?:s|ed)?|promote[sd]?|picks?|welcomes?|succe\w+|replac\w+|interim|acting|new)\b/i;

/**
 * "announces holiday closures", "announces cyber incident": a notice to the
 * public. Only when the notice is itself what is announced, so the words
 * between are its own ("temporary road"), and what follows doesn't make it
 * something else ("incident response team", "closure of its funding round").
 */
const NOTICE = new RegExp(
  "\\b(?:announce[sd]?|posts|releases|unveils|issues|reports|confirms|discloses)\\s+"
  + "(?:(?!\\b(?:after|ahead|amid|and|as|at|before|behind|by|despite|during|following|for|from|in|into|of|on|since|to|with|without)\\b)[^.;:]){0,60}?"
  + "\\b(?:schedules?|(?:holiday|office|modified|reduced|adjusted)\\s+(?:\\w+\\s+)?hours"
  + "|closures?(?!\\s+of\\b[^.;]*(?:\\$|\\b(?:rounds?|series|financing|funding|funds?|acquisition|merger|deal|sale)\\b))"
  + "|incidents?|cyber\\s?-?attacks?|(?:data|security)\\s+breach(?:es)?|outages?)"
  + "(?=\\s*(?:$|[,;:.!?|()'\"\u2019\u201d\u2013\u2014])|\\s+(?:-|after|ahead|affecting|along|amid|and|as|at|because|beginning|by|due|during|following|for|from|impacting|in|involving|near|of|on|over|starting|through|to|until|with)(?:\\s|$))",
  "i",
);
/** "launches holiday toy drive": people are asked to give things. A street can be called Holiday Drive. */
const COLLECTS = /\b(?:toy|food|coat|blood|clothing|diaper|gift|blanket|sock|book|donation|suppl(?:y|ies)) drives?\b/i;

/** Is it an honor somebody won, somebody leaving, a look back over the year, a notice to the public or a collection? Nothing was launched, nobody was hired and no money came. */
export const isNoNews = (headline: string): boolean => IN_REVIEW.test(headline) || NOTICE.test(headline) || COLLECTS.test(headline) || (HONOR.test(headline) && !MONEY.test(headline)) || (LEAVES.test(headline) && !COMES.test(headline));

/* ─── Where a company in the news stands ───────────────────────────────── */

export const NEWS_COMPANY_STATUS = {
  ready: "Ready",
  needs_state: "Choose its state first",
  outside: "Outside this audience's states",
  needs_people: "Nobody here in this role yet",
  searching: "Still looking for people here",
  found_unsaved: "Found someone, not saved yet",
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

/** Statuses a search for people can change: not searched yet, or one that was paid for and not finished. */
export const canLookForPeople = (s: NewsCompanyStatus): boolean => s === "needs_people" || s === "searching" || s === "found_unsaved";

/** Searched to the end with nobody to show for it: looked at again only when someone picks it. */
export const canLookAgain = (s: NewsCompanyStatus): boolean => s === "nobody_found";
