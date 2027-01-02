/**
 * Suggested stage moves (MissionForge review E4, step 5). MissionForge never
 * moves a deal from email; Velocity proposes it on its own Stage Moves dial
 * (the review suggested the Deals dial, but a workspace already on Deals Auto
 * for next steps never chose to have stages moved by email):
 *
 *   off       nothing is read and nothing spends AI
 *   approval  a suggestion waits on the deal, with the sentence that earned
 *             it, until someone accepts or dismisses it
 *   auto      the move is made through changeOpportunityStage (history,
 *             owner notice, workflows), and recorded as applied
 *
 * Only forward, only to an open stage of the deal's own pipeline, and only
 * with a quote that is really in the email. Won and lost stay a person's call.
 */
import { isAutomaticReply } from "@shared/automaticReply";
import { canonicalText } from "@shared/canonicalText";
import { and, desc, eq, inArray } from "drizzle-orm";
import { crmPipelineStages, emailReplies, notifications, opportunities, opportunityContactRoles, stageSuggestions, workspaceSettings } from "../../drizzle/schema";
import type { getDb } from "../db";
import { contentText, invokeLLM } from "../_core/llm";
import { insertIdOf } from "../_core/insertId";
import { activeOwnerOrNull, workspaceNotifyUserId } from "../_core/activeMembers";
import { stageIndexFor } from "../_core/stageSemantics";
import { changeOpportunityStage } from "./stageChange";
import { isAutomatedAddress } from "./introductions";
import { replyText } from "./emailText";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

export type StageOption = { key: string; label: string };
export type StageSignal = "meeting" | "proposal" | "terms" | "other";

/** The open stages after the deal's current one, in pipeline order. */
export async function laterOpenStages(db: Db, workspaceId: number, deal: { stage: string; pipelineId: number | null }): Promise<StageOption[]> {
  const rows = await db.select({ key: crmPipelineStages.key, label: crmPipelineStages.label, sortOrder: crmPipelineStages.sortOrder, isWon: crmPipelineStages.isWon, isLost: crmPipelineStages.isLost, pipelineId: crmPipelineStages.pipelineId })
    .from(crmPipelineStages).where(eq(crmPipelineStages.workspaceId, workspaceId));
  const mine = rows.filter((r) => deal.pipelineId == null || r.pipelineId === deal.pipelineId).sort((a, b) => a.sortOrder - b.sortOrder);
  const at = mine.findIndex((r) => r.key === deal.stage);
  if (at < 0) return [];
  return mine.slice(at + 1).filter((r) => !r.isWon && !r.isLost).map((r) => ({ key: r.key, label: r.label || r.key }));
}

const squash = canonicalText;
/** The quote must be in the text it claims to come from (at least 12 characters of it). */
export function quoteIsIn(quote: string, text: string): boolean {
  const q = squash(quote);
  return q.length >= 12 && squash(text).includes(q);
}

/** Ask whether the text moves the deal forward. Returns null when it does not, or the answer can't be trusted. */
export async function readStageMove(workspaceId: number, args: { text: string; deal: { name: string; stage: string }; later: StageOption[]; kind: "email" | "debrief" }):
  Promise<{ toStage: string; signal: StageSignal; quote: string; reason: string } | null> {
  if (!args.later.length || !args.text.trim()) return null;
  const res = await invokeLLM({
    task: "scoring",
    workspaceId,
    max_tokens: 400,
    outputSchema: {
      name: "stage_move",
      schema: {
        type: "object", additionalProperties: false,
        required: ["move", "toStage", "signal", "quote", "reason"],
        properties: {
          move: { type: "boolean" },
          toStage: { type: ["string", "null"] },
          signal: { type: "string", enum: ["meeting", "proposal", "terms", "other"] },
          quote: { type: "string" },
          reason: { type: "string" },
        },
      },
    },
    messages: [
      { role: "system", content: `You read ${args.kind === "email" ? "an email from a client" : "notes from a call with a client"} and decide whether the deal has clearly moved forward: they agreed to a meeting, asked for a proposal, or accepted terms. Only say move=true for a clear, explicit step; politeness, interest or "let's keep in touch" is not a move. toStage must be one of the later stages listed, the one that step reaches. quote is the exact sentence from the text that shows it, copied word for word. reason is one short line.` },
      { role: "user", content: `<deal name="${args.deal.name.replace(/"/g, "'")}" current_stage="${args.deal.stage}" />\n<later_stages>\n${args.later.map((s) => `- ${s.key}: ${s.label}`).join("\n")}\n</later_stages>\n<text>\n${args.text.slice(0, 12000)}\n</text>` },
    ],
  });
  let out: any = null;
  try { out = JSON.parse(contentText((res as any)?.choices?.[0]?.message?.content)); } catch { return null; }
  if (!out?.move || !args.later.some((s) => s.key === out.toStage)) return null;
  if (!quoteIsIn(String(out.quote ?? ""), args.text)) return null;
  const signal: StageSignal = ["meeting", "proposal", "terms"].includes(out.signal) ? out.signal : "other";
  return { toStage: out.toStage, signal, quote: String(out.quote).slice(0, 500), reason: String(out.reason ?? "").slice(0, 300) };
}

