/**
 * ARE Engine — the autonomous orchestrator behind the Autonomous Revenue Engine.
 *
 * Until now the ARE Hub was a UI + data model with no engine: nothing drove
 * prospects through discovery → enrichment → approval → sequencing → send.
 * This module is that engine. It is invoked on a cron from _core/index.ts.
 *
 * Each run first performs a single GLOBAL enrichment pass
 * (enrichPendingGlobally): pending prospects across every ACTIVE campaign are
 * enriched ONE AT A TIME (strictly serial), best-fit first, bounded per cycle.
 * Pausing a campaign pauses its enrichment too — no background LLM spend on a
 * paused campaign (user directive 2026-07-23; manual are.prospects.enrich /
 * enrichBatch remain available regardless of status). Serial so it never trips
 * the LLM provider's concurrent-connection limit.
 *
 * Then, for every campaign with status='active', it performs one bounded
 * "tick" through the remaining pipeline phases:
 *
 *   1. SCREEN     — auto-approve / auto-reject enriched prospects per the
 *                   campaign's autonomyMode + autoApproveThreshold. Also
 *                   rejects rows scored BELOW the enrichment gate, which can
 *                   never be enriched and so could never reach this pass at
 *                   all — they used to sit 'pending' forever with no reason
 *                   recorded anywhere.
 *   2. SEQUENCE   — runSequenceAgent on approved prospects with no sequence.
 *   3. ENROLL     — turn a prospect's generatedSequence into are_execution_queue
 *                   rows (one per step) and mark it 'enrolled'.
 *   4. DISPATCH   — send due email steps via the workspace SMTP config,
 *                   respecting dailySendCap and the suppression list.
 *   5. COMPLETE   — mark prospects whose every step has been actioned.
 *   6. COUNTERS   — recompute the campaign's denormalised funnel counters.
 *   7. DISCOVERY  — if the queue is drained and below target, scrape one
 *                   source to top it up.
 *
 * Everything is bounded per tick (LLM cost) and idempotent (safe to re-run).
 * Per-campaign and per-phase try/catch so one failure never blocks the rest.
 */
import { createHash } from "node:crypto";
import { and, desc, eq, exists, gte, inArray, isNotNull, isNull, like, lt, lte, ne, notExists, notInArray, or, sql } from "drizzle-orm";
import type { AnyMySqlColumn } from "drizzle-orm/mysql-core";
import { getDb } from "./db";
import {
  areCampaigns,
  areEngineLogs,
  discoveryLogs,
  areExecutionQueue,
  areSuppressionList,
  contacts,
  icpProfiles,
  leads,
  prospectIntelligence,
  prospectQueue,
  users,
  workspaceSettings,
  prospects as peopleTable,
} from "../drizzle/schema";
import { generateCampaignTemplate, runEnrichAgent, runSequenceAgent } from "./routers/are/prospects";
import { ENRICH_MAX_ATTEMPTS, retryAt } from "./services/are/retryBackoff";
import {
  saveScrapeJobAndQueue,
  scrapeGoogleBusiness,
  scrapeNews,
} from "./routers/are/scraper";
import { searchLinkedInPeople, type UnipileLinkedInSearchHit } from "./lib/unipile";
import { listUsableAccounts } from "./services/linkedinLookup";
import { pickAccountForAction, recordLinkedInAction } from "./services/linkedin/activityGate";
import { randomUUID } from "node:crypto";
import { SEND_STATE_UNKNOWN, sendWorkspaceEmail, sendCampaignEmailViaPool } from "./emailDelivery";
import { dispatchLinkedInStep, HEALABLE_NO_LINKEDIN } from "./services/are/linkedinStep";
import { injectTracking, isDeferredSenderToken, renderSequenceOptOut, resolveSenderTokens, scrubForSend } from "./mergeVars";
import { resolveBookingUrl } from "./mergeVars";
import { campaignSources, resolveSourceOrder, type AreSourceId } from "@shared/areSources";
import { isAllowanceVendor } from "@shared/prospectAllowance";
import { holdAllowance } from "./services/prospectAllowance";
import { poolUnitsPerPerson } from "./services/prospectPoolSeed";
import { applySingleSource, singleSourceFor } from "./services/prospectSourceChoice";
import { forMembers, forViewer } from "./services/prospectPool";
import { isProspectDatabase, type ProspectSourceSlug } from "@shared/prospectSources";
// One rule for a step's index + variant key, shared with the A/B metadata
// upsert in routers/are/prospects.ts — see shared/areSequenceSteps.ts.
import { campaignChannelOn, normalizeSequence } from "@shared/areSequenceSteps";
import { effectiveStepGapDays, dayOffsetForPosition, planHealRevival, sanitizeDayOffsets } from "@shared/areStepCadence";
import {
  APOLLO_PAGE_SIZE,
  apolloEmailReady,
  apolloPulledToday,
  apolloQueryKey,
  apolloSearchPeople,
  currentApolloPage,
  getApolloDailyCap,
  nextApolloPage,
  type ApolloPageState,
} from "./services/apollo";
import { archivedWorkspaceIds } from "./_core/workspaceArchive";
import { EXISTING_BUSINESS_REASON, existingBusinessKind, loadExistingBusiness, type ExistingBusiness } from "./services/are/existingBusiness";
import { mergeOwnRequestContext, mergeRequestContext } from "./_core/requestContext";
import { queueIdentityIndexFor, queueIdentityKeys } from "./services/are/queueIdentity";
import { promoteApprovedProspects } from "./services/are/approvePromotion";
import { areNotify } from "./routers/are/notify";
import {
  buildQuickenrichFilters,
  quickenrichGeoCoverage,
  quickenrichPlaceCheck,
  currentQuickenrichPage,
  getQuickEnrichKey,
  getQuickenrichDailyPullCap,
  getQuickenrichIndustries,
  nextQuickenrichPage,
  quickenrichContactFinder,
  quickenrichPulledToday,
  type QuickenrichPageState,
} from "./services/quickenrich";
import { stripNameCredentials } from "./services/enrichment/personName";
import {
  HEAL_SUPERSEDED,
  HEALABLE_NO_EMAIL,
  HEALABLE_POOL_PREFIX,
  sequenceCompletionVerdict,
} from "./services/sequenceCompletion";
import { appBaseUrl as publicAppOrigin } from "./appUrl";
import { addVisitorIdsToEmail } from "./services/visitorLinks";
import { makeUnsubscribeUrl, unsubscribeFooter, unsubscribeHeaders } from "./unsubscribe";
import { describeSuppression, findSuppression, type SuppressionHit } from "./services/suppression";
import { activeSequencesForProspects } from "./services/crossEngineEnrollment";
import { DISPATCH_INTERRUPTED, HELD_PAUSED, HELD_REPLIED, claimStepForDispatch, releaseProspectSteps, respaced } from "./services/are/stepHold";
import { getWorkspaceTimezone, startOfLocalDay } from "./services/workspaceTimezone";
import { escapeHtml } from "@shared/escapeHtml";
import { icpLabels } from "@shared/icpShape";
import { dropNeverTarget, neverTargetHit, neverTargetReason } from "@shared/researchTargeting";
import { campaignNeverTarget } from "./services/research/neverTarget";
import { downstreamAccountFor, hasSellerDownstreamLink } from "./services/research/downstreamAccounts";
import { perSectorSliceGroups, pickFallback, researchTargeting, sliceGroupKey, vendorGroupFor, workspaceIcpFallback, type SliceGroup } from "./services/research/targetingPrior";
import { isHtmlBody, htmlBodyToText } from "@shared/emailBody";
import { inSendWindow } from "./services/sendWindow";
import { noticeCampaignFinished } from "./services/are/campaignFinished";
import { recountCampaignCounters } from "./services/are/campaignCounters";
import { addressHeld, addressReady, adoptVerifiedAddresses, enrolmentHeldForAddress, isAddressHeld } from "./services/are/emailGate";
import { parseTargetPlaces, placeFit, placeStringOf } from "./services/placeFit";
import { cleanScrapedField, printableName } from "@shared/fieldHygiene";
import { titleMatchLength, titleSpellings, titleWordings } from "@shared/jobTitles";
import { buildMergeLookup, isEmptyLinkToken, parseMergeToken, resolveMergeName, stripEmptyLinkCarriers } from "@shared/mergeKeys";
import { affectedRowsOf } from "./_core/claim";

/* ─── Per-tick bounds (keep LLM cost + wall-time predictable) ───────────── */

/** Prospects the screen pass decides per campaign per tick (A34). */
export const SCREEN_BATCH = 200;
/** Prospects per grouped read in the completion sweep (A34). */
const SWEEP_CHUNK = 500;
/** Max prospects enriched per engine cycle. Enrichment runs ONE AT A TIME
 *  (strictly serial) across all ACTIVE campaigns, so the LLM provider never
 *  sees more than one concurrent enrichment call. Bounded so a large backlog
 *  drains steadily over multiple ticks instead of stalling dispatch for other
 *  work. */
const ENRICH_PER_TICK = 5;
/** Rows the selector reads so the five can be shared between workspaces (A7). */
const ENRICH_CANDIDATES = ENRICH_PER_TICK * 10;
/**
 * ⚠️ These two are PER CAMPAIGN, not per tick — they are applied inside
 * tickCampaign(), which runs once for every ACTIVE campaign. Only
 * ENRICH_PER_TICK above is genuinely global (enrichPendingGlobally runs once,
 * before the campaign loop).
 *
 * So the LLM work in a tick scales with the number of active campaigns: four
 * campaigns means twelve sequence generations and forty enrolments, not three
 * and ten. The names said otherwise, which is exactly the wrong thing to
 * believe while tuning them or reasoning about how long a tick takes.
 *
 * Left per-campaign deliberately — making them global would silently starve
 * later campaigns in the loop, which is a product decision, not a cleanup.
 */
const SEQUENCE_PER_CAMPAIGN_TICK = 3;
const ENROLL_PER_CAMPAIGN_TICK = 10;
/** LinkedIn (and other non-email) steps read per campaign tick — their own page (A5). */
const OTHER_CHANNEL_PER_TICK = 50;
/** A LinkedIn step the limit gate held, or one behind it: tried again in an hour. */
const LINKEDIN_HELD_MS = 60 * 60_000;
/** A LinkedIn step waiting for its connection request to be accepted. */
const LINKEDIN_WAIT_MS = 6 * 60 * 60_000;
/** A due step whose copy is held for an avoid rule: looked at again in an hour (A13/A40). */
const COPY_HELD_MS = 60 * 60_000;
/**
 * How long a step put back for lack of sending capacity waits before it is
 * asked again (F13): 15 minutes, doubling, at most 6 hours. Capacity returns
 * within the hour or at the next day's reset.
 */
export function dispatchRetryMs(attempts: number): number {
  return Math.min(15 * 60_000 * 2 ** Math.max(0, attempts - 1), 6 * 60 * 60_000);
}
/** Sends between fresh reads of the campaign and workspace pause (A29): every one. */
export const DISPATCH_RECHECK_EVERY = 1;
// Final checks can spend Reoon credits and seconds — bound them per tick so
// the 3-minute engine cadence never stalls. Unchecked rows still enroll.
const FINAL_CHECKS_PER_TICK = 5;
/** One check per person: not again for this long, whether they were held or enrolled. */
const FINAL_CHECK_AGAIN_MS = 30 * 86_400_000;
/** icpMatchScore below this is auto-screened out even in human-approval modes. */
/** The ICP score a prospect needs before enrichment will spend LLM budget on
 *  it, when the campaign does not set its own `minConfidence`.
 *
 *  ONE definition on purpose. It is used by the enrichment selector AND by the
 *  screen pass that rejects rows falling below it, and those two must be exact
 *  inverses of each other. If they drift, the screen pass rejects prospects
 *  that enrichment would have accepted — which destroys work rather than
 *  tidying up. `areEnrichGate.test.ts` asserts both sites use this constant. */
const ENRICH_MIN_CONFIDENCE_DEFAULT = 40;

const AUTO_REJECT_FLOOR = 30;
/**
 * The approve line a campaign's screen pass uses, or null for none. Null means
 * nothing is approved automatically, in every mode (audit 2026-10-20, A16): an
 * unset threshold read "Off" or "Disabled" on two screens while Full Auto
 * approved at 70 and rejected below it. Only Full Auto has an approve line.
 */
export function approveLineFor(campaign: { autonomyMode: string | null; autoApproveThreshold: number | null }): number | null {
  return campaign.autonomyMode === "full" ? campaign.autoApproveThreshold ?? null : null;
}

type Campaign = typeof areCampaigns.$inferSelect;
type Prospect = typeof prospectQueue.$inferSelect;

export interface AreEngineResult {
  /** Another tick was already running, so this one did nothing. */
  skipped?: boolean;
  campaignsProcessed: number;
  enriched: number;
  approved: number;
  rejected: number;
  sequencesGenerated: number;
  enrolled: number;
  sent: number;
  discovered: number;
  /** Sequences the completion sweep found cut short (all steps settled, more
   *  skipped than sent) and marked `canceled` rather than `completed`. */
  canceled?: number;
  /** Enrol passes refused because another was in flight for the campaign.
   *  Non-zero means "call again", NOT "nothing left". */
  enrolSkippedInFlight?: number;
}

/* ─── Helpers ───────────────────────────────────────────────────────────── */

/**
 * Resolve {{merge tags}} in an outreach body against the real prospect.
 *
 * Matching is @shared/mergeKeys, the same rule as every other substitution
 * path. The literal `firstName`/`lastName` regexes this used to carry were
 * case-insensitive but not separator-tolerant, so `{{first_name}}` — which the
 * sibling renderers resolve — fell through to the strip pass below and left a
 * hole in the sentence. This body is written by an LLM and mailed to a stranger
 * without a human in the loop, so it is the worst of the four places to
 * disagree about what a token means.
 *
 * The STRIP policy on unresolved tags is kept: it is the one implementation
 * that cannot leak braces to a prospect, and that is deliberate.
 */
export function applyMerge(text: string, p: Prospect, bookingUrl = ""): string {
  /**
   * Placeholder hygiene at the merge seam (owner-approved fix 2026-08-21,
   * after a live send). The queue row's companyName held the literal scraper
   * token "<UNKNOWN>" — truthy, so `?? "your company"` waved it through and a
   * prospect received "Grants administration at <UNKNOWN>" as a subject line.
   * An EMPTY string is the same class from the other side: not null, so no
   * fallback, and the tag vanishes leaving a hole mid-sentence ("…at .").
   * The ONE cleaner (shared/fieldHygiene) decides what counts as data;
   * placeholders and empties now fall back exactly like null. Substitution
   * happens at send time, so this covers every already-queued step too —
   * 20 in-sequence prospects carried an empty or placeholder company when
   * this shipped.
   */
  const firstName = printableName(p.firstName).slice(0, 100);
  const lastName = printableName(p.lastName).slice(0, 100);
  const company = cleanScrapedField(p.companyName, 200);
  const title = cleanScrapedField(p.title, 200);
  const lookup = buildMergeLookup(Object.entries({
    firstName: firstName || "there",
    lastName,
    company: company ?? "your company",
    companyName: company ?? "your company",
    title: title ?? "",
    bookingLink: bookingUrl,
  }));
  /**
   * A dead {{bookingLink}} takes its sentence with it, rather than sending a
   * stranger "Book a time here: ". Runs BEFORE substitution — afterwards the
   * token is gone and its carrier can no longer be found.
   */
  const carried = stripEmptyLinkCarriers(String(text ?? ""), (tok) =>
    isEmptyLinkToken(tok, lookup),
  );

  return carried.replace(/\{\{([^}]+)\}\}/g, (match, inner: string) => {
    const { name, fallback } = parseMergeToken(inner);
    const hit = name ? resolveMergeName(lookup, name) : undefined;
    // Sender tokens are DEFERRED, not stripped: which mailbox sends is the
    // pool's decision at send time, and emailDelivery fills them against
    // the chosen account. Stripping them here is what signed every campaign
    // email "Best," / blank line / "CommunityForce" (owner report
    // 2026-09-03). Every other unresolved tag is still stripped.
    if (hit === undefined) return name && isDeferredSenderToken(name) ? match : "";
    return hit || fallback || hit;
  });
}

/** Plain-text outreach body → minimal HTML for the email send. */
function textToHtml(text: string): string {
  // escapeHtml, not a local 3-char chain: the link pass below emits
  // `<a href="${mdUrl}">`, so a URL carrying a double quote closed the attribute
  // and everything after it parsed as more attributes — in outreach HTML that
  // goes to a prospect.
  const esc = escapeHtml(text);
  // Render Markdown links [label](url) AND bare URLs in one pass (no double-wrap),
  // so a {{bookingLink}} CTA — or any link — is actually clickable.
  const linked = esc.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>"]+)/g,
    (_m, label: string, mdUrl: string, bareUrl: string) =>
      mdUrl ? `<a href="${mdUrl}">${label}</a>` : `<a href="${bareUrl}">${bareUrl}</a>`,
  );
  return linked
    .split(/\n{2,}/)
    .map((para) => `<p>${para.replace(/\n/g, "<br>")}</p>`)
    .join("\n");
}

/** Serialize an unknown thrown value into a JSON-friendly details object
 *  (name + message + stack + cause). Goes into are_engine_logs.details so
 *  the Logs tab can expand a row to show the full stack. */
function errorDetails(e: unknown): Record<string, unknown> {
  if (e instanceof Error) {
    return {
      name: e.name,
      message: e.message,
      stack: e.stack,
      cause: (e as any).cause ? String((e as any).cause) : undefined,
    };
  }
  return { value: String(e) };
}

/**
 * Best-effort engine log emitter — surfaces per-phase activity to the
 * campaign detail "Logs" tab so the user can see what the engine is actually
 * doing. Never throws; logging must not break a tick.
 */
/**
 * The last line each campaign's phase wrote (audit 2026-10-20, A24). Every
 * tick wrote the same lines for every campaign — thousands a day — so a real
 * error scrolled out of the Logs tab within the hour. A line identical to the
 * last one (same level and text) within LOG_REPEAT_WINDOW_MS now bumps that
 * row's repeatCount and lastSeenAt instead of adding a row; the first row
 * keeps its details. In-process: after a restart the next line starts a row.
 */
const lastLogByPhase = new Map<string, { id: number; signature: string; at: number }>();
export const LOG_REPEAT_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Test seam: forget the last lines. */
export function __resetEngineLogRepeatsForTests(): void {
  lastLogByPhase.clear();
}

async function emitLog(
  workspaceId: number,
  campaignId: number | null,
  phase: string,
  level: "info" | "warn" | "error",
  message: string,
  details?: unknown,
): Promise<void> {
  try {
    const db = await getDb();
    if (!db) return;
    // Campaign logs are read by members: a prospect source is "Source N",
    // never its vendor's name, whoever wrote the sentence (an adapter's own
    // error included; owner 2026-11-25, services/prospectPool).
    const text = (await forMembers(message)).slice(0, 500);
    details = details === undefined ? undefined : await forViewer(details, { seesNames: false });
    const key = `${campaignId ?? 0}|${phase}`;
    const signature = `${level}|${text}`;
    const now = Date.now();
    const last = lastLogByPhase.get(key);
    if (last && last.signature === signature && now - last.at < LOG_REPEAT_WINDOW_MS) {
      await db.update(areEngineLogs)
        .set({ repeatCount: sql`${areEngineLogs.repeatCount} + 1`, lastSeenAt: new Date(now) } as never)
        .where(eq(areEngineLogs.id, last.id));
      last.at = now;
      return;
    }
    const [row] = await db.insert(areEngineLogs).values({
      workspaceId,
      campaignId: campaignId ?? null,
      phase,
      level,
      message: text,
      details: details === undefined ? null : (details as any),
      repeatCount: 1,
    } as never).$returningId();
    if (row?.id) lastLogByPhase.set(key, { id: row.id, signature, at: now });
  } catch (e) {
    // Logging failures are non-fatal — fall back to console.
    console.error("[AreEngine] emitLog failed:", e);
  }
}

/** How long engine and discovery logs are kept (audit A24). */
export const ENGINE_LOG_RETENTION_DAYS = 30;

/**
 * Delete engine and discovery logs older than ENGINE_LOG_RETENTION_DAYS, in
 * batches so a first run over a year of rows does not hold a long lock.
 * Returns how many batches ran. Daily, from _core/index.ts.
 */
export async function purgeOldEngineLogs(now: Date = new Date()): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const cutoff = new Date(now.getTime() - ENGINE_LOG_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  let batches = 0;
  for (const [table, createdAt] of [[areEngineLogs, areEngineLogs.createdAt], [discoveryLogs, discoveryLogs.createdAt]] as const) {
    for (let i = 0; i < 200; i++) {
      const [res] = await db.execute(sql`DELETE FROM ${table} WHERE ${createdAt} < ${cutoff} LIMIT 5000`);
      batches++;
      if (affectedRowsOf(res) < 5000) break;
    }
  }
  return batches;
}

/* ─── Engine entrypoint ─────────────────────────────────────────────────── */

/** In-flight guard — a slow tick must never overlap the next cron firing. */
let engineRunning = false;

/**
 * The steps of a tick, as the spend report names them (`are.<step>`). A tick
 * runs in one request context of its own and renames it at each step, so a
 * model call or lookup made anywhere below a step is recorded under it
 * rather than as "background". A call that names itself keeps its name.
 */
type EngineStep = (name: "enrich" | "screen" | "sequence" | "enroll" | "dispatch" | "complete" | "counters" | "discovery") => void;

/**
 * With a scope, a person asking for a tick of their own workspace. The schedule
 * passes none and runs everyone.
 */
export async function runAreEngine(scope?: { workspaceId: number }): Promise<AreEngineResult> {
  const result: AreEngineResult = {
    campaignsProcessed: 0,
    enriched: 0,
    approved: 0,
    rejected: 0,
    sequencesGenerated: 0,
    enrolled: 0,
    sent: 0,
    discovered: 0,
  };
  if (engineRunning) {
    console.log("[AreEngine] previous tick still running — skipping this run");
    return { ...result, skipped: true };
  }
  const db = await getDb();
  if (!db) return result;

  engineRunning = true;
  try {
    await mergeOwnRequestContext({ feature: "are.engine" }, async (ctx) => {
      const step: EngineStep = (name) => {
        ctx.feature = `are.${name}`;
      };

      // Global, serial, bounded enrichment FIRST — active campaigns only, one
      // LLM call at a time. Paused campaigns spend nothing until resumed.
      step("enrich");
      try {
        await enrichPendingGlobally(result, scope?.workspaceId);
      } catch (e) {
        console.error("[AreEngine] global enrich pass failed:", e);
      }

      const active = await db
        .select()
        .from(areCampaigns)
        .where(and(eq(areCampaigns.status, "active"), scope ? eq(areCampaigns.workspaceId, scope.workspaceId) : undefined));

      const archivedWs = await archivedWorkspaceIds();
      // Fair turns (audit 2026-10-20, F13): workspaces in turn, each one's
      // campaigns in turn, and a tick that runs past its budget leaves the rest
      // to go first next time. In table order, one workspace with many busy
      // campaigns went first every tick and everyone else waited behind it.
      const live = active.filter((c) => !archivedWs.has(c.workspaceId)); // archived workspaces are frozen (2026-08-12)
      const run = await runCampaignsFairly(live, async (campaign) => {
        try {
          await tickCampaign(campaign, result, step);
          result.campaignsProcessed++;
        } catch (e) {
          console.error(`[AreEngine] campaign ${campaign.id} tick failed:`, e);
        }
      // A person's tick of their own workspace leaves the schedule's turn and
      // carry-over alone: it sees one workspace, the schedule sees them all.
      }, { remember: !scope });
      if (run.deferred.length > 0) {
        console.log(`[AreEngine] tick budget spent after ${run.ran.length} campaign(s); ${run.deferred.length} go first next tick`);
      }
    });
  } finally {
    engineRunning = false;
  }

  if (result.campaignsProcessed > 0 || result.enriched > 0) {
    console.log(
      `[AreEngine] tick complete — campaigns=${result.campaignsProcessed} ` +
        `enriched=${result.enriched} approved=${result.approved} rejected=${result.rejected} ` +
        `sequences=${result.sequencesGenerated} enrolled=${result.enrolled} sent=${result.sent} ` +
        `discovered=${result.discovered}`,
    );
  }
  return result;
}

/* ─── Global enrichment pass (serial, bounded, active campaigns only) ───── */
/**
 * Enrich the next batch of pending prospects across every ACTIVE campaign in
 * EVERY workspace, ONE AT A TIME. This is kept separate from the per-campaign
 * tick so ordering is global (best-fit first across campaigns) and strictly
 * serial. Paused/draft/completed campaigns are skipped: pausing a campaign
 * must stop ALL its background LLM spend, not just dispatch (user directive
 * 2026-07-23). Manual enrichment (are.prospects.enrich / enrichBatch /
 * reEvaluateAll) still works on any campaign regardless of status.
 *
 * Strictly serial (await each enrichment before the next) so only one LLM call
 * is ever in flight — the whole point of the request: never overload the API.
 * Bounded by ENRICH_PER_TICK so a large backlog drains steadily over multiple
 * ticks rather than stalling the rest of the engine in a single long tick.
 */
