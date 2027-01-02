/**
 * ARE — Prospects Router
 *
 * Manages the prospect queue with two embedded AI agents:
 *
 * ENRICH AGENT — for each prospect, runs:
 *   1. ICP match scoring (LLM rates fit against active ICP)
 *   2. Trigger event detection (news, funding, hires, expansions)
 *   3. Pain signal extraction (infers pain from company/role context)
 *   4. Personalisation hook generation (3 specific hooks per prospect)
 *   5. Google Business data enrichment
 *   6. LinkedIn summary generation
 *   7. Recommended channel + timing
 *
 * SEQUENCE AGENT — for each enriched prospect:
 *   1. Generates a personalised multi-step outreach sequence
 *   2. Self-evaluates quality on 4 dimensions (specificity/clarity/brevity/CTA)
 *   3. Records that score as a FLAG (a low score shows a Review badge; it does
 *      not trigger a rewrite — see personalizeForProspect)
 *   4. Records the opener as the campaign's A/B variant A, for the A/B tab's
 *      subject/hook labels
 *
 * ⚠️ There is NO A/B EXPERIMENT here, despite the tab's name. Nothing in this
 * file — or anywhere else — ever produces a variant B: every prospect gets one
 * uniquely personalised sequence, so there is no shared copy to test and no
 * split to assign. The tab measures per-step performance with a variant label
 * that is always "A". Header item 4 used to read "Generates A/B variant with
 * different hook type", which it never did. Building a real experiment needs a
 * variant-assignment mechanism (see shared/variantKeys.ts) and is a product
 * decision, not something to infer.
 */
import { csvCell } from "@shared/csvCell";
import { REJECTION_KINDS, REJECTION_KIND_LABEL, isRejectionKind, rejectionKindLabel, type RejectionKind } from "@shared/rejectionKind";
import { TRPCError } from "@trpc/server";
import { and, asc, desc, eq, getTableColumns, gte, inArray, isNotNull, isNull, like, lt, ne, or, sql, type SQL } from "drizzle-orm";
import { enqueueJob, findActiveJob, getJob, kickJobs, registerJobKind } from "../../services/jobs/runner";
import { retryAt } from "../../services/are/retryBackoff";
import { fillKnownGaps, gapsInStep, peopleWithGaps } from "../../services/are/stepGaps";
import { HELD_PAUSED, holdProspectSteps, releaseProspectSteps, stopProspectSteps } from "../../services/are/stepHold";
import { z } from "zod";
import {
  areAbVariants,
  areCampaigns,
  areEngineLogs,
  areExecutionQueue,
  bulkJobs,
  notifications,
  prospectIntelligence,
  prospectNotes,
  prospectQueue,
  prospects,
  reevalRuns,
  users,
  workspaceMembers,
} from "../../../drizzle/schema";
import { checkPermission, getDb } from "../../db";
import { parseLlmJson } from "./llmJson";
import { invokeLLM, isRetryableLLMError } from "../../_core/llm";
import { checkBrief, holdReason } from "../../services/research/avoidCheck";
import { researchMatchFor, researchUseColumns } from "../../services/research/results";
import { campaignNeverTarget } from "../../services/research/neverTarget";
import { neverTargetHit } from "@shared/researchTargeting";
import { clipAtWordBoundary, enrichmentReasonFrom } from "@shared/enrichmentErrorLabel";
import { forViewer, memberSourceLabel, seesVendorNames } from "../../services/prospectPool";
import { downstreamAccountFor } from "../../services/research/downstreamAccounts";
import { awardHook } from "@shared/downstreamMap";
import { newsHookFor } from "../../services/companyNews";
import { router } from "../../_core/trpc";
import { adminWsProcedure, isAdminRole, requireMinRole, workspaceProcedure } from "../../_core/workspace";
import { recordAudit } from "../../audit";
import { BULK_INPUT, runBulkAction } from "./prospectsBulk";
import { notifyIfEnabled } from "../../services/policyNotify";
import { promoteApprovedProspects } from "../../services/are/approvePromotion";
import { HUMAN_COPY_RULES, humanizeAiCopy, readableEmail } from "../../services/humanCopy";
import { icpForCampaign, type IcpRow } from "../../services/are/icpFor";
import { productFactLines, productFacts, type ProductFacts } from "../../services/productProfile";
import { factsOnly } from "../../services/knowledgeFacts";
import { campaignBriefBlock, campaignPlanKey, campaignPurpose, PLAN_HONESTY_RULES } from "../../services/are/campaignBrief";
import { claimHoldReason, fixUnbackedClaims, planText, type ClaimCheck } from "../../services/are/claimCheck";
import { researchContextFor } from "../../services/research/context";
import { resolveVerifiedEmail } from "../../services/scraper";
import { suppressionBlockingNewEmail } from "../../services/suppression";
import { ADDRESS_HOLD_STATUSES, addressHoldRows, campaignEmails, heldAmong } from "../../services/are/emailGate";
import { getQuickEnrichKey, quickenrichFindEmailByLinkedIn } from "../../services/quickenrich";
import { getReoonKey, reoonStatusToUsip, reoonVerifySingle } from "../../services/reoon";
import { finderMissKey, isDefinitiveFinderMiss, quickenrichMissKey, recentMisses, recordMiss } from "../../services/are/lookupMisses";
import { withIdentityRekey } from "../../services/are/queueIdentity";
import { buildBrandContext } from "../../services/brandContext";
import { areKnowledgeQuery } from "../../services/knowledgeQueries";
// The A/B metadata row must be keyed by the same step index + variant key the
// execution queue uses, so both sides read one rule. See shared/variantKeys.ts.
import { DEFAULT_STEP_GAP_DAYS, defaultDayForStep, stepIndexOf } from "@shared/areSequenceSteps";
// Separate line on purpose: areStepCadence.test.ts pins the import above
// verbatim, and the sendable-channel vocabulary is a different concern anyway.
import { ARE_SENDABLE_CHANNELS, campaignChannelOn, isSendableChannel } from "@shared/areSequenceSteps";
import { cleanScrapedField, printableName } from "@shared/fieldHygiene";
import { ENRICHMENT_STATES, PROSPECT_VIEWS, PROSPECT_VIEW_KEYS, bulkActionNeedsManager, searchWords, type ProspectView } from "@shared/areProspectViews";
import { icpPromptList, icpWeighted } from "@shared/icpShape";
import { MAX_TIMELINE_DAY_OFFSET, MAX_TIMELINE_STEPS, effectiveStepGapDays, planRespaceForProspect, sanitizeDayOffsets } from "@shared/areStepCadence";
import { sequenceMaxTokens, stepCountForTemplate } from "@shared/areSequenceTemplates";
import { DEFAULT_VARIANT_KEY, normalizeVariantKey } from "@shared/variantKeys";

/* ─── ICP Match Scorer ───────────────────────────────────────────────────── */

/**
 * The model answered without a usable ICP score (audit 2026-10-20, A67). It
 * used to come back as a score of 0, which was stored, and Full Auto then
 * rejected the prospect for a fit nobody measured. Thrown instead, and treated
 * like a rate limit: the row waits and is enriched again.
 */
export class IcpScoreUnavailable extends Error {
  constructor() {
    super("The AI returned no ICP score");
    this.name = "IcpScoreUnavailable";
  }
}

async function scoreIcpMatch(
  prospect: typeof prospectQueue.$inferSelect,
  icp: IcpRow,
  workspaceId: number,
): Promise<{ score: number; breakdown: Record<string, number> }> {
  const result = await invokeLLM({
    task: "scoring",
    workspaceId,
    // Research phase 4: fit is judged with the prospect's market research.
    research: { surface: "research", campaignId: prospect.campaignId, prospectTitle: prospect.title, industry: prospect.industry },
    messages: [
      {
        role: "system",
        content: `You are a B2B sales qualification expert. Score how well a prospect matches an Ideal Customer Profile (ICP). Return a JSON object with individual dimension scores and a total.`,
      },
      {
        role: "user",
        content: `
## Prospect
- Name: ${prospect.firstName} ${prospect.lastName}
- Title: ${prospect.title ?? "Unknown"}
- Company: ${prospect.companyName ?? "Unknown"}
- Company Size: ${prospect.companySize ?? "Unknown"}
- Industry: ${prospect.industry ?? "Unknown"}
- Geography: ${prospect.geography ?? "Unknown"}

## ICP
- Target Industries: ${icpPromptList(icp.targetIndustries, "industry") || "any"}
- Target Company Size: ${icp.targetCompanySizeMin ?? "any"}–${icp.targetCompanySizeMax ?? "any"} employees
- Target Titles: ${icpPromptList(icp.targetTitles, "title") || "any"}
- Target Geographies: ${icpPromptList(icp.targetGeographies, "geography") || "any"}
- Anti-patterns: ${icpWeighted(icp.antiPatterns, "antiPattern").map((w) => (w.detail ? `${w.label} (${w.detail})` : w.label)).join("; ") || "none"}
(Weights in brackets: how strongly each value went with won deals.)

Score each dimension 0-20 and provide a total score 0-100.
`,
      },
    ],
    response_format: {
      type: "json_schema",
      json_schema: {
        name: "icp_match_score",
        strict: true,
        schema: {
          type: "object",
          properties: {
            industry: { type: "number" },
            title: { type: "number" },
            companySize: { type: "number" },
            geography: { type: "number" },
            antiPatternPenalty: { type: "number" },
            total: { type: "number" },
          },
          required: ["industry", "title", "companySize", "geography", "antiPatternPenalty", "total"],
          additionalProperties: false,
        },
      },
    },
  });

  const content = result.choices[0]?.message?.content;
  if (!content) throw new IcpScoreUnavailable();
  const parsed = parseLlmJson(content, "scoreIcpMatch");
  const total = Number(parsed?.total);
  if (typeof parsed?.total !== "number" || !Number.isFinite(total)) throw new IcpScoreUnavailable();
  return {
    score: Math.min(100, Math.max(0, Math.round(total))),
    breakdown: {
      industry: parsed.industry,
      title: parsed.title,
      companySize: parsed.companySize,
      geography: parsed.geography,
      antiPatternPenalty: parsed.antiPatternPenalty,
    },
  };
}

// buildEffectiveIcp moved to services/are/effectiveIcp.ts (phase 3): the
// campaign router needs the same merge for every campaign at once.
import { buildEffectiveIcp, scoringTargetsOf } from "../../services/are/effectiveIcp";
import { parseTargetPlaces, placeFit, placeStringOf } from "../../services/placeFit";
import { affectedRowsOf } from "../../_core/claim";

/** Reads and tries of one step edit before it gives up on a sequence that keeps changing (A75). */
export const SEQUENCE_EDIT_ATTEMPTS = 3;
/** Most people the "Has a gap" filter lists; a long IN () list is slow. */
const GAP_PEOPLE_MAX = 150;

/** How the Rejections tab names a rejection with no reason recorded. */
const NO_REASON = "No reason given";

/** Why Regenerate is refused for a sequence already on the calendar (A40). */
/**
 * The re-qualify line when a campaign has no approve threshold. Not an approve
 * line: a re-qualified prospect goes back to review, and with no threshold the
 * engine approves nobody (audit 2026-10-20, A16).
 */
const DEFAULT_REEVAL_THRESHOLD = 70;
/** How every engine score rejection's reason begins (the screen pass and the enrichment gate). */
export const AUTO_SCORE_REJECTION = "Auto-screened: ICP match";
/**
 * Only the engine's ICP-score rejections are re-scored (A11), named by their
 * kind (F19). A row with no kind yet (before migration 0331's backfill ran)
 * falls back to the text test it used to be.
 */
export function isScoreRejection(p: { rejectionKind?: string | null; rejectedByUserId?: number | null; rejectionReason?: string | null }): boolean {
  if (p.rejectionKind != null) return p.rejectionKind === "screen";
  return p.rejectedByUserId == null && String(p.rejectionReason ?? "").startsWith(AUTO_SCORE_REJECTION);
}
function scoreRejectionWhere() {
  return or(
    eq(prospectQueue.rejectionKind, "screen"),
    and(isNull(prospectQueue.rejectionKind), isNull(prospectQueue.rejectedByUserId), like(prospectQueue.rejectionReason, `${AUTO_SCORE_REJECTION}%`)),
  )!;
}
/** Rejections one Re-evaluate All run re-scores, each one model call (A11). */
export const REEVAL_ALL_MAX = 500;
export const REEVAL_ALL_JOB = "are.reevaluateRejections";
type ReevalAllPayload = { campaignId: number; prospectIds: number[]; threshold: number; runId: number };

export const REGENERATE_SCHEDULED_MESSAGE =
  "This sequence is already scheduled, and regenerating it would not change the emails waiting to go. Edit a step to change what sends, or cancel the sequence, regenerate, and approve again.";

/* ─── Enrich Agent ───────────────────────────────────────────────────────── */

/**
 * How long an 'enriching' row stays claimed by the run that marked it. Older
 * than this, that run died (a deploy, a crash) and another may take the row.
 */
export const ENRICH_STALE_MS = 15 * 60_000;

/**
 * Enrich one prospect. Resolves false when another enrichment holds the row
 * (or it is not this workspace's), so nothing was done; true when this run did
 * the work. Throws what the work threw.
 */
