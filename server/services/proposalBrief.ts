/**
 * Start a proposal from the client's brief, check the draft against the
 * client's requirements, and draft every empty section in one run
 * (proposals step 2, MissionForge review P3 and P4: shred.js, autopilot.js).
 *
 * The same honesty rule as the drafter: a fact the brief does not state is
 * null, never a guess; requirements are copied word for word; a section a
 * person has written in is never overwritten.
 */
import { and, eq } from "drizzle-orm";
import { notifications, proposalRevisions, proposals, proposalSections } from "../../drizzle/schema";
import type { getDb } from "../db";
import { contentText, invokeLLM } from "../_core/llm";
import { buildSectionDraft, plainText } from "./proposalDraft";
import { researchUseForProposal } from "./research/recipient";
import { cleanDraftHtml, normalizeSectionPlan, sectionPlanOf, type ProposalSectionDef } from "@shared/proposalSections";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

/** The most of a brief that is read: about 40 pages. */
export const MAX_BRIEF_CHARS = 120_000;
/** Requirements are pulled from chunks this size, as MissionForge does. */
export const BRIEF_CHUNK_CHARS = 14_000;
const MAX_REQUIREMENTS = 100;

export type BriefFacts = {
  title: string | null;
  clientName: string | null;
  summary: string | null;
  deadline: string | null;
  budget: number | null;
};
export type BriefReading = {
  facts: BriefFacts;
  requirements: string[];
  sections: ProposalSectionDef[] | null;
  chars: number;
  truncated: boolean;
};

const FACTS_SCHEMA = {
  name: "proposal_brief",
  schema: {
    type: "object",
    properties: {
      title: { type: ["string", "null"], description: "A short title for our proposal, from the brief's own wording" },
      clientName: { type: ["string", "null"], description: "The organisation asking for proposals" },
      summary: { type: ["string", "null"], description: "What the client needs and why, in 2-5 sentences" },
      deadline: { type: ["string", "null"], description: "When responses are due, YYYY-MM-DD" },
      budget: { type: ["number", "null"], description: "The budget or ceiling stated, as a number" },
      sections: {
        type: "array",
        description: "The sections our response should have, in order, following any structure the brief asks for",
        items: {
          type: "object",
          properties: {
            label: { type: "string" },
            instruction: { type: "string", description: "What the section must cover to answer the brief" },
            targetWords: { type: "number" },
          },
          required: ["label", "instruction"],
        },
      },
    },
    required: ["title", "clientName", "summary", "deadline", "budget", "sections"],
  },
} as const;

const REQUIREMENTS_SCHEMA = {
  name: "brief_requirements",
  schema: {
    type: "object",
    properties: { requirements: { type: "array", items: { type: "string" } } },
    required: ["requirements"],
  },
} as const;

const CHECK_SCHEMA = {
  name: "requirement_check",
  schema: {
    type: "object",
    properties: {
      results: {
        type: "array",
        items: {
          type: "object",
          properties: {
            n: { type: "number", description: "The requirement's number" },
            status: { type: "string", enum: ["addressed", "partial", "missing"] },
            section: { type: ["string", "null"], description: "The key of the section that answers it best" },
            evidence: { type: "string", description: "A short quote or note from the draft, or what is missing" },
          },
          required: ["n", "status", "section", "evidence"],
        },
      },
    },
    required: ["results"],
  },
} as const;

function parseJson(res: unknown): Record<string, unknown> {
  try {
    const raw = contentText((res as { choices?: Array<{ message?: { content?: unknown } }> })?.choices?.[0]?.message?.content as never) || "{}";
    const v = JSON.parse(raw);
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

const str = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

/** A YYYY-MM-DD the brief stated, or null. */
export function briefDate(v: unknown): string | null {
  const s = str(v, 40);
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  return Number.isNaN(new Date(`${s}T00:00:00Z`).getTime()) ? null : s;
}

/** Requirements without repeats (case and spacing ignored), in the order found. */
export function mergeRequirements(lists: string[][], max = MAX_REQUIREMENTS): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of lists) {
    for (const r of list) {
      const t = String(r ?? "").replace(/\s+/g, " ").trim().slice(0, 2000);
      const k = t.toLowerCase();
      if (t.length < 4 || seen.has(k)) continue;
      seen.add(k);
      out.push(t);
      if (out.length >= max) return out;
    }
  }
  return out;
}

/** The brief cut into chunks at paragraph breaks where possible. */
export function briefChunks(text: string, size = BRIEF_CHUNK_CHARS): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > size) {
    const cut = rest.lastIndexOf("\n\n", size);
    const at = cut > size / 2 ? cut : size;
    out.push(rest.slice(0, at));
    rest = rest.slice(at).replace(/^\s+/, "");
  }
  if (rest.trim()) out.push(rest);
  return out;
}

/**
 * Read a brief: its facts and a suggested outline from the first part, and
 * its requirements from every chunk. Nothing is saved here.
 */
