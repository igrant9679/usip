/**
 * Whole websites in the knowledge base, kept up to date (owner, 2027-01-02:
 * "make the knowledge base … much more robust"): the pages a site has, to
 * choose from; each read again every week; what was taken from one that has
 * changed asks to be looked at.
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
  return { db: null as any, role: "admin", web: {} as Record<string, string | number>, read: [] as string[], drafted: [] as any[], screen: { facts: null as any, list: null as any } };
});
vi.mock("@/lib/trpc", () => {
  const idle: any = new Proxy(() => idle, { get: (_t, k) => (k === "useQuery" ? () => ({ data: undefined }) : k === "useMutation" ? () => ({ mutate: () => {}, isPending: false }) : k === "useUtils" ? () => idle : idle) });
  const knowledge: Record<string, any> = { facts: { useQuery: () => ({ data: h.screen.facts, isLoading: false }) }, list: { useQuery: () => ({ data: h.screen.list }) } };
  const reads: Record<string, any> = {
    products: { list: { useQuery: () => ({ data: [] }) } },
    profile: { getMe: { useQuery: () => ({ data: { role: "admin" } }) } },
    knowledgeBase: new Proxy({}, { get: (_t, k) => knowledge[k as string] ?? idle[k as string] }),
  };
  return { trpc: new Proxy({}, { get: (_t, k) => reads[k as string] ?? idle[k as string] }) };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./_core/llm", async (a) => ({ ...(await a<typeof import("./_core/llm")>()), invokeLLM: async (x: any) => { h.drafted.push(x); return { choices: [{ message: { content: "- An overview" } }] }; } }));
vi.mock("./services/scraper/ssrfGuard", async (a) => ({
  ...(await a<typeof import("./services/scraper/ssrfGuard")>()),
  safeFetch: async (url: string) => {
    h.read.push(url);
    const page = h.web[url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")];
    if (page === undefined) return new Response("", { status: 404 });
    if (typeof page === "number") return new Response("", { status: page });
    return new Response(page, { headers: { "content-type": /^<\?xml/.test(page) ? "application/xml" : /robots/.test(url) ? "text/plain" : "text/html" } });
  },
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { searchKnowledge, invalidateKnowledge } from "./services/knowledgeSearch";
import { pageKey, rereadStalePages, sitePages } from "./services/knowledgeSite";
import { fmtDate } from "../client/src/components/usip/Common";
import { KnowledgeSection } from "../client/src/components/usip/settings/KnowledgeSection";
import { PAGES_AT_ONCE, SitePages, ticked } from "../client/src/components/usip/settings/knowledge/SitePages";

const WS = 2, OTHER = 9, LEDGER = 31, THEIRS = 39;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const docs = () => rows("knowledge_documents");
const caller = () => appRouter.createCaller({
  user: { id: 20, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext).knowledgeBase;
const html = (body: string, title = "") => `<html><head><title>${title}</title></head><body>${body}</body></html>`;
const day = (n: number) => new Date(Date.UTC(2027, 0, n, 12));
const settled = () => vi.waitFor(() => expect(docs().some((d) => d.status === "processing")).toBe(false));
/** A site by another name for each test: what its robots.txt says is remembered for good. */
let n = 0, site = "";

beforeEach(() => {
  site = `ledger${++n}.example`;
  h.db = makeSqlFakeDb({ roles: { get [WS]() { return h.role; } } as any, wsId: () => WS });
  h.role = "admin"; h.web = {}; h.read = []; h.drafted = [];
  invalidateKnowledge();
  rows("workspaces").push({ id: WS, name: "Brightwater", archivedAt: null }, { id: OTHER, name: "Gone", archivedAt: new Date() });
  rows("products").push({ id: LEDGER, workspaceId: WS, name: "Ledger" }, { id: THEIRS, workspaceId: OTHER, name: "Theirs" });
});

