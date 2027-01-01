/**
 * Step 5 (MissionForge review E4 and section 4): stage moves suggested from a
 * client's email on the Deals dial, and meeting minutes and the call debrief,
 * where nothing is kept until it is ticked.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "c".repeat(64);
  return { db: null as any, wsId: 2, llm: [] as any[], replies: [] as unknown[], moves: [] as any[], moveFails: false };
});

vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./_core/activeMembers", async (a) => ({
  ...(await a<typeof import("./_core/activeMembers")>()),
  activeOwnerOrNull: async (_ws: number, u: number | null | undefined) => (u === 99 ? null : u ?? null),
  workspaceNotifyUserId: async () => 1,
}));
// The stage change itself (history, notices, workflows) is stageChange's own, tested there.
vi.mock("./services/stageChange", async (a) => ({
  ...(await a<typeof import("./services/stageChange")>()),
  changeOpportunityStage: async (_db: unknown, input: any) => {
    if (h.moveFails) throw new Error("Stage is from another pipeline");
    h.moves.push(input);
    return { changed: true, customerCreated: false };
  },
}));
vi.mock("./services/research/recipient", async (a) => ({
  ...(await a<typeof import("./services/research/recipient")>()),
  researchUseForRecipient: async () => undefined,
}));
vi.mock("./_core/llm", async (a) => {
  const actual = await a<typeof import("./_core/llm")>();
  return {
    ...actual,
    invokeLLM: async (params: any) => {
      h.llm.push(params);
      const next = h.replies.shift();
      return { choices: [{ message: { content: typeof next === "string" ? next : JSON.stringify(next ?? {}) } }] };
    },
  };
});

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { laterOpenStages, quoteIsIn, suggestStageFromEmail } from "./services/stageSuggestions";

const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];
const ME = 1;
function caller(ws: number, user = ME) {
  h.wsId = ws;
  return appRouter.createCaller({
    user: { id: user, openId: `u${user}`, email: `u${user}@lsi.example`, name: "Sam Rep", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
    req: { protocol: "https", headers: { "x-workspace-id": String(ws) } },
    res: { clearCookie: () => {} },
  } as unknown as TrpcContext);
}
const EMAIL = "Thanks Sam. Yes, please send over a proposal by Friday and we will review it with the board.";
const move = (over: any = {}) => ({ move: true, toStage: "proposal", signal: "proposal", quote: "please send over a proposal by Friday", reason: "They asked for a proposal", ...over });
const setDial = (mode: string) => { rows("workspace_settings").length = 0; rows("workspace_settings").push({ workspaceId: 2, stageMoveAutopilotMode: mode, dealAutopilotMode: "off" }); };

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { 2: "admin", 4: "rep" }, wsId: () => h.wsId });
  h.llm = []; h.replies = []; h.moves = []; h.moveFails = false;
  rows("workspaces").push({ id: 2, name: "LSI Media" }, { id: 4, name: "CommunityForce" });
  rows("users").push({ id: ME, name: "Sam Rep" });
  rows("sending_accounts").push({ id: 11, workspaceId: 2, name: "Sam", fromEmail: "sam@lsi.example", enabled: true });
  rows("accounts").push({ id: 30, workspaceId: 2, name: "Pike Co" });
  rows("contacts").push({ id: 40, workspaceId: 2, firstName: "Pat", lastName: "Pike", email: "pat@pike.example", accountId: 30 });
  rows("opportunities").push(
    { id: 60, workspaceId: 2, accountId: 30, name: "Pike site", stage: "discovery", pipelineId: 1, ownerUserId: ME },
    { id: 61, workspaceId: 4, accountId: 30, name: "Theirs", stage: "discovery", pipelineId: 9, ownerUserId: ME },
  );
  rows("opportunity_contact_roles").push({ id: 1, workspaceId: 2, opportunityId: 60, contactId: 40 });
  rows("crm_pipeline_stages").push(
    { id: 1, workspaceId: 2, pipelineId: 1, key: "discovery", label: "Discovery", sortOrder: 1, isWon: false, isLost: false },
    { id: 2, workspaceId: 2, pipelineId: 1, key: "proposal", label: "Proposal", sortOrder: 2, isWon: false, isLost: false },
    { id: 3, workspaceId: 2, pipelineId: 1, key: "negotiation", label: "Negotiation", sortOrder: 3, isWon: false, isLost: false },
    { id: 4, workspaceId: 2, pipelineId: 1, key: "won", label: "Won", sortOrder: 4, isWon: true, isLost: false },
    { id: 5, workspaceId: 2, pipelineId: 1, key: "lost", label: "Lost", sortOrder: 5, isWon: false, isLost: true },
    { id: 6, workspaceId: 2, pipelineId: 2, key: "other_pipe", label: "Other", sortOrder: 9, isWon: false, isLost: false },
  );
  rows("email_replies").push({ id: 500, workspaceId: 2, userId: ME, sendingAccountId: 11, contactId: 40, accountId: 30, fromEmail: "pat@pike.example", fromName: "Pat Pike", bodyText: EMAIL, receivedAt: new Date() });
  rows("meetings").push({ id: 70, workspaceId: 2, title: "Kick-off", status: "completed", contactEmail: "Pat@pike.example", relatedType: "opportunity", relatedId: 60, ownerUserId: ME, scheduledAt: new Date() });
});

describe("which moves are allowed", () => {
  it("only open stages after the current one, in the deal's own pipeline", async () => {
    expect((await laterOpenStages(h.db, 2, { stage: "discovery", pipelineId: 1 })).map((s) => s.key)).toEqual(["proposal", "negotiation"]);
    expect(await laterOpenStages(h.db, 2, { stage: "negotiation", pipelineId: 1 })).toEqual([]);
    expect(await laterOpenStages(h.db, 2, { stage: "unknown", pipelineId: 1 })).toEqual([]);
  });

  it("a quote must really be in the text, and long enough to mean something", () => {
    expect(quoteIsIn("Please send over a proposal, by Friday!", EMAIL)).toBe(true);
    expect(quoteIsIn("we accept your terms", EMAIL)).toBe(false);
    expect(quoteIsIn("yes", EMAIL)).toBe(false);
  });
});

describe("stage moves from email, on their own dial", () => {
  it("Off reads nothing and spends no AI", async () => {
    setDial("off");
    expect(await suggestStageFromEmail(h.db, 2, 500)).toBe("off");
    expect(h.llm).toHaveLength(0);
  });

  it("the Deals dial on Autonomous does not turn it on", async () => {
    rows("workspace_settings").push({ workspaceId: 2, dealAutopilotMode: "auto" });
    expect(await suggestStageFromEmail(h.db, 2, 500)).toBe("off");
    expect(h.llm).toHaveLength(0);
  });

  it("the dial is admin-only, on the Autopilots page under Changes records", async () => {
    await caller(2).debrief.setStageMoveSettings({ mode: "approval" });
    expect((await caller(2).debrief.getStageMoveSettings()).mode).toBe("approval");
    await expect(caller(4).debrief.setStageMoveSettings({ mode: "auto" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(read("client/src/lib/autopilotEffects.ts")).toContain('stageMoves: "records"');
    expect(read("client/src/pages/usip/WorkflowsV2.tsx")).toContain('{ key: "stageMoves", label: "Stage Moves"');
  });

  it("Approve leaves a suggestion with its quote and tells the owner; the deal does not move", async () => {
    setDial("approval");
    h.replies.push(move());
    expect(await suggestStageFromEmail(h.db, 2, 500)).toBe("suggested");
    expect(rows("stage_suggestions")[0]).toMatchObject({ workspaceId: 2, opportunityId: 60, fromStage: "discovery", toStage: "proposal", status: "suggested", emailReplyId: 500, quote: "please send over a proposal by Friday" });
    expect(h.moves).toHaveLength(0);
    expect(rows("notifications").at(-1)).toMatchObject({ userId: ME, kind: "approval_request", relatedType: "opportunity", relatedId: 60 });
    const prompt = h.llm[0].messages[1].content as string;
    expect(prompt).toContain("- proposal: Proposal");
    expect(prompt).not.toContain("won");
    expect(prompt).not.toContain("other_pipe");
  });

  it("Auto moves the deal through the stage change, from the email, and records it applied", async () => {
    setDial("auto");
    h.replies.push(move());
    expect(await suggestStageFromEmail(h.db, 2, 500)).toBe("applied");
    expect(h.moves[0]).toMatchObject({ workspaceId: 2, opportunityId: 60, toStage: "proposal", source: "email", actorUserId: null });
    expect(rows("stage_suggestions")[0].status).toBe("applied");
  });

  it("Auto that can't move the deal leaves it as a suggestion", async () => {
    setDial("auto");
    h.moveFails = true;
    h.replies.push(move());
    expect(await suggestStageFromEmail(h.db, 2, 500)).toBe("suggested");
    expect(rows("stage_suggestions")[0].status).toBe("suggested");
  });

  it("refuses a stage that isn't ahead, a quote that isn't in the email, and a non-move", async () => {
    setDial("auto");
    for (const r of [move({ toStage: "won" }), move({ toStage: "discovery" }), move({ quote: "we accept your terms in full" }), move({ move: false })]) {
      h.replies.push(r);
      expect(await suggestStageFromEmail(h.db, 2, 500)).toBe("no_move");
    }
    expect(h.moves).toHaveLength(0);
    expect(rows("stage_suggestions")).toHaveLength(0);
  });

  it("reads each email once, and never suggests the same move twice", async () => {
    setDial("approval");
    h.replies.push(move());
    await suggestStageFromEmail(h.db, 2, 500);
    expect(await suggestStageFromEmail(h.db, 2, 500)).toBe("duplicate");
    rows("email_replies").push({ ...rows("email_replies")[0], id: 501 });
    h.replies.push(move());
    expect(await suggestStageFromEmail(h.db, 2, 501)).toBe("duplicate");
    expect(rows("stage_suggestions")).toHaveLength(1);
  });

  it("skips automated senders and out-of-office, and mail with no open deal", async () => {
    setDial("auto");
    rows("email_replies").push({ id: 502, workspaceId: 2, contactId: 40, fromEmail: "noreply@pike.example", bodyText: EMAIL });
    rows("email_replies").push({ id: 503, workspaceId: 2, contactId: 40, fromEmail: "pat@pike.example", replyClass: "out_of_office", bodyText: EMAIL });
    expect(await suggestStageFromEmail(h.db, 2, 502)).toBe("skipped");
    expect(await suggestStageFromEmail(h.db, 2, 503)).toBe("skipped");
    rows("opportunities")[0].stage = "won";
    expect(await suggestStageFromEmail(h.db, 2, 500)).toBe("no_deal");
    expect(h.llm).toHaveLength(0);
  });

  it("another workspace's email is not read", async () => {
    setDial("auto");
    rows("workspace_settings").push({ workspaceId: 4, stageMoveAutopilotMode: "auto" });
    expect(await suggestStageFromEmail(h.db, 4, 500)).toBe("skipped");
  });

  it("accept claims the suggestion and moves the deal once; dismiss leaves it where it is", async () => {
    setDial("approval");
    h.replies.push(move());
    await suggestStageFromEmail(h.db, 2, 500);
    const id = rows("stage_suggestions")[0].id;
    expect((await caller(2).debrief.suggestionsForDeal({ opportunityId: 60 })).map((s) => s.id)).toEqual([id]);
    expect(await caller(2).debrief.acceptSuggestion({ id })).toEqual({ changed: true });
    expect(h.moves[0]).toMatchObject({ opportunityId: 60, toStage: "proposal", actorUserId: ME, source: "email" });
    await expect(caller(2).debrief.acceptSuggestion({ id })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(h.moves).toHaveLength(1);
    expect(await caller(2).debrief.suggestionsForDeal({ opportunityId: 60 })).toEqual([]);

    rows("stage_suggestions").push({ id: 900, workspaceId: 2, opportunityId: 60, fromStage: "discovery", toStage: "negotiation", status: "suggested" });
    await caller(2).debrief.dismissSuggestion({ id: 900 });
    expect(rows("stage_suggestions").find((s) => s.id === 900).status).toBe("dismissed");
    expect(h.moves).toHaveLength(1);
  });

  it("a failed move puts the suggestion back", async () => {
    rows("stage_suggestions").push({ id: 901, workspaceId: 2, opportunityId: 60, fromStage: "discovery", toStage: "proposal", status: "suggested" });
    h.moveFails = true;
    await expect(caller(2).debrief.acceptSuggestion({ id: 901 })).rejects.toBeTruthy();
    expect(rows("stage_suggestions").find((s) => s.id === 901).status).toBe("suggested");
  });

  it("another workspace can't accept it", async () => {
    rows("stage_suggestions").push({ id: 902, workspaceId: 2, opportunityId: 60, fromStage: "discovery", toStage: "proposal", status: "suggested" });
    await expect(caller(4).debrief.acceptSuggestion({ id: 902 })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("the poller reads each stored email for a move, and the deal page shows the suggestions", () => {
    const poller = read("server/inboundReplyPoller.ts");
    expect(poller).toContain("await suggestStageFromEmail(db, data.workspaceId, emailReplyId);");
    expect(read("client/src/pages/usip/OpportunityDetail.tsx")).toContain("<StageSuggestions opportunityId={o.id} />");
  });
});

describe("minutes and the debrief", () => {
  const minutes = (over: any = {}) => ({
    summary: "Kick-off went well.",
    minutes: ["Scope agreed", "  ", "Budget discussed"],
    decisions: ["Start in January"],
    actions: [{ title: "Send the SOW", owner: "Sam", dueInDays: 2 }, { title: "", owner: null, dueInDays: null }, { title: "Book the site visit", owner: null, dueInDays: 999 }],
    stageMove: { toStage: "proposal", quote: "please send over a proposal by Friday" },
    ...over,
  });

  it("extract reads the text into minutes and saves nothing", async () => {
    h.replies.push(minutes());
    const r = await caller(2).debrief.extract({ text: EMAIL, meetingId: 70 });
    expect(r.minutes).toEqual(["Scope agreed", "Budget discussed"]);
    expect(r.actions).toEqual([{ title: "Send the SOW", owner: "Sam", dueInDays: 2 }, { title: "Book the site visit", owner: null, dueInDays: null }]);
    expect(r.stageMove).toEqual({ toStage: "proposal", label: "Proposal", quote: "please send over a proposal by Friday" });
    expect(h.llm[0].messages[1].content).toContain('<deal name="Pike site" current_stage="discovery" />');
    expect(h.llm[0].messages[0].content).toContain("never add a point");
    expect(rows("activities")).toHaveLength(0);
    expect(rows("tasks")).toHaveLength(0);
    expect(rows("meetings")[0].minutes).toBeUndefined();
  });

  it("a stage move it didn't hear, or one that isn't ahead, is dropped", async () => {
    h.replies.push(minutes({ stageMove: { toStage: "proposal", quote: "they signed the contract today" } }));
    expect((await caller(2).debrief.extract({ text: EMAIL, opportunityId: 60 })).stageMove).toBeNull();
    h.replies.push(minutes({ stageMove: { toStage: "won", quote: "please send over a proposal by Friday" } }));
    expect((await caller(2).debrief.extract({ text: EMAIL, opportunityId: 60 })).stageMove).toBeNull();
  });

  it("too little to read is refused without spending AI", async () => {
    await expect(caller(2).debrief.extract({ text: "short", opportunityId: 60 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(h.llm).toHaveLength(0);
  });

  it("save writes only what came back: the activity, a task per action, the meeting's minutes, and the move", async () => {
    const r = await caller(2).debrief.save({
      meetingId: 70, transcript: EMAIL, summary: "Kick-off went well.", minutes: ["Scope agreed"], decisions: ["Start in January"],
      actions: [{ title: "Send the SOW", dueInDays: 2 }], stageMove: { toStage: "proposal" },
    });
    expect(r.taskIds).toHaveLength(1);
    expect(r.stageChanged).toBe(true);
    const act = rows("activities")[0];
    expect(act).toMatchObject({ workspaceId: 2, type: "meeting", relatedType: "opportunity", relatedId: 60, subject: "Minutes: Kick-off" });
    expect(act.body).toContain("Decisions\n- Start in January");
    expect(rows("tasks")[0]).toMatchObject({ workspaceId: 2, title: "Send the SOW", ownerUserId: ME, relatedType: "opportunity", relatedId: 60, status: "open" });
    expect(new Date(rows("tasks")[0].dueAt).getTime()).toBeGreaterThan(Date.now() + 1.9 * 86_400_000);
    expect(rows("meetings")[0].minutes).toMatchObject({ summary: "Kick-off went well.", decisions: ["Start in January"], actions: ["Send the SOW"] });
    expect(rows("meetings")[0].transcript).toBe(EMAIL);
    expect(h.moves[0]).toMatchObject({ opportunityId: 60, toStage: "proposal", source: "debrief", actorUserId: ME });
  });

  it("an unticked move, or one not ahead of the deal, does not move it", async () => {
    await caller(2).debrief.save({ opportunityId: 60, summary: "Call", minutes: [], decisions: [], actions: [], stageMove: null });
    expect(h.moves).toHaveLength(0);
    expect(rows("activities")[0].subject).toBe("Call debrief");
    await expect(caller(2).debrief.save({ opportunityId: 60, summary: "Call", minutes: [], decisions: [], actions: [], stageMove: { toStage: "won" } })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(h.moves).toHaveLength(0);
  });

  it("another workspace's meeting or deal can't be debriefed", async () => {
    await expect(caller(4).debrief.save({ meetingId: 70, summary: "x", minutes: [], decisions: [], actions: [], stageMove: null })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(caller(4).debrief.extract({ text: EMAIL, opportunityId: 60 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    // A meeting with no deal is found by its own workspace only.
    rows("meetings").push({ id: 71, workspaceId: 2, title: "Intro", status: "completed", relatedType: "contact", relatedId: 40, scheduledAt: new Date() });
    await expect(caller(4).debrief.extract({ text: EMAIL, meetingId: 71 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(h.llm).toHaveLength(0);
  });

  it("the follow-up draft goes to the meeting's guest from the minutes, and is sent by no one", async () => {
    h.replies.push("Subject: Thanks for today\n\nHi Pat, thanks for the time.");
    const d = await caller(2).debrief.draftFollowUp({ meetingId: 70, summary: "Kick-off went well.", decisions: ["Start in January"], actions: ["Send the SOW"] });
    expect(d).toMatchObject({ to: "pat@pike.example", subject: "Thanks for today", body: "Hi Pat, thanks for the time.", threadId: null, accountId: 11 });
    expect(h.llm[0].messages[1].content).toContain("- Start in January");
    expect(rows("email_drafts")).toHaveLength(0);
  });

  it("a transcript file's cue numbers and timings are dropped", async () => {
    const vtt = "WEBVTT\n\n1\n00:00:01.000 --> 00:00:04.000\nPat: Please send the proposal.\n\n2\n00:00:05.000 --> 00:00:07.000\nSam: Will do.";
    const r = await caller(2).debrief.readTranscriptFile({ fileName: "call.vtt", base64: Buffer.from(vtt).toString("base64") });
    expect(r.text).toBe("Pat: Please send the proposal.\n\nSam: Will do.");
  });

  it("the meetings list carries whether there are minutes, never the transcript", async () => {
    rows("meetings")[0].transcript = "a very long transcript";
    rows("meetings")[0].minutes = { summary: "x" };
    const [m] = await caller(2).meetings.list({ statuses: ["completed"] } as any) as any[];
    expect(m.hasMinutes).toBe(true);
    expect(m.transcript).toBeUndefined();
    expect(m.minutes).toBeUndefined();
  });

  it("is on the deal page and on each past meeting", () => {
    expect(read("client/src/pages/usip/OpportunityDetail.tsx")).toContain("<DebriefPanel opportunityId={o.id} />");
    expect(read("client/src/pages/usip/MeetingsV2.tsx")).toContain("<MinutesDialog meeting={minutesFor}");
    expect(read("client/src/components/usip/MinutesDialog.tsx")).toContain("<DebriefPanel meetingId={meeting.id}");
  });
});
