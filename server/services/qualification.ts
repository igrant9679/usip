/**
 * Deal qualification (MissionForge review section 5, step 6): the scorecard
 * in shared/qualification.ts, stored per deal. The AI may suggest scores
 * from the deal's records, each with a one-line reason; nothing is stored
 * until a person saves.
 */
import { and, desc, eq } from "drizzle-orm";
import { accounts, activities, dealQualifications, meetings, opportunities } from "../../drizzle/schema";
import { notDismissed } from "./meetingStanding";
import type { getDb } from "../db";
import { contentText, invokeLLM } from "../_core/llm";
import { cleanScores, QUALIFICATION_CRITERIA, qualificationScore, type QualificationScores } from "@shared/qualification";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

export async function dealOrThrow(db: Db, workspaceId: number, opportunityId: number) {
  const [d] = await db.select().from(opportunities).where(and(eq(opportunities.id, opportunityId), eq(opportunities.workspaceId, workspaceId))).limit(1);
  if (!d) throw new Error("Deal not found");
  return d;
}

/** Notes as stored: one line per known question. */
export function cleanNotes(v: unknown): Record<string, string> {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const c of QUALIFICATION_CRITERIA) {
    const s = typeof o[c.key] === "string" ? String(o[c.key]).trim().slice(0, 300) : "";
    if (s) out[c.key] = s;
  }
  return out;
}

export async function saveQualification(db: Db, workspaceId: number, userId: number, opportunityId: number, scores: unknown, notes: unknown): Promise<number | null> {
  await dealOrThrow(db, workspaceId, opportunityId);
  const s = cleanScores(scores);
  const score = qualificationScore(s);
  const set = { scores: s, notes: cleanNotes(notes), score, updatedBy: userId };
  const [row] = await db.select({ id: dealQualifications.id }).from(dealQualifications)
    .where(and(eq(dealQualifications.workspaceId, workspaceId), eq(dealQualifications.opportunityId, opportunityId))).limit(1);
  if (row) await db.update(dealQualifications).set(set as never).where(and(eq(dealQualifications.id, row.id), eq(dealQualifications.workspaceId, workspaceId)));
  else await db.insert(dealQualifications).values({ workspaceId, opportunityId, ...set } as never);
  return score;
}

/** Scores the records support, with a reason each; a question the records can't answer is left out. */
export async function suggestQualification(db: Db, workspaceId: number, opportunityId: number): Promise<{ scores: QualificationScores; notes: Record<string, string> }> {
  const d = await dealOrThrow(db, workspaceId, opportunityId);
  const [acct] = d.accountId ? await db.select({ name: accounts.name }).from(accounts).where(and(eq(accounts.id, d.accountId), eq(accounts.workspaceId, workspaceId))).limit(1) : [];
  const acts = await db.select({ type: activities.type, subject: activities.subject, body: activities.body, createdAt: activities.createdAt }).from(activities)
    .where(and(eq(activities.workspaceId, workspaceId), eq(activities.relatedType, "opportunity"), eq(activities.relatedId, opportunityId)))
    .orderBy(desc(activities.createdAt)).limit(20);
  const mtgs = await db.select({ title: meetings.title, minutes: meetings.minutes }).from(meetings)
    .where(and(eq(meetings.workspaceId, workspaceId), eq(meetings.relatedType, "opportunity"), eq(meetings.relatedId, opportunityId), notDismissed())).limit(10);
  const q = (v: unknown) => String(v ?? "").replace(/"/g, "'");
  const facts = [
    `<deal name="${q(d.name)}" company="${q(acct?.name)}" stage="${q(d.stage)}" value="${q(d.value)}" close_date="${d.closeDate ? new Date(d.closeDate).toISOString().slice(0, 10) : ""}" />`,
    d.nextStep ? `<next_step>${String(d.nextStep).slice(0, 400)}</next_step>` : "",
    acts.length ? `<activity>\n${acts.map((a) => `- ${a.type}: ${String(a.subject ?? "").slice(0, 160)}${a.body ? ` (${String(a.body).slice(0, 300)})` : ""}`).join("\n")}\n</activity>` : "",
    mtgs.length ? `<meetings>\n${mtgs.map((m) => `- ${String(m.title ?? "").slice(0, 160)}${(m.minutes as { summary?: string } | null)?.summary ? `: ${String((m.minutes as { summary?: string }).summary).slice(0, 500)}` : ""}`).join("\n")}\n</meetings>` : "",
  ].filter(Boolean).join("\n");
  const res = await invokeLLM({
    task: "scoring",
    workspaceId,
    max_tokens: 1200,
    outputSchema: {
      name: "qualification",
      schema: {
        type: "object", additionalProperties: false, required: ["answers"],
        properties: {
          answers: { type: "array", items: { type: "object", additionalProperties: false, required: ["key", "score", "reason"], properties: {
            key: { type: "string", enum: QUALIFICATION_CRITERIA.map((c) => c.key) }, score: { type: "integer" }, reason: { type: "string" },
          } } },
        },
      },
    } as never,
    messages: [
      { role: "system", content: `You score a sales opportunity against a qualification scorecard from its records. For each question the records give evidence for, score 0 (clearly no) to 5 (clearly yes) with a one-line reason quoting the evidence. Leave out a question the records say nothing about: never guess.\n${QUALIFICATION_CRITERIA.map((c) => `- ${c.key}: ${c.question}`).join("\n")}` },
      { role: "user", content: facts },
    ],
  });
  let out: { answers?: Array<{ key?: string; score?: number; reason?: string }> } = {};
  try { out = JSON.parse(contentText((res as { choices?: Array<{ message?: { content?: unknown } }> })?.choices?.[0]?.message?.content as never)); } catch { throw new Error("The suggestion couldn't be read. Try again."); }
  const scores: Record<string, unknown> = {};
  const notes: Record<string, unknown> = {};
  for (const a of out.answers ?? []) {
    if (!a?.key) continue;
    scores[a.key] = a.score;
    notes[a.key] = a.reason;
  }
  const clean = cleanScores(scores);
  const keptNotes = cleanNotes(notes);
  for (const k of Object.keys(keptNotes)) if (!(k in clean)) delete keptNotes[k];
  return { scores: clean, notes: keptNotes };
}
