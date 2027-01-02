/**
 * What to do in the stage a deal is in (owner, 2027-01-01).
 *
 *   1. the steps as they are kept: tidy, once each, never cut off in silence
 *   2. a deal's guide: its own pipeline's stage, what is done, where it goes next
 *   3. ticking: the stage it is in now, a step that still stands, this workspace's deal
 *   4. the board's count, a stage's new key, a copied pipeline, a deleted deal
 *   5. writing them: an admin's, the suggestions only where a stage has none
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

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { invalidateStageIndex } from "./_core/stageSemantics";
import { cleanSteps, MAX_GOAL, MAX_STEP, MAX_STEPS, storedSteps, stepsProblem, SUGGESTED_GUIDE, typedSteps } from "@shared/stageGuide";

const WS = 2, OTHER = 9, USER = 20;
const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const put = (t: string, ...r: Array<Record<string, unknown>>) => h.db.rowsOf(t).push(...r);
const call = () => appRouter.createCaller({
  user: { id: USER, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) }, socket: { remoteAddress: "127.0.0.1" } },
  res: { clearCookie: () => {}, setHeader: () => {} },
} as unknown as TrpcContext);
const guide = (id = 1) => call().opportunities.guide({ id });
const tick = (step: string, over: Record<string, unknown> = {}) => call().opportunities.markStep({ id: 1, stage: "open", step, done: true, ...over } as any);
const marks = () => h.db.rowsOf("deal_stage_steps") as any[];
const mark = (opportunityId: number, step: string, over: Record<string, unknown> = {}) => put("deal_stage_steps", { id: 500 + marks().length, workspaceId: WS, opportunityId, stage: "open", step, doneByUserId: USER, doneAt: new Date("2027-01-01T12:00:00Z"), ...over });
const stageRow = (key: string, pipelineId = 1) => h.db.rowsOf("crm_pipeline_stages").find((s: any) => s.key === key && s.pipelineId === pipelineId);
const deal = (id: number, over: Record<string, unknown> = {}) => put("opportunities", {
  id, workspaceId: WS, accountId: 70, name: `Deal ${id}`, stage: "open", pipelineId: 1, productId: null, value: "100.00", winProb: 20, ownerUserId: USER, closeDate: null, wonAt: null, lostAt: null, stageEnteredAt: new Date(), createdAt: new Date(), updatedAt: new Date(), ...over,
});

function setUp(role = "admin") {
  invalidateStageIndex(WS);
  h.db = makeSqlFakeDb({ roles: { [WS]: role as any }, wsId: () => WS });
  put("workspaces", { id: WS, name: "Brightwater", slug: "b", ownerUserId: USER, archivedAt: null, plan: "trial" });
  put("users", { id: USER, name: "Ola Nord" });
  put("accounts", { id: 70, workspaceId: WS, name: "Lakeside Clinic" });
  put("crm_pipelines", { id: 1, workspaceId: WS, name: "Sales", isDefault: true, sortOrder: 0, productId: null }, { id: 2, workspaceId: WS, name: "Visits", isDefault: false, sortOrder: 1, productId: null });
  const stage = (id: number, pipelineId: number, key: string, sortOrder: number, over: Record<string, unknown> = {}) =>
    put("crm_pipeline_stages", { id, workspaceId: WS, pipelineId, key, label: key[0].toUpperCase() + key.slice(1), sortOrder, defaultWinProb: 20, isWon: false, isLost: false, goal: null, steps: null, ...over });
  stage(1, 1, "open", 1, { goal: " See whether it fits. ", steps: ["Ask what they do today", "Agree on a next call"] });
  stage(2, 1, "gone", 2, { isLost: true }); stage(3, 1, "signed", 3, { isWon: true, steps: ["Thank them"] }); stage(4, 1, "idle", 9);
  stage(5, 2, "open", 1, { steps: JSON.stringify(["Book the visit"]) }); stage(6, 2, "signed", 2, { isWon: true });
  deal(1);
}
beforeEach(() => setUp());

describe("the steps as they are kept", () => {
  it("tidy, each once, whatever the capitals; a pasted list without its bullets", () => {
    expect(typedSteps("- Ask who decides\n\n2. Show  it \n3) show IT\n• Agree a date\r\n  \n2024 figures")).toEqual(["Ask who decides", "Show it", "Agree a date", "2024 figures"]);
    expect(cleanSteps(["a", 4, null, " ", "x".repeat(300)])).toEqual(["a", "x".repeat(MAX_STEP)]);
    expect(cleanSteps(Array.from({ length: 14 }, (_, i) => `step ${i}`))).toHaveLength(MAX_STEPS);
  });
  it("the column as it comes: a list, its text, or nothing", () => {
    expect([storedSteps(["a"]), storedSteps('["a","b"]'), storedSteps(null), storedSteps("{"), storedSteps({})]).toEqual([["a"], ["a", "b"], [], [], []]);
  });
  it("too many or too long is said, not cut", () => {
    expect(stepsProblem(Array.from({ length: 11 }, (_, i) => `step ${i}`).join("\n"))).toBe("Keep it to 10 steps: there are 11.");
    expect(stepsProblem(`fine\n${"x".repeat(201)}`)).toBe("Step 2 is too long: keep it under 200 characters.");
    expect(stepsProblem(Array.from({ length: 10 }, () => "x".repeat(200)).join("\n\n"))).toBeNull();
  });
  it("our suggestions can be kept as they are", () => {
    for (const [key, g] of Object.entries(SUGGESTED_GUIDE)) {
      expect(cleanSteps(g.steps), key).toEqual(g.steps);
      expect(g.goal.length, key).toBeLessThanOrEqual(MAX_GOAL);
    }
  });
});

describe("a deal's guide", () => {
  it("its stage's goal and steps, what is done and by whom, and where it goes next", async () => {
    mark(1, "ask what they do today");
    expect(await guide()).toEqual({
      stage: "open", label: "Open", goal: "See whether it fits.",
      steps: [{ step: "Ask what they do today", done: { at: new Date("2027-01-01T12:00:00Z"), by: "Ola Nord" } }, { step: "Agree on a next call", done: null }],
      next: { key: "signed", label: "Signed" },
    });
  });
  it("of its own pipeline, and the default one where it names none", async () => {
    deal(2, { pipelineId: 2 }); deal(3, { pipelineId: null });
    expect((await guide(2))!.steps).toEqual([{ step: "Book the visit", done: null }]);
    expect((await guide(3))!.steps).toHaveLength(2);
  });
  it("only what was done here: not on another deal, in another stage or under another workspace", async () => {
    mark(2, "Agree on a next call"); mark(1, "Agree on a next call", { stage: "idle" }); mark(1, "Agree on a next call", { workspaceId: OTHER });
    expect((await guide())!.steps.map((s) => s.done)).toEqual([null, null]);
  });
  it("a won or lost deal goes nowhere next, and the last stage has none", async () => {
    deal(2, { stage: "signed" }); deal(3, { stage: "gone" }); deal(4, { stage: "idle" });
    expect([(await guide(2))!.next, (await guide(3))!.next, (await guide(4))!.next]).toEqual([null, null, null]);
    expect((await guide(2))!.steps).toHaveLength(1);
  });
  it("none for another workspace's deal, or one in a stage its pipeline no longer has", async () => {
    deal(2, { workspaceId: OTHER }); deal(3, { stage: "old_one" });
    expect([await guide(2), await guide(3), await guide(99)]).toEqual([null, null, null]);
  });
});

describe("ticking a step", () => {
  it("keeps who did it, and can be taken back", async () => {
    await tick("Agree on a next call");
    expect(marks()).toMatchObject([{ workspaceId: WS, opportunityId: 1, stage: "open", step: "Agree on a next call", doneByUserId: USER }]);
    mark(2, "Agree on a next call"); mark(1, "Ask what they do today"); mark(1, "Agree on a next call", { stage: "idle" });
    await tick("Agree on a next call", { done: false });
    expect(marks().map((m) => [m.opportunityId, m.stage, m.step])).toEqual([[2, "open", "Agree on a next call"], [1, "open", "Ask what they do today"], [1, "idle", "Agree on a next call"]]);
  });
  it("a second press is no error", () => {
    expect(read("server/services/stageGuide.ts")).toContain("doneByUserId: userId })\n      .onDuplicateKeyUpdate({ set: { step } });");
  });
  it("not in a stage the deal has left, nor a step that was reworded, and it says so", async () => {
    await expect(tick("Thank them", { stage: "signed" })).rejects.toThrow("Somebody moved this deal to Open.");
    await expect(tick("Send the contract")).rejects.toThrow("An admin changed this stage's steps.");
    expect(marks()).toHaveLength(0);
  });
  it("not on another workspace's deal", async () => {
    deal(2, { workspaceId: OTHER });
    await expect(tick("Agree on a next call", { id: 2 })).rejects.toThrow("no longer exists");
  });
});

describe("the board", () => {
  it("how many of its stage's steps each deal has done; nothing where there are none", async () => {
    deal(2); deal(3, { stage: "idle" }); deal(4, { stage: "signed" });
    mark(1, "Ask what they do today"); mark(1, "Agree on a next call"); mark(1, "Thank them", { stage: "signed" });
    mark(2, "A step since reworded"); mark(2, "Ask what they do today", { stage: "idle" }); mark(2, "Agree on a next call"); mark(4, "Agree on a next call");
    const board = await call().opportunities.board({ pipelineId: 1 });
    expect(Object.fromEntries(board.map((d) => [d.id, d.steps]))).toEqual({ 1: { done: 2, of: 2 }, 2: { done: 1, of: 2 }, 3: null, 4: { done: 0, of: 1 } });
  });
  it("another workspace's ticks don't count", async () => {
    mark(1, "Agree on a next call", { workspaceId: OTHER });
    expect((await call().opportunities.board({ pipelineId: 1 }))[0].steps).toEqual({ done: 0, of: 2 });
  });
});

describe("what follows the pipeline and the deal", () => {
  it("a stage's new key takes the steps done there with it, in that pipeline only", async () => {
    deal(2, { pipelineId: 2 }); deal(3, { stage: "signed" });
    mark(1, "Agree on a next call"); mark(2, "Book the visit"); mark(3, "Agree on a next call"); mark(1, "Something else", { stage: "first" });
    await call().crmPipelines.updateStage({ id: 1, patch: { key: "first" } });
    expect(marks().map((m) => [m.opportunityId, m.stage, m.step])).toEqual([[1, "first", "Agree on a next call"], [2, "open", "Book the visit"], [3, "first", "Agree on a next call"]]);
    expect((await guide())!.steps.map((s) => !!s.done)).toEqual([false, true]);
  });
  it("a copied pipeline has its steps", async () => {
    const { id } = await call().crmPipelines.createPipeline({ name: "Renewals", cloneFromPipelineId: 2 });
    expect(stageRow("open", id)).toMatchObject({ steps: ["Book the visit"] });
    const copy = await call().crmPipelines.createPipeline({ name: "Copy", cloneFromPipelineId: 1 });
    expect(stageRow("open", copy.id)).toMatchObject({ goal: " See whether it fits. ", steps: ["Ask what they do today", "Agree on a next call"] });
  });
  it("a deleted deal's go with it, and no other's", async () => {
    deal(2); mark(1, "Agree on a next call"); mark(2, "Agree on a next call");
    await call().opportunities.delete({ id: 1 });
    expect(marks().map((m) => m.opportunityId)).toEqual([2]);
  });
});

describe("writing them", () => {
  it("as typed, tidied; an empty goal is none; other changes leave them", async () => {
    await call().crmPipelines.updateStage({ id: 4, patch: { goal: "  Wait ", steps: [" Call  them ", "call them", ""] } });
    expect(stageRow("idle")).toMatchObject({ goal: "Wait", steps: ["Call them"] });
    await call().crmPipelines.updateStage({ id: 4, patch: { label: "Parked" } });
    expect(stageRow("idle")).toMatchObject({ label: "Parked", goal: "Wait", steps: ["Call them"] });
    await call().crmPipelines.updateStage({ id: 4, patch: { goal: " ", steps: [] } });
    expect(stageRow("idle")).toMatchObject({ goal: null, steps: [] });
  });
  it("our suggestions, only where a stage has none of its own, in that pipeline", async () => {
    put("crm_pipeline_stages",
      { id: 10, workspaceId: WS, pipelineId: 2, key: "discovery", label: "First look", sortOrder: 0, goal: null, steps: null },
      { id: 11, workspaceId: WS, pipelineId: 2, key: "proposal", label: "Proposal", sortOrder: 1, goal: "Ours", steps: null },
      { id: 12, workspaceId: WS, pipelineId: 2, key: "negotiation", label: "N", sortOrder: 1, goal: null, steps: ["Ours"] },
      { id: 13, workspaceId: WS, pipelineId: 1, key: "discovery", label: "Elsewhere", sortOrder: 1, goal: null, steps: null });
    expect(await call().crmPipelines.suggestSteps({ pipelineId: 2 })).toEqual({ filled: 1 });
    expect(stageRow("discovery", 2)).toMatchObject(SUGGESTED_GUIDE.discovery);
    expect(stageRow("proposal", 2)).toMatchObject({ goal: "Ours", steps: null });
    expect(stageRow("negotiation", 2)).toMatchObject({ goal: null, steps: ["Ours"] });
    expect(stageRow("discovery", 1)).toMatchObject({ goal: null, steps: null });
  });
  it("an admin's; a rep ticks", async () => {
    setUp("rep");
    await expect(call().crmPipelines.updateStage({ id: 1, patch: { steps: [] } })).rejects.toThrow();
    await expect(call().crmPipelines.suggestSteps({ pipelineId: 1 })).rejects.toThrow();
    await tick("Agree on a next call");
    expect(marks()).toHaveLength(1);
    setUp("none_of_ours");
    await expect(tick("Agree on a next call")).rejects.toThrow();
    expect(marks()).toHaveLength(0);
  });
});

describe("the pages", () => {
  it("the deal's page moves it by its own stage move; the board and the settings use the same parts", () => {
    expect(read("client/src/pages/usip/OpportunityDetail.tsx")).toContain("<StageGuideCard dealId={o.id} moving={setStage.isPending} onMove={(stage) => setStage.mutate({ id: o.id, stage })} />");
    expect(read("client/src/pages/usip/Pipeline.tsx")).toContain("<StepsDone steps={opp.steps} />");
    const settings = read("client/src/pages/usip/SettingsPipelines.tsx");
    expect(settings).toContain("onSave={(patch) => saveGuide.mutate({ id: guideOf.id, patch })}");
    expect(settings).toContain("!stages.some(guided) && stages.some((s) => SUGGESTED_GUIDE[s.key])");
  });
  it("nothing at all where a stage has neither a goal nor steps", () => {
    expect(read("client/src/components/usip/StageGuide.tsx")).toContain("if (!guide || (!guide.goal && !guide.steps.length)) return null;");
  });
});