async function enrichPendingGlobally(result: AreEngineResult, onlyWorkspaceId?: number): Promise<void> {
  const db = await getDb();
  if (!db) return;

  // Next batch, best-fit first, gated by each campaign's own minConfidence
  // (default 40) so enrichment budget only goes to prospects that clear the bar.
  // Rows scored 0 are legacy (queued before scoring existed) and always pass.
  // 'enriching' is included to recover rows left stuck by a crashed run —
  // runEnrichAgent is idempotent and overwrites cleanly.
  //
  // APPROVED rows pass regardless of score (ARE audit, 2026-08-20). The gate
  // is a screening-budget rule: don't spend enrichment on prospects we may
  // never contact. A row a HUMAN approved is past screening — we WILL contact
  // them, and without a dossier sequence generation refuses them. Live: four
  // owner-approved prospects scored 33 against gates of 35 sat
  // approved/pending, invisible to this selector, while phase 2 waited on
  // dossiers that could never come. The approval decision outranks the score
  // — override supremacy, same as everywhere else the owner has spoken.
  // Archived workspaces are frozen (2026-08-12), and left out IN SQL (audit
  // A7): they were skipped only after the page was chosen, so their rows could
  // take every slot and enrich nobody.
  const archivedWs = await archivedWorkspaceIds();
  const archivedList = Array.from(archivedWs);
  const now = new Date();
  const candidates = await db
    .select({
      id: prospectQueue.id,
      workspaceId: prospectQueue.workspaceId,
      campaignId: prospectQueue.campaignId,
    })
    .from(prospectQueue)
    // The campaign is the row's own workspace's (audit 2026-10-20, A42): by id
    // alone, a row planted under another tenant's campaign took that one's
    // status and confidence gate.
    .innerJoin(areCampaigns, and(eq(areCampaigns.id, prospectQueue.campaignId), eq(areCampaigns.workspaceId, prospectQueue.workspaceId)))
    .where(
      and(
        eq(areCampaigns.status, "active"),
        onlyWorkspaceId != null ? eq(prospectQueue.workspaceId, onlyWorkspaceId) : undefined,
        archivedList.length > 0 ? notInArray(prospectQueue.workspaceId, archivedList) : undefined,
        or(
          inArray(prospectQueue.enrichmentStatus, ["pending", "enriching"]),
          // A failed enrichment is tried again (A27), up to the limit; then
          // the screen pass rejects the prospect with the reason. Only one
          // that failed under the retry scheme — see enrichmentRetryable.
          enrichmentRetryable(now),
        ),
        // A row that keeps failing waits its turn (A7) instead of taking a
        // slot at the head of the page on every tick.
        or(isNull(prospectQueue.enrichRetryAt), lte(prospectQueue.enrichRetryAt, now)),
        // A row a human (or the screen) rejected or canceled is a decision,
        // not a backlog: enriching it spends LLM + verification credits on
        // someone who will never be contacted. Found 2026-09-16 — a rejected
        // score-0 row still matched the score branch below.
        notInArray(prospectQueue.sequenceStatus, ["skipped", "canceled"]),
        sql`(${prospectQueue.icpMatchScore} >= COALESCE(${areCampaigns.minConfidence}, ${ENRICH_MIN_CONFIDENCE_DEFAULT}) OR ${prospectQueue.icpMatchScore} = 0 OR ${prospectQueue.sequenceStatus} = 'approved')`,
      ),
    )
    // Human intent first, then best fit. A row a person APPROVED or PUSHED
    // (manual pushes carry score 0) outranks a discovered row's score; plain
    // `score DESC` starved them: on 2026-09-04 seven pushed people whose
    // first enrichment hit the AI rate limit sat "pending — will retry on the
    // next pass" for an hour while every tick's five slots went to scored
    // discovery rows across the whole engine. The retry the error message
    // promises has to be reachable.
    .orderBy(
      desc(sql`CASE WHEN ${prospectQueue.sequenceStatus} = 'approved' THEN 2 WHEN ${prospectQueue.icpMatchScore} = 0 THEN 1 ELSE 0 END`),
      desc(prospectQueue.icpMatchScore),
    )
    .limit(ENRICH_CANDIDATES);
  // Shared between workspaces (A7): the top five across the whole engine all
  // came from whichever workspace had the best scores, every tick.
  const pending = roundRobinByWorkspace(candidates, ENRICH_PER_TICK);

  if (pending.length === 0) return;

  // One enrichment at a time. A single prospect failing must not abort the rest.
  const perCampaign = new Map<number, { ws: number; ok: number; total: number }>();
  for (const p of pending) {
    if (archivedWs.has(p.workspaceId)) continue; // belt to the SQL above
    const bucket = perCampaign.get(p.campaignId) ?? { ws: p.workspaceId, ok: 0, total: 0 };
    try {
      // False: another enrichment holds the row (A35) — not this pass's to count.
      if (!(await runEnrichAgent(p.id, p.workspaceId))) continue;
      bucket.total++;
      bucket.ok++;
      result.enriched++;
    } catch (e) {
      bucket.total++;
      console.error(`[AreEngine] enrich prospect ${p.id} (campaign ${p.campaignId}) failed:`, e);
    }
    perCampaign.set(p.campaignId, bucket);
  }

  // One summary log per campaign so each campaign's Logs tab shows its activity.
  for (const [campId, b] of perCampaign) {
    if (b.total === 0) continue;
    await emitLog(b.ws, campId, "enrich", "info",
      `Enriched ${b.ok}/${b.total} prospects (serial, global pass)`);
  }
}

/**
 * A failed enrichment the engine may try again (audit A27): one that failed
 * under the retry scheme — every new failure stamps `enrichRetryAt` — with
 * tries left and its wait over. Rows that were already `failed` before the
 * scheme have no stamp and 0 attempts, and are NOT picked up: retrying that
 * backlog would be AI spend nobody asked for (coordinator review 2026-11-06).
 * They stay as they were; only a person's Enrich touches them.
 */
export function enrichmentRetryable(now: Date) {
  return and(
    eq(prospectQueue.enrichmentStatus, "failed"),
    lt(prospectQueue.enrichAttempts, ENRICH_MAX_ATTEMPTS),
    isNotNull(prospectQueue.enrichRetryAt),
    lte(prospectQueue.enrichRetryAt, now),
  );
}

/**
 * How long one engine tick may keep starting campaigns (F13). A campaign that
 * has started finishes; the ones not reached go first next tick. The cron
 * fires every 3 minutes and skips while a tick runs, so a tick far past this
 * was already starving every campaign after it in the order.
 */
export const ENGINE_TICK_BUDGET_MS = 8 * 60_000;

/** Where the fair order resumes: the turn it is on, and who was left over. */
const fairCursor = { turn: 0, deferred: [] as number[] };
export function __resetFairCursorForTests(): void { fairCursor.turn = 0; fairCursor.deferred = []; }

/**
 * The order campaigns tick in (audit 2026-10-20, F13: "round-robin per
 * workspace and campaign"). One workspace at a time in turn, each workspace's
 * campaigns in turn, so every workspace's first campaign is among the first
 * few of every tick however many campaigns another has. Both turns rotate by
 * `turn`. Campaigns a tick ran out of budget for go first in their own
 * workspace's turn, and their workspaces first, so nobody waits more than a
 * tick past a cut. Pure.
 */
export function fairCampaignOrder<T extends { id: number; workspaceId: number }>(campaigns: T[], turn: number, deferredFirst: number[] = []): T[] {
  const rotate = <U>(xs: U[], by: number) => (xs.length ? xs.slice(by % xs.length).concat(xs.slice(0, by % xs.length)) : xs);
  const byId = new Map(campaigns.map((c) => [c.id, c]));
  const deferred = deferredFirst.map((id) => byId.get(id)).filter((c): c is T => !!c);
  const deferredIds = new Set(deferred.map((c) => c.id));
  const rest = new Map<number, T[]>();
  for (const c of campaigns.slice().sort((a, b) => a.id - b.id)) {
    if (deferredIds.has(c.id)) continue;
    const g = rest.get(c.workspaceId);
    if (g) g.push(c); else rest.set(c.workspaceId, [c]);
  }
  const allWs = Array.from(new Set(campaigns.map((c) => c.workspaceId))).sort((a, b) => a - b);
  const cutWs = Array.from(new Set(deferred.map((c) => c.workspaceId)));
  const wsOrder = [...cutWs, ...rotate(allWs.filter((w) => !cutWs.includes(w)), turn)];
  const queues = wsOrder.map((ws) => [...deferred.filter((c) => c.workspaceId === ws), ...rotate(rest.get(ws) ?? [], turn)]);
  const out: T[] = [];
  for (let more = true; more;) {
    more = false;
    for (const q of queues) {
      const c = q.shift();
      if (!c) continue;
      out.push(c);
      more = true;
    }
  }
  return out;
}

/**
 * Tick campaigns in fair order until the budget is spent (F13). Returns which
 * ran and which were left for next time; the cursor remembers both.
 */
export async function runCampaignsFairly<T extends { id: number; workspaceId: number }>(
  campaigns: T[],
  tick: (c: T) => Promise<void>,
  opts: { budgetMs?: number; now?: () => number; remember?: boolean } = {},
): Promise<{ ran: number[]; deferred: number[] }> {
  const now = opts.now ?? Date.now;
  const until = now() + (opts.budgetMs ?? ENGINE_TICK_BUDGET_MS);
  const remember = opts.remember !== false;
  const order = fairCampaignOrder(campaigns, fairCursor.turn, fairCursor.deferred);
  if (remember) fairCursor.turn++;
  const ran: number[] = [];
  let i = 0;
  for (; i < order.length; i++) {
    // The first always runs, so a tick never does nothing.
    if (i > 0 && now() >= until) break;
    await tick(order[i]);
    ran.push(order[i].id);
  }
  const deferred = order.slice(i).map((c) => c.id);
  if (remember) fairCursor.deferred = deferred;
  return { ran, deferred };
}

/**
 * Up to `n` rows, one workspace at a time in turn (audit A7). `rows` is the
 * selector's page, best first; each workspace keeps that order among its own,
 * and the workspace with the best row goes first.
 */
export function roundRobinByWorkspace<T extends { workspaceId: number }>(rows: T[], n: number): T[] {
  const queues = new Map<number, T[]>();
  for (const r of rows) {
    const q = queues.get(r.workspaceId);
    if (q) q.push(r); else queues.set(r.workspaceId, [r]);
  }
  const out: T[] = [];
  while (out.length < n) {
    let took = false;
    for (const q of Array.from(queues.values())) {
      const r = q.shift();
      if (!r) continue;
      out.push(r);
      took = true;
      if (out.length >= n) break;
    }
    if (!took) break;
  }
  return out;
}

/**
 * Reject the campaign's still-pending prospects whose enrichment failed on
 * its last allowed attempt, with the reason (audit A27). They held a queue
 * slot for ever: never retried, never screened, counted as working. Approved
 * rows are a person's decision and are left; staged ones leave through the
 * no-email door's give-up. Returns how many.
 */
export async function rejectExhaustedEnrichment(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  wsId: number,
  campId: number,
): Promise<number> {
  const exhausted = await db
    .select({ id: prospectQueue.id, attempts: prospectQueue.enrichAttempts, error: prospectQueue.enrichmentError })
    .from(prospectQueue)
    .where(and(
      eq(prospectQueue.campaignId, campId),
      eq(prospectQueue.workspaceId, wsId),
      eq(prospectQueue.sequenceStatus, "pending"),
      eq(prospectQueue.enrichmentStatus, "failed"),
      gte(prospectQueue.enrichAttempts, ENRICH_MAX_ATTEMPTS),
    ))
    .limit(SCREEN_BATCH);
  let n = 0;
  for (const r of exhausted) {
    const why = String(r.error ?? "").trim().slice(0, 300) || "no reason recorded";
    await db.update(prospectQueue)
      .set({ sequenceStatus: "skipped", rejectedAt: new Date(), rejectionKind: "enrichment_failed", rejectionReason: `Enrichment failed ${r.attempts} times: ${why}` })
      .where(and(eq(prospectQueue.id, r.id), eq(prospectQueue.workspaceId, wsId), eq(prospectQueue.sequenceStatus, "pending")));
    n++;
  }
  return n;
}

/**
 * Apply the self-heal to a set of revivable failed rows (email found, pool
 * recovered, LinkedIn URL found), per prospect, through planHealRevival
 * (@shared/areStepCadence). One copy per step goes back on the queue, spaced
 * a campaign gap apart from now (or from the last send); duplicates and
 * already-handled steps are superseded so the next tick cannot revive them;
 * later scheduled steps move back only as far as the spacing needs. It used
 * to flip every such row to `scheduled` at its ORIGINAL, long-past time —
 * a burst of the whole sequence, duplicates included, the moment an email
 * turned up (audit 2026-09-24: 8 CommunityForce and 9 LSI prospects exposed,
 * bursts of up to 8). Every write is conditional on the row still being in
 * the state the plan read.
 */
async function applyHealRevival(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  wsId: number,
  campId: number,
  gapDays: number,
  healable: { id: number; prospectQueueId: number }[],
): Promise<{ revived: number; superseded: number; pushed: number; revivedProspectIds: number[] }> {
  const prospectIds = Array.from(new Set(healable.map((h) => h.prospectQueueId)));
  if (prospectIds.length === 0) return { revived: 0, superseded: 0, pushed: 0, revivedProspectIds: [] };
  const healIds = new Set(healable.map((h) => h.id));
  const rows = await db
    .select({
      id: areExecutionQueue.id,
      prospectQueueId: areExecutionQueue.prospectQueueId,
      stepIndex: areExecutionQueue.stepIndex,
      status: areExecutionQueue.status,
      scheduledAt: areExecutionQueue.scheduledAt,
      executedAt: areExecutionQueue.executedAt,
    })
    .from(areExecutionQueue)
    .where(and(
      eq(areExecutionQueue.workspaceId, wsId),
      eq(areExecutionQueue.campaignId, campId),
      inArray(areExecutionQueue.prospectQueueId, prospectIds),
    ));
  const nowMs = Date.now();
  let revived = 0, superseded = 0, pushed = 0;
  const revivedProspectIds: number[] = [];
  for (const pid of prospectIds) {
    const mine = rows
      .filter((r) => r.prospectQueueId === pid)
      .map((r) => ({ ...r, healable: healIds.has(r.id) }));
    const plan = planHealRevival(mine, gapDays, nowMs);
    for (const v of plan.revive) {
      await db.update(areExecutionQueue)
        .set({ status: "scheduled", failureReason: null, executedAt: null, scheduledAt: v.to } as never)
        .where(and(eq(areExecutionQueue.id, v.id), eq(areExecutionQueue.status, "failed")));
      revived++;
    }
    if (plan.supersede.length > 0) {
      await db.update(areExecutionQueue)
        .set({ status: "skipped", failureReason: HEAL_SUPERSEDED, executedAt: new Date() } as never)
        .where(and(inArray(areExecutionQueue.id, plan.supersede), eq(areExecutionQueue.status, "failed")));
      superseded += plan.supersede.length;
    }
    for (const c of plan.reschedule) {
      await db.update(areExecutionQueue)
        .set({ scheduledAt: c.to } as never)
        .where(and(eq(areExecutionQueue.id, c.id), eq(areExecutionQueue.status, "scheduled")));
      pushed++;
    }
    if (plan.revive.length > 0) revivedProspectIds.push(pid);
  }
  return { revived, superseded, pushed, revivedProspectIds };
}

/**
 * A prospect's steps that went out, or may have, for enrolment to resume past.
 *
 * A step whose send state is unknown counts as sent (audit 2026-10-20, A70):
 * it was claimed and handed to the mailbox, and whether it left is not known —
 * the claim's own reason, or the pool's when the provider's answer was lost.
 * Re-enrolment counted `sent` alone and minted those steps again, which is how
 * a prospect gets the same email twice.
 */
export async function stepsAlreadySent(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  wsId: number,
  prospectQueueId: number,
): Promise<Array<{ stepIndex: number; executedAt: Date | null }>> {
  return db
    .select({ stepIndex: areExecutionQueue.stepIndex, executedAt: areExecutionQueue.executedAt })
    .from(areExecutionQueue)
    .where(and(
      eq(areExecutionQueue.workspaceId, wsId),
      eq(areExecutionQueue.prospectQueueId, prospectQueueId),
      or(
        eq(areExecutionQueue.status, "sent"),
        and(
          eq(areExecutionQueue.status, "failed"),
          or(
            eq(areExecutionQueue.failureReason, DISPATCH_INTERRUPTED),
            like(areExecutionQueue.failureReason, `${SEND_STATE_UNKNOWN}%`),
          ),
        ),
      ),
    ));
}

/**
 * Another of this workspace's prospect rows for the same person that is in a
 * sequence (enrolled, paused, replied or done), or null (audit A12). The
 * discovery claim, the scraper's choke point and campaign exclusivity keep the
 * same person out of the queue twice — but a race between two saves, a
 * duplicate from before exclusivity, or two spellings of one profile can still
 * leave a second row, and enrolling it mails the person again. Matched on the
 * address (the column is indexed; MySQL's collation ignores case) and on the
 * exact profile URL.
 */
export async function enrolledElsewhere(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  wsId: number,
  row: { id: number; email?: string | null; linkedinUrl?: string | null },
): Promise<number | null> {
  const email = String(row.email ?? "").trim();
  const url = String(row.linkedinUrl ?? "").trim();
  if (!email && !url) return null;
  const same = [
    email ? eq(prospectQueue.email, email) : undefined,
    url ? eq(prospectQueue.linkedinUrl, url) : undefined,
  ].filter(Boolean) as ReturnType<typeof eq>[];
  const [twin] = await db
    .select({ id: prospectQueue.id, email: prospectQueue.email, linkedinUrl: prospectQueue.linkedinUrl })
    .from(prospectQueue)
    .where(and(
      eq(prospectQueue.workspaceId, wsId),
      ne(prospectQueue.id, row.id),
      inArray(prospectQueue.sequenceStatus, ["enrolled", "paused", "replied", "completed"]),
      same.length === 1 ? same[0] : or(...same),
    ))
    .orderBy(prospectQueue.id)
    .limit(1);
  return twin?.id ?? null;
}

/** ARE Settings' Daily Send Cap when the workspace has no settings row: the column's default. */
export const ARE_WORKSPACE_DAILY_CAP_DEFAULT = 50;

/**
 * Sends the Revenue Engine has left today across all of a workspace's
 * campaigns, under ARE Settings' Daily Send Cap (audit 2026-10-20, A19). Every
 * sent step counts, email or LinkedIn, as a campaign's own cap counts them.
 * Fails closed like the pause read: a read that throws leaves nothing to send.
 */
export async function areWorkspaceSendsLeft(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  wsId: number,
  startOfDay: Date,
): Promise<{ left: number; reason: string }> {
  try {
    const [s] = await db
      .select({ cap: workspaceSettings.areDefaultDailySendCap })
      .from(workspaceSettings)
      .where(eq(workspaceSettings.workspaceId, wsId))
      .limit(1);
    const cap = Number(s?.cap ?? ARE_WORKSPACE_DAILY_CAP_DEFAULT);
    const [sent] = await db
      .select({ n: sql<number>`count(*)` })
      .from(areExecutionQueue)
      .where(and(
        eq(areExecutionQueue.workspaceId, wsId),
        eq(areExecutionQueue.status, "sent"),
        gte(areExecutionQueue.executedAt, startOfDay),
      ));
    const n = Number(sent?.n ?? 0);
    return { left: Math.max(0, cap - n), reason: `the workspace's Revenue Engine daily cap: ${n} of ${cap} sent today across all campaigns` };
  } catch (e) {
    return { left: 0, reason: `the workspace's Revenue Engine daily cap could not be read (${(e as Error)?.message ?? e}), so nothing is sent` };
  }
}

/**
 * Why a dispatch loop already running must stop now, or null to go on (A29).
 * Read fresh, not through the send window's one-minute cache, and FAILS
 * CLOSED: a read that throws stops the loop, because sending while unsure
 * whether someone paused is the one outcome a pause exists to prevent.
 */
async function dispatchStopReason(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  wsId: number,
  campId: number,
): Promise<string | null> {
  try {
    const [c] = await db
      .select({ status: areCampaigns.status })
      .from(areCampaigns)
      .where(and(eq(areCampaigns.id, campId), eq(areCampaigns.workspaceId, wsId)))
      .limit(1);
    if (!c) return "the campaign could not be found";
    if (c.status !== "active") return `the campaign was set to ${c.status}`;
    const [ws] = await db
      .select({ pausedAt: workspaceSettings.outboundPausedAt })
      .from(workspaceSettings)
      .where(eq(workspaceSettings.workspaceId, wsId))
      .limit(1);
    if (ws?.pausedAt) return "outbound was paused for this workspace";
    if (!(await inSendWindow(wsId))) return "the send window closed";
    return null;
  } catch (e) {
    return `the pause switches could not be read (${String((e as Error)?.message ?? e).slice(0, 200)})`;
  }
}

/* ─── Per-campaign tick ─────────────────────────────────────────────────── */
/**
 * Phase 3 — ENROLL, as a callable. Turns each approved prospect's
 * generatedSequence into are_execution_queue rows and marks it enrolled.
 *
 * Extracted from tickCampaign so it can be run ON ITS OWN, against a
 * PAUSED campaign, without the surrounding tick. The reason is operational:
 * on 2026-08-17 the only way to enrol 112 partly-sent prospects was to
 * unpause, run a full engine tick, and re-pause before dispatch could find
 * anything due — from a browser session whose calls could time out and
 * complete late, leaving campaigns active with nobody watching. Enrolment
 * is bookkeeping and dispatch is outreach; they must be separable.
 *
 * ONE implementation. tickCampaign calls this; so does
 * are.engine.enrollOnly. They cannot drift.
 */
/**
 * Per-campaign in-flight set for enrolment. Two concurrent enrol runs on the
 * same campaign both read a prospect as `approved`, both pass the scheduled-
 * rows guard (neither has inserted yet), and both insert — the prospect gets
 * every remaining step twice. Live on 2026-08-17: Heather Daughtery, 12 rows
 * for a 6-step remainder, from two enrollOnly calls 18 seconds apart. The
 * guard is a read-then-write and cannot be made atomic without a lock; this
 * is the lock. Same shape as `engineRunning`, scoped to the campaign so
 * different campaigns still enrol in parallel.
 */
const enrollInFlight = new Set<number>();

export async function enrollApprovedForCampaign(
  campaign: Campaign,
  result: AreEngineResult,
): Promise<void> {
  const db = await getDb();
  if (!db) return;
  const wsId = campaign.workspaceId;
  const campId = campaign.id;
  if (enrollInFlight.has(campId)) {
    await emitLog(wsId, campId, "enroll", "warn",
      "Enrol pass skipped — another enrol run for this campaign is still in flight");
    // Surface it on the result too. A caller looping "until enrolled hits
    // zero" would otherwise read a lock-skip as "done" — the same silent
    // no-op that made a wedged engineRunning flag look like success.
    result.enrolSkippedInFlight = (result.enrolSkippedInFlight ?? 0) + 1;
    return;
  }
  enrollInFlight.add(campId);
  try {
    await enrollApprovedForCampaignUnlocked(db, campaign, result);
  } finally {
    enrollInFlight.delete(campId);
  }
}

