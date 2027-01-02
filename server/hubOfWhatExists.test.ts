/**
 * The hub counts the campaigns there are (owner, 2027-01-02).
 *
 * Deleting a campaign keeps its people, sent steps and signals as their
 * history, so the workspace's funnel went on counting them: eight replies and
 * five meetings of sample campaigns deleted months before. And a paused
 * campaign kept the counts it had when the engine last ran it, so the lists
 * said six replies where the campaigns' own pages would have said one.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, said: {} as Record<string, unknown> };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./_core/llm", async (a) => ({
  ...(await a<typeof import("./_core/llm")>()),
  invokeLLM: async () => ({ choices: [{ message: { content: JSON.stringify(h.said) } }] }),
}));
vi.mock("./routers/are/notify", async (a) => ({ ...(await a<typeof import("./routers/are/notify")>()), areNotify: async () => {} }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { processSignal } from "./routers/are/execution";
import { campaignIdsOf, recountRestingCampaigns } from "./services/are/campaignCounters";
import { getAreHubFunnelTotals, getRevenueFunnel, getSourceYieldStats } from "./services/performanceMetrics";

const WS = 2, OTHER = 4, ARCHIVED = 5;
const KEPT = 7, FILED = 8, GONE = 99;
const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];
const campaign = (id: number) => rows("are_campaigns").find((c) => c.id === id);
let next = 1;
/** Somebody found, written to, who answered, met and has a won deal, all in one campaign. */
const everything = (campaignId: number, workspaceId = WS) => {
  const id = next++;
  rows("prospect_queue").push({ id, workspaceId, campaignId, firstName: "Ada", email: `p${id}@example.org`, sequenceStatus: "replied", enrichmentStatus: "complete", sourceType: "apollo", linkedOpportunityId: 500 + id, createdAt: new Date() });
  rows("are_execution_queue").push({ id, workspaceId, campaignId, prospectQueueId: id, status: "sent", executedAt: new Date() });
  for (const signalType of ["email_reply", "meeting_booked"]) rows("are_signal_log").push({ id: id * 10 + (signalType === "email_reply" ? 0 : 1), workspaceId, campaignId, prospectQueueId: id, signalType, sentiment: "positive", processedAt: new Date() });
  rows("opportunities").push({ id: 500 + id, workspaceId, stage: "won" });
  return id;
};
const reply = (prospectQueueId: number, campaignId: number, over: Record<string, unknown> = {}) =>
  rows("email_replies").push({ id: 900 + rows("email_replies").length, workspaceId: WS, campaignId, prospectQueueId, draftId: null, subject: "Re: Hello", replyClass: "not_interested", saysLeft: false, copyOf: null, receivedAt: new Date(), ...over });
const bands = async (campaignId?: number) =>
  Object.fromEntries((await getRevenueFunnel(WS, { campaignId })).stages.map((s) => [s.key, s.value]));

beforeEach(() => {
  h.db = makeSqlFakeDb({ realMembers: true });
  h.said = { sentiment: "neutral", reason: "", recommendedAction: "no_action", urgency: "low" };
  next = 1;
  rows("workspaces").push({ id: WS, archivedAt: null }, { id: OTHER, archivedAt: null }, { id: ARCHIVED, archivedAt: new Date() });
  rows("are_campaigns").push(
    { id: KEPT, workspaceId: WS, name: "Autumn", status: "paused", prospectsReplied: 6 },
    { id: FILED, workspaceId: WS, name: "Last year's", status: "completed", archivedAt: new Date(), prospectsReplied: 0 },
    { id: 20, workspaceId: OTHER, name: "Theirs", status: "paused", prospectsReplied: 3 },
  );
});

