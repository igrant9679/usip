/**
 * If / then steps in sequences (rough-edges review 2026-12-09, item 15).
 *
 * Sequences ran one straight line; the retired canvas offered Condition and
 * Goal nodes that the engine skipped. A condition is now a step, stored in
 * `sequences.steps`, refused on save when it jumps backwards or nowhere, run by
 * processEnrollments (opened / clicked the last email, booked a meeting), and
 * followed down its No path by the timeline preview. Pinned here: the shared
 * rule, the save guard, the engine on the SQL fake, the preview, the campaign
 * conversion refusal and the editor.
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
import { processEnrollments } from "./sequenceEngine";
import {
  branchProblems, branchTargetIndex, branchTargetLabel, conditionWarnings, remapAfterRemove, remapAfterSwap,
} from "@shared/sequenceBranch";
import { projectTimeline } from "@shared/sequenceTimeline";

const LSI = 2;
const CF = 4;
const ADMIN = 20;
const REP = 21;
const DAY = 86_400_000;
const MIN = 60_000;
const T0 = new Date("2026-10-27T15:00:00Z").getTime();
const OPEN = { sendWindowStart: "00:00", sendWindowEnd: "23:59", skipWeekends: false };
const ANN = "ann@acme.example";

const rows = (t: string) => h.db.rowsOf(t) as any[];
const row = (t: string, id: number) => rows(t).find((r) => r.id === id);
const now = () => Date.now();
const read = (p: string) => readFileSync(join(__dirname, "..", p), "utf8");

const email = (subject = "Step") => ({ type: "email", subject, body: "Hi {{firstName}}" });
const wait = (days: number) => ({ type: "wait", days });
const cond = (check: string, yes: unknown, no: unknown, over: Record<string, unknown> = {}) => ({ type: "condition", check, yes, no, ...over });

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
    currentStep: 0, startedAt: new Date(now() - 7 * DAY), nextActionAt: new Date(now() - MIN), resumeAt: null, ...who, ...over,
  });
}
function sentDraft(id: number, enrollmentId: number, over: Record<string, unknown> = {}) {
  rows("email_drafts").push({
    id, workspaceId: LSI, subject: "Hello", body: "Hello", toContactId: null, toLeadId: null, toProspectId: null, toEmail: ANN,
    sequenceId: 1, enrollmentId, pipelineJobId: null, status: "sent", aiGenerated: false, createdByUserId: REP, reviewedByUserId: null,
    createdAt: new Date(now() - 5 * DAY), sentAt: new Date(now() - 5 * DAY), sendingAccountId: 1, stepIndex: 0, abVariantId: null,
    firstReplyAt: null, trackingToken: null, sendError: null, sendClaimedAt: null, openCount: 0, machineOpenCount: 0, clickCount: 0, ...over,
  });
}
function meeting(id: number, over: Record<string, unknown> = {}) {
  rows("meetings").push({
    id, workspaceId: LSI, ownerUserId: REP, relatedType: null, relatedId: null, contactName: "Ann Lee", contactEmail: null,
    company: null, title: "Intro", status: "scheduled", proposedTimes: null, scheduledAt: new Date(now() + DAY), durationMin: 30,
    meetingUrl: null, location: null, inviteMessage: null, source: "manual", aiReasoning: null, aiConfidence: null, inviteSent: false,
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
  rows("contacts").push({ id: 101, workspaceId: LSI, firstName: "Ann", lastName: "Lee", email: ANN, linkedinUrl: null, companyDomain: null, accountId: null, title: null });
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

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(T0));
  h.db = makeSqlFakeDb({ realMembers: true });
  seed();
});
afterEach(() => { vi.useRealTimers(); });

/* ═══ The shared rule ═══════════════════════════════════════════════════════ */

