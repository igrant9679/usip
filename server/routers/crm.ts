import { TRPCError } from "@trpc/server";
import { and, desc, eq, gte, inArray, isNull, isNotNull, like, lt, lte, ne, notInArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { invokeLLM } from "../_core/llm";
import {
  accounts,
  activities,
  contacts,
  crmNotes,
  crmPipelines,
  crmPipelineStages,
  crmTerritoryRules,
  customers,
  dealLineItems,
  dealStageSteps,
  emailDrafts,
  leads,
  opportunities,
  opportunityContactRoles,
  opportunityStageHistory,
  products,
  prospects,
  tasks,
  enrollments,
  sequences,
  territories,
  users,
  workspaceMembers,
  workspaceSettings,
  proposals,
  qbrs,
  supportTickets,
  contractAmendments,
  quotes,
  quoteLineItems,
  opportunityIntelligence,
  stageApprovals,
  pipelineAlerts,
  contactAccountLinks,
  opportunityForecastChanges,
  areCampaigns,
  audienceSegments,
  chatAgents,
  emailTemplates,
  forms,
  icpProfiles,
  knowledgeDocuments,
  knowledgeFacts,
  landingPages,
  recordLists,
} from "../../drizzle/schema";
import { isAdminRole } from "@shared/roleRank";
import { recordAudit } from "../audit";
import { letGoOf } from "../services/recordGone";
import { checkPermission, getDb } from "../db";
import { createEmailAdapter } from "../emailAdapter";
import { linkEmailLogToDraft } from "../services/email/logSend";
import { insertIdOf } from "../_core/insertId";
import { router } from "../_core/trpc";
import { adminWsProcedure, managerProcedure, rankOf, repProcedure, ROLE_RANK, workspaceProcedure } from "../_core/workspace";
import { FORECAST_CATEGORIES } from "@shared/forecastCategory";
import { activeOwnerOrNull } from "../_core/activeMembers";
import { assertInWorkspace, assertOwnerInWorkspace, assertRecordInWorkspace, assertRowInWorkspace } from "../services/foreignIds";
import { seesSequence } from "../services/sequenceSight";
import { closedStageKeys, invalidateStageIndex, openingStageFor, resolvedStageFor, stageIndexFor, stageResolver } from "../_core/stageSemantics";
import { makeUnsubscribeUrl, unsubscribeHeaders } from "../unsubscribe";
import { describeSuppression, findSuppression, leadLinkedinUrl, personIdForLead } from "../services/suppression";
import { markedDeparted } from "../services/personStanding";
import { carryCorrectedAddress, carryCorrectedDetails } from "../services/addressFollow";
import { trackingChoice } from "../services/email/trackingChoice";
import { withOpenImage } from "../services/email/openImage";
import { notifyIfEnabled, notifyLeadRouted } from "../services/policyNotify";
import { assertSendAllowed } from "../sendLimits";
import {
  boardDealsWhere, changeOpportunityStage, moveDealsOffStage, moveDealsToPipeline, rekeyStageDeals, restampStageDeals,
  stageDatesForNewDeal,
} from "../services/stageChange";
import { normalizeCalendarDate } from "@shared/calendarDate";
import {
  addMonths, CLOSE_RANGES, closeDateIn, closedIn, closeMonthKey, closeRangeBounds, currentRanges, dollars, inRange, instantMonthKey, loadMetricDeals,
  monthKey, monthToDateRanges, openTotals, zonedYmd, type CloseRange, type Range,
} from "../services/dealMetrics";
import { leadCounts } from "../services/activityMetrics";
import { getWorkspaceTimezone } from "../services/workspaceTimezone";
import { getRevenueSettings } from "../services/workspaceRevenue";
import { buildForecastCall, FORECAST_PERIODS, recordForecastChange } from "../services/forecastCall";
import { describeWriteError, isDuplicateKeyError } from "../services/dbWriteError";
import { appBaseUrl as publicAppOrigin } from "../appUrl";
// One arithmetic rule for line-item money, shared with quotes. See
// shared/quoteTotals.ts — a deal line and a quote line do the same sum.
import { centsToDecimal, computeQuoteTotals, toCents } from "@shared/quoteTotals";
import { escapeHtml as sharedEscapeHtml } from "@shared/escapeHtml";
import { isHtmlBody, htmlBodyToText } from "@shared/emailBody";
import { printableName } from "@shared/fieldHygiene";
import { renderMergeFields, resolveBookingUrl, scrubForSend } from "../mergeVars";
import { carryCompanyEdit, followLeadsCompany } from "../services/company/associationService";
import { businessDomainFromEmail, normalizedAccountFields } from "../services/company/normalize";
import { companyHere, emailTyped, isItsSite, typedByHand, websiteTyped } from "../services/addedByHand";
import { accountMatchesForLead, findContactByEmail } from "../services/crmMatching";
import { applyTerritoryRules } from "../services/companyRouting";
import { companyPlace } from "@shared/places";
import { noteAmountChange } from "./pipelineAlerts";
import { mailboxForPerson } from "../services/mailboxChoice";
import { readableMentions } from "@shared/mentions";
import { icpLabels } from "@shared/icpShape";
import { MAX_PRODUCT_LINKS, PRODUCT_KINDS, productLinksOf } from "@shared/productProfile";
import { activeIcp } from "../services/are/icpFor";
import { skuFor, typedLinks, webAddress } from "../services/productProfile";
import { productResults } from "../services/productResults";
import { cleanSteps, MAX_GOAL, MAX_STEP, storedSteps, SUGGESTED_GUIDE } from "@shared/stageGuide";
import { markStep, stageGuide, stepsDone } from "../services/stageGuide";
import { assertOutboundNotPaused } from "../services/outboundPause";
import { addVisitorIdsToEmail } from "../services/visitorLinks";
import { putOnDeal, putOnDealQuietly } from "../services/dealPeople";
import { stopCampaignsFor } from "../services/are/businessBegins";
import { withContact, withPerson } from "../services/dealWith";
import { creditTheCampaign } from "../services/meetingDeals";
import { dealIsAbout } from "../services/dealProduct";
import { dealsOfPerson, NO_DEALS, openDealsAt } from "../services/pageDeals";
import { leadsBehind } from "../services/enquiries";
import { LEAD_GRADES, LEAD_LIST_COLUMNS, LEAD_ORDER, LEAD_STATUSES, leadWhere, searchLeads } from "../services/leadSearch";
import { affectedRowsOf } from "../_core/claim";

/** The ONE public origin — see server/appUrl.ts. */
const getAppBaseUrl = publicAppOrigin;

function unsubscribeFooterHtml(unsubscribeUrl: string): string {
  return `<p style="margin:32px 0 0;color:#9ca3af;font-size:11px;text-align:center;line-height:1.5">
    Don't want these emails? <a href="${unsubscribeUrl}" style="color:#9ca3af;text-decoration:underline">Unsubscribe</a>
  </p>`;
}

function unsubscribeFooterText(unsubscribeUrl: string): string {
  return `\n\n—\nUnsubscribe: ${unsubscribeUrl}`;
}

/** Minimal HTML-escaper for wrapping plain-text bodies into a simple HTML mail. */
// One escaper for the whole codebase — @shared/escapeHtml. Five copies existed
// and two of them did not escape `"`; the weakest was the one interpolating
// into HTML attributes. escapeHtmlWithLinks below still layers link handling
// on top of it.
const escapeHtml = sharedEscapeHtml;

/**
 * Escape HTML, then turn URLs into proper <a href> anchors.
 *
 * Two link forms are recognized, in order:
 *   1. Markdown: [readable text](https://url) — preferred for AI output,
 *      lets the recipient see "case study" instead of a long URL
 *   2. Bare http(s) URLs — auto-linked with the URL itself as the label
 *
 * Important for Unipile click tracking: the provider rewrites the href
 * of every <a> tag at send time into a tracked redirect. Plain-text
 * URLs (auto-linked by the email client at display time) bypass that
 * rewrite, so a click never fires the email_tracking webhook.
 */
function escapeHtmlWithLinks(s: string): string {
  // Stash markdown links first so the bare-URL pass doesn't double-process
  // the URL portion inside them. We replace each [label](url) with a
  // sentinel, escape the rest of the string, then restore as anchors.
  const placeholders: Array<{ label: string; url: string }> = [];
  const mdRe = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;
  const withSentinels = s.replace(mdRe, (_m, label: string, url: string) => {
    const i = placeholders.length;
    placeholders.push({ label, url });
    return `@MD${i}@`;
  });

  let escaped = escapeHtml(withSentinels);

  // Pass 1: auto-anchor bare URLs. Must run BEFORE restoring markdown
  // sentinels so the bare-URL regex doesn't match the URL inside an
  // inserted anchor's href and produce nested <a> tags.
  const urlRe = /(https?:\/\/[^\s<>"']+)/g;
  escaped = escaped.replace(urlRe, (raw) => {
    let url = raw;
    let trailing = "";
    while (/[.,;:)\]!?]$/.test(url)) {
      trailing = url.slice(-1) + trailing;
      url = url.slice(0, -1);
    }
    return `<a href="${url}" style="color:#2563eb;text-decoration:underline">${url}</a>${trailing}`;
  });

  // Pass 2: restore markdown sentinels as proper anchors. Both label
  // and url get HTML-escaped on the way out for safety.
  return escaped.replace(/@MD(\d+)@/g, (_m, idxStr: string) => {
    const p = placeholders[Number(idxStr)];
    if (!p) return _m;
    return `<a href="${escapeHtml(p.url)}" style="color:#2563eb;text-decoration:underline">${escapeHtml(p.label)}</a>`;
  });
}

/**
 * One merge-field renderer — `renderMergeFields` from ../mergeVars.
 *
 * This file and routers/sequences.ts each carried a byte-identical private
 * copy, and both matched keys by a rule that the mergeVars implementation on
 * the draft/bulk send path did not share. Four substitution implementations,
 * three different answers to "does {{first_name}} resolve?".
 */

/* ──────────────────────────────────────────────────────────────────────── */

/** Remove the records owned by the given accounts so deleting an account
 *  doesn't leave orphans pointing at a now-missing account. Covers three
 *  branches and their hard (NOT NULL) dependents, each deleted child-first:
 *   - customers → QBRs, support tickets, contract amendments
 *   - opportunities → contact roles, line items, quotes (+ quote line items),
 *     stage history, intelligence, stage approvals, pipeline alerts
 *   - contacts → opportunity contact roles, enrichment history + jobs
 *  Nullable soft-links (proposals, enrollments, prospects.linkedContactId,
 *  …) are left intact — they render gracefully when their target is gone.
 *  Scoped to the workspace; child deletes are bounded by parent ids that were
 *  themselves workspace-scoped. Returns the contacts and deals it removed: the
 *  audit entry is the only copy of them, and letGoOf asks for them. */
async function cascadeDeleteAccountDependents(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  workspaceId: number,
  accountIds: number[],
): Promise<{ contacts: Array<typeof contacts.$inferSelect>; opportunities: Array<typeof opportunities.$inferSelect> }> {
  const gone = { contacts: [] as Array<typeof contacts.$inferSelect>, opportunities: [] as Array<typeof opportunities.$inferSelect> };
  if (accountIds.length === 0) return gone;

  // ── Customers + customer-success dependents ──────────────────────────────
  const custRows = await db
    .select({ id: customers.id })
    .from(customers)
    .where(and(eq(customers.workspaceId, workspaceId), inArray(customers.accountId, accountIds)));
  const customerIds = custRows.map((c) => c.id);
  if (customerIds.length > 0) {
    await db.delete(qbrs).where(and(eq(qbrs.workspaceId, workspaceId), inArray(qbrs.customerId, customerIds)));
    await db.delete(supportTickets).where(and(eq(supportTickets.workspaceId, workspaceId), inArray(supportTickets.customerId, customerIds)));
    await db.delete(contractAmendments).where(and(eq(contractAmendments.workspaceId, workspaceId), inArray(contractAmendments.customerId, customerIds)));
    await db.delete(customers).where(and(eq(customers.workspaceId, workspaceId), inArray(customers.id, customerIds)));
  }

  // ── Opportunities + dependents ───────────────────────────────────────────
  gone.opportunities = await db
    .select()
    .from(opportunities)
    .where(and(eq(opportunities.workspaceId, workspaceId), inArray(opportunities.accountId, accountIds)));
  const oppIds = gone.opportunities.map((o) => o.id);
  if (oppIds.length > 0) {
    await cascadeDeleteOpportunityDependents(db, workspaceId, oppIds);
    await db.delete(opportunities).where(and(eq(opportunities.workspaceId, workspaceId), inArray(opportunities.id, oppIds)));
  }

  // ── Contacts + dependents ────────────────────────────────────────────────
  gone.contacts = await db
    .select()
    .from(contacts)
    .where(and(eq(contacts.workspaceId, workspaceId), inArray(contacts.accountId, accountIds)));
  const contactIds = gone.contacts.map((c) => c.id);
  if (contactIds.length > 0) {
    await db.delete(opportunityContactRoles).where(inArray(opportunityContactRoles.contactId, contactIds));
    // (Clodura execution tables removed 2026-08-11 — nothing to cascade.)
    await db.delete(contacts).where(and(eq(contacts.workspaceId, workspaceId), inArray(contacts.id, contactIds)));
    // As contacts.delete does (R33): no People row keeps pointing at one that is gone.
    await db.update(prospects).set({ linkedContactId: null }).where(and(eq(prospects.workspaceId, workspaceId), inArray(prospects.linkedContactId, contactIds)));
  }
  return gone;
}

/** The ids behind what cascadeDeleteAccountDependents removed, as letGoOf asks for them. */
const idsGoneWith = (accountIds: number[], gone: { contacts: Array<{ id: number }>; opportunities: Array<{ id: number }> }) =>
  ({ account: accountIds, contact: gone.contacts.map((c) => c.id), opportunity: gone.opportunities.map((o) => o.id) });

/**
 * The rows that belong to the given deals and mean nothing without them:
 * quotes (+ their lines), line items, contact roles, stage history and steps, AI
 * intelligence, stage approvals and pipeline alerts. `oppIds` must already be
 * this workspace's; every delete is also scoped by workspace where the table
 * has the column. Proposals and activities are soft links and stay; open tasks
 * are cancelled by the caller (services/recordGone.ts).
 */
async function cascadeDeleteOpportunityDependents(
  db: Pick<NonNullable<Awaited<ReturnType<typeof getDb>>>, "select" | "delete">,
  workspaceId: number,
  oppIds: number[],
): Promise<void> {
  if (oppIds.length === 0) return;
  const quoteRows = await db
    .select({ id: quotes.id })
    .from(quotes)
    .where(and(eq(quotes.workspaceId, workspaceId), inArray(quotes.opportunityId, oppIds)));
  const quoteIds = quoteRows.map((q) => q.id);
  if (quoteIds.length > 0) {
    await db.delete(quoteLineItems).where(inArray(quoteLineItems.quoteId, quoteIds));
    await db.delete(quotes).where(and(eq(quotes.workspaceId, workspaceId), inArray(quotes.id, quoteIds)));
  }
  await db.delete(dealLineItems).where(and(eq(dealLineItems.workspaceId, workspaceId), inArray(dealLineItems.opportunityId, oppIds)));
  await db.delete(opportunityContactRoles).where(and(eq(opportunityContactRoles.workspaceId, workspaceId), inArray(opportunityContactRoles.opportunityId, oppIds)));
  await db.delete(opportunityStageHistory).where(and(eq(opportunityStageHistory.workspaceId, workspaceId), inArray(opportunityStageHistory.opportunityId, oppIds)));
  await db.delete(dealStageSteps).where(and(eq(dealStageSteps.workspaceId, workspaceId), inArray(dealStageSteps.opportunityId, oppIds)));
  await db.delete(opportunityIntelligence).where(and(eq(opportunityIntelligence.workspaceId, workspaceId), inArray(opportunityIntelligence.opportunityId, oppIds)));
  await db.delete(stageApprovals).where(and(eq(stageApprovals.workspaceId, workspaceId), inArray(stageApprovals.opportunityId, oppIds)));
  await db.delete(pipelineAlerts).where(and(eq(pipelineAlerts.workspaceId, workspaceId), inArray(pipelineAlerts.opportunityId, oppIds)));
  // Its forecast-category history goes with its stage history (F29).
  await db.delete(opportunityForecastChanges).where(and(eq(opportunityForecastChanges.workspaceId, workspaceId), inArray(opportunityForecastChanges.opportunityId, oppIds)));
}

/* ──────────────────────────────────────────────────────────────────────── */
/* What an update may change                                                */
/* ──────────────────────────────────────────────────────────────────────── */

/**
 * 🔴 EXPLICIT PATCH SCHEMAS (audit 2026-10-20, C7). Every update below took
 * `patch: z.record(any)` and passed it to `.set()`. The WHERE was scoped to
 * the caller's workspace, so the row edited was always theirs — but the patch
 * itself could say `{ workspaceId: 4 }` and move the record into another
 * tenant, or rewrite `id`, or point `ownerUserId` / `accountId` /
 * `territoryId` at another tenant's rows.
 *
 * Each schema lists the fields a person may edit, typed and sized to the
 * column. `.strict()`: an unknown key is an error that names it, not a field
 * silently dropped while the save reports success. Ids that survive the
 * schema are checked against the workspace (services/foreignIds.ts).
 * Machine-owned columns (scores, normalised keys, enrichment provenance,
 * logo and brand state, conversion links) are not editable here.
 */
const optText = (max: number) => z.string().max(max).nullable().optional();
const optId = z.number().int().positive().nullable().optional();
const optMoney = z.union([z.number().min(0), z.string().regex(/^\d+(\.\d{1,2})?$/)]).nullable().optional();

export const ACCOUNT_PATCH = z.object({
  name: z.string().trim().min(1, "A company needs a name.").max(200).optional(),
  domain: optText(200),
  industry: optText(80),
  subIndustry: optText(80),
  region: optText(80),
  employeeBand: optText(40),
  revenueBand: optText(40),
  employeeCount: z.number().int().min(0).nullable().optional(),
  revenue: optMoney,
  arr: optMoney,
  description: optText(20000),
  notes: optText(20000),
  color: optText(16),
  websiteUrl: optText(2048),
  linkedinCompanyUrl: optText(2048),
  hqCity: optText(80),
  hqState: optText(80),
  hqCountry: optText(80),
  companyPhone: optText(40),
  foundedYear: z.number().int().min(1000).max(3000).nullable().optional(),
  accountStage: optText(64),
  accountRating: optText(16),
  legalName: optText(240),
  parentAccountId: optId,
  territoryId: optId,
  ownerUserId: z.number().int().positive().optional(),
}).strict();

export const CONTACT_PATCH = z.object({
  firstName: z.string().min(1).max(80).optional(),
  lastName: z.string().min(1).max(80).optional(),
  title: optText(120),
  email: optText(320),
  phone: optText(40),
  linkedinUrl: optText(2048),
  city: optText(80),
  seniority: optText(32),
  isPrimary: z.boolean().optional(),
  accountId: optId,
  ownerUserId: z.number().int().positive().optional(),
}).strict();

export const LEAD_PATCH = z.object({
  firstName: z.string().min(1).max(80).optional(),
  /** Blank when nobody knows it: their other details can still be put right. */
  lastName: z.string().max(80).optional(),
  email: optText(320),
  phone: optText(40),
  company: optText(200),
  title: optText(120),
  source: optText(60),
  status: z.enum(["new", "working", "qualified", "unqualified", "converted"]).optional(),
  tags: z.array(z.string().max(60)).max(50).nullable().optional(),
  ownerUserId: z.number().int().positive().optional(),
}).strict();

export const OPPORTUNITY_PATCH = z.object({
  name: z.string().min(1).max(200).optional(),
  // Accepted only so a client echoing the CURRENT stage is not an error; a
  // change is refused below — stage moves go through setStage.
  stage: z.string().min(1).max(60).optional(),
  value: optMoney,
  winProb: z.number().int().min(0).max(100).optional(),
  closeDate: z.union([z.string(), z.date()]).nullable().optional(),
  nextStep: optText(20000),
  aiNote: optText(20000),
  lostReason: optText(120),
  winReason: optText(120),
  pipelineId: optId,
  /** The product it is about; null: nothing in particular. */
  productId: optId,
  accountId: z.number().int().positive().optional(),
  ownerUserId: z.number().int().positive().optional(),
  // A rep's forecast call (R41); null returns the deal to "by win %".
  forecastCategory: z.enum(FORECAST_CATEGORIES).nullable().optional(),
}).strict();

export const TERRITORY_PATCH = z.object({
  name: z.string().min(1).max(120).optional(),
  rules: z.record(z.string(), z.any()).nullable().optional(),
  ownerUserId: optId,
}).strict();

/** What a product says about itself, for the people who sell it and the AI that writes for it (2027-01-01). */
const PRODUCT_PROFILE = {
  kind: z.enum(PRODUCT_KINDS).optional(),
  websiteUrl: optText(500),
  valueProposition: optText(4000),
  links: z.array(z.object({ label: z.string().max(80), url: z.string().max(500) })).max(MAX_PRODUCT_LINKS).optional(),
  priceOnRequest: z.boolean().optional(),
};

export const PRODUCT_PATCH = z.object({
  sku: z.string().min(1).max(60).optional(),
  name: z.string().min(1).max(200).optional(),
  description: optText(20000),
  category: optText(80),
  listPrice: z.number().min(0).optional(),
  cost: z.number().min(0).optional(),
  billingCycle: z.enum(["one_time", "monthly", "annual"]).optional(),
  active: z.boolean().optional(),
  ...PRODUCT_PROFILE,
}).strict();

export const TERRITORY_RULE_PATCH = z.object({
  name: z.string().min(1).max(120).optional(),
  priority: z.number().int().optional(),
  industry: optText(80),
  country: optText(80),
  state: optText(80),
  companyContains: optText(120),
  territoryId: optId,
  ownerUserId: optId,
  active: z.boolean().optional(),
}).strict();

export const accountsRouter = router({
  /**
   * Account pickers and short lists: the fields they show, newest first.
   *
   * It returned every column of every account, and processed logos are
   * stored inline, so LSI Media's list was 83 MB and took 11 s; Companies,
   * Pipeline and Home each loaded it (audit 2026-10-20, L6, L7). Logos come
   * from companies.search and the company page; the search runs in SQL.
   */
  list: workspaceProcedure
    .input(z.object({ search: z.string().optional(), limit: z.number().int().min(1).max(10_000).optional() }).optional())
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) return [];
      const q = input?.search?.trim();
      const where = q
        ? and(eq(accounts.workspaceId, ctx.workspace.id), or(like(accounts.name, `%${q}%`), like(accounts.domain, `%${q}%`)))
        : eq(accounts.workspaceId, ctx.workspace.id);
      const rows = db
        .select({
          id: accounts.id, name: accounts.name, domain: accounts.domain, industry: accounts.industry,
          region: accounts.region, hqState: accounts.hqState, hqCountry: accounts.hqCountry,
          archivedAt: accounts.archivedAt, updatedAt: accounts.updatedAt,
        })
        .from(accounts)
        .where(where)
        .orderBy(desc(accounts.updatedAt), desc(accounts.id));
      return input?.limit ? rows.limit(input.limit) : rows;
    }),

  get: workspaceProcedure.input(z.object({ id: z.number() })).query(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const [row] = await db.select().from(accounts).where(and(eq(accounts.id, input.id), eq(accounts.workspaceId, ctx.workspace.id)));
    return row ?? null;
  }),

  /** Build a tree view of all accounts (parent → children + ARR rollup). */
  hierarchy: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return { roots: [] as any[] };
    const all = await db.select().from(accounts).where(eq(accounts.workspaceId, ctx.workspace.id));
    const byId = new Map(all.map((a) => [a.id, { ...a, children: [] as any[], rolledArr: Number(a.arr ?? 0) }]));
    const roots: any[] = [];
    for (const a of Array.from(byId.values())) {
      if (a.parentAccountId && byId.has(a.parentAccountId)) byId.get(a.parentAccountId)!.children.push(a);
      else roots.push(a);
    }
    const roll = (n: any): number => {
      let total = Number(n.arr ?? 0);
      for (const c of n.children) total += roll(c);
      n.rolledArr = total;
      return total;
    };
    roots.forEach(roll);
    return { roots };
  }),

  /**
   * NO record_created / record_updated fire on accounts, deliberately (v1,
   * 2026-09-20). runAction's update_field allowlist has no `account` entry and
   * enroll_sequence / send_email_draft both reject anything that is not a
   * person — so an account-triggered rule would fail on three of the eight
   * actions the builder offers, which is worse than not offering the entity.
   * Widening those maps is its own item; until then the entity selector offers
   * lead / contact / opportunity / any.
   */
  create: repProcedure
    .input(
      z.object({
        name: z.string().trim().min(1, "Type the company's name.").max(200),
        domain: z.string().max(200).optional(),
        industry: z.string().max(80).optional(),
        region: z.string().max(80).optional(),
        employeeBand: z.string().optional(),
        revenueBand: z.string().optional(),
        companyPhone: z.string().max(40).optional(),
        linkedinCompanyUrl: z.string().max(2048).optional(),
        hqCity: z.string().max(80).optional(),
        hqState: z.string().max(80).optional(),
        hqCountry: z.string().max(80).optional(),
        description: z.string().max(20000).optional(),
        parentAccountId: z.number().optional(),
        territoryId: z.number().optional(),
        /** One of this name is here, and this is another. */
        anotherOne: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input: { anotherOne, ...typed } }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      // One company, one record (2027-01-01): the one that is here is named, and nothing is written.
      const domain = websiteTyped(typed.domain);
      const here = await companyHere(ctx.workspace.id, { name: typed.name, domain, linkedinCompanyUrl: typed.linkedinCompanyUrl });
      if (here && (here.sure || !anotherOne)) {
        const [c] = await db.select({ name: accounts.name }).from(accounts).where(and(eq(accounts.id, here.id), eq(accounts.workspaceId, ctx.workspace.id)));
        return { id: here.id, name: c?.name ?? typed.name, existed: true, sure: here.sure };
      }
      const input = { ...typed, domain: domain ?? undefined, websiteUrl: domain ? `https://${domain}` : undefined, fieldProvenance: typedByHand(null, { name: typed.name, domain: domain ?? undefined }) };
      // Linked ids must be this workspace's (audit 2026-10-20, C7).
      await assertRowInWorkspace(db, "account", input.parentAccountId, ctx.workspace.id);
      await assertRowInWorkspace(db, "territory", input.territoryId, ctx.workspace.id);
      // Apply territory rules first; explicit input.territoryId always wins.
      let resolvedTerritoryId = input.territoryId ?? null;
      let resolvedOwnerId: number = ctx.user.id;
      if (!resolvedTerritoryId) {
        const routed = await applyTerritoryRules(db, ctx.workspace.id, {
          industry: input.industry ?? null,
          // The headquarters fields, else `region` read as "State, Country"
          // (sweep 2026-12-12).
          ...companyPlace(input),
          company: input.name,
        });
        if (routed) {
          resolvedTerritoryId = routed.territoryId ?? resolvedTerritoryId;
          /**
           * A territory rule stores an ownerUserId and nothing revalidated it,
           * so a rule written before a rep left kept filing every matching new
           * account under them. Same shape as `lead_routing_rules.targetUserIds`.
           *
           * No fallback had to be invented: `resolvedOwnerId` already defaults
           * to the rep creating the account, who is by definition present.
           */
          const routedOwner = await activeOwnerOrNull(ctx.workspace.id, routed.ownerUserId);
          if (routedOwner) resolvedOwnerId = routedOwner;
        }
      }
      const r = await db.insert(accounts).values({ ...input, ...normalizedAccountFields(input.name, input.domain), workspaceId: ctx.workspace.id, territoryId: resolvedTerritoryId ?? undefined, ownerUserId: resolvedOwnerId });
      const id = Number((r as any)[0]?.insertId ?? 0);
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "create", entityType: "account", entityId: id, after: { ...typed, territoryId: resolvedTerritoryId, ownerUserId: resolvedOwnerId } });
      return { id, name: typed.name, existed: false, sure: false };
    }),

  update: repProcedure
    .input(z.object({ id: z.number(), patch: ACCOUNT_PATCH }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [before] = await db.select().from(accounts).where(and(eq(accounts.id, input.id), eq(accounts.workspaceId, ctx.workspace.id)));
      if (!before) throw new TRPCError({ code: "NOT_FOUND" });
      if (input.patch.parentAccountId === input.id) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "An account cannot be its own parent." });
      }
      await assertRowInWorkspace(db, "account", input.patch.parentAccountId, ctx.workspace.id);
      await assertRowInWorkspace(db, "territory", input.patch.territoryId, ctx.workspace.id);
      await assertOwnerInWorkspace(ctx.workspace.id, input.patch.ownerUserId);
      const patch: Record<string, unknown> = { ...input.patch };
      if (patch.revenue != null) patch.revenue = String(patch.revenue);
      if (patch.arr != null) patch.arr = String(patch.arr);
      const name = input.patch.name;
      const domain = input.patch.domain === undefined ? undefined : websiteTyped(input.patch.domain);
      if (name !== undefined || domain !== undefined) {
        // The dedupe keys follow the name and domain they are derived from.
        Object.assign(patch, name && { name }, domain !== undefined && { domain }, normalizedAccountFields(name ?? before.name, domain !== undefined ? domain : before.domain), { fieldProvenance: typedByHand(before.fieldProvenance, { name, domain }) });
        // Its web address was that website's; a page of its own stays.
        if (domain !== undefined && input.patch.websiteUrl === undefined && isItsSite(before.websiteUrl, before.domain)) patch.websiteUrl = domain ? `https://${domain}` : null;
        // So were its logo and its verified mark.
        if (domain !== undefined && domain !== (before.normalizedDomain ?? null)) Object.assign(patch, { brandVerifiedAt: null }, /^website_/.test(before.logoSourceType ?? "") && { logoUrl: null, logoSourceType: null, logoStatus: "unknown" });
        // A pinned brand says what it was pinned to: that is this now.
        const pin = before.brandOverride as { name?: string; domain?: string } | null;
        if (pin) patch.brandOverride = { ...pin, ...(pin.name && name ? { name } : {}), ...(pin.domain && domain !== undefined ? { domain: domain ?? undefined } : {}), byUserId: ctx.user.id, at: new Date().toISOString() };
      }
      if (Object.keys(patch).length === 0) return { ok: true, twin: null };
      await db.update(accounts).set(patch as never).where(and(eq(accounts.id, input.id), eq(accounts.workspaceId, ctx.workspace.id)));
      await carryCompanyEdit(ctx.workspace.id, input.id, { name, domain: domain ? { from: before.normalizedDomain ?? null, to: domain } : undefined });
      const [twin] = !domain ? [] : await db.select({ id: accounts.id, name: accounts.name }).from(accounts)
        .where(and(eq(accounts.workspaceId, ctx.workspace.id), eq(accounts.normalizedDomain, domain), ne(accounts.id, input.id), isNull(accounts.archivedAt))).limit(1);
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "account", entityId: input.id, before, after: input.patch });
      return { ok: true, twin: twin ?? null };
    }),

  delete: repProcedure.input(z.object({ id: z.number() })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const [before] = await db.select().from(accounts).where(and(eq(accounts.id, input.id), eq(accounts.workspaceId, ctx.workspace.id)));
    const gone = await cascadeDeleteAccountDependents(db, ctx.workspace.id, [input.id]);
    await db.delete(accounts).where(and(eq(accounts.id, input.id), eq(accounts.workspaceId, ctx.workspace.id)));
    await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "delete", entityType: "account", entityId: input.id, before, after: { deletedWithIt: gone } });
    return { ok: true, ...(await letGoOf(db, { workspaceId: ctx.workspace.id, actorUserId: ctx.user.id }, idsGoneWith([input.id], gone))) };
  }),

  bulkDelete: repProcedure
    .input(z.object({ ids: z.array(z.number()).min(1).max(500) }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const rows = await db
        .select({ id: accounts.id })
        .from(accounts)
        .where(and(eq(accounts.workspaceId, ctx.workspace.id), inArray(accounts.id, input.ids)));
      if (rows.length === 0) return { deleted: 0, tasksCancelled: 0, sequencesStopped: 0 };
      const gone = idsGoneWith(rows.map((r) => r.id), await cascadeDeleteAccountDependents(db, ctx.workspace.id, rows.map((r) => r.id)));
      await db.delete(accounts).where(and(eq(accounts.workspaceId, ctx.workspace.id), inArray(accounts.id, rows.map((r) => r.id))));
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "delete", entityType: "account_bulk", entityId: 0, after: { ids: rows.map((r) => r.id) } });
      return { deleted: rows.length, ...(await letGoOf(db, { workspaceId: ctx.workspace.id, actorUserId: ctx.user.id }, gone)) };
    }),

  /** Detail view: account row + all associated contacts. */
  getWithContacts: workspaceProcedure
    .input(z.object({ id: z.number() }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [account] = await db.select().from(accounts).where(and(eq(accounts.id, input.id), eq(accounts.workspaceId, ctx.workspace.id)));
      if (!account) return null;
      const accountContacts = await db.select().from(contacts).where(and(eq(contacts.accountId, input.id), eq(contacts.workspaceId, ctx.workspace.id))).orderBy(contacts.firstName);
      return { account, contacts: accountContacts };
    }),
});