async function enrollApprovedForCampaignUnlocked(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  campaign: Campaign,
  result: AreEngineResult,
): Promise<void> {
  const wsId = campaign.workspaceId;
  const campId = campaign.id;

  // What THIS run enrolled (A68: the log used to report the rows it read).
  let enrolledHere = 0;
  let finalChecksThisTick = 0;
  /** With the email channel off no address is used, so none is held. */
  const emailOn = campaignChannelOn(campaign.channelsEnabled, "email");
  try {
    /**
     * VALID ADDRESSES ONLY (owner decision 2026-12-24, services/are/emailGate).
     * First the free half: a person whose verified address has changed in People
     * since they were added gets it here. Then the people still held get their
     * one final check, out of this tick's allowance: the page below no longer
     * reads them, so the check inside the loop would never reach them.
     */
    if (emailOn) {
      await adoptVerified(db, wsId, campId);
      const unchecked = await db
        .select({ id: prospectQueue.id })
        .from(prospectQueue)
        .innerJoin(prospectIntelligence, eq(prospectIntelligence.prospectQueueId, prospectQueue.id))
        .where(and(
          eq(prospectQueue.campaignId, campId),
          eq(prospectQueue.workspaceId, wsId),
          eq(prospectQueue.sequenceStatus, "approved"),
          isNotNull(prospectQueue.personProspectId),
          isNull(prospectQueue.addressCheckedAt),
          isNull(prospectIntelligence.copyHoldReason),
          enrolmentHeldForAddress(db),
        ))
        .orderBy(prospectQueue.id)
        .limit(FINAL_CHECKS_PER_TICK);
      for (const row of unchecked) {
        // Marked before the check, which can spend: a check that dies part-way is not paid for again.
        const claim = await db.update(prospectQueue).set({ addressCheckedAt: new Date() })
          .where(and(eq(prospectQueue.id, row.id), eq(prospectQueue.workspaceId, wsId), isNull(prospectQueue.addressCheckedAt)));
        if (affectedRowsOf(claim) !== 1) continue;
        finalChecksThisTick++;
        const { runFinalCheckForQueueRow } = await import("./services/enrichment/finalCheck");
        await runFinalCheckForQueueRow(wsId, row.id);
      }
    }

    const rows = await db
      .select({
        id: prospectQueue.id,
        email: prospectQueue.email,
        linkedinUrl: prospectQueue.linkedinUrl,
        companyDomain: prospectQueue.companyDomain,
        personProspectId: prospectQueue.personProspectId,
        addressCheckedAt: prospectQueue.addressCheckedAt,
        sequence: prospectIntelligence.generatedSequence,
        cadence: prospectIntelligence.cadenceDayOffsets,
      })
      .from(prospectQueue)
      .innerJoin(
        prospectIntelligence,
        eq(prospectIntelligence.prospectQueueId, prospectQueue.id),
      )
      .where(
        and(
          eq(prospectQueue.campaignId, campId),
          eq(prospectQueue.workspaceId, wsId),
          eq(prospectQueue.sequenceStatus, "approved"),
          sql`${prospectIntelligence.generatedSequence} IS NOT NULL`,
          /**
           * THE EMAIL GATE (owner decision 2026-08-20). An email-less
           * prospect whose sequence contains an email step used to be
           * enrolled anyway, and every such step could only fail at its due
           * time ("Prospect has no email address") — three identical 29-row
           * failure batches between 08-16 and 08-20. Now enrolment waits:
           * the row stays `approved`, and this WHERE re-admits it the moment
           * enrichment lands an address. The dispatch-time fail + heal stay
           * as the backstop for an address that vanishes AFTER enrolment.
           * In SQL, not the loop — a loop `continue` leaves the row matching
           * this WHERE, and ten of them starve the page (the 320072b shape,
           * same as the zero-step case below).
           *
           * "Contains an email step" must agree with normalizeSequence,
           * which defaults a MISSING channel to email: JSON_SEARCH finds
           * explicit 'email' channels, and the JSON_EXTRACT length compare
           * catches steps with no channel key at all. (A channel spelled
           * "Email" escapes both arms — that row enrolls and its email steps
           * fail healably at dispatch: the pre-gate behaviour, not a new
           * failure mode.) LinkedIn-only sequences enroll regardless — they
           * need no address.
           */
          sql`((${prospectQueue.email} IS NOT NULL AND ${prospectQueue.email} <> '')
               OR NOT (
                 JSON_SEARCH(${prospectIntelligence.generatedSequence}, 'one', 'email', NULL, '$[*].channel') IS NOT NULL
                 OR COALESCE(JSON_LENGTH(JSON_EXTRACT(${prospectIntelligence.generatedSequence}, '$[*].channel')), 0)
                    < JSON_LENGTH(${prospectIntelligence.generatedSequence})
               ))`,
          // A stored sequence that yields no steps is the one exit from the
          // loop below that does not change the row: status stays `approved`
          // and generatedSequence stays non-null, so it matches this WHERE
          // again on the very next tick. Ten of them (the whole per-tick
          // allowance) and this campaign never enrols anyone again.
          //
          // Exactly equivalent to `normalizeSequence(raw).length === 0`, and
          // that is checkable rather than hopeful: normalizeSequence is a
          // pure .map, so it never drops a step — it returns [] only when the
          // stored value is not an array, or is an empty one. JSON_TYPE
          // covers the first (an LLM writing an object instead of a list),
          // JSON_LENGTH the second.
          sql`(JSON_TYPE(${prospectIntelligence.generatedSequence}) = 'ARRAY'
               AND JSON_LENGTH(${prospectIntelligence.generatedSequence}) > 0)`,
          // An address nobody has confirmed waits too. Here and not in the
          // loop for the same reason: a held row must not fill the page.
          emailOn ? addressReady(db) : undefined,
          // Research phase 3: copy that breaks one of the research's avoid
          // rules waits for a person to release or regenerate it, in every
          // autonomy mode, since no mode has anyone read the copy first.
          isNull(prospectIntelligence.copyHoldReason),
        ),
      )
      // Oldest approved first. Anything but an arbitrary page.
      .orderBy(prospectQueue.id)
      .limit(ENROLL_PER_CAMPAIGN_TICK);

    // Those rows are now out of the page — which fixes the starvation and,
    // on its own, would make them invisible instead: approved forever, never
    // enrolled, nothing saying why. Counted and logged so the campaign log
    // names the defect. Same trade as the auto-send fix: filter in SQL, keep
    // the number.
    const [unusable] = await db
      .select({ n: sql<number>`count(*)` })
      .from(prospectQueue)
      .innerJoin(
        prospectIntelligence,
        eq(prospectIntelligence.prospectQueueId, prospectQueue.id),
      )
      .where(
        and(
          eq(prospectQueue.campaignId, campId),
          eq(prospectQueue.workspaceId, wsId),
          eq(prospectQueue.sequenceStatus, "approved"),
          sql`${prospectIntelligence.generatedSequence} IS NOT NULL`,
          sql`NOT (JSON_TYPE(${prospectIntelligence.generatedSequence}) = 'ARRAY'
                   AND JSON_LENGTH(${prospectIntelligence.generatedSequence}) > 0)`,
        ),
      );
    const unusableCount = Number(unusable?.n ?? 0);

    // Held for an avoid rule, and SAID so — same trade as the counters here.
    const [held] = await db
      .select({ n: sql<number>`count(*)` })
      .from(prospectQueue)
      .innerJoin(prospectIntelligence, eq(prospectIntelligence.prospectQueueId, prospectQueue.id))
      .where(
        and(
          eq(prospectQueue.campaignId, campId),
          eq(prospectQueue.workspaceId, wsId),
          eq(prospectQueue.sequenceStatus, "approved"),
          isNotNull(prospectIntelligence.copyHoldReason),
        ),
      );
    const heldCount = Number(held?.n ?? 0);
    if (heldCount > 0) {
      await emitLog(wsId, campId, "enroll", "warn",
        `${heldCount} approved prospect${heldCount === 1 ? "'s sequence breaks" : "s' sequences break"} an avoid rule from your research and ${heldCount === 1 ? "is" : "are"} waiting for review — open the prospect to release or regenerate.`);
    }
    if (unusableCount > 0) {
      await emitLog(wsId, campId, "enroll", "warn",
        `${unusableCount} approved prospect${unusableCount === 1 ? " has" : "s have"} a generated sequence with no usable steps — not enrolled. Regenerate the sequence for these prospects.`);
    }

    // Held by the email gate, and SAID so — same trade as the unusable
    // counter: the SQL filter keeps these rows off the page, the count keeps
    // them from being invisible (approved forever, no reason given).
    const [waitingEmail] = await db
      .select({ n: sql<number>`count(*)` })
      .from(prospectQueue)
      .innerJoin(
        prospectIntelligence,
        eq(prospectIntelligence.prospectQueueId, prospectQueue.id),
      )
      .where(
        and(
          eq(prospectQueue.campaignId, campId),
          eq(prospectQueue.workspaceId, wsId),
          eq(prospectQueue.sequenceStatus, "approved"),
          sql`${prospectIntelligence.generatedSequence} IS NOT NULL`,
          sql`(JSON_TYPE(${prospectIntelligence.generatedSequence}) = 'ARRAY'
               AND JSON_LENGTH(${prospectIntelligence.generatedSequence}) > 0)`,
          sql`(${prospectQueue.email} IS NULL OR ${prospectQueue.email} = '')`,
          sql`(JSON_SEARCH(${prospectIntelligence.generatedSequence}, 'one', 'email', NULL, '$[*].channel') IS NOT NULL
               OR COALESCE(JSON_LENGTH(JSON_EXTRACT(${prospectIntelligence.generatedSequence}, '$[*].channel')), 0)
                  < JSON_LENGTH(${prospectIntelligence.generatedSequence}))`,
        ),
      );
    const waitingEmailCount = Number(waitingEmail?.n ?? 0);
    if (waitingEmailCount > 0) {
      await emitLog(wsId, campId, "enroll", "info",
        `${waitingEmailCount} approved prospect${waitingEmailCount === 1 ? " is" : "s are"} waiting for an email address — email steps are not scheduled until enrichment finds one`);
    }

    // Held because the address is not marked valid, and SAID so.
    if (emailOn) {
      const [heldAddress] = await db
        .select({ n: sql<number>`count(*)` })
        .from(prospectQueue)
        .innerJoin(prospectIntelligence, eq(prospectIntelligence.prospectQueueId, prospectQueue.id))
        .where(and(
          eq(prospectQueue.campaignId, campId),
          eq(prospectQueue.workspaceId, wsId),
          eq(prospectQueue.sequenceStatus, "approved"),
          enrolmentHeldForAddress(db),
        ));
      const n = Number(heldAddress?.n ?? 0);
      if (n > 0) {
        await emitLog(wsId, campId, "enroll", "warn",
          `${n} approved prospect${n === 1 ? " is" : "s are"} not enrolled: ${n === 1 ? "the address is" : "their addresses are"} not marked valid. Review ${n === 1 ? "it" : "them"} under "Address on hold" on the Prospects tab.`);
      }
    }

    for (const row of rows) {
      /**
       * Approved again after a pause: its steps are HELD, not gone (A3). Put
       * them back on the calendar from now, keeping their spacing, rather than
       * minting a second copy of the sequence beside them.
       */
      if ((await releaseProspectSteps(db, wsId, row.id, new Date())) > 0) {
        await db.update(prospectQueue).set({ sequenceStatus: "enrolled" })
          .where(and(eq(prospectQueue.id, row.id), eq(prospectQueue.workspaceId, wsId)));
        await emitLog(wsId, campId, "enroll", "info", `Prospect ${row.id} resumed: held steps put back on the calendar from now`);
        continue;
      }
      // Idempotency — if LIVE execution rows already exist, just sync the status.
      //
      // "Live" is the word that was missing. This counted ALL execution rows,
      // so a prospect whose sequence had been canceled (every step `skipped`)
      // and then re-approved with a freshly generated sequence was treated as
      // already enrolled: status flipped to `enrolled`, no rows were minted,
      // and the completion sweep — which sees zero scheduled and calls that
      // done — marked the prospect `completed` within the hour. Live on
      // 2026-08-16: 141 regenerated sequences, ZERO enrolled steps, 112 of
      // them "completed" without a single follow-up ever being scheduled.
      // The user saw sequences finish in hours that were written to run for
      // fourteen days.
      //
      // Only rows that still represent PENDING work — status scheduled — mean
      // "this prospect is enrolled and needs nothing from us". Everything
      // else, sent included, is history.
      //
      // The first version of this fix counted `scheduled OR sent`, and that
      // re-broke it from the other side within the hour: a prospect whose
      // step 1 had gone out and whose steps 2–7 were skipped has ONE sent row,
      // tripped the guard, got flipped to enrolled with nothing scheduled, and
      // the resume logic below — written for exactly that prospect — never
      // ran. 112 people, same afternoon. Sent rows are what resume READS; they
      // cannot also be what stops it running.
      const [existing] = await db
        .select({ n: sql<number>`count(*)` })
        .from(areExecutionQueue)
        .where(and(
          eq(areExecutionQueue.prospectQueueId, row.id),
          eq(areExecutionQueue.status, "scheduled"),
        ));
      if (Number(existing?.n ?? 0) > 0) {
        await db
          .update(prospectQueue)
          .set({ sequenceStatus: "enrolled" })
          .where(eq(prospectQueue.id, row.id));
        continue;
      }

      // Final record-detail validation via the canonical person (QuickEnrich
      // + stored LinkedIn + Reoon through the ONE comprehensive pass).
      // Best-effort and tick-bounded: enrollment NEVER blocks on it. Runs
      // BEFORE the suppression check so suppression evaluates the address
      // that will actually be used.
      const checkedAt = row.addressCheckedAt ? new Date(row.addressCheckedAt).getTime() : 0;
      if (row.personProspectId && finalChecksThisTick < FINAL_CHECKS_PER_TICK && Date.now() - checkedAt > FINAL_CHECK_AGAIN_MS) {
        finalChecksThisTick++;
        await db.update(prospectQueue).set({ addressCheckedAt: new Date() }).where(and(eq(prospectQueue.id, row.id), eq(prospectQueue.workspaceId, wsId)));
        const { runFinalCheckForQueueRow } = await import("./services/enrichment/finalCheck");
        const check = await runFinalCheckForQueueRow(wsId, row.id);
        if (check.mirroredEmail) {
          row.email = check.mirroredEmail;
          await emitLog(wsId, campId, "enroll", "info",
            `Final check upgraded prospect ${row.id} to verified person email before enrollment`);
        }
        // The check may also have learnt that the address is bad. The page's
        // rule again, on this one row: it stays approved, and held.
        if (check.ran && emailOn && normalizeSequence(row.sequence).some((s) => s.channel === "email") && (await isAddressHeld(db, wsId, row.id))) continue;
      }

      // Suppressed? Skip rather than enroll. The ONE check (A8): both lists,
      // by address, LinkedIn profile and company domain — this read the
      // campaign list by address only, and never the workspace list.
      const suppression = await findSuppression(wsId, { email: row.email, linkedinUrl: row.linkedinUrl, companyDomain: row.companyDomain, personId: row.personProspectId ?? null }, "any", { archived: true });
      if (suppression) {
        await db
          .update(prospectQueue)
          .set({
            sequenceStatus: "skipped",
            rejectedAt: new Date(),
            rejectionKind: "suppression",
            rejectionReason: (suppression.list === "people" ? "Archived in People — not enrolled" : `On suppression list — not enrolled (${describeSuppression(suppression)})`).slice(0, 500),
          })
          .where(eq(prospectQueue.id, row.id));
        continue;
      }

      // The same person already in a sequence (A12): not enrolled twice.
      const twin = await enrolledElsewhere(db, wsId, row);
      if (twin != null) {
        await db
          .update(prospectQueue)
          .set({
            sequenceStatus: "skipped",
            rejectedAt: new Date(),
            rejectionKind: "dedupe",
            rejectionReason: `Already in a sequence as prospect #${twin} (same email or LinkedIn profile) — not enrolled twice`,
          })
          .where(and(eq(prospectQueue.id, row.id), eq(prospectQueue.workspaceId, wsId)));
        await emitLog(wsId, campId, "enroll", "warn", `Prospect ${row.id} not enrolled: the same person is already in a sequence as prospect ${twin}`);
        continue;
      }

      // Or in one of the workspace's own Sequences (2026-12-24). Every door
      // into a campaign asks this; someone put into a Sequence after they were
      // queued here, and before they were enrolled, was written to by both.
      const [ownSequence] = row.personProspectId
        ? (await activeSequencesForProspects(wsId, [row.personProspectId])).get(row.personProspectId) ?? []
        : [];
      if (ownSequence) {
        await db
          .update(prospectQueue)
          .set({
            sequenceStatus: "skipped",
            rejectedAt: new Date(),
            rejectionKind: "dedupe",
            rejectionReason: `Already in the sequence "${ownSequence.sequenceName}" — not enrolled in a campaign as well`.slice(0, 500),
          })
          .where(and(eq(prospectQueue.id, row.id), eq(prospectQueue.workspaceId, wsId)));
        await emitLog(wsId, campId, "enroll", "warn", `Prospect ${row.id} not enrolled: they are in the sequence "${ownSequence.sequenceName}"`);
        continue;
      }

      const steps = normalizeSequence(row.sequence);
      if (steps.length === 0) {
        // Unreachable: the WHERE above excludes these. Kept, and no longer a
        // bare `continue`, because the two ways of asking the same question
        // sit in different languages — if they ever disagree, falling through
        // inserts zero execution rows and then marks the prospect `enrolled`,
        // which is a person in a campaign that will never touch them. Better
        // to stop, say so, and drain the row so it cannot cycle.
        await db
          .update(prospectQueue)
          .set({
            sequenceStatus: "skipped",
            rejectedAt: new Date(),
            rejectionKind: "no_steps",
            rejectionReason: "Generated sequence has no usable steps",
          })
          .where(eq(prospectQueue.id, row.id));
        await emitLog(wsId, campId, "enroll", "warn",
          `Prospect ${row.id} skipped — generated sequence normalised to zero steps (SQL and normalizeSequence disagree; investigate).`);
        continue;
      }

      /**
       * Enrolment must RESUME a sequence, not restart it.
       *
       * This minted every step from `now + dayOffset`, which is right for a
       * prospect nobody has touched and wrong for anyone else. A prospect
       * whose earlier steps already SENT — a re-enrolment after a cancel, a
       * regenerated sequence, a heal — would get a second copy of the steps
       * they had already received, and the whole cadence re-anchored to today
       * instead of to the day their first email actually went. Live on
       * 2026-08-17: 112 prospects with step 1 delivered, about to be handed
       * step 1 again.
       *
       * So: read what has been sent, skip those stepIndexes, and anchor the
       * remaining offsets to the FIRST send so the day-3 follow-up lands on
       * day 3 of the conversation the prospect is actually having. Nothing
       * sent yet → identical to before (anchor = now, all steps).
       */
      const priorSends = await stepsAlreadySent(db, wsId, row.id);
      const sentIdx = new Set(priorSends.map((r) => r.stepIndex));
      const firstSendMs = priorSends
        .map((r) => (r.executedAt ? new Date(r.executedAt).getTime() : NaN))
        .filter((t) => Number.isFinite(t))
        .sort((a, b) => a - b)[0];
      const now = Date.now();
      const anchor = firstSendMs ?? now;
      // The CAMPAIGN owns the cadence (0169): step k is due at anchor + k × gap,
      // whatever `day` the generated sequence carried. Position counts ALL
      // steps (sent ones included) so a resumed prospect stays on its grid.
      const gapDays = effectiveStepGapDays((campaign as { stepGapDays?: number | null }).stepGapDays);
      // The prospect's own timeline (0170) wins over the campaign grid when
      // set — through the ONE sanitiser, never the raw column.
      const dayOffsets = sanitizeDayOffsets(row.cadence);
      const positionOf = new Map<number, number>(steps.map((s, i) => [s.stepIndex, i]));
      const remaining = steps.filter((s) => !sentIdx.has(s.stepIndex));
      if (remaining.length === 0) {
        // Everything already sent: nothing to enrol, and the completion sweep
        // will settle it. Not a `continue` that leaves the row matching its own
        // WHERE — status changes to enrolled here so the sweep can see it.
        await db.update(prospectQueue).set({ sequenceStatus: "enrolled" }).where(eq(prospectQueue.id, row.id));
        continue;
      }
      // Never in the past, and never closer together than the cadence: a
      // resumed sequence whose slots have gone is RE-SPACED from now (A2).
      // Flooring each step at now made every overdue step due in the same
      // tick — a re-approved prospect got several emails at once.
      const dueTimes = respaced(
        remaining.map((s) => anchor + dayOffsetForPosition(dayOffsets, positionOf.get(s.stepIndex) ?? 0, gapDays) * 86_400_000),
        now,
      );
      const execRows = remaining.map((s, i) => ({
        workspaceId: wsId,
        campaignId: campId,
        prospectQueueId: row.id,
        stepIndex: s.stepIndex,
        channel: s.channel,
        scheduledAt: new Date(dueTimes[i]),
        status: "scheduled" as const,
        messageContent: { subject: s.subject, body: s.body, variantKey: s.variantKey },
      }));
      await db.insert(areExecutionQueue).values(execRows as never);
      if (sentIdx.size > 0) {
        await emitLog(wsId, campId, "enroll", "info",
          `Prospect ${row.id} resumed: ${sentIdx.size} step${sentIdx.size === 1 ? "" : "s"} already sent, ${remaining.length} scheduled from first-send anchor`);
      }
      await db
        .update(prospectQueue)
        .set({ sequenceStatus: "enrolled" })
        .where(eq(prospectQueue.id, row.id));
      result.enrolled++;
      enrolledHere++;
    }
    if (enrolledHere > 0) {
      await emitLog(wsId, campId, "enroll", "info",
        `Enrolled ${enrolledHere} prospect${enrolledHere === 1 ? "" : "s"} into execution queue${rows.length > enrolledHere ? ` (${rows.length - enrolledHere} of the ${rows.length} read were not)` : ""}`);
    }
  } catch (e) {
    console.error(`[AreEngine] campaign ${campId} enroll phase failed:`, e);
    await emitLog(wsId, campId, "enroll", "error", String((e as Error)?.message ?? e));
  }
}

/**
 * The verified addresses in People, taken over by the campaign's own copies.
 * Run at enrolment, which every tick does just before it sends. Best effort:
 * without it the address gate still holds.
 */
async function adoptVerified(db: NonNullable<Awaited<ReturnType<typeof getDb>>>, wsId: number, campId: number): Promise<void> {
  try {
    const n = (await adoptVerifiedAddresses(db, wsId, campId)).length;
    if (n > 0) await emitLog(wsId, campId, "enroll", "info", `${n} prospect${n === 1 ? " now uses" : "s now use"} the verified address from People`);
  } catch (e) {
    console.error(`[AreEngine] campaign ${campId} could not take over verified addresses:`, e);
  }
}

