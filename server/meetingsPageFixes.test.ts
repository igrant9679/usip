/**
 * The Meetings page fixes (owner's yes, 2026-12-26), after going through one
 * workspace's 61 open proposals:
 *
 *   1 · an address marked invalid is not proposed to, and cannot be sent to;
 *   2 · no time is offered, or sent, on a public holiday;
 *   3 · someone who declined (on the page, on the calendar, or in a calendar
 *       answer that came by email) is not proposed again on its own;
 *   4 · dismissing keeps the row, so the autopilot leaves that person alone,
 *       and it can be put back; several can be dismissed at once;
 *   5 · every screen says why nothing was sent, in the same words.
 *
 * Real routers and scheduler over an in-memory database that evaluates their
 * SQL, on a fixed clock a few days before New Year. Made-up people only.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, emailed: [] as any[], audits: [] as any[] };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async (r: any) => { h.audits.push(r); } }));
vi.mock("./_core/llm", async (a) => ({ ...(await a<typeof import("./_core/llm")>()), invokeLLM: async () => { throw new Error("no model in tests"); } }));
vi.mock("./services/brandContext", async (a) => ({ ...(await a<typeof import("./services/brandContext")>()), buildBrandContext: async () => "" }));
vi.mock("./calendarAdapter", async (a) => ({
  ...(await a<typeof import("./calendarAdapter")>()),
  createCalendarAdapter: () => ({ listEvents: async () => [], createEvent: async () => { throw new Error("nothing goes on the calendar"); } }),
}));
vi.mock("./services/meetingProposalEmail", async (a) => ({
  ...(await a<typeof import("./services/meetingProposalEmail")>()),
  sendProposalEmail: async (input: any) => { h.emailed.push(input); return { ok: true, fromEmail: "owner@lsi.example", messageId: `m${h.emailed.length}` }; },
}));
vi.mock("./routers/are/execution", async (a) => ({ ...(await a<typeof import("./routers/are/execution")>()), attributeMeetingBookingToAre: async () => {} }));
vi.mock("./services/outboundPause", async (a) => ({
  ...(await a<typeof import("./services/outboundPause")>()),
  isOutboundPaused: async () => false, assertOutboundNotPaused: async () => {}, assertOutboundNotPausedFor: async () => {},
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { INVITE_OVERRIDES, MEETING_REFUSALS, meetingRefusalShort, meetingRefusalText } from "@shared/meetingInviteRefusal";
import { isUsTimezone, publicHolidayAt, publicHolidayOn } from "@shared/publicHolidays";
import { computeSlots, proposalIsOutdated, runMeetingAutopilotForWorkspace, sendMeetingInvite, __resetLiveBusyCacheForTests } from "./services/meetingScheduler";
import { calendarAnswer, declinedMeetings } from "./services/meetingStanding";
import { refusesUnattended } from "./services/assistantActionCatalog";

const NY = "America/New_York";
const WS = 2;
const ME = 1;
const NOW = new Date("2026-12-27T15:00:00Z");
/** 10:00 in New York (UTC−5 in winter) on a working day, and on New Year's Day. */
const WED = "2026-12-30T15:00:00.000Z";
const THU = "2026-12-31T15:00:00.000Z";
const NEW_YEAR = "2027-01-01T15:00:00.000Z";
const NEW_YEAR_PM = "2027-01-01T19:00:00.000Z";