/* ──────────────────────────────────────────────────────────────────────── */

/** Contacts contacts.list returns when the caller names no limit (X4.1). */
export const CONTACT_LIST_DEFAULT = 200;

export const contactsRouter = router({
  /**
   * Contacts for the pickers: filtered in SQL and capped (audit 2026-10-20,
   * X4.1). This read every contact in the workspace, every column, and then
   * filtered by account and search in JavaScript. Each word of the search must
   * appear in the first name, last name or email, as the old filter matched
   * over "first last email"; at most `limit`, newest first.
   */
  list: workspaceProcedure
    .input(z.object({ accountId: z.number().optional(), search: z.string().optional(), limit: z.number().int().min(1).max(1000).optional() }).optional())
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) return [];
      const words = (input?.search ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
      const wordConds = words.map((w) => {
        const s = `%${w.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
        return or(like(contacts.firstName, s), like(contacts.lastName, s), like(contacts.email, s))!;
      });
      return db.select().from(contacts)
        .where(and(
          eq(contacts.workspaceId, ctx.workspace.id),
          input?.accountId ? eq(contacts.accountId, input.accountId) : undefined,
          ...wordConds,
        ))
        .orderBy(desc(contacts.updatedAt), desc(contacts.id))
        .limit(input?.limit ?? CONTACT_LIST_DEFAULT);
    }),

  get: workspaceProcedure.input(z.object({ id: z.number() })).query(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const [row] = await db.select().from(contacts).where(and(eq(contacts.id, input.id), eq(contacts.workspaceId, ctx.workspace.id)));
    return row ?? null;
  }),

  create: repProcedure
    .input(
      z.object({
        firstName: z.string().min(1),
        lastName: z.string().min(1),
        email: z.string().email().optional(),
        phone: z.string().optional(),
        title: z.string().optional(),
        accountId: z.number().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      await assertRowInWorkspace(db, "account", input.accountId, ctx.workspace.id);
      const r = await db.insert(contacts).values({ ...input, workspaceId: ctx.workspace.id, ownerUserId: ctx.user.id });
      const id = Number((r as any)[0]?.insertId ?? 0);
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "create", entityType: "contact", entityId: id, after: input });
      // People-as-master (0160): every new contact gets its canonical People
      // record. Fire-and-forget — the daily backfill heals a miss.
      void import("../services/personLink")
        .then((m) => m.upsertPersonForContact(ctx.workspace.id, {
          id, firstName: input.firstName, lastName: input.lastName,
          email: input.email ?? null, phone: input.phone ?? null, title: input.title ?? null,
          linkedinUrl: null, companyName: null, companyDomain: null,
        }))
        .catch((e) => console.error("[personLink] contact create link failed:", (e as Error).message));
      // record_created was lead-only until 2026-09-20 — the builder offered
      // "when a record is created" and a contact could never trigger it. Placed
      // after the personLink block so the departedOwnerCascade /
      // contactPersonLink source windows stay as they were.
      void import("../services/workflowEngine")
        .then((m) => m.fireRecordCreated(ctx.workspace.id, "contact", id, {
          title: input.title, email: input.email, accountId: input.accountId,
        }, ctx.user.id))
        .catch(() => { /* workflow firing is best-effort */ });
      return { id };
    }),

  update: repProcedure.input(z.object({ id: z.number(), patch: CONTACT_PATCH })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const [before] = await db.select().from(contacts).where(and(eq(contacts.id, input.id), eq(contacts.workspaceId, ctx.workspace.id)));
    if (!before) throw new TRPCError({ code: "NOT_FOUND" });
    await assertRowInWorkspace(db, "account", input.patch.accountId, ctx.workspace.id);
    await assertOwnerInWorkspace(ctx.workspace.id, input.patch.ownerUserId);
    if (Object.keys(input.patch).length === 0) return { ok: true };
    // A new address is unverified: it kept the old address's verdict, so one
    // nobody had checked read as valid (as People did until R51).
    const readdressed = input.patch.email !== undefined && (input.patch.email ?? "").trim().toLowerCase() !== (before.email ?? "").trim().toLowerCase();
    if (readdressed) emailTyped(input.patch.email);
    // So does "they have left the company", which a reply noted about the old one.
    const cf = (input.patch as { customFields?: Record<string, unknown> | null }).customFields ?? (before.customFields as Record<string, unknown> | null);
    const returned = readdressed && markedDeparted(cf) ? { customFields: { ...cf, departed: false } } : {};
    await db.update(contacts).set({ ...input.patch, ...(readdressed ? { emailVerificationStatus: null, emailVerifiedAt: null } : {}), ...returned })
      .where(and(eq(contacts.id, input.id), eq(contacts.workspaceId, ctx.workspace.id)));
    // Their People, lead and campaign rows kept the old address (2026-12-25).
    if (readdressed) await carryCorrectedAddress(db, ctx.workspace.id, { on: { contactId: input.id }, from: before.email, to: input.patch.email, actorUserId: ctx.user.id });
    await carryCorrectedDetails(db, ctx.workspace.id, { on: { contactId: input.id }, before, after: input.patch, actorUserId: ctx.user.id });
    await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "contact", entityId: input.id, before, after: input.patch });
    void import("../services/workflowEngine")
      .then((m) => m.fireRecordUpdated(ctx.workspace.id, "contact", input.id, before, input.patch, before.ownerUserId ?? null))
      .catch(() => { /* workflow firing is best-effort */ });
    return { ok: true };
  }),

  delete: repProcedure.input(z.object({ id: z.number() })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const [before] = await db.select().from(contacts).where(and(eq(contacts.id, input.id), eq(contacts.workspaceId, ctx.workspace.id)));
    await db.delete(contacts).where(and(eq(contacts.id, input.id), eq(contacts.workspaceId, ctx.workspace.id)));
    // The People row's pointer goes with the contact, as bulkDelete does (R33).
    if (before) {
      await db.update(prospects).set({ linkedContactId: null })
        .where(and(eq(prospects.workspaceId, ctx.workspace.id), eq(prospects.linkedContactId, input.id)));
    }
    await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "delete", entityType: "contact", entityId: input.id, before });
    return { ok: true, ...(await letGoOf(db, { workspaceId: ctx.workspace.id, actorUserId: ctx.user.id }, { contact: before ? [before.id] : [] })) };
  }),

  bulkDelete: repProcedure
    .input(z.object({ ids: z.array(z.number()).min(1).max(500) }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      // Full rows into the audit `before` — the only copy of a hard-deleted
      // record. Same asymmetry as prospects.bulkDelete: single delete captured
      // the row, bulk captured ids, and bulk is what people use.
      const rows = await db
        .select()
        .from(contacts)
        .where(and(eq(contacts.workspaceId, ctx.workspace.id), inArray(contacts.id, input.ids)));
      if (rows.length === 0) return { deleted: 0, tasksCancelled: 0, sequencesStopped: 0 };
      const ids = rows.map((r) => r.id);
      await db.delete(contacts).where(and(eq(contacts.workspaceId, ctx.workspace.id), inArray(contacts.id, ids)));
      // People rows point back at their linked contact (prospects.linkedContactId).
      // A deleted contact must not leave that pointer dangling — a People row
      // naming a contact id that no longer exists is a stale link that reads
      // as "has a CRM contact" everywhere it is checked. Nothing cleared it
      // before; on 2026-08-17 every sampled LSI People row pointed at a contact
      // about to be deleted. Cleared here, in the same operation, tenant-scoped.
      await db.update(prospects).set({ linkedContactId: null })
        .where(and(eq(prospects.workspaceId, ctx.workspace.id), inArray(prospects.linkedContactId, ids)));
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "delete", entityType: "contact_bulk", entityId: 0, before: { rows }, after: { ids } });
      return { deleted: rows.length, ...(await letGoOf(db, { workspaceId: ctx.workspace.id, actorUserId: ctx.user.id }, { contact: ids })) };
    }),

  /** Detail view: contact row + joined account row. */
  getWithAccount: workspaceProcedure
    .input(z.object({ id: z.number() }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [contact] = await db.select().from(contacts).where(and(eq(contacts.id, input.id), eq(contacts.workspaceId, ctx.workspace.id)));
      if (!contact) return null;
      const account = contact.accountId
        ? (await db.select().from(accounts).where(and(eq(accounts.id, contact.accountId), eq(accounts.workspaceId, ctx.workspace.id))))[0] ?? null
        : null;
      return { contact, account };
    }),

  /** Bulk enroll contacts into a sequence */
  bulkAddToSequence: repProcedure
    .input(
      z.object({
        contactIds: z.array(z.number()).min(1),
        sequenceId: z.number(),
        /** Where in the sequence to start, counting from 0: the first step. It
            defaulted to 1 until 2026-12-24, so everyone added here skipped the
            first email. No page calls this route; the assistant can (its action catalog). */
        startStep: z.number().int().min(0).default(0),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      // Verify sequence belongs to workspace
      const [seq] = await db
        .select({ id: sequences.id, name: sequences.name, status: sequences.status })
        .from(sequences)
        .where(and(eq(sequences.id, input.sequenceId), eq(sequences.workspaceId, ctx.workspace.id)))
        .limit(1);
      if (!seq) throw new TRPCError({ code: "NOT_FOUND", message: "Sequence not found" });
      if (seq.status === "archived") throw new TRPCError({ code: "BAD_REQUEST", message: "Cannot enroll into an archived sequence." });

      // Fetch contacts
      const rows = await db
        .select({ id: contacts.id })
        .from(contacts)
        .where(and(eq(contacts.workspaceId, ctx.workspace.id), inArray(contacts.id, input.contactIds)));

      const results: { contactId: number; status: "enrolled" | "skipped"; reason?: string }[] = [];

      // The one screen every enrolment passes (sequences.ts), a contact at a
      // time so each result can say why. This had two checks of its own, an
      // invalid address and "already enrolled", and so put in people who had
      // opted out or whom a campaign was working (2026-12-24).
      const { screenEnrollmentCandidates } = await import("./sequences");
      for (const contact of rows) {
        const { contactIds: [ok], skipped } = await screenEnrollmentCandidates(db, ctx.workspace.id, input.sequenceId, { contactIds: [contact.id], leadIds: [], prospectIds: [] });
        if (!ok) {
          const reason = skipped.invalidEmail ? "Invalid email address" : skipped.alreadyEnrolled ? "Already enrolled"
            : skipped.inCampaign ? "A campaign is already working them" : skipped.setAside ? "Archived in People, or marked as having left" : "On a suppression list";
          results.push({ contactId: contact.id, status: "skipped", reason });
          continue;
        }
        await db.insert(enrollments).values({
          workspaceId: ctx.workspace.id,
          sequenceId: input.sequenceId,
          contactId: contact.id,
          currentStep: input.startStep,
          status: "active",
        });
        results.push({ contactId: contact.id, status: "enrolled" });
      }

      const enrolled = results.filter((r) => r.status === "enrolled").length;
      const skipped = results.filter((r) => r.status === "skipped").length;
      return { enrolled, skipped, results, sequenceName: seq.name };
    }),

  /**
   * Send an ad-hoc email to a list of contacts.
   *
   * Resolves the sending account in this order:
   *   1. Explicit `fromAccountId` from input (caller-controlled)
   *   2. The current user's bridged personal Unipile mailbox (joins
   *      sending_accounts → unipile_accounts on userId)
   *   3. Any workspace sending account (shared SMTP outreach pool fallback)
   *
   * Per-contact failures don't fail the batch — they're recorded as
   * skipped with the reason. The emailDraft row is created with
   * status="sent" only after a successful adapter.sendEmail call;
   * delivery failures leave a status="failed" row for audit.
   */
  sendAdHocEmail: repProcedure
    .input(
      z.object({
        contactIds: z.array(z.number()).min(1),
        subject: z.string().min(1),
        body: z.string().min(1),
        aiGenerated: z.boolean().default(false),
        /** Optional override; otherwise the rep's personal mailbox is used. */
        fromAccountId: z.number().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      // Pause all outbound holds person sends too (owner, 2026-10-06: "Block everything").
      await assertOutboundNotPaused(ctx.workspace.id);
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      // ── 1. Resolve sending account ────────────────────────────────────
      // Never a mailbox that is switched off, nor a colleague's (services/mailboxChoice).
      const fromAccount = await mailboxForPerson(db, { workspaceId: ctx.workspace.id, userId: ctx.user.id, accountId: input.fromAccountId });
      const adapter = createEmailAdapter(fromAccount);

      // ── 2. Fetch target contacts (with linked account name for merge fields)
      const rows = await db
        .select({
          id: contacts.id,
          email: contacts.email,
          firstName: contacts.firstName,
          lastName: contacts.lastName,
          title: contacts.title,
          linkedinUrl: contacts.linkedinUrl,
          personProspectId: contacts.personProspectId,
          accountName: accounts.name,
        })
        .from(contacts)
        .leftJoin(accounts, eq(accounts.id, contacts.accountId))
        .where(
          and(
            eq(contacts.workspaceId, ctx.workspace.id),
            inArray(contacts.id, input.contactIds),
          ),
        );

      // Sender identity for {{senderName}} / {{senderEmail}} + per-user
      // signature override.
      const [senderRow] = await db
        .select({
          name: users.name,
          email: users.email,
          emailSignature: users.emailSignature,
        })
        .from(users)
        .where(eq(users.id, ctx.user.id))
        .limit(1);
      const senderName = senderRow?.name ?? fromAccount.fromName ?? fromAccount.name ?? "";
      const senderEmail = senderRow?.email ?? fromAccount.fromEmail ?? "";

      // Signature resolution: prefer the sender's per-user override
      // (users.emailSignature) over the workspace default
      // (workspace_settings.emailSignature). Empty/null on both = no
      // signature appended.
      const [wsSettings] = await db
        .select({ emailSignature: workspaceSettings.emailSignature, emailOpenTracking: workspaceSettings.emailOpenTracking, emailClickTracking: workspaceSettings.emailClickTracking })
        .from(workspaceSettings)
        .where(eq(workspaceSettings.workspaceId, ctx.workspace.id))
        .limit(1);
      const userSignature = senderRow?.emailSignature?.trim() ?? "";
      const workspaceSignature =
        userSignature.length > 0
          ? userSignature
          : (wsSettings?.emailSignature ?? "").trim();
      const bodyMentionsSignatureToken = /\{\{\s*signature\s*\}\}/i.test(input.body);

      // {{senderTitle}} / {{senderCompany}} are offered in the Email Builder
      // token list but were missing from both merge maps, and unmatched
      // tokens render literally — so recipients saw the raw braces.
      const [senderMember] = await db
        .select({ title: workspaceMembers.title })
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, ctx.workspace.id),
            eq(workspaceMembers.userId, ctx.user.id),
          ),
        )
        .limit(1);
      const senderTitle = senderMember?.title ?? "";
      const senderCompany = ctx.workspace.name ?? "";

      const results: {
        contactId: number;
        status: "sent" | "skipped" | "failed";
        reason?: string;
        messageId?: string;
      }[] = [];

      // ── 3. Send + record per contact ──────────────────────────────────
      // One sender ⇒ one booking link for the whole batch. In the map so the
      // token set stays in parity with every other send path
      // (mergeVarCoverage.test.ts) — an advertised token missing from ONE
      // map is deleted at that path's send boundary and nowhere else.
      const bookingLink = await resolveBookingUrl(ctx.workspace.id, ctx.user.id);
      for (const contact of rows) {
        if (!contact.email) {
          results.push({
            contactId: contact.id,
            status: "skipped",
            reason: "No email address",
          });
          continue;
        }
        // Suppression check — skip silently with a clear reason in the
        // result array. BOTH lists, by address, profile and person (sweep
        // 2026-12-12). Not by company domain: a rep writing to a customer is
        // not prospecting them, the same rule My Mailbox follows (O34).
        const stopped = await findSuppression(
          ctx.workspace.id,
          { email: contact.email, linkedinUrl: contact.linkedinUrl, personId: contact.personProspectId },
          "email", { domain: false },
        );
        if (stopped) {
          results.push({
            contactId: contact.id,
            status: "skipped",
            reason: `Not sent: this person's ${describeSuppression(stopped)}`,
          });
          continue;
        }

        // Substitute {{merge_fields}} per recipient. Done in plain text
        // BEFORE the HTML wrap, otherwise escapeHtml would corrupt the
        // token delimiters and the regex would no longer match.
        const mergeVars: Record<string, string> = {
          firstName: printableName(contact.firstName),
          lastName: printableName(contact.lastName),
          fullName: printableName(contact.firstName, contact.lastName),
          email: contact.email ?? "",
          title: contact.title ?? "",
          company: contact.accountName ?? "",
          accountName: contact.accountName ?? "",
          senderName,
          senderEmail,
          senderTitle,
          senderCompany,
          bookingLink,
          signature: workspaceSignature,
        };
        // scrubForSend: the renderer leaves unknown tokens visible for
        // reviewers; the send boundary must not (see mergeVars).
        const renderedSubject = scrubForSend(renderMergeFields(input.subject, mergeVars), "crm.send.subject");
        // Render body WITHOUT signature substitution first — we want to
        // wrap body paragraphs and signature lines with different spacing,
        // so we need to render them as separate HTML blocks below.
        const mergeVarsNoSig = { ...mergeVars, signature: "" };
        const renderedBody = scrubForSend(renderMergeFields(input.body, mergeVarsNoSig), "crm.send.body");

        // Rich-editor bodies are HTML fragments and pass through as markup;
        // plain text keeps the escape-and-wrap contract. shared/emailBody
        // decides — the same vocabulary every send path uses.
        const bodyIsHtml = isHtmlBody(renderedBody);
        const renderedBodyPlain = bodyIsHtml ? htmlBodyToText(renderedBody) : renderedBody;

        // The plain-text version always includes the signature inline.
        const renderedBodyText =
          bodyMentionsSignatureToken
            ? (() => {
                const withSig = scrubForSend(renderMergeFields(input.body, mergeVars), "crm.send.bodyText");
                return bodyIsHtml ? htmlBodyToText(withSig) : withSig;
              })()
            : workspaceSignature
              ? `${renderedBodyPlain.replace(/\s+$/, "")}\n\n${workspaceSignature}`
              : renderedBodyPlain;

        // Build the HTML body in two distinct blocks so Outlook doesn't
        // apply paragraph-spacing inside the signature:
        //   <p>body line</p><p>body line</p>... (margin: 0 0 8px)
        //   <div>sig line<br>sig line<br>...</div> (line-height 1.4)
        const bodyHtmlBlock = bodyIsHtml
          ? renderedBody
          : renderedBody
              .split("\n")
              .map((line) => `<p style="margin:0 0 8px">${escapeHtmlWithLinks(line)}</p>`)
              .join("");
        const sigHtmlBlock = workspaceSignature
          ? `<div style="margin-top:18px;color:#555;line-height:1.4">${workspaceSignature.split("\n").map(escapeHtml).join("<br>")}</div>`
          : "";
        const unsubscribeUrl = makeUnsubscribeUrl(getAppBaseUrl(), ctx.workspace.id, contact.email);
        const fullBodyHtml = bodyHtmlBlock + sigHtmlBlock + unsubscribeFooterHtml(unsubscribeUrl);
        const fullBodyText = renderedBodyText + unsubscribeFooterText(unsubscribeUrl);
        // A signed visitor id on links to the workspace's own site (audit
        // 2026-10-20, F40), while click tracking is on.
        const withVisitorIds = await addVisitorIdsToEmail(ctx.workspace.id, { contactId: contact.id }, { html: fullBodyHtml, text: fullBodyText });
        // Sales touch: opens and clicks as the workspace has them set
        // (Settings; this said yes to both whatever was chosen until
        // 2026-12-24). Webhook events flow back via
        // /api/unipile/email-tracking-webhook and bump openCount /
        // clickCount on the matching emailDrafts row; a mailbox that reports
        // no opens carries our own image instead (2026-12-25).
        const track = trackingChoice(wsSettings);
        const tracked = withOpenImage(fromAccount, track, withVisitorIds.html);

        let sentMessageId: string | undefined;
        let sentRfcMessageId: string | undefined; // the Message-ID header, for reply matching (F5)
        let deliveryError: string | undefined;
        try {
          // Workspace + per-account cap gate (assertSendAllowed throws
          // TRPCError, caught below and recorded as a failed result so
          // the bulk send doesn't abort on a single cap-hit).
          await assertSendAllowed(ctx.workspace.id, fromAccount.id);
          const sendRes = await adapter.sendEmail({
            fromEmail: fromAccount.fromEmail,
            fromName: fromAccount.fromName ?? fromAccount.name,
            to: contact.email,
            subject: renderedSubject,
            bodyHtml: tracked.html,
            bodyText: withVisitorIds.text,
            track,
            // Sitewide email log (migration 0163). The draft is written below,
            // only on success, so the log row is linked to it afterwards by
            // message id — see linkEmailLogToDraft.
            logMeta: {
              source: input.aiGenerated ? "ai_draft" : "crm",
              contactId: contact.id,
              userId: ctx.user.id,
            },
            // RFC 8058 one-click unsubscribe, same recipient and token as the
            // in-body footer above.
            headers: unsubscribeHeaders(getAppBaseUrl(), ctx.workspace.id, contact.email),
          });
          sentMessageId = sendRes.messageId;
          sentRfcMessageId = sendRes.rfcMessageId || undefined;
        } catch (err) {
          deliveryError = err instanceof Error ? err.message : String(err);
          console.error(
            `[crm.sendAdHocEmail] delivery failed for contact ${contact.id} (${contact.email}): ${deliveryError}`,
          );
        }

        // Only create the emailDraft + activity rows on successful delivery.
        // Persist the RENDERED subject/body (not the template with raw
        // {{tokens}}), so the contact timeline reflects what was actually
        // sent. emailDrafts.status doesn't have a "failed" enum value yet
        // (future migration); for now, failures surface only in the API
        // response + audit log so the user can retry.
        if (sentMessageId) {
          const inserted = await db.insert(emailDrafts).values({
            workspaceId: ctx.workspace.id,
            toContactId: contact.id,
            subject: renderedSubject,
            body: renderedBodyText,
            status: "sent",
            aiGenerated: input.aiGenerated,
            createdByUserId: ctx.user.id,
            sentAt: new Date(),
            // Persist Unipile's tracking_id so the email-tracking webhook
            // can match opens/clicks back to this row by trackingToken.
            // Cap at 64 chars to match the column width — Unipile ids
            // we've seen are 22 chars but column is varchar(64).
            trackingToken: tracked.token ?? sentMessageId.slice(0, 64),
            messageId: sentRfcMessageId ? sentRfcMessageId.slice(0, 500) : null,
          });
          // Join the log row to the draft that owns this send's open/click
          // counters, so the Emails page can show them (migration 0163).
          const draftId = insertIdOf(inserted);
          if (draftId) await linkEmailLogToDraft(ctx.workspace.id, sentMessageId, draftId);
          await db.insert(activities).values({
            workspaceId: ctx.workspace.id,
            type: "email",
            relatedType: "contact",
            relatedId: contact.id,
            subject: renderedSubject,
            body: renderedBodyText,
            actorUserId: ctx.user.id,
            occurredAt: new Date(),
          });
        }

        await recordAudit({
          workspaceId: ctx.workspace.id,
          actorUserId: ctx.user.id,
          action: "create",
          entityType: "email_draft",
          entityId: 0,
          after: {
            contactId: contact.id,
            subject: input.subject,
            aiGenerated: input.aiGenerated,
            fromAccountId: fromAccount.id,
            deliveryStatus: sentMessageId ? "sent" : "failed",
            messageId: sentMessageId,
            error: deliveryError,
          },
        });

        if (sentMessageId) {
          results.push({
            contactId: contact.id,
            status: "sent",
            messageId: sentMessageId,
          });
        } else {
          results.push({
            contactId: contact.id,
            status: "failed",
            reason: deliveryError ?? "Unknown delivery error",
          });
        }
      }

      const sent = results.filter((r) => r.status === "sent").length;
      const skipped = results.filter((r) => r.status === "skipped").length;
      const failed = results.filter((r) => r.status === "failed").length;
      return {
        sent,
        skipped,
        failed,
        results,
        fromAccount: {
          id: fromAccount.id,
          name: fromAccount.name,
          fromEmail: fromAccount.fromEmail,
        },
      };
    }),

  /** AI-powered contact enrichment: suggest missing firmographic fields using LLM. */
  enrich: repProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [contact] = await db.select().from(contacts).where(and(eq(contacts.id, input.id), eq(contacts.workspaceId, ctx.workspace.id)));
      if (!contact) throw new TRPCError({ code: "NOT_FOUND" });

      // Get account name if linked
      let accountName = "";
      if (contact.accountId) {
        const [acct] = await db.select({ name: accounts.name }).from(accounts).where(and(eq(accounts.id, contact.accountId), eq(accounts.workspaceId, ctx.workspace.id)));
        accountName = acct?.name ?? "";
      }

      const prompt = `You are a B2B sales data enrichment assistant. Based on the following contact information, suggest likely values for any missing fields. Return ONLY a JSON object with the fields listed in the schema — do not include fields that are already filled in or that you cannot reasonably infer.

Contact:
- Name: ${contact.firstName} ${contact.lastName}
- Email: ${contact.email ?? "unknown"}
- Current title: ${contact.title ?? "unknown"}
- Phone: ${contact.phone ?? "unknown"}
- Company: ${accountName || "unknown"}
- LinkedIn: ${contact.linkedinUrl ?? "unknown"}
- City: ${contact.city ?? "unknown"}
- Seniority: ${contact.seniority ?? "unknown"}

Return a JSON object with ONLY the fields you can reasonably suggest from this information. Possible fields: title, phone, linkedinUrl, city, seniority. For seniority use one of: c_suite, vp, director, manager, individual_contributor. Do not hallucinate — only suggest values you are reasonably confident about based on the name, email domain, and company.`;

      const response = await invokeLLM({
        task: "enrichment",
        messages: [
          { role: "system", content: "You are a B2B data enrichment assistant. Return only valid JSON." },
          { role: "user", content: prompt },
        ],
        response_format: {
          type: "json_schema",
          json_schema: {
            name: "enrichment",
            strict: true,
            schema: {
              type: "object",
              properties: {
                title: { type: "string" },
                phone: { type: "string" },
                linkedinUrl: { type: "string" },
                city: { type: "string" },
                seniority: { type: "string" },
              },
              required: [],
              additionalProperties: false,
            },
          },
        },
      });

      const raw = response?.choices?.[0]?.message?.content ?? "{}";
      let suggestions: Record<string, string> = {};
      try { suggestions = JSON.parse(typeof raw === "string" ? raw : JSON.stringify(raw)); } catch { suggestions = {}; }

      // Only apply non-empty suggestions to fields that are currently empty
      const patch: Record<string, any> = {};
      for (const [field, value] of Object.entries(suggestions)) {
        if (!value || typeof value !== "string") continue;
        const current = (contact as any)[field];
        if (current === null || current === undefined || current === "") {
          patch[field] = value;
        }
      }

      if (Object.keys(patch).length > 0) {
        await db.update(contacts).set(patch).where(and(eq(contacts.id, input.id), eq(contacts.workspaceId, ctx.workspace.id)));
        await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "contact", entityId: input.id, before: contact, after: patch });
      }

      return { suggestions, applied: patch, fieldsUpdated: Object.keys(patch) };
    }),
});

