/**
 * What a sequence sells (owner, 2027-01-01: several products in one
 * workspace).
 *
 *   1. it is chosen when a sequence is made, copied or changed, from this workspace's products
 *   2. its AI steps, and the answers to people in it, are about that product and no other
 *   3. the product's page lists it, the catalog counts it, and a delete waits for it
 *   4. one product at a time, or all: the same choice in the top bar and among a list's filters
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, asked: [] as any[], role: "manager", screen: { user: 20, workspace: 2, products: undefined as any[] | undefined } };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./_core/workspaceArchive", async (a) => ({ ...(await a<typeof import("./_core/workspaceArchive")>()), archivedWorkspaceIds: async () => new Set<number>() }));
vi.mock("./services/sendWindow", async (a) => ({ ...(await a<typeof import("./services/sendWindow")>()), inSendWindow: async () => true }));
vi.mock("./services/outboundPause", async (a) => ({ ...(await a<typeof import("./services/outboundPause")>()), isOutboundPaused: async () => false, assertOutboundNotPaused: async () => {} }));
vi.mock("./sendLimits", async (a) => ({ ...(await a<typeof import("./sendLimits")>()), assertSendAllowed: async () => {}, accountsSentToday: async () => new Map<number, number>() }));
vi.mock("./_core/llm", async (a) => ({
  ...(await a<typeof import("./_core/llm")>()),
  invokeLLM: async (p: any) => {
    h.asked.push(p);
    return { choices: [{ message: { content: JSON.stringify({ subject: "Closing the books", body: "Hi {{firstName}}, worth a look?" }) } }] };
  },
}));
vi.mock("@/lib/trpc", () => ({ trpc: { products: { list: { useQuery: () => ({ data: h.screen.products }) } } } }));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: h.screen.user } }) }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ current: { id: h.screen.workspace } }) }));
vi.mock("@/components/ui/select", () => {
  const plain = (tag: string) => (p: any) => createElement(tag, { ...(p.value !== undefined ? { "data-value": p.value } : {}), ...(p["aria-label"] ? { "aria-label": p["aria-label"] } : {}) }, p.children);
  return { Select: plain("div"), SelectContent: plain("ul"), SelectGroup: plain("section"), SelectLabel: plain("h6"), SelectItem: plain("li"), SelectTrigger: plain("button"), SelectValue: () => null };
});

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { processEnrollments } from "./sequenceEngine";
import { withSendersBrand } from "./services/brandContext";
import { researchUseFor, researchUseForRecipient } from "./services/research/recipient";
import { invalidateKnowledge } from "./services/knowledgeSearch";
import { ProductFilterGroup, ProductSwitch } from "../client/src/components/usip/ProductSwitch";
import { useProductView } from "../client/src/hooks/useProductView";

const WS = 2, OTHER = 9, USER = 20;
/** Made-up: software for city treasurers, a service for clinics, and another workspace's product. */
const LEDGER = 31, AUDITS = 32, THEIRS = 39;
const DANA = { title: "City Treasurer", email: "dana@example.com" };
const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];
const caller = () => appRouter.createCaller({
  user: { id: USER, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const sequence = (id: number, over: Record<string, unknown> = {}) => {
  rows("sequences").push({
    id, workspaceId: WS, name: `Sequence ${id}`, description: null, status: "active", steps: [], settings: { sendWindowStart: "00:00", sendWindowEnd: "23:59", skipWeekends: false },
    dailyCap: null, ownerUserId: USER, assignedToUserId: null, enrollmentTrigger: null, exitConditions: null, isTemplate: false, visibility: "team", sourceTemplateId: null,
    enrolledCount: 0, createdAt: new Date(), updatedAt: new Date(), productId: null, ...over,
  });
  return rows("sequences").find((s) => s.id === id);
};
const enrol = (id: number, sequenceId: number, who: Record<string, number>, over: Record<string, unknown> = {}) => rows("enrollments").push({
  id, workspaceId: WS, sequenceId, contactId: null, leadId: null, prospectId: null, status: "active", currentStep: 0,
  startedAt: new Date(Date.now() - 864e5), nextActionAt: new Date(Date.now() - 60_000), resumeAt: null, ...who, ...over,
});
const inCampaign = (campaignId: number) => rows("prospect_queue").push({ id: 1, workspaceId: WS, campaignId, title: DANA.title, industry: null, email: DANA.email, rejectedAt: null, personProspectId: null });
/** What a writer with this `use` is told about the seller. */
const told = async (use: { campaignId?: number | null; productId?: number | null }) =>
  String((await withSendersBrand(WS, [{ role: "system", content: "Write." }, { role: "user", content: "A short note" }], { campaignId: use.campaignId, productId: use.productId }))[0].content);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-05T15:00:00Z"));
  h.db = makeSqlFakeDb({ roles: { [WS]: h.role = "manager" }, wsId: () => WS });
  h.asked = [];
  invalidateKnowledge();
  rows("workspaces").push({ id: WS, name: "Brightwater", ownerUserId: USER, archivedAt: null, plan: "trial" });
  rows("workspace_settings").push({ workspaceId: WS, timezone: "UTC", companyDescription: "We help public offices." });
  const product = (id: number, name: string, over: Record<string, unknown>) => rows("products").push({
    id, workspaceId: WS, name, sku: name.toUpperCase(), kind: "product", description: null, valueProposition: null, websiteUrl: null, links: [], listPrice: "0.00", cost: "0.00",
    billingCycle: "monthly", priceOnRequest: false, active: true, category: null, knowledgeSummary: null, knowledgeSummaryAt: null, ...over,
  });
  product(LEDGER, "Ledger", { valueProposition: "Closes a town's books in a day.", listPrice: "90.00" });
  product(AUDITS, "Audit visits", { kind: "service", priceOnRequest: true, valueProposition: "An auditor at your clinic." });
  product(THEIRS, "Theirs", { workspaceId: OTHER });
  rows("contacts").push({ id: 101, workspaceId: WS, firstName: "Dana", lastName: "Okafor", accountId: null, linkedinUrl: null, companyDomain: null, ...DANA });
  rows("are_campaigns").push(
    { id: 7, workspaceId: WS, name: "Clinics", status: "paused", productId: AUDITS, archivedAt: null },
    { id: 8, workspaceId: WS, name: "Everything", status: "paused", productId: null, archivedAt: null },
  );
});
afterEach(() => { vi.useRealTimers(); });

/* ── 1. Choosing it ──────────────────────────────────────────────────────── */

describe("a sequence sells one of this workspace's products, or none", () => {
  const sold = (id: number) => rows("sequences").find((s) => s.id === id)?.productId ?? null;

  it("it is set when it is made, and changed or cleared in its settings", async () => {
    const { id } = await caller().sequences.create({ name: "Treasurers", productId: LEDGER });
    expect(rows("sequences").map((s) => [s.name, s.productId])).toEqual([["Treasurers", LEDGER]]);
    const made = id || rows("sequences")[0].id;
    await caller().sequences.update({ id: made, patch: { productId: AUDITS } });
    expect(sold(made)).toBe(AUDITS);
    // A change to something else leaves it.
    await caller().sequences.update({ id: made, patch: { name: "Clinics" } });
    expect(sold(made)).toBe(AUDITS);
    await caller().sequences.update({ id: made, patch: { productId: null } });
    expect(sold(made)).toBeNull();
  });
  it("another workspace's product is refused, made, copied or changed", async () => {
    sequence(1, { isTemplate: true });
    sequence(2);
    await expect(caller().sequences.create({ name: "X", productId: THEIRS })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller().sequences.fork({ templateId: 1, productId: THEIRS })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller().sequences.update({ id: 2, patch: { productId: THEIRS } })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(rows("sequences").map((s) => s.productId)).toEqual([null, null]);
  });
  it("a copy of a team template sells what it does, unless another product is chosen", async () => {
    sequence(1, { isTemplate: true, productId: LEDGER });
    await caller().sequences.fork({ templateId: 1, name: "As it is" });
    await caller().sequences.fork({ templateId: 1, name: "Nothing chosen", productId: null });
    await caller().sequences.fork({ templateId: 1, name: "For clinics", productId: AUDITS });
    expect(rows("sequences").slice(1).map((s) => [s.name, s.productId])).toEqual([["As it is", LEDGER], ["Nothing chosen", LEDGER], ["For clinics", AUDITS]]);
  });
  it("turned into a campaign, the campaign sells it", async () => {
    sequence(1, { productId: LEDGER, steps: [{ type: "email", subject: "Hi", body: "Hello" }] });
    await caller().are.campaigns.createFixedFromSequence({ sequenceId: 1 });
    expect(rows("are_campaigns").at(-1)).toMatchObject({ name: "Sequence 1", productId: LEDGER });
  });
});

/* ── 2. What is written about ────────────────────────────────────────────── */

describe("what its emails are about", () => {
  const AI_STEP = { type: "email", emailMode: "dynamic", aiFocus: "book a call", subject: "", body: "" };

  it("an AI step is about its own sequence's product, whatever else the person is in", async () => {
    sequence(1, { productId: LEDGER, steps: [AI_STEP] });
    sequence(2, { productId: AUDITS, steps: [] });
    enrol(1, 1, { contactId: 101 });
    // A later sequence, and a campaign, that sell something else.
    enrol(2, 2, { contactId: 101 }, { status: "finished", nextActionAt: null });
    inCampaign(7);
    await processEnrollments();
    expect(h.asked).toHaveLength(1);
    const { research } = h.asked[0];
    expect(research).toMatchObject({ surface: "outreach", campaignId: 7, productId: LEDGER });
    const seller = await told(research);
    expect(seller).toContain("Closes a town's books in a day.");
    expect(seller).not.toContain("An auditor at your clinic.");
    expect(rows("email_drafts").map((d) => [d.sequenceId, d.subject])).toEqual([[1, "Closing the books"]]);
  });
  it("one that sells nothing in particular says nothing of a product", async () => {
    sequence(1, { steps: [AI_STEP] });
    enrol(1, 1, { contactId: 101 });
    await processEnrollments();
    expect(h.asked[0].research.productId).toBeUndefined();
    expect(await told(h.asked[0].research)).not.toMatch(/Ledger|Audit visits/);
  });
  it("a reply from somebody in it is answered about it, found by their address too", async () => {
    sequence(1, { productId: LEDGER });
    enrol(1, 1, { contactId: 101 }, { status: "paused" });
    expect(await researchUseFor(WS, "reply", { contactId: 101 })).toMatchObject({ productId: LEDGER });
    const byAddress = await researchUseForRecipient(WS, "reply", {}, ["Dana@Example.com"]);
    expect(byAddress).toMatchObject({ productId: LEDGER });
    expect(await told(byAddress)).toContain("Ledger");
  });
  it("the newest of their sequences that sells something counts, whichever record is in it", async () => {
    sequence(1, { productId: AUDITS }); sequence(2, { productId: LEDGER }); sequence(3);
    enrol(1, 1, { prospectId: 301 }); enrol(2, 2, { leadId: 201 }); enrol(3, 3, { contactId: 101 });
    expect((await researchUseFor(WS, "reply", { prospectId: 301, leadId: 201, contactId: 101 })).productId).toBe(LEDGER);
    expect((await researchUseFor(WS, "reply", { prospectId: 301 })).productId).toBe(AUDITS);
    expect((await researchUseFor(WS, "reply", { contactId: 101 })).productId).toBeUndefined();
  });
  it("the campaign they are in decides when it sells something itself, and only then", async () => {
    sequence(1, { productId: LEDGER });
    enrol(1, 1, { contactId: 101 });
    inCampaign(7);
    const both = await researchUseFor(WS, "reply", { contactId: 101 });
    expect([both.campaignId, both.productId]).toEqual([7, undefined]);
    expect(await told(both)).toContain("An auditor at your clinic.");
    rows("prospect_queue")[0].campaignId = 8;
    const one = await researchUseFor(WS, "reply", { contactId: 101 });
    expect([one.campaignId, one.productId]).toEqual([8, LEDGER]);
    expect(await told(one)).toContain("Closes a town's books in a day.");
  });
  it("a draft's own sequence comes before a newer one they were put in", async () => {
    sequence(1, { productId: LEDGER }); sequence(2, { productId: AUDITS });
    enrol(1, 1, { contactId: 101 }); enrol(2, 2, { contactId: 101 });
    expect((await researchUseFor(WS, "outreach", { contactId: 101, sequenceId: 1 })).productId).toBe(LEDGER);
    expect((await researchUseFor(WS, "outreach", { contactId: 101 })).productId).toBe(AUDITS);
  });
  it("somebody we know nothing else about is still answered about it", async () => {
    sequence(1, { productId: LEDGER });
    enrol(1, 1, { contactId: 101 });
    rows("contacts")[0].title = null;
    expect(await researchUseForRecipient(WS, "reply", {}, ["dana@example.com"])).toEqual({ surface: "reply", prospectTitle: null, productId: LEDGER });
  });
  it("another workspace's sequence or enrolment says nothing", async () => {
    sequence(1, { workspaceId: OTHER, productId: LEDGER });
    enrol(1, 1, { contactId: 101 }, { workspaceId: OTHER });
    sequence(2, { workspaceId: OTHER, productId: LEDGER });
    enrol(2, 2, { contactId: 101 });
    expect((await researchUseFor(WS, "reply", { contactId: 101 })).productId).toBeUndefined();
    expect((await researchUseFor(WS, "reply", { sequenceId: 1 })).productId).toBeUndefined();
  });
  it("whoever rewrites a sequence's draft names its sequence", () => {
    expect(read("server/sequenceEngine.ts")).toContain("prospectId: enrollment.prospectId, sequenceId: enrollment.sequenceId })");
    for (const f of ["server/routers/aiPipeline.ts", "server/routers/subjectAB.ts"]) expect(read(f), f).toContain("prospectId: draft.toProspectId, sequenceId: draft.sequenceId })");
    expect(read("server/routers/emailAssist.ts")).toContain("ref.sequenceId = d.sequenceId;");
  });
});

/* ── 3. The product's side ───────────────────────────────────────────────── */

describe("the product says which sequences sell it", () => {
  it("its page lists them, without archived ones, templates, or what this person may not see", async () => {
    sequence(1, { productId: LEDGER });
    sequence(2, { productId: LEDGER, visibility: "private", ownerUserId: 99 });
    sequence(3, { productId: LEDGER, status: "archived" });
    sequence(4, { productId: LEDGER, isTemplate: true });
    sequence(5, { productId: AUDITS });
    const names = async () => (await caller().products.get({ id: LEDGER }))!.sequences.map((s) => s.name);
    expect(await names()).toEqual(["Sequence 2", "Sequence 1"]);
    expect(await caller().products.usage()).toMatchObject({ sequences: [{ productId: LEDGER, n: 2 }, { productId: AUDITS, n: 1 }] });
    // A rep sees the team's, their own and those given to them, as on the Sequences page.
    const shared = h.db;
    h.db = makeSqlFakeDb({ roles: { [WS]: "rep" }, wsId: () => WS });
    for (const t of ["workspaces", "workspace_settings", "products", "sequences"]) rows(t).push(...shared.rowsOf(t));
    expect(await names()).toEqual(["Sequence 1"]);
    expect((await caller().sequences.list()).map((s) => s.id).sort()).toEqual([1, 3, 5]);
    rows("sequences")[1].assignedToUserId = USER;
    expect(await names()).toEqual(["Sequence 2", "Sequence 1"]);
  });
  it("a product a sequence sells can't be deleted, archived ones and templates included", async () => {
    sequence(1, { productId: LEDGER, status: "archived" });
    await expect(caller().products.delete({ id: LEDGER })).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("A sequence sells this product") });
    sequence(2, { productId: LEDGER, isTemplate: true });
    await expect(caller().products.delete({ id: LEDGER })).rejects.toMatchObject({ message: expect.stringContaining("2 sequences sell this product") });
    for (const s of rows("sequences")) s.productId = null;
    await caller().products.delete({ id: LEDGER });
    expect(rows("products").map((p) => p.id)).toEqual([AUDITS, THEIRS]);
  });
});

