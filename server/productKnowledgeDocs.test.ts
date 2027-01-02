/**
 * What the AI knows, product by product (owner, 2027-01-01: each product has
 * "it's own knoweledgebase that informs the campaigns/sequences/ai-generated
 * emails/responses").
 *
 *   1. a document about one product is found only for that product, the company's for all
 *   2. a writer is given the product of the campaign the person is in, and no other's facts
 *   3. nobody in particular: the company's facts alone
 *   4. documents and overviews are added, moved, drafted and kept per product
 *   5. a product with documents isn't deleted
 *   6. the knowledge page says whose knowledge it shows
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Router } from "wouter";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, asked: [] as string[], page: "", screen: { role: "admin", products: [] as any[], list: null as any, lists: [] as any[] } };
});
/** The page's reads, as it is given them; every other one is idle. */
vi.mock("@/lib/trpc", () => {
  const idle: any = new Proxy(() => idle, { get: (_t, k) => (k === "useQuery" ? () => ({ data: undefined }) : k === "useMutation" ? () => ({ mutate: () => {}, isPending: false }) : k === "useUtils" ? () => idle : idle) });
  const reads: Record<string, any> = {
    products: { list: { useQuery: () => ({ data: h.screen.products }) } },
    profile: { getMe: { useQuery: () => ({ data: { role: h.screen.role } }) } },
    knowledgeBase: new Proxy({}, { get: (_t, k) => (k === "list" ? { useQuery: (input: any) => { h.screen.lists.push(input); return { data: h.screen.list, isLoading: false }; } } : idle[k as string]) }),
  };
  return { trpc: new Proxy({}, { get: (_t, k) => reads[k as string] ?? idle[k as string] }) };
});
vi.mock("@/components/ui/select", () => {
  const plain = (tag: string) => (p: any) => createElement(tag, { ...(p.value !== undefined ? { "data-value": p.value } : {}), ...(p["aria-label"] ? { "aria-label": p["aria-label"] } : {}) }, p.children);
  return { Select: plain("div"), SelectContent: plain("ul"), SelectGroup: plain("section"), SelectLabel: plain("h6"), SelectItem: plain("li"), SelectTrigger: plain("button"), SelectValue: () => null };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./_core/llm", async (a) => ({
  ...(await a<typeof import("./_core/llm")>()),
  invokeLLM: async (p: any) => {
    h.asked.push(p.messages.map((m: any) => m.content).join("\n"));
    return { choices: [{ message: { content: "- drafted overview" } }] };
  },
}));
vi.mock("./services/scraper/ssrfGuard", async (a) => ({
  ...(await a<typeof import("./services/scraper/ssrfGuard")>()),
  safeFetch: async () => new Response(h.page, { headers: { "content-type": "text/html" } }),
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { buildBrandContext, withSendersBrand } from "./services/brandContext";
import { hasKnowledge, invalidateKnowledge, searchKnowledge } from "./services/knowledgeSearch";
import { ingestDocument } from "./services/knowledgeBase";
import { productFactLines, productFacts } from "./services/productProfile";
import { researchUseFor } from "./services/research/recipient";
import { KnowledgeSection } from "../client/src/components/usip/settings/KnowledgeSection";

const WS = 2, OTHER = 9, USER = 20;
/** Made-up: software for city treasurers, a service for clinics, and another workspace's product. */
const LEDGER = 31, AUDITS = 32, THEIRS = 39;
const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];
const caller = () => appRouter.createCaller({
  user: { id: USER, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);

const document = (id: number, title: string, content: string, over: Record<string, unknown> = {}) => {
  rows("knowledge_documents").push({ id, workspaceId: WS, title, sourceType: "text", status: "ready", enabled: true, productId: null, createdAt: new Date(), ...over });
  rows("knowledge_chunks").push({ id: id * 10, workspaceId: over.workspaceId ?? WS, documentId: id, ordinal: 0, page: null, content });
};
const product = (id: number, name: string, over: Record<string, unknown> = {}) => rows("products").push({
  id, workspaceId: WS, name, sku: name.toUpperCase(), kind: "product", description: null, valueProposition: null, websiteUrl: null, links: [], listPrice: "0.00", cost: "0.00",
  billingCycle: "monthly", priceOnRequest: false, active: true, category: null, knowledgeSummary: null, knowledgeSummaryAt: null, ...over,
});
const found = async (query: string, productId?: number | null) => (await searchKnowledge(WS, query, 5, productId)).map((f) => f.title).sort();

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { [WS]: "admin" }, wsId: () => WS });
  h.asked = [];
  h.page = "<html><head><title>Ledger prices</title></head><body><p>Ledger costs 90 dollars a month for a town.</p></body></html>";
  invalidateKnowledge();
  rows("workspaces").push({ id: WS, name: "Brightwater" });
  rows("workspace_settings").push({ workspaceId: WS, companyDescription: "We help public offices.", knowledgeSummary: "Founded by two clerks." });
  product(LEDGER, "Ledger", { valueProposition: "Closes a town's books in a day.", listPrice: "90.00", websiteUrl: "https://ledger.example/", knowledgeSummary: "Ledger imports bank files." });
  product(AUDITS, "Audit visits", { kind: "service", priceOnRequest: true, valueProposition: "An auditor at your clinic.", knowledgeSummary: "Visits last two days." });
  rows("products").push({ id: THEIRS, workspaceId: OTHER, name: "Theirs", sku: "T", kind: "product", listPrice: "1.00", links: [], priceOnRequest: false, active: true, knowledgeSummary: "Not yours." });
  document(1, "Company support", "Support answers every customer question within a day.");
  document(2, "Ledger manual", "Ledger support includes a bank file import for every customer.", { productId: LEDGER });
  document(3, "Audit handbook", "Audit visits support clinics: every customer gets a report.", { productId: AUDITS });
  rows("are_campaigns").push(
    { id: 7, workspaceId: WS, name: "Towns", status: "paused", productId: LEDGER },
    { id: 8, workspaceId: WS, name: "Everything", status: "paused", productId: null },
    { id: 70, workspaceId: OTHER, name: "Theirs", status: "paused", productId: LEDGER },
  );
});