/* ──────────────────────────────────────────────────────────────────────── */

/** The most leads one "Send Email" may address (R5). */
export const LEAD_BULK_SEND_MAX = 50;

/** The Leads table's filter (services/leadSearch LeadFilters), checked. */
const leadFilterInput = {
  status: z.string().optional(),
  statuses: z.array(z.enum(LEAD_STATUSES)).max(LEAD_STATUSES.length).optional(),
  grades: z.array(z.enum(LEAD_GRADES)).max(LEAD_GRADES.length).optional(),
  sources: z.array(z.string().max(60)).max(50).optional(),
  search: z.string().max(200).optional(),
};

export const leadsRouter = router({
  /**
   * Leads for a picker or an export: filtered in SQL, highest score first,
   * at most `limit` (R49). The Leads table pages through `page` instead.
   */
  list: workspaceProcedure
    .input(z.object({
      ...leadFilterInput,
      limit: z.number().int().min(1).max(5000).default(500),
      /** Rows to skip, so an export can page past 5,000 (rough-edges review, 2026-12-09). */
      offset: z.number().int().min(0).max(1_000_000).optional(),
    }).optional())
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) return [];
      return db.select(LEAD_LIST_COLUMNS).from(leads)
        .where(leadWhere(ctx.workspace.id, input ?? {}))
        .orderBy(...LEAD_ORDER)
        .limit(input?.limit ?? 500)
        .offset(input?.offset ?? 0);
    }),

  /** One page of the Leads table and how many match (R49). */
  page: workspaceProcedure
    .input(z.object({
      ...leadFilterInput,
      page: z.number().int().min(1).default(1),
      perPage: z.number().int().min(10).max(200).default(50),
    }))
    .query(({ ctx, input }) => searchLeads(ctx.workspace.id, input)),

  /** Counts by status, grade and source for the Leads filter column (layout step 5). */
  facets: workspaceProcedure.query(async ({ ctx }) => {
    const { leadFacets } = await import("../services/leadSearch");
    return leadFacets(ctx.workspace.id);
  }),

  /**
   * "Select all N matching" on Leads (audit 2026-10-20, F30): the ids of every
   * lead the table shows under its filter (at most 5,000) and how many match,
   * for Add to…, whose own procedures enrol them with every check.
   */
  matchingIds: workspaceProcedure
    .input(z.object(leadFilterInput))
    .query(async ({ ctx, input }) => {
      const { matchingLeadIds } = await import("../services/leadSearch");
      const r = await matchingLeadIds(ctx.workspace.id, input);
      return { ...r, capped: r.total > r.ids.length };
    }),

  /**
   * Delete every lead matching the table's filter (F30), as a job through
   * bulkDelete a slice at a time. `expectedTotal` is the count the
   * confirmation stated; a different count now refuses.
   */
  bulkByFilter: repProcedure
    .input(z.object({
      action: z.enum(["delete"]),
      filter: z.object(leadFilterInput),
      expectedTotal: z.number().int().min(1),
    }))
    .mutation(async ({ ctx, input }) => {
      const { matchingLeadIds } = await import("../services/leadSearch");
      const { ids, total } = await matchingLeadIds(ctx.workspace.id, input.filter);
      if (total !== input.expectedTotal) {
        throw new TRPCError({ code: "CONFLICT", message: `${total.toLocaleString()} leads match now, not ${input.expectedTotal.toLocaleString()}. Check the count and confirm again.` });
      }
      if (total > ids.length) throw new TRPCError({ code: "BAD_REQUEST", message: `This acts on at most ${ids.length.toLocaleString()} leads at a time; ${total.toLocaleString()} match. Narrow the filters.` });
      const { queueBulk } = await import("../services/bulkByFilter");
      return queueBulk({ workspaceId: ctx.workspace.id, userId: ctx.user.id, entity: "leads", action: "delete", ids, scope: { filter: input.filter, matched: total } });
    }),

  /** Leads and contacts a new lead would duplicate, for the New lead dialog (F36). */
  duplicateCheck: workspaceProcedure
    .input(z.object({
      email: z.string().max(320).optional(),
      firstName: z.string().max(120).optional(),
      lastName: z.string().max(120).optional(),
      company: z.string().max(200).optional(),
    }))
    .query(async ({ ctx, input }) => {
      const { findLeadDuplicates } = await import("../services/leadDuplicates");
      return findLeadDuplicates(ctx.workspace.id, input);
    }),

  get: workspaceProcedure.input(z.object({ id: z.number() })).query(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const [row] = await db.select().from(leads).where(and(eq(leads.id, input.id), eq(leads.workspaceId, ctx.workspace.id)));
    if (!row) return null;
    // A lead has no LinkedIn column. Its profile is the one a LinkedIn import
    // left in customFields, else the one on the People row it came from, so
    // the drawer's LinkedIn tab can start with it (R44).
    let linkedinUrl = String((row.customFields as Record<string, unknown> | null)?.linkedinUrl ?? "").trim() || null;
    if (!linkedinUrl) {
      const [person] = await db.select({ linkedinUrl: prospects.linkedinUrl }).from(prospects)
        .where(and(eq(prospects.workspaceId, ctx.workspace.id), eq(prospects.linkedLeadId, row.id))).limit(1);
      linkedinUrl = person?.linkedinUrl?.trim() || null;
    }
    return { ...row, linkedinUrl };
  }),

  create: repProcedure
    .input(
      z.object({
        firstName: z.string().min(1),
        lastName: z.string().min(1),
        email: z.string().email().optional(),
        phone: z.string().optional(),
        company: z.string().optional(),
        title: z.string().optional(),
        source: z.string().optional(),
        /** Create even though a lead or contact already has this address (F36). */
        allowDuplicate: z.boolean().default(false),
      }),
    )
    .mutation(async ({ ctx, input: raw }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const { allowDuplicate, ...input } = raw;
      // One address, one lead, unless the person creating it says otherwise
      // (audit 2026-10-20, F36): a second lead for a known address was made
      // and nobody was told.
      if (!allowDuplicate) {
        const { findLeadDuplicates, describeLeadDuplicates } = await import("../services/leadDuplicates");
        const dupes = await findLeadDuplicates(ctx.workspace.id, input);
        if (dupes.length > 0) {
          throw new TRPCError({ code: "CONFLICT", message: `Already here: ${describeLeadDuplicates(dupes)}. Open it, or create the lead anyway.` });
        }
      }
      // Apply lead-routing rules first; fall back to creator as owner. Rules on
      // Score see the score the lead is created with, not 0 (audit P13).
      const { routeLeadOwner, createTimeScore, rescoreLead } = await import("./leadScoring");
      const initial = await createTimeScore(ctx.workspace.id, input);
      const routedOwner = await routeLeadOwner(ctx.workspace.id, {
        title: input.title ?? null,
        company: input.company ?? null,
        source: input.source ?? null,
        score: initial.total,
        industry: null,
        country: null,
        state: null,
        city: null,
      });
      const ownerUserId = routedOwner ?? ctx.user.id;
      const r = await db.insert(leads).values({ ...input, workspaceId: ctx.workspace.id, ownerUserId, status: "new" });
      const id = Number((r as any)[0]?.insertId ?? 0);
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "create", entityType: "lead", entityId: id, after: { ...input, ownerUserId, routed: routedOwner != null } });
      // Fire user-defined `record_created` workflow rules (best-effort, non-blocking).
      // Only the keys RECORD_FIELDS declares for a lead are passed: the helper
      // fills any it is not given with null and drops anything else, so the
      // builder's condition list and this payload cannot drift apart, and a
      // webhook action does not POST the person's phone number to a
      // customer-configured URL. `score`/`grade` are deliberately absent —
      // leadScoring writes them after the insert, so at this moment they are
      // only ever the column default (2026-09-20).
      if (id) {
        void import("../services/workflowEngine")
          .then((m) => m.fireRecordCreated(ctx.workspace.id, "lead", id, {
            company: input.company, title: input.title, source: input.source,
            email: input.email, status: "new",
          }, ownerUserId))
          .catch(() => { /* workflow firing is best-effort */ });
        // Scored on creation (audit P12), without a model call.
        await rescoreLead(ctx.workspace.id, id);
        // A rule gave it to somebody else: they are told, as for a form's lead.
        if (routedOwner != null && routedOwner !== ctx.user.id) {
          await notifyLeadRouted({
            workspaceId: ctx.workspace.id, ownerUserId: routedOwner, leadId: id,
            name: `${input.firstName} ${input.lastName}`, company: input.company,
            source: input.source ?? "manual", how: `was added by ${ctx.user.name?.trim() || "a teammate"}`,
          });
        }
      }
      return { id, ownerUserId, routed: routedOwner != null };
    }),

  update: repProcedure.input(z.object({ id: z.number(), patch: LEAD_PATCH })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const [before] = await db.select().from(leads).where(and(eq(leads.id, input.id), eq(leads.workspaceId, ctx.workspace.id)));
    if (!before) throw new TRPCError({ code: "NOT_FOUND" });
    await assertOwnerInWorkspace(ctx.workspace.id, input.patch.ownerUserId);
    if (Object.keys(input.patch).length === 0) return { ok: true };
    // As for a contact: a new address drops "has left the company", which was about the old one.
    const readdressed = input.patch.email !== undefined && (input.patch.email ?? "").trim().toLowerCase() !== (before.email ?? "").trim().toLowerCase();
    if (readdressed) emailTyped(input.patch.email);
    const returned = readdressed && markedDeparted(before.customFields) ? { customFields: { ...(before.customFields as Record<string, unknown>), departed: false } } : {};
    await db.update(leads).set({ ...input.patch, ...returned }).where(and(eq(leads.id, input.id), eq(leads.workspaceId, ctx.workspace.id)));
    if (readdressed) await carryCorrectedAddress(db, ctx.workspace.id, { on: { leadId: input.id }, from: before.email, to: input.patch.email, actorUserId: ctx.user.id });
    await carryCorrectedDetails(db, ctx.workspace.id, { on: { leadId: input.id }, before, after: input.patch, actorUserId: ctx.user.id });
    await followLeadsCompany(ctx.workspace.id, input.id, before.company, input.patch.company);
    await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "lead", entityId: input.id, before, after: input.patch });

    // record_updated was offered in the rule builder but had no dispatch site
    // anywhere, so rules using it sat at fireCount 0 forever. The shared helper
    // builds the merged post-update row plus `changed` (the patched field
    // names), so all three entities report the same shape.
    void import("../services/workflowEngine")
      .then((m) => m.fireRecordUpdated(ctx.workspace.id, "lead", input.id, before, input.patch, before.ownerUserId ?? null))
      .catch(() => { /* workflow firing is best-effort */ });

    // Sequences can be configured to auto-enrol on a status change. That
    // trigger existed and was tested but nothing ever fired it.
    const newStatus = (input.patch as Record<string, unknown>).status;
    if (typeof newStatus === "string" && newStatus !== before.status) {
      void import("../sequenceEngine")
        .then((m) => m.autoEnrollByTriggers({
          kind: "status_change",
          workspaceId: ctx.workspace.id,
          leadId: input.id,
          newStatus,
        }))
        .catch((e) => console.error(`[CRM] lead ${input.id} auto-enroll failed:`, e));
    }
    return { ok: true };
  }),

  delete: repProcedure.input(z.object({ id: z.number() })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const [before] = await db.select().from(leads).where(and(eq(leads.id, input.id), eq(leads.workspaceId, ctx.workspace.id)));
    await db.delete(leads).where(and(eq(leads.id, input.id), eq(leads.workspaceId, ctx.workspace.id)));
    // A People row converted to this lead must not keep pointing at it (R33):
    // promoteToLead and the "Saved" count read linkedLeadId as "has a lead".
    if (before) {
      await db.update(prospects).set({ linkedLeadId: null })
        .where(and(eq(prospects.workspaceId, ctx.workspace.id), eq(prospects.linkedLeadId, input.id)));
    }
    await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "delete", entityType: "lead", entityId: input.id, before });
    return { ok: true, ...(await letGoOf(db, { workspaceId: ctx.workspace.id, actorUserId: ctx.user.id }, { lead: before ? [before.id] : [] })) };
  }),

  bulkDelete: repProcedure
    .input(z.object({ ids: z.array(z.number()).min(1).max(500) }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const rows = await db
        .select({ id: leads.id })
        .from(leads)
        .where(and(eq(leads.workspaceId, ctx.workspace.id), inArray(leads.id, input.ids)));
      if (rows.length === 0) return { deleted: 0, tasksCancelled: 0, sequencesStopped: 0 };
      await db.delete(leads).where(and(eq(leads.workspaceId, ctx.workspace.id), inArray(leads.id, rows.map((r) => r.id))));
      await db.update(prospects).set({ linkedLeadId: null })
        .where(and(eq(prospects.workspaceId, ctx.workspace.id), inArray(prospects.linkedLeadId, rows.map((r) => r.id))));
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "delete", entityType: "lead_bulk", entityId: 0, after: { ids: rows.map((r) => r.id) } });
      return { deleted: rows.length, ...(await letGoOf(db, { workspaceId: ctx.workspace.id, actorUserId: ctx.user.id }, { lead: rows.map((r) => r.id) })) };
    }),

  /**
   * What converting this lead would match (audit 2026-10-20, R8): accounts it
   * may already be — its work-email domain, then its company name — and a
   * contact that already has its address. The convert dialog shows these
   * before anything is created.
   */
  convertPreview: workspaceProcedure.input(z.object({ id: z.number() })).query(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const [lead] = await db.select().from(leads).where(and(eq(leads.id, input.id), eq(leads.workspaceId, ctx.workspace.id)));
    if (!lead) throw new TRPCError({ code: "NOT_FOUND" });
    const accountMatches = await accountMatchesForLead(db, ctx.workspace.id, lead);
    const contactId = lead.email ? await findContactByEmail(db, ctx.workspace.id, lead.email) : null;
    const [contactMatch] = contactId
      ? await db.select({ id: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName, email: contacts.email, accountId: contacts.accountId })
        .from(contacts).where(and(eq(contacts.id, contactId), eq(contacts.workspaceId, ctx.workspace.id))).limit(1)
      : [];
    // Who the new records go to unless the converter picks someone (audit
    // 2026-10-20, F31): the lead's owner, while they still work here.
    const leadOwnerId = await activeOwnerOrNull(ctx.workspace.id, lead.ownerUserId);
    // In People already, as the new contact will be joined to them (2027-01-01).
    const { findPersonForRow } = await import("../services/personLink");
    const { person } = contactMatch ? { person: null } : await findPersonForRow(ctx.workspace.id, {
      id: lead.id, campaignId: 0, sourceType: "contact", firstName: lead.firstName, lastName: lead.lastName, email: lead.email ?? null, linkedinUrl: null,
      phone: lead.phone ?? null, title: lead.title ?? null, companyName: lead.company ?? null, companyDomain: businessDomainFromEmail(lead.email) || null,
    });
    return {
      alreadyConverted: lead.status === "converted",
      accountMatches,
      inPeople: person ? { id: person.id, name: [person.firstName, person.lastName].filter(Boolean).join(" ") } : null,
      // What a deal with them would be about.
      productId: await dealIsAbout(db, ctx.workspace.id, { relatedType: "lead", relatedId: lead.id }),
      // So that nobody makes the same deal twice.
      openDeals: await openDealsAt(db, ctx.workspace.id, accountMatches.map((a) => a.id)),
      leadOwnerLeft: !!lead.ownerUserId && !leadOwnerId,
      contactMatch: contactMatch ?? null,
      newAccountName: lead.company ?? `${lead.firstName} ${lead.lastName}`,
      leadOwnerUserId: leadOwnerId,
    };
  }),

  /**
   * Convert a lead → account + contact (+ an opportunity, only if asked).
   *
   * Audit 2026-10-20, R8: a double click converted twice; every conversion
   * made a NEW account and contact, so a second person from Acme made a
   * second Acme; and it always invented a $25,000, 25% deal in a stage key
   * ("discovery") the pipeline might not have. Now the lead is claimed first
   * (a second convert is refused), the account and contact are the ones the
   * user picked — or the match, when they said nothing — and a deal is made
   * only on request, with the value given, in the default pipeline's first
   * open stage. The writes run in one transaction: a failure leaves the lead
   * unconverted and nothing half-made.
   *
   * accountId / contactId: a number uses that record; null forces a new one;
   * omitted takes the match if there is one.
   */
  convert: repProcedure
    .input(z.object({
      id: z.number(),
      accountId: z.number().int().positive().nullable().optional(),
      contactId: z.number().int().positive().nullable().optional(),
      createOpportunity: z.boolean().default(false),
      opportunityValue: z.number().min(0).optional(),
      opportunityName: z.string().trim().min(1).max(200).optional(),
      /** What the deal is about. Absent: what they came in about, or are being sold; null: nothing in particular. */
      productId: optId,
      /** Who owns what this creates; omitted keeps the lead's owner (F31). */
      ownerUserId: z.number().int().positive().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const ws = ctx.workspace.id;
      const [lead] = await db.select().from(leads).where(and(eq(leads.id, input.id), eq(leads.workspaceId, ws)));
      if (!lead) throw new TRPCError({ code: "NOT_FOUND" });
      if (lead.status === "converted") throw new TRPCError({ code: "CONFLICT", message: "This lead was already converted." });
      await assertRowInWorkspace(db, "account", input.accountId, ws);
      await assertRowInWorkspace(db, "contact", input.contactId, ws);
      await assertOwnerInWorkspace(ws, input.ownerUserId);
      // The lead keeps its owner through the conversion (audit 2026-10-20,
      // F31): the new company, contact and deal took the converting user. A
      // pick in the dialog wins; a lead owner who has left falls back to the
      // converter, as the territory owner does below.
      const keptOwner = input.ownerUserId ?? (await activeOwnerOrNull(ws, lead.ownerUserId)) ?? ctx.user.id;

      const convName = lead.company ?? `${lead.firstName} ${lead.lastName}`;
      const domain = businessDomainFromEmail(lead.email) || null;
      // An account this creates is routed by the territory rules, as one
      // created on its own is (R42): a lead carries only its company, so the
      // rules that can match are "company contains" and those with no
      // condition. A routed owner who has left is skipped for the converter.
      const territory = await applyTerritoryRules(db, ws, { company: convName });
      const territoryOwner = await activeOwnerOrNull(ws, territory?.ownerUserId);
      // The deal's stage: the first OPEN stage, by flags, of its product's pipeline or the default one.
      let deal: { pipelineId: number | null; productId: number | null; key: string; winProb: number; meta: { isWon: boolean; isLost: boolean } } | null = null;
      if (input.createOpportunity) {
        await assertInWorkspace(db, products, input.productId, ws, "Product");
        const productId = input.productId !== undefined ? input.productId : await dealIsAbout(db, ws, { relatedType: "lead", relatedId: lead.id });
        const opening = await openingStageFor(db, ws, productId);
        if (!opening) throw new TRPCError({ code: "BAD_REQUEST", message: "The default pipeline has no open stage to put the deal in." });
        deal = { ...opening, productId, winProb: opening.meta.defaultWinProb ?? 20 };
      }

      const done = await db.transaction(async (tx) => {
        // Claim the lead before creating anything: of two converts, one lands.
        const claim = await tx.update(leads).set({ status: "converted" })
          .where(and(eq(leads.id, lead.id), eq(leads.workspaceId, ws), ne(leads.status, "converted")));
        if (affectedRowsOf(claim) !== 1) {
          throw new TRPCError({ code: "CONFLICT", message: "This lead was already converted." });
        }

        let accountId = input.accountId ?? null;
        if (accountId == null && input.accountId === undefined) accountId = (await accountMatchesForLead(tx, ws, lead))[0]?.id ?? null;
        const accountCreated = accountId == null;
        if (accountCreated) {
          const accR = await tx.insert(accounts).values({
            workspaceId: ws, name: convName, domain: domain ?? undefined, ...normalizedAccountFields(convName, domain),
            ownerUserId: input.ownerUserId ?? territoryOwner ?? keptOwner, territoryId: territory?.territoryId ?? undefined,
          });
          accountId = Number((accR as any)[0]?.insertId ?? 0);
        }

        let contactId = input.contactId ?? null;
        if (contactId == null && input.contactId === undefined && lead.email) contactId = await findContactByEmail(tx, ws, lead.email);
        const contactCreated = contactId == null;
        if (contactCreated) {
          const conR = await tx.insert(contacts).values({
            workspaceId: ws, accountId: accountId!, firstName: lead.firstName, lastName: lead.lastName, email: lead.email, phone: lead.phone, title: lead.title, isPrimary: true, ownerUserId: keptOwner,
          });
          contactId = Number((conR as any)[0]?.insertId ?? 0);
        }

        let opportunityId: number | null = null;
        if (deal) {
          const oR = await tx.insert(opportunities).values({
            workspaceId: ws, accountId: accountId!, pipelineId: deal.pipelineId, productId: deal.productId,
            name: input.opportunityName ?? `${convName} – New opportunity`,
            stage: deal.key, value: String(input.opportunityValue ?? 0), winProb: deal.winProb, ownerUserId: keptOwner,
            ...stageDatesForNewDeal(deal.meta),
          } as never);
          opportunityId = Number((oR as any)[0]?.insertId ?? 0);
          // The deal is with the person who asked (2027-01-01): it knew only their company.
          await putOnDeal(tx, { workspaceId: ws, opportunityId, contactId });
        }

        await tx.update(leads).set({
          convertedAccountId: accountId,
          convertedContactId: contactId,
          convertedOpportunityId: opportunityId,
        }).where(and(eq(leads.id, lead.id), eq(leads.workspaceId, ws)));
        return { accountId: accountId!, contactId: contactId!, opportunityId, accountCreated, contactCreated };
      });
      const { accountId, contactId, opportunityId } = done;
      if (opportunityId) await stopCampaignsFor(db, ws, { deal: opportunityId });

      if (done.contactCreated) {
        // People-as-master (0160): the converted lead's contact links to a
        // canonical People record too. Fire-and-forget; backfill heals misses.
        void import("../services/personLink")
          .then((m) => m.upsertPersonForContact(ws, {
            id: contactId, firstName: lead.firstName, lastName: lead.lastName,
            email: lead.email ?? null, phone: lead.phone ?? null, title: lead.title ?? null,
            linkedinUrl: null, companyName: lead.company ?? null, companyDomain: domain,
          }))
          .catch((e) => console.error("[personLink] lead-convert link failed:", (e as Error).message));
      }

      // Follow the conversion through to People (audit 2026-09-20): prospect
      // rows that pointed at this LEAD keep working after it converts — the
      // meeting autopilot's owner lookup, the company profile and enrichment
      // all prefer linkedContactId, and without this writeback they saw a
      // converted lead as still lead-only. Best-effort, never blocks convert.
      try {
        await db.update(prospects)
          .set({ linkedContactId: contactId, accountId } as never)
          .where(and(
            eq(prospects.workspaceId, ws),
            eq(prospects.linkedLeadId, lead.id),
            isNull(prospects.linkedContactId),
          ));
        if (done.contactCreated) {
          await db.insert(contactAccountLinks).values({
            workspaceId: ws,
            personType: "contact",
            personId: contactId,
            accountId,
            relationshipType: "current_employer",
            titleAtCompany: lead.title ?? null,
            sourceType: "lead_convert",
          } as never);
        }
      } catch (e) {
        console.error("[crm.convert] prospect/account-link writeback failed:", (e as Error).message);
      }

      await recordAudit({ workspaceId: ws, actorUserId: ctx.user.id, action: "update", entityType: "lead", entityId: lead.id, after: { converted: true, accountId, contactId, opportunityId, accountCreated: done.accountCreated, contactCreated: done.contactCreated } });
      /**
       * Conversion is up to three record events at once. Fired after the
       * audit, and only for records this conversion CREATED — a reused
       * contact was created long ago.
       *
       * No record_created for the ACCOUNT — accounts are out of scope for v1
       * (runAction's update_field/enroll_sequence/send_email_draft all reject
       * an account, so such a rule would fail on three of the eight actions).
       */
      void import("../services/workflowEngine")
        .then(async (m) => {
          // `source: "lead_convert"` is the key a rule uses to EXCLUDE the
          // events one conversion click emits — it is in the contact and
          // lead field vocabularies for that reason.
          if (done.contactCreated) {
            await m.fireRecordCreated(ws, "contact", contactId, {
              email: lead.email, title: lead.title, accountId, source: "lead_convert",
            }, keptOwner);
          }
          if (opportunityId && deal) {
            await m.fireRecordCreated(ws, "opportunity", opportunityId, {
              name: input.opportunityName ?? `${convName} – New opportunity`,
              stage: deal.key, value: Number(input.opportunityValue ?? 0), winProb: deal.winProb, accountId,
            }, keptOwner);
          }
          // The "when a lead converts" rule people actually want.
          await m.fireRecordUpdated(ws, "lead", lead.id, lead, {
            status: "converted", convertedAccountId: accountId,
            convertedContactId: contactId, convertedOpportunityId: opportunityId,
          }, lead.ownerUserId ?? null);
        })
        .catch(() => { /* workflow firing is best-effort */ });
      return { accountId, contactId, opportunityId, accountCreated: done.accountCreated, contactCreated: done.contactCreated };
    }),

  // leads.rescore is gone (audit 2026-10-20, P39, R84): an older scorer that
  // ignored the workspace's tier thresholds, added Math.random() when the
  // model failed, and was open to the assistant. leadScoring.recompute is the
  // scorer; no screen called this one.

  /**
   * Send one email to several leads (audit 2026-10-20, R5): each through
   * sendAdHocEmail, so every lead gets the same checks and the same delivery,
   * one result per lead. The Leads page looped the single send from the
   * browser, so a select-all of hundreds sent hundreds one request at a time
   * and reported only a count. Capped: a person's ad-hoc send is not a
   * campaign, and the cap keeps one click inside one request.
   */
  sendAdHocEmailBulk: repProcedure
    .input(z.object({
      leadIds: z.array(z.number().int().positive()).min(1).max(LEAD_BULK_SEND_MAX, `Send to at most ${LEAD_BULK_SEND_MAX} leads at a time — add more to a sequence instead.`),
      subject: z.string().min(1),
      body: z.string().min(1),
      aiGenerated: z.boolean().default(false),
      fromAccountId: z.number().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      // Refused as a whole while paused, before any lead is tried.
      await assertOutboundNotPaused(ctx.workspace.id);
      const { appRouter } = await import("../routers");
      const caller = appRouter.createCaller(ctx as never);
      const results: Array<{ leadId: number; ok: boolean; error?: string }> = [];
      for (const leadId of Array.from(new Set(input.leadIds))) {
        try {
          await caller.leads.sendAdHocEmail({ leadId, subject: input.subject, body: input.body, aiGenerated: input.aiGenerated, fromAccountId: input.fromAccountId });
          results.push({ leadId, ok: true });
        } catch (e) {
          results.push({ leadId, ok: false, error: ((e as Error)?.message ?? String(e)).slice(0, 300) });
        }
      }
      return { sent: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results };
    }),

  /** Send an ad-hoc email to a lead and log it in the timeline */
  /**
   * Send an ad-hoc email to a single lead. Same delivery path as
   * contacts.sendAdHocEmail — adapter resolution, merge-field rendering,
   * signature append, tracking opt-in — just sourced from the lead row.
   */
  sendAdHocEmail: repProcedure
    .input(
      z.object({
        leadId: z.number(),
        subject: z.string().min(1),
        body: z.string().min(1),
        aiGenerated: z.boolean().default(false),
        fromAccountId: z.number().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      // Pause all outbound holds person sends too (owner, 2026-10-06: "Block everything").
      await assertOutboundNotPaused(ctx.workspace.id);
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const [lead] = await db
        .select()
        .from(leads)
        .where(and(eq(leads.id, input.leadId), eq(leads.workspaceId, ctx.workspace.id)));
      if (!lead) throw new TRPCError({ code: "NOT_FOUND" });
      if (!lead.email)
        throw new TRPCError({ code: "BAD_REQUEST", message: "Lead has no email address" });

      // Suppression check — refuse to send if lead.email is on the
      // workspace's suppression list. Surface a clear error rather than
      // silently dropping (the lead path sends to a single recipient).
      // Both lists, by address, profile and person; not by company domain (O34).
      const stopped = await findSuppression(
        ctx.workspace.id, { email: lead.email, linkedinUrl: leadLinkedinUrl(lead.customFields), personId: await personIdForLead(ctx.workspace.id, lead.id) }, "email", { domain: false },
      );
      if (stopped) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: `Not sent: this person's ${describeSuppression(stopped)}.`,
        });
      }

      // ── Resolve sending account (the contacts path's rule) ────────────
      const fromAccount = await mailboxForPerson(db, { workspaceId: ctx.workspace.id, userId: ctx.user.id, accountId: input.fromAccountId });
      const adapter = createEmailAdapter(fromAccount);

      // Sender + signature precedence (user override → workspace default).
      const [senderRow] = await db
        .select({ name: users.name, email: users.email, emailSignature: users.emailSignature })
        .from(users)
        .where(eq(users.id, ctx.user.id))
        .limit(1);
      const senderName = senderRow?.name ?? fromAccount.fromName ?? fromAccount.name ?? "";
      const senderEmail = senderRow?.email ?? fromAccount.fromEmail ?? "";
      const [wsSettings] = await db
        .select({ emailSignature: workspaceSettings.emailSignature, emailOpenTracking: workspaceSettings.emailOpenTracking, emailClickTracking: workspaceSettings.emailClickTracking })
        .from(workspaceSettings)
        .where(eq(workspaceSettings.workspaceId, ctx.workspace.id))
        .limit(1);
      const userSignature = senderRow?.emailSignature?.trim() ?? "";
      const workspaceSignature =
        userSignature.length > 0 ? userSignature : (wsSettings?.emailSignature ?? "").trim();
      const bodyMentionsSignatureToken = /\{\{\s*signature\s*\}\}/i.test(input.body);

      // {{senderTitle}} / {{senderCompany}} — same omission that was fixed for
      // the CONTACT send path a few hundred lines above and in sequences.ts, and
      // missed here. renderMergeFields returns `hit ?? match`, so an absent key
      // is emitted VERBATIM: a prospect received the literal "{{senderCompany}}".
      // Two of the Email Builder's starter templates bake that token into their
      // footer, so it did not need anyone to type it.
      const [adHocSenderMember] = await db
        .select({ title: workspaceMembers.title })
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, ctx.workspace.id),
            eq(workspaceMembers.userId, ctx.user.id),
          ),
        )
        .limit(1);

      // Merge fields (leads carry their own company string — no join).
      const mergeVars: Record<string, string> = {
        firstName: printableName(lead.firstName),
        lastName: printableName(lead.lastName),
        fullName: printableName(lead.firstName, lead.lastName),
        email: lead.email ?? "",
        title: lead.title ?? "",
        company: lead.company ?? "",
        accountName: lead.company ?? "",
        senderName,
        senderEmail,
        senderTitle: adHocSenderMember?.title ?? "",
        senderCompany: ctx.workspace.name ?? "",
        bookingLink: await resolveBookingUrl(ctx.workspace.id, ctx.user.id),
        signature: workspaceSignature,
      };
      // Scrubbed at the send boundary, as the contact send is: a tag nothing
      // fills must not reach the lead in its braces.
      const renderedSubject = scrubForSend(renderMergeFields(input.subject, mergeVars), "leads.send.subject");
      const mergeVarsNoSig = { ...mergeVars, signature: "" };
      const renderedBody = scrubForSend(renderMergeFields(input.body, mergeVarsNoSig), "leads.send.body");
      // Same format contract as the contacts path — see shared/emailBody.
      const bodyIsHtml = isHtmlBody(renderedBody);
      const renderedBodyPlain = bodyIsHtml ? htmlBodyToText(renderedBody) : renderedBody;
      const renderedBodyText = bodyMentionsSignatureToken
        ? (() => {
            const withSig = scrubForSend(renderMergeFields(input.body, mergeVars), "leads.send.bodyText");
            return bodyIsHtml ? htmlBodyToText(withSig) : withSig;
          })()
        : workspaceSignature
          ? `${renderedBodyPlain.replace(/\s+$/, "")}\n\n${workspaceSignature}`
          : renderedBodyPlain;
      const bodyHtmlBlock = bodyIsHtml
        ? renderedBody
        : renderedBody
            .split("\n")
            .map((line) => `<p style="margin:0 0 8px">${escapeHtmlWithLinks(line)}</p>`)
            .join("");
      const sigHtmlBlock = workspaceSignature
        ? `<div style="margin-top:18px;color:#555;line-height:1.4">${workspaceSignature.split("\n").map(escapeHtml).join("<br>")}</div>`
        : "";
      const unsubscribeUrl = makeUnsubscribeUrl(getAppBaseUrl(), ctx.workspace.id, lead.email);
      const fullBodyHtml = bodyHtmlBlock + sigHtmlBlock + unsubscribeFooterHtml(unsubscribeUrl);
      const fullBodyText = renderedBodyText + unsubscribeFooterText(unsubscribeUrl);
      // A signed visitor id on links to the workspace's own site (F40), while click tracking is on.
      const withVisitorIds = await addVisitorIdsToEmail(ctx.workspace.id, { leadId: lead.id }, { html: fullBodyHtml, text: fullBodyText });
      // As for a contact: our own open image where the mailbox reports none.
      const track = trackingChoice(wsSettings);
      const tracked = withOpenImage(fromAccount, track, withVisitorIds.html);

      let sentMessageId: string | undefined;
      let sentRfcMessageId: string | undefined; // the Message-ID header, for reply matching (F5)
      let deliveryError: string | undefined;
      try {
        await assertSendAllowed(ctx.workspace.id, fromAccount.id);
        const sendRes = await adapter.sendEmail({
          fromEmail: fromAccount.fromEmail,
          fromName: fromAccount.fromName ?? fromAccount.name,
          to: lead.email,
          subject: renderedSubject,
          bodyHtml: tracked.html,
          bodyText: withVisitorIds.text,
          track,
          // Sitewide email log (migration 0163). The draft is written below,
          // only on success, so the log row is linked to it afterwards by
          // message id — see linkEmailLogToDraft.
          logMeta: {
            source: input.aiGenerated ? "ai_draft" : "crm",
            leadId: lead.id,
            userId: ctx.user.id,
          },
          headers: unsubscribeHeaders(getAppBaseUrl(), ctx.workspace.id, lead.email),
        });
        sentMessageId = sendRes.messageId;
        sentRfcMessageId = sendRes.rfcMessageId || undefined;
      } catch (err) {
        deliveryError = err instanceof Error ? err.message : String(err);
        console.error(
          `[leads.sendAdHocEmail] delivery failed for lead ${lead.id} (${lead.email}): ${deliveryError}`,
        );
      }

      if (sentMessageId) {
        const inserted = await db.insert(emailDrafts).values({
          workspaceId: ctx.workspace.id,
          toLeadId: lead.id,
          toEmail: lead.email,
          subject: renderedSubject,
          body: renderedBodyText,
          status: "sent",
          aiGenerated: input.aiGenerated,
          createdByUserId: ctx.user.id,
          sentAt: new Date(),
          trackingToken: tracked.token ?? sentMessageId.slice(0, 64),
          messageId: sentRfcMessageId ? sentRfcMessageId.slice(0, 500) : null,
        });
        // Join the log row to the draft that owns this send's open/click
        // counters, so the Emails page can show them (migration 0163).
        const draftId = insertIdOf(inserted);
        if (draftId) await linkEmailLogToDraft(ctx.workspace.id, sentMessageId, draftId);
        await db.insert(activities).values({
          workspaceId: ctx.workspace.id,
          type: "email",
          relatedType: "lead",
          relatedId: lead.id,
          subject: renderedSubject,
          body: renderedBodyText,
          actorUserId: ctx.user.id,
          occurredAt: new Date(),
        });
      }

      await recordAudit({
        workspaceId: ctx.workspace.id,
        actorUserId: ctx.user.id,
        action: "create",
        entityType: "email_draft",
        entityId: 0,
        after: {
          leadId: lead.id,
          subject: renderedSubject,
          aiGenerated: input.aiGenerated,
          fromAccountId: fromAccount.id,
          deliveryStatus: sentMessageId ? "sent" : "failed",
          messageId: sentMessageId,
          error: deliveryError,
        },
      });

      if (sentMessageId) {
        return {
          ok: true,
          status: "sent" as const,
          messageId: sentMessageId,
          fromAccount: { id: fromAccount.id, name: fromAccount.name, fromEmail: fromAccount.fromEmail },
        };
      }
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: deliveryError ?? "Unknown delivery error",
      });
    }),
});

