/**
 * Deals and pipelines for one product (owner, 2027-01-01: several products in
 * one workspace, each with its own pipeline and deals).
 *
 *   1. a new deal is about what its person is being sold, unless somebody says
 *   2. it starts in that product's own pipeline where it has one
 *   3. the board, its totals and its file show one product's deals, or all
 *   4. a deal about another product moves with it; a pipeline says what it is for
 *   5. a product with deals is not deleted
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "d".repeat(64);
  return { db: null as any };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./_core/activeMembers", async (a) => ({ ...(await a<typeof import("./_core/activeMembers")>()), workspaceNotifyUserId: async () => 20, activeOwnerOrNull: async (_w: number, id: number | null) => id }));
vi.mock("./services/workflowEngine", async (a) => ({
  ...(await a<typeof import("./services/workflowEngine")>()), fireRecordCreated: async () => {}, fireRecordUpdated: async () => {}, fireStageChanged: async () => {},
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { invalidateStageIndex, openingStageFor, pipelineOfProduct } from "./_core/stageSemantics";
import { invalidateArchivedWorkspaceCache } from "./_core/workspaceArchive";
import { promoteProspectToCrm } from "./routers/are/execution";
import { dealIsAbout } from "./services/dealProduct";
import { soldTo } from "./services/research/recipient";
import { aboutIn, dealEditPatch } from "../client/src/lib/dealEdit";
import { newOpportunityInput } from "../client/src/components/usip/NewOpportunityDialog";

const WS = 2, OTHER = 9, USER = 20;
/** Made-up: software for city treasurers, a service for clinics, and another workspace's product. */
const LEDGER = 31, AUDITS = 32, THEIRS = 39;
/** The default pipeline, and the one the audits have to themselves. */
const USUAL = 1, VISITS = 2;
const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];
const one = (t: string, id: number) => rows(t).find((r) => r.id === id);
const caller = () => appRouter.createCaller({
  user: { id: USER, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) }, socket: { remoteAddress: "127.0.0.1" } },
  res: { clearCookie: () => {}, setHeader: () => {} },
} as unknown as TrpcContext);
const day = (n: number) => new Date(Date.UTC(2026, 11, n, 12));
const stage = (id: number, pipelineId: number, key: string, over: Record<string, unknown> = {}) =>
  rows("crm_pipeline_stages").push({ id, workspaceId: WS, pipelineId, key, label: key, sortOrder: id, defaultWinProb: 20, isWon: false, isLost: false, ...over });
const deal = (id: number, over: Record<string, unknown> = {}) => rows("opportunities").push({
  id, workspaceId: WS, accountId: 80, name: `Deal ${id}`, stage: "lead_in", pipelineId: USUAL, productId: null, value: "100.00", winProb: 20, ownerUserId: USER,
  closeDate: null, wonAt: null, lostAt: null, stageEnteredAt: day(1), createdAt: day(1), updatedAt: day(1), campaignId: null, ...over,
});
const campaign = (id: number, productId: number | null, over: Record<string, unknown> = {}) =>
  rows("are_campaigns").push({ id, workspaceId: WS, name: `Campaign ${id}`, status: "paused", productId, ownerUserId: USER, archivedAt: null, opportunitiesCreated: 0, ...over });
const queued = (id: number, campaignId: number, over: Record<string, unknown> = {}) => rows("prospect_queue").push({
  id, workspaceId: WS, campaignId, personProspectId: 500, firstName: "Omar", lastName: "Finch", email: "omar@elm.example", title: "Treasurer", companyName: "Elm Trust", companyDomain: "elm.example",
  linkedOpportunityId: null, linkedContactId: null, rejectedAt: null, ...over,
});
const inSequence = (id: number, productId: number | null, who: Record<string, unknown>) => {
  rows("sequences").push({ id, workspaceId: WS, name: `Sequence ${id}`, productId });
  rows("enrollments").push({ id, workspaceId: WS, sequenceId: id, prospectId: null, contactId: null, leadId: null, status: "active", ...who });
};
const made = () => rows("opportunities").at(-1);

