/**
 * Sending outside business hours for a while (owner, 2027-01-02, services/
 * outsideHours): it opens the send window and a sequence's own hours, never a
 * pause; it ends by itself; switching it on brings forward the steps the hour
 * was holding and no wait somebody wrote; and only an admin may do it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

const h = vi.hoisted(() => ({ db: null as any, audits: [] as any[] }));
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async (e: any) => { h.audits.push(e); } }));
vi.mock("./_core/workspaceArchive", async (a) => ({ ...(await a<typeof import("./_core/workspaceArchive")>()), archivedWorkspaceIds: async () => new Set<number>() }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { processEnrollments } from "./sequenceEngine";
import { inSendWindow, invalidateSendWindowCache, maySendOutsideHours } from "./services/sendWindow";
import { readOutsideHours, startOutsideHours, stopOutsideHours, waitingForHours } from "./services/outsideHours";
import { sendingStatus } from "./services/sendingStatus";
import { activateMessage } from "@shared/campaignStart";
import { clockAt, outsideHoursEnd } from "@shared/outsideHours";

const WS = 2;
const NY = "America/New_York";
const HOUR = 3_600_000;
/** Saturday 2027-01-02, 11:00 AM in New York. */
const SAT = new Date("2027-01-02T16:00:00Z");
const MON_8AM = "2027-01-04T13:00:00.000Z";
const rows = (t: string) => h.db.rowsOf(t) as any[];
const row = (t: string, id: number) => rows(t).find((r) => r.id === id);
const iso = (v: unknown) => new Date(v as string).toISOString();
const settings = () => rows("workspace_settings").find((r) => r.workspaceId === WS);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: SAT });
  invalidateSendWindowCache();
  h.audits = [];
  h.db = makeSqlFakeDb({ realMembers: true });
  rows("workspace_settings").push({ workspaceId: WS, timezone: NY, sendWindowStartHour: 6, sendWindowEndHour: 17, sendWindowDays: "1,2,3,4,5", outboundPausedAt: null, outsideHoursUntil: null, aiCallsPausedAt: null });
  rows("sequences").push({ id: 5, workspaceId: WS, name: "Intro", status: "active", settings: {}, dailyCap: null, ownerUserId: 20,
    steps: [{ type: "email", subject: "Hi", body: "Hello {{firstName}}" }, { type: "wait", days: 3 }, { type: "email", subject: "Again", body: "Hi" }], createdAt: SAT, updatedAt: SAT });
  rows("contacts").push({ id: 31, workspaceId: WS, firstName: "Ann", lastName: "Lee", email: "ann@acme.example", emailStatus: "valid" });
});
afterEach(() => { vi.useRealTimers(); });

const enrol = (id: number, over: Record<string, unknown> = {}) =>
  rows("enrollments").push({ id, workspaceId: WS, sequenceId: 5, contactId: 31, leadId: null, prospectId: null, status: "active", currentStep: 0, startedAt: SAT, nextActionAt: new Date(SAT.getTime() - 1000), resumeAt: null, exitReason: null, heldForHoursUntil: null, ...over });

describe("the window", () => {
  it("opens for the hours chosen and closes by itself", async () => {
    expect(await inSendWindow(WS)).toBe(false);
    const until = await startOutsideHours(WS, 2, 20, SAT);
    expect(until.getTime()).toBe(SAT.getTime() + 2 * HOUR);
    expect(await inSendWindow(WS, SAT.getTime())).toBe(true);
    expect(await inSendWindow(WS, SAT.getTime() + 2 * HOUR - 1)).toBe(true);
    expect(await inSendWindow(WS, SAT.getTime() + 2 * HOUR)).toBe(false);
    expect(h.audits.at(-1)).toMatchObject({ workspaceId: WS, actorUserId: 20, entityType: "outside_hours", after: { until } });
  });

  it("runs out on time even for an answer kept in the cache", async () => {
    await startOutsideHours(WS, 1, 20, SAT);
    const end = SAT.getTime() + HOUR;
    expect(await inSendWindow(WS, end - 10_000)).toBe(true);
    expect(await inSendWindow(WS, end + 10_000)).toBe(false);
  });

  it("stopping closes it at once", async () => {
    await startOutsideHours(WS, 8, 20, SAT);
    expect(await inSendWindow(WS)).toBe(true);
    await stopOutsideHours(WS, 20);
    expect(await inSendWindow(WS)).toBe(false);
    expect(settings().outsideHoursUntil).toBeNull();
  });

  it("a pause wins, for the window and for a sequence's own hours", async () => {
    await startOutsideHours(WS, 4, 20, SAT);
    expect(await maySendOutsideHours(WS)).toBe(true);
    settings().outboundPausedAt = SAT;
    invalidateSendWindowCache(WS);
    expect(await inSendWindow(WS)).toBe(false);
    expect(await maySendOutsideHours(WS)).toBe(false);
  });

  it("another workspace is untouched", async () => {
    rows("workspace_settings").push({ ...settings(), workspaceId: 4, outsideHoursUntil: null });
    await startOutsideHours(WS, 4, 20, SAT);
    expect(await inSendWindow(4)).toBe(false);
  });

  it("the status bar stops saying sends wait for the window", async () => {
    expect((await sendingStatus(WS, SAT)).blocks.map((b) => b.key)).toContain("outside_window");
    await startOutsideHours(WS, 2, 20, SAT);
    expect((await sendingStatus(WS, SAT)).blocks.map((b) => b.key)).not.toContain("outside_window");
  });
});