/* ──────────────────────────────────────────────────────────────────────── */

/**
 * What a board shows: one pipeline, optionally one owner, optionally deals
 * closing in one range (audit 2026-10-20, U13, batch CONB: the owner and
 * close-date filters are controls on the one deal board, and every read the
 * board makes — columns, counts, header numbers, forecast, export, AI
 * snapshots — takes the same scope, so they keep counting the same deals).
 */
const BOARD_SCOPE_FIELDS = {
  ownerUserId: z.number().optional(),
  pipelineId: z.number().optional(),
  closeRange: z.enum(CLOSE_RANGES).optional(),
  /** Deals about this product only (owner, 2027-01-01). */
  productId: z.number().int().positive().optional(),
};
export const BOARD_SCOPE = z.object(BOARD_SCOPE_FIELDS).optional();
type BoardScope = z.infer<typeof BOARD_SCOPE>;
/** Deals a won or lost column shows, latest first (X4.1); boardTotals counts them all. */
export const BOARD_CLOSED_LIMIT = 50;
const BOARD_SCOPE_WITH_LIMIT = z.object({
  ...BOARD_SCOPE_FIELDS,
  closedLimit: z.number().int().min(1).max(500).optional(),
}).optional();

/** The close-date range's bounds for this workspace: its day and its fiscal quarter. */
async function closeBoundsFor(workspaceId: number, range: CloseRange | undefined) {
  if (!range) return null;
  const rs = await getRevenueSettings(workspaceId);
  return closeRangeBounds(range, rs.timezone, new Date(), rs.fiscalYearStartMonth);
}
/** Deals opportunities.list returns when the caller names no limit (X4.1). */
export const OPPORTUNITY_LIST_DEFAULT = 200;

/**
 * The deals on a board, as a WHERE: the pipeline's own (and, for the default
 * pipeline, those with no pipeline), optionally one owner's. Null when the
 * pipeline is not this workspace's.
 */
export async function boardScopeWhere(db: NonNullable<Awaited<ReturnType<typeof getDb>>>, workspaceId: number, scope: BoardScope) {
  const owner = scope?.ownerUserId ? eq(opportunities.ownerUserId, scope.ownerUserId) : undefined;
  const about = scope?.productId ? eq(opportunities.productId, scope.productId) : undefined;
  const b = await closeBoundsFor(workspaceId, scope?.closeRange);
  const close = !b ? undefined
    : b.none ? isNull(opportunities.closeDate)
    // A deal with no close date is in no range but "none" (SQL's NULL < x is not true; said outright).
    : and(isNotNull(opportunities.closeDate), b.from ? gte(opportunities.closeDate, b.from) : undefined, b.before ? lt(opportunities.closeDate, b.before) : undefined);
  if (!scope?.pipelineId) return and(eq(opportunities.workspaceId, workspaceId), owner, about, close);
  const [pipeline] = await db.select({ id: crmPipelines.id, isDefault: crmPipelines.isDefault }).from(crmPipelines)
    .where(and(eq(crmPipelines.id, scope.pipelineId), eq(crmPipelines.workspaceId, workspaceId)));
  if (!pipeline) return null;
  return and(boardDealsWhere(workspaceId, pipeline), owner, about, close);
}

