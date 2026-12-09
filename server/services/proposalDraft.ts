/**
 * The proposal section drafter's brief (proposals step 1, owner 2026-12-08:
 * "use/model the Proposal generation capabilities found in the MissionForge
 * app").
 *
 * Modelled on MissionForge's draftSection (server/proposals.js): the model is
 * given everything it may use, in labelled blocks, and told to use nothing
 * else. Where a fact the section needs is missing it writes
 * [CONFIRM: what is needed] for a person to fill in, instead of inventing it.
 * The old prompt said "Do not include placeholder text — write real, polished
 * content", which asked it to make facts up.
 *
 * In the order the model reads them:
 *   1. the owner's instructions (the workspace's, then this proposal's),
 *      marked highest priority
 *   2. the section: its name, its instruction and a target length
 *   3. the proposal: client, project, description, budget, dates, the
 *      client's requirements, and the win themes
 *   4. milestones and the current pricing, for the sections that use them
 *   5. the library entries most relevant to this proposal: case studies,
 *      services and team, ranked by the words they share with the proposal
 *   6. the sections already written, so the draft agrees with them and does
 *      not repeat them
 *   7. the current text of this section, for a refine or a rewrite
 * The workspace's company facts, brand voice and knowledge base are added by
 * the LLM call itself (sendersBrand), and the client's market research by
 * researchUseForProposal.
 */
import { and, asc, eq } from "drizzle-orm";
import { proposalLibrary, proposalMilestones, proposals, proposalSections, workspaces } from "../../drizzle/schema";
import type { getDb } from "../db";
import { currentPricing } from "./quoteFold";
import { proposalSectionDef, proposalSectionLabel, sectionPlanOf } from "@shared/proposalSections";
export { cleanDraftHtml } from "@shared/proposalSections";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

export type DraftMode = "draft" | "refine";

export type LibraryEntry = {
  id: number;
  kind: string;
  title: string;
  subtitle: string | null;
  body: string | null;
  outcome: string | null;
  tags: string | null;
};

const STOP = new Set(
  ("the and for with from that this into our your their they them have has had will would should could about over under " +
    "more most such than then also only very just been being were what when where which while whom whose each other some " +
    "any all can may not but are was its it's per via out off one two new use used using make made work works client clients " +
    "project projects proposal proposals company companies service services team").split(" "),
);

/** The words that say what a text is about: lower-case, 3+ letters, no filler. */
export function topicWords(text: string | null | undefined): Set<string> {
  const out = new Set<string>();
  for (const w of String(text ?? "").toLowerCase().match(/[a-z][a-z0-9+&-]{2,}/g) ?? []) {
    if (!STOP.has(w)) out.add(w);
  }
  return out;
}

/**
 * Library entries ordered by how much they share with the proposal: a word in
 * the entry's tags counts double, one in its title, client or body once. Ties
 * keep the library's own order. Entries that share nothing still follow, so a
 * small library is never left out.
 */
