/**
 * The Campaigns page's Completed filter (2026-12-10).
 *
 * Nothing ever set a campaign's status to "completed", so Status: Completed
 * listed nothing, ever. Completed now means every prospect has finished and
 * no step is waiting: the engine's sequencesEndedNoticeAt stamp
 * (services/are/campaignFinished.ts), or a status set to "completed" by hand,
 * never a draft. Pinned here: the shared rule, the list and count on the SQL
 * fake (with the engine's own notice putting a campaign in and taking it out),
 * and the badges.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "f".repeat(64);
  return { db: null as any };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { noticeCampaignFinished } from "./services/are/campaignFinished";
import { ARE_COMPLETED_HINT, areCampaignIsCompleted } from "@shared/areCampaignLabels";

const WS = 2, OTHER = 9, ME = 1;
const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];
const camp = (id: number) => rows("are_campaigns").find((c) => c.id === id && c.workspaceId === WS);
const caller = () => appRouter.createCaller({
  user: { id: ME, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);

const ENDED = new Date(Date.UTC(2026, 11, 1));
const base = {
  workspaceId: WS, status: "active", autonomyMode: "batch_approval", targetProspectCount: 100, dailySendCap: 40,
  channelsEnabled: { email: true, linkedin: false }, prospectSources: ["linkedin"], icpOverrides: { targetTitles: ["Clerk"] },
  sequenceTemplate: "standard_7step", stepGapDays: 7, goalType: "reply", copyMode: "per_person", fixedSteps: null,
  ownerUserId: 5, startedAt: new Date(), archivedAt: null, prospectsDiscovered: 40, prospectsContacted: 12, generatedTemplate: { steps: [1] },
  discoveryQueryState: { lastRunAt: 1 }, targetReachedNoticeAt: null, sequencesEndedNoticeAt: null,
  createdAt: new Date(Date.UTC(2026, 10, 1)),
};
const ids = async (input: Record<string, unknown>) => (await caller().are.campaigns.list(input as any)).map((c) => c.id).sort((a, b) => a - b);

beforeEach(() => {
  h.db = makeSqlFakeDb({ realMembers: true });
  rows("workspaces").push({ id: WS, name: "Home", ownerUserId: ME, archivedAt: null });
  rows("workspace_members").push({ id: 1, workspaceId: WS, userId: ME, role: "admin", deactivatedAt: null }, { id: 2, workspaceId: WS, userId: 5, role: "rep", deactivatedAt: null });
  rows("are_campaigns").push(
    { ...base, id: 1, name: "Running", status: "active" },
    { ...base, id: 2, name: "Finished, still active", status: "active", sequencesEndedNoticeAt: ENDED },
    { ...base, id: 3, name: "Finished, paused", status: "paused", sequencesEndedNoticeAt: ENDED },
    { ...base, id: 4, name: "Set to completed", status: "completed" },
    { ...base, id: 5, name: "A draft with an old stamp", status: "draft", sequencesEndedNoticeAt: ENDED },
    { ...base, id: 6, name: "Target only", status: "active", targetReachedNoticeAt: ENDED },
    { ...base, id: 7, name: "Finished and archived", status: "paused", sequencesEndedNoticeAt: ENDED, archivedAt: ENDED },
    { ...base, id: 8, workspaceId: OTHER, name: "Theirs", status: "active", sequencesEndedNoticeAt: ENDED },
  );
});

describe("what Completed means (@shared/areCampaignLabels)", () => {
  it("every prospect finished with nothing waiting, or set to completed; never a draft", () => {
    expect(areCampaignIsCompleted({ status: "active", sequencesEndedNoticeAt: ENDED })).toBe(true);
    expect(areCampaignIsCompleted({ status: "paused", sequencesEndedNoticeAt: ENDED.toISOString() })).toBe(true);
    expect(areCampaignIsCompleted({ status: "completed", sequencesEndedNoticeAt: null })).toBe(true);
    expect(areCampaignIsCompleted({ status: "active", sequencesEndedNoticeAt: null })).toBe(false);
    expect(areCampaignIsCompleted({ status: "active" })).toBe(false);
    expect(areCampaignIsCompleted({ status: "draft", sequencesEndedNoticeAt: ENDED })).toBe(false);
  });

  it("says what it means, for the badge", () => {
    expect(ARE_COMPLETED_HINT).toBe("Every prospect in it has finished and no step is waiting. If new people join it, it leaves Completed by itself.");
  });
});

describe("the list's Completed filter", () => {
  it("lists the finished campaigns and the ones set to completed, and the count agrees", async () => {
    expect(await ids({ status: "completed" })).toEqual([2, 3, 4]);
    expect(await caller().are.campaigns.count({ status: "completed" })).toEqual({ total: 3 });
  });

  it("an archived finished campaign is under Archived, not here; another workspace's is nowhere", async () => {
    expect(await ids({ status: "completed", archived: true })).toEqual([7]);
    expect(await caller().are.campaigns.count({ status: "completed", archived: true })).toEqual({ total: 1 });
  });

  it("the other filters are still the status alone", async () => {
    expect(await ids({ status: "active" })).toEqual([1, 2, 6]);
    expect(await ids({ status: "paused" })).toEqual([3]);
    expect(await ids({ status: "draft" })).toEqual([5]);
    expect(await ids({})).toEqual([1, 2, 3, 4, 5, 6]);
    expect(await caller().are.campaigns.count({ status: "active" })).toEqual({ total: 3 });
  });

  it("the engine's notice puts a campaign in, and new people take it out again", async () => {
    camp(1).targetProspectCount = 50;
    rows("prospect_queue").push(
      { id: 1, workspaceId: WS, campaignId: 1, sequenceStatus: "replied" },
      { id: 2, workspaceId: WS, campaignId: 1, sequenceStatus: "completed" },
    );
    rows("are_execution_queue").push({ id: 1, workspaceId: WS, campaignId: 1, prospectQueueId: 1, status: "sent" });
    expect((await noticeCampaignFinished({ ...camp(1) })).sequencesEnded).toBe(true);
    expect(await ids({ status: "completed" })).toEqual([1, 2, 3, 4]);
    // Its status is left as it was.
    expect(camp(1).status).toBe("active");
    rows("prospect_queue").push({ id: 3, workspaceId: WS, campaignId: 1, sequenceStatus: "pending" });
    await noticeCampaignFinished({ ...camp(1) });
    expect(await ids({ status: "completed" })).toEqual([2, 3, 4]);
  });
});

describe("the screens", () => {
  const list = read("client/src/pages/usip/ARECampaigns.tsx");
  const page = read("client/src/pages/usip/ARECampaignDetail.tsx");

  it("the list still offers Completed and sends it as the status", () => {
    expect(list).toContain('["completed", "Completed"]');
    expect(list).toContain("...(statusFilter ? { status: statusFilter } : {})");
  });

  it("a finished campaign carries a Completed badge on the list and on its page, unless its status already says so", () => {
    expect(list).toContain('{c.status !== "completed" && areCampaignIsCompleted(c) && (');
    expect(list).toContain("title={ARE_COMPLETED_HINT}>Completed</Badge>");
    expect(page).toContain('{campaign.status !== "completed" && areCampaignIsCompleted(campaign) && (');
    expect(page).toContain("title={ARE_COMPLETED_HINT}>");
  });

  it("the help article says what Completed means", () => {
    expect(read("server/seedHelpContent.ts")).toContain("A campaign is **Completed** when every prospect in it has finished and no step is waiting.");
  });
});
