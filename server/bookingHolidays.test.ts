/**
 * A booking link offers no public holiday, unless its owner switches that off
 * (owner, 2026-12-27). Meeting proposals had skipped them since the day
 * before; the public page still offered New Year's Day.
 *
 * The rule sits in openSlotsForLink, so the page, the chat agent, the
 * booking's own reschedule page and the check before a booking is accepted
 * all follow it. The real functions run against the SQL-evaluating fake.
 */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, invites: [] as number[] };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./services/bookingConfirmationEmail", async (a) => ({
  ...(await a<typeof import("./services/bookingConfirmationEmail")>()),
  sendBookingConfirmationEmail: async () => ({ ok: true as const, fromEmail: "rep@example.com" }),
}));
vi.mock("./services/meetingScheduler", async (a) => ({
  ...(await a<typeof import("./services/meetingScheduler")>()),
  sendMeetingInvite: async (_ws: number, meetingId: number, at: string) => { h.invites.push(meetingId); return { sent: false, scheduledAt: at }; },
}));

import { generateSlots, localDateOf, wallTimeToUtcMs } from "@shared/availability";
import { bookingHolidayNote } from "@shared/publicHolidays";
import { bookingLinks } from "../drizzle/schema";
import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { MIGRATIONS } from "./_core/rawMigrations";
import { appRouter } from "./routers";
import { bookSlotForLink, openSlotsForLink, rescheduleBookingByToken } from "./routers/bookingLinks";

const WS = 2, OTHER = 4, REP = 7, MATE = 8;
const NY = "America/New_York";
const rows = (t: string) => h.db.rowsOf(t) as any[];
const link = () => rows("booking_links")[0];
const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
/** The calendar days a list of slots falls on, as read in a zone. */
const daysOf = (slots: string[], tz: string) => new Set(slots.map((s) => { const { y, m, d } = localDateOf(tz, Date.parse(s)); return `${y}-${m}-${d}`; }));
const at = (tz: string, y: number, m: number, d: number, hour: number) => new Date(wallTimeToUtcMs(tz, y, m, d, hour * 60));
const caller = (userId = REP) => appRouter.createCaller({
  user: { id: userId, openId: `local:${userId}`, name: "Rep", email: "rep@example.com", role: "user", loginMethod: "password" },
  req: { headers: { "x-workspace-id": String(WS) }, protocol: "https", ip: "10.0.0.9", socket: { remoteAddress: "10.0.0.9" } }, res: {},
} as never);

/** Sunday 27 December 2026, 11:00 in New York. */
const NOW = Date.UTC(2026, 11, 27, 16, 0);

beforeEach(() => {
  h.db = makeSqlFakeDb({ realMembers: true });
  h.invites = [];
  for (const id of [WS, OTHER]) rows("workspaces").push({ id, name: "W", slug: `w${id}`, ownerUserId: REP, archivedAt: null, plan: "trial" });
  for (const id of [REP, MATE]) {
    rows("users").push({ id, name: "Rep", openId: `local:${id}`, email: `rep${id}@example.com`, role: "user" });
    rows("workspace_members").push({ id, workspaceId: WS, userId: id, role: "rep", deactivatedAt: null, inviteToken: null, lastActiveAt: new Date(NOW) });
  }
  rows("booking_links").push({
    id: 3, workspaceId: WS, userId: REP, slug: "rep-7", title: "Intro call", description: null, durationMin: 30,
    active: true, bookingCount: 0, timezone: NY, startHour: 10, endHour: 16, workDays: "1,2,3,4,5", skipHolidays: true,
  });
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
});
afterEach(() => { vi.useRealTimers(); });

describe("the times a booking link offers", () => {
  it("leaves New Year's Day out, and keeps the working days either side", async () => {
    const days = daysOf(await openSlotsForLink(link()), NY);
    expect(days.has("2027-1-1")).toBe(false);
    expect(days.has("2026-12-31")).toBe(true);
    expect(days.has("2027-1-4")).toBe(true);
  });

  it("switched off, the holiday is offered like any other working day, and nothing else changes", async () => {
    const on = await openSlotsForLink(link());
    link().skipHolidays = false;
    const off = await openSlotsForLink(link());
    const added = off.filter((s) => !on.includes(s));
    expect([...daysOf(added, NY)]).toEqual(["2027-1-1"]);
    expect(added).toHaveLength(12); // 10:00 to 16:00 in half hours
    expect(off.filter((s) => !added.includes(s))).toEqual(on);
  });

  it("in a US zone it also blocks the weekday a weekend holiday is observed on; elsewhere that is a working day", async () => {
    // 4 July 2026 is a Saturday, observed on Friday the 3rd.
    const now = Date.UTC(2026, 5, 28, 16, 0);
    expect(daysOf(await openSlotsForLink(link(), now), NY).has("2026-7-3")).toBe(false);
    link().timezone = "Europe/London";
    expect(daysOf(await openSlotsForLink(link(), now), "Europe/London").has("2026-7-3")).toBe(true);
  });

  it("reads the day in the link's own zone: the evening of 31 December in Honolulu is already the 1st in UTC", async () => {
    Object.assign(link(), { timezone: "Pacific/Honolulu", startHour: 9, endHour: 24 });
    const slots = await openSlotsForLink(link());
    expect(slots).toContain(at("Pacific/Honolulu", 2026, 12, 31, 20).toISOString());
    // And the evening of the holiday itself, the 2nd in UTC, is still the holiday.
    expect(slots).not.toContain(at("Pacific/Honolulu", 2027, 1, 1, 20).toISOString());
  });

  it("with no zone saved the hours are UTC, and New Year's Day is still left out", async () => {
    link().timezone = null;
    expect(daysOf(await openSlotsForLink(link()), "UTC").has("2027-1-1")).toBe(false);
  });

  it("a skipped day uses up none of the slot limit", () => {
    const opts = { timezone: NY, startHour: 10, endHour: 16, maxSlots: 12 };
    const from = Date.UTC(2027, 0, 1, 5, 0); // midnight in New York, 1 January
    const plain = generateSlots([], 30, from, opts);
    const skipped = generateSlots([], 30, from, { ...opts, skipDate: (y, m, d) => y === 2027 && m === 1 && d === 1 });
    expect([...daysOf(plain, NY)]).toEqual(["2027-1-1"]);
    expect([...daysOf(skipped, NY)]).toEqual(["2027-1-4"]);
    expect(skipped).toHaveLength(12);
  });
});

