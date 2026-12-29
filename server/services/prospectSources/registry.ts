/**
 * ProspectSourceRegistry — resolves adapters by slug, filters them by the
 * workspace's credentials, capability match, budget and circuit state, and
 * returns them in the workspace's checking order.
 *
 * ADDING A VENDOR = one adapter file + one line in SOURCE_FACTORIES. The
 * `Record<ProspectSourceSlug, …>` type makes a vocabulary entry without a
 * factory a compile error (the areSources rule, applied here too).
 *
 * Priority: the workspace's existing `areSourceOrder` / `areScraperSources`
 * (the ONE order+mask resolver, @shared/areSources.resolveSourceOrder) is
 * the tenant's waterfall order for the vendors it names; vendors it does
 * not name (stubs) fall in after, ranked by rankSourcesForQuery (free
 * preview first, then native support of the lead filter). A caller may put
 * named sources ahead of all that (`first`): the people search puts the
 * owner's AppSumo sources first (owner ask 2026-12-18).
 */
import { eq } from "drizzle-orm";
import { workspaceSettings } from "../../../drizzle/schema";
import { getDb } from "../../db";
import {
  PROSPECT_SOURCE_SLUGS,
  STUB_SOURCE_SLUGS,
  matchCapabilities,
  rankSourcesForQuery,
  type CapabilityMatch,
  type ProspectSourceSlug,
  type SearchCriteria,
  type SourceCapabilities,
} from "@shared/prospectSources";
import { ARE_SOURCE_IDS, resolveSourceOrder, type AreSourceId } from "@shared/areSources";
import { ALLOWANCE_ENDED_REASON, ALLOWANCE_UNKNOWN_REASON } from "@shared/prospectAllowance";
import type { BudgetSnapshot, ProspectSource, SourceCredentials } from "./types";
import { credentialView, loadCredentials, type CredentialRowView } from "./credentials";
import { circuitState, type CircuitState } from "./circuit";
import { membershipEnded } from "../allowanceSharing";
import { remainingUnits } from "./ledger";
import { createWarmySenderSource } from "./adapters/warmysender";
import { createQuickEnrichSource } from "./adapters/quickenrich";
import { createApolloSource } from "./adapters/apollo";
import { createLeadOceanSource } from "./adapters/leadocean";
import { createHunterSource, createLemlistSource } from "./adapters/stubs";
import { createAleadsSource } from "./adapters/aleads";
import { createClugtmSource } from "./adapters/clugtm";

const SOURCE_FACTORIES: Record<ProspectSourceSlug, () => ProspectSource> = {
  warmysender: createWarmySenderSource,
  quickenrich: createQuickEnrichSource,
  apollo: createApolloSource,
  leadocean: createLeadOceanSource,
  hunter: createHunterSource,
  lemlist: createLemlistSource,
  aleads: createAleadsSource,
  clugtm: createClugtmSource,
};

const instances = new Map<ProspectSourceSlug, ProspectSource>();

export function getSource(slug: ProspectSourceSlug): ProspectSource {
  let s = instances.get(slug);
  if (!s) { s = SOURCE_FACTORIES[slug](); instances.set(slug, s); }
  return s;
}

export function listSources(): ProspectSource[] {
  return PROSPECT_SOURCE_SLUGS.map((s) => getSource(s));
}

/** Test seam — swap an adapter (e.g. a fake WarmySender) for one run. */
export function _overrideSource(slug: ProspectSourceSlug, s: ProspectSource | null): void {
  if (s) instances.set(slug, s); else instances.delete(slug);
}

export interface SourceStatus {
  slug: ProspectSourceSlug;
  displayName: string;
  docsUrl: string;
  capabilities: SourceCapabilities;
  acquisition: "on_demand" | "none";
  implemented: boolean;
  /** Workspace-wide enable mask (Settings → Revenue Engine → sources). */
  enabled: boolean;
  /** Position in the workspace's checking order (0-based), null when unordered. */
  order: number | null;
  credential: Omit<CredentialRowView, "config"> & { config: Record<string, unknown> };
  /**
   * Where this source's credentials and circuit state live. It is not trivia:
   * a `legacy` source keeps its breaker in a process-local Map (see
   * circuit.ts), so a UI showing it a countdown is reading one container's
   * memory, which a deploy forgets. Reported so a surface can SAY that
   * instead of implying the state is durable (F12, 2026-10-30).
   */
  credentialMode: "table" | "legacy";
  circuit: CircuitState;
  budget: BudgetSnapshot[];
  /** Ledger-derived headroom for the leads bucket: null = uncapped/untracked. */
  leadsRemaining: number | null;
  match: CapabilityMatch | null;
}

