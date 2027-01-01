/**
 * The Revenue Engine's dispatch loop (audit 2026-10-20, batch E1).
 *
 *   A29 a tick that is already sending stops when the campaign or the workspace
 *       is paused, and stops when it cannot tell — the pause is read again,
 *       fresh, between sends, not once before the loop through a one-minute
 *       cache
 *   A13/A40 copy held for a research avoid rule is not sent, even when the hold
 *       arrived after the steps were scheduled
 *
 * The whole tick runs against the SQL-evaluating fake. The phases whose raw SQL
 * it can't evaluate log and move on, as they would on a database error; the
 * mail pool is mocked and records what it would have sent.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, sends: [] as string[], afterSend: null as null | ((n: number) => void) };
});

vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./routers/are/notify", async (a) => ({ ...(await a<typeof import("./routers/are/notify")>()), areNotify: async () => {} }));
// The window as the one-minute cache last saw it: open. A pause saved since is
// only visible to a fresh read.
vi.mock("./services/sendWindow", async (a) => ({ ...(await a<typeof import("./services/sendWindow")>()), inSendWindow: async () => true }));
vi.mock("./mergeVars", async (a) => ({ ...(await a<typeof import("./mergeVars")>()), resolveBookingUrl: async () => "" }));
vi.mock("./emailDelivery", async (a) => ({
  ...(await a<typeof import("./emailDelivery")>()),
  sendCampaignEmailViaPool: async (_ws: number, msg: any) => {
    h.sends.push(msg.to);
    h.afterSend?.(h.sends.length);
    return { ok: true, accountId: 1, fromEmail: "rep@lsi.example" };
  },
}));

import { getTableName } from "drizzle-orm";
import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { runAreEngine, __resetEngineLogRepeatsForTests } from "./areEngine";

const WS = 2;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const steps = () => rows("are_execution_queue");
const logs = () => rows("are_engine_logs").map((l) => String(l.message));

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { [WS]: "admin" }, wsId: () => WS });
  h.sends = [];
  h.afterSend = null;
  __resetEngineLogRepeatsForTests();
  rows("workspaces").push({ id: WS, name: "LSI", slug: "lsi", ownerUserId: 20, archivedAt: null, plan: "trial" });
  rows("workspace_settings").push({ workspaceId: WS, timezone: "UTC", outboundPausedAt: null, emailOpenTracking: false });
  rows("are_campaigns").push({
    id: 7, workspaceId: WS, name: "Counties", status: "active", ownerUserId: 20, autonomyMode: "batch_approval",
    channelsEnabled: { email: true }, targetProspectCount: 0, dailySendCap: 50, stepGapDays: 3, prospectSources: [],
    icpOverrides: {}, discoveryQueryState: null,
  });
  const due = new Date(Date.now() - 60_000);
  for (const id of [1, 2, 3]) {
    rows("prospect_queue").push({ id, workspaceId: WS, campaignId: 7, firstName: "Pat", lastName: `P${id}`, email: `p${id}@example.com`, sequenceStatus: "enrolled", enrichmentStatus: "complete" });
    rows("prospects").push({ id: 500 + id, workspaceId: WS, email: `p${id}@example.com`, emailStatus: "valid" });
    rows("prospect_intelligence").push({ id: 100 + id, workspaceId: WS, prospectQueueId: id, copyHoldReason: null });
    steps().push({ id: 50 + id, workspaceId: WS, campaignId: 7, prospectQueueId: id, stepIndex: 0, channel: "email", status: "scheduled", scheduledAt: new Date(due.getTime() + id), messageContent: { subject: "Hello", body: "A short note." } });
  }
});

describe("a pause saved while a tick is sending (A29)", () => {
  it("the baseline: with nothing paused, all three go", async () => {
    await runAreEngine({ workspaceId: WS });
    expect(h.sends).toEqual(["p1@example.com", "p2@example.com", "p3@example.com"]);
  });

  it("stops at the workspace pause, and what is left stays scheduled", async () => {
    h.afterSend = (n) => { if (n === 1) rows("workspace_settings")[0].outboundPausedAt = new Date(); };
    await runAreEngine({ workspaceId: WS });
    expect(h.sends).toEqual(["p1@example.com"]);
    expect(steps().map((s) => s.status)).toEqual(["sent", "scheduled", "scheduled"]);
    expect(logs().join("\n")).toContain("Dispatch stopped part-way: outbound was paused for this workspace");
  });

  it("a pause saved before the tick is honoured even while the cached window still reads open", async () => {
    rows("workspace_settings")[0].outboundPausedAt = new Date();
    await runAreEngine({ workspaceId: WS });
    expect(h.sends).toEqual([]);
    expect(steps().map((s) => s.status)).toEqual(["scheduled", "scheduled", "scheduled"]);
  });

  it("stops when the campaign is paused", async () => {
    h.afterSend = (n) => { if (n === 1) rows("are_campaigns")[0].status = "paused"; };
    await runAreEngine({ workspaceId: WS });
    expect(h.sends).toEqual(["p1@example.com"]);
    expect(logs().join("\n")).toContain("the campaign was set to paused");
  });

  it("stops when it cannot read the switches: unsure is not running", async () => {
    h.afterSend = (n) => {
      if (n !== 1) return;
      const real = h.db.select;
      h.db.select = (p?: Record<string, unknown>) => {
        const b = real(p);
        const from = b.from;
        b.from = (t: any) => { if (getTableName(t) === "are_campaigns") throw new Error("connection lost"); return from.call(b, t); };
        return b;
      };
    };
    await runAreEngine({ workspaceId: WS });
    expect(h.sends).toEqual(["p1@example.com"]);
    expect(logs().join("\n")).toContain("the pause switches could not be read");
  });
});

describe("copy held for an avoid rule (A13/A40)", () => {
  it("is not sent, and its step steps aside an hour instead of heading the page", async () => {
    rows("prospect_intelligence")[0].copyHoldReason = "Breaks your research's avoid rule \"Never promise savings\"";
    await runAreEngine({ workspaceId: WS });
    expect(h.sends).toEqual(["p2@example.com", "p3@example.com"]);
    const held = steps().find((s) => s.prospectQueueId === 1);
    expect(held.status).toBe("scheduled");
    expect(new Date(held.scheduledAt).getTime()).toBeGreaterThan(Date.now() + 59 * 60_000);
    expect(logs().join("\n")).toContain("1 due step was not sent: the prospect's copy breaks an avoid rule");
  });

  it("another workspace's hold on the same prospect id changes nothing here", async () => {
    rows("prospect_intelligence").push({ id: 999, workspaceId: 4, prospectQueueId: 1, copyHoldReason: "theirs" });
    await runAreEngine({ workspaceId: WS });
    expect(h.sends).toHaveLength(3);
  });
});

/**
 * Whoever has answered is not written to again (2027-01-01). A reply stops its
 * sender as it arrives, but only since 2026-10-26: whoever answered before that
 * was still enrolled, and would have had the next step when the campaign ran.
 */
