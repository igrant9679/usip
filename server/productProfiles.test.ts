/**
 * Several products in one workspace, each with its own customers (owner,
 * 2027-01-01).
 *
 *   1. one profile per product beside the workspace's own, each with its own versions
 *   2. a campaign goes by its product's: who it looks for, who scores well, which one fits best
 *   3. what it is selling is on the campaign, and changing it rewrites the plan
 *   4. the catalog says what a product does, and deletes nothing a campaign sells
 *   5. the email writers are told that one product and no other
 *   6. nothing else asks for "the active profile"
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync, readdirSync } from "node:fs";
import { join, sep } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, asked: [] as { name: string; system: string; user: string }[], body: "", told: [] as any[], products: [] as any[] };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./routers/are/notify", async (a) => ({ ...(await a<typeof import("./routers/are/notify")>()), areNotify: async (n: unknown) => { h.told.push(n); } }));
vi.mock("./services/research/targetingPrior", async (a) => ({
  ...(await a<typeof import("./services/research/targetingPrior")>()),
  researchPriorForIcp: async () => "",
  researchTargeting: async () => ({ titles: ["Researched Title"], industries: ["Researched Industry"], geographies: ["Nevada, United States"], employeeMin: null, employeeMax: null }),
}));
vi.mock("./_core/llm", async (a) => ({
  ...(await a<typeof import("./_core/llm")>()),
  invokeLLM: async (p: any) => {
    const name = p?.response_format?.json_schema?.name ?? p?.outputSchema?.name ?? "?";
    const part = (r: string) => (p?.messages ?? []).filter((m: any) => m.role === r).map((m: any) => m.content).join("\n");
    h.asked.push({ name, system: part("system"), user: part("user") });
    const reply = (o: unknown) => ({ choices: [{ message: { content: JSON.stringify(o) } }] });
    if (name === "campaign_template") return reply({ steps: [0, 1].map((i) => ({ stepIndex: i, day: i * 7, channel: "email", archetype: "value", skeleton: `Plan ${i}`, ctaPattern: "Ask" })) });
    if (name === "personalized_sequence") return reply({ steps: [0, 1].map((i) => ({ stepIndex: i, day: i * 7, channel: "email", subject: `Closing the books ${i}`, body: h.body })) });
    if (name === "sequence_quality") return reply({ specificity: 8, clarity: 8, brevity: 8, cta: 8, totalScore: 32, feedback: "ok" });
    if (name === "icp_match_score") return reply({ industry: 15, title: 15, companySize: 15, geography: 15, antiPatternPenalty: 0, total: 60 });
    if (name === "prospect_enrichment") return reply({
      triggerEvents: [], painSignals: [], personalisationHooks: [], techStack: [], recentNews: [], industryEvents: [], linkedinSummary: "s", companyOneLiner: "c",
      inferredCompanyName: "", recommendedChannel: "email", recommendedTiming: { dayOfWeek: "Tue", hourOfDay: 10, timezone: "UTC" }, enrichmentConfidence: 70,
    });
    return reply({ targetIndustries: [{ industry: "Retail", weight: 100, examples: [] }], targetTitles: [{ title: "Store Manager", seniority: "", role: "", weight: 50 }], targetGeographies: [], targetTechStack: [], antiPatterns: [], topConversionSignals: [], aiRationale: "From the deals." });
  },
}));
vi.mock("@/lib/trpc", () => ({ trpc: { products: { list: { useQuery: () => ({ data: h.products }) } } } }));
// Radix draws its list only once it is open: plain elements show what it is given.
vi.mock("@/components/ui/select", () => {
  const plain = (tag: string) => (p: any) => createElement(tag, p.value !== undefined ? { "data-value": p.value } : null, p.children);
  return { Select: plain("div"), SelectContent: plain("ul"), SelectGroup: plain("section"), SelectLabel: plain("h6"), SelectItem: plain("li"), SelectTrigger: plain("button"), SelectValue: () => null };
});

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { runIcpInference } from "./routers/are/icp";
import { generateCampaignTemplate, runEnrichAgent, runSequenceAgent } from "./routers/are/prospects";
import { fallbackTargeting, icpForCampaign, icpsForCampaigns } from "./services/are/icpFor";
import { campaignAudience } from "./services/are/campaignAudience";
import { campaignPreflight } from "./services/are/campaignPreflight";
import { campaignBriefBlock, campaignPlanKey } from "./services/are/campaignBrief";
import { productFactLines, productFacts, skuFor, webAddress } from "./services/productProfile";
import { productLinksOf, productPriceText } from "@shared/productProfile";
import { ProductSelect } from "../client/src/components/usip/ProductSelect";

const WS = 2, OTHER = 9, USER = 20;
/** Made-up products: software for city treasurers, and a service for clinics. Theirs is another workspace's. */
const LEDGER = 31, AUDITS = 32, THEIRS = 39;
const ROOT = join(__dirname, "..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");
/** The text between two anchors; an anchor that is gone fails instead of passing as -1. */
const between = (src: string, from: string, to: string) => {
  const a = src.indexOf(from);
  expect(a, `anchor: ${from}`).toBeGreaterThan(-1);
  const b = src.indexOf(to, a + from.length);
  expect(b, `anchor: ${to}`).toBeGreaterThan(-1);
  return src.slice(a, b);
};
const rows = (t: string) => h.db.rowsOf(t) as any[];
const caller = () => appRouter.createCaller({
  user: { id: USER, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const profile = (id: number, over: Record<string, unknown>) => rows("icp_profiles").push({
  id, workspaceId: WS, productId: null, version: 1, isActive: true, targetTitles: [], targetIndustries: [], targetGeographies: [], antiPatterns: [], targetTechStack: [],
  targetCompanySizeMin: null, targetCompanySizeMax: null, manualOverrides: null, confidenceScore: 0, ...over,
});
const active = (productId: number | null) => rows("icp_profiles").filter((p) => p.workspaceId === WS && (p.productId ?? null) === productId && p.isActive);
const titles = (p: any) => (p?.targetTitles ?? []).map((t: any) => t.title ?? t);
const campaign = (id: number, over: Record<string, unknown> = {}) => {
  rows("are_campaigns").push({
    id, workspaceId: WS, name: `Campaign ${id}`, description: null, status: "paused", ownerUserId: USER, autonomyMode: "batch_approval", channelsEnabled: { email: true, linkedin: false },
    sequenceTemplate: "standard_7step", generatedTemplate: null, goalType: "reply", copyMode: "per_person", icpOverrides: {}, prospectSources: ["internal"], productId: null, icpProfileId: null,
    archivedAt: null, researchSectorId: null, researchPersonaId: null, sequencePrompt: null, promptSubject: null, promptBody: null, promptSignature: null, ...over,
  });
  return rows("are_campaigns").find((c) => c.id === id);
};
const person = () => {
  rows("prospect_queue").push({
    id: 1, workspaceId: WS, campaignId: 7, firstName: "Dana", lastName: "Okafor", email: "dana@example.com", title: "City Treasurer", companyName: "Town of Pinebrook", companyDomain: "pinebrook.example",
    industry: null, sourceType: "apollo", icpMatchScore: 40, sequenceStatus: "pending", enrichmentStatus: "pending", enrichAttempts: 0, enrichRetryAt: null, updatedAt: new Date(),
  });
};

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { [WS]: "admin" }, wsId: () => WS });
  h.asked = []; h.told = []; h.products = [];
  h.body = "Hi {{firstName}}, Kite Ledger closes a town's books in a day. Worth a look?";
  rows("workspaces").push({ id: WS, name: "Marlow Studio", slug: "marlow", ownerUserId: USER, archivedAt: null, plan: "trial" });
  rows("workspace_settings").push({ workspaceId: WS, timezone: "America/New_York", icpFallback: "merged", companyDescription: "Marlow Studio sells software and services." });
  const product = (id: number, over: Record<string, unknown>) => rows("products").push({
    id, workspaceId: WS, sku: `SKU-${id}`, kind: "product", description: null, category: "Software", valueProposition: null, websiteUrl: null, links: null, priceOnRequest: false,
    listPrice: "0.00", cost: "0.00", billingCycle: "annual", active: true, ...over,
  });
  product(LEDGER, { name: "Kite Ledger", valueProposition: "Closes a town's books in a day.", listPrice: "125.00", billingCycle: "monthly", websiteUrl: "https://ledger.example/", links: [{ label: "Two-minute tour", url: "https://ledger.example/tour" }] });
  product(AUDITS, { name: "Harbor Audits", kind: "service", category: "Services", priceOnRequest: true, listPrice: "9000.00", description: "An audit of a clinic's records." });
  product(THEIRS, { workspaceId: OTHER, name: "Theirs" });
  profile(50, { targetTitles: [{ title: "Finance Director" }], targetGeographies: [{ country: "United States", region: "Ohio" }], version: 4 });
  profile(59, { workspaceId: OTHER, productId: THEIRS, targetTitles: [{ title: "Their Buyer" }] });
});