async function tickCampaign(campaign: Campaign, result: AreEngineResult, step: EngineStep): Promise<void> {
  const db = await getDb();
  if (!db) return;
  const wsId = campaign.workspaceId;
  const campId = campaign.id;

  // NOTE: enrichment is NOT a per-campaign phase — it runs once, globally and
  // serially, in enrichPendingGlobally() before this loop (active campaigns
  // only, one LLM call at a time). The tick below starts at SCREEN.

  /* ── Phase 1: SCREEN — auto-approve / auto-reject ──────────────────── */
  step("screen");
  try {
    /* 1a. Reject what can never be enriched, and so can never be screened.
     *
     * enrichPendingGlobally selects only
     *   icpMatchScore >= COALESCE(minConfidence, ENRICH_MIN_CONFIDENCE_DEFAULT)
     *   OR icpMatchScore = 0
     * so a row scored between 1 and the gate satisfies neither branch. It is
     * never enriched, so enrichmentStatus stays 'pending', so the pass below
     * (which reads only 'complete') never sees it, so sequenceStatus stays
     * 'pending' — forever, with no record anywhere of why.
     *
     * Measured on prod 2026-08-16: 44 of CommunityForce's 258 queued
     * prospects, and EVERY enrichment-pending row across all three active
     * campaigns sat in this band while not one eligible row did. Enrichment
     * had already taken everything it was allowed to touch; what remained was
     * not a backlog, it was sediment.
     *
     * Same rule this file applies everywhere else: a row that cannot proceed
     * must leave the set rather than linger in it. `skipped` is the existing
     * vocabulary for that and it surfaces in Rejections with a reason, which
     * is the point — the previous state was indistinguishable from "we have
     * not got to it yet".
     *
     * Since 2026-08-24 rejecting DOES free queue headroom: phase 7 counts
     * only non-'skipped' rows against `targetProspectCount`, so rows this
     * pass rejects stop occupying the queue and discovery resumes.
     *
     * The predicate is deliberately the exact inverse of the selector's and
     * shares its constant. Written out in full rather than assembled from
     * variables, because an UPDATE whose WHERE cannot be read at the statement
     * is one edit away from losing its workspace scope unnoticed. */
    const gate = campaign.minConfidence ?? ENRICH_MIN_CONFIDENCE_DEFAULT;
    const [gateReject] = await db.execute(sql`
      UPDATE \`prospect_queue\`
      SET \`sequenceStatus\` = 'skipped',
          \`rejectedAt\` = NOW(),
          \`rejectionKind\` = 'screen',
          \`rejectionReason\` = CONCAT('Auto-screened: ICP match ', \`icpMatchScore\`,
            '/100 is below this campaign''s enrichment gate of ', ${gate},
            ' — never eligible for enrichment, so never screenable')
      WHERE \`campaignId\` = ${campId}
        AND \`workspaceId\` = ${wsId}
        AND \`sequenceStatus\` IN ('pending', 'sourcing')
        AND \`enrichmentStatus\` IN ('pending', 'enriching')
        AND \`icpMatchScore\` > 0
        AND \`icpMatchScore\` < ${gate}`);
    const gateRejected = affectedRowsOf(gateReject);
    if (gateRejected > 0) {
      result.rejected += gateRejected;
      await emitLog(wsId, campId, "screen", "info",
        `${gateRejected} prospect${gateRejected === 1 ? "" : "s"} rejected — ICP match below the enrichment gate of ${gate}, so they could never be enriched or screened.`);
    }

    /**
     * THE NO-EMAIL DOOR — ADMIT + GIVE-UP (owner rule 2026-09-16, migration
     * 0180). Email-less candidates stage as 'sourcing', outside the queue,
     * while the enrich phase hunts an address. Promotion happens HERE, in one
     * place, off the row's own email column — so the enrich agent, the
     * QuickEnrich sweep and the backlog sweeper only ever have to land the
     * address, and no writer can forget to admit. The inverse arm rejects the
     * rows enrichment finished without an address (complete or failed): they
     * surface in Rejections with the reason, and — since phase 7 counts only
     * non-'skipped' rows — stop occupying queue headroom.
     */
    const [admit] = await db.execute(sql`
      UPDATE \`prospect_queue\`
      SET \`sequenceStatus\` = 'pending'
      WHERE \`campaignId\` = ${campId}
        AND \`workspaceId\` = ${wsId}
        AND \`sequenceStatus\` = 'sourcing'
        AND \`email\` IS NOT NULL AND \`email\` <> ''`);
    const admitted = affectedRowsOf(admit);
    if (admitted > 0) {
      await emitLog(wsId, campId, "screen", "info",
        `${admitted} prospect${admitted === 1 ? "" : "s"} admitted to the queue — an email address was found.`);
    }
    // A failed row under the retry scheme (A27) is given up after its last
    // try; one that failed before the scheme (no enrichRetryAt) is never
    // retried, so it is given up now, as it always was.
    const [giveUp] = await db.execute(sql`
      UPDATE \`prospect_queue\`
      SET \`sequenceStatus\` = 'skipped',
          \`rejectedAt\` = NOW(),
          \`rejectionKind\` = 'no_email',
          \`rejectionReason\` = 'No verifiable email address found — enrichment exhausted every source'
      WHERE \`campaignId\` = ${campId}
        AND \`workspaceId\` = ${wsId}
        AND \`sequenceStatus\` = 'sourcing'
        AND (\`email\` IS NULL OR \`email\` = '')
        AND \`enrichmentStatus\` IN ('complete', 'failed')
        AND (\`enrichmentStatus\` = 'complete' OR \`enrichAttempts\` >= ${ENRICH_MAX_ATTEMPTS} OR \`enrichRetryAt\` IS NULL)`);
    const gaveUp = affectedRowsOf(giveUp);
    if (gaveUp > 0) {
      result.rejected += gaveUp;
      await emitLog(wsId, campId, "screen", "info",
        `${gaveUp} candidate${gaveUp === 1 ? "" : "s"} rejected — no verifiable email address could be found, so they never entered the queue.`);
    }

    // A failed enrichment's last try used: rejected with its reason (A27).
    const exhausted = await rejectExhaustedEnrichment(db, wsId, campId);
    if (exhausted > 0) {
      result.rejected += exhausted;
      await emitLog(wsId, campId, "screen", "info",
        `${exhausted} prospect${exhausted === 1 ? "" : "s"} rejected — enrichment failed ${ENRICH_MAX_ATTEMPTS} times; the reason is on the Rejections tab.`);
    }

    // A batch per tick, oldest first (audit 2026-10-20, A34): every enriched
    // row was read whole on every 3-minute tick and updated one at a time.
    // The rest are screened on the next ticks; none is passed over.
    const enriched = await db
      .select()
      .from(prospectQueue)
      .where(
        and(
          eq(prospectQueue.campaignId, campId),
          eq(prospectQueue.workspaceId, wsId),
          eq(prospectQueue.enrichmentStatus, "complete"),
          eq(prospectQueue.sequenceStatus, "pending"),
        ),
      )
      .orderBy(prospectQueue.id)
      .limit(SCREEN_BATCH);
    const mode = campaign.autonomyMode;
    const threshold = approveLineFor(campaign);
    // Counted, not notified per prospect: a full-autonomy tick can approve a
    // hundred people, and a hundred rows in the Inbox is how a channel gets
    // muted permanently. One digest per campaign per tick, below.
    let autoApprovedThisTick = 0;
    // Research phase 4: a never-target word in the title, company name or
    // industry rejects the prospect in every autonomy mode, before the score
    // is looked at, with the word named on the Rejections tab. Covers people
    // who entered without discovery (pushed, imported, routed).
    const screenNeverTarget = await campaignNeverTarget(campaign);
    let neverTargeted = 0;
    // Research phase 5: Downstream's seller fit flags an organization in
    // financial distress as "do not contact now". Only a link whose seller
    // layer is this company's stores that flag, so only then is it looked up.
    const sellerLinked = await hasSellerDownstreamLink(wsId);
    /**
     * Once per company in the batch, and the score verdicts written in groups
     * after the loop (audit A34): the pass looked Downstream up and wrote one
     * UPDATE per prospect. Each group's UPDATE is scoped to the workspace and
     * to rows still pending, so a person's decision made meanwhile stands.
     */
    const dsMemo = new Map<string, ReturnType<typeof downstreamAccountFor>>();
    const downstreamFor = (p: Prospect) => {
      const key = `${String(p.companyDomain ?? "").toLowerCase()}|${String(p.companyName ?? "").toLowerCase()}`;
      let hit = dsMemo.get(key);
      if (!hit) { hit = downstreamAccountFor(wsId, { companyDomain: p.companyDomain, companyName: p.companyName }); dsMemo.set(key, hit); }
      return hit;
    };
    const approveIds: number[] = [];
    const rejectIds = new Map<string, number[]>();
    const rejectFor = (id: number, reason: string) => {
      const ids = rejectIds.get(reason);
      if (ids) ids.push(id); else rejectIds.set(reason, [id]);
    };
    for (const p of enriched) {
      if (sellerLinked) {
        const ds = await downstreamFor(p);
        if (ds?.fit?.flags?.includes("financial-distress")) {
          await db
            .update(prospectQueue)
            .set({ sequenceStatus: "skipped", rejectedAt: new Date(), rejectionKind: "distress", rejectionReason: "Downstream: the organization is in financial distress — do not contact now" })
            .where(and(eq(prospectQueue.id, p.id), eq(prospectQueue.workspaceId, wsId)));
          result.rejected++;
          continue;
        }
      }
      const offTarget = neverTargetHit(screenNeverTarget, { title: p.title, company: p.companyName, industry: p.industry });
      if (offTarget) {
        await db
          .update(prospectQueue)
          .set({ sequenceStatus: "skipped", rejectedAt: new Date(), rejectionKind: "never_target", rejectionReason: neverTargetReason(offTarget) })
          .where(and(eq(prospectQueue.id, p.id), eq(prospectQueue.workspaceId, wsId)));
        result.rejected++;
        neverTargeted++;
        continue;
      }
      const score = p.icpMatchScore ?? 0;
      if (threshold !== null) {
        // Fully autonomous with a threshold — it IS the approve/reject line,
        // and the Settings copy says so: at or above approves, below rejects.
        if (score >= threshold) approveIds.push(p.id);
        else rejectFor(p.id, `Auto-screened: ICP match ${score}/100 below approve threshold ${threshold}`);
      } else if (mode === "batch_approval" || mode === "full") {
        // Full Auto with no threshold approves nothing on its own (A16): it
        // screens like batch approval and leaves the rest for a person.
        // Engine screens out obvious junk; humans approve the rest in batches.
        if (score < AUTO_REJECT_FLOOR) rejectFor(p.id, `Auto-screened: ICP match ${score}/100 below floor ${AUTO_REJECT_FLOOR}`);
        // else: leave 'pending' for human batch approval
      } else {
        // "review_release" was described everywhere as "holds every email
        // for individual release" — and had no branch: it fell through here
        // doing nothing, so it behaved like batch_approval minus the junk
        // floor (audit 2026-09-02). It is no longer offered anywhere in the
        // UI; rows that still carry the value get batch_approval's screening
        // explicitly rather than a silent no-op.
        if (score < AUTO_REJECT_FLOOR) rejectFor(p.id, `Auto-screened: ICP match ${score}/100 below floor ${AUTO_REJECT_FLOOR}`);
      }
    }
    const affected = affectedRowsOf;
    if (approveIds.length > 0) {
      const [res] = await db
        .update(prospectQueue)
        .set({ sequenceStatus: "approved", approvedAt: new Date() })
        .where(and(inArray(prospectQueue.id, approveIds), eq(prospectQueue.workspaceId, wsId), eq(prospectQueue.sequenceStatus, "pending")));
      const n = affected(res);
      result.approved += n;
      autoApprovedThisTick += n;
    }
    for (const [reason, ids] of Array.from(rejectIds.entries())) {
      const [res] = await db
        .update(prospectQueue)
        .set({ sequenceStatus: "skipped", rejectedAt: new Date(), rejectionKind: "screen", rejectionReason: reason })
        .where(and(inArray(prospectQueue.id, ids), eq(prospectQueue.workspaceId, wsId), eq(prospectQueue.sequenceStatus, "pending")));
      result.rejected += affected(res);
    }
    if (enriched.length > 0) {
      await emitLog(wsId, campId, "screen", "info",
        `Screened ${enriched.length} (mode=${mode}, threshold=${threshold ?? "off"})` +
          (neverTargeted ? `; ${neverTargeted} rejected for a never-target word` : ""));
    }
    // "Prospect auto-approved" on ARE Settings named an event this engine had
    // never once emitted (2026-09-20). Only full autonomy reaches here, which
    // is the case worth reporting: nobody looked at these people before they
    // entered a sequence. The switch defaults to OFF, so this is opt-in noise.
    if (autoApprovedThisTick > 0) {
      await areNotify({
        workspaceId: wsId,
        eventType: "auto_approved",
        title: "ARE: prospects auto-approved",
        body: `${autoApprovedThisTick} prospect(s) scored at or above the ICP threshold of ${threshold} and were approved without review on campaign "${campaign.name}".`,
        relatedId: campId,
        relatedType: "are_campaign",
      });
    }
    // Approved prospects' companies belong on the Companies page (owner ask
    // 2026-09-15). Unconditional, bounded catch-up: covers engine approvals
    // this tick AND any human approval whose fire-and-forget hook a deploy
    // cut short. Normally returns 0 rows (the predicate stamps every
    // attempted person, so nothing is re-read).
    const promo = await promoteApprovedProspects(wsId, { campaignId: campId, limit: 200 });
    if (promo.createdAccounts + promo.linkedExisting + promo.needsReview > 0) {
      await emitLog(wsId, campId, "screen", "info",
        `Companies for approved prospects: ${promo.createdAccounts} created, ${promo.linkedExisting} linked to existing, ${promo.needsReview} held for review`);
    }
  } catch (e) {
    console.error(`[AreEngine] campaign ${campId} screen phase failed:`, e);
    await emitLog(wsId, campId, "screen", "error", String((e as Error)?.message ?? e));
  }

  /* ── Phase 2: SEQUENCE generation for approved prospects ───────────── */
  step("sequence");
  try {
    /* 2a. Heal the lie that wedges this phase (found live 2026-08-20, ARE
     * audit): an approved row with enrichmentStatus 'complete' but NO
     * prospect_intelligence row. runSequenceAgent refuses it ("no enrichment
     * data" — correctly: there is nowhere to store a sequence and nothing to
     * personalise from), but the page below kept re-selecting it: it stays
     * approved with a NULL sequence, so it matches every tick, and with a
     * page of SEQUENCE_PER_CAMPAIGN_TICK the same few rows occupied every
     * slot forever — campaigns 19 and 20 retried the same 1+3 prospects each
     * tick while 8 more approved prospects behind them never got a turn.
     * The 320072b starvation shape, in phase 2.
     *
     * 'complete' with no dossier is a lie whichever way it arose, and the
     * honest state is un-enriched: flip it back to 'pending' so the global
     * enrichment pass writes the dossier and re-marks it complete. The
     * selector admits approved rows REGARDLESS of score for exactly this
     * hand-off — the four live wedgers were owner-approved at score 33
     * against gates of 35, so "approved rows always clear the gate" is an
     * assumption a human can falsify with one click. Generation then
     * proceeds on a later tick. Self-healing, no papering over — the
     * refusal in runSequenceAgent stays exactly as is.
     */
    const [reQueue] = await db.execute(sql`
      UPDATE \`prospect_queue\` pq
      LEFT JOIN \`prospect_intelligence\` pi ON pi.\`prospectQueueId\` = pq.\`id\`
      SET pq.\`enrichmentStatus\` = 'pending'
      WHERE pq.\`campaignId\` = ${campId}
        AND pq.\`workspaceId\` = ${wsId}
        AND pq.\`sequenceStatus\` = 'approved'
        AND pq.\`enrichmentStatus\` = 'complete'
        AND pi.\`id\` IS NULL`);
    const reQueued = affectedRowsOf(reQueue);
    if (reQueued > 0) {
      await emitLog(wsId, campId, "sequence", "warn",
        `${reQueued} approved prospect${reQueued === 1 ? "" : "s"} said enrichment was complete but had no stored intelligence — re-queued for enrichment so sequence generation can proceed`);
    }

    // The page holds only rows generation can actually act on: INNER join —
    // a dossier must exist (2a re-queues the ones that lack it). Ordered, so
    // the page is deterministic rather than whatever MySQL felt like.
    const now2 = new Date();
    const needSequence = await db
      .select({ id: prospectQueue.id, attempts: prospectQueue.sequenceAttempts })
      .from(prospectQueue)
      .innerJoin(
        prospectIntelligence,
        eq(prospectIntelligence.prospectQueueId, prospectQueue.id),
      )
      .where(
        and(
          eq(prospectQueue.campaignId, campId),
          eq(prospectQueue.workspaceId, wsId),
          eq(prospectQueue.sequenceStatus, "approved"),
          sql`${prospectIntelligence.generatedSequence} IS NULL`,
          // A row whose generation keeps failing waits its turn (A28): it was
          // re-selected first on every tick and starved the rows behind it.
          or(isNull(prospectQueue.sequenceRetryAt), lte(prospectQueue.sequenceRetryAt, now2)),
        ),
      )
      .orderBy(prospectQueue.id)
      .limit(SEQUENCE_PER_CAMPAIGN_TICK);
    if (needSequence.length > 0) {
      /**
       * The campaign's skeleton ONCE, before the prospects (A28). The three
       * runs below go in parallel, and each found no cached template on a
       * campaign's first tick, so each paid for its own and the last write won.
       * A fixed-copy campaign has no skeleton; a failure here is the
       * campaign's, not the prospects', so nobody's attempts are counted.
       */
      let skeletonReady = true;
      if ((campaign as { copyMode?: string }).copyMode !== "fixed") {
        try {
          const skeleton = await generateCampaignTemplate(campaign, false);
          if (skeleton.steps.length === 0) {
            skeletonReady = false;
            await emitLog(wsId, campId, "sequence", "error",
              "Campaign template came back with no steps, so no sequences were generated this tick — check the campaign's sequence prompt and the AI provider");
          }
        } catch (e) {
          skeletonReady = false;
          await emitLog(wsId, campId, "sequence", "error",
            `Campaign template could not be written, so no sequences were generated this tick: ${String((e as Error)?.message ?? e).slice(0, 300)}`);
        }
      }
      if (skeletonReady) {
        const settled = await Promise.allSettled(
          needSequence.map((p) => runSequenceAgent(p.id, wsId, campId)),
        );
        let ok = 0;
        for (let i = 0; i < needSequence.length; i++) {
          const p = needSequence[i];
          if (settled[i].status === "fulfilled") {
            ok++;
            if (Number(p.attempts ?? 0) > 0) {
              await db.update(prospectQueue).set({ sequenceAttempts: 0, sequenceRetryAt: null })
                .where(and(eq(prospectQueue.id, p.id), eq(prospectQueue.workspaceId, wsId)));
            }
          } else {
            await db.update(prospectQueue)
              .set({ sequenceAttempts: sql`${prospectQueue.sequenceAttempts} + 1`, sequenceRetryAt: retryAt(Number(p.attempts ?? 0) + 1) })
              .where(and(eq(prospectQueue.id, p.id), eq(prospectQueue.workspaceId, wsId)));
          }
        }
        result.sequencesGenerated += ok;
        await emitLog(wsId, campId, "sequence", "info",
          `Generated ${ok}/${needSequence.length} sequences` +
          (ok < needSequence.length ? ` — the ${needSequence.length - ok} that failed wait before they are tried again` : ""));
      }
    }
  } catch (e) {
    console.error(`[AreEngine] campaign ${campId} sequence phase failed:`, e);
    await emitLog(wsId, campId, "sequence", "error", String((e as Error)?.message ?? e));
  }

  /* ── Phase 3: ENROLL — generatedSequence → are_execution_queue rows ── */
  step("enroll");
  await enrollApprovedForCampaign(campaign, result);

  /* ── Phase 4: DISPATCH due email steps ─────────────────────────────── */
  step("dispatch");
  // result.sent counts the whole tick, every campaign; this campaign's line
  // reports its own (A68).
  const sentBeforeThisCampaign = result.sent;
  try {
    // The one reading of the switches (A71), shared with the template writer:
    // email unless switched off, LinkedIn only when ticked.
    const channels = {
      email: campaignChannelOn(campaign.channelsEnabled, "email"),
      linkedin: campaignChannelOn(campaign.channelsEnabled, "linkedin"),
    };
    const emailEnabled = channels.email;

    // Respect dailySendCap — count sends already made today for this campaign.
    //
    // "Today" is the UTC day, computed here rather than in SQL. This used to be
    // `DATE(executedAt) = CURDATE()`, which resolves in the DATABASE SERVER's
    // timezone — a setting nothing in this app pins (`drizzle(DATABASE_URL)`
    // passes no timezone). Every other send budget in the codebase uses
    // `todayUtc()`, so on a non-UTC database the campaign cap and the
    // per-account limits would roll over at different hours and disagree about
    // which sends counted. Whether that bites depends on a server setting no
    // one here controls, which is not a property a spend limit should have.
    //
    // A range comparison is also sargable: `DATE(col) = …` wraps the column in
    // a function and cannot use an index, so the old form scanned every row for
    // the campaign on every tick.
    // …and since 2026-10-26 the day is the WORKSPACE's (audit A31): the cap
    // rolled over at UTC midnight while the send window ran in the workspace
    // zone, so for an Eastern workspace the "day" restarted mid-evening.
    const startOfDay = startOfLocalDay(await getWorkspaceTimezone(wsId));
    const [sentToday] = await db
      .select({ n: sql<number>`count(*)` })
      .from(areExecutionQueue)
      .where(
        and(
          eq(areExecutionQueue.campaignId, campId),
          eq(areExecutionQueue.status, "sent"),
          gte(areExecutionQueue.executedAt, startOfDay),
        ),
      );
    const campaignLeft = Math.max(0, campaign.dailySendCap - Number(sentToday?.n ?? 0));
    // ARE Settings' Daily Send Cap is the engine's own, across every campaign
    // (audit 2026-10-20, A19): it capped reps' manual and Sequence mail and
    // never the engine it is labelled for. Read per campaign, so each one sees
    // what the campaigns before it sent this tick.
    const workspaceLeft = await areWorkspaceSendsLeft(db, wsId, startOfDay);
    const remaining = Math.min(campaignLeft, workspaceLeft.left);

    /**
     * The OTHER capacity ceiling: the mailboxes themselves. Set once the sender
     * pool reports every one of them spent for the day or the hour, because
     * every remaining email step this tick would get the identical answer.
     * Declared out here so the dispatch log below can say why a tick that had
     * `remaining` to spend sent nothing.
     */
    let poolHeld: string | null = null;

    if (remaining > 0) {
      // Self-heal: a step that failed ONLY because the prospect had no email
      // yet becomes schedulable again once enrichment resolves an address —
      // otherwise the whole sequence sits dormant until its next step's day
      // arrives, even though the prospect is now reachable.
      try {
        const healGapDays = effectiveStepGapDays((campaign as { stepGapDays?: number | null }).stepGapDays);
        const healable = await db
          .select({ id: areExecutionQueue.id, prospectQueueId: areExecutionQueue.prospectQueueId })
          .from(areExecutionQueue)
          .innerJoin(prospectQueue, eq(areExecutionQueue.prospectQueueId, prospectQueue.id))
          .where(
            and(
              eq(areExecutionQueue.campaignId, campId),
              eq(areExecutionQueue.workspaceId, wsId),
              eq(areExecutionQueue.status, "failed"),
              // Two retryable failure classes: (a) the prospect had no email
              // at send time but enrichment has since resolved one, and
              // (b) the pool send itself failed (SMTP/TLS/infra) — a fact
              // about the moment or a since-fixed account config, not about
              // the prospect. Retries are harmless: only SENT steps count
              // against the daily cap, and a still-broken account simply
              // re-fails the same bounded batch next tick.
              or(
                eq(areExecutionQueue.failureReason, HEALABLE_NO_EMAIL),
                like(areExecutionQueue.failureReason, `${HEALABLE_POOL_PREFIX}%`),
              ),
              isNotNull(prospectQueue.email),
              /**
               * "enrolled" — the normal case — OR "completed" with ZERO sent
               * steps. The second arm is the lockout repair: sequences whose
               * every step died unreachably were marked completed (see
               * sequenceCompletionVerdict for the 2026-08-08 incident), which
               * put them beyond this heal exactly when enrichment found their
               * emails. Zero-sent is the guard that matters: a sequence that
               * ever SENT anything genuinely ran and stays finished — this
               * arm can only revive sequences that never started.
               */
              or(
                eq(prospectQueue.sequenceStatus, "enrolled"),
                and(
                  eq(prospectQueue.sequenceStatus, "completed"),
                  sql`NOT EXISTS (SELECT 1 FROM \`are_execution_queue\` AS sent_probe WHERE sent_probe.\`prospectQueueId\` = ${prospectQueue.id} AND sent_probe.\`status\` = 'sent')`,
                ),
              ),
            ),
          );
        if (healable.length > 0) {
          // One copy per step, spaced a campaign gap apart (applyHealRevival).
          const healed = await applyHealRevival(db, wsId, campId, healGapDays, healable);
          // Revive the completed prospects the steps belong to, or the
          // completion sweep (which only scans "enrolled") never re-evaluates
          // them and the re-scheduled steps dispatch under a lying status.
          const revivedIds = healed.revivedProspectIds;
          if (revivedIds.length > 0) {
            const revived = await db
              .update(prospectQueue)
              .set({ sequenceStatus: "enrolled" })
              .where(and(
                inArray(prospectQueue.id, revivedIds),
                eq(prospectQueue.sequenceStatus, "completed"),
              ));
            void revived;
          }
          await emitLog(wsId, campId, "dispatch", "info",
            `Re-scheduled ${healed.revived} failed step(s) (email resolved or send infra recovered), one per step, ${healGapDays} day(s) apart` +
            (healed.superseded ? `; ${healed.superseded} duplicate or already-handled cop${healed.superseded === 1 ? "y" : "ies"} superseded` : "") +
            (healed.pushed ? `; ${healed.pushed} later step(s) moved back to keep the gap` : ""));
        }

        /**
         * The same heal for LinkedIn steps (2026-08-15). A step that failed
         * only because the prospect had no LinkedIn URL becomes schedulable
         * once enrichment finds one — and enrichment adds them continuously,
         * so without this the step dies permanently on a fact that stopped
         * being true.
         *
         * Separate from the email heal above because its predicate is
         * different: that one requires an email address, this one a LinkedIn
         * profile. One query with both would revive each on the other's
         * evidence.
         */
        const linkedinHealable = await db
          .select({ id: areExecutionQueue.id, prospectQueueId: areExecutionQueue.prospectQueueId })
          .from(areExecutionQueue)
          .innerJoin(prospectQueue, eq(areExecutionQueue.prospectQueueId, prospectQueue.id))
          .where(and(
            eq(areExecutionQueue.campaignId, campId),
            eq(areExecutionQueue.workspaceId, wsId),
            eq(areExecutionQueue.status, "failed"),
            eq(areExecutionQueue.channel, "linkedin"),
            eq(areExecutionQueue.failureReason, HEALABLE_NO_LINKEDIN),
            isNotNull(prospectQueue.linkedinUrl),
          ));
        if (linkedinHealable.length > 0) {
          // Same rule as the email heal: one copy per step, spaced.
          const healedLi = await applyHealRevival(db, wsId, campId, healGapDays, linkedinHealable);
          await emitLog(wsId, campId, "dispatch", "info",
            `Re-scheduled ${healedLi.revived} LinkedIn step(s) (profile URL resolved), one per step, ${healGapDays} day(s) apart` +
            (healedLi.superseded ? `; ${healedLi.superseded} duplicate or already-handled cop${healedLi.superseded === 1 ? "y" : "ies"} superseded` : ""));
        }
      } catch (e) {
        console.error(`[AreEngine] campaign ${campId} step heal failed:`, e);
      }

      // The workspace send window (owner ask 2026-09-25, see @shared/sendWindow): outside it nothing is dispatched.
      // Due rows stay `scheduled` and go at the first tick inside it.
      //
      // Read fresh and failing closed (audit A29): the pause through the window's
      // one-minute cache, which a read error turned into "not paused", let a
      // tick start sending for up to a minute after the pause was saved
      // elsewhere. The same reader the loop asks between sends.
      const stopBefore = await dispatchStopReason(db, wsId, campId);
      const windowOpen = !stopBefore;
      /**
       * Email and the other channels read SEPARATE pages (audit A5). One page,
       * limited to the email budget and ordered by due time, let LinkedIn steps
       * waiting on a connection or a limit sit at its head every tick; once
       * there were as many of them as the budget, no email was selected again.
       */
      /**
       * A due email step whose person's address is not marked valid (owner
       * decision 2026-12-24) is not read: it stays scheduled, at its place in
       * line, until the address is confirmed or a manager lets it through.
       * Enrolment holds such people already; this is for the ones enrolled
       * before that rule, and for an address that went bad since. Only
       * `enrolled` people: the loop below still has to settle the steps of
       * someone paused, skipped or without an address.
       */
      const addressOnHold = () => db.select({ one: sql`1` }).from(prospectQueue).where(and(
        eq(prospectQueue.id, areExecutionQueue.prospectQueueId),
        eq(prospectQueue.workspaceId, areExecutionQueue.workspaceId),
        eq(prospectQueue.sequenceStatus, "enrolled"),
        addressHeld(db),
      ));
      const duePage = (email: boolean, limit: number) => db
        .select()
        .from(areExecutionQueue)
        .where(and(
          eq(areExecutionQueue.campaignId, campId),
          eq(areExecutionQueue.workspaceId, wsId),
          eq(areExecutionQueue.status, "scheduled"),
          lte(areExecutionQueue.scheduledAt, new Date()),
          // A step put back for lack of capacity waits its turn (F13) instead
          // of heading the page again on the next tick.
          or(isNull(areExecutionQueue.nextAttemptAt), lte(areExecutionQueue.nextAttemptAt, new Date())),
          email ? eq(areExecutionQueue.channel, "email") : ne(areExecutionQueue.channel, "email"),
          email && emailEnabled ? notExists(addressOnHold()) : undefined,
        ))
        .orderBy(areExecutionQueue.scheduledAt)
        .limit(limit);
      if (windowOpen && emailEnabled) {
        const [waiting] = await db.select({ n: sql<number>`count(*)` }).from(areExecutionQueue).where(and(
          eq(areExecutionQueue.campaignId, campId),
          eq(areExecutionQueue.workspaceId, wsId),
          eq(areExecutionQueue.status, "scheduled"),
          eq(areExecutionQueue.channel, "email"),
          lte(areExecutionQueue.scheduledAt, new Date()),
          exists(addressOnHold()),
        ));
        const n = Number(waiting?.n ?? 0);
        if (n > 0) {
          await emitLog(wsId, campId, "dispatch", "warn",
            `${n} due email step${n === 1 ? " waits" : "s wait"}: the prospect's address is not marked valid. Review ${n === 1 ? "it" : "them"} under "Address on hold" on the Prospects tab.`);
        }
      }
      const due = !windowOpen ? [] : [
        ...(await duePage(true, remaining)),
        ...(await duePage(false, Math.min(remaining, OTHER_CHANNEL_PER_TICK))),
      ].sort((a, b) => new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime());

      // Resolved lazily on the first email step, then reused for the batch.
      let bookingUrl: string | undefined;
      // The workspace's email tracking preference (Settings → Email delivery).
      // The dispatcher hardcoded its own values and never read this, so
      // unchecking "open tracking" did not stop the engine that sends most of
      // the mail (audit 2026-09-02). Resolved once per campaign run.
      let openTrackingPref: boolean | undefined;
      // The workspace's sequence opt-out footer (Settings → Email delivery),
      // resolved by the same lazy read below. Cold campaign mail shipped with
      // no unsubscribe path at all until the 2026-09-20 audit; the RFC 8058
      // headers now go on every send, the visible footer when enabled.
      let optOutMessage: string | null | undefined;
      /**
       * Set once a LinkedIn step is refused for a reason every other LinkedIn
       * step this tick would share — throttled by the activity gate, or no
       * account connected. Re-asking once per queued step would spend three
       * queries each to be told the same thing.
       */
      let linkedinHeld: string | null = null;
      /** Sends left today on this campaign, across channels: every send counts. */
      let budget = remaining;
      /** Prospects that have had a step this tick (A2). */
      const stepsThisTick = new Set<number>();
      const gapMs = effectiveStepGapDays((campaign as { stepGapDays?: number | null }).stepGapDays) * 86_400_000;

      /**
       * Copy held for a research avoid rule is never sent (audit A13/A40).
       * Enrolment already waits while a prospect's copy is held; this catches a
       * hold that arrived AFTER enrolment, when the steps were already on the
       * calendar. The step stays scheduled, an hour on, so it does not head the
       * page while it waits for someone to release or regenerate it.
       */
      const heldCopy = new Set<number>();
      const dueProspectIds = Array.from(new Set(due.map((s) => s.prospectQueueId)));
      if (dueProspectIds.length > 0) {
        const held = await db
          .select({ id: prospectIntelligence.prospectQueueId })
          .from(prospectIntelligence)
          .where(and(
            eq(prospectIntelligence.workspaceId, wsId),
            inArray(prospectIntelligence.prospectQueueId, dueProspectIds),
            isNotNull(prospectIntelligence.copyHoldReason),
          ));
        for (const r of held) heldCopy.add(r.id);
      }
      let copyHeldSteps = 0;

      /**
       * A tick that is already sending stops when someone pauses (audit A29).
       * The switches were read once, before the loop, and a long tick kept
       * sending after the campaign or the workspace was paused. After every
       * DISPATCH_RECHECK_EVERY sends they are read again, fresh, and any doubt
       * — a failed read included — stops the loop. What is left stays scheduled.
       */
      let sendsSinceCheck = 0;
      let stoppedMidTick: string | null = null;

      for (const step of due) {
        if (budget <= 0) break;
        if (sendsSinceCheck >= DISPATCH_RECHECK_EVERY) {
          stoppedMidTick = await dispatchStopReason(db, wsId, campId);
          if (stoppedMidTick) break;
          sendsSinceCheck = 0;
        }
        if (heldCopy.has(step.prospectQueueId)) {
          await db.update(areExecutionQueue).set({ scheduledAt: new Date(Date.now() + COPY_HELD_MS) })
            .where(and(eq(areExecutionQueue.id, step.id), eq(areExecutionQueue.status, "scheduled")));
          copyHeldSteps++;
          continue;
        }
        /**
         * ONE STEP PER PROSPECT PER TICK (audit A2). A second step due for
         * someone who already had one this tick moves a campaign gap later,
         * rather than going out minutes after the first.
         */
        if (stepsThisTick.has(step.prospectQueueId)) {
          await db.update(areExecutionQueue).set({ scheduledAt: new Date(Date.now() + gapMs) })
            .where(and(eq(areExecutionQueue.id, step.id), eq(areExecutionQueue.status, "scheduled")));
          continue;
        }
        /**
         * LINKEDIN (wired 2026-08-15). Previously every non-email step was
         * skipped with "not wired" — on campaign 13 that was 57 of 126 steps,
         * so a multi-channel cadence silently ran as email-only.
         *
         * Safe to wire now ONLY because the activity gate exists (migration
         * 0167): adding a second automated source of LinkedIn activity to an
         * account that already runs Social Autopilot, with no shared budget
         * between them, is how accounts get restricted.
         */
        if (step.channel === "linkedin") {
          if (!channels.linkedin) {
            await db
              .update(areExecutionQueue)
              .set({
                status: "skipped",
                failureReason: "LinkedIn channel disabled on campaign",
                executedAt: new Date(),
              })
              .where(eq(areExecutionQueue.id, step.id));
            continue;
          }
          if (linkedinHeld) {
            // Held for the reason the step before it was: step aside, so it
            // does not head the page again next tick (A5).
            await db.update(areExecutionQueue).set({ scheduledAt: new Date(Date.now() + LINKEDIN_HELD_MS) })
              .where(and(eq(areExecutionQueue.id, step.id), eq(areExecutionQueue.status, "scheduled")));
            continue;
          }

          const [lp] = await db
            .select()
            .from(prospectQueue)
            .where(eq(prospectQueue.id, step.prospectQueueId))
            .limit(1);
          if (!lp) {
            await db
              .update(areExecutionQueue)
              .set({ status: "failed", failureReason: "Prospect not found", executedAt: new Date() })
              .where(eq(areExecutionQueue.id, step.id));
            continue;
          }
          if (lp.sequenceStatus === "paused" || lp.sequenceStatus === "replied") {
            // HELD, not skipped (A3): resuming — or an auto-reply turning out
            // to be one — brings it back.
            await db.update(areExecutionQueue)
              .set({ status: "paused", failureReason: lp.sequenceStatus === "paused" ? HELD_PAUSED : HELD_REPLIED })
              .where(and(eq(areExecutionQueue.id, step.id), eq(areExecutionQueue.status, "scheduled")));
            continue;
          }
          if (lp.sequenceStatus !== "enrolled") {
            await db
              .update(areExecutionQueue)
              .set({
                status: "skipped",
                failureReason: `Prospect no longer enrolled (status: ${lp.sequenceStatus})`,
                executedAt: new Date(),
              })
              .where(eq(areExecutionQueue.id, step.id));
            continue;
          }
          // The ONE suppression check, LinkedIn channel (A8): LinkedIn steps
          // checked no list at all. A bounce alone does not stop this channel.
          const liSuppression = await findSuppression(wsId, { email: lp.email, linkedinUrl: lp.linkedinUrl, companyDomain: lp.companyDomain, personId: lp.personProspectId ?? null }, "linkedin", { archived: true });
          if (liSuppression) {
            await db.update(areExecutionQueue)
              .set({ status: "skipped", failureReason: stoppedStepReason(liSuppression), executedAt: new Date() })
              .where(eq(areExecutionQueue.id, step.id));
            continue;
          }

          const lmc = (step.messageContent ?? {}) as { body?: string };
          // A LinkedIn message has no mailbox behind it, so the sender tokens
          // applyMerge now defers are filled here from the campaign owner's
          // name (the LinkedIn seat is theirs), then scrubbed — nothing in
          // braces may reach a stranger's inbox on either channel.
          const [linkedinOwner] = campaign.ownerUserId
            ? await db.select({ name: users.name }).from(users).where(eq(users.id, campaign.ownerUserId)).limit(1)
            : [];
          if (bookingUrl === undefined) bookingUrl = await resolveBookingUrl(wsId, campaign.ownerUserId);
          const linkedinBody = scrubForSend(
            // With the owner's booking link, as the email step has: without
            // it a "book a time here" sentence was cut from every LinkedIn message.
            resolveSenderTokens(applyMerge(lmc.body ?? "", await withCurrentName(db, wsId, lp), bookingUrl), { fromName: linkedinOwner?.name ?? null }),
            "areEngine.linkedin",
          );
          // CLAIMED before the call (A30): two overlapping ticks both read this
          // row as scheduled; whoever moves it sends it.
          if (!(await claimStepForDispatch(db, step.id))) continue;
          stepsThisTick.add(step.prospectQueueId);
          const outcome = await dispatchLinkedInStep({
            workspaceId: wsId,
            campaignId: campId,
            campaignOwnerUserId: campaign.ownerUserId ?? null,
            prospect: lp,
            body: linkedinBody,
            stepIndex: step.stepIndex ?? 0,
          });

          if (outcome.kind === "deferred") {
            // Back to SCHEDULED — a wait, not a failure — and moved forward, so
            // a step waiting on a connection or a limit stops heading the page
            // (A5). Nothing was sent, so the prospect may have another step.
            await db.update(areExecutionQueue)
              .set({ status: "scheduled", failureReason: null, executedAt: null, scheduledAt: new Date(Date.now() + (outcome.stopChannel ? LINKEDIN_HELD_MS : LINKEDIN_WAIT_MS)) })
              .where(and(eq(areExecutionQueue.id, step.id), eq(areExecutionQueue.status, "failed")));
            stepsThisTick.delete(step.prospectQueueId);
            if (outcome.stopChannel) {
              linkedinHeld = outcome.reason;
              await emitLog(wsId, campId, "dispatch", "info", `LinkedIn steps held: ${outcome.reason}`);
            }
            continue;
          }
          await db
            .update(areExecutionQueue)
            .set(
              outcome.kind === "sent"
                ? { status: "sent", executedAt: new Date(), failureReason: null }
                : { status: outcome.kind === "skipped" ? "skipped" : "failed", failureReason: outcome.reason, executedAt: new Date() },
            )
            .where(eq(areExecutionQueue.id, step.id));
          if (outcome.kind === "sent") {
            result.sent++;
            budget--;
            sendsSinceCheck++;
            await emitLog(wsId, campId, "dispatch", "info",
              `LinkedIn ${outcome.via} sent to ${lp.firstName ?? ""} ${lp.lastName ?? ""}`.trim());
          }
          continue;
        }

        // Channels still unwired (sms, voice) — skip cleanly so they never
        // block the queue.
        if (step.channel !== "email") {
          await db
            .update(areExecutionQueue)
            .set({
              status: "skipped",
              failureReason: `Channel '${step.channel}' not wired — the ARE engine sends email and LinkedIn`,
              executedAt: new Date(),
            })
            .where(eq(areExecutionQueue.id, step.id));
          continue;
        }
        if (!emailEnabled) {
          await db
            .update(areExecutionQueue)
            .set({
              status: "skipped",
              failureReason: "Email channel disabled on campaign",
              executedAt: new Date(),
            })
            .where(eq(areExecutionQueue.id, step.id));
          continue;
        }
        if (poolHeld) continue; // no capacity left this tick — already established

        const [p] = await db
          .select()
          .from(prospectQueue)
          .where(eq(prospectQueue.id, step.prospectQueueId))
          .limit(1);
        if (!p) {
          await db
            .update(areExecutionQueue)
            .set({ status: "failed", failureReason: "Prospect not found", executedAt: new Date() })
            .where(eq(areExecutionQueue.id, step.id));
          continue;
        }
        // Paused, or replied: HELD, not skipped (A3) — resuming, or an
        // auto-reply turning out to be one, brings the step back.
        if (p.sequenceStatus === "paused" || p.sequenceStatus === "replied") {
          await db.update(areExecutionQueue)
            .set({ status: "paused", failureReason: p.sequenceStatus === "paused" ? HELD_PAUSED : HELD_REPLIED })
            .where(and(eq(areExecutionQueue.id, step.id), eq(areExecutionQueue.status, "scheduled")));
          continue;
        }
        // Skipped / completed / canceled → stop the sequence.
        if (p.sequenceStatus !== "enrolled") {
          await db
            .update(areExecutionQueue)
            .set({
              status: "skipped",
              failureReason: `Prospect no longer enrolled (status: ${p.sequenceStatus})`,
              executedAt: new Date(),
            })
            .where(eq(areExecutionQueue.id, step.id));
          continue;
        }
        if (!p.email) {
          await db
            .update(areExecutionQueue)
            .set({ status: "failed", failureReason: HEALABLE_NO_EMAIL, executedAt: new Date() })
            .where(eq(areExecutionQueue.id, step.id));
          continue;
        }
        // Suppression re-check at send time (may have been added since
        // enrolment): the ONE check (A8) — both lists, by address, LinkedIn
        // profile and company domain. The workspace list was added here on
        // 2026-09-20; the profile and domain columns were never read.
        const suppression = await findSuppression(wsId, { email: p.email, linkedinUrl: p.linkedinUrl, companyDomain: p.companyDomain, personId: p.personProspectId ?? null }, "email", { archived: true });
        if (suppression) {
          await db
            .update(areExecutionQueue)
            .set({ status: "skipped", failureReason: stoppedStepReason(suppression), executedAt: new Date() })
            .where(eq(areExecutionQueue.id, step.id));
          continue;
        }
        // The address rule once more, on this row: the page was read before the
        // sends ahead of this one, and a bounce can arrive in between.
        if (await isAddressHeld(db, wsId, p.id)) continue;

        const mc = (step.messageContent ?? {}) as { subject?: string; body?: string };
        // The owner's booking link, so a {{bookingLink}} CTA lets the prospect
        // self-book from fully-autonomous ARE outreach. Resolved once per campaign.
        if (bookingUrl === undefined) bookingUrl = await resolveBookingUrl(wsId, campaign.ownerUserId);
        const named = await withCurrentName(db, wsId, p);
        const subject = applyMerge(mc.subject || `A quick note for ${named.firstName || "you"}`, named, bookingUrl);
        const body = applyMerge(mc.body ?? "", named, bookingUrl);
        // Send through the workspace sender POOL (rotates across connected
        // accounts, per-account daily-limit enforced) — better cold-outreach
        // deliverability than blasting one address. Falls back to the single
        // Email-Delivery config when no sending accounts exist.
        // Open tracking (migration 0129). A per-SEND token means an open
        // resolves to this exact campaign + step + variant, which is what the
        // A/B and step metrics need — a per-prospect token could not.
        const trackingToken = randomUUID().replace(/-/g, "");
        // The ONE public origin (server/appUrl.ts). This used to read
        // VITE_OAUTH_PORTAL_URL — the identity provider — so every pixel we
        // sent pointed at manus.im and recorded nothing.
        const appBaseUrl = publicAppOrigin();
        // Open pixel only — links are NOT click-wrapped here. Cold outbound is
        // deliverability-sensitive and rewriting every URL to a tracking domain
        // is a well-known spam signal; the open pixel is the cheaper trade.
        // Rich-editor step bodies are HTML fragments and pass through as
        // markup; AI-generated plain text keeps the escape+linkify contract
        // (shared/emailBody decides, same as every other send path).
        const bodyIsHtml = isHtmlBody(body);
        if (openTrackingPref === undefined) {
          const [prefs] = await db
            .select({
              open: workspaceSettings.emailOpenTracking,
              optOutEnabled: workspaceSettings.emailSequenceOptOutEnabled,
              optOutText: workspaceSettings.emailSequenceOptOutMessage,
            })
            .from(workspaceSettings)
            .where(eq(workspaceSettings.workspaceId, wsId))
            .limit(1);
          openTrackingPref = prefs?.open ?? true;
          optOutMessage = prefs?.optOutEnabled ? (prefs.optOutText ?? null) : null;
        }
        let html = injectTracking(
          bodyIsHtml ? `<!DOCTYPE html><html><body>${body}</body></html>` : textToHtml(body),
          trackingToken,
          appBaseUrl,
          {
            open: openTrackingPref,
            // Click stays off for cold outbound regardless of the workspace
            // setting — rewriting every link to a tracking domain is a
            // known spam signal (see the note above). The Settings copy
            // says so, rather than pretending the toggle reaches here.
            click: false,
          },
        );
        // Compliance wrap (audit 2026-09-20): campaign mail previously carried
        // no unsubscribe route at all. The signed per-recipient URL stands on
        // its own (workspaceId+email HMAC — server/unsubscribe.ts), so the
        // RFC 8058 headers go on EVERY campaign send. Since 2026-10-26 the
        // visible footer does too (audit O15): the workspace's opt-out wording
        // when it has one, the standard footer when it has not.
        const unsubHeaders = unsubscribeHeaders(appBaseUrl, wsId, p.email);
        let textOut = bodyIsHtml ? htmlBodyToText(body) : body;
        {
          const unsubscribeUrl = makeUnsubscribeUrl(appBaseUrl, wsId, p.email);
          const optOut = (optOutMessage ? renderSequenceOptOut(optOutMessage, { unsubscribeUrl }) : null)
            ?? (() => { const f = unsubscribeFooter(unsubscribeUrl); return { html: f.html, text: f.text.trim() }; })();
          html = html.includes("</body>")
            ? html.replace("</body>", `${optOut.html}</body>`)
            : `${html}\n${optOut.html}`;
          textOut = `${textOut}\n\n${optOut.text}`;
        }
        // A signed visitor id on links to the workspace's own site (audit
        // 2026-10-20, P5/P88/F40), for the person this campaign row is. A
        // query parameter on their own domain, not a tracking-domain rewrite,
        // and only while the workspace's click tracking is on.
        if (p.personProspectId) {
          const decorated = await addVisitorIdsToEmail(wsId, { prospectId: p.personProspectId }, { html, text: textOut });
          html = decorated.html;
          textOut = decorated.text;
        }

        /**
         * CLAIM THE ROW BEFORE SENDING — this is cold outbound, so a duplicate
         * is a reputation cost, not an inconvenience.
         *
         * The status used to be written only AFTER the send returned. If that
         * write failed (connection blip, deadlock) the mail was already gone
         * while the row stayed `scheduled`, and the next dispatch tick picked
         * it up and emailed the same prospect again. The surrounding try/catch
         * aborts the whole dispatch loop on such an error, so the row was
         * guaranteed to still be pending.
         *
         * Pre-marking as `failed` with a reason that is deliberately NOT one of
         * the two auto-healable ones ("Prospect has no email address" / "Pool
         * send failed:…") means an interrupted send settles as a visible
         * failure nobody retries automatically, rather than as a silent resend.
         * A clean failure below overwrites this with the real reason, which IS
         * healable, so genuine retries keep working exactly as before.
         */
        //
        // And CONDITIONAL (audit A30): `WHERE status = 'scheduled'`, checked.
        // Unconditional, two overlapping ticks that both read the row as due
        // both "claimed" it and both sent.
        if (!(await claimStepForDispatch(db, step.id))) continue;
        stepsThisTick.add(step.prospectQueueId);

        const sendRes = await sendCampaignEmailViaPool(wsId, {
          to: p.email,
          subject,
          html,
          text: textOut,
          // RFC 8058 List-Unsubscribe / List-Unsubscribe-Post — Gmail and
          // Yahoo require these of bulk senders; without them the recipient's
          // cheap option is "report spam".
          headers: unsubHeaders,
          // What puts this send on the Emails page as campaign mail, named,
          // and linked back to its campaign, step and prospect (migration
          // 0163). Campaign mail used to be recorded ONLY on the execution
          // queue row, so the Emails page — which read email_drafts — showed
          // none of it.
          logMeta: {
            source: "campaign",
            sourceLabel: campaign.name ?? null,
            campaignId: campId,
            prospectQueueId: p.id,
            executionQueueId: step.id,
          },
        });
        if (sendRes.ok) {
          await db
            .update(areExecutionQueue)
            .set({
              status: "sent",
              executedAt: new Date(),
              trackingToken,
              // CLEAR the pre-mark's reason. Without this every successfully
              // sent row keeps "Dispatch interrupted — send state unknown"
              // forever beside status='sent' — a contradiction that stayed
              // invisible only because the ARE tabs read `status` and nothing
              // read `failureReason` on a sent row. The Emails page does, and
              // showed "send state unknown" on a message with three recorded
              // opens (owner report 2026-08-14).
              failureReason: null,
              // WHICH MAILBOX SENT IT (migration 0166). The pool has always
              // returned this and it was always discarded, so "Sent from" was
              // blank on every campaign message and nothing could say which
              // inbox a prospect had heard from.
              sendingAccountId: sendRes.accountId ?? null,
              fromEmail: sendRes.fromEmail ?? null,
              // The sent email's Message-ID (audit 2026-10-20, F5): campaign
              // sends kept none, so a reply could only be matched by address,
              // to the newest queue row, whichever campaign it was.
              externalId: sendRes.messageId ? sendRes.messageId.slice(0, 256) : null,
            })
            .where(eq(areExecutionQueue.id, step.id));
          result.sent++;
          budget--;
          sendsSinceCheck++;
        } else if (sendRes.blocked) {
          /**
           * A CAP IS NOT A FAILURE. Nothing was transmitted: the pool refuses
           * before adapter.sendEmail, so putting the row back is not a risk of
           * resending cold mail — it is the only way the step survives.
           *
           * Marking it `failed` here was a silent loss (audit 2026-09-20):
           * neither cap message matches HEALABLE_NO_EMAIL or
           * `${HEALABLE_POOL_PREFIX}%`, so the heal never revived it and the
           * prospect's cadence simply stopped the first day the mailboxes ran
           * out. Capacity comes back tomorrow, or within the hour.
           */
          // Back on the calendar at the same due time, but not asked again
          // until its wait ends, longer each time (F13): it headed the page
          // on every tick while capacity was gone. Nothing was sent.
          await db
            .update(areExecutionQueue)
            .set({
              status: "scheduled", failureReason: null, executedAt: null,
              attempts: sql`${areExecutionQueue.attempts} + 1`,
              nextAttemptAt: new Date(Date.now() + dispatchRetryMs(Number(step.attempts ?? 0) + 1)),
            })
            .where(eq(areExecutionQueue.id, step.id));
          poolHeld = sendRes.reason ?? "sending capacity exhausted";
          stepsThisTick.delete(step.prospectQueueId);
          continue;
        } else {
          await db
            .update(areExecutionQueue)
            .set({
              status: "failed",
              failureReason: sendRes.reason ?? "send failed",
              executedAt: new Date(),
            })
            .where(eq(areExecutionQueue.id, step.id));
        }
      }
      if (stoppedMidTick) {
        await emitLog(wsId, campId, "dispatch", "warn",
          `Dispatch stopped part-way: ${stoppedMidTick}. The steps not yet sent stay scheduled.`);
      }
      if (copyHeldSteps > 0) {
        await emitLog(wsId, campId, "dispatch", "warn",
          `${copyHeldSteps} due step${copyHeldSteps === 1 ? " was" : "s were"} not sent: the prospect's copy breaks an avoid rule from your research — open the prospect to release or regenerate it.`);
      }
    }
    await emitLog(wsId, campId, "dispatch", "info",
      `Dispatched (sent this tick: ${result.sent - sentBeforeThisCampaign}, daily remaining cap: ${remaining})`
      + (workspaceLeft.left < campaignLeft ? ` — ${workspaceLeft.reason}` : "")
      + (poolHeld ? ` — email steps held and re-scheduled: ${poolHeld}` : ""));
  } catch (e) {
    console.error(`[AreEngine] campaign ${campId} dispatch phase failed:`, e);
    await emitLog(wsId, campId, "dispatch", "error", String((e as Error)?.message ?? e));
  }

  /* ── Phase 5: COMPLETE — mark prospects whose every step is actioned ─ */
  step("complete");
  try {
    const enrolledProspects = await db
      .select({ id: prospectQueue.id })
      .from(prospectQueue)
      .where(
        and(
          eq(prospectQueue.campaignId, campId),
          eq(prospectQueue.workspaceId, wsId),
          eq(prospectQueue.sequenceStatus, "enrolled"),
        ),
      );
    // One aggregated read per 500 prospects, grouped by prospect (A34): it
    // was one query per enrolled prospect on every tick. The two extra facts
    // (sent, healable-failed) are what the completion decision was missing
    // when it marked zero-send sequences finished and disarmed the heal.
    const tallies = new Map<number, { total: number; stillScheduled: number; sent: number; healableFailed: number; skipped: number }>();
    const enrolledIds = enrolledProspects.map((p) => p.id);
    for (let i = 0; i < enrolledIds.length; i += SWEEP_CHUNK) {
      const rows = await db
        .select({
          pq: areExecutionQueue.prospectQueueId,
          total: sql<number>`count(*)`,
          stillScheduled: sql<number>`sum(case when ${areExecutionQueue.status} = 'scheduled' then 1 else 0 end)`,
          sent: sql<number>`sum(case when ${areExecutionQueue.status} = 'sent' then 1 else 0 end)`,
          // HEALABLE_NO_LINKEDIN joins the two email reasons here (2026-08-15).
          // The completion sweep and the heal must agree on what "revivable"
          // means — them disagreeing is exactly how the 08-08 lockout happened,
          // where sequences were marked complete while still healable and so
          // put beyond the heal that would have revived them.
          healableFailed: sql<number>`sum(case when ${areExecutionQueue.status} = 'failed' and (${areExecutionQueue.failureReason} = ${HEALABLE_NO_EMAIL} or ${areExecutionQueue.failureReason} = ${HEALABLE_NO_LINKEDIN} or ${areExecutionQueue.failureReason} like ${`${HEALABLE_POOL_PREFIX}%`}) then 1 else 0 end)`,
          skipped: sql<number>`sum(case when ${areExecutionQueue.status} = 'skipped' then 1 else 0 end)`,
        })
        .from(areExecutionQueue)
        .where(inArray(areExecutionQueue.prospectQueueId, enrolledIds.slice(i, i + SWEEP_CHUNK)))
        .groupBy(areExecutionQueue.prospectQueueId);
      for (const r of rows) tallies.set(r.pq, r);
    }
    for (const p of enrolledProspects) {
      const c = tallies.get(p.id);
      const verdict = sequenceCompletionVerdict({
        total: Number(c?.total ?? 0),
        stillScheduled: Number(c?.stillScheduled ?? 0),
        sent: Number(c?.sent ?? 0),
        healableFailed: Number(c?.healableFailed ?? 0),
        skipped: Number(c?.skipped ?? 0),
      });
      if (verdict === "completed") {
        await db
          .update(prospectQueue)
          .set({ sequenceStatus: "completed" })
          .where(eq(prospectQueue.id, p.id));
      } else if (verdict === "abandoned") {
        // Cut short, not carried through. `canceled` is the honest status
        // (the steps WERE canceled) and it keeps the prospect visible as one
        // that needs re-enrolling, instead of hiding inside a healthy-looking
        // "completed" count. Reason recorded so the row can say why.
        await db
          .update(prospectQueue)
          .set({
            sequenceStatus: "canceled",
            rejectedAt: new Date(),
            rejectionReason: `Sequence cut short: ${Number(c?.skipped ?? 0)} of ${Number(c?.total ?? 0)} steps skipped, ${Number(c?.sent ?? 0)} sent — re-approve to re-enrol`,
          })
          .where(eq(prospectQueue.id, p.id));
        result.canceled = (result.canceled ?? 0) + 1;
      }
    }
  } catch (e) {
    console.error(`[AreEngine] campaign ${campId} complete phase failed:`, e);
  }

  /* ── Phase 6: COUNTERS — recompute the campaign funnel ─────────────── */
  step("counters");
  try {
    // The one recount (A50): campaigns.get and the approve-all paths use it
    // too, so "Approved" means one thing and a paused campaign's header
    // doesn't freeze. It carries the workspace on every count, the
    // contacted recompute included (eq(areExecutionQueue.workspaceId, ...)).
    await recountCampaignCounters(db, wsId, campId);
  } catch (e) {
    console.error(`[AreEngine] campaign ${campId} counter phase failed:`, e);
  }

  /* ── Phase 7: DISCOVERY — replenish a fully drained queue ──────────── */
  step("discovery");
  try {
    const [counts] = await db
      .select({
        // The target is the WORKING set, not all-time rows (owner decision
        // 2026-08-24). reject/bulkReject/auto-screen set
        // sequenceStatus='skipped', and those rows are inert — an unfiltered
        // count(*) here held every campaign at "queue full" forever once
        // rejects accumulated, which killed discovery on all three live
        // campaigns.
        working: sql<number>`sum(case when ${prospectQueue.sequenceStatus} <> 'skipped' then 1 else 0 end)`,
        rejected: sql<number>`sum(case when ${prospectQueue.sequenceStatus} = 'skipped' then 1 else 0 end)`,
        // Staged rows count as working but the Prospects list hides them (A26).
        staged: sql<number>`sum(case when ${prospectQueue.sequenceStatus} = 'sourcing' then 1 else 0 end)`,
      })
      .from(prospectQueue)
      .where(and(eq(prospectQueue.campaignId, campId), eq(prospectQueue.workspaceId, wsId)));
    const working = Number(counts?.working ?? 0);
    const rejectedCount = Number(counts?.rejected ?? 0);
    const stagedCount = Number(counts?.staged ?? 0);
    // Continuous discovery: run every tick while we're below target. The
    // scraper sources are bounded per call and the engine itself is bounded
    // per tick, so this can't blow up cost. Earlier we gated on
    // pendingCount===0 which stalled new prospects whenever even one row was
    // still enriching — that made the engine appear "idle" for hours.
    if (working < campaign.targetProspectCount) {
      // runDiscovery emits its own detailed per-source summary log.
      result.discovered += await runDiscovery(campaign, campaign.targetProspectCount - working);
    } else {
      await emitLog(wsId, campId, "discovery", "info",
        `Discovery skipped — queue full (${working}/${campaign.targetProspectCount} working` +
        (stagedCount > 0 ? `, ${stagedCount} of them staged while an email address is found, so not on the Prospects list` : "") +
        (rejectedCount > 0 ? `; ${rejectedCount} rejected row${rejectedCount === 1 ? "" : "s"} excluded` : "") + `)`);
    }
  } catch (e) {
    console.error(`[AreEngine] campaign ${campId} discovery phase failed:`, e);
    await emitLog(wsId, campId, "discovery", "error", String((e as Error)?.message ?? e));
  }

  /* ── Finished? The owner hears once: target reached, every sequence ended (audit F15) ── */
  await noticeCampaignFinished(campaign);
}

