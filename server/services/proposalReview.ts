/**
 * The proposal reviewer and the readiness check (MissionForge review P5), and
 * win/loss feedback (P6), step 6.
 *
 * Review: the AI reads the draft as one of the client's buyers (the economic
 * buyer, the technical evaluator, procurement) and lists strengths,
 * weaknesses and fixes, each tied to a section. It changes nothing.
 *
 * Readiness: what must be true before the proposal goes to the client. An
 * unanswered [CONFIRM: ...] blocks the send (it would reach the client as
 * written); the rest are warnings the sender can see and act on.
 */
import { and, eq, gte, inArray } from "drizzle-orm";
import { proposalLibrary, proposalSections, proposals } from "../../drizzle/schema";
import type { getDb } from "../db";
import { contentText, invokeLLM } from "../_core/llm";
import { insertIdOf } from "../_core/insertId";
import { confirmPlaceholders, sectionPlanOf } from "@shared/proposalSections";
import { LOSS_REASONS, outcomeReasonsFor, WIN_REASONS } from "@shared/proposalOutcome";
import { plainText } from "./proposalDraft";
import { currentPricing } from "./quoteFold";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

export const REVIEW_LENSES = ["economic", "technical", "procurement"] as const;
export type ReviewLens = (typeof REVIEW_LENSES)[number];
export const LENS_BRIEF: Record<ReviewLens, { label: string; brief: string }> = {
  economic: { label: "Economic buyer", brief: "the executive who signs: is the value clear, is the outcome worth the price, is the risk acceptable, why this supplier" },
  technical: { label: "Technical evaluator", brief: "the specialist who checks the approach: is it sound and specific, does it meet every requirement, are the team and the plan credible" },
  procurement: { label: "Procurement", brief: "the buyer who checks terms: is the price clear and complete, are scope, assumptions, payment and acceptance terms stated, is anything missing or vague" },
};

export type ReviewFinding = { sectionKey: string | null; kind: "strength" | "weakness" | "fix"; text: string };
export type ProposalReview = { lens: ReviewLens; reviewedAt: string; verdict: string; findings: ReviewFinding[] };

async function proposalOrThrow(db: Db, workspaceId: number, proposalId: number) {
  const [p] = await db.select().from(proposals).where(and(eq(proposals.id, proposalId), eq(proposals.workspaceId, workspaceId))).limit(1);
  if (!p) throw new Error("Proposal not found");
  return p;
}

async function writtenSections(db: Db, p: typeof proposals.$inferSelect) {
  const plan = sectionPlanOf(p.sectionPlan);
  const rows = await db.select().from(proposalSections).where(eq(proposalSections.proposalId, p.id));
  return plan.map((s) => ({ key: s.key, label: s.label, html: rows.find((r) => r.sectionKey === s.key)?.content ?? "", text: plainText(rows.find((r) => r.sectionKey === s.key)?.content) }));
}

/** Review the draft as one buyer. Stores the result on the proposal; changes no section. */
export async function reviewProposal(db: Db, workspaceId: number, proposalId: number, lens: ReviewLens): Promise<ProposalReview> {
  const p = await proposalOrThrow(db, workspaceId, proposalId);
  const sections = (await writtenSections(db, p)).filter((s) => s.text);
  if (!sections.length) throw new Error("Write some of the proposal first: there's nothing to review yet.");
  const reqs = (Array.isArray(p.requirements) ? (p.requirements as unknown[]) : []).filter((r): r is string => typeof r === "string").slice(0, 60);
  const res = await invokeLLM({
    task: "documents",
    workspaceId,
    max_tokens: 3000,
    outputSchema: {
      name: "proposal_review",
      schema: {
        type: "object", additionalProperties: false, required: ["verdict", "findings"],
        properties: {
          verdict: { type: "string" },
          findings: { type: "array", items: { type: "object", additionalProperties: false, required: ["section", "kind", "text"], properties: {
            section: { type: ["string", "null"] }, kind: { type: "string", enum: ["strength", "weakness", "fix"] }, text: { type: "string" },
          } } },
        },
      },
    },
    messages: [
      { role: "system", content: `You review a draft business proposal as ${LENS_BRIEF[lens].brief}. Be specific and fair. verdict: two sentences on whether you would move forward and why. findings: up to 12, each tied to the section it is about (its key, or null for the whole proposal): strengths worth keeping, weaknesses, and fixes (a concrete change to make). Judge only the text given; don't invent facts about the supplier.` },
      { role: "user", content: [
        `<proposal title="${String(p.title).replace(/"/g, "'")}" client="${String(p.clientName ?? "").replace(/"/g, "'")}" />`,
        reqs.length ? `<requirements>\n${reqs.map((r, i) => `${i + 1}. ${r}`).join("\n")}\n</requirements>` : "",
        ...sections.map((s) => `<section key="${s.key}" name="${s.label.replace(/"/g, "'")}">\n${s.text.slice(0, 6000)}\n</section>`),
      ].filter(Boolean).join("\n") },
    ],
  });
  let out: any = {};
  try { out = JSON.parse(contentText((res as { choices?: Array<{ message?: { content?: unknown } }> })?.choices?.[0]?.message?.content as never)); } catch { throw new Error("The review couldn't be read. Try again."); }
  const keys = new Set(sections.map((s) => s.key));
  const findings: ReviewFinding[] = (Array.isArray(out.findings) ? out.findings : [])
    .map((f: any) => ({
      sectionKey: typeof f?.section === "string" && keys.has(f.section) ? f.section : null,
      kind: f?.kind === "strength" || f?.kind === "weakness" ? f.kind : "fix",
      text: String(f?.text ?? "").trim().slice(0, 600),
    }))
    .filter((f: ReviewFinding) => f.text)
    .slice(0, 12);
  const review: ProposalReview = { lens, reviewedAt: new Date().toISOString(), verdict: String(out.verdict ?? "").trim().slice(0, 800), findings };
  const reviews = { ...((p as any).reviews ?? {}), [lens]: review };
  await db.update(proposals).set({ reviews } as never).where(and(eq(proposals.id, proposalId), eq(proposals.workspaceId, workspaceId)));
  return review;
}

