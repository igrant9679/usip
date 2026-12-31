/**
 * Fit rules, as a person reads and writes them (2026-12-31).
 *
 * The rules behind the Fit score lived in three tables that no page showed:
 * a workspace got the starter set, written for selling IT services, and nobody
 * could see it, let alone change it. This is the shape the Fit rules page
 * edits: sections of rules, each "Job title mentions superintendent,
 * principal: very important". The tables keep their own shape
 * (server/services/scoring/fitRules.ts turns one into the other).
 *
 * Pure, so the page and the server judge a set of rules the same way.
 */

export type FitObject = "person" | "company";
/** What a match does: adds its points, takes points off, or rules the record out. */
export type FitKind = "adds" | "against" | "never";
export interface FitRule { field: string; op: string; value: unknown; points: number; kind: FitKind; note: string | null }
/** `best`: of the rules that match in this section, only the best one counts. */
export interface FitSection { name: string; best: boolean; rules: FitRule[] }
export interface FitRules { sections: FitSection[]; excellent: number; good: number; fair: number }

export type FitFieldType = "words" | "number" | "yesno" | "fit";
export interface FitField { id: string; label: string; type: FitFieldType; example?: string }

export const FIT_FIELDS: Record<FitObject, FitField[]> = {
  person: [
    { id: "title", label: "Job title", type: "words", example: "superintendent, principal, technology director" },
    { id: "industry", label: "Industry", type: "words", example: "education, health care, banking" },
    { id: "company", label: "Company name", type: "words", example: "school district, county, foundation" },
    { id: "functional_area", label: "Department", type: "words", example: "operations, communications" },
    { id: "seniority", label: "Seniority", type: "words", example: "director, vp, c_suite" },
    { id: "city", label: "City", type: "words", example: "Austin, Tampa" },
    { id: "state", label: "State", type: "words", example: "Virginia, Maryland, VA, MD" },
    { id: "country", label: "Country", type: "words", example: "United States, Canada" },
    { id: "company_fit_rating", label: "Their company's fit", type: "fit" },
    { id: "has_verified_email", label: "Has a checked email address", type: "yesno" },
    { id: "has_phone", label: "Has a phone number", type: "yesno" },
    { id: "has_linkedin", label: "Has a LinkedIn profile", type: "yesno" },
    { id: "has_current_title", label: "Has a job title", type: "yesno" },
    { id: "has_company_domain", label: "Has a company website", type: "yesno" },
    { id: "is_hard_bounced", label: "Email bounced", type: "yesno" },
    { id: "is_suppressed", label: "On the do-not-contact list", type: "yesno" },
  ],
  company: [
    { id: "industry", label: "Industry", type: "words", example: "education, nonprofit, government" },
    { id: "sub_industry", label: "Sub-industry", type: "words", example: "K-12, higher education" },
    { id: "name", label: "Company name", type: "words", example: "school district, county, foundation" },
    { id: "employee_count", label: "Employees", type: "number", example: "50" },
    { id: "employee_band", label: "Size band", type: "words", example: "51-200, 201-500" },
    { id: "revenue_band", label: "Revenue band", type: "words", example: "$10M-$50M" },
    { id: "hq_city", label: "City", type: "words", example: "Austin, Tampa" },
    { id: "hq_state", label: "State", type: "words", example: "Virginia, Maryland, VA, MD" },
    { id: "hq_country", label: "Country", type: "words", example: "United States, Canada" },
    { id: "region", label: "Region", type: "words", example: "United States" },
    { id: "technologies", label: "Technology", type: "words", example: "WordPress, Salesforce" },
    { id: "has_website", label: "Has a website", type: "yesno" },
  ],
};
export const fitField = (object: FitObject, id: string): FitField | undefined => FIT_FIELDS[object].find((f) => f.id === id);

