/**
 * A sequence stops for anyone who books a meeting, at any step (2026-12-10,
 * @shared/sequenceBookingStop).
 *
 * Booking ended nothing: someone who booked from a booking link kept getting
 * the sequence's follow-ups until its last step. Pinned here: the shared rule,
 * the engine on the SQL fake (any step, by record or email, the switch, the
 * draft written before they booked, held sequences), the send-time check, the
 * setting, the enrolment list's reason, the report's exit rate, the If / then
 * warning and the editor.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => ({ db: null as any }));

vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./_core/workspaceArchive", async (a) => ({ ...(await a<typeof import("./_core/workspaceArchive")>()), archivedWorkspaceIds: async () => new Set<number>() }));
vi.mock("./services/sendWindow", async (a) => ({ ...(await a<typeof import("./services/sendWindow")>()), inSendWindow: async () => true }));
vi.mock("./services/workspaceTimezone", async (a) => ({ ...(await a<typeof import("./services/workspaceTimezone")>()), getWorkspaceTimezone: async () => "UTC" }));
vi.mock("./services/outboundPause", async (a) => ({ ...(await a<typeof import("./services/outboundPause")>()), isOutboundPaused: async () => false, assertOutboundNotPaused: async () => {} }));
vi.mock("./emailAdapter", async (a) => ({ ...(await a<typeof import("./emailAdapter")>()), createEmailAdapter: () => ({ sendEmail: async () => ({ messageId: "mid" }) }) }));
vi.mock("./sendLimits", async (a) => ({ ...(await a<typeof import("./sendLimits")>()), assertSendAllowed: async () => {}, accountsSentToday: async () => new Map<number, number>() }));
vi.mock("./mergeVars", async (a) => ({ ...(await a<typeof import("./mergeVars")>()), resolveBookingUrl: async () => "", buildMergeContextFromDb: async () => ({}) }));
vi.mock("./campaignCounters", async (a) => ({ ...(await a<typeof import("./campaignCounters")>()), bumpCampaignCounter: async () => {} }));
vi.mock("./services/crossEngineEnrollment", async (a) => ({
  ...(await a<typeof import("./services/crossEngineEnrollment")>()),
  resolveToPeopleIds: async () => ({ prospectIds: [] }),
  activeCampaignsForProspects: async () => new Map(),
}));

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { deliverEmailDraft } from "./routers/sequences";
import { processEnrollments } from "./sequenceEngine";
import { draftHoldReason } from "./services/draftSend";
import { sequencePerformance } from "./services/sequenceAnalytics";
import { BOOKED_EXIT_REASON, exitReasonLabel, stopsOnBooking } from "@shared/sequenceBookingStop";
import { conditionWarnings } from "@shared/sequenceBranch";

const LSI = 2;
const CF = 4;
const ADMIN = 20;
const REP = 21;
const DAY = 86_400_000;
const MIN = 60_000;
const T0 = new Date("2026-10-27T15:00:00Z").getTime();
const OPEN = { sendWindowStart: "00:00", sendWindowEnd: "23:59", skipWeekends: false };
const ANN = "ann@acme.example";
const BOB = "bob@beta.example";

const rows = (t: string) => h.db.rowsOf(t) as any[];
const row = (t: string, id: number) => rows(t).find((r) => r.id === id);
const now = () => Date.now();
const read = (p: string) => readFileSync(join(__dirname, "..", p), "utf8");

const email = (subject = "Step") => ({ type: "email", subject, body: "Hi {{firstName}}" });
const wait = (days: number) => ({ type: "wait", days });
const cond = (check: string, yes: unknown, no: unknown) => ({ type: "condition", check, yes, no });

function seq(id: number, steps: unknown[], over: Record<string, unknown> = {}) {
  rows("sequences").push({
    id, workspaceId: LSI, name: `Sequence ${id}`, description: null, status: "active", steps, settings: OPEN,
    dailyCap: null, ownerUserId: REP, assignedToUserId: null, enrollmentTrigger: null, exitConditions: null,
    isTemplate: false, visibility: "team", sourceTemplateId: null, enrolledCount: 0, createdAt: new Date(), updatedAt: new Date(),
    ...over,
  });
}
function enr(id: number, sequenceId: number, who: Record<string, number>, over: Record<string, unknown> = {}) {
  rows("enrollments").push({
    id, workspaceId: LSI, sequenceId, contactId: null, leadId: null, prospectId: null, status: "active",
    currentStep: 0, startedAt: new Date(now() - 7 * DAY), nextActionAt: new Date(now() - MIN), resumeAt: null, exitReason: null,
    ...who, ...over,
  });
}
function draft(id: number, enrollmentId: number, over: Record<string, unknown> = {}) {
  rows("email_drafts").push({
    id, workspaceId: LSI, subject: "Hello", body: "Hello", toContactId: 101, toLeadId: null, toProspectId: null, toEmail: ANN,
    sequenceId: 1, enrollmentId, pipelineJobId: null, status: "pending_review", aiGenerated: false, createdByUserId: REP, reviewedByUserId: null,
    createdAt: new Date(now() - DAY), sentAt: null, sendingAccountId: null, stepIndex: 0, abVariantId: null,
    firstReplyAt: null, trackingToken: null, sendError: null, sendClaimedAt: null, openCount: 0, machineOpenCount: 0, clickCount: 0, ...over,
  });
}
function meeting(id: number, over: Record<string, unknown> = {}) {
  rows("meetings").push({
    id, workspaceId: LSI, ownerUserId: REP, relatedType: null, relatedId: null, contactName: "Ann Lee", contactEmail: null,
    company: null, title: "Intro", status: "scheduled", proposedTimes: null, scheduledAt: new Date(now() + DAY), durationMin: 30,
    meetingUrl: null, location: null, inviteMessage: null, source: "booking_link", aiReasoning: null, aiConfidence: null, inviteSent: false,
    calendarEventId: null, calendarAccountId: null, createdAt: new Date(now() - DAY), updatedAt: new Date(now() - DAY), ...over,
  });
}

function seed() {
  rows("workspaces").push(
    { id: LSI, name: "LSI Media", slug: "lsi", ownerUserId: ADMIN, archivedAt: null, plan: "trial" },
    { id: CF, name: "CommunityForce", slug: "cf", ownerUserId: 10, archivedAt: null, plan: "trial" },
  );
  const user = (id: number, mail: string) => ({
    id, openId: `local:${id}`, name: `User ${id}`, email: mail, loginMethod: "password", role: "user",
    passwordHash: `hash-${id}`, createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(), emailSignature: null,
  });
  rows("users").push(user(ADMIN, "admin@lsi.example"), user(REP, "rep@lsi.example"));
  const member = (id: number, workspaceId: number, userId: number, role: string) => ({
    id, workspaceId, userId, role, title: null, quota: null, deactivatedAt: null, lastActiveAt: new Date(),
    inviteToken: null, inviteExpiresAt: null, createdAt: new Date(),
  });
  rows("workspace_members").push(member(1, LSI, ADMIN, "admin"), member(2, LSI, REP, "rep"));
  rows("contacts").push(
    { id: 101, workspaceId: LSI, firstName: "Ann", lastName: "Lee", email: ANN, linkedinUrl: null, companyDomain: null, accountId: null, title: null },
    { id: 102, workspaceId: LSI, firstName: "Bob", lastName: "Ray", email: BOB, linkedinUrl: null, companyDomain: null, accountId: null, title: null },
  );
  rows("leads").push({ id: 201, workspaceId: LSI, firstName: "Ann", lastName: "Lee", email: ANN, title: null, company: "Acme" });
  rows("prospects").push({ id: 301, workspaceId: LSI, firstName: "Ann", lastName: "Lee", email: ANN, linkedinUrl: null, companyDomain: "acme.example", title: null, company: "Acme" });
}

function caller(userId: number, ws = LSI) {
  const user = rows("users").find((u) => u.id === userId);
  return appRouter.createCaller({
    user,
    req: { protocol: "https", headers: { "x-workspace-id": String(ws) }, socket: { remoteAddress: "127.0.0.1" } },
    res: { clearCookie: () => {} },
  } as unknown as TrpcContext);
}
async function refusal(p: Promise<unknown>): Promise<{ code: string; message: string }> {
  try { await p; } catch (e: any) { return { code: e.code, message: e.message }; }
  throw new Error("expected a refusal, but it resolved");
}

const draftsOf = (enrollmentId: number) => rows("email_drafts").filter((d) => d.enrollmentId === enrollmentId);
const booked = (id: number) => expect(row("enrollments", id)).toMatchObject({ status: "exited", exitReason: BOOKED_EXIT_REASON });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(T0));
  h.db = makeSqlFakeDb({ realMembers: true });
  seed();
});
afterEach(() => { vi.useRealTimers(); });

/* ═══ The shared rule ═══════════════════════════════════════════════════════ */

