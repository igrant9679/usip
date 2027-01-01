/**
 * Booking a meeting ends the person's running sequences at once (owner ask
 * 2026-12-12; stopSequencesForBooking, server/sequenceConditions.ts).
 *
 * The step check (sequenceBookingStop.test.ts) ended them when their next step
 * came due, so someone who booked on Monday read as Active until Thursday.
 * Pinned here: who is ended and who is held, that it can never fail a booking,
 * every path that books a meeting, on the SQL fake, and that no file writes a
 * booked status onto a meeting without it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => ({ db: null as any, answer: "none" as string, calendarDown: false, audits: [] as any[] }));

vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async (a: unknown) => { h.audits.push(a); } }));
vi.mock("./_core/workspaceArchive", async (a) => ({ ...(await a<typeof import("./_core/workspaceArchive")>()), archivedWorkspaceIds: async () => new Set<number>(), isWorkspaceLive: async () => true }));
vi.mock("./services/workspaceTimezone", async (a) => ({ ...(await a<typeof import("./services/workspaceTimezone")>()), getWorkspaceTimezone: async () => "UTC" }));
vi.mock("./services/outboundPause", async (a) => ({ ...(await a<typeof import("./services/outboundPause")>()), isOutboundPaused: async () => false, assertOutboundNotPaused: async () => {}, assertOutboundNotPausedFor: async () => {} }));
vi.mock("./services/workflowEngine", async (a) => ({ ...(await a<typeof import("./services/workflowEngine")>()), fireRecordCreated: async () => {} }));
vi.mock("./services/leadBridge", async (a) => ({ ...(await a<typeof import("./services/leadBridge")>()), bridgeLeadToRecords: async () => {} }));
vi.mock("./services/leadScoring", async (a) => ({ ...(await a<typeof import("./services/leadScoring")>()), scoreNewLeadInBackground: async () => {} }));
vi.mock("./services/bookingConfirmationEmail", async (a) => ({
  ...(await a<typeof import("./services/bookingConfirmationEmail")>()),
  sendBookingConfirmationEmail: async () => ({ ok: true as const, fromEmail: "rep@lsi.example" }),
}));
vi.mock("./routers/are/execution", async (a) => ({ ...(await a<typeof import("./routers/are/execution")>()), attributeMeetingBookingToAre: async () => {} }));
vi.mock("./calendarAdapter", async (a) => ({
  ...(await a<typeof import("./calendarAdapter")>()),
  createCalendarAdapter: () => ({
    listEvents: async () => [],
    createEvent: async (_c: string, e: any) => {
      if (h.calendarDown) throw new Error("calendar down");
      return { externalId: "evt-1", title: e.title, description: e.description ?? null, location: null, meetingUrl: null, startAt: e.startAt, endAt: e.endAt, allDay: false, attendees: [] };
    },
    getEvent: async () => ({ externalId: "evt-1", title: "Intro", startAt: new Date(), endAt: new Date(), attendees: [{ email: "ann@acme.example", responseStatus: h.answer }] }),
    updateEvent: async (_c: string, id: string, e: any) => ({ externalId: id, ...e }),
    deleteEvent: async () => {},
  }),
}));

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { bookSlotForLink, openSlotsForLink } from "./routers/bookingLinks";
import { stopSequencesForBooking } from "./sequenceConditions";
import { __resetCalendarFreeBusyCacheForTests } from "./services/calendarFreeBusy";
import { draftHoldReason } from "./services/draftSend";
import { syncInviteResponses } from "./services/meetingResponses";
import { confirmProposalPick } from "./services/meetingScheduler";
import { BOOKED_EXIT_REASON } from "@shared/sequenceBookingStop";
import { BOOKED_MEETING_STATUSES } from "@shared/meetingStatus";

const LSI = 2;
const CF = 4;
const REP = 21;
const DAY = 86_400_000;
const ANN = "ann@acme.example";
const T0 = new Date("2026-10-27T15:00:00Z").getTime(); // a Tuesday
const AT = new Date("2026-10-29T14:00:00Z");

const rows = (t: string) => h.db.rowsOf(t) as any[];
const row = (t: string, id: number) => rows(t).find((r) => r.id === id);
const email = { type: "email", subject: "Step", body: "Hi" };

function seq(id: number, over: Record<string, unknown> = {}) {
  rows("sequences").push({
    id, workspaceId: LSI, name: `Sequence ${id}`, description: null, status: "active", steps: [email, { type: "wait", days: 3 }, email], settings: {},
    dailyCap: null, ownerUserId: REP, assignedToUserId: null, enrollmentTrigger: null, exitConditions: null,
    isTemplate: false, visibility: "team", sourceTemplateId: null, enrolledCount: 0, createdAt: new Date(), updatedAt: new Date(), ...over,
  });
}
/** Between steps: not due for two days, so only the booking itself can end it. */
function enr(id: number, sequenceId: number, who: Record<string, number>, over: Record<string, unknown> = {}) {
  rows("enrollments").push({
    id, workspaceId: LSI, sequenceId, contactId: null, leadId: null, prospectId: null, status: "active",
    currentStep: 2, startedAt: new Date(T0 - 7 * DAY), nextActionAt: new Date(T0 + 2 * DAY), resumeAt: null, exitReason: null, ...who, ...over,
  });
}
function meeting(id: number, over: Record<string, unknown> = {}) {
  const m = {
    id, workspaceId: LSI, ownerUserId: REP, relatedType: null, relatedId: null, contactName: "Ann Lee", contactEmail: null,
    company: null, title: "Intro", status: "scheduled", proposedTimes: null, scheduledAt: AT, durationMin: 30,
    meetingUrl: null, location: null, inviteMessage: null, source: "ai", aiReasoning: null, aiConfidence: null, inviteSent: false,
    attendeeResponse: "none", attendeeRespondedAt: null, proposalToken: null, proposalSentAt: null, disposition: null, manageToken: null,
    calendarEventId: null, calendarAccountId: null, reminderSentAt: null, createdAt: new Date(T0 - DAY), updatedAt: new Date(T0 - DAY), ...over,
  };
  rows("meetings").push(m);
  return m;
}
const calendar = () => rows("calendar_accounts").push({ id: 11, workspaceId: LSI, userId: REP, provider: "outlook", calendarId: null, unipileAccountId: "acc-1" });
const event = () => rows("calendar_events").push({ id: 5, workspaceId: LSI, userId: REP, calendarAccountId: 11, externalId: "evt-1", title: "Intro", startAt: AT, endAt: AT, attendees: [] });