beforeEach(() => {
  invalidateStageIndex(WS);
  invalidateArchivedWorkspaceCache();
  h.db = makeSqlFakeDb({ roles: { [WS]: "admin" }, wsId: () => WS });
  rows("workspaces").push({ id: WS, name: "Brightwater", slug: "b", ownerUserId: USER, archivedAt: null, plan: "trial" });
  rows("workspace_settings").push({ workspaceId: WS, timezone: "UTC" });
  rows("users").push({ id: USER, name: "O", email: "o@example.com" });
  const product = (id: number, name: string, workspaceId = WS) => rows("products").push({ id, workspaceId, name, sku: name, kind: "product", active: true, category: null, listPrice: "0.00", cost: "0.00" });
  product(LEDGER, "Ledger"); product(AUDITS, "Audit visits"); product(THEIRS, "Theirs", OTHER);
  rows("crm_pipelines").push(
    { id: USUAL, workspaceId: WS, name: "Sales", isDefault: true, sortOrder: 0, productId: null },
    { id: VISITS, workspaceId: WS, name: "Visits", isDefault: false, sortOrder: 5, productId: AUDITS },
  );
  stage(11, USUAL, "lead_in"); stage(12, USUAL, "signed", { isWon: true, defaultWinProb: 100 }); stage(13, USUAL, "gone", { isLost: true });
  stage(21, VISITS, "asked", { defaultWinProb: 35 }); stage(22, VISITS, "visited", { isWon: true, defaultWinProb: 100 }); stage(23, VISITS, "gone", { isLost: true });
  rows("accounts").push({ id: 80, workspaceId: WS, name: "Westbrook Library", domain: "westbrook.example" }, { id: 81, workspaceId: WS, name: "Elm Trust", domain: "elm.example" });
  rows("contacts").push({ id: 70, workspaceId: WS, accountId: 80, firstName: "Nora", lastName: "Quill", email: "nora@westbrook.example", title: "Director", personProspectId: null });
  rows("prospects").push({ id: 500, workspaceId: WS, firstName: "Omar", lastName: "Finch", email: "omar@elm.example", emailStatus: "valid", title: "Treasurer", company: "Elm Trust", companyDomain: "elm.example", linkedContactId: null, accountId: 81 });
});

/* ── 1. What a new deal is about ─────────────────────────────────────────── */

describe("what a deal with somebody is about", () => {
  const about = (relatedType: string | null, relatedId: number | null, contactEmail?: string) => dealIsAbout(h.db, WS, { relatedType, relatedId, contactEmail });

  it("what their campaign sells, or their sequence; nothing where nothing says", async () => {
    expect(await about("prospect", 500)).toBeNull();
    inSequence(1, LEDGER, { contactId: 70 });
    expect(await about("contact", 70)).toBe(LEDGER);
    campaign(7, AUDITS); queued(1, 7);
    expect(await about("prospect", 500)).toBe(AUDITS);
  });

  it("the campaign that last wrote to them, not one that only holds them", async () => {
    campaign(7, AUDITS); campaign(8, LEDGER); queued(1, 7); queued(2, 8);
    rows("are_execution_queue").push({ id: 1, workspaceId: WS, prospectQueueId: 1, status: "sent", executedAt: day(3) }, { id: 2, workspaceId: WS, prospectQueueId: 2, status: "scheduled", executedAt: null });
    expect(await about("prospect", 500)).toBe(AUDITS);
    // Neither has written: waiting to be sent counts for nothing, so the newest they stand in.
    rows("are_execution_queue").length = 0;
    rows("are_execution_queue").push({ id: 1, workspaceId: WS, prospectQueueId: 1, status: "scheduled", executedAt: null });
    expect(await about("prospect", 500)).toBe(LEDGER);
  });

  it("a contact is the person the campaign wrote to, though the campaign knows them from People", async () => {
    Object.assign(one("contacts", 70), { personProspectId: 500 });
    campaign(7, AUDITS); queued(1, 7);
    rows("are_execution_queue").push({ id: 1, workspaceId: WS, prospectQueueId: 1, status: "sent", executedAt: day(3) });
    expect(await about("contact", 70)).toBe(AUDITS);
  });

  it("a person put in a sequence as a contact, and a contact put in one from People", async () => {
    Object.assign(one("contacts", 70), { personProspectId: 500 });
    inSequence(1, LEDGER, { contactId: 70 });
    expect(await about("prospect", 500)).toBe(LEDGER);
    inSequence(2, AUDITS, { prospectId: 500 });
    expect(await about("contact", 70)).toBe(AUDITS);
    // And so for what is written to them, which is asked about the contact alone.
    expect(await soldTo(WS, { contactId: 70 })).toBe(AUDITS);
  });

  it("somebody known only by their address", async () => {
    inSequence(1, LEDGER, { contactId: 70 });
    expect(await about(null, null, "nora@westbrook.example")).toBe(LEDGER);
    expect(await about(null, null, "nobody@away.example")).toBeNull();
  });

  it("a lookup that fails says nothing, and stops no deal", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const real = h.db.select;
    h.db.select = () => { throw new Error("gone away"); };
    expect(await dealIsAbout(h.db, WS, { relatedType: "contact", relatedId: 70 })).toBeNull();
    h.db.select = real;
    expect(quiet).toHaveBeenCalled();
    quiet.mockRestore();
  });
});

