/**
 * aiFeatures.ts — AI capability gap router (Migration 0050)
 *
 * Procedures:
 *   cs.scoreChurnRisk         — AI churn-risk score for a customer
 *   cs.bulkScoreChurnRisk     — Score all customers in workspace
 *   leads.suggestNextAction   — AI next-action suggestion for a lead
 *   contacts.scoreRelStrength — AI relationship strength for a contact
 *   quotes.suggestPricing     — AI pricing recommendation for a quote
 *   workflows.generateSuggestions — AI workflow suggestions
 *   workflows.dismissSuggestion   — Dismiss a suggestion
 *   workflows.applySuggestion     — Apply suggestion → create workflow rule
 *   forecast.generateCommentary   — AI forecast narrative
 *   forecast.getCommentary        — Get latest commentary for period
 *   mailbox.triageThread          — AI triage label for an email thread
 *   mailbox.bulkTriage            — Triage multiple threads at once
 *   mailbox.getTriageLabels       — Get stored triage labels for account
 */

import { TRPCError } from "@trpc/server";
import { and, desc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { daysUntilContractEnd, renewalStageFor } from "@shared/renewalStage";
import { LIVE_TRIGGER_IDS, describeTriggerPayloadsForPrompt } from "@shared/workflowTriggers";
import {
  accounts,
  aiWorkflowSuggestions,
  contacts,
  customers,
  forecastAiCommentary,
  leads,
  mailboxAiTriage,
  opportunities,
  quotes,
  quoteLineItems,
  workflowRules,
  workspaceSettings,
  activities,
  emailDrafts,
  aiPipelineJobs,
} from "../../drizzle/schema";
import { getDb } from "../db";
import { assertRowInWorkspace } from "../services/foreignIds";
import { wonStageKeys } from "../_core/stageSemantics";
import { closedIn, closeMonthKey, currentRanges, instantMonthKey, loadMetricDeals, openTotals } from "../services/dealMetrics";
import { getWorkspaceTimezone } from "../services/workspaceTimezone";
import { invokeLLM, contentText } from "../_core/llm";
import { router } from "../_core/trpc";
import { adminWsProcedure, repProcedure, workspaceProcedure } from "../_core/workspace";
import { CHURN_ESTIMATE_PREFIX, healthForPrompt, isUnscored } from "@shared/customerHealth";
import { npsOf } from "@shared/nps";

// ─── Helpers ──────────────────────────────────────────────────────────────────

function churnLabelFromScore(score: number): string {
  if (score >= 75) return "critical";
  if (score >= 50) return "high";
  if (score >= 25) return "medium";
  return "low";
}

function relLabelFromScore(score: number): string {
  if (score >= 75) return "strong";
  if (score >= 50) return "active";
  if (score >= 25) return "warm";
  return "cold";
}

// ─── CS — Churn Risk ──────────────────────────────────────────────────────────

export const csAiRouter = router({
  /** Score churn risk for a single customer using AI */
  scoreChurnRisk: workspaceProcedure
    .input(z.object({ customerId: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const [cust] = await db
        .select()
        .from(customers)
        .where(and(eq(customers.id, input.customerId), eq(customers.workspaceId, ctx.workspace.id)));
      if (!cust) throw new TRPCError({ code: "NOT_FOUND" });

      const [acct] = await db.select().from(accounts).where(eq(accounts.id, cust.accountId));

      // Build renewal context. The day count and the stage come from the SAME
      // helper (2026-09-20) — the stored renewalStage column never moved, so
      // this prompt used to read "Renewal stage: early / Days to renewal: 10"
      // and the model had to pick which half to believe.
      const daysToRenewal = daysUntilContractEnd(cust.contractEnd);
      const renewalStage = renewalStageFor({ current: cust.renewalStage, contractEnd: cust.contractEnd });

      const prompt = `You are a customer success AI. Assess churn risk for this customer and return JSON only.

Customer: ${acct?.name ?? "Unknown"}
ARR: $${Number(cust.arr ?? 0).toLocaleString()}
${healthForPrompt(cust)}
NPS score: ${npsOf(cust) == null ? "never surveyed" : `${npsOf(cust)} (-100 to +100)`}
Renewal stage: ${renewalStage}
Days to renewal: ${daysToRenewal !== null ? daysToRenewal : "unknown"}
Tier: ${cust.tier}

Return JSON: { "churnRiskScore": <0-100>, "rationale": "<one sentence>" }
churnRiskScore: 0=no risk, 100=certain churn. Be calibrated — a healthy customer with good NPS should score <20.`;

      let score = 50;
      let rationale = "Insufficient data for AI assessment.";
      try {
        const res = await invokeLLM({
          task: "scoring",
          messages: [{ role: "user", content: prompt }],
          response_format: { type: "json_object" },
          max_tokens: 120,
        });
        const parsed = JSON.parse(contentText(res.choices?.[0]?.message?.content) || "{}");
        score = Math.max(0, Math.min(100, Math.round(Number(parsed.churnRiskScore ?? 50))));
        rationale = String(parsed.rationale ?? rationale).slice(0, 300);
      } catch {
        // Nobody has scored them, so there is nothing to estimate from.
        if (isUnscored(cust)) throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "The AI couldn't score this customer right now, so nothing was saved. Try again in a minute." });
        // Use heuristic fallback
        score = cust.healthScore < 35 ? 75 : cust.healthScore < 55 ? 45 : 15;
        // The prefix is how the board knows to call this an estimate (R74).
        rationale = `${CHURN_ESTIMATE_PREFIX} health score ${cust.healthScore}/100 (${cust.healthTier}).`;
      }

      const label = churnLabelFromScore(score);
      await db
        .update(customers)
        .set({ churnRiskScore: score, churnRiskLabel: label, churnRiskRationale: rationale, churnRiskScoredAt: new Date() })
        .where(eq(customers.id, cust.id));

      return { customerId: cust.id, churnRiskScore: score, churnRiskLabel: label, rationale };
    }),

  /** Bulk-score all customers in the workspace that haven't been scored in 7 days */
  bulkScoreChurnRisk: adminWsProcedure.mutation(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

    const sevenDaysAgo = new Date(Date.now() - 7 * 86400000);
    const toScore = await db
      .select()
      .from(customers)
      .where(
        and(
          eq(customers.workspaceId, ctx.workspace.id),
          sql`(${customers.churnRiskScoredAt} IS NULL OR ${customers.churnRiskScoredAt} < ${sevenDaysAgo})`,
        ),
      )
      .limit(50);

    let scored = 0;
    for (const cust of toScore) {
      try {
        const [acct] = await db.select().from(accounts).where(eq(accounts.id, cust.accountId));
        const daysToRenewal = daysUntilContractEnd(cust.contractEnd);
        const renewalStage = renewalStageFor({ current: cust.renewalStage, contractEnd: cust.contractEnd });
        const prompt = `Customer success AI. Churn risk JSON only.
Customer: ${acct?.name ?? "Unknown"}, ARR $${Number(cust.arr ?? 0).toLocaleString()}, ${healthForPrompt(cust)}, NPS ${npsOf(cust) ?? "never surveyed"}, renewal stage ${renewalStage}, days to renewal ${daysToRenewal ?? "unknown"}.
Return: { "churnRiskScore": <0-100>, "rationale": "<one sentence>" }`;
        const res = await invokeLLM({ task: "scoring", messages: [{ role: "user", content: prompt }], response_format: { type: "json_object" }, max_tokens: 100 });
        const parsed = JSON.parse(contentText(res.choices?.[0]?.message?.content) || "{}");
        const score = Math.max(0, Math.min(100, Math.round(Number(parsed.churnRiskScore ?? 50))));
        const label = churnLabelFromScore(score);
        await db.update(customers).set({ churnRiskScore: score, churnRiskLabel: label, churnRiskRationale: String(parsed.rationale ?? "").slice(0, 300), churnRiskScoredAt: new Date() }).where(eq(customers.id, cust.id));
        scored++;
      } catch { /* skip individual failures */ }
    }
    return { scored, total: toScore.length };
  }),
});

