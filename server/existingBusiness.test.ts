/**
 * Campaigns don't find customers, or people on an open deal, on their own
 * (owner, 2026-12-25: fix 4 of eight). Only the CRM source left them out; a
 * LinkedIn search, a scrape, Campaign Routing or a proposal could still bring
 * in the same person, and the campaign wrote to them as a stranger. Someone a
 * person adds by hand still goes in.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, hits: [] as any[], searches: 0, unreadable: false };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./routers/are/notify", async (a) => ({ ...(await a<typeof import("./routers/are/notify")>()), areNotify: async () => {} }));
vi.mock("./services/linkedin/activityGate", async (a) => ({
  ...(await a<typeof import("./services/linkedin/activityGate")>()),
  pickAccountForAction: async (i: any) => ({ unipileAccountId: i.candidates[0] ?? null, verdict: null }),
  recordLinkedInAction: async () => {},
}));
vi.mock("./services/linkedinLookup", async (a) => ({ ...(await a<typeof import("./services/linkedinLookup")>()), listUsableAccounts: async () => [{ unipileAccountId: "acct-1" }] }));
vi.mock("./lib/unipile", async (a) => ({ ...(await a<typeof import("./lib/unipile")>()), searchLinkedInPeople: async () => { h.searches++; return { items: h.hits }; } }));
vi.mock("./services/are/existingBusiness", async (a) => {
  const real = await a<typeof import("./services/are/existingBusiness")>();
  return { ...real, loadExistingBusiness: async (db: any, ws: number) => { if (h.unreadable) throw new Error("the database is away"); return real.loadExistingBusiness(db, ws); } };
});

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { runDiscovery, __resetEngineLogRepeatsForTests } from "./areEngine";
import { saveScrapeJobAndQueue } from "./routers/are/scraper";
import { existingBusinessKind, loadExistingBusiness } from "./services/are/existingBusiness";
import { pushPeopleIntoCampaign } from "./services/are/pushPeople";
import { routeProspects } from "./services/campaignRouter";

const WS = 2, ADMIN = 20;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const queued = () => rows("prospect_queue").filter((p) => p.campaignId === 7).map((p) => p.lastName).sort();
const logs = () => rows("are_engine_logs").map((l) => String(l.message)).join("\n");
const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const caller = () => appRouter.createCaller({
  user: { id: ADMIN, openId: "u", email: "a@example.com", name: "A", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { [WS]: "admin" }, wsId: () => WS });
  h.hits = []; h.searches = 0; h.unreadable = false;
  __resetEngineLogRepeatsForTests();
  rows("workspaces").push({ id: WS, name: "LSI", slug: "lsi", ownerUserId: ADMIN, archivedAt: null, plan: "trial" });
  rows("workspace_settings").push({ workspaceId: WS, areSourceOrder: null, icpFallback: null, timezone: "UTC", areScraperSources: { quickenrich: false, warmysender: false, linkedin: true, apollo: false, google_business: false, news: false, leadocean: false, internal: false } });
  rows("are_campaigns").push({
    id: 7, workspaceId: WS, name: "Counties", status: "active", targetProspectCount: 10, prospectSources: ["linkedin"], ownerUserId: ADMIN,
    icpOverrides: { targetTitles: ["Clerk"] }, discoveryQueryState: null, researchSectorId: null, researchPersonaId: null, channelsEnabled: { email: true }, dailySendCap: 50, autonomyMode: "batch_approval",
  });
  rows("accounts").push(
    { id: 1, workspaceId: WS, name: "Customer Co", domain: "customer.example" }, { id: 2, workspaceId: WS, name: "Deal Co", domain: null },
    { id: 3, workspaceId: WS, name: "Lost Co", domain: "lost.example" }, { id: 4, workspaceId: 4, name: "Elsewhere Co", domain: "elsewhere.example" },
  );
  rows("customers").push({ id: 1, workspaceId: WS, accountId: 1 }, { id: 2, workspaceId: 4, accountId: 4 });
  rows("opportunities").push({ id: 1, workspaceId: WS, accountId: 2, stage: "proposal" }, { id: 2, workspaceId: WS, accountId: 3, stage: "lost" });
  // Named on the open deal, but works somewhere else.
  rows("contacts").push({ id: 30, workspaceId: WS, email: "adviser@consult.example", linkedinUrl: "https://www.linkedin.com/in/the-adviser" });
  rows("opportunity_contact_roles").push({ id: 1, workspaceId: WS, opportunityId: 1, contactId: 30 });
});

describe("who is one already", () => {
  const kind = async (p: any) => existingBusinessKind(await loadExistingBusiness(h.db, WS), p);

  it("by the company: its record, its web address, the address they write from, or its name", async () => {
    expect(await kind({ accountId: 1 })).toBe("customer");
    expect(await kind({ companyDomain: "https://www.Customer.example/about" })).toBe("customer");
    expect(await kind({ email: "x@customer.example" })).toBe("customer");
    expect(await kind({ companyName: "Customer Co, Inc." })).toBe("customer");
    expect(await kind({ companyName: "Deal Co", companyDomain: "deal-co.example" })).toBe("open_deal");
  });

  it("not a company of the same name with another web address, a lost deal's, or another workspace's customer", async () => {
    expect(await kind({ companyName: "Customer Co", companyDomain: "another-customer.example" })).toBeNull();
    expect(await kind({ companyName: "Lost Co", companyDomain: "lost.example" })).toBeNull();
    expect(await kind({ companyName: "Elsewhere Co", email: "x@elsewhere.example" })).toBeNull();
    expect(await kind({ accountId: 4 })).toBeNull();
    expect(await kind({ companyName: "", companyDomain: "", email: "" })).toBeNull();
  });

  it("by the person, when they are named on an open deal, wherever they work", async () => {
    expect(await kind({ email: "Adviser@consult.example" })).toBe("open_deal");
    expect(await kind({ linkedinUrl: "linkedin.com/in/the-adviser/" })).toBe("open_deal");
    expect(await kind({ linkedContactId: 30 })).toBe("open_deal");
    expect(await kind({ email: "colleague@consult.example" })).toBeNull();
    rows("opportunities")[0].stage = "won";
    expect(await kind({ linkedContactId: 30 })).toBeNull();
  });

  it("a customer's free mailbox is not its web address", async () => {
    rows("accounts")[0].domain = "gmail.com";
    expect(await kind({ email: "someone@gmail.com", companyDomain: "gmail.com" })).toBeNull();
  });
});

describe("discovery, from any source", () => {
  const hit = (id: string) => ({ first_name: "Pat", last_name: id, headline: "Clerk", public_identifier: id });

  it("leaves them out, and says so on the campaign's log", async () => {
    h.hits = [hit("the-adviser"), hit("someone-new")];
    await runDiscovery(rows("are_campaigns")[0], 10);
    expect(queued()).toEqual(["someone-new"]);
    expect(logs()).toMatch(/1 found (person was|people were) not queued/);
  });

  it("asks nobody and queues nobody when it can't tell who the customers are", async () => {
    h.hits = [hit("someone-new")]; h.unreadable = true;
    expect(await runDiscovery(rows("are_campaigns")[0], 10)).toBe(0);
    expect([h.searches, queued()]).toEqual([0, []]);
  });

  it("a scrape run from the campaign page too", async () => {
    await saveScrapeJobAndQueue(WS, 7, "web", "q", [
      { firstName: "A", lastName: "Customer", title: "Clerk", companyName: "Customer Co", companyDomain: "customer.example" },
      { firstName: "B", lastName: "Deal", title: "Clerk", companyName: "Deal Co" },
      { firstName: "C", lastName: "New", title: "Clerk", companyName: "New Co", companyDomain: "new.example" },
    ] as any);
    expect(queued()).toEqual(["New"]);
  });
});

describe("people already in Velocity", () => {
  beforeEach(() => {
    rows("prospects").push(
      { id: 1, workspaceId: WS, firstName: "A", lastName: "Customer", email: "a@customer.example", company: "Customer Co", companyDomain: "customer.example" },
      { id: 2, workspaceId: WS, firstName: "B", lastName: "New", email: "b@new.example", company: "New Co", companyDomain: "new.example" },
    );
  });

  it("put in by a rule or a suggestion: left out, with the reason", async () => {
    const r = await pushPeopleIntoCampaign(WS, 7, [1, 2]);
    expect(r.added.map((a) => a.prospectId)).toEqual([2]);
    expect(r.skipped).toEqual([{ prospectId: 1, reason: "Works at a customer" }]);
  });

  it("added by hand: they go in", async () => {
    await caller().are.prospects.pushExisting({ campaignId: 7, prospectIds: [1, 2] } as any);
    expect(queued()).toEqual(["Customer", "New"]);
  });

  it("Campaign Routing suggests nothing for them, and a proposal doesn't plan for them", async () => {
    const picks = await routeProspects(WS, [1, 2]);
    expect(picks.find((p) => p.prospectId === 1)).toMatchObject({ campaignId: null, skipReason: "Works at a customer", existingBusiness: true });
    expect(picks.find((p) => p.prospectId === 2)?.existingBusiness).toBeUndefined();
    expect(read("server/services/campaignProposals.ts")).toContain("p.campaignId == null && !p.existingBusiness");
  });
});