/** Deal metrics for what a board shows (R39): the same pipeline, owner and product rule as boardScopeWhere. */
async function scopedMetricDeals(db: NonNullable<Awaited<ReturnType<typeof getDb>>>, workspaceId: number, scope: BoardScope) {
  const all = await loadMetricDeals(db, workspaceId, { ownerUserId: scope?.ownerUserId ?? null });
  // The close-date range, the same bounds boardScopeWhere puts in SQL (U13).
  const b = await closeBoundsFor(workspaceId, scope?.closeRange);
  const deals = all.filter((d) => (!b || closeDateIn(d.closeDate, b)) && (!scope?.productId || d.productId === scope.productId));
  if (!scope?.pipelineId) return deals;
  const [pipeline] = await db.select({ id: crmPipelines.id, isDefault: crmPipelines.isDefault }).from(crmPipelines)
    .where(and(eq(crmPipelines.id, scope.pipelineId), eq(crmPipelines.workspaceId, workspaceId)));
  if (!pipeline) return [];
  return deals.filter((d) => d.pipelineId === pipeline.id || (d.pipelineId == null && !!pipeline.isDefault));
}

/** The deals in a product's own pipeline that name no product are about it: how many that was. */
async function dealsHereAreAbout(db: NonNullable<Awaited<ReturnType<typeof getDb>>>, workspaceId: number, pipelineId: number, productId: number | null | undefined): Promise<number> {
  if (!productId) return 0;
  return affectedRowsOf(await db.update(opportunities).set({ productId })
    .where(and(eq(opportunities.workspaceId, workspaceId), eq(opportunities.pipelineId, pipelineId), isNull(opportunities.productId))));
}

/**
 * A deal now about another product goes to that product's own pipeline, or out
 * of one that is for something else. Left where it was, it would be missing
 * from the board its product opens. The name of where it went; null: it stays.
 */
async function followItsProduct(db: NonNullable<Awaited<ReturnType<typeof getDb>>>, workspaceId: number, deal: { id: number; pipelineId: number | null }, productId: number | null, actorUserId: number): Promise<string | null> {
  const all = await db.select({ id: crmPipelines.id, name: crmPipelines.name, isDefault: crmPipelines.isDefault, productId: crmPipelines.productId }).from(crmPipelines)
    .where(eq(crmPipelines.workspaceId, workspaceId)).orderBy(crmPipelines.sortOrder, crmPipelines.id);
  const usual = all.find((p) => p.isDefault);
  const from = deal.pipelineId == null ? usual : all.find((p) => p.id === deal.pipelineId);
  if (!from || (productId != null && from.productId === productId)) return null;
  const to = (productId == null ? undefined : all.find((p) => p.productId === productId)) ?? (from.productId == null ? undefined : usual);
  if (!to || to.id === from.id) return null;
  const why = productId != null && to.productId === productId ? "Its product has its own pipeline" : "No longer about that pipeline's product";
  await moveDealsToPipeline(db, { workspaceId, from, toPipelineId: to.id, actorUserId, which: eq(opportunities.id, deal.id), note: `${why}: moved to "${to.name}"` });
  return to.name;
}