/**
 * Every [CONFIRM: ...] still in the proposal's sections, as "Section: what".
 * The send refuses while any is left: it would reach the client as written.
 */
export async function unansweredConfirms(db: Db, p: typeof proposals.$inferSelect): Promise<string[]> {
  return (await writtenSections(db, p)).flatMap((s) => confirmPlaceholders(s.html).map((what) => `${s.label}: ${what}`));
}

export type ReadinessCheck = { key: string; label: string; ok: boolean; detail: string; blocks: boolean };

/** What must be true before the proposal goes to the client. */
export async function proposalReadiness(db: Db, workspaceId: number, proposalId: number): Promise<{ ready: boolean; blocked: boolean; checks: ReadinessCheck[] }> {
  const p = await proposalOrThrow(db, workspaceId, proposalId);
  const sections = await writtenSections(db, p);
  const empty = sections.filter((s) => !s.text);
  const confirms = sections.flatMap((s) => confirmPlaceholders(s.html).map((what) => `${s.label}: ${what}`));
  // Only an unanswered [CONFIRM] blocks; the rest are for the sender to weigh.
  const reqs = (Array.isArray(p.requirements) ? (p.requirements as unknown[]) : []).filter((r) => typeof r === "string" && String(r).trim());
  const check = (p as any).requirementCheck as { items?: Array<{ status: string }> } | null;
  const missing = (check?.items ?? []).filter((i) => i.status === "missing").length;
  const pricing = await currentPricing(db, workspaceId, proposalId).catch(() => null);
  const priced = !!pricing || (p.budget != null && Number(p.budget) > 0);
  // The label names the matter and the detail says how it stands: as sentences
  // they read "Every section is written · Empty: Pricing" (2027-01-01).
  const checks: ReadinessCheck[] = [
    { key: "drafted", label: "Sections", ok: empty.length === 0, blocks: false,
      detail: empty.length ? `Empty: ${empty.map((s) => s.label).join(", ")}` : `All ${sections.length} are written` },
    { key: "confirms", label: "[CONFIRM] questions", ok: confirms.length === 0, blocks: true,
      detail: confirms.length ? `${confirms.length} to answer: ${confirms.slice(0, 3).join("; ")}${confirms.length > 3 ? "…" : ""}` : "None left" },
    { key: "requirements", label: "The client's requirements", ok: !reqs.length || (!!check?.items && missing === 0), blocks: false,
      detail: !reqs.length ? "No requirements recorded" : !check?.items ? "Not checked yet: run Check the draft" : missing ? `${missing} missing` : "All addressed or partly" },
    { key: "pricing", label: "Pricing", ok: priced, blocks: false, detail: priced ? "Set" : "No pricing or budget yet" },
    { key: "recipient", label: "The client's email address", ok: !!p.clientEmail, blocks: false, detail: p.clientEmail ? String(p.clientEmail) : "Missing: add it on the Overview tab" },
  ];
  return { ready: checks.every((c) => c.ok), blocked: checks.some((c) => c.blocks && !c.ok), checks };
}

/** A won proposal's sections, kept as winning examples the drafter reads for the same section. */
export async function saveWinningExamples(db: Db, workspaceId: number, userId: number, proposalId: number, sectionKeys: string[]): Promise<number> {
  const p = await proposalOrThrow(db, workspaceId, proposalId);
  if (p.status !== "accepted") throw new Error("Only an accepted proposal's sections can become winning examples.");
  const sections = await writtenSections(db, p);
  let n = 0;
  for (const s of sections.filter((x) => sectionKeys.includes(x.key) && x.text)) {
    const title = `${p.title}: ${s.label}`.slice(0, 255);
    const [dup] = await db.select({ id: proposalLibrary.id }).from(proposalLibrary)
      .where(and(eq(proposalLibrary.workspaceId, workspaceId), eq(proposalLibrary.kind, "winning_example"), eq(proposalLibrary.title, title))).limit(1);
    if (dup) continue;
    const r = await db.insert(proposalLibrary).values({
      workspaceId, kind: "winning_example", title, subtitle: (p.clientName ?? "").slice(0, 255) || null,
      body: s.text.slice(0, 8000), tags: s.key, createdBy: userId,
    } as never);
    if (insertIdOf(r)) n++;
  }
  return n;
}

