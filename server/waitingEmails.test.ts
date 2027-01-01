/**
 * A paused campaign's emails say they are waiting (2027-01-01). The Emails page
 * called all of them "Scheduled" with the date they were planned for, often
 * weeks gone, and the campaign's own page said its overdue steps "go on the
 * next tick". Nothing goes until the campaign is started, or while the whole
 * workspace's outbound is paused, so both say that.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, paused: false, stall: null as any };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./services/outboundPause", async (a) => ({ ...(await a<typeof import("./services/outboundPause")>()), isOutboundPaused: async () => h.paused }));
vi.mock("@/lib/trpc", () => ({
  trpc: { are: { campaigns: { stallReasons: { useQuery: () => ({ data: h.stall, isLoading: false, isError: false, refetch: () => {} }) } } } },
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { dateWord, statusWord, waitingNote } from "../shared/emailActivity";

const WS = 2;
const caller = () => appRouter.createCaller({
  user: { id: 1, openId: "u", email: "a@lsi.example", name: "A", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);

beforeEach(() => {
  h.paused = false;
  h.db = makeSqlFakeDb({ roles: { [WS]: "rep" }, wsId: () => WS });
  const campaign = (id: number, status: string, workspaceId = WS) => h.db.rowsOf("are_campaigns").push({ id, workspaceId, name: `Campaign ${id}`, status });
  campaign(1, "active"); campaign(2, "paused"); campaign(3, "draft"); campaign(9, "active", 4);
  const step = (id: number, campaignId: number, status: string, workspaceId = WS) => h.db.rowsOf("are_execution_queue").push({
    id, workspaceId, campaignId, prospectQueueId: 5, channel: "email", status, stepIndex: 0, openCount: 0, scheduledAt: new Date(Date.UTC(2026, 10, id)),
    executedAt: null, openedAt: null, failureReason: null, messageContent: { subject: `S${id}`, body: "B" },
  });
  h.db.rowsOf("prospect_queue").push({ id: 5, workspaceId: WS, email: "someone@example.com" });
  step(1, 1, "scheduled"); step(2, 2, "scheduled"); step(3, 2, "paused"); step(4, 3, "scheduled"); step(5, 2, "skipped"); step(6, 9, "scheduled", 4);
});

const list = async () => new Map((await caller().emailActivity.list({ direction: "outbound", source: "campaign", status: "all", limit: 50, offset: 0 } as any)).rows.map((r: any) => [r.id, r]));

describe("the Emails page", () => {
  it("knows which steps wait for their campaign, and which go by themselves", async () => {
    const rows = await list();
    expect([1, 2, 3, 4, 5].map((id) => rows.get(id)?.waitsFor)).toEqual([null, "campaign", "campaign", "campaign", null]);
    expect(rows.has(6)).toBe(false);
  });

  it("with outbound paused, every step that hasn't gone waits for that", async () => {
    h.paused = true;
    const rows = await list();
    expect([1, 2, 5].map((id) => rows.get(id)?.waitsFor)).toEqual(["workspace", "workspace", null]);
  });

  it("counts them under Scheduled", async () => {
    expect(await caller().emailActivity.stats({ status: "all" })).toMatchObject({ scheduled: 4, scheduledWaiting: 3, waitingFor: "campaign" });
    expect(await caller().emailActivity.stats({ status: "all", campaignId: 1 })).toMatchObject({ scheduled: 1, scheduledWaiting: 0 });
    expect(await caller().emailActivity.stats({ status: "all", campaignId: 2 })).toMatchObject({ scheduled: 2, scheduledWaiting: 2 });
    h.paused = true;
    expect(await caller().emailActivity.stats({ status: "all" })).toMatchObject({ scheduled: 4, scheduledWaiting: 4, waitingFor: "workspace" });
  });

  it("says it in words: waiting, what for, and a date that is only the plan", () => {
    const row = (o: object) => ({ status: "scheduled", bounceType: null, direction: "outbound", kind: "queued", ...o }) as any;
    expect(statusWord(row({}))).toBe("scheduled");
    expect(statusWord(row({ waitsFor: "campaign" }))).toBe("waiting");
    expect(statusWord(row({ status: "bounced", bounceType: "hard" }))).toBe("bounced · hard");
    expect(statusWord(row({ status: "ai_pending_review" }))).toBe("ai pending review");
    expect(waitingNote(row({ waitsFor: "campaign" }))).toContain("It goes after the campaign is started");
    expect(waitingNote(row({ waitsFor: "workspace" }))).toContain("Outbound is paused for this workspace");
    expect(waitingNote(row({}))).toBeNull();
    expect(dateWord(row({}))).toBe("Scheduled");
    expect(dateWord(row({ waitsFor: "campaign" }))).toBe("Planned for");
  });

  it("sums it up on the tile, and says nothing when none wait", async () => {
    const { scheduledSub } = await import("../client/src/pages/usip/EmailsV2");
    expect(scheduledSub({ scheduled: 1516, scheduledWaiting: 1516, waitingFor: "campaign" })).toBe("All wait for a campaign to start");
    expect(scheduledSub({ scheduled: 1516, scheduledWaiting: 1200, waitingFor: "campaign" })).toBe("1,200 wait for a campaign to start");
    expect(scheduledSub({ scheduled: 9, scheduledWaiting: 1, waitingFor: "campaign" })).toBe("1 waits for a campaign to start");
    expect(scheduledSub({ scheduled: 1, scheduledWaiting: 1, waitingFor: "workspace" })).toBe("It waits for outbound to be switched on");
    for (const none of [null, undefined, {}, { scheduled: 4, scheduledWaiting: 0 }]) expect(scheduledSub(none as any)).toBeUndefined();
  });
});

describe("the campaign's own panel", () => {
  const show = async (o: { dueNow?: number; status?: string; workspaceOutbound?: boolean; windowOpen?: boolean }) => {
    h.stall = {
      checkedAt: new Date(0).toISOString(), timezone: "America/New_York", topReason: null,
      sending: { windowOpen: o.windowOpen ?? true, windowDescription: "weekdays", nextOpenAt: null, dueNow: o.dueNow ?? 6, poolSpent: null, poolLogRetentionDays: 30 },
      gates: {
        noEmail: 0, addressHeld: 0, enrichmentFailed: { count: 0, reasons: [] }, noDossier: 0, unusableSequence: 0, copyHeld: { count: 0, reasons: [] },
        cap: { cap: 10, sentToday: 0, remaining: 10 }, paused: { workspaceOutbound: !!o.workspaceOutbound, campaignStatus: o.status ?? "active", prospects: 0 },
        queue: { working: 1, target: 5, rejected: 0, staged: 0, full: false, discoveryRestingUntil: null },
      },
    };
    const { CampaignStallPanel } = await import("../client/src/components/usip/are/CampaignStallPanel");
    return renderToStaticMarkup(createElement(CampaignStallPanel as any, { campaignId: 7, onJump: () => {} }));
  };

  it("a running campaign's overdue steps go on the next tick", async () => {
    expect(await show({})).toContain("6 steps are due and go on the next tick.");
    expect(await show({ windowOpen: false })).toContain("6 steps are due and go at the first tick inside the window.");
  });

  it("a paused one's wait for it to be started", async () => {
    const html = await show({ status: "paused" });
    expect(html).toContain("6 steps are past their time and wait for this campaign to be started. They get new times then.");
    expect(html).not.toContain("next tick");
    expect(await show({ status: "paused", dueNow: 1 })).toContain("1 step is past its time and waits for this campaign to be started. It gets a new time then.");
  });

  it("the workspace's pause comes first", async () => {
    const html = await show({ status: "paused", workspaceOutbound: true, windowOpen: false });
    expect(html).toContain("6 steps are past their time and go nowhere until the pause is lifted.");
    expect(html).not.toContain("inside the window");
  });
});

describe("links cut short in copying", () => {
  it("the unsubscribe page says what happened and that nothing changed", async () => {
    const { readFileSync } = await import("node:fs");
    const s = readFileSync("server/unsubscribe.ts", "utf8");
    expect(s).toContain("This link isn't complete");
    expect(s).toContain("You are still on the list.");
    expect(s).not.toContain("tampered");
    const sign = readFileSync("client/src/pages/AgreementSign.tsx", "utf8");
    expect(sign).toMatch(/error\?\.data\?\.code === "BAD_REQUEST"\s*\? "This signing link isn't complete\./);
  });

  it("a person's half address is looked up, not refused", async () => {
    expect(await caller().introductions.creditFor({ email: "j.smith@" })).toEqual([]);
  });
});
