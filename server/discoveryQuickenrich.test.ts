/**
 * QuickEnrich in the Find-prospects fan-out (owner ask 2026-08-21).
 *
 * The contract: the SAME finder, the SAME budget, the SAME ranking as the
 * ARE campaigns' `quickenrich` source — one QuickEnrich allowance across
 * both surfaces. The budget only holds if every consumer WRITES the ledger
 * it reads; wiring this exposed that the discovery Apollo source consulted
 * its cap but never wrote a pull back (silent double-spend), fixed here for
 * both via one recordPullLedger.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { toRawFindRow } from "../server/services/discovery/index";
import { ARE_DEFAULT_SOURCE_ORDER, ARE_SOURCE_IDS, resolveSourceOrder } from "../shared/areSources";

const svc = readFileSync("server/services/discovery/index.ts", "utf8");
const engine = readFileSync("server/areEngine.ts", "utf8");
const page = readFileSync("client/src/pages/usip/FindProspects.tsx", "utf8");

describe("campaigns skip QuickEnrich when it cannot apply their places (owner decision 2026-10-18)", () => {
  it("the engine checks the places first, before the key, the cap, or any call", () => {
    const fn = engine.slice(engine.indexOf("async function discoverViaQuickenrich"), engine.indexOf("let res = await quickenrichContactFinder(apiKey, body)"));
    const check = fn.indexOf("quickenrichGeoCoverage(targeting.geos)");
    expect(check).toBeGreaterThan(-1);
    expect(fn.indexOf("if (unfilterableGeos.length > 0)")).toBeGreaterThan(check);
    expect(fn.indexOf("getQuickEnrichKey(")).toBeGreaterThan(fn.indexOf("if (unfilterableGeos.length > 0)"));
    expect(fn.slice(fn.indexOf("if (unfilterableGeos.length > 0)"), fn.indexOf("getQuickEnrichKey(")))
      .toContain("return { raw: [], nextQe: null }");
  });

  it("a state campaign searches by the person's area, falls back to the country, and keeps only people inside", () => {
    const fn = engine.slice(engine.indexOf("async function discoverViaQuickenrich"), engine.indexOf("async function discoverViaInternalCrm"));
    // 2026-10-27 (audit Phase 3): every search names who pays (qeMeter).
    const first = fn.indexOf("let res = await quickenrichContactFinder(apiKey, body, qeMeter)");
    // The states go out as the person's area, before the first search.
    const area = fn.indexOf("body.locality = { include: states.map((s) => s.name) }");
    expect(area).toBeGreaterThan(-1);
    expect(area).toBeLessThan(first);
    // Only an empty FIRST page by area falls back: no area, 100 a page, its own cursor.
    const fallback = fn.slice(fn.indexOf("if (byArea && res.ok && res.people.length === 0 && body.page === 1)"), fn.indexOf("if (!res.ok)"));
    expect(fallback).toContain("delete body.locality");
    expect(fallback).toContain("body.per_page = 100");
    expect(fallback).toContain("qeKey = keyOf(body)");
    expect(fallback).toContain("res = await quickenrichContactFinder(apiKey, body, qeMeter)");
    // Every other campaign keeps its cursor: the key grows only when locality/per_page are sent.
    expect(fn).toContain("if (b.locality) parts.push(b.locality)");
    // Only the people inside are ranked, kept and queued.
    expect(fn).toContain('found = res.people.filter((_, i) => verdicts[i] === "inside")');
    expect(fn).toContain("const ranked = [...found]");
  });
});

describe("QuickEnrich as a Find-prospects source", () => {
  it("person mode fans out to quickenrich; account mode does not (it is a people DB)", () => {
    const person = svc.slice(svc.indexOf('if (mode === "person") {'), svc.indexOf("} else {", svc.indexOf('if (mode === "person") {')));
    expect(person).toContain('({ source: "quickenrich", ...r })'); // with its note (P63, 2026-10-27)
    const account = svc.slice(svc.indexOf("// Account mode keeps the company-shaped sources"), svc.indexOf("const settled = await Promise.allSettled(tasks)"));
    expect(account).not.toContain("quickenrich");
  });

  it("shares the campaigns' budget vocabulary end to end — cap, used, headroom, ranking", () => {
    const fn = svc.slice(svc.indexOf("async function discoverViaQuickEnrich"), svc.indexOf("export type SearchMode"));
    expect(fn).toContain("getQuickenrichDailyPullCap(workspaceId)");
    expect(fn).toContain("quickenrichPulledToday(workspaceId)");
    expect(fn).toContain("buildQuickenrichFilters(");
    // has_email first — the paid lookup converts those, so they get headroom
    // before the maybes; identical rule to the ARE source.
    expect(fn).toContain("Number(b.hasEmail) - Number(a.hasEmail)");
    expect(fn).toContain(".slice(0, headroom)");
    // Refuses to search their whole database with no title/industry filter.
    expect(fn).toContain("if (!body) return { raw: [], note:"); // and says why (P63, 2026-10-27)
    // Same helpers the engine's source uses — one vocabulary, two callers.
    for (const sym of ["getQuickenrichDailyPullCap", "quickenrichPulledToday", "buildQuickenrichFilters", "quickenrichContactFinder"]) {
      expect(engine, `engine also uses ${sym}`).toContain(sym);
    }
  });

  it("every pull WRITES the ledger the caps read — quickenrich AND the Apollo leak found alongside", () => {
    const fn = svc.slice(svc.indexOf("async function discoverViaQuickEnrich"), svc.indexOf("export type SearchMode"));
    expect(fn).toContain('recordPullLedger(workspaceId, "quickenrich"');
    const apollo = svc.slice(svc.indexOf("async function discoverViaApollo"), svc.indexOf("export type SearchMode"));
    expect(apollo).toContain('recordPullLedger(workspaceId, "apollo"');
    const ledger = svc.slice(svc.indexOf("async function recordPullLedger"), svc.indexOf("async function discoverViaApollo"));
    expect(ledger).toContain("db.insert(areScrapeJobs)");
    expect(ledger).toContain('status: "complete"');
  });

  it("raw-find rows are clamped to COLUMN widths — one long headline must never lose a run", () => {
    // Live 2026-08-21: the generic 400-char clamp exceeded varchar(80/200)
    // columns, MySQL strict mode rejected the row, and the multi-row insert
    // took the whole run's finds down with it. QuickEnrich rows were merely
    // the first with a >200-char title.
    const long = "x".repeat(500);
    const row = toRawFindRow(1, 1, "quickenrich", {
      firstName: long, lastName: long, title: long, companyName: long,
      companyDomain: long, location: long, pageTitle: long,
    });
    expect(row.firstName!.length).toBeLessThanOrEqual(80);
    expect(row.lastName!.length).toBeLessThanOrEqual(80);
    expect(row.title!.length).toBeLessThanOrEqual(200);
    expect(row.companyName!.length).toBeLessThanOrEqual(200);
    expect(row.companyDomain!.length).toBeLessThanOrEqual(200);
    expect(row.location!.length).toBeLessThanOrEqual(200);
    expect(row.pageTitle!.length).toBeLessThanOrEqual(400);
    // And the insert has a per-row fallback so an unstorable row is skipped,
    // not fatal to every source's finds.
    expect(svc).toContain("raw_find row unstorable, skipped");
  });

  it("the page's source list matches the fan-out per mode, QuickEnrich and Apollo included", () => {
    // The page no longer prints the fan-out as prose: its per-run picker
    // (2026-09-22) is built from these two lists, which sourcePicker.test.ts
    // pins equal to the service's candidate arrays. Pin the entries here too.
    // No "web" since 2026-10-27 (audit P62): it needs a URL, and this search is text.
    expect(page).toContain('const PERSON_SOURCES: AreSourceId[] = ["linkedin", "news", "apollo", "quickenrich"]');
    expect(page).toContain('const ACCOUNT_SOURCES: AreSourceId[] = ["google_business", "news", "apollo"]');
  });
});

describe("QuickEnrich is the PRIMARY source (owner decision 2026-08-24), and the order is workspace-configurable", () => {
  // Task order IS dedup priority: settled results are walked in tasks order
  // and identity claims are first-wins, so an earlier source's row is the
  // one that enters the queue when two sources find the same person. The
  // order comes from resolveSourceOrder — EXECUTED here, not grepped.
  it("the default checking order puts quickenrich first and covers every source", () => {
    expect(ARE_DEFAULT_SOURCE_ORDER[0]).toBe("quickenrich");
    expect([...ARE_DEFAULT_SOURCE_ORDER].sort()).toEqual([...ARE_SOURCE_IDS].sort());
  });

  it("resolveSourceOrder: stored order wins, unmentioned sources append in default order", () => {
    const r = resolveSourceOrder(["news", "internal"], null, ARE_SOURCE_IDS);
    expect(r.slice(0, 2)).toEqual(["news", "internal"]);
    expect(r).toEqual(["news", "internal", ...ARE_DEFAULT_SOURCE_ORDER.filter((s) => s !== "news" && s !== "internal")]);
  });

  it("resolveSourceOrder: the workspace mask disables a source everywhere, unknown ids drop, selection filters", () => {
    expect(resolveSourceOrder(null, { apollo: false }, ARE_SOURCE_IDS)).not.toContain("apollo");
    // absent/true = enabled — an old sparse mask must not disable working sources
    expect(resolveSourceOrder(null, { apollo: true }, ARE_SOURCE_IDS)).toContain("quickenrich");
    expect(resolveSourceOrder(["events", "quickenrich"], null, ARE_SOURCE_IDS)[0]).toBe("quickenrich");
    expect(resolveSourceOrder(null, null, ["news"])).toEqual(["news"]);
    // "web" is no longer a source (audit A25/P62, 2026-10-27): a stored one drops.
    expect(resolveSourceOrder(null, null, ["web"] as never)).toEqual([]);
  });

  it("the engine builds its tasks FROM the resolver and walks them in order — as a WATERFALL that stops at the open-slot count", () => {
    expect(engine).toContain("resolveSourceOrder(wsSourceRow?.order, wsSourceRow?.mask, sources as AreSourceId[])");
    // Since 2026-09-14 (prospect-source registry): sequential, in order,
    // and the loop stops once `slots` net-new prospects are queued — a later
    // source is never called (or paid) for people an earlier one supplied.
    // The old Promise.allSettled fan-out paid every vendor for the same person.
    // 2026-11-07 (audit F12): each source runs under its own spend feature,
    // still awaited one at a time, in order, with the slots still open.
    // 2026-11-25 (prospect-data allowance): a vendor source on a key that is
    // not the workspace's own gets the open slots shrunk to what is left of
    // the plan's month; every other source, and every workspace on no plan,
    // still gets `remaining` itself (holdAllowance grants the whole ask).
    expect(engine).toContain("value = await mergeRequestContext({ feature: DISCOVERY_SOURCE_FEATURE(id, campaign.id) }, () => factory(ask));");
    // A registry source with no factory of its own runs through the registry (a source added later).
    expect(engine).toContain("const factory = taskFactories[id] ?? ((n: number) =>");
    expect(engine).toContain("const ask = hold ? hold.granted : remaining;");
    expect(engine).toContain("const hold = isAllowanceVendor(id) ? await holdAllowance(campaign.workspaceId, id, remaining, { unitsEach: poolUnitsPerPerson(id) }) : null;");
    expect(engine).toContain("const remaining = slots - totalNew;");
    expect(engine).toContain('skipped: "target met by earlier sources"');
    expect(engine).not.toContain("const settled = await Promise.allSettled(tasks)");
  });

  it("the Find-prospects fan-out honours the same mask through the same resolver", () => {
    expect(svc).toContain("resolveSourceOrder(wsSourceRow?.order, wsSourceRow?.mask, ARE_SOURCE_IDS)");
    expect(svc).toContain("disabled in workspace Settings");
  });
});

describe("QuickEnrich page rotation is threaded through the engine", () => {
  it("the pull requests the persisted cursor's page, keyed to the filters actually sent", () => {
    expect(engine).toContain("body.page = currentQuickenrichPage(qePageState, qeKey)");
    expect(engine).toContain("nextQuickenrichPage(qePageState, qeKey, res.people.length)");
  });

  it("runDiscovery persists the advanced cursor WITHOUT clobbering it on a skipped pull", () => {
    // 2026-11-07 (audit F37 rest, batch ARES): a skipped pull still keeps the
    // stored cursor, both the shared one and each sector group's own.
    expect(engine).toContain("qe: vendorGroup ? (persistedState.qe ?? null) : (quickenrichNextPage ?? persistedState.qe ?? null),");
    expect(engine).toContain("qe: quickenrichNextPage ?? vendorCursors.qe ?? null,");
  });

  it("a failed request holds the cursor (nextQe null) rather than skipping unseen people", () => {
    const fn = engine.slice(
      engine.indexOf("async function discoverViaQuickenrich"),
      engine.indexOf("async function discoverViaInternalCrm"),
    );
    const failBranch = fn.slice(fn.indexOf("if (!res.ok)"), fn.indexOf("const nextQe"));
    expect(failBranch).toContain("nextQe: null");
  });
});