describe("the pages of a site", () => {
  it("from its links and its site map, what tells what is sold first", async () => {
    h.web[site] = html(`<nav><a href="/pricing/">Pricing</a> <a href='/blog/a-new-year'>A new year</a></nav>
      <a href="https://www.${site}/features?ref=home"><b>Everything it</b> does</a> <a href="/features#limits">Limits</a> <a href="/solutions/for-schools#prices">Prices</a> <a href="/solutions/for-schools"><svg><title>Arrow</title></svg><h3>Prices for schools</h3><p>A year at a time, for as many as you like.</p></a> <a href="#main">Skip to content</a> <a href="/">Ledger</a> <a href="/contact">Here</a>
      <a href="mailto:us@${site}">Write</a> <a href="https://elsewhere.example/pricing">Partner</a> <a href="/login">Sign in</a> <a href="/logo.png">Logo</a> <a href="/brochure.pdf">Our brochure</a>`);
    h.web[`${site}/sitemap.xml`] = `<?xml version="1.0"?><urlset><url><loc>https://${site}/solutions/for-schools/</loc></url><url><loc><![CDATA[https://${site}/privacy]]></loc></url><url><loc>https://${site}/pricing</loc></url></urlset>`;
    const pages = (await sitePages(`https://${site}/`))!;
    expect(pages.map((p) => [p.label, p.likely])).toEqual([["Home page", true], ["Pricing", true], ["Everything it does", true], ["Prices for schools", true], ["Contact", false], ["Our brochure", false], ["Privacy", false], ["A new year", false]]);
    expect(pages.map((p) => p.url)).toContain(`https://www.${site}/features`);
  });
  it("a site map of site maps: pages before posts, and only its own", async () => {
    h.web[`${site}/sitemap.xml`] = `<?xml version="1.0"?><sitemapindex>${["post-1", "post-2", "post-3", "post-4", "post-5", "page"].map((x) => `<sitemap><loc>https://${site}/${x}-sitemap.xml</loc></sitemap>`).join("")}<sitemap><loc>https://elsewhere.example/map.xml</loc></sitemap></sitemapindex>`;
    h.web[`${site}/page-sitemap.xml`] = `<?xml version="1.0"?><urlset><url><loc>https://${site}/plans</loc></url></urlset>`;
    expect((await sitePages(`https://${site}/`))!.map((p) => p.label)).toEqual(["Plans"]);
    expect(h.read.some((u) => u.includes("elsewhere"))).toBe(false);
    expect(h.read.length).toBeLessThanOrEqual(8);
  });
  it("an article isn't what is sold, and a listing is one of many", async () => {
    h.web[site] = html(`<a href="/tools">Tools</a> <a href="/for-clinics">Clinics</a> <a href="/how-to-choose-the-best-pricing-plan">How to choose</a> <a href="/2022-plans">Ten lesser-known truths about pricing plans for small offices</a>`);
    h.web[`${site}/sitemap.xml`] = `<?xml version="1.0"?><urlset>${Array.from({ length: 40 }, (_, i) => `<url><loc>https://${site}/listings/service-${i}</loc></url>`).join("")}<url><loc>https://${site}/listings/area/pricing</loc></url><url><loc>https://${site}/support</loc></url></urlset>`;
    const pages = (await sitePages(`https://${site}/`))!;
    expect(pages.filter((p) => p.likely).map((p) => p.label)).toEqual(["Home page", "Clinics", "Support"]);
    expect(pages.filter((p) => p.label.startsWith("Service"))).toHaveLength(5);
    // What the site itself links to comes before what is only on its map.
    expect(pages.findIndex((p) => p.label === "Tools")).toBeLessThan(pages.findIndex((p) => p.label.startsWith("Service")));
  });
  it("leaves out what the site asks robots to, and stops at a list somebody can read", async () => {
    h.web[`${site}/robots.txt`] = "User-agent: *\nDisallow: /partners";
    h.web[site] = html(`<a href="/partners/prices">Partner prices</a>` + Array.from({ length: 90 }, (_, i) => `<a href="/p${i}">Page ${i}</a>`).join(""));
    const pages = (await sitePages(`https://${site}/`))!;
    expect(pages).toHaveLength(60);
    expect(pages.map((p) => p.label)).not.toContain("Partner prices");
  });
  it("the same page is one page", () => {
    expect(new Set([`https://www.${site}/Pricing/`, `http://${site}/pricing`, `https://${site}/pricing?x=1#a`].map(pageKey)).size).toBe(1);
    expect(pageKey("no address")).toBe("no address");
  });
  it("says so when it doesn't answer, and marks what is here already", async () => {
    await expect(caller().sitePages({ url: `https://${site}/` })).rejects.toThrow("That website didn't answer.");
    await expect(caller().sitePages({ url: "ftp://files.example/" })).rejects.toThrow("Use an http or https address.");
    h.web[site] = html(`<a href="/pricing">Pricing</a>`);
    docs().push({ id: 1, workspaceId: WS, productId: LEDGER, sourceType: "url", sourceUrl: `http://${site}/pricing/`, status: "ready" }, { id: 2, workspaceId: WS, productId: null, sourceType: "url", sourceUrl: `https://${site}/`, status: "ready" });
    expect((await caller().sitePages({ url: `https://${site}/`, productId: LEDGER })).pages.map((p) => p.have)).toEqual([false, true]);
    expect((await caller().sitePages({ url: `https://${site}/` })).pages.map((p) => p.have)).toEqual([true, false]);
    h.role = "manager";
    await expect(caller().sitePages({ url: `https://${site}/` })).rejects.toThrow();
  });
});