/* ─── Discovery — scrape one source to top up a drained campaign ────────── */
/**
 * @param slots  Open queue slots (target − working). The WATERFALL stops
 *               once this many net-new prospects have been queued in this
 *               tick, so a later source is never called — or paid — for
 *               people an earlier one already supplied.
 */
/** One angle of a campaign's targeting, and how its searches have gone. */
type DiscoverySliceState = { id: string; q: string; lastSearchedAt: number | null; lastNewCount: number | null; emptyRuns?: number; nextAt?: number | null };

/** A source that did not search or was refused. `nextAt` is when a vendor's hold ends. */
type SourceRefusal = { skipped?: string; error?: string; nextAt?: number };
/** areCampaigns.discoveryQueryState. */
type DiscoveryState = {
  slices?: DiscoverySliceState[];
  qe?: QuickenrichPageState | null;
  ap?: ApolloPageState | null;
  ws?: string | null;
  /** LinkedIn's place: the title it is walking and the page to ask for next (A77). */
  li?: LinkedInPageState | null;
  updatedAt?: number;
  /** When discovery last ran, and how many new people it found (A25). */
  lastRunAt?: number;
  lastRunNew?: number;
  /** Sources resting after empty runs, by source id (A25). `held` = the vendor asked for the wait, not an empty run. */
  src?: Record<string, { empty: number; nextAt: number | null; held?: boolean }>;
  /** When each source last returned people and they were saved, by source id (audit F12: "true last success"). */
  ok?: Record<string, number>;
  /** The per-sector group the vendor searches took last run (F37 remainder), by sliceGroupKey. */
  vg?: string | null;
  /** Each group's own vendor page cursors, by sliceGroupKey: a cursor belongs to the search that made it. */
  vgc?: Record<string, { qe?: QuickenrichPageState | null; ap?: ApolloPageState | null; ws?: string | null }>;
};