export const opportunitiesRouter = router({
  /**
   * Deals, newest first. Every filter runs in SQL (audit 2026-10-20, R66):
   * this read every deal in the workspace and filtered in JS, and the company
   * page loaded all of them to show one account's. `accountId`, `openOnly`
   * and `limit` let a page ask for what it shows.
   */
  list: workspaceProcedure
    .input(z.object({
      stage: z.string().optional(),
      ownerOnly: z.boolean().optional(),
      accountId: z.number().int().positive().optional(),
      openOnly: z.boolean().optional(),
      /** Deal name contains (X4.1): the pickers search instead of loading every deal. */
      search: z.string().trim().max(200).optional(),
      /** These deals only (X4.1): a page naming the deals it shows, e.g. Quotes. */
      ids: z.array(z.number().int().positive()).max(500).optional(),
      limit: z.number().int().min(1).max(1000).optional(),
    }).optional())
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) return [];
      // No ids named is no deals, not every deal.
      if (input?.ids && input.ids.length === 0) return [];
      const closed = input?.openOnly ? await closedStageKeys(db, ctx.workspace.id) : [];
      const s = input?.search ?`%${input.search.replace(/[\\%_]/g, (m) => `\\${m}`)}%` : null;
      // Capped (audit 2026-10-20, X4.1): with no limit this read every deal in
      // the workspace. A caller wanting more asks, up to 1,000.
      return db.select().from(opportunities)
        .where(and(
          eq(opportunities.workspaceId, ctx.workspace.id),
          input?.stage ? eq(opportunities.stage, input.stage) : undefined,
          input?.ownerOnly ? eq(opportunities.ownerUserId, ctx.user.id) : undefined,
          input?.accountId ? eq(opportunities.accountId, input.accountId) : undefined,
          closed.length > 0 ? notInArray(opportunities.stage, closed) : undefined,
          s ? like(opportunities.name, s) : undefined,
          input?.ids ? inArray(opportunities.id, input.ids) : undefined,
        ))
        .orderBy(desc(opportunities.updatedAt), desc(opportunities.id))
        .limit(input?.limit ?? OPPORTUNITY_LIST_DEFAULT);
    }),

  /**
   * Kanban board grouped by stage — one pipeline's deals when `pipelineId` is
   * given (its own, plus those with no pipeline on the default board), the
   * same rule the board columns use. Every deal in the workspace was read and
   * the browser threw the other pipelines' away (audit 2026-10-20, L7, R66).
   *
   * Every open deal, and in each won or lost column the latest
   * `closedLimit` (audit 2026-10-20, X4.1): those columns grow forever, and
   * the board drew every deal ever closed. boardTotals counts each column
   * in SQL, so the headers stay exact; boardExport gives the whole board.
   */
  board: workspaceProcedure.input(BOARD_SCOPE_WITH_LIMIT).query(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) return [];
    const where = await boardScopeWhere(db, ctx.workspace.id, input);
    if (!where) return [];
    const closed = await closedStageKeys(db, ctx.workspace.id);
    const closedLimit = input?.closedLimit ?? BOARD_CLOSED_LIMIT;
    const open = await db.select().from(opportunities)
      .where(closed.length ? and(where, notInArray(opportunities.stage, closed)) : where);
    const closedRows = [];
    for (const key of closed) {
      closedRows.push(...(await db.select().from(opportunities)
        .where(and(where, eq(opportunities.stage, key)))
        .orderBy(desc(opportunities.updatedAt), desc(opportunities.id))
        .limit(closedLimit)));
    }
    const rows = [...open, ...closedRows];
    // Names only: every account's every column (inline logos included) made
    // this 2 s for a board with a handful of deals (audit 2026-10-20, L7).
    // And only the board's accounts, not the workspace's.
    const accountIds = Array.from(new Set(rows.map((r) => r.accountId)));
    const acctRows = accountIds.length > 0
      ? await db.select({ id: accounts.id, name: accounts.name }).from(accounts).where(and(eq(accounts.workspaceId, ctx.workspace.id), inArray(accounts.id, accountIds)))
      : [];
    const accMap = new Map(acctRows.map((a) => [a.id, a.name]));
    // How far each is through its stage's steps, where the stage has any.
    const steps = input?.pipelineId ? await stepsDone(db, ctx.workspace.id, input.pipelineId, rows) : null;
    return rows.map((r) => ({ ...r, accountName: accMap.get(r.accountId) ?? "?", steps: steps?.get(r.id) ?? null }));
  }),

  /** What the deal's stage asks for, and which of it is done (services/stageGuide.ts). */
  guide: workspaceProcedure.input(z.object({ id: z.number().int().positive() })).query(async ({ ctx, input }) => {
    const db = await getDb();
    return db ? stageGuide(db, ctx.workspace.id, input.id) : null;
  }),

  /** Tick a step of the stage the deal is in, or take the tick back. */
  markStep: repProcedure
    .input(z.object({ id: z.number().int().positive(), stage: z.string().min(1).max(60), step: z.string().min(1).max(MAX_STEP), done: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      await markStep(db, ctx.workspace.id, ctx.user.id, input);
      return { ok: true };
    }),

  /**
   * Each board column's count, value and average win %, counted in SQL over
   * every deal the board's scope holds (X4.1), so a won or lost column that
   * shows its latest deals still says how many it has.
   */
  boardTotals: workspaceProcedure.input(BOARD_SCOPE).query(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) return [];
    const where = await boardScopeWhere(db, ctx.workspace.id, input);
    if (!where) return [];
    const rows = await db.select({
      stage: opportunities.stage,
      count: sql<number>`count(*)`,
      value: sql<number>`sum(${opportunities.value})`,
      avgWinProb: sql<number>`avg(${opportunities.winProb})`,
    }).from(opportunities).where(where).groupBy(opportunities.stage);
    return rows.map((r) => ({ stage: r.stage, count: Number(r.count), value: Number(r.value ?? 0), avgWinProb: r.avgWinProb == null ? null : Math.round(Number(r.avgWinProb)) }));
  }),

  /** The whole board for its CSV (X4.1): every deal in scope, the export's columns only. */
  boardExport: workspaceProcedure.input(BOARD_SCOPE).query(async ({ ctx, input }) => {
    await checkPermission(ctx, "export_data");
    const db = await getDb();
    if (!db) return [];
    const where = await boardScopeWhere(db, ctx.workspace.id, input);
    if (!where) return [];
    const rows = await db.select({
      id: opportunities.id, name: opportunities.name, stage: opportunities.stage, value: opportunities.value,
      winProb: opportunities.winProb, closeDate: opportunities.closeDate, accountId: opportunities.accountId, productId: opportunities.productId, createdAt: opportunities.createdAt,
    }).from(opportunities).where(where).orderBy(desc(opportunities.id)).limit(20_000);
    const about = new Map((await db.select({ id: products.id, name: products.name }).from(products).where(eq(products.workspaceId, ctx.workspace.id))).map((p) => [p.id, p.name]));
    const accountIds = Array.from(new Set(rows.map((r) => r.accountId)));
    const names = new Map<number, string>();
    for (let i = 0; i < accountIds.length; i += 1000) {
      const part = accountIds.slice(i, i + 1000);
      for (const a of await db.select({ id: accounts.id, name: accounts.name }).from(accounts).where(and(eq(accounts.workspaceId, ctx.workspace.id), inArray(accounts.id, part)))) names.set(a.id, a.name);
    }
    return rows.map(({ accountId, productId, ...r }) => ({ ...r, accountName: names.get(accountId) ?? "", product: about.get(productId ?? 0) ?? "" }));
  }),

  get: workspaceProcedure.input(z.object({ id: z.number() })).query(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const [row] = await db.select().from(opportunities).where(and(eq(opportunities.id, input.id), eq(opportunities.workspaceId, ctx.workspace.id)));
    return row ?? null;
  }),

  /** The deals somebody in People is on, and the open ones at their company, for their page. */
  ofPerson: workspaceProcedure.input(z.object({ prospectId: z.number().int().positive() })).query(async ({ ctx, input }) => {
    const db = await getDb();
    return db ? dealsOfPerson(db, ctx.workspace.id, input.prospectId) : NO_DEALS;
  }),

  /** A product's deals on other boards than the one shown: that one alone would say there are none. */
  elsewhere: workspaceProcedure.input(z.object({ pipelineId: z.number().int().positive(), productId: z.number().int().positive() })).query(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) return [];
    const [all, counts] = await Promise.all([
      db.select({ id: crmPipelines.id, name: crmPipelines.name, isDefault: crmPipelines.isDefault, productId: crmPipelines.productId }).from(crmPipelines)
        .where(eq(crmPipelines.workspaceId, ctx.workspace.id)).orderBy(crmPipelines.sortOrder, crmPipelines.id),
      db.select({ pipelineId: opportunities.pipelineId, n: sql<number>`count(*)` }).from(opportunities)
        .where(and(eq(opportunities.workspaceId, ctx.workspace.id), eq(opportunities.productId, input.productId))).groupBy(opportunities.pipelineId),
    ]);
    return all.filter((p) => p.id !== input.pipelineId).map((p) => ({
      id: p.id, name: p.name,
      /** Another pipeline for the same product: where they belong. */
      forIt: p.productId === input.productId,
      deals: counts.reduce((n, c) => n + (c.pipelineId === p.id || (c.pipelineId == null && p.isDefault) ? Number(c.n) : 0), 0),
    })).filter((p) => p.deals > 0);
  }),

  /** What a deal with this person would be about, for the box that starts one. */
  aboutWhat: workspaceProcedure.input(z.object({ kind: z.enum(["prospect", "contact"]), id: z.number().int().positive() })).query(async ({ ctx, input }) => {
    const db = await getDb();
    return { productId: db ? await dealIsAbout(db, ctx.workspace.id, { relatedType: input.kind, relatedId: input.id }) : null };
  }),

  /** A deal started on a person's or a company's page: in the pipeline's first open stage (2027-01-01). */
  start: repProcedure
    .input(z.object({
      person: z.object({ kind: z.enum(["prospect", "contact"]), id: z.number().int().positive() }).optional(),
      accountId: z.number().int().positive().optional(),
      name: z.string().trim().min(1).max(200), value: z.number().min(0).default(0), closeDate: z.string().max(40).optional(),
      /** What it is about. Absent: what the person is being sold; null: nothing in particular. */
      productId: optId,
    }))
    // Its type is written out: it calls the router this one is part of.
    .mutation(async ({ ctx, input }): Promise<{ id: number; stopped: number }> => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const ws = ctx.workspace.id;
      if (!input.person && !input.accountId) throw new TRPCError({ code: "BAD_REQUEST", message: "Say who the deal is with." });
      await assertInWorkspace(db, products, input.productId, ws, "Product");
      const p = input.person;
      const productId = input.productId !== undefined ? input.productId : p ? await dealIsAbout(db, ws, { relatedType: p.kind, relatedId: p.id }) : null;
      const first = await openingStageFor(db, ws, productId);
      if (!first) throw new TRPCError({ code: "BAD_REQUEST", message: "Your pipeline has no open stage to start a deal in. An admin can add one in Settings." });
      const found = p ? await (p.kind === "prospect" ? withPerson : withContact)(db, ws, ctx.user.id, p.id, { at: input.accountId }) : { accountId: input.accountId!, contactId: null };
      // Through the one place a deal is made: its checks, its record, its rules.
      const { appRouter } = await import("../routers");
      const { id, stopped } = await appRouter.createCaller(ctx).opportunities.create({
        name: input.name, accountId: found.accountId, contactId: found.contactId ?? undefined, value: input.value, productId,
        stage: first.key, pipelineId: first.pipelineId ?? undefined, closeDate: input.closeDate,
      });
      if (p?.kind === "prospect") {
        try { await creditTheCampaign(db, ws, { relatedType: "prospect", relatedId: p.id }, { id, contactId: found.contactId }); }
        catch (e) { console.error("[deals] the campaign's count of deals:", (e as Error).message); }
      }
      return { id, stopped };
    }),

  create: repProcedure
    .input(
      z.object({
        name: z.string().min(1),
        accountId: z.number(),
        value: z.number().min(0).default(0),
        stage: z.string().min(1).max(60).default("discovery"),
        pipelineId: z.number().optional(),
        // Absent: the stage's default win %, not 0 (R36).
        winProb: z.number().min(0).max(100).optional(),
        closeDate: z.string().optional(),
        /** Who at the company it is with (2027-01-01). */
        contactId: z.number().int().positive().optional(),
        /** What it is about. Absent: what its pipeline is for, if that is one product. */
        productId: optId,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      // A deal on another tenant's account surfaced that account through the
      // won-deal → customer path into cs.get (audit 2026-10-20, C8).
      await assertRowInWorkspace(db, "account", input.accountId, ctx.workspace.id);
      await assertRowInWorkspace(db, "pipeline", input.pipelineId, ctx.workspace.id);
      await assertInWorkspace(db, products, input.productId, ctx.workspace.id, "Product");
      if (input.contactId) {
        const [who] = await db.select({ accountId: contacts.accountId }).from(contacts).where(and(eq(contacts.id, input.contactId), eq(contacts.workspaceId, ctx.workspace.id))).limit(1);
        if (who?.accountId !== input.accountId) throw new TRPCError({ code: "BAD_REQUEST", message: "That person isn't at this company. Pick somebody who is, or leave it empty." });
      }
      // The same rule a move obeys (R20): a stage the deal's pipeline has no
      // column for strands it off every board.
      const stages = await stageResolver(db, ctx.workspace.id);
      if (!stages.allowedKeys(input.pipelineId ?? null).includes(input.stage)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: `"${input.stage}" is not a stage in this pipeline. Pick one of its own stages.` });
      }
      const meta = stages.resolve(input.pipelineId ?? null, input.stage);
      const winProb = input.winProb ?? meta.defaultWinProb ?? 20;
      const [board] = input.productId === undefined && input.pipelineId ? await db.select({ productId: crmPipelines.productId }).from(crmPipelines)
        .where(and(eq(crmPipelines.id, input.pipelineId), eq(crmPipelines.workspaceId, ctx.workspace.id))).limit(1) : [];
      const productId = input.productId ?? board?.productId ?? null;
      const r = await db.insert(opportunities).values({
        workspaceId: ctx.workspace.id, accountId: input.accountId, name: input.name,
        value: String(input.value), stage: input.stage, winProb,
        pipelineId: input.pipelineId ?? null, productId,
        // A calendar date, kept on the day picked (R16/R29).
        closeDate: normalizeCalendarDate(input.closeDate), ownerUserId: ctx.user.id,
        ...stageDatesForNewDeal(meta),
      } as never);
      const id = Number((r as any)[0]?.insertId ?? 0);
      // Made on one board about a product that has another: with that product's, as a changed deal goes. Without a stage for it there, it stays.
      const movedTo = input.productId === undefined ? null : await followItsProduct(db, ctx.workspace.id, { id, pipelineId: input.pipelineId ?? null }, productId, ctx.user.id).catch(() => null);
      await putOnDealQuietly(db, { workspaceId: ctx.workspace.id, opportunityId: id, contactId: input.contactId });
      const stopped = await stopCampaignsFor(db, ctx.workspace.id, { deal: id });
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "create", entityType: "opportunity", entityId: id, after: { ...input, winProb } });
      void import("../services/workflowEngine")
        .then((m) => m.fireRecordCreated(ctx.workspace.id, "opportunity", id, {
          name: input.name, stage: input.stage, value: input.value, winProb, accountId: input.accountId,
        }, ctx.user.id))
        .catch(() => { /* workflow firing is best-effort */ });
      /** `stopped`: how many people a campaign was writing to get no more of it. `movedTo`: the product's own pipeline, where it went there. */
      return { id, stopped, movedTo };
    }),

  /**
   * Move card on Kanban. Every stage move goes through services/stageChange
   * (audit 2026-10-20, R21): history, owner notice, closed-won → Customer,
   * closed-lost → win-back, audit, workflow rules, and the won/lost dates
   * quota counts from. A drop back on the same column changes nothing (R13);
   * a stage from another pipeline is refused (R20). A move to a lost stage
   * carries the reason the mover was asked for, or none when they skipped
   * it (F28): the service records "Not given" and the move still lands.
   */
  setStage: repProcedure.input(z.object({
    id: z.number(), stage: z.string().min(1).max(60),
    lostReason: z.string().max(500).nullable().optional(),
  })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const r = await changeOpportunityStage(db, {
      workspaceId: ctx.workspace.id,
      opportunityId: input.id,
      toStage: input.stage,
      actorUserId: ctx.user.id,
      actorName: ctx.user.name ?? null,
      source: "board",
      lostReason: input.lostReason ?? null,
    });
    return { ok: true, changed: r.changed, customerCreated: r.customerCreated };
  }),

  update: repProcedure.input(z.object({ id: z.number(), patch: OPPORTUNITY_PATCH })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const [before] = await db.select().from(opportunities).where(and(eq(opportunities.id, input.id), eq(opportunities.workspaceId, ctx.workspace.id)));
    if (!before) throw new TRPCError({ code: "NOT_FOUND" });
    await assertRowInWorkspace(db, "account", input.patch.accountId, ctx.workspace.id);
    await assertRowInWorkspace(db, "pipeline", input.patch.pipelineId, ctx.workspace.id);
    await assertInWorkspace(db, products, input.patch.productId, ctx.workspace.id, "Product");
    await assertOwnerInWorkspace(ctx.workspace.id, input.patch.ownerUserId);
    const patch: any = { ...input.patch };
    // A stage written through this generic patch bypasses everything a stage
    // change means here: stage history, daysInStage, the closed-won customer
    // record, the closed-lost win-back task, ARE attribution (all in
    // setStage). No UI sends it this way; refuse loudly rather than let an
    // API caller silently skip the pipeline machinery (audit 2026-09-20).
    if (patch.stage !== undefined && patch.stage !== before.stage) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Use opportunities.setStage to change stage — the generic update would skip stage history and closed-won/lost handling." });
    }
    delete patch.stage;
    if (patch.value != null) patch.value = String(patch.value);
    // A calendar date: "2026-11-14" was parsed as UTC midnight, the evening of
    // the 13th west of Greenwich (R16/R29). Null clears it.
    if (patch.closeDate !== undefined) patch.closeDate = normalizeCalendarDate(patch.closeDate);
    if (Object.keys(patch).length === 0) return { ok: true, movedTo: null };
    // First, as it can be refused: a pipeline with no stage for it to go to.
    const movedTo = patch.productId !== undefined && patch.pipelineId === undefined && patch.productId !== (before.productId ?? null)
      ? await followItsProduct(db, ctx.workspace.id, before, patch.productId, ctx.user.id) : null;
    await db.update(opportunities).set(patch).where(and(eq(opportunities.id, input.id), eq(opportunities.workspaceId, ctx.workspace.id)));
    // With another company from now on: as when a deal begins there.
    if (patch.accountId && patch.accountId !== before.accountId) await stopCampaignsFor(db, ctx.workspace.id, { deal: input.id });
    // R38: a large change of amount is an alert (it was named, never raised).
    if (patch.value != null) await noteAmountChange(db, ctx.workspace.id, before, Number(before.value ?? 0), Number(patch.value));
    // A forecast call that changed is on the record: who, when, from what (F29).
    if (patch.forecastCategory !== undefined) {
      await recordForecastChange(db, {
        workspaceId: ctx.workspace.id, opportunityId: input.id, from: before.forecastCategory ?? null, to: patch.forecastCategory ?? null,
        actorUserId: ctx.user.id, ownerUserId: before.ownerUserId ?? null,
      });
    }
    await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "opportunity", entityId: input.id, before, after: input.patch });
    // Stage is refused above, so this can never double with stage_changed.
    void import("../services/workflowEngine")
      .then((m) => m.fireRecordUpdated(ctx.workspace.id, "opportunity", input.id, before, patch, before.ownerUserId ?? null))
      .catch(() => { /* workflow firing is best-effort */ });
    return { ok: true, movedTo };
  }),

  /**
   * The deal and what the confirmation says goes with it (audit 2026-10-20,
   * R32): line items, contact roles, quotes, stage history and alerts were
   * left behind. One transaction, so a failure part-way leaves the deal whole.
   */
  delete: repProcedure.input(z.object({ id: z.number() })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const [before] = await db.select().from(opportunities).where(and(eq(opportunities.id, input.id), eq(opportunities.workspaceId, ctx.workspace.id)));
    if (!before) throw new TRPCError({ code: "NOT_FOUND", message: "Opportunity not found" });
    await db.transaction(async (tx) => {
      await cascadeDeleteOpportunityDependents(tx, ctx.workspace.id, [before.id]);
      await tx.delete(opportunities).where(and(eq(opportunities.id, before.id), eq(opportunities.workspaceId, ctx.workspace.id)));
    });
    await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "delete", entityType: "opportunity", entityId: input.id, before });
    return { ok: true, ...(await letGoOf(db, { workspaceId: ctx.workspace.id, actorUserId: ctx.user.id }, { opportunity: [before.id] })) };
  }),

  /* ── Contact Roles ── */
  listRoles: workspaceProcedure.input(z.object({ opportunityId: z.number() })).query(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) return [];
    const roles = await db.select().from(opportunityContactRoles).where(and(eq(opportunityContactRoles.opportunityId, input.opportunityId), eq(opportunityContactRoles.workspaceId, ctx.workspace.id)));
    if (roles.length === 0) return [];
    const cs = await db.select().from(contacts).where(eq(contacts.workspaceId, ctx.workspace.id));
    const cMap = new Map(cs.map((c) => [c.id, c]));
    return roles.map((r) => ({ ...r, contact: cMap.get(r.contactId) ?? null }));
  }),

  addRole: repProcedure
    .input(z.object({ opportunityId: z.number(), contactId: z.number(), role: z.enum(["champion", "decision_maker", "influencer", "evaluator", "blocker", "user", "other"]), isPrimary: z.boolean().default(false) }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      // Both ids are caller-controlled; the deal page now sends them (R35).
      const [opp] = await db.select({ id: opportunities.id }).from(opportunities)
        .where(and(eq(opportunities.id, input.opportunityId), eq(opportunities.workspaceId, ctx.workspace.id)));
      if (!opp) throw new TRPCError({ code: "NOT_FOUND", message: "Opportunity not found" });
      await assertRowInWorkspace(db, "contact", input.contactId, ctx.workspace.id);
      try {
        await db.insert(opportunityContactRoles).values({ ...input, workspaceId: ctx.workspace.id });
      } catch (e) {
        throw new TRPCError({ code: "CONFLICT", message: "That contact already has that role on this opportunity." });
      }
      await stopCampaignsFor(db, ctx.workspace.id, { deal: input.opportunityId, onlyContact: input.contactId });
      await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "create", entityType: "opportunity_contact_role", after: input });
      return { ok: true };
    }),

  removeRole: repProcedure.input(z.object({ id: z.number() })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    await db.delete(opportunityContactRoles).where(and(eq(opportunityContactRoles.id, input.id), eq(opportunityContactRoles.workspaceId, ctx.workspace.id)));
    return { ok: true };
  }),

  /* ── Line items ── */
  listLineItems: workspaceProcedure.input(z.object({ opportunityId: z.number() })).query(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) return [];
    const items = await db.select().from(dealLineItems).where(and(eq(dealLineItems.opportunityId, input.opportunityId), eq(dealLineItems.workspaceId, ctx.workspace.id)));
    const ps = await db.select().from(products).where(eq(products.workspaceId, ctx.workspace.id));
    const pMap = new Map(ps.map((p) => [p.id, p]));
    return items.map((i) => ({ ...i, product: pMap.get(i.productId) ?? null }));
  }),

  addLineItem: repProcedure
    .input(z.object({ opportunityId: z.number(), productId: z.number(), quantity: z.number().int().min(1).default(1), unitPrice: z.number().min(0), discountPct: z.number().min(0).max(100).default(0) }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      // opportunityId is caller-controlled — verify it belongs to this
      // workspace before attaching items or rewriting its value.
      const [opp] = await db.select({ id: opportunities.id, name: opportunities.name, stage: opportunities.stage, value: opportunities.value }).from(opportunities)
        .where(and(eq(opportunities.id, input.opportunityId), eq(opportunities.workspaceId, ctx.workspace.id)));
      if (!opp) throw new TRPCError({ code: "NOT_FOUND", message: "Opportunity not found" });
      // The product too: another workspace's would list as a line with no name.
      const [product] = await db.select({ id: products.id }).from(products)
        .where(and(eq(products.id, input.productId), eq(products.workspaceId, ctx.workspace.id)));
      if (!product) throw new TRPCError({ code: "NOT_FOUND", message: "Product not found" });
      // Same arithmetic rule as a quote line — @shared/quoteTotals, in integer
      // cents. This was a fourth copy of the formula: it stored `unitPrice`
      // rounded by the DECIMAL(14,2) column while computing `lineTotal` from the
      // unrounded input, so a line could fail to multiply out, and the sum below
      // then became the opportunity's value.
      const [line] = computeQuoteTotals([input]).lines;
      await db.insert(dealLineItems).values({
        workspaceId: ctx.workspace.id,
        opportunityId: input.opportunityId,
        productId: input.productId,
        quantity: line.quantity,
        unitPrice: centsToDecimal(line.unitPriceCents),
        discountPct: String(input.discountPct),
        lineTotal: centsToDecimal(line.lineTotalCents),
      });
      // Update opp value to sum of line items (workspace-scoped). Summed in
      // cents so N lines cannot drift the pipeline figure by N half-cents.
      const items = await db.select().from(dealLineItems).where(and(eq(dealLineItems.opportunityId, input.opportunityId), eq(dealLineItems.workspaceId, ctx.workspace.id)));
      const totalCents = items.reduce((s, i) => s + toCents(Number(i.lineTotal)), 0);
      await db.update(opportunities).set({ value: centsToDecimal(totalCents) }).where(and(eq(opportunities.id, input.opportunityId), eq(opportunities.workspaceId, ctx.workspace.id)));
      await noteAmountChange(db, ctx.workspace.id, opp, Number(opp.value ?? 0), totalCents / 100);
      return { ok: true };
    }),

  removeLineItem: repProcedure.input(z.object({ id: z.number(), opportunityId: z.number() })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const [opp] = await db.select({ id: opportunities.id, name: opportunities.name, stage: opportunities.stage, value: opportunities.value }).from(opportunities)
      .where(and(eq(opportunities.id, input.opportunityId), eq(opportunities.workspaceId, ctx.workspace.id)));
    if (!opp) throw new TRPCError({ code: "NOT_FOUND", message: "Opportunity not found" });
    await db.delete(dealLineItems).where(and(eq(dealLineItems.id, input.id), eq(dealLineItems.opportunityId, input.opportunityId), eq(dealLineItems.workspaceId, ctx.workspace.id)));
    const items = await db.select().from(dealLineItems).where(and(eq(dealLineItems.opportunityId, input.opportunityId), eq(dealLineItems.workspaceId, ctx.workspace.id)));
    const totalCents = items.reduce((s, i) => s + toCents(Number(i.lineTotal)), 0);
    // Workspace-scoped: opportunityId is caller-controlled, so an unscoped
    // update could rewrite another tenant's opportunity value.
    await db.update(opportunities).set({ value: centsToDecimal(totalCents) }).where(and(eq(opportunities.id, input.opportunityId), eq(opportunities.workspaceId, ctx.workspace.id)));
    await noteAmountChange(db, ctx.workspace.id, opp, Number(opp.value ?? 0), totalCents / 100);
    return { ok: true };
  }),

  /**
   * Weighted pipeline forecast grouped by expected close month. OPEN deals
   * only (audit 2026-10-20, R19): won deals were summed into "Total pipeline",
   * so closing a deal never moved the number. Close months are calendar months
   * of the close date. Every figure comes from services/dealMetrics, the same
   * classification the Dashboard, Deals, Forecast and Quota read (R39).
   */
  forecast: workspaceProcedure
    .input(z.object({ stages: z.array(z.string()).optional(), ...BOARD_SCOPE_FIELDS }).optional())
    .query(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    // The board's scope — its pipeline and owner filter — so the Forecast tab
    // counts the deals the board beside it shows (R39).
    const open = (await scopedMetricDeals(db, ctx.workspace.id, input)).filter((d) => d.status === "open");
    const keys = open.map((d) => d.stage);
    const availableStages = keys.filter((k, i) => keys.indexOf(k) === i).sort();
    const filterStages = input?.stages && input.stages.length > 0 ? input.stages : null;
    const rows = filterStages ? open.filter((d) => filterStages.includes(d.stage)) : open;
    // Accumulated in cents, converted once.
    const byMonth: Record<string, { month: string; total: number; weighted: number; count: number; stages: Record<string, number> }> = {};
    const byStage: Record<string, { stage: string; total: number; weighted: number; count: number }> = {};
    for (const d of rows) {
      const weighted = (d.valueCents * d.winProb) / 100;
      const st = (byStage[d.stage] ??= { stage: d.stage, total: 0, weighted: 0, count: 0 });
      st.total += d.valueCents;
      st.weighted += weighted;
      st.count++;
      const key = closeMonthKey(d) ?? "no-date";
      const mo = (byMonth[key] ??= { month: key, total: 0, weighted: 0, count: 0, stages: {} });
      mo.total += d.valueCents;
      mo.weighted += weighted;
      mo.count++;
      mo.stages[d.stage] = (mo.stages[d.stage] ?? 0) + d.valueCents;
    }
    const months = Object.values(byMonth)
      .sort((a, b) => a.month.localeCompare(b.month))
      .map((m) => ({
        ...m, total: dollars(m.total), weighted: dollars(m.weighted),
        stages: Object.fromEntries(Object.entries(m.stages).map(([k, v]) => [k, dollars(v)])),
      }));
    const stages = Object.values(byStage).map((st) => ({ ...st, total: dollars(st.total), weighted: dollars(st.weighted) }));
    const totals = openTotals(rows);
    return { grandTotal: totals.value, grandWeighted: totals.weighted, months, stages, availableStages };
  }),

  /**
   * The headline deal numbers, workspace-wide, for any page that shows them
   * (the Deals header computed its own from the board rows, R39).
   */
  summary: workspaceProcedure
    .input(BOARD_SCOPE)
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      // Scoped like the board it heads (R39); unscoped, the workspace.
      const deals = await scopedMetricDeals(db, ctx.workspace.id, input);
      // "This quarter" is the workspace's fiscal quarter (F29, R41).
      const rs = await getRevenueSettings(ctx.workspace.id);
      const r = currentRanges(rs.timezone, new Date(), rs.fiscalYearStartMonth);
      return {
        open: openTotals(deals),
        won: closedIn(deals, "won"),
        lost: closedIn(deals, "lost"),
        wonThisMonth: closedIn(deals, "won", r.month),
        wonThisQuarter: closedIn(deals, "won", r.quarter),
        lostThisQuarter: closedIn(deals, "lost", r.quarter),
      };
    }),

  /** Detail view: opportunity + account + contact roles + recent activities. */
  getWithRelated: workspaceProcedure
    .input(z.object({ id: z.number() }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [opp] = await db.select().from(opportunities).where(and(eq(opportunities.id, input.id), eq(opportunities.workspaceId, ctx.workspace.id)));
      if (!opp) return null;
      const account = (await db.select().from(accounts).where(and(eq(accounts.id, opp.accountId), eq(accounts.workspaceId, ctx.workspace.id))))[0] ?? null;
      const roles = await db.select().from(opportunityContactRoles).where(and(eq(opportunityContactRoles.opportunityId, input.id), eq(opportunityContactRoles.workspaceId, ctx.workspace.id)));
      const contactIds = roles.map((r) => r.contactId);
      const oppContacts = contactIds.length > 0
        ? await db.select().from(contacts).where(and(eq(contacts.workspaceId, ctx.workspace.id), inArray(contacts.id, contactIds)))
        : [];
      const cMap = new Map(oppContacts.map((c) => [c.id, c]));
      const contactRoles = roles.map((r) => ({ ...r, contact: cMap.get(r.contactId) ?? null }));
      // The detail page's Win/Loss reason editors tested `stage === "won"`, so a
      // workspace with a custom closing stage was offered neither field and
      // could never record why a deal closed. The row carries pipelineId, so
      // resolve the flags here rather than making the client guess.
      const stageMeta = await resolvedStageFor(db, ctx.workspace.id, opp.pipelineId ?? null, opp.stage);
      // A win makes the company a customer, and only a passing message said so (2027-01-01).
      const [customer] = stageMeta.isWon && opp.accountId
        ? await db.select({ id: customers.id }).from(customers).where(and(eq(customers.workspaceId, ctx.workspace.id), eq(customers.accountId, opp.accountId))).limit(1)
        : [];
      return { opportunity: opp, account, contactRoles, customerId: customer?.id ?? null, stageMeta: { isWon: stageMeta.isWon, isLost: stageMeta.isLost } };
    }),

  /**
   * Chronological timeline of all activities for an opportunity.
   * Includes calls, meetings, notes, and AI meeting summaries pushed to the opportunity.
   */
  getTimeline: workspaceProcedure
    .input(z.object({ id: z.number() }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      // Verify opportunity belongs to workspace
      const [opp] = await db
        .select({ id: opportunities.id })
        .from(opportunities)
        .where(and(eq(opportunities.id, input.id), eq(opportunities.workspaceId, ctx.workspace.id)));
      if (!opp) throw new TRPCError({ code: "NOT_FOUND", message: "Opportunity not found" });
      // Fetch all activities linked to this opportunity
      const rows = await db
        .select()
        .from(activities)
        .where(
          and(
            eq(activities.workspaceId, ctx.workspace.id),
            eq(activities.relatedType, "opportunity"),
            eq(activities.relatedId, input.id),
          )
        )
        .orderBy(desc(activities.createdAt))
        .limit(200);
      return rows.map((a) => ({
        id: a.id,
        type: a.type,
        subject: a.subject ?? null,
        body: a.body ?? null,
        // The columns are callDisposition and actorUserId; read under other
        // names, call outcome and author were always blank (X3.6, R7).
        disposition: a.callDisposition ?? null,
        occurredAt: a.occurredAt ?? a.createdAt,
        createdAt: a.createdAt,
        createdByUserId: a.actorUserId ?? null,
        // Flag activities that are pushed AI meeting summaries
        isMeetingSummary: a.type === "note" && typeof a.subject === "string" && a.subject.startsWith("Meeting Summary:"),
      }));
    }),

  /**
   * Revenue chart data: closed-won value and weighted pipeline forecast
   * grouped by month, for the Mockup B Dashboard home screen.
   */
  revenueChart: workspaceProcedure
    .input(z.object({ months: z.number().int().min(1).max(24).default(6) }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const deals = await loadMetricDeals(db, ctx.workspace.id);
      const tz = await getWorkspaceTimezone(ctx.workspace.id);

      // Month buckets for the last N months in the workspace's zone, stepped
      // from day 1: setMonth() on the 29th–31st skipped or repeated a month
      // (R83). Cents until the end.
      const buckets: Record<string, { label: string; revenue: number; forecast: number }> = {};
      const { y, m } = zonedYmd(tz, new Date());
      for (let i = input.months - 1; i >= 0; i--) {
        const b = addMonths(y, m, -i);
        const month = new Date(Date.UTC(b.y, b.m - 1, 15)).toLocaleString("en-US", { month: "short", timeZone: "UTC" });
        // Past twelve months a name comes round twice, so the year tells them apart (G25).
        const label = input.months > 12 ? `${month} '${String(b.y).slice(2)}` : month;
        buckets[monthKey(b.y, b.m)] = { label, revenue: 0, forecast: 0 };
      }

      for (const d of deals) {
        if (d.status === "won" && d.wonAt) {
          // Revenue lands in the month it was WON — the close date is only
          // what someone expected.
          const bucket = buckets[instantMonthKey(tz, d.wonAt)];
          if (bucket) bucket.revenue += d.valueCents;
        } else if (d.status === "open") {
          const key = closeMonthKey(d);
          const bucket = key ? buckets[key] : undefined;
          if (bucket) bucket.forecast += (d.valueCents * d.winProb) / 100;
        }
      }

      return Object.values(buckets).map((b) => ({ ...b, revenue: dollars(b.revenue), forecast: dollars(b.forecast) }));
    }),

  /**
   * Live stat-card deltas. A stock (pipeline, customers) is compared with where
   * it stood when this month began; a flow (wins, new leads) with the same days
   * of last month, not the whole of it (audit 2026-10-20, G53). Growth from
   * nothing is null, not +100%. Leads, customers and proposals are counted in
   * SQL rather than read row by row (G58).
   */
  dashboardStats: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const wid = ctx.workspace.id;
    const tz = await getWorkspaceTimezone(wid);
    const r = currentRanges(tz);
    const span = monthToDateRanges(tz);
    const deals = await loadMetricDeals(db, wid);
    const countOf = async (table: typeof leads | typeof customers | typeof proposals, where: ReturnType<typeof and>) =>
      Number((await db.select({ n: sql<number>`count(*)` }).from(table).where(where))[0]?.n ?? 0);
    const open = openTotals(deals);
    // The pipeline as it stood when this month began: deals that existed then
    // and were still open — open now, or closed since. The old figure summed
    // open deals whose updatedAt fell last month, which is not a pipeline.
    let pipelinePrevCents = 0;
    for (const d of deals) {
      if (!d.createdAt || d.createdAt >= r.month.start) continue;
      const closedAt = d.status === "won" ? d.wonAt : d.status === "lost" ? d.lostAt : null;
      if (d.status === "open" || (closedAt && closedAt >= r.month.start)) pipelinePrevCents += d.valueCents;
    }
    const pipelinePrev = dollars(pipelinePrevCents);
    // Won by WHEN it was won (R16/R17): updatedAt moved any edited old win
    // into this month.
    const closedWonNow = closedIn(deals, "won", span.current).count;
    const closedWonPrev = closedIn(deals, "won", span.previous).count;
    // Active means still being worked: "Active Leads" counted every lead ever
    // made, the unqualified and the converted too (G53). The lead numbers are
    // the metrics module's (audit 2026-10-20, F44).
    const leadNums = await leadCounts(db, wid, tz);
    const activeLeads = leadNums.active;
    const leadsNow = leadNums.createdThisMonth;
    const leadsPrev = leadNums.createdSameDaysLastMonth;
    const custNow = await countOf(customers, eq(customers.workspaceId, wid));
    const custPrev = await countOf(customers, and(eq(customers.workspaceId, wid), isNotNull(customers.createdAt), lt(customers.createdAt, r.month.start)));
    const delta = (a: number, b: number) => b === 0 ? (a > 0 ? null : 0) : Math.round(((a - b) / b) * 100);
    // Proposal health counts
    const STALE_MS = 48 * 60 * 60 * 1000;
    const EXPIRING_SOON_MS = 7 * 24 * 60 * 60 * 1000;
    const nowTs = Date.now();
    const staleProposals = await countOf(proposals, and(
      eq(proposals.workspaceId, wid),
      eq(proposals.status, "sent"),
      isNull(proposals.emailOpenedAt),
      isNotNull(proposals.sentAt),
      lt(proposals.sentAt, new Date(nowTs - STALE_MS)),
    ));
    const expiringProposals = await countOf(proposals, and(
      eq(proposals.workspaceId, wid),
      sql`${proposals.expiresAt} >= ${new Date(nowTs)}`,
      lte(proposals.expiresAt, new Date(nowTs + EXPIRING_SOON_MS)),
      ne(proposals.status, "accepted"),
      ne(proposals.status, "not_accepted"),
    ));
    return {
      pipelineValue: open.value,
      pipelineDelta: delta(open.value, pipelinePrev),
      weightedPipeline: open.weighted,
      closedWonCount: closedIn(deals, "won", r.month).count,
      closedWonValue: closedIn(deals, "won", r.month).value,
      closedWonDelta: delta(closedWonNow, closedWonPrev),
      activeLeads,
      leadsThisMonth: leadsNow,
      leadsDelta: delta(leadsNow, leadsPrev),
      customerCount: custNow,
      customerDelta: delta(custNow, custPrev),
      openOppsCount: open.count,
      totalWonValue: closedIn(deals, "won").value,
      staleProposals,
      expiringProposals,
    };
  }),

  /** Stage funnel: count + value per open pipeline stage. */
  /**
   * Chronological list of stage transitions for one opportunity.
   * Powers the "Stage history" tab on /opportunities/:id. Joined with
   * the team list client-side to surface who made each change.
   */
  stageHistory: workspaceProcedure
    .input(z.object({ opportunityId: z.number() }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) return [];
      return db.select().from(opportunityStageHistory)
        .where(and(
          eq(opportunityStageHistory.workspaceId, ctx.workspace.id),
          eq(opportunityStageHistory.opportunityId, input.opportunityId),
        ))
        .orderBy(desc(opportunityStageHistory.createdAt))
        .limit(100);
    }),

  /**
   * Per-rep forecast rollup: total open, weighted (value × winProb), commit,
   * best case (@shared/forecastCategory), won this calendar quarter.
   * Powers the forecast call at the top of Pipeline's Forecast view.
   *
   * A rep sees their own row; managers and above see every rep's (audit
   * 2026-10-20, R41) — the rule Quota already keeps for the same numbers.
   */
  forecastByRep: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return [];
    const seesTeam = rankOf(ctx.member.role) >= ROLE_RANK.manager;
    const deals = await loadMetricDeals(db, ctx.workspace.id, seesTeam ? {} : { ownerUserId: ctx.user.id });
    // The workspace's fiscal quarter (F29): calendar unless an admin set another start.
    const rs = await getRevenueSettings(ctx.workspace.id);
    const quarter = currentRanges(rs.timezone, new Date(), rs.fiscalYearStartMonth).quarter;
    // Grouped first, then totalled by the same functions every page uses — so
    // the per-rep rows add up to the Pipeline and Deals totals exactly.
    const byOwner = new Map<string, { ownerUserId: number | null; deals: typeof deals }>();
    for (const d of deals) {
      const key = String(d.ownerUserId ?? "unassigned");
      if (!byOwner.has(key)) byOwner.set(key, { ownerUserId: d.ownerUserId, deals: [] });
      byOwner.get(key)!.deals.push(d);
    }
    return Array.from(byOwner.values()).map(({ ownerUserId, deals: own }) => {
      const open = openTotals(own);
      return {
        ownerUserId,
        openCount: open.count,
        total: open.value,
        weighted: open.weighted,
        commit: open.commit,
        bestCase: open.bestCase,
        // Won IN the quarter (wonAt), not expected to close in it.
        wonThisQuarter: closedIn(own, "won", quarter).value,
      };
    });
  }),

  /**
   * The forecast call (audit 2026-10-20, F29): one fiscal period's Closed,
   * Commit, Best case, Pipeline and Omitted per rep, and the deals behind
   * them with each one's last category change. A rep sees their own deals;
   * a manager the team's, or one rep's. Computed in services/forecastCall
   * from the deal metrics every revenue number reads.
   */
  forecastCall: workspaceProcedure
    .input(z.object({ period: z.enum(FORECAST_PERIODS).default("quarter"), ownerUserId: z.number().int().optional() }).optional())
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const seesTeam = rankOf(ctx.member.role) >= ROLE_RANK.manager;
      const owner = seesTeam ? (input?.ownerUserId ?? null) : ctx.user.id;
      const out = await buildForecastCall(db, { workspaceId: ctx.workspace.id, ownerUserId: owner, kind: input?.period ?? "quarter" });
      return { ...out, seesTeam };
    }),

  /**
   * Put a deal in a forecast category (F29). The owner sets their own call;
   * a manager may set anyone's, and that is recorded as an override of the
   * owner — who, when, from what, and why if they say. Null returns the deal
   * to "by win %".
   */
  setForecastCategory: repProcedure
    .input(z.object({ id: z.number(), category: z.enum(FORECAST_CATEGORIES).nullable(), note: z.string().max(500).optional() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [before] = await db.select({ id: opportunities.id, ownerUserId: opportunities.ownerUserId, forecastCategory: opportunities.forecastCategory })
        .from(opportunities).where(and(eq(opportunities.id, input.id), eq(opportunities.workspaceId, ctx.workspace.id)));
      if (!before) throw new TRPCError({ code: "NOT_FOUND", message: "Opportunity not found" });
      const isManager = rankOf(ctx.member.role) >= ROLE_RANK.manager;
      if (!isManager && before.ownerUserId !== ctx.user.id) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Only the deal's owner or a manager can change its forecast category." });
      }
      if ((before.forecastCategory ?? null) === input.category) return { ok: true, changed: false };
      await db.update(opportunities).set({ forecastCategory: input.category } as never)
        .where(and(eq(opportunities.id, input.id), eq(opportunities.workspaceId, ctx.workspace.id)));
      await recordForecastChange(db, {
        workspaceId: ctx.workspace.id, opportunityId: input.id, from: before.forecastCategory ?? null, to: input.category,
        actorUserId: ctx.user.id, ownerUserId: before.ownerUserId ?? null, note: input.note,
      });
      await recordAudit({
        workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "update", entityType: "opportunity", entityId: input.id,
        before: { forecastCategory: before.forecastCategory }, after: { forecastCategory: input.category, override: before.ownerUserId !== ctx.user.id },
      });
      return { ok: true, changed: true };
    }),

  /** A deal's forecast-category changes, newest first (F29). */
  forecastHistory: workspaceProcedure
    .input(z.object({ opportunityId: z.number() }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) return [];
      return db.select().from(opportunityForecastChanges)
        .where(and(eq(opportunityForecastChanges.workspaceId, ctx.workspace.id), eq(opportunityForecastChanges.opportunityId, input.opportunityId)))
        .orderBy(desc(opportunityForecastChanges.createdAt), desc(opportunityForecastChanges.id))
        .limit(20);
    }),

  stageFunnel: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return [];
    const stages = await stageIndexFor(db, ctx.workspace.id);
    // Open by the deal's OWN pipeline's flags, like every other deal number.
    const rows = (await loadMetricDeals(db, ctx.workspace.id)).filter((d) => d.status === "open");

    // The order used to be hardcoded as ["prospect",…,"closing"] — stage keys
    // that do not exist in this system. The real default keys are discovery /
    // qualified / proposal / negotiation (+ won/lost, excluded above), so
    // `stageOrder.filter(s => map[s])` never matched "discovery" and EVERY
    // newly created opportunity was missing from the funnel chart.
    //
    // opportunities.stage is a varchar, not an enum, because custom pipelines
    // define their own keys — so read the workspace's actual stages rather
    // than hardcoding any list, and append any stage present in the data that
    // the pipeline config doesn't know about so nothing is ever dropped.
    const stageDefs = await db
      .select({ key: crmPipelineStages.key, label: crmPipelineStages.label, sortOrder: crmPipelineStages.sortOrder })
      .from(crmPipelineStages)
      .where(eq(crmPipelineStages.workspaceId, ctx.workspace.id))
      .orderBy(crmPipelineStages.sortOrder);

    const labelByKey = new Map<string, string>();
    const ordered: string[] = [];
    const seed = stageDefs.length > 0
      ? stageDefs
      : LEGACY_STAGES.map((s) => ({ key: s.key, label: s.label, sortOrder: s.sortOrder }));
    for (const s of seed) {
      if (stages.isClosed(s.key)) continue;
      if (!labelByKey.has(s.key)) { labelByKey.set(s.key, s.label); ordered.push(s.key); }
    }

    const map: Record<string, { count: number; value: number }> = {};
    for (const o of rows) {
      const s = o.stage ?? "discovery";
      if (!map[s]) map[s] = { count: 0, value: 0 };
      map[s].count++;
      map[s].value += o.valueCents;
    }
    // Any stage with deals but no definition still gets a column.
    for (const s of Object.keys(map)) {
      if (!labelByKey.has(s)) { labelByKey.set(s, s.charAt(0).toUpperCase() + s.slice(1)); ordered.push(s); }
    }

    return ordered
      .filter((s) => map[s])
      .map((s) => ({ stage: labelByKey.get(s) ?? s, count: map[s].count, value: dollars(map[s].value) }));
  }),

  /**
   * Top 5 reps by value won this month. With no win yet this month it fell back
   * to all time under the same heading, so a quiet month showed old wins as
   * this month's leaders (audit 2026-10-20, G69).
   */
  topReps: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return [];
    const won = (await loadMetricDeals(db, ctx.workspace.id)).filter((d) => d.status === "won");
    const month = currentRanges(await getWorkspaceTimezone(ctx.workspace.id)).month;
    const thisMonth = won.filter((d) => inRange(d.wonAt, month));
    const buildMap = (src: typeof won) => {
      const m: Record<number, { value: number; count: number }> = {};
      for (const o of src) { const uid = o.ownerUserId ?? 0; if (!m[uid]) m[uid] = { value: 0, count: 0 }; m[uid].value += o.valueCents; m[uid].count++; }
      return m;
    };
    const source = buildMap(thisMonth);
    const memberRows = await db.select({ userId: workspaceMembers.userId, name: users.name }).from(workspaceMembers).leftJoin(users, eq(users.id, workspaceMembers.userId)).where(eq(workspaceMembers.workspaceId, ctx.workspace.id));
    const nameMap = Object.fromEntries(memberRows.map((m) => [m.userId, m.name ?? "Rep"]));
    return Object.entries(source).map(([uid, v]) => ({ userId: Number(uid), name: nameMap[Number(uid)] ?? "Rep", value: dollars(v.value), count: v.count })).sort((a, b) => b.value - a.value).slice(0, 5);
  }),

  /** Win/loss ratio for the last 90 days — by when each deal was won or lost. */
  winLoss: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return { won: 0, lost: 0, wonValue: 0, lostValue: 0 };
    const deals = await loadMetricDeals(db, ctx.workspace.id);
    const last90: Range = { start: new Date(Date.now() - 90 * 24 * 60 * 60 * 1000), end: new Date(Date.now() + 1) };
    const won = closedIn(deals, "won", last90);
    const lost = closedIn(deals, "lost", last90);
    return { won: won.count, lost: lost.count, wonValue: won.value, lostValue: lost.value };
  }),

  /**
   * The newest deals, for the two home pages (audit 2026-10-20, G53/G56/G58).
   * The Dashboard took six from the whole board in no order, and Home read
   * every column of every deal and called one open by the default pipeline's
   * stages. Open means what it means in every deal number: the deal's own
   * pipeline's flags, as loadMetricDeals reads them.
   */
  recent: workspaceProcedure
    .input(z.object({ openOnly: z.boolean().optional(), limit: z.number().int().min(1).max(20).optional() }).optional())
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) return [];
      const ws = ctx.workspace.id;
      const limit = input?.limit ?? 6;
      const cols = {
        id: opportunities.id, name: opportunities.name, stage: opportunities.stage, value: opportunities.value,
        accountId: opportunities.accountId, createdAt: opportunities.createdAt,
      };
      let rows: Array<{ id: number; name: string; stage: string; value: string | null; accountId: number; createdAt: Date }>;
      if (input?.openOnly) {
        const ids = (await loadMetricDeals(db, ws))
          .filter((d) => d.status === "open")
          .sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0) || b.id - a.id)
          .slice(0, limit)
          .map((d) => d.id);
        rows = ids.length === 0 ? [] : (await db.select(cols).from(opportunities)
          .where(and(eq(opportunities.workspaceId, ws), inArray(opportunities.id, ids))))
          .sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
      } else {
        rows = await db.select(cols).from(opportunities).where(eq(opportunities.workspaceId, ws))
          .orderBy(desc(opportunities.createdAt), desc(opportunities.id)).limit(limit);
      }
      const accountIds = Array.from(new Set(rows.map((r) => r.accountId)));
      const names = accountIds.length === 0 ? [] : await db.select({ id: accounts.id, name: accounts.name }).from(accounts)
        .where(and(eq(accounts.workspaceId, ws), inArray(accounts.id, accountIds)));
      const nameOf = new Map(names.map((a) => [a.id, a.name]));
      return rows.map((r) => ({ ...r, value: Number(r.value ?? 0), accountName: nameOf.get(r.accountId) ?? "?" }));
    }),
});

