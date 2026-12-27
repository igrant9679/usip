/**
 * A meeting goes on a calendar Velocity can write to (owner, 2026-12-25: fix 1
 * of eight). Connecting Microsoft 365 for OneDrive leaves a calendar that can
 * only be looked at. The booking code took whichever of a member's calendars
 * came first, so with that one first the proposal was emailed and the client's
 * Confirm then failed.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { meetingDay } from "./__fakes__/meetingDays";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, booked: [] as any[], read: [] as number[], busy: [] as any[] };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./services/workspaceTimezone", () => ({ getWorkspaceTimezone: async () => "UTC" }));
vi.mock("./calendarAdapter", async (a) => ({
  ...(await a<typeof import("./calendarAdapter")>()),
  // As the real one: a calendar with no way in throws on every call.
  createCalendarAdapter: (acc: any) => {
    const open = () => { if (!acc.unipileAccountId && !acc.caldavUrl) throw new Error("no address"); };
    return {
      listEvents: async () => { h.read.push(acc.id); open(); return h.busy; },
      createEvent: async (_cal: string, e: any) => { open(); h.booked.push({ on: acc.id, title: e.title }); return { externalId: "ev-1", htmlLink: null, meetingUrl: null }; },
    };
  },
}));
vi.mock("./services/meetingProposalEmail", async (a) => ({ ...(await a<typeof import("./services/meetingProposalEmail")>()), sendProposalEmail: async () => ({ ok: true }) }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { bookableCalendarFor, canBookOn, firstBookable } from "./services/bookableCalendar";
import { liveCalendarBusy } from "./services/calendarFreeBusy";
import { sendMeetingInvite, __resetLiveBusyCacheForTests } from "./services/meetingScheduler";

const WS = 2, REP = 1;
const DAY = 86_400_000;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const caller = () => appRouter.createCaller({
  user: { id: REP, openId: "u", email: "a@lsi.example", name: "A", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS), host: "app.example" } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);

const viewOnly = { id: 1, workspaceId: WS, userId: REP, provider: "outlook", label: "Microsoft 365", oauthScope: "msgraph", calendarId: null, unipileAccountId: null, caldavUrl: null, caldavUsername: null, caldavPassword: null, createdAt: new Date() };
const mailbox = { ...viewOnly, id: 2, label: "Mailbox", oauthScope: null, unipileAccountId: "acc-1" };
const caldav = { ...viewOnly, id: 3, label: "Apple", oauthScope: null, caldavUrl: "https://cal.example", caldavUsername: "a", caldavPassword: "sealed-password" };

/** 14:00 UTC on a weekday a few days ahead. */
const when = new Date(meetingDay(3, 1, { weekdays: true }) + 14 * 3_600_000);
const meeting = (over = {}) => rows("meetings").push({
  id: 9, workspaceId: WS, ownerUserId: REP, title: "Intro", status: "proposed", contactEmail: "ann@acme.example", contactName: "Ann Lee", durationMin: 30,
  proposedTimes: [when.toISOString()], scheduledAt: null, meetingUrl: null, inviteMessage: null, relatedType: null, relatedId: null, createdAt: new Date(), ...over,
});

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { [WS]: "admin" }, wsId: () => WS });
  h.booked = []; h.read = []; h.busy = [];
  __resetLiveBusyCacheForTests();
  rows("workspaces").push({ id: WS, name: "LSI", slug: "lsi", ownerUserId: REP, archivedAt: null, plan: "trial" });
  rows("users").push({ id: REP, name: "A", email: "a@lsi.example" });
  rows("contacts").push({ id: 1, workspaceId: WS, email: "ann@acme.example", emailVerificationStatus: "valid", emailVerifiedAt: null });
});

describe("which calendar", () => {
  it("one connected through the mailbox, or a CalDAV one with its whole sign-in", () => {
    expect([viewOnly, mailbox, caldav, { ...caldav, caldavPassword: null }, { ...caldav, caldavUsername: null }].map(canBookOn)).toEqual([false, true, true, false, false]);
    expect(firstBookable([caldav, viewOnly, mailbox] as any)?.id).toBe(2);
    expect(firstBookable([viewOnly] as any)).toBeNull();
  });

  it("the member's own, in this workspace", async () => {
    rows("calendar_accounts").push({ ...mailbox, id: 1, userId: 99 }, { ...mailbox, id: 2, workspaceId: 4 }, { ...caldav }, { ...viewOnly, id: 4 });
    expect((await bookableCalendarFor(h.db, WS, REP))?.id).toBe(3);
  });
});

describe("with the view-only one first", () => {
  it("an accepted time is booked on the other", async () => {
    rows("calendar_accounts").push({ ...viewOnly }, { ...mailbox });
    meeting({ scheduledAt: when });
    expect(await sendMeetingInvite(WS, 9)).toMatchObject({ sent: true });
    expect(h.booked).toEqual([{ on: 2, title: "Intro" }]);
  });

  it("the times offered are checked against the one that can be read", async () => {
    rows("calendar_accounts").push({ ...viewOnly }, { ...mailbox });
    h.busy = [{ startAt: when, endAt: new Date(when.getTime() + 3_600_000) }];
    const live = await liveCalendarBusy(WS, REP, new Date(when.getTime() - DAY), new Date(when.getTime() + DAY), { fresh: true });
    expect(live).toMatchObject({ read: "ok", busy: [{ startAt: when }] });
    meeting();
    expect(await sendMeetingInvite(WS, 9)).toMatchObject({ sent: false, reason: "all_times_taken" });
    expect(new Set(h.read)).toEqual(new Set([2]));
  });

  it("with only that one, the proposal is not emailed: it says no calendar is connected", async () => {
    rows("calendar_accounts").push({ ...viewOnly });
    meeting();
    expect(await sendMeetingInvite(WS, 9)).toMatchObject({ sent: false, reason: "no_calendar_connected" });
    expect(rows("meetings")[0].status).toBe("proposed");
    expect(await liveCalendarBusy(WS, REP, new Date(), when, { fresh: true })).toEqual({ busy: [], read: "no_calendar" });
  });
});

describe("the Calendar page", () => {
  it("is told which calendars take events, and none of their sign-in", async () => {
    rows("calendar_accounts").push({ ...viewOnly }, { ...mailbox }, { ...caldav });
    const list = await caller().calendar.listAccounts({} as any);
    expect(Object.fromEntries(list.map((c: any) => [c.id, c.canBook]))).toEqual({ 1: false, 2: true, 3: true });
    expect(JSON.stringify(list)).not.toContain("sealed-password");
    expect(Object.keys(list[0]).filter((k) => /^caldav/i.test(k))).toEqual([]);
  });
});