export async function runEnrichAgent(
  prospectId: number,
  workspaceId: number,
): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;

  const [prospect] = await db
    .select()
    .from(prospectQueue)
    .where(and(eq(prospectQueue.id, prospectId), eq(prospectQueue.workspaceId, workspaceId)))
    .limit(1);
  if (!prospect) return false;

  /**
   * CLAIM the row (audit 2026-10-20, A35): marked enriching ONLY if no other
   * enrichment holds it. Unconditional, a double click — or a manual enrich
   * overlapping the engine's pass — ran two at once: paid twice, wrote two
   * dossiers, and the slower one could leave the row failed. A claim older
   * than ENRICH_STALE_MS is a dead run's, and may be taken. Also clears any
   * prior enrichmentError so the UI doesn't show a stale reason during a retry.
   */
  const claim = await db.update(prospectQueue)
    .set({ enrichmentStatus: "enriching", enrichmentError: null, updatedAt: new Date() })
    .where(and(
      eq(prospectQueue.id, prospectId),
      eq(prospectQueue.workspaceId, workspaceId),
      or(ne(prospectQueue.enrichmentStatus, "enriching"), lt(prospectQueue.updatedAt, new Date(Date.now() - ENRICH_STALE_MS))),
    ));
  if (affectedRowsOf(claim) !== 1) return false;

  try {
    // Score against the CAMPAIGN's targeting, not just the workspace ICP
    // (see buildEffectiveIcp). Under it: its product's ICP, else the
    // workspace's (icpFor.ts).
    const [scoringCampaign] = await db
      .select({ icpOverrides: areCampaigns.icpOverrides, researchSectorId: areCampaigns.researchSectorId, productId: areCampaigns.productId })
      .from(areCampaigns)
      .where(and(eq(areCampaigns.id, prospect.campaignId), eq(areCampaigns.workspaceId, workspaceId)))
      .limit(1);
    const { icp } = await icpForCampaign(db, workspaceId, scoringCampaign);
    const effectiveIcp = buildEffectiveIcp(icp, scoringCampaign?.icpOverrides);

    // Score ICP match
    let icpMatchScore = 50;
    let icpMatchBreakdown: Record<string, number> = {};
    // Research phase 4: a never-target word is a 0 without asking the model.
    const offTarget = scoringCampaign
      ? neverTargetHit(await campaignNeverTarget({ workspaceId, ...scoringCampaign }), { title: prospect.title, company: prospect.companyName, industry: prospect.industry })
      : null;
    if (offTarget) {
      icpMatchScore = 0;
      icpMatchBreakdown = { neverTarget: 0 };
    } else if (effectiveIcp) {
      const match = await scoreIcpMatch(prospect, effectiveIcp, workspaceId);
      icpMatchScore = match.score;
      icpMatchBreakdown = match.breakdown;
    }

    // Run deep enrichment via LLM
    const enrichResult = await invokeLLM({
      task: "enrichment",
      workspaceId,
      research: { surface: "research", campaignId: prospect.campaignId, prospectTitle: prospect.title, industry: prospect.industry },
      messages: [
        {
          role: "system",
          content: `You are a B2B sales intelligence analyst. Produce a comprehensive enrichment dossier for a prospect. Use your knowledge of the company, industry, and role to identify trigger events, pain signals, and personalisation hooks. Be specific and actionable.`,
        },
        {
          role: "user",
          content: `
## Prospect
- Name: ${printableName(prospect.firstName, prospect.lastName)}
- Title: ${prospect.title ?? "Unknown"}
- Company: ${prospect.companyName ?? "Unknown"} (${prospect.companyDomain ?? "unknown domain"})
- Industry: ${prospect.industry ?? "Unknown"}
- Geography: ${prospect.geography ?? "Unknown"}
- Company Size: ${prospect.companySize ?? "Unknown"}
- Source: ${prospect.sourceType} — ${prospect.sourceUrl ?? ""}

Produce:
1. 3 specific trigger events that make this company a good prospect right now
2. 3 specific pain signals based on their industry/size/role combination
3. 3 highly specific personalisation hooks for cold outreach (reference something real about them)
4. Their likely tech stack based on company type
5. 2-3 recent news items about the company (infer from your knowledge)
6. Any industry events they likely attend
7. A 2-sentence LinkedIn summary for this person
8. A 1-sentence company description
9. Recommended outreach channel — email or linkedin ONLY (no SMS or phone: neither can be sent from this product) — and best timing
10. inferredCompanyName: the organization this person CURRENTLY works at, extracted from their title/headline (e.g. "Executive Director at Children & Charity International" → "Children & Charity International"). Use the Company field if provided. Empty string if it cannot be determined — never guess.
`,
        },
      ],
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "prospect_enrichment",
          strict: true,
          schema: {
            type: "object",
            properties: {
              triggerEvents: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    type: { type: "string" },
                    description: { type: "string" },
                    date: { type: "string" },
                    recencyScore: { type: "number" },
                    sourceUrl: { type: "string" },
                  },
                  required: ["type", "description", "date", "recencyScore", "sourceUrl"],
                  additionalProperties: false,
                },
              },
              painSignals: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    signal: { type: "string" },
                    evidence: { type: "string" },
                    strength: { type: "number" },
                    sourceUrl: { type: "string" },
                  },
                  required: ["signal", "evidence", "strength", "sourceUrl"],
                  additionalProperties: false,
                },
              },
              personalisationHooks: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    hook: { type: "string" },
                    source: { type: "string" },
                    hookType: { type: "string" },
                  },
                  required: ["hook", "source", "hookType"],
                  additionalProperties: false,
                },
              },
              techStack: { type: "array", items: { type: "string" } },
              recentNews: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    headline: { type: "string" },
                    url: { type: "string" },
                    date: { type: "string" },
                    sentiment: { type: "string" },
                  },
                  required: ["headline", "url", "date", "sentiment"],
                  additionalProperties: false,
                },
              },
              industryEvents: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    eventName: { type: "string" },
                    date: { type: "string" },
                    role: { type: "string" },
                    url: { type: "string" },
                  },
                  required: ["eventName", "date", "role", "url"],
                  additionalProperties: false,
                },
              },
              linkedinSummary: { type: "string" },
              companyOneLiner: { type: "string" },
              inferredCompanyName: { type: "string" },
              recommendedChannel: { type: "string" },
              recommendedTiming: {
                type: "object",
                properties: {
                  dayOfWeek: { type: "string" },
                  hourOfDay: { type: "number" },
                  timezone: { type: "string" },
                },
                required: ["dayOfWeek", "hourOfDay", "timezone"],
                additionalProperties: false,
              },
              enrichmentConfidence: { type: "number" },
            },
            required: [
              "triggerEvents", "painSignals", "personalisationHooks", "techStack",
              "recentNews", "industryEvents", "linkedinSummary", "companyOneLiner", "inferredCompanyName",
              "recommendedChannel", "recommendedTiming", "enrichmentConfidence",
            ],
            additionalProperties: false,
          },
        },
      },
    });

    const enrichContent = enrichResult.choices[0]?.message?.content;
    if (!enrichContent) throw new Error("Enrichment returned no content");
    const enrichData = parseLlmJson(enrichContent, "enrichAgent");

    // Upsert intelligence record
    const existing = await db
      .select({ id: prospectIntelligence.id })
      .from(prospectIntelligence)
      .where(eq(prospectIntelligence.prospectQueueId, prospectId))
      .limit(1);

    const channelMap: Record<string, "email" | "linkedin" | "sms" | "voice"> = {
      email: "email", linkedin: "linkedin", sms: "sms", voice: "voice",
    };

    // Research phase 5: an award Downstream recorded for the prospect's
    // organization is a real, sourced trigger — it goes FIRST, ahead of the
    // model's guesses, so primaryHookOf and the copy lead with it.
    const dsAccount = await downstreamAccountFor(workspaceId, { companyDomain: prospect.companyDomain, companyName: prospect.companyName });
    const award = awardHook(dsAccount?.award);
    let triggerEvents = award
      ? [{ type: "funding_award", description: award.hook, date: dsAccount?.award?.year ?? "", recencyScore: 1, sourceUrl: award.sourceUrl }, ...intelArray(enrichData.triggerEvents)]
      : enrichData.triggerEvents;
    let personalisationHooks = award
      ? [{ hook: award.hook, source: award.sourceUrl || "Downstream", verifiedAt: new Date().toISOString(), hookType: "award" }, ...intelArray(enrichData.personalisationHooks)]
      : enrichData.personalisationHooks;
    // The In the news playbook: the story this campaign was started on goes
    // ahead of everything. Null for every other campaign.
    const news = await newsHookFor(db, workspaceId, prospect.campaignId, prospect);
    if (news) {
      triggerEvents = [{ type: "news", description: news.hook, date: news.date, recencyScore: 1, sourceUrl: news.sourceUrl }, ...intelArray(triggerEvents)];
      personalisationHooks = [{ hook: news.hook, source: news.sourceUrl, verifiedAt: new Date().toISOString(), hookType: "news" }, ...intelArray(personalisationHooks)];
    }

    const intelligenceData = {
      prospectQueueId: prospectId,
      workspaceId,
      triggerEvents,
      painSignals: enrichData.painSignals,
      personalisationHooks,
      techStack: enrichData.techStack,
      recentNews: enrichData.recentNews,
      industryEvents: enrichData.industryEvents,
      linkedinSummary: enrichData.linkedinSummary,
      companyOneLiner: enrichData.companyOneLiner,
      recommendedChannel: (channelMap[enrichData.recommendedChannel] ?? "email") as "email" | "linkedin" | "sms" | "voice",
      recommendedTiming: enrichData.recommendedTiming,
      enrichmentConfidence: Math.min(100, Math.max(0, Math.round(enrichData.enrichmentConfidence))),
    };

    if (existing.length > 0) {
      await db.update(prospectIntelligence).set(intelligenceData).where(eq(prospectIntelligence.prospectQueueId, prospectId));
    } else {
      await db.insert(prospectIntelligence).values(intelligenceData);
    }

    // ── Email acquisition ────────────────────────────────────────────────
    // ARE's dispatch phase hard-requires an email, but scraped prospects
    // (esp. LinkedIn) arrive without one — often without even a company
    // field, just an org name buried in the headline. The first-party finder
    // (site scrape → name patterns → Reoon two-stage verify) produces a
    // deliverable address WHEN a domain is known. Apollo org search used to
    // resolve name→domain here; removed 2026-08-12 (owner directive —
    // LinkedIn+QuickEnrich are the single source of truth), so rows with a
    // name but no domain now wait for the comprehensive pass's LinkedIn/
    // email-domain paths instead. Best-effort: a failure here never fails
    // the enrichment.
    // Through the ONE cleaner: inferredCompanyName is raw LLM output, and the
    // model's dunno-token is "<UNKNOWN>" — truthy, so a bare trim wrote it to
    // prospect_queue.companyName verbatim (pq 16331/16386, enriched 08-16/17,
    // four days AFTER 0159 scrubbed the table; 16331's subject line then went
    // to a real recipient as "…at <UNKNOWN>"). Migration 0171 re-repairs the
    // stored rows; this is the writer that leaked them.
    const inferredCompany = cleanScrapedField((enrichData as Record<string, unknown>).inferredCompanyName, 200) ?? "";
    let effCompanyName = prospect.companyName ?? (inferredCompany || null);
    let effCompanyDomain: string | null = prospect.companyDomain ?? null;
    let resolvedEmail: string | null = null;
    let resolvedStatus: string | null = null;
    let qeFilledDomain = false;
    // A suppressed person gets no new address (audit 2026-10-20, P86). If the
    // lists can't be read, none is looked for: a wrong "no" here is a send.
    const emailBlocked = prospect.email
      ? null
      : await suppressionBlockingNewEmail(workspaceId, {
          linkedinUrl: prospect.linkedinUrl, companyDomain: prospect.companyDomain, personProspectId: prospect.personProspectId,
        }).catch(() => "unchecked");
    // Lookups that came back empty for this person lately are not paid for
    // again (audit A75, services/are/lookupMisses.ts).
    const skippedLookups: string[] = [];
    // Why QuickEnrich was not asked at all: the monthly prospect-data allowance.
    let allowanceNote: string | null = null;
    if (!prospect.email && !emailBlocked) {
      try {
        // No Apollo in the waterfall (owner decision 2026-08-12, reaffirmed
        // 2026-08-24: CF runs without an Apollo key — QuickEnrich/LinkedIn
        // supply domains). A domain-less row with a LinkedIn URL asks
        // QuickEnrich's LinkedIn-keyed record for the employer — and often
        // the address itself. Same finder and the same Reoon gate as the
        // sweep's pass: a QuickEnrich address is never send-safe on their
        // word, and an invalid verdict means it is NOT written.
        const qeMissKey = quickenrichMissKey(prospect.linkedinUrl);
        const qeMissedAt = !effCompanyDomain && qeMissKey ? (await recentMisses(workspaceId, [qeMissKey])).get(qeMissKey) : undefined;
        if (qeMissedAt) skippedLookups.push(`QuickEnrich (no record on ${qeMissedAt.toISOString().slice(0, 10)})`);
        if (!effCompanyDomain && prospect.linkedinUrl && !qeMissedAt) {
          const qeKey = await getQuickEnrichKey(workspaceId);
          if (qeKey) {
            const qe = await quickenrichFindEmailByLinkedIn(qeKey, prospect.linkedinUrl, { workspaceId, feature: "are.enrichAgent" });
            if (qe.reason === "allowance_exhausted") allowanceNote = qe.note ?? "Prospect data for this month is used up.";
            // Only "not in their database, and nothing about the employer
            // either" is kept: a no-email record's domain is worth asking for.
            if (qe.reason === "no_match" && !qe.email && !qe.companyDomain && !qe.companyName) await recordMiss(workspaceId, qeMissKey, "quickenrich:no_match");
            if (qe.companyDomain) {
              effCompanyDomain = qe.companyDomain;
              qeFilledDomain = true;
            }
            if (qe.companyName && !effCompanyName) effCompanyName = qe.companyName;
            if (qe.email) {
              let status = "unknown";
              try {
                const reoonKey = await getReoonKey(workspaceId);
                if (reoonKey) {
                  const v = await reoonVerifySingle(qe.email, reoonKey, "power", { workspaceId, feature: "are.enrichAgent" });
                  status = reoonStatusToUsip(v.status);
                }
              } catch {
                /* verification unavailable → keep the address, flagged by status "unknown" */
              }
              if (status !== "invalid") {
                resolvedEmail = qe.email;
                resolvedStatus = status;
              }
            }
          }
        }
        if (!resolvedEmail && effCompanyDomain) {
          const fMissKey = finderMissKey(prospect.firstName, prospect.lastName, effCompanyDomain);
          const fMissedAt = fMissKey ? (await recentMisses(workspaceId, [fMissKey])).get(fMissKey) : undefined;
          if (fMissedAt) {
            skippedLookups.push(`the email finder (no address on ${fMissedAt.toISOString().slice(0, 10)})`);
          } else {
            const found = await resolveVerifiedEmail({
              firstName: prospect.firstName,
              lastName: prospect.lastName,
              companyDomain: effCompanyDomain,
              companyWebsite: effCompanyDomain, // no separate website column on the queue
              workspaceId,
            });
            if (found.email) {
              resolvedEmail = found.email;
              resolvedStatus = found.status;
            } else if (isDefinitiveFinderMiss(found.reason)) {
              await recordMiss(workspaceId, fMissKey, `finder:${found.reason}`);
            }
          }
        }
      } catch (e) {
        console.error(`[AreEngine] email resolution for prospect ${prospectId} failed:`, e);
      }
    }

    // Update prospect with ICP score + everything the chain recovered.
    await db.update(prospectQueue).set(withIdentityRekey({
      icpMatchScore,
      icpMatchBreakdown,
      enrichmentStatus: "complete",
      enrichedAt: new Date(),
      // A success clears the failure count and the wait (A27).
      enrichAttempts: 0,
      enrichRetryAt: null,
      ...(resolvedEmail ? { email: resolvedEmail } : {}),
      ...(effCompanyName && !prospect.companyName ? { companyName: effCompanyName.slice(0, 200) } : {}),
      ...(qeFilledDomain && effCompanyDomain ? { companyDomain: effCompanyDomain.slice(0, 200) } : {}),
    })).where(eq(prospectQueue.id, prospectId));
    if (resolvedEmail) {
      await emitSeqLog(db, workspaceId, prospect.campaignId, "info", "enrich",
        `Found email for ${prospect.firstName ?? ""} ${prospect.lastName ?? ""} → ${resolvedEmail} (${resolvedStatus ?? "unknown"})`.trim());
    } else if (skippedLookups.length) {
      await emitSeqLog(db, workspaceId, prospect.campaignId, "info", "enrich",
        `Did not pay to look up ${prospect.firstName ?? ""} ${prospect.lastName ?? ""}'s email again: ${skippedLookups.join(" and ")} found nothing within the last 30 days.`.replace(/\s+/g, " "));
    }
    if (!resolvedEmail && allowanceNote) {
      // Said where the campaign's run notes are read, never silent. The row is
      // left without a QuickEnrich attempt, so the enrichment sweep can still
      // look it up once there is allowance or an own key.
      await emitSeqLog(db, workspaceId, prospect.campaignId, "warn", "enrich",
        `QuickEnrich was not asked for ${prospect.firstName ?? ""} ${prospect.lastName ?? ""}'s email: ${allowanceNote}`.replace(/\s+/g, " "));
    }

    // People-as-master: the agent's findings also land on the canonical
    // person record (through the merge — never a blind write). Best-effort.
    if (prospect.personProspectId && (resolvedEmail || effCompanyName || effCompanyDomain)) {
      void import("../../services/personLink")
        .then((m) => m.mergeIntoPerson(workspaceId, prospect.personProspectId!, {
          email: resolvedEmail,
          emailVerification: resolvedStatus,
          companyName: effCompanyName,
          companyDomain: effCompanyDomain,
          source: "are_enrich_agent",
        }))
        .catch((e) => console.error("[personLink] agent writeback failed:", (e as Error)?.message ?? e));
    }

  } catch (err) {
    // Persist a human-readable reason so the Prospects tab can surface it
    // (tooltip + expandable detail) instead of just showing a red 'failed'
    // chip with no explanation. Cap length so a megabyte stack trace
    // doesn't bloat the row.
    //
    // 2026-10-31: `err.message` alone, cut at 800 characters, stored no reason
    // at all for the two live failures on ws 2 campaign 38. A Drizzle query
    // error's own message is the SQL statement and the driver's complaint is
    // in `cause`, so the cap landed inside the VALUES list and threw away the
    // only sentence that said what went wrong. Innermost message first, and a
    // cut that lands on whitespace, so what is stored is a reason and never
    // half a word.
    const reason = clipAtWordBoundary(enrichmentReasonFrom(err), 800);
    // Every failure counts, and the next try waits longer each time (audit
    // A7/A27): a row that kept failing was retried at the head of the page on
    // every tick. A 'failed' row is retried by the engine up to
    // ENRICH_MAX_ATTEMPTS, then rejected with this reason.
    const backoff = {
      enrichAttempts: sql`${prospectQueue.enrichAttempts} + 1`,
      enrichRetryAt: retryAt(Number(prospect.enrichAttempts ?? 0) + 1),
    };
    if (err instanceof IcpScoreUnavailable) {
      await db.update(prospectQueue).set({
        enrichmentStatus: "pending",
        enrichmentError: "The AI returned no ICP score — enrichment will retry automatically.",
        ...backoff,
      }).where(and(eq(prospectQueue.id, prospectId), eq(prospectQueue.workspaceId, workspaceId)));
    } else if (isRetryableLLMError(err)) {
      // Provider rate limit / overload — a fact about the moment, not about
      // this prospect. Back to 'pending' so the engine retries it, instead of
      // stranding a red 'failed' chip with raw 429 JSON the user has to retry
      // by hand.
      await db.update(prospectQueue).set({
        enrichmentStatus: "pending",
        enrichmentError: `AI provider is rate-limited — enrichment will retry automatically. (${clipAtWordBoundary(reason, 300)})`,
        ...backoff,
      }).where(and(eq(prospectQueue.id, prospectId), eq(prospectQueue.workspaceId, workspaceId)));
    } else {
      await db.update(prospectQueue).set({
        enrichmentStatus: "failed",
        enrichmentError: reason || "Unknown error",
        ...backoff,
      }).where(and(eq(prospectQueue.id, prospectId), eq(prospectQueue.workspaceId, workspaceId)));
    }
    throw err;
  }
  return true;
}

/* ─── Sequence Agent ─────────────────────────────────────────────────────
 *
 * Two-tier architecture:
 *   1. generateCampaignTemplate — one LLM call per campaign, cached on
 *      are_campaigns.generatedTemplate. Produces an N-step skeleton, N from
 *      the campaign's sequenceTemplate (shared/areSequenceTemplates.ts), with
 *      structure / archetype / day / channel / CTA pattern. No prospect
 *      data; only the campaign's purpose + voice + goal + custom prompt.
 *   2. personalizeForProspect — one LLM call per prospect that takes the
 *      template + prospect dossier and fills the parts a human notices
 *      (subject + body) keeping the structure intact.
 *
 * Followed by a single evaluation pass that records a quality score on
 * prospectIntelligence — but does NOT trigger a regenerate. The score is
 * a *flag* that the UI surfaces as a 'Review' badge for low scores.
 *
 * Result: 1 + N LLM calls for N prospects (was 4–8 × N), roughly 70%
 * cheaper, while the parts of the email that drive reply rate stay
 * fully personalized.
 */

type TemplateStep = {
  stepIndex: number;
  day: number;
  channel: string;
  archetype: string;
  skeleton: string;
  ctaPattern: string;
};

/** `planKey`: which purpose the plan was written for (services/are/campaignBrief). */
type CampaignTemplate = { steps: TemplateStep[]; planKey?: string };

/**
 * Every step the campaign hands downstream lands on a channel that can send.
 *
 * The `channel` field is a free string in the json_schema and the model was
 * being handed `channelsEnabled` with sms/voice in it, so templates generated
 * before 2026-09-20 carry steps nothing can deliver: areEngine skips them with
 * "not wired", sequenceCompletion then reads skipped > sent as "abandoned",
 * and the prospect is cancelled with "re-approve to re-enrol" — which
 * regenerates from the SAME cached template and cancels again. A permanent
 * human loop with no exit.
 *
 * Applied at the READ, not written back over generatedTemplate: derive-at-read
 * is this codebase's rule, it leaves stored history honest about what the model
 * actually returned, and it means one fix covers every already-cached campaign
 * instead of only the next regeneration.
 */
function clampTemplateChannels(t: CampaignTemplate | null): CampaignTemplate {
  if (!t || !Array.isArray(t.steps)) return { steps: [] };
  return { steps: t.steps.map((s) => (isSendableChannel(s?.channel) ? s : { ...s, channel: "email" })) };
}

/**
 * Generate (or refresh) the campaign-level skeleton. Idempotent: callers
 * can pass force=false to reuse a cached template, or force=true after
 * the user edits the campaign's sequencePrompt.
 */
export async function generateCampaignTemplate(
  campaign: typeof areCampaigns.$inferSelect,
  force = false,
): Promise<CampaignTemplate> {
  const db = await getDb();
  if (!db) return { steps: [] };

  // A plan written for another purpose, or before plans were given one, is
  // written again (campaignBrief.ts): it is what told the writer to cite "a
  // success story from {recentClient}".
  const product = await productFacts(db, campaign.workspaceId, campaign.productId);
  const planKey = campaignPlanKey(campaign, product);
  if (!force && (campaign.generatedTemplate as CampaignTemplate | null)?.planKey === planKey) {
    const cached = campaign.generatedTemplate as CampaignTemplate | null;
    if (cached && Array.isArray(cached.steps) && cached.steps.length > 0) return clampTemplateChannels(cached);
  }

  const customInstructions = (campaign.sequencePrompt ?? "").trim();
  const subjectGuidance = (campaign.promptSubject ?? "").trim();
  const bodyGuidance = (campaign.promptBody ?? "").trim();
  const goalText =
    campaign.goalType === "meeting_booked" ? "Book a 15-minute discovery call"
    : campaign.goalType === "reply" ? "Get a reply to start a conversation"
    : "Create an opportunity in the pipeline";
  // One table owns the count AND the label the picker prints, so a template
  // called "Nurture 14-Step" can no longer quietly produce five steps — which
  // is what the old `=== "standard_7step" ? 7 : 5` did to both non-standard
  // templates. shared/areSequenceTemplates.ts.
  const stepCount = stepCountForTemplate(campaign.sequenceTemplate);
  // The model was previously handed the raw channelsEnabled object, sms and
  // voice included, and the cadence rule below actively pushes it OFF email —
  // so it dutifully wrote steps on channels that have no provider behind them.
  // Only the sendable subset is offered now; an empty selection still says
  // email rather than leaving the architect to guess.
  // Read the way dispatch reads it (A71): a channel the dispatcher would skip
  // must not be written into the skeleton.
  const sendableChannels = ARE_SENDABLE_CHANNELS.filter((c) => campaignChannelOn(campaign.channelsEnabled, c));

  const systemContent =
    `You are an elite B2B sales sequence architect. Design a reusable ${stepCount}-step outreach skeleton for a single campaign. The skeleton will be filled in per-prospect later, so do NOT write subject lines or bodies — write the STRUCTURE (archetype, cadence, what each step should accomplish, the CTA pattern) so that any prospect's data can be slotted in.` +
    `\n\n${PLAN_HONESTY_RULES}` +
    (customInstructions ? `\n\n## Campaign-specific instructions\n${customInstructions}` : "") +
    (subjectGuidance ? `\n\n## Subject line preferences (the per-prospect writer will follow these)\n${subjectGuidance}` : "") +
    (bodyGuidance ? `\n\n## Body preferences (the per-prospect writer will follow these)\n${bodyGuidance}` : "");

  const brief = campaignBriefBlock(campaign, product);
  const userContent =
    (brief ? `${brief}\n\n` : "") +
    `## Campaign goal\n${goalText}\n\n` +
    `## Channels enabled\n${JSON.stringify(sendableChannels.length ? sendableChannels : ["email"])}\n\n` +
    // Days are stated EXACTLY, not as a window for the model to divide. The
    // old "14-day total window for 7-step" produced 0/3/6/8/10/12/14 — the
    // model's own arithmetic, uneven and ~2 days apart. DEFAULT_STEP_GAP_DAYS
    // is the same constant normalizeSequence falls back to, so a sequence
    // that arrives without days schedules on the rhythm the prompt asked for.
    `## Cadence rules\n- First step on day 0.\n- Exactly ${DEFAULT_STEP_GAP_DAYS} days between consecutive steps: the day for step i is i × ${DEFAULT_STEP_GAP_DAYS} (${Array.from({ length: stepCount }, (_, i) => defaultDayForStep(i)).join(", ")}).\n- No two consecutive steps on the same channel unless both are email.\n- Final step is a polite break-up.\n\n` +
    `Return ${stepCount} steps. For each: stepIndex (0-based), day (cumulative from start), channel, archetype (one of: opener | value | social_proof | resource | check_in | break_up), skeleton (1–2 sentences describing what to write — name the campaign's subject in it; the only placeholders are {hook}, {pain}, {company} and {firstName}, which the personalizer fills), and ctaPattern (one short sentence like "Open with question, close with a 15-min Tue/Thu offer").`;

  const result = await invokeLLM({
    task: "outreach",
    sendersBrand: true,
    workspaceId: campaign.workspaceId,
    research: { surface: "outreach", campaignId: campaign.id },
    messages: [
      { role: "system", content: systemContent },
      { role: "user", content: userContent },
    ],
    // The whole skeleton comes back in one JSON object, so the response grows
    // with the step count. Left at the provider default (4096 on OpenAI and
    // Gemini) a 14-step template truncates, and a truncated response is not a
    // short skeleton — parseLlmJson throws and generation dies for every
    // prospect on the campaign.
    maxTokens: sequenceMaxTokens(stepCount),
    response_format: {
      type: "json_schema",
      json_schema: {
        name: "campaign_template",
        strict: true,
        schema: {
          type: "object",
          properties: {
            steps: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  stepIndex: { type: "number" },
                  day: { type: "number" },
                  channel: { type: "string" },
                  archetype: { type: "string" },
                  skeleton: { type: "string" },
                  ctaPattern: { type: "string" },
                },
                required: ["stepIndex", "day", "channel", "archetype", "skeleton", "ctaPattern"],
                additionalProperties: false,
              },
            },
          },
          required: ["steps"],
          additionalProperties: false,
        },
      },
    },
  });

  const content = result.choices[0]?.message?.content;
  if (!content) return { steps: [] };
  const parsed = parseLlmJson(content, "generateCampaignTemplate") as CampaignTemplate;
  // The model's count is bounded by the promise, never padded to it: an
  // invented step has no copy behind it, and the skeleton length is what the
  // personalizer — and therefore the execution queue — is aligned to. stepIndex
  // is coerced before sorting for the same reason the pain-signal guard exists:
  // it arrives from an LLM, and a non-numeric one makes the comparator NaN and
  // the resulting order undefined.
  const raw = Array.isArray(parsed.steps) ? parsed.steps.slice() : [];
  raw.sort((a, b) => (Number(a?.stepIndex) || 0) - (Number(b?.stepIndex) || 0));
  const planFacts = [factsOnly(await buildBrandContext(campaign.workspaceId, { productId: campaign.productId, given: brief })), product && productFactLines(product), campaignPurpose(campaign), customInstructions, subjectGuidance, bodyGuidance].filter(Boolean).join("\n\n");
  const template: CampaignTemplate = {
    planKey,
    steps: raw.slice(0, stepCount).map((s, i, all) => {
      const final = i === all.length - 1;
      return {
        ...s,
        skeleton: planText(String(s?.skeleton ?? ""), planFacts, final) || (final && all.length > 1
          ? "Say this is the last note, and that they can write back if the subject becomes useful to them."
          : "Say in plain words what the sender checks or does and what the reader is handed, then ask one good question."),
        ctaPattern: planText(String(s?.ctaPattern ?? ""), planFacts, final) || "Offer the next step in one plain sentence.",
      };
    }),
  };
  if (template.steps.length !== stepCount) {
    await emitSeqLog(db, campaign.workspaceId, campaign.id, "warn", "sequence.template",
      `Campaign template returned ${template.steps.length} steps for a ${stepCount}-step template (${campaign.sequenceTemplate}) - using what came back`,
      { requested: stepCount, received: template.steps.length, sequenceTemplate: campaign.sequenceTemplate });
  }

  await db.update(areCampaigns)
    .set({ generatedTemplate: template, generatedTemplateAt: new Date() })
    .where(eq(areCampaigns.id, campaign.id));

  return clampTemplateChannels(template);
}