describe("adding several", () => {
  it("reads each, leaves out the ones that are here, and drafts one overview of all of them", async () => {
    h.web[`${site}/pricing`] = html("<p>90 dollars a month.</p>", "Prices"); h.web[`${site}/faq`] = html("<p>It works offline.</p>", "Questions");
    docs().push({ id: 1, workspaceId: WS, productId: LEDGER, sourceType: "url", sourceUrl: `https://${site}/about`, status: "ready", enabled: true });
    expect(await caller().addPages({ productId: LEDGER, urls: ["/pricing", "/faq", "/about/", "/faq/", "/gone"].map((p) => `https://${site}${p}`) })).toEqual({ added: 3 });
    await settled();
    expect(docs().slice(1).map((d) => [d.title, d.status, d.productId])).toEqual([["Prices", "ready", LEDGER], ["Questions", "ready", LEDGER], [`${site}/gone`, "failed", LEDGER]]);
    await vi.waitFor(() => expect(h.drafted).toHaveLength(1));
    for (const has of ["90 dollars a month.", "It works offline."]) expect(h.drafted[0].messages[0].content, has).toContain(has);
  });
  it("no more than there is room for, than one press adds, nor for another workspace's product", async () => {
    const some = (k: number) => Array.from({ length: k }, (_, i) => `https://${site}/p${i}`);
    await expect(caller().addPages({ urls: some(PAGES_AT_ONCE + 1) })).rejects.toThrow();
    await expect(caller().addPages({ productId: THEIRS, urls: some(1) })).rejects.toThrow("is not in this workspace");
    for (let i = 0; i < 298; i++) docs().push({ id: 1000 + i, workspaceId: WS, productId: null, sourceType: "pdf", status: "ready" });
    await expect(caller().addPages({ urls: some(3) })).rejects.toThrow("There is room for 2 more documents.");
    expect(docs()).toHaveLength(298);
    docs().push({ id: 1, workspaceId: WS, productId: null, sourceType: "url", sourceUrl: `https://${site}/p0`, status: "ready" });
    await expect(caller().addPages({ urls: some(1) })).rejects.toThrow("Those pages are here already.");
  });
});