describe("finding what the documents say", () => {
  it("a product's documents come with the company's, and another product's never do", async () => {
    expect(await found("customer support", LEDGER)).toEqual(["Company support", "Ledger manual"]);
    expect(await found("customer support", AUDITS)).toEqual(["Audit handbook", "Company support"]);
  });
  it("whoever doesn't say which product gets the company's alone", async () => {
    expect(await found("customer support")).toEqual(["Company support"]);
    expect(await found("bank file import")).toEqual([]);
  });
  it("the phone agent is offered a search only when there is something it may find", async () => {
    expect(await hasKnowledge(WS)).toBe(true);
    rows("knowledge_documents").find((d) => d.id === 1).enabled = false;
    invalidateKnowledge();
    expect(await hasKnowledge(WS)).toBe(false);
  });
});

describe("what a writer is given", () => {
  const ask = { query: "customer support" };
  it("the product of the campaign: its facts, its overview and its documents, with the company's", async () => {
    const block = await buildBrandContext(WS, { ...ask, campaignId: 7 });
    for (const has of ["Founded by two clerks.", "Closes a town's books in a day.", "Price: $90", "https://ledger.example/", "About Ledger:\nLedger imports bank files.", "[Ledger manual]", "[Company support]"]) expect(block, has).toContain(has);
    for (const no of ["Audit", "two days", "clinic"]) expect(block, no).not.toContain(no);
    // What to do with it stands outside the reference material, the documents inside it.
    expect(block.indexOf("## What they were offered")).toBeLessThan(block.indexOf("<<KNOWLEDGE"));
  });
  it("a price on request is never given one", async () => {
    const block = await buildBrandContext(WS, { ...ask, productId: AUDITS });
    expect(block).toContain("The sender approached them about this service.");
    expect(block).toContain("Price: none to give. Never state or guess one.");
    expect(block).not.toContain("Ledger");
  });
  it("no product: the company's facts alone, and not one product's name", async () => {
    for (const about of [{}, { campaignId: 8 }, { campaignId: null }, { campaignId: 999 }]) {
      const block = await buildBrandContext(WS, { ...ask, ...about });
      expect(block).toContain("Founded by two clerks.");
      for (const no of ["Ledger", "Audit", "What they were offered"]) expect(block, `${JSON.stringify(about)} ${no}`).not.toContain(no);
    }
  });
  it("another workspace's campaign or product gives nothing", async () => {
    for (const about of [{ campaignId: 70 }, { productId: THEIRS }]) {
      const block = await buildBrandContext(WS, { ...ask, ...about });
      for (const no of ["Theirs", "Not yours", "Ledger", "What they were offered"]) expect(block, no).not.toContain(no);
    }
  });
  it("the product stays when the brand voice is switched off: it is facts, like the documents", async () => {
    rows("brand_voice_profiles").push({ id: 1, workspaceId: WS, applyToAI: false, tone: "warm" });
    const block = await buildBrandContext(WS, { ...ask, campaignId: 7 });
    expect(block).toContain("Closes a town's books in a day.");
    expect(block).not.toContain("We help public offices.");
  });
  it("a prompt that describes the product already isn't told twice, and still gets its documents", async () => {
    const facts = productFactLines((await productFacts(h.db, WS, LEDGER))!);
    const block = await buildBrandContext(WS, { ...ask, productId: LEDGER, given: `## What to sell\n${facts}\n` });
    expect(block).not.toContain("## What they were offered");
    expect(block).toContain("[Ledger manual]");
    const [system] = await withSendersBrand(WS, [{ role: "system", content: `Sell this.\n${facts}` }, { role: "user", content: "customer support" }], { campaignId: 7 });
    expect(system.content.split("Closes a town's books in a day.")).toHaveLength(2);
  });
  it("an answer may give one of the product's links, and a first email is not told to", async () => {
    const SAYS = "give that link in the reply";
    rows("products").find((p) => p.id === LEDGER).links = [{ label: "Two-minute tour", url: "https://ledger.example/tour" }];
    const answer = await buildBrandContext(WS, { ...ask, campaignId: 7, answering: true });
    expect(answer).toContain("Link: Two-minute tour https://ledger.example/tour");
    expect(answer).toContain(SAYS);
    expect(answer).toContain("Never more than one");
    expect(await buildBrandContext(WS, { ...ask, campaignId: 7 })).not.toContain(SAYS);
    // No links, nothing to give.
    expect(await buildBrandContext(WS, { ...ask, productId: AUDITS, answering: true })).not.toContain(SAYS);
  });
  it("a reply takes the product of the campaign it answers", async () => {
    rows("prospect_queue").push({ id: 1, workspaceId: WS, campaignId: 7, title: "City Treasurer", industry: null, email: "dana@example.com", rejectedAt: null });
    const use = await researchUseFor(WS, "reply", { prospectQueueId: 1 });
    const [system] = await withSendersBrand(WS, [{ role: "system", content: "Answer it." }, { role: "user", content: "How does the import for a customer work?" }], { campaignId: use.campaignId });
    expect(system.content).toContain("[Ledger manual]");
    expect(system.content).not.toContain("Audit");
  });
  it("both ways of asking the AI pass the campaign and the sequence's product on, and every writer with its own block does too", () => {
    for (const f of ["server/_core/llm.ts", "server/_core/llmStream.ts"]) {
      expect(read(f), f).toContain("withSendersBrand(workspaceId, params.messages, { campaignId: params.research?.campaignId, productId: params.research?.productId, answering: params.research?.surface === \"reply\" })");
    }
    for (const [f, n] of [["server/routers/emailAssist.ts", 1], ["server/routers/sequences.ts", 1], ["server/services/chatFollowUp.ts", 1], ["server/services/meetingScheduler.ts", 1], ["server/services/referralHandler.ts", 1]] as const) {
      const calls = read(f).split("buildBrandContext(").slice(1).map((c) => c.slice(0, 260));
      expect(calls, f).toHaveLength(n);
      for (const c of calls) { expect(c, f).toContain("campaignId"); expect(c, f).toContain("productId"); }
    }
    const are = read("server/routers/are/prospects.ts").split("buildBrandContext(").slice(1).map((c) => c.slice(0, 160));
    expect(are).toHaveLength(2);
    for (const c of are) expect(c).toContain("productId: campaign.productId, given: brief");
  });
});

