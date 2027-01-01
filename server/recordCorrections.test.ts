/**
 * Records and notices that said the wrong thing (sweep 2026-12-24, part D).
 *
 *   A3   what adding people to a campaign does · A5/A7 whose record a workflow
 *   rule acts for · A8 who hears about a routed lead · A9 work left behind by
 *   a directory deactivation · A10 the stop-list export · A11 a colour nothing
 *   uses · P8 archived companies · P10 a deal's last activity · P+ the stage a
 *   new deal starts in, and the Verified badge.
 *
 * The real routers and engines run on the SQL fake; the model is mocked.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, prompts: [] as string[], llm: {} as any, turn: {} as any, exportRefused: false };
});
vi.mock("./db", async (a) => ({
  ...(await a<typeof import("./db")>()),
  getDb: async () => h.db,
  checkPermission: async (_c: unknown, feature: string) => {
    if (feature === "export_data" && h.exportRefused) throw new Error("no export permission");
  },
}));
vi.mock("./_core/llm", async (a) => ({
  ...(await a<typeof import("./_core/llm")>()),
  invokeLLM: async (args: any) => {
    h.prompts.push(args.messages.map((m: any) => m.content).join("\n"));
    return { choices: [{ message: { content: JSON.stringify(h.llm) } }] };
  },
}));
vi.mock("./services/chatAgent", async (a) => ({ ...(await a<typeof import("./services/chatAgent")>()), runChatTurn: async () => h.turn }));
vi.mock("./services/company/associationService", async (a) => ({ ...(await a<typeof import("./services/company/associationService")>()), associateUnlinkedProspects: async () => ({}) }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { invalidateStageIndex, openingStageFor } from "./_core/stageSemantics";
import { processSignal, promoteProspectToCrm } from "./routers/are/execution";
import { describeAction } from "./services/assistantTools";
import { reconcileAccountBrand } from "./services/company/brandReconciler";
import { accountMatchesForLead, findOrCreateAccount } from "./services/crmMatching";
import { runDealAutopilotForWorkspace } from "./services/dealAutopilot";
import { accountForEmail } from "./services/introductions";
import { bridgeLeadToRecords } from "./services/leadBridge";
import { onJobChangeDetected } from "./services/linkedinEnrichment/jobChangeReengagement";
import { existingAccountMatches, matchAccount } from "./services/research/downstreamAccounts";
import { fireRecordUpdated } from "./services/workflowEngine";
import { AccountOverview } from "../client/src/components/usip/detail/AccountOverview";
import { ContactOverview } from "../client/src/components/usip/detail/ContactOverview";

const WS = 2, OTHER = 9;
const ADMIN = 20, REP = 21, REP_B = 22, LEFT = 23;
const DAY = 86_400_000;
const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];
const row = (t: string, id: number) => rows(t).find((r) => r.id === id);
const ago = (d: number) => new Date(Date.now() - d * DAY);
const settle = () => new Promise((r) => setTimeout(r, 30));

function caller(userId: number | null) {
  return appRouter.createCaller({
    user: userId == null ? null : rows("users").find((u) => u.id === userId),
    req: { protocol: "https", headers: { "x-workspace-id": String(WS) }, socket: { remoteAddress: "127.0.0.1" } },
    res: { clearCookie: () => {} },
  } as unknown as TrpcContext);
}

beforeEach(() => {
  h.db = makeSqlFakeDb({ realMembers: true });
  h.prompts = [];
  h.llm = {};
  h.exportRefused = false;
  invalidateStageIndex();
  rows("workspaces").push({ id: WS, name: "LSI", slug: "lsi", ownerUserId: ADMIN, archivedAt: null, plan: "trial" });
  const user = (id: number, name: string) => rows("users").push({ id, openId: `local:${id}`, name, email: `u${id}@lsi.example`, loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() });
  user(ADMIN, "Ada Admin"); user(REP, "Rae Rep"); user(REP_B, "Bo Rep"); user(LEFT, "Lee Gone");
  const member = (id: number, userId: number, role: string, deactivatedAt: Date | null = null) =>
    rows("workspace_members").push({ id, workspaceId: WS, userId, role, deactivatedAt, lastActiveAt: new Date(), inviteToken: null, createdAt: new Date() });
  member(1, ADMIN, "admin"); member(2, REP, "rep"); member(3, REP_B, "rep"); member(4, LEFT, "rep", ago(30));
  rows("workspace_settings").push({ workspaceId: WS, llmMonthlyTokenCap: null });
});

/* ─── A3 ────────────────────────────────────────────────────────────────── */