describe("the rule (@shared/sequenceBookingStop)", () => {
  it("stops people who book unless the sequence switches it off", () => {
    expect(stopsOnBooking(null)).toBe(true);
    expect(stopsOnBooking(undefined)).toBe(true);
    expect(stopsOnBooking({})).toBe(true);
    expect(stopsOnBooking(OPEN)).toBe(true);
    expect(stopsOnBooking({ stopOnBooking: true })).toBe(true);
    expect(stopsOnBooking({ stopOnBooking: false })).toBe(false);
    // Only a stored false switches it off: a stray value doesn't.
    expect(stopsOnBooking({ stopOnBooking: "false" })).toBe(true);
    expect(stopsOnBooking({ stopOnBooking: 0 })).toBe(true);
  });

  it("names the reason in words, and only the one it knows", () => {
    expect(exitReasonLabel("booked_meeting")).toBe("Booked a meeting");
    expect(exitReasonLabel(null)).toBeNull();
    expect(exitReasonLabel("manual")).toBeNull();
  });
});

/* ═══ The engine ════════════════════════════════════════════════════════════ */

describe("the engine stops someone who books, at any step", () => {
  it("on the first step: nothing is written, and the row says why", async () => {
    seq(1, [email("First"), wait(3), email("Second")]);
    enr(11, 1, { contactId: 101 });
    meeting(1, { relatedType: "contact", relatedId: 101 });
    await processEnrollments();
    booked(11);
    expect(row("enrollments", 11).currentStep).toBe(0);
    expect(draftsOf(11)).toHaveLength(0);
  });

  it("on a later step, after an email has gone", async () => {
    seq(1, [email("First"), wait(3), email("Second"), wait(2), email("Third")]);
    enr(11, 1, { leadId: 201 }, { currentStep: 2 });
    draft(1, 11, { status: "sent", sentAt: new Date(now() - 4 * DAY) });
    meeting(1, { relatedType: "lead", relatedId: 201 });
    await processEnrollments();
    booked(11);
    expect(draftsOf(11)).toHaveLength(1);
  });

  it("matched by their email address when the meeting names no record", async () => {
    seq(1, [email()]);
    enr(12, 1, { prospectId: 301 });
    meeting(1, { contactEmail: ANN, status: "completed" });
    await processEnrollments();
    booked(12);
  });

  it("a rescheduled meeting or a no-show was still a booking", async () => {
    seq(1, [email()]);
    enr(11, 1, { contactId: 101 });
    enr(12, 1, { contactId: 102 });
    meeting(1, { relatedType: "contact", relatedId: 101, status: "rescheduled" });
    meeting(2, { contactEmail: BOB, status: "no_show" });
    await processEnrollments();
    booked(11);
    booked(12);
  });

  it("no booking, an old one, a proposed, invited or cancelled one, or another workspace's: the step goes as before", async () => {
    seq(1, [email("First"), wait(3), email("Second")]);
    enr(11, 1, { contactId: 101 });
    meeting(1, { relatedType: "contact", relatedId: 101, createdAt: new Date(now() - 30 * DAY), scheduledAt: new Date(now() - 29 * DAY) });
    meeting(2, { relatedType: "contact", relatedId: 101, status: "proposed" });
    meeting(3, { relatedType: "contact", relatedId: 101, status: "invited" });
    meeting(4, { relatedType: "contact", relatedId: 101, status: "cancelled" });
    meeting(5, { workspaceId: CF, relatedType: "contact", relatedId: 101 });
    meeting(6, { relatedType: "contact", relatedId: 102 });
    await processEnrollments();
    expect(row("enrollments", 11)).toMatchObject({ status: "active", currentStep: 1, exitReason: null });
    expect(draftsOf(11)).toHaveLength(1);
  });

  it("a sequence that switches it off keeps sending to people who book", async () => {
    seq(1, [email("Reminder"), wait(1), email("See you soon")], { settings: { ...OPEN, stopOnBooking: false } });
    enr(11, 1, { contactId: 101 });
    meeting(1, { relatedType: "contact", relatedId: 101 });
    await processEnrollments();
    expect(row("enrollments", 11)).toMatchObject({ status: "active", currentStep: 1, exitReason: null });
    expect(draftsOf(11)).toHaveLength(1);
  });

  it("a draft written before they booked doesn't hold them in: they end, and the draft is held", async () => {
    seq(1, [email("First"), wait(3), email("Second")]);
    enr(11, 1, { contactId: 101 }, { currentStep: 1 });
    draft(1, 11, { status: "pending_review" });
    meeting(1, { relatedType: "contact", relatedId: 101 });
    await processEnrollments();
    booked(11);
    expect(await draftHoldReason(h.db, row("email_drafts", 1))).toBe("the person has booked a meeting, so their sequence has ended");
  });

  it("every enrolment the person has ends in the same pass, in each sequence that stops on booking", async () => {
    seq(1, [email("A1"), wait(3), email("A2")]);
    seq(2, [email("B1"), wait(3), email("B2")]);
    seq(3, [email("C1"), wait(3), email("C2")], { settings: { ...OPEN, stopOnBooking: false } });
    enr(11, 1, { contactId: 101 });
    enr(12, 2, { prospectId: 301 });
    enr(13, 3, { leadId: 201 });
    meeting(1, { contactEmail: ANN });
    await processEnrollments();
    booked(11);
    booked(12);
    // The one that keeps going takes its step.
    expect(row("enrollments", 13)).toMatchObject({ status: "active", currentStep: 1 });
  });

  it("a paused sequence holds its people, booked or not, and a row not yet due waits its turn", async () => {
    seq(1, [email()], { status: "paused" });
    seq(2, [email("First"), wait(3), email("Second")]);
    enr(11, 1, { contactId: 101 });
    enr(12, 2, { contactId: 101 }, { currentStep: 2, nextActionAt: new Date(now() + 2 * DAY) });
    meeting(1, { relatedType: "contact", relatedId: 101 });
    await processEnrollments();
    expect(row("enrollments", 11)).toMatchObject({ status: "active", exitReason: null });
    expect(row("enrollments", 12)).toMatchObject({ status: "active", exitReason: null });
    // When its step comes due, it ends before the step goes.
    vi.setSystemTime(new Date(now() + 2 * DAY + MIN));
    await processEnrollments();
    booked(12);
    expect(draftsOf(12)).toHaveLength(0);
  });

  it("a paused or finished row is left as it is", async () => {
    seq(1, [email()]);
    enr(11, 1, { contactId: 101 }, { status: "paused" });
    enr(12, 1, { leadId: 201 }, { status: "finished", currentStep: 1 });
    meeting(1, { contactEmail: ANN });
    await processEnrollments();
    expect(row("enrollments", 11)).toMatchObject({ status: "paused", exitReason: null });
    expect(row("enrollments", 12)).toMatchObject({ status: "finished", exitReason: null });
  });
});