// ─── Leads — AI Next Action ───────────────────────────────────────────────────

export const leadsAiRouter = router({
  /** Suggest the next best action for a lead */
  suggestNextAction: workspaceProcedure
    .input(z.object({ leadId: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const [lead] = await db
        .select()
        .from(leads)
        .where(and(eq(leads.id, input.leadId), eq(leads.workspaceId, ctx.workspace.id)));
      if (!lead) throw new TRPCError({ code: "NOT_FOUND" });

      // Pull recent activities for this lead
      const recentActivities = await db
        .select({ type: activities.type, subject: activities.subject, createdAt: activities.createdAt })
        .from(activities)
        .where(and(eq(activities.workspaceId, ctx.workspace.id), eq(activities.relatedType, "lead"), eq(activities.relatedId, lead.id)))
        .orderBy(desc(activities.createdAt))
        .limit(5);

      const daysSinceCreated = Math.round((Date.now() - lead.createdAt.getTime()) / 86400000);
      const lastActivity = recentActivities[0];
      const daysSinceActivity = lastActivity
        ? Math.round((Date.now() - lastActivity.createdAt.getTime()) / 86400000)
        : daysSinceCreated;

      const { enquiryForPrompt } = await import("../services/enquiries");
      const asked = await enquiryForPrompt(db, ctx.workspace.id, lead.id);
      const prompt = `You are a sales AI. Suggest the single best next action for this lead. Return JSON only.

Lead: ${lead.firstName} ${lead.lastName}, ${lead.title ?? "unknown title"} at ${lead.company ?? "unknown company"}
Source: ${lead.source ?? "unknown"}
Status: ${lead.status}
Score: ${lead.score}/100 (grade: ${lead.grade ?? "ungraded"})
Days since created: ${daysSinceCreated}
Days since last activity: ${daysSinceActivity}
Recent activities: ${recentActivities.map((a) => `${a.type}: ${a.subject ?? "(no subject)"}`).join("; ") || "none"}
${asked ? `${asked}\n` : ""}
Return: { "action": "call|email|linkedin|wait", "note": "<one sentence explaining why and what to say/do>" }`;

      let action = "email";
      let note = "Send a personalised follow-up email.";
      try {
        const res = await invokeLLM({
          task: "suggestions",
          messages: [{ role: "user", content: prompt }],
          response_format: { type: "json_object" },
          max_tokens: 150,
        });
        const parsed = JSON.parse(contentText(res.choices?.[0]?.message?.content) || "{}");
        const validActions = ["call", "email", "linkedin", "wait"];
        action = validActions.includes(parsed.action) ? parsed.action : "email";
        note = String(parsed.note ?? note).slice(0, 300);
      } catch { /* use defaults */ }

      await db
        .update(leads)
        .set({ aiNextAction: action, aiNextActionNote: note, aiNextActionAt: new Date() })
        .where(eq(leads.id, lead.id));

      return { leadId: lead.id, action, note };
    }),
});

// ─── Contacts — Relationship Strength ────────────────────────────────────────

export const contactsAiRouter = router({
  /** Score relationship strength for a contact */
  scoreRelStrength: workspaceProcedure
    .input(z.object({ contactId: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const [contact] = await db
        .select()
        .from(contacts)
        .where(and(eq(contacts.id, input.contactId), eq(contacts.workspaceId, ctx.workspace.id)));
      if (!contact) throw new TRPCError({ code: "NOT_FOUND" });

      // Pull recent activities
      const own = await db
        .select({ type: activities.type, subject: activities.subject, createdAt: activities.createdAt })
        .from(activities)
        .where(and(eq(activities.workspaceId, ctx.workspace.id), eq(activities.relatedType, "contact"), eq(activities.relatedId, contact.id)))
        .orderBy(desc(activities.createdAt))
        .limit(10);
      // The minutes of a meeting with them may be filed on their deal.
      const { minutesOnTimeline } = await import("../services/meetingDeals");
      const recentActivities = [...own, ...await minutesOnTimeline(db, ctx.workspace.id, "contact", contact.id)]
        .sort((a, b) => +b.createdAt - +a.createdAt).slice(0, 10);

      const totalInteractions = recentActivities.length;
      const lastActivity = recentActivities[0];
      const daysSinceLast = lastActivity
        ? Math.round((Date.now() - lastActivity.createdAt.getTime()) / 86400000)
        : 999;
      const emailCount = recentActivities.filter((a) => a.type === "email").length;
      const meetingCount = recentActivities.filter((a) => a.type === "meeting").length;

      const prompt = `You are a sales AI. Score the relationship strength with this contact. Return JSON only.

Contact: ${contact.firstName} ${contact.lastName}, ${contact.title ?? "unknown title"}
Total recent interactions (last 10): ${totalInteractions}
Emails: ${emailCount}, Meetings: ${meetingCount}
Days since last interaction: ${daysSinceLast}

Return: { "relStrengthScore": <0-100>, "label": "cold|warm|active|strong" }
0=no relationship, 100=very strong. cold=0-24, warm=25-49, active=50-74, strong=75-100.`;

      let score = 0;
      let label = "cold";
      try {
        const res = await invokeLLM({
          task: "scoring",
          messages: [{ role: "user", content: prompt }],
          response_format: { type: "json_object" },
          max_tokens: 80,
        });
        const parsed = JSON.parse(contentText(res.choices?.[0]?.message?.content) || "{}");
        score = Math.max(0, Math.min(100, Math.round(Number(parsed.relStrengthScore ?? 0))));
        const validLabels = ["cold", "warm", "active", "strong"];
        label = validLabels.includes(parsed.label) ? parsed.label : relLabelFromScore(score);
      } catch {
        // Heuristic fallback
        score = Math.min(100, totalInteractions * 8 + (daysSinceLast < 14 ? 20 : daysSinceLast < 30 ? 10 : 0));
        label = relLabelFromScore(score);
      }

      await db
        .update(contacts)
        .set({ relStrengthScore: score, relStrengthLabel: label, relStrengthAt: new Date() })
        .where(eq(contacts.id, contact.id));

      return { contactId: contact.id, relStrengthScore: score, relStrengthLabel: label };
    }),
});

// ─── Quotes — AI Pricing ──────────────────────────────────────────────────────

export const quotesAiRouter = router({
  /** Generate AI pricing recommendation for a quote */
  suggestPricing: workspaceProcedure
    .input(z.object({ quoteId: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const [quote] = await db
        .select()
        .from(quotes)
        .where(and(eq(quotes.id, input.quoteId), eq(quotes.workspaceId, ctx.workspace.id)));
      if (!quote) throw new TRPCError({ code: "NOT_FOUND" });

      const lineItems = await db
        .select()
        .from(quoteLineItems)
        .where(eq(quoteLineItems.quoteId, quote.id));

      const totalValue = lineItems.reduce((s, li) => s + Number(li.lineTotal ?? 0), 0);
      const avgDiscount = lineItems.length > 0
        ? lineItems.reduce((s, li) => s + Number(li.discountPct ?? 0), 0) / lineItems.length
        : 0;

      // Get comparable won deals for this workspace
      const wonDeals = await db
        .select({ value: opportunities.value, winProb: opportunities.winProb })
        .from(opportunities)
        .where(and(eq(opportunities.workspaceId, ctx.workspace.id), inArray(opportunities.stage, await wonStageKeys(db, ctx.workspace.id))))
        .orderBy(desc(opportunities.updatedAt))
        .limit(20);

      const avgWonValue = wonDeals.length > 0
        ? wonDeals.reduce((s, d) => s + Number(d.value ?? 0), 0) / wonDeals.length
        : totalValue;

      const prompt = `You are a sales pricing AI. Recommend a price range and max discount for this quote. Return JSON only.

Quote total: $${totalValue.toFixed(2)}
Average discount applied so far: ${avgDiscount.toFixed(1)}%
Line items: ${lineItems.map((li) => `${li.name} x${li.quantity} @ $${li.unitPrice}`).join("; ")}
Average won deal value in this workspace: $${avgWonValue.toFixed(2)}
Number of comparable won deals: ${wonDeals.length}

Return: { "priceMin": <number>, "priceMax": <number>, "discountCeil": <0-50 percent>, "rationale": "<one sentence>" }
priceMin/priceMax should bracket the recommended selling range. discountCeil is the max discount you'd recommend giving.`;

      let priceMin = totalValue * 0.9;
      let priceMax = totalValue * 1.1;
      let discountCeil = 15;
      let rationale = "Based on quote value and comparable deals.";

      try {
        const res = await invokeLLM({
          task: "suggestions",
          messages: [{ role: "user", content: prompt }],
          response_format: { type: "json_object" },
          max_tokens: 150,
        });
        const parsed = JSON.parse(contentText(res.choices?.[0]?.message?.content) || "{}");
        priceMin = Math.max(0, Number(parsed.priceMin ?? priceMin));
        priceMax = Math.max(priceMin, Number(parsed.priceMax ?? priceMax));
        discountCeil = Math.max(0, Math.min(50, Number(parsed.discountCeil ?? discountCeil)));
        rationale = String(parsed.rationale ?? rationale).slice(0, 300);
      } catch { /* use defaults */ }

      await db
        .update(quotes)
        .set({
          aiPriceMin: String(priceMin.toFixed(2)),
          aiPriceMax: String(priceMax.toFixed(2)),
          aiDiscountCeil: String(discountCeil.toFixed(2)),
          aiPriceRationale: rationale,
          aiPriceScoredAt: new Date(),
        })
        .where(eq(quotes.id, quote.id));

      return { quoteId: quote.id, priceMin, priceMax, discountCeil, rationale };
    }),
});

// ─── Workflows — AI Suggestions ───────────────────────────────────────────────

export const workflowsAiRouter = router({
  /** Generate AI workflow suggestions based on workspace activity patterns */
  generateSuggestions: adminWsProcedure.mutation(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

    // Gather context: existing rules, recent runs, deal counts
    const existingRules = await db
      .select({ name: workflowRules.name, triggerType: workflowRules.triggerType, fireCount: workflowRules.fireCount })
      .from(workflowRules)
      .where(eq(workflowRules.workspaceId, ctx.workspace.id))
      .limit(20);

    const oppCounts = await db
      .select({ stage: opportunities.stage, count: sql<number>`COUNT(*)` })
      .from(opportunities)
      .where(eq(opportunities.workspaceId, ctx.workspace.id))
      .groupBy(opportunities.stage);

    const prompt = `You are a sales automation AI. Suggest 3 useful workflow automation rules for this sales team that will help book more sales meetings with limited manual work.

Existing workflow rules: ${existingRules.map((r) => `"${r.name}" (trigger: ${r.triggerType}, fired ${r.fireCount}x)`).join("; ") || "none"}
Pipeline stage counts: ${oppCounts.map((o) => `${o.stage}: ${o.count}`).join(", ")}

Rules are trigger → conditions → actions. Only use these VALID values (anything else is ignored by the engine):
- triggerType: one of these (anything else is ignored), each with the payload its conditions can read — the same declaration the rule editor offers (F46):
${describeTriggerPayloadsForPrompt()}
- conditions: array of { "field": <a payload field>, "op": "eq|neq|gt|gte|lt|lte|contains|in", "value": <value> }. Empty array = always. For "in", pass an array of values.
- actions[].type: "create_task" (params: title, priority:"low|normal|high|urgent", dueInDays, type:"follow_up|call|manual_email"), "notify" (params: title, message), "post_slack" (params: message), "notify_teams" (params: message), "webhook" (params: url).

Make the 3 suggestions distinct from existing rules and target real meeting-booking pain points (e.g. re-engage on a job change, alert an owner when a deal reaches negotiation, task a rep on a new inbound lead).`;

    let suggestions: Array<{
      title: string; description: string; triggerType: string;
      triggerConfig: object; conditions: object[]; actions: object[];
    }> = [];

    try {
      // outputSchema (NOT response_format) — response_format json_object returns
      // PROSE for Anthropic, so JSON.parse threw and this silently produced 0
      // suggestions. Force a real JSON schema and parse the content.
      const res = await invokeLLM({
        task: "suggestions",
        messages: [{ role: "user", content: prompt }],
        outputSchema: {
          name: "workflow_suggestions",
          schema: {
            type: "object",
            properties: {
              suggestions: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    title: { type: "string" },
                    description: { type: "string" },
                    triggerType: { type: "string", enum: [...LIVE_TRIGGER_IDS] },
                    triggerConfig: { type: "object", additionalProperties: true },
                    conditions: { type: "array", items: { type: "object", additionalProperties: true } },
                    actions: { type: "array", items: { type: "object", additionalProperties: true } },
                  },
                  required: ["title", "description", "triggerType", "actions"],
                },
              },
            },
            required: ["suggestions"],
          },
        },
        max_tokens: 900,
        workspaceId: ctx.workspace.id,
      });
      const content = contentText(res.choices?.[0]?.message?.content) || "{}";
      // Handle both array and {suggestions: [...]} shapes
      const parsed = JSON.parse(content);
      const arr = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.suggestions) ? parsed.suggestions : []);
      suggestions = arr.slice(0, 3);
    } catch (e) {
      console.error("[workflowsAi] suggestion generation failed:", (e as Error).message);
    }

    if (suggestions.length === 0) return { created: 0 };

    // Dismiss old undismissed suggestions before inserting new ones
    await db
      .update(aiWorkflowSuggestions)
      .set({ dismissed: true })
      .where(and(eq(aiWorkflowSuggestions.workspaceId, ctx.workspace.id), eq(aiWorkflowSuggestions.dismissed, false)));

    for (const s of suggestions) {
      await db.insert(aiWorkflowSuggestions).values({
        workspaceId: ctx.workspace.id,
        title: String(s.title ?? "Untitled suggestion").slice(0, 200),
        description: String(s.description ?? "").slice(0, 500),
        triggerType: String(s.triggerType ?? "record_created").slice(0, 60),
        triggerConfig: s.triggerConfig ?? {},
        conditions: s.conditions ?? [],
        actions: s.actions ?? [],
      });
    }

    return { created: suggestions.length };
  }),

  /** List active (non-dismissed) suggestions */
  listSuggestions: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return [];
    return db
      .select()
      .from(aiWorkflowSuggestions)
      .where(and(eq(aiWorkflowSuggestions.workspaceId, ctx.workspace.id), eq(aiWorkflowSuggestions.dismissed, false)))
      .orderBy(desc(aiWorkflowSuggestions.generatedAt));
  }),

  /** Dismiss a suggestion */
  dismissSuggestion: workspaceProcedure
    .input(z.object({ id: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      await db
        .update(aiWorkflowSuggestions)
        .set({ dismissed: true })
        .where(and(eq(aiWorkflowSuggestions.id, input.id), eq(aiWorkflowSuggestions.workspaceId, ctx.workspace.id)));
      return { ok: true };
    }),

  /** Apply a suggestion — creates a workflow rule and marks suggestion as applied */
  applySuggestion: adminWsProcedure
    .input(z.object({ id: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const [sug] = await db
        .select()
        .from(aiWorkflowSuggestions)
        .where(and(eq(aiWorkflowSuggestions.id, input.id), eq(aiWorkflowSuggestions.workspaceId, ctx.workspace.id)));
      if (!sug) throw new TRPCError({ code: "NOT_FOUND" });

      /**
       * Only triggers something actually DISPATCHES. The old list here accepted
       * nps_submitted, field_equals and schedule, none of which any code fires,
       * so an accepted suggestion could save cleanly and never run — and then
       * be greyed out as dead on the page that created it. Anything not live
       * falls back to record_created rather than being stored as a rule that
       * cannot happen.
       */
      const ruleId = await applySuggestionRow(db, ctx.workspace.id, sug);
      return { ruleId };
    }),

  /**
   * Apply every open suggestion (owner ask 2026-09-08: "approve all" on
   * every approvals screen). Same helper as applying one, so the live-trigger
   * fallback and the applied-rule link are identical; one failure never
   * blocks the rest.
   */
  applyAllSuggestions: adminWsProcedure.mutation(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const open = await db
      .select()
      .from(aiWorkflowSuggestions)
      .where(and(eq(aiWorkflowSuggestions.workspaceId, ctx.workspace.id), eq(aiWorkflowSuggestions.dismissed, false)))
      .orderBy(desc(aiWorkflowSuggestions.generatedAt))
      .limit(50);
    const ruleIds: number[] = [];
    const failed: Array<{ id: number; detail: string }> = [];
    for (const sug of open) {
      try { ruleIds.push(await applySuggestionRow(db, ctx.workspace.id, sug)); }
      catch (e) { failed.push({ id: sug.id, detail: (e as Error).message }); }
    }
    return { applied: ruleIds.length, ruleIds, failed };
  }),
});