const rows = (t: string) => h.db.rowsOf(t) as any[];
const caller = () => appRouter.createCaller({
  user: { id: ME, openId: "u", email: "owner@lsi.example", name: "Owner", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);

let nextId = 1000;
function person(first: string, score: number, over: Record<string, unknown> = {}) {
  const id = nextId++;
  rows("prospects").push({
    id, workspaceId: WS, firstName: first, lastName: "Test", email: `${first.toLowerCase()}@example.org`, company: `Co ${id}`, title: "VP",
    confidenceScore: score, verificationStatus: null, emailStatus: "valid", emailVerifiedAt: null, linkedContactId: null, linkedLeadId: null,
    createdAt: new Date(), updatedAt: new Date(), ...over,
  });
  return id;
}
/** A proposal to someone whose address is marked valid, unless a test has put that address on a record itself. */
function meeting(over: Record<string, unknown> = {}) {
  const id = nextId++;
  const to = String(over.contactEmail ?? "ada@example.org");
  if (![...rows("prospects"), ...rows("contacts")].some((r) => r.email === to)) {
    rows("contacts").push({ id: nextId++, workspaceId: WS, email: to, emailVerificationStatus: "valid", emailVerifiedAt: null });
  }
  rows("meetings").push({
    id, workspaceId: WS, ownerUserId: ME, relatedType: "prospect", relatedId: null, contactName: "Ada Test", contactEmail: "ada@example.org", company: "Co",
    title: `Intro ${id}`, status: "proposed", disposition: null, attendeeResponse: null, attendeeRespondedAt: null, proposedTimes: [WED, THU],
    scheduledAt: null, durationMin: 30, meetingUrl: null, inviteMessage: "Hi", source: "ai", inviteSent: false, proposalToken: null, proposalSentAt: null,
    minutes: null, createdAt: new Date(), updatedAt: new Date(), ...over,
  });
  return id;
}
const mail = (from: string, subject: string, at: string, workspaceId = WS) =>
  rows("email_replies").push({ id: nextId++, workspaceId, fromEmail: from, subject, receivedAt: new Date(at), meetingId: null, draftId: null, campaignId: null });
const row = (id: number) => rows("meetings").find((m) => m.id === id);
const found = async (limit = 8) => (await caller().meetings.previewFindMeetings({ limit })).candidates.map((c) => c.email);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  __resetLiveBusyCacheForTests();
  h.db = makeSqlFakeDb({ roles: { [WS]: "admin" }, wsId: () => WS });
  h.emailed = [];
  h.audits = [];
  rows("workspaces").push({ id: WS, name: "LSI Media", slug: "lsi", ownerUserId: ME, archivedAt: null, plan: "trial" });
  rows("workspace_settings").push({ id: 1, workspaceId: WS, meetingAutopilotMode: "approval", timezone: NY });
  rows("users").push({ id: ME, name: "Owner", email: "owner@lsi.example" });
  rows("calendar_accounts").push({ id: 2, workspaceId: WS, userId: ME, calendarId: null, unipileAccountId: "acc", provider: "outlook" });
});
afterAll(() => { vi.useRealTimers(); });

/* ── public holidays ──────────────────────────────────────────────────── */

describe("the days a meeting is not offered on", () => {
  // The federal calendar for these years, observed days included.
  const US: Record<number, string[]> = {
    2026: ["1-1", "1-19", "2-16", "5-25", "6-19", "7-3", "7-4", "9-7", "10-12", "11-11", "11-26", "12-25"],
    2027: ["1-1", "1-18", "2-15", "5-31", "6-18", "6-19", "7-4", "7-5", "9-6", "10-11", "11-11", "11-25", "12-24", "12-25", "12-31"],
  };
  const all = (year: number, tz: string) => {
    const out: string[] = [];
    for (let d = new Date(Date.UTC(year, 0, 1)); d.getUTCFullYear() === year; d = new Date(d.getTime() + 86_400_000)) {
      if (publicHolidayOn(year, d.getUTCMonth() + 1, d.getUTCDate(), tz)) out.push(`${d.getUTCMonth() + 1}-${d.getUTCDate()}`);
    }
    return out;
  };

  it("a United States zone: every federal holiday and the weekday it is observed on, and no other day", () => {
    for (const y of [2026, 2027]) expect(all(y, NY)).toEqual(US[y]);
    expect(publicHolidayOn(2027, 12, 31, NY)).toBe("New Year's Day (observed)");
  });

  it("anywhere else: New Year's Day and Christmas Day only, since other countries' lists are not known here", () => {
    for (const tz of ["Europe/London", "Asia/Manila", "UTC", ""]) expect(all(2027, tz)).toEqual(["1-1", "12-25"]);
  });

  it("the United States is told from its zones, the state-named ones included, and not from Canada or Mexico", () => {
    for (const tz of [NY, "America/Los_Angeles", "America/Indiana/Knox", "US/Eastern", "Pacific/Honolulu"]) expect(isUsTimezone(tz)).toBe(true);
    for (const tz of ["America/Toronto", "America/Mexico_City", "America/Sao_Paulo", "UTC", null]) expect(isUsTimezone(tz)).toBe(false);
  });

  it("an instant is read as its day in the zone: late on New Year's Day in New York is already the 2nd in UTC", () => {
    expect(publicHolidayAt("2027-01-02T03:00:00Z", NY)).toBe("New Year's Day");
    expect(publicHolidayAt("2027-01-02T03:00:00Z", "UTC")).toBeNull();
    expect(publicHolidayAt("not a time", NY)).toBeNull();
  });

  it("the picker offers the days around New Year and never New Year's Day", () => {
    const days = new Set(computeSlots([], 200, 30, NY).map((s) => s.slice(0, 10)));
    expect(days.has("2026-12-31")).toBe(true);
    expect(days.has("2027-01-04")).toBe(true);
    expect(days.has("2027-01-01")).toBe(false);
  });

  it("a proposal with a holiday in it is outdated for the button, and not for the unattended tick", () => {
    expect(proposalIsOutdated([WED, NEW_YEAR], NY, NOW.getTime(), { holidays: true })).toBe(true);
    expect(proposalIsOutdated([WED, NEW_YEAR], NY, NOW.getTime())).toBe(false);
    expect(proposalIsOutdated([WED, THU], NY, NOW.getTime(), { holidays: true })).toBe(false);
    // A holiday already behind us is only a time that has passed.
    expect(proposalIsOutdated(["2026-12-25T15:00:00.000Z", WED], NY, NOW.getTime(), { holidays: true })).toBe(false);
  });
});