describe("sequences", () => {
  it("a due email the weekend put off to Monday goes as soon as it is switched on", async () => {
    enrol(1);
    await processEnrollments();
    expect(iso(row("enrollments", 1).nextActionAt)).toBe(MON_8AM);
    expect(rows("email_drafts")).toHaveLength(0);
    expect((await waitingForHours(WS, SAT)).sequencePeople).toBe(1);

    await startOutsideHours(WS, 2, 20, SAT);
    expect(iso(row("enrollments", 1).nextActionAt)).toBe(SAT.toISOString());
    await processEnrollments();
    expect(rows("email_drafts")).toHaveLength(1);
    expect(row("enrollments", 1).currentStep).toBe(1);
  });

  it("a wait somebody wrote keeps its day, even one that ends at the same opening", async () => {
    enrol(1, { currentStep: 2, nextActionAt: new Date(MON_8AM) });
    // Put off once, long ago, then moved on: the old mark no longer matches.
    enrol(2, { currentStep: 2, nextActionAt: new Date(MON_8AM), heldForHoursUntil: new Date("2026-12-28T13:00:00Z") });
    enrol(3, { status: "paused", nextActionAt: new Date(MON_8AM), heldForHoursUntil: new Date(MON_8AM) });
    enrol(4, { workspaceId: 4, nextActionAt: new Date(MON_8AM), heldForHoursUntil: new Date(MON_8AM) });
    await startOutsideHours(WS, 2, 20, SAT);
    for (const id of [1, 2, 3, 4]) expect(iso(row("enrollments", id).nextActionAt), String(id)).toBe(MON_8AM);
  });

  it("a step not reached before it ends is held for the hours again", async () => {
    enrol(1);
    await processEnrollments();
    await startOutsideHours(WS, 2, 20, SAT);
    await stopOutsideHours(WS, 20);
    await processEnrollments();
    expect(iso(row("enrollments", 1).nextActionAt)).toBe(MON_8AM);
    expect(rows("email_drafts")).toHaveLength(0);
  });
});