export function rankLibrary<T extends LibraryEntry>(entries: T[], proposalText: string): T[] {
  const want = topicWords(proposalText);
  const score = (e: T) => {
    let s = 0;
    for (const w of topicWords(e.tags)) if (want.has(w)) s += 2;
    for (const w of topicWords([e.title, e.subtitle, e.body, e.outcome].join(" "))) if (want.has(w)) s += 1;
    return s;
  };
  return entries
    .map((e, i) => ({ e, i, s: score(e) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.e);
}

/** Section HTML as plain text, for the "already written" block. */
export function plainText(html: string | null | undefined): string {
  return String(html ?? "")
    .replace(/<\/(p|h[1-6]|li|tr|div)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n).trimEnd()}…` : s);
const block = (tag: string, body: string | null | undefined, attrs = "") =>
  body && body.trim() ? `<${tag}${attrs}>\n${body.trim()}\n</${tag}>` : "";
const fmtDate = (d: Date | string | null | undefined) => {
  if (!d) return null;
  const x = d instanceof Date ? d : new Date(d);
  return Number.isNaN(x.getTime()) ? null : x.toISOString().slice(0, 10);
};

export const DRAFT_SYSTEM_RULES = [
  "Use only the facts given in this request: the brief, the library, our company facts and the sections already written. Where the section needs a fact that is not given (a price, a date, a name, a number, a reference, a result), write a placeholder in the form [CONFIRM: what is needed] instead. Never invent clients, results, figures, dates, names, certifications or quotes.",
  "Write for the client: their goals and requirements first, in their terms, with specific benefits. Plain, confident language; no filler and no superlatives that the facts do not support.",
  "Stay consistent with the sections already written and do not repeat what they say.",
  "Follow the owner's instructions; they come before everything else here.",
  "Output clean HTML only, using <h3>, <h4>, <p>, <ul>, <ol>, <li>, <strong>, <em> and <table>. No markdown, no code fences, no <html> or <body>, and do not start with a heading that repeats the section's name.",
];

export type DraftBrief = {
  system: string;
  user: string;
  /** What went in, for the editor to show beside the draft. */
  used: { caseStudies: string[]; services: number; team: number; winningExamples: number; otherSections: number; instructions: boolean };
};

/**
 * Builds the system and user messages for drafting one section. Throws when
 * the proposal is not in the workspace.
 */
export async function buildSectionDraft(
  db: Db,
  args: { workspaceId: number; proposalId: number; sectionKey: string; mode?: DraftMode; instruction?: string | null; currentDraft?: string | null },
): Promise<DraftBrief> {
  const { workspaceId, proposalId, sectionKey } = args;
  const mode: DraftMode = args.mode === "refine" ? "refine" : "draft";

  const [p] = await db.select().from(proposals)
    .where(and(eq(proposals.id, proposalId), eq(proposals.workspaceId, workspaceId))).limit(1);
  if (!p) throw new Error("Proposal not found");
  const [ws] = await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
  const company = ws?.name ?? "our company";

  const [sections, milestones, library, pricing] = await Promise.all([
    db.select().from(proposalSections).where(eq(proposalSections.proposalId, proposalId)),
    db.select().from(proposalMilestones).where(eq(proposalMilestones.proposalId, proposalId)).orderBy(asc(proposalMilestones.sortOrder)),
    db.select().from(proposalLibrary).where(eq(proposalLibrary.workspaceId, workspaceId)).orderBy(asc(proposalLibrary.sortOrder), asc(proposalLibrary.id)),
    currentPricing(db, workspaceId, proposalId).catch(() => null),
  ]);

  // The proposal's own sections (a template's, or the default eight).
  const plan = sectionPlanOf(p.sectionPlan);
  const def = proposalSectionDef(sectionKey, plan);
  if (!def) throw new Error("Unknown section");
  const label = def.label;
  const uses = new Set(def?.uses ?? []);
  const requirements = Array.isArray(p.requirements) ? (p.requirements as string[]).filter((r) => typeof r === "string" && r.trim()) : [];

  // ── 1. The owner's instructions ─────────────────────────────────────────
  const wsInstructions = library.find((e) => e.kind === "instructions")?.body?.trim() ?? "";
  const ownInstructions = (p.aiInstructions ?? "").trim();
  const instructions = [wsInstructions && `For every proposal: ${wsInstructions}`, ownInstructions && `For this proposal: ${ownInstructions}`]
    .filter(Boolean).join("\n");

  // ── 3. The proposal ─────────────────────────────────────────────────────
  const facts = [
    `Title: ${p.title}`,
    `Client: ${p.clientName}${p.orgAbbr ? ` (${p.orgAbbr})` : ""}`,
    p.clientWebsite && `Client website: ${p.clientWebsite}`,
    p.projectType && `Project type: ${p.projectType}`,
    p.budget != null && Number(p.budget) > 0 && `Budget: ${Number(p.budget).toLocaleString("en-US", { maximumFractionDigits: 2 })}`,
    fmtDate(p.rfpDeadline) && `Response due: ${fmtDate(p.rfpDeadline)}`,
    fmtDate(p.completionDate) && `Target completion: ${fmtDate(p.completionDate)}`,
    p.description && `What the client needs:\n${clip(p.description, 4000)}`,
    requirements.length > 0 && `The client's requirements:\n${requirements.slice(0, 40).map((r, i) => `${i + 1}. ${clip(r, 400)}`).join("\n")}`,
  ].filter(Boolean).join("\n");
  const winThemes = (p.winThemes ?? "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);

  // ── 4. Milestones and pricing, where the section is about them ─────────
  const wantsSchedule = uses.has("milestones");
  const milestoneText = wantsSchedule && milestones.length > 0
    ? milestones.map((m) => `- ${fmtDate(m.milestoneDate) ?? "date not set"}: ${m.name}${m.description ? ` — ${clip(m.description, 300)}` : ""}`).join("\n")
    : "";
  const wantsPrice = uses.has("pricing");
  const pricingText = wantsPrice && pricing
    ? [
        `Total: ${pricing.total}${pricing.version ? ` (version ${pricing.version})` : ""}`,
        ...(pricing.lineItems ?? []).slice(0, 30).map((l) => `- ${l.name}: ${l.quantity} × ${l.unitPrice} = ${l.lineTotal}${l.description ? ` (${clip(l.description, 160)})` : ""}`),
        pricing.terms ? `Terms: ${clip(pricing.terms, 800)}` : "",
      ].filter(Boolean).join("\n")
    : "";

  // ── 5. The library, most relevant first ────────────────────────────────
  const proposalText = [p.title, p.clientName, p.projectType, p.description, requirements.join(" "), winThemes.join(" ")].join(" ");
  const caseStudies = rankLibrary(library.filter((e) => e.kind === "case_study"), proposalText);
  const csCount = sectionKey === "case_studies" ? 5 : sectionKey === "references" ? 6 : uses.has("case_studies") ? 2 : 1;
  const pickedCs = caseStudies.slice(0, csCount);
  const csText = pickedCs.map((e) => [
    `Case study: ${e.title}`,
    e.subtitle && `Client: ${e.subtitle}`,
    e.body && clip(e.body, sectionKey === "case_studies" ? 1500 : 600),
    e.outcome && `Result: ${e.outcome}`,
  ].filter(Boolean).join("\n")).join("\n\n");
  const services = rankLibrary(library.filter((e) => e.kind === "service"), proposalText).slice(0, uses.has("services") ? 8 : 3);
  const servicesText = services.map((e) => `- ${e.title}${e.body ? `: ${clip(e.body, uses.has("services") ? 500 : 200)}` : ""}`).join("\n");
  const team = uses.has("team") ? library.filter((e) => e.kind === "team").slice(0, 8) : [];
  const teamText = team.map((e) => `- ${e.title}${e.subtitle ? `, ${e.subtitle}` : ""}${e.body ? `: ${clip(e.body, 400)}` : ""}`).join("\n");
  // Sections of won proposals saved as winning examples (MissionForge review
  // P6): the same section only, most relevant first, for tone and structure.
  const winners = rankLibrary(
    library.filter((e) => e.kind === "winning_example" && (e.tags ?? "").split(/[\s,]+/).includes(sectionKey)),
    proposalText,
  ).slice(0, 2);
  const winnersText = winners.map((e) => `Won with ${e.subtitle || "a client"}:\n${clip(e.body ?? "", 1800)}`).join("\n\n");

  // ── 6. What is already written ─────────────────────────────────────────
  const others = sections
    .filter((s) => s.sectionKey !== sectionKey && plainText(s.content).length > 0)
    .map((s) => `## ${proposalSectionLabel(s.sectionKey, plan)}\n${clip(plainText(s.content), 900)}`);

  // ── 7. This section's current text ─────────────────────────────────────
  const current = plainText(args.currentDraft ?? sections.find((s) => s.sectionKey === sectionKey)?.content ?? "");

  const task = mode === "refine"
    ? `Revise the ${label} section in <current_draft> following this instruction: ${String(args.instruction ?? "").trim() || "make it clearer and more specific"}. Keep every fact the instruction does not change, and return the whole revised section.`
    : current
      ? `Write the ${label} section. It already has text (in <current_draft>): write a better version that keeps its facts.`
      : `Write the ${label} section.`;

  const user = [
    block("owner_instructions", instructions, ' priority="highest"'),
    block("section", `${label}\n${def.instruction || "Write this section of the proposal."}`, ` target_words="${def.targetWords}"`),
    block("proposal", facts),
    block("win_themes", winThemes.map((t) => `- ${t}`).join("\n")),
    // The client's own brief, when the proposal was started from one (step 2).
    block("client_brief", p.briefText ? clip(p.briefText, 6000) : ""),
    block("milestones", milestoneText),
    block("pricing", pricingText),
    block("case_studies", csText),
    block("services", servicesText),
    block("team", teamText),
    block("winning_examples", winnersText ? `${winnersText}\n(Examples of this section from proposals we won: follow their structure and tone, never their facts, names or figures.)` : ""),
    block("already_written", others.join("\n\n")),
    block("current_draft", current ? clip(current, 8000) : ""),
    task,
  ].filter(Boolean).join("\n\n");

  const system = [
    `You write sections of business proposals for ${company}, proposing work to a client.`,
    ...DRAFT_SYSTEM_RULES.map((r) => `- ${r}`),
  ].join("\n");

  return {
    system,
    user,
    used: {
      caseStudies: pickedCs.map((e) => e.title),
      services: services.length,
      team: team.length,
      winningExamples: winners.length,
      otherSections: others.length,
      instructions: !!instructions,
    },
  };
}