describe("A3: adding people to a campaign says what will really happen", () => {
  it("the confirm card names both cases, by ids and by filter", () => {
    for (const card of [
      describeAction("add_to_campaign", { campaignId: 7, prospectIds: [1, 2] }),
      describeAction("add_to_campaign_by_filter", { campaignId: 7, filter: {}, limit: 50 }),
    ]) {
      expect(card).toMatch(/full autonomy sends without waiting/);
      expect(card).toMatch(/in any other, nothing sends until the batch is approved/);
    }
  });
  it("nowhere still promises that nothing sends, whatever the campaign's setting", () => {
    expect(read("client/src/components/usip/RoutingSuggestions.tsx")).toContain("A campaign on full autonomy writes to them without waiting for you");
    const router = read("server/routers/assistant.ts");
    expect(router).not.toContain("the batch waits for approval");
    expect(router.match(/\$\{CAMPAIGN_ADD_SENDS\}/g)).toHaveLength(2);
  });
});

/* ─── A5, A7 ────────────────────────────────────────────────────────────── */

const rule = (triggerType: string) => rows("workflow_rules").push({
  id: rows("workflow_rules").length + 1, workspaceId: WS, name: "Tell the owner", enabled: true, triggerType, triggerConfig: {}, conditions: [], fireCount: 0,
  actions: [{ type: "create_task", params: { title: "Look", ownerUserId: "" } }, { type: "notify_user", params: { title: "Look", userId: "" } }],
});
/** Who the rule's task and its notice went to. */
const actedFor = () => [rows("tasks").map((t) => t.ownerUserId), rows("notifications").filter((n) => n.kind === "workflow_fired").map((n) => n.userId)];

describe("A5: a signal's rule acts for the record's owner", () => {
  beforeEach(() => rule("signal_received"));
  const jobChange = () => onJobChangeDetected(WS, 50, [
    { changeType: "company_changed", fieldName: "current_company_name", oldValue: "Acme", newValue: "Beta", firstObservation: false } as any,
  ]);

  it("a job change goes to whoever owns the contact, else the lead", async () => {
    rows("prospects").push({ id: 50, workspaceId: WS, firstName: "Ann", lastName: "Lee", linkedContactId: 60, linkedLeadId: 61 });
    rows("contacts").push({ id: 60, workspaceId: WS, ownerUserId: REP });
    rows("leads").push({ id: 61, workspaceId: WS, ownerUserId: REP_B });
    await jobChange();
    expect(actedFor()).toEqual([[REP], [REP]]);
    row("contacts", 60).ownerUserId = null;
    await jobChange();
    expect(actedFor()).toEqual([[REP, REP_B], [REP, REP_B]]);
  });
  it("with no owner, or one who has left, it goes to the workspace's own contact", async () => {
    rows("prospects").push({ id: 50, workspaceId: WS, firstName: "Ann", lastName: "Lee", linkedContactId: 60, linkedLeadId: null });
    rows("contacts").push({ id: 60, workspaceId: WS, ownerUserId: LEFT });
    await jobChange();
    expect(actedFor()).toEqual([[ADMIN], [ADMIN]]);
  });
  it("a rebrand goes to the account's owner", async () => {
    rows("accounts").push({ id: 40, workspaceId: WS, name: "Acme", domain: "acme.example", ownerUserId: REP, archivedAt: null, brandOverride: null, fieldProvenance: null });
    rows("brand_observations").push({ id: 1, workspaceId: WS, accountId: 40, provider: "brandfetch", contentHash: "old", rawName: "Acme Old", rawDomain: "old.example", observedAt: ago(30) });
    await reconcileAccountBrand(WS, 40, { provider: { searchReady: () => true, logoUrl: () => null, searchBrand: async () => ({ ok: true, hits: [{ name: "Acme", domain: "acme.example" }] }) } as any });
    expect(actedFor()).toEqual([[REP], [REP]]);
  });
  it("a campaign reply goes to the campaign's owner", async () => {
    rows("are_campaigns").push({ id: 7, workspaceId: WS, name: "Autumn", ownerUserId: REP, status: "active" });
    rows("prospect_queue").push({ id: 501, workspaceId: WS, campaignId: 7, email: "ann@acme.example", firstName: "Ann", lastName: "Lee", companyName: "Acme", sequenceStatus: "enrolled" });
    h.llm = { sentiment: "neutral", reason: "" };
    await processSignal(WS, 501, 7, "email_reply", { body: "Maybe later" });
    expect(actedFor()).toEqual([[REP], [REP]]);
  });
});