describe("keeping it per product", () => {
  const settled = async (id: number) => vi.waitFor(() => expect(rows("knowledge_documents").find((d) => d.id === id).status).not.toBe("processing"));
  it("a web page added to a product is that product's, and drafts its first overview only", async () => {
    rows("products").find((p) => p.id === LEDGER).knowledgeSummary = null;
    const { id } = await caller().knowledgeBase.addUrl({ url: "https://ledger.example/prices", productId: LEDGER });
    const doc = rows("knowledge_documents").find((d) => d.title.startsWith("ledger.example") || d.title === "Ledger prices");
    expect(doc.productId).toBe(LEDGER);
    await settled(doc.id ?? id);
    await vi.waitFor(() => expect(rows("products").find((p) => p.id === LEDGER).knowledgeSummary).toBe("- drafted overview"));
    expect(rows("workspace_settings")[0].knowledgeSummary).toBe("Founded by two clerks.");
    expect(h.asked).toHaveLength(1);
    expect(h.asked[0]).toContain("all about one thing it sells: Ledger.");
    expect(h.asked[0]).toContain("Ledger manual");
    for (const no of ["Company support", "Audit handbook"]) expect(h.asked[0], no).not.toContain(no);
  });
  it("an overview somebody wrote is not drafted over", async () => {
    await ingestDocument(WS, 2, { kind: "text", text: "Ledger costs 95 dollars." });
    await ingestDocument(WS, 1, { kind: "text", text: "We are open on Monday." });
    // The first product having none says nothing about the second one's.
    rows("products").find((p) => p.id === LEDGER).knowledgeSummary = null;
    await ingestDocument(WS, 3, { kind: "text", text: "Visits take place in spring." });
    expect(h.asked).toEqual([]);
    expect(rows("products").find((p) => p.id === AUDITS).knowledgeSummary).toBe("Visits last two days.");
  });
  it("the company's overview is drafted from the company's documents", async () => {
    await caller().knowledgeBase.generateSummary();
    expect(h.asked[0]).toContain("Company support");
    for (const no of ["Ledger manual", "Audit handbook", "one thing it sells"]) expect(h.asked[0], no).not.toContain(no);
    expect(rows("workspace_settings")[0].knowledgeSummary).toBe("- drafted overview");
    expect(rows("products").find((p) => p.id === LEDGER).knowledgeSummary).toBe("Ledger imports bank files.");
  });
  it("each overview is read and saved by itself", async () => {
    await caller().knowledgeBase.saveSummary({ summary: " Ledger, by hand. ", productId: LEDGER });
    expect((await caller().knowledgeBase.list({ productId: LEDGER })).summary).toBe("Ledger, by hand.");
    expect((await caller().knowledgeBase.list({ productId: AUDITS })).summary).toBe("Visits last two days.");
    expect((await caller().knowledgeBase.list()).summary).toBe("Founded by two clerks.");
    await caller().knowledgeBase.saveSummary({ summary: "The company, by hand." });
    expect((await caller().knowledgeBase.list()).summary).toBe("The company, by hand.");
    expect((await caller().knowledgeBase.list({ productId: LEDGER })).summary).toBe("Ledger, by hand.");
  });
  it("a document moves, and counts for its new place at once", async () => {
    expect(await found("bank file import", AUDITS)).toEqual([]);
    await caller().knowledgeBase.update({ id: 2, productId: AUDITS });
    expect(await found("bank file import", AUDITS)).toEqual(["Ledger manual"]);
    expect(await found("bank file import", LEDGER)).toEqual([]);
    await caller().knowledgeBase.update({ id: 2, productId: null });
    expect(await found("bank file import")).toEqual(["Ledger manual"]);
    // Switching it off says nothing about whose it is.
    await caller().knowledgeBase.update({ id: 3, enabled: false });
    expect(rows("knowledge_documents").find((d) => d.id === 3)).toMatchObject({ enabled: false, productId: AUDITS });
  });
  it("trying a question shows what that product's writers would get", async () => {
    const titles = async (productId?: number) => (await caller().knowledgeBase.search({ query: "customer support", productId })).passages.map((p) => p.title).sort();
    expect(await titles(LEDGER)).toEqual(["Company support", "Ledger manual"]);
    expect(await titles()).toEqual(["Company support"]);
  });
  it("another workspace's product takes nothing", async () => {
    const no = "is not in this workspace";
    const before = rows("knowledge_documents").length;
    await expect(caller().knowledgeBase.addUrl({ url: "https://ledger.example/a", productId: THEIRS })).rejects.toThrow(no);
    await expect(caller().knowledgeBase.upload({ fileName: "a.txt", base64: Buffer.from("x").toString("base64"), productId: THEIRS })).rejects.toThrow(no);
    await expect(caller().knowledgeBase.update({ id: 2, productId: THEIRS })).rejects.toThrow(no);
    await expect(caller().knowledgeBase.saveSummary({ summary: "x", productId: THEIRS })).rejects.toThrow(no);
    await expect(caller().knowledgeBase.generateSummary({ productId: THEIRS })).rejects.toThrow(no);
    expect(rows("knowledge_documents")).toHaveLength(before);
    expect(rows("products").find((p) => p.id === THEIRS).knowledgeSummary).toBe("Not yours.");
    expect((await caller().knowledgeBase.list({ productId: THEIRS })).summary).toBe("");
  });
  it("the product's page lists them, and it isn't deleted while it has any", async () => {
    rows("are_campaigns").length = 0;
    expect((await caller().products.get({ id: LEDGER }))!.documents).toMatchObject([{ id: 2, title: "Ledger manual", status: "ready", enabled: true }]);
    await expect(caller().products.delete({ id: LEDGER })).rejects.toThrow("The knowledge base has a document about this product.");
    expect(rows("products").some((p) => p.id === LEDGER)).toBe(true);
    await caller().knowledgeBase.remove({ id: 2 });
    await caller().products.delete({ id: LEDGER });
    expect(rows("products").some((p) => p.id === LEDGER)).toBe(false);
  });
});

