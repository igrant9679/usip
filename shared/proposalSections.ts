/**
 * A proposal's sections and what each one is for (proposals step 1, owner
 * 2026-12-08: "use/model the Proposal generation capabilities found in the
 * MissionForge app").
 *
 * Each section carries the instruction the drafter follows and a target
 * length, the way MissionForge's templates do. The eight keys are the ones
 * every proposal already has, so nothing stored changes.
 */
import { escapeHtml } from "./escapeHtml";
export type ProposalSectionDef = {
  key: string;
  label: string;
  /** What the section must do: the drafter's brief for it. */
  instruction: string;
  /** About how long it should be, in words. */
  targetWords: number;
  /** What else the drafter reads for this section: library entries, the milestones, the pricing. */
  uses?: SectionUse[];
};

export const SECTION_USES = ["case_studies", "services", "team", "milestones", "pricing"] as const;
export type SectionUse = (typeof SECTION_USES)[number];
export const SECTION_USE_LABELS: Record<SectionUse, string> = {
  case_studies: "Case studies",
  services: "Services",
  team: "Team",
  milestones: "Milestones",
  pricing: "Pricing",
};

/** What a library entry can be. The standing instructions are a row of their own, not an entry. */
export const PROPOSAL_LIBRARY_KINDS = ["case_study", "service", "team", "winning_example"] as const;
export type ProposalLibraryKind = (typeof PROPOSAL_LIBRARY_KINDS)[number];
export const PROPOSAL_LIBRARY_LABELS: Record<ProposalLibraryKind, string> = {
  case_study: "Case studies",
  service: "Services",
  team: "Team",
  // A section of a won proposal (MissionForge review P6): the drafter reads
  // it as an example when it writes the same section. Its tags hold the key.
  winning_example: "Winning examples",
};

export const DEFAULT_PROPOSAL_SECTIONS: readonly ProposalSectionDef[] = [
  {
    key: "executive_summary",
    label: "Executive Summary",
    instruction:
      "Open with the client's goal or problem in their own terms, then what we will do about it and the outcome they can expect. Name the two or three reasons we are the right choice (the win themes). End with the next step. Write it for a busy decision-maker who reads nothing else.",
    targetWords: 250,
    uses: ["case_studies", "milestones", "pricing"],
  },
  {
    key: "firm_overview",
    label: "Firm Overview",
    instruction:
      "Who we are, what we do and for whom, in the terms that matter to this client. Lead with the services and experience relevant to this project, not a company history.",
    targetWords: 200,
    uses: ["services", "team"],
  },
  {
    key: "our_approach",
    label: "Our Approach",
    instruction:
      "How we will do the work: the phases or workstreams, what happens in each, what the client gets from each and what we need from them. Tie each part to a stated requirement or goal. Use headings or a short list per phase.",
    targetWords: 450,
    uses: ["services", "milestones"],
  },
  {
    key: "timeline_narrative",
    label: "Timeline Narrative",
    instruction:
      "Walk through the schedule in order: start, the main milestones and the finish, and what each milestone delivers. Use the milestones and dates given; never invent dates.",
    targetWords: 200,
    uses: ["milestones"],
  },
  {
    key: "pricing",
    label: "Pricing",
    instruction:
      "Explain what the price covers and how it is structured, and the assumptions it rests on. Use only the budget and pricing given; never invent a figure. If no pricing is given, describe the structure and leave a [CONFIRM: price] placeholder.",
    targetWords: 180,
    uses: ["pricing"],
  },
  {
    key: "case_studies",
    label: "Case Studies",
    instruction:
      "Present the most relevant case studies from the library: for each, the client, the challenge, what we did and the measurable result. Choose the ones closest to this client's situation. Never invent a client, a result or a number.",
    targetWords: 400,
    uses: ["case_studies"],
  },
  {
    key: "references",
    label: "References",
    instruction:
      "List the references the client can contact, from the case studies and facts given: organisation, contact role and what we did for them. If none are given, leave [CONFIRM: reference] placeholders rather than inventing any.",
    targetWords: 120,
    uses: ["case_studies"],
  },
  {
    key: "terms",
    label: "Terms & Conditions",
    instruction:
      "The commercial terms in plain language: validity of the offer, payment terms, what is in and out of scope, change requests and acceptance. Use the terms given; leave [CONFIRM: ...] for any term not stated.",
    targetWords: 220,
    uses: ["pricing"],
  },
];

export function proposalSectionDef(key: string, plan?: readonly ProposalSectionDef[]): ProposalSectionDef | undefined {
  return (plan ?? DEFAULT_PROPOSAL_SECTIONS).find((s) => s.key === key);
}

