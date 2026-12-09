/**
 * A proposal's sections and what each one is for (proposals step 1, owner
 * 2026-12-08: "use/model the Proposal generation capabilities found in the
 * MissionForge app").
 *
 * Each section carries the instruction the drafter follows and a target
 * length, the way MissionForge's templates do. The eight keys are the ones
 * every proposal already has, so nothing stored changes.
 */
export type ProposalSectionDef = {
  key: string;
  label: string;
  /** What the section must do: the drafter's brief for it. */
  instruction: string;
  /** About how long it should be, in words. */
  targetWords: number;
  /** Which library entries this section leans on. */
  uses?: Array<"case_studies" | "services" | "team">;
};

/** What a library entry can be. The standing instructions are a row of their own, not an entry. */
export const PROPOSAL_LIBRARY_KINDS = ["case_study", "service", "team"] as const;
export type ProposalLibraryKind = (typeof PROPOSAL_LIBRARY_KINDS)[number];
export const PROPOSAL_LIBRARY_LABELS: Record<ProposalLibraryKind, string> = {
  case_study: "Case studies",
  service: "Services",
  team: "Team",
};

export const DEFAULT_PROPOSAL_SECTIONS: readonly ProposalSectionDef[] = [
  {
    key: "executive_summary",
    label: "Executive Summary",
    instruction:
      "Open with the client's goal or problem in their own terms, then what we will do about it and the outcome they can expect. Name the two or three reasons we are the right choice (the win themes). End with the next step. Write it for a busy decision-maker who reads nothing else.",
    targetWords: 250,
    uses: ["case_studies"],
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
    uses: ["services"],
  },
  {
    key: "timeline_narrative",
    label: "Timeline Narrative",
    instruction:
      "Walk through the schedule in order: start, the main milestones and the finish, and what each milestone delivers. Use the milestones and dates given; never invent dates.",
    targetWords: 200,
  },
  {
    key: "pricing",
    label: "Pricing",
    instruction:
      "Explain what the price covers and how it is structured, and the assumptions it rests on. Use only the budget and pricing given; never invent a figure. If no pricing is given, describe the structure and leave a [CONFIRM: price] placeholder.",
    targetWords: 180,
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
  },
];

export function proposalSectionDef(key: string): ProposalSectionDef | undefined {
  return DEFAULT_PROPOSAL_SECTIONS.find((s) => s.key === key);
}

/** The label for a stored section key, falling back to the key itself. */
export function proposalSectionLabel(key: string): string {
  return proposalSectionDef(key)?.label ?? key;
}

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