/**
 * One suggestion → one workflow rule, switched OFF (G61, and G19: a
 * suggestion's actions can name a webhook URL nobody chose), suggestion
 * marked applied.
 * Shared by applySuggestion and applyAllSuggestions so the two can never
 * drift (the live-trigger fallback below is the kind of rule that drifts).
 */
async function applySuggestionRow(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  workspaceId: number,
  sug: typeof aiWorkflowSuggestions.$inferSelect,
): Promise<number> {
  const triggerType = (LIVE_TRIGGER_IDS as readonly string[]).includes(sug.triggerType)
    ? (sug.triggerType as (typeof LIVE_TRIGGER_IDS)[number])
    : "record_created";

  /**
   * Stamp the entity the model left out. record_created / record_updated now
   * cover leads, contacts and opportunities, and the generator frequently omits
   * `entity` — an unscoped rule would fire on all three. "lead" matches the
   * engine's own read-time default, so an AI rule behaves exactly like the
   * hand-built one it is imitating (2026-09-20).
   */
  const triggerConfig = (sug.triggerConfig ?? {}) as Record<string, unknown>;
  if ((triggerType === "record_created" || triggerType === "record_updated") && !triggerConfig.entity) {
    triggerConfig.entity = "lead";
  }

  const [newRule] = await db.insert(workflowRules).values({
    workspaceId,
    name: sug.title,
    description: sug.description,
    triggerType,
    triggerConfig: triggerConfig as object,
    conditions: sug.conditions as object,
    actions: sug.actions as object,
    // Off until someone reviews it (G61): "Apply all" used to put every
    // generated rule live at once, actions and all.
    enabled: false,
  }).$returningId();

  await db
    .update(aiWorkflowSuggestions)
    .set({ dismissed: true, appliedRuleId: newRule.id })
    .where(eq(aiWorkflowSuggestions.id, sug.id));

  return newRule.id;
}