/**
 * The spend-ledger feature a discovery source's paid calls are recorded under
 * while it runs for a campaign (audit 2026-10-20, F12: tokens spent per
 * source). services/spend reads the request context's feature when a call
 * names none; this names the source and the campaign, so the campaign's
 * source health can sum each source's tokens.
 */
export const DISCOVERY_SOURCE_FEATURE = (sourceId: string, campaignId: number) => `are.discovery.${sourceId}#c${campaignId}`;

/** A campaign whose last discovery run found nobody new waits this long (A25). */
export const DISCOVERY_REST_MS = 30 * 60 * 1000;

/**
 * How long an angle or a source rests after `emptyRuns` empty runs in a row:
 * 15 minutes, doubling, at most a day (A25).
 */
export function discoveryBackoffMs(emptyRuns: number): number {
  if (emptyRuns <= 0) return 0;
  return Math.min(15 * 60 * 1000 * 2 ** (emptyRuns - 1), 24 * 60 * 60 * 1000);
}

/** One discovery run for a campaign, for tests (server/phase3Engine.test.ts). */
export { runDiscovery };

async function runDiscovery(campaign: Campaign, slots: number = Number.MAX_SAFE_INTEGER): Promise<number> {
  const db = await getDb();
  if (!db) return 0;

  // Per-campaign targeting from the wizard takes precedence; fall back to
  // the workspace's active ICP for any field left blank.
  const overrides = (campaign.icpOverrides ?? {}) as {
    targetTitles?: string[];
    targetIndustries?: string[];
    targetGeographies?: string[];
    employeeMin?: number;
    employeeMax?: number;
    keywords?: string[];
  };
  const [icp] = await db
    .select()
    .from(icpProfiles)
    .where(
      and(
        eq(icpProfiles.workspaceId, campaign.workspaceId),
        eq(icpProfiles.isActive, true),
      ),
    )
    .limit(1);
  // The inferred ICP stores weighted objects ({title, weight, …}); read every
  // list through the shared normalizer (2026-10-14: this fallback used to
  // cast them `as string[]`, and buildQuerySlices crashed on `.trim()`).
  // Research phase 4: a field the campaign leaves blank falls back to the
  // learned ICP (as before), the researched sectors, or both — the
  // workspace's ICP fallback setting (ICP page).
  const fallback = await workspaceIcpFallback(campaign.workspaceId);
  const researched = fallback === "inferred" ? null : await researchTargeting(campaign.workspaceId);
  const titles = overrides.targetTitles && overrides.targetTitles.length > 0
    ? icpLabels(overrides.targetTitles, "title")
    : pickFallback(fallback, icpLabels(icp?.targetTitles, "title"), researched?.titles);
  const industries = overrides.targetIndustries && overrides.targetIndustries.length > 0
    ? icpLabels(overrides.targetIndustries, "industry")
    : pickFallback(fallback, icpLabels(icp?.targetIndustries, "industry"), researched?.industries);
  const geos = overrides.targetGeographies && overrides.targetGeographies.length > 0
    ? icpLabels(overrides.targetGeographies, "geography")
    : pickFallback(fallback, icpLabels(icp?.targetGeographies, "geography"), researched?.geographies);
  const keywords = overrides.keywords && overrides.keywords.length > 0 ? overrides.keywords : (researched?.keywords ?? []);
  // Company size: the campaign's, else the research's (when it is the
  // fallback), else the ICP's (as buildEffectiveIcp does).
  const size = {
    employeeMin: overrides.employeeMin ?? (fallback === "research" ? researched?.employeeMin ?? undefined : undefined) ?? icp?.targetCompanySizeMin ?? undefined,
    employeeMax: overrides.employeeMax ?? (fallback === "research" ? researched?.employeeMax ?? undefined : undefined) ?? icp?.targetCompanySizeMax ?? undefined,
  };
  const sizeHint =
    size.employeeMin || size.employeeMax
      ? `${size.employeeMin ?? 1}-${size.employeeMax ?? "5000+"} employees`
      : "";

  // ── Query slice fan-out ───────────────────────────────────────────
  // Old behaviour: build ONE query from titles[0]+industries[0]+geos[0]
  // +keywords[0] and run it every tick forever — the engine kept
  // hitting the same top-of-funnel results.
  //
  // New behaviour: enumerate the Cartesian product of (title × industry
  // × geo × keyword?), capped at MAX_SLICES. Each slice is identified
  // by a stable hash. The campaign's discoveryQueryState JSON tracks
  // lastSearchedAt and lastNewCount per slice. Every tick the engine
  // picks the STALEST slice (null first, then oldest) so over time it
  // covers the full ICP grid without increasing per-tick API spend.
  // F37 (audit 2026-10-20): when blank fields fall back to the researched
  // sectors, each sector's titles are searched with its own industries and
  // places, not with every other sector's. The vendor searches below take
  // one sector a run, in turn (vendorGroupFor, batch ARES).
  const sectorGroups = perSectorSliceGroups({
    mode: fallback,
    own: {
      titles: overrides.targetTitles?.length ? icpLabels(overrides.targetTitles, "title") : [],
      industries: overrides.targetIndustries?.length ? icpLabels(overrides.targetIndustries, "industry") : [],
      geos: overrides.targetGeographies?.length ? icpLabels(overrides.targetGeographies, "geography") : [],
      keywords: overrides.keywords?.length ? overrides.keywords : [],
    },
    inferred: { titles: icpLabels(icp?.targetTitles, "title"), industries: icpLabels(icp?.targetIndustries, "industry"), geos: icpLabels(icp?.targetGeographies, "geography") },
    researched,
  });
  const targetingSlices = buildQuerySlices({ titles, industries, geos, keywords, sizeHint, groups: sectorGroups });
  if (targetingSlices.length === 0) {
    await emitLog(campaign.workspaceId, campaign.id, "discovery", "warn",
      "Discovery skipped — campaign has no targeting (titles/industries/geos/keywords). Open the campaign and add targets, or apply a Persona.");
    return 0;
  }
  // The campaign wizard's Targeting step is optional; when it was left blank
  // discovery silently inherits the WORKSPACE ICP, which can search for a
  // completely different audience than the campaign's name suggests. Say so
  // loudly in the logs instead of letting the user wonder why "NonProfit
  // Executives" is hunting for healthcare practice managers.
  const hasOwnTargeting =
    (overrides.targetTitles?.length ?? 0) > 0 ||
    (overrides.targetIndustries?.length ?? 0) > 0 ||
    (overrides.targetGeographies?.length ?? 0) > 0 ||
    (overrides.keywords?.length ?? 0) > 0;
  if (!hasOwnTargeting) {
    await emitLog(campaign.workspaceId, campaign.id, "discovery", "warn",
      `Campaign has no targeting of its own — discovery is using ${researched && fallback === "research" ? "your researched sectors" : researched && fallback === "merged" ? "the workspace ICP profile and your researched sectors" : "the workspace ICP profile"} instead (titles: ${titles.slice(0, 3).join(", ") || "—"}; industries: ${industries.slice(0, 3).join(", ") || "—"}). If that's not this campaign's audience, add Targeting to the campaign or apply a Persona.`);
  }

  // Merge with persisted state so we know which slice to run next. The same
  // JSON carries the QuickEnrich page cursor (`qe`) — see nextQuickenrichPage —
  // Apollo's (`ap`, nextApolloPage) and WarmySender's search cursor (`ws`).
  const persistedState =
    (campaign as { discoveryQueryState?: DiscoveryState | null }).discoveryQueryState
    ?? { slices: [] as DiscoverySliceState[], qe: null, ap: null, ws: null };
  const stateById = new Map<string, DiscoverySliceState>();
  for (const s of persistedState.slices ?? []) {
    stateById.set(s.id, { id: s.id, q: s.q, lastSearchedAt: s.lastSearchedAt ?? null, lastNewCount: s.lastNewCount ?? null, emptyRuns: s.emptyRuns ?? 0, nextAt: s.nextAt ?? null });
  }
  // Ensure every current slice has a row; drop persisted rows that no
  // longer match the targeting (ICP edits invalidate stale slice IDs).
  const liveSliceIds = new Set(targetingSlices.map((s) => s.id));
  for (const id of Array.from(stateById.keys())) {
    if (!liveSliceIds.has(id)) stateById.delete(id);
  }
  for (const s of targetingSlices) {
    if (!stateById.has(s.id)) stateById.set(s.id, { id: s.id, q: s.q, lastSearchedAt: null, lastNewCount: null, emptyRuns: 0, nextAt: null });
  }

  // Audit 2026-10-20 (A25): a run that found nobody new ran again three
  // minutes later, and an angle of the targeting that never finds anyone was
  // searched again in its turn, forever. Now a campaign whose last run found
  // nobody rests DISCOVERY_REST_MS, and an angle that keeps coming back empty
  // waits longer each time (discoveryBackoffMs), until it finds someone.
  const now0 = Date.now();
  if (persistedState.lastRunNew === 0 && persistedState.lastRunAt && now0 - persistedState.lastRunAt < DISCOVERY_REST_MS) {
    await emitLog(campaign.workspaceId, campaign.id, "discovery", "info",
      `Discovery resting — the last run found nobody new; next run after ${new Date(persistedState.lastRunAt + DISCOVERY_REST_MS).toISOString().slice(11, 16)} UTC.`);
    return 0;
  }
  // Pick the stalest slice that is not backing off (null lastSearchedAt first, then oldest).
  const ordered = Array.from(stateById.values())
    .filter((s) => (s.nextAt ?? 0) <= now0)
    .sort((a, b) => (a.lastSearchedAt ?? 0) - (b.lastSearchedAt ?? 0));
  if (ordered.length === 0) {
    const soonest = Math.min(...Array.from(stateById.values()).map((s) => s.nextAt ?? now0));
    await emitLog(campaign.workspaceId, campaign.id, "discovery", "info",
      `Discovery resting — every angle of this campaign's targeting has come back empty lately; the next one is tried after ${new Date(soonest).toISOString().slice(0, 16).replace("T", " ")} UTC. Widening the targeting brings new angles at once.`);
    return 0;
  }
  const slice = ordered[0];
  const query = slice.q;
  const sourceState: Record<string, { empty: number; nextAt: number | null; held?: boolean }> = { ...(persistedState.src ?? {}) };

  /**
   * F37 remainder (audit 2026-10-20): the paid vendor searches pair a sector's
   * titles with only its own industries and places too. One group per run,
   * taken in turn, so each vendor is still asked once a run and its daily cap
   * is spent no faster; each group keeps its own page cursors. With no
   * per-sector groups the vendors take the combined lists, as before.
   */
  const vendorGroup = vendorGroupFor(sectorGroups, persistedState.vg ?? null);
  const vendorTargeting = vendorGroup
    ? { titles: vendorGroup.group.titles, industries: vendorGroup.group.industries, geos: vendorGroup.group.geos, keywords: vendorGroup.group.keywords }
    : { titles, industries, geos, keywords };
  const vendorCursors = vendorGroup
    ? (persistedState.vgc?.[vendorGroup.key] ?? {})
    : { qe: persistedState.qe ?? null, ap: persistedState.ap ?? null, ws: persistedState.ws ?? null };
  if (vendorGroup) {
    await emitLog(campaign.workspaceId, campaign.id, "discovery", "info",
      `Vendor searches this run use researched group ${vendorGroup.index + 1} of ${vendorGroup.count} (titles: ${vendorTargeting.titles.slice(0, 3).join(", ") || "—"}; industries: ${vendorTargeting.industries.slice(0, 3).join(", ") || "—"}; places: ${vendorTargeting.geos.slice(0, 3).join(", ") || "—"}); the next run takes the next group.`,
      { vendorGroup: vendorGroup.index + 1, groups: vendorGroup.count });
  }

  const icpContext =
    `Industries: ${industries.join(", ")}; ` +
    `Titles: ${titles.join(", ")}; ` +
    `Geographies: ${geos.join(", ")}` +
    (keywords.length > 0 ? `; Keywords: ${keywords.join(", ")}` : "") +
    (sizeHint ? `; Company size: ${sizeHint}` : "");

  // Multi-source discovery: every configured scraper-capable source runs
  // in parallel (Promise.allSettled — one source failing never blocks the
  // others). Results are deduped both within this tick and against
  // existing prospect_queue rows so cross-source overlap doesn't create
  // duplicate prospects. Each source still gets its own scrape_jobs
  // row so the Scraper tab shows per-source activity.
  // Campaigns created before the vocabulary was unified may carry dead ids
  // ('ai_research', 'events') or null. Those get the full default set rather
  // than the old lone "linkedin" guess. An EXPLICIT empty list is different: it
  // means "no discovery" (see shared/areSources, which the screens read too).
  const sources: string[] = campaignSources(campaign.prospectSources);

  // Seed the dedup index with everything already in the queue for the WHOLE
  // workspace, remembering which campaign owns each identity. Two jobs in
  // one pass: same-campaign dedup (keeps subsequent ticks from re-adding the
  // same people — the original behavior) and CAMPAIGN EXCLUSIVITY (owner
  // directive 2026-08-12: a prospect may belong to only one ARE campaign, so
  // a person already claimed by a sibling campaign is never added here).
  //
  // Read per source's finds, through the identity indexes (audit A34): this
  // read the workspace's whole queue on every run. A batch's queue claims are
  // loaded before the batch is checked, so a person already queued anywhere in
  // the workspace still wins over this run's own claim, as before. Every queue
  // row counts, whatever its campaign, as it always did here.
  const claimed = new Map<string, number | null>();
  const looked = new Set<string>();
  const loadClaims = async (batch: Array<Record<string, unknown>>) => {
    const fresh = batch.filter((p) => queueIdentityKeys(p).some((k) => !claimed.has(k) && !looked.has(k)));
    if (fresh.length === 0) return;
    for (const p of fresh) for (const k of queueIdentityKeys(p)) looked.add(k);
    const found = await queueIdentityIndexFor(campaign.workspaceId, fresh, { liveCampaignsOnly: false });
    found.forEach((v, k) => { if (!claimed.has(k)) claimed.set(k, v.campaignId); });
  };
  let excludedOtherCampaign = 0;
  // Research phase 4: never-target words rule people out before they are queued.
  const neverTarget = await campaignNeverTarget(campaign);
  const neverTargetDropped: { name: string; reason: string }[] = [];
  // Customers and people on an open deal are nobody's cold prospects, whichever
  // source finds them. Read before any source is asked: not knowing who they
  // are is no reason to write to them, or to pay a vendor for them.
  let business: ExistingBusiness;
  try {
    business = await loadExistingBusiness(db, campaign.workspaceId);
  } catch (e) {
    await emitLog(campaign.workspaceId, campaign.id, "discovery", "error",
      "Discovery skipped this run: the list of customers and open deals could not be read, so nobody was looked for.", errorDetails(e));
    return 0;
  }
  const businessDropped: { name: string; reason: string }[] = [];

  type SourceType =
    | "google_business"
    | "linkedin_people"
    | "news"
    | "web_scrape"
    | "internal"
    | "apollo"
    | "quickenrich"
    | "warmysender"
    | "leadocean"
    | "aleads"
    | "clugtm";
  type SourceResult = {
    sourceType: SourceType;
    query: string;
    raw: Array<Record<string, unknown>>;
    /** It did not search, or was refused: not the same claim as an empty result. */
    refused?: SourceRefusal;
    /** It delivered, and the vendor then asked for a wait: when that ends. */
    restUntil?: number;
    /** What the vendor charged for this run, when it was run through the registry. */
    billed?: number;
  };

  // Task ORDER is dedup PRIORITY: the settled results are walked in this
  // order and identity claims are first-wins, so when two sources find the
  // same person, the earlier task's row is the one that enters the queue.
  // The order comes from the workspace's areSourceConfig through the ONE
  // resolver (@shared/areSources.resolveSourceOrder); the default puts
  // QuickEnrich first (owner decision 2026-08-24) — its rows arrive
  // LinkedIn-keyed with has_email flags and enrich at ~85%, where scraper
  // rows are what built the email-less sediment. The Record type IS the
  // "every source id has a branch" rule: a vocabulary entry without a
  // factory here no longer compiles.
  let quickenrichNextPage: QuickenrichPageState | null = null;
  let apolloNextPage: ApolloPageState | null = null;
  // undefined = WarmySender did not search this tick (skipped or failed).
  let warmysenderNextCursor: string | null | undefined;
  // undefined = LinkedIn did not search this tick.
  let linkedinNextPage: LinkedInPageState | null | undefined;
  // Each factory receives the slots still open when its turn comes — the
  // registry-backed sources size their (billable) acquisition to it; the
  // scraper sources ignore it and stay bounded per call as before.
  const taskFactories: Record<AreSourceId, (remaining: number) => Promise<SourceResult>> = {
    warmysender: (remaining) =>
      discoverViaRegistrySource(campaign, "warmysender", vendorTargeting, remaining, vendorCursors.ws ?? null, neverTarget).then(({ raw, nextCursor, billed }) => {
        warmysenderNextCursor = nextCursor;
        return {
          sourceType: "warmysender" as const,
          query,
          raw,
          billed,
        };
      }),
    // No cursor in, none kept: LeadOcean says a cursor is a place in one walk and
    // must not be stored. Its per-workspace viewed list moves the search forward.
    leadocean: (remaining) =>
      discoverViaRegistrySource(campaign, "leadocean", { ...vendorTargeting, size }, remaining, null, neverTarget).then(({ raw, refused, restUntil, billed }) => ({
        sourceType: "leadocean" as const,
        query,
        raw,
        refused,
        restUntil,
        billed,
      })),
    internal: () =>
      discoverViaInternalCrm(campaign, titles, business).then((raw) => ({
        sourceType: "internal" as const,
        query,
        raw,
      })),
    quickenrich: (remaining) =>
      discoverViaQuickenrich(campaign, { titles: vendorTargeting.titles, industries: vendorTargeting.industries, geos: vendorTargeting.geos }, vendorCursors.qe ?? null, remaining).then(({ raw, nextQe }) => {
        quickenrichNextPage = nextQe;
        return {
          sourceType: "quickenrich" as const,
          query,
          raw,
        };
      }),
    linkedin: () =>
      discoverViaLinkedIn(campaign, titles, query, persistedState.li ?? null).then(({ raw, next }) => {
        linkedinNextPage = next;
        return {
          sourceType: "linkedin_people" as const,
          query,
          raw,
        };
      }),
    apollo: (remaining) =>
      discoverViaApollo(campaign, { ...vendorTargeting, overrides: size }, vendorCursors.ap ?? null, remaining).then(({ raw, nextAp }) => {
        apolloNextPage = nextAp;
        return {
          sourceType: "apollo" as const,
          query,
          raw,
        };
      }),
    google_business: () =>
      scrapeGoogleBusiness(campaign.workspaceId, campaign.id, query, icpContext).then(
        (raw) => ({ sourceType: "google_business" as const, query, raw }),
      ),
    news: () =>
      scrapeNews(campaign.workspaceId, campaign.id, query, icpContext).then((raw) => ({
        sourceType: "news" as const,
        query,
        raw,
      })),
  };

  const [wsSourceRow] = await db
    .select({ order: workspaceSettings.areSourceOrder, mask: workspaceSettings.areScraperSources })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.workspaceId, campaign.workspaceId))
    .limit(1);
  const maskedOrder = resolveSourceOrder(wsSourceRow?.order, wsSourceRow?.mask, sources as AreSourceId[]);
  // ONE prospect database for a workspace on a membership plan (owner
  // 2026-11-25, services/prospectSourceChoice): a campaign that sources from
  // any prospect database sources from the workspace's chosen one, and from no
  // other; its own channels (LinkedIn, the internal CRM, news) and Google
  // Business are untouched. A workspace with no plan keeps its waterfall.
  const single = await singleSourceFor(campaign.workspaceId);
  let runOrder: AreSourceId[] = maskedOrder;
  if (single && (sources as string[]).some((id) => isProspectDatabase(id))) {
    const unmasked = resolveSourceOrder(wsSourceRow?.order, {}, sources as AreSourceId[]);
    runOrder = applySingleSource(unmasked.filter((id) => isProspectDatabase(id) || maskedOrder.includes(id)), single) as AreSourceId[];
    await emitLog(campaign.workspaceId, campaign.id, "discovery", "info",
      `Finding people through ${single.slug} only: this workspace's one prospect source${single.chosen ? "" : " (the default; choose another in Settings → Data sources)"}.`);
  }

  if (runOrder.length === 0) {
    await emitLog(campaign.workspaceId, campaign.id, "discovery", "warn",
      `Discovery skipped — no usable sources (campaign.prospectSources=${JSON.stringify(sources)}; workspace Settings may have disabled the rest).`);
    return 0;
  }

  // WATERFALL, not fan-out (owner ask 2026-09-14). Sources run one at a time
  // in the workspace's checking order and the loop STOPS once this tick has
  // queued `slots` net-new prospects — a later source is never called (or
  // paid) for people an earlier one already found. Order is therefore both
  // priority and dedup precedence, as before. One source failing degrades
  // the tick, never fails it.
  let totalNew = 0;
  // Whether anything was asked at all. A tick where the only source was held by
  // its vendor, or has no key, found nobody because it looked nowhere, so it must
  // not count as a run that came back empty.
  let sourcesAsked = 0;
  let sourcesNotAsked = 0;
  const perSource: Record<string, { raw: number; new: number; error?: string; skipped?: string }> = {};
  // Last success per source (F12), carried from the stored state.
  const lastOk: Record<string, number> = { ...(persistedState.ok ?? {}) };
  // F17: the campaign's places, classified once, and what the check found.
  const targetPlaces = parseTargetPlaces(geos);
  const territoryMode = territoryModeOf(campaign.icpOverrides);
  const outsideTerritory: { name: string; place: string }[] = [];
  for (let idx = 0; idx < runOrder.length; idx++) {
    const id = runOrder[idx];
    const remaining = slots - totalNew;
    if (remaining <= 0) {
      perSource[id] = { raw: 0, new: 0, skipped: "target met by earlier sources" };
      continue;
    }
    // A source that keeps returning nothing (or failing) rests, longer each
    // time, instead of being called every tick (A25).
    const rest = sourceState[id];
    if (rest?.nextAt && rest.nextAt > Date.now()) {
      const until = `until ${new Date(rest.nextAt).toISOString().slice(0, 16).replace("T", " ")} UTC`;
      if (rest.held) sourcesNotAsked += 1;
      perSource[id] = { raw: 0, new: 0, skipped: rest.held ? `held by the vendor ${until}` : `resting after ${rest.empty} empty run${rest.empty === 1 ? "" : "s"}, ${until}` };
      continue;
    }
    // The monthly prospect-data allowance (services/prospectAllowance): a
    // vendor source on a key that is not this workspace's own may add only
    // what is left of the plan's month. The ask shrinks to it; with nothing
    // left the source is skipped, and says why, as a held source does: it
    // looked nowhere, so the run is not an empty one. Own keys and
    // workspaces on no plan are granted the whole ask, uncounted. A pooled
    // account is also held for what each person costs it (LeadOcean: two) and
    // settled to what the vendor charged.
    const hold = isAllowanceVendor(id) ? await holdAllowance(campaign.workspaceId, id, remaining, { unitsEach: poolUnitsPerPerson(id) }) : null;
    if (hold && hold.granted === 0) {
      sourcesNotAsked += 1;
      const why = hold.reason ?? "prospect data for this month is used up";
      perSource[id] = { raw: 0, new: 0, skipped: why };
      await emitLog(campaign.workspaceId, campaign.id, "discovery", "warn", `${id} skipped — ${why}`);
      continue;
    }
    if (hold?.reason) await emitLog(campaign.workspaceId, campaign.id, "discovery", "info", `${id}: ${hold.reason}`);
    const ask = hold ? hold.granted : remaining;
    let value: SourceResult;
    try {
      // Tokens a source spends are recorded under its own feature (F12).
      // A prospect database added to the registry after this engine was
      // written runs through the registry, with no factory of its own.
      const factory = taskFactories[id] ?? ((n: number) =>
        discoverViaRegistrySource(campaign, id as unknown as ProspectSourceSlug, vendorTargeting, n, null, neverTarget)
          .then(({ raw, refused, restUntil, billed }) => ({ sourceType: id as unknown as SourceType, query, raw, refused, restUntil, billed })));
      value = await mergeRequestContext({ feature: DISCOVERY_SOURCE_FEATURE(id, campaign.id) }, () => factory(ask));
    } catch (err) {
      await hold?.settle(0);
      const empty = (sourceState[id]?.empty ?? 0) + 1;
      sourceState[id] = { empty, nextAt: Date.now() + discoveryBackoffMs(empty) };
      console.error(`[AreEngine] discovery source ${id} failed for campaign ${campaign.id}:`, err);
      const reason = err instanceof Error ? err.message : String(err);
      perSource[id] = { raw: 0, new: 0, error: reason };
      await emitLog(campaign.workspaceId, campaign.id, "discovery", "error",
        `Discovery source ${id} failed: ${reason}`, errorDetails(err));
      continue;
    }
    const { sourceType, query: q, raw, refused, restUntil, billed } = value;
    if (refused) {
      // Refused or failed, it may have charged for rows first: that stands.
      await hold?.settle(0, { billed });
      // Held by the vendor it waits as long as the vendor said, and a failure
      // backs off as any failure does. Neither writes a scrape job reading
      // "source returned nothing", because that is what it did not do. No key
      // is a choice, not a failure, so it does not rest: a key saved now works
      // on the next tick.
      if (refused.nextAt) {
        sourceState[id] = { empty: sourceState[id]?.empty ?? 0, nextAt: refused.nextAt, held: true };
      } else if (refused.error) {
        const empty = (sourceState[id]?.empty ?? 0) + 1;
        sourceState[id] = { empty, nextAt: Date.now() + discoveryBackoffMs(empty) };
      }
      if (refused.error) sourcesAsked += 1; else sourcesNotAsked += 1;
      perSource[id] = { raw: 0, new: 0, ...(refused.error ? { error: refused.error } : { skipped: refused.skipped }) };
      continue;
    }
    sourcesAsked += 1;
    if (restUntil) {
      // Paid-for rows go on below; only the next ask waits.
      sourceState[id] = { empty: 0, nextAt: restUntil, held: true };
    } else if (raw.length === 0) {
      const empty = (sourceState[id]?.empty ?? 0) + 1;
      sourceState[id] = { empty, nextAt: Date.now() + discoveryBackoffMs(empty) };
    } else {
      delete sourceState[id];
    }
    // Within-tick + cross-tick dedup AND cross-campaign exclusivity, one
    // vocabulary (services/are/queueIdentity).
    await loadClaims(raw);
    const unique = raw.filter((p) => {
      const keys = queueIdentityKeys(p);
      for (const k of keys) {
        const owner = claimed.get(k);
        if (owner !== undefined) {
          if (owner !== campaign.id) excludedOtherCampaign++;
          return false;
        }
      }
      for (const k of keys) claimed.set(k, campaign.id);
      return true;
    });
    const strangers = unique.filter((p) => {
      const already = existingBusinessKind(business, p);
      if (already) businessDropped.push({
        name: [p.firstName, p.lastName].filter(Boolean).join(" ") || String(p.companyName ?? "someone"),
        reason: `${EXISTING_BUSINESS_REASON[already].toLowerCase()}${p.companyName ? `: ${String(p.companyName)}` : ""}`,
      });
      return !already;
    });
    const { kept, dropped } = dropNeverTarget(strangers, neverTarget);
    for (const d of dropped) {
      neverTargetDropped.push({
        name: [d.row.firstName, d.row.lastName].filter(Boolean).join(" ") || String(d.row.companyName ?? "someone"),
        reason: neverTargetReason(d.hit),
      });
    }
    // Validate + score before queueing. Drop rows with no anchor at all
    // (neither a company domain nor a title — nothing to enrich or verify),
    // attach a deterministic ICP-match score, and rank highest-fit first so
    // the enrichment/enroll picks at the top of the queue are the best ones.
    const scored = kept
      .filter((p) => String(p.companyDomain ?? "").trim() !== "" || String(p.title ?? "").trim() !== "")
      .map((p) => {
        /**
         * The territory verdict (F17). In `reject` mode an out-of-territory
         * person is queued as `skipped` with a reason rather than dropped on
         * the floor: the Rejections tab shows them, restore puts them back, and
         * discovery's working count already excludes skipped rows so they do
         * not hold the queue at "full". A dropped row would be invisible, and a
         * verdict this often "unknown" needs to stay reviewable.
         *
         * `elsewhere` only. An unknown place is never rejected.
         */
        const verdict = territoryMode === "off"
          ? "unknown"
          : placeFit(placeStringOf({ geography: p.geography as string | null }), targetPlaces);
        if (verdict === "elsewhere") outsideTerritory.push({
          name: [p.firstName, p.lastName].filter(Boolean).join(" ") || String(p.companyName ?? "someone"),
          place: String(p.geography ?? "").trim() || "no place given",
        });
        return {
          ...p,
          icpMatchScore: scoreIcpMatch(p, { titles, industries, geos, keywords }),
          ...(territoryMode === "reject" && verdict === "elsewhere"
            ? { __territoryReject: TERRITORY_REJECT_REASON }
            : {}),
        };
      })
      .sort((a, b) => (b.icpMatchScore as number) - (a.icpMatchScore as number));
    // Never more than the allowance granted, best fit first; the hold is
    // settled to the people actually queued, net new after the dedupe above.
    const toQueue = hold ? scored.slice(0, hold.granted) : scored;
    try {
      // Already filtered against this run's read of the whole queue, and
      // claimed in it (A34): the save does not read the queue again.
      const queued = await saveScrapeJobAndQueue(campaign.workspaceId, campaign.id, sourceType, q, toQueue, { identityChecked: true });
      // Counted: the people actually queued (suppressed and identity-less rows
      // are kept out there), each person once per workspace, ever.
      await hold?.settle(queued, { billed });
      // CluGTM hands over people without addresses; its own asynchronous
      // enrichment finds them, in the job runner (adapters/clugtm).
      if (sourceType === "clugtm" && queued.length > 0) {
        await (await import("./services/prospectSources/adapters/clugtm")).enqueueClugtmEnrichment(campaign.workspaceId);
      }
      totalNew += toQueue.length;
      // Keyed by the source's id, as every other perSource entry is: the
      // scrape-job name ("linkedin_people") hid LinkedIn's successful attempts
      // from the campaign's source health, which reads by id (F12).
      perSource[id] = { raw: raw.length, new: toQueue.length };
      if (raw.length > 0) lastOk[id] = Date.now();
    } catch (e) {
      await hold?.settle(0, { billed });
      console.error(`[AreEngine] saveScrapeJobAndQueue (${sourceType}) failed:`, e);
      perSource[id] = { raw: raw.length, new: 0, error: String((e as Error)?.message ?? e) };
      await emitLog(campaign.workspaceId, campaign.id, "discovery", "error",
        `Failed to save ${sourceType} results: ${(e as Error)?.message ?? e}`, errorDetails(e));
    }
  }
  if (excludedOtherCampaign > 0) {
    await emitLog(campaign.workspaceId, campaign.id, "discovery", "info",
      `${excludedOtherCampaign} prospect${excludedOtherCampaign === 1 ? "" : "s"} excluded — already active in another campaign in this workspace (one campaign per prospect).`);
  }
  if (outsideTerritory.length > 0) {
    const examples = outsideTerritory.slice(0, 3).map((d) => `${d.name} (${d.place})`).join("; ");
    const n = outsideTerritory.length;
    await emitLog(campaign.workspaceId, campaign.id, "discovery", "info",
      territoryMode === "reject"
        ? `${n} found ${n === 1 ? "person is" : "people are"} outside the campaign's places and ${n === 1 ? "was" : "were"} auto-rejected — restore any from the Rejections tab. For example: ${examples}.`
        : `${n} found ${n === 1 ? "person is" : "people are"} outside the campaign's places, flagged but kept (the territory check is set to flag only). For example: ${examples}.`,
      { outsideTerritory: outsideTerritory.slice(0, 50), mode: territoryMode });
  }
  if (businessDropped.length > 0) {
    const n = businessDropped.length;
    const examples = businessDropped.slice(0, 3).map((d) => `${d.name} (${d.reason})`).join("; ");
    await emitLog(campaign.workspaceId, campaign.id, "discovery", "info",
      `${n} found ${n === 1 ? "person was" : "people were"} not queued: already a customer, or a deal is open with them. For example: ${examples}. Add anyone you do want by hand.`,
      { existingBusiness: businessDropped.slice(0, 50) });
  }
  if (neverTargetDropped.length > 0) {
    const examples = neverTargetDropped.slice(0, 3).map((d) => `${d.name} (${d.reason})`).join("; ");
    await emitLog(campaign.workspaceId, campaign.id, "discovery", "info",
      `${neverTargetDropped.length} found ${neverTargetDropped.length === 1 ? "person was" : "people were"} not queued: never-target words from the campaign's targeting. For example: ${examples}.`,
      { neverTarget: neverTargetDropped.slice(0, 50) });
  }

  // Persist slice rotation state — bump lastSearchedAt + lastNewCount
  // for the slice we just ran so the next tick picks a different angle.
  const now = Date.now();
  const nothingAsked = sourcesAsked === 0 && sourcesNotAsked > 0;
  const updatedSlice = stateById.get(slice.id);
  if (updatedSlice && !nothingAsked) {
    updatedSlice.lastSearchedAt = now;
    updatedSlice.lastNewCount = totalNew;
    updatedSlice.emptyRuns = totalNew === 0 ? (updatedSlice.emptyRuns ?? 0) + 1 : 0;
    updatedSlice.nextAt = totalNew === 0 ? now + discoveryBackoffMs(updatedSlice.emptyRuns) : null;
  }
  const newState: DiscoveryState = {
    slices: Array.from(stateById.values()),
    updatedAt: now,
    lastRunAt: nothingAsked ? persistedState.lastRunAt : now,
    lastRunNew: nothingAsked ? persistedState.lastRunNew : totalNew,
    src: sourceState,
    ok: lastOk,
    // The QuickEnrich page cursor rides the same JSON: the advanced state
    // when this tick pulled, else whatever was stored (a skipped pull — no
    // key, no headroom — must not reset the rotation).
    qe: vendorGroup ? (persistedState.qe ?? null) : (quickenrichNextPage ?? persistedState.qe ?? null),
    // Apollo's page cursor, kept the same way.
    ap: vendorGroup ? (persistedState.ap ?? null) : (apolloNextPage ?? persistedState.ap ?? null),
    // null is an answer here (the walk wrapped): only "did not search" keeps the old one.
    ws: vendorGroup ? (persistedState.ws ?? null) : (warmysenderNextCursor !== undefined ? warmysenderNextCursor : (persistedState.ws ?? null)),
    li: linkedinNextPage !== undefined ? linkedinNextPage : (persistedState.li ?? null),
    // F37 remainder: the group the vendors took, and each live group's own
    // cursors (a group no longer in the research is dropped).
    ...(vendorGroup ? {
      vg: vendorGroup.key,
      vgc: {
        ...Object.fromEntries(Object.entries(persistedState.vgc ?? {}).filter(([k]) => (sectorGroups ?? []).some((g) => sliceGroupKey(g) === k))),
        [vendorGroup.key]: {
          qe: quickenrichNextPage ?? vendorCursors.qe ?? null,
          ap: apolloNextPage ?? vendorCursors.ap ?? null,
          ws: warmysenderNextCursor !== undefined ? warmysenderNextCursor : (vendorCursors.ws ?? null),
        },
      },
    } : {}),
  };
  try {
    await db.update(areCampaigns).set({ discoveryQueryState: newState as any })
      .where(eq(areCampaigns.id, campaign.id));
  } catch (e) {
    console.warn(`[AreEngine] failed to persist discoveryQueryState for campaign ${campaign.id}:`, e);
  }

  // One info-level summary log per call carrying the per-source breakdown
  // in `details` — expand the row in the Logs tab to see what each source
  // returned vs how many survived dedup. `sliceId` + `sliceIdx` show
  // which angle of the ICP grid this tick covered.
  const sliceIdx = targetingSlices.findIndex((s) => s.id === slice.id);
  await emitLog(campaign.workspaceId, campaign.id, "discovery", "info",
    `Discovery slice ${sliceIdx + 1}/${targetingSlices.length} "${query}" → ${totalNew} new across ${Object.keys(perSource).length} sources (waterfall, ${slots === Number.MAX_SAFE_INTEGER ? "uncapped" : `${slots} open slot${slots === 1 ? "" : "s"}`})`,
    { query, sliceId: slice.id, sliceIdx: sliceIdx + 1, sliceCount: targetingSlices.length, slots: slots === Number.MAX_SAFE_INTEGER ? null : slots, perSource });
  return totalNew;
}

