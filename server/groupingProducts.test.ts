/**
 * Lists, segments and email templates kept for one product (owner, 2027-01-01:
 * several products in one workspace).
 *
 *   1. each is for one of this workspace's products, or for any of them
 *   2. what the AI writes in a template is about the product it is for
 *   3. a sequence that sells a product is offered its templates first
 *   4. the product's page counts them, and its delete leaves them, for any product
 *   5. the pages show one product's or all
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
    return { choices: [{ message: { content: JSON.stringify({ subject: "the month end", blocks: [{ type: "text", props: { content: "Hi" } }], suggestions: [{ subject: "the month end" }] }) } }] };
  },
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { invalidateKnowledge } from "./services/knowledgeSearch";
import { templatesByProduct } from "../client/src/lib/sequenceSteps";

const WS = 2, OTHER = 9, USER = 20, COLLEAGUE = 21;
/** Made-up: software for city treasurers, a service for clinics, and another workspace's product. */
const LEDGER = 31, AUDITS = 32, THEIRS = 39;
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
const RULES = [{ id: "a", field: "title" as const, operator: "contains" as const, value: "treasurer" }];
const list = (id: number, productId: number | null, over: Record<string, unknown> = {}) => rows("record_lists").push({ id, workspaceId: WS, name: `List ${id}`, entityType: "people", description: null, productId, createdByUserId: USER, createdAt: new Date(), updatedAt: new Date(), ...over });
const segment = (id: number, productId: number | null, over: Record<string, unknown> = {}) => rows("audience_segments").push({ id, workspaceId: WS, name: `Segment ${id}`, description: null, matchType: "all", rules: RULES, subject: "people", productId, contactCount: 0, ...over });
const template = (id: number, productId: number | null, over: Record<string, unknown> = {}) => rows("email_templates").push({ id, workspaceId: WS, name: `Template ${id}`, category: "general", subject: "S", designData: [], htmlOutput: "<p>Hi</p>", plainOutput: "", status: "draft", visibility: "team", productId, createdByUserId: USER, createdAt: new Date(), updatedAt: new Date(), ...over });

beforeEach(() => fresh("admin"));

/* ── 1. Choosing it ──────────────────────────────────────────────────────── */

describe("a list, a segment or a template is for one of this workspace's products, or any", () => {
  const KINDS = [
    ["a list", "record_lists", (productId: number | null) => caller().recordLists.create({ name: "Treasurers", productId }), (id: number, productId: number | null) => caller().recordLists.update({ id, productId })],
    ["a segment", "audience_segments", (productId: number | null) => caller().segments.create({ name: "Treasurers", rules: RULES, productId }), (id: number, productId: number | null) => caller().segments.update({ id, name: "Treasurers", matchType: "all", rules: RULES, productId })],
    ["a template", "email_templates", (productId: number | null) => caller().emailTemplates.create({ name: "First note", productId }), (id: number, productId: number | null) => caller().emailTemplates.save({ id, productId })],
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
    list(1, LEDGER); segment(1, LEDGER); template(1, LEDGER);
    await caller().recordLists.update({ id: 1, name: "City treasurers" });
    await caller().segments.update({ id: 1, name: "City treasurers", matchType: "all", rules: RULES });
    await caller().emailTemplates.save({ id: 1, subject: "Month end" });
    expect([rows("record_lists")[0], rows("audience_segments")[0], rows("email_templates")[0]].map((r) => r.productId)).toEqual([LEDGER, LEDGER, LEDGER]);
  });
  it("a copy of a template is for the same product", async () => {
    template(1, LEDGER);
    await caller().emailTemplates.duplicate({ id: 1 });
    expect(rows("email_templates").map((r) => r.productId)).toEqual([LEDGER, LEDGER]);
  });
});

/* ── 2. What the AI writes there ─────────────────────────────────────────── */

