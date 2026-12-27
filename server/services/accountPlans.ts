/**
 * Account plans (MissionForge review section 4, step 6): a plan per company,
 * generated from what Velocity holds (the company, its people, deals,
 * activities, meeting minutes, proposals, agreements and relationship
 * health), with each fact tagged public (fine to show the client) or
 * internal, and actions a person can turn into tasks. The plan is a draft
 * the team edits; Generate again replaces it only when asked.
 */
import { and, desc, eq, inArray } from "drizzle-orm";
import {
  accountPlans, accounts, activities, agreements, contacts, meetings, opportunities, proposals, tasks,
} from "../../drizzle/schema";
import type { getDb } from "../db";
import { contentText, invokeLLM } from "../_core/llm";
import { insertIdOf } from "../_core/insertId";
import { researchUseForRecipient } from "./research/recipient";
import { healthForAccounts } from "./relationshipHealth";
import { notDismissed } from "./meetingStanding";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

export type PlanFact = { text: string; visibility: "public" | "internal" };
export type PlanAction = { title: string; dueInDays: number | null; taskId: number | null };
export type PlanStakeholder = { name: string; role: string; stance: string };
export type AccountPlanContent = {
  summary: string;
  objectives: string[];
  stakeholders: PlanStakeholder[];
  facts: PlanFact[];
  risks: string[];
  actions: PlanAction[];
};