describe("whoever has answered is out of line before anything goes", () => {
  const before = new Date("2026-09-16T12:00:00Z"), answered = new Date("2026-09-29T12:00:00Z"), after = new Date("2026-10-02T12:00:00Z");
  const reply = (q: number, over: Record<string, unknown> = {}) => rows("email_replies").push({
    id: 900 + rows("email_replies").length, workspaceId: WS, prospectQueueId: q, campaignId: 7, draftId: null, answersLogId: null, copyOf: null,
    fromEmail: `p${q}@example.com`, replyClass: "not_interested", receivedAt: answered, ...over,
  });
  const person = (id: number) => rows("prospect_queue").find((p) => p.id === id);
  const step = (id: number) => steps().find((s) => s.prospectQueueId === id);

  beforeEach(() => { for (const p of rows("prospect_queue")) { p.approvedAt = before; p.approvedByUserId = null; } });

  it("they are stopped, their step is held, the others get theirs, and the log says so", async () => {
    reply(1);
    reply(1, { receivedAt: after }); // twice from one person is one person
    reply(2, { replyClass: null }); // nobody has said yet what it is
    await runAreEngine({ workspaceId: WS });
    expect(h.sends).toEqual(["p3@example.com"]);
    expect([1, 2, 3].map((id) => person(id).sequenceStatus)).toEqual(["replied", "replied", "completed"]); // the third had one step
    expect(step(1)).toMatchObject({ status: "paused", failureReason: "Held: the prospect replied" });
    expect(logs()).toContain("2 people who have answered were still in line: stopped, and they get no more from this campaign.");
    await runAreEngine({ workspaceId: WS });
    expect(logs().filter((l) => l.includes("still in line"))).toHaveLength(1);
  });

  it("in a paused campaign too, so the list doesn't count them as next", async () => {
    rows("are_campaigns")[0].status = "paused";
    person(1).sequenceStatus = "paused";
    person(2).sequenceStatus = "approved";
    reply(1); reply(2);
    await runAreEngine();
    expect([1, 2, 3].map((id) => person(id).sequenceStatus)).toEqual(["replied", "replied", "enrolled"]);
    expect([1, 2, 3].map((id) => step(id).status)).toEqual(["paused", "paused", "scheduled"]);
    expect(h.sends).toEqual([]);
  });

  it("an away note, a bounce, a copy, and a reply of another workspace stop nobody", async () => {
    reply(1, { replyClass: "out_of_office" });
    reply(2, { replyClass: "bounce" });
    reply(2, { copyOf: 1 });
    reply(3, { workspaceId: 9 });
    await runAreEngine({ workspaceId: WS });
    expect(h.sends).toHaveLength(3);
    expect(logs().some((l) => l.includes("still in line"))).toBe(false);
  });

  it("somebody a person approved after the answer goes on; one the engine approved by itself doesn't", async () => {
    reply(1); reply(2); reply(3);
    Object.assign(person(1), { approvedAt: after, approvedByUserId: 20 });
    Object.assign(person(2), { approvedAt: after, approvedByUserId: null });
    Object.assign(person(3), { approvedAt: before, approvedByUserId: 20 });
    await runAreEngine({ workspaceId: WS });
    expect(h.sends).toEqual(["p1@example.com"]);
    expect([1, 2, 3].map((id) => person(id).sequenceStatus)).toEqual(["completed", "replied", "replied"]);
    expect(logs()).toContain("2 people who have answered were still in line: stopped, and they get no more from this campaign.");
  });

  it("asked for one workspace, it leaves another's alone; the schedule does them all", async () => {
    rows("prospect_queue").push({ id: 40, workspaceId: 9, campaignId: 70, email: "x@example.com", sequenceStatus: "enrolled", approvedAt: before, approvedByUserId: null });
    reply(40, { workspaceId: 9, campaignId: 70 });
    reply(2, { workspaceId: 9, campaignId: 70 }); // theirs, and it names one of ours
    person(2).sequenceStatus = "paused";
    await runAreEngine({ workspaceId: WS });
    expect(person(40).sequenceStatus).toBe("enrolled");
    await runAreEngine();
    expect(person(40).sequenceStatus).toBe("replied");
    expect(person(2).sequenceStatus).toBe("paused");
    expect(rows("are_engine_logs").find((l) => String(l.message).includes("still in line"))).toMatchObject({ workspaceId: 9, campaignId: 70 });
    expect(logs()).toContain("1 person who has answered was still in line: stopped, and gets no more from this campaign.");
  });
});