describe("the knowledge page", () => {
  // The documents are a tab since 2027-01-02, and the facts come first (knowledgeFacts.test.ts).
  const show = (search = "") => renderToStaticMarkup(createElement(Router, { ssrPath: "/v2/settings/knowledge", ssrSearch: ["tab=documents", search].filter(Boolean).join("&") } as any, createElement(KnowledgeSection)));
  const doc = (id: number, title: string, productId: number | null) => ({ id, title, productId, status: "ready", enabled: true, sourceType: "text" });
  beforeEach(() => {
    h.screen = {
      role: "admin", lists: [],
      products: [{ id: LEDGER, name: "Ledger", active: true, category: null, websiteUrl: "https://ledger.example/" }, { id: AUDITS, name: "Audit visits", active: true, category: null, websiteUrl: null }],
      list: { documents: [doc(1, "Company support", null), doc(2, "Ledger manual", LEDGER), doc(3, "Audit handbook", AUDITS)], summary: "An overview.", summaryUpdatedAt: null, limits: { maxDocuments: 100, maxUploadBytes: 1, summaryMaxChars: 2500 } },
    };
  });
  it("shows the whole company's first, and one product's when it is chosen", () => {
    const all = show();
    expect(all).toContain("What the AI knows about");
    expect(all).toContain("Company support");
    for (const no of ["Ledger manual", "Audit handbook", "Choose pages of its website"]) expect(all, no).not.toContain(no);
    const one = show(`product=${LEDGER}`);
    for (const has of ["Documents about Ledger", "Overview of Ledger", "Ledger manual", "with the 1 document about the whole company", "Choose pages of its website, ledger.example", 'aria-label="What Ledger manual is about"']) expect(one, has).toContain(has);
    for (const no of ["Company support</div>", "Audit handbook"]) expect(one, no).not.toContain(no);
    expect(h.screen.lists).toEqual([{ productId: null }, { productId: LEDGER }]);
  });
  it("its website is offered until it has been read", () => {
    h.screen.list.documents[1].sourceUrl = "https://ledger.example/";
    expect(show(`product=${LEDGER}`)).not.toContain("Choose pages of its website");
    expect(show(`product=${AUDITS}`)).not.toContain("Choose pages of its website");
  });
  it("a workspace with no products sees the page as it was", () => {
    h.screen.products = [];
    const page = show();
    expect(page).toContain("Company support");
    for (const no of ["What the AI knows about", "The whole company", "is about"]) expect(page, no).not.toContain(no);
  });
  it("a product that is gone says so, and somebody who isn't an admin changes nothing", () => {
    const gone = show("product=999");
    expect(gone).toContain("There is no such product here.");
    expect(gone).not.toContain("Choose files");
    h.screen.role = "rep";
    const rep = show(`product=${LEDGER}`);
    expect(rep).toContain("Ledger manual");
    for (const no of ["Choose files", "Choose pages of its website", "What Ledger manual is about"]) expect(rep, no).not.toContain(no);
  });
  it("what was typed in one product's overview survives a look at another's", () => {
    const src = read("client/src/components/usip/settings/KnowledgeSection.tsx");
    expect(src).toContain("const summary = typed[whose] ?? null;");
    expect(src).toContain("useUnsavedChangesGuard(Object.keys(typed).some((k) => k !== whose) || summaryChanged);");
    expect(src).toContain('setSummaryOf(String(sent.productId ?? "company"), null)');
  });
});