/* ─── Query slice builder ───────────────────────────────────────────── */

/**
 * Builds the Cartesian product of (title × industry × geo × keyword?)
 * capped at MAX_SLICES (30). Each slice gets a stable hash id so the
 * rotation state survives ICP edits that don't change a given slice.
 *
 * Strategy:
 *   - If keywords are present, include them in the product (multiplies
 *     by keywords.length). Otherwise keyword is omitted from the query.
 *   - sizeHint is appended to every slice (it's a filter, not an axis).
 *   - Build the FULL product (bounded by a safety ceiling), then if it
 *     exceeds MAX_SLICES, stride-sample so the kept slices stay spread
 *     across every axis instead of clustering on titles[0]. The old
 *     "first N" truncation meant combos past slot 30 never ran at all.
 *
 * Returns [] when there's not enough targeting to form a single slice.
 */
export function buildQuerySlices(args: {
  titles: string[];
  industries: string[];
  geos: string[];
  keywords: string[];
  sizeHint: string;
  /**
   * Build each group's product separately instead of the flat lists' (F37:
   * one researched sector's titles with only its own industries and places),
   * then take them in turn, so every group gets its share of the cap.
   */
  groups?: SliceGroup[] | null;
}): Array<{ id: string; q: string }> {
  const MAX_SLICES = 120;
  if (args.groups && args.groups.length > 0) {
    const perGroup = args.groups.map((g) => buildQuerySlices({ titles: g.titles, industries: g.industries, geos: g.geos, keywords: g.keywords, sizeHint: args.sizeHint }));
    const out: Array<{ id: string; q: string }> = [];
    const seen = new Set<string>();
    for (let i = 0; out.length < MAX_SLICES && perGroup.some((g) => i < g.length); i++) {
      for (const g of perGroup) {
        const s = g[i];
        if (!s || seen.has(s.id)) continue;
        seen.add(s.id);
        out.push(s);
        if (out.length >= MAX_SLICES) break;
      }
    }
    return out;
  }
  // Safety ceiling on the raw build so a pathological ICP (e.g. 10×10×10×10)
  // can't blow up memory; we stride-sample down to MAX_SLICES afterwards.
  const BUILD_CEILING = MAX_SLICES * 12;
  const ts = args.titles.length > 0 ? args.titles : [""];
  const is = args.industries.length > 0 ? args.industries : [""];
  const gs = args.geos.length > 0 ? args.geos : [""];
  const ks = args.keywords.length > 0 ? args.keywords : [""];
  const all: Array<{ id: string; q: string }> = [];
  outer: for (const t of ts) {
    for (const i of is) {
      for (const g of gs) {
        for (const k of ks) {
          const q = [t, i, g, k, args.sizeHint].map((p) => p?.trim() ?? "").filter((p) => p.length > 0).join(" ").trim();
          if (!q) continue;
          const id = createHash("sha1").update(q).digest("hex").slice(0, 16);
          all.push({ id, q });
          if (all.length >= BUILD_CEILING) break outer;
        }
      }
    }
  }
  if (all.length <= MAX_SLICES) return all;
  // Stride-sample to MAX_SLICES so kept slices interleave across the axes.
  const step = all.length / MAX_SLICES;
  const out: Array<{ id: string; q: string }> = [];
  for (let n = 0; n < MAX_SLICES; n++) {
    out.push(all[Math.floor(n * step)]);
  }
  return out;
}

/**
 * Deterministic 0–100 relevance score of a discovered prospect against the
 * campaign ICP. No LLM — pure string matching on title/industry/geo/keywords
 * plus B2B anchor bonuses (company domain, having a title at all). Used to
 * rank within a tick and to gate enrichment (campaign.minConfidence).
 */
/**
 * The campaign's territory check (F17, owner 2026-10-30).
 *
 * Stored on `icpOverrides` because it IS a targeting rule and that is where the
 * campaign's places already live — no migration, and a campaign retargeted
 * through the same blob carries its check with it. Default **flag**: the
 * verdict is visible on every row and nothing is thrown away, which matters
 * because "unknown" is a common verdict (two sources write an empty place and
 * a third writes none at all).
 *
 * `off` disables the check entirely, screening of paid previews included. There
 * is deliberately no separate switch for that screening: it runs on free masked
 * previews BEFORE a charge, so the only thing a second switch could buy is the
 * ability to keep the check on while paying for people it would reject.
 */
export type TerritoryMode = "off" | "flag" | "reject";

/** What a step stopped by findSuppression records about itself. */
function stoppedStepReason(hit: SuppressionHit): string {
  return (hit.list === "people" ? "Archived in People" : `On suppression list (${describeSuppression(hit)})`).slice(0, 500);
}

/**
 * The prospect under the name People holds now (app-wide review 2026-12-24).
 * A campaign row keeps the name it was found with, so a name corrected in
 * People still went out wrong in the greeting. The name only: the step's copy
 * was written about the job and the company the row names.
 */
export async function withCurrentName(db: NonNullable<Awaited<ReturnType<typeof getDb>>>, workspaceId: number, p: Prospect): Promise<Prospect> {
  if (!p.personProspectId) return p;
  const [person] = await db.select({ firstName: peopleTable.firstName, lastName: peopleTable.lastName }).from(peopleTable)
    .where(and(eq(peopleTable.id, p.personProspectId), eq(peopleTable.workspaceId, workspaceId))).limit(1);
  const firstName = cleanScrapedField(person?.firstName, 100);
  return firstName ? { ...p, firstName, lastName: cleanScrapedField(person?.lastName, 100) ?? p.lastName } : p;
}

export function territoryModeOf(icpOverrides: unknown): TerritoryMode {
  const v = (icpOverrides as { territoryCheck?: unknown } | null | undefined)?.territoryCheck;
  return v === "off" || v === "reject" ? v : "flag";
}

/**
 * The reason stored on an auto-rejected row. Deliberately the SAME string the
 * manual reject dialog already offers (REJECT_TEMPLATES in ARECampaignDetail),
 * so the Rejections tab groups auto and manual rejections of this kind into one
 * bucket: they state the same fact about the same person, and a second
 * near-identical label is exactly the vocabulary drift this codebase keeps
 * removing. Pinned to the client's list by a guard test.
 */
export const TERRITORY_REJECT_REASON = "Outside target geography";

export function scoreIcpMatch(
  p: Record<string, unknown>,
  icp: { titles: string[]; industries: string[]; geos: string[]; keywords: string[] },
): number {
  const norm = (s: unknown) => String(s ?? "").toLowerCase().trim();
  const title = norm(p.title);
  const industry = norm(p.industry);
  const geo = norm(p.geography);
  const company = norm(p.companyName);
  const domain = norm(p.companyDomain);
  const hay = `${title} ${industry} ${geo} ${company}`;
  let score = 0;
  // Title / seniority match (the strongest signal).
  if (icp.titles.length > 0) {
    // Either word order (shared/jobTitles): a "Director of IT" is the "IT Director" asked for.
    const full = icp.titles.some((t) => { const tt = norm(t); return tt && title.includes(tt); })
      || titleMatchLength(title, titleWordings(icp.titles)) > 0;
    const token = !full && icp.titles.some((t) => norm(t).split(/\s+/).some((tok) => tok.length > 2 && title.includes(tok)));
    score += full ? 35 : token ? 18 : 0;
  } else {
    score += title ? 10 : 0;
  }
  if (icp.industries.length > 0) {
    score += icp.industries.some((i) => { const ii = norm(i); return ii && hay.includes(ii); }) ? 20 : 0;
  }
  /**
   * Place, by the same verdict F17 shows on the row — not a substring test.
   *
   * This was `geos.some((g) => geo.includes(g))`, which scored "Charleston,
   * West Virginia, United States" as a match for a Virginia campaign, worth 15
   * points of fit on every row of every source (measured 2026-10-30, and the
   * exact case quickenrichPlaceCheck's comment was written to prevent). That
   * substring false positive is what F17 fixed here, and it is the whole of
   * what it fixed.
   *
   * WHAT DID NOT CHANGE, said plainly because this comment used to claim
   * otherwise (corrected 2026-11-01). It listed "it also gave a row with NO
   * place the same 0 as a row that is genuinely elsewhere" among the old
   * code's faults, and then the replacement kept that behaviour — so the
   * comment read as a fix for something nobody had fixed, which is how the
   * handoff note came to say "unknown is not penalised".
   *
   * Only `inside` scores. `elsewhere`, `unknown` and `no_targets` all score 0.
   * The consequence is real: an otherwise identical prospect whose place could
   * not be read sits 15 points below one in territory, so an unreadable place
   * IS a penalty — just not a larger one than being out of territory, which is
   * the narrow sense in which it is "not penalised". Live example (ws 2
   * campaign 38, 2026-10-31): Jon Amelio, place blank, reads "Place unknown"
   * directly beside Justin Sherwood in Franklin County NC at "In target area".
   * Rescored today Amelio sits 15 lower, for a gap in our data rather than a
   * fact about him.
   *
   * A 0/15 scheme has nowhere else to put "we do not know". Separating the two
   * needs a third value and a decision about what an unknown place is worth,
   * which is a product call and is NOT taken here. Keeping out-of-territory
   * people out is the screen's job, not the score's.
   *
   * `server/f17PlaceFit.test.ts` holds the numbers, so the paragraph above
   * cannot drift from what the function does.
   */
  if (icp.geos.length > 0) {
    score += placeFit(geo, parseTargetPlaces(icp.geos)) === "inside" ? 15 : 0;
  }
  if (icp.keywords.length > 0) {
    score += icp.keywords.some((k) => { const kk = norm(k); return kk && hay.includes(kk); }) ? 10 : 0;
  }
  if (domain) score += 15; // B2B anchor — enables email pattern lookup
  if (title) score += 5;
  return Math.min(100, score);
}

/* nameOrgDedupKey moved to services/are/queueIdentity.ts (2026-08-12): the
   dedup and the campaign-exclusivity check must share ONE identity
   vocabulary, and two copies of a normalization rule is how they stop
   agreeing. */

/**
 * Apollo.io discovery — structured people search against the campaign's ICP.
 *
 * Unlike the LLM scrapers, Apollo takes the targeting as real filters rather
 * than a flattened query string, so titles/locations/headcount are applied by
 * Apollo rather than hoped for in an extraction prompt.
 *
 * Search-only: zero Apollo credits, and no email comes back. What DOES come
 * back is the company domain, which is precisely the input the enrichment
 * step's resolveVerifiedEmail() needs and never had from LinkedIn. So Apollo
 * finds the person and Velocity's own verifier finds the address.
 *
 * The daily cap is enforced here rather than inside the service so the
 * remaining headroom can shrink the page size instead of dropping the tick.
 */
/**
 * Registry-backed discovery — one vendor from the prospect-source registry
 * (services/prospectSources) run as a single-source waterfall step sized to
 * the campaign's open slots. WarmySender today; any registry vendor with
 * on-demand acquisition tomorrow, with no change here.
 *
 * Preview is free and masked; acquisition (export_leads, one unit per NEW
 * person) happens only for net-new records after dedupe against the whole
 * workspace (People + every campaign queue), and only up to `remaining`.
 * The unit hold is reserved in the budget ledger before the call and
 * committed to what the vendor actually charged. A masked preview never
 * becomes an email: only acquired addresses are written, and they go
 * through the same Reoon gate as every other address before promotion.
 *
 * LeadOcean goes through here too. Its preview is billed (one record per row),
 * so the screen below saves the second charge rather than the first, and the
 * executor asks for no more rows than there are open slots.
 */
async function discoverViaRegistrySource(
  campaign: Campaign,
  slug: ProspectSourceSlug,
  targeting: { titles: string[]; industries: string[]; geos: string[]; keywords: string[]; size?: { employeeMin?: number; employeeMax?: number } },
  remaining: number,
  /** Where the last tick's search left off (WarmySender walks titles, then pages). */
  cursor: string | null,
  /** The campaign's never-target words: applied to the free previews BEFORE the paid export (A33). */
  neverTarget: Awaited<ReturnType<typeof campaignNeverTarget>>,
): Promise<{ raw: Array<Record<string, unknown>>; nextCursor?: string | null; refused?: SourceRefusal; restUntil?: number; billed?: number }> {
  const { eligibleFor } = await import("./services/prospectSources/registry");
  const { runWaterfall } = await import("./services/prospectSources/executor");
  const { workspaceDeduper } = await import("./services/prospectSources/dedupe");
  const { criteriaFromTargeting, recordToQueueRow } = await import("./services/prospectSources/bridge");

  const criteria = criteriaFromTargeting(targeting);
  if (targeting.size?.employeeMin != null || targeting.size?.employeeMax != null) {
    criteria.headcountRange = { min: targeting.size.employeeMin, max: targeting.size.employeeMax };
  }
  const targetPlaces = parseTargetPlaces(targeting.geos);
  const territoryMode = territoryModeOf(campaign.icpOverrides);
  const { eligible, skipped } = await eligibleFor(campaign.workspaceId, criteria, { only: [slug] });
  if (eligible.length === 0) {
    const why = skipped.find((x) => x.slug === slug);
    const reason = why?.reason ?? "unavailable";
    // No key is a configuration CHOICE, not a failure — info, not error.
    const level = reason === "no_credentials" || reason === "not_selected" || reason === "disabled" ? "info" : "warn";
    await emitLog(campaign.workspaceId, campaign.id, "discovery", level,
      `${slug} skipped — ${why?.detail ?? "not eligible"}${reason === "no_credentials" ? " (Settings → Data sources)" : ""}.`);
    return { raw: [], refused: { skipped: why?.detail ?? "not eligible" } };
  }
  const target = Math.max(0, Math.min(remaining, 100));
  if (target === 0) return { raw: [] };
  const deduper = await workspaceDeduper(campaign.workspaceId);
  const result = await runWaterfall({
    workspaceId: campaign.workspaceId,
    criteria,
    target,
    sources: eligible,
    deduper,
    mode: "acquire",
    cursors: { [slug]: cursor },
    ctx: { campaignId: campaign.id },
    queryLabel: `campaign ${campaign.id}`,
    // The same free filters runDiscovery applies after a source returns, run
    // on the masked preview so nobody they would drop is paid for (A33).
    screen: (rec) => {
      const row = recordToQueueRow(rec);
      const hit = neverTargetHit(neverTarget, { title: row.title as string | null, company: row.companyName as string | null, industry: row.industry as string | null });
      if (hit) return neverTargetReason(hit);
      /**
       * The territory check, here rather than only after queueing, because
       * THIS is the lever: these are free masked previews and the next step
       * charges a unit per person. The 83 out-of-territory prospects F17 was
       * written for each cost an email lookup. `elsewhere` only — an unknown
       * place is never screened out, since most sources' place data is poor.
       */
      if (territoryMode !== "off"
          && placeFit(placeStringOf({ geography: row.geography as string | null }), targetPlaces) === "elsewhere") {
        return TERRITORY_REJECT_REASON.toLowerCase();
      }
      const anchored = String(row.companyDomain ?? "").trim() !== "" || String(row.title ?? "").trim() !== "";
      return anchored ? null : "no company domain or title";
    },
  });
  const outcome = result.perSource[0];
  if (outcome) {
    const level = outcome.error ? (outcome.errorReason === "budget_exhausted" || outcome.held ? "warn" : "error") : "info";
    await emitLog(campaign.workspaceId, campaign.id, "discovery", level,
      outcome.error
        ? `${slug}: ${outcome.error}`
        : `${slug} returned ${outcome.searched} masked previews, ${outcome.netNew} net-new after dedupe${outcome.screened ? ` (${outcome.screened} more dropped before export: never-target words or no domain and no title)` : ""}, acquired ${outcome.acquired} (${outcome.unitsSpent} unit${outcome.unitsSpent === 1 ? "" : "s"}${outcome.fundedBy ? `, ${outcome.fundedBy}` : ""}) toward ${target} open slot${target === 1 ? "" : "s"}${outcome.note ? ` — ${outcome.note}` : ""}.`,
      { perSource: result.perSource, duplicates: result.duplicates.length });
  }
  const holdEnds = Date.now() + Math.min(outcome?.retryAfterSeconds ?? 60 * 60, 24 * 60 * 60) * 1000;
  // A failed search or acquisition keeps the cursor (the same people next
  // tick), except a refused request, which the same cursor would only repeat.
  return {
    raw: result.collected.map((c) => recordToQueueRow(c.record)),
    // Rows and lookups, whoever they turned out to be (services/prospectAllowance settle).
    billed: outcome?.unitsSpent ?? 0,
    ...(outcome && !outcome.error ? { nextCursor: outcome.nextCursor ?? null }
      : outcome?.errorReason === "invalid_params" ? { nextCursor: null } : {}),
    ...(outcome?.error
      ? { refused: outcome.held ? { skipped: outcome.error, nextAt: holdEnds } : { error: outcome.error } }
      : outcome?.held && result.collected.length === 0
        ? { refused: { skipped: outcome.note ?? "held by the vendor", nextAt: holdEnds } }
        : outcome?.held ? { restUntil: holdEnds } : {}),
  };
}