/** The label for a stored section key, falling back to the key itself. */
export function proposalSectionLabel(key: string, plan?: readonly ProposalSectionDef[]): string {
  return proposalSectionDef(key, plan)?.label ?? DEFAULT_PROPOSAL_SECTIONS.find((s) => s.key === key)?.label ?? key;
}

/* ── Section plans and templates (proposals step 1, PR B) ──────────────────
   A template is a named list of sections. A proposal copies its template's
   list into its own section plan when it is created, and can change it
   after; NULL means the default eight, which is every proposal made before
   templates. Section content stays keyed by section key, so a key never
   changes once text is stored under it. */

export const MAX_PLAN_SECTIONS = 40;
export const SECTION_KEY_RE = /^[a-z0-9_]{1,64}$/;

/** A section key from a label: lower case, underscores, unique in `taken`. */
export function sectionKeyFor(label: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const base = (label.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 48)) || "section";
  let key = base;
  for (let n = 2; used.has(key); n++) key = `${base}_${n}`;
  return key;
}

/**
 * A stored or submitted section list, made safe: known fields only, labels
 * and instructions trimmed and capped, keys valid and unique (a missing or
 * bad key is made from the label), lengths 50-3000, at most 40 sections.
 * Returns null for anything that is not a non-empty list.
 */
export function normalizeSectionPlan(input: unknown): ProposalSectionDef[] | null {
  if (!Array.isArray(input)) return null;
  const out: ProposalSectionDef[] = [];
  const keys = new Set<string>();
  for (const raw of input.slice(0, MAX_PLAN_SECTIONS)) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const label = String(r.label ?? "").trim().slice(0, 120);
    if (!label) continue;
    const given = typeof r.key === "string" && SECTION_KEY_RE.test(r.key) && !keys.has(r.key) ? r.key : null;
    const key = given ?? sectionKeyFor(label, keys);
    keys.add(key);
    const words = Math.round(Number(r.targetWords));
    const uses = Array.isArray(r.uses) ? (r.uses.filter((u) => (SECTION_USES as readonly unknown[]).includes(u)) as SectionUse[]) : [];
    out.push({
      key,
      label,
      instruction: String(r.instruction ?? "").trim().slice(0, 2000),
      targetWords: Number.isFinite(words) ? Math.min(3000, Math.max(50, words)) : 250,
      ...(uses.length ? { uses: [...new Set(uses)] } : {}),
    });
  }
  return out.length ? out : null;
}

/** A proposal's sections: its own plan, else the default eight. */
export function sectionPlanOf(stored: unknown): ProposalSectionDef[] {
  return normalizeSectionPlan(stored) ?? DEFAULT_PROPOSAL_SECTIONS.map((s) => ({ ...s, uses: s.uses ? [...s.uses] : undefined }));
}

/**
 * Section HTML (what the editor stores) as plain lines for the Word and
 * print exports, which read "•" bullets and blank-line paragraphs. Plain
 * text passes through.
 */
export function htmlToExportText(content: string | null | undefined): string {
  const s = String(content ?? "");
  if (!/<[a-z][^>]*>/i.test(s)) return s;
  return s
    .replace(/<li[^>]*>/gi, "\n• ")
    .replace(/<\/(p|h[1-6]|div|blockquote|tr)>/gi, "\n\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(ul|ol)>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Suggestions for a proposal's project type; any text is allowed. */
export const PROJECT_TYPE_SUGGESTIONS = [
  "Consulting", "Implementation", "Managed service", "Software subscription", "Training", "Strategy",
  "Website", "Marketing campaign", "Integration", "Support and maintenance", "Audit", "Pilot",
] as const;

/**
 * The [CONFIRM: ...] placeholders a draft left for a person to fill in, in
 * order and without repeats. The drafter writes one wherever a fact it needs
 * was not given, instead of inventing it.
 */
export function confirmPlaceholders(text: string | null | undefined): string[] {
  if (!text) return [];
  const out: string[] = [];
  for (const m of text.matchAll(/\[CONFIRM:\s*([^\]]{1,200})\]/gi)) {
    const what = m[1].trim();
    if (what && !out.includes(what)) out.push(what);
  }
  return out;
}

/** A finished draft without code fences or a wrapping document, as the editor wants it. */
export function cleanDraftHtml(text: string): string {
  return String(text ?? "")
    .replace(/^\s*```(?:html)?\s*/i, "")
    .replace(/\s*```\s*$/i, "")
    .replace(/<\/?(html|body|head)[^>]*>/gi, "")
    .trim();
}

/** Every [CONFIRM: what] (any case, any spacing) in the section, replaced by the answer, HTML-escaped. */
export function replaceConfirm(html: string, what: string, answer: string): string {
  const safe = escapeHtml(answer);
  const esc = what.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return html.replace(new RegExp(`\\[CONFIRM:\\s*${esc}\\s*\\]`, "gi"), safe);
}