// ─── Forecast — AI Commentary ─────────────────────────────────────────────────

export const forecastAiRouter = router({
  /**
   * Generate AI forecast commentary for the current period.
   *
   * Audit 2026-10-20, Phase 2 (R19): the numbers fed to the model summed EVERY
   * deal — won and lost ones too — into "Total pipeline", so the narrative
   * described a pipeline that did not exist; and a failed model call saved
   * "Unable to generate commentary" over the last good one. The figures now
   * come from services/dealMetrics (the same open pipeline the Forecast tab
   * shows), the month is the workspace's, and nothing is saved unless the
   * model returned commentary.
   */
  generateCommentary: workspaceProcedure.mutation(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

    const tz = await getWorkspaceTimezone(ctx.workspace.id);
    const periodLabel = commentaryPeriodLabel(tz);
    const ranges = currentRanges(tz);

    const deals = await loadMetricDeals(db, ctx.workspace.id);
    const open = deals.filter((d) => d.status === "open");
    const totals = openTotals(open);
    const closingThisMonth = open.filter((d) => closeMonthKey(d) === periodLabel);
    const closingValue = openTotals(closingThisMonth).value;
    const wonThisMonth = closedIn(deals, "won", ranges.month);
    const stageCounts = open.reduce((acc, o) => { acc[o.stage] = (acc[o.stage] ?? 0) + 1; return acc; }, {} as Record<string, number>);
    const atRisk = open.filter((o) => o.winProb < 30 && o.valueCents > 0).length;

    const prompt = `You are a sales analytics AI. Write a concise forecast commentary for this month. Return JSON only.

Period: ${periodLabel}
Open pipeline value: $${totals.value.toLocaleString()} across ${totals.count} open deals
Weighted forecast (open deals): $${Math.round(totals.weighted).toLocaleString()}
Open deals expected to close this month: ${closingThisMonth.length} worth $${closingValue.toLocaleString()}
Won so far this month: ${wonThisMonth.count} deals worth $${wonThisMonth.value.toLocaleString()}
At-risk open deals (win prob <30%): ${atRisk}
Open deals by stage: ${Object.entries(stageCounts).map(([s, c]) => `${s}: ${c}`).join(", ") || "none"}

Return: {
  "commentary": "<2-3 sentence narrative suitable for a sales manager — include specific numbers, key risks, and one recommended action>",
  "highlights": [
    { "label": "<metric name>", "value": "<formatted value>", "sentiment": "positive|neutral|negative" }
  ]
}
Include 3-4 highlights covering the most important metrics.`;

    let commentary = "";
    let highlights: Array<{ label: string; value: string; sentiment: string }> = [];
    try {
      const res = await invokeLLM({
        task: "suggestions",
        messages: [{ role: "user", content: prompt }],
        response_format: { type: "json_object" },
        max_tokens: 400,
      });
      const parsed = JSON.parse(String(res.choices?.[0]?.message?.content ?? "{}"));
      commentary = String(parsed.commentary ?? "").trim().slice(0, 1000);
      highlights = Array.isArray(parsed.highlights) ? parsed.highlights.slice(0, 6) : [];
    } catch (e) {
      console.warn("[forecastAi] commentary generation failed:", e);
    }
    // Keep the last good commentary rather than replace it with an apology.
    if (!commentary) {
      throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "The AI could not write commentary just now. The last commentary is unchanged — try again in a minute." });
    }

    // Upsert: delete old for this period, insert new
    await db
      .delete(forecastAiCommentary)
      .where(and(eq(forecastAiCommentary.workspaceId, ctx.workspace.id), eq(forecastAiCommentary.periodLabel, periodLabel)));

    await db.insert(forecastAiCommentary).values({
      workspaceId: ctx.workspace.id,
      periodLabel,
      commentary,
      highlights,
    });

    return { periodLabel, commentary, highlights };
  }),

  /** Get the latest commentary for the current period */
  getCommentary: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return null;
    const periodLabel = commentaryPeriodLabel(await getWorkspaceTimezone(ctx.workspace.id));
    const [row] = await db
      .select()
      .from(forecastAiCommentary)
      .where(and(eq(forecastAiCommentary.workspaceId, ctx.workspace.id), eq(forecastAiCommentary.periodLabel, periodLabel)))
      .orderBy(desc(forecastAiCommentary.generatedAt))
      .limit(1);
    return row ?? null;
  }),
});