/**
 * The hook the personalizer actually leads with, and what KIND of hook it is.
 *
 * One definition, called twice on purpose: the writer picks the hook and the
 * A/B tab labels it, and those two must not be able to disagree. The variant
 * upsert used to hardcode `hookType: "personalisation"` for every row, so a
 * card built on a funding trigger or a pain signal was labelled as a
 * personalisation hook — a displayed field with no relationship to the copy
 * beside it.
 */
/**
 * Intelligence JSON columns are written from LLM output, and the model
 * drifts: live on 2026-08-20 a prospect's painSignals arrived as a STRING,
 * and `(x as Array) ?? []` — which only catches null — passed it through to
 * `.slice(0,2).map(...)`, killing sequence generation for that prospect on
 * every retry ("painSignals.slice(...).map is not a function", campaign 21).
 * One coercion at every read: an array passes, anything else reads as empty.
 * Same rule as normalizeSequence — normalise at the read, never trust `??`.
 */
export function intelArray<T>(v: unknown): T[] {
  return Array.isArray(v) ? (v as T[]) : [];
}

export function primaryHookOf(
  intel: typeof prospectIntelligence.$inferSelect,
): { hook: string; hookType: string } {
  const hooks = intelArray<{ hook?: string; hookType?: string }>(intel.personalisationHooks);
  const triggerEvents = intelArray<{ type?: string; description?: string }>(intel.triggerEvents);
  const painSignals = intelArray<{ signal?: string; evidence?: string }>(intel.painSignals);
  // Truthy checks, not `??`: an empty-string hook is not a hook, and it would
  // otherwise be interpolated into the prompt as a blank "Primary hook" section.
  if (hooks[0]?.hook) return { hook: hooks[0].hook, hookType: hooks[0].hookType || "personalisation" };
  if (triggerEvents[0]?.description) return { hook: triggerEvents[0].description, hookType: "trigger_event" };
  if (painSignals[0]?.signal) return { hook: painSignals[0].signal, hookType: "pain_signal" };
  return { hook: "your company's growth", hookType: "generic" };
}

/**
 * Personalize a prospect's sequence using the campaign template + their
 * enrichment dossier. One LLM call, no retries. The eval pass that
 * follows records a quality score but doesn't trigger a regenerate.
 */
type WrittenStep = { stepIndex: number; day: number; channel: string; subject: string; body: string; variantKey: string };
async function personalizeForProspect(
  template: CampaignTemplate,
  prospect: typeof prospectQueue.$inferSelect,
  intel: typeof prospectIntelligence.$inferSelect,
  campaign: typeof areCampaigns.$inferSelect,
  product: ProductFacts | null,
): Promise<{ steps: WrittenStep[]; claims: ClaimCheck<WrittenStep> | null }> {
  if (template.steps.length === 0) return { steps: [], claims: null };

  // Through the drift guard, and only entries shaped like a pain signal — a
  // string member would interpolate "- undefined: undefined" into the prompt.
  const painSignals = intelArray<{ signal?: string; evidence?: string }>(intel.painSignals)
    .filter((p) => p && typeof p === "object" && (p.signal || p.evidence));
  const { hook: primaryHook, hookType } = primaryHookOf(intel);
  // Put first by runEnrichAgent with the story's or the award's own link.
  const hookIsSourced = ["news", "award"].includes(hookType) && !!intelArray<{ verifiedAt?: string }>(intel.personalisationHooks)[0]?.verifiedAt;

  const customInstructions = (campaign.sequencePrompt ?? "").trim();
  const subjectGuidance = (campaign.promptSubject ?? "").trim();
  const bodyGuidance = (campaign.promptBody ?? "").trim();
  const signature = (campaign.promptSignature ?? "").trim();
  // The seller's own company + brand voice (migration 0125), plus the
  // knowledge-base passages that match this prospect (2026-10-05). "" when
  // there is neither.
  const knowledgeQuery = areKnowledgeQuery(prospect, intel, painSignals, primaryHook, [product?.name ?? "", campaignPurpose(campaign), customInstructions, bodyGuidance]);
  // What this campaign offers: until 2026-12-29 the writer was never told.
  const brief = campaignBriefBlock(campaign, product);
  const brandBlock = await buildBrandContext(campaign.workspaceId, { query: knowledgeQuery, productId: campaign.productId, given: brief });
  const systemContent =
    `You are an elite B2B sales copywriter. You will be given a campaign skeleton and a prospect dossier. Fill in subject+body for each step, keeping the structure, cadence, and CTA pattern from the skeleton. Every message must reference something real about the prospect; their role and what their organization does is enough. Never use generic openers ("I hope this finds you well", "I wanted to reach out").` +
    `\n\n${HUMAN_COPY_RULES}` +
    (brandBlock ? `\n\n${brandBlock}` : "") +
    (brief ? `\n\n${brief}` : "") +
    (customInstructions ? `\n\n## Campaign-specific instructions\n${customInstructions}` : "") +
    (subjectGuidance ? `\n\n## Subject line instructions\n${subjectGuidance}` : "") +
    (bodyGuidance ? `\n\n## Body instructions\n${bodyGuidance}` : "") +
    // The signature is appended verbatim after generation, so the model must
    // NOT invent its own — otherwise every email ends with two sign-offs. With
    // none set it made one up per person: a name on one, a street town on the next.
    `\n\n## Sign-off\nDo NOT write any closing, sign-off, or signature (no "Best,", no name, address, email address or website) — ${signature ? "a fixed signature is appended automatically" : "the sender's own is added where they have set one"}. End the body on the CTA.`;

  const prospectFacts =
    `## Prospect\n- Name: ${printableName(prospect.firstName, prospect.lastName)}\n- Title: ${prospect.title ?? "Unknown"}\n- Company: ${prospect.companyName ?? "Unknown"}\n- Industry: ${prospect.industry ?? "Unknown"}\n\n` +
    (hookIsSourced ? `## Primary hook\nThis happened, and has a source.\n${primaryHook}\n\n` : "");
  // Everything else is the enrichment model's own idea of the person and the
  // company (it is asked to "infer from your knowledge"), so it is offered as
  // that: it once described a loan-software firm as a cryptocurrency one.
  const guesses =
    `## Our own notes (unchecked)\nThese are guesses from their title and industry. Use one to ask a good question. Never state one as something you know about them, and never name a brand, subsidiary, product, project, deal or event of theirs from here. Say what their company does only as far as its name or industry above shows it.\n\n` +
    `- What we think the company does: ${intel.companyOneLiner ?? ""}\n- What we think the person does: ${intel.linkedinSummary ?? ""}\n\n` +
    (hookIsSourced ? "" : `## Primary hook\n${primaryHook}\n\n`) +
    `## Pain signals\n${painSignals.slice(0, 2).map((p) => `- ${p.signal ?? ""}${p.evidence ? `: ${p.evidence}` : ""}`).join("\n") || "(none)"}\n\n`;
  const userContent =
    `## Template (do not change structure, only fill subject + body)\n${JSON.stringify(template.steps, null, 2)}\n\n` +
    prospectFacts +
    guesses +
    `Return one filled step per template step (same stepIndex, day, channel). Keep emails under 120 words, in short paragraphs with a blank line between them, and end every question with a question mark. Use {{firstName}} / {{company}} merge tags where natural. When a step's CTA is to book a meeting, make the ask a Markdown link to the sender's scheduling page — [grab 15 minutes]({{bookingLink}}) — instead of proposing specific times; {{bookingLink}} is substituted at send time. Never paste {{bookingLink}} as a raw token.`;

  const result = await invokeLLM({
    task: "outreach",
    workspaceId: campaign.workspaceId,
    research: { surface: "outreach", campaignId: campaign.id, prospectTitle: prospect.title, industry: prospect.industry },
    messages: [
      { role: "system", content: systemContent },
      { role: "user", content: userContent },
    ],
    // Every step's subject AND body in one response, so this is the call the
    // provider default truncates first — see sequenceMaxTokens.
    maxTokens: sequenceMaxTokens(template.steps.length),
    response_format: {
      type: "json_schema",
      json_schema: {
        name: "personalized_sequence",
        strict: true,
        schema: {
          type: "object",
          properties: {
            steps: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  stepIndex: { type: "number" },
                  day: { type: "number" },
                  channel: { type: "string" },
                  subject: { type: "string" },
                  body: { type: "string" },
                  // No variantKey: the model used to be REQUIRED to return one
                  // with nothing in either prompt explaining what it was, and
                  // whatever it invented became the A/B tab's group-by key.
                  // A variant label is assigned by code or not at all —
                  // shared/variantKeys.ts.
                },
                required: ["stepIndex", "day", "channel", "subject", "body"],
                additionalProperties: false,
              },
            },
          },
          required: ["steps"],
          additionalProperties: false,
        },
      },
    },
  });
  const content = result.choices[0]?.message?.content;
  if (!content) return { steps: [], claims: null };
  const parsed = parseLlmJson(content, "personalizeForProspect");
  // "Return one filled step per template step" is a request, not a guarantee —
  // and this array, not the skeleton, is what becomes the prospect's stored
  // sequence and their areExecutionQueue rows. Bound it to the skeleton so a
  // model that returns extra steps cannot lengthen a campaign nobody asked to
  // lengthen; a SHORT result is reported by the caller, not padded here.
  const written: WrittenStep[] = (parsed.steps ?? []).slice(0, template.steps.length).map((s: any) => {
    // Belt to the template clamp's braces: this array, not the skeleton, is
    // what becomes areExecutionQueue rows, and the writer can invent a channel
    // the skeleton never asked for. A step on a channel with no provider is
    // queued only to be skipped, and enough of them cancel the prospect.
    const channel = isSendableChannel(s.channel) ? String(s.channel).toLowerCase() : "email";
    // Scrub AI tells (em dashes, curly/straight mixes, markdown leaks) —
    // the prompt asks, the scrub guarantees. Runs BEFORE the signature
    // append so the owner's own signature text is never rewritten.
    s = { ...s, subject: humanizeAiCopy(String(s.subject ?? "")) };
    // "[Your name]" and "[calendar link]" are Velocity's to fill, and the viewer shows them as the fields they become.
    const body = fillKnownGaps(humanizeAiCopy(String(s.body ?? "")));
    // The only variant that exists. Assigned here rather than accepted from the
    // model, and normalised again at the read in shared/areSequenceSteps.ts so
    // sequences generated before this still fold into the same cell.
    return { ...s, channel, body, variantKey: DEFAULT_VARIANT_KEY };
  });

  // Clients, results and guides nothing backs up are taken out here, before
  // the signature goes on: the prompt asks, this guarantees (claimCheck.ts).
  const market = await researchContextFor(campaign.workspaceId, { surface: "outreach", campaignId: campaign.id, prospectTitle: prospect.title, industry: prospect.industry });
  const claims = await fixUnbackedClaims({
    workspaceId: campaign.workspaceId,
    steps: written,
    senderFacts: [factsOnly(brandBlock), product && productFactLines(product), campaignPurpose(campaign), customInstructions, subjectGuidance, bodyGuidance, signature, market.block].filter(Boolean).join("\n\n"),
    prospectFacts,
    guesses,
    brief,
  });
  // Append the literal campaign signature to email steps only. Stored on the
  // generated sequence so it's visible in the viewer and goes out on send.
  // Guard against a re-run double-append (force regen reuses the same step).
  const steps = claims.steps.map((s) => {
    if (s.channel !== "email") return s;
    const body = readableEmail(s.body);
    return { ...s, body: signature && !body.includes(signature) ? `${body.trimEnd()}\n\n${signature}` : body };
  });
  return { steps, claims };
}

/**
 * Quality flag, not gate. Records a score the UI surfaces as a Review badge.
 *
 * The evaluator is told what it is looking at (2026-09-04). It used to see
 * the raw steps with `{{firstName}}` / `{{company}}` / `[..]({{bookingLink}})`
 * still in them and no prospect facts at all — so "specificity: verifiable
 * prospect facts referenced" could only be guessed, and the booking link
 * read as a broken CTA. Every sequence on two new campaigns scored 7–8/40
 * across ALL four dimensions, which is the signature of a rubric that
 * cannot see its subject, not of uniformly bad copy. It now receives the
 * dossier the writer had, and the merge/signature mechanics are explained,
 * so a low score means the writing is weak and a high score means it used
 * what was known. Still strict on generic phrases.
 */
async function evaluateSequenceQuality(
  steps: unknown[],
  workspaceId: number,
  facts?: { prospect: typeof prospectQueue.$inferSelect; intel: typeof prospectIntelligence.$inferSelect; brief?: string },
): Promise<{ score: number; breakdown: Record<string, number>; feedback: string }> {
  if (!Array.isArray(steps) || steps.length === 0) return { score: 0, breakdown: {}, feedback: "Empty sequence" };
  const known = facts
    ? (() => {
        const p = facts.prospect, i = facts.intel;
        const pains = intelArray<{ signal?: string; evidence?: string }>(i.painSignals)
          .filter((x) => x && typeof x === "object" && (x.signal || x.evidence)).slice(0, 3);
        const { hook } = primaryHookOf(i);
        return [
          `- Name: ${printableName(p.firstName, p.lastName)}`,
          `- Title: ${p.title ?? "unknown"}`,
          `- Company: ${p.companyName ?? "unknown"}${p.industry ? ` (${p.industry})` : ""}`,
          i.companyOneLiner ? `- Company one-liner: ${i.companyOneLiner}` : null,
          i.linkedinSummary ? `- LinkedIn summary: ${String(i.linkedinSummary).slice(0, 400)}` : null,
          hook ? `- Primary hook: ${hook}` : null,
          pains.length ? `- Pain signals: ${pains.map((x) => `${x.signal ?? ""}${x.evidence ? ` (${x.evidence})` : ""}`).join("; ")}` : null,
        ].filter(Boolean).join("\n");
      })()
    : "(no dossier supplied — judge specificity only on what the text itself names)";
  const result = await invokeLLM({
    workspaceId,
    task: "scoring",
    messages: [
      { role: "system", content:
        `You are a cold email quality evaluator. Score the sequence on 4 dimensions, each 0-10. Be strict — generic phrases, lack of personalisation, or weak CTAs should score low.\n\n` +
        `How to read the text:\n` +
        `- {{firstName}}, {{company}} and similar tags are merge fields filled with the real values at send time; treat them as the correct name/company, not as missing personalisation.\n` +
        `- A Markdown link whose target is {{bookingLink}} is a working scheduling page; it is a clear, low-friction CTA.\n` +
        `- A fixed sign-off block at the end of a body is appended by the system; do not score it.\n` +
        `- Specificity means the copy USES the facts listed under "What the writer knew". If the dossier is thin, score how well the copy uses what exists, and do not penalise it for facts nobody had — but do penalise invented claims about the prospect.` +
        (facts?.brief ? `\n- Clarity means the reader can tell what is on offer, and that it is what the campaign is about. An email about something else scores 0 to 3 on clarity, however well it reads.` : "") },
      { role: "user", content: `${facts?.brief ? `${facts.brief}\n\n` : ""}## What the writer knew about the prospect\n${known}\n\n## Sequence to evaluate\n${JSON.stringify(steps, null, 2)}\n\nScore (0-10 each):\n1. Specificity (uses the known facts; no invented ones)\n2. Clarity (value prop clear)\n3. Brevity (<150 words per email)\n4. CTA (clear, low-friction)` },
    ],
    response_format: {
      type: "json_schema",
      json_schema: {
        name: "sequence_quality",
        strict: true,
        schema: {
          type: "object",
          properties: {
            specificity: { type: "number" },
            clarity: { type: "number" },
            brevity: { type: "number" },
            cta: { type: "number" },
            totalScore: { type: "number" },
            feedback: { type: "string" },
          },
          required: ["specificity", "clarity", "brevity", "cta", "totalScore", "feedback"],
          additionalProperties: false,
        },
      },
    },
  });
  const content = result.choices[0]?.message?.content;
  if (!content) return { score: 0, breakdown: {}, feedback: "Eval LLM returned no content" };
  const data = parseLlmJson(content, "evaluateSequenceQuality");
  const breakdown = { specificity: data.specificity, clarity: data.clarity, brevity: data.brevity, cta: data.cta };
  return {
    // The TOTAL is arithmetic, so it is done here, not by the model. The
    // model's own `totalScore` was trusted until 2026-09-06, and it often
    // returned an average or a single dimension: a sequence whose four
    // dimensions read 7/8/9/7 came back as "8/40" — the bimodal 7-8 vs 32
    // split across a whole campaign was this, not two kinds of copy.
    score: sumQualityBreakdown(breakdown),
    breakdown,
    feedback: String(data.feedback ?? ""),
  };
}

/** 0–40 from the four 0–10 dimensions; a missing or non-numeric dimension counts 0. */
export function sumQualityBreakdown(b: Record<string, unknown> | null | undefined): number {
  const dim = (k: string) => { const n = Number((b as Record<string, unknown> | null)?.[k]); return Number.isFinite(n) ? Math.min(10, Math.max(0, n)) : 0; };
  return Math.round(dim("specificity") + dim("clarity") + dim("brevity") + dim("cta"));
}

/** Result the awaited generateSequence mutation returns so the client
 *  can render a useful toast + invalidate caches with concrete numbers. */
export interface SequenceAgentResult {
  ok: boolean;
  reused: boolean;
  steps: number;
  qualityScore: number;
  durationMs: number;
  prospectId: number;
  /** With `onlyIfClean`: the new copy broke an avoid rule, or claims something nothing backs up, and was NOT saved; the reason. */
  held?: string;
}

/** Persist a log row tied to the campaign. Best-effort: never throws,
 *  never blocks the agent. Surfaces in the unified Logs tab. */
async function emitSeqLog(
  db: any,
  workspaceId: number,
  campaignId: number,
  level: "info" | "warn" | "error",
  phase: string,
  message: string,
  details?: unknown,
): Promise<void> {
  try {
    // Campaign logs are read by members: "Source N", never a vendor's name.
    const { forMembers } = await import("../../services/prospectPool");
    await db.insert(areEngineLogs).values({
      workspaceId,
      campaignId,
      phase,
      level,
      message: (await forMembers(message)).slice(0, 500),
      details: details === undefined ? null : (details as any),
    });
  } catch (e) {
    console.error("[runSequenceAgent] emitSeqLog failed:", e);
  }
}

/**
 * Generate the sequence for one prospect. Awaited; throws with a clear
 * message on every failure mode so the caller can surface it. Emits
 * `sequence.*` log entries at every phase boundary for the Logs tab.
 *
 * Idempotency: if the prospect already has a non-empty generatedSequence
 * and force=false, returns immediately with reused=true. Pass force=true
 * to bypass and regenerate (used by a future Regenerate action).
 */
/** The prospect or campaign is not this workspace's (or not each other's). */
export class SequenceTargetNotFound extends Error {}