/* ═══ Sending ═══════════════════════════════════════════════════════════════ */

describe("a draft approved after they booked doesn't go", () => {
  it("the sender refuses it, in words, ends the enrolment, and puts the draft back unsent", async () => {
    seq(1, [email("First"), wait(3), email("Second")]);
    enr(11, 1, { contactId: 101 }, { currentStep: 1, nextActionAt: new Date(now() + 3 * DAY) });
    draft(600, 11, { status: "approved" });
    meeting(1, { relatedType: "contact", relatedId: 101 });
    const r = await refusal(deliverEmailDraft({ workspaceId: LSI, userId: REP, draftId: 600, claimFrom: ["approved"] }));
    expect(r.code).toBe("PRECONDITION_FAILED");
    expect(r.message).toBe("Not sent: the person has booked a meeting, so their sequence has ended.");
    booked(11);
    expect(row("email_drafts", 600)).toMatchObject({ status: "approved", sentAt: null });
  });

  it("with the switch off, or no booking, the booking check doesn't hold it", async () => {
    seq(1, [email()], { settings: { ...OPEN, stopOnBooking: false } });
    seq(2, [email()]);
    enr(11, 1, { contactId: 101 });
    enr(12, 2, { contactId: 102 });
    draft(1, 11);
    draft(2, 12, { sequenceId: 2, toContactId: 102, toEmail: BOB });
    meeting(1, { relatedType: "contact", relatedId: 101 });
    expect(await draftHoldReason(h.db, row("email_drafts", 1))).toBeNull();
    expect(await draftHoldReason(h.db, row("email_drafts", 2))).toBeNull();
    expect(row("enrollments", 11).status).toBe("active");
    expect(row("enrollments", 12).status).toBe("active");
  });

  it("a paused sequence's draft is refused for the pause, and the person is held, not ended", async () => {
    seq(1, [email()], { status: "paused" });
    enr(11, 1, { contactId: 101 });
    draft(1, 11);
    meeting(1, { relatedType: "contact", relatedId: 101 });
    expect(await draftHoldReason(h.db, row("email_drafts", 1))).toBe("the sequence is paused");
    expect(row("enrollments", 11)).toMatchObject({ status: "active", exitReason: null });
  });

  it("a hand-written draft is the rep's to send: no enrolment, no booking check", async () => {
    meeting(1, { relatedType: "contact", relatedId: 101 });
    expect(await draftHoldReason(h.db, { workspaceId: LSI, sequenceId: null, enrollmentId: null })).toBeNull();
  });
});