describe("a holiday time asked for anyway", () => {
  const holiday = at(NY, 2027, 1, 1, 11);
  const who = { name: "Ann Lee", email: "ann@example.com" };

  it("is refused by the server, not only left off the page, and creates nothing", async () => {
    await expect(bookSlotForLink(link(), { startAt: holiday, ...who })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(rows("meetings")).toHaveLength(0);
    expect(rows("leads")).toHaveLength(0);
    expect(h.invites).toEqual([]);
  });

  it("is booked when the owner has switched the block off", async () => {
    link().skipHolidays = false;
    const out = await bookSlotForLink(link(), { startAt: holiday, ...who });
    expect(out.scheduledAt).toBe(holiday.toISOString());
  });

  it("cannot be reached by moving an existing booking, which stays where it was", async () => {
    const before = at(NY, 2026, 12, 30, 11);
    const out = await bookSlotForLink(link(), { startAt: before, ...who });
    const token = out.manageUrl!.split("/").pop()!;
    await expect(rescheduleBookingByToken(token, holiday.toISOString())).rejects.toMatchObject({ code: "CONFLICT" });
    expect(new Date(rows("meetings")[0].scheduledAt).toISOString()).toBe(before.toISOString());
  });
});

describe("the switch", () => {
  it("saves off and on, on the caller's own link only", async () => {
    rows("booking_links").push(
      { ...link(), id: 4, userId: MATE, slug: "mate-8" },
      { ...link(), id: 5, workspaceId: OTHER, slug: "rep-7-other" },
    );
    await caller().bookingLinks.update({ skipHolidays: false });
    expect(rows("booking_links").map((l) => l.skipHolidays)).toEqual([false, true, true]);
    await caller().bookingLinks.update({ skipHolidays: true });
    expect(rows("booking_links").map((l) => l.skipHolidays)).toEqual([true, true, true]);
  });

  it("is left alone by a save that does not mention it", async () => {
    link().skipHolidays = false;
    await caller().bookingLinks.update({ title: "Quick chat" });
    expect(link()).toMatchObject({ title: "Quick chat", skipHolidays: false });
  });

  it("is on for every link there already is, and for a new one", () => {
    expect(bookingLinks.skipHolidays.notNull).toBe(true);
    expect(bookingLinks.skipHolidays.default).toBe(true);
    const m = MIGRATIONS.find((x) => x.name === "0466_booking_link_holidays.sql");
    expect(m?.statements).toEqual(["ALTER TABLE `booking_links` ADD COLUMN `skipHolidays` boolean NOT NULL DEFAULT true"]);
  });

  it("says which days it blocks where the link is, and what off means", () => {
    expect(bookingHolidayNote(true, NY)).toMatch(/US federal holiday, or on the weekday it's observed/);
    for (const tz of ["Europe/London", "UTC", null]) expect(bookingHolidayNote(true, tz)).toMatch(/New Year's Day or Christmas Day\./);
    expect(bookingHolidayNote(false, NY)).toMatch(/^People can book you on a public holiday/);
    expect(bookingHolidayNote(false, "Europe/London")).toBe(bookingHolidayNote(false, NY));
  });

  it("is in the Availability window, which opens on what is saved", () => {
    const src = read("client/src/pages/usip/MeetingsV2.tsx");
    const from = src.indexOf("function AvailabilityDialog(");
    expect(from).toBeGreaterThan(-1);
    const dialog = src.slice(from);
    expect(dialog).toContain('<Switch id="booking-skip-holidays" aria-describedby="booking-skip-holidays-note" checked={skipHolidays} onCheckedChange={setSkipHolidays} />');
    expect(dialog).toContain('<Label htmlFor="booking-skip-holidays">Block public holidays</Label>');
    expect(dialog).toContain("{bookingHolidayNote(skipHolidays, tz)}");
    expect(dialog).toContain("save.mutate({ timezone: tz, startHour, endHour, workDays: days, skipHolidays })");
    const show = dialog.slice(dialog.indexOf("const show = () => {"), dialog.indexOf("return ("));
    for (const set of ["setTz(", "setStartHour(", "setEndHour(", "setDays(", "setSkipHolidays(link?.skipHolidays ?? true)", "setOpen(true)"]) expect(show).toContain(set);
    expect(dialog).toContain("onClick={show}");
  });
});