describe("the AI writes a template about the product it is for", () => {
  it("a whole one: that product's facts and not the other's", async () => {
    await caller().emailTemplates.generateTemplate({ prompt: "A first note about the month end", productId: LEDGER });
    const words = JSON.stringify(h.asked.at(-1).messages);
    expect(words).toContain("Closes a town's books in a day.");
    expect(words).not.toContain("An auditor at your clinic.");
    expect(h.asked.at(-1).research).toMatchObject({ surface: "outreach", productId: LEDGER });
  });
  it("subject lines and a rewrite name it, with the sector or without", async () => {
    await caller().emailTemplates.suggestSubjects({ bodyText: "Hi", productId: LEDGER });
    await caller().emailTemplates.rewriteBlock({ content: "Hi", instruction: "shorten", productId: AUDITS, sectorId: 5 });
    expect(h.asked.map((a) => a.research)).toEqual([{ surface: "outreach", sectorId: undefined, productId: LEDGER }, { surface: "outreach", sectorId: 5, productId: AUDITS }]);
    expect(h.asked.every((a) => a.sendersBrand)).toBe(true);
  });
  it("one for any product is written as before", async () => {
    await caller().emailTemplates.suggestSubjects({ bodyText: "Hi" });
    await caller().emailTemplates.suggestSubjects({ bodyText: "Hi", sectorId: 5 });
    expect(h.asked.map((a) => a.research)).toEqual([undefined, { surface: "outreach", sectorId: 5 }]);
  });
  it("so does the rewrite that is shown as it is written", () => {
    expect(read("server/emailBuilderStreamRoute.ts")).toContain('research: sectorId || productId ? { surface: "outreach", sectorId, productId } : undefined,');
    const page = read("client/src/pages/usip/EmailBuilder.tsx");
    expect(page).toContain("instruction, sectorId: sectorRef.current, productId: productRef.current }");
    expect(page.match(/count: 5, sectorId, productId \}\)/g)).toHaveLength(2);
  });
});

/* ── 3. The step's own picker ────────────────────────────────────────────── */

describe("a sequence's step is offered its product's templates first", () => {
  const all = [{ id: 1, productId: AUDITS }, { id: 2, productId: null }, { id: 3, productId: LEDGER }];
  it("its own, then those for any product, then another's, and none is left out", () => {
    expect(templatesByProduct(all, LEDGER, "Ledger").map((g) => [g.label, g.templates.map((t) => t.id)])).toEqual([["For Ledger", [3]], ["For any product", [2]], ["For another product", [1]]]);
  });
  it("no heading where there is nothing to tell apart", () => {
    expect(templatesByProduct(all, null, null)).toEqual([{ label: null, templates: all }]);
    expect(templatesByProduct([{ id: 2, productId: null }], LEDGER, "Ledger")).toEqual([{ label: null, templates: [{ id: 2, productId: null }] }]);
    expect(templatesByProduct([], LEDGER, "Ledger")).toEqual([]);
  });
  it("the editor tells the picker what the sequence sells", () => {
    expect(read("client/src/pages/usip/SequenceEditor.tsx")).toContain("productId={seq.productId}");
    expect(read("client/src/pages/usip/SequenceEditor.tsx")).toContain("<StepTemplatePicker step={step} blocked={blocked} productId={productId} onPick={onPickTemplate} />");
  });
});

/* ── 4. The product's own page ───────────────────────────────────────────── */

