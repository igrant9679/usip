/**
 * MissionForge review step 6 (section 5): the Monday brief, the clean-up
 * list and the pace marker on quotas.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => ({ db: null as any, wsId: 2 }));

vi.mock("./db", async (importActual) => ({
  ...(await importActual<typeof import("./db")>()),
  getDb: async () => h.db,
}));
vi.mock("./audit", () => ({ recordAudit: async () => undefined }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { elapsedPctOf, paceStatus } from "@shared/quotaPace";
import { targetName } from "../client/src/lib/targetName";
import { briefText, buildMondayBrief, isMondayMorning, runMondayBriefsAllWorkspaces } from "./services/mondayBrief";

const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];
// Monday 14 Dec 2026, 15:00 UTC = 10:00 in New York.
const NOW = new Date("2026-12-14T15:00:00Z");
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000);
const ahead = (days: number) => new Date(NOW.getTime() + days * 86_400_000);

function caller(ws: number, userId = 1) {
  h.wsId = ws;
  return appRouter.createCaller({
    user: { id: userId, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
    req: { protocol: "https", headers: { "x-workspace-id": String(ws) } },
    res: { clearCookie: () => {} },
  } as unknown as TrpcContext);
}

beforeEach(() => {
  h.db = makeSqlFakeDb({ realMembers: true });
  rows("workspaces").push({ id: 2, name: "LSI Media", ownerUserId: 1 }, { id: 4, name: "CommunityForce", ownerUserId: 1 });
  rows("users").push({ id: 1, name: "Olu Owner", email: "owner@lsi.example" }, { id: 7, name: "Rae Rep", email: "rae@lsi.example" }, { id: 8, name: "Gone", email: "gone@lsi.example" });
  const member = (id: number, workspaceId: number, userId: number, role: string, deactivatedAt: Date | null = null) =>
    ({ id, workspaceId, userId, role, deactivatedAt, inviteToken: null, lastActiveAt: new Date() });
  rows("workspace_members").push(member(1, 2, 1, "admin"), member(2, 2, 7, "rep"), member(3, 2, 8, "rep", ago(30)), member(4, 4, 1, "rep"));
  rows("pipeline_stages").push(
    { id: 1, workspaceId: 2, pipelineId: null, key: "proposal", label: "Proposal", isWon: false, isLost: false, sortOrder: 1 },
    { id: 2, workspaceId: 2, pipelineId: null, key: "won", label: "Won", isWon: true, isLost: false, sortOrder: 2 },
  );
});

describe("pace marker", () => {
  it("works out how much of the period has gone and the pace against it", () => {
    const s = new Date("2026-12-01T00:00:00Z"), e = new Date("2027-01-01T00:00:00Z");
    expect(elapsedPctOf(s, e, new Date("2026-12-16T12:00:00Z"))).toBe(50);
    expect(elapsedPctOf(s, e, new Date("2026-11-20T00:00:00Z"))).toBe(0);
    expect(elapsedPctOf(s, e, new Date("2027-02-01T00:00:00Z"))).toBe(100);
    expect(elapsedPctOf(e, s)).toBe(100);
    expect(paceStatus(100, 30)).toBe("done");
    expect(paceStatus(56, 50)).toBe("ahead");
    expect(paceStatus(55, 50)).toBe("on_pace");
    expect(paceStatus(45, 50)).toBe("on_pace");
    expect(paceStatus(44, 50)).toBe("behind");
    expect(paceStatus(null, 50)).toBeNull();
    expect(paceStatus(40, null)).toBeNull();
  });

  it("the Quota page shows it on every bar", () => {
    expect(read("server/routers/quota.ts")).toContain("elapsedPct: elapsedPctOf(range.start, range.end),");
    const q = read("client/src/pages/usip/Quota.tsx");
    expect(q.match(/elapsedPct=\{progress\.elapsedPct\}/g)).toHaveLength(3);
    expect(q).toContain("style={{ left: `${elapsedPct}%` }}");
  });
});

describe("whose target it is", () => {
  const team = [{ userId: 1, name: "Ann Rowe", deactivatedAt: null }, { userId: 2, name: "Ben Hale", deactivatedAt: new Date() }, { userId: 3, name: null, email: "cy@example.com" }];
  it("names somebody deactivated, and never shows a number", () => {
    expect(targetName(team, 1)).toBe("Ann Rowe");
    expect(targetName(team, 2)).toBe("Ben Hale (deactivated)");
    expect(targetName(team, 3)).toBe("cy@example.com");
    expect(targetName(team, 9)).toBe("Somebody no longer in this workspace");
    expect(targetName([], 1, true)).toBe("…");
    const q = read("client/src/pages/usip/Quota.tsx");
    expect(q).not.toContain("User #${");
    // Editing it: the box names the person, though only active people can be given a new target.
    expect(q).toContain("const choices = editTarget ? members.filter((m: any) => m.userId === editTarget.userId) : activeMembers;");
    expect(q).toContain("{choices.map((m: any) => (");
  });
});

describe("clean-up list", () => {
  it("finds companies with no owner or people, and open deals with no owner or next step", async () => {
    rows("accounts").push(
      { id: 10, workspaceId: 2, name: "Owned, with people", ownerUserId: 7 },
      { id: 11, workspaceId: 2, name: "No owner", ownerUserId: null },
      { id: 12, workspaceId: 2, name: "Owner left", ownerUserId: 8 },
      { id: 13, workspaceId: 2, name: "Archived", ownerUserId: null, archivedAt: ago(3) },
      { id: 14, workspaceId: 4, name: "Theirs", ownerUserId: null },
    );
    rows("contacts").push({ id: 1, workspaceId: 2, accountId: 10 }, { id: 2, workspaceId: 2, accountId: 12 }, { id: 3, workspaceId: 4, accountId: 11 });
    rows("opportunities").push(
      { id: 20, workspaceId: 2, accountId: 10, name: "Fine", stage: "proposal", ownerUserId: 7, nextStep: "Send SOW" },
      { id: 21, workspaceId: 2, accountId: 10, name: "Orphan", stage: "proposal", ownerUserId: 8, nextStep: "Call" },
      { id: 22, workspaceId: 2, accountId: 10, name: "Blank step", stage: "proposal", ownerUserId: 7, nextStep: "   " },
      { id: 23, workspaceId: 2, accountId: 10, name: "Won, ignored", stage: "won", ownerUserId: null, nextStep: null },
    );
    const r = await caller(2).dataHealth.missingBasics();
    expect(r.companiesNoOwner).toEqual({ count: 2, items: [{ id: 11, name: "No owner" }, { id: 12, name: "Owner left" }] });
    expect(r.companiesNoPeople.items.map((x) => x.id)).toEqual([11]);
    expect(r.dealsNoOwner.items.map((x) => x.id)).toEqual([21]);
    expect(r.dealsNoNextStep.items.map((x) => x.id)).toEqual([22]);
    expect(read("client/src/pages/usip/DataHealth.tsx")).toContain("<MissingBasicsSection />");
  });
});

describe("Monday brief", () => {
  function seed() {
    rows("opportunities").push(
      { id: 30, workspaceId: 2, accountId: 1, name: "Won last week", stage: "won", value: "12000", wonAt: ago(3), createdAt: ago(40), ownerUserId: 7 },
      { id: 31, workspaceId: 2, accountId: 1, name: "Won long ago", stage: "won", value: "5000", wonAt: ago(30), createdAt: ago(60), ownerUserId: 7 },
      { id: 32, workspaceId: 2, accountId: 1, name: "New this week", stage: "proposal", value: "1", createdAt: ago(2), closeDate: ahead(3), ownerUserId: 7 },
      { id: 33, workspaceId: 4, accountId: 9, name: "Theirs", stage: "proposal", value: "1", createdAt: ago(2), closeDate: ahead(2) },
      { id: 34, workspaceId: 2, accountId: 1, name: "Closes next month", stage: "proposal", value: "1", createdAt: ago(20), closeDate: ahead(20) },
      { id: 35, workspaceId: 2, accountId: 1, name: "Close date passed", stage: "proposal", value: "1", createdAt: ago(20), closeDate: ago(2) },
    );
    rows("meetings").push(
      { id: 1, workspaceId: 2, title: "Held", status: "completed", scheduledAt: ago(2) },
      { id: 2, workspaceId: 2, title: "Cancelled", status: "cancelled", scheduledAt: ago(2) },
      { id: 3, workspaceId: 2, title: "Old", status: "completed", scheduledAt: ago(20) },
    );
    rows("activities").push({ id: 1, workspaceId: 2, type: "call", createdAt: ago(1) }, { id: 2, workspaceId: 2, type: "call", createdAt: ago(9) });
    rows("tasks").push(
      { id: 1, workspaceId: 2, title: "Due Wednesday", status: "open", priority: "normal", dueAt: ahead(2), ownerUserId: 7 },
      { id: 2, workspaceId: 2, title: "Urgent, no date", status: "open", priority: "urgent", dueAt: null, ownerUserId: 7 },
      { id: 3, workspaceId: 2, title: "High, Friday", status: "open", priority: "high", dueAt: ahead(4), ownerUserId: 7 },
      { id: 4, workspaceId: 2, title: "High, Tuesday", status: "open", priority: "high", dueAt: ahead(1), ownerUserId: 7 },
      { id: 5, workspaceId: 2, title: "Done already", status: "completed", priority: "urgent", dueAt: ahead(1), ownerUserId: 7 },
      { id: 6, workspaceId: 2, title: "Left's task", status: "open", priority: "urgent", dueAt: ahead(1), ownerUserId: 8 },
      { id: 7, workspaceId: 2, title: "Next month", status: "open", priority: "low", dueAt: ahead(30), ownerUserId: 1 },
    );
    rows("agreements").push(
      { id: 1, workspaceId: 2, accountId: 1, title: "NDA ends", kind: "nda", status: "signed", endDate: ahead(5) },
      { id: 2, workspaceId: 2, accountId: 1, title: "Later", kind: "nda", status: "signed", endDate: ahead(40) },
    );
  }

  it("adds up last week, this week's deadlines and each person's top three from this workspace only", async () => {
    seed();
    rows("users").push({ id: 9, name: "No Tasks", email: "nt@lsi.example" });
    rows("workspace_members").push({ id: 9, workspaceId: 2, userId: 9, role: "rep", deactivatedAt: null, inviteToken: null, lastActiveAt: new Date() });
    const b = await buildMondayBrief(h.db, 2, NOW);
    expect(b.weekOf).toBe("2026-12-07");
    expect(b.numbers).toEqual({ wonCount: 1, wonValue: 12000, newDeals: 1, meetingsHeld: 1, activities: 1 });
    expect(b.deadlines.map((d) => [d.kind, d.title])).toEqual([
      ["task", "High, Tuesday"], ["task", "Left's task"], ["task", "Due Wednesday"], ["deal", "New this week"], ["task", "High, Friday"], ["agreement", "NDA ends"],
    ]);
    expect(b.topThree).toEqual([
      { userId: 1, name: "Olu Owner", items: [{ taskId: 7, title: "Next month", due: ahead(30) }] },
      { userId: 7, name: "Rae Rep", items: [
        { taskId: 2, title: "Urgent, no date", due: null },
        { taskId: 4, title: "High, Tuesday", due: ahead(1) },
        { taskId: 3, title: "High, Friday", due: ahead(4) },
      ] },
    ].sort((a, b) => a.userId - b.userId));
    const { subject, body } = briefText(b);
    expect(subject).toBe("Monday brief: week of Dec 7, 2026");
    for (const s of ["Last week", "Won: 1 deal, $12,000", "Going quiet", "This week's deadlines", "Deal closes: New this week", "Agreement ends: NDA ends", "Top three each", "Rae Rep", "  - Urgent, no date"]) expect(body).toContain(s);
    expect(body).not.toContain("Theirs");
  });

  it("Put it in my drafts adds one draft to me for review and sends nothing", async () => {
    seed();
    const r = await caller(2, 7).mondayBrief.draftToMe();
    const d = rows("email_drafts");
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ id: r.draftId, workspaceId: 2, toEmail: "rae@lsi.example", status: "pending_review", aiPrompt: "monday_brief", createdByUserId: 7 });
    expect(d[0].subject).toMatch(/^Monday brief: week of /);
  });

  it("only an admin turns on the Monday draft", async () => {
    expect(await caller(2).mondayBrief.getSettings()).toMatchObject({ mode: "off" });
    await caller(2).mondayBrief.setSettings({ mode: "draft" });
    expect(await caller(2).mondayBrief.getSettings()).toMatchObject({ mode: "draft" });
    await expect(caller(4).mondayBrief.setSettings({ mode: "draft" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("is Monday morning in the workspace's own time zone", () => {
    expect(isMondayMorning(new Date("2026-12-14T15:00:00Z"), "America/New_York")).toBe(true);
    expect(isMondayMorning(new Date("2026-12-14T11:00:00Z"), "America/New_York")).toBe(false); // 6am there
    expect(isMondayMorning(new Date("2026-12-14T03:00:00Z"), "America/New_York")).toBe(false); // Sunday night there
    expect(isMondayMorning(new Date("2026-12-14T03:00:00Z"), "Asia/Tokyo")).toBe(true); // noon Monday there
    expect(isMondayMorning(new Date("2026-12-14T08:00:00Z"), "Not/A_Zone")).toBe(true); // falls back to UTC
  });

  it("the hourly run drafts one to the owner each Monday, once, only where it is on", async () => {
    seed();
    rows("workspace_settings").push(
      { workspaceId: 2, mondayBriefMode: "draft", mondayBriefLastAt: null, timezone: "America/New_York" },
      { workspaceId: 4, mondayBriefMode: "off", mondayBriefLastAt: null },
    );
    expect(await runMondayBriefsAllWorkspaces(new Date("2026-12-13T15:00:00Z"))).toBe(0); // Sunday
    expect(await runMondayBriefsAllWorkspaces(NOW)).toBe(1);
    expect(await runMondayBriefsAllWorkspaces(new Date(NOW.getTime() + 3_600_000))).toBe(0); // an hour later
    const d = rows("email_drafts");
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ workspaceId: 2, toEmail: "owner@lsi.example", status: "pending_review" });
    expect(await runMondayBriefsAllWorkspaces(new Date(NOW.getTime() + 7 * 86_400_000))).toBe(1); // next Monday
  });

  it("lives under Analytics and runs hourly", () => {
    expect(read("client/src/pages/usip/AnalyticsHub.tsx")).toContain('{ id: "monday-brief", label: "Monday brief"');
    expect(read("server/_core/index.ts")).toContain("setInterval(runMondayBriefs, 60 * 60 * 1000);");
  });
});