/* ── 1. A profile of its own ─────────────────────────────────────────────── */

describe("each product has its own profile", () => {
  const save = (productId: number | null, base: number | null, ...targetTitles: string[]) =>
    caller().are.icp.override({ productId, baseProfileId: base, targetTitles } as any);

  it("describing one leaves the workspace's own and the other product's in use", async () => {
    expect(await save(LEDGER, null, "City Treasurer")).toMatchObject({ success: true, version: 1 });
    expect(await save(AUDITS, null, "Clinic Manager")).toMatchObject({ success: true, version: 1 });
    expect([null, LEDGER, AUDITS].map((p) => active(p).map(titles))).toEqual([[["Finance Director"]], [["City Treasurer"]], [["Clinic Manager"]]]);
    // The next version replaces that product's alone.
    const v1 = active(LEDGER)[0].id;
    expect(await save(LEDGER, v1, "Town Accountant")).toMatchObject({ version: 2 });
    expect([null, LEDGER, AUDITS].map((p) => active(p).map(titles))).toEqual([[["Finance Director"]], [["Town Accountant"]], [["Clinic Manager"]]]);
    expect(rows("icp_profiles").find((p) => p.id === 59).isActive).toBe(true);
  });

  it("each is read, listed and put back by itself", async () => {
    await save(LEDGER, null, "City Treasurer");
    await save(LEDGER, active(LEDGER)[0].id, "Town Accountant");
    expect(titles(await caller().are.icp.getCurrent({ productId: LEDGER }))).toEqual(["Town Accountant"]);
    expect(titles(await caller().are.icp.getCurrent())).toEqual(["Finance Director"]);
    expect(await caller().are.icp.getCurrent({ productId: AUDITS })).toBeNull();
    expect((await caller().are.icp.getHistory({ productId: LEDGER })).map((v) => v.version)).toEqual([2, 1]);
    expect((await caller().are.icp.getHistory()).map((v) => v.version)).toEqual([4]);
    await caller().are.icp.restore({ id: rows("icp_profiles").find((p) => p.productId === LEDGER && p.version === 1).id });
    expect(active(LEDGER).map(titles)).toEqual([["City Treasurer"]]);
    // The one put back is the one read, not the newest.
    expect(titles(await caller().are.icp.getCurrent({ productId: LEDGER }))).toEqual(["City Treasurer"]);
    expect(active(null).map(titles)).toEqual([["Finance Director"]]);
    expect(h.told[0].title).toBe("Kite Ledger's ideal customer profile is back to version 1");
  });

  it("a box opened on another profile can't save over this one, nor can another workspace's product be described or read", async () => {
    await save(LEDGER, null, "City Treasurer");
    await expect(save(LEDGER, 50, "Late")).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(save(THEIRS, null, "Mine now")).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await caller().are.icp.getCurrent({ productId: THEIRS })).toBeNull();
    expect(rows("icp_profiles").filter((p) => p.productId === THEIRS)).toHaveLength(1);
  });

  it("what the AI learns from won deals is the workspace's own, and takes no product's place or number", async () => {
    await save(LEDGER, null, "City Treasurer");
    rows("icp_profiles").find((p) => p.productId === LEDGER).version = 12;
    rows("opportunities").push({ id: 1, workspaceId: WS, name: "Won", stage: "won", value: "1000.00", createdAt: new Date("2026-09-01"), closeDate: new Date("2026-10-01") });
    await runIcpInference(WS);
    expect(active(null)).toHaveLength(1);
    expect(active(null)[0]).toMatchObject({ version: 5 });
    expect(active(null)[0].productId ?? null).toBeNull();
    expect(active(LEDGER).map(titles)).toEqual([["City Treasurer"]]);
  });
});