/** A case study drafted from a won proposal, for a person to check and save. Saved nowhere. */
export async function draftCaseStudy(db: Db, workspaceId: number, proposalId: number): Promise<{ title: string; subtitle: string; body: string; outcome: string; tags: string }> {
  const p = await proposalOrThrow(db, workspaceId, proposalId);
  if (p.status !== "accepted") throw new Error("Only an accepted proposal can become a case study.");
  const sections = (await writtenSections(db, p)).filter((s) => s.text);
  const res = await invokeLLM({
    task: "documents",
    workspaceId,
    max_tokens: 1200,
    outputSchema: {
      name: "case_study",
      schema: { type: "object", additionalProperties: false, required: ["title", "body", "outcome", "tags"], properties: {
        title: { type: "string" }, body: { type: "string" }, outcome: { type: "string" }, tags: { type: "string" },
      } },
    },
    messages: [
      { role: "system", content: "You write a short case study from a proposal the client accepted. title: a headline. body: the client's challenge and what we are doing for them, in 3-5 sentences. outcome: the measurable result; the work has only just been won, so unless the proposal states a result, write [CONFIRM: the result]. tags: a few comma-separated words (industry, service). Use only what the proposal says; never invent a figure or a result." },
      { role: "user", content: [`<proposal title="${String(p.title).replace(/"/g, "'")}" client="${String(p.clientName ?? "").replace(/"/g, "'")}" project_type="${String(p.projectType ?? "")}" />`, ...sections.map((s) => `<section name="${s.label.replace(/"/g, "'")}">\n${s.text.slice(0, 3000)}\n</section>`)].join("\n") },
    ],
  });
  let out: any = {};
  try { out = JSON.parse(contentText((res as { choices?: Array<{ message?: { content?: unknown } }> })?.choices?.[0]?.message?.content as never)); } catch { throw new Error("The case study couldn't be read. Try again."); }
  return {
    title: String(out.title ?? p.title).trim().slice(0, 255),
    subtitle: String(p.clientName ?? "").slice(0, 255),
    body: String(out.body ?? "").trim().slice(0, 4000),
    outcome: String(out.outcome ?? "[CONFIRM: the result]").trim().slice(0, 1000),
    tags: String(out.tags ?? "").trim().slice(0, 500),
  };
}

/** Why it was won or lost: a reason that fits its status, and a note. */
export async function recordOutcome(db: Db, workspaceId: number, proposalId: number, reason: string, note: string | null): Promise<void> {
  const p = await proposalOrThrow(db, workspaceId, proposalId);
  const allowed = outcomeReasonsFor(p.status);
  if (!allowed.length) throw new Error("A reason can be recorded once the proposal is accepted or not accepted.");
  if (!allowed.includes(reason)) throw new Error("That reason doesn't fit this proposal's outcome.");
  await db.update(proposals)
    .set({ outcomeReason: reason, outcomeNote: note?.trim().slice(0, 2000) || null } as never)
    .where(and(eq(proposals.id, proposalId), eq(proposals.workspaceId, workspaceId), eq(proposals.status, p.status)));
}

export type WinLoss = {
  days: number; won: number; lost: number; winRate: number | null; unexplained: number;
  winReasons: Array<{ reason: string; count: number }>;
  lossReasons: Array<{ reason: string; count: number }>;
};

/** Won and lost proposals over the last `days` (by last change), and why. */
export async function winLossSummary(db: Db, workspaceId: number, days = 365, now = new Date()): Promise<WinLoss> {
  const since = new Date(now.getTime() - days * 86_400_000);
  const rows = await db.select({ status: proposals.status, reason: proposals.outcomeReason }).from(proposals)
    .where(and(eq(proposals.workspaceId, workspaceId), inArray(proposals.status, ["accepted", "not_accepted"]), gte(proposals.updatedAt, since)));
  const tally = (status: string, reasons: readonly string[]) => reasons
    .map((reason) => ({ reason, count: rows.filter((r) => r.status === status && r.reason === reason).length }))
    .filter((x) => x.count > 0)
    .sort((a, b) => b.count - a.count);
  const won = rows.filter((r) => r.status === "accepted").length;
  const lost = rows.filter((r) => r.status === "not_accepted").length;
  return {
    days, won, lost,
    winRate: won + lost ? Math.round((won / (won + lost)) * 100) : null,
    unexplained: rows.filter((r) => !r.reason || !outcomeReasonsFor(r.status).includes(r.reason)).length,
    winReasons: tally("accepted", WIN_REASONS),
    lossReasons: tally("not_accepted", LOSS_REASONS),
  };
}