describe("the funnel over the whole workspace", () => {
  const one = { sourced: 1, contacted: 1, replied: 1, meetings: 1, closed: 1 };

  it("leaves out a deleted campaign, in every band", async () => {
    everything(KEPT);
    everything(GONE); everything(GONE);
    expect(await bands()).toEqual(one);
    expect(await getAreHubFunnelTotals(WS)).toEqual({ discovered: 1, enriched: 1, approved: 1, contacted: 1, replied: 1, meetings: 1, opps: 1 });
    expect((await getSourceYieldStats(WS)).map((s) => [s.discovered, s.contacted, s.replied, s.meetings])).toEqual([[1, 1, 1, 1]]);
  });

  it("keeps an archived one, and adds the campaigns up", async () => {
    everything(KEPT); everything(FILED); everything(FILED);
    expect(await bands()).toEqual({ sourced: 3, contacted: 3, replied: 3, meetings: 3, closed: 3 });
    expect(await bands(KEPT)).toEqual(one);
    expect(await bands(FILED)).toEqual({ sourced: 2, contacted: 2, replied: 2, meetings: 2, closed: 2 });
  });

  it("with no campaign left it is empty, not everything", async () => {
    rows("are_campaigns").splice(0, 2);
    everything(GONE);
    expect(await bands()).toEqual({ sourced: 0, contacted: 0, replied: 0, meetings: 0, closed: 0 });
    expect((await getAreHubFunnelTotals(WS)).opps).toBe(0);
  });

  it("another workspace's campaigns are not among them", async () => {
    expect((await campaignIdsOf(h.db, WS)).sort()).toEqual([KEPT, FILED]);
  });
});

describe("the counts of a campaign that isn't running", () => {
  it("are made right without anybody opening it", async () => {
    const ann = everything(KEPT), bob = everything(KEPT), cy = everything(KEPT);
    reply(ann, KEPT);
    reply(bob, KEPT, { replyClass: "out_of_office" });
    reply(cy, KEPT, { replyClass: "person_referral", saysLeft: true });
    expect(await recountRestingCampaigns()).toBe(3);
    expect(campaign(KEPT)).toMatchObject({ prospectsReplied: 1, prospectsContacted: 3, prospectsDiscovered: 3 });
    expect(campaign(20).prospectsReplied).toBe(0);
  });

  it("not the ones the engine counts, nor an archived workspace's", async () => {
    campaign(KEPT).status = "active";
    rows("are_campaigns").push({ id: 30, workspaceId: ARCHIVED, name: "Frozen", status: "paused", prospectsReplied: 5 });
    expect(await recountRestingCampaigns()).toBe(2);
    expect(campaign(KEPT).prospectsReplied).toBe(6);
    expect(campaign(30).prospectsReplied).toBe(5);
  });

  it("one that fails leaves the rest", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const update = h.db.update.bind(h.db);
    let first = true;
    h.db.update = (t: unknown) => { if (first) { first = false; throw new Error("gone away"); } return update(t); };
    expect(await recountRestingCampaigns()).toBe(2);
    expect(quiet).toHaveBeenCalledTimes(1);
    quiet.mockRestore();
  });

  it("run after the emails are marked at startup, then every hour", () => {
    const index = read("server/_core/index.ts");
    expect(index).toContain("m.recountRestingCampaigns()");
    expect(index).toContain("setTimeout(recountResting, 130_000);");
    expect(index).toContain("setInterval(recountResting, 60 * 60 * 1000);");
  });
});

describe("an answer that comes in", () => {
  const queued = (campaignId = KEPT) => {
    rows("prospect_queue").push({ id: 50, workspaceId: WS, campaignId, firstName: "Ada", email: "ada@example.org", sequenceStatus: "enrolled", enrichmentStatus: "complete" });
    return 50;
  };

  it("counts at once on a paused campaign, whatever it says", async () => {
    campaign(KEPT).prospectsReplied = 0;
    reply(queued(), KEPT);
    await processSignal(WS, 50, KEPT, "email_reply", { body: "No, thank you.", subject: "Re: Hello" });
    expect(campaign(KEPT).prospectsReplied).toBe(1);
  });

  it("counts somebody who writes twice once", async () => {
    campaign(KEPT).prospectsReplied = 0;
    h.said = { sentiment: "positive", reason: "", recommendedAction: "create_opportunity", urgency: "high" };
    reply(queued(), KEPT, { replyClass: "willing_to_meet" });
    for (const body of ["Yes, let's talk.", "Tuesday works."]) await processSignal(WS, 50, KEPT, "email_reply", { body, subject: "Re: Hello" });
    expect(campaign(KEPT).prospectsReplied).toBe(1);
  });

  it("an opened email recounts nothing", async () => {
    queued();
    await processSignal(WS, 50, KEPT, "email_open", {});
    expect(campaign(KEPT).prospectsReplied).toBe(6);
  });
});