export async function readBrief(workspaceId: number, rawText: string): Promise<BriefReading> {
  const text = rawText.replace(/\r\n/g, "\n").trim();
  if (text.length < 40) throw new Error("There isn't enough text in that brief to read.");
  const truncated = text.length > MAX_BRIEF_CHARS;
  const body = text.slice(0, MAX_BRIEF_CHARS);

  const factsRes = await invokeLLM({
    task: "documents",
    workspaceId,
    max_tokens: 2500,
    outputSchema: FACTS_SCHEMA as never,
    messages: [
      { role: "system", content: "You read a client's brief, RFP or request email so a team can answer it with a proposal. Use null when a fact is not stated; never guess. Suggest the response's sections in the order the brief asks for them, or a sensible order if it asks for none; 4 to 12 sections." },
      { role: "user", content: `<brief>\n${body.slice(0, 30_000)}\n</brief>` },
    ],
  });
  const f = parseJson(factsRes);
  const budget = typeof f.budget === "number" && Number.isFinite(f.budget) && f.budget > 0 ? f.budget : null;
  const facts: BriefFacts = {
    title: str(f.title, 255),
    clientName: str(f.clientName, 255),
    summary: str(f.summary, 4000),
    deadline: briefDate(f.deadline),
    budget,
  };
  const sections = normalizeSectionPlan(Array.isArray(f.sections) ? f.sections.slice(0, 20) : null);

  const lists: string[][] = [];
  for (const chunk of briefChunks(body).slice(0, 9)) {
    const r = await invokeLLM({
      task: "documents",
      workspaceId,
      max_tokens: 3000,
      outputSchema: REQUIREMENTS_SCHEMA as never,
      messages: [
        { role: "system", content: "List every requirement in this part of a client's brief: each thing the response or the work must do, include or meet. Copy each one word for word from the text, one per item. No commentary, no requirements that are not in the text." },
        { role: "user", content: `<brief_part>\n${chunk}\n</brief_part>` },
      ],
    });
    const j = parseJson(r);
    lists.push(Array.isArray(j.requirements) ? j.requirements.filter((x): x is string => typeof x === "string") : []);
  }
  return { facts, requirements: mergeRequirements(lists), sections, chars: text.length, truncated };
}

export type RequirementResult = { requirement: string; status: "addressed" | "partial" | "missing"; sectionKey: string | null; evidence: string };
export type RequirementCheck = { checkedAt: string; items: RequirementResult[] };

/** Rate each of the proposal's requirements against what is written, and store it. */
export async function checkRequirements(db: Db, workspaceId: number, proposalId: number): Promise<RequirementCheck> {
  const [p] = await db.select().from(proposals).where(and(eq(proposals.id, proposalId), eq(proposals.workspaceId, workspaceId))).limit(1);
  if (!p) throw new Error("Proposal not found");
  const reqs = (Array.isArray(p.requirements) ? (p.requirements as unknown[]) : []).filter((r): r is string => typeof r === "string" && !!r.trim()).slice(0, MAX_REQUIREMENTS);
  if (!reqs.length) throw new Error("This proposal has no requirements to check. Add them in its brief.");
  const plan = sectionPlanOf(p.sectionPlan);
  const sections = await db.select().from(proposalSections).where(eq(proposalSections.proposalId, proposalId));
  const written = plan
    .map((s) => ({ s, text: plainText(sections.find((x) => x.sectionKey === s.key)?.content) }))
    .filter((x) => x.text)
    .map((x) => `<section key="${x.s.key}" name="${x.s.label.replace(/"/g, "'")}">\n${x.text.slice(0, 6000)}\n</section>`)
    .join("\n");

  let results: Array<Record<string, unknown>> = [];
  if (written) {
    const res = await invokeLLM({
      task: "documents",
      workspaceId,
      max_tokens: 4000,
      outputSchema: CHECK_SCHEMA as never,
      messages: [
        { role: "system", content: "You check a draft proposal against the client's requirements. For each numbered requirement say whether the draft addresses it fully (addressed), in part (partial) or not at all (missing), which section answers it best, and a short quote or note as evidence. Judge only by the text given." },
        { role: "user", content: `<requirements>\n${reqs.map((r, i) => `${i + 1}. ${r}`).join("\n")}\n</requirements>\n\n<draft>\n${written}\n</draft>` },
      ],
    });
    const j = parseJson(res);
    results = Array.isArray(j.results) ? (j.results as Array<Record<string, unknown>>) : [];
  }
  const keys = new Set(plan.map((s) => s.key));
  const items: RequirementResult[] = reqs.map((requirement, i) => {
    const r = results.find((x) => Number(x.n) === i + 1);
    const status = r && (r.status === "addressed" || r.status === "partial") ? r.status : "missing";
    const sectionKey = r && typeof r.section === "string" && keys.has(r.section) ? r.section : null;
    const evidence = (r && typeof r.evidence === "string" ? r.evidence.trim().slice(0, 500) : "") || (written ? "" : "Nothing is written yet.");
    return { requirement, status, sectionKey, evidence };
  });
  const check: RequirementCheck = { checkedAt: new Date().toISOString(), items };
  await db.update(proposals).set({ requirementCheck: check } as never).where(and(eq(proposals.id, proposalId), eq(proposals.workspaceId, workspaceId)));
  return check;
}