const caller = () => appRouter.createCaller({
  user: rows("users").find((u) => u.id === REP),
  req: { protocol: "https", headers: { "x-workspace-id": String(LSI) }, socket: { remoteAddress: "127.0.0.1" } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const anon = () => appRouter.createCaller({ user: null, req: { headers: {}, socket: { remoteAddress: "127.0.0.1" } }, res: {} } as unknown as TrpcContext);

const booked = (id: number) => expect(row("enrollments", id), `enrolment ${id}`).toMatchObject({ status: "exited", exitReason: BOOKED_EXIT_REASON, currentStep: 2 });
const running = (id: number) => expect(row("enrollments", id), `enrolment ${id}`).toMatchObject({ status: "active", exitReason: null });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(T0));
  h.db = makeSqlFakeDb({ realMembers: true });
  h.answer = "none";
  h.audits = [];
  h.calendarDown = false;
  __resetCalendarFreeBusyCacheForTests();
  rows("workspaces").push({ id: LSI, name: "LSI Media", slug: "lsi", ownerUserId: REP, archivedAt: null, plan: "trial" });
  rows("users").push({ id: REP, openId: "local:21", name: "Rep Host", email: "rep@lsi.example", role: "user", loginMethod: "password", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() });
  rows("workspace_members").push({ id: 1, workspaceId: LSI, userId: REP, role: "admin", title: null, quota: null, deactivatedAt: null, lastActiveAt: new Date(), inviteToken: null, inviteExpiresAt: null, createdAt: new Date() });
  rows("contacts").push(
    { id: 101, workspaceId: LSI, firstName: "Ann", lastName: "Lee", email: ANN },
    { id: 102, workspaceId: LSI, firstName: "Bob", lastName: "Ray", email: "bob@beta.example" },
    { id: 103, workspaceId: CF, firstName: "Ann", lastName: "Lee", email: ANN },
  );
  rows("leads").push({ id: 201, workspaceId: LSI, firstName: "Ann", lastName: "Lee", email: ANN, company: "Acme" });
  rows("prospects").push({ id: 301, workspaceId: LSI, firstName: "Ann", lastName: "Lee", email: ANN, companyDomain: "acme.example", company: "Acme" });
  seq(1);
});
afterEach(() => { vi.useRealTimers(); });