describe("where an answer leads (@shared/sequenceBranch)", () => {
  it("goes to a later step, the end, or else the next step: never backwards", () => {
    expect(branchTargetIndex(3, 1, 5)).toBe(3);
    expect(branchTargetIndex("end", 1, 5)).toBe(5);
    expect(branchTargetIndex("next", 1, 5)).toBe(2);
    expect(branchTargetIndex(1, 1, 5)).toBe(2);
    expect(branchTargetIndex(0, 1, 5)).toBe(2);
    expect(branchTargetIndex(5, 1, 5)).toBe(2);
    expect(branchTargetIndex(2.5, 1, 5)).toBe(2);
    expect(branchTargetIndex("3", 1, 5)).toBe(2);
    expect(branchTargetIndex(undefined, 1, 5)).toBe(2);
  });

  it("says where in words", () => {
    expect(branchTargetLabel("next", 1, 5)).toBe("the next step (3)");
    expect(branchTargetLabel(4, 1, 5)).toBe("step 5");
    expect(branchTargetLabel("end", 1, 5)).toBe("the end");
    expect(branchTargetLabel("next", 4, 5)).toBe("the end");
  });

  it("finds every jump that goes back, goes nowhere, or asks an unknown question", () => {
    expect(branchProblems([email(), cond("opened", 3, "end"), email(), email()])).toEqual([]);
    expect(branchProblems([email(), cond("opened", 0, "next")])[0]).toMatch(/Step 2: "Yes" goes back to step 1\. An If \/ then step can only go forward\./);
    expect(branchProblems([email(), cond("opened", 1, "next")])[0]).toMatch(/goes back to step 2/);
    expect(branchProblems([email(), cond("clicked", "next", 9)])[0]).toBe(`Step 2: "No" goes to step 10, which doesn't exist.`);
    // One past the last step is not a step either ("end" is how to say that).
    expect(branchProblems([email(), cond("clicked", "next", 2)])[0]).toBe(`Step 2: "No" goes to step 3, which doesn't exist.`);
    expect(branchProblems([cond("replied", "next", "end")])[0]).toMatch(/asks a question Velocity doesn't know/);
    expect(branchProblems([cond("opened", 1.5, "end"), email()])[0]).toMatch(/doesn't say where to go/);
  });

  it("keeps targets on the same steps when a step is removed", () => {
    // 0 cond(yes→3, no→end), 1 A, 2 B, 3 C
    const s = [cond("opened", 3, "end"), email("A"), email("B"), email("C")];
    expect(remapAfterRemove(s, 1)[0]).toMatchObject({ yes: 2, no: "end" });
    // The target itself removed: it now points at the step that followed it.
    expect(remapAfterRemove([cond("opened", 2, "end"), email("A"), email("B"), email("C")], 2)[0]).toMatchObject({ yes: 2 });
    // ...and past the end, it ends.
    expect(remapAfterRemove(s, 3)[0]).toMatchObject({ yes: "end" });
    // A target that lands right after the condition is just "next".
    expect(remapAfterRemove([cond("opened", 2, "end"), email("A"), email("B")], 1)[0]).toMatchObject({ yes: "next" });
    expect(remapAfterRemove(s, 1)).toHaveLength(3);
  });

  it("keeps targets on the same steps when two swap, and never lets a move point one backwards", () => {
    const s = [cond("opened", 3, "end"), email("A"), email("B"), email("C")];
    expect(remapAfterSwap(s, 2, 3)[0]).toMatchObject({ yes: 2 });
    expect(remapAfterSwap(s, 2, 3).map((x: any) => x.subject ?? x.type)).toEqual(["condition", "A", "C", "B"]);
    // The condition moved down one: its target is still the same step.
    const t = [email("A"), cond("opened", 4, "end"), email("B"), email("C"), email("D")];
    expect(remapAfterSwap(t, 1, 2)[2]).toMatchObject({ type: "condition", yes: 4 });
    // ...and when that leaves the target right below it, it reads as "next".
    expect(remapAfterSwap(remapAfterSwap(t, 1, 2), 2, 3)[3]).toMatchObject({ type: "condition", yes: "next" });
    // Moved down past its own target: the jump would go back, so it becomes "next".
    const past = remapAfterSwap([email("A"), email("B"), email("C"), cond("opened", 4, "end"), email("D")], 3, 4);
    expect(past[4]).toMatchObject({ type: "condition", yes: "next", no: "end" });
    expect((past[3] as any).subject).toBe("D");
  });

  it("warns before it runs when an email question has no email before it, or no wait after the email", () => {
    expect(conditionWarnings([cond("opened", "next", "end"), email()], 0)[0]).toMatch(/no email before this step/);
    expect(conditionWarnings([email(), cond("opened", "next", "end"), email()], 1)[0]).toMatch(/Put a Wait between the email and this step/);
    expect(conditionWarnings([email(), wait(3), cond("opened", "next", "end"), email()], 2)).toEqual([]);
    expect(conditionWarnings([email(), wait(3), cond("booked_meeting", "next", "end"), email()], 2)).toEqual([]);
    // Last in the list, "next" IS the end.
    expect(conditionWarnings([email(), wait(3), cond("booked_meeting", "next", "end")], 2)[0]).toMatch(/same place/);
    expect(conditionWarnings([email(), wait(3), cond("opened", "next", "next"), email()], 2)[0]).toMatch(/same place/);
    // A retired email before it is not an email that went.
    expect(conditionWarnings([{ ...email(), enabled: false }, wait(2), cond("clicked", "next", "end"), email()], 2)[0]).toMatch(/no email before/);
  });
});

/* ═══ Saving ════════════════════════════════════════════════════════════════ */

describe("saving If / then steps", () => {
  it("stores a condition step as given, and draws no canvas node for it", async () => {
    seq(1, [email()], { status: "paused" });
    const steps = [email("First"), wait(3), cond("opened", 4, "next"), email("No path"), email("Yes path")];
    await caller(REP).sequences.updateSteps({ id: 1, steps: steps as any });
    expect(row("sequences", 1).steps[2]).toEqual({ type: "condition", check: "opened", yes: 4, no: "next" });
    const nodes = rows("sequence_nodes").filter((n) => n.sequenceId === 1);
    expect(nodes.map((n) => n.type)).toEqual(["start", "email", "wait", "email", "email"]);
  });

  it("refuses a jump backwards, in words, and saves nothing", async () => {
    seq(1, [email()], { status: "paused" });
    const r = await refusal(caller(REP).sequences.updateSteps({ id: 1, steps: [email(), wait(2), cond("opened", 0, "next"), email()] as any }));
    expect(r.code).toBe("BAD_REQUEST");
    expect(r.message).toBe(`Step 3: "Yes" goes back to step 1. An If / then step can only go forward.`);
    expect(row("sequences", 1).steps).toHaveLength(1);
  });

  it("refuses a jump to no step on create too, and a question it doesn't know", async () => {
    const r = await refusal(caller(REP).sequences.create({ name: "x", steps: [email(), cond("clicked", "next", 7)] as any }));
    expect(r.code).toBe("BAD_REQUEST");
    expect(r.message).toMatch(/goes to step 8, which doesn't exist/);
    const z = await refusal(caller(REP).sequences.create({ name: "y", steps: [cond("replied", "next", "end")] as any }));
    expect(z.code).toBe("BAD_REQUEST");
    expect(rows("sequences")).toHaveLength(0);
  });
});

/* ═══ The engine ════════════════════════════════════════════════════════════ */

describe("the engine follows the answer", () => {
  // 0 email, 1 wait, 2 IF opened → 4 else next, 3 "No path", 4 "Yes path"
  const branching = (check = "opened", yes: unknown = 4, no: unknown = "next") => [email("First"), wait(3), cond(check, yes, no), email("No path"), email("Yes path")];
  const stepOf = (id: number) => row("enrollments", id).currentStep;
  // A sequence stops anyone who books before any step can ask
  // (@shared/sequenceBookingStop), so a booking question is only reached in
  // one that switches that off.
  const KEEP_BOOKED = { settings: { ...OPEN, stopOnBooking: false } };

  it("someone who opened the last email goes down Yes", async () => {
    seq(1, branching());
    enr(11, 1, { contactId: 101 }, { currentStep: 2 });
    sentDraft(1, 11, { openCount: 1 });
    await processEnrollments();
    expect(stepOf(11)).toBe(4);
  });

  it("someone who didn't goes down No, and machine opens don't count", async () => {
    seq(1, branching());
    enr(11, 1, { contactId: 101 }, { currentStep: 2 });
    sentDraft(1, 11, { openCount: 0, machineOpenCount: 3 });
    await processEnrollments();
    expect(stepOf(11)).toBe(3);
  });

  it("asks about the LAST email sent, not an earlier one", async () => {
    seq(1, branching());
    enr(11, 1, { contactId: 101 }, { currentStep: 2 });
    sentDraft(1, 11, { openCount: 2, sentAt: new Date(now() - 9 * DAY) });
    sentDraft(2, 11, { openCount: 0, sentAt: new Date(now() - 2 * DAY) });
    await processEnrollments();
    expect(stepOf(11)).toBe(3);
  });

  it("no email sent yet (only rejected ones) answers No", async () => {
    seq(1, branching());
    enr(11, 1, { contactId: 101 }, { currentStep: 2 });
    sentDraft(1, 11, { status: "rejected", sentAt: null, openCount: 5 });
    await processEnrollments();
    expect(stepOf(11)).toBe(3);
  });

  it("clicked reads clicks, and another enrolment's email is not theirs", async () => {
    seq(1, branching("clicked"));
    enr(11, 1, { contactId: 101 }, { currentStep: 2 });
    enr(12, 1, { leadId: 201 }, { currentStep: 2 });
    sentDraft(1, 11, { clickCount: 1 });
    sentDraft(2, 99, { clickCount: 4 });
    sentDraft(3, 12, { clickCount: 0, openCount: 3 });
    await processEnrollments();
    expect(stepOf(11)).toBe(4);
    expect(stepOf(12)).toBe(3);
  });

  it('"end" finishes them on the next tick, and nothing after it runs', async () => {
    seq(1, [email("First"), wait(3), cond("opened", "next", "end"), email("Only if opened")]);
    enr(11, 1, { contactId: 101 }, { currentStep: 2 });
    sentDraft(1, 11, { openCount: 0 });
    await processEnrollments();
    expect(stepOf(11)).toBe(4);
    vi.setSystemTime(new Date(now() + 10 * MIN));
    await processEnrollments();
    expect(row("enrollments", 11).status).toBe("finished");
    expect(rows("email_drafts").filter((d) => d.enrollmentId === 11)).toHaveLength(1);
  });

  it("a meeting booked since they enrolled is Yes, by their record or their email", async () => {
    seq(1, branching("booked_meeting", "end", "next"), KEEP_BOOKED);
    enr(11, 1, { leadId: 201 }, { currentStep: 2 });
    enr(12, 1, { prospectId: 301 }, { currentStep: 2 });
    enr(13, 1, { contactId: 101 }, { currentStep: 2 });
    meeting(1, { relatedType: "lead", relatedId: 201 });
    await processEnrollments();
    // The lead matches by its record. The meeting names no email, so Ann's
    // prospect and contact records don't match it.
    expect(stepOf(11)).toBe(5);
    expect(stepOf(12)).toBe(3);
    expect(stepOf(13)).toBe(3);
  });

  it("matches a booking by the person's email address", async () => {
    seq(1, branching("booked_meeting", "end", "next"), KEEP_BOOKED);
    enr(12, 1, { prospectId: 301 }, { currentStep: 2 });
    meeting(1, { contactEmail: ANN, status: "completed" });
    await processEnrollments();
    expect(stepOf(12)).toBe(5);
  });

  it("an old meeting, a proposed or cancelled one, or another workspace's is not a booking", async () => {
    seq(1, branching("booked_meeting", "end", "next"), KEEP_BOOKED);
    enr(11, 1, { leadId: 201 }, { currentStep: 2 });
    meeting(1, { relatedType: "lead", relatedId: 201, createdAt: new Date(now() - 30 * DAY), scheduledAt: new Date(now() - 29 * DAY) });
    meeting(2, { relatedType: "lead", relatedId: 201, status: "proposed" });
    meeting(3, { relatedType: "lead", relatedId: 201, status: "cancelled" });
    meeting(4, { workspaceId: CF, relatedType: "lead", relatedId: 201 });
    await processEnrollments();
    expect(stepOf(11)).toBe(3);
  });

  it("an older meeting still counts when it is set for after they enrolled", async () => {
    seq(1, branching("booked_meeting", "end", "next"), KEEP_BOOKED);
    enr(11, 1, { leadId: 201 }, { currentStep: 2 });
    meeting(1, { relatedType: "lead", relatedId: 201, createdAt: new Date(now() - 30 * DAY), scheduledAt: new Date(now() + 2 * DAY) });
    await processEnrollments();
    expect(stepOf(11)).toBe(5);
  });

  it("a retired condition is skipped to the next step, and a stale backwards target reads as next", async () => {
    seq(1, [email("First"), wait(3), cond("opened", 4, "end", { enabled: false }), email("No path"), email("Yes path")]);
    seq(2, [email("First"), wait(3), cond("opened", 0, 1), email("After")]);
    enr(11, 1, { contactId: 101 }, { currentStep: 2 });
    enr(12, 2, { leadId: 201 }, { currentStep: 2 });
    sentDraft(1, 11, { openCount: 1 });
    sentDraft(2, 12, { openCount: 1, sequenceId: 2 });
    await processEnrollments();
    expect(stepOf(11)).toBe(3);
    expect(stepOf(12)).toBe(3);
  });

  it("waits for its own email to settle before asking", async () => {
    seq(1, branching());
    enr(11, 1, { contactId: 101 }, { currentStep: 2 });
    sentDraft(1, 11, { status: "pending_review", sentAt: null, openCount: 1 });
    await processEnrollments();
    expect(stepOf(11)).toBe(2);
  });
});

/* ═══ The preview, the conversion, the screens ══════════════════════════════ */

describe("the timeline preview follows No", () => {
  it("skips the Yes-only steps and says where Yes would go", () => {
    const steps = [email("First"), wait(3), cond("opened", 4, "next"), email("No path"), { type: "wait", days: 1 }, email("Yes path")];
    // Yes → 4 (the 1-day wait), No → next (3)
    const r = projectTimeline(steps as any, { startMs: T0, settings: OPEN, workspaceZone: "UTC", workspaceWindow: { enabled: false } as any });
    expect(r.entries.map((e) => e.index)).toEqual([0, 1, 2, 3, 4, 5]);
    const c = r.entries.find((e) => e.type === "condition")!;
    expect(c.label).toBe("If they opened the last email");
    expect(c.notes[0]).toBe("Yes: step 5. No: the next step (4). This preview follows No.");

    const ends = [email("First"), wait(3), cond("opened", "next", "end"), email("Opened only")];
    const r2 = projectTimeline(ends as any, { startMs: T0, settings: OPEN, workspaceZone: "UTC", workspaceWindow: { enabled: false } as any });
    expect(r2.entries.map((e) => e.index)).toEqual([0, 1, 2]);

    const jumps = [email("First"), wait(3), cond("opened", "next", 5), email("A"), email("B"), email("C")];
    const r3 = projectTimeline(jumps as any, { startMs: T0, settings: OPEN, workspaceZone: "UTC", workspaceWindow: { enabled: false } as any });
    expect(r3.entries.map((e) => e.index)).toEqual([0, 1, 2, 5]);
  });

  it("adds the assumption only when a sequence has a live If / then step", () => {
    const src = read("server/routers/sequenceTimeline.ts");
    expect(src).toContain('steps.some((s) => s?.type === "condition" && s.enabled !== false) ? ["At each If / then step it follows No: nobody opens, clicks or books."] : []');
  });
});

describe("a campaign can't branch", () => {
  it("converting a sequence with a live If / then step is refused, in words", async () => {
    seq(1, [email(), wait(3), cond("opened", "next", "end"), email()]);
    const r = await refusal(caller(REP).are.campaigns.createFixedFromSequence({ sequenceId: 1 }));
    expect(r.code).toBe("BAD_REQUEST");
    expect(r.message).toMatch(/a campaign can't branch, so everyone would get every email/);
    expect(rows("are_campaigns")).toHaveLength(0);
  });

  it("a retired one doesn't stand in the way", async () => {
    seq(1, [email(), wait(3), cond("opened", "next", "end", { enabled: false }), email()]);
    const r = await caller(REP).are.campaigns.createFixedFromSequence({ sequenceId: 1 });
    expect(r.steps).toBe(2);
  });
});

describe("the step editor", () => {
  const src = read("client/src/pages/usip/SequenceEditor.tsx");

  it("offers an If / then step and edits its question and both answers", () => {
    expect(src).toContain('{ key: "condition", label: "If / then (branch)", icon: GitBranch, make: () => ({ type: "condition", check: "opened", yes: "next", no: "next" }) },');
    expect(src).toContain('aria-label="What to check"');
    expect(src).toContain('aria-label={which === "yes" ? "Where Yes goes" : "Where No goes"}');
    expect(src).toContain("{CONDITION_CHECKS.map((c) => <option key={c} value={c}>{CONDITION_CHECK_LABELS[c]}</option>)}");
  });

  it("offers only later steps as targets, and shows the warnings", () => {
    expect(src).toContain(".filter(({ k }) => k > index + 1)");
    expect(src).toContain("const warnings = conditionWarnings(allSteps, index, { stopsOnBooking: bookingStops, clicks });");
    expect(src).toContain("allSteps={steps}");
    expect(src).toContain("index={i}");
  });

  it("removing or moving a step keeps every If / then on the same steps", () => {
    expect(src).toContain("const next = remapAfterRemove(steps, i); commit(next);");
    expect(src).toContain("const next = remapAfterSwap(steps, i, j); commit(next);");
    expect(src).not.toContain("const next = steps.filter((_, idx) => idx !== i);");
  });

  it("the step list says where each answer leads", () => {
    expect(src).toContain("const meta = stepMeta(s, i, steps.length);");
    expect(src).toContain("`${q}: yes → ${branchTargetLabel(s.yes, at, total)}, no → ${branchTargetLabel(s.no, at, total)}`");
  });

  it("the per-step report names an If / then step", () => {
    expect(read("server/services/sequenceAnalytics.ts")).toContain('s?.type === "condition" ? `If / then step ${i + 1}`');
  });
});