/* ── who is proposed to ───────────────────────────────────────────────── */

describe("who the search proposes to", () => {
  it("not an address marked invalid, on their own record or a contact's newer check, nor one that is no address", async () => {
    person("Good", 50);
    person("Bad", 90, { emailStatus: "invalid" });
    person("Bounced", 80, { emailStatus: "valid", emailVerifiedAt: new Date("2026-01-01") });
    rows("contacts").push({ id: 5, workspaceId: WS, email: "bounced@example.org", emailVerificationStatus: "invalid", emailVerifiedAt: new Date("2026-06-01") });
    person("Placeholder", 70, { email: "unknown" });
    // Checked and only unconfirmed: proposed until 2026-12-27, when the owner said valid addresses only.
    person("Risky", 60, { emailStatus: "risky" });
    expect(await found()).toEqual(["good@example.org"]);
  });

  it("not someone whose no came as a calendar answer by email, however long ago", async () => {
    person("Nora", 90);
    person("Olu", 80);
    mail("nora@example.org", "Declined: LSI Media intro @ Fri Sep 25, 2026 5am", "2025-09-24T21:38:00Z");
    expect(await found()).toEqual(["olu@example.org"]);
  });

  it("the newest answer decides: declined then accepted is not a no, accepted then declined is", async () => {
    mail("nora@example.org", "Declined: Intro @ Tue", "2026-12-01T10:00:00Z");
    mail("nora@example.org", "Accepted: Intro @ Thu", "2026-12-02T10:00:00Z");
    mail("olu@example.org", "Accepted: Intro @ Tue", "2026-12-01T10:00:00Z");
    mail("olu@example.org", "Declined: Intro @ Thu", "2026-12-02T10:00:00Z");
    // Another workspace's mail says nothing about this one.
    mail("pia@example.org", "Declined: Intro @ Thu", "2026-12-02T10:00:00Z", 9);
    const said = await declinedMeetings(h.db, WS, ["Nora@example.org", "olu@example.org", "pia@example.org"]);
    expect([...said.keys()]).toEqual(["olu@example.org"]);
    expect(said.get("olu@example.org")!.toISOString()).toBe("2026-12-02T10:00:00.000Z");
  });

  it("only a calendar's own subject counts as an answer", () => {
    expect(calendarAnswer("Declined: Intro @ Fri")).toBe("declined");
    expect(calendarAnswer("ACCEPTED: Intro @ Fri")).toBe("accepted");
    for (const s of ["Re: Declined: Intro", "Declined your invoice", "Your card was declined: act now", "", null]) expect(calendarAnswer(s)).toBeNull();
  });

  it("not someone who declined on the calendar or on the proposal's page, whatever its age", async () => {
    const a = person("Nora", 90), b = person("Olu", 80);
    person("Pia", 70);
    // Under an address she has since left: it is still her.
    meeting({ relatedId: a, contactEmail: "nora.old@example.org", status: "cancelled", attendeeResponse: "declined", updatedAt: new Date("2025-01-01") });
    meeting({ relatedId: b, contactEmail: "olu@example.org", status: "cancelled", disposition: "declined_by_prospect", updatedAt: new Date("2025-01-01") });
    // Cancelled by us, with no answer from them: still free to propose.
    const c = person("Quin", 60);
    meeting({ relatedId: c, contactEmail: "quin@example.org", status: "cancelled" });
    expect(await found()).toEqual(["pia@example.org", "quin@example.org"]);
  });

  it("not someone dismissed, under another record of the same address included", async () => {
    const a = person("Nora", 90);
    const m = meeting({ relatedId: a, contactEmail: "nora@example.org" });
    person("NoraAgain", 85, { email: " NORA@example.org" });
    person("Olu", 80);
    await caller().meetings.dismissProposals({ ids: [m] });
    expect(await found()).toEqual(["olu@example.org"]);
    // Put back, she has an open proposal; that is why she is left out now.
    await caller().meetings.restoreProposals({ ids: [m] });
    expect(row(m)).toMatchObject({ status: "proposed", disposition: null });
  });

  it("a page of dismissed people at the top does not leave it finding nobody", async () => {
    for (let i = 0; i < 60; i++) {
      // Half of them known only by their record (their address changed since), half only by the address.
      const id = person(`Top${i}`, 99);
      meeting({ relatedId: id, contactEmail: `old${i}@example.org`, status: "cancelled", disposition: "dismissed" });
      person(`Again${i}`, 99);
      meeting({ relatedId: null, contactEmail: `again${i}@example.org`, status: "cancelled", disposition: "dismissed" });
    }
    for (let i = 0; i < 60; i++) person(`Dead${i}`, 98, { emailStatus: "invalid" });
    person("Nora", 10);
    expect(await found()).toEqual(["nora@example.org"]);
  });

  it("the run skips the same people the preview does", async () => {
    person("Nora", 90);
    person("Bad", 85, { emailStatus: "invalid" });
    person("Olu", 80);
    mail("nora@example.org", "Declined: Intro @ Tue", "2026-12-01T10:00:00Z");
    expect(await runMeetingAutopilotForWorkspace(WS, 8, ME)).toMatchObject({ proposed: 1, sent: 0 });
    expect(rows("meetings").map((m) => m.contactEmail)).toEqual(["olu@example.org"]);
    expect((rows("meetings")[0].proposedTimes as string[]).some((t) => t.startsWith("2027-01-01"))).toBe(false);
  });

  it("proposing by hand refuses an address that doesn't work, and says so; a past no is the person's call", async () => {
    const bad = person("Bad", 90, { emailStatus: "invalid" });
    await expect(caller().meetings.propose({ relatedId: bad })).rejects.toThrow("bad@example.org is marked as an address that doesn't work");
    const nora = person("Nora", 80);
    mail("nora@example.org", "Declined: Intro @ Tue", "2026-12-01T10:00:00Z");
    expect((await caller().meetings.propose({ relatedId: nora })).id).toBeGreaterThan(0);
  });
});

