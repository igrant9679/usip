/**
 * Meeting minutes and the debrief (MissionForge review section 4, step 5).
 *
 * A transcript, or what someone says or types after a call, is read into
 * minutes, decisions, actions and the stage move it heard. Nothing is kept
 * until it is ticked: extract saves nothing, and save writes only what came
 * back ticked: one activity with the minutes and decisions, a task per
 * action, the meeting's minutes, and the stage move through the usual path.
 */
import { and, eq } from "drizzle-orm";
import { activities, meetings, opportunities, tasks } from "../../drizzle/schema";
import type { getDb } from "../db";
import { contentText, invokeLLM } from "../_core/llm";
import { insertIdOf } from "../_core/insertId";
import { dealsOfMeetings, minutesSubject } from "./meetingDeals";
import { changeOpportunityStage } from "./stageChange";
import { laterOpenStages, quoteIsIn, type StageOption } from "./stageSuggestions";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
const DAY = 86_400_000;
export const MAX_DEBRIEF_CHARS = 60_000;

export type MinutesAction = { title: string; owner: string | null; dueInDays: number | null };
export type Minutes = {
  summary: string;
  minutes: string[];
  decisions: string[];
  actions: MinutesAction[];
  stageMove: { toStage: string; label: string; quote: string } | null;
};

/** The deal a meeting or debrief is about, and the stages it could move to. */
export async function debriefContext(db: Db, workspaceId: number, ref: { opportunityId?: number | null; meetingId?: number | null }) {
  let meeting: typeof meetings.$inferSelect | null = null;
  let opportunityId = ref.opportunityId ?? null;
  if (ref.meetingId) {
    [meeting] = await db.select().from(meetings).where(and(eq(meetings.id, ref.meetingId), eq(meetings.workspaceId, workspaceId))).limit(1);
    if (!meeting) throw new Error("Meeting not found");
    // The deal its person is on, too (2027-01-01): what was agreed is the deal's news, and can move it on.
    if (!opportunityId) opportunityId = (await dealsOfMeetings(db, workspaceId, [meeting])).get(meeting.id)?.id ?? null;
  }
  let deal: typeof opportunities.$inferSelect | null = null;
  if (opportunityId) {
    [deal] = await db.select().from(opportunities).where(and(eq(opportunities.id, opportunityId), eq(opportunities.workspaceId, workspaceId))).limit(1);
    if (!deal) throw new Error("Deal not found");
  }
  const later: StageOption[] = deal ? await laterOpenStages(db, workspaceId, { stage: deal.stage, pipelineId: deal.pipelineId ?? null }) : [];
  return { meeting, deal, later };
}

/** Read the text. Saves nothing. */
export async function extractMinutes(db: Db, workspaceId: number, args: { text: string; opportunityId?: number | null; meetingId?: number | null }): Promise<Minutes> {
  const text = args.text.trim().slice(0, MAX_DEBRIEF_CHARS);
  if (text.length < 20) throw new Error("Say or paste a little more about what happened first.");
  const { meeting, deal, later } = await debriefContext(db, workspaceId, args);
  const res = await invokeLLM({
    task: "documents",
    workspaceId,
    max_tokens: 2000,
    outputSchema: {
      name: "minutes",
      schema: {
        type: "object", additionalProperties: false,
        required: ["summary", "minutes", "decisions", "actions", "stageMove"],
        properties: {
          summary: { type: "string" },
          minutes: { type: "array", items: { type: "string" } },
          decisions: { type: "array", items: { type: "string" } },
          actions: { type: "array", items: { type: "object", additionalProperties: false, required: ["title", "owner", "dueInDays"], properties: { title: { type: "string" }, owner: { type: ["string", "null"] }, dueInDays: { type: ["integer", "null"] } } } },
          stageMove: { type: ["object", "null"], additionalProperties: false, required: ["toStage", "quote"], properties: { toStage: { type: "string" }, quote: { type: "string" } } },
        },
      },
    },
    messages: [
      { role: "system", content: "You turn a meeting transcript or a rep's notes after a call into minutes. summary: two or three sentences. minutes: the points discussed, one line each. decisions: only what was actually agreed. actions: each follow-up someone committed to, with who (as said, or null) and in how many days if a time was said (else null). stageMove: only if the text clearly shows the deal moving to one of the later stages listed (a meeting agreed, a proposal asked for, terms accepted); quote the exact words that show it; otherwise null. Use only what the text says: never add a point, a decision, an action or a date that isn't in it." },
      { role: "user", content: [
        meeting ? `<meeting title="${String(meeting.title).replace(/"/g, "'")}" />` : "",
        deal ? `<deal name="${deal.name.replace(/"/g, "'")}" current_stage="${deal.stage}" />` : "",
        later.length ? `<later_stages>\n${later.map((s) => `- ${s.key}: ${s.label}`).join("\n")}\n</later_stages>` : "<later_stages>none</later_stages>",
        `<text>\n${text}\n</text>`,
      ].filter(Boolean).join("\n") },
    ],
  });
  let out: any = {};
  try { out = JSON.parse(contentText((res as any)?.choices?.[0]?.message?.content)); } catch { throw new Error("The notes couldn't be read. Try again."); }
  const lines = (v: unknown, n: number) => (Array.isArray(v) ? v : []).map((x) => String(x ?? "").trim()).filter(Boolean).slice(0, n).map((x) => x.slice(0, 500));
  const actions: MinutesAction[] = (Array.isArray(out.actions) ? out.actions : [])
    .map((a: any) => ({
      title: String(a?.title ?? "").trim().slice(0, 240),
      owner: a?.owner ? String(a.owner).slice(0, 120) : null,
      dueInDays: Number.isInteger(a?.dueInDays) && a.dueInDays >= 0 && a.dueInDays <= 365 ? a.dueInDays : null,
    }))
    .filter((a: MinutesAction) => a.title)
    .slice(0, 20);
  const sm = out.stageMove;
  const stage = sm && later.find((s) => s.key === sm.toStage);
  return {
    summary: String(out.summary ?? "").trim().slice(0, 2000),
    minutes: lines(out.minutes, 30),
    decisions: lines(out.decisions, 20),
    actions,
    stageMove: stage && quoteIsIn(String(sm.quote ?? ""), text) ? { toStage: stage.key, label: stage.label, quote: String(sm.quote).slice(0, 500) } : null,
  };
}