/**
 * The ledger periods a pull is held against. Pool use is governed by the
 * source's platform ceiling, not the lender's per-workspace ledger (each
 * borrower would otherwise get a whole copy of the lender's vendor
 * allowance); a plan's shared use by the plan's daily cap (owner 2026-11-25,
 * services/prospectAllowance). Own keys and plain loans keep their ledger.
 */
export function periodsFor(s: ProspectSource, creds: SourceCredentials, now: Date = new Date()) {
  if (creds.origin === "pool") return [];
  if (creds.origin && creds.origin !== "own" && creds.dailyCapOverride != null) return [];
  return s.budgetPeriods({ now, credentials: creds });
}

function isImplemented(s: ProspectSource): boolean {
  return !STUB_SOURCE_SLUGS.includes(s.slug);
}

async function workspaceOrder(workspaceId: number): Promise<{ order: AreSourceId[]; mask: Record<string, unknown> }> {
  const db = await getDb();
  let row: { order: unknown; mask: unknown } | undefined;
  if (db) {
    [row] = await db
      .select({ order: workspaceSettings.areSourceOrder, mask: workspaceSettings.areScraperSources })
      .from(workspaceSettings)
      .where(eq(workspaceSettings.workspaceId, workspaceId))
      .limit(1);
  }
  const mask = (row?.mask && typeof row.mask === "object" ? row.mask : {}) as Record<string, unknown>;
  // Order ignoring the mask (so a disabled source still reports its slot).
  const order = resolveSourceOrder(row?.order, {}, ARE_SOURCE_IDS);
  return { order, mask };
}

/**
 * Everything the UI needs per source: manifest, credential status, circuit,
 * live budget and — given criteria — the capability verdict.
 */
/**
 * A vendor's allowance answer, kept a few minutes for display (audit
 * 2026-10-20, L9): Settings → Data sources, ARE Settings and the source strip
 * asked the vendor on every load, and Find Prospects again on every change of
 * criteria. Only sources whose allowance comes from the vendor (credential
 * table); Apollo and QuickEnrich count their own ledger, which is current.
 * Never used to gate a pull: eligibleFor asks fresh.
 */
const DISPLAY_BUDGET_TTL_MS = 3 * 60_000;
const displayBudgetCache = new Map<string, { at: number; value: BudgetSnapshot[] }>();

async function displayBudget(workspaceId: number, s: ProspectSource, creds: SourceCredentials): Promise<BudgetSnapshot[]> {
  if (s.credentialMode !== "table") return s.remainingBudget(creds);
  const key = `${workspaceId}:${s.slug}`;
  const hit = displayBudgetCache.get(key);
  if (hit && Date.now() - hit.at < DISPLAY_BUDGET_TTL_MS) return hit.value;
  const value = await s.remainingBudget(creds);
  displayBudgetCache.set(key, { at: Date.now(), value });
  return value;
}

/** New credentials, new allowance: drop what was shown for the old ones. */
export function forgetDisplayBudget(workspaceId: number, slug: string): void {
  displayBudgetCache.delete(`${workspaceId}:${slug}`);
}

export function __clearDisplayBudgetsForTests(): void {
  displayBudgetCache.clear();
}