/* ── sending ──────────────────────────────────────────────────────────── */

describe("what sending refuses", () => {
  const send = (id: number, anyway?: ("declined_before" | "public_holiday")[]) => caller().meetings.approveAndSend({ id, ...(anyway ? { anyway } : {}) });

  it("an address marked invalid, and no confirm gets past it", async () => {
    person("Ada", 90, { emailStatus: "invalid" });
    const id = meeting();
    expect(await send(id)).toMatchObject({ sent: false, reason: "invalid_address" });
    expect(await send(id, ["declined_before", "public_holiday"])).toMatchObject({ sent: false, reason: "invalid_address" });
    expect(h.emailed).toEqual([]);
    expect(row(id).status).toBe("proposed");
  });

  it("someone who declined before, until the person sending is told and says so", async () => {
    mail("ada@example.org", "Declined: Intro @ Tue", "2026-12-01T10:00:00Z");
    const id = meeting();
    expect(await send(id)).toMatchObject({ sent: false, reason: "declined_before" });
    // Setting aside the other thing is not setting aside this one.
    expect(await send(id, ["public_holiday"])).toMatchObject({ sent: false, reason: "declined_before" });
    expect(h.emailed).toEqual([]);
    expect(await send(id, ["declined_before"])).toMatchObject({ sent: true, offered: [WED, THU] });
    expect(h.audits.at(-1).after).toMatchObject({ sent: true, anyway: ["declined_before"] });
  });

  it("a holiday among the times is left out and the rest go; all on one is refused; told, a person can send it", async () => {
    const some = meeting({ proposedTimes: [WED, NEW_YEAR] });
    expect(await send(some)).toMatchObject({ sent: true, offered: [WED] });
    const only = meeting({ contactEmail: "bo@example.org", proposedTimes: [NEW_YEAR, NEW_YEAR_PM] });
    expect(await send(only)).toMatchObject({ sent: false, reason: "public_holiday" });
    expect(await caller().meetings.approveAndSend({ id: only, chosenTime: NEW_YEAR })).toMatchObject({ sent: false, reason: "public_holiday" });
    expect(h.emailed).toHaveLength(1);
    expect(await send(only, ["public_holiday"])).toMatchObject({ sent: true, offered: [NEW_YEAR, NEW_YEAR_PM] });
  });

  it("the older reasons still name themselves", async () => {
    expect(await send(meeting({ proposedTimes: ["2026-12-01T15:00:00.000Z"] }))).toMatchObject({ reason: "all_times_expired" });
    expect(await send(meeting({ proposedTimes: ["2026-12-30T11:00:00.000Z"] }))).toMatchObject({ reason: "outside_window" });
    expect(await send(meeting({ proposedTimes: [] }))).toMatchObject({ reason: "no_time" });
  });

  it("not a proposal made from the person's own reply: they wrote from that address, and asked", async () => {
    person("Ada", 90, { emailStatus: "invalid" });
    mail("ada@example.org", "Declined: Intro @ Tue", "2026-12-01T10:00:00Z");
    expect(await send(meeting({ source: "inbound" }))).toMatchObject({ sent: true });
  });

  it("not a time they already agreed, on a holiday or not: that goes on to the calendar", async () => {
    mail("ada@example.org", "Declined: Intro @ Tue", "2026-12-01T10:00:00Z");
    // The calendar in these tests refuses everything, which is how we see it was asked.
    expect(await send(meeting({ scheduledAt: new Date(NEW_YEAR) }))).toMatchObject({ sent: false, reason: "provider_error" });
  });

  it("a proposal dismissed in another tab is gone, not \"already emailed\"", async () => {
    const id = meeting();
    await caller().meetings.dismissProposals({ ids: [id] });
    expect(await send(id)).toMatchObject({ sent: false, reason: "not_found" });
    expect(h.emailed).toEqual([]);
  });

  it("Approve & send all sends the good ones and counts each of the others under its reason", async () => {
    person("Bad", 90, { emailStatus: "invalid" });
    mail("nora@example.org", "Declined: Intro @ Tue", "2026-12-01T10:00:00Z");
    meeting({ contactEmail: "olu@example.org" });
    meeting({ contactEmail: "bad@example.org" });
    meeting({ contactEmail: "nora@example.org" });
    meeting({ contactEmail: "pia@example.org", proposedTimes: [NEW_YEAR] });
    expect(await caller().meetings.approveAllProposed()).toEqual({
      sent: 1, attempted: 4, skipped: { invalid_address: 1, declined_before: 1, public_holiday: 1 },
    });
    expect(h.emailed.map((e) => e.meeting.contactEmail)).toEqual(["olu@example.org"]);
  });

  it("a time agreed on a phone call sets the past aside, and only an address that works is written to", async () => {
    mail("ada@example.org", "Declined: Intro @ Tue", "2026-12-01T10:00:00Z");
    expect(await sendMeetingInvite(WS, meeting({ proposedTimes: [NEW_YEAR] }), NEW_YEAR, { anyway: INVITE_OVERRIDES })).toMatchObject({ sent: true });
    person("Bad", 90, { emailStatus: "invalid" });
    expect(await sendMeetingInvite(WS, meeting({ contactEmail: "bad@example.org" }), WED, { anyway: INVITE_OVERRIDES })).toMatchObject({ reason: "invalid_address" });
  });
});