export type BuildState = {
  state: "running" | "done" | "failed";
  startedAt: string;
  finishedAt?: string;
  startedBy: number;
  total: number;
  drafted: string[];
  skipped: string[];
  failed: string[];
  error?: string;
};

/** A run older than this is taken as dead (a restart mid-run). */
export const BUILD_STALE_MS = 30 * 60_000;

export function buildIsRunning(state: unknown, now = Date.now()): boolean {
  const s = state as BuildState | null;
  return !!s && s.state === "running" && now - new Date(s.startedAt).getTime() < BUILD_STALE_MS;
}

const hasText = (html: string | null | undefined) => plainText(html).length > 0;

/**
 * "Build it for me": draft every section that has no text, one at a time,
 * then check the requirements, then tell the person who started it. A
 * section someone writes in while the run is going is left alone. Each
 * draft is kept in History. Nothing is sent to the client.
 */
export async function runProposalBuild(db: Db, args: { workspaceId: number; proposalId: number; userId: number; userName?: string | null }): Promise<BuildState> {
  const { workspaceId, proposalId, userId } = args;
  const [p] = await db.select().from(proposals).where(and(eq(proposals.id, proposalId), eq(proposals.workspaceId, workspaceId))).limit(1);
  if (!p) throw new Error("Proposal not found");
  const plan = sectionPlanOf(p.sectionPlan);
  const state: BuildState = { state: "running", startedAt: new Date().toISOString(), startedBy: userId, total: plan.length, drafted: [], skipped: [], failed: [] };
  const save = () => db.update(proposals).set({ buildState: { ...state } } as never)
    .where(and(eq(proposals.id, proposalId), eq(proposals.workspaceId, workspaceId)));
  await save();
  try {
    const research = await researchUseForProposal(workspaceId, proposalId).catch(() => undefined);
    for (const s of plan) {
      const current = await db.select().from(proposalSections)
        .where(and(eq(proposalSections.proposalId, proposalId), eq(proposalSections.sectionKey, s.key))).limit(1);
      if (hasText(current[0]?.content)) { state.skipped.push(s.key); await save(); continue; }
      try {
        const brief = await buildSectionDraft(db, { workspaceId, proposalId, sectionKey: s.key });
        const res = await invokeLLM({
          task: "documents",
          sendersBrand: true,
          workspaceId,
          messages: [{ role: "system", content: brief.system }, { role: "user", content: brief.user }],
          research,
        });
        const html = cleanDraftHtml(contentText((res as { choices?: Array<{ message?: { content?: unknown } }> })?.choices?.[0]?.message?.content as never));
        if (!html) throw new Error("empty draft");
        // Someone may have written here while the draft was being made.
        const again = await db.select().from(proposalSections)
          .where(and(eq(proposalSections.proposalId, proposalId), eq(proposalSections.sectionKey, s.key))).limit(1);
        if (hasText(again[0]?.content)) { state.skipped.push(s.key); await save(); continue; }
        if (again[0]) await db.update(proposalSections).set({ content: html }).where(eq(proposalSections.id, again[0].id));
        else await db.insert(proposalSections).values({ proposalId, sectionKey: s.key, content: html });
        await db.insert(proposalRevisions).values({ proposalId, sectionKey: s.key, content: html, savedByUserId: userId, savedByName: "AI build" });
        state.drafted.push(s.key);
      } catch {
        state.failed.push(s.key);
      }
      await save();
    }
    const reqs = Array.isArray(p.requirements) ? (p.requirements as unknown[]).filter((r) => typeof r === "string" && r.trim()) : [];
    if (reqs.length && state.drafted.length) await checkRequirements(db, workspaceId, proposalId).catch(() => null);
    state.state = "done";
  } catch (e) {
    state.state = "failed";
    state.error = (e as Error).message.slice(0, 300);
  }
  state.finishedAt = new Date().toISOString();
  await save();
  try {
    await db.insert(notifications).values({
      workspaceId,
      userId,
      kind: "system",
      title: state.state === "done" ? `Drafted ${state.drafted.length} ${state.drafted.length === 1 ? "section" : "sections"}: ${p.title}`.slice(0, 240) : `The build of "${p.title}" stopped`.slice(0, 240),
      body: state.state === "done"
        ? `${state.skipped.length ? `${state.skipped.length} already had text and were left alone. ` : ""}${state.failed.length ? `${state.failed.length} could not be drafted. ` : ""}Review each section and fill in anything marked [CONFIRM].`
        : state.error ?? null,
      relatedType: "proposal",
      relatedId: proposalId,

    } as never);
  } catch {
    // The note is a courtesy; the build itself is saved.
  }
  return state;
}