describe("A7: a rule on a reassignment acts for the new owner", () => {
  beforeEach(() => rule("record_updated"));
  const before = { id: 61, ownerUserId: REP, status: "new" };
  it("not the one it was taken from", async () => {
    await fireRecordUpdated(WS, "lead", 61, before, { ownerUserId: REP_B }, REP);
    expect(actedFor()).toEqual([[REP_B], [REP_B]]);
  });
  it("any other change still goes to the owner (control)", async () => {
    await fireRecordUpdated(WS, "lead", 61, before, { status: "working" }, REP);
    expect(actedFor()).toEqual([[REP], [REP]]);
  });
  it("one unassigned belongs to nobody", async () => {
    await fireRecordUpdated(WS, "lead", 61, before, { ownerUserId: null }, REP);
    expect(actedFor()).toEqual([[null], []]);
  });
});

/* ─── A8 ────────────────────────────────────────────────────────────────── */

describe("A8: whoever a lead is routed to is told", () => {
  const routed = () => rows("notifications").filter((n) => /^New lead routed to you/.test(n.title));
  const routing = (to: number) => rows("lead_routing_rules").push({
    id: 1, workspaceId: WS, name: "All", priority: 10, enabled: true, conditions: { all: [] }, strategy: "direct", targetUserIds: [to], rrCursor: 0, matchCount: 0, lastMatchedAt: null,
  });

  it("when a teammate adds a lead that a rule gives to somebody else", async () => {
    routing(REP_B);
    await caller(REP).leads.create({ firstName: "Ann", lastName: "Lee", company: "Acme" });
    expect(routed()).toMatchObject([{ userId: REP_B, relatedType: "lead" }]);
    expect(routed()[0].body).toBe("Ann Lee from Acme was added by Rae Rep and is now assigned to you.");
  });
  it("not when it comes back to the person adding it, or no rule matched (control)", async () => {
    await caller(REP).leads.create({ firstName: "Ann", lastName: "Lee" });
    routing(REP);
    await caller(REP).leads.create({ firstName: "Bob", lastName: "Ng" });
    expect(routed()).toEqual([]);
  });
  it("when the rules are run on a lead by hand, only if it changes hands", async () => {
    routing(REP_B);
    rows("leads").push({ id: 61, workspaceId: WS, firstName: "Ann", lastName: "Lee", ownerUserId: REP, score: 0 });
    await caller(REP).leadRouting.applyToLead({ leadId: 61 });
    await caller(REP).leadRouting.applyToLead({ leadId: 61 });
    expect(routed()).toMatchObject([{ userId: REP_B, relatedId: 61 }]);
  });
  it("when the website chat captures one, to the workspace's contact if nobody owns it", async () => {
    const agent = { id: 83, workspaceId: WS, slug: "help", status: "published", mode: "approval", displayName: "Elsie", greeting: "Hi", name: "Help", qualifyThreshold: 90, autoCreateLead: true, autoRoute: false, autoEnrollSequenceId: null, bookingUserId: REP, createdByUserId: REP, qualifyingQuestions: [], leadCount: 0 };
    rows("chat_agents").push(agent);
    const turn = (email: string) => ({ reply: "Thanks", score: 10, wantsMeeting: false, wantsHuman: false, intent: null, extracted: { email, name: "Vee Doe" }, summary: "" });
    h.turn = turn("vee@visitor.example");
    await caller(null).chatAgents.send({ slug: "help", message: "Hi, I'm vee@visitor.example" } as any);
    row("chat_agents", 83).bookingUserId = LEFT;
    row("chat_agents", 83).createdByUserId = LEFT;
    h.turn = turn("zed@visitor.example");
    await caller(null).chatAgents.send({ slug: "help", message: "Hi, I'm zed@visitor.example" } as any);
    expect(routed().map((n) => n.userId)).toEqual([REP]);
    expect(routed()[0].body).toContain('came in via the "Help" website chat and is now assigned to you.');
    // 2027-01-01: the workspace's contact was told it was "assigned to you", when nobody owned it.
    const unowned = rows("notifications").filter((n) => /^New lead with no owner yet: Vee Doe/.test(n.title));
    expect(unowned).toMatchObject([{ userId: ADMIN, body: 'Vee Doe came in via the "Help" website chat. Nobody owns this lead yet.' }]);
  });
});