/* ── 4. One product, or all ──────────────────────────────────────────────── */

describe("one product at a time, or all", () => {
  const PRODUCTS = [
    { id: LEDGER, name: "Ledger", active: true, category: null },
    { id: AUDITS, name: "Audit visits", active: true, category: null },
    { id: 33, name: "Old thing", active: false, category: null },
  ];
  const kept = new Map<string, string>();
  const seen = () => {
    let view: ReturnType<typeof useProductView> | null = null;
    renderToStaticMarkup(createElement(() => { view = useProductView(); return null; }));
    return view!;
  };
  /** A store read on the server is its first answer, so the browser's half is read straight from what it keeps. */
  beforeEach(() => {
    kept.clear();
    vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); } });
    Object.assign(h.screen, { user: 20, workspace: 2, products: PRODUCTS });
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("the choice is the person's, apart for each workspace", () => {
    seen().set(LEDGER);
    h.screen.workspace = 4; seen().set(AUDITS);
    h.screen.user = 21; seen().set(null);
    expect(Object.fromEntries(kept)).toEqual({ velocity_pref_u20_product_ws2: String(LEDGER), velocity_pref_u20_product_ws4: String(AUDITS), velocity_pref_u21_product_ws4: "null" });
  });
  it("a workspace with no products sees neither the switch nor the filter", () => {
    const shown = () => [createElement(ProductSwitch), createElement(ProductFilterGroup, { open: true, onToggle: () => {} })].map((e) => renderToStaticMarkup(e));
    h.screen.products = [];
    expect(shown()).toEqual(["", ""]);
    h.screen.products = undefined;
    expect(shown()).toEqual(["", ""]);
    h.screen.products = PRODUCTS;
    const [bar, filter] = shown();
    expect(bar).toContain("All products");
    expect(bar).toContain('title="Showing every product"');
    for (const s of [bar, filter]) { expect(s).toContain("Audit visits"); expect(s).toContain("Ledger"); expect(s).not.toContain("Old thing"); }
  });
  it("Sequences and Campaigns obey it, and something new starts on it", () => {
    for (const [f, title] of [["client/src/pages/usip/SequencesV2.tsx", "Sequences"], ["client/src/pages/usip/ARECampaigns.tsx", "Campaigns"]] as const) {
      const page = read(f);
      expect(page, f).toContain(`<Shell title="${title}" byProduct>`);
      expect(page, f).toContain("<ProductFilterGroup open=");
    }
    const sequences = read("client/src/pages/usip/SequencesV2.tsx");
    expect(sequences).toContain("if (view.productId != null && s.productId !== view.productId) return false;");
    expect(sequences.split("startNew(view.startOn)")).toHaveLength(3);
    // Every way of making one carries it.
    expect(sequences.split(/createMut\.mutate\(/).slice(1).filter((c) => !c.slice(0, 140).includes("productId: newProduct"))).toEqual([]);
    expect(sequences).toContain("forkMut.mutate({ templateId: t.id, productId: newProduct })");
    expect(read("client/src/pages/usip/ARECampaigns.tsx")).toContain("productId: startProduct.current ?? productView.startOn,");
    expect(read("client/src/components/usip/Shell.tsx")).toContain("{byProduct && <ProductSwitch />}");
  });
});