export async function describeSources(workspaceId: number, criteria?: SearchCriteria | null): Promise<SourceStatus[]> {
  const { order, mask } = await workspaceOrder(workspaceId);
  // Each source's reads and vendor call run side by side; they took turns.
  return Promise.all(listSources().map(async (s): Promise<SourceStatus> => {
    const cred = await credentialView(workspaceId, s);
    const creds = cred.configured ? await loadCredentials(workspaceId, s) : null;
    const caps = s.capabilities(creds);
    const circuit = await circuitState(workspaceId, s.slug, s.credentialMode);
    let budget: BudgetSnapshot[] = [];
    let leadsRemaining: number | null = null;
    if (creds) {
      try { budget = await displayBudget(workspaceId, s, creds); } catch { budget = []; }
      const periods = periodsFor(s, creds);
      if (periods.length > 0) {
        leadsRemaining = (await remainingUnits(workspaceId, s.slug, "leads", periods)).total;
      } else {
        const lead = budget.find((b) => b.bucket === "leads");
        leadsRemaining = lead ? lead.remaining : null;
      }
    }
    const idx = order.indexOf(s.slug as AreSourceId);
    return {
      slug: s.slug, displayName: s.displayName, docsUrl: s.docsUrl, capabilities: caps,
      acquisition: s.acquisition, implemented: isImplemented(s),
      enabled: mask[s.slug] !== false,
      order: idx === -1 ? null : idx,
      credential: cred, credentialMode: s.credentialMode, circuit, budget, leadsRemaining,
      match: criteria ? matchCapabilities(caps, criteria) : null,
    };
  }));
}

export interface EligibleSource {
  source: ProspectSource;
  credentials: SourceCredentials;
  capabilities: SourceCapabilities;
  match: CapabilityMatch;
  /** null = uncapped / unknown; 0 never appears here (0 is skipped). */
  leadsRemaining: number | null;
}

export interface SkippedSource {
  slug: ProspectSourceSlug;
  reason: "no_credentials" | "credential_invalid" | "disabled" | "cannot_honour" | "budget_exhausted" | "circuit_open" | "not_implemented" | "not_selected" | "membership_ended" | "membership_unreadable";
  detail: string;
}

/**
 * Is this source switched off for the workspace (the "Use …" switch on its
 * Settings card)? Off means off for everything the source can do, so callers
 * outside the search waterfall (services/secondVerifier) ask here too.
 */
export async function sourceSwitchedOff(workspaceId: number, slug: ProspectSourceSlug): Promise<boolean> {
  const { mask } = await workspaceOrder(workspaceId);
  return mask[slug] === false;
}

/**
 * Why this workspace may not search on a shared or lent key, or null when it
 * may: its membership is over (owner, 2026-12-29: "stop ended memberships
 * from taking shared data"), or that could not be read. A search is never
 * counted against a plan, so the allowance's own hold does not see one: it is
 * stopped here, where every search, preview and free count picks its sources.
 */
async function sharedDataStopped(workspaceId: number): Promise<Pick<SkippedSource, "reason" | "detail"> | null> {
  try {
    return (await membershipEnded(workspaceId)) ? { reason: "membership_ended", detail: ALLOWANCE_ENDED_REASON } : null;
  } catch (e) {
    console.error(`[prospectSources] could not read whether workspace ${workspaceId}'s membership has ended; shared sources are not used until it can be:`, (e as Error)?.message);
    return { reason: "membership_unreadable", detail: ALLOWANCE_UNKNOWN_REASON };
  }
}

/**
 * The sources named in `first` go to the front, in that order; every other
 * source keeps its place behind them. Nothing is added or dropped.
 */
export function putFirst<T extends { source: { slug: string } }>(list: T[], first?: readonly string[] | null): T[] {
  if (!first?.length) return list;
  const rank = (slug: string) => first.indexOf(slug);
  const front = list.filter((e) => rank(e.source.slug) !== -1).sort((a, b) => rank(a.source.slug) - rank(b.source.slug));
  return front.concat(list.filter((e) => rank(e.source.slug) === -1));
}

/**
 * The waterfall input: eligible sources in checking order, plus why each
 * other source was left out (surfaced in run logs and the source strip).
 * `only` restricts to a campaign's selected sources (its prospectSources).
 */