export const FIT_OPS: Record<FitFieldType, Array<{ id: string; label: string }>> = {
  words: [
    { id: "mentions", label: "mentions" },
    { id: "contains", label: "has this text in it" },
    { id: "in", label: "is one of" },
  ],
  number: [
    { id: "greater_than_or_equal", label: "at least" },
    { id: "less_than_or_equal", label: "at most" },
  ],
  yesno: [{ id: "equals", label: "is" }],
  fit: [{ id: "in", label: "is" }],
};
export const FIT_RATINGS = [
  { id: "excellent", label: "Excellent" }, { id: "good", label: "Good" }, { id: "fair", label: "Fair" }, { id: "not_a_fit", label: "Not a fit" },
] as const;

/** How People can be filtered by fit: the ratings, and whoever has no score. */
export const FIT_FILTERS = [...FIT_RATINGS, { id: "none", label: "Not scored yet" }] as const;
export type FitFilter = (typeof FIT_FILTERS)[number]["id"];
export const FIT_FILTER_IDS = FIT_FILTERS.map((f) => f.id) as [FitFilter, ...FitFilter[]];
/** Only what is a fit filter, once each: an address or a saved view can hold anything. */
export const fitFilters = (v: Iterable<unknown>): FitFilter[] => {
  const asked = new Set(v);
  return FIT_FILTER_IDS.filter((id) => asked.has(id));
};

/** What a rule can be worth, in words. Any other number a set already holds is kept and shown as it is. */
export const FIT_WORTH: Array<{ id: string; label: string; kind: FitKind; points: number }> = [
  { id: "adds:20", label: "Very important (+20)", kind: "adds", points: 20 },
  { id: "adds:15", label: "Important (+15)", kind: "adds", points: 15 },
  { id: "adds:10", label: "Helps (+10)", kind: "adds", points: 10 },
  { id: "adds:5", label: "Helps a little (+5)", kind: "adds", points: 5 },
  { id: "against:-10", label: "Counts against (−10)", kind: "against", points: -10 },
  { id: "against:-20", label: "Counts strongly against (−20)", kind: "against", points: -20 },
  { id: "never:0", label: "Rules them out", kind: "never", points: 0 },
];
export const worthId = (r: Pick<FitRule, "kind" | "points">) => (r.kind === "never" ? "never:0" : `${r.kind}:${r.points}`);
export function worthOptions(r: Pick<FitRule, "kind" | "points">) {
  const id = worthId(r);
  if (FIT_WORTH.some((w) => w.id === id)) return FIT_WORTH;
  return [{ id, label: r.points < 0 ? `Counts against (−${-r.points})` : `Worth +${r.points}`, kind: r.kind, points: r.points }, ...FIT_WORTH];
}

export const FIT_LIMITS = { sections: 12, rules: 60, words: 100, wordLength: 80, name: 80 } as const;

/* ── words ── */