/* ─── A9 ────────────────────────────────────────────────────────────────── */

describe("A9: a directory deactivation says what is left behind", () => {
  async function deactivate(userId: number) {
    const routes: Record<string, any> = {};
    const add = (v: string) => (p: string, f: any) => { routes[`${v} ${p}`] = f; };
    const { registerScimRoutes } = await import("./scimHttp");
    registerScimRoutes({ use: () => {}, get: add("GET"), post: add("POST"), put: add("PUT"), patch: add("PATCH"), delete: add("DELETE") } as any);
    const res: any = { statusCode: 200, status(c: number) { this.statusCode = c; return this; }, json() { return this; }, end() { return this; } };
    await routes["PATCH /api/scim/v2/Users/:id"]({ params: { id: String(userId) }, body: { active: false }, query: {}, method: "PATCH", scimProvider: { id: 1, workspaceId: WS } }, res);
    return res.statusCode;
  }
  /** The owned-work counts are raw SQL, which the fake doesn't run. */
  const owns = (n: number) => { h.db.execute = async () => [[{ n }], []]; };
  const told = () => rows("notifications").filter((n) => /left work behind/.test(n.title));

  it("to every active admin, once, and moves nothing itself", async () => {
    rows("workspace_members").push({ id: 5, workspaceId: WS, userId: 25, role: "super_admin", deactivatedAt: null }, { id: 6, workspaceId: OTHER, userId: 26, role: "admin", deactivatedAt: null });
    rows("leads").push({ id: 61, workspaceId: WS, ownerUserId: REP });
    owns(3);
    expect(await deactivate(REP)).toBeLessThan(300);
    await deactivate(REP);
    expect(told().map((n) => n.userId).sort()).toEqual([ADMIN, 25]);
    expect(told()[0].title).toBe("Rae Rep left work behind");
    expect(told()[0].relatedType).toBe("team"); // opens Users and teams (noticeLink)
    expect(told()[0].body).toMatch(/3 /);
    expect(row("leads", 61).ownerUserId).toBe(REP);
  });
  it("says nothing when they owned nothing (control)", async () => {
    owns(0);
    await deactivate(REP);
    expect(row("workspace_members", 2).deactivatedAt).toBeInstanceOf(Date);
    expect(told()).toEqual([]);
  });
  it("a notice that fails never fails the directory's request", async () => {
    h.db.execute = async () => { throw new Error("down"); };
    expect(await deactivate(REP)).toBeLessThan(300);
    expect(row("workspace_members", 2).deactivatedAt).toBeInstanceOf(Date);
  });
});

/* ─── A10, A11 ──────────────────────────────────────────────────────────── */

describe("A10: exporting the stop list takes the export permission", () => {
  beforeEach(() => rows("email_suppressions").push({ id: 1, workspaceId: WS, email: "ann@acme.example", reason: "manual", createdAt: ago(1) }));
  it("an admin denied exports is refused, one allowed gets it", async () => {
    h.exportRefused = true;
    await expect(caller(ADMIN).emailSuppressions.exportCsv({ reason: "all" })).rejects.toThrow("no export permission");
    h.exportRefused = false;
    expect(JSON.stringify(await caller(ADMIN).emailSuppressions.exportCsv({ reason: "all" }))).toContain("ann@acme.example");
  });
  it("and the button is shown only to those who may", () => {
    const page = read("client/src/pages/usip/EmailSuppressions.tsx");
    const at = page.indexOf('{can("export_data") && (');
    expect(at).toBeGreaterThan(0);
    expect(page.slice(at, at + 200)).toContain("onClick={exportCsv}");
    expect(page.match(/onClick=\{exportCsv\}/g)).toHaveLength(1);
  });
});

it("A11: Branding offers no accent colour while nothing uses one", () => {
  const section = read("client/src/components/usip/settings/BrandingSection.tsx");
  expect(section).not.toMatch(/setBrandAccent|label="Accent"/);
  expect(section).toContain('label="Primary"');
  const settings = read("server/routers/operations.ts") + read("server/db.ts");
  expect(settings).not.toMatch(/\.brandAccent\b/);
});

/* ─── P8 ────────────────────────────────────────────────────────────────── */