export async function runSequenceAgent(
  prospectId: number,
  workspaceId: number,
  campaignId: number,
  options: {
    force?: boolean;
    allowWithoutIntel?: boolean;
    /**
     * Draft, and save only copy that breaks no avoid rule (audit A13). For a
     * caller that will copy the result straight into scheduled sends: held
     * copy is then not saved at all, the prospect keeps what it had, and the
     * result says why in `held`.
     */
    onlyIfClean?: boolean;
  } = {},
): Promise<SequenceAgentResult> {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");

  const startedAt = Date.now();
  /**
   * 🔴 EVERY READ AND WRITE HERE IS SCOPED TO THE WORKSPACE (audit 2026-10-20,
   * C6). generateSequence passes a member's prospectId and campaignId
   * straight in, and these three reads — and the dossier writes below — keyed
   * on the bare ids. Copy written for one tenant's campaign could be planted
   * on another tenant's prospect, and THEIR engine would then send it. The
   * prospect must also belong to the campaign it is being written for.
   * Throws SequenceTargetNotFound so the router can answer NOT_FOUND.
   */
  const [prospect] = await db.select().from(prospectQueue)
    .where(and(eq(prospectQueue.id, prospectId), eq(prospectQueue.workspaceId, workspaceId))).limit(1);
  let [intel] = await db.select().from(prospectIntelligence)
    .where(and(eq(prospectIntelligence.prospectQueueId, prospectId), eq(prospectIntelligence.workspaceId, workspaceId))).limit(1);
  const [campaign] = await db.select().from(areCampaigns)
    .where(and(eq(areCampaigns.id, campaignId), eq(areCampaigns.workspaceId, workspaceId))).limit(1);

  if (!prospect || prospect.campaignId !== campaignId) throw new SequenceTargetNotFound(`Prospect ${prospectId} not found in campaign ${campaignId}`);
  if (!campaign) throw new SequenceTargetNotFound(`Campaign ${campaignId} not found`);
  if (!intel && !options.allowWithoutIntel) {
    // The prospect was never enriched (or enrichment failed). Without
    // intel there's nothing to personalize against. The AUTONOMOUS path keeps
    // refusing — an unenriched prospect is a data gap the engine should not
    // paper over on its own.
    await emitSeqLog(db, workspaceId, campaignId, "warn", "sequence.skip",
      `Cannot generate sequence — prospect "${prospect.firstName} ${prospect.lastName}" has no enrichment data. Run enrichment first.`,
      { prospectId, reason: "no_intel" });
    throw new Error("Prospect has no enrichment data — enrich it first, then generate the sequence");
  }

  // A HUMAN asked for this one specifically (owner ask 2026-08-14: "make it so
  // I can send anyone manually, even if they're not enriched"). The refusal
  // above was not really about personalisation — personalizeForProspect and
  // primaryHookOf both degrade to the prospect's own name/title/company and a
  // generic hook. It was about storage: the generated sequence is saved ONTO
  // the intelligence row, so with no row there is nowhere to put it. Create the
  // empty dossier, then take the normal path.
  if (!intel) {
    await emitSeqLog(db, workspaceId, campaignId, "info", "sequence.no_intel_manual",
      `Generating a sequence for "${prospect.firstName} ${prospect.lastName}" WITHOUT enrichment (manual request) — copy will personalise from their title and company only`,
      { prospectId });
    await db.insert(prospectIntelligence).values({
      prospectQueueId: prospectId,
      workspaceId,
      enrichmentConfidence: 0,
    } as never);
    [intel] = await db.select().from(prospectIntelligence)
      .where(and(eq(prospectIntelligence.prospectQueueId, prospectId), eq(prospectIntelligence.workspaceId, workspaceId))).limit(1);
    if (!intel) throw new Error("Could not create a dossier row for this prospect");
  }

  // Idempotency: don't waste LLM tokens if a sequence already exists.
  const existing = (intel.generatedSequence as unknown[]) ?? [];
  if (!options.force && Array.isArray(existing) && existing.length > 0) {
    await emitSeqLog(db, workspaceId, campaignId, "info", "sequence.reuse",
      `Sequence already exists for ${prospect.firstName} ${prospect.lastName} (${existing.length} steps) — reusing without regeneration`,
      { prospectId, steps: existing.length });
    return { ok: true, reused: true, steps: existing.length, qualityScore: intel.sequenceQualityScore ?? 0, durationMs: 0, prospectId };
  }

  await emitSeqLog(db, workspaceId, campaignId, "info", "sequence.start",
    `Sequence generation started for ${prospect.firstName} ${prospect.lastName}`, { prospectId, force: !!options.force });

  try {
    // Fixed copy (phase 6): the campaign carries one template per step and
    // every prospect gets the same steps — merge tags resolve at dispatch
    // through applyMerge, exactly as generated copy does. No LLM call, no
    // quality pass; this is the Sequences product's model as an engine mode.
    if ((campaign as { copyMode?: string }).copyMode === "fixed") {
      const raw = Array.isArray((campaign as { fixedSteps?: unknown }).fixedSteps) ? ((campaign as { fixedSteps: unknown[] }).fixedSteps) : [];
      const steps = raw.map((s, i) => {
        const x = (s ?? {}) as Record<string, unknown>;
        return {
          stepIndex: typeof x.stepIndex === "number" ? x.stepIndex : i,
          day: typeof x.day === "number" ? x.day : i * DEFAULT_STEP_GAP_DAYS,
          channel: x.channel === "linkedin" ? "linkedin" : "email",
          subject: String(x.subject ?? ""),
          body: String(x.body ?? ""),
          variantKey: DEFAULT_VARIANT_KEY,
        };
      }).filter((s) => s.subject.trim() || s.body.trim());
      if (steps.length === 0) throw new Error("This fixed-copy campaign has no steps yet — add at least one step with a subject or body");
      const fixedPatch = {
        generatedSequence: steps,
        sequenceQualityScore: null,
        sequenceQualityBreakdown: { fixed: true, note: "Fixed-copy campaign: identical steps for every prospect; no quality pass" },
        sequenceRewriteCount: 0,
        // Every write of the steps bumps the version a step edit checks (A75).
        sequenceVersion: sql`${prospectIntelligence.sequenceVersion} + 1`,
        // A person wrote this copy; the research avoid-rule hold is for AI copy.
        copyHoldReason: null,
        // Results still count who it went to (phase 6); there is no check to tag pains.
        ...researchUseColumns(await researchMatchFor(workspaceId, { campaignId, prospectTitle: prospect.title, industry: prospect.industry }), null, { hookType: "fixed", steps }),
      };
      await db.update(prospectIntelligence).set(fixedPatch as never)
        .where(and(eq(prospectIntelligence.prospectQueueId, prospectId), eq(prospectIntelligence.workspaceId, workspaceId)));
      const durationMs = Date.now() - startedAt;
      await emitSeqLog(db, workspaceId, campaignId, "info", "sequence.fixed",
        `Fixed-copy steps assigned to ${prospect.firstName} ${prospect.lastName} — ${steps.length} steps, no generation`, { prospectId, steps: steps.length, durationMs });
      return { ok: true, reused: false, steps: steps.length, qualityScore: 0, durationMs, prospectId };
    }

    // (1) Ensure the campaign template exists (one LLM call, cached forever).
    const template = await generateCampaignTemplate(campaign, false);
    if (template.steps.length === 0) {
      throw new Error("Campaign template generation returned 0 steps — check the campaign's sequencePrompt + LLM provider");
    }
    await emitSeqLog(db, workspaceId, campaignId, "info", "sequence.template",
      `Campaign template ready: ${template.steps.length} step skeleton (cached)`, { prospectId, steps: template.steps.length });

    // (2) Personalize for this prospect (one LLM call).
    const product = await productFacts(db, workspaceId, campaign.productId);
    const { steps, claims } = await personalizeForProspect(template, prospect, intel, campaign, product);
    if (steps.length === 0) {
      throw new Error("Personalization returned 0 steps — LLM did not respond with parseable JSON");
    }
    // A prospect who ends up with fewer steps than the skeleton has is a
    // silently shorter sequence — the usual cause is a truncated LLM response.
    // Recorded, not repaired: there is no copy to invent for the missing steps.
    if (steps.length !== template.steps.length) {
      await emitSeqLog(db, workspaceId, campaignId, "warn", "sequence.personalize",
        `Personalization returned ${steps.length} of ${template.steps.length} skeleton steps for ${prospect.firstName} ${prospect.lastName} - the sequence is short`,
        { prospectId, steps: steps.length, expected: template.steps.length });
    }
    await emitSeqLog(db, workspaceId, campaignId, "info", "sequence.personalize",
      `Personalized ${steps.length} steps for ${prospect.firstName} ${prospect.lastName}`, { prospectId, steps: steps.length });

    if (claims?.fixed.length) {
      await emitSeqLog(db, workspaceId, campaignId, "info", "sequence.claims",
        `Wrote ${claims.fixed.length} of ${prospect.firstName} ${prospect.lastName}'s emails again without claims nothing backs up`,
        { prospectId, emails: claims.fixed.map((f) => ({ email: f.step + 1, claims: f.claims })) });
    }

    // (3) Single-pass quality flag — judged against the dossier the writer had.
    const quality = await evaluateSequenceQuality(steps, workspaceId, { prospect, intel, brief: campaignBriefBlock(campaign, product) });
    await emitSeqLog(db, workspaceId, campaignId, "info", "sequence.eval",
      `Quality: ${quality.score}/40`, { prospectId, score: quality.score, breakdown: quality.breakdown });

    // (4) The brief check (phase 3): the research's avoid rules. A break holds
    // the sequence: enrollment skips it until a person releases or regenerates
    // it. The same call tags the pains and lead-with points the copy uses, which
    // results count (phase 6). Runs only when the matched research has any of
    // them; a check that cannot run holds nothing and says so.
    const brief = await checkBrief(workspaceId, { campaignId, prospectTitle: prospect.title, industry: prospect.industry }, steps);
    // A claim still standing after the rewrite holds it too: a person can say
    // whether it is true, and nobody else can.
    const copyHoldReason = holdReason(brief.violations) || claimHoldReason(claims?.left ?? []) || null;
    if (brief.error) {
      await emitSeqLog(db, workspaceId, campaignId, "warn", "sequence.avoid",
        `Could not check ${prospect.firstName} ${prospect.lastName}'s copy against your research's avoid rules: ${brief.error.slice(0, 200)}`, { prospectId });
    }
    if (copyHoldReason && options.onlyIfClean) {
      await emitSeqLog(db, workspaceId, campaignId, "warn", "sequence.avoid",
        `Did not use the new copy for ${prospect.firstName} ${prospect.lastName}: ${copyHoldReason}. Their current sequence is unchanged.`, { prospectId, violations: brief.violations });
      return { ok: false, reused: false, steps: steps.length, qualityScore: quality.score, durationMs: Date.now() - startedAt, prospectId, held: copyHoldReason };
    } else if (copyHoldReason) {
      await emitSeqLog(db, workspaceId, campaignId, "warn", "sequence.avoid",
        `Held ${prospect.firstName} ${prospect.lastName}'s sequence for review. ${copyHoldReason}`, { prospectId, violations: brief.violations });
    }

    // Save sequence + quality flag (and the hold, cleared when the new copy is clean).
    await db.update(prospectIntelligence).set({
      generatedSequence: steps,
      sequenceQualityScore: quality.score,
      sequenceQualityBreakdown: { ...quality.breakdown, feedback: quality.feedback, ...(brief.violations.length ? { avoidViolations: brief.violations } : {}) },
      sequenceRewriteCount: 0,
      // Every write of the steps bumps the version a step edit checks (A75).
      sequenceVersion: sql`${prospectIntelligence.sequenceVersion} + 1`,
      copyHoldReason,
      ...researchUseColumns(brief, brief, { hookType: primaryHookOf(intel).hookType, steps }),
    }).where(and(eq(prospectIntelligence.prospectQueueId, prospectId), eq(prospectIntelligence.workspaceId, workspaceId)));

    // Refresh A/B Variants — opener-only (variant A, the only one that exists).
    // Campaign-level upsert so the tab picks up the new opener on next query;
    // subject/body are therefore the MOST RECENTLY generated prospect's copy,
    // shown as an example, while `sent` aggregates every prospect's sends.
    //
    // stepIndex comes from the STEP, via the same rule the execution queue uses
    // (shared/areSequenceSteps.ts). It was hardcoded to 1 while the queue keyed
    // the opener at 0, and getAbVariantStats joins the two on
    // `${stepIndex}:${variantKey}` — so this row never reached the cell holding
    // the sends, and instead minted a phantom cell one step along at 0 sends.
    const opener = steps[0];
    if (opener) {
      // Clamped to the column widths (hookType varchar(64), subjectLine
      // varchar(240)): hookType can carry an LLM-authored value from the enrich
      // agent's hooks, and an over-long string fails this INSERT at RUNTIME
      // only — tsc and esbuild both pass it.
      const { hookType } = primaryHookOf(intel);
      const subjectLine = String(opener.subject ?? "").substring(0, 240);
      const bodyPreview = String(opener.body ?? "").substring(0, 300);
      await db.insert(areAbVariants).values({
        workspaceId,
        campaignId,
        stepIndex: stepIndexOf(opener, 0),
        variantKey: normalizeVariantKey(opener.variantKey),
        hookType: hookType.substring(0, 64),
        subjectLine,
        bodyPreview,
      }).onDuplicateKeyUpdate({
        // hookType too: it is a label for the copy in the same row, so leaving
        // it stale would describe the previous prospect's hook.
        set: { hookType: hookType.substring(0, 64), subjectLine, bodyPreview },
      });
    }

    const durationMs = Date.now() - startedAt;
    await emitSeqLog(db, workspaceId, campaignId, "info", "sequence.complete",
      `Sequence generated for ${prospect.firstName} ${prospect.lastName} — ${steps.length} steps, quality ${quality.score}/40, ${durationMs}ms`,
      { prospectId, steps: steps.length, qualityScore: quality.score, durationMs });

    return { ok: true, reused: false, steps: steps.length, qualityScore: quality.score, durationMs, prospectId };
  } catch (err) {
    const msg = (err as Error)?.message ?? String(err);
    await emitSeqLog(db, workspaceId, campaignId, "error", "sequence.error",
      `Sequence generation failed for ${prospect.firstName} ${prospect.lastName}: ${msg}`,
      { prospectId, error: msg, stack: (err as Error)?.stack });
    throw err;
  }
}

/* ─── Re-evaluate All, in the background (audit A11) ──────────────────────── */

/**
 * One rejection re-scored. Only while it is still the engine's score
 * rejection: a person may have restored or rejected it since the run began.
 * One that now clears the line goes back to pending, and its rejection reason
 * and date stay as the record of why it had been out. Returns whether it
 * re-qualified.
 */
async function reEvaluateOneRejection(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  workspaceId: number,
  prospectId: number,
  threshold: number,
): Promise<boolean> {
  const [p] = await db.select().from(prospectQueue)
    .where(and(eq(prospectQueue.id, prospectId), eq(prospectQueue.workspaceId, workspaceId))).limit(1);
  if (!p || p.sequenceStatus !== "skipped" || !isScoreRejection(p)) return false;
  const [camp] = await db.select({ icpOverrides: areCampaigns.icpOverrides, productId: areCampaigns.productId }).from(areCampaigns)
    .where(and(eq(areCampaigns.id, p.campaignId), eq(areCampaigns.workspaceId, workspaceId))).limit(1);
  const { icp } = await icpForCampaign(db, workspaceId, camp);
  const effectiveIcp = buildEffectiveIcp(icp, camp?.icpOverrides);
  if (!effectiveIcp) throw new Error("No active ICP profile or campaign targeting");
  const match = await scoreIcpMatch(p, effectiveIcp, workspaceId);
  const requalifies = match.score >= threshold;
  await db.update(prospectQueue).set({
    icpMatchScore: match.score,
    icpMatchBreakdown: JSON.stringify(match.breakdown),
    ...(requalifies ? { sequenceStatus: "pending" as const } : {}),
  }).where(and(
    eq(prospectQueue.id, prospectId),
    eq(prospectQueue.workspaceId, workspaceId),
    eq(prospectQueue.sequenceStatus, "skipped"),
    isNull(prospectQueue.rejectedByUserId),
  ));
  return requalifies;
}

registerJobKind<ReevalAllPayload>(REEVAL_ALL_JOB, {
  async step(job, payload, budgetMs) {
    const db = await getDb();
    if (!db) throw new Error("Database unavailable");
    const until = Date.now() + budgetMs;
    const ids = payload.prospectIds ?? [];
    let i = job.resumeFrom;
    let done = 0;
    const failures: Array<{ id: number; error: string }> = [];
    while (i < ids.length && Date.now() < until) {
      let requalified = false;
      try {
        requalified = await reEvaluateOneRejection(db, job.workspaceId, ids[i], payload.threshold);
        done++;
      } catch (e) {
        failures.push({ id: ids[i], error: ((e as Error)?.message ?? String(e)).slice(0, 200) });
      }
      await db.update(reevalRuns)
        .set({ processed: sql`${reevalRuns.processed} + 1`, ...(requalified ? { requalified: sql`${reevalRuns.requalified} + 1` } : {}) })
        .where(and(eq(reevalRuns.id, payload.runId), eq(reevalRuns.workspaceId, job.workspaceId)));
      i++;
    }
    return { cursor: i, done, failures, finished: i >= ids.length, message: `Re-evaluated ${i} of ${ids.length}` };
  },
});

/* ─── Prospects-tab filters ─────────────────────────────────────────────── */

const escapeLike = (v: string) => v.replace(/[\\%_]/g, (m) => `\\${m}`);

/**
 * Search on the Prospects tab (A45): every word must appear in a name, email,
 * company or title — on the queue row or on the person it links to, since the
 * tab shows the person's values when there is one. Needs `prospects` joined.
 */
function queueSearchConditions(term: string | null | undefined): SQL[] {
  return searchWords(term).map((w) => {
    const s = `%${escapeLike(w)}%`;
    return or(
      like(prospectQueue.firstName, s), like(prospectQueue.lastName, s), like(prospectQueue.email, s),
      like(prospectQueue.companyName, s), like(prospectQueue.title, s),
      like(prospects.firstName, s), like(prospects.lastName, s), like(prospects.email, s), like(prospects.company, s),
    )!;
  });
}

// The queue row's person, scoped on BOTH sides (joining on the id alone is
// the shape that once leaked across tenants, 24c720e).
const personJoin = and(eq(prospects.id, prospectQueue.personProspectId), eq(prospects.workspaceId, prospectQueue.workspaceId));

export interface QueueRowFilter {
  campaignId: number;
  view?: ProspectView;
  sequenceStatus?: string;
  enrichmentStatus?: string;
  search?: string;
  /** Accepted and never applied until audit 2026-10-20, A41. */
  minIcpScore?: number;
  /** Only the people whose email waits for a confirmed address, whatever the view (the caller adds emailGate's addressHoldRows). */
  addressOnHold?: boolean;
}

/**
 * The rows `list` returns, as one WHERE (tracker 12, 13; A45). `statusCounts`
 * counts with the same view statuses and the same search, so the number on a
 * chip and the rows under it are one set. An explicit sequenceStatus wins
 * over a view; with neither, rejected and staged rows stay out, as before.
 */
export function queueRowsWhere(workspaceId: number, f: QueueRowFilter): SQL {
  const conditions: SQL[] = [
    eq(prospectQueue.workspaceId, workspaceId),
    eq(prospectQueue.campaignId, f.campaignId),
  ];
  if (f.enrichmentStatus) {
    conditions.push(eq(prospectQueue.enrichmentStatus, f.enrichmentStatus as "pending" | "enriching" | "complete" | "failed"));
  }
  if (f.sequenceStatus) {
    conditions.push(eq(prospectQueue.sequenceStatus, f.sequenceStatus as "pending" | "approved" | "enrolled" | "skipped" | "completed" | "replied" | "paused" | "canceled" | "sourcing"));
  } else if (f.addressOnHold) {
    conditions.push(inArray(prospectQueue.sequenceStatus, [...ADDRESS_HOLD_STATUSES]));
  } else if (f.view) {
    conditions.push(inArray(prospectQueue.sequenceStatus, [...PROSPECT_VIEWS[f.view]]));
  } else {
    // Rejected prospects (reject/bulkReject set sequenceStatus="skipped")
    // belong in the Rejections tab only — getRejectionStats selects exactly
    // these. Exclude them from the review queue so the two tabs are
    // complementary (a prospect is in Prospects XOR Rejections). Callers
    // that explicitly ask for sequenceStatus="skipped" still get them.
    conditions.push(ne(prospectQueue.sequenceStatus, "skipped"));
    // The no-email door (owner rule 2026-09-16): staged candidates the
    // enrich phase is still finding addresses for are NOT in the queue —
    // the Prospects tab shows them only via the explicit filter.
    conditions.push(ne(prospectQueue.sequenceStatus, "sourcing"));
  }
  if (f.minIcpScore != null) conditions.push(gte(prospectQueue.icpMatchScore, f.minIcpScore));
  conditions.push(...queueSearchConditions(f.search));
  return and(...conditions)!;
}

/**
 * Reject or skip one prospect (audit 2026-10-20, A51). Both used to set
 * `skipped` on any row whatever its state: a prospect who had replied lost
 * that record, and one mid-sequence kept their scheduled steps. Now a replied
 * or finished prospect is refused (that history is the record — Suppress is
 * the way to stop contact), and anyone else's unsent steps stop with the row.
 * Already skipped is a no-op.
 */
async function takeOutOfCampaign(
  ctx: { workspace: { id: number }; user: { id: number } },
  prospectId: number,
  opts: { reject: boolean; reason?: string },
): Promise<{ success: true; before: string; stepsStopped: number }> {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
  const ws = ctx.workspace.id;
  const [cur] = await db.select({ sequenceStatus: prospectQueue.sequenceStatus }).from(prospectQueue)
    .where(and(eq(prospectQueue.id, prospectId), eq(prospectQueue.workspaceId, ws))).limit(1);
  if (!cur) throw new TRPCError({ code: "NOT_FOUND" });
  const row = { status: cur.sequenceStatus };
  if (row.status === "skipped") return { success: true, before: "skipped", stepsStopped: 0 };
  if (row.status === "replied" || row.status === "completed") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `This prospect has ${row.status === "replied" ? "replied" : "finished their sequence"}, so it stays as it is. Use Suppress if they must not be contacted again.`,
    });
  }
  const reason = opts.reason?.trim() || undefined;
  const res = await db.update(prospectQueue).set(opts.reject
    ? { sequenceStatus: "skipped", rejectedAt: new Date(), rejectedByUserId: ctx.user.id, rejectionKind: "person", rejectionReason: reason ?? null }
    // A person's Skip is a person's decision too (F19).
    : { sequenceStatus: "skipped", rejectionKind: "person" },
  ).where(and(
    eq(prospectQueue.id, prospectId),
    eq(prospectQueue.workspaceId, ws),
    // Only from the state just read: a reply landing in between wins.
    eq(prospectQueue.sequenceStatus, row.status),
  ));
  if (affectedRowsOf(res) !== 1) {
    throw new TRPCError({ code: "CONFLICT", message: "This prospect changed while you were looking at it. Refresh and try again." });
  }
  const stepsStopped = await stopProspectSteps(db, ws, prospectId, `${opts.reject ? "Rejected" : "Skipped"}${reason ? ` — ${reason}` : ""}`);
  return { success: true, before: row.status, stepsStopped };
}

/* ─── Router ─────────────────────────────────────────────────────────────── */

/** Who Enrich batch works, and its count counts: people still in play in the campaign. */
export const ENRICH_BATCH_STATUSES = ["pending", "approved", "enrolled", "paused"] as const;