/* ═══ Who is ended ══════════════════════════════════════════════════════════ */

describe("who a booking ends (stopSequencesForBooking)", () => {
  it("the person, by the meeting's record, though their next step is days away; nobody else", async () => {
    enr(11, 1, { contactId: 101 });
    enr(12, 1, { contactId: 102 });
    meeting(1, { relatedType: "contact", relatedId: 101 });
    expect(await stopSequencesForBooking(h.db, LSI, 1)).toBe(1);
    booked(11);
    running(12);
  });

  it("by the email on the meeting: as a contact, a lead and a prospect, in every sequence", async () => {
    seq(2);
    enr(11, 1, { contactId: 101 });
    enr(12, 1, { leadId: 201 });
    enr(13, 2, { prospectId: 301 });
    enr(14, 2, { contactId: 102 });
    meeting(1, { contactEmail: ANN });
    expect(await stopSequencesForBooking(h.db, LSI, 1)).toBe(3);
    booked(11); booked(12); booked(13);
    running(14);
  });

  it("scheduled, rescheduled, held and no-show are bookings; proposed, invited and cancelled are not", async () => {
    enr(11, 1, { contactId: 101 });
    for (const [i, status] of ["proposed", "invited", "cancelled"].entries()) {
      meeting(i + 1, { relatedType: "contact", relatedId: 101, status });
      expect(await stopSequencesForBooking(h.db, LSI, i + 1), status).toBe(0);
    }
    running(11);
    for (const [i, status] of BOOKED_MEETING_STATUSES.entries()) {
      rows("enrollments").length = 0;
      rows("meetings").length = 0;
      enr(11, 1, { contactId: 101 });
      meeting(20 + i, { relatedType: "contact", relatedId: 101, status });
      expect(await stopSequencesForBooking(h.db, LSI, 20 + i), status).toBe(1);
      booked(11);
    }
  });

  it("the same rule as the step check: the sequence's switch, and only a booking made or held since they enrolled", async () => {
    seq(2, { settings: { stopOnBooking: false } });
    enr(11, 2, { contactId: 101 });
    enr(12, 1, { contactId: 102 });
    meeting(1, { relatedType: "contact", relatedId: 101 });
    meeting(2, { relatedType: "contact", relatedId: 102, status: "completed", createdAt: new Date(T0 - 30 * DAY), scheduledAt: new Date(T0 - 29 * DAY) });
    expect(await stopSequencesForBooking(h.db, LSI, 1)).toBe(0);
    expect(await stopSequencesForBooking(h.db, LSI, 2)).toBe(0);
    running(11); running(12);
  });

  it("a paused sequence holds its people; a paused or finished person stays as they were", async () => {
    seq(2, { status: "paused" });
    seq(3, { status: "draft" });
    enr(11, 2, { contactId: 101 });
    enr(12, 3, { contactId: 101 });
    enr(13, 1, { contactId: 101 }, { status: "paused" });
    enr(14, 1, { contactId: 101 }, { status: "finished" });
    meeting(1, { relatedType: "contact", relatedId: 101 });
    expect(await stopSequencesForBooking(h.db, LSI, 1)).toBe(0);
    running(11); running(12);
    expect(row("enrollments", 13)).toMatchObject({ status: "paused", exitReason: null });
    expect(row("enrollments", 14)).toMatchObject({ status: "finished", exitReason: null });
  });

  it("stays inside the workspace: not another's meeting, and not another's people with the same address", async () => {
    rows("sequences").push({ ...row("sequences", 1), id: 9, workspaceId: CF });
    enr(11, 1, { contactId: 101 });
    enr(12, 9, { contactId: 103 }, { workspaceId: CF });
    meeting(1, { workspaceId: CF, contactEmail: ANN });
    expect(await stopSequencesForBooking(h.db, LSI, 1)).toBe(0);
    running(11);
    meeting(2, { contactEmail: ANN });
    expect(await stopSequencesForBooking(h.db, LSI, 2)).toBe(1);
    booked(11);
    running(12);
  });

  it("a meeting about no person, or about a company, ends nothing", async () => {
    enr(11, 1, { contactId: 101 });
    meeting(1);
    meeting(2, { relatedType: "account", relatedId: 101 });
    expect(await stopSequencesForBooking(h.db, LSI, 1)).toBe(0);
    expect(await stopSequencesForBooking(h.db, LSI, 2)).toBe(0);
    running(11);
  });

  it("never fails the booking: a database error is logged and answers 0", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = { select: () => { throw new Error("gone away"); } } as any;
    await expect(stopSequencesForBooking(broken, LSI, 1)).resolves.toBe(0);
    expect(String(log.mock.calls[0]?.[0])).toContain("meeting 1 is booked");
    log.mockRestore();
  });

  it("a draft of theirs is refused for the booking, in words; any other exit keeps its own", async () => {
    enr(11, 1, { contactId: 101 });
    enr(12, 1, { contactId: 102 }, { status: "exited" });
    meeting(1, { relatedType: "contact", relatedId: 101 });
    await stopSequencesForBooking(h.db, LSI, 1);
    expect(await draftHoldReason(h.db, { workspaceId: LSI, sequenceId: 1, enrollmentId: 11 })).toBe("the person has booked a meeting, so their sequence has ended");
    expect(await draftHoldReason(h.db, { workspaceId: LSI, sequenceId: 1, enrollmentId: 12 })).toBe("the person's enrolment has ended");
  });
});

/* ═══ Every way a meeting gets booked ═══════════════════════════════════════ */

describe("every way a meeting gets booked stops them then", () => {
  beforeEach(() => enr(11, 1, { contactId: 101 }));

  const link = () => {
    rows("booking_links").push({
      id: 1, workspaceId: LSI, userId: REP, slug: "rep", title: "Intro call", description: null, durationMin: 30, bufferMin: 0, minNoticeHours: 0, maxDaysAhead: 14,
      availability: null, startHour: 9, endHour: 17, workdays: [1, 2, 3, 4, 5], timezone: "UTC", active: true, enabled: true, createdAt: new Date(), updatedAt: new Date(),
    });
    return rows("booking_links")[0];
  };
  const book = async () => {
    const l = link();
    const slots = await openSlotsForLink(l);
    expect(slots.length).toBeGreaterThan(3);
    await bookSlotForLink(l, { name: "Ann Lee", email: ANN, startAt: new Date(slots[0]!) } as any);
    return { slots, m: rows("meetings")[0] };
  };

  it("the booking page, with no calendar connected", async () => {
    const { m } = await book();
    expect(m.status).toBe("scheduled");
    booked(11);
  });

  it("the booking page, with the calendar invite sent", async () => {
    calendar();
    const { m } = await book();
    expect(m).toMatchObject({ status: "scheduled", inviteSent: true });
    booked(11);
  });

  it("the booking page, when the calendar refuses: still booked, still stopped", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    calendar();
    h.calendarDown = true;
    const { m } = await book();
    expect(m.status).toBe("scheduled");
    expect(m.inviteSent).toBeFalsy();
    booked(11);
    log.mockRestore();
  });

  it("the booker moving their own meeting, for a sequence they joined since", async () => {
    const { slots, m } = await book();
    enr(12, 1, { contactId: 101 }, { startedAt: new Date(T0) });
    await anon().bookingLinks.manageReschedule({ token: m.manageToken, startAt: slots[3]! });
    expect(m.status).toBe("rescheduled");
    booked(12);
  });

  it("a time picked from a proposal email", async () => {
    calendar();
    const m = meeting(1, { contactEmail: ANN, status: "invited", scheduledAt: null, proposedTimes: [AT.toISOString()], proposalToken: "a".repeat(64), proposalSentAt: new Date(T0 - DAY), inviteSent: true });
    expect(await confirmProposalPick("a".repeat(64), AT.toISOString())).toMatchObject({ ok: true });
    expect(m.status).toBe("scheduled");
    booked(11);
  });

  it("an invite accepted on the calendar; a declined or unanswered one changes nothing", async () => {
    calendar();
    event();
    const m = meeting(1, { contactEmail: ANN, status: "invited", inviteSent: true, calendarEventId: 5, calendarAccountId: 11 });
    await syncInviteResponses();
    running(11);
    h.answer = "accepted";
    await syncInviteResponses();
    expect(m.status).toBe("scheduled");
    booked(11);
  });

  it("a declined invite leaves them in the sequence", async () => {
    calendar();
    event();
    const m = meeting(1, { contactEmail: ANN, status: "invited", inviteSent: true, calendarEventId: 5, calendarAccountId: 11 });
    h.answer = "declined";
    await syncInviteResponses();
    expect(m.status).toBe("cancelled");
    running(11);
  });

  it("a rep adding a meeting with a time; one with no time is only a proposal", async () => {
    await caller().meetings.create({ title: "Intro", relatedType: "contact", relatedId: 101 });
    running(11);
    await caller().meetings.create({ title: "Intro", relatedType: "contact", relatedId: 101, scheduledAt: AT.toISOString() });
    booked(11);
  });

  it("a rep setting a proposal's time", async () => {
    meeting(1, { relatedType: "contact", relatedId: 101, status: "proposed", scheduledAt: null });
    await caller().meetings.reschedule({ id: 1, scheduledAt: AT.toISOString() });
    expect(row("meetings", 1).status).toBe("rescheduled");
    booked(11);
  });

  it("a rep moving an invite nobody has accepted: it still waits for a yes, so nothing ends", async () => {
    const later = new Date(AT.getTime() + DAY), m = meeting(1, { relatedType: "contact", relatedId: 101, status: "invited", attendeeResponse: "tentative" });
    await caller().meetings.reschedule({ id: 1, scheduledAt: later.toISOString() });
    expect([m.status, m.scheduledAt]).toEqual(["invited", later]);
    running(11);
    expect(h.audits).toEqual([expect.objectContaining({ actorUserId: REP, entityType: "meeting", entityId: 1, before: { scheduledAt: AT }, after: expect.objectContaining({ scheduledAt: later }) })]);
    // One whose times were only sent has no time yet: giving it one books it.
    meeting(2, { relatedType: "contact", relatedId: 101, status: "invited", scheduledAt: null });
    await caller().meetings.reschedule({ id: 2, scheduledAt: later.toISOString() });
    expect(row("meetings", 2).status).toBe("rescheduled");
    booked(11);
  });

  it("a rep marking a meeting held, or a no-show", async () => {
    meeting(1, { relatedType: "contact", relatedId: 101, status: "invited" });
    await caller().meetings.complete({ id: 1 });
    booked(11);
    enr(12, 1, { contactId: 102 });
    meeting(2, { relatedType: "contact", relatedId: 102, status: "invited" });
    await caller().meetings.complete({ id: 2, disposition: "no_show" });
    booked(12);
  });

  it("cancelling ends nothing", async () => {
    meeting(1, { relatedType: "contact", relatedId: 101, status: "invited" });
    await caller().meetings.cancel({ id: 1 });
    running(11);
  });
});

