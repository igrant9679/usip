/**
 * What each product has brought (owner, 2027-01-01: results per product).
 *
 *   1. people: written to, answered, interested, booked, as the campaign's own page counts
 *   2. deals about it, open and won
 *   3. nothing of another workspace's, and nothing that names no product
 *   4. both pages read the one answer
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

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { invalidateStageIndex } from "./_core/stageSemantics";
import { getRevenueFunnel } from "./services/performanceMetrics";
import { share } from "../client/src/components/usip/ProductResults";

const WS = 2, OTHER = 9, USER = 20;
/** Made-up: software for city treasurers, and a service for clinics. */
const LEDGER = 31, AUDITS = 32;
const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const put = (t: string, ...r: Array<Record<string, unknown>>) => h.db.rowsOf(t).push(...r);
const day = (n: number) => new Date(Date.UTC(2026, 11, n, 12));
let next = 1;
const results = () => appRouter.createCaller({
  user: { id: USER, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) }, socket: { remoteAddress: "127.0.0.1" } },
  res: { clearCookie: () => {}, setHeader: () => {} },
} as unknown as TrpcContext).products.results();
const of = async (productId: number) => (await results()).find((r) => r.productId === productId);

const campaign = (id: number, productId: number | null, workspaceId = WS) => put("are_campaigns", { id, workspaceId, name: `Campaign ${id}`, productId, archivedAt: null });
const sequence = (id: number, productId: number | null, over: Record<string, unknown> = {}) => put("sequences", { id, workspaceId: WS, name: `Sequence ${id}`, productId, isTemplate: false, ...over });
/** A campaign's email to somebody. */
const wrote = (campaignId: number, person: number, status = "sent", workspaceId = WS) => put("are_execution_queue", { id: next++, workspaceId, campaignId, prospectQueueId: person, status, executedAt: day(2) });
const signal = (campaignId: number, person: number, signalType: string, workspaceId = WS) => put("are_signal_log", { id: next++, workspaceId, campaignId, prospectQueueId: person, signalType, processedAt: day(3) });
const reply = (over: Record<string, unknown>) => put("email_replies", { id: next++, workspaceId: WS, draftId: null, campaignId: null, answersLogId: null, prospectQueueId: null, copyOf: null, meetingId: null, replyClass: null, ...over });
/** A sequence's email to somebody. */
const mailed = (id: number, sequenceId: number, person: number, over: Record<string, unknown> = {}) => put("email_drafts", { id, workspaceId: WS, sequenceId, enrollmentId: person, stepIndex: 0, status: "sent", sentAt: day(2), ...over });
const deal = (id: number, productId: number | null, over: Record<string, unknown> = {}) => put("opportunities", {
  id, workspaceId: WS, name: `Deal ${id}`, stage: "open", pipelineId: 1, productId, value: "100.00", winProb: 20, ownerUserId: USER, closeDate: null, wonAt: null, lostAt: null, stageEnteredAt: day(1), createdAt: day(1), updatedAt: day(1), forecastCategory: null, ...over,
});

beforeEach(() => {
  next = 1;
  invalidateStageIndex(WS);
  h.db = makeSqlFakeDb({ roles: { [WS]: "rep" }, wsId: () => WS });
  put("workspaces", { id: WS, name: "Brightwater", slug: "b", ownerUserId: USER, archivedAt: null, plan: "trial" });
  put("crm_pipelines", { id: 1, workspaceId: WS, name: "Sales", isDefault: true, sortOrder: 0, productId: null });
  const stage = (id: number, key: string, over = {}) => put("crm_pipeline_stages", { id, workspaceId: WS, pipelineId: 1, key, label: key, sortOrder: id, defaultWinProb: 20, isWon: false, isLost: false, ...over });
  stage(1, "open"); stage(2, "signed", { isWon: true }); stage(3, "gone", { isLost: true });
});