describe("where a deal starts", () => {
  it("in its product's own pipeline, and in the default one where it has none or that has no open stage", async () => {
    expect(await openingStageFor(h.db, WS, AUDITS)).toMatchObject({ pipelineId: VISITS, key: "asked" });
    for (const id of [null, undefined, LEDGER]) expect(await openingStageFor(h.db, WS, id)).toMatchObject({ pipelineId: USUAL, key: "lead_in" });
    Object.assign(one("crm_pipeline_stages", 21), { isLost: true });
    invalidateStageIndex(WS);
    expect(await openingStageFor(h.db, WS, AUDITS)).toMatchObject({ pipelineId: USUAL, key: "lead_in" });
  });
  it("of two pipelines for it, the first in the list; never another workspace's", async () => {
    rows("crm_pipelines").push({ id: 3, workspaceId: WS, name: "Visits, renewals", isDefault: false, sortOrder: 4, productId: AUDITS }, { id: 4, workspaceId: OTHER, name: "Theirs", isDefault: false, sortOrder: 0, productId: AUDITS });
    expect(await pipelineOfProduct(h.db, WS, AUDITS)).toBe(3);
  });
});

/* ── 2. Every way a deal begins ──────────────────────────────────────────── */

describe("started from a person's or a company's page", () => {
  it("about what they are being sold, in that product's pipeline; the box knows it beforehand", async () => {
    inSequence(1, AUDITS, { contactId: 70 });
    expect(await caller().opportunities.aboutWhat({ kind: "contact", id: 70 })).toEqual({ productId: AUDITS });
    await caller().opportunities.start({ person: { kind: "contact", id: 70 }, name: "Audit" });
    expect(made()).toMatchObject({ productId: AUDITS, pipelineId: VISITS, stage: "asked", winProb: 35 });
  });
  it("about what was chosen instead, or nothing in particular", async () => {
    inSequence(1, AUDITS, { contactId: 70 });
    await caller().opportunities.start({ person: { kind: "contact", id: 70 }, name: "Books", productId: LEDGER });
    expect(made()).toMatchObject({ productId: LEDGER, pipelineId: USUAL });
    await caller().opportunities.start({ person: { kind: "contact", id: 70 }, name: "Talk", productId: null });
    expect(made()).toMatchObject({ productId: null, pipelineId: USUAL });
    await caller().opportunities.start({ accountId: 80, name: "Company" });
    expect(made()).toMatchObject({ productId: null, pipelineId: USUAL });
  });
  it("another workspace's product is refused before anybody is made a contact", async () => {
    await expect(caller().opportunities.start({ person: { kind: "prospect", id: 500 }, name: "X", productId: THEIRS })).rejects.toThrow("That Product is not in this workspace.");
    expect([rows("opportunities").length, rows("contacts").length]).toEqual([0, 1]);
  });
});