/** Save what came back ticked. */
export async function saveMinutes(db: Db, workspaceId: number, actor: { userId: number; name: string | null }, args: {
  opportunityId?: number | null; meetingId?: number | null; transcript?: string | null;
  summary: string; minutes: string[]; decisions: string[];
  actions: Array<{ title: string; dueInDays: number | null }>;
  stageMove: { toStage: string } | null;
}): Promise<{ activityId: number | null; taskIds: number[]; stageChanged: boolean }> {
  const { meeting, deal, later } = await debriefContext(db, workspaceId, args);
  const relatedType = deal ? "opportunity" : meeting?.relatedType ?? null;
  const relatedId = deal ? deal.id : meeting?.relatedId ?? null;
  const body = [
    args.summary.trim(),
    args.minutes.length ? `Minutes\n${args.minutes.map((m) => `- ${m}`).join("\n")}` : "",
    args.decisions.length ? `Decisions\n${args.decisions.map((d) => `- ${d}`).join("\n")}` : "",
    args.actions.length ? `Actions\n${args.actions.map((a) => `- ${a.title}`).join("\n")}` : "",
  ].filter(Boolean).join("\n\n");
  let activityId: number | null = null;
  if (relatedType && relatedId && body) {
    const r = await db.insert(activities).values({
      workspaceId, type: "meeting", relatedType, relatedId, actorUserId: actor.userId, occurredAt: meeting?.scheduledAt ?? new Date(),
      subject: meeting ? minutesSubject(meeting.title) : "Call debrief", body,
    } as never);
    activityId = insertIdOf(r) || null;
  }
  const taskIds: number[] = [];
  for (const a of args.actions) {
    const r = await db.insert(tasks).values({
      workspaceId, title: a.title.slice(0, 240), type: "follow_up", status: "open", priority: "normal", source: "ai",
      ownerUserId: actor.userId, dueAt: a.dueInDays != null ? new Date(Date.now() + a.dueInDays * DAY) : null,
      ...(relatedType && relatedId ? { relatedType, relatedId } : {}),
      description: meeting ? `From the minutes of "${meeting.title}".` : "From a call debrief.",
    } as never);
    const id = insertIdOf(r);
    if (id) taskIds.push(id);
  }
  if (meeting) {
    await db.update(meetings).set({
      minutes: { summary: args.summary, minutes: args.minutes, decisions: args.decisions, actions: args.actions.map((a) => a.title), savedAt: new Date().toISOString(), savedBy: actor.userId },
      ...(args.transcript ? { transcript: args.transcript.slice(0, 500_000) } : {}),
    } as never).where(and(eq(meetings.id, meeting.id), eq(meetings.workspaceId, workspaceId)));
  }
  let stageChanged = false;
  if (args.stageMove && deal) {
    if (!later.some((s) => s.key === args.stageMove!.toStage)) throw new Error("That stage is not ahead of the deal's current one.");
    const r = await changeOpportunityStage(db, {
      workspaceId, opportunityId: deal.id, toStage: args.stageMove.toStage, actorUserId: actor.userId, actorName: actor.name, source: "debrief",
      note: meeting ? `From the minutes of "${meeting.title}"` : "From a call debrief",
    });
    stageChanged = r.changed;
  }
  return { activityId, taskIds, stageChanged };
}

/** A follow-up email from saved or ticked minutes. Saved nowhere and sent by no one. */
export function followUpPrompt(args: { summary: string; decisions: string[]; actions: string[]; meetingTitle: string | null }): string {
  return [
    args.meetingTitle ? `<meeting title="${args.meetingTitle.replace(/"/g, "'")}" />` : "",
    `<summary>${args.summary}</summary>`,
    args.decisions.length ? `<decisions>\n${args.decisions.map((d) => `- ${d}`).join("\n")}\n</decisions>` : "",
    args.actions.length ? `<actions>\n${args.actions.map((a) => `- ${a}`).join("\n")}\n</actions>` : "",
  ].filter(Boolean).join("\n");
}