/* ──────────────────────────────────────────────────────────────────────── */

// Territories and their routing rules decide who owns new leads and accounts:
// a manager's (audit 2026-10-20, R37). Any member could change them.
export const territoriesRouter = router({
  list: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return [];
    return db.select().from(territories).where(eq(territories.workspaceId, ctx.workspace.id));
  }),

  create: managerProcedure
    .input(z.object({ name: z.string().min(1), rules: z.record(z.string(), z.any()).optional(), ownerUserId: z.number().optional() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      await assertOwnerInWorkspace(ctx.workspace.id, input.ownerUserId);
      await db.insert(territories).values({ ...input, workspaceId: ctx.workspace.id });
      return { ok: true };
    }),

  update: managerProcedure.input(z.object({ id: z.number(), patch: TERRITORY_PATCH })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    await assertOwnerInWorkspace(ctx.workspace.id, input.patch.ownerUserId);
    if (Object.keys(input.patch).length === 0) return { ok: true };
    await db.update(territories).set(input.patch).where(and(eq(territories.id, input.id), eq(territories.workspaceId, ctx.workspace.id)));
    return { ok: true };
  }),

  /**
   * Rules and accounts that named it are detached, as the confirmation says
   * (R42): a rule kept handing new accounts a territory that no longer existed.
   */
  delete: managerProcedure.input(z.object({ id: z.number() })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    await db.transaction(async (tx) => {
      await tx.update(crmTerritoryRules).set({ territoryId: null })
        .where(and(eq(crmTerritoryRules.workspaceId, ctx.workspace.id), eq(crmTerritoryRules.territoryId, input.id)));
      await tx.update(accounts).set({ territoryId: null })
        .where(and(eq(accounts.workspaceId, ctx.workspace.id), eq(accounts.territoryId, input.id)));
      await tx.delete(territories).where(and(eq(territories.id, input.id), eq(territories.workspaceId, ctx.workspace.id)));
    });
    return { ok: true };
  }),
});

/* ──────────────────────────────────────────────────────────────────────── */

type WayIn = { kind: "form" | "page" | "chat"; id: number; name: string; live: boolean };

/** The forms, landing pages and website chats that sell a product. Pages and chats are an admin's to see, as on their own pages. */
async function waysInThatSell(db: NonNullable<Awaited<ReturnType<typeof getDb>>>, workspaceId: number, productId: number, admin: boolean): Promise<WayIn[]> {
  const [onForms, onPages, inChats] = await Promise.all([
    db.select({ id: forms.id, name: forms.title, status: forms.status }).from(forms)
      .where(and(eq(forms.workspaceId, workspaceId), eq(forms.productId, productId))).orderBy(desc(forms.id)),
    !admin ? [] : db.select({ id: landingPages.id, name: landingPages.name, status: landingPages.status }).from(landingPages)
      .where(and(eq(landingPages.workspaceId, workspaceId), eq(landingPages.productId, productId))).orderBy(desc(landingPages.id)),
    !admin ? [] : db.select({ id: chatAgents.id, name: chatAgents.name, status: chatAgents.status, mode: chatAgents.mode }).from(chatAgents)
      .where(and(eq(chatAgents.workspaceId, workspaceId), eq(chatAgents.productId, productId))).orderBy(desc(chatAgents.id)),
  ]);
  return [
    ...onForms.map((f): WayIn => ({ kind: "form", id: f.id, name: f.name, live: f.status === "active" })),
    ...onPages.map((p): WayIn => ({ kind: "page", id: p.id, name: p.name, live: p.status === "published" })),
    ...inChats.map((c): WayIn => ({ kind: "chat", id: c.id, name: c.name, live: c.status === "published" && c.mode !== "off" })),
  ];
}

/** How many lists, segments and email templates are for a product; of the templates, those this member may see. */
async function keptForProduct(db: NonNullable<Awaited<ReturnType<typeof getDb>>>, workspaceId: number, productId: number, me: { userId: number; manager: boolean }) {
  const [lists, segments, templates] = await Promise.all([
    db.select({ id: recordLists.id }).from(recordLists).where(and(eq(recordLists.workspaceId, workspaceId), eq(recordLists.productId, productId))),
    db.select({ id: audienceSegments.id }).from(audienceSegments).where(and(eq(audienceSegments.workspaceId, workspaceId), eq(audienceSegments.productId, productId))),
    db.select({ id: emailTemplates.id, visibility: emailTemplates.visibility, by: emailTemplates.createdByUserId }).from(emailTemplates)
      .where(and(eq(emailTemplates.workspaceId, workspaceId), eq(emailTemplates.productId, productId), ne(emailTemplates.status, "archived"))),
  ]);
  return { lists: lists.length, segments: segments.length, templates: templates.filter((t) => me.manager || t.visibility === "team" || t.by === me.userId).length };
}

export const productsRouter = router({
  list: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return [];
    return db.select().from(products).where(eq(products.workspaceId, ctx.workspace.id)).orderBy(products.name);
  }),

  /** One product with who it is for and the campaigns that sell it, for its own page. */
  get: workspaceProcedure.input(z.object({ id: z.number().int() })).query(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const [product] = await db.select().from(products)
      .where(and(eq(products.id, input.id), eq(products.workspaceId, ctx.workspace.id))).limit(1);
    if (!product) return null;
    const [icp, campaigns, sells, documents] = await Promise.all([
      activeIcp(db, ctx.workspace.id, product.id),
      db.select({ id: areCampaigns.id, name: areCampaigns.name, status: areCampaigns.status }).from(areCampaigns)
        .where(and(eq(areCampaigns.workspaceId, ctx.workspace.id), eq(areCampaigns.productId, product.id), isNull(areCampaigns.archivedAt)))
        .orderBy(desc(areCampaigns.id)).limit(50),
      db.select({ id: sequences.id, name: sequences.name, status: sequences.status, visibility: sequences.visibility, ownerUserId: sequences.ownerUserId, assignedToUserId: sequences.assignedToUserId }).from(sequences)
        .where(and(eq(sequences.workspaceId, ctx.workspace.id), eq(sequences.productId, product.id), eq(sequences.isTemplate, false), ne(sequences.status, "archived")))
        .orderBy(desc(sequences.id)),
      db.select({ id: knowledgeDocuments.id, title: knowledgeDocuments.title, status: knowledgeDocuments.status, enabled: knowledgeDocuments.enabled }).from(knowledgeDocuments)
        .where(and(eq(knowledgeDocuments.workspaceId, ctx.workspace.id), eq(knowledgeDocuments.productId, product.id)))
        .orderBy(desc(knowledgeDocuments.id)),
    ]);
    return {
      ...product,
      links: productLinksOf(product.links),
      campaigns,
      sequences: sells.filter((s) => seesSequence({ role: ctx.member.role, userId: ctx.user.id }, s)).slice(0, 50)
        .map((s) => ({ id: s.id, name: s.name, status: s.status })),
      documents,
      waysIn: await waysInThatSell(db, ctx.workspace.id, product.id, isAdminRole(ctx.member.role)),
      kept: await keptForProduct(db, ctx.workspace.id, product.id, { userId: ctx.user.id, manager: rankOf(ctx.member.role) >= rankOf("manager") }),
      icp: icp ? {
        version: icp.version,
        titles: icpLabels(icp.targetTitles, "title"),
        industries: icpLabels(icp.targetIndustries, "industry"),
        places: icpLabels(icp.targetGeographies, "geography"),
        leftOut: icpLabels(icp.antiPatterns, "antiPattern"),
        sizeMin: icp.targetCompanySizeMin,
        sizeMax: icp.targetCompanySizeMax,
      } : null,
    };
  }),

  /** What each has brought: people written to, answers, meetings and deals. */
  results: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return [];
    return productResults(db, ctx.workspace.id);
  }),

  /** For the catalog: which products say who they are for, and how many campaigns and sequences sell each. */
  usage: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const [icps, campaigns, sells] = await Promise.all([
      db.select({ productId: icpProfiles.productId }).from(icpProfiles)
        .where(and(eq(icpProfiles.workspaceId, ctx.workspace.id), eq(icpProfiles.isActive, true), isNotNull(icpProfiles.productId))),
      db.select({ productId: areCampaigns.productId }).from(areCampaigns)
        .where(and(eq(areCampaigns.workspaceId, ctx.workspace.id), isNotNull(areCampaigns.productId), isNull(areCampaigns.archivedAt))),
      db.select({ productId: sequences.productId }).from(sequences)
        .where(and(eq(sequences.workspaceId, ctx.workspace.id), isNotNull(sequences.productId), eq(sequences.isTemplate, false), ne(sequences.status, "archived"))),
    ]);
    const perProduct = (rows: Array<{ productId: number | null }>) => {
      const counts = new Map<number, number>();
      for (const r of rows) if (r.productId != null) counts.set(r.productId, (counts.get(r.productId) ?? 0) + 1);
      return Array.from(counts, ([productId, n]) => ({ productId, n }));
    };
    return {
      described: Array.from(new Set(icps.map((i) => i.productId).filter((id): id is number => id != null))),
      campaigns: perProduct(campaigns),
      sequences: perProduct(sells),
    };
  }),

  create: workspaceProcedure
    .input(z.object({
      /** Made from the name when none is given. */
      sku: z.string().max(60).optional(),
      name: z.string().trim().min(1, "Type the product's name.").max(200),
      description: z.string().max(20000).optional(),
      category: z.string().max(80).optional(),
      listPrice: z.number().min(0).optional(),
      cost: z.number().min(0).default(0),
      billingCycle: z.enum(["one_time", "monthly", "annual"]).default("annual"),
      ...PRODUCT_PROFILE,
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      if (input.listPrice === undefined && !input.priceOnRequest) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Type the price, or tick that it is on request." });
      }
      const sku = input.sku?.trim() || skuFor(input.name, (await db.select({ sku: products.sku }).from(products)
        .where(eq(products.workspaceId, ctx.workspace.id))).map((p) => p.sku));
      try {
        const ins = await db.insert(products).values({
          ...input,
          sku,
          listPrice: String(input.listPrice ?? 0),
          cost: String(input.cost),
          websiteUrl: webAddress(input.websiteUrl),
          links: typedLinks(input.links ?? []),
          workspaceId: ctx.workspace.id,
          active: true,
        });
        return { ok: true, id: insertIdOf(ins) };
      } catch (e) {
        throw e instanceof TRPCError ? e : productWriteError(e);
      }
    }),

  update: workspaceProcedure.input(z.object({ id: z.number(), patch: PRODUCT_PATCH })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const patch: any = { ...input.patch };
    if (patch.listPrice !== undefined) patch.listPrice = String(patch.listPrice);
    if (patch.cost !== undefined) patch.cost = String(patch.cost);
    if (patch.websiteUrl !== undefined) patch.websiteUrl = webAddress(patch.websiteUrl);
    if (patch.links !== undefined) patch.links = typedLinks(patch.links);
    if (Object.keys(patch).length === 0) return { ok: true };
    try {
      await db.update(products).set(patch).where(and(eq(products.id, input.id), eq(products.workspaceId, ctx.workspace.id)));
    } catch (e) {
      throw productWriteError(e);
    }
    return { ok: true };
  }),

  /**
   * Remove a product nothing uses (audit 2026-10-20, R75). A hard delete of a
   * product on a deal or a quote left those lines pointing at nothing, so
   * this refuses while any line names it, and says to archive it instead
   * (update `active: false`), which hides it from new quotes and keeps every
   * line that already uses it.
   */
  delete: workspaceProcedure.input(z.object({ id: z.number() })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const [deals, dealLines, quoteLines, campaigns, sells, documents, waysIn, written] = await Promise.all([
      db.select({ id: opportunities.id }).from(opportunities)
        .where(and(eq(opportunities.productId, input.id), eq(opportunities.workspaceId, ctx.workspace.id))),
      db.select({ id: dealLineItems.id }).from(dealLineItems)
        .where(and(eq(dealLineItems.productId, input.id), eq(dealLineItems.workspaceId, ctx.workspace.id))),
      db.select({ id: quoteLineItems.id }).from(quoteLineItems)
        .where(and(eq(quoteLineItems.productId, input.id), eq(quoteLineItems.workspaceId, ctx.workspace.id))),
      // An archived campaign counts: Unarchive would bring it back selling nothing.
      db.select({ id: areCampaigns.id }).from(areCampaigns)
        .where(and(eq(areCampaigns.productId, input.id), eq(areCampaigns.workspaceId, ctx.workspace.id))),
      db.select({ id: sequences.id }).from(sequences)
        .where(and(eq(sequences.productId, input.id), eq(sequences.workspaceId, ctx.workspace.id))),
      db.select({ id: knowledgeDocuments.id }).from(knowledgeDocuments)
        .where(and(eq(knowledgeDocuments.productId, input.id), eq(knowledgeDocuments.workspaceId, ctx.workspace.id))),
      waysInThatSell(db, ctx.workspace.id, input.id, true),
      db.select({ id: knowledgeFacts.id }).from(knowledgeFacts)
        .where(and(eq(knowledgeFacts.productId, input.id), eq(knowledgeFacts.workspaceId, ctx.workspace.id))),
    ]);
    if (dealLines.length + quoteLines.length > 0) {
      const used = [
        dealLines.length ? `${dealLines.length} deal line${dealLines.length === 1 ? "" : "s"}` : null,
        quoteLines.length ? `${quoteLines.length} quote line${quoteLines.length === 1 ? "" : "s"}` : null,
      ].filter(Boolean).join(" and ");
      throw new TRPCError({ code: "CONFLICT", message: `This product is on ${used}, so it can't be deleted. Archive it instead: it leaves new quotes and stays on those lines.` });
    }
    // What was won and lost for it would be nobody's.
    if (deals.length > 0) {
      const one = deals.length === 1;
      throw new TRPCError({ code: "CONFLICT", message: `${one ? "A deal is" : `${deals.length} deals are`} about this product, so it can't be deleted. Archive it instead, or choose another product on ${one ? "that deal" : "those deals"} first: Pipeline shows ${one ? "it" : "them"} with this product chosen at the top.` });
    }
    if (campaigns.length > 0) {
      const one = campaigns.length === 1;
      throw new TRPCError({ code: "CONFLICT", message: `${one ? "A campaign sells" : `${campaigns.length} campaigns sell`} this product, so it can't be deleted. Archive it instead, or choose another product in ${one ? "that campaign's" : "those campaigns'"} settings first.` });
    }
    // Its AI steps would go on, about nothing in particular. Archived ones and team templates count, as above.
    if (sells.length > 0) {
      const one = sells.length === 1;
      throw new TRPCError({ code: "CONFLICT", message: `${one ? "A sequence sells" : `${sells.length} sequences sell`} this product, so it can't be deleted. Archive it instead, or choose another product in ${one ? "that sequence's" : "those sequences'"} settings first.` });
    }
    // The chat would answer about nothing in particular, on a page that is about this.
    if (waysIn.length > 0) {
      const of = (kind: WayIn["kind"], one: string, many: string) => {
        const n = waysIn.filter((w) => w.kind === kind).length;
        return n === 0 ? [] : [n === 1 ? `a ${one}` : `${n} ${many}`];
      };
      const used = [...of("form", "form", "forms"), ...of("page", "landing page", "landing pages"), ...of("chat", "website chat", "website chats")];
      const named = used.length > 1 ? `${used.slice(0, -1).join(", ")} and ${used[used.length - 1]}` : used[0];
      throw new TRPCError({ code: "CONFLICT", message: `This product is what ${named} sell${waysIn.length === 1 ? "s" : ""}, so it can't be deleted. Archive it instead, or choose another product there first.` });
    }
    // Left alone they would be found by nobody, and made the company's they would be quoted about everything else it sells.
    if (documents.length > 0) {
      const one = documents.length === 1;
      throw new TRPCError({ code: "CONFLICT", message: `The knowledge base has ${one ? "a document" : `${documents.length} documents`} about this product. Archive the product instead, or first move ${one ? "it" : "them"} elsewhere under Settings → Knowledge base.` });
    }
    if (written.length > 0) {
      throw new TRPCError({ code: "CONFLICT", message: "Somebody wrote facts or answers about this product in the knowledge base. Archive the product instead, or first take them out under Settings → Knowledge base." });
    }
    // Who it was for goes with it: nobody could open that profile again. Lists, segments, templates and a pipeline stay, for any product.
    await db.transaction(async (tx) => {
      await tx.update(crmPipelines).set({ productId: null }).where(and(eq(crmPipelines.workspaceId, ctx.workspace.id), eq(crmPipelines.productId, input.id)));
      await tx.update(recordLists).set({ productId: null }).where(and(eq(recordLists.workspaceId, ctx.workspace.id), eq(recordLists.productId, input.id)));
      await tx.update(audienceSegments).set({ productId: null }).where(and(eq(audienceSegments.workspaceId, ctx.workspace.id), eq(audienceSegments.productId, input.id)));
      await tx.update(emailTemplates).set({ productId: null }).where(and(eq(emailTemplates.workspaceId, ctx.workspace.id), eq(emailTemplates.productId, input.id)));
      await tx.delete(icpProfiles).where(and(eq(icpProfiles.workspaceId, ctx.workspace.id), eq(icpProfiles.productId, input.id)));
      await tx.delete(products).where(and(eq(products.id, input.id), eq(products.workspaceId, ctx.workspace.id)));
    });
    return { ok: true };
  }),
});

/**
 * A failed product write, said as what it was (R75): every error read "SKU
 * already exists", a lost connection included.
 */
function productWriteError(e: unknown): TRPCError {
  if (isDuplicateKeyError(e)) return new TRPCError({ code: "CONFLICT", message: "A product with this SKU already exists." });
  const why = describeWriteError(e);
  if (why) return new TRPCError({ code: "BAD_REQUEST", message: `Couldn't save the product: ${why}.` });
  console.error("[products] write failed:", e);
  return new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Couldn't save the product. Try again." });
}

/* ──────────────────────────────────────────────────────────────────────── */
/* Territory routing rules — auto-assign accounts/leads to a territory/owner */
/* ──────────────────────────────────────────────────────────────────────── */

export const crmTerritoryRulesRouter = router({
  list: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return [];
    return db.select().from(crmTerritoryRules)
      .where(eq(crmTerritoryRules.workspaceId, ctx.workspace.id))
      .orderBy(crmTerritoryRules.priority, crmTerritoryRules.id);
  }),

  create: managerProcedure
    .input(z.object({
      name: z.string().min(1).max(120),
      priority: z.number().int().default(100),
      industry: z.string().max(80).optional(),
      country: z.string().max(80).optional(),
      state: z.string().max(80).optional(),
      companyContains: z.string().max(120).optional(),
      territoryId: z.number().optional(),
      ownerUserId: z.number().optional(),
      active: z.boolean().default(true),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      await assertRowInWorkspace(db, "territory", input.territoryId, ctx.workspace.id);
      await assertOwnerInWorkspace(ctx.workspace.id, input.ownerUserId);
      const r = await db.insert(crmTerritoryRules).values({ ...input, workspaceId: ctx.workspace.id });
      return { id: Number((r as any)[0]?.insertId ?? 0) };
    }),

  update: managerProcedure.input(z.object({ id: z.number(), patch: TERRITORY_RULE_PATCH })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    await assertRowInWorkspace(db, "territory", input.patch.territoryId, ctx.workspace.id);
    await assertOwnerInWorkspace(ctx.workspace.id, input.patch.ownerUserId);
    if (Object.keys(input.patch).length === 0) return { ok: true };
    await db.update(crmTerritoryRules).set(input.patch).where(and(eq(crmTerritoryRules.id, input.id), eq(crmTerritoryRules.workspaceId, ctx.workspace.id)));
    return { ok: true };
  }),

  delete: managerProcedure.input(z.object({ id: z.number() })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    await db.delete(crmTerritoryRules).where(and(eq(crmTerritoryRules.id, input.id), eq(crmTerritoryRules.workspaceId, ctx.workspace.id)));
    return { ok: true };
  }),
});

/* ──────────────────────────────────────────────────────────────────────── */
/* CRM Notes — pinnable freeform notes on any entity                         */
/* ──────────────────────────────────────────────────────────────────────── */

// "prospect": a person on People, whose page carries Notes since layout step 5
// part 3 (2026-12-07). assertRecordInWorkspace checks the person is this
// workspace's, as for every other kind.
const VALID_NOTE_ENTITIES = ["account", "contact", "lead", "opportunity", "customer", "prospect"] as const;