/* ── 2. Whose customers a campaign looks for ─────────────────────────────── */

describe("a campaign goes by its product's customers", () => {
  const EMPTY = { targetTitles: [], targetIndustries: [], targetGeographies: [], keywords: [] };
  beforeEach(() => profile(51, { productId: LEDGER, targetTitles: [{ title: "City Treasurer" }], targetIndustries: [{ industry: "Government" }] }));

  it("its product's, the workspace's where nobody has described it, and never another workspace's", async () => {
    const of = async (productId: number | null) => { const r = await icpForCampaign(h.db, WS, { productId }); return [r.of, ...titles(r.icp)]; };
    expect(await of(LEDGER)).toEqual(["product", "City Treasurer"]);
    expect(await of(AUDITS)).toEqual(["company", "Finance Director"]);
    expect(await of(null)).toEqual(["company", "Finance Director"]);
    expect(await of(THEIRS)).toEqual(["company", "Finance Director"]);
    // And the chooser, which asks for many at once.
    const pick = await icpsForCampaigns(h.db, WS, [{ productId: LEDGER }, { productId: AUDITS }, { productId: null }, { productId: THEIRS }]);
    expect([LEDGER, AUDITS, null, THEIRS].map((productId) => titles(pick({ productId }))[0])).toEqual(["City Treasurer", "Finance Director", "Finance Director", "Finance Director"]);
  });

  it("a product's profile stands alone: no place, title or research of the company's is added to it", async () => {
    const mine = await fallbackTargeting(h.db, WS, { productId: LEDGER });
    expect(mine).toMatchObject({ of: "product", mode: "inferred", researched: null });
    expect(await campaignAudience(h.db, WS, { icpOverrides: EMPTY, productId: LEDGER })).toMatchObject({ from: "product", titles: ["City Treasurer"], industries: ["Government"], places: [] });
    const all = await campaignAudience(h.db, WS, { icpOverrides: EMPTY });
    expect(all).toMatchObject({ from: "workspace", titles: ["Finance Director", "Researched Title"], industries: ["Researched Industry"] });
    expect(all.places).toHaveLength(2);
    // What the campaign says itself comes before both.
    expect(await campaignAudience(h.db, WS, { icpOverrides: { ...EMPTY, targetTitles: ["Mayor"] }, productId: LEDGER })).toMatchObject({ from: "own", titles: ["Mayor"] });
  });

  it("people are scored against that product's customers", async () => {
    campaign(7, { productId: LEDGER });
    person();
    await runEnrichAgent(1, WS);
    const [score] = h.asked.filter((a) => a.name === "icp_match_score");
    const told = score.system + score.user;
    expect(told).toContain("City Treasurer");
    expect(told).not.toContain("Finance Director");
  });

  it("the check before a start says whose customers, and that a product nobody described borrows the workspace's", async () => {
    const audience = async (productId: number | null) => (await campaignPreflight(h.db, WS, { id: 0, ownerUserId: USER, prospectSources: ["internal"], channelsEnabled: { email: true }, icpOverrides: EMPTY, productId })).checks.find((c) => c.key === "audience")!;
    expect(await audience(LEDGER)).toMatchObject({ ok: true, blocking: false, href: `/are/icp?product=${LEDGER}` });
    expect((await audience(LEDGER)).detail).toContain("the people Kite Ledger is for (");
    expect(await audience(AUDITS)).toMatchObject({ ok: false, blocking: false, href: `/are/icp?product=${AUDITS}` });
    expect((await audience(AUDITS)).detail).toMatch(/^Nobody has said who Harbor Audits is for/);
    expect(await audience(null)).toMatchObject({ ok: true, blocking: false, href: "/are/icp" });
  });
});

