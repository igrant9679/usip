/**
 * The email history asks less of the database (2026-12-27). Eight searches at
 * once were followed by some seconds in which every database read failed.
 *
 *   - which campaign steps to show is decided by id alone, and only the steps
 *     on the page have their email text read; the page itself is unchanged
 *   - two reads run at a time across the app, and the rest wait their turn
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, reads: [] as Array<{ keys: string[]; rows: number }> };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { createSlots } from "./_core/slots";
import { FEED_READS_AT_ONCE, feedReads } from "./routers/emailActivity";
import { appRouter } from "./routers";

const WS = 2;
const caller = () => appRouter.createCaller({
  user: { id: 1, openId: "u", email: "a@lsi.example", name: "A", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);

const STEPS = 30;
beforeEach(() => {
  const fake = makeSqlFakeDb({ roles: { [WS]: "rep" }, wsId: () => WS });
  h.reads = [];
  // Every select, with the columns it asked for and the rows it got.
  h.db = new Proxy(fake, {
    get(t: any, k) {
      if (k !== "select") return t[k];
      return (projection?: Record<string, unknown>) => {
        const b = t.select(projection);
        const then = b.then.bind(b);
        b.then = (res: any, rej: any) => then((rows: any[]) => { h.reads.push({ keys: Object.keys(projection ?? {}), rows: rows.length }); res(rows); }, rej);
        return b;
      };
    },
  });
  fake.rowsOf("are_campaigns").push({ id: 3, workspaceId: WS, name: "Autumn" });
  fake.rowsOf("prospect_queue").push({ id: 5, workspaceId: WS, email: "someone@example.com" });
  for (let i = 1; i <= STEPS; i++) {
    fake.rowsOf("are_execution_queue").push({
      id: i, workspaceId: WS, campaignId: 3, prospectQueueId: 5, channel: "email", status: "scheduled", stepIndex: 0, openCount: 0,
      // Pairs share a time, so the id decides between them.
      scheduledAt: new Date(Date.UTC(2027, 0, 1 + Math.floor(i / 2))), executedAt: null, openedAt: null, failureReason: null,
      messageContent: { subject: `Subject ${i}`, body: `Body ${i}` },
    });
  }
  // Already sent, so it is the send log's row and not a waiting step.
  fake.rowsOf("are_execution_queue").push({ id: 98, workspaceId: WS, campaignId: 3, prospectQueueId: 5, channel: "email", status: "scheduled", stepIndex: 0, openCount: 0, scheduledAt: new Date(Date.UTC(2028, 0, 2)), messageContent: { subject: "Sent", body: "Sent" } });
  fake.rowsOf("email_log").push({ id: 1, workspaceId: WS, executionQueueId: 98, status: "sent", sentAt: new Date(Date.UTC(2026, 0, 1)) });
  // Another workspace's step is newest of all and must never appear.
  fake.rowsOf("are_execution_queue").push({ id: 99, workspaceId: 4, campaignId: 3, prospectQueueId: 5, channel: "email", status: "scheduled", stepIndex: 0, openCount: 0, scheduledAt: new Date(Date.UTC(2028, 0, 1)), messageContent: { subject: "Theirs", body: "Theirs" } });
});

const feed = (o: object) => caller().emailActivity.list({ direction: "outbound", source: "campaign", status: "scheduled", ...o } as any);

describe("a page of unsent campaign steps", () => {
  it("is the same page: newest first, the id between equal times, with its subject, address and campaign", async () => {
    const got: any[] = [];
    for (let offset = 0; offset < STEPS; offset += 7) got.push(...(await feed({ limit: 7, offset })).rows);
    expect(got.map((r) => r.at.getTime())).toEqual(got.map((r) => r.at.getTime()).sort((a, b) => b - a));
    expect(got.map((r) => r.id).sort((a, b) => a - b)).toEqual(Array.from({ length: STEPS }, (_, i) => i + 1));
    expect(got[0]).toMatchObject({ kind: "queued", subject: `Subject ${got[0].id}`, toEmail: "someone@example.com", sourceLabel: "Autumn" });
  });

  it("says whether there is more", async () => {
    expect((await feed({ limit: 7, offset: 0 })).hasMore).toBe(true);
    expect((await feed({ limit: 7, offset: 28 })).hasMore).toBe(false);
  });

  it("reads the email text only for the steps it needs, never while choosing them", async () => {
    await feed({ limit: 7, offset: 0 });
    const withText = h.reads.filter((r) => r.keys.includes("messageContent"));
    expect(withText).toHaveLength(1);
    expect(withText[0].rows).toBe(8); // the page and the one that says there is more
    expect(h.reads.some((r) => r.keys.join() === "id" && r.rows === 8)).toBe(true);
  });

  it("reads no text at all when nothing matches", async () => {
    h.db.rowsOf("are_execution_queue").length = 0;
    expect(await feed({ limit: 7, offset: 0 })).toEqual({ rows: [], hasMore: false });
    expect(h.reads.filter((r) => r.keys.includes("messageContent"))).toHaveLength(0);
  });
});

describe("reads take turns", () => {
  const later = () => { let done!: () => void; const p = new Promise<void>((r) => { done = r; }); return { p, done }; };
  const tick = () => new Promise<void>((r) => setTimeout(r, 0));

  it("the email history waits while two are running, then answers", async () => {
    expect(FEED_READS_AT_ONCE).toBe(2);
    const busy = [later(), later()];
    const running = busy.map((b) => feedReads.run(() => b.p));
    let answered = false;
    const mine = feed({ limit: 7, offset: 0 }).then((r) => { answered = true; return r; });
    for (let i = 0; i < 20; i++) await tick();
    expect(answered).toBe(false);
    expect(feedReads.state()).toEqual({ active: 2, waiting: 1 });
    busy[0].done();
    expect((await mine).rows).toHaveLength(7);
    busy[1].done();
    await Promise.all(running);
    expect(feedReads.state()).toEqual({ active: 0, waiting: 0 });
  });

  it("first come first served, and a failure gives the turn back", async () => {
    const slots = createSlots(1, 60_000);
    const order: string[] = [];
    const first = later();
    const a = slots.run(async () => { order.push("a"); await first.p; throw new Error("a failed"); });
    const b = slots.run(async () => { order.push("b"); });
    const c = slots.run(async () => { order.push("c"); });
    await tick();
    expect(order).toEqual(["a"]);
    first.done();
    await expect(a).rejects.toThrow("a failed");
    await Promise.all([b, c]);
    expect(order).toEqual(["a", "b", "c"]);
    expect(slots.state()).toEqual({ active: 0, waiting: 0 });
  });

  it("one that hangs loses its turn after a while, and giving it back late counts once", async () => {
    vi.useFakeTimers();
    try {
      const slots = createSlots(1, 20_000);
      const hung = later();
      const a = slots.run(() => hung.p);
      let ran = false;
      const b = slots.run(async () => { ran = true; });
      await vi.advanceTimersByTimeAsync(19_999);
      expect(ran).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(ran).toBe(true);
      await b;
      expect(slots.state()).toEqual({ active: 0, waiting: 0 });
      hung.done();
      await a;
      expect(slots.state()).toEqual({ active: 0, waiting: 0 });
    } finally {
      vi.useRealTimers();
    }
  });
});