describe("P8: nobody is filed under an archived company", () => {
  const account = (id: number, over: Record<string, unknown> = {}) => rows("accounts").push({
    id, workspaceId: WS, name: "Acme", domain: "acme.example", normalizedDomain: "acme.example", normalizedName: "acme", hqState: null, archivedAt: null, ...over,
  });

  /** Each way a record finds its company, and what it finds. */
  const doors: Record<string, () => Promise<number | null | undefined>> = {
    "a promoted prospect, by domain": () => findOrCreateAccount(h.db, WS, { companyName: "Acme Inc", companyDomain: "acme.example" }),
    "a promoted prospect, by name": () => findOrCreateAccount(h.db, WS, { companyName: "Acme" }),
    "a web-form lead": async () => {
      rows("leads").push({ id: 61, workspaceId: WS, firstName: "Ann", lastName: "Lee", email: "ann@acme.example", company: "Acme", ownerUserId: REP });
      return (await bridgeLeadToRecords(WS, 61)).accountId;
    },
    "a converted lead": async () => (await accountMatchesForLead(h.db, WS, { company: "Acme", email: "ann@acme.example" }))[0]?.id,
    "an introduction": () => accountForEmail(h.db, WS, "ann@acme.example"),
    "a research import, by website": () => matchAccount(h.db, WS, { name: "Other", website: "acme.example" }),
    "a research import, by name": () => matchAccount(h.db, WS, { name: "Acme" }),
    "a contact import": async () => {
      await caller(REP).imports.commit({
        csvText: "First,Last,Email,Company,Site\nAnn,Lee,ann@acme.example,Acme,acme.example", filename: "f.csv",
        fieldMapping: { First: "firstName", Last: "lastName", Email: "email", Company: "company", Site: "website" }, destination: "contacts", skipDuplicates: true,
      } as any);
      return rows("contacts")[0]?.accountId;
    },
  };

  it.each(Object.keys(doors))("%s", async (door) => {
    account(40, { archivedAt: ago(3), dataStatus: "merged" });
    const without = await doors[door]();
    expect(without).not.toBe(40);
    if (without) expect(row("accounts", without)).toMatchObject({ workspaceId: WS, name: expect.any(String) });
  });
  it.each(Object.keys(doors))("%s finds the company that is still there (control)", async (door) => {
    account(40, { archivedAt: ago(3), dataStatus: "merged" });
    account(41);
    expect(await doors[door]()).toBe(41);
  });
  it("a research import's preview agrees, an extra domain of the archived company included", async () => {
    account(40, { archivedAt: ago(3) });
    rows("account_domains").push({ id: 1, workspaceId: WS, accountId: 40, normalizedDomain: "acme-old.example" });
    const orgs = [{ ref: "a", name: "Acme" }, { ref: "b", name: "Nobody", website: "acme.example" }, { ref: "c", name: "Nobody", website: "acme-old.example" }];
    expect(await matchAccount(h.db, WS, orgs[2])).toBeNull();
    expect([...(await existingAccountMatches(h.db, WS, orgs, new Map()))]).toEqual([]);
    row("accounts", 40).archivedAt = null;
    expect(await matchAccount(h.db, WS, orgs[2])).toBe(40);
    expect([...(await existingAccountMatches(h.db, WS, orgs, new Map()))].sort()).toEqual(["a", "b", "c"]);
  });
});

/* ─── P10 ───────────────────────────────────────────────────────────────── */