/* ── dismissing ───────────────────────────────────────────────────────── */

describe("dismissing, one or many", () => {
  it("keeps each row, closed and marked, and names what moved in the audit log", async () => {
    const [a, b, c] = [meeting(), meeting({ contactEmail: "bo@example.org" }), meeting({ contactEmail: "cy@example.org" })];
    expect(await caller().meetings.dismissProposals({ ids: [a, b] })).toEqual({ ids: [a, b] });
    expect(rows("meetings")).toHaveLength(3);
    for (const id of [a, b]) expect(row(id)).toMatchObject({ status: "cancelled", disposition: "dismissed", proposedTimes: [WED, THU] });
    expect(row(c).status).toBe("proposed");
    expect(h.audits.at(-1)).toMatchObject({ action: "update", entityType: "meeting", after: { dismissedProposals: [a, b] } });
    expect(h.emailed).toEqual([]);
  });

  it("closes nothing but an open proposal of this workspace", async () => {
    const sent = meeting({ status: "invited", proposalSentAt: new Date() });
    const agreed = meeting({ scheduledAt: new Date(WED) });
    const theirs = meeting({ workspaceId: 9 });
    const real = meeting({ status: "cancelled", disposition: "no_time_picked" });
    expect(await caller().meetings.dismissProposals({ ids: [sent, agreed, theirs, real] })).toEqual({ ids: [] });
    expect(await caller().meetings.restoreProposals({ ids: [sent, agreed, theirs, real] })).toEqual({ ids: [] });
    expect([sent, agreed, theirs, real].map((id) => row(id).status)).toEqual(["invited", "proposed", "proposed", "cancelled"]);
    expect(h.audits).toEqual([]);
  });

  it("puts them back as they were", async () => {
    const id = meeting();
    const before = { ...row(id) };
    await caller().meetings.dismissProposals({ ids: [id] });
    expect(await caller().meetings.restoreProposals({ ids: [id] })).toEqual({ ids: [id] });
    const { updatedAt: _a, ...now } = row(id);
    const { updatedAt: _b, ...was } = before;
    expect(now).toEqual(was);
    expect(h.audits.at(-1).after).toEqual({ restoredProposals: [id] });
  });

  it("is listed on its own, and never among past meetings", async () => {
    const gone = meeting({ status: "cancelled", disposition: "dismissed" });
    const past = meeting({ status: "cancelled", disposition: null });
    const other = meeting({ status: "cancelled", disposition: "no_time_picked" });
    const ids = async (q: object) => (await caller().meetings.list(q as never)).map((m) => m.id).sort();
    expect(await ids({ statuses: ["completed", "no_show", "cancelled"] })).toEqual([past, other].sort());
    expect(await ids({ statuses: ["cancelled"], dismissed: true })).toEqual([gone]);
  });

  it("no history the AI reads mentions one: it was never sent", () => {
    for (const f of ["personHistory", "accountPlans", "qualification"]) {
      const src = readFileSync(`server/services/${f}.ts`, "utf8");
      const read = src.slice(src.indexOf("from(meetings)"), src.indexOf("from(meetings)") + 320).replace(/\r\n/g, "\n");
      expect(read, f).toContain("notDismissed()");
    }
  });
});