/* ═══ No path left out ══════════════════════════════════════════════════════ */

describe("no file books a meeting without it", () => {
  const SERVER = join(__dirname);
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === "__fakes__" || e.name === "node_modules" ? [] : files(p);
    return /\.ts$/.test(e.name) && !/\.test\.ts$/.test(e.name) ? [p] : [];
  });
  /** Each write to `meetings`, up to the end of its statement. */
  const writes = (src: string) => [...src.matchAll(/\.(?:update|insert)\(meetings\)[\s\S]*?;/g)].map((m) => m[0]);
  const BOOKS = new RegExp(`["'](?:${BOOKED_MEETING_STATUSES.join("|")})["']|\\{ status,|\\.set\\(set\\b`);

  it("every file that writes a booked status onto a meeting calls stopSequencesForBooking", () => {
    const found: string[] = [];
    for (const f of files(SERVER)) {
      const src = readFileSync(f, "utf8");
      if (!writes(src).some((w) => BOOKS.test(w))) continue;
      const name = f.slice(SERVER.length + 1).replace(/\\/g, "/");
      // Made-up rows for the demo workspace, whose sequences send nothing.
      if (name === "demoSeedExtras.ts") continue;
      found.push(name);
      // An invite accepted by email goes through the same step as one the calendar reports, which stops them.
      expect(src, name).toContain(name === "services/inviteAnswers.ts" ? "await inviteAccepted(db, " : "await stopSequencesForBooking(db, ");
    }
    // The scan sees the writers there are; a new one shows up here too.
    expect(found.sort()).toEqual(["routers/bookingLinks.ts", "routers/meetings.ts", "services/inviteAnswers.ts", "services/meetingResponses.ts", "services/meetingScheduler.ts"]);
  });
});