async function discoverViaApollo(
  campaign: Campaign,
  targeting: {
    titles: string[];
    industries: string[];
    geos: string[];
    keywords: string[];
    overrides: { employeeMin?: number; employeeMax?: number };
  },
  apPageState: ApolloPageState | null,
  /** Open slots this tick; rows past them cost later lookups for people nobody will mail (A32). */
  remaining: number,
): Promise<{ raw: Array<Record<string, unknown>>; nextAp: ApolloPageState | null }> {
  const cap = await getApolloDailyCap(campaign.workspaceId);
  const used = await apolloPulledToday(campaign.workspaceId);
  const headroom = cap - used;
  if (headroom <= 0) {
    await emitLog(campaign.workspaceId, campaign.id, "discovery", "warn",
      `Apollo skipped — daily record cap reached (${used}/${cap}). Raise it in Revenue Engine settings if you want more per day.`);
    return { raw: [], nextAp: null };
  }

  // Page rotation (2026-10-19): the request carried no page, so every tick
  // re-read page 1 of the same filters. A full page of APOLLO_PAGE_SIZE every
  // time keeps one query's page numbers meaning the same people; the record
  // cap trims what is kept below, not what is asked for.
  const filters = {
    titles: targeting.titles,
    locations: targeting.geos,
    keywords: targeting.keywords,
    employeeMin: targeting.overrides.employeeMin,
    employeeMax: targeting.overrides.employeeMax,
    perPage: APOLLO_PAGE_SIZE,
  };
  const apKey = apolloQueryKey(filters);
  const { page, relaxed } = currentApolloPage(apPageState, apKey);
  const res = await apolloSearchPeople(campaign.workspaceId, {
    ...filters,
    industries: targeting.industries,
    keywords: relaxed ? [] : targeting.keywords,
    page,
  }, "are.discovery");

  if (!res.ok) {
    // No key is a configuration CHOICE, not a failure (owner decision
    // 2026-08-24: CF runs without Apollo — QuickEnrich/LinkedIn supply
    // domains). A red error every tick for a deliberate absence trains
    // people to ignore the error level.
    const keyless = /No Apollo API key/i.test(res.error ?? "");
    await emitLog(campaign.workspaceId, campaign.id, "discovery", keyless ? "info" : "error",
      keyless
        ? "Apollo skipped — no API key configured for this workspace. Company domains come from QuickEnrich/LinkedIn instead."
        : `Apollo search failed: ${res.error}`);
    // A failed request says nothing about the page — hold the cursor.
    return { raw: [], nextAp: null };
  }
  // Apollo returns no emails on this path by design; the enrich phase finds
  // them from a LinkedIn URL, or from the full name and company domain. A row
  // with neither (api_search masks the last name and sends no domain or
  // LinkedIn URL) can only be rejected after enrichment, so it is not queued.
  const ready = res.prospects.filter(apolloEmailReady);
  // The daily cap, and this tick's open slots (A32: the whole page was kept
  // whatever the slots, and each extra row cost an enrichment lookup later).
  const kept = ready.slice(0, Math.max(0, Math.min(headroom, remaining)));
  // The cap or the slots cut this page short: stay on it, and the next
  // tick's dedup skips the people already kept.
  const keywordsDropped = res.keywordsDropped === true;
  const nextAp: ApolloPageState = kept.length < ready.length
    ? { key: apKey, page, ...(relaxed || keywordsDropped ? { relaxed: true } : {}) }
    : nextApolloPage(apPageState, apKey, {
      pageCount: res.pageCount ?? res.prospects.length,
      perPage: APOLLO_PAGE_SIZE,
      totalAvailable: res.totalAvailable,
      keywordsDropped,
    });
  const unusable = res.prospects.length - ready.length;
  const masked = res.prospects.filter((p) => !apolloEmailReady(p) && p.lastNameMasked).length;
  const withDomain = res.prospects.filter((p) => p.companyDomain).length;
  await emitLog(campaign.workspaceId, campaign.id, "discovery", unusable > 0 && kept.length === 0 ? "warn" : "info",
    `Apollo returned ${res.prospects.length} ${res.prospects.length === 1 ? "person" : "people"} (page ${page}${relaxed || keywordsDropped ? ", without keywords" : ""}, ${withDomain} with a company domain) from ${res.totalAvailable.toLocaleString()} matches; kept ${kept.length}.`
    + (unusable > 0
      ? ` ${unusable} not queued: no LinkedIn URL, and no full name with a company domain, so no email lookup can find them.`
        + (masked > 0 ? ` ${masked} have the last name hidden: Apollo's free API search masks it and sends no domain; the full record needs Apollo's paid enrichment, which Velocity does not call.` : "")
      : "")
    + (kept.length > 0 ? " Emails are resolved during enrichment — Apollo search never includes them." : ""));

  return { raw: kept.map((p) => ({ ...p })), nextAp };
}

/**
 * QuickEnrich discovery — their FREE contact-finder against the campaign's
 * titles/industries (geos only where they map cleanly to a country code).
 *
 * Discovery costs nothing by the endpoint's design: it returns people with
 * LinkedIn URLs and has_email FLAGS, never addresses. The credit is spent
 * later, per row, by the sweep's QuickEnrich lookup pass — only on delivery,
 * and Reoon-verified before anything is written. has_email rows are taken
 * first, so the daily pull headroom goes to the rows most likely to convert.
 * Measured basis for this source existing at all: ~85% enrichment hit rate on
 * this workspace's ICP, 2026-08-07.
 */
async function discoverViaQuickenrich(
  campaign: Campaign,
  targeting: { titles: string[]; industries: string[]; geos: string[] },
  qePageState: QuickenrichPageState | null,
  /** Open slots this tick; rows past them cost later lookups for people nobody will mail (A32). */
  remaining: number,
): Promise<{ raw: Array<Record<string, unknown>>; nextQe: QuickenrichPageState | null }> {
  // Owner decisions 2026-10-18: QuickEnrich's only exact place filter is
  // country, so a campaign aimed at places it cannot apply goes without it —
  // searching anyway filled a VA/MD/NC county campaign's queue with people
  // from other states, and each one cost an email lookup. A broad US region
  // ("Northeast") searches the US; a campaign aimed only at states searches
  // them by the person's LinkedIn area and checks each person below
  // (quickenrichGeoCoverage, quickenrichPlaceCheck).
  const { unfilterableGeos, states } = quickenrichGeoCoverage(targeting.geos);
  if (unfilterableGeos.length > 0) {
    await emitLog(campaign.workspaceId, campaign.id, "discovery", "warn",
      `QuickEnrich skipped — it can search by country, or by state when every place is a state, and this campaign's places include ${unfilterableGeos.join(", ")}. `
      + `Searching without them would find people outside the campaign's places. Sources that filter by state or city still run.`);
    return { raw: [], nextQe: null };
  }

  const apiKey = await getQuickEnrichKey(campaign.workspaceId);
  if (!apiKey) {
    await emitLog(campaign.workspaceId, campaign.id, "discovery", "warn",
      "QuickEnrich skipped — no API key configured (Settings → Data sources).");
    return { raw: [], nextQe: null };
  }

  const cap = await getQuickenrichDailyPullCap(campaign.workspaceId);
  const used = await quickenrichPulledToday(campaign.workspaceId);
  const headroom = cap - used;
  if (headroom <= 0) {
    await emitLog(campaign.workspaceId, campaign.id, "discovery", "warn",
      `QuickEnrich skipped — daily pull cap reached (${used}/${cap}). Raise it in Settings → Data sources if you want more per day.`);
    return { raw: [], nextQe: null };
  }

  // Industries must be validated against their controlled vocabulary — one
  // unrecognised value 422s the entire request (observed live 2026-08-24,
  // which made this source contribute zero for days). Lookup unavailable →
  // industries are omitted, titles still search.
  const allowedIndustries = targeting.industries.length > 0
    ? await getQuickenrichIndustries(apiKey)
    : null;
  const { body, unmappedGeos, unmappedIndustries, industryLookupUnavailable } =
    buildQuickenrichFilters(targeting, allowedIndustries);
  if (!body) {
    await emitLog(campaign.workspaceId, campaign.id, "discovery", "warn",
      "QuickEnrich skipped — no target titles, and no industries that map to QuickEnrich's vocabulary (refusing to search their entire database).");
    return { raw: [], nextQe: null };
  }

  // A state campaign: the states' country, and the states as the person's area.
  if (states.length > 0) {
    body.country_code = { include: Array.from(new Set(states.map((s) => s.country))) };
    body.locality = { include: states.map((s) => s.name) };
  }

  // Page rotation: the builder's body says page 1; the persisted cursor says
  // where this QUERY actually is. Keyed on the filters actually sent, so a
  // retargeted campaign (or a vocabulary change altering the mapped
  // industries) starts back at page 1. locality and per_page join the key
  // only when sent, so every other campaign keeps its cursor.
  const keyOf = (b: Record<string, unknown>) => {
    const parts: unknown[] = [b.title ?? null, b.industry_linkedin ?? null, b.country_code ?? null];
    if (b.locality) parts.push(b.locality);
    if (b.per_page) parts.push(b.per_page);
    return createHash("sha1").update(JSON.stringify(parts)).digest("hex").slice(0, 16);
  };
  let qeKey = keyOf(body);
  body.page = currentQuickenrichPage(qePageState, qeKey);

  const qeMeter = { workspaceId: campaign.workspaceId, feature: "are.discovery" };
  let res = await quickenrichContactFinder(apiKey, body, qeMeter);
  // `locality` is free text and their docs do not say how it matches. When
  // the first page by area finds nobody, search the states' country instead
  // and let the check below keep the people inside them (100 a page, since
  // most are not).
  let byArea = states.length > 0;
  if (byArea && res.ok && res.people.length === 0 && body.page === 1) {
    delete body.locality;
    body.per_page = 100;
    byArea = false;
    qeKey = keyOf(body);
    body.page = currentQuickenrichPage(qePageState, qeKey);
    res = await quickenrichContactFinder(apiKey, body, qeMeter);
  }
  if (!res.ok) {
    await emitLog(campaign.workspaceId, campaign.id, "discovery", "error",
      `QuickEnrich search failed: ${res.error}`);
    // A failed request says nothing about the page's contents — hold the
    // cursor where it was rather than advancing past people we never saw.
    return { raw: [], nextQe: null };
  }
  // A state campaign keeps only the people whose LinkedIn area puts them in
  // one of its states: nobody else reaches the queue or the paid lookup.
  let found = res.people;
  let placeNote = "";
  if (states.length > 0) {
    const verdicts = res.people.map((p) => quickenrichPlaceCheck(p.locality, states));
    found = res.people.filter((_, i) => verdicts[i] === "inside");
    const elsewhere = verdicts.filter((v) => v === "elsewhere").length;
    const unknown = verdicts.filter((v) => v === "unknown").length;
    placeNote = ` Searched ${states.map((s) => s.name).join(", ")} ${byArea ? "by the person's LinkedIn area" : "by country (the area search found nobody)"}: `
      + `${found.length} inside, ${elsewhere} elsewhere, ${unknown} with no state in their area; only those inside are kept.`;
  }

  // has_email first: those rows are the ones the paid lookup will convert, so
  // they get the pull headroom before the maybes.
  const ranked = [...found].sort((a, b) => Number(b.hasEmail) - Number(a.hasEmail));
  // The daily cap, and this tick's open slots (A32).
  const kept = ranked.slice(0, Math.max(0, Math.min(headroom, remaining)));
  const withEmailFlag = kept.filter((p) => p.hasEmail).length;
  // Cut short: stay on this page; the next tick's dedup skips who was kept.
  const nextQe: QuickenrichPageState = kept.length < ranked.length
    ? { key: qeKey, page: Number(body.page) || 1 }
    : nextQuickenrichPage(qePageState, qeKey, res.people.length);

  await emitLog(campaign.workspaceId, campaign.id, "discovery", "info",
    `QuickEnrich returned ${res.people.length} people (page ${body.page}, kept ${kept.length}, ${withEmailFlag} flagged has_email). `
    + `Emails are resolved during enrichment — discovery is free and never includes them.`
    + placeNote
    + (unmappedGeos.length > 0 && states.length === 0
      ? ` Geo filters not sent (no clean country mapping): ${unmappedGeos.join(", ")}.`
      : "")
    + (unmappedIndustries.length > 0
      ? (industryLookupUnavailable
        ? ` Industry filters not sent — their vocabulary lookup was unavailable: ${unmappedIndustries.join(", ")}.`
        : ` Industry filters dropped (not in QuickEnrich's vocabulary): ${unmappedIndustries.join(", ")}.`)
      : ""));

  return {
    raw: kept.map((p) => ({
      firstName: p.firstName,
      lastName: p.lastName,
      title: p.title,
      linkedinUrl: p.linkedinUrl,
      companyName: p.companyName,
      companyDomain: p.companyDomain,
      // Checked to be inside the campaign's states, so it is kept on the row.
      ...(states.length > 0 ? { geography: p.locality } : {}),
    })),
    nextQe,
  };
}

/**
 * The CRM people whose title is one of these, in either word order. LIKE reads
 * inside words: "%IT Director%" is also every "Audit Director". So the other
 * wordings must begin a word in SQL, where the page is limited, and `fits`
 * reads the row again for the end of it ("Director of Item Control").
 */
export function crmTitleMatch(titles: string[]) {
  const typed = titles.map((t) => t.toLowerCase());
  const others = titleSpellings(titles).filter((t) => !titles.includes(t));
  return {
    where: (col: AnyMySqlColumn) => or(...titles.map((t) => like(col, `%${t}%`)), ...others.flatMap((t) => [like(col, `${t}%`), like(col, `% ${t}%`)])),
    fits: (title: string | null) =>
      typed.some((t) => (title ?? "").toLowerCase().includes(t)) || titleMatchLength(title ?? "", others) > 0,
  };
}

/**
 * Internal CRM discovery — seeds a campaign from people the workspace ALREADY
 * has, instead of only hunting strangers.
 *
 * This source was offered in the wizard for a long time but never implemented:
 * runDiscovery had no 'internal' branch, so ticking "Internal CRM" silently
 * did nothing. The prospect_queue enum already carried internal_contact and
 * internal_lead, so the data model was waiting for it.
 *
 * Matching is deliberately conservative — title LIKE against the campaign's
 * target titles. Contacts and leads are already-known people, so a loose match
 * would flood the queue with the entire CRM. With no target titles configured
 * we return nothing rather than everything, since "every contact you have" is
 * never a sensible campaign audience.
 *
 * Converted and unqualified leads are excluded: they're respectively already
 * customers and already rejected.
 */
async function discoverViaInternalCrm(
  campaign: Campaign,
  titles: string[],
  business: ExistingBusiness,
  limit = 50,
): Promise<Array<Record<string, unknown>>> {
  const db = await getDb();
  if (!db) return [];

  const wanted = titles.map((t) => t.trim()).filter(Boolean).slice(0, 12);
  if (wanted.length === 0) {
    console.warn(
      `[AreEngine] campaign ${campaign.id} — internal CRM source skipped: no target titles configured (refusing to enqueue the entire CRM)`,
    );
    return [];
  }

  const title = crmTitleMatch(wanted);

  const out: Array<Record<string, unknown>> = [];

  /**
   * Customers, and people in a deal still open, are not prospects (audit
   * 2026-10-20, A77): the CRM source handed them to a cold sequence. Their
   * accounts — a customer record, or an opportunity on a stage that is not
   * won or lost (the workspace's own pipeline flags) — and every contact
   * named on an open deal are left out in SQL, so the page is not spent on them.
   * The run asks the same of every source's finds since 2026-12-25; the list is
   * the run's own (services/are/existingBusiness).
   */
  const excludedAccounts = Array.from(business.accounts.keys());
  const excludedContacts = Array.from(business.contacts);
  const excludedDomains = Array.from(business.domains.keys());

  try {
    const contactRows = await db
      .select({
        firstName: contacts.firstName,
        lastName: contacts.lastName,
        title: contacts.title,
        email: contacts.email,
        phone: contacts.phone,
        linkedinUrl: contacts.linkedinUrl,
        city: contacts.city,
        companyName: contacts.companyName,
        companyDomain: contacts.companyDomain,
      })
      .from(contacts)
      .where(
        and(
          eq(contacts.workspaceId, campaign.workspaceId),
          title.where(contacts.title),
          excludedAccounts.length > 0 ? or(isNull(contacts.accountId), notInArray(contacts.accountId, excludedAccounts)) : undefined,
          excludedContacts.length > 0 ? notInArray(contacts.id, excludedContacts) : undefined,
          excludedDomains.length > 0 ? or(isNull(contacts.companyDomain), notInArray(contacts.companyDomain, excludedDomains)) : undefined,
          // Both discards below used to happen AFTER this LIMIT, which is how
          // this source could return its full 50 and contribute nothing —
          // every tick, forever, with thousands of usable contacts behind the
          // window. A LIMIT must be applied to the set the caller can use.
          //
          // (1) Un-actionable: no email AND no company. Discarded by the loop.
          //     This workspace had 1,500+ such rows, so they alone could fill
          //     the page.
          or(
            and(isNotNull(contacts.email), ne(contacts.email, "")),
            and(isNotNull(contacts.companyDomain), ne(contacts.companyDomain, "")),
            and(isNotNull(contacts.companyName), ne(contacts.companyName, "")),
          ),
          // (2) Already queued. Discarded further downstream by the
          //     queueIdentity claim, so it is invisible from in here — but it
          //     spends a slot just the same, and in a mature workspace it is
          //     the LARGER population of the two. Matched on email only: the
          //     claim vocabulary is richer than this (name+company, LinkedIn),
          //     so this narrows the waste rather than eliminating it, and the
          //     claim stays the authority on exclusivity.
          or(
            isNull(contacts.email),
            eq(contacts.email, ""),
            notExists(
              db
                .select({ one: sql`1` })
                .from(prospectQueue)
                .where(and(
                  eq(prospectQueue.workspaceId, campaign.workspaceId),
                  eq(prospectQueue.email, contacts.email),
                )),
            ),
          ),
        ),
      )
      // Newest contacts first. Any stable order beats none, and a CRM's
      // recent additions are the rows least likely to have been queued
      // already — which is the waste this page cannot see.
      .orderBy(desc(contacts.id))
      .limit(limit);

    for (const c of contactRows) {
      // Belt-and-braces: the WHERE above owns this now. Kept because the
      // predicate here is the readable statement of what "actionable" means
      // and the SQL is a translation of it.
      if ((!c.email && !c.companyDomain && !c.companyName) || !title.fits(c.title)) continue;
      out.push({
        firstName: c.firstName,
        lastName: c.lastName,
        title: c.title,
        email: c.email,
        phone: c.phone,
        linkedinUrl: c.linkedinUrl,
        companyName: c.companyName,
        companyDomain: c.companyDomain,
        geography: c.city,
        sourceUrl: "",
        __queueSourceType: "internal_contact",
      });
    }
  } catch (e) {
    console.error(`[AreEngine] internal CRM contact scan failed for campaign ${campaign.id}:`, e);
  }

  try {
    const remaining = Math.max(limit - out.length, 0);
    if (remaining > 0) {
      const leadRows = await db
        .select({
          firstName: leads.firstName,
          lastName: leads.lastName,
          title: leads.title,
          email: leads.email,
          phone: leads.phone,
          company: leads.company,
        })
        .from(leads)
        .where(
          and(
            eq(leads.workspaceId, campaign.workspaceId),
            notInArray(leads.status, ["converted", "unqualified"]),
            title.where(leads.title),
          ),
        )
        // The loop below discards next to nothing (a title that only begins the
        // same), so this page was never starved the way the contact one was —
        // but an unordered LIMIT still means an arbitrary slice, so which leads
        // a campaign sources is a coin flip.
        // (It CAN still spend slots on already-queued leads; that waste is
        // invisible from here and is not addressed.)
        .orderBy(desc(leads.id))
        .limit(remaining);

      for (const l of leadRows) {
        if (!title.fits(l.title)) continue;
        out.push({
          firstName: l.firstName,
          lastName: l.lastName,
          title: l.title,
          email: l.email,
          phone: l.phone,
          companyName: l.company,
          companyDomain: "",
          geography: "",
          sourceUrl: "",
          __queueSourceType: "internal_lead",
        });
      }
    }
  } catch (e) {
    console.error(`[AreEngine] internal CRM lead scan failed for campaign ${campaign.id}:`, e);
  }

  return out;
}

/**
 * Real LinkedIn discovery for ARE — picks a bridged LinkedIn account from
 * the workspace pool (most headroom first) and runs Unipile's classic
 * people-search, then normalises the raw hits into the prospect-queue shape
 * (same shape the LLM scrapers return so saveScrapeJobAndQueue handles both).
 * Returns [] on any error so the engine can fall through to the next source.
 */
/** Where LinkedIn discovery is: the title it walks, and the next page's cursor (null: start the next title). */
type LinkedInPageState = { title: string; cursor: string | null };

/**
 * Which title to search and from where (audit 2026-10-20, A77). The search got
 * the whole slice — title, industry, place and size — folded into keywords,
 * which LinkedIn matches word by word across a profile, and asked for page 1
 * every time. Now it searches one target title, walks it page by page with
 * the cursor Unipile returns, then moves to the next title. The place and
 * the industry are still judged, after, by the territory check and the score.
 * With no target titles it searches the slice, as before.
 */
export function nextLinkedInSearch(titles: string[], sliceQuery: string, state: LinkedInPageState | null): { keywords: string; cursor?: string; title: string | null } {
  const list = titles.map((t) => t.trim()).filter(Boolean);
  if (list.length === 0) return { keywords: sliceQuery, title: null };
  if (state?.cursor && list.includes(state.title)) return { keywords: state.title, cursor: state.cursor, title: state.title };
  const at = state ? list.indexOf(state.title) : -1;
  const title = list[(at + 1) % list.length];
  return { keywords: title, title };
}

async function discoverViaLinkedIn(
  campaign: Campaign,
  titles: string[],
  sliceQuery: string,
  state: LinkedInPageState | null,
): Promise<{ raw: Array<Record<string, unknown>>; next: LinkedInPageState | null | undefined }> {
  const ask = nextLinkedInSearch(titles, sliceQuery, state);
  const keywords = ask.keywords;
  // Asked for a title and failed: forget the cursor, so a page that failed is
  // not asked for again; the next run moves on.
  const failedState = ask.title ? { title: ask.title, cursor: null } : undefined;
  try {
    const accounts = await listUsableAccounts({
      workspaceId: campaign.workspaceId,
      userId: campaign.ownerUserId ?? 0,
      isAdmin: true, // engine runs without a user; pull from the whole workspace pool
    });
    if (accounts.length === 0) {
      console.warn(
        `[AreEngine] campaign ${campaign.id} — no bridged LinkedIn account in workspace ${campaign.workspaceId}, LinkedIn discovery skipped`,
      );
      await emitLog(campaign.workspaceId, campaign.id, "discovery", "warn",
        "LinkedIn source skipped — no bridged LinkedIn account in this workspace. Connect one in Settings › Social accounts or disable the LinkedIn source on this campaign.");
      return { raw: [], next: undefined };
    }
    /**
     * The account policy every invite, message and lookup obeys (migration
     * 0167). This search never asked it — and fell back to an account with no
     * headroom at all — so the Paused switch on LinkedIn Limits did not stop
     * the engine searching, no cap bounded it, and the ledger never saw it. A
     * search is the action LinkedIn pauses search over. Pool order is most
     * headroom first; the first account the policy allows runs the search.
     */
    const pick = await pickAccountForAction({
      workspaceId: campaign.workspaceId,
      candidates: accounts.map((a) => a.unipileAccountId),
      kind: "search",
    });
    if (!pick.unipileAccountId) {
      // Pacing is a retry-next-tick condition; anything else earns a warning.
      await emitLog(campaign.workspaceId, campaign.id, "discovery", pick.verdict?.reason === "spacing" ? "info" : "warn",
        `LinkedIn source skipped — ${pick.verdict?.message ?? "held by LinkedIn limits."} Adjust under Settings › LinkedIn limits.`);
      return { raw: [], next: undefined };
    }
    const acct = pick.unipileAccountId;
    // 25 is the Unipile wrapper's per-call max (searchLinkedInPeople clamps
    // there). ONE call per run, as before: paging asks for the next page of
    // the same title instead of page 1 again, so it spends no more of the
    // daily search budget than the one search it replaces (A77).
    const { items, cursor } = await searchLinkedInPeople(acct, {
      keywords,
      limit: 25,
      ...(ask.cursor ? { cursor: ask.cursor } : {}),
    });
    const next: LinkedInPageState | undefined = ask.title ? { title: ask.title, cursor: cursor || null } : undefined;
    // Recorded AFTER the vendor call: a refused or failed search is not
    // activity LinkedIn saw.
    await recordLinkedInAction({
      workspaceId: campaign.workspaceId,
      unipileAccountId: acct,
      kind: "search",
      source: "are_engine",
      targetIdentifier: keywords,
    });
    const raw = items
      .map((h: UnipileLinkedInSearchHit) => {
        // LinkedIn display names routinely carry credential suffixes
        // ("Rachele Thomas, BSN, RN, CDAL"). Strip BEFORE splitting,
        // otherwise the last-space split turns credentials into surnames
        // (lastName "CDAL", "Belt", …). Shared stripper: unlike the old
        // first-comma cut it also survives "Doe, Jane" and keeps ", Jr.".
        const stripCreds = (s: string) => stripNameCredentials(s) ?? "";
        let firstName = stripCreds(h.first_name ?? "");
        let lastName = stripCreds(h.last_name ?? "");
        const fullName = stripCreds((h.name ?? `${firstName} ${lastName}`).trim());
        if (!firstName && !lastName && fullName) {
          const sp = fullName.lastIndexOf(" ");
          firstName = sp === -1 ? fullName : fullName.slice(0, sp);
          lastName = sp === -1 ? "" : fullName.slice(sp + 1);
        }
        const c = h.current_company ?? h.company;
        const company = !c ? "" : typeof c === "string" ? c : (c.name ?? "");
        const linkedinUrl =
          h.public_profile_url ??
          h.profile_url ??
          (h.public_identifier
            ? `https://www.linkedin.com/in/${h.public_identifier}`
            : "");
        return {
          firstName,
          lastName,
          title: h.headline ?? h.title ?? "",
          companyName: company,
          linkedinUrl,
          sourceUrl: linkedinUrl,
          geography: h.location ?? "",
          industry: h.industry ?? "",
        } as Record<string, unknown>;
      })
      .filter((p) => String(p.firstName).length > 0);
    return { raw, next };
  } catch (e) {
    console.error(`[AreEngine] LinkedIn discovery for campaign ${campaign.id} failed:`, e);
    return { raw: [], next: failedState };
  }
}