/* ── what the card and the messages say ───────────────────────────────── */

describe("the card says it before anyone presses Approve", () => {
  it("the list carries the address, the past no and the holiday for each open proposal, and for nothing else", async () => {
    person("Bad", 90, { emailStatus: "invalid" });
    mail("nora@example.org", "Declined: Intro @ Tue", "2026-12-01T10:00:00Z");
    const bad = meeting({ contactEmail: "bad@example.org" });
    const nora = meeting({ contactEmail: "nora@example.org", proposedTimes: [WED, NEW_YEAR] });
    const fine = meeting({ contactEmail: "olu@example.org" });
    const booked = meeting({ contactEmail: "bad@example.org", status: "scheduled", scheduledAt: new Date(NEW_YEAR), proposedTimes: [NEW_YEAR] });
    const by = new Map((await caller().meetings.list({ statuses: ["proposed", "scheduled"] })).map((m) => [m.id, m]));
    expect(by.get(bad)).toMatchObject({ addressInvalid: true, declinedAt: null, holidayTimes: [] });
    expect(by.get(nora)).toMatchObject({ addressInvalid: false, declinedAt: new Date("2026-12-01T10:00:00Z"), holidayTimes: [{ time: NEW_YEAR, name: "New Year's Day" }] });
    expect(by.get(fine)).toMatchObject({ addressInvalid: false, declinedAt: null, holidayTimes: [] });
    expect(by.get(booked)).toMatchObject({ addressInvalid: false, declinedAt: null, holidayTimes: [] });
  });

  const page = readFileSync("client/src/pages/usip/MeetingsV2.tsx", "utf8").replace(/\r\n/g, "\n");
  const card = page.slice(page.indexOf("function ProposalCard({"), page.indexOf("function NewMeetingDialog({"));

  it("Approve is off for a dead address, and passes on only what its confirm has just said", () => {
    expect(card).toContain("disabled={pending || expired || noEmail || badAddress}");
    expect(card).toContain('[...(declinedOn ? ["declined_before" as const] : []), ...(holidayOnly ? ["public_holiday" as const] : [])]');
    expect(card).toContain("declinedOn && `They declined a meeting on ${declinedOn}.`");
    expect(card).toContain("holidayOnly ? `Every time it offers is on a public holiday (${holidays.join(\", \")}).`");
    expect(page).toContain("description: note,");
  });

  it("several can be ticked and dismissed after one confirm, and undone", () => {
    expect(page).toContain("<BulkBar count={chosen.length}");
    const bar = page.slice(page.indexOf("<BulkBar count={chosen.length}"), page.indexOf("</BulkBar>"));
    expect(bar).toContain("<ConfirmButton");
    expect(bar).toContain("onConfirm={() => dismiss.mutate({ ids: chosen.map((m) => m.id) })}");
    expect(page).toContain('{ duration: 10_000, action: { label: "Undo", onClick: () => restore.mutate({ ids: r.ids }) } }');
    expect(page).toContain('aria-label="Select all proposals"');
    expect(page).toContain('{view === "dismissed" && dismissed.length > 0 && (');
  });
});