/** "YYYY-MM" of the workspace's current month — the key commentary is saved and read under. */
function commentaryPeriodLabel(tz: string): string {
  return instantMonthKey(tz, new Date());
}

// ─── Mailbox — AI Triage ──────────────────────────────────────────────────────

const TRIAGE_LABELS = ["urgent", "follow_up", "fyi", "no_action"] as const;
type TriageLabel = typeof TRIAGE_LABELS[number];

export const mailboxAiRouter = router({
  /** Triage a single email thread */
  triageThread: workspaceProcedure
    .input(z.object({
      accountId: z.number().int(),
      threadId: z.string(),
      subject: z.string(),
      snippet: z.string(),
      fromEmail: z.string(),
      fromName: z.string().optional(),
      bodyPreview: z.string().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      // A mailbox of this workspace (audit 2026-10-20, X1.1), checked before
      // any AI is spent.
      await assertRowInWorkspace(db, "sending account", input.accountId, ctx.workspace.id);

      const prompt = `You are an email triage AI for a sales rep. Classify this email thread. Return JSON only.

From: ${input.fromName ?? input.fromEmail} <${input.fromEmail}>
Subject: ${input.subject}
Preview: ${(input.bodyPreview ?? input.snippet).slice(0, 400)}

Classify as one of: urgent, follow_up, fyi, no_action
- urgent: needs immediate response (prospect reply, complaint, time-sensitive request)
- follow_up: needs a response but not urgent (question, soft interest, referral)
- fyi: informational, no action needed (newsletters, receipts, auto-replies)
- no_action: spam, marketing, or completely irrelevant

Return: { "label": "urgent|follow_up|fyi|no_action", "confidence": <50-99>, "rationale": "<one sentence>" }`;

      let label: TriageLabel = "fyi";
      let confidence = 70;
      let rationale = "Classified by heuristic.";

      try {
        const res = await invokeLLM({
          task: "scoring",
          messages: [{ role: "user", content: prompt }],
          response_format: { type: "json_object" },
          max_tokens: 100,
        });
        const parsed = JSON.parse(contentText(res.choices?.[0]?.message?.content) || "{}");
        label = TRIAGE_LABELS.includes(parsed.label) ? parsed.label : "fyi";
        confidence = Math.max(50, Math.min(99, Math.round(Number(parsed.confidence ?? 70))));
        rationale = String(parsed.rationale ?? rationale).slice(0, 200);
      } catch { /* use defaults */ }

      // Upsert triage record
      await db
        .insert(mailboxAiTriage)
        .values({ workspaceId: ctx.workspace.id, accountId: input.accountId, threadId: input.threadId, triageLabel: label, confidence, rationale })
        .onDuplicateKeyUpdate({ set: { triageLabel: label, confidence, rationale, labelledAt: new Date() } });

      return { threadId: input.threadId, label, confidence, rationale };
    }),

  /** Bulk triage multiple threads */
  bulkTriage: workspaceProcedure
    .input(z.object({
      accountId: z.number().int(),
      threads: z.array(z.object({
        threadId: z.string(),
        subject: z.string(),
        snippet: z.string(),
        fromEmail: z.string(),
        fromName: z.string().optional(),
      })).max(20),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      await assertRowInWorkspace(db, "sending account", input.accountId, ctx.workspace.id);

      const threadList = input.threads.map((t, i) =>
        `${i + 1}. From: ${t.fromName ?? t.fromEmail} | Subject: ${t.subject} | Preview: ${t.snippet.slice(0, 150)}`
      ).join("\n");

      const prompt = `You are an email triage AI. Classify each email thread. Return JSON only.

${threadList}

Return a JSON array with one entry per thread (same order):
[{ "threadId": "<id>", "label": "urgent|follow_up|fyi|no_action", "confidence": <50-99> }]

Labels: urgent=needs immediate reply, follow_up=needs reply soon, fyi=informational, no_action=spam/irrelevant`;

      const results: Array<{ threadId: string; label: TriageLabel; confidence: number }> = [];

      try {
        const res = await invokeLLM({
          task: "scoring",
          messages: [{ role: "user", content: prompt }],
          response_format: { type: "json_object" },
          max_tokens: 500,
        });
        const parsed = JSON.parse(contentText(res.choices?.[0]?.message?.content) || "{}");
        const arr = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.results) ? parsed.results : []);
        for (const item of arr) {
          const label: TriageLabel = TRIAGE_LABELS.includes(item.label) ? item.label : "fyi";
          const confidence = Math.max(50, Math.min(99, Math.round(Number(item.confidence ?? 70))));
          results.push({ threadId: String(item.threadId), label, confidence });
        }
      } catch { /* return empty */ }

      // Upsert all results
      for (const r of results) {
        await db
          .insert(mailboxAiTriage)
          .values({ workspaceId: ctx.workspace.id, accountId: input.accountId, threadId: r.threadId, triageLabel: r.label, confidence: r.confidence })
          .onDuplicateKeyUpdate({ set: { triageLabel: r.label, confidence: r.confidence, labelledAt: new Date() } });
      }

      return { triaged: results.length, results };
    }),

  /** Get stored triage labels for an account */
  getTriageLabels: workspaceProcedure
    .input(z.object({ accountId: z.number().int(), threadIds: z.array(z.string()).max(100).optional() }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) return [];
      const where = input.threadIds?.length
        ? and(
            eq(mailboxAiTriage.workspaceId, ctx.workspace.id),
            eq(mailboxAiTriage.accountId, input.accountId),
            inArray(mailboxAiTriage.threadId, input.threadIds),
          )
        : and(eq(mailboxAiTriage.workspaceId, ctx.workspace.id), eq(mailboxAiTriage.accountId, input.accountId));
      return db.select().from(mailboxAiTriage).where(where).limit(200);
    }),
});