/* ═══ The setting, the list, the report ═════════════════════════════════════ */

describe("the setting and what the screens show", () => {
  it("the switch is saved into the sequence's settings without dropping the rest", async () => {
    seq(1, [email()], { settings: { ...OPEN, timezone: "America/New_York", replyDetection: false } });
    await caller(REP).sequences.updateMeta({ id: 1, settings: { stopOnBooking: false } });
    expect(row("sequences", 1).settings).toEqual({ ...OPEN, timezone: "America/New_York", replyDetection: false, stopOnBooking: false });
    await caller(REP).sequences.updateMeta({ id: 1, settings: { stopOnBooking: true } });
    expect(row("sequences", 1).settings.stopOnBooking).toBe(true);
  });

  it("the enrolment list carries the reason", async () => {
    seq(1, [email()]);
    enr(11, 1, { contactId: 101 });
    enr(12, 1, { contactId: 102 });
    meeting(1, { relatedType: "contact", relatedId: 101 });
    await processEnrollments();
    const list = await caller(REP).sequences.listEnrollments({ sequenceId: 1 });
    expect(list.find((e: any) => e.id === 11)).toMatchObject({ status: "exited", exitReason: "booked_meeting", personName: "Ann Lee" });
    expect(list.find((e: any) => e.id === 12)).toMatchObject({ status: "active", exitReason: null });
  });

  it("the report counts booking stops apart, and the exit rate leaves them out", async () => {
    seq(1, [email()]);
    enr(11, 1, { contactId: 101 }, { status: "exited", exitReason: "booked_meeting" });
    enr(12, 1, { contactId: 102 }, { status: "exited", exitReason: "booked_meeting" });
    enr(13, 1, { leadId: 201 }, { status: "exited" });
    enr(14, 1, { prospectId: 301 });
    const [r] = await sequencePerformance(LSI, { sequenceId: 1 });
    expect(r).toMatchObject({ totalEnrolled: 4, exited: 3, active: 1, stoppedOnBooking: 2, exitRate: 25 });
  });

  it("an If / then step on booking says Yes is never reached while the sequence stops on booking", () => {
    const steps = [email(), wait(3), cond("booked_meeting", "end", "next"), email()];
    expect(conditionWarnings(steps, 2, { stopsOnBooking: true })).toEqual([
      `This sequence already stops anyone who books a meeting, so nobody reaches Yes here. To send people who book down Yes, switch off "Stop a person when they book a meeting" in Settings.`,
    ]);
    expect(conditionWarnings(steps, 2, { stopsOnBooking: false })).toEqual([]);
    expect(conditionWarnings(steps, 2)).toEqual([]);
    // Only a question about booking.
    expect(conditionWarnings([email(), wait(3), cond("opened", "end", "next"), email()], 2, { stopsOnBooking: true })).toEqual([]);
  });
});