describe("why nothing was sent, in the same words everywhere", () => {
  it("every reason the scheduler or the email step gives has words", () => {
    const codes = new Set<string>();
    const svc = readFileSync("server/services/meetingScheduler.ts", "utf8");
    const send = svc.slice(svc.indexOf("export async function sendMeetingInvite("), svc.indexOf("/* ── the prospect's pick"));
    const email = readFileSync("server/services/meetingProposalEmail.ts", "utf8");
    for (const src of [send, email]) {
      for (const line of src.split("\n").filter((l) => /\breason\b/.test(l) && !/^\s*(\*|\/\/)/.test(l))) {
        for (const m of line.matchAll(/"([a-z]+(?:_[a-z]+)+|suppressed)"/g)) codes.add(m[1]);
      }
    }
    expect([...codes]).toEqual(expect.arrayContaining(["invalid_address", "declined_before", "public_holiday", "no_mailbox", "days_full"]));
    expect([...codes].filter((c) => !MEETING_REFUSALS[c])).toEqual([]);
  });

  it("each says that nothing was sent or why, in plain words, and an unknown one still reads as a sentence", () => {
    for (const [code, w] of Object.entries(MEETING_REFUSALS)) {
      expect(w.full + w.short, code).not.toMatch(/[a-z]_[a-z]/);
      expect(w.full, code).toMatch(/\.$/);
    }
    expect(meetingRefusalText("something_new")).toBe("The invite was not sent, and the proposal was kept.");
    expect(meetingRefusalShort(undefined)).toBe("not sent");
  });

  it("Home's panel no longer says it was sent when it was not, and the assistant and the bulk button use the same list", () => {
    const home = readFileSync("client/src/components/usip/AttentionPanel.tsx", "utf8");
    expect(home).toContain("else toast.error(meetingRefusalText(r.reason));");
    expect(home).not.toContain("invite sent\")");
    expect(readFileSync("server/routers/assistant.ts", "utf8")).toContain("meetingRefusalShort(r.reason)");
    expect(readFileSync("client/src/pages/usip/MeetingsV2.tsx", "utf8")).toContain("${n} ${meetingRefusalShort(k)}");
  });

  it("the assistant cannot set a past no, or a holiday, aside", () => {
    expect(refusesUnattended("meetings.approveAndSend", { id: 1, anyway: ["declined_before"] })).toContain("Meetings page");
    expect(refusesUnattended("meetings.approveAndSend", { id: 1 })).toBeNull();
    expect(refusesUnattended("meetings.approveAndSend", { id: 1, anyway: [] })).toBeNull();
  });
});