describe("people, from its campaigns", () => {
  it("each once in a campaign, however many emails; only what was sent", async () => {
    campaign(7, LEDGER); campaign(8, LEDGER);
    wrote(7, 1); wrote(7, 1); wrote(7, 2); wrote(7, 3, "scheduled"); wrote(8, 4);
    expect(await of(LEDGER)).toEqual({ productId: LEDGER, written: 3, answered: 0, interested: 0, booked: 0, open: { count: 0, value: 0 }, won: { count: 0, value: 0 } });
  });

  it("who answered, in any way, was interested, or booked; an away note is no answer", async () => {
    campaign(7, LEDGER);
    for (const person of [1, 2, 3, 4, 5]) wrote(7, person);
    signal(7, 1, "email_reply"); signal(7, 1, "email_reply"); reply({ campaignId: 7, prospectQueueId: 1, replyClass: "willing_to_meet" });
    signal(7, 2, "linkedin_reply"); signal(7, 3, "sms_reply");
    signal(7, 4, "email_reply"); reply({ campaignId: 7, prospectQueueId: 4, replyClass: "out_of_office" });
    signal(7, 5, "email_open"); signal(7, 5, "meeting_booked"); signal(7, 1, "meeting_booked");
    expect(await of(LEDGER)).toMatchObject({ written: 5, answered: 3, interested: 1, booked: 2 });
  });

  it("the second copy of one email is not an interested person, and one without the signal still answered", async () => {
    campaign(7, LEDGER); wrote(7, 1); wrote(7, 2);
    reply({ campaignId: 7, prospectQueueId: 1, replyClass: "willing_to_meet", copyOf: 99 });
    expect(await of(LEDGER)).toMatchObject({ answered: 0, interested: 0 });
    reply({ campaignId: 7, prospectQueueId: 2, replyClass: "willing_to_meet" });
    expect(await of(LEDGER)).toMatchObject({ answered: 1, interested: 1 });
  });

  it("the same numbers as the campaign's own page", async () => {
    campaign(7, LEDGER); campaign(8, AUDITS);
    for (const person of [1, 2, 3]) wrote(7, person);
    wrote(8, 9); signal(8, 9, "email_reply");
    signal(7, 1, "email_reply"); signal(7, 2, "meeting_booked");
    signal(7, 3, "email_reply"); reply({ campaignId: 7, prospectQueueId: 3, replyClass: "out_of_office" });
    const page = Object.fromEntries((await getRevenueFunnel(WS, { campaignId: 7 })).stages.map((s) => [s.key, s.value]));
    const its = (await of(LEDGER))!;
    expect([its.written, its.answered, its.booked]).toEqual([page.contacted, page.replied, page.meetings]);
    expect([its.written, its.answered, its.booked]).toEqual([3, 1, 1]);
  });
});

describe("people, from its sequences", () => {
  it("each once in a sequence; answers to its emails, and meetings either way they were booked", async () => {
    sequence(4, AUDITS);
    mailed(1, 4, 11); mailed(2, 4, 11); mailed(3, 4, 12); mailed(4, 4, 13); mailed(5, 4, 14, { status: "pending_review" });
    reply({ draftId: 1, replyClass: "willing_to_meet", meetingId: 5 }); reply({ draftId: 2, replyClass: "question" });
    reply({ draftId: 3, replyClass: "out_of_office" }); reply({ draftId: 4, replyClass: "bounce" });
    put("enrollments", { id: 11, workspaceId: WS, sequenceId: 4, exitReason: "replied" }, { id: 12, workspaceId: WS, sequenceId: 4, exitReason: "booked_meeting" }, { id: 13, workspaceId: WS, sequenceId: 4, exitReason: null });
    expect(await of(AUDITS)).toMatchObject({ written: 3, answered: 1, interested: 1, booked: 2 });
  });
  it("added to its campaigns'; an example sequence counts for nothing", async () => {
    campaign(7, AUDITS); wrote(7, 1); signal(7, 1, "email_reply");
    sequence(4, AUDITS); mailed(1, 4, 11); reply({ draftId: 1 });
    sequence(5, AUDITS, { isTemplate: true }); mailed(2, 5, 12);
    expect(await of(AUDITS)).toMatchObject({ written: 2, answered: 2 });
  });
});

describe("deals", () => {
  it("about it: open and won, with their value", async () => {
    deal(1, LEDGER, { value: "250.50" }); deal(2, LEDGER); deal(3, LEDGER, { stage: "signed", value: "900", wonAt: day(5) }); deal(4, LEDGER, { stage: "gone", lostAt: day(5) }); deal(5, AUDITS); deal(6, null);
    expect(await of(LEDGER)).toMatchObject({ written: 0, open: { count: 2, value: 350.5 }, won: { count: 1, value: 900 } });
    expect((await results()).map((r) => r.productId).sort()).toEqual([LEDGER, AUDITS]);
  });
});

describe("whose", () => {
  it("nothing of another workspace's, and nothing of a campaign that names no product", async () => {
    campaign(7, LEDGER); wrote(7, 1);
    // Rows that point at this campaign from elsewhere.
    wrote(7, 2, "sent", OTHER); signal(7, 2, "email_reply", OTHER); reply({ workspaceId: OTHER, campaignId: 7, prospectQueueId: 2, replyClass: "willing_to_meet" });
    campaign(8, null); wrote(8, 3); campaign(9, 77, OTHER);
    expect(await results()).toMatchObject([{ productId: LEDGER, written: 1, answered: 0, interested: 0 }]);
  });
  it("no product named anywhere: nothing, and nothing asked", async () => {
    campaign(8, null); wrote(8, 3); sequence(4, null);
    expect(await results()).toEqual([]);
  });
});

describe("the two pages", () => {
  it("a share of those written to, where there is one to give", () => {
    expect([share(1, 4), share(0, 4), share(3, 0), share(1, 400), share(2, 3)]).toEqual(["25%", null, null, "under 1%", "67%"]);
  });
  it("read the one answer, and a deal that is made or changed refreshes it", () => {
    const card = read("client/src/components/usip/ProductResults.tsx");
    expect(card.match(/trpc\.products\.results\.useQuery\(\)/g)).toHaveLength(2);
    expect(read("client/src/pages/usip/ProductDetail.tsx")).toContain("<WhatItBrought productId={p.id} />");
    expect(read("client/src/pages/usip/Products.tsx")).toContain("<ProductsCompared products={rows} />");
    expect(read("client/src/lib/crmCache.ts")).toContain("utils.products.results.invalidate(),");
  });
});
