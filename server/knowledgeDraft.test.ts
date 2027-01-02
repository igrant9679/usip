/**
 * Filling the facts in from the documents (owner, 2027-01-02: "make the
 * knowledge base … much more robust"): what the documents already answer is
 * written down as a suggestion, and nothing uses it until an admin takes it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Router } from "wouter";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, role: "admin", audits: [] as any[], asked: [] as any[], answer: {} as any, screen: { role: "admin", facts: null as any, documents: [] as any[] } };
});
vi.mock("@/lib/trpc", () => {
  const idle: any = new Proxy(() => idle, { get: (_t, k) => (k === "useQuery" ? () => ({ data: undefined }) : k === "useMutation" ? () => ({ mutate: () => {}, isPending: false }) : k === "useUtils" ? () => idle : idle) });
  const some = { known: 1, of: 16, missing: [{ key: "plans", label: "Plans, prices and terms", in: "facts" }] };
  const knowledge: Record<string, any> = {
    facts: { useQuery: () => ({ data: h.screen.facts, isLoading: false }) },
    list: { useQuery: () => ({ data: { documents: h.screen.documents, summary: "", limits: {} } }) },
    coverage: { useQuery: () => ({ data: { company: { ...some, waiting: 0 }, products: [{ id: 31, name: "Ledger", active: true, waiting: 2, ...some }] } }) },
  };
  const reads: Record<string, any> = {
    products: { list: { useQuery: () => ({ data: [{ id: 31, name: "Ledger", active: true, category: null, websiteUrl: null }] }) } },
    profile: { getMe: { useQuery: () => ({ data: { role: h.screen.role } }) } },
    knowledgeBase: new Proxy({}, { get: (_t, k) => knowledge[k as string] ?? idle[k as string] }),
  };
  return { trpc: new Proxy({}, { get: (_t, k) => reads[k as string] ?? idle[k as string] }) };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async (x: any) => { h.audits.push(x); } }));
vi.mock("./_core/llm", async (a) => ({ ...(await a<typeof import("./_core/llm")>()), invokeLLM: async (x: any) => { h.asked.push(x); return { choices: [{ message: { content: typeof h.answer === "string" ? h.answer : JSON.stringify(h.answer) } }] }; } }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { buildBrandContext } from "./services/brandContext";
import { checkedDraft, sourcesFor } from "./services/knowledgeDraft";
import { invalidateKnowledge, searchKnowledge } from "./services/knowledgeSearch";
import { KnowledgeSection } from "../client/src/components/usip/settings/KnowledgeSection";

const WS = 2, OTHER = 9, USER = 20, LEDGER = 31, AUDITS = 32, THEIRS = 39;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const facts = (state = "suggested") => rows("knowledge_facts").filter((f) => f.state === state);
const caller = () => appRouter.createCaller({
  user: { id: USER, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext).knowledgeBase;
const doc = (id: number, title: string, text: string, over: Record<string, unknown> = {}) => {
  const d = { id, workspaceId: WS, title, productId: LEDGER, status: "ready", enabled: true, sourceType: "text", createdAt: new Date(), ...over };
  rows("knowledge_documents").push(d);
  rows("knowledge_chunks").push({ id: id * 10, workspaceId: d.workspaceId, documentId: id, ordinal: 0, page: null, content: text });
};
const wrote = (over: Record<string, unknown>) => {
  const f = { id: 500 + rows("knowledge_facts").length, workspaceId: WS, productId: LEDGER, question: null, state: "in_use", slot: null, sourceDocumentId: null, sourceNote: null, ...over };
  rows("knowledge_facts").push(f);
  return f as any;
};
const PRICES = "A town pays $1,200.00 a year. Set-up is free of charge.";
const SAFETY = "All data is kept in Ohio. We can sign your data agreement.";
const GOOD = {
  topics: [
    { topic: "plans", text: "1200 dollars a year for a town, and no set-up fee.", document: 1, quote: "A town pays $1,200.00 a year." },
    { topic: "security", text: "Data is kept in Ohio.", document: 2, quote: "All data is kept in Ohio." },
  ],
  questions: [{ question: "Will you sign our data agreement?", answer: "Yes.", document: 2, quote: "We sign everything you send." }],
};

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { get [WS]() { return h.role; } } as any, wsId: () => WS });
  h.role = "admin"; h.audits = []; h.asked = []; h.answer = GOOD;
  invalidateKnowledge();
  rows("workspaces").push({ id: WS, name: "Brightwater" });
  for (const [id, name, workspaceId] of [[LEDGER, "Ledger", WS], [AUDITS, "Audit visits", WS], [THEIRS, "Theirs", OTHER]] as const) rows("products").push({ id, workspaceId, name, kind: "product", listPrice: "0.00", links: [], priceOnRequest: false, active: true });
  doc(1, "Price sheet", PRICES);
  doc(2, "Safety", SAFETY);
  doc(3, "Company brochure", "We began in 2009.", { productId: null });
  doc(4, "Switched off", "An old price of $7.", { enabled: false });
  doc(5, "Theirs", "Theirs.", { workspaceId: OTHER });
});

describe("reading the documents", () => {
  it("keeps what it finds as suggestions, with where each comes from", async () => {
    expect(await caller().fillIn({ productId: LEDGER })).toEqual({ topics: 2, questions: 1 });
    expect((await caller().facts({ productId: LEDGER })).suggestions).toMatchObject([
      { topic: "plans", body: "1200 dollars a year for a town, and no set-up fee.", documentTitle: "Price sheet", quote: "A town pays $1,200.00 a year." },
      { topic: "security", documentTitle: "Safety" },
      // A sentence that isn't in the document is shown by nobody.
      { topic: "question", question: "Will you sign our data agreement?", body: "Yes.", documentTitle: "Safety", quote: null },
    ]);
  });
  it("only this product's documents that are in use, and only what is still missing", async () => {
    wrote({ topic: "plans", slot: `${LEDGER}:plans`, body: "90 dollars." });
    wrote({ topic: "question", question: "Is there a trial?", body: "Two weeks." });
    await caller().fillIn({ productId: LEDGER });
    const [system, user] = h.asked[0].messages.map((m: any) => m.content);
    expect(user).toContain("<<DOCUMENT 1: Price sheet\n" + PRICES);
    expect(user).toContain("- Is there a trial?");
    for (const no of ["2009", "old price", "Theirs"]) expect(user, no).not.toContain(no);
    expect(system).toContain('its product "Ledger"');
    expect(system).toContain("- security: ");
    // Written already; asked of the company only; and a person's to decide.
    for (const no of ["- plans: ", "- about: ", "- never: "]) expect(system, no).not.toContain(no);
    expect(h.asked[0].workspaceId).toBe(WS);
    // What came back all the same is left out.
    expect(facts().map((f) => f.topic)).toEqual(["security", "question"]);
  });
  it("a second reading takes the first one's place, and nobody else's", async () => {
    wrote({ topic: "start", state: "suggested", body: "From last week." });
    wrote({ productId: AUDITS, topic: "start", state: "suggested", body: "Another product's." });
    wrote({ productId: null, topic: "start", state: "suggested", body: "The company's." });
    await caller().fillIn({ productId: LEDGER });
    expect(facts().map((f) => f.body).sort()).toEqual(["1200 dollars a year for a town, and no set-up fee.", "Another product's.", "Data is kept in Ohio.", "The company's.", "Yes."]);
  });
  it("an answer that can't be read leaves the last suggestions alone", async () => {
    wrote({ topic: "start", state: "suggested", body: "From last week." });
    h.answer = "I am sorry,";
    await expect(caller().fillIn({ productId: LEDGER })).rejects.toThrow();
    expect(facts().map((f) => f.body)).toEqual(["From last week."]);
  });
  it("nothing to read, another workspace's product, and somebody who isn't an admin", async () => {
    await expect(caller().fillIn({ productId: AUDITS })).rejects.toThrow("There is nothing to read yet");
    await expect(caller().fillIn({ productId: THEIRS })).rejects.toThrow("is not in this workspace");
    h.role = "manager";
    await expect(caller().fillIn({ productId: LEDGER })).rejects.toThrow();
    expect(h.asked).toEqual([]);
  });
});

describe("what is checked before anybody sees it", () => {
  const sources = [{ id: 7, title: "Prices 2027", text: PRICES }];
  const check = (topic: Record<string, unknown>, question: Record<string, unknown> = {}) => checkedDraft({ topics: [{ topic: "plans", text: "1200 a year.", document: 1, quote: "", ...topic }], questions: Object.keys(question).length ? [{ question: "How much?", answer: "1200 a year.", document: 1, quote: "", ...question }] : [] }, sources, ["plans"], ["Is there a trial?"]);

  it("a figure that is in none of the documents drops the text", () => {
    expect(check({}).topics).toHaveLength(1);
    expect(check({ text: "1,200.00 dollars, as of 2027." }).topics).toHaveLength(1);
    expect(check({ text: "1250 a year." }).topics).toEqual([]);
    expect(check({ text: "1200 a year, 20% off for schools." }).topics).toEqual([]);
    expect(check({}, { answer: "12 a year." }).questions).toEqual([]);
  });
  it("so does a document it wasn't given, a topic nobody asked for, and a question already answered", () => {
    for (const bad of [{ document: 2 }, { document: 0 }, { document: "x" }, { topic: "never" }, { topic: "proof" }, { text: " " }, { text: "a".repeat(2001) }]) expect(check(bad).topics, JSON.stringify(bad).slice(0, 40)).toEqual([]);
    expect(check({}, { question: "How much?" }).questions).toHaveLength(1);
    for (const question of ["is there a trial", "Is there a trial ?", ""]) expect(check({}, { question }).questions, question).toEqual([]);
  });
  it("one text for each topic, and no more questions than somebody will read", () => {
    const many = checkedDraft({ topics: [1, 2].map((n) => ({ topic: "plans", text: `Way ${"x".repeat(n)}`, document: 1, quote: "" })), questions: Array.from({ length: 30 }, (_, i) => ({ question: `What about ${"z".repeat(i + 1)}?`, answer: "Yes.", document: 1, quote: "" })) }, sources, ["plans"], []);
    expect(many.topics.map((t) => t.text)).toEqual(["Way x"]);
    expect(many.questions).toHaveLength(12);
  });
  it("anything that isn't the shape asked for is nothing", () => {
    for (const raw of [null, [], "x", { topics: "x", questions: null }, { topics: [null, 3] }]) expect(checkedDraft(raw, sources, ["plans"], [])).toEqual({ topics: [], questions: [] });
  });
});

describe("long documents", () => {
  const chunk = (documentId: number, ordinal: number, content: string) => ({ id: documentId * 100 + ordinal, documentId, ordinal, page: null, content });
  const filler = (n: number) => Array.from({ length: 20 }, (_, i) => `Paragraph${n}x${i}`).join(" ");
  it("how each begins, and what is about the things asked, in the order it stands", () => {
    const docs = [{ id: 1, title: "Manual" }, { id: 2, title: "Notes" }, { id: 3, title: "Empty" }];
    const chunks = [...Array.from({ length: 40 }, (_, i) => chunk(1, i, i === 33 ? "Refunds are paid within thirty days." : filler(i))), chunk(2, 0, "Notes begin here.")];
    const [manual, notes, ...none] = sourcesFor(docs, chunks, ["Plans and refunds"], 1500);
    expect(manual.text.startsWith("Paragraph0x0")).toBe(true);
    expect(manual.text).toContain("Refunds are paid");
    expect(manual.text.indexOf("Refunds")).toBeGreaterThan(manual.text.indexOf("Paragraph1x0"));
    expect(manual.text.length + notes.text.length).toBeLessThan(1600);
    expect(notes.text).toBe("Notes begin here.");
    expect(none).toEqual([]);
    expect(sourcesFor(docs, chunks, [], 1_000_000)[0].text.split("\n")).toHaveLength(40);
  });
});

describe("taking one", () => {
  let plans: any, trial: any;
  beforeEach(() => {
    plans = wrote({ topic: "plans", state: "suggested", body: "1200 dollars a year.", sourceDocumentId: 1, sourceNote: "A town pays." });
    trial = wrote({ topic: "question", question: "Is there a trial?", state: "suggested", body: "Two weeks.", sourceDocumentId: 1 });
  });
  const known = () => buildBrandContext(WS, { productId: LEDGER, query: "Is there a trial?" });

  it("until then no writer is given it, no search finds it and it counts as missing", async () => {
    for (const no of ["1200 dollars", "Two weeks"]) expect(await known(), no).not.toContain(no);
    expect((await searchKnowledge(WS, "1200 dollars trial weeks", 9, LEDGER)).map((f) => f.content).join()).not.toMatch(/Two weeks|1200 dollars/);
    const c = (await caller().coverage()).products.find((p) => p.id === LEDGER)!;
    expect(c.missing.map((m) => m.key)).toContain("plans");
    expect(c.waiting).toBe(2);
    const page = await caller().facts({ productId: LEDGER });
    expect([page.topics, page.questions]).toEqual([[], []]);
  });
  it("then it is written like anything else", async () => {
    await caller().useSuggestion({ id: plans.id });
    await caller().useSuggestion({ id: trial.id });
    const block = await known();
    for (const has of ["1200 dollars a year.", "Q: Is there a trial?\nA: Two weeks."]) expect(block, has).toContain(has);
    expect(facts()).toEqual([]);
    expect(facts("in_use").map((f) => [f.topic, f.slot, f.updatedByUserId])).toEqual(expect.arrayContaining([["plans", `${LEDGER}:plans`, USER], ["question", null, USER]]));
    expect(h.audits.map((a) => a.after.fromDocument)).toEqual([1, 1]);
    await expect(caller().useSuggestion({ id: plans.id })).rejects.toThrow("isn't here any more");
  });
  it("changed first, it is theirs, and the suggestion is gone", async () => {
    await caller().saveTopic({ productId: LEDGER, topic: "plans", body: "1100 dollars a year." });
    await caller().saveQuestion({ id: trial.id, productId: LEDGER, question: "Can we try it?", answer: "For two weeks." });
    expect(facts()).toEqual([]);
    const page = await caller().facts({ productId: LEDGER });
    expect(page.topics).toMatchObject([{ body: "1100 dollars a year." }]);
    expect(page.questions).toMatchObject([{ question: "Can we try it?", answer: "For two weeks.", on: true }]);
  });
  it("never over what somebody wrote in the meantime", async () => {
    wrote({ topic: "plans", slot: `${LEDGER}:plans`, body: "90 dollars." });
    await expect(caller().useSuggestion({ id: plans.id })).rejects.toThrow("Somebody has written this in the meantime.");
    expect(facts("in_use").map((f) => f.body)).toEqual(["90 dollars."]);
    // And it isn't offered beside it.
    expect((await caller().facts({ productId: LEDGER })).suggestions.map((s) => s.topic)).toEqual(["question"]);
  });
  it("dismissing takes the suggestion, and nothing that is used", async () => {
    const used = wrote({ topic: "proof", slot: `${LEDGER}:proof`, body: "Marlow." });
    await caller().dismissSuggestion({ id: plans.id });
    await caller().dismissSuggestion({ id: used.id });
    expect(rows("knowledge_facts").map((f) => f.id)).toEqual([trial.id, used.id]);
  });
  it("another workspace's stays where it is", async () => {
    const theirs = wrote({ workspaceId: OTHER, productId: THEIRS, topic: "plans", state: "suggested", body: "Theirs." });
    await expect(caller().useSuggestion({ id: theirs.id })).rejects.toThrow("isn't here any more");
    await caller().dismissSuggestion({ id: theirs.id });
    await caller().setQuestion({ id: trial.id, on: true });
    expect(facts().map((f) => f.id)).toEqual([plans.id, trial.id, theirs.id]);
  });
  it("goes with its document: deleted, moved or switched off", async () => {
    for (const gone of [() => caller().remove({ id: 1 }), () => caller().update({ id: 1, productId: AUDITS }), () => caller().update({ id: 1, enabled: false })]) {
      rows("knowledge_facts").length = 0;
      wrote({ topic: "plans", state: "suggested", body: "From it.", sourceDocumentId: 1 });
      wrote({ topic: "proof", state: "suggested", body: "From another.", sourceDocumentId: 2 });
      wrote({ topic: "start", body: "In use.", sourceDocumentId: 1 });
      if (!rows("knowledge_documents").some((d) => d.id === 1)) doc(1, "Price sheet", PRICES);
      await gone();
      expect(rows("knowledge_facts").map((f) => f.body)).toEqual(["From another.", "In use."]);
    }
    await caller().update({ id: 2, title: "Renamed" });
    expect(facts()).toHaveLength(1);
  });
});

describe("the page", () => {
  const show = (search = "") => renderToStaticMarkup(createElement(Router, { ssrPath: "/v2/settings/knowledge", ssrSearch: search } as any, createElement(KnowledgeSection)));
  beforeEach(() => {
    h.screen = {
      role: "admin", documents: [{ id: 1, title: "Price sheet", productId: LEDGER, status: "ready", enabled: true, sourceType: "pdf", createdAt: new Date() }],
      facts: {
        topics: [], questions: [],
        suggestions: [{ id: 1, topic: "plans", question: null, body: "1200 dollars a year.", quote: "A town pays $1,200.00 a year.", documentTitle: "Price sheet" }, { id: 2, topic: "question", question: "Is there a trial?", body: "Two weeks.", quote: null, documentTitle: "Price sheet" }],
      },
    };
  });
  it("shows each where it belongs, with its source and the three things to do", () => {
    const page = show("product=31");
    for (const has of ["1200 dollars a year.", "Found in Price sheet. Not used yet.", "A town pays $1,200.00 a year.", 'aria-label="Use it: Plans, prices and terms"', "Change it first", "Dismiss", "2 found and waiting for you to read", "Read the documents again"]) expect(page, has).toContain(has);
    expect(page).not.toContain('aria-label="Write Plans, prices and terms"');
    expect(page).not.toContain("Is there a trial?");
    expect(show("product=31&tab=questions")).toContain("Is there a trial?");
    expect(show()).toContain("2 to read");
  });
  it("offers to read the documents, or asks for one", () => {
    h.screen.facts.suggestions = [];
    expect(show("product=31")).toContain("Fill in from the documents");
    h.screen.documents = [];
    expect(show("product=31")).toMatch(/Add a <button[^>]*>document or web page<\/button> first/);
  });
  it("somebody who isn't an admin sees none of it", () => {
    h.screen.role = "rep";
    const page = show("product=31") + show("product=31&tab=questions") + show();
    for (const no of ["1200 dollars", "Is there a trial", "Use it", "Fill in from", "to read"]) expect(page, no).not.toContain(no);
  });
});