describe("reading again", () => {
  const page = (id: number, over: Record<string, unknown> = {}) => {
    const d = { id, workspaceId: WS, productId: null, title: `Page ${id}`, sourceType: "url", sourceUrl: `https://${site}/p${id}`, status: "ready", enabled: true, keepFresh: true, error: null, contentHash: "old", readAt: day(1), triedAt: day(1), changedAt: null, createdAt: day(1), updatedAt: day(1), ...over };
    docs().push(d);
    rows("knowledge_chunks").push({ id: id * 10, workspaceId: d.workspaceId, documentId: id, ordinal: 0, page: null, content: `Old terms of ${id}.` });
    return d as any;
  };
  const words = (id: number) => rows("knowledge_chunks").filter((c) => c.documentId === id).map((c) => c.content);
  const find = (id: number) => docs().find((d) => d.id === id);

  it("a changed page takes the place of what it said, and is used at once", async () => {
    page(1); h.web[`${site}/p1`] = html("New terms.");
    expect((await searchKnowledge(WS, "terms")).map((f) => f.content)).toEqual(["Old terms of 1."]);
    expect(await rereadStalePages(day(9))).toEqual({ changed: 1, same: 0, failed: 0 });
    expect(words(1)).toEqual(["New terms."]);
    expect((await searchKnowledge(WS, "terms")).map((f) => f.content)).toEqual(["New terms."]);
    expect(find(1)).toMatchObject({ readAt: day(9), triedAt: day(9), changedAt: day(9), charCount: 10 });
    // And once it says the same, it hasn't changed.
    expect(await rereadStalePages(day(17))).toEqual({ changed: 0, same: 1, failed: 0 });
    expect(find(1)).toMatchObject({ readAt: day(17), changedAt: day(9) });
  });
  it("one that doesn't answer, or is empty now, stays as it was, with the reason", async () => {
    page(1); page(2); h.web[`${site}/p1`] = 503; h.web[`${site}/p2`] = html("<script>x</script>");
    expect(await rereadStalePages(day(9))).toEqual({ changed: 0, same: 0, failed: 2 });
    for (const id of [1, 2]) { expect(words(id)).toEqual([`Old terms of ${id}.`]); expect(find(id)).toMatchObject({ status: "ready", readAt: day(1), triedAt: day(9), changedAt: null }); }
    expect(find(1).error).toBe("The page answered HTTP 503.");
    h.web[`${site}/p1`] = html("Back again.");
    await rereadStalePages(day(17));
    expect(find(1)).toMatchObject({ error: null, readAt: day(17) });
  });
  it("one read before anybody kept what it said isn't called changed", async () => {
    page(1, { contentHash: null, triedAt: null }); h.web[`${site}/p1`] = html("New words.");
    await rereadStalePages(day(9));
    expect(find(1)).toMatchObject({ changedAt: null });
    expect(words(1)).toEqual(["New words."]);
  });
  it("only pages in use, a week old, of a workspace that is there; the longest ago first, a few at a time", async () => {
    const no = [page(1, { triedAt: day(5) }), page(2, { enabled: false }), page(3, { keepFresh: false }), page(4, { status: "failed" }), page(5, { workspaceId: OTHER }), page(6, { sourceType: "pdf", triedAt: null }), page(7, { triedAt: null, createdAt: day(8) })];
    for (let id = 10; id < 35; id++) page(id, { triedAt: day(1 + (id === 34 ? -1 : 0)) });
    expect((await rereadStalePages(day(9))).failed).toBe(20);
    expect(h.read[0]).toBe(`https://${site}/p34`);
    for (const d of no) expect(h.read, String(d.id)).not.toContain(d.sourceUrl);
    expect(readFileSync(join(__dirname, "_core/index.ts"), "utf8")).toContain('guardOverlap("KnowledgePages"');
  });
  it("by hand: says what came of it, and a page that fails is still used", async () => {
    page(1); h.web[`${site}/p1`] = html("New words.");
    expect(await caller().refresh({ id: 1 })).toEqual({ result: "changed" });
    expect(await caller().refresh({ id: 1 })).toEqual({ result: "same" });
    h.web[`${site}/p1`] = 500;
    await expect(caller().refresh({ id: 1 })).rejects.toThrow("What it said before is still used.");
    expect([find(1).status, words(1)]).toEqual(["ready", ["New words."]]);
    // One that was never read starts over.
    page(2, { status: "failed" }); h.web[`${site}/p2`] = html("At last.");
    expect(await caller().refresh({ id: 2 })).toEqual({ result: "started" });
    await settled();
    expect(words(2)).toEqual(["At last."]);
    page(3, { workspaceId: OTHER });
    await expect(caller().refresh({ id: 3 })).rejects.toThrow();
  });
  it("one that failed is read once, pressed twice; one cut off halfway starts again", async () => {
    const before = new Date(Date.now() - 60_000), month = new Date(Date.now() - 30 * 86_400_000);
    page(1, { status: "failed", createdAt: month, updatedAt: month }); h.web[`${site}/p1`] = html("At last.");
    expect(await Promise.all([caller().refresh({ id: 1 }), caller().refresh({ id: 1 })])).toEqual([{ result: "started" }, { result: "started" }]);
    await settled();
    expect(h.read.filter((u) => u.endsWith("/p1"))).toHaveLength(1);
    // Being read since a minute, though it was added a month ago: it isn't called interrupted, and isn't begun again.
    page(2, { status: "processing", createdAt: month, updatedAt: before });
    expect((await caller().list({})).documents.find((d: any) => d.id === 2)).toMatchObject({ status: "processing", error: null });
    await caller().refresh({ id: 2 });
    expect(h.read.some((u) => u.endsWith("/p2"))).toBe(false);
    page(3, { status: "processing", createdAt: month, updatedAt: month }); h.web[`${site}/p3`] = html("Whole again.");
    expect((await caller().list({})).documents.find((d: any) => d.id === 3)).toMatchObject({ status: "failed", error: "Processing was interrupted. Refresh or upload it again." });
    await caller().refresh({ id: 3 });
    await vi.waitFor(() => expect(words(3)).toEqual(["Whole again."]));
  });
});

