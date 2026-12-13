/**
 * The 2026-12-12 sweep, "Finding and routing people" and the small things
 * (items 26 to 31 and 39 to 42), against the real routers on the SQL fake.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "s".repeat(64);
  return { db: null as any, chats: {} as Record<string, unknown[] | Error>, asked: [] as string[] };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./lib/unipile", async (a) => ({
  ...(await a<typeof import("./lib/unipile")>()),
  listChats: async (p: { accountId: string }) => {
    h.asked.push(p.accountId);
    const c = h.chats[p.accountId];
    if (c instanceof Error) throw c;
    return { items: c ?? [] };
  },
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { routeLeadOwner } from "./routers/leadScoring";
import { matchingPeopleIds } from "./services/peopleFilter";
import { findOrCreateAccount } from "./services/crmMatching";
import { createWorkspaceAccount } from "./services/company/associationService";
import { bridgeLeadToRecords } from "./services/leadBridge";
import { persistCompanies, scoreConfidence } from "./services/discovery/consolidate";
import { routingConditionsMatch } from "@shared/leadRouting";
import { companyPlace, sameCountry, sameState, splitRegion } from "@shared/places";
import { isAtLevel, LEVEL_RULES, MANAGEMENT_LEVELS } from "@shared/managementLevel";
import { stepDraftsFrom } from "../client/src/lib/tourDraft";

const read = (p: string) => readFileSync(join(__dirname, "..", p), "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];
const WS = 2, OTHER = 4;
const ADMIN = 20, REP = 21, REP_B = 22, LEFT = 23;

function caller(userId: number, ws = WS) {
  return appRouter.createCaller({
    user: rows("users").find((u) => u.id === userId),
    req: { protocol: "https", headers: { "x-workspace-id": String(ws) }, socket: { remoteAddress: "127.0.0.1" } },
    res: { clearCookie: () => {} },
  } as unknown as TrpcContext);
}
async function refusal(p: Promise<unknown>): Promise<{ code: string; message: string }> {
  try { await p; } catch (e: any) { return { code: e.code, message: e.message }; }
  throw new Error("expected a refusal, but it resolved");
}

beforeEach(() => {
  h.db = makeSqlFakeDb({ realMembers: true });
  h.chats = {};
  h.asked = [];
  rows("workspaces").push(
    { id: WS, name: "LSI Media", slug: "lsi", ownerUserId: ADMIN, archivedAt: null, plan: "trial" },
    { id: OTHER, name: "Other", slug: "other", ownerUserId: ADMIN, archivedAt: null, plan: "trial" },
  );
  for (const id of [ADMIN, REP, REP_B, LEFT]) {
    rows("users").push({ id, openId: `local:${id}`, name: `User ${id}`, email: `u${id}@x.example`, loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() });
  }
  const member = (id: number, userId: number, role: string, deactivatedAt: Date | null = null) => ({ id, workspaceId: WS, userId, role, title: null, quota: null, deactivatedAt, inviteToken: null, lastActiveAt: new Date(), createdAt: new Date() });
  rows("workspace_members").push(member(1, ADMIN, "admin"), member(2, REP, "rep"), member(3, REP_B, "rep"), member(4, LEFT, "rep", new Date("2026-10-01")));
  rows("workspace_settings").push({ workspaceId: WS, llmMonthlyTokenCap: null });
});

const territoryRule = (over: Record<string, unknown>) => rows("crm_territory_rules").push({
  id: rows("crm_territory_rules").length + 1, workspaceId: WS, name: "T", priority: 100, industry: null, country: null, state: null, companyContains: null,
  territoryId: 7, ownerUserId: REP_B, active: true, ...over,
});

describe("26: the People score is called what it is", () => {
  it("its bands are the ones the score is cut at", () => {
    const base = { firstName: "A", lastName: "B", title: "CEO", companyName: "C", companyDomain: null, location: null, linkedinUrl: null, email: null, sources: new Set(["x"]), sourceUrls: [], conflicts: {} };
    const at = (o: Record<string, unknown>) => scoreConfidence({ ...base, ...o } as never);
    const people = read("client/src/components/usip/people/peopleShared.tsx");
    const high = Number(/CONFIDENCE_HIGH = (\d+)/.exec(people)![1]);
    const medium = Number(/CONFIDENCE_MEDIUM = (\d+)/.exec(people)![1]);
    for (const o of [{}, { companyDomain: "c.example" }, { companyDomain: "c.example", location: "US" }, { companyDomain: "c.example", location: "US", linkedinUrl: "https://www.linkedin.com/in/ab", email: "a@c.example" }, { title: null }]) {
      const r = at(o);
      expect(r.tier, `score ${r.score}`).toBe(r.score >= high ? "high" : r.score >= medium ? "medium" : "low");
    }
    expect(at({ companyDomain: "c.example", location: "US", linkedinUrl: "https://www.linkedin.com/in/ab", email: "a@c.example" }).tier).toBe("high");
  });

  it("nothing on People or in the help calls it ICP fit", () => {
    for (const f of ["client/src/pages/usip/People.tsx", "client/src/components/usip/people/peopleShared.tsx"]) expect(read(f), f).not.toMatch(/label[:=]\s*"(High )?ICP fit/);
    expect(read("server/seedHelpContent.ts")).not.toContain("**ICP-fit score**");
  });
});

describe("30: Management level finds people by their job title", () => {
  const person = (id: number, title: string | null, seniority: string | null = null) =>
    rows("prospects").push({ id, workspaceId: WS, firstName: "P", lastName: String(id), title, seniority, verificationStatus: "verified" });
  const found = async (level: string) => (await matchingPeopleIds(WS, { seniorities: [level] })).ids;

  it("a discovered VP with no Seniority is under VP, and only there", async () => {
    person(1, "VP of Sales");
    person(2, "Chief Executive Officer");
    person(3, "Vice President, Operations");
    person(4, "President");
    person(5, "MVP Coordinator");
    person(6, null);
    expect(await found("vp")).toEqual([1, 3]);
    expect(await found("c-level")).toEqual([2, 4]);
  });

  it("a Seniority on file still decides for the person who has one", async () => {
    person(1, "VP of Sales", "manager");
    person(2, "Assistant", "C-Level");
    expect(await found("vp")).toEqual([]);
    expect(await found("manager")).toEqual([1]);
    expect(await found("c-level")).toEqual([2]);
    // A word that isn't one of the levels is looked for in the column, as before.
    expect(await found("assist")).toEqual([]);
  });

  it("the same titles read the same in the database's pattern and in code", async () => {
    const titles = ["Product Owner", "Owner", "Co-Founder", "Partner Manager", "Managing Partner", "Senior Director", "Sr. Engineer", "Junior Analyst", "Head of Marketing", "Directory Clerk", "Managerial Assistant",
      "Executive Assistant to CEO", "Office of the Chief of Police", "Regional President", "SVP & Chief People Officer", "HR Business Partner", "CIO & Partner", "Partner/CIO", "Jr. Analyst", "CFO at JR Works", "Process Owner", "Owner/CFO"];
    titles.forEach((t, i) => person(i + 1, t));
    for (const level of MANAGEMENT_LEVELS) {
      expect(await found(level), level).toEqual(titles.map((t, i) => (isAtLevel(level, { title: t }) ? i + 1 : 0)).filter(Boolean));
    }
    expect(isAtLevel("owner", { title: "Product Owner" })).toBe(false);
    expect(isAtLevel("partner", { title: "Partner Manager" })).toBe(false);
    expect(isAtLevel("partner", { title: "Managing Partner" })).toBe(true);
    expect(isAtLevel("director", { title: "Directory Clerk" })).toBe(false);
    // Shapes found in the live workspaces: working for a level is not being at it.
    const levels = (title: string) => MANAGEMENT_LEVELS.filter((l) => isAtLevel(l, { title }));
    expect(levels("Executive Assistant to CEO")).toEqual([]);
    expect(levels("AVP Corporate Secretary, Assistant to the CEO")).toEqual([]);
    expect(levels("Technical Advisor, Office of the Chief Information Officer")).toEqual([]);
    expect(levels("Senior Vice-President and Chief People Officer")).toEqual(["c-level", "vp", "senior"]);
    expect(levels("Vice  President")).toEqual(["vp"]);
    expect(levels("Founder, President and CEO")).toEqual(["c-level", "owner"]);
    expect(levels("Co-President")).toEqual(["c-level"]);
    expect(levels("HR Business Partner")).toEqual([]);
    expect(levels("Delivery Partner at Acme")).toEqual([]);
    expect(levels("Partner Relationship Manager - Enterprise")).toEqual(["manager"]);
    for (const t of ["Partner", "Partner, Acme LLP", "Managing Partner & CIO", "CIO & Partner", "Board Trustee / Partner", "Partner/CIO", "Deputy Head and Founding Partner"]) expect(isAtLevel("partner", { title: t }), t).toBe(true);
    expect(levels("JR Automation, Director of Operations")).toEqual(["director"]);
    expect(levels("IT Intern, Architecture")).toEqual(["entry"]);
    expect(levels("Portfolio Owner")).toEqual([]);
    expect(levels("CFO for Founder-Led Companies")).toEqual(["c-level"]);
    // Older MySQL reads no \b; the patterns must stay without it.
    for (const r of Object.values(LEVEL_RULES)) expect(r.title + (r.notTitle ?? "")).not.toContain("\\");
  });
});

describe("places: one spelling of a state and a country", () => {
  it("reads a region as its state and its country", () => {
    expect(splitRegion("Texas, United States")).toEqual({ state: "Texas", country: "United States" });
    expect(splitRegion("TX, US")).toEqual({ state: "Texas", country: "United States" });
    expect(splitRegion("Austin, TX")).toEqual({ state: "Texas", country: "United States" });
    expect(splitRegion("Austin, Texas, USA")).toEqual({ state: "Texas", country: "United States" });
    expect(splitRegion("CA, US")).toEqual({ state: "California", country: "United States" });
    expect(splitRegion("San Francisco, CA")).toEqual({ state: "California", country: "United States" });
    expect(splitRegion("Ontario, CA")).toEqual({ state: "Ontario", country: "Canada" });
    expect(splitRegion("Germany")).toEqual({ state: null, country: "Germany" });
    expect(splitRegion("Bavaria, Germany")).toEqual({ state: "Bavaria", country: "Germany" });
    expect(splitRegion("Northeast")).toEqual({ state: "Northeast", country: "Northeast" });
    expect(splitRegion(null)).toEqual({ state: null, country: null });
  });

  it("the headquarters beat the region, and a state implies its country", () => {
    expect(companyPlace({ hqState: "TX", hqCountry: "US", region: "Ohio, United States" })).toEqual({ state: "Texas", country: "United States" });
    expect(companyPlace({ hqState: "Texas" })).toEqual({ state: "Texas", country: "United States" });
    expect(companyPlace({ region: "Ohio, United States" })).toEqual({ state: "Ohio", country: "United States" });
    expect(sameState("tx", "Texas") && sameCountry("u.s.", "United States") && sameCountry("Kenya", "kenya")).toBe(true);
    expect(sameState("Texas", "Ohio") || sameCountry("", "United States")).toBe(false);
  });
});

describe("27: a new company gets its territory wherever it comes from", () => {
  const added = (name: string) => rows("accounts").find((a) => a.name === name);

  it("from a promoted person, a linked person, a web form and discovery alike", async () => {
    territoryRule({ companyContains: "school" });
    await findOrCreateAccount(h.db, WS, { companyName: "Elm School", companyDomain: null, industry: null, ownerUserId: REP } as never);
    await createWorkspaceAccount(WS, { name: "Oak School", domain: null } as never, "prospect");
    rows("leads").push({ id: 5, workspaceId: WS, firstName: "A", lastName: "B", email: null, company: "Ash School", ownerUserId: REP });
    await bridgeLeadToRecords(WS, 5);
    await persistCompanies(WS, [{ companyName: "Fir School", companyDomain: null, sourceUrl: null, source: "web" }] as never);
    for (const n of ["Elm School", "Oak School", "Ash School", "Fir School"]) expect(added(n), n).toMatchObject({ territoryId: 7, ownerUserId: REP_B });
  });

  it("by industry and by state, and nothing when no rule matches", async () => {
    territoryRule({ industry: "Education", territoryId: 8 });
    territoryRule({ state: "TX", territoryId: 9 });
    await findOrCreateAccount(h.db, WS, { companyName: "One", companyDomain: null, industry: "education", ownerUserId: REP } as never);
    await createWorkspaceAccount(WS, { name: "Two", domain: null, hqState: "Texas" } as never, "prospect");
    await findOrCreateAccount(h.db, WS, { companyName: "Three", companyDomain: null, industry: "Retail", ownerUserId: REP } as never);
    expect(added("One").territoryId).toBe(8);
    expect(added("Two").territoryId).toBe(9);
    expect(added("Three").territoryId ?? null).toBeNull();
    expect(added("Three").ownerUserId).toBe(REP);
  });

  it("a rule's rep who has left keeps the territory and not the owner; another workspace's rule does nothing", async () => {
    territoryRule({ companyContains: "gone", ownerUserId: LEFT });
    territoryRule({ companyContains: "theirs", workspaceId: OTHER });
    await findOrCreateAccount(h.db, WS, { companyName: "Gone Co", companyDomain: null, ownerUserId: REP } as never);
    await findOrCreateAccount(h.db, WS, { companyName: "Theirs Co", companyDomain: null, ownerUserId: REP } as never);
    expect(added("Gone Co")).toMatchObject({ territoryId: 7, ownerUserId: REP });
    expect(added("Theirs Co").territoryId ?? null).toBeNull();
  });

  it("every place that inserts a company asks for its territory first", () => {
    const places: Record<string, number> = {
      "server/routers/imports.ts": 1, "server/routers/placesSearch.ts": 1, "server/services/company/associationService.ts": 1, "server/services/crmMatching.ts": 1,
      "server/services/leadBridge.ts": 1, "server/services/discovery/consolidate.ts": 1, "server/services/research/downstreamImport.ts": 1,
    };
    for (const [f, n] of Object.entries(places)) {
      expect(read(f).match(/await routeNewCompany\(/g)?.length ?? 0, f).toBe(n);
      expect(read(f).match(/insert\(accounts\)/g)?.length ?? 0, f).toBe(n);
    }
  });
});

describe("28 and 29: lead routing sees the source and the place the app shows", () => {
  const rule = (over: Record<string, unknown>) => rows("lead_routing_rules").push({
    id: rows("lead_routing_rules").length + 1, workspaceId: WS, name: "R", priority: 10, enabled: true, conditions: { all: [] }, strategy: "direct",
    targetUserIds: [REP_B], rrCursor: 0, matchCount: 0, lastMatchedAt: null, capacityPerRep: null, ...over,
  });
  const when = (field: string, value: string, op = "eq") => ({ all: [{ field, op, value }] });

  it("a rule on the saved source matches, and so does one written for the old word", () => {
    expect(routingConditionsMatch(when("source", "landing:spring"), { source: "landing:spring" })).toBe(true);
    expect(routingConditionsMatch(when("source", "landing_page"), { source: "landing:spring" })).toBe(true);
    expect(routingConditionsMatch(when("source", "Chat"), { source: "chat:helper" })).toBe(true);
    expect(routingConditionsMatch(when("source", "landing_page", "contains"), { source: "landing:spring" })).toBe(true);
    expect(routingConditionsMatch(when("source", "landing_page", "neq"), { source: "landing:spring" })).toBe(false);
    expect(routingConditionsMatch(when("source", "landing:autumn"), { source: "landing:spring" })).toBe(false);
    expect(routingConditionsMatch(when("source", "chat"), { source: "landing:chat" })).toBe(false);
  });

  it("a rule written with a code matches the full name, and the other way round", () => {
    expect(routingConditionsMatch(when("state", "TX"), { state: "Texas" })).toBe(true);
    expect(routingConditionsMatch(when("state", "Texas"), { state: "tx" })).toBe(true);
    expect(routingConditionsMatch(when("country", "US"), { country: "United States" })).toBe(true);
    expect(routingConditionsMatch(when("state", "TX"), { state: "Ohio" })).toBe(false);
    expect(routingConditionsMatch(when("state", "TX", "neq"), { state: "Texas" })).toBe(false);
  });

  it("a landing page and a chat hand the router the source they save", () => {
    const lp = read("server/routers/landingPages.ts"), chat = read("server/routers/chatAgents.ts");
    expect(lp).toMatch(/routeLeadOwner\(page\.workspaceId, \{\s*title: null, company, source: `landing:\$\{page\.slug\}`/);
    expect(chat).toMatch(/routeLeadOwner\(agent\.workspaceId, \{\s*title: null, company: visitor\.company, source: `chat:\$\{agent\.slug\}`/);
  });

  it("a State or Country rule matches the headquarters Companies shows, or the region's own part", async () => {
    rows("accounts").push(
      { id: 1, workspaceId: WS, name: "Hq Co", industry: null, region: null, hqState: "TX", hqCountry: "US" },
      { id: 2, workspaceId: WS, name: "Csv Co", industry: null, region: "Texas, United States", hqState: null, hqCountry: null },
      { id: 3, workspaceId: WS, name: "Ohio Co", industry: null, region: "Ohio, United States", hqState: null, hqCountry: null },
    );
    rule({ conditions: when("state", "Texas") });
    expect(await routeLeadOwner(WS, { company: "Hq Co", score: 0 })).toBe(REP_B);
    expect(await routeLeadOwner(WS, { company: "Csv Co", score: 0 })).toBe(REP_B);
    expect(await routeLeadOwner(WS, { company: "Ohio Co", score: 0 })).toBeNull();
    // "Test a lead" reads it the same way.
    const test = await caller(REP).leadRouting.testLead({ lead: { company: "Csv Co" } });
    expect(test.payload).toMatchObject({ state: "Texas", country: "United States" });
    expect(test.pick?.ownerUserId).toBe(REP_B);
  });

  it("a Geography rule takes the rep of the territory rule for that state", async () => {
    rows("accounts").push({ id: 1, workspaceId: WS, name: "Csv Co", industry: null, region: "Texas, United States", hqState: null, hqCountry: null });
    rule({ strategy: "geography", targetUserIds: [REP] });
    territoryRule({ state: "TX", country: "US", ownerUserId: REP_B });
    expect(await routeLeadOwner(WS, { company: "Csv Co", score: 0 })).toBe(REP_B);
    rows("crm_territory_rules")[0].state = "Ohio";
    expect(await routeLeadOwner(WS, { company: "Csv Co", score: 0 })).toBe(REP);
  });
});

describe("31: Add to list on Companies adds the ticked companies", () => {
  it("the bar hands its ticked companies to the list picker", () => {
    const page = read("client/src/pages/usip/Companies.tsx");
    expect(page).toContain('<AddToListMenu of="companies" selectedIds={[...checked]} />');
    expect(page).not.toContain('onClick={() => setLocation("/v2/lists")}');
    const menu = read("client/src/components/usip/people/SelectionToolbar.tsx");
    expect(menu).toContain('const recordType = of === "companies" ? "account" as const : "prospect" as const;');
    expect(menu).not.toContain('recordType: "prospect"');
    expect(menu).toContain("mutateAsync({ name, entityType: of })");
  });

  it("the server takes a company on a Companies list and refuses it on a People list", async () => {
    rows("record_lists").push({ id: 1, workspaceId: WS, name: "C", entityType: "companies" }, { id: 2, workspaceId: WS, name: "P", entityType: "people" });
    rows("accounts").push({ id: 11, workspaceId: WS, name: "Acme", archivedAt: null });
    expect(await caller(REP).recordLists.addMembers({ listId: 1, recordType: "account", recordIds: [11] })).toMatchObject({ added: 1 });
    expect((await refusal(caller(REP).recordLists.addMembers({ listId: 2, recordType: "account", recordIds: [11] }))).code).toBe("BAD_REQUEST");
  });
});

describe("39: controls that did nothing are gone or work", () => {
  it("no Lists filter, Workflow picker, list-view switch or step limit", () => {
    expect(read("client/src/pages/usip/People.tsx")).not.toContain("No saved lists yet");
    expect(read("client/src/components/usip/people/SelectionToolbar.tsx")).not.toContain("WorkflowSelectionMenu");
    expect(read("client/src/pages/usip/CustomFields.tsx")).not.toContain("Show in list view");
    expect(read("client/src/components/usip/canvas/SequenceSettingsPanel.tsx")).not.toMatch(/max ?steps/i);
  });

  it("a recording opens as a new tour's steps, and only the ways on that work are kept", () => {
    const steps = stepDraftsFrom({ steps: [{ targetSelector: "#a", routeTo: "/v2/home", title: "One" }, { targetDataTourId: "b", routeTo: "/v2/people", title: "Two", advanceCondition: "route_changed" }] });
    expect(steps.map((s) => [s.sortOrder, s.title, s.targetSelector, s.targetDataTourId, s.advanceCondition])).toEqual([
      [0, "One", "#a", "", "next_button"], [1, "Two", "", "b", "next_button"],
    ]);
    expect(stepDraftsFrom({ steps: [{ sortOrder: 4, advanceCondition: "element_clicked" }] })[0]).toMatchObject({ sortOrder: 4, advanceCondition: "element_clicked" });
  });

  it("a landing page's meta description is put on the page", () => {
    const page = read("client/src/pages/LandingPage.tsx");
    expect(page).toContain("seoDescription");
    expect(page).toContain('meta[name="description"]');
  });
});

describe("40: the social inbox shows every account's newest chats", () => {
  const account = (id: number, uid: string, over: Record<string, unknown> = {}) => rows("unipile_accounts").push({ id, workspaceId: WS, userId: REP, unipileAccountId: uid, provider: "LINKEDIN", displayName: uid, status: "OK", ...over });
  const chat = (id: string, at: string) => ({ id, account_id: "x", provider: "LINKEDIN", timestamp: at });

  it("a busy account no longer hides a quiet one", async () => {
    account(1, "busy");
    account(2, "quiet");
    h.chats.busy = Array.from({ length: 5 }, (_, i) => chat(`b${i}`, `2026-12-0${i + 1}T10:00:00Z`));
    h.chats.quiet = [chat("q", "2026-12-04T12:00:00Z")];
    const r = await caller(REP).unipile.getInbox({ limit: 3 });
    expect(r.chats.map((c: any) => c.id)).toEqual(["b4", "q", "b3"]);
    expect(r).toMatchObject({ hasMore: true, failed: [] });
  });

  it("an account that can't be read is named, and the sixth account is read", async () => {
    for (let i = 1; i <= 6; i++) account(i, `acc${i}`);
    h.chats.acc2 = new Error("timeout");
    h.chats.acc6 = [chat("six", "2026-12-04T12:00:00Z")];
    const r = await caller(REP).unipile.getInbox({ limit: 30 });
    expect(r.chats.map((c: any) => c.id)).toEqual(["six"]);
    expect(r.failed).toEqual(["acc2"]);
    expect(h.asked).toHaveLength(6);
  });
});

describe("41: the rep handed a website chat can read it", () => {
  const TOKEN = "abc123";
  beforeEach(() => {
    rows("chat_agents").push({ id: 3, workspaceId: WS, name: "Helper", displayName: "Ava", slug: "helper" });
    rows("chat_sessions").push({ id: 9, workspaceId: WS, agentId: 3, token: TOKEN, visitorName: "Vi", visitorEmail: null, messages: [{ role: "visitor", text: "Hello" }], leadId: 5, updatedAt: new Date() });
    rows("leads").push({ id: 5, workspaceId: WS, firstName: "Vi", lastName: "S", ownerUserId: REP });
    rows("tasks").push({ id: 1, workspaceId: WS, ownerUserId: REP_B, description: `Website chat.\nTranscript: https://x.example/v2/inbound/chat-agents?session=${TOKEN}` });
  });

  it("the lead's owner and the task's owner can; nobody else, and not for a chat that isn't there", async () => {
    expect((await caller(REP).chatAgents.handedTranscript({ token: TOKEN })).messages).toEqual([{ role: "visitor", text: "Hello" }]);
    expect((await caller(REP_B).chatAgents.handedTranscript({ token: TOKEN })).agentName).toBe("Ava");
    expect((await refusal(caller(ADMIN).chatAgents.handedTranscript({ token: TOKEN }))).code).toBe("FORBIDDEN"); // an admin has the full page
    rows("leads")[0].ownerUserId = ADMIN;
    expect((await refusal(caller(REP).chatAgents.handedTranscript({ token: TOKEN }))).code).toBe("FORBIDDEN");
    const wrong = await refusal(caller(REP).chatAgents.handedTranscript({ token: "nope" }));
    expect(wrong.message).toBe((await refusal(caller(REP).chatAgents.handedTranscript({ token: TOKEN }))).message);
  });

  it("a wildcard is not a token, and the rest of the transcripts stay an admin's", async () => {
    expect((await refusal(caller(REP_B).chatAgents.handedTranscript({ token: "%" }))).code).toBe("BAD_REQUEST");
    expect((await refusal(caller(REP).chatAgents.sessions({ agentId: 3 }))).code).toBe("FORBIDDEN");
    expect(read("server/routers/chatAgents.ts")).not.toContain("reply in the chat");
  });
});

describe("42: a switch in the chat agent editor keeps what is being typed", () => {
  it("a read-back leaves the boxes typed into and not saved", () => {
    const page = read("client/src/pages/usip/ChatAgents.tsx");
    expect(page).toContain("for (const k of Array.from(typed.current)) fresh[k] = f[k];");
    const field = page.slice(page.indexOf("const setField = "), page.indexOf("const setField = ") + 260);
    expect(field).toContain("typed.current.delete(k);");
    expect(field).not.toContain("patch(k, v)");
  });
});