describe("P10: a deal's last activity includes what was logged on it", () => {
  const deal = (id: number, over: Record<string, unknown> = {}) => rows("opportunities").push({
    id, workspaceId: WS, name: `Deal ${id}`, stage: "discovery", value: "100", winProb: 20, lastActivityAt: null, updatedAt: ago(9), ownerUserId: REP, ...over,
  });
  const activity = (relatedId: number, days: number, over: Record<string, unknown> = {}) => rows("activities").push({
    id: rows("activities").length + 1, workspaceId: WS, type: "call", relatedType: "opportunity", relatedId, occurredAt: ago(days), ...over,
  });
  beforeEach(() => { h.llm = { nextStep: "", winProb: 20, risk: "", reasoning: "", priority: "normal" }; });
  const asked = () => h.prompts.map((p) => [p.match(/Deal: (.*)/)![1], p.match(/Days since last activity: (.*)/)![1]]);

  it("yesterday's call is what the model is told, not the last email reply", async () => {
    deal(80, { lastActivityAt: ago(60) });
    activity(80, 12); activity(80, 1);
    await runDealAutopilotForWorkspace(WS, "approval", 5);
    expect(asked()).toEqual([["Deal 80", "1"]]);
  });
  it("and the deals left longest are looked at first, within the same limit", async () => {
    deal(80); deal(81); deal(82, { lastActivityAt: ago(20) });
    activity(80, 1); activity(81, 30);
    await runDealAutopilotForWorkspace(WS, "approval", 2);
    expect(asked()).toEqual([["Deal 81", "30"], ["Deal 82", "20"]]);
  });
  it("a later reply, a planned call, the app's own note and another record's call don't count (control)", async () => {
    deal(80, { lastActivityAt: ago(5) }); deal(81);
    activity(80, 40);
    activity(80, -3);
    activity(80, 1, { type: "system" });
    activity(80, 2, { relatedType: "lead" });
    activity(80, 2, { workspaceId: OTHER });
    await runDealAutopilotForWorkspace(WS, "approval", 5);
    expect(asked()).toEqual([["Deal 81", "unknown"], ["Deal 80", "5"]]);
  });
});

/* ─── P+ ────────────────────────────────────────────────────────────────── */

describe("P+: a deal the engine opens lands on the board", () => {
  const stage = (id: number, key: string, sortOrder: number, over: Record<string, unknown> = {}) => rows("crm_pipeline_stages").push({
    id, workspaceId: WS, pipelineId: 5, key, name: key, sortOrder, isWon: false, isLost: false, defaultWinProb: null, ...over,
  });
  const promote = async () => {
    rows("are_campaigns").push({ id: 7, workspaceId: WS, name: "Autumn", ownerUserId: REP, status: "active" });
    rows("prospect_queue").push({ id: 501, workspaceId: WS, campaignId: 7, email: "ann@acme.example", firstName: "Ann", lastName: "Lee", companyName: "Acme", linkedContactId: null });
    await promoteProspectToCrm(WS, 501, 7, { createOpportunity: true });
    await settle();
    return rows("opportunities")[0];
  };
  it("in the default pipeline's first open stage, whatever it is called", async () => {
    rows("crm_pipelines").push({ id: 5, workspaceId: WS, name: "Sales", isDefault: true });
    stage(1, "signed", 1, { isWon: true }); stage(2, "intro_call", 2, { defaultWinProb: 15 }); stage(3, "scoping", 3);
    expect(await promote()).toMatchObject({ pipelineId: 5, stage: "intro_call", winProb: 15 });
  });
  it("as before where no pipeline is set up, or the stage names no chance of winning (control)", async () => {
    expect(await promote()).toMatchObject({ stage: "discovery", winProb: 30 });
  });
  it("a converted lead uses the same answer, and none means none", async () => {
    rows("crm_pipelines").push({ id: 5, workspaceId: WS, name: "Sales", isDefault: true });
    stage(1, "signed", 1, { isWon: true });
    invalidateStageIndex();
    expect(await openingStageFor(h.db, WS)).toBeNull();
    stage(2, "intro_call", 2);
    invalidateStageIndex();
    rows("leads").push({ id: 61, workspaceId: WS, firstName: "Ann", lastName: "Lee", company: "Acme", status: "new", ownerUserId: REP });
    await caller(REP).leads.convert({ id: 61, createOpportunity: true } as any);
    expect(rows("opportunities")[0]).toMatchObject({ pipelineId: 5, stage: "intro_call", winProb: 20 });
  });
});

describe("P+: a checked address reads as verified", () => {
  const contact = (emailVerificationStatus: string | null) => ({ id: 60, firstName: "Ann", lastName: "Lee", title: "CFO", email: "ann@acme.example", emailVerificationStatus });
  const onAccount = (s: string | null) => renderToStaticMarkup(createElement(AccountOverview as any, { account: { id: 40, name: "Acme" }, contacts: [contact(s)] }));
  const onContact = (s: string | null) => renderToStaticMarkup(createElement(ContactOverview as any, { contact: contact(s), account: null }));
  it.each(["valid", "safe", "verified"])("%s", (s) => {
    expect(onAccount(s)).toContain("Verified");
    expect(onContact(s)).toContain("Verified");
  });
  it.each(["accept_all", "risky", "invalid", "unknown", null])("%s does not (control)", (s) => {
    expect(onAccount(s)).not.toContain("Verified");
    expect(onContact(s)).not.toContain("Verified");
  });
});