const clip = (s: unknown, n: number) => String(s ?? "").trim().slice(0, n);
const q = (v: unknown) => String(v ?? "").replace(/"/g, "'");

/** A stored plan's content, made safe to render whatever the column holds. */
export function planContentOf(v: unknown): AccountPlanContent {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const strs = (x: unknown, max: number) => (Array.isArray(x) ? x : []).map((s) => clip(s, 400)).filter(Boolean).slice(0, max);
  return {
    summary: clip(o.summary, 2000),
    objectives: strs(o.objectives, 10),
    stakeholders: (Array.isArray(o.stakeholders) ? o.stakeholders : []).slice(0, 15).map((s: any) => ({ name: clip(s?.name, 120), role: clip(s?.role, 120), stance: clip(s?.stance, 200) })).filter((s) => s.name),
    facts: (Array.isArray(o.facts) ? o.facts : []).slice(0, 30).map((f: any) => ({ text: clip(f?.text, 400), visibility: f?.visibility === "public" ? "public" as const : "internal" as const })).filter((f) => f.text),
    risks: strs(o.risks, 10),
    actions: (Array.isArray(o.actions) ? o.actions : []).slice(0, 15).map((a: any) => ({
      title: clip(a?.title, 240),
      dueInDays: Number.isInteger(a?.dueInDays) && a.dueInDays >= 0 && a.dueInDays <= 365 ? a.dueInDays : null,
      taskId: Number.isInteger(a?.taskId) ? a.taskId : null,
    })).filter((a) => a.title),
  };
}

/** What the plan is written from, as tagged blocks. */
async function planContext(db: Db, workspaceId: number, accountId: number): Promise<{ name: string; text: string }> {
  const [acct] = await db.select().from(accounts).where(and(eq(accounts.id, accountId), eq(accounts.workspaceId, workspaceId))).limit(1);
  if (!acct) throw new Error("Company not found");
  const people = await db.select().from(contacts).where(and(eq(contacts.accountId, accountId), eq(contacts.workspaceId, workspaceId))).limit(25);
  const deals = await db.select().from(opportunities).where(and(eq(opportunities.accountId, accountId), eq(opportunities.workspaceId, workspaceId))).limit(15);
  const dealIds = deals.map((d) => d.id);
  const peopleIds = people.map((p) => p.id);
  const acts = (await db.select().from(activities).where(and(eq(activities.workspaceId, workspaceId), eq(activities.relatedType, "account"), eq(activities.relatedId, accountId))).orderBy(desc(activities.createdAt)).limit(15))
    .concat(dealIds.length ? await db.select().from(activities).where(and(eq(activities.workspaceId, workspaceId), eq(activities.relatedType, "opportunity"), inArray(activities.relatedId, dealIds))).orderBy(desc(activities.createdAt)).limit(15) : []);
  const mtgs = (dealIds.length || peopleIds.length)
    ? (await db.select({ title: meetings.title, scheduledAt: meetings.scheduledAt, minutes: meetings.minutes, relatedType: meetings.relatedType, relatedId: meetings.relatedId }).from(meetings)
        .where(and(eq(meetings.workspaceId, workspaceId), notDismissed())).orderBy(desc(meetings.scheduledAt)).limit(200))
        .filter((m) => (m.relatedType === "opportunity" && dealIds.includes(m.relatedId ?? -1)) || (m.relatedType === "contact" && peopleIds.includes(m.relatedId ?? -1)) || (m.relatedType === "account" && m.relatedId === accountId))
        .slice(0, 8)
    : [];
  const props = await db.select({ title: proposals.title, status: proposals.status, budget: proposals.budget, outcomeReason: proposals.outcomeReason }).from(proposals)
    .where(and(eq(proposals.workspaceId, workspaceId), eq(proposals.accountId, accountId))).limit(10);
  const agrs = await db.select({ title: agreements.title, kind: agreements.kind, status: agreements.status, endDate: agreements.endDate }).from(agreements)
    .where(and(eq(agreements.workspaceId, workspaceId), eq(agreements.accountId, accountId))).limit(10);
  const [health] = await healthForAccounts(db, workspaceId, [accountId]).catch(() => []);
  const block = (tag: string, body: string) => (body.trim() ? `<${tag}>\n${body.trim()}\n</${tag}>` : "");
  const text = [
    `<company name="${q(acct.name)}" industry="${q((acct as any).industry ?? "")}" website="${q((acct as any).domain ?? (acct as any).website ?? "")}" />`,
    block("description", clip((acct as any).description, 1500)),
    block("people", people.map((p) => `- ${clip(`${p.firstName ?? ""} ${p.lastName ?? ""}`, 120)}${(p as any).title ? `, ${clip((p as any).title, 120)}` : ""}`).join("\n")),
    block("deals", deals.map((d) => `- ${clip(d.name, 160)}: stage ${d.stage}${(d as any).value ? `, value ${(d as any).value}` : ""}${(d as any).nextStep ? `, next step: ${clip((d as any).nextStep, 200)}` : ""}`).join("\n")),
    block("recent_activity", acts.slice(0, 20).map((a) => `- ${a.createdAt ? new Date(a.createdAt).toISOString().slice(0, 10) : ""} ${a.type}: ${clip(a.subject, 160)}${a.body ? ` (${clip(a.body, 240)})` : ""}`).join("\n")),
    block("meeting_minutes", mtgs.map((m) => {
      const mm = (m.minutes ?? {}) as { summary?: string; decisions?: string[] };
      return `- ${clip(m.title, 160)}${m.scheduledAt ? ` (${new Date(m.scheduledAt).toISOString().slice(0, 10)})` : ""}${mm.summary ? `: ${clip(mm.summary, 500)}` : ""}${mm.decisions?.length ? ` Decisions: ${mm.decisions.slice(0, 5).map((d) => clip(d, 160)).join("; ")}` : ""}`;
    }).join("\n")),
    block("proposals", props.map((p) => `- ${clip(p.title, 160)}: ${p.status}${p.budget ? `, ${p.budget}` : ""}${p.outcomeReason ? `, reason ${p.outcomeReason}` : ""}`).join("\n")),
    block("agreements", agrs.map((a) => `- ${clip(a.title, 160)} (${a.kind}): ${a.status}${a.endDate ? `, ends ${new Date(a.endDate).toISOString().slice(0, 10)}` : ""}`).join("\n")),
    health ? `<relationship_health score="${health.score}" band="${health.band}">${clip(health.nextStep, 200)}</relationship_health>` : "",
  ].filter(Boolean).join("\n\n");
  return { name: acct.name, text };
}

/** Generate the plan from the records and store it (replacing the last one). */
export async function generateAccountPlan(db: Db, workspaceId: number, userId: number, accountId: number): Promise<AccountPlanContent> {
  const ctx = await planContext(db, workspaceId, accountId);
  const res = await invokeLLM({
    task: "documents",
    workspaceId,
    research: await researchUseForRecipient(workspaceId, "research", { accountId }, []).catch(() => undefined),
    max_tokens: 3000,
    outputSchema: {
      name: "account_plan",
      schema: {
        type: "object", additionalProperties: false, required: ["summary", "objectives", "stakeholders", "facts", "risks", "actions"],
        properties: {
          summary: { type: "string" },
          objectives: { type: "array", items: { type: "string" } },
          stakeholders: { type: "array", items: { type: "object", additionalProperties: false, required: ["name", "role", "stance"], properties: { name: { type: "string" }, role: { type: "string" }, stance: { type: "string" } } } },
          facts: { type: "array", items: { type: "object", additionalProperties: false, required: ["text", "visibility"], properties: { text: { type: "string" }, visibility: { type: "string", enum: ["public", "internal"] } } } },
          risks: { type: "array", items: { type: "string" } },
          actions: { type: "array", items: { type: "object", additionalProperties: false, required: ["title", "dueInDays"], properties: { title: { type: "string" }, dueInDays: { type: ["integer", "null"] } } } },
        },
      },
    } as never,
    messages: [
      { role: "system", content: "You write an account plan for a sales team from the records given. summary: where the relationship stands, in 3-4 sentences. objectives: up to 5 for the next quarter. stakeholders: the people given, with their role and what we know of their stance (or \"unknown\"). facts: up to 15 things worth knowing, each tagged public (something the client would recognise and be comfortable seeing: their goals, what we are doing for them, agreed dates) or internal (our view: deal values, risks, stance, strategy). risks: up to 5. actions: up to 8 concrete next steps, each with a due date in days from today (or null). Use only what the records say; never invent a person, a number or an event." },
      { role: "user", content: ctx.text },
    ],
  });
  let parsed: unknown;
  try { parsed = JSON.parse(contentText((res as { choices?: Array<{ message?: { content?: unknown } }> })?.choices?.[0]?.message?.content as never)); } catch { throw new Error("The plan couldn't be read. Try again."); }
  const content = planContentOf(parsed);
  if (!content.summary && !content.actions.length) throw new Error("The plan came back empty. Try again.");
  await savePlan(db, workspaceId, userId, accountId, content, true);
  return content;
}

/** Store a plan (one per company). */
export async function savePlan(db: Db, workspaceId: number, userId: number, accountId: number, content: AccountPlanContent, generated = false): Promise<void> {
  const set = { content, updatedBy: userId, ...(generated ? { generatedAt: new Date() } : {}) };
  const [row] = await db.select({ id: accountPlans.id }).from(accountPlans).where(and(eq(accountPlans.workspaceId, workspaceId), eq(accountPlans.accountId, accountId))).limit(1);
  if (row) await db.update(accountPlans).set(set as never).where(and(eq(accountPlans.id, row.id), eq(accountPlans.workspaceId, workspaceId)));
  else await db.insert(accountPlans).values({ workspaceId, accountId, ...set } as never);
}

/** Turn the plan's actions at these positions into tasks on the company, once each. */
export async function actionsToTasks(db: Db, workspaceId: number, userId: number, accountId: number, indexes: number[], now = Date.now()): Promise<number> {
  const [row] = await db.select().from(accountPlans).where(and(eq(accountPlans.workspaceId, workspaceId), eq(accountPlans.accountId, accountId))).limit(1);
  if (!row) throw new Error("This company has no plan yet.");
  const content = planContentOf(row.content);
  let made = 0;
  for (const i of [...new Set(indexes)]) {
    const a = content.actions[i];
    if (!a || a.taskId) continue;
    const r = await db.insert(tasks).values({
      workspaceId, title: a.title, type: "follow_up", priority: "normal", status: "open", ownerUserId: userId,
      relatedType: "account", relatedId: accountId, source: "ai", autoSource: "account_plan",
      dueAt: a.dueInDays != null ? new Date(now + a.dueInDays * 86_400_000) : null,
    } as never);
    a.taskId = insertIdOf(r) || null;
    if (a.taskId) made++;
  }
  if (made) await db.update(accountPlans).set({ content } as never).where(and(eq(accountPlans.id, row.id), eq(accountPlans.workspaceId, workspaceId)));
  return made;
}