/* ── 3. What a campaign sells ────────────────────────────────────────────── */

describe("what a campaign is selling", () => {
  it("is set when it is made, kept by a copy, and filters the list", async () => {
    await caller().are.campaigns.create({ name: "Treasurers", productId: LEDGER } as any);
    const c = rows("are_campaigns").find((x) => x.name === "Treasurers");
    expect(c.productId).toBe(LEDGER);
    await caller().are.campaigns.clone({ id: c.id });
    expect(rows("are_campaigns").find((x) => x.name === "Copy of Treasurers").productId).toBe(LEDGER);
    await caller().are.campaigns.create({ name: "Everybody" } as any);
    expect((await caller().are.campaigns.list({ productId: LEDGER })).map((x) => x.name).sort()).toEqual(["Copy of Treasurers", "Treasurers"]);
    expect([await caller().are.campaigns.count({ productId: LEDGER }), await caller().are.campaigns.count({})]).toEqual([{ total: 2 }, { total: 3 }]);
  });

  it("a change writes the plan again, and another workspace's product is refused", async () => {
    campaign(7, { productId: LEDGER, generatedTemplate: { steps: [1] }, generatedTemplateAt: new Date() });
    const c = () => rows("are_campaigns").find((x) => x.id === 7);
    await caller().are.campaigns.update({ id: 7, name: "The same one" });
    expect(c().generatedTemplate).toEqual({ steps: [1] });
    await caller().are.campaigns.update({ id: 7, productId: AUDITS });
    expect(c()).toMatchObject({ productId: AUDITS, generatedTemplate: null });
    await expect(caller().are.campaigns.update({ id: 7, productId: THEIRS })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller().are.campaigns.create({ name: "Theirs", productId: THEIRS } as any)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await caller().are.campaigns.update({ id: 7, productId: null });
    expect(c().productId).toBeNull();
    // A save that says nothing about it leaves it.
    await caller().are.campaigns.update({ id: 7, productId: LEDGER });
    await caller().are.campaigns.update({ id: 7, name: "Renamed" });
    expect(c()).toMatchObject({ productId: LEDGER, name: "Renamed" });
  });
});

/* ── 4. The catalog ──────────────────────────────────────────────────────── */

describe("the catalog", () => {
  const base = { name: "Tide Maps", billingCycle: "annual" as const, cost: 0 };

  it("keeps what a product does and its links, and makes the code from its name", async () => {
    const { id } = await caller().products.create({ ...base, listPrice: 40, websiteUrl: "tide.example", valueProposition: "Shows high water.", links: [{ label: "", url: "tide.example/tour" }, { label: "", url: " " }] } as any);
    const p = rows("products").find((x) => x.name === "Tide Maps");
    expect(id).toBe(p.id);
    expect(p).toMatchObject({ sku: "TIDE-MAPS", websiteUrl: "https://tide.example/", valueProposition: "Shows high water.", links: [{ label: "tide.example", url: "https://tide.example/tour" }] });
    await caller().products.create({ ...base, name: "tide maps!", priceOnRequest: true } as any);
    expect(rows("products").at(-1)).toMatchObject({ sku: "TIDE-MAPS-2", priceOnRequest: true });
  });

  it("asks for a price or the tick, and for addresses that are addresses", async () => {
    await expect(caller().products.create({ ...base } as any)).rejects.toMatchObject({ code: "BAD_REQUEST", message: "Type the price, or tick that it is on request." });
    for (const websiteUrl of ["not an address", "javascript:alert(1)", "ftp://tide.example", "https://me:secret@tide.example", "localhost"])
      await expect(caller().products.create({ ...base, listPrice: 1, websiteUrl } as any), websiteUrl).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller().products.update({ id: LEDGER, patch: { links: [{ label: "Tour", url: "" }] } })).rejects.toMatchObject({ message: '"Tour" has no address yet.' });
    expect(rows("products")).toHaveLength(3);
  });

  it("one product says who it is for and what sells it", async () => {
    profile(51, { productId: LEDGER, targetTitles: [{ title: "City Treasurer" }], antiPatterns: [{ dimension: "industry", value: "Casinos", reason: "" }], targetCompanySizeMin: 20 });
    campaign(7, { productId: LEDGER });
    campaign(8, { productId: LEDGER, archivedAt: new Date() });
    campaign(9);
    expect(await caller().products.get({ id: LEDGER })).toMatchObject({
      name: "Kite Ledger", links: [{ label: "Two-minute tour" }], campaigns: [{ id: 7 }],
      icp: { version: 1, titles: ["City Treasurer"], places: [], leftOut: ["Casinos"], sizeMin: 20, sizeMax: null },
    });
    expect(await caller().products.get({ id: AUDITS })).toMatchObject({ icp: null, campaigns: [] });
    expect(await caller().products.get({ id: THEIRS })).toBeNull();
    expect(await caller().products.usage()).toEqual({ described: [LEDGER], campaigns: [{ productId: LEDGER, n: 1 }], sequences: [] });
  });

  it("one that a campaign sells can't be deleted, an archived campaign's included; otherwise its profile goes with it", async () => {
    profile(51, { productId: LEDGER, targetTitles: [{ title: "City Treasurer" }] });
    campaign(7, { productId: LEDGER, archivedAt: new Date() });
    await expect(caller().products.delete({ id: LEDGER })).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("A campaign sells this product") });
    expect(active(LEDGER)).toHaveLength(1);
    rows("are_campaigns")[0].productId = null;
    await caller().products.delete({ id: LEDGER });
    expect(rows("products").map((p) => p.id)).toEqual([AUDITS, THEIRS]);
    expect(rows("icp_profiles").map((p) => p.id)).toEqual([50, 59]);
  });

  it("the small parts", () => {
    expect(productPriceText({ listPrice: "125.00", billingCycle: "monthly" })).toBe("$125 a month");
    expect(productPriceText({ listPrice: "99.50", billingCycle: "one_time" })).toBe("$99.50 once");
    expect(productPriceText({ listPrice: "125.00", billingCycle: "monthly", priceOnRequest: true })).toBe("On request");
    expect(productPriceText({ listPrice: "0.00", billingCycle: "annual" })).toBe("");
    expect(productLinksOf([{ label: "a", url: "https://a.example" }, { label: "b", url: "javascript:x" }, null, "c"])).toEqual([{ label: "a", url: "https://a.example" }]);
    expect(productLinksOf(null)).toEqual([]);
    expect(skuFor("  Café & Co ", ["CAFE-CO", "cafe-co-2"])).toBe("CAFE-CO-3");
    expect(skuFor("!!!", [])).toBe("ITEM");
    expect(webAddress("  ")).toBeNull();
    expect(webAddress("http://a.example/x?y=1")).toBe("http://a.example/x?y=1");
  });
});

