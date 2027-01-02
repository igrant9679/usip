/**
 * Step 4 (MissionForge review section 4 and E3): relationship health from
 * contact, deals and proposals, the going-quiet list with a drafted check-in,
 * and the Follow-up Autopilot, whose drafts are each written once and sent
 * only on Auto, from the owner's own mailbox.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "c".repeat(64);
  return { db: null as any, wsId: 2, llm: [] as any[], replies: [] as unknown[], windowOpen: true, paused: false };
});

vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./services/sendWindow", async (a) => ({ ...(await a<typeof import("./services/sendWindow")>()), inSendWindow: async () => h.windowOpen && !h.paused }));
vi.mock("./services/outboundPause", async (a) => ({ ...(await a<typeof import("./services/outboundPause")>()), isOutboundPaused: async () => h.paused }));
vi.mock("./_core/activeMembers", async (a) => ({
  ...(await a<typeof import("./_core/activeMembers")>()),
  activeOwnerOrNull: async (_ws: number, u: number | null | undefined) => (u === 99 ? null : u ?? null),
  workspaceNotifyUserId: async () => 1,
}));
vi.mock("./services/research/recipient", async (a) => ({
  ...(await a<typeof import("./services/research/recipient")>()),
  researchUseForRecipient: async () => undefined,
}));
vi.mock("./services/meetingScheduler", async (a) => ({
  ...(await a<typeof import("./services/meetingScheduler")>()),
  openSlotsForOwner: async () => ({ slots: ["2027-01-05T15:00:00.000Z"], durationMin: 30, timezone: "America/New_York" }),
}));
vi.mock("./_core/llm", async (a) => {
  const actual = await a<typeof import("./_core/llm")>();
  return {
    ...actual,
    invokeLLM: async (params: any) => {
      h.llm.push(params);
      const next = h.replies.shift();
      return { choices: [{ message: { content: typeof next === "string" ? next : "Subject: Checking in\n\nHi Pat, how are things?" } }] };
    },
  };
});

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { bandOf, cadencePoints, momentumPoints, recencyPoints, relationshipHealth, type HealthInputs } from "@shared/relationshipHealth";
import { healthForAccounts } from "./services/relationshipHealth";
import { invalidateArchivedWorkspaceCache } from "./_core/workspaceArchive";
import { followUpCandidates, runFollowUpAutopilot, runFollowUpAutopilotAllWorkspaces, writeFollowUpDraft } from "./services/followUpAutopilot";

const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];
const DAY = 86_400_000;
const HOUR = 3_600_000;
const NOW = Date.now();
const ago = (days: number) => new Date(NOW - days * DAY);
const ME = 1;
const TEAMMATE = 7;
function caller(ws: number, user = ME) {
  h.wsId = ws;
  return appRouter.createCaller({
    user: { id: user, openId: `u${user}`, email: `u${user}@lsi.example`, name: "Sam Rep", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
    req: { protocol: "https", headers: { "x-workspace-id": String(ws) } },
    res: { clearCookie: () => {} },
  } as unknown as TrpcContext);
}

const full: HealthInputs = { daysSinceTouch: 2, touches60d: 9, meetingOrCall60d: true, theyWroteLast: false, openDealDaysInStage: 5, proposal90d: true, hasNextStep: true };

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { 2: "admin", 4: "rep" }, wsId: () => h.wsId });
  h.llm = [];
  h.replies = [];
  rows("workspaces").push({ id: 2, name: "LSI Media" }, { id: 4, name: "CommunityForce" });
  rows("users").push({ id: ME, name: "Sam Rep" }, { id: TEAMMATE, name: "Tea Mate" });
  rows("sending_accounts").push({ id: 11, workspaceId: 2, name: "Sam", fromEmail: "sam@lsi.example", enabled: true });
  rows("email_replies").push({ id: 900, workspaceId: 2, userId: ME, sendingAccountId: 11, fromEmail: "old@x.example", receivedAt: ago(400) });
  rows("accounts").push(
    { id: 30, workspaceId: 2, name: "Pike Co" },
    { id: 31, workspaceId: 2, name: "Busy Co" },
    { id: 32, workspaceId: 4, name: "Theirs" },
  );
  rows("contacts").push(
    { id: 40, workspaceId: 2, firstName: "Pat", lastName: "Pike", email: "Pat@pike.example", accountId: 30 },
    { id: 41, workspaceId: 2, firstName: "Bea", lastName: "Busy", email: "bea@busy.example", accountId: 31 },
    { id: 42, workspaceId: 4, firstName: "Ted", lastName: "Theirs", email: "ted@theirs.example", accountId: 32 },
  );
  rows("opportunities").push(
    { id: 60, workspaceId: 2, accountId: 30, name: "Pike site", stage: "proposal", ownerUserId: ME, stageEnteredAt: ago(50), updatedAt: ago(1) },
    { id: 61, workspaceId: 2, accountId: 31, name: "Busy build", stage: "proposal", ownerUserId: TEAMMATE, stageEnteredAt: ago(3), nextStep: "Send SOW", updatedAt: ago(2) },
    { id: 62, workspaceId: 4, accountId: 32, name: "Theirs", stage: "proposal", ownerUserId: ME, stageEnteredAt: ago(1), updatedAt: ago(1) },
  );
  rows("opportunity_contact_roles").push({ id: 1, workspaceId: 2, opportunityId: 60, contactId: 40 });
  rows("crm_pipeline_stages").push(
    { id: 1, workspaceId: 2, key: "proposal", isWon: false, isLost: false },
    { id: 2, workspaceId: 2, key: "won", isWon: true, isLost: false },
  );
  // Pike: last touch 30 days ago (an activity on the contact). Busy: a call yesterday on the deal.
  rows("activities").push(
    { id: 1, workspaceId: 2, relatedType: "contact", relatedId: 40, type: "email", occurredAt: ago(30) },
    { id: 2, workspaceId: 2, relatedType: "opportunity", relatedId: 61, type: "call", occurredAt: ago(1) },
    { id: 3, workspaceId: 4, relatedType: "account", relatedId: 30, type: "note", occurredAt: ago(0) },
  );
});

describe("the score explains itself", () => {
  it("recency, cadence and momentum follow MissionForge's steps at each edge", () => {
    expect([null, 0, 7, 8, 14, 15, 21, 22, 35, 36, 60, 61].map(recencyPoints)).toEqual([0, 35, 35, 30, 30, 22, 22, 12, 12, 5, 5, 0]);
    expect([0, 1, 2, 3, 4, 6, 7].map(cadencePoints)).toEqual([0, 4, 8, 8, 12, 12, 15]);
    expect([null, 30, 31, 60, 61].map((d) => momentumPoints(d))).toEqual([0, 15, 8, 8, 0]);
    expect([70, 69, 45, 44].map(bandOf)).toEqual(["healthy", "watch", "watch", "at_risk"]);
  });

  it("a perfect relationship scores 100 with no reasons and no next step", () => {
    const r = relationshipHealth(full);
    expect(r.score).toBe(100);
    expect(r.band).toBe("healthy");
    expect(r.parts.every((p) => p.reason === null)).toBe(true);
    expect(r.nextStep).toBeNull();
    expect(r.quiet).toBe(false);
  });

  it("each lost part gives its reason, and the biggest loss gives the next step", () => {
    const r = relationshipHealth({ ...full, daysSinceTouch: 40, touches60d: 1, theyWroteLast: false, meetingOrCall60d: false });
    expect(r.score).toBe(5 + 4 + 0 + 15 + 10 + 10 + 5);
    expect(r.parts.find((p) => p.key === "recency")?.reason).toBe("Last contact 40 days ago");
    expect(r.parts.find((p) => p.key === "cadence")?.reason).toBe("1 touch in 60 days");
    expect(r.nextStep).toBe("Get in touch: a short check-in");
  });

  it("the next step comes from the biggest loss, not the first part that lost points", () => {
    const r = relationshipHealth({ ...full, touches60d: 5, proposal90d: false });
    expect(r.parts.find((p) => p.key === "cadence")?.points).toBe(12);
    expect(r.nextStep).toBe("Send a proposal");
  });

  it("their side writing last counts as two-way", () => {
    expect(relationshipHealth({ ...full, meetingOrCall60d: false, theyWroteLast: true }).parts.find((p) => p.key === "two_way")?.points).toBe(10);
  });

  it("going quiet needs an open deal and 21 days without a touch", () => {
    expect(relationshipHealth({ ...full, daysSinceTouch: 21 }).quiet).toBe(true);
    expect(relationshipHealth({ ...full, daysSinceTouch: 20 }).quiet).toBe(false);
    // Never in touch: a deal made this week is new, and one left a week is not.
    expect(relationshipHealth({ ...full, daysSinceTouch: null, openDealDaysInStage: 6 }).quiet).toBe(false);
    expect(relationshipHealth({ ...full, daysSinceTouch: null, openDealDaysInStage: 7 }).quiet).toBe(true);
    expect(relationshipHealth({ ...full, daysSinceTouch: 40, openDealDaysInStage: null }).quiet).toBe(false);
  });
});

describe("health reads every touch at the company, in this workspace only", () => {
  it("counts activities on the company's people and deals, and ignores another workspace's", async () => {
    const [pike, busy] = await healthForAccounts(h.db, 2, [30, 31], NOW);
    expect(pike.daysSinceTouch).toBe(30);
    expect(pike.quiet).toBe(true);
    expect(pike.inputs.openDealDaysInStage).toBe(50);
    expect(pike.deal?.id).toBe(60);
    expect(busy.daysSinceTouch).toBe(1);
    expect(busy.inputs.meetingOrCall60d).toBe(true);
    expect(busy.inputs.hasNextStep).toBe(true);
    expect(busy.quiet).toBe(false);
  });

  it("an email from them, matched by company or person, is a touch and makes it two-way", async () => {
    rows("email_replies").push({ id: 901, workspaceId: 2, contactId: 40, receivedAt: ago(3) });
    const [pike] = await healthForAccounts(h.db, 2, [30], NOW);
    expect(pike.daysSinceTouch).toBe(3);
    expect(pike.inputs.theyWroteLast).toBe(true);
  });

  it("an email we sent to their address is a touch, matched without regard to case", async () => {
    rows("email_log").push({ id: 1, workspaceId: 2, toEmail: "pat@pike.example", status: "sent", sentAt: ago(2) });
    rows("email_log").push({ id: 2, workspaceId: 4, toEmail: "pat@pike.example", status: "sent", sentAt: ago(0) });
    const [pike] = await healthForAccounts(h.db, 2, [30], NOW);
    expect(pike.daysSinceTouch).toBe(2);
    expect(pike.inputs.theyWroteLast).toBe(false);
  });

  it("an email sent to them from Outlook or Gmail itself is a touch; what Velocity sent through that mailbox counts once", async () => {
    rows("unipile_accounts").push({ id: 1, workspaceId: 2, userId: ME, unipileAccountId: "acc1" });
    const sent = (at: Date) => ({ workspaceId: 2, unipileAccountId: "acc1", role: "sent", lastEvent: "mail_sent", subject: "Lunch?", toJson: [{ identifier: "pat@pike.example" }], emailDate: at });
    rows("unipile_emails_cache").push({ id: 1, ...sent(ago(4)) });
    const [pike] = await healthForAccounts(h.db, 2, [30], NOW);
    expect([pike.daysSinceTouch, pike.quiet, pike.inputs.theyWroteLast, pike.inputs.touches60d]).toEqual([4, false, false, 2]);
    rows("email_log").push({ id: 1, workspaceId: 2, toEmail: "pat@pike.example", status: "sent", sentAt: new Date(ago(2).getTime() - 20_000) });
    rows("unipile_emails_cache").push({ id: 2, ...sent(ago(2)) });
    expect((await healthForAccounts(h.db, 2, [30], NOW))[0].inputs.touches60d).toBe(3);
  });

  it("a recent proposal and an open task count; a draft proposal does not", async () => {
    rows("proposals").push({ id: 1, workspaceId: 2, accountId: 30, status: "draft", sentAt: null });
    expect((await healthForAccounts(h.db, 2, [30], NOW))[0].inputs.proposal90d).toBe(false);
    rows("proposals").push({ id: 2, workspaceId: 2, accountId: 30, status: "sent", sentAt: ago(10) });
    rows("tasks").push({ id: 1, workspaceId: 2, relatedType: "account", relatedId: 30, status: "open" });
    const [pike] = await healthForAccounts(h.db, 2, [30], NOW);
    expect(pike.inputs.proposal90d).toBe(true);
    expect(pike.inputs.hasNextStep).toBe(true);
  });

  it("a proposal they turned down is not paperwork in hand", async () => {
    rows("proposals").push({ id: 3, workspaceId: 2, accountId: 30, status: "not_accepted", sentAt: ago(10) });
    expect((await healthForAccounts(h.db, 2, [30], NOW))[0].inputs.proposal90d).toBe(false);
  });

  it("another workspace's company is not scored", async () => {
    expect(await healthForAccounts(h.db, 2, [32], NOW)).toEqual([]);
    expect(await caller(2).relationshipHealth.forAccount({ accountId: 32 })).toBeNull();
  });
});

describe("going quiet", () => {
  it("lists my quiet companies, and everyone's on request", async () => {
    rows("opportunities").find((o) => o.id === 61).ownerUserId = TEAMMATE;
    rows("activities").splice(1, 1); // Busy goes quiet too: no touch at all, a week after its deal was made
    rows("opportunities").find((o) => o.id === 61).stageEnteredAt = ago(6);
    expect((await caller(2).relationshipHealth.goingQuiet({ all: true })).map((r) => r.accountId)).toEqual([30]);
    rows("opportunities").find((o) => o.id === 61).stageEnteredAt = ago(8);
    const mine = await caller(2).relationshipHealth.goingQuiet({});
    expect(mine.map((r) => r.accountId)).toEqual([30]);
    const all = await caller(2).relationshipHealth.goingQuiet({ all: true });
    expect(all.map((r) => r.accountId)).toEqual([31, 30]); // never touched sorts first
  });

  it("the check-in goes to the person on the deal, offers open times, and is sent by no one", async () => {
    const d = await caller(2).relationshipHealth.draftCheckIn({ accountId: 30 });
    expect(d.to).toBe("pat@pike.example");
    expect(d.subject).toBe("Checking in");
    expect(d.body).toBe("Hi Pat, how are things?");
    expect(d.threadId).toBeNull();
    expect(d.accountId).toBe(11);
    expect(d.times).toHaveLength(1);
    const prompt = h.llm[0].messages[1].content as string;
    expect(prompt).toContain('days_since_contact="30"');
    expect(prompt).toContain('<deal name="Pike site" stage="proposal" />');
    expect(h.llm[0].messages[0].content).toContain("Never invent");
    expect(rows("email_drafts")).toHaveLength(0);
  });

  it("the person on the deal comes before the company's other people", async () => {
    rows("contacts").unshift({ id: 39, workspaceId: 2, firstName: "Al", lastName: "Other", email: "al@pike.example", accountId: 30 });
    expect((await caller(2).relationshipHealth.draftCheckIn({ accountId: 30 })).to).toBe("pat@pike.example");
    rows("opportunity_contact_roles").length = 0;
    expect((await caller(2).relationshipHealth.draftCheckIn({ accountId: 30 })).to).toBe("al@pike.example");
  });

  it("to somebody we never wrote to, the draft speaks of no silence", async () => {
    await caller(2).relationshipHealth.draftCheckIn({ accountId: 30 });
    expect(h.llm[0].messages[0].content).toContain("haven't been in touch with for a while");
    for (const t of ["activities", "email_log", "email_replies"]) rows(t).length = 0;
    await caller(2).relationshipHealth.draftCheckIn({ accountId: 30 });
    expect(h.llm[1].messages[0].content).toContain("Write a short first note");
    expect(h.llm[1].messages[0].content).not.toContain("for a while");
    expect(h.llm[1].messages[0].content).toContain('First line: "Subject: ..."');
  });

  it("a company with no one to write to says so", async () => {
    rows("contacts").find((c) => c.id === 40).email = null;
    await expect(caller(2).relationshipHealth.draftCheckIn({ accountId: 30 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("is shown on the company page and under Waiting on you", () => {
    expect(read("client/src/pages/usip/CompanyProfile.tsx")).toContain("<RelationshipHealthCard accountId={id} />");
    expect(read("client/src/components/usip/WaitingOnYouPanel.tsx")).toContain("<GoingQuietPanel />");
  });
});

describe("Follow-up Autopilot", () => {
  const meeting = (over: any = {}) => rows("meetings").push({ id: 70, workspaceId: 2, title: "Kick-off", status: "completed", contactEmail: "Pat@pike.example", contactName: "Pat Pike", ownerUserId: ME, relatedType: "contact", relatedId: 40, scheduledAt: new Date(NOW - 5 * HOUR), ...over });

  it("finds a meeting 2-48 hours old, a proposal unanswered 5-30 days, and a quiet deal", async () => {
    meeting();
    rows("meetings").push({ id: 71, workspaceId: 2, title: "Too fresh", status: "scheduled", contactEmail: "a@b.example", scheduledAt: new Date(NOW - HOUR) });
    rows("meetings").push({ id: 72, workspaceId: 2, title: "Too old", status: "completed", contactEmail: "a@b.example", scheduledAt: new Date(NOW - 50 * HOUR) });
    rows("meetings").push({ id: 73, workspaceId: 2, title: "Cancelled", status: "cancelled", contactEmail: "a@b.example", scheduledAt: new Date(NOW - 5 * HOUR) });
    rows("meetings").push({ id: 74, workspaceId: 4, title: "Theirs", status: "completed", contactEmail: "a@b.example", scheduledAt: new Date(NOW - 5 * HOUR) });
    rows("proposals").push(
      { id: 80, workspaceId: 2, title: "Pike proposal", status: "sent", clientEmail: "pat@pike.example", clientName: "Pat Pike", createdBy: ME, sentAt: ago(6) },
      { id: 81, workspaceId: 2, title: "Too soon", status: "sent", clientEmail: "a@b.example", createdBy: ME, sentAt: ago(2) },
      { id: 82, workspaceId: 2, title: "Answered", status: "accepted", clientEmail: "a@b.example", createdBy: ME, sentAt: ago(6) },
    );
    const c = await followUpCandidates(h.db, 2, NOW);
    expect(c.map((x) => x.kind + ":" + x.key.split(":")[1])).toEqual(["meeting:70", "proposal:80", "quiet:60"]);
    expect(c[0].toEmail).toBe("pat@pike.example");
    expect(c[2].ownerUserId).toBe(ME);
  });

  it("writes no check-in to somebody nobody ever wrote to", async () => {
    expect((await followUpCandidates(h.db, 2, NOW)).map((c) => c.kind)).toEqual(["quiet"]);
    for (const t of ["activities", "email_log", "email_replies"]) rows(t).length = 0;
    expect((await caller(2).relationshipHealth.goingQuiet({ all: true })).map((r) => r.accountId)).toContain(30);
    expect(await followUpCandidates(h.db, 2, NOW)).toEqual([]);
  });

  it("writes each follow-up once, as a draft waiting for review", async () => {
    meeting();
    const [c] = await followUpCandidates(h.db, 2, NOW);
    const first = await writeFollowUpDraft(h.db, 2, c, NOW);
    expect(first.draftId).toBeGreaterThan(0);
    const d = rows("email_drafts")[0];
    expect(d).toMatchObject({ workspaceId: 2, status: "pending_review", toEmail: "pat@pike.example", subject: "Checking in", aiPrompt: "follow_up:meeting" });
    expect(rows("follow_up_drafts")[0]).toMatchObject({ workspaceId: 2, key: "meeting:70", draftId: first.draftId });
    const again = await writeFollowUpDraft(h.db, 2, c, NOW);
    expect(again).toEqual({ draftId: null, skipped: "already drafted" });
    expect(rows("email_drafts")).toHaveLength(1);
    expect(h.llm).toHaveLength(1);
  });

  it("skips a suppressed address and anyone emailed in the last three days, without spending AI", async () => {
    meeting();
    const [c] = await followUpCandidates(h.db, 2, NOW);
    // Either stop list: the email one, and the "do not contact" one (sweep 2026-12-12).
    for (const [list, row] of [
      ["email_suppressions", { reason: "unsubscribe", email: "pat@pike.example" }],
      ["are_suppression_list", { reason: "manual", email: "pat@pike.example" }],
    ] as const) {
      rows(list).push({ id: 900, workspaceId: 2, prospectId: null, ...row });
      expect((await writeFollowUpDraft(h.db, 2, c, NOW)).skipped, list).toBe("suppressed");
      rows(list).length = 0;
      rows("follow_up_drafts").length = 0;
    }
    rows("email_log").push({ id: 5, workspaceId: 2, toEmail: "pat@pike.example", status: "sent", sentAt: ago(1) });
    expect((await writeFollowUpDraft(h.db, 2, c, NOW)).skipped).toBe("emailed recently");
    expect(h.llm).toHaveLength(0);
  });

  it("the prompt holds only the facts and forbids inventing", async () => {
    meeting();
    const [c] = await followUpCandidates(h.db, 2, NOW);
    await writeFollowUpDraft(h.db, 2, c, NOW);
    expect(h.llm[0].messages[0].content).toContain("never invent");
    expect(h.llm[0].messages[1].content).toContain('<meeting title="Kick-off"');
  });

  it("Approve leaves the draft for review and tells the owner; nothing is sent", async () => {
    meeting();
    const deliver = vi.fn(async () => ({}));
    rows("activities").push({ id: 9, workspaceId: 2, relatedType: "contact", relatedId: 40, type: "email", occurredAt: ago(0) }); // not quiet
    const r = await runFollowUpAutopilot(2, "approval", { deliver });
    expect(r).toMatchObject({ drafted: 1, sent: 0 });
    expect(deliver).not.toHaveBeenCalled();
    expect(rows("notifications").at(-1)).toMatchObject({ workspaceId: 2, userId: ME, kind: "approval_request", relatedType: "email_draft" });
  });

  it("Auto sends from the owner's mailbox; a leaver's draft waits for review instead", async () => {
    meeting();
    rows("activities").push({ id: 9, workspaceId: 2, relatedType: "contact", relatedId: 40, type: "email", occurredAt: ago(0) });
    const deliver = vi.fn(async () => ({}));
    expect(await runFollowUpAutopilot(2, "auto", { deliver })).toMatchObject({ drafted: 1, sent: 1 });
    expect(deliver).toHaveBeenCalledWith({ workspaceId: 2, userId: ME, draftId: rows("email_drafts")[0].id });

    rows("meetings").push({ id: 75, workspaceId: 2, title: "Leaver's", status: "completed", contactEmail: "z@zed.example", ownerUserId: 99, scheduledAt: new Date(NOW - 4 * HOUR) });
    deliver.mockClear();
    expect(await runFollowUpAutopilot(2, "auto", { deliver })).toMatchObject({ drafted: 1, sent: 0 });
    expect(deliver).not.toHaveBeenCalled();
    expect(rows("notifications").at(-1)).toMatchObject({ userId: 1, relatedType: "email_draft" });
  });

  it("a failed send is held, not retried as a second draft", async () => {
    meeting();
    rows("activities").push({ id: 9, workspaceId: 2, relatedType: "contact", relatedId: 40, type: "email", occurredAt: ago(0) });
    const deliver = vi.fn(async () => { throw new Error("paused"); });
    expect(await runFollowUpAutopilot(2, "auto", { deliver })).toMatchObject({ drafted: 1, sent: 0, held: 1 });
    // It used to wait unseen: the owner is told, with the reason.
    expect(rows("notifications").at(-1)).toMatchObject({ userId: ME, relatedType: "email_draft", body: expect.stringContaining("not sent automatically: paused") });
    expect(await runFollowUpAutopilot(2, "auto", { deliver })).toMatchObject({ drafted: 0 });
  });

  it("Auto waits for the send window and writes nothing until it opens; Approve doesn't wait (2026-12-24)", async () => {
    meeting();
    rows("activities").push({ id: 9, workspaceId: 2, relatedType: "contact", relatedId: 40, type: "email", occurredAt: ago(0) });
    const deliver = vi.fn(async () => ({}));
    h.windowOpen = false;
    expect(await runFollowUpAutopilot(2, "auto", { deliver })).toEqual({ drafted: 0, sent: 0, skipped: 0, held: 0 });
    expect(rows("email_drafts")).toHaveLength(0);
    h.windowOpen = true;
    expect(await runFollowUpAutopilot(2, "auto", { deliver })).toMatchObject({ drafted: 1, sent: 1 });
    rows("email_drafts").length = 0; rows("follow_up_drafts").length = 0;
    h.windowOpen = false;
    expect(await runFollowUpAutopilot(2, "approval", { deliver })).toMatchObject({ drafted: 1, sent: 0 });
    h.windowOpen = true;
  });

  it("a no-show gets no thank-you", async () => {
    meeting({ status: "no_show" });
    expect((await followUpCandidates(h.db, 2, NOW)).some((c) => c.kind === "meeting")).toBe(false);
  });

  it("an archived workspace is frozen", async () => {
    meeting();
    rows("workspace_settings").push({ workspaceId: 2, followUpAutopilotMode: "approval" });
    rows("workspaces")[0].archivedAt = new Date();
    invalidateArchivedWorkspaceCache();
    expect((await runFollowUpAutopilotAllWorkspaces(vi.fn(async () => ({})))).drafted).toBe(0);
    expect(rows("email_drafts")).toHaveLength(0);
    rows("workspaces")[0].archivedAt = null;
    invalidateArchivedWorkspaceCache();
  });

  it("runs only in workspaces whose dial is on", async () => {
    meeting();
    rows("workspace_settings").push({ workspaceId: 2, followUpAutopilotMode: "off" });
    const deliver = vi.fn(async () => ({}));
    expect(await runFollowUpAutopilotAllWorkspaces(deliver)).toEqual({ workspaces: 0, drafted: 0 });
    rows("workspace_settings")[0].followUpAutopilotMode = "approval";
    expect((await runFollowUpAutopilotAllWorkspaces(deliver)).workspaces).toBe(1);
    expect(rows("email_drafts").length).toBeGreaterThan(0);
    expect(deliver).not.toHaveBeenCalled();
  });

  it("the dial is admin-only and on the Autonomy page under Sends; the cron sends through deliverEmailDraft", async () => {
    await caller(2).relationshipHealth.setFollowUpSettings({ mode: "approval" });
    expect((await caller(2).relationshipHealth.getFollowUpSettings()).mode).toBe("approval");
    await expect(caller(4).relationshipHealth.setFollowUpSettings({ mode: "auto" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(read("client/src/lib/autopilotEffects.ts")).toContain('followUps: "sends"');
    expect(read("client/src/pages/usip/WorkflowsV2.tsx")).toContain('{ key: "followUps", label: "Follow-up Autopilot"');
    const boot = read("server/_core/index.ts");
    expect(boot).toContain('deliverEmailDraft({ ...p, claimFrom: ["pending_review"], ownMailboxOnly: true })');
  });
});