/** Lower case, letters and digits only, single spaces: "Vice-President, IT" → " vice president it ". */
const spaced = (v: unknown) => ` ${(Array.isArray(v) ? v.join(" ") : v == null ? "" : String(v)).toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;

/** Which of these words or phrases the text has, whole words only. A word ending in * also finds what it begins: school* finds schools. */
export function wordsFound(text: unknown, words: unknown): string[] {
  const hay = spaced(text);
  return (Array.isArray(words) ? words : [words]).map((w) => String(w ?? "").trim()).filter((w) => {
    const needle = spaced(w).trimEnd();
    if (needle.trim() === "") return false;
    return hay.includes(w.endsWith("*") ? needle : `${needle} `);
  });
}

/** "a, b;  c" → ["a", "b", "c"], each once whatever its case. */
export function splitWords(text: string): string[] {
  const seen = new Set<string>();
  return text.split(/[,;\n]/).map((w) => w.replace(/\s+/g, " ").trim()).filter((w) => w !== "" && !seen.has(w.toLowerCase()) && !!seen.add(w.toLowerCase()));
}

/**
 * The words in a pattern like \b(vp|svp|vice\s?president)\b, which is how the
 * starter rules were written; null when it is anything more than a list of
 * whole words. "mentions" finds the same titles with them.
 */
export function wordsInPattern(pattern: unknown): string[] | null {
  const m = typeof pattern === "string" ? /^\\b(?:\(([^()]*)\)|([^()|]*))\\b$/.exec(pattern) : null;
  if (!m) return null;
  const words = (m[1] ?? m[2]).split("|").map((w) => w.replace(/\\s[?+*]?/g, " "));
  return words.every((w) => /^[\p{L}\p{N}][\p{L}\p{N} &'/-]*$/u.test(w)) ? words : null;
}

/** The rule's words as the page's text box shows them. */
export const valueText = (value: unknown): string => (Array.isArray(value) ? value.map(String).join(", ") : value == null ? "" : String(value));

/* ── what a rule says ── */

/** Whether the page has controls for this rule. One it doesn't know is shown in words and kept as it is. */
export function canEdit(object: FitObject, r: FitRule): boolean {
  const f = fitField(object, r.field);
  if (!f || !FIT_OPS[f.type].some((o) => o.id === r.op)) return false;
  if (f.type === "yesno") return typeof r.value === "boolean";
  if (f.type === "fit" || r.op === "in" || r.op === "mentions") return Array.isArray(r.value);
  if (f.type === "number") return typeof r.value === "number" || r.value === "";
  return typeof r.value === "string";
}

/** "Job title mentions superintendent, principal" */
export function ruleWords(object: FitObject, r: FitRule): string {
  const f = fitField(object, r.field);
  const label = f?.label ?? r.field.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
  if (f?.type === "yesno" && typeof r.value === "boolean") return `${label}: ${r.value ? "yes" : "no"}`;
  if (f?.type === "fit" && Array.isArray(r.value)) return `${label} is ${r.value.map((v) => FIT_RATINGS.find((x) => x.id === v)?.label ?? String(v)).join(" or ")}`;
  if (r.op === "exists") return `${label} is filled in`;
  if (r.op === "not_exists") return `${label} is missing`;
  const op = (f ? FIT_OPS[f.type].find((o) => o.id === r.op)?.label : undefined) ?? (r.op === "regex_match" ? "matches the pattern" : r.op.replace(/_/g, " "));
  const value = r.value && typeof r.value === "object" && !Array.isArray(r.value) ? JSON.stringify(r.value) : valueText(r.value);
  return `${label} ${op} ${value}`.trim();
}

/** A rule somebody is still writing: nothing to look for yet. It counts neither for nor against anyone. */
export const isBlank = (r: FitRule) => r.op !== "exists" && r.op !== "not_exists"
  && (Array.isArray(r.value) ? !r.value.some((v) => String(v ?? "").trim()) : r.value == null || r.value === "" || (typeof r.value === "string" && !r.value.trim()));

/**
 * What stays in the form once a save is through: what was typed while it was
 * under way, to be saved next, on top of the version just made. Null when the
 * form still holds what was sent.
 */
export function keptAfterSave<T extends { name: string; rules: unknown; version: string | null }>(draft: T | null, sent: { name: string; rules: unknown }, version: string | null): T | null {
  if (!draft || (draft.name.trim() === sent.name && JSON.stringify(draft.rules) === JSON.stringify(sent.rules))) return null;
  return { ...draft, version };
}

export const emptyRule = (field: FitField): FitRule => ({
  field: field.id, op: FIT_OPS[field.type][0].id, points: 10, kind: "adds", note: null,
  value: field.type === "yesno" ? true : field.type === "number" ? "" : [],
});

/** The first thing that stands in the way of saving, in words, or null. */
export function fitRulesProblem(object: FitObject, r: FitRules): string | null {
  const all = r.sections.flatMap((s) => s.rules);
  if (!all.length) return "Add at least one rule.";
  if (!all.some((x) => x.kind === "adds" && x.points > 0)) return "Add at least one rule that counts in somebody's favor. Without one, everybody scores 0.";
  if (r.sections.length > FIT_LIMITS.sections) return `At most ${FIT_LIMITS.sections} sections.`;
  if (all.length > FIT_LIMITS.rules) return `At most ${FIT_LIMITS.rules} rules.`;
  for (const s of r.sections) {
    if (!s.name.trim()) return "Give every section a name.";
    for (const x of s.rules) {
      const label = fitField(object, x.field)?.label ?? x.field;
      if (!canEdit(object, x)) continue; // kept as it is
      const type = fitField(object, x.field)!.type;
      if (type === "yesno") continue;
      if (type === "number") {
        if (typeof x.value !== "number" || !Number.isFinite(x.value) || x.value < 0) return `“${label}” in “${s.name}” needs a number.`;
        continue;
      }
      const words = (Array.isArray(x.value) ? x.value : [x.value]).map(String);
      if (!words.some((w) => w.trim())) return type === "fit" ? `Choose at least one rating for “${label}” in “${s.name}”.` : `“${label}” in “${s.name}” has no words to look for.`;
      if (words.length > FIT_LIMITS.words) return `“${label}” in “${s.name}” has more than ${FIT_LIMITS.words} words.`;
      const long = words.find((w) => w.length > FIT_LIMITS.wordLength);
      if (long) return `“${long.slice(0, 30)}…” in “${s.name}” is longer than ${FIT_LIMITS.wordLength} characters.`;
    }
  }
  if (!(r.excellent > r.good && r.good > r.fair && r.fair >= 1 && r.excellent <= 100)) return "The three lines have to go down: Excellent above Good, Good above Fair, all between 1 and 100.";
  return null;
}

/**
 * Where a workspace without rules can begin. It names no trade: who is senior,
 * and who can be reached. What they do and where they work is the workspace's
 * own to say, so those two sections wait for its words.
 */
const adds = (field: string, words: string[], points: number, note: string): FitRule => ({ field, op: "mentions", value: words, points, kind: "adds", note });
export const FIT_STARTER: Record<FitObject, FitRules> = {
  person: {
    excellent: 70, good: 50, fair: 30,
    sections: [
      { name: "What they do", best: true, rules: [{ field: "title", op: "mentions", value: [], points: 20, kind: "adds", note: null }] },
      { name: "Where they work", best: true, rules: [{ field: "industry", op: "mentions", value: [], points: 15, kind: "adds", note: null }] },
      { name: "Seniority", best: true, rules: [
        adds("title", ["chief", "president", "owner", "founder", "ceo", "coo", "cfo", "cio", "cto", "executive director"], 20, "Leads the organization"),
        adds("title", ["vice president", "vp", "svp", "evp"], 18, "Vice president"),
        adds("title", ["director", "head"], 15, "Director or head"),
        adds("title", ["manager", "lead", "principal"], 8, "Manager or lead"),
      ] },
      { name: "Can be reached", best: false, rules: [
        { field: "has_verified_email", op: "equals", value: true, points: 10, kind: "adds", note: "Checked email address" },
        { field: "is_hard_bounced", op: "equals", value: true, points: -20, kind: "against", note: "Email bounced" },
        { field: "is_suppressed", op: "equals", value: true, points: 0, kind: "never", note: "On the do-not-contact list" },
      ] },
    ],
  },
  company: {
    excellent: 70, good: 50, fair: 30,
    sections: [
      { name: "What they do", best: true, rules: [{ field: "industry", op: "mentions", value: [], points: 20, kind: "adds", note: null }] },
      { name: "Size", best: true, rules: [{ field: "employee_count", op: "greater_than_or_equal", value: 50, points: 10, kind: "adds", note: null }] },
      { name: "Can be found", best: false, rules: [{ field: "has_website", op: "equals", value: true, points: 5, kind: "adds", note: "Has a website" }] },
    ],
  },
};