/* ── 5. What the writers are told ────────────────────────────────────────── */

describe("the email writers", () => {
  it("the plan, the writer and the score are all told the one product it sells", async () => {
    campaign(7, { productId: LEDGER });
    person();
    Object.assign(rows("prospect_queue")[0], { enrichmentStatus: "complete" });
    rows("prospect_intelligence").push({ id: 101, prospectQueueId: 1, workspaceId: WS, generatedSequence: null, copyHoldReason: null, painSignals: [], personalisationHooks: [{ hook: "A small finance office" }], triggerEvents: [] });
    await generateCampaignTemplate(rows("are_campaigns")[0], false);
    await runSequenceAgent(1, WS, 7);
    for (const name of ["campaign_template", "personalized_sequence", "sequence_quality"]) {
      const asked = h.asked.filter((a) => a.name === name);
      expect(asked.length, name).toBeGreaterThan(0);
      for (const a of asked) {
        const told = a.system + a.user;
        expect(told, name).toContain("## The product this campaign sells\nName: Kite Ledger (a product)");
        expect(told, name).toContain("Price: $125 a month");
        expect(told, name).toContain("Link: Two-minute tour https://ledger.example/tour");
        expect(told, name).not.toContain("Harbor Audits");
      }
    }
  });

  it("a price on request is never given to them, and one nobody typed isn't either", async () => {
    const facts = (await productFacts(h.db, WS, AUDITS))!;
    const lines = productFactLines(facts);
    expect(lines).toContain("Name: Harbor Audits (a service)");
    expect(lines).toContain("Price: none to give. Never state or guess one.");
    expect(lines).not.toContain("9,000");
    expect(productFactLines({ ...facts, price: "" })).toContain("Price: none to give.");
    expect(await productFacts(h.db, WS, THEIRS)).toBeNull();
    expect(await productFacts(h.db, WS, null)).toBeNull();
  });

  it("a campaign that sells nothing in particular reads, and keeps its plan, as before", async () => {
    const c = { name: "Treasurers", description: "Software for towns" };
    const ledger = (await productFacts(h.db, WS, LEDGER))!;
    expect(campaignBriefBlock(c)).not.toContain("this campaign sells");
    expect(campaignBriefBlock(c, ledger)).toContain(campaignBriefBlock(c));
    expect(campaignPlanKey(c)).toBe(campaignPlanKey(c, null));
    const keys = [campaignPlanKey(c), campaignPlanKey(c, ledger), campaignPlanKey(c, { ...ledger, price: "$130 a month" })];
    expect(new Set(keys).size).toBe(3);
  });
});

