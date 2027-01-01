/**
 * What a client answers on a proposal's page reaches the person whose proposal
 * it is, and a notice opens what it is about (2027-01-01).
 *
 * "Request changes" told the client "The team will get back to you" and told
 * nobody in the team. A yes, a no and a request for more time went to the
 * workspace's owner only, never to the rep who wrote the proposal. And a notice
 * about a proposal, a deal, a task or a meeting had nothing to press.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => ({ db: null as any, broken: false }));
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./services/workflowEngine", async (a) => ({
  ...(await a<typeof import("./services/workflowEngine")>()), fireStageChanged: async () => {}, fireRecordCreated: async () => {},
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { inputMessage } from "@shared/inputMessage";
import { noticeLink } from "../client/src/lib/noticeLink";

const WS = 2, BOSS = 20, REP = 21;
const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];
const member = (id: number, role: string, over = {}) => {
  rows("users").push({ id, openId: `u${id}`, name: `User ${id}`, email: `u${id}@team.example`, loginMethod: "password", role: "user" });
  rows("workspace_members").push({ id, workspaceId: WS, userId: id, role, deactivatedAt: null, lastActiveAt: new Date(), inviteToken: null, createdAt: new Date(), ...over });
};
const proposal = (over: Record<string, unknown> = {}) => rows("proposals").push({
  id: 1, workspaceId: WS, createdBy: REP, title: "Reading program", clientName: "Example County", clientEmail: "buyer@county.example", status: "sent", shareToken: "tok-1",
  expiresAt: null, accountId: null, contactId: null, linkedOpportunityId: null, budget: null, acceptedAt: null, sentAt: new Date("2026-12-01T00:00:00Z"), requirements: [], ...over,
});
const client = () => appRouter.createCaller({
  user: null, req: { protocol: "https", ip: "198.51.100.7", headers: {}, socket: { remoteAddress: "10.0.0.1" } }, res: { clearCookie: () => {} },
} as unknown as TrpcContext).proposals;
const ask = (message = "Could phase one start with two schools?") => client().submitFeedback({ token: "tok-1", authorName: "Jamie Example", authorEmail: "jamie@county.example", message });
const told = () => rows("notifications").map((n) => n.userId).sort();

beforeEach(() => {
  h.db = makeSqlFakeDb({ realMembers: true });
  rows("workspaces").push({ id: WS, name: "Example Media", slug: "ex", ownerUserId: BOSS, archivedAt: null, plan: "trial", timezone: "America/New_York" });
  member(BOSS, "super_admin");
  member(REP, "rep");
});

describe("a change request", () => {
  it("is told to the proposal's author and the workspace's owner, in the client's words", async () => {
    proposal();
    await ask();
    expect(rows("proposal_feedback")).toHaveLength(1);
    expect(told()).toEqual([BOSS, REP]);
    const n = rows("notifications")[0];
    expect(n.title).toBe("Changes requested: Reading program");
    expect(n.body).toBe("Jamie Example (jamie@county.example): Could phase one start with two schools?");
    expect(noticeLink(n)).toEqual({ href: "/proposals/1?tab=feedback", label: "Read the request" });
    expect(rows("activities").at(-1)).toMatchObject({ relatedType: "proposal", relatedId: 1, subject: "Changes requested by Jamie Example on the client portal" });
  });
  it("is one task for the author until it is done, however often they write", async () => {
    proposal();
    await ask();
    await ask("And a shorter summary?");
    expect(rows("notifications")).toHaveLength(4);
    expect(rows("tasks")).toHaveLength(1);
    expect(rows("tasks")[0]).toMatchObject({ ownerUserId: REP, relatedType: "proposal", relatedId: 1, status: "open", priority: "high", title: "Answer the change request: Reading program" });
    expect(rows("tasks")[0].description).toContain("Could phase one start with two schools?");
    rows("tasks")[0].status = "done";
    await ask("One more thing.");
    expect(rows("tasks")).toHaveLength(2);
  });
  it("goes to the owner alone, once, when the author has left", async () => {
    proposal();
    rows("workspace_members").find((m) => m.userId === REP).deactivatedAt = new Date();
    await ask();
    expect(told()).toEqual([BOSS]);
    expect(rows("tasks")[0].ownerUserId).toBe(BOSS);
  });
  it("still thanks the client when nobody could be told: their words are saved", async () => {
    proposal();
    const insert = h.db.insert.bind(h.db);
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const { notifications } = await import("../drizzle/schema");
    h.db.insert = (t: unknown) => { if (t === notifications) throw new Error("no room"); return insert(t); };
    expect(await ask()).toEqual({ ok: true });
    expect(rows("proposal_feedback")).toHaveLength(1);
    expect(String(quiet.mock.calls[0]?.[0])).toContain("change request on proposal 1");
    quiet.mockRestore();
  });
});

describe("a yes, a no and a request for more time", () => {
  it("reach the author too, and the work is the author's", async () => {
    proposal();
    await client().requestExtension({ token: "tok-1", reason: "The board meets in February." });
    expect(told()).toEqual([BOSS, REP]);
    expect(rows("notifications").every((n) => n.relatedType === "proposal" && n.relatedId === 1)).toBe(true);
    expect(rows("tasks")[0].ownerUserId).toBe(REP);
    rows("notifications").length = 0;
    await client().acceptByToken({ token: "tok-1", signerName: "Jamie Example" });
    expect(told()).toEqual([BOSS, REP]);
    expect(rows("tasks").at(-1)).toMatchObject({ ownerUserId: REP, relatedId: 1 });
  });
  it("a no", async () => {
    proposal();
    await client().declineByToken({ token: "tok-1", reason: "Budget" });
    expect(told()).toEqual([BOSS, REP]);
  });
  it("one notice, not two, when the author is the owner", async () => {
    proposal({ createdBy: BOSS });
    await client().declineByToken({ token: "tok-1" });
    expect(told()).toEqual([BOSS]);
  });
});

describe("the client's page", () => {
  const page = read("client/src/pages/ProposalPortal.tsx");
  it("says who it is from, and that a request is with the team until the proposal is sent again", async () => {
    proposal();
    expect((await client().getByShareToken({ token: "tok-1" })).proposal).toMatchObject({ from: "Example Media", changesRequestedAt: null });
    await ask();
    rows("proposal_feedback")[0].createdAt = new Date("2026-12-05T00:00:00Z");
    expect((await client().getByShareToken({ token: "tok-1" })).proposal.changesRequestedAt).toEqual(new Date("2026-12-05T00:00:00Z"));
    rows("proposals")[0].sentAt = new Date("2026-12-08T00:00:00Z");
    expect((await client().getByShareToken({ token: "tok-1" })).proposal.changesRequestedAt).toBeNull();
    expect(page).toContain('{proposal.from || "Proposal"}');
    expect(page).toContain("For {clientLabel(proposal)}");
    expect(page).toContain('expired && isOpenForAnswer(proposal.status) ? "expired" : waitingOnTeam ? "revision_requested" : proposal.status;');
  });
  it("reads itself again after each answer", () => {
    for (const done of ["setSubmitted(true);", "setDeclined(true);", "setAccepted(true);"]) expect(page).toContain(`${done}\n      void refetch();`);
    expect(page).toContain("setExtensionSubmitted(true);\n      void refetchHistory();");
  });
  it("opens on something, also when the proposal has neither text nor dates", () => {
    expect(page).toContain('hasContent ? "content" : milestones.length > 0 ? "timeline" : "feedback"');
  });
  it("offers no yes the server would refuse, and speaks of the team, not of tasks", () => {
    expect(page).toContain("{!expired && (\n                <Button\n                  onClick={() => setAcceptDialogOpen(true)}");
    expect(page).not.toMatch(/follow-up (?:action|task)|account manager/);
  });
  it("calls their own email theirs", () => {
    const m = inputMessage([{ code: "invalid_format", format: "email", path: ["authorEmail"], message: "Invalid email address" } as any]);
    expect(m).toBe("Check the email: it doesn't look like a full email address.");
  });
});

describe("a notice opens what it is about", () => {
  it("a record opens, a task or a meeting opens its list, and the rest offer nothing", () => {
    expect(noticeLink({ relatedType: "proposal", relatedId: 4 })).toEqual({ href: "/proposals/4", label: "Open the proposal" });
    expect(noticeLink({ relatedType: "opportunity", relatedId: 4 })).toEqual({ href: "/opportunities/4", label: "Open the deal" });
    expect(noticeLink({ relatedType: "prospect", relatedId: 4 })).toEqual({ href: "/prospects/4", label: "Open the person" });
    expect(noticeLink({ relatedType: "task", relatedId: 9 })?.href).toBe("/v2/tasks");
    expect(noticeLink({ relatedType: "meeting", relatedId: null })?.href).toBe("/v2/meetings");
    expect(noticeLink({ relatedType: "icp_profile", relatedId: null })).toEqual({ href: "/are/icp", label: "Open the ICP Agent" });
    expect(noticeLink({ relatedType: "enrichment_sweep", relatedId: null })?.href).toBe("/v2/settings/enrichment-sweep");
    expect(noticeLink({ relatedType: "places_budget", relatedId: 2 })?.href).toBe("/v2/settings/integrations");
    expect(noticeLink({ relatedType: "team", relatedId: null })?.href).toBe("/v2/settings/users-teams");
    expect(noticeLink({ relatedType: "sending_account", relatedId: 3 })?.href).toBe("/v2/settings/sending-accounts");
    for (const n of [{}, { relatedType: null, relatedId: 4 }, { relatedType: "proposal", relatedId: null }, { relatedType: "proposal_feedback" }, { relatedType: "constructor", relatedId: 1 }, { relatedType: "voice_call", relatedId: 1 }]) {
      expect(noticeLink(n), JSON.stringify(n)).toBeNull();
    }
  });
  it("and opening it is reading it", () => {
    const inbox = read("client/src/pages/usip/Inbox.tsx");
    const links = Array.from(inbox.matchAll(/<Link\b[\s\S]*?>/g), (m) => m[0]);
    expect(links.length).toBeGreaterThanOrEqual(6);
    for (const l of links) expect(l).toContain("onClick={seen}");
    expect(inbox).toContain("const seen = () => { if (isUnread) markRead.mutate({ id: n.id }); };");
    // The engine's notices without a campaign or a person have a page too (2027-01-01).
    expect(inbox).toContain("const link = isMention || areDeepLink || isEmailReply || isVoiceCall ? null : noticeLink(n);");
    expect(read("server/services/enrichmentSweeper.ts")).toContain('relatedType: "enrichment_sweep",');
  });
  it("the proposal's page opens on the tab in the address", () => {
    const detail = read("client/src/pages/usip/ProposalDetail.tsx");
    expect(detail).toContain('useUrlState("tab", urlParam.oneOf(PROPOSAL_TABS, "overview"))');
    for (const t of ["overview", "content", "pricing", "timeline", "feedback", "history", "review", "share"]) expect(detail).toContain(`{ value: "${t}", label: `);
  });
  it("meetings, mailboxes and a fired rule say what they are about", () => {
    for (const [f, n] of [["server/routers/bookingLinks.ts", 2], ["server/services/meetingScheduler.ts", 2], ["server/services/inviteAnswers.ts", 1]] as const) {
      const told = read(f).split("insert(notifications)").slice(1).map((s) => s.slice(0, s.indexOf("as never")));
      expect(told.filter((s) => s.includes('relatedType: "meeting"')).length, f).toBe(n);
    }
    expect(read("server/services/mailboxHealth.ts")).toContain('relatedType: "sending_account",\n      relatedId: account.id,');
    expect(read("server/services/workflowEngine.ts").split('kind: "workflow_fired"')[1]!.slice(0, 500)).toContain("relatedType: ctx.relatedType, relatedId: ctx.relatedId");
  });
});