describe("the editor and the reports", () => {
  const editor = read("client/src/pages/usip/SequenceEditor.tsx");

  it("has the switch, on unless switched off, saved through updateMeta", () => {
    expect(editor).toContain('aria-label="Stop a person when they book a meeting"');
    expect(editor).toContain("checked={stopsOnBooking(seq.settings)}");
    expect(editor).toContain("onCheckedChange={(on) => saveStopOnBooking.mutate({ id, settings: { stopOnBooking: on } })}");
    expect(editor).toContain("const saveStopOnBooking = trpc.sequences.updateMeta.useMutation({");
  });

  it("shows the reason on an exited row, and the If / then warning knows the switch", () => {
    expect(editor).toContain('{e?.status === "exited" && exitReasonLabel(e?.exitReason) && (');
    expect(editor).toContain("<span data-exit-reason> · {exitReasonLabel(e.exitReason)}</span>");
    expect(editor).toContain("bookingStops={stopsOnBooking(seq.settings)}");
    expect(editor).toContain("const warnings = conditionWarnings(allSteps, index, { stopsOnBooking: bookingStops, clicks });");
  });

  it("both reports take booking stops out of the exits they count", () => {
    expect(read("client/src/components/usip/SequenceReport.tsx")).toContain("`${row.exited - (row.stoppedOnBooking ?? 0)} of ${row.totalEnrolled} exited, all time${row.stoppedOnBooking ? ` · ${row.stoppedOnBooking} stopped after booking a meeting` : \"\"}`");
    expect(read("client/src/pages/usip/Sequences.tsx")).toContain("`${row.exited - (row.stoppedOnBooking ?? 0)} exited${row.stoppedOnBooking ? `, ${row.stoppedOnBooking} booked` : \"\"}`");
  });

  it("the column ships with its migration", () => {
    expect(read("drizzle/schema.ts")).toContain('exitReason: varchar("exitReason", { length: 40 }),');
    expect(read("server/_core/rawMigrations.ts")).toContain('"ALTER TABLE `enrollments` ADD COLUMN `exitReason` varchar(40) NULL"');
  });
});