/* ── 6. Nothing else asks for "the active one" ───────────────────────────── */

describe("one place answers whose customers", () => {
  const files = (dir: string, out: string[] = []): string[] => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === "__fakes__") continue;
      const abs = join(dir, e.name);
      if (e.isDirectory()) files(abs, out);
      else if (/\.ts$/.test(e.name) && !/\.test\.ts$/.test(e.name)) out.push(abs);
    }
    return out;
  };
  const code = files(join(ROOT, "server")).map((f) => ({ rel: f.slice(ROOT.length + 1).split(sep).join("/"), src: readFileSync(f, "utf8").replace(/\r\n/g, "\n") }));

  it("the version in use is asked for in icpFor.ts alone", () => {
    const WHY: Record<string, string> = {
      "server/services/are/icpFor.ts": "the place",
      "server/routers/crm.ts": "products.usage: which products have one at all",
      "server/services/setupState.ts": "whether the workspace has described anybody",
    };
    const askers = code.filter((f) => /eq\(icpProfiles\.isActive,/.test(f.src)).map((f) => f.rel);
    expect(askers.sort()).toEqual(Object.keys(WHY).sort());
  });

  it("switching the old version off names whose it is", () => {
    const offs = code.flatMap((f) => Array.from(f.src.matchAll(/update\(icpProfiles\)\s*\.set\(\{ isActive: false \}\)\s*\.where\(([^;]+);/g), (m) => [f.rel, m[1]]));
    expect(offs).toHaveLength(4);
    for (const [rel, where] of offs) expect(where, rel).toMatch(/^icpScope\(/);
  });
});

/* ── The screens ─────────────────────────────────────────────────────────── */

describe("the screens", () => {
  const select = (value: number | null) => renderToStaticMarkup(createElement(ProductSelect, { value, onChange: () => {}, none: "Nothing in particular" }));
  const P = (id: number, name: string, category: string | null, active = true) => ({ id, name, category, active });

  it("the picker offers active products under their groups, and keeps the archived one that is chosen", () => {
    h.products = [P(1, "Kite Ledger", "Software"), P(2, "Harbor Audits", "Services"), P(3, "Old Thing", "Software", false), P(4, "Loose", null)];
    const html = select(null);
    expect(html).toContain('<li data-value="none">Nothing in particular</li>');
    // Groups by name, and what is in none of them last.
    expect(html).toMatch(/<h6>Services<\/h6>.*Harbor Audits.*<h6>Software<\/h6>.*Kite Ledger.*<h6>Others<\/h6>.*Loose/);
    expect(html).not.toContain("Old Thing");
    expect(select(3)).toContain("Old Thing (archived)");
    // One group needs no headings.
    h.products = [P(1, "Kite Ledger", "Software")];
    expect(select(null)).not.toContain("<h6>");
  });

  it("a workspace with no products is asked nothing new", () => {
    const list = read("client/src/pages/usip/ARECampaigns.tsx");
    expect(list).toContain("<ProductFilterGroup open=");
    expect(read("client/src/components/usip/ProductSwitch.tsx").split("if (!view.products.any) return null;")).toHaveLength(4);
    expect(list).toContain("{products.any && (\n                <div>\n                  <Label htmlFor=\"campaign-product\"");
    expect(read("client/src/components/usip/are/CampaignProductCard.tsx")).toContain("if (!products.any && campaign.productId == null) return null;");
    expect(read("client/src/pages/usip/AREIcpAgent.tsx")).toContain("{(products.any || productId != null) && (");
  });

  it("the ICP page reads and saves the one that is chosen, and asks the AI for the workspace's only", () => {
    const page = read("client/src/pages/usip/AREIcpAgent.tsx");
    for (const call of ["getCurrent.useQuery(whose)", "getHistory.useQuery(whose)", "productId: product?.id ?? null,", 'useUrlState("product", urlParam.id())']) expect(page).toContain(call);
    expect(page).toContain("{productId == null && <IcpFallbackCard />}");
    expect(between(page, "{productId == null && <Button", "</Button>}")).toContain('"Regenerate ICP"');
  });

  it("a product's page starts a campaign on it, that once", () => {
    expect(read("client/src/pages/usip/ProductDetail.tsx")).toContain("href={`/are/campaigns?new=1&product=${p.id}`}");
    expect(read("client/src/pages/usip/ProductDetail.tsx")).toContain("href={`/v2/sequences?new=1&product=${p.id}`}");
    const list = read("client/src/pages/usip/ARECampaigns.tsx");
    expect(list).toContain('.get("product")) || null);');
    expect(list).toContain("} else startProduct.current = null;\n  }, [showCreate]);");
  });

  it("the campaign's product is saved with its other settings, and the page has an address", () => {
    expect(read("client/src/components/usip/are/CampaignProductCard.tsx")).toContain('useRegisterDraft("product", {');
    expect(read("client/src/pages/usip/ARECampaignDetail.tsx")).toContain("<CampaignProductCard campaign={campaign} />");
    expect(read("client/src/App.tsx")).toContain('<Route path="/products/:id"><AuthGate><ProductDetail /></AuthGate></Route>');
  });
});
