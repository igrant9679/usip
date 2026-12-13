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

export const LEVEL_RULES: Record<ManagementLevel, { column: string[]; title: string; notTitle?: string }> = {
  "c-level": {
    column: ["c-level", "c level", "c-suite", "c suite", "c_suite", "cxo"],
    title: word("chief|ceo|cfo|cmo|cro|cto|coo|cio|ciso|cpo|cxo|president"),
    notTitle: word("vice[ -]+president"),
  },
  vp: { column: ["vp", "vice president", "head"], title: word("vp|svp|evp|avp|vice[ -]+president|head of") },
  director: { column: ["director"], title: word("directors?") },
  manager: { column: ["manager"], title: word("managers?") },
  senior: { column: ["senior"], title: word("senior|sr|lead") },
  entry: { column: ["entry", "junior", "intern"], title: word("junior|jr|intern|trainee|entry[ -]+level") },
  // A Product Owner runs a backlog, and a Partner Manager manages partners.
  owner: { column: ["owner", "founder"], title: word("owner|founder|co-?founder"), notTitle: word("product owner") },
  partner: { column: ["partner"], title: word("partner"), notTitle: word("partner (manager|marketing|success|sales|development|relations|enablement)") },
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
