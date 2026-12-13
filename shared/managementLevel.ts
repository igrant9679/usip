/**
 * The People list's "Management level" filter (sweep 2026-12-12).
 *
 * It read the Seniority column alone, which only a CSV import fills, so a
 * discovered "VP of Sales" never appeared under VP. A person with no seniority
 * on file is now read by their job title.
 *
 * `title` is a pattern for REGEXP over the lowercased title, written with
 * character classes rather than \b so every MySQL reads it, and JavaScript too.
 */
export const MANAGEMENT_LEVELS = ["c-level", "vp", "director", "manager", "senior", "entry", "owner", "partner"] as const;
export type ManagementLevel = (typeof MANAGEMENT_LEVELS)[number];

const word = (alternatives: string) => `(^|[^a-z])(${alternatives})([^a-z]|$)`;

// The shapes below come from the titles in the live workspaces (2026-12-12).

/** Works for somebody at the level: "Executive Assistant to CEO", "Office of the Chief Information Officer". */
const WORKS_FOR = "(assistant|coordinator|secretary|specialist|aide) to|office of (the )?chief";
/** "president" with no "vice" before it. Asked of the word itself: "Senior Vice President & Chief People Officer" is C-level. */
const PRESIDENT = "(^|[^a-z -][ -]*|[a-df-z][ -]+)president([^a-z]|$)";
/** A partner in the firm, by what stands before the word: "HR Business Partner" and "Delivery Partner" are jobs. */
const PARTNER = "(^|[,;|/&(] *| - |and |(managing|founding|senior|general|equity|operating|investment|venture|law|tax|audit|owner) )partner([^a-z]|$)";

export const LEVEL_RULES: Record<ManagementLevel, { column: string[]; title: string; notTitle?: string }> = {
  "c-level": {
    column: ["c-level", "c level", "c-suite", "c suite", "c_suite", "cxo"],
    title: `${word("chief|ceo|cfo|cmo|cro|cto|coo|cio|ciso|cpo|cxo")}|${PRESIDENT}`,
    notTitle: word(WORKS_FOR),
  },
  vp: { column: ["vp", "vice president", "head"], title: word("vp|svp|evp|avp|vice[ -]+president|head of"), notTitle: word(WORKS_FOR) },
  director: { column: ["director"], title: word("directors?"), notTitle: word(WORKS_FOR) },
  manager: { column: ["manager"], title: word("managers?") },
  senior: { column: ["senior"], title: word("senior|sr|lead") },
  entry: { column: ["entry", "junior", "intern"], title: word("junior|jr|intern|trainee|entry[ -]+level"), notTitle: word("directors?|chief|c[a-z]o|president|head of|owner|founder") },
  // A Product Owner runs a backlog, and a Partner Manager manages partners.
  // A "Jr" beside "Director" or "CFO" is a name or a company.
  owner: { column: ["owner", "founder"], title: word("owner|founder|co-?founder"), notTitle: word("(product|process|program|portfolio|project|platform|service|system|data) owner|founder[ -]+led") },
  partner: { column: ["partner"], title: PARTNER, notTitle: word("partner (manager|marketing|success|sales|development|relations|relationships?|enablement|growth|program|programs|operations|ecosystems?|engagement|organization|alliances|account|channel|solutions|acceleration)") },
};

/** The rule for a level as typed or picked; null for a word that isn't one. */
export function levelRule(level: string): (typeof LEVEL_RULES)[ManagementLevel] | null {
  return LEVEL_RULES[level.trim().toLowerCase() as ManagementLevel] ?? null;
}

/** The same reading in JavaScript: is this person at that level? */
export function isAtLevel(level: ManagementLevel, person: { seniority?: string | null; title?: string | null }): boolean {
  const rule = LEVEL_RULES[level];
  const s = (person.seniority ?? "").trim().toLowerCase();
  if (s) return rule.column.some((c) => s.includes(c));
  const t = (person.title ?? "").toLowerCase();
  return new RegExp(rule.title).test(t) && !(rule.notTitle && new RegExp(rule.notTitle).test(t));
}
