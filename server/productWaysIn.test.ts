/**
 * What a form, a landing page or the website chat sells (owner, 2027-01-01:
 * several products in one workspace).
 *
 *   1. it is chosen from this workspace's products, by whoever may change the thing
 *   2. the chat answers about that product and no other, and so does its follow-up
 *   3. whoever came in through one is written to about it, unless a campaign or sequence says otherwise
 *   4. the product's page lists them, each to who may see it, and a delete waits for them
 *   5. a visitor is told none of this
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, asked: [] as any[] };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./_core/workspaceArchive", async (a) => ({ ...(await a<typeof import("./_core/workspaceArchive")>()), archivedWorkspaceIds: async () => new Set<number>(), isWorkspaceLive: async () => true }));
vi.mock("./_core/llm", async (a) => ({
  ...(await a<typeof import("./_core/llm")>()),
  invokeLLM: async (p: any) => {
    h.asked.push(p);
    return { choices: [{ message: { content: JSON.stringify({ subject: "the month end", body: "You asked about closing the books. Shall we talk?", reply: "Happy to help." }) } }] };
  },
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { runChatTurn } from "./services/chatAgent";
import { runChatFollowUps } from "./services/chatFollowUp";
import { researchUseFor, researchUseForRecipient } from "./services/research/recipient";
import { invalidateKnowledge } from "./services/knowledgeSearch";

const WS = 2, OTHER = 9, USER = 20;
/** Made-up: software for city treasurers, a service for clinics, and another workspace's product. */
const LEDGER = 31, AUDITS = 32, THEIRS = 39;
const DANA = "dana@example.com";
const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];
const fresh = (role: string) => {
  h.db = makeSqlFakeDb({ roles: { [WS]: role }, wsId: () => WS });
  h.asked = [];
  invalidateKnowledge();
  rows("workspaces").push({ id: WS, name: "Brightwater", ownerUserId: USER, archivedAt: null, plan: "trial" });
  rows("workspace_settings").push({ workspaceId: WS, timezone: "UTC", companyDescription: "We help public offices." });
  const product = (id: number, name: string, over: Record<string, unknown>) => rows("products").push({
    id, workspaceId: WS, name, sku: name.toUpperCase(), kind: "product", description: null, valueProposition: null, websiteUrl: null, links: [], listPrice: "0.00", cost: "0.00",
    billingCycle: "monthly", priceOnRequest: false, active: true, category: null, knowledgeSummary: null, knowledgeSummaryAt: null, ...over,
  });
  product(LEDGER, "Ledger", { valueProposition: "Closes a town's books in a day." });
  product(AUDITS, "Audit visits", { kind: "service", valueProposition: "An auditor at your clinic." });
  product(THEIRS, "Theirs", { workspaceId: OTHER });
};
const caller = () => appRouter.createCaller({
  user: { id: USER, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const day = (n: number) => new Date(Date.UTC(2027, 0, n, 12));
const form = (id: number, over: Record<string, unknown> = {}) => rows("forms").push({ id, workspaceId: WS, publicId: `f${id}`, title: `Form ${id}`, status: "active", fields: [], productId: null, createdAt: day(1), updatedAt: day(1), ...over });
const page = (id: number, over: Record<string, unknown> = {}) => rows("landing_pages").push({ id, workspaceId: WS, slug: `p${id}`, name: `Page ${id}`, status: "published", headline: "H", productId: null, updatedAt: day(1), ...over });
const chat = (id: number, over: Record<string, unknown> = {}) => rows("chat_agents").push({
  id, workspaceId: WS, slug: `c${id}`, name: `Chat ${id}`, status: "published", mode: "approval", displayName: "Assistant", greeting: "Hi", persona: null, followUpMode: "off", followUpDelayMin: 45,
  qualifyingQuestions: [], qualifyThreshold: 60, bookingUserId: null, productId: null, createdByUserId: USER, updatedAt: day(1), ...over,
});
const lead = (id: number, over: Record<string, unknown> = {}) => rows("leads").push({ id, workspaceId: WS, firstName: "Dana", lastName: "Okafor", title: "City Treasurer", email: DANA, ...over });
const filledIn = (id: number, formId: number, leadId: number, at: Date) => rows("form_submissions").push({ id, workspaceId: WS, formId, leadId, data: {}, createdAt: at });
const askedOn = (id: number, pageId: number, leadId: number, at: Date) => rows("landing_page_submissions").push({ id, workspaceId: WS, pageId, leadId, data: {}, createdAt: at });
const talked = (id: number, agentId: number, leadId: number | null, at: Date, over: Record<string, unknown> = {}) =>
  rows("chat_sessions").push({ id, workspaceId: WS, agentId, token: `t${id}`, leadId, messages: [], messageCount: 0, status: "active", createdAt: at, updatedAt: at, followUpAt: null, meetingId: null, ...over });

beforeEach(() => fresh("admin"));

/* ── 1. Choosing it ──────────────────────────────────────────────────────── */

describe("what a form, a page or a chat sells is one of this workspace's products, or none", () => {
  const KINDS = [
    ["a form", "forms", (productId: number | null) => caller().forms.create({ title: "Ask us", fields: [{ key: "email", label: "Email" }], productId } as any), (id: number, productId: number | null) => caller().forms.update({ id, patch: { productId } })],
    ["a page", "landing_pages", (productId: number | null) => caller().landingPages.create({ name: "Month end", productId }), (id: number, productId: number | null) => caller().landingPages.update({ id, productId })],
    ["a chat", "chat_agents", (productId: number | null) => caller().chatAgents.create({ name: "Site chat", productId }), (id: number, productId: number | null) => caller().chatAgents.update({ id, productId })],
  ] as const;
  for (const [what, table, make, change] of KINDS) {
    it(`${what}: set when it is made, changed, and cleared`, async () => {
      await make(LEDGER);
      expect(rows(table).map((r) => r.productId)).toEqual([LEDGER]);
      const id = rows(table)[0].id;
      await change(id, AUDITS);
      expect(rows(table)[0].productId).toBe(AUDITS);
      await change(id, null);
      expect(rows(table)[0].productId).toBeNull();
    });
    it(`${what}: another workspace's product is refused`, async () => {
      await expect(make(THEIRS)).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(rows(table)).toHaveLength(0);
      await make(LEDGER);
      await expect(change(rows(table)[0].id, THEIRS)).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(rows(table)[0].productId).toBe(LEDGER);
    });
  }
  it("a change to something else leaves it", async () => {
    form(1, { productId: LEDGER }); page(1, { productId: LEDGER }); chat(1, { productId: LEDGER });
    await caller().forms.update({ id: 1, patch: { title: "Ask away" } });
    await caller().landingPages.update({ id: 1, headline: "New" });
    await caller().chatAgents.update({ id: 1, greeting: "Hello" });
    expect([rows("forms")[0], rows("landing_pages")[0], rows("chat_agents")[0]].map((r) => r.productId)).toEqual([LEDGER, LEDGER, LEDGER]);
  });
});

/* ── 2. What the chat says ───────────────────────────────────────────────── */

describe("the chat speaks about what it sells", () => {
  const words = () => JSON.stringify(h.asked.at(-1).messages);
  const turn = (productId: number | null) => runChatTurn({
    workspaceId: WS, displayName: "Assistant", persona: null, productId, qualifyingQuestions: [], known: {}, canBook: false,
    messages: [{ role: "visitor", text: "What do you do?", at: day(1).toISOString() }],
  });
  it("one product's facts reach its answers, and the other's do not", async () => {
    await turn(LEDGER);
    expect(words()).toContain("Closes a town's books in a day.");
    expect(words()).not.toContain("An auditor at your clinic.");
  });
  it("one that sells nothing in particular answers for the company", async () => {
    await turn(null);
    expect(words()).toContain("We help public offices.");
  });
  it("the page's own turn hands its product on", () => {
    expect(read("server/routers/chatAgents.ts")).toMatch(/await runChatTurn\(\{[\s\S]{0,200}?productId: agent\.productId,/);
  });
  it("the follow-up email is about it too, whatever else they are in", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(day(5));
    try {
      chat(1, { productId: LEDGER, followUpMode: "approval" });
      lead(501);
      rows("are_campaigns").push({ id: 7, workspaceId: WS, name: "Clinics", status: "paused", productId: AUDITS, archivedAt: null });
      rows("prospect_queue").push({ id: 1, workspaceId: WS, campaignId: 7, title: "City Treasurer", industry: null, email: DANA, rejectedAt: null, personProspectId: null });
      const said = (role: string, text: string) => ({ role, text, at: day(4).toISOString() });
      talked(1, 1, 501, day(4), { visitorEmail: DANA, visitorName: "Dana", messages: [said("agent", "Hi"), said("visitor", "Month end takes us a week"), said("agent", "I see"), said("visitor", "Can it be faster?")], messageCount: 4 });
      await runChatFollowUps();
      expect(h.asked).toHaveLength(1);
      expect(h.asked[0].research).toMatchObject({ productId: LEDGER });
      expect(words()).toContain("Closes a town's books in a day.");
      expect(words()).not.toContain("An auditor at your clinic.");
    } finally { vi.useRealTimers(); }
  });
});

/* ── 3. Writing to whoever came in ───────────────────────────────────────── */

describe("whoever came in through one is written to about it", () => {
  const about = async (ref: Parameters<typeof researchUseFor>[2] = { leadId: 501 }) => (await researchUseFor(WS, "outreach", ref)).productId;
  beforeEach(() => { form(1, { productId: LEDGER }); page(1, { productId: LEDGER }); chat(1, { productId: LEDGER }); form(2); form(3, { productId: AUDITS }); lead(501); });

  it("a form, a page or a chat", async () => {
    expect(await about()).toBeUndefined();
    filledIn(1, 1, 501, day(2));
    expect(await about()).toBe(LEDGER);
    rows("form_submissions").length = 0; askedOn(1, 1, 501, day(2));
    expect(await about()).toBe(LEDGER);
    rows("landing_page_submissions").length = 0; talked(1, 1, 501, day(2));
    expect(await about()).toBe(LEDGER);
  });
  it("the last thing they came in through that sells something", async () => {
    talked(1, 1, 501, day(3));
    filledIn(1, 3, 501, day(2)); filledIn(2, 2, 501, day(4));
    expect(await about()).toBe(LEDGER);
    filledIn(3, 3, 501, day(5));
    expect(await about()).toBe(AUDITS);
  });
  it("a contact or a person in People is known by the address they left", async () => {
    filledIn(1, 1, 501, day(2));
    rows("contacts").push({ id: 101, workspaceId: WS, firstName: "Dana", lastName: "Okafor", title: "City Treasurer", email: DANA, accountId: null });
    expect(await about({ contactId: 101 })).toBe(LEDGER);
    expect((await researchUseForRecipient(WS, "reply", {}, [DANA])).productId).toBe(LEDGER);
  });
  it("their campaign's product comes first, and then their sequence's", async () => {
    filledIn(1, 1, 501, day(2));
    rows("sequences").push({ id: 1, workspaceId: WS, name: "Clinics", productId: AUDITS });
    rows("enrollments").push({ id: 1, workspaceId: WS, sequenceId: 1, leadId: 501, contactId: null, prospectId: null, status: "active" });
    expect(await about()).toBe(AUDITS);
    rows("are_campaigns").push({ id: 7, workspaceId: WS, name: "Towns", status: "paused", productId: LEDGER, archivedAt: null });
    rows("prospect_queue").push({ id: 1, workspaceId: WS, campaignId: 7, title: "City Treasurer", industry: null, email: DANA, rejectedAt: null, personProspectId: null });
    const use = await researchUseFor(WS, "outreach", { leadId: 501 });
    expect([use.campaignId, use.productId]).toEqual([7, undefined]);
  });
  it("somebody else's enquiry, or another workspace's, says nothing", async () => {
    filledIn(1, 1, 502, day(2));
    form(9, { workspaceId: OTHER, productId: THEIRS });
    rows("form_submissions").push({ id: 2, workspaceId: OTHER, formId: 9, leadId: 501, data: {}, createdAt: day(3) });
    expect(await about()).toBeUndefined();
  });
});

/* ── 4. The product's own page ───────────────────────────────────────────── */

describe("the product's page and its delete know them", () => {
  const all = () => { form(1, { productId: LEDGER }); form(2, { productId: AUDITS }); page(1, { productId: LEDGER, status: "draft" }); chat(1, { productId: LEDGER, mode: "off" }); };
  it("an admin sees forms, pages and chats, and which of them are on", async () => {
    all();
    expect((await caller().products.get({ id: LEDGER }))!.waysIn).toEqual([
      { kind: "form", id: 1, name: "Form 1", live: true }, { kind: "page", id: 1, name: "Page 1", live: false }, { kind: "chat", id: 1, name: "Chat 1", live: false },
    ]);
  });
  it("anybody else sees its forms: pages and chats are an admin's", async () => {
    fresh("rep");
    all();
    expect((await caller().products.get({ id: LEDGER }))!.waysIn.map((w) => w.kind)).toEqual(["form"]);
  });
  it("it can't be deleted while one sells it, whoever asks, and the refusal counts them", async () => {
    fresh("rep");
    all();
    form(3, { productId: LEDGER });
    await expect(caller().products.delete({ id: LEDGER })).rejects.toThrow("This product is what 2 forms, a landing page and a website chat sell, so it can't be deleted.");
    await expect(caller().products.delete({ id: AUDITS })).rejects.toThrow("This product is what a form sells, so it can't be deleted.");
    expect(rows("products").filter((p) => p.workspaceId === WS)).toHaveLength(2);
  });
});

/* ── 5. Visitors, and the pages ──────────────────────────────────────────── */

describe("a visitor is told none of this", () => {
  it("the public answers about a form, a page and a chat don't name a product", async () => {
    form(1, { productId: LEDGER }); page(1, { productId: LEDGER }); chat(1, { productId: LEDGER });
    const seen = JSON.stringify([
      await caller().forms.getByPublicId({ publicId: "f1" }), await caller().landingPages.getBySlug({ slug: "p1" }), await caller().chatAgents.getPublic({ slug: "c1" }),
    ]);
    expect(seen).toContain("Form 1");
    expect(seen).not.toMatch(/productId|Ledger/);
  });
});

describe("the three pages show one product's or all", () => {
  const PAGES = [["FormsV2", "forms"], ["LandingPages", "pages"], ["ChatAgents", "agents"]] as const;
  for (const [file, list] of PAGES) {
    it(`${file} obeys the switch, holds it where the bar can't, and starts a new one on it`, () => {
      const src = read(`client/src/pages/usip/${file}.tsx`);
      expect(src).toMatch(new RegExp(`const ${list} = view\\.productId == null \\? all : all\\.filter\\(\\(\\w\\) => \\w\\.productId === view\\.productId\\);`));
      expect(src).toContain("<ProductSwitchHere />");
      expect(src).toContain("byProduct>");
      expect(src).toContain("view.startOn");
      expect(src).toMatch(/<ProductField id="[a-z]+-product" value=\{/);
      expect(src).toMatch(/<ProductMark id=\{\w\.productId\} \/>/);
    });
  }
  it("the Inbound hub, whose top bar it is, holds the switch on those three tabs alone", () => {
    const hub = read("client/src/pages/usip/InboundHub.tsx");
    expect([...hub.matchAll(/\{ id: "([a-z-]+)".*byProduct: true \}/g)].map((m) => m[1])).toEqual(["forms", "landing-pages", "chat-agents"]);
    expect(read("client/src/components/usip/ModuleHub.tsx")).toContain("<Shell title={name} byProduct={shown?.byProduct}>");
  });
});