export const crmNotesRouter = router({
  list: workspaceProcedure
    .input(z.object({ entityType: z.enum(VALID_NOTE_ENTITIES), entityId: z.number() }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) return [];
      // With the notes kept on the lead this was: converting it left them behind (2027-01-01).
      const asLead = input.entityType === "lead" ? [] : await leadsBehind(db, ctx.workspace.id, input.entityType, input.entityId);
      return db.select().from(crmNotes)
        .where(and(
          eq(crmNotes.workspaceId, ctx.workspace.id),
          or(
            and(eq(crmNotes.entityType, input.entityType), eq(crmNotes.entityId, input.entityId)),
            asLead.length ? and(eq(crmNotes.entityType, "lead"), inArray(crmNotes.entityId, asLead)) : undefined,
          ),
        ))
        .orderBy(desc(crmNotes.pinned), desc(crmNotes.createdAt))
        .limit(200);
    }),

  create: repProcedure
    .input(z.object({
      entityType: z.enum(VALID_NOTE_ENTITIES),
      entityId: z.number(),
      body: z.string().min(1).max(8000),
      pinned: z.boolean().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      // On a record of this workspace (audit 2026-10-20, X1.1).
      await assertRecordInWorkspace(db, input.entityType, input.entityId, ctx.workspace.id);
      const r = await db.insert(crmNotes).values({
        workspaceId: ctx.workspace.id,
        entityType: input.entityType,
        entityId: input.entityId,
        body: input.body,
        pinned: input.pinned ?? false,
        createdByUserId: ctx.user.id,
      });
      // @[Name](user:ID) notifies the teammate, as the drawer's old note did:
      // the drawer writes here now, so notes have one store (R45). Members
      // of this workspace only, and never yourself.
      const mentioned = Array.from(new Set(Array.from(input.body.matchAll(/@\[[^\]]+\]\(user:(\d+)\)/g), (m) => Number(m[1]))))
        .filter((uid) => Number.isFinite(uid) && uid !== ctx.user.id);
      if (mentioned.length) {
        const members = await db.select({ userId: workspaceMembers.userId }).from(workspaceMembers)
          .where(and(eq(workspaceMembers.workspaceId, ctx.workspace.id), inArray(workspaceMembers.userId, mentioned)));
        for (const { userId } of members) {
          // Through the mention switch (Settings, Notifications): these rows
          // were written straight in, so turning it off muted nothing here.
          await notifyIfEnabled({
            workspaceId: ctx.workspace.id,
            userId,
            event: "mention",
            kind: "mention",
            title: `${ctx.user.name ?? "Someone"} mentioned you`,
            body: readableMentions(input.body).slice(0, 240),
            relatedType: input.entityType,
            relatedId: input.entityId,
          });
        }
      }
      return { id: Number((r as any)[0]?.insertId ?? 0), mentioned };
    }),

  update: repProcedure
    .input(z.object({ id: z.number(), body: z.string().min(1).max(8000).optional(), pinned: z.boolean().optional() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const patch: any = {};
      if (input.body !== undefined) patch.body = input.body;
      if (input.pinned !== undefined) patch.pinned = input.pinned;
      if (Object.keys(patch).length === 0) return { ok: true };
      await db.update(crmNotes).set(patch).where(and(eq(crmNotes.id, input.id), eq(crmNotes.workspaceId, ctx.workspace.id)));
      return { ok: true };
    }),

  delete: repProcedure.input(z.object({ id: z.number() })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    await db.delete(crmNotes).where(and(eq(crmNotes.id, input.id), eq(crmNotes.workspaceId, ctx.workspace.id)));
    return { ok: true };
  }),
});

/* ──────────────────────────────────────────────────────────────────────── */
/* CRM Pipelines — multi-pipeline with configurable stages per workspace     */
/* ──────────────────────────────────────────────────────────────────────── */

/** Legacy stage shape; mirrors the hard-coded STAGES that Pipeline.tsx used. */
const LEGACY_STAGES = [
  { key: "discovery",   label: "Discovery",   sortOrder: 0, defaultWinProb: 15, isWon: false, isLost: false },
  { key: "qualified",   label: "Qualified",   sortOrder: 1, defaultWinProb: 30, isWon: false, isLost: false },
  { key: "proposal",    label: "Proposal",    sortOrder: 2, defaultWinProb: 55, isWon: false, isLost: false },
  { key: "negotiation", label: "Negotiation", sortOrder: 3, defaultWinProb: 75, isWon: false, isLost: false },
  { key: "won",         label: "Won",         sortOrder: 4, defaultWinProb: 100, isWon: true,  isLost: false },
  { key: "lost",        label: "Lost",        sortOrder: 5, defaultWinProb: 0,   isWon: false, isLost: true  },
];

/** Ensure the workspace has at least one pipeline; seed the legacy 6 stages if not.
 *  Self-healing: if a past check-then-insert race left more than one pipeline
 *  flagged isDefault, demote all but the lowest-id one so exactly one default
 *  exists. The lowest-id pipeline is treated as canonical. */
async function ensureDefaultPipeline(db: NonNullable<Awaited<ReturnType<typeof getDb>>>, workspaceId: number): Promise<number> {
  const existing = await db.select().from(crmPipelines)
    .where(eq(crmPipelines.workspaceId, workspaceId))
    .orderBy(crmPipelines.id);
  if (existing.length > 0) {
    const canonical = existing.find((p) => p.isDefault) ?? existing[0];
    // Collapse any extra default flags down to the canonical one.
    const extraDefaults = existing.filter((p) => p.isDefault && p.id !== canonical.id);
    for (const p of extraDefaults) {
      await db.update(crmPipelines).set({ isDefault: false }).where(eq(crmPipelines.id, p.id));
    }
    return canonical.id;
  }
  const r = await db.insert(crmPipelines).values({ workspaceId, name: "Default", isDefault: true, sortOrder: 0 });
  const pipelineId = Number((r as any)[0]?.insertId ?? 0);
  // Guard the check-then-insert race: if a concurrent call already inserted a
  // pipeline, defer to the lowest-id one and drop the row we just created.
  const after = await db.select().from(crmPipelines)
    .where(eq(crmPipelines.workspaceId, workspaceId))
    .orderBy(crmPipelines.id);
  if (after.length > 1) {
    const canonical = after[0];
    if (canonical.id !== pipelineId) {
      await db.delete(crmPipelineStages).where(eq(crmPipelineStages.pipelineId, pipelineId));
      await db.delete(crmPipelines).where(eq(crmPipelines.id, pipelineId));
      return canonical.id;
    }
  }
  await db.insert(crmPipelineStages).values(LEGACY_STAGES.map((s) => ({ ...s, workspaceId, pipelineId })));
  return pipelineId;
}

/** The pipeline a stage belongs to, as the board-scoping helpers need it. */
async function pipelineRefFor(db: NonNullable<Awaited<ReturnType<typeof getDb>>>, workspaceId: number, pipelineId: number) {
  const [row] = await db.select({ id: crmPipelines.id, isDefault: crmPipelines.isDefault }).from(crmPipelines)
    .where(and(eq(crmPipelines.id, pipelineId), eq(crmPipelines.workspaceId, workspaceId))).limit(1);
  return row ?? { id: pipelineId, isDefault: false };
}

async function assertStageKeyFree(db: NonNullable<Awaited<ReturnType<typeof getDb>>>, workspaceId: number, pipelineId: number, key: string) {
  const [clash] = await db.select({ id: crmPipelineStages.id }).from(crmPipelineStages)
    .where(and(eq(crmPipelineStages.workspaceId, workspaceId), eq(crmPipelineStages.pipelineId, pipelineId), eq(crmPipelineStages.key, key)))
    .limit(1);
  if (clash) throw new TRPCError({ code: "CONFLICT", message: `This pipeline already has a stage with the key "${key}".` });
}

// Pipelines and stages are the workspace's configuration: which stages count as
// won and lost, and where deals go when one is deleted. An admin's (audit
// 2026-10-20, R37); any rep could change them.
export const crmPipelinesRouter = router({
  /** Returns all pipelines for the workspace, seeding the Default one if none exist. */
  list: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return [];
    await ensureDefaultPipeline(db, ctx.workspace.id);
    return db.select().from(crmPipelines).where(eq(crmPipelines.workspaceId, ctx.workspace.id)).orderBy(crmPipelines.sortOrder, crmPipelines.id);
  }),

  /**
   * Every stage's display label by key, across the workspace's pipelines (the
   * default pipeline's label wins when two share a key). Home, Pipeline alerts
   * and Analytics showed the key with underscores swapped for spaces, not the
   * name an admin gave the stage (rough-edges review, 2026-12-09).
   */
  stageLabels: workspaceProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return {} as Record<string, string>;
    const defaultId = await ensureDefaultPipeline(db, ctx.workspace.id);
    const rows = await db.select({ key: crmPipelineStages.key, label: crmPipelineStages.label, pipelineId: crmPipelineStages.pipelineId })
      .from(crmPipelineStages).where(eq(crmPipelineStages.workspaceId, ctx.workspace.id))
      .orderBy(crmPipelineStages.sortOrder, crmPipelineStages.id);
    const out: Record<string, string> = {};
    for (const r of [...rows.filter((x) => x.pipelineId === defaultId), ...rows.filter((x) => x.pipelineId !== defaultId)]) {
      if (r.key && r.label && !(r.key in out)) out[r.key] = r.label;
    }
    return out;
  }),

  /** Return one pipeline with its stages. If pipelineId is omitted, returns the default. */
  get: workspaceProcedure
    .input(z.object({ pipelineId: z.number().optional() }).optional())
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const pipelineId = input?.pipelineId ?? await ensureDefaultPipeline(db, ctx.workspace.id);
      const [pipeline] = await db.select().from(crmPipelines)
        .where(and(eq(crmPipelines.id, pipelineId), eq(crmPipelines.workspaceId, ctx.workspace.id)))
        .limit(1);
      if (!pipeline) throw new TRPCError({ code: "NOT_FOUND" });
      const stageRows = await db.select().from(crmPipelineStages)
        .where(and(eq(crmPipelineStages.workspaceId, ctx.workspace.id), eq(crmPipelineStages.pipelineId, pipelineId)))
        .orderBy(crmPipelineStages.sortOrder, crmPipelineStages.id);
      // How many deals each stage holds, so the settings page can say what a
      // delete or a Won/Lost change will touch (R18).
      const onBoard = await db.select({ stage: opportunities.stage }).from(opportunities)
        .where(boardDealsWhere(ctx.workspace.id, pipeline));
      const counts = new Map<string, number>();
      for (const d of onBoard) counts.set(d.stage, (counts.get(d.stage) ?? 0) + 1);
      const stages = stageRows.map((st) => ({ ...st, dealCount: counts.get(st.key) ?? 0 }));
      return { pipeline, stages, dealCount: onBoard.length };
    }),

  createPipeline: adminWsProcedure
    .input(z.object({ name: z.string().min(1).max(120), cloneFromPipelineId: z.number().optional(),
      /** The product its deals are about; none: any. */
      productId: optId }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      await assertInWorkspace(db, products, input.productId, ctx.workspace.id, "Product");
      const r = await db.insert(crmPipelines).values({ workspaceId: ctx.workspace.id, name: input.name, isDefault: false, sortOrder: 99, productId: input.productId ?? null });
      const pipelineId = Number((r as any)[0]?.insertId ?? 0);

      // Seed stages: clone from source pipeline or fall back to legacy template.
      let stageRows: Array<(typeof LEGACY_STAGES)[number] & { goal?: string | null; steps?: string[] }> = LEGACY_STAGES;
      if (input.cloneFromPipelineId) {
        const src = await db.select().from(crmPipelineStages)
          .where(and(eq(crmPipelineStages.workspaceId, ctx.workspace.id), eq(crmPipelineStages.pipelineId, input.cloneFromPipelineId)))
          .orderBy(crmPipelineStages.sortOrder);
        if (src.length > 0) {
          stageRows = src.map((s) => ({
            key: s.key, label: s.label, sortOrder: s.sortOrder,
            defaultWinProb: s.defaultWinProb, isWon: s.isWon, isLost: s.isLost,
            goal: s.goal, steps: storedSteps(s.steps),
          }));
        }
      }
      await db.insert(crmPipelineStages).values(stageRows.map((s) => ({ ...s, workspaceId: ctx.workspace.id, pipelineId })));
      invalidateStageIndex(ctx.workspace.id);
      return { id: pipelineId };
    }),

  /**
   * Its name, and the one product it is for. Given one, the deals in it that
   * name no product are about it from then on: left alone they would be on
   * that product's board and hidden when only its deals are shown.
   */
  renamePipeline: adminWsProcedure
    .input(z.object({ id: z.number(), name: z.string().min(1).max(120), productId: optId }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const ws = ctx.workspace.id;
      const [pipeline] = await db.select({ isDefault: crmPipelines.isDefault }).from(crmPipelines).where(and(eq(crmPipelines.id, input.id), eq(crmPipelines.workspaceId, ws))).limit(1);
      if (!pipeline) throw new TRPCError({ code: "NOT_FOUND", message: "That pipeline no longer exists." });
      await assertInWorkspace(db, products, input.productId, ws, "Product");
      if (input.productId && pipeline.isDefault) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "The default pipeline takes every deal, so it can't be for one product. Make a pipeline for that product." });
      }
      await db.update(crmPipelines).set({ name: input.name, ...(input.productId === undefined ? {} : { productId: input.productId }) })
        .where(and(eq(crmPipelines.id, input.id), eq(crmPipelines.workspaceId, ws)));
      return { ok: true, marked: await dealsHereAreAbout(db, ws, input.id, input.productId) };
    }),

  setDefault: adminWsProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [next] = await db.select({ productId: crmPipelines.productId }).from(crmPipelines)
        .where(and(eq(crmPipelines.id, input.id), eq(crmPipelines.workspaceId, ctx.workspace.id))).limit(1);
      if (!next) throw new TRPCError({ code: "NOT_FOUND", message: "That pipeline no longer exists." });
      // Every deal that says nothing would land on one product's board.
      if (next.productId) throw new TRPCError({ code: "BAD_REQUEST", message: "This pipeline is for one product. Make it for any product first: the default takes every deal." });
      // Clear other defaults, then set this one. Not transactional — acceptable per HANDOFF gotcha #4.
      await db.update(crmPipelines).set({ isDefault: false }).where(eq(crmPipelines.workspaceId, ctx.workspace.id));
      await db.update(crmPipelines).set({ isDefault: true }).where(and(eq(crmPipelines.id, input.id), eq(crmPipelines.workspaceId, ctx.workspace.id)));
      // The default pipeline is the fallback resolvedStageFor consults for a
      // deal with no pipelineId, so this changes the answer too.
      invalidateStageIndex(ctx.workspace.id);
      return { ok: true };
    }),

  deletePipeline: adminWsProcedure
    .input(z.object({ id: z.number(), moveToPipelineId: z.number().int().positive().optional() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      // Don't allow deleting the default pipeline.
      const [target] = await db.select().from(crmPipelines).where(and(eq(crmPipelines.id, input.id), eq(crmPipelines.workspaceId, ctx.workspace.id))).limit(1);
      if (!target) throw new TRPCError({ code: "NOT_FOUND" });
      if (target.isDefault) throw new TRPCError({ code: "BAD_REQUEST", message: "Cannot delete the default pipeline" });
      // Its deals move to another pipeline first (R18): left behind, they sat
      // on no board while every revenue number still counted them.
      const [{ n }] = await db.select({ n: sql<number>`count(*)` }).from(opportunities).where(boardDealsWhere(ctx.workspace.id, target));
      let moved = 0;
      if (Number(n) > 0) {
        if (!input.moveToPipelineId || input.moveToPipelineId === input.id) {
          throw new TRPCError({ code: "BAD_REQUEST", message: `${n} deal${Number(n) === 1 ? " is" : "s are"} in this pipeline. Pick a pipeline to move ${Number(n) === 1 ? "it" : "them"} to.` });
        }
        const [dest] = await db.select({ id: crmPipelines.id, name: crmPipelines.name, productId: crmPipelines.productId }).from(crmPipelines)
          .where(and(eq(crmPipelines.id, input.moveToPipelineId), eq(crmPipelines.workspaceId, ctx.workspace.id))).limit(1);
        if (!dest) throw new TRPCError({ code: "NOT_FOUND", message: "That pipeline no longer exists." });
        moved = await moveDealsToPipeline(db, {
          workspaceId: ctx.workspace.id, from: target, toPipelineId: dest.id, actorUserId: ctx.user.id,
          note: `Pipeline "${target.name}" deleted — moved to "${dest.name}"`,
        });
        await dealsHereAreAbout(db, ctx.workspace.id, dest.id, dest.productId);
      }
      await db.delete(crmPipelineStages).where(and(eq(crmPipelineStages.pipelineId, input.id), eq(crmPipelineStages.workspaceId, ctx.workspace.id)));
      await db.delete(crmPipelines).where(and(eq(crmPipelines.id, input.id), eq(crmPipelines.workspaceId, ctx.workspace.id)));
      invalidateStageIndex(ctx.workspace.id);
      return { ok: true, moved };
    }),

  /** Bring a product's deals into its own pipeline, each in the same stage, or the first of the same kind. */
  gatherDeals: adminWsProcedure.input(z.object({ id: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const ws = ctx.workspace.id;
    const all = await db.select({ id: crmPipelines.id, name: crmPipelines.name, isDefault: crmPipelines.isDefault, productId: crmPipelines.productId }).from(crmPipelines).where(eq(crmPipelines.workspaceId, ws));
    const own = all.find((p) => p.id === input.id);
    if (!own) throw new TRPCError({ code: "NOT_FOUND", message: "That pipeline no longer exists." });
    if (!own.productId) throw new TRPCError({ code: "BAD_REQUEST", message: "This pipeline is for any product. Say which one it is for first." });
    let moved = 0;
    for (const from of all.filter((p) => p.productId !== own.productId)) {
      moved += await moveDealsToPipeline(db, { workspaceId: ws, from, toPipelineId: own.id, actorUserId: ctx.user.id, which: eq(opportunities.productId, own.productId), note: `Its product has its own pipeline: moved to "${own.name}"` });
    }
    return { moved };
  }),

  createStage: adminWsProcedure
    .input(z.object({
      pipelineId: z.number(),
      key: z.string().min(1).max(60),
      label: z.string().min(1).max(120),
      sortOrder: z.number().int().default(0),
      defaultWinProb: z.number().int().min(0).max(100).default(20),
      isWon: z.boolean().default(false),
      isLost: z.boolean().default(false),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      await assertRowInWorkspace(db, "pipeline", input.pipelineId, ctx.workspace.id);
      // A key is how a deal names its stage; two stages sharing one in a
      // pipeline made the board put the deal in whichever came first (R18).
      await assertStageKeyFree(db, ctx.workspace.id, input.pipelineId, input.key);
      const r = await db.insert(crmPipelineStages).values({ ...input, workspaceId: ctx.workspace.id });
      invalidateStageIndex(ctx.workspace.id);
      return { id: Number((r as any)[0]?.insertId ?? 0) };
    }),

  updateStage: adminWsProcedure
    .input(z.object({
      id: z.number(),
      patch: z.object({
        key: z.string().min(1).max(60).optional(),
        label: z.string().min(1).max(120).optional(),
        sortOrder: z.number().int().optional(),
        defaultWinProb: z.number().int().min(0).max(100).optional(),
        isWon: z.boolean().optional(),
        isLost: z.boolean().optional(),
        /** What a deal is here for, and the steps that move it on. */
        goal: z.string().max(MAX_GOAL).nullable().optional(),
        steps: z.array(z.string().max(MAX_STEP)).max(50).optional(),
      }),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [stage] = await db.select().from(crmPipelineStages)
        .where(and(eq(crmPipelineStages.id, input.id), eq(crmPipelineStages.workspaceId, ctx.workspace.id))).limit(1);
      if (!stage) throw new TRPCError({ code: "NOT_FOUND" });
      const pipeline = await pipelineRefFor(db, ctx.workspace.id, stage.pipelineId);
      const rekey = input.patch.key !== undefined && input.patch.key !== stage.key;
      if (rekey) await assertStageKeyFree(db, ctx.workspace.id, stage.pipelineId, input.patch.key!);
      const { goal, steps, ...rest } = input.patch;
      await db.update(crmPipelineStages).set({
        ...rest, ...(goal === undefined ? {} : { goal: goal?.trim() || null }), ...(steps === undefined ? {} : { steps: cleanSteps(steps) }),
      }).where(and(eq(crmPipelineStages.id, input.id), eq(crmPipelineStages.workspaceId, ctx.workspace.id)));
      // A new key carries the stage's deals with it; they held the old one and
      // fell off the board (R18).
      if (rekey) await rekeyStageDeals(db, { workspaceId: ctx.workspace.id, pipeline, fromKey: stage.key, toKey: input.patch.key! });
      // Ticking Won on a stage retroactively reclassifies every deal sitting in
      // it — that is the point of deriving at read time — so the memo has to
      // go, and the deals' won / lost dates follow the flags.
      const isWon = input.patch.isWon ?? !!stage.isWon;
      const isLost = input.patch.isLost ?? !!stage.isLost;
      if (isWon !== !!stage.isWon || isLost !== !!stage.isLost) {
        await restampStageDeals(db, { workspaceId: ctx.workspace.id, pipeline, key: input.patch.key ?? stage.key, isWon: isWon && !isLost, isLost });
      }
      invalidateStageIndex(ctx.workspace.id);
      return { ok: true };
    }),

  /**
   * Delete a stage (R18). Its deals move to another stage of the same kind in
   * the same pipeline — a won deal to another Won stage, so past revenue stays
   * revenue — and a pipeline keeps at least one Won stage.
   */
  deleteStage: adminWsProcedure
    .input(z.object({ id: z.number(), moveToKey: z.string().min(1).max(60).optional() }))
    .mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const [doomed] = await db.select().from(crmPipelineStages)
      .where(and(eq(crmPipelineStages.id, input.id), eq(crmPipelineStages.workspaceId, ctx.workspace.id))).limit(1);
    if (!doomed) throw new TRPCError({ code: "NOT_FOUND" });
    const siblings = await db.select().from(crmPipelineStages)
      .where(and(eq(crmPipelineStages.workspaceId, ctx.workspace.id), eq(crmPipelineStages.pipelineId, doomed.pipelineId)));
    const kind = (r: { isWon: unknown; isLost: unknown }) => (Number(r.isLost) ? "lost" : Number(r.isWon) ? "won" : "open");
    const others = siblings.filter((r) => r.id !== doomed.id);
    if (kind(doomed) === "won" && !others.some((r) => kind(r) === "won")) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "This is the pipeline's only Won stage — without one, no deal in it can be won. Add another Won stage first." });
    }
    const pipeline = await pipelineRefFor(db, ctx.workspace.id, doomed.pipelineId);
    const [{ n }] = await db.select({ n: sql<number>`count(*)` }).from(opportunities)
      .where(boardDealsWhere(ctx.workspace.id, pipeline, doomed.key));
    let moved = 0;
    if (Number(n) > 0) {
      const dest = others.find((r) => r.key === input.moveToKey);
      if (!dest) {
        throw new TRPCError({ code: "BAD_REQUEST", message: `${n} deal${Number(n) === 1 ? " is" : "s are"} in this stage. Pick a stage to move ${Number(n) === 1 ? "it" : "them"} to.` });
      }
      if (kind(dest) !== kind(doomed)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: `Move these deals to another ${kind(doomed) === "open" ? "open" : kind(doomed) === "won" ? "Won" : "Lost"} stage, so their numbers stay where they are.` });
      }
      moved = await moveDealsOffStage(db, {
        workspaceId: ctx.workspace.id, pipeline, fromKey: doomed.key, toKey: dest.key, actorUserId: ctx.user.id,
        note: `Stage "${doomed.label}" deleted — moved to "${dest.label}"`,
      });
    }
    await db.delete(crmPipelineStages).where(and(eq(crmPipelineStages.id, input.id), eq(crmPipelineStages.workspaceId, ctx.workspace.id)));
    invalidateStageIndex(ctx.workspace.id);
    return { ok: true, moved };
  }),

  /** The steps we suggest, for the stages every pipeline begins with. A stage that has its own keeps them. */
  suggestSteps: adminWsProcedure.input(z.object({ pipelineId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const stages = await db.select({ id: crmPipelineStages.id, key: crmPipelineStages.key, goal: crmPipelineStages.goal, steps: crmPipelineStages.steps }).from(crmPipelineStages)
      .where(and(eq(crmPipelineStages.workspaceId, ctx.workspace.id), eq(crmPipelineStages.pipelineId, input.pipelineId)));
    let filled = 0;
    for (const s of stages) {
      const ours = SUGGESTED_GUIDE[s.key];
      if (!ours || s.goal?.trim() || storedSteps(s.steps).length) continue;
      await db.update(crmPipelineStages).set({ goal: ours.goal, steps: ours.steps }).where(and(eq(crmPipelineStages.id, s.id), eq(crmPipelineStages.workspaceId, ctx.workspace.id)));
      filled++;
    }
    return { filled };
  }),

  /** Bulk reorder — pass [{id, sortOrder}]. */
  reorderStages: adminWsProcedure
    .input(z.object({ items: z.array(z.object({ id: z.number(), sortOrder: z.number().int() })).min(1) }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      for (const it of input.items) {
        await db.update(crmPipelineStages).set({ sortOrder: it.sortOrder })
          .where(and(eq(crmPipelineStages.id, it.id), eq(crmPipelineStages.workspaceId, ctx.workspace.id)));
      }
      // sortOrder decides the column order of the funnel and stage-distribution
      // widgets, which now read this table instead of a hardcoded list.
      invalidateStageIndex(ctx.workspace.id);
      return { ok: true };
    }),
});