// ─── Email Auto-Send Settings ─────────────────────────────────────────────────

export const emailAutoSendRouter = router({
  /** Get auto-send settings */
  getAutoSendSettings: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return null;
    const [settings] = await db
      .select({
        aiAutoSendEnabled: workspaceSettings.aiAutoSendEnabled,
        aiAutoSendScoreMin: workspaceSettings.aiAutoSendScoreMin,
        aiAutoSendConfidenceMin: workspaceSettings.aiAutoSendConfidenceMin,
        aiAutoSendAllowUnscored: workspaceSettings.aiAutoSendAllowUnscored,
      })
      .from(workspaceSettings)
      .where(eq(workspaceSettings.workspaceId, ctx.workspace.id));
    return settings ?? { aiAutoSendEnabled: false, aiAutoSendScoreMin: 70, aiAutoSendConfidenceMin: 75, aiAutoSendAllowUnscored: false };
  }),

  /** Update auto-send settings */
  updateAutoSendSettings: adminWsProcedure
    .input(z.object({
      aiAutoSendEnabled: z.boolean(),
      aiAutoSendScoreMin: z.number().int().min(0).max(100),
      aiAutoSendConfidenceMin: z.number().int().min(0).max(100),
      aiAutoSendAllowUnscored: z.boolean().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      await db
        .insert(workspaceSettings)
        .values({ workspaceId: ctx.workspace.id, ...input } as any)
        .onDuplicateKeyUpdate({ set: input });
      return { ok: true };
    }),
});