describe("what was taken from a page that has changed", () => {
  const fact = (id: number, over: Record<string, unknown>) => rows("knowledge_facts").push({ id, workspaceId: WS, productId: null, topic: "plans", question: null, body: "90 dollars.", state: "suggested", slot: null, sourceDocumentId: 1, sourceNote: "It costs 90 dollars.", createdAt: day(1), updatedAt: day(1), ...over });
  const shown = async () => { const f = await caller().facts({}); return [...f.topics.map((t) => [t.topic, t.outdated?.title ?? null]), ...f.questions.map((q) => [q.question, q.outdated?.title ?? null])]; };
  beforeEach(() => {
    docs().push({ id: 1, workspaceId: WS, productId: null, title: "Prices", sourceType: "url", status: "ready", enabled: true, changedAt: null });
    fact(1, {}); fact(2, { topic: "question", question: "How much?" }); fact(3, { topic: "start", body: "Typed.", state: "in_use", slot: "0:start", sourceDocumentId: null });
  });
  it("asks to be looked at, until somebody says it holds or writes it anew", async () => {
    await caller().useSuggestion({ id: 1 }); await caller().useSuggestion({ id: 2 });
    expect((await shown()).every(([, by]) => by === null)).toBe(true);
    docs()[0].changedAt = new Date(Date.now() + 60_000);
    expect(await shown()).toEqual(expect.arrayContaining([["plans", "Prices"], ["How much?", "Prices"], ["start", null]]));
    docs()[0].changedAt = new Date(Date.now() - 60_000);
    for (const f of rows("knowledge_facts")) f.updatedAt = day(1);
    await caller().stillRight({ id: 2 });
    await caller().saveTopic({ topic: "plans", body: "95 dollars." });
    expect((await shown()).every(([, by]) => by === null)).toBe(true);
    // Typed by somebody, it rests on no page any more.
    expect(rows("knowledge_facts").find((f) => f.topic === "plans")).toMatchObject({ sourceDocumentId: null, sourceNote: null });
    h.role = "rep";
    await expect(caller().stillRight({ id: 2 })).rejects.toThrow();
  });
});

describe("the page", () => {
  const show = (search = "") => renderToStaticMarkup(createElement(Router, { ssrPath: "/v2/settings/knowledge", ssrSearch: search } as any, createElement(KnowledgeSection)));
  const doc = (over: Record<string, unknown>) => ({ id: 1, title: "Prices", productId: null, status: "ready", enabled: true, sourceType: "url", sourceUrl: "https://ledger.example/prices", createdAt: day(1), readAt: day(9), triedAt: day(9), changedAt: null, error: null, ...over });
  it("says when a page was read, when it changed and when it couldn't be read", () => {
    h.screen.list = { documents: [doc({ changedAt: day(9) }), doc({ id: 2, triedAt: day(16), error: "HTTP 503" })], summary: "We sell ledgers.", summaryUpdatedAt: day(3), limits: {} };
    const page = show("tab=documents");
    for (const has of ["Find its pages", `changed ${fmtDate(day(9))}`, `couldn&#x27;t be read on ${fmtDate(day(16))}`, `so what it said on ${fmtDate(day(9))}`, "Prices changed after this was written."]) expect(page, has).toContain(has);
    h.screen.list.summaryUpdatedAt = day(10);
    expect(show("tab=documents")).not.toContain("changed after this was written");
  });
  it("marks a fact whose page has changed", () => {
    h.screen.facts = { suggestions: [], questions: [{ id: 2, question: "How much?", answer: "90 dollars.", on: true, outdated: { title: "Prices", at: day(9) } }], topics: [{ id: 1, topic: "plans", body: "90 dollars.", outdated: { title: "Prices", at: day(9) } }, { id: 3, topic: "start", body: "At once.", outdated: null }] };
    expect(show().split("Check that this still holds.")).toHaveLength(2);
    expect(show()).toContain('aria-label="Still right: Plans, prices and terms"');
    expect(show("tab=questions")).toContain(`Prices changed on ${fmtDate(day(9))}`);
  });
  it("ticks the likely ones that aren't here, and no more than ten", () => {
    const pages = Array.from({ length: 14 }, (_, i) => ({ url: `https://ledger.example/p${i}`, label: `Page ${i}`, likely: i !== 1, have: i === 0 }));
    expect([...ticked(pages)]).toEqual(pages.slice(2, 12).map((p) => p.url));
    const list = renderToStaticMarkup(createElement(SitePages, { pages, productId: null, onDone: () => {} }));
    for (const has of ["Add 10 pages", "Here already", "ledger.example/p3"]) expect(list, has).toContain(has);
  });
});