/** The open deal an email belongs to: the person's deal, else the company's newest. */
async function dealForEmail(db: Db, workspaceId: number, r: { contactId: number | null; accountId: number | null }) {
  const stages = await stageIndexFor(db, workspaceId);
  const ids: number[] = [];
  if (r.contactId) {
    const roles = await db.select({ id: opportunityContactRoles.opportunityId }).from(opportunityContactRoles)
      .where(and(eq(opportunityContactRoles.workspaceId, workspaceId), eq(opportunityContactRoles.contactId, r.contactId)));
    ids.push(...roles.map((x) => x.id));
  }
  const byRole = ids.length
    ? await db.select().from(opportunities).where(and(eq(opportunities.workspaceId, workspaceId), inArray(opportunities.id, ids))).orderBy(desc(opportunities.id))
    : [];
  const byAccount = r.accountId
    ? await db.select().from(opportunities).where(and(eq(opportunities.workspaceId, workspaceId), eq(opportunities.accountId, r.accountId))).orderBy(desc(opportunities.id)).limit(20)
    : [];
  return [...byRole, ...byAccount].find((o) => !stages.isClosed(o.stage)) ?? null;
}

/** The Stage Moves dial for a workspace. */
export async function stageMoveDial(db: Db, workspaceId: number): Promise<"off" | "approval" | "auto"> {
  const [s] = await db.select({ mode: workspaceSettings.stageMoveAutopilotMode }).from(workspaceSettings).where(eq(workspaceSettings.workspaceId, workspaceId)).limit(1);
  return (s?.mode as "off" | "approval" | "auto") ?? "off";
}

/**
 * Read one inbound email for a stage move. Called after the poller stores it;
 * never throws. Returns what it did, for the log and the tests.
 */
export async function suggestStageFromEmail(db: Db, workspaceId: number, emailReplyId: number): Promise<"off" | "no_deal" | "no_move" | "duplicate" | "suggested" | "applied" | "skipped"> {
  const mode = await stageMoveDial(db, workspaceId);
  if (mode === "off") return "off";
  const [r] = await db.select().from(emailReplies).where(and(eq(emailReplies.id, emailReplyId), eq(emailReplies.workspaceId, workspaceId))).limit(1);
  if (!r || (!r.contactId && !r.accountId)) return "skipped";
  if (isAutomatedAddress(String(r.fromEmail ?? "")) || isAutomaticReply(r.subject) || ["out_of_office", "unsubscribe", "not_interested", "already_left_company_or_not_right_person", "bounce"].includes(String(r.replyClass ?? ""))) return "skipped";
  const [seen] = await db.select({ id: stageSuggestions.id }).from(stageSuggestions)
    .where(and(eq(stageSuggestions.workspaceId, workspaceId), eq(stageSuggestions.emailReplyId, emailReplyId))).limit(1);
  if (seen) return "duplicate";
  const deal = await dealForEmail(db, workspaceId, { contactId: r.contactId ?? null, accountId: r.accountId ?? null });
  if (!deal) return "no_deal";
  const later = await laterOpenStages(db, workspaceId, { stage: deal.stage, pipelineId: deal.pipelineId ?? null });
  const move = await readStageMove(workspaceId, { text: replyText(r), deal: { name: deal.name, stage: deal.stage }, later, kind: "email" });
  if (!move) return "no_move";
  const [pending] = await db.select({ id: stageSuggestions.id }).from(stageSuggestions)
    .where(and(eq(stageSuggestions.workspaceId, workspaceId), eq(stageSuggestions.opportunityId, deal.id), eq(stageSuggestions.toStage, move.toStage), eq(stageSuggestions.status, "suggested"))).limit(1);
  if (pending) return "duplicate";
  const ins = await db.insert(stageSuggestions).values({
    workspaceId, opportunityId: deal.id, fromStage: deal.stage, toStage: move.toStage, signal: move.signal, quote: move.quote, reason: move.reason,
    source: "email", emailReplyId, status: mode === "auto" ? "applied" : "suggested", decidedAt: mode === "auto" ? new Date() : null,
  } as never);
  const id = insertIdOf(ins);
  const owner = await activeOwnerOrNull(workspaceId, deal.ownerUserId ?? null);
  if (mode === "auto") {
    const res = await changeOpportunityStage(db, {
      workspaceId, opportunityId: deal.id, toStage: move.toStage, actorUserId: null, actorName: "Stage Moves autopilot", source: "email",
      note: `From ${r.fromName || r.fromEmail}'s email: "${move.quote}"`,
    }).catch(() => ({ changed: false }));
    if (!res.changed) {
      await db.update(stageSuggestions).set({ status: "suggested", decidedAt: null } as never).where(and(eq(stageSuggestions.id, id), eq(stageSuggestions.workspaceId, workspaceId)));
      return "suggested";
    }
    return "applied";
  }
  const notify = owner ?? (await workspaceNotifyUserId(workspaceId));
  if (notify) {
    await db.insert(notifications).values({
      workspaceId, userId: notify, kind: "approval_request",
      title: `Move "${deal.name}" to ${move.toStage}?`.slice(0, 240),
      body: `From ${r.fromName || r.fromEmail}: "${move.quote}"`.slice(0, 1000),
      relatedType: "opportunity", relatedId: deal.id,
    } as never);
  }
  return "suggested";
}