describe("the product's page and its delete", () => {
  const all = () => {
    list(1, LEDGER); list(2, LEDGER); list(3, AUDITS); list(4, LEDGER, { workspaceId: OTHER });
    segment(1, LEDGER);
    template(1, LEDGER); template(2, LEDGER, { visibility: "private", createdByUserId: COLLEAGUE }); template(3, LEDGER, { status: "archived" }); template(4, LEDGER, { visibility: "private" });
  };
  it("counts what is kept for it", async () => {
    all();
    expect((await caller().products.get({ id: LEDGER }))!.kept).toEqual({ lists: 2, segments: 1, templates: 3 });
  });
  it("a rep's count leaves out a colleague's private template", async () => {
    fresh("rep");
    all();
    expect((await caller().products.get({ id: LEDGER }))!.kept).toEqual({ lists: 2, segments: 1, templates: 2 });
  });
  it("deleting it leaves them, for any product, and touches nothing of another product or workspace", async () => {
    all();
    await caller().products.delete({ id: LEDGER });
    expect(rows("record_lists").map((r) => r.productId)).toEqual([null, null, AUDITS, LEDGER]);
    expect(rows("audience_segments").map((r) => r.productId)).toEqual([null]);
    expect(rows("email_templates").map((r) => r.productId)).toEqual([null, null, null, null]);
    expect(rows("products").filter((p) => p.workspaceId === WS).map((p) => p.id)).toEqual([AUDITS]);
  });
});

/* ── 5. The pages ────────────────────────────────────────────────────────── */

describe("the pages show one product's or all", () => {
  it("Lists: filtered, labelled, and an empty section says why and how to undo it", () => {
    const src = read("client/src/pages/usip/Lists.tsx");
    expect(src).toContain("&& (view.productId == null || l.productId === view.productId)");
    expect(src).toContain('(!!search || !!owner || view.productId != null) && !!lists?.some((l) => l.entityType === type);');
    expect(src.match(/hasQuery=\{narrowed\("(people|companies)"\)\} onReset=\{showAll\}/g)).toHaveLength(2);
    expect(src.match(/<ProductField id="(new|edit)-list-product"/g)).toHaveLength(2);
    expect(src).toContain("setNewProduct(view.startOn);");
    expect(src).toContain("description, productId: renameProduct }");
    expect(src).toContain('<ProductMark id={l.productId} verb="For" />');
  });
  it("Segments: filtered, and a new one starts on the product looked at", () => {
    const src = read("client/src/pages/usip/Segments.tsx");
    expect(src).toContain("const segments = view.productId == null ? all : all?.filter((s) => s.productId === view.productId);");
    expect(src).toContain("startOn={view.startOn}");
    expect(src).toContain("productId: editing.productId ?? null,");
    expect(src.match(/rules: form\.rules, productId: form\.productId \}\)/g)).toHaveLength(2);
  });
  it("the email builder: filtered, and a new one starts on the product looked at", () => {
    const src = read("client/src/pages/usip/EmailBuilder.tsx");
    expect(src).toContain("const templates = view.productId == null ? all : all?.filter((t) => t.productId === view.productId);");
    expect(src).toContain("designData: [], productId: view.startOn }");
    expect(src).toContain("designData: blocksInBrand(blocks, brand), productId },");
  });
  it("no width shows neither switch: the page keeps its own until the bar, less its padding, has room", () => {
    const src = read("client/src/components/usip/ProductSwitch.tsx");
    expect(read("client/src/components/usip/Shell.tsx")).toMatch(/className="@container\/bar [^"]*px-3 md:px-4 /);
    expect(src).toContain("hidden @3xl/bar:flex"); // 48rem, inside 1rem of padding on each side
    expect(src).toContain("@min-[50rem]/page:hidden");
  });
  it("each has the switch in its bar, and above the list where the bar has no room", () => {
    const hub = read("client/src/pages/usip/ListsHub.tsx");
    expect([...hub.matchAll(/\{ id: "([a-z-]+)".*byProduct: true \}/g)].map((m) => m[1])).toEqual(["lists", "segments"]);
    expect(read("client/src/pages/usip/EmailBuilder.tsx")).toContain('<Shell title="Email Builder" byProduct>');
    // Saved as it is chosen, by itself: the template's own Save leaves it alone.
    expect(read("client/src/pages/usip/EmailBuilder.tsx")).toContain("onChange={(v) => productMutation.mutate({ id: templateId, productId: v })}");
    for (const page of ["Lists", "Segments", "EmailBuilder"]) expect(read(`client/src/pages/usip/${page}.tsx`), page).toContain("<ProductSwitchHere />");
  });
});