describe("started from a meeting", () => {
  const meeting = () => rows("meetings").push({
    id: 1, workspaceId: WS, ownerUserId: USER, title: "Intro", status: "completed", relatedType: "contact", relatedId: 70, contactName: "Nora Quill", contactEmail: "nora@westbrook.example", company: "Westbrook Library",
    scheduledAt: day(5), createdAt: day(1), durationMin: 30, source: "manual", minutes: null, proposedTimes: null, disposition: null, meetingUrl: null,
  });
  it("about what they are being sold; the box starts on it, and another choice wins", async () => {
    meeting(); inSequence(1, AUDITS, { contactId: 70 });
    expect(await caller().meetings.beforeDeal({ id: 1 })).toMatchObject({ productId: AUDITS, company: "Westbrook Library" });
    expect(await caller().meetings.beforeDeal({ id: 99 })).toEqual({ company: null, open: [], productId: null });
    await caller().meetings.startDeal({ id: 1, name: "Audit" });
    expect(made()).toMatchObject({ productId: AUDITS, pipelineId: VISITS, stage: "asked" });
  });
  it("another choice wins, and another workspace's product is refused", async () => {
    meeting(); inSequence(1, AUDITS, { contactId: 70 });
    await expect(caller().meetings.startDeal({ id: 1, name: "X", productId: THEIRS })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(rows("opportunities")).toHaveLength(0);
    await caller().meetings.startDeal({ id: 1, name: "Books", productId: null });
    expect(made()).toMatchObject({ productId: null, pipelineId: USUAL });
  });
  it("one about a product without a pipeline of its own says so in the default one", async () => {
    meeting(); inSequence(1, LEDGER, { contactId: 70 });
    await caller().meetings.startDeal({ id: 1, name: "Books" });
    expect(made()).toMatchObject({ productId: LEDGER, pipelineId: USUAL });
  });
  it("a refused one makes nobody a contact", async () => {
    meeting(); Object.assign(one("meetings", 1), { relatedType: "prospect", relatedId: 500 });
    await expect(caller().meetings.startDeal({ id: 1, name: "X", productId: THEIRS })).rejects.toThrow("That Product is not in this workspace.");
    expect(rows("contacts")).toHaveLength(1);
  });
});

describe("made when a lead is converted", () => {
  const lead = () => {
    rows("leads").push({ id: 1, workspaceId: WS, firstName: "Dana", lastName: "Okafor", title: "Clerk", email: "dana@town.example", company: "Town Hall", status: "qualified", ownerUserId: USER, convertedAt: null });
    inSequence(1, AUDITS, { leadId: 1 });
  };
  it("about what they came in about, which the box starts on", async () => {
    lead();
    expect((await caller().leads.convertPreview({ id: 1 })).productId).toBe(AUDITS);
    await caller().leads.convert({ id: 1, accountId: null, contactId: null, createOpportunity: true });
    expect(made()).toMatchObject({ productId: AUDITS, pipelineId: VISITS, stage: "asked", winProb: 35 });
  });
  it("another choice wins; another workspace's product is refused and the lead stays one", async () => {
    lead();
    await expect(caller().leads.convert({ id: 1, accountId: null, contactId: null, createOpportunity: true, productId: THEIRS })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(one("leads", 1).status).toBe("qualified");
    await caller().leads.convert({ id: 1, accountId: null, contactId: null, createOpportunity: true, productId: null });
    expect(made()).toMatchObject({ productId: null, pipelineId: USUAL });
  });
});

describe("made by a campaign and by a proposal", () => {
  it("a campaign's is about what it sells", async () => {
    campaign(7, AUDITS); queued(1, 7);
    await promoteProspectToCrm(WS, 1, 7, { createOpportunity: true });
    expect(made()).toMatchObject({ campaignId: 7, productId: AUDITS, pipelineId: VISITS, stage: "asked", winProb: 35 });
  });
  it("joins the deal somebody started already, and makes a new one once that is closed", async () => {
    campaign(7, AUDITS); queued(1, 7);
    const first = await promoteProspectToCrm(WS, 1, 7, { createOpportunity: false });
    expect(rows("opportunities")).toHaveLength(0);
    // Started by hand, from their answer: they are on it.
    deal(300, { accountId: first!.accountId, stage: "lead_in", pipelineId: USUAL });
    rows("opportunity_contact_roles").push({ id: 1, workspaceId: WS, opportunityId: 300, contactId: first!.contactId, role: "champion" });
    const again = await promoteProspectToCrm(WS, 1, 7, { createOpportunity: true });
    expect(rows("opportunities")).toHaveLength(1);
    expect(again!.opportunityId).toBeUndefined();
    expect(one("prospect_queue", 1).linkedOpportunityId).toBe(300);
    // Known by the campaign's own link too, where nobody is on the deal.
    rows("opportunity_contact_roles").length = 0;
    await promoteProspectToCrm(WS, 1, 7, { createOpportunity: true });
    expect(rows("opportunities")).toHaveLength(1);
    one("opportunities", 300).stage = "gone";
    await promoteProspectToCrm(WS, 1, 7, { createOpportunity: true });
    expect(rows("opportunities")).toHaveLength(2);
    expect(one("prospect_queue", 1).linkedOpportunityId).not.toBe(300);
  });
  const proposal = (over: Record<string, unknown> = {}) => rows("proposals").push({
    id: 60, workspaceId: WS, title: "Yearly audit", clientName: "Westbrook Library", clientEmail: "nora@westbrook.example", contactId: null, status: "sent", shareToken: "tok",
    linkedOpportunityId: null, accountId: 80, budget: "900.00", createdBy: USER, createdAt: day(1), updatedAt: day(1), ...over,
  });
  it("an accepted proposal's is won in its product's own pipeline, whoever accepted it", async () => {
    inSequence(1, AUDITS, { contactId: 70 });
    proposal();
    await caller().proposals.acceptProposal({ id: 60 });
    expect(made()).toMatchObject({ productId: AUDITS, pipelineId: VISITS, stage: "visited" });
    h.db.rowsOf("opportunities").length = 0;
    Object.assign(one("proposals", 60), { status: "sent", acceptedAt: null, linkedOpportunityId: null });
    await caller().proposals.acceptByToken({ token: "tok", signerName: "Nora" } as any);
    expect(made()).toMatchObject({ productId: AUDITS, pipelineId: VISITS, stage: "visited" });
  });
  it("one started for a proposal still being written is about the same", async () => {
    inSequence(1, LEDGER, { contactId: 70 });
    proposal({ status: "draft" });
    await caller().proposals.createOpportunity({ proposalId: 60 });
    expect(made()).toMatchObject({ productId: LEDGER, pipelineId: USUAL, stage: "lead_in" });
  });
  it("and where nothing says, in the default one as before", async () => {
    proposal();
    await caller().proposals.acceptProposal({ id: 60 });
    expect(made()).toMatchObject({ productId: null, stage: "signed" });
  });
});

describe("made by hand on the board", () => {
  const create = (over: Record<string, unknown>) => caller().opportunities.create({ name: "New", accountId: 80, value: 1, stage: "lead_in", ...over } as any);
  it("about what was chosen; where nobody was asked, what its pipeline is for", async () => {
    await create({ productId: LEDGER, pipelineId: USUAL });
    expect(made().productId).toBe(LEDGER);
    await create({ stage: "asked", pipelineId: VISITS });
    expect(made().productId).toBe(AUDITS);
    await create({ stage: "asked", pipelineId: VISITS, productId: AUDITS });
    expect(made()).toMatchObject({ productId: AUDITS, pipelineId: VISITS, stage: "asked" });
    await create({});
    expect(made().productId).toBeNull();
    await expect(create({ productId: THEIRS })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it("about a product with its own pipeline, it goes there, whichever board it was made on", async () => {
    expect((await create({ productId: AUDITS, pipelineId: USUAL })).movedTo).toBe("Visits");
    expect(made()).toMatchObject({ productId: AUDITS, pipelineId: VISITS, stage: "asked" });
    expect((await create({ stage: "asked", pipelineId: VISITS, productId: null })).movedTo).toBe("Sales");
    expect(made()).toMatchObject({ productId: null, pipelineId: USUAL, stage: "lead_in" });
    // No stage for it there: it stays where it was made.
    Object.assign(one("crm_pipeline_stages", 22), { isWon: false });
    invalidateStageIndex(WS);
    expect((await create({ stage: "signed", productId: AUDITS, pipelineId: USUAL })).movedTo).toBeNull();
    expect(made()).toMatchObject({ productId: AUDITS, pipelineId: USUAL, stage: "signed" });
  });
});

/* ── 3. One product's deals, or all ──────────────────────────────────────── */

describe("the board shows one product's deals", () => {
  beforeEach(() => { deal(1, { productId: LEDGER, value: "100.00" }); deal(2, { productId: AUDITS, value: "20.00" }); deal(3, { value: "3.00" }); });
  const scope = { pipelineId: USUAL, productId: LEDGER };
  it("its cards, its totals and its forecast alike", async () => {
    const ids = (r: any) => (Array.isArray(r) ? r : r.items ?? r.deals ?? Object.values(r).flat()).map((d: any) => d.id).sort();
    expect(ids(await caller().opportunities.board(scope))).toEqual([1]);
    expect(ids(await caller().opportunities.board({ pipelineId: USUAL }))).toEqual([1, 2, 3]);
    expect(await caller().opportunities.boardTotals(scope)).toMatchObject([{ stage: "lead_in", count: 1, value: 100 }]);
    expect(await caller().opportunities.boardTotals({ pipelineId: USUAL })).toMatchObject([{ stage: "lead_in", count: 3, value: 123 }]);
    const open = async (s: object) => (await caller().opportunities.summary(s)).open;
    expect([await open({ pipelineId: USUAL }), await open(scope)]).toMatchObject([{ count: 3 }, { count: 1 }]);
    // Without a pipeline too.
    expect(ids(await caller().opportunities.board({ productId: AUDITS }))).toEqual([2]);
  });
  it("its alerts: none about a deal the board hides", async () => {
    for (const id of [1, 2, 3]) rows("pipeline_alerts").push({ id, workspaceId: WS, opportunityId: id, alertType: "no_activity", details: null, dismissedAt: null, snoozedUntil: null, createdAt: day(4) });
    const about = async (input?: object) => (await caller().pipelineAlerts.list(input as any)).map((a: any) => a.opportunityId).sort();
    expect([await about(), await about({ productId: LEDGER })]).toEqual([[1, 2, 3], [1]]);
    expect(read("client/src/pages/usip/Pipeline.tsx")).toContain("trpc.pipelineAlerts.list.useQuery(productId ? { productId } : undefined as any");
  });
  it("its file, which names the product", async () => {
    expect((await caller().opportunities.boardExport({ pipelineId: USUAL })).map((r: any) => [r.id, r.product])).toEqual([[3, ""], [2, "Audit visits"], [1, "Ledger"]]);
    expect((await caller().opportunities.boardExport(scope)).map((r: any) => r.id)).toEqual([1]);
  });
});

/* ── 4. Changing it ──────────────────────────────────────────────────────── */

describe("a deal that turns out to be about another product", () => {
  const say = (productId: number | null, over: Record<string, unknown> = {}) => caller().opportunities.update({ id: 1, patch: { productId, ...over } } as any);
  it("moves to that product's pipeline, and its history says why", async () => {
    deal(1);
    expect(await say(AUDITS)).toEqual({ ok: true, movedTo: "Visits" });
    expect(one("opportunities", 1)).toMatchObject({ productId: AUDITS, pipelineId: VISITS, stage: "asked" });
    expect(rows("opportunity_stage_history")).toMatchObject([{ opportunityId: 1, fromStage: "lead_in", toStage: "asked", note: 'Its product has its own pipeline: moved to "Visits"' }]);
  });
  it("from the default pipeline too where the deal doesn't name it", async () => {
    deal(1, { pipelineId: null });
    expect(await say(AUDITS)).toEqual({ ok: true, movedTo: "Visits" });
    expect(one("opportunities", 1)).toMatchObject({ pipelineId: VISITS, stage: "asked" });
  });
  it("leaves one that is for something else, for the default", async () => {
    for (const productId of [LEDGER, null]) {
      rows("opportunities").length = 0;
      deal(1, { productId: AUDITS, pipelineId: VISITS, stage: "asked" }); deal(2, { productId: AUDITS, pipelineId: VISITS, stage: "asked" });
      expect(await say(productId)).toEqual({ ok: true, movedTo: "Sales" });
      expect(one("opportunities", 1)).toMatchObject({ productId, pipelineId: USUAL, stage: "lead_in" });
      expect(one("opportunities", 2).pipelineId).toBe(VISITS);
      expect(rows("opportunity_stage_history").at(-1).note).toBe('No longer about that pipeline\'s product: moved to "Sales"');
    }
  });
  it("stays where it is when its product has no pipeline of its own, or is the one it was about", async () => {
    deal(1);
    expect(await say(LEDGER)).toEqual({ ok: true, movedTo: null });
    expect(one("opportunities", 1)).toMatchObject({ productId: LEDGER, pipelineId: USUAL, stage: "lead_in" });
    // Somebody had put an audit in the default pipeline: saving something else doesn't move it.
    Object.assign(one("opportunities", 1), { productId: AUDITS });
    expect(await say(AUDITS, { name: "Renamed" })).toEqual({ ok: true, movedTo: null });
    expect(one("opportunities", 1)).toMatchObject({ pipelineId: USUAL, name: "Renamed" });
    await caller().opportunities.update({ id: 1, patch: { name: "Again" } } as any);
    expect(one("opportunities", 1)).toMatchObject({ productId: AUDITS, pipelineId: USUAL });
  });
  it("a won one stays won; with no stage for it there, nothing is changed", async () => {
    deal(1, { stage: "signed", wonAt: day(2) });
    await say(AUDITS);
    expect(one("opportunities", 1)).toMatchObject({ stage: "visited", pipelineId: VISITS, wonAt: day(2) });
    deal(2, { stage: "signed", wonAt: day(2) });
    Object.assign(one("crm_pipeline_stages", 22), { isWon: false });
    invalidateStageIndex(WS);
    await expect(caller().opportunities.update({ id: 2, patch: { productId: AUDITS } } as any)).rejects.toThrow(/no Won stage/);
    expect(one("opportunities", 2)).toMatchObject({ productId: null, pipelineId: USUAL });
  });
  it("another workspace's product is refused", async () => {
    deal(1);
    await expect(say(THEIRS)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(one("opportunities", 1).productId).toBeNull();
  });
});

describe("a pipeline for one product", () => {
  const pipelines = () => caller().crmPipelines;
  it("is made for it", async () => {
    await pipelines().createPipeline({ name: "Books", productId: LEDGER });
    expect(rows("crm_pipelines").at(-1)).toMatchObject({ name: "Books", productId: LEDGER });
    await pipelines().createPipeline({ name: "Any" });
    expect(rows("crm_pipelines").at(-1).productId).toBeNull();
    await expect(pipelines().createPipeline({ name: "X", productId: THEIRS })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(rows("crm_pipelines")).toHaveLength(4);
  });
  it("given one later, its deals that name none are about it, and no others", async () => {
    Object.assign(one("crm_pipelines", VISITS), { productId: null });
    deal(1, { pipelineId: VISITS }); deal(2, { pipelineId: VISITS, productId: LEDGER }); deal(3);
    expect(await pipelines().renamePipeline({ id: VISITS, name: "Visits", productId: AUDITS })).toEqual({ ok: true, marked: 1 });
    expect(rows("opportunities").map((d) => d.productId)).toEqual([AUDITS, LEDGER, null]);
    // A new name alone changes neither; for any product again leaves the deals as they are.
    expect(await pipelines().renamePipeline({ id: VISITS, name: "Audits" })).toEqual({ ok: true, marked: 0 });
    expect(one("crm_pipelines", VISITS)).toMatchObject({ name: "Audits", productId: AUDITS });
    await pipelines().renamePipeline({ id: VISITS, name: "Audits", productId: null });
    expect(one("crm_pipelines", VISITS).productId).toBeNull();
    expect(rows("opportunities").map((d) => d.productId)).toEqual([AUDITS, LEDGER, null]);
  });
  it("is never the default one, either way round, nor another workspace's", async () => {
    await expect(pipelines().renamePipeline({ id: USUAL, name: "Sales", productId: LEDGER })).rejects.toThrow(/default pipeline takes every deal/);
    await expect(pipelines().setDefault({ id: VISITS })).rejects.toThrow(/for one product/);
    await expect(pipelines().renamePipeline({ id: VISITS, name: "V", productId: THEIRS })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(pipelines().renamePipeline({ id: 77, name: "V" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(pipelines().setDefault({ id: 77 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(rows("crm_pipelines").map((p) => [p.name, !!p.isDefault, p.productId])).toEqual([["Sales", true, null], ["Visits", false, AUDITS]]);
    Object.assign(one("crm_pipelines", VISITS), { productId: null });
    await pipelines().setDefault({ id: VISITS });
    expect(rows("crm_pipelines").map((p) => !!p.isDefault)).toEqual([false, true]);
  });
  it("taking in a deleted pipeline's deals, they are about its product unless they say", async () => {
    rows("crm_pipelines").push({ id: 3, workspaceId: WS, name: "Old", isDefault: false, sortOrder: 9, productId: null });
    stage(31, 3, "asked");
    deal(1, { pipelineId: 3, stage: "asked" }); deal(2, { pipelineId: 3, stage: "asked", productId: LEDGER });
    await pipelines().deletePipeline({ id: 3, moveToPipelineId: VISITS });
    expect(rows("opportunities").map((d) => [d.pipelineId, d.productId])).toEqual([[VISITS, AUDITS], [VISITS, LEDGER]]);
  });
});

describe("a product given its own pipeline after it had deals", () => {
  beforeEach(() => {
    rows("crm_pipelines").push({ id: 3, workspaceId: WS, name: "Visits, renewals", isDefault: false, sortOrder: 9, productId: AUDITS }, { id: 4, workspaceId: WS, name: "Partners", isDefault: false, sortOrder: 7, productId: null });
    stage(31, 3, "asked"); stage(41, 4, "asked"); stage(42, 4, "signed", { isWon: true });
    deal(1, { productId: AUDITS }); deal(2, { productId: AUDITS, pipelineId: null }); deal(3, { productId: AUDITS, pipelineId: 4, stage: "asked" }); deal(4, { productId: AUDITS, pipelineId: 3, stage: "asked" });
    deal(5, { productId: LEDGER }); deal(6, { pipelineId: 4, stage: "asked" }); deal(7, { productId: AUDITS, pipelineId: VISITS, stage: "asked" });
  });
  it("its board says where the others are", async () => {
    expect(await caller().opportunities.elsewhere({ pipelineId: VISITS, productId: AUDITS })).toEqual([
      { id: USUAL, name: "Sales", forIt: false, deals: 2 }, { id: 4, name: "Partners", forIt: false, deals: 1 }, { id: 3, name: "Visits, renewals", forIt: true, deals: 1 },
    ]);
    expect(await caller().opportunities.elsewhere({ pipelineId: USUAL, productId: LEDGER })).toEqual([]);
  });
  it("and brings them over: each to the same kind of stage, none that is about something else or already in one of its own", async () => {
    Object.assign(one("opportunities", 3), { stage: "signed", wonAt: day(2) });
    expect(await caller().crmPipelines.gatherDeals({ id: VISITS })).toEqual({ moved: 3 });
    expect(rows("opportunities").map((d) => [d.id, d.pipelineId, d.stage])).toEqual([[1, VISITS, "asked"], [2, VISITS, "asked"], [3, VISITS, "visited"], [4, 3, "asked"], [5, USUAL, "lead_in"], [6, 4, "asked"], [7, VISITS, "asked"]]);
    expect(rows("opportunity_stage_history")[0].note).toBe('Its product has its own pipeline: moved to "Visits"');
    expect(await caller().crmPipelines.gatherDeals({ id: VISITS })).toEqual({ moved: 0 });
  });
  it("only into a pipeline that is for one product, and only by an admin", async () => {
    await expect(caller().crmPipelines.gatherDeals({ id: USUAL })).rejects.toThrow(/for any product/);
    await expect(caller().crmPipelines.gatherDeals({ id: 77 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    const before = JSON.stringify(rows("opportunities"));
    const was = h.db; h.db = makeSqlFakeDb({ roles: { [WS]: "rep" }, wsId: () => WS });
    await expect(caller().crmPipelines.gatherDeals({ id: VISITS })).rejects.toMatchObject({ code: "FORBIDDEN" });
    h.db = was;
    expect(JSON.stringify(rows("opportunities"))).toBe(before);
  });
  it("the board shows both, the button to admins", () => {
    const page = read("client/src/pages/usip/Pipeline.tsx");
    expect(page).toContain("{pipelineId && productId && <DealsElsewhere pipelineId={pipelineId} productId={productId}");
    expect(page).toContain("{own && isAdmin && movable > 0 && (");
  });
});

/* ── 5. Deleting a product ───────────────────────────────────────────────── */

describe("deleting a product", () => {
  it("waits for its deals, and says where they are", async () => {
    deal(1, { productId: LEDGER });
    await expect(caller().products.delete({ id: LEDGER })).rejects.toThrow(/^A deal is about this product.*that deal first: Pipeline shows it/);
    deal(2, { productId: LEDGER });
    await expect(caller().products.delete({ id: LEDGER })).rejects.toThrow(/^2 deals are about this product/);
    expect(one("products", LEDGER)).toBeTruthy();
  });
  it("leaves its pipeline, for any product; another's alone", async () => {
    rows("crm_pipelines").push({ id: 3, workspaceId: WS, name: "Books", isDefault: false, sortOrder: 9, productId: LEDGER });
    deal(1, { productId: LEDGER, workspaceId: OTHER });
    await caller().products.delete({ id: LEDGER });
    expect(one("products", LEDGER)).toBeUndefined();
    expect(rows("crm_pipelines").map((p) => p.productId)).toEqual([null, AUDITS, null]);
  });
});

/* ── The screens ─────────────────────────────────────────────────────────── */

describe("the boxes and the board", () => {
  const box = (over: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(over)) f.set(k, v); return f; };
  it("tells 'not known yet' from 'nothing in particular'", () => {
    expect([aboutIn(box({})), aboutIn(box({ productId: "" })), aboutIn(box({ productId: "none" })), aboutIn(box({ productId: "31" }))]).toEqual([undefined, undefined, null, 31]);
    const was = { name: "D", value: null, nextStep: null, ownerUserId: 2, productId: 31 };
    expect(dealEditPatch(box({ name: "D", productId: "31" }), was)).toEqual({});
    expect(dealEditPatch(box({ name: "D" }), was)).toEqual({});
    expect(dealEditPatch(box({ name: "D", productId: "none" }), was)).toEqual({ productId: null });
    expect(dealEditPatch(box({ name: "D", productId: "none" }), { ...was, productId: undefined })).toEqual({});
    expect(dealEditPatch(box({ name: "D", productId: "32" }), was)).toEqual({ productId: 32 });
  });
  it("the New deal box says where the deal went, when that is another board", () => {
    expect(read("client/src/components/usip/NewOpportunityDialog.tsx")).toContain("toast.success(r.movedTo ? `Deal created in ${r.movedTo}` : \"Deal created\"");
  });
  it("the New opportunity box sends the product it shows", () => {
    const sent: any = newOpportunityInput(box({ name: "D", accountId: "80", stage: "lead_in", productId: "31" }) as any, USUAL);
    expect(sent.input).toMatchObject({ productId: 31, pipelineId: USUAL });
  });
  it("the board obeys the switch everywhere it asks, and opens the product's own pipeline", () => {
    const page = read("client/src/pages/usip/Pipeline.tsx");
    expect(page).toContain('<Shell title="Pipeline" byProduct>');
    expect(page).toContain("<ProductSwitchHere />");
    expect(page).toContain("({ ownerUserId, pipelineId, closeRange, productId }), [ownerUserId, pipelineId, closeRange, productId]");
    expect(page).toContain("selectedPipelineId ?? ownPipelineId ?? defaultPipelineId");
    expect(page).toContain('actionLabel="Show every product"');
  });
  it("every box that makes or edits a deal asks what it is about", () => {
    for (const f of ["StartDealDialog", "EditDealDialog", "NewOpportunityDialog"]) expect(read(`client/src/components/usip/${f}.tsx`)).toContain("<DealProductField suggested={");
    const convert = read("client/src/components/usip/ConvertLeadDialog.tsx");
    expect(convert).toContain("setAbout(d.productId);");
    expect(convert).toContain("productId: withDeal ? about : undefined,");
    expect(read("client/src/pages/usip/OpportunityDetail.tsx")).toContain("href={`/products/${o.productId}`}");
  });
  it("Settings offers no product for the default pipeline, and a product's pipeline no 'Set as default'", () => {
    const page = read("client/src/pages/usip/SettingsPipelines.tsx");
    expect(page).toContain("{!detail.pipeline.isDefault && !detail.pipeline.productId && (");
    expect(page).toMatch(/\{!detail\.pipeline\.isDefault && \(\s*<ProductField id="pipeline-product"/);
    expect(page).toContain("productId: moved ? product : undefined");
  });
});