export async function eligibleFor(
  workspaceId: number,
  criteria: SearchCriteria,
  opts?: { only?: string[] | null; requireFull?: boolean; first?: readonly string[] | null },
): Promise<{ eligible: EligibleSource[]; skipped: SkippedSource[] }> {
  const { order, mask } = await workspaceOrder(workspaceId);
  const eligible: EligibleSource[] = [];
  const skipped: SkippedSource[] = [];
  const sources = listSources();
  const only = opts?.only ? new Set(opts.only) : null;
  // Asked once, and only when a source here runs on a key that is not its own.
  let over: Promise<Pick<SkippedSource, "reason" | "detail"> | null> | null = null;
  const sharedStopped = () => (over ??= sharedDataStopped(workspaceId));
  for (let i = 0; i < sources.length; i++) {
    const s = sources[i];
    if (!isImplemented(s)) { skipped.push({ slug: s.slug, reason: "not_implemented", detail: "registered, not implemented" }); continue; }
    if (only && !only.has(s.slug)) { skipped.push({ slug: s.slug, reason: "not_selected", detail: "not selected for this run" }); continue; }
    // "Every eligible source" must not spend money nobody chose to spend: a
    // source that bills its previews runs only when a person named it.
    if (!only && !s.capabilities().supportsFreePreview) { skipped.push({ slug: s.slug, reason: "not_selected", detail: "bills its previews, so it runs only when chosen" }); continue; }
    if (mask[s.slug] === false) { skipped.push({ slug: s.slug, reason: "disabled", detail: "disabled in workspace Settings" }); continue; }
    const creds = await loadCredentials(workspaceId, s);
    if (!creds) { skipped.push({ slug: s.slug, reason: "no_credentials", detail: "no API key for this workspace" }); continue; }
    if (creds.origin !== "own") {
      const stop = await sharedStopped();
      if (stop) { skipped.push({ slug: s.slug, ...stop }); continue; }
    }
    if (s.credentialMode === "table") {
      const view = await credentialView(workspaceId, s);
      if (view.status === "invalid") { skipped.push({ slug: s.slug, reason: "credential_invalid", detail: view.validationError ?? "key failed validation" }); continue; }
    }
    const caps = s.capabilities(creds);
    const match = matchCapabilities(caps, criteria);
    if (match.verdict === "cannot" || (opts?.requireFull && match.verdict !== "full")) {
      skipped.push({ slug: s.slug, reason: "cannot_honour", detail: match.missing.length ? `cannot filter on ${match.missing.join(", ")}` : "no usable filters" });
      continue;
    }
    const circuit = await circuitState(workspaceId, s.slug, s.credentialMode);
    if (circuit.open) { skipped.push({ slug: s.slug, reason: "circuit_open", detail: `paused after ${circuit.failures} consecutive failures until ${circuit.openUntil?.toISOString() ?? "later"}` }); continue; }
    let leadsRemaining: number | null = null;
    const periods = periodsFor(s, creds);
    if (periods.length > 0) {
      leadsRemaining = (await remainingUnits(workspaceId, s.slug, "leads", periods)).total;
    } else {
      try {
        const lead = (await s.remainingBudget(creds)).find((b) => b.bucket === "leads");
        leadsRemaining = lead ? lead.remaining : null;
      } catch { leadsRemaining = null; }
    }
    if (leadsRemaining != null && leadsRemaining <= 0) { skipped.push({ slug: s.slug, reason: "budget_exhausted", detail: "allowance used up for this period" }); continue; }
    eligible.push({ source: s, credentials: creds, capabilities: caps, match, leadsRemaining });
  }
  // Workspace order first (explicit tenant priority), then query-aware rank
  // for anything the workspace never ordered.
  const pos = new Map<string, number>();
  for (let i = 0; i < order.length; i++) pos.set(order[i], i);
  const ordered = eligible.filter((e) => pos.has(e.source.slug)).sort((a, b) => (pos.get(a.source.slug) ?? 0) - (pos.get(b.source.slug) ?? 0));
  const rest = rankSourcesForQuery(eligible.filter((e) => !pos.has(e.source.slug)).map((e) => ({ slug: e.source.slug, capabilities: e.capabilities, e })), criteria).map((x) => x.e);
  return { eligible: putFirst(ordered.concat(rest), opts?.first), skipped };
}