describe("what would go", () => {
  it("counts due steps of running campaigns in this workspace only", async () => {
    rows("are_campaigns").push({ id: 7, workspaceId: WS, status: "active" }, { id: 8, workspaceId: WS, status: "paused" }, { id: 9, workspaceId: 4, status: "active" });
    const step = (id: number, campaignId: number, over = {}) => rows("are_execution_queue").push({ id, workspaceId: WS, campaignId, status: "scheduled", scheduledAt: new Date(SAT.getTime() - HOUR), ...over });
    step(1, 7); step(2, 7);
    step(3, 7, { scheduledAt: new Date(SAT.getTime() + HOUR) });
    step(4, 7, { status: "sent" });
    step(5, 8);
    step(6, 9, { workspaceId: 4 });
    expect(await waitingForHours(WS, SAT)).toEqual({ campaignSteps: 2, sequencePeople: 0 });
  });

  it("says when it is on, when the window opens, and that a pause is in the way", async () => {
    expect(await readOutsideHours(WS, SAT)).toEqual({ until: null, inHours: false, opensAt: "2027-01-04T11:00:00.000Z", paused: false, timezone: NY });
    await startOutsideHours(WS, 4, 20, SAT);
    expect((await readOutsideHours(WS, SAT)).until).toBe("2027-01-02T20:00:00.000Z");
  });

  it("the words: a campaign started now says it does not wait, unless outbound is paused", () => {
    const c = { name: "Banks", autonomyMode: "batch", autoApproveThreshold: null, dailySendCap: 20 };
    const until = new Date(SAT.getTime() + HOUR);
    expect(activateMessage(c, { timezone: NY, outsideHoursUntil: until }, SAT.getTime())).toContain("Sending outside hours is on until 12:00 PM, so until then it doesn't wait for the window.");
    expect(activateMessage(c, { timezone: NY, outsideHoursUntil: until, outboundPausedAt: SAT }, SAT.getTime())).not.toContain("outside hours");
    expect(activateMessage(c, { timezone: NY, outsideHoursUntil: until }, until.getTime())).not.toContain("outside hours");
    expect(outsideHoursEnd(null, 0)).toBeNull();
    expect(clockAt(SAT, "Not/AZone")).toBe("4:00 PM");
  });
});

describe("who may, and where", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

  it("is an admin's to change, for 1, 2, 4 or 8 hours, and not while paused", async () => {
    const src = read("./routers/outsideHours.ts");
    for (const p of ["waiting: adminWsProcedure", "start: adminWsProcedure", "stop: adminWsProcedure", "status: workspaceProcedure"]) expect(src).toContain(p);
    const caller = (role: string) => appRouter.createCaller({ user: { id: 20, role: "user", name: "A", email: "a@x.example", openId: "o", mfaTotpEnabledAt: null }, req: { headers: { "x-workspace-id": String(WS) }, ip: "203.0.113.9", socket: {} }, res: {}, __role: role } as never);
    rows("users").push({ id: 20, name: "A", email: "a@x.example", isActive: true });
    rows("workspaces").push({ id: WS, name: "LSI", slug: "lsi", archivedAt: null });
    rows("workspace_members").push({ id: 1, workspaceId: WS, userId: 20, role: "admin", deactivatedAt: null });
    await expect(caller("admin").outsideHours.start({ hours: 3 })).rejects.toThrow(/1, 2, 4 or 8/);
    await caller("admin").outsideHours.start({ hours: 4 });
    expect(iso(settings().outsideHoursUntil)).toBe("2027-01-02T20:00:00.000Z");
    await caller("admin").outsideHours.stop();
    settings().outboundPausedAt = SAT;
    await expect(caller("admin").outsideHours.start({ hours: 1 })).rejects.toThrow(/paused/);
    expect(settings().outsideHoursUntil).toBeNull();
    settings().outboundPausedAt = null;
    rows("workspace_members")[0].role = "rep";
    await expect(caller("rep").outsideHours.start({ hours: 1 })).rejects.toThrow();
    expect(settings().outsideHoursUntil).toBeNull();
  });

  it("calls to prospects keep their own hours", () => {
    expect(read("./services/aiCallDialer.ts")).toContain("if (!isWithinCallingHours(nowMs, r.timezone))");
    expect(read("./services/aiCallDialer.ts")).not.toContain("utsideHours");
  });

  it("is in the top bar, the status bar and Settings, and nothing is switched on without the confirm", () => {
    const shell = read("../client/src/components/usip/Shell.tsx");
    expect(shell.slice(shell.indexOf("<header"), shell.indexOf("</header>"))).toContain("<OutsideHoursHeaderButton />");
    expect(read("../client/src/components/usip/SendingStatusBar.tsx")).toContain('{b.key === "outside_window" ? <> <OutsideHoursLink /></> : null}');
    expect(read("../client/src/pages/usip/Settings.tsx")).toContain("<OutsideHoursCard />");
    const ui = read("../client/src/components/usip/OutsideHours.tsx");
    const from = ui.indexOf("<AlertDialogFooter>"), to = ui.indexOf("</AlertDialogFooter>");
    expect(from).toBeGreaterThan(-1);
    expect(ui.slice(from, to)).toContain("start.mutate({ hours })");
    expect(ui.match(/start\.mutate\(/g)).toHaveLength(1);
    expect(ui.match(/stop\.mutate\(/g)).toHaveLength(1);
  });
});