export const prospectsRouter = router({
  /**
   * How many of the campaign's prospects are in each state, counted in SQL
   * (A45): the Prospects tab counted the 100 rows it had loaded, so its badge
   * and its "awaiting approval" stopped at 100.
   */
  statusCounts: workspaceProcedure
    .input(z.object({
      campaignId: z.number(),
      // The tab's current filters (tracker 12, 13; A45): `byEnrichment` and
      // `matching` count what `list` would return for them.
      view: z.enum(PROSPECT_VIEW_KEYS as [ProspectView, ...ProspectView[]]).optional(),
      enrichmentStatus: z.enum(ENRICHMENT_STATES).optional(),
      search: z.string().max(200).optional(),
      addressOnHold: z.boolean().optional(),
    }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) return { inQueue: 0, pendingEnrich: 0, awaitingApproval: 0, byStatus: {} as Record<string, number>, byView: {} as Record<ProspectView, number>, byEnrichment: {} as Record<string, number>, matching: 0, addressOnHold: 0 };
      const base = [eq(prospectQueue.workspaceId, ctx.workspace.id), eq(prospectQueue.campaignId, input.campaignId)];
      const cellsOf = (searchConds: SQL[]) => {
        const q = db.select({ seq: prospectQueue.sequenceStatus, enr: prospectQueue.enrichmentStatus, n: sql<number>`count(*)` })
          .from(prospectQueue);
        return (searchConds.length ? q.leftJoin(prospects, personJoin) : q)
          .where(and(...base, ...searchConds))
          .groupBy(prospectQueue.sequenceStatus, prospectQueue.enrichmentStatus);
      };
      const rows = await cellsOf([]);
      const byStatus: Record<string, number> = {};
      let inQueue = 0, pendingEnrich = 0, awaitingApproval = 0;
      for (const r of rows) {
        const n = Number(r.n);
        byStatus[String(r.seq)] = (byStatus[String(r.seq)] ?? 0) + n;
        // The review queue is what list shows with no status filter.
        if (r.seq === "skipped" || r.seq === "sourcing") continue;
        inQueue += n;
        if (r.enr === "pending" && (ENRICH_BATCH_STATUSES as readonly string[]).includes(String(r.seq))) pendingEnrich += n;
        if (r.seq === "pending" && r.enr === "complete") awaitingApproval += n;
      }
      const inView = (seq: unknown, view: ProspectView) => (PROSPECT_VIEWS[view] as readonly string[]).includes(String(seq));
      const byView = Object.fromEntries(PROSPECT_VIEW_KEYS.map((v) => [v, 0])) as Record<ProspectView, number>;
      for (const r of rows) for (const v of PROSPECT_VIEW_KEYS) if (inView(r.seq, v)) byView[v] += Number(r.n);
      // Within the chosen view and search: one count per enrichment state,
      // and how many rows the list has for the filters as set (its pages).
      const searchConds = queueSearchConditions(input.search);
      // People whose email waits for a confirmed address (emailGate): a filter
      // of its own beside the views, with its own count.
      const emails = await campaignEmails(db, ctx.workspace.id, input.campaignId);
      const heldCells = (conds: SQL[]) => db.select({ seq: prospectQueue.sequenceStatus, enr: prospectQueue.enrichmentStatus, n: sql<number>`count(*)` })
        .from(prospectQueue)
        .leftJoin(prospectIntelligence, and(eq(prospectIntelligence.prospectQueueId, prospectQueue.id), eq(prospectIntelligence.workspaceId, prospectQueue.workspaceId)))
        .leftJoin(prospects, personJoin)
        .where(and(...base, ...conds, addressHoldRows(db)))
        .groupBy(prospectQueue.sequenceStatus, prospectQueue.enrichmentStatus);
      const addressOnHold = emails ? (await heldCells([])).reduce((n, r) => n + Number(r.n), 0) : 0;
      const searched = input.addressOnHold ? (emails ? await heldCells(searchConds) : []) : searchConds.length ? await cellsOf(searchConds) : rows;
      const byEnrichment: Record<string, number> = Object.fromEntries(ENRICHMENT_STATES.map((e) => [e, 0]));
      let matching = 0;
      for (const r of searched) {
        if (!input.addressOnHold && !inView(r.seq, input.view ?? "all")) continue;
        byEnrichment[String(r.enr)] = (byEnrichment[String(r.enr)] ?? 0) + Number(r.n);
        if (!input.enrichmentStatus || r.enr === input.enrichmentStatus) matching += Number(r.n);
      }
      return { inQueue, pendingEnrich, awaitingApproval, byStatus, byView, byEnrichment, matching, addressOnHold };
    }),

  list: workspaceProcedure
    .input(
      z.object({
        campaignId: z.number(),
        enrichmentStatus: z.string().optional(),
        sequenceStatus: z.string().optional(),
        /** A Prospects-tab view (shared/areProspectViews.ts); sequenceStatus wins over it. */
        view: z.enum(PROSPECT_VIEW_KEYS as [ProspectView, ...ProspectView[]]).optional(),
        search: z.string().max(200).optional(),
        minIcpScore: z.number().min(0).max(100).optional(),
        /** Only people whose email waits for a confirmed address; wins over a view. */
        addressOnHold: z.boolean().optional(),
        // A page, as People's list is (audit 2026-10-20, A41): with no cap one
        // call read a whole campaign's people and their addresses at once.
        limit: z.number().int().min(1).max(200).default(50),
        offset: z.number().int().min(0).default(0),
      }),
    )
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      /**
       * How many verified intent signals the enrichment pass found.
       *
       * `triggerEvents` and `painSignals` are the two arrays that describe a
       * reason to reach out NOW, as opposed to icpMatchScore which describes
       * whether this is the right kind of person at all. techStack and
       * recentNews are deliberately excluded: the first is fit, the second is
       * ambient company noise that is often nothing to do with buying.
       */
      const intentSignals = sql<number>`(
        COALESCE(JSON_LENGTH(${prospectIntelligence.triggerEvents}), 0)
        + COALESCE(JSON_LENGTH(${prospectIntelligence.painSignals}), 0)
      )`;

      /**
       * F17's territory verdict, computed per row rather than stored.
       *
       * Deliberately not a column: the verdict is a function of the row's place
       * AND the campaign's current places, so a stored one would go stale the
       * moment someone retargets the campaign — and a stale "outside" is the
       * kind of wrong number this phase exists to remove. One read of the ICP
       * per request, then a pure function per row.
       */
      const [verdictCampaign] = await db
        .select({ icpOverrides: areCampaigns.icpOverrides, productId: areCampaigns.productId })
        .from(areCampaigns)
        .where(and(eq(areCampaigns.id, input.campaignId), eq(areCampaigns.workspaceId, ctx.workspace.id)))
        .limit(1);
      const emails = await campaignEmails(db, ctx.workspace.id, input.campaignId);
      if (input.addressOnHold && !emails) return [];
      const { icp: verdictIcp } = await icpForCampaign(db, ctx.workspace.id, verdictCampaign);
      const targetPlaces = parseTargetPlaces(
        scoringTargetsOf(buildEffectiveIcp(verdictIcp, verdictCampaign?.icpOverrides), verdictCampaign?.icpOverrides).geos,
      );

      const rows = await db
        .select({
          ...getTableColumns(prospectQueue),
          intentSignals,
          // Canonical person (People-as-master, migration 0153). The queue
          // columns stay as the engine/display fallback; when a person is
          // linked the tab renders THESE — one record, N campaigns.
          personFirstName: prospects.firstName,
          personLastName: prospects.lastName,
          personTitle: prospects.title,
          personCompany: prospects.company,
          personCompanyDomain: prospects.companyDomain,
          personEmail: prospects.email,
          personEmailStatus: prospects.emailStatus,
          personCatchAllEmail: prospects.catchAllEmail,
          personPhone: prospects.phone,
          personLinkedinUrl: prospects.linkedinUrl,
          personCity: prospects.city,
          personState: prospects.state,
          personCountry: prospects.country,
          personImageUrl: prospects.profileImageUrl,
          personImageSource: prospects.profileImageSource,
          personImageStatus: prospects.profileImageStatus,
        })
        .from(prospectQueue)
        // Scoped on BOTH sides. prospect_intelligence carries its own
        // workspaceId and joining on the queue id alone is the shape that made
        // websiteVisits leak across tenants (24c720e).
        .leftJoin(
          prospectIntelligence,
          and(
            eq(prospectIntelligence.prospectQueueId, prospectQueue.id),
            eq(prospectIntelligence.workspaceId, prospectQueue.workspaceId),
          ),
        )
        .leftJoin(prospects, personJoin)
        .where(and(queueRowsWhere(ctx.workspace.id, input), input.addressOnHold ? addressHoldRows(db) : undefined))
        /**
         * ICP FIT STAYS THE PRIMARY KEY; intent only breaks ties.
         *
         * This decides who a human approves first, and therefore who gets
         * mailed first. Letting intent OUTRANK fit would need a weight — "an
         * intent signal is worth N points of fit" — and there is nothing in
         * this codebase to derive N from. Inventing one to make the feature
         * look cleverer is the same fabrication refused in 974b903. A
         * tiebreak needs no invented number and can never push a worse-fit
         * prospect above a better-fit one.
         *
         * It is not cosmetic: icpMatchScore is an integer an LLM picks, and
         * those cluster hard on round numbers, so ties are the common case.
         *
         * A row with no intelligence sorts as 0 here. That is NOT the
         * "absent counted as a measured zero" bug fixed in 96b161d — the
         * primary key is untouched, so an unenriched prospect keeps its full
         * fit ranking and only orders after an EQUALLY-fitting one that has
         * evidence behind it.
         */
        // …and the id last, so rows that tie keep one order across pages (R61).
        .orderBy(desc(prospectQueue.icpMatchScore), desc(intentSignals), desc(prospectQueue.id))
        .limit(input.limit)
        .offset(input.offset);

      // Shape the person as a nested object with the SAME policy-gated
      // profile_image resolution People uses; raw image columns never leave
      // the server (same rule as prospects.list).
      const { resolveProspectProfileImage } = await import("../../services/profileImage");
      const held = emails ? await heldAmong(db, ctx.workspace.id, rows.map((r) => r.id)) : new Set<number>();
      const reasons = await forViewer(rows.map((r) => r.rejectionReason), { seesNames: seesVendorNames(ctx) });
      return rows.map((r, i) => {
        const {
          personFirstName, personLastName, personTitle, personCompany, personCompanyDomain,
          personEmail, personEmailStatus, personCatchAllEmail, personPhone, personLinkedinUrl,
          personCity, personState, personCountry, personImageUrl, personImageSource, personImageStatus,
          ...queue
        } = r;
        /**
         * The place actually judged, returned beside the verdict so the UI can
         * show WHAT was read. A verdict with no visible input is unarguable,
         * and this one is wrong often enough to need arguing with.
         */
        const placeJudged = placeStringOf({ personCity, personState, personCountry, geography: r.geography });
        const placeVerdict = placeFit(placeJudged, targetPlaces);
        const person = r.personProspectId && personFirstName !== null
          ? {
              id: r.personProspectId,
              firstName: personFirstName, lastName: personLastName,
              title: personTitle, company: personCompany, companyDomain: personCompanyDomain,
              email: personEmail, emailStatus: personEmailStatus, catchAllEmail: personCatchAllEmail,
              phone: personPhone, linkedinUrl: personLinkedinUrl,
              city: personCity, state: personState, country: personCountry,
              profile_image: resolveProspectProfileImage({
                profileImageUrl: personImageUrl,
                profileImageSource: personImageSource,
                profileImageStatus: personImageStatus,
              }),
            }
          : null;
        return { ...queue, rejectionReason: reasons[i], person, placeVerdict, placeJudged, addressOnHold: held.has(r.id) };
      });
    }),

  getIntelligence: workspaceProcedure
    .input(z.object({ prospectId: z.number() }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [intel] = await db
        .select()
        .from(prospectIntelligence)
        .where(and(eq(prospectIntelligence.prospectQueueId, input.prospectId), eq(prospectIntelligence.workspaceId, ctx.workspace.id)))
        .limit(1);
      return intel ?? null;
    }),

  /** Trigger enrichment for a single prospect */
  enrich: workspaceProcedure
    .input(z.object({ prospectId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      // Run async — don't await to avoid timeout
      runEnrichAgent(input.prospectId, ctx.workspace.id).catch(console.error);
      return { started: true };
    }),

  /**
   * Enrich the next pending people in a campaign, best fit first. The same
   * people its count names (ENRICH_BATCH_STATUSES, 2026-12-24): it took any
   * row waiting for enrichment, rejected and canceled people included, so the
   * credits it asked about could go on people the campaign had turned down.
   */
  enrichBatch: workspaceProcedure
    .input(z.object({ campaignId: z.number(), limit: z.number().int().min(1).max(100).default(20) }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const pending = await db
        .select({ id: prospectQueue.id })
        .from(prospectQueue)
        .where(
          and(
            eq(prospectQueue.campaignId, input.campaignId),
            eq(prospectQueue.workspaceId, ctx.workspace.id),
            eq(prospectQueue.enrichmentStatus, "pending"),
            inArray(prospectQueue.sequenceStatus, [...ENRICH_BATCH_STATUSES]),
          ),
        )
        .orderBy(desc(prospectQueue.icpMatchScore), asc(prospectQueue.id))
        .limit(input.limit);

      // Fire and forget
      for (const p of pending) {
        runEnrichAgent(p.id, ctx.workspace.id).catch(console.error);
      }
      return { started: pending.length };
    }),

  /** Generate a sequence for one enriched prospect — AWAITED.
   *
   *  Previously this returned {started: true} immediately and let
   *  runSequenceAgent run in the background with .catch(console.error).
   *  That made failures invisible (no toast, no log entry) and made the
   *  client guess at completion time. Now the mutation actually waits
   *  for the LLM pipeline to finish, then returns the concrete result
   *  ({ok, reused, steps, qualityScore, durationMs}) or throws a
   *  TRPCError with the underlying error message. */
  /**
   * Repair stored quality TOTALS (owner ask 2026-09-06). Rows scored before
   * `da3641c` carry the model's own total, which was often an average of the
   * four 0-10 dimensions (7/8/9/7 stored beside "8/40"). The breakdown was
   * always right; this re-sums it through the same sumQualityBreakdown the
   * evaluator now uses. Idempotent: a row whose total already matches is
   * left alone. Workspace-scoped at the read AND at every write.
   */
  repairSequenceQualityTotals: adminWsProcedure
    .input(z.object({ campaignId: z.number().int().positive().optional() }).optional())
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      // A campaign named here is this workspace's (audit 2026-10-20, X1.1).
      if (input?.campaignId != null) {
        const { requireInWorkspace } = await import("../../services/foreignIds");
        await requireInWorkspace(db, areCampaigns, input.campaignId, ctx.workspace.id, "Campaign");
      }
      const rows = await db
        .select({
          id: prospectIntelligence.id,
          score: prospectIntelligence.sequenceQualityScore,
          breakdown: prospectIntelligence.sequenceQualityBreakdown,
          campaignId: prospectQueue.campaignId,
        })
        .from(prospectIntelligence)
        .innerJoin(prospectQueue, eq(prospectQueue.id, prospectIntelligence.prospectQueueId))
        .where(and(
          eq(prospectQueue.workspaceId, ctx.workspace.id),
          input?.campaignId ? eq(prospectQueue.campaignId, input.campaignId) : undefined,
          isNotNull(prospectIntelligence.sequenceQualityBreakdown),
        ));
      let repaired = 0, unchanged = 0;
      const examples: Array<{ id: number; campaignId: number; from: number | null; to: number }> = [];
      for (const r of rows) {
        const b = r.breakdown as Record<string, unknown> | null;
        // A breakdown with no numeric dimension at all is not a score to repair.
        if (!b || !["specificity", "clarity", "brevity", "cta"].some((k) => Number.isFinite(Number(b[k])))) { unchanged++; continue; }
        const sum = sumQualityBreakdown(b);
        if (sum === (r.score ?? 0)) { unchanged++; continue; }
        await db
          .update(prospectIntelligence)
          .set({ sequenceQualityScore: sum } as never)
          .where(and(eq(prospectIntelligence.id, r.id), eq(prospectIntelligence.workspaceId, ctx.workspace.id)));
        repaired++;
        if (examples.length < 5) examples.push({ id: r.id, campaignId: r.campaignId, from: r.score, to: sum });
      }
      await recordAudit({
        workspaceId: ctx.workspace.id, actorUserId: ctx.user.id,
        action: "update", entityType: "sequence_quality_repair", entityId: input?.campaignId ?? ctx.workspace.id,
        after: { scanned: rows.length, repaired, unchanged },
      });
      return { scanned: rows.length, repaired, unchanged, examples };
    }),

  generateSequence: workspaceProcedure
    .input(z.object({
      prospectId: z.number(),
      campaignId: z.number(),
      /** Force regeneration even if a sequence already exists. */
      force: z.boolean().default(false),
      /**
       * Generate even with no enrichment behind the prospect. Defaults ON
       * because this procedure IS the manual surface — a person clicked the
       * button for this specific prospect. The autonomous engine calls
       * runSequenceAgent directly and keeps refusing, so unenriched prospects
       * still never get auto-sequenced behind the owner's back.
       */
      allowWithoutEnrichment: z.boolean().default(true),
    }))
    .mutation(async ({ ctx, input }) => {
      /**
       * Regenerating a sequence that is already on the calendar is refused
       * (audit 2026-10-20, A40). Enrolment copies each step into its scheduled
       * send, so a new sequence changed the dossier and nothing that went out —
       * while saying "Sequence created". Steps still to go (scheduled, or held)
       * are what makes it enrolled; once none are left it can be regenerated.
       */
      if (input.force) {
        const db = await getDb();
        if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
        const [live] = await db
          .select({ n: sql<number>`count(*)` })
          .from(areExecutionQueue)
          .where(and(
            eq(areExecutionQueue.workspaceId, ctx.workspace.id),
            eq(areExecutionQueue.prospectQueueId, input.prospectId),
            inArray(areExecutionQueue.status, ["scheduled", "paused"]),
          ));
        if (Number(live?.n ?? 0) > 0) throw new TRPCError({ code: "PRECONDITION_FAILED", message: REGENERATE_SCHEDULED_MESSAGE });
      }
      try {
        return await runSequenceAgent(input.prospectId, ctx.workspace.id, input.campaignId, {
          force: input.force,
          allowWithoutIntel: input.allowWithoutEnrichment,
        });
      } catch (e) {
        if (e instanceof SequenceTargetNotFound) throw new TRPCError({ code: "NOT_FOUND", message: e.message });
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: (e as Error)?.message ?? "Sequence generation failed",
          cause: e instanceof Error ? e : undefined,
        });
      }
    }),

  approve: workspaceProcedure
    .input(z.object({ prospectId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      /**
       * `approvedAt` / `approvedByUserId` record the DECISION, so they are
       * written only when there is one — i.e. only if the row was not already
       * approved. Unconditionally, this re-stamped every call: on 2026-08-17 a
       * repair pass re-approved 141 already-approved rows and overwrote the
       * previous day's approval timestamps, and when the owner then asked
       * "who approved these and when", the record could no longer say. An
       * audit column that any later write can clobber is not an audit column.
       *
       * The status flip still happens regardless (that IS idempotent — it is
       * how canceled/paused rows get back into the engine's approved set).
       */
      /**
       * Only from pending, sourcing, paused or canceled (audit 2026-10-20, A2).
       * Re-approving a prospect who had REPLIED or COMPLETED re-enrolled them:
       * their unsent steps were minted again and every overdue one fell due
       * in the same tick. Approving one already approved is a no-op.
       */
      const res = await db.update(prospectQueue).set({
        sequenceStatus: "approved",
        approvedAt: sql`COALESCE(${prospectQueue.approvedAt}, NOW())`,
        approvedByUserId: sql`COALESCE(${prospectQueue.approvedByUserId}, ${ctx.user.id})`,
      }).where(and(
        eq(prospectQueue.id, input.prospectId),
        eq(prospectQueue.workspaceId, ctx.workspace.id),
        inArray(prospectQueue.sequenceStatus, ["pending", "sourcing", "paused", "canceled"]),
      ));
      if (affectedRowsOf(res) !== 1) {
        const [cur] = await db.select({ status: prospectQueue.sequenceStatus }).from(prospectQueue)
          .where(and(eq(prospectQueue.id, input.prospectId), eq(prospectQueue.workspaceId, ctx.workspace.id))).limit(1);
        if (!cur) throw new TRPCError({ code: "NOT_FOUND" });
        if (cur.status === "approved") return { success: true };
        throw new TRPCError({ code: "BAD_REQUEST", message: `Only a pending, paused or canceled prospect can be approved (this one is ${cur.status}).` });
      }
      // Approved people's companies go to the Companies page (2026-09-15).
      // Fire-and-forget: association is metadata, never blocks the approval.
      void promoteApprovedProspects(ctx.workspace.id, { queueIds: [input.prospectId] });
      return { success: true };
    }),

  skip: workspaceProcedure
    .input(z.object({ prospectId: z.number() }))
    .mutation(async ({ ctx, input }) => takeOutOfCampaign(ctx, input.prospectId, { reject: false })),

  /**
   * Cancel an enrolled (or paused) prospect's sequence. Hard-stops
   * future activity but keeps the prospect row + history intact:
   *   1. flips prospect_queue.sequenceStatus → 'canceled'
   *   2. marks every still-scheduled are_execution_queue row 'skipped'
   *      with failureReason='Sequence canceled' so the dispatcher
   *      cannot accidentally fire any remaining step.
   *   3. emits an are_engine_logs row (phase='sequence.cancel') with
   *      before/after status + skipped count + reason for the audit
   *      trail (surfaces in the campaign Logs tab).
   * Idempotent: re-cancelling a canceled sequence is a no-op (no log).
   */
  cancelSequence: workspaceProcedure
    .input(z.object({ prospectId: z.number(), reason: z.string().max(500).optional() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [before] = await db.select().from(prospectQueue)
        .where(and(eq(prospectQueue.id, input.prospectId), eq(prospectQueue.workspaceId, ctx.workspace.id)))
        .limit(1);
      if (!before) throw new TRPCError({ code: "NOT_FOUND" });
      if (before.sequenceStatus === "canceled") {
        return { ok: true, alreadyCanceled: true, skippedSteps: 0 };
      }
      const reasonText = `Sequence canceled${input.reason ? ` — ${input.reason}` : ""}`;
      // Count + skip every still-pending execution queue row for this
      // prospect — scheduled, and paused (held by a pause or a reply since
      // 2026-10-26, or paused by hand): a cancel stops everything.
      const [pre] = await db.select({ n: sql<number>`count(*)` }).from(areExecutionQueue)
        .where(and(
          eq(areExecutionQueue.workspaceId, ctx.workspace.id),
          eq(areExecutionQueue.prospectQueueId, input.prospectId),
          inArray(areExecutionQueue.status, ["scheduled", "paused"]),
        ));
      const skipped = Number(pre?.n ?? 0);
      if (skipped > 0) {
        await db.update(areExecutionQueue).set({
          status: "skipped",
          failureReason: reasonText,
          executedAt: new Date(),
        }).where(and(
          eq(areExecutionQueue.workspaceId, ctx.workspace.id),
          eq(areExecutionQueue.prospectQueueId, input.prospectId),
          inArray(areExecutionQueue.status, ["scheduled", "paused"]),
        ));
      }
      await db.update(prospectQueue).set({
        sequenceStatus: "canceled",
        rejectedAt: new Date(),
        rejectionReason: reasonText,
      }).where(and(eq(prospectQueue.id, input.prospectId), eq(prospectQueue.workspaceId, ctx.workspace.id)));
      await db.insert(areEngineLogs).values({
        workspaceId: ctx.workspace.id,
        campaignId: before.campaignId,
        phase: "sequence.cancel",
        level: "info",
        message: `Sequence canceled for ${before.firstName ?? ""} ${before.lastName ?? ""} — ${skipped} scheduled step${skipped === 1 ? "" : "s"} skipped`,
        details: {
          prospectId: input.prospectId,
          before: before.sequenceStatus,
          after: "canceled",
          skippedSteps: skipped,
          reason: input.reason ?? null,
          actorUserId: ctx.user.id,
        } as any,
      });
      return { ok: true, alreadyCanceled: false, skippedSteps: skipped };
    }),

  /**
   * Pause an enrolled prospect's sequence: their scheduled steps are HELD
   * (audit 2026-10-20, A3). This only flipped the status, and the dispatcher
   * then marked each step that fell due while paused `skipped` — for good, so
   * resuming brought none of them back. Resuming releases them from now,
   * keeping their spacing.
   */
  pauseSequence: workspaceProcedure
    .input(z.object({ prospectId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [before] = await db.select().from(prospectQueue)
        .where(and(eq(prospectQueue.id, input.prospectId), eq(prospectQueue.workspaceId, ctx.workspace.id)))
        .limit(1);
      if (!before) throw new TRPCError({ code: "NOT_FOUND" });
      if (before.sequenceStatus !== "enrolled") {
        throw new TRPCError({ code: "BAD_REQUEST", message: `Can only pause an enrolled sequence (current status: ${before.sequenceStatus})` });
      }
      await db.update(prospectQueue).set({ sequenceStatus: "paused" })
        .where(and(eq(prospectQueue.id, input.prospectId), eq(prospectQueue.workspaceId, ctx.workspace.id), eq(prospectQueue.sequenceStatus, "enrolled")));
      const held = await holdProspectSteps(db, ctx.workspace.id, input.prospectId, HELD_PAUSED);
      await db.insert(areEngineLogs).values({
        workspaceId: ctx.workspace.id,
        campaignId: before.campaignId,
        phase: "sequence.pause",
        level: "info",
        message: `Sequence paused for ${before.firstName ?? ""} ${before.lastName ?? ""}`,
        details: { prospectId: input.prospectId, before: "enrolled", after: "paused", heldSteps: held, actorUserId: ctx.user.id } as any,
      });
      return { ok: true, heldSteps: held };
    }),

  resumeSequence: workspaceProcedure
    .input(z.object({ prospectId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [before] = await db.select().from(prospectQueue)
        .where(and(eq(prospectQueue.id, input.prospectId), eq(prospectQueue.workspaceId, ctx.workspace.id)))
        .limit(1);
      if (!before) throw new TRPCError({ code: "NOT_FOUND" });
      if (before.sequenceStatus !== "paused") {
        throw new TRPCError({ code: "BAD_REQUEST", message: `Can only resume a paused sequence (current status: ${before.sequenceStatus})` });
      }
      await db.update(prospectQueue).set({ sequenceStatus: "enrolled" })
        .where(and(eq(prospectQueue.id, input.prospectId), eq(prospectQueue.workspaceId, ctx.workspace.id), eq(prospectQueue.sequenceStatus, "paused")));
      // Back on the calendar from now, spaced as they were — not every
      // overdue step at once.
      const released = await releaseProspectSteps(db, ctx.workspace.id, input.prospectId, new Date());
      await db.insert(areEngineLogs).values({
        workspaceId: ctx.workspace.id,
        campaignId: before.campaignId,
        phase: "sequence.resume",
        level: "info",
        message: `Sequence resumed for ${before.firstName ?? ""} ${before.lastName ?? ""}`,
        details: { prospectId: input.prospectId, before: "paused", after: "enrolled", releasedSteps: released, actorUserId: ctx.user.id } as any,
      });
      return { ok: true, releasedSteps: released };
    }),

  /** List sequence rows for the campaign Sequences tab. Returns both
   *  prospects with a generated sequence (for view + edit) AND approved
   *  prospects without one yet (so the user can trigger Generate).
   *
   *  A page at a time, with the counts (audit 2026-10-20, A44): this returned
   *  up to 500 rows, every one carrying its full generated sequence, and the
   *  tab counted and filtered whatever had arrived. The status filter and
   *  the search are applied here, the counts come from the same WHERE, and
   *  every row is reachable by paging. */
  listSequences: workspaceProcedure
    .input(z.object({
      campaignId: z.number(),
      /** One of the tab's filters; "all" is every row the tab lists. */
      status: z.enum(["all", "pending", "approved", "enrolled", "paused", "canceled", "completed", "replied", "skipped", "gaps"]).default("all"),
      search: z.string().max(200).optional(),
      limit: z.number().int().min(1).max(200).default(100),
      offset: z.number().int().min(0).default(0),
    }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      // Scoped on BOTH sides, as list's join is.
      const intelJoin = and(
        eq(prospectIntelligence.prospectQueueId, prospectQueue.id),
        eq(prospectIntelligence.workspaceId, prospectQueue.workspaceId),
      );
      const base: SQL[] = [
        eq(prospectQueue.campaignId, input.campaignId),
        eq(prospectQueue.workspaceId, ctx.workspace.id),
        // Show a prospect unless they were deliberately dismissed.
        //
        // This used to require a sequence OR an approved/enrolled status, which
        // made the tab unusable exactly when it was needed: a "pending" prospect
        // has no sequence, so it was filtered out, so it never appeared, so the
        // Generate button next to it could never be clicked. Chicken and egg.
        // Live: campaign 21 held 88 prospects — 87 pending, 1 enrolled — and this
        // list returned ONE row. Only `skipped` is hidden, and only when there
        // is nothing to show: a skipped prospect that already has a sequence
        // still appears, because hiding real work is worse than showing a
        // dismissed row.
        //
        // Filter in SQL, not after. The LIMIT below used to be applied to
        // the UNfiltered set and then trimmed in JS, so skipped rows ate
        // slots and pushed real ones off the end of the page; and with
        // paging the counts must be of the same rows the pages hold.
        or(
          ne(prospectQueue.sequenceStatus, "skipped"),
          isNotNull(prospectIntelligence.generatedSequence),
        )!,
        // Every word in a name, company, title or email — the tab's search.
        ...searchWords(input.search).map((w) => {
          const s = `%${escapeLike(w)}%`;
          return or(
            like(prospectQueue.firstName, s), like(prospectQueue.lastName, s), like(prospectQueue.companyName, s),
            like(prospectQueue.title, s), like(prospectQueue.email, s),
          )!;
        }),
      ];
      const cells = await db
        .select({ seq: prospectQueue.sequenceStatus, n: sql<number>`count(*)` })
        .from(prospectQueue)
        .leftJoin(prospectIntelligence, intelJoin)
        .where(and(...base))
        .groupBy(prospectQueue.sequenceStatus);
      const countsByStatus: Record<string, number> = {};
      for (const c of cells) countsByStatus[String(c.seq)] = Number(c.n);
      // Who waits for a person to fill a gap in one of their messages (stepGaps.ts), whatever their status.
      const gaps = await peopleWithGaps(db, ctx.workspace.id, { campaignId: input.campaignId });
      const gapRows = gaps.size === 0 ? [] : await db.select({ id: prospectQueue.id })
        .from(prospectQueue)
        .leftJoin(prospectIntelligence, intelJoin)
        .where(and(...base, inArray(prospectQueue.id, Array.from(gaps.keys()).slice(0, GAP_PEOPLE_MAX))));
      const withGaps = gapRows.map((r) => r.id);
      const total = input.status === "all"
        ? Object.values(countsByStatus).reduce((s, n) => s + n, 0)
        : input.status === "gaps" ? withGaps.length
        : (countsByStatus[input.status] ?? 0);
      if (input.status === "gaps" && withGaps.length === 0) return { rows: [], total, countsByStatus, gapCount: 0 };
      const rows = await db
        .select({
          prospectId: prospectQueue.id,
          // The person-record link (owner ask 2026-09-20): the drawer's
          // header links to /prospects/:id, and this is the id it needs.
          personProspectId: prospectQueue.personProspectId,
          firstName: prospectQueue.firstName,
          lastName: prospectQueue.lastName,
          email: prospectQueue.email,
          title: prospectQueue.title,
          companyName: prospectQueue.companyName,
          sequenceStatus: prospectQueue.sequenceStatus,
          enrichmentStatus: prospectQueue.enrichmentStatus,
          generatedSequence: prospectIntelligence.generatedSequence,
          cadenceDayOffsets: prospectIntelligence.cadenceDayOffsets,
          sequenceQualityScore: prospectIntelligence.sequenceQualityScore,
          copyHoldReason: prospectIntelligence.copyHoldReason,
          sequenceQualityBreakdown: prospectIntelligence.sequenceQualityBreakdown,
        })
        .from(prospectQueue)
        .leftJoin(prospectIntelligence, intelJoin)
        .where(and(
          ...base,
          input.status === "all" ? undefined
            : input.status === "gaps" ? inArray(prospectQueue.id, withGaps)
            : eq(prospectQueue.sequenceStatus, input.status),
        ))
        // Active sequences FIRST, then a stable id order.
        //
        // There was no ORDER BY at all, so MySQL returned an arbitrary page.
        // Live: campaign 21 holds 101 queue rows; LIMIT 100 dropped exactly one
        // of them, and the one it dropped was the campaign's ONLY enrolled
        // prospect — so the Active tab read "No prospects in 'Active'" while a
        // sequence was running. Ordering by status guarantees the rows a user
        // is most likely to be looking for cannot be the ones truncated.
        .orderBy(
          sql`CASE WHEN ${prospectQueue.sequenceStatus} IN ('enrolled','paused') THEN 0
                   WHEN ${prospectQueue.sequenceStatus} IN ('approved','replied','completed') THEN 1
                   ELSE 2 END`,
          prospectQueue.id,
        )
        .limit(input.limit)
        .offset(input.offset);
      const held = (await campaignEmails(db, ctx.workspace.id, input.campaignId)) ? await heldAmong(db, ctx.workspace.id, rows.map((r) => r.prospectId)) : new Set<number>();
      return { rows: rows.map((r) => ({ ...r, addressOnHold: held.has(r.prospectId), gaps: gaps.get(r.prospectId) ?? [] })), total, countsByStatus, gapCount: withGaps.length };
    }),

  /**
   * Edit a specific step in the generated sequence.
   *
   * Matches by `arrayIndex` (position in the array) rather than the step's
   * own `stepIndex` field — that handles both the LLM-generated shape
   * (which always has stepIndex) and the legacy seed shape (which uses
   * `step` and has no body field).
   *
   * Also pushes the edit forward into `are_execution_queue.messageContent`
   * for any scheduled or held (not-yet-sent) rows belonging to this prospect at
   * the matching stepIndex, so the next dispatcher tick sends the EDITED
   * content instead of the stale enrollment-time snapshot.
   */
  /**
   * Releases a sequence held for breaking one of the research's avoid rules
   * (Research phase 3): a person has read it and is letting it go out as it
   * is, or after editing it. The next engine tick enrolls it. Audited, with
   * the reason that was held.
   */
  releaseCopyHold: workspaceProcedure
    .input(z.object({ prospectId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      // Overrides a research avoid rule, so it is a manager's (audit 2026-10-20, A36).
      requireMinRole(ctx.member.role, "manager", "Only managers and admins can release a held sequence.");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [intel] = await db
        .select({ id: prospectIntelligence.id, reason: prospectIntelligence.copyHoldReason })
        .from(prospectIntelligence)
        .where(and(eq(prospectIntelligence.prospectQueueId, input.prospectId), eq(prospectIntelligence.workspaceId, ctx.workspace.id)))
        .limit(1);
      if (!intel) throw new TRPCError({ code: "NOT_FOUND", message: "No intelligence record for this prospect" });
      if (!intel.reason) return { released: false };
      await db
        .update(prospectIntelligence)
        .set({ copyHoldReason: null })
        .where(and(eq(prospectIntelligence.id, intel.id), eq(prospectIntelligence.workspaceId, ctx.workspace.id)));
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "are_prospect", entityId: input.prospectId, before: { copyHoldReason: intel.reason }, after: { copyHoldReason: null, released: true } });
      return { released: true };
    }),

  editSequenceStep: workspaceProcedure
    .input(z.object({
      prospectId: z.number(),
      /** Position in the steps array (0-based). Preferred. */
      arrayIndex: z.number().optional(),
      /** Legacy: the step's own stepIndex field. Used as a fallback. */
      stepIndex: z.number().optional(),
      subject: z.string().optional(),
      body: z.string(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      /**
       * Read, change one step, write back only if nobody wrote in between
       * (audit 2026-10-20, A75 "edit races"). The steps are one JSON array, so
       * two people editing different steps at once each wrote back the array
       * they had read, and the second save silently undid the first; a
       * regenerate landing mid-edit was overwritten the same way. Every write
       * of the array bumps sequenceVersion; this one writes only on the version
       * it read, and on a clash reads again and re-applies its one step.
       */
      let saved: { updatedStep: Record<string, unknown> & { subject: string; body: string }; resolvedStepIndex: number } | null = null;
      for (let attempt = 0; attempt < SEQUENCE_EDIT_ATTEMPTS && !saved; attempt++) {
        const [intel] = await db
          .select()
          .from(prospectIntelligence)
          .where(and(eq(prospectIntelligence.prospectQueueId, input.prospectId), eq(prospectIntelligence.workspaceId, ctx.workspace.id)))
          .limit(1);
        if (!intel) throw new TRPCError({ code: "NOT_FOUND", message: "No intelligence record for this prospect" });

        const steps = intelArray<Record<string, unknown>>(intel.generatedSequence);
        if (steps.length === 0) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Prospect has no generated sequence to edit" });
        }

        // Resolve which row in the array to edit.
        let targetIdx = -1;
        if (typeof input.arrayIndex === "number" && input.arrayIndex >= 0 && input.arrayIndex < steps.length) {
          targetIdx = input.arrayIndex;
        } else if (typeof input.stepIndex === "number") {
          targetIdx = steps.findIndex((s) =>
            s.stepIndex === input.stepIndex || (s as { step?: number }).step === input.stepIndex,
          );
        }
        if (targetIdx === -1) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Could not locate the step to edit" });
        }

        // Update the targeted step. Normalize to the LLM shape (stepIndex+body)
        // so future edits and the SequencesTab display work consistently.
        const old = steps[targetIdx];
        const resolvedStepIndex =
          typeof old.stepIndex === "number"
            ? (old.stepIndex as number)
            : typeof (old as { step?: number }).step === "number"
              ? ((old as { step?: number }).step as number)
              : targetIdx;
        const updatedStep = {
          ...old,
          stepIndex: resolvedStepIndex,
          subject: input.subject ?? (old.subject as string | undefined) ?? "",
          body: input.body,
        };
        const updated = steps.map((s, i) => (i === targetIdx ? updatedStep : s));
        const [res] = await db.update(prospectIntelligence)
          .set({ generatedSequence: updated, sequenceVersion: sql`${prospectIntelligence.sequenceVersion} + 1` })
          .where(and(
            eq(prospectIntelligence.prospectQueueId, input.prospectId),
            eq(prospectIntelligence.workspaceId, ctx.workspace.id),
            eq(prospectIntelligence.sequenceVersion, Number(intel.sequenceVersion ?? 0)),
          ));
        if (affectedRowsOf(res) === 1) saved = { updatedStep, resolvedStepIndex };
      }
      if (!saved) {
        throw new TRPCError({ code: "CONFLICT", message: "This sequence kept changing while you saved. Reload it and make your edit again." });
      }
      const { updatedStep, resolvedStepIndex } = saved;

      // Push the edit into any not-yet-sent execution queue rows so the
      // dispatcher uses the edited content. Held ones too (2027-01-01): a
      // step edited while its person was paused went out in its old words
      // once they were resumed. Sent/failed/skipped rows are immutable history.
      const queueWhere = and(
        eq(areExecutionQueue.workspaceId, ctx.workspace.id),
        eq(areExecutionQueue.prospectQueueId, input.prospectId),
        eq(areExecutionQueue.stepIndex, resolvedStepIndex),
        inArray(areExecutionQueue.status, ["scheduled", "paused"]),
      );
      const [pre] = await db
        .select({ n: sql<number>`count(*)` })
        .from(areExecutionQueue)
        .where(queueWhere);
      const scheduledRowsUpdated = Number(pre?.n ?? 0);
      if (scheduledRowsUpdated > 0) {
        await db
          .update(areExecutionQueue)
          .set({
            messageContent: {
              subject: updatedStep.subject,
              body: updatedStep.body,
              // Same normalisation as the engine's own write, so editing a step
              // cannot move its sends into a different A/B cell than the one
              // the scheduled row was already counted in.
              variantKey: normalizeVariantKey((updatedStep as { variantKey?: unknown }).variantKey),
            },
          })
          .where(queueWhere);
      }

      return { success: true, scheduledRowsUpdated, gapsLeft: gapsInStep(updatedStep) };
    }),

  /**
   * Set (or clear) a prospect's sequence TIMELINE — the per-prospect override
   * of the campaign cadence (0170). `dayOffsets` are cumulative days from the
   * enrolment anchor, position-aligned with the ordered steps; null returns
   * the prospect to the campaign grid.
   *
   * Written for the mass timeline editor on the Sequences tab (owner ask
   * 2026-08-20: "mass edit the sequences, especially the sequence timeline"),
   * and called per-row by are.prospects.bulk — the same single-procedure rule
   * as every other bulk action, so the mass path and a future per-row button
   * cannot disagree.
   *
   * The override is only real because BOTH schedulers read it: enrolment
   * (areEngine) schedules new rows at anchor + offset, and this procedure
   * re-spaces any ALREADY-SCHEDULED rows immediately (sent rows are history
   * and never move) — a prospect edited after enrolment does not keep the old
   * rhythm until the next respace. Storing a timeline nothing consults would
   * be the inert-settings shape.
   */
  setSequenceTimeline: workspaceProcedure
    .input(z.object({
      prospectId: z.number(),
      /** Cumulative day offsets per ordered step; null clears the override. */
      dayOffsets: z.array(z.number().int().min(0).max(MAX_TIMELINE_DAY_OFFSET)).min(1).max(MAX_TIMELINE_STEPS).nullable(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [row] = await db
        .select()
        .from(prospectQueue)
        .where(and(eq(prospectQueue.id, input.prospectId), eq(prospectQueue.workspaceId, ctx.workspace.id)))
        .limit(1);
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Prospect not found" });
      const [intel] = await db
        .select({ id: prospectIntelligence.id })
        .from(prospectIntelligence)
        .where(and(eq(prospectIntelligence.prospectQueueId, input.prospectId), eq(prospectIntelligence.workspaceId, ctx.workspace.id)))
        .limit(1);
      if (!intel) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "No intelligence record yet — enrich the prospect first, then set its timeline" });
      }

      // The ONE sanitiser — what is stored is exactly what every reader will
      // see, so a non-decreasing 300-day-max timeline is a storage invariant,
      // not a hope.
      const clean = input.dayOffsets === null ? null : sanitizeDayOffsets(input.dayOffsets);
      if (input.dayOffsets !== null && clean === null) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Timeline offsets must be a short list of whole day counts" });
      }
      await db
        .update(prospectIntelligence)
        .set({ cadenceDayOffsets: clean })
        .where(and(eq(prospectIntelligence.prospectQueueId, input.prospectId), eq(prospectIntelligence.workspaceId, ctx.workspace.id)));

      // Move any live scheduled rows onto the new timeline NOW. Clearing the
      // override re-spaces onto the campaign grid the same way.
      const execRows = await db
        .select({ id: areExecutionQueue.id, stepIndex: areExecutionQueue.stepIndex, status: areExecutionQueue.status, scheduledAt: areExecutionQueue.scheduledAt, executedAt: areExecutionQueue.executedAt })
        .from(areExecutionQueue)
        .where(and(eq(areExecutionQueue.workspaceId, ctx.workspace.id), eq(areExecutionQueue.prospectQueueId, input.prospectId)));
      let scheduledRowsMoved = 0;
      if (execRows.some((r) => r.status === "scheduled")) {
        const [campaign] = await db
          .select({ stepGapDays: areCampaigns.stepGapDays })
          .from(areCampaigns)
          .where(and(eq(areCampaigns.id, row.campaignId), eq(areCampaigns.workspaceId, ctx.workspace.id)))
          .limit(1);
        const gapDays = effectiveStepGapDays(campaign?.stepGapDays);
        const plan = planRespaceForProspect(execRows, gapDays, Date.now(), clean);
        for (const c of plan) {
          await db.update(areExecutionQueue).set({ scheduledAt: c.to })
            .where(and(eq(areExecutionQueue.id, c.id), eq(areExecutionQueue.workspaceId, ctx.workspace.id), eq(areExecutionQueue.status, "scheduled")));
        }
        scheduledRowsMoved = plan.length;
      }
      return { success: true, cleared: clean === null, scheduledRowsMoved };
    }),

  /**
   * Get A/B variant performance for a campaign.
   *
   * Reads COMPUTED stats (services/performanceMetrics) rather than the
   * are_ab_variants counter columns. Those columns were never written by any
   * code path, so this endpoint used to return sentCount/openCount/replyCount/
   * meetingCount permanently at 0 — the A/B tab's reply-rate bars always showed
   * 0%. Stats are now derived from dispatched execution-queue rows + signal log;
   * the stored row still supplies the subject line / hook type.
   */
  getAbVariants: workspaceProcedure
    .input(z.object({ campaignId: z.number() }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const { getAbVariantStats } = await import("../../services/performanceMetrics");
      return getAbVariantStats(ctx.workspace.id, input.campaignId);
    }),

  /**
   * One row per SENT message — the individual dispatches getAbVariants rolls
   * up. Owner (2026-08-17): 31 step-1s dispatched should be 31 cards, not one
   * specimen. Same two tables, same attribution; see getDispatchStats.
   */
  getDispatches: workspaceProcedure
    .input(z.object({ campaignId: z.number() }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const { getDispatchStats } = await import("../../services/performanceMetrics");
      return getDispatchStats(ctx.workspace.id, input.campaignId);
    }),

  /** Add a prospect manually */
  /**
   * Read-only data-quality audit over the whole workspace queue (all
   * campaigns): missing names, broken links, unlinked persons, duplicates,
   * cross-campaign claims, unreconcilable rows. Feeds the Audit card; the
   * fix half is `reconcile` below.
   */
  audit: workspaceProcedure.query(async ({ ctx }) => {
    const { auditQueueProspects } = await import("../../services/are/prospectReconcile");
    return auditQueueProspects(ctx.workspace.id);
  }),

  /**
   * The fix pass (manager+): scrub broken links, link/create canonical
   * persons, re-queue name-less rows that have a profile to enrich from,
   * confidence-gated LinkedIn discovery (bounded — spends bridged-account
   * search allowance), flag unreconcilable rows to Rejections, and enforce
   * one-campaign-per-prospect over historic rows (keeper = most engaged).
   * Audited; returns the run's numbers plus human-readable edge-case notes.
   */
  reconcile: workspaceProcedure
    .input(z.object({ linkedinSearchBudget: z.number().int().min(0).max(50).default(10) }).optional())
    .mutation(async ({ ctx, input }) => {
      requireMinRole(ctx.member.role, "manager", "Reconciling prospects requires manager access.");
      const { reconcileQueueProspects } = await import("../../services/are/prospectReconcile");
      const res = await reconcileQueueProspects({
        workspaceId: ctx.workspace.id,
        userId: ctx.user.id,
        isAdmin: isAdminRole(ctx.member.role),
        linkedinSearchBudget: input?.linkedinSearchBudget ?? 10,
      });
      await recordAudit({
        workspaceId: ctx.workspace.id, actorUserId: ctx.user.id,
        action: "update", entityType: "are_prospect_reconcile", entityId: 0,
        after: { ...res, notes: res.notes.slice(0, 20), changes: res.changes.slice(0, 20) },
      });
      return res;
    }),

  /**
   * Push people who ALREADY exist in the CRM into a campaign and run them
   * through to a generated sequence (owner ask 2026-08-14).
   *
   * `addManual` below only ever accepted a person typed in by hand, and it had
   * no UI caller at all — so there was no way to take someone already in People
   * and put them into a campaign. The engine minting prospects itself was the
   * only route in.
   *
   * Identity, exclusivity and dedup all go through the SAME queueIdentity
   * vocabulary every other ingest seam uses. That is the point: a second way in
   * that invents its own dedup rule is how one person ends up in two campaigns.
   *
   * Enrichment then sequence generation are chained server-side and NOT awaited
   * — runSequenceAgent refuses a prospect with no intelligence, so the order
   * matters, and both are LLM-bound work that would time out an HTTP request.
   * The queue row is returned immediately; the campaign view already polls it.
   */
  pushExisting: workspaceProcedure
    .input(z.object({
      campaignId: z.number(),
      /** CRM prospect ids (People), not queue row ids. */
      prospectIds: z.array(z.number().int().positive()).max(100).default([]),
      /**
       * Any person type may enter a campaign (seams audit, phase 2). Contacts
       * and leads resolve to their People row — the mirror the CRM already
       * keeps (contacts.personProspectId, leadBridge) — or get one created.
       */
      contactIds: z.array(z.number().int().positive()).max(100).default([]),
      leadIds: z.array(z.number().int().positive()).max(100).default([]),
      /** Generate the sequence once enrichment lands. Off = just queue them. */
      generateSequence: z.boolean().default(true),
    }).refine((v) => v.prospectIds.length + v.contactIds.length + v.leadIds.length > 0, { message: "Pick at least one person." }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const [campaign] = await db.select({ id: areCampaigns.id })
        .from(areCampaigns)
        .where(and(eq(areCampaigns.id, input.campaignId), eq(areCampaigns.workspaceId, ctx.workspace.id)))
        .limit(1);
      if (!campaign) throw new TRPCError({ code: "NOT_FOUND", message: "Campaign not found" });

      const { resolveToPeopleIds } = await import("../../services/crossEngineEnrollment");
      const resolved = await resolveToPeopleIds(ctx.workspace.id, input);
      const skipped: Array<{ prospectId: number; reason: string }> = [];
      for (const u of resolved.unresolved) {
        skipped.push({ prospectId: -u.id, reason: `${u.type === "contact" ? "Contact" : "Lead"} ${u.id} has no name, email or LinkedIn to identify them by` });
      }
      if (resolved.prospectIds.length === 0) return { added: [], skipped };

      // The one write path (services/are/pushPeople.ts) — shared with the
      // campaign router's auto mode, so dedupe, the cross-engine check and
      // the enrich → sequence follow-up cannot drift between the two.
      const { pushPeopleIntoCampaign } = await import("../../services/are/pushPeople");
      const pushed = await pushPeopleIntoCampaign(ctx.workspace.id, input.campaignId, resolved.prospectIds, { generateSequence: input.generateSequence, chosenByHand: true });
      const added = pushed.added;
      skipped.push(...pushed.skipped);

      await recordAudit({
        workspaceId: ctx.workspace.id, actorUserId: ctx.user.id,
        action: "create", entityType: "are_push_existing", entityId: input.campaignId,
        after: { added: added.length, skipped: skipped.length },
      });
      return { added, skipped };
    }),

  /**
   * Read-only REHEARSAL of pushExisting for the Add-existing wizard (owner
   * ask 2026-09-03). Per person: the verdict the push would give (through
   * the write path's own classifier — see services/are/pushPeople.ts),
   * duplicates inside the selection and elsewhere in People, and every
   * campaign + sequence membership, active or past. Writes nothing.
   */
  pushExistingPreview: workspaceProcedure
    .input(z.object({
      campaignId: z.number(),
      /** CRM prospect ids (People), not queue row ids. */
      prospectIds: z.array(z.number().int().positive()).min(1).max(200),
    }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [campaign] = await db.select({ id: areCampaigns.id, name: areCampaigns.name })
        .from(areCampaigns)
        .where(and(eq(areCampaigns.id, input.campaignId), eq(areCampaigns.workspaceId, ctx.workspace.id)))
        .limit(1);
      if (!campaign) throw new TRPCError({ code: "NOT_FOUND", message: "Campaign not found" });
      const { previewAddExisting } = await import("../../services/are/addExistingPreview");
      return previewAddExisting(ctx.workspace.id, campaign, input.prospectIds);
    }),

  addManual: workspaceProcedure
    .input(z.object({
      campaignId: z.number(),
      firstName: z.string(),
      lastName: z.string(),
      email: z.string().email().optional(),
      linkedinUrl: z.string().optional(),
      phone: z.string().optional(),
      title: z.string().optional(),
      companyName: z.string().optional(),
      companyDomain: z.string().optional(),
      companySize: z.string().optional(),
      industry: z.string().optional(),
      geography: z.string().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const { campaignId, ...rest } = input;
      // The campaign must be this workspace's (audit 2026-10-20, A42), as in importRows.
      const [camp] = await db.select({ id: areCampaigns.id })
        .from(areCampaigns)
        .where(and(eq(areCampaigns.id, campaignId), eq(areCampaigns.workspaceId, ctx.workspace.id)))
        .limit(1);
      if (!camp) throw new TRPCError({ code: "NOT_FOUND", message: "Campaign not found" });
      // Campaign exclusivity: refuse loudly rather than silently creating the
      // workspace's second copy of a person — the message names where they
      // already live so the user can go act on THAT row.
      const { queueIdentityIndexFor, existingClaim, queueIdentityColumns } = await import("../../services/are/queueIdentity");
      // An indexed lookup for this one person (A34), not the whole queue.
      const claim = existingClaim(await queueIdentityIndexFor(ctx.workspace.id, [rest]), rest);
      if (claim) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: claim.campaignId === campaignId
            ? "This prospect is already in this campaign."
            : `This prospect already belongs to another campaign (id ${claim.campaignId ?? "—"}). A prospect can only be in one campaign at a time.`,
        });
      }
      const [row] = await db.insert(prospectQueue).values({
        workspaceId: ctx.workspace.id,
        campaignId,
        sourceType: "ai_research",
        ...rest,
        ...queueIdentityColumns(rest),
        icpMatchScore: 0,
        enrichmentStatus: "pending",
        // The no-email door (owner rule 2026-09-16): stage until an address
        // is found; the engine ADMIT step promotes to 'pending'.
        sequenceStatus: rest.email && String(rest.email).trim() ? "pending" : "sourcing",
      }).$returningId();
      return { id: row.id };
    }),
  /**
   * Bulk-import prospects into a campaign from a CSV/list. This is the
   * "bring your own list" path — rows that already carry an email flow
   * straight through enrich → sequence → dispatch; rows with a company
   * domain but no email get one via the enrichment finder. Fills the gap
   * where ARE could only self-scrape or add one prospect at a time.
   */
  importRows: workspaceProcedure
    .input(z.object({
      campaignId: z.number(),
      rows: z.array(z.object({
        firstName: z.string().optional(),
        lastName: z.string().optional(),
        email: z.string().optional(),
        title: z.string().optional(),
        companyName: z.string().optional(),
        companyDomain: z.string().optional(),
        phone: z.string().optional(),
        linkedinUrl: z.string().optional(),
        industry: z.string().optional(),
        geography: z.string().optional(),
      })).min(1).max(2000),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      // Campaign must belong to the workspace.
      const [camp] = await db.select({ id: areCampaigns.id })
        .from(areCampaigns)
        .where(and(eq(areCampaigns.id, input.campaignId), eq(areCampaigns.workspaceId, ctx.workspace.id)))
        .limit(1);
      if (!camp) throw new TRPCError({ code: "NOT_FOUND", message: "Campaign not found" });

      // Clamp to column widths (same runtime-INSERT guard as the scrapers).
      const clamp = (v: unknown, n: number) => {
        const s = String(v ?? "").trim();
        return s ? (s.length > n ? s.slice(0, n) : s) : undefined;
      };
      const emailOf = (v: unknown) => {
        const s = String(v ?? "").trim().toLowerCase();
        return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s) ? s.slice(0, 320) : undefined;
      };

      // Dedup against the WHOLE workspace queue, not just this campaign —
      // campaign exclusivity (2026-08-12) means a row claimed by a sibling
      // campaign is skipped too, and reported under its own counter.
      const { queueIdentityIndexFor, existingClaim, queueIdentityKeys, queueIdentityColumns } = await import("../../services/are/queueIdentity");
      // Only the rows sharing a key with this import, by index (A34).
      const index = await queueIdentityIndexFor(ctx.workspace.id, input.rows.map((r) => ({
        firstName: clamp(r.firstName, 80), lastName: clamp(r.lastName, 80), email: emailOf(r.email),
        linkedinUrl: r.linkedinUrl ? String(r.linkedinUrl).trim() : undefined,
        companyName: clamp(r.companyName, 200), companyDomain: clamp(r.companyDomain, 200),
      })));

      const rows: Array<typeof prospectQueue.$inferInsert> = [];
      let skippedDup = 0, skippedEmpty = 0, skippedOtherCampaign = 0;
      for (const r of input.rows) {
        const first = clamp(r.firstName, 80);
        const last = clamp(r.lastName, 80);
        const email = emailOf(r.email);
        const linkedinUrl = r.linkedinUrl ? String(r.linkedinUrl).trim() : undefined;
        // Need at least a name or an email to be worth anything.
        if (!first && !last && !email) { skippedEmpty++; continue; }
        const shape = { firstName: first, lastName: last, email, linkedinUrl, companyName: clamp(r.companyName, 200), companyDomain: clamp(r.companyDomain, 200) };
        const claim = existingClaim(index, shape);
        if (claim) {
          if (claim.campaignId === input.campaignId) skippedDup++;
          else skippedOtherCampaign++;
          continue;
        }
        for (const k of queueIdentityKeys(shape)) {
          index.set(k, { rowId: -1, campaignId: input.campaignId });
        }
        rows.push({
          workspaceId: ctx.workspace.id,
          campaignId: input.campaignId,
          sourceType: "internal_contact",
          firstName: first,
          lastName: last,
          email,
          title: clamp(r.title, 120),
          companyName: clamp(r.companyName, 200),
          companyDomain: clamp(r.companyDomain, 200),
          phone: clamp(r.phone, 40),
          linkedinUrl,
          industry: clamp(r.industry, 80),
          geography: clamp(r.geography, 120),
          ...queueIdentityColumns(shape),
          icpMatchScore: 0,
          enrichmentStatus: "pending",
          // The no-email door (owner rule 2026-09-16): imported rows without
          // an address stage as 'sourcing' — the enrichment finder works
          // them, and the engine admits them when an email lands.
          sequenceStatus: email ? "pending" : "sourcing",
        });
      }

      let imported = 0;
      if (rows.length > 0) {
        try {
          await db.insert(prospectQueue).values(rows);
          imported = rows.length;
        } catch {
          // Per-row fallback so one bad row can't drop the whole import.
          for (const row of rows) {
            try { await db.insert(prospectQueue).values(row); imported++; } catch { /* skip */ }
          }
        }
      }
      // `failed`: rows the per-row fallback could not insert, said rather than lost (A54).
      return { imported, skippedDuplicates: skippedDup, skippedEmpty, skippedOtherCampaign, failed: rows.length - imported, withEmail: rows.filter((r) => r.email).length };
    }),

  /** Reject a prospect with an optional reason */
  reject: workspaceProcedure
    .input(z.object({ prospectId: z.number(), reason: z.string().max(500).optional() }))
    .mutation(async ({ ctx, input }) => takeOutOfCampaign(ctx, input.prospectId, { reject: true, reason: input.reason })),

  /**
   * A rejected (or skipped) prospect back to the review queue — the row's
   * Undo and the bulk bar's "Restore to pending" (A51). Only from `skipped`;
   * steps a reject stopped stay stopped, so the prospect is approved again
   * like any other before anything sends.
   */
  restore: workspaceProcedure
    .input(z.object({ prospectId: z.number(), reason: z.string().trim().max(500).optional() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [cur] = await db.select({ sequenceStatus: prospectQueue.sequenceStatus }).from(prospectQueue)
        .where(and(eq(prospectQueue.id, input.prospectId), eq(prospectQueue.workspaceId, ctx.workspace.id))).limit(1);
      if (!cur) throw new TRPCError({ code: "NOT_FOUND" });
      if (cur.sequenceStatus !== "skipped") throw new TRPCError({ code: "BAD_REQUEST", message: `not rejected (status ${cur.sequenceStatus})` });
      await db.update(prospectQueue).set({
        sequenceStatus: "pending",
        rejectedAt: null,
        rejectedByUserId: null,
        rejectionKind: null,
        rejectionReason: input.reason ? `Restored — ${input.reason}` : null,
      }).where(and(
        eq(prospectQueue.id, input.prospectId),
        eq(prospectQueue.workspaceId, ctx.workspace.id),
        eq(prospectQueue.sequenceStatus, "skipped"),
      ));
      return { success: true };
    }),

  /**
   * Put approved prospects back in the review queue — the inverse of
   * bulkApprove, which had no inverse.
   *
   * Exists because on 2026-08-16 152 prospects were bulk-approved from the
   * owner's session on an instruction the owner did not intend as one, and
   * the only paths back were `reject` (skipped, out of the queue for good) and
   * `cancelSequence` (canceled, with a reason implying the sequence had run).
   * Neither says "this was never decided". This does: `pending`, approval
   * stamp cleared, every still-scheduled step skipped so nothing sends, and
   * the generated sequence LEFT IN PLACE — it is real work and the next
   * approver may want it. Idempotent: a pending row is untouched.
   *
   * Refuses rows that have already sent a step, unless `force`. A prospect who
   * has received an email is not un-decided; the caller has to say so.
   */
  bulkUnapprove: workspaceProcedure
    .input(z.object({
      prospectIds: z.array(z.number()).min(1).max(200),
      reason: z.string().max(500).optional(),
      /** Also revert prospects who have already had a step SENT. */
      force: z.boolean().default(false),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      let reverted = 0, stepsSkipped = 0, refusedSent = 0;
      const reasonText = `Approval reverted${input.reason ? ` — ${input.reason}` : ""}`;
      for (const id of input.prospectIds) {
        const [row] = await db.select({ status: prospectQueue.sequenceStatus, campaignId: prospectQueue.campaignId })
          .from(prospectQueue)
          .where(and(eq(prospectQueue.id, id), eq(prospectQueue.workspaceId, ctx.workspace.id)))
          .limit(1);
        if (!row || row.status === "pending") continue;
        if (!input.force) {
          const [sent] = await db.select({ n: sql<number>`count(*)` }).from(areExecutionQueue)
            .where(and(
              eq(areExecutionQueue.workspaceId, ctx.workspace.id),
              eq(areExecutionQueue.prospectQueueId, id),
              eq(areExecutionQueue.status, "sent"),
            ));
          if (Number(sent?.n ?? 0) > 0) { refusedSent++; continue; }
        }
        // Written out in full at the statement, not assembled — tenantScope.
        const skipRes = await db.update(areExecutionQueue).set({
          status: "skipped",
          failureReason: reasonText,
          executedAt: new Date(),
        }).where(and(
          eq(areExecutionQueue.workspaceId, ctx.workspace.id),
          eq(areExecutionQueue.prospectQueueId, id),
          eq(areExecutionQueue.status, "scheduled"),
        ));
        stepsSkipped += affectedRowsOf(skipRes);
        await db.update(prospectQueue).set({
          sequenceStatus: "pending",
          approvedAt: null,
          approvedByUserId: null,
          rejectedAt: null,
          rejectedByUserId: null,
          rejectionKind: null,
          rejectionReason: null,
        }).where(and(eq(prospectQueue.id, id), eq(prospectQueue.workspaceId, ctx.workspace.id)));
        await db.insert(areEngineLogs).values({
          workspaceId: ctx.workspace.id,
          campaignId: row.campaignId,
          phase: "approval.revert",
          level: "info",
          message: `Approval reverted for prospect ${id} (was ${row.status}) — back to pending`,
          details: { prospectId: id, before: row.status, reason: input.reason ?? null, actorUserId: ctx.user.id },
        } as never);
        reverted++;
      }
      return { reverted, stepsSkipped, refusedSent };
    }),

  /** Bulk approve a list of prospects */
  /**
   * Display rows for a known set of this campaign's prospects — what a click
   * on a funnel band resolves to (the funnel carries the ids; this carries the
   * people). Scoped to the campaign, capped, ordered as requested.
   */
  byIds: workspaceProcedure
    .input(z.object({ campaignId: z.number().int().positive(), prospectIds: z.array(z.number().int().positive()).min(1).max(500) }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const rows = await db
        .select({
          id: prospectQueue.id, firstName: prospectQueue.firstName, lastName: prospectQueue.lastName, title: prospectQueue.title,
          companyName: prospectQueue.companyName, email: prospectQueue.email, linkedinUrl: prospectQueue.linkedinUrl,
          sequenceStatus: prospectQueue.sequenceStatus, enrichmentStatus: prospectQueue.enrichmentStatus, icpMatchScore: prospectQueue.icpMatchScore,
          personProspectId: prospectQueue.personProspectId,
        })
        .from(prospectQueue)
        .where(and(eq(prospectQueue.workspaceId, ctx.workspace.id), eq(prospectQueue.campaignId, input.campaignId), inArray(prospectQueue.id, input.prospectIds)));
      const order = new Map(input.prospectIds.map((id, i) => [id, i] as const));
      return rows.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    }),

  /**
   * Which campaign a prospect is in, so a notice about a person can link to
   * them (audit 2026-10-20, A57): /are/prospects/:id resolves through here to
   * the campaign page with that prospect's dossier open.
   */
  locate: workspaceProcedure
    .input(z.object({ prospectId: z.number().int().positive() }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [row] = await db
        .select({ campaignId: prospectQueue.campaignId })
        .from(prospectQueue)
        .where(and(eq(prospectQueue.id, input.prospectId), eq(prospectQueue.workspaceId, ctx.workspace.id)))
        .limit(1);
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Prospect not found" });
      return { campaignId: row.campaignId };
    }),

  /** Mass actions on this campaign's prospects — see prospectsBulk.ts. */
  bulk: workspaceProcedure
    .input(BULK_INPUT)
    .mutation(async ({ ctx, input }) => {
      // A rep may approve, reject or skip a selection — the same decisions
      // the row buttons and "Approve all" already let them make (tracker 9).
      if (bulkActionNeedsManager(input.action)) {
        requireMinRole(ctx.member.role, "manager", "Only managers and admins can run this bulk action.");
      }
      return runBulkAction(ctx as never, input);
    }),

  bulkApprove: workspaceProcedure
    .input(z.object({ prospectIds: z.array(z.number()).min(1).max(200) }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      let approved = 0;
      for (const id of input.prospectIds) {
        const result = await db.update(prospectQueue).set({
          sequenceStatus: "approved",
          approvedAt: new Date(),
          approvedByUserId: ctx.user.id,
        }).where(and(
          eq(prospectQueue.id, id),
          eq(prospectQueue.workspaceId, ctx.workspace.id),
          eq(prospectQueue.sequenceStatus, "pending"),
        ));
        if (affectedRowsOf(result) > 0) approved++;
      }
      // Companies for the newly-approved people — same hook as approve above.
      void promoteApprovedProspects(ctx.workspace.id, { queueIds: input.prospectIds });
      return { approved };
    }),

  /** Bulk reject a list of prospects with an optional shared reason */
  bulkReject: workspaceProcedure
    .input(z.object({ prospectIds: z.array(z.number()).min(1).max(200), reason: z.string().optional() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      // The single reject's rule per row (A51): a replied or finished prospect
      // is left as it is, and anyone still in a sequence has it stopped.
      let rejected = 0;
      for (const id of input.prospectIds) {
        try {
          const r = await takeOutOfCampaign(ctx, id, { reject: true, reason: input.reason });
          if (r.before !== "skipped") rejected++;
        } catch { /* not found, or replied/completed — not rejected */ }
      }
      return { rejected };
    }),

  /** Add a note to a prospect */
  addNote: workspaceProcedure
    .input(z.object({
      prospectId: z.number(),
      campaignId: z.number().optional(),
      body: z.string().min(1).max(4000),
      category: z.enum(["general", "qualification", "objection", "follow_up", "intel"]).optional().default("general"),
      /** The teammates picked from the @ list, by id (audit 2026-10-20, A49). */
      mentionUserIds: z.array(z.number().int()).max(20).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      // The prospect must be this workspace's; its campaign is the deep link's.
      const [prospect] = await db
        .select({ id: prospectQueue.id, campaignId: prospectQueue.campaignId })
        .from(prospectQueue)
        .where(and(eq(prospectQueue.id, input.prospectId), eq(prospectQueue.workspaceId, ctx.workspace.id)))
        .limit(1);
      if (!prospect) throw new TRPCError({ code: "NOT_FOUND", message: "Prospect not found" });
      const [row] = await db.insert(prospectNotes).values({
        workspaceId: ctx.workspace.id,
        prospectQueueId: input.prospectId,
        userId: ctx.user.id,
        body: input.body,
        category: input.category ?? "general",
        isPinned: false,
      }).$returningId();
      /**
       * Mentions are the people picked from the @ list, by id (A49). They were
       * matched by name substring, so "@Al" notified Alice and Alan, and a
       * mention of "Sam Lee" reached a "Sam". Only this workspace's members.
       */
      const picked = Array.from(new Set(input.mentionUserIds ?? [])).filter((uid) => uid !== ctx.user.id);
      if (picked.length > 0) {
        const members = await db
          .select({ userId: workspaceMembers.userId })
          .from(workspaceMembers)
          .where(and(eq(workspaceMembers.workspaceId, ctx.workspace.id), inArray(workspaceMembers.userId, picked)));
        const mentionedUserIds = members.map((m) => m.userId);
        if (mentionedUserIds.length > 0) {
          // Encode campaignId + prospectId in the body as a JSON prefix so the Inbox can deep-link
          const deepLinkMeta = `{"campaignId":${prospect.campaignId},"prospectId":${prospect.id}}\n`;
          /**
           * One at a time through the shared gate rather than a bulk insert.
           * Two things it fixes: the "Someone @mentions me" switch was never
           * consulted, and the member lookup above joins `workspaceMembers`
           * with NO `deactivatedAt` filter — so a departed colleague still
           * matched a name and was still notified. `notifyIfEnabled`
           * re-resolves every recipient.
           *
           * A loop of single inserts costs more round-trips than one bulk
           * insert; the mention list is a handful of people at most, and
           * correctness per recipient is worth more than one query.
           */
          for (const uid of mentionedUserIds) {
            await notifyIfEnabled({
              workspaceId: ctx.workspace.id,
              userId: uid,
              event: "mention",
              kind: "mention",
              title: `${ctx.user.name ?? "Someone"} mentioned you in a prospect note`,
              body: deepLinkMeta + input.body.slice(0, 240),
              relatedType: "prospect_note",
              relatedId: row.id,
            });
          }
        }
      }
      return { id: row.id };
    }),

  /** Edit a note body (only the author can edit) */
  editNote: workspaceProcedure
    .input(z.object({
      noteId: z.number(),
      body: z.string().min(1).max(4000),
      category: z.enum(["general", "qualification", "objection", "follow_up", "intel"]).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [note] = await db.select().from(prospectNotes)
        .where(and(eq(prospectNotes.id, input.noteId), eq(prospectNotes.workspaceId, ctx.workspace.id)))
        .limit(1);
      if (!note) throw new TRPCError({ code: "NOT_FOUND" });
      if (note.userId !== ctx.user.id) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Only the note author can edit notes." });
      }
      const patch: Record<string, unknown> = { body: input.body, editedAt: new Date() };
      if (input.category) patch.category = input.category;
      await db.update(prospectNotes).set(patch)
        .where(and(eq(prospectNotes.id, input.noteId), eq(prospectNotes.workspaceId, ctx.workspace.id)));
      return { success: true };
    }),
  /** List notes for a prospect, pinned first */
  listNotes: workspaceProcedure
    .input(z.object({ prospectId: z.number() }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      return db.select().from(prospectNotes)
        .where(and(
          eq(prospectNotes.prospectQueueId, input.prospectId),
          eq(prospectNotes.workspaceId, ctx.workspace.id),
        ))
        .orderBy(desc(prospectNotes.isPinned), desc(prospectNotes.createdAt));
    }),

  /** Delete a note (only the author or workspace admin can delete) */
  deleteNote: workspaceProcedure
    .input(z.object({ noteId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [note] = await db.select().from(prospectNotes)
        .where(and(eq(prospectNotes.id, input.noteId), eq(prospectNotes.workspaceId, ctx.workspace.id)))
        .limit(1);
      if (!note) throw new TRPCError({ code: "NOT_FOUND" });
      // The WORKSPACE role (audit A75): `ctx.user.role` is the platform's, so a
      // workspace admin could not delete a note while any platform admin could,
      // in every workspace they belonged to.
      if (note.userId !== ctx.user.id && !isAdminRole(ctx.member.role)) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Only the note author or an admin can delete notes." });
      }
      await db.delete(prospectNotes).where(and(
        eq(prospectNotes.id, input.noteId),
        eq(prospectNotes.workspaceId, ctx.workspace.id),
      ));
      return { success: true };
    }),

  /** Toggle pin on a note */
  pinNote: workspaceProcedure
    .input(z.object({ noteId: z.number(), isPinned: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      await db.update(prospectNotes).set({ isPinned: input.isPinned })
        .where(and(eq(prospectNotes.id, input.noteId), eq(prospectNotes.workspaceId, ctx.workspace.id)));
      return { success: true };
    }),
  /** Rejection analytics — top reasons and counts for a campaign */
  /**
   * The Rejections tab: how many, the top reasons (counted in SQL), and one
   * page of the rejected, optionally for one reason (A44, X4.2). It returned
   * every rejected row — 6,000 cards on a busy campaign.
   */
  getRejectionStats: workspaceProcedure
    .input(z.object({
      campaignId: z.number(),
      reason: z.string().max(2000).nullish(),
      /** Who or what rejected them (F19); "other" also takes rows with no kind recorded. */
      kind: z.enum(REJECTION_KINDS).nullish(),
      page: z.number().int().min(1).default(1),
      perPage: z.number().int().min(10).max(500).default(100),
    }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) return { total: 0, byReason: [], byKind: [] as Array<{ kind: RejectionKind; label: string; count: number }>, items: [], itemsTotal: 0, page: input.page, perPage: input.perPage };
      const rejected = and(
        eq(prospectQueue.campaignId, input.campaignId),
        eq(prospectQueue.workspaceId, ctx.workspace.id),
        eq(prospectQueue.sequenceStatus, "skipped"),
      );
      const groups = await db.select({ reason: prospectQueue.rejectionReason, n: sql<number>`count(*)` })
        .from(prospectQueue).where(rejected).groupBy(prospectQueue.rejectionReason);
      // As this viewer may read them: a reason can name the source a person came
      // from, which only some may (136 live rows did, 2026-12-31).
      const viewer = { seesNames: seesVendorNames(ctx) };
      const shown = await forViewer(groups.map((g) => g.reason?.trim() || NO_REASON), viewer);
      // Reasons that differ only by surrounding space, or none, read as one.
      const reasonMap = new Map<string, number>();
      groups.forEach((g, i) => reasonMap.set(shown[i]!, (reasonMap.get(shown[i]!) ?? 0) + Number(g.n)));
      const total = Array.from(reasonMap.values()).reduce((a, b) => a + b, 0);
      const byReason = Array.from(reasonMap.entries())
        .map(([reason, count]) => ({ reason, count }))
        .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason))
        .slice(0, 10);
      // Who or what rejected them, counted in SQL (F19). No kind reads as "other".
      const kindGroups = await db.select({ kind: prospectQueue.rejectionKind, n: sql<number>`count(*)` })
        .from(prospectQueue).where(rejected).groupBy(prospectQueue.rejectionKind);
      const kindMap = new Map<RejectionKind, number>();
      for (const g of kindGroups) {
        const k: RejectionKind = isRejectionKind(g.kind) ? g.kind : "other";
        kindMap.set(k, (kindMap.get(k) ?? 0) + Number(g.n));
      }
      const byKind = Array.from(kindMap.entries())
        .map(([kind, count]) => ({ kind, label: REJECTION_KIND_LABEL[kind], count }))
        .sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind));
      // A picked reason is the one shown, which can stand for several stored ones.
      const picked = groups.filter((g, i) => g.reason != null && (shown[i] === input.reason || g.reason === input.reason)).map((g) => g.reason!);
      const byReasonText = input.reason == null ? rejected
        : and(rejected, or(input.reason === NO_REASON ? isNull(prospectQueue.rejectionReason) : undefined, picked.length ? inArray(prospectQueue.rejectionReason, picked) : sql`false`));
      const where = input.kind == null ? byReasonText
        : input.kind === "other" ? and(byReasonText, or(eq(prospectQueue.rejectionKind, "other"), isNull(prospectQueue.rejectionKind)))
        : and(byReasonText, eq(prospectQueue.rejectionKind, input.kind));
      const [items, [{ n: itemsTotal }]] = await Promise.all([
        db.select({
          // prospectQueue has firstName/lastName/title — NOT contactName/
          // contactTitle. Selecting the nonexistent columns threw on every
          // load, crashing the whole Rejections tab.
          id: prospectQueue.id,
          companyName: prospectQueue.companyName,
          firstName: prospectQueue.firstName,
          lastName: prospectQueue.lastName,
          title: prospectQueue.title,
          rejectionReason: prospectQueue.rejectionReason,
          rejectionKind: prospectQueue.rejectionKind,
          rejectedAt: prospectQueue.rejectedAt,
        })
          .from(prospectQueue).where(where)
          .orderBy(desc(prospectQueue.rejectedAt), desc(prospectQueue.id))
          .limit(input.perPage).offset((input.page - 1) * input.perPage),
        db.select({ n: sql<number>`count(*)` }).from(prospectQueue).where(where),
      ]);
      const reasons = await forViewer(items.map((r) => r.rejectionReason), viewer);
      return { total, byReason, byKind, items: items.map((r, i) => ({ ...r, rejectionReason: reasons[i]! })), itemsTotal: Number(itemsTotal), page: input.page, perPage: input.perPage };
    }),

  exportRejections: workspaceProcedure
    .input(z.object({ campaignId: z.number() }))
    .query(async ({ ctx, input }) => {
      /**
       * 2026-09-20: gated, because this CSV is built HERE and not in the
       * browser. The first pass at export_data hid the button
       * (ARECampaignDetail.tsx) and left the query open, which is a UX change
       * and not a boundary: a denied rep who called the procedure directly got
       * every skipped prospect's name, title, company, email and LinkedIn URL
       * for any campaign in the workspace. The client-built exports (Leads,
       * Contacts, Pipeline, Audit) genuinely cannot be refused server-side
       * because the rows are already in the browser — this one always could.
       */
      await checkPermission(ctx, "export_data");
      const db = await getDb();
      if (!db) return { csv: "" };
      const rejected = await db.select({
        id: prospectQueue.id,
        firstName: prospectQueue.firstName,
        lastName: prospectQueue.lastName,
        title: prospectQueue.title,
        companyName: prospectQueue.companyName,
        industry: prospectQueue.industry,
        geography: prospectQueue.geography,
        companySize: prospectQueue.companySize,
        email: prospectQueue.email,
        linkedinUrl: prospectQueue.linkedinUrl,
        icpMatchScore: prospectQueue.icpMatchScore,
        rejectionReason: prospectQueue.rejectionReason,
        rejectionKind: prospectQueue.rejectionKind,
        rejectedAt: prospectQueue.rejectedAt,
        sourceType: prospectQueue.sourceType,
      })
        .from(prospectQueue)
        .where(and(
          eq(prospectQueue.campaignId, input.campaignId),
          eq(prospectQueue.workspaceId, ctx.workspace.id),
          eq(prospectQueue.sequenceStatus, "skipped"),
        ))
        .orderBy(desc(prospectQueue.rejectedAt));
      // Formula cells neutralised too (audit 2026-10-20, G49).
      const escape = csvCell;
      const headers = [
        "ID","First Name","Last Name","Title","Company","Industry","Geography",
        "Company Size","Email","LinkedIn URL","ICP Match Score","Rejected By","Rejection Reason","Rejected At","Source",
      ];
      // Its reasons and its source as this viewer may read them, as on the page.
      const viewer = { seesNames: seesVendorNames(ctx) };
      const reasons = await forViewer(rejected.map((r) => r.rejectionReason), viewer);
      const sources = new Map(await Promise.all([...new Set(rejected.map((r) => r.sourceType))]
        .map(async (s) => [s, s && !viewer.seesNames ? await memberSourceLabel(s) : s] as const)));
      const rows = rejected.map((r, i) => [
        r.id, r.firstName, r.lastName, r.title, r.companyName, r.industry,
        r.geography, r.companySize, r.email, r.linkedinUrl, r.icpMatchScore,
        rejectionKindLabel(r.rejectionKind), reasons[i], r.rejectedAt ? new Date(r.rejectedAt).toISOString() : "", sources.get(r.sourceType),
      ].map(escape).join(","));
      return { csv: [headers.join(","), ...rows].join("\n"), count: rejected.length };
    }),

  reEvaluate: workspaceProcedure
    .input(z.object({ prospectId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      // Re-grading moves a prospect back into review or out of it, as the bulk
      // re-evaluate already required (audit 2026-10-20, A36).
      requireMinRole(ctx.member.role, "manager", "Only managers and admins can re-evaluate prospects.");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const [prospect] = await db
        .select()
        .from(prospectQueue)
        .where(and(
          eq(prospectQueue.id, input.prospectId),
          eq(prospectQueue.workspaceId, ctx.workspace.id),
        ))
        .limit(1);
      if (!prospect) throw new TRPCError({ code: "NOT_FOUND", message: "Prospect not found" });
      // Get latest active ICP + the campaign's own targeting — the effective
      // ICP (overrides win) is what the prospect must be graded against.
      const [reCamp] = await db
        .select({ icpOverrides: areCampaigns.icpOverrides, productId: areCampaigns.productId, autoApproveThreshold: areCampaigns.autoApproveThreshold })
        .from(areCampaigns)
        .where(and(eq(areCampaigns.id, prospect.campaignId), eq(areCampaigns.workspaceId, ctx.workspace.id)))
        .limit(1);
      const { icp } = await icpForCampaign(db, ctx.workspace.id, reCamp);
      const effectiveIcp = buildEffectiveIcp(icp, reCamp?.icpOverrides);
      if (!effectiveIcp) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "No active ICP profile or campaign targeting" });
      const match = await scoreIcpMatch(prospect, effectiveIcp, ctx.workspace.id);
      // The campaign's own approve line (audit A75); 70 only when it has none,
      // as in Re-evaluate All. Either way the row returns to review, not approval.
      const autoApproveThreshold = reCamp?.autoApproveThreshold ?? DEFAULT_REEVAL_THRESHOLD;
      // Re-grading moves only a prospect that is not in a sequence (audit
      // 2026-10-20, A2): sending one who had replied, completed or was
      // enrolled back to "pending" was the first half of re-enrolling them.
      const mayRegrade = ["pending", "skipped", "sourcing", "canceled"].includes(prospect.sequenceStatus);
      const newStatus = !mayRegrade ? prospect.sequenceStatus : match.score >= autoApproveThreshold ? "pending" : "skipped";
      await db.update(prospectQueue).set({
        icpMatchScore: match.score,
        icpMatchBreakdown: JSON.stringify(match.breakdown),
        sequenceStatus: newStatus,
        rejectedAt: newStatus === "pending" ? null : prospect.rejectedAt,
        rejectionKind: newStatus === "pending" ? null : prospect.rejectionKind,
        rejectionReason: newStatus === "pending" ? null : prospect.rejectionReason,
      }).where(and(eq(prospectQueue.id, input.prospectId), eq(prospectQueue.workspaceId, ctx.workspace.id)));
      return { newScore: match.score, newStatus, breakdown: match.breakdown };
    }),

  getWorkspaceMembers: workspaceProcedure
    .query(async ({ ctx }) => {
      const db = await getDb();
      if (!db) return [];
      return db
        .select({
          userId: users.id,
          name: users.name,
          avatarUrl: users.avatarUrl,
          title: workspaceMembers.title,
        })
        .from(workspaceMembers)
        .innerJoin(users, eq(workspaceMembers.userId, users.id))
        .where(and(
          eq(workspaceMembers.workspaceId, ctx.workspace.id),
        ))
        .orderBy(users.name);
    }),

  reEvaluateAll: workspaceProcedure
    .input(z.object({ campaignId: z.number(), overrideThreshold: z.number().min(0).max(100).optional() }))
    .mutation(async ({ ctx, input }) => {
      requireMinRole(ctx.member.role, "manager", "Only managers and admins can re-evaluate prospects.");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      // Get the campaign to read its actual autoApproveThreshold + targeting
      const [campaign] = await db
        .select({ autoApproveThreshold: areCampaigns.autoApproveThreshold, icpOverrides: areCampaigns.icpOverrides, productId: areCampaigns.productId })
        .from(areCampaigns)
        .where(and(eq(areCampaigns.id, input.campaignId), eq(areCampaigns.workspaceId, ctx.workspace.id)))
        .limit(1);
      if (!campaign) throw new TRPCError({ code: "NOT_FOUND", message: "Campaign not found" });
      // Get latest active ICP; grade against the campaign-effective ICP.
      const { icp } = await icpForCampaign(db, ctx.workspace.id, campaign);
      const effectiveIcp = buildEffectiveIcp(icp, campaign.icpOverrides);
      if (!effectiveIcp) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "No active ICP profile or campaign targeting" });
      // Use override threshold if provided (from quick-edit in dialog), else campaign's actual threshold, else 70
      const autoApproveThreshold = input.overrideThreshold ?? campaign.autoApproveThreshold ?? DEFAULT_REEVAL_THRESHOLD;
      // One run per campaign at a time: a second click gets the running one back.
      const running = await findActiveJob<ReevalAllPayload>(ctx.workspace.id, REEVAL_ALL_JOB, (p) => p.campaignId === input.campaignId);
      if (running) return { jobId: running.id, total: running.total, threshold: autoApproveThreshold, alreadyRunning: true };
      /**
       * Only the engine's own SCORE rejections (audit 2026-10-20, A11). This
       * re-scored every rejected row — a person's rejection, a suppression, a
       * territory or never-target verdict — and put any that scored well back
       * in the queue with its reason erased. A person's decision has their id
       * on it (rejectedByUserId); the engine's score verdicts all begin
       * AUTO_SCORE_REJECTION. Bounded, and run as a background job so the
       * request returns at once and the progress is real.
       */
      const rejected = await db
        .select({ id: prospectQueue.id })
        .from(prospectQueue)
        .where(and(
          eq(prospectQueue.campaignId, input.campaignId),
          eq(prospectQueue.workspaceId, ctx.workspace.id),
          eq(prospectQueue.sequenceStatus, "skipped"),
          scoreRejectionWhere(),
        ))
        .orderBy(prospectQueue.id)
        .limit(REEVAL_ALL_MAX);
      if (rejected.length === 0) return { jobId: null, total: 0, threshold: autoApproveThreshold, alreadyRunning: false };
      // The run's history row is written first and counted up as it goes.
      const [run] = await db.insert(reevalRuns).values({
        workspaceId: ctx.workspace.id,
        campaignId: input.campaignId,
        createdByUserId: ctx.user.id,
        thresholdUsed: autoApproveThreshold,
        processed: 0,
        requalified: 0,
      }).$returningId();
      const payload: ReevalAllPayload = { campaignId: input.campaignId, prospectIds: rejected.map((r) => r.id), threshold: autoApproveThreshold, runId: run.id };
      const { job } = await enqueueJob({ workspaceId: ctx.workspace.id, userId: ctx.user.id, kind: REEVAL_ALL_JOB, payload, total: rejected.length });
      // Started now through the runner's kick, not at its next 15-second tick (F14).
      kickJobs();
      return { jobId: job.id, total: rejected.length, threshold: autoApproveThreshold, alreadyRunning: false };
    }),

  /** Progress of a Re-evaluate All run (A11): how far it has got, and how many re-qualified. */
  getReevalJob: workspaceProcedure
    .input(z.object({ jobId: z.number() }))
    .query(async ({ ctx, input }) => {
      const job = await getJob(ctx.workspace.id, input.jobId);
      if (!job || job.kind !== REEVAL_ALL_JOB) return null;
      const db = await getDb();
      if (!db) return null;
      const [row] = await db.select({ payload: bulkJobs.payload }).from(bulkJobs)
        .where(and(eq(bulkJobs.id, input.jobId), eq(bulkJobs.workspaceId, ctx.workspace.id))).limit(1);
      const runId = (row?.payload as ReevalAllPayload | null)?.runId;
      const [run] = runId
        ? await db.select({ requalified: reevalRuns.requalified }).from(reevalRuns)
          .where(and(eq(reevalRuns.id, runId), eq(reevalRuns.workspaceId, ctx.workspace.id))).limit(1)
        : [];
      return { status: job.status, total: job.total, done: job.done, failed: job.failed, requalified: Number(run?.requalified ?? 0), message: job.message };
    }),

  getReevalHistory: workspaceProcedure
    .input(z.object({ campaignId: z.number(), limit: z.number().min(1).max(50).default(20) }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const rows = await db
        .select({
          id: reevalRuns.id,
          thresholdUsed: reevalRuns.thresholdUsed,
          processed: reevalRuns.processed,
          requalified: reevalRuns.requalified,
          runAt: reevalRuns.runAt,
          runnerName: users.name,
        })
        .from(reevalRuns)
        .leftJoin(users, eq(reevalRuns.createdByUserId, users.id))
        .where(
          and(
            eq(reevalRuns.campaignId, input.campaignId),
            eq(reevalRuns.workspaceId, ctx.workspace.id),
          )
        )
        .orderBy(desc(reevalRuns.runAt))
        .limit(input.limit);
      return rows;
    }),
});