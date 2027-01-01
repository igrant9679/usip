/**
 * Why a campaign left somebody out can name the prospect source they came from
 * ("… searched without them"): 136 live rows did on 2026-12-31, and every
 * member read it. Only the platform owner, and LSI Media's admins there, read a
 * source's name (owner 2026-12-18); everybody else reads "Source N". Run
 * through the real routers against the SQL-evaluating fake, with made-up people.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "e".repeat(64);
  return { db: null as any };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./scheduledTaskAuth", async (a) => ({ ...(await a<typeof import("./scheduledTaskAuth")>()), requireScheduledSecret: () => true }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { registerEmailTrackingRoutes } from "./emailTracking";
import { appRouter } from "./routers";
import { invalidatePoolCache } from "./services/prospectPool";

const LSI = 2, OTHER = 5, ME = 1, PLACES = "Outside the campaign places (Virginia): QuickEnrich searched without them";
const TYPED = "Dropped with the others (QuickEnrich) by hand", PLAIN = "Wrong fit";
const NAMED = /quick\s?enrich/i;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const who = (ws: number, platform = false) => appRouter.createCaller({
  user: { id: ME, openId: "u", email: "a@example.com", name: "A", loginMethod: "password", role: platform ? "admin" : "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(ws), host: "app.example" } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const start = (ws: number, role: string, members = makeSqlFakeDb({ roles: { [ws]: role }, wsId: () => ws })) => {
  h.db = members;
  invalidatePoolCache();
  rows("platform_settings").push({ settingKey: "prospectPool", value: { workspaceId: LSI } });
  rows("prospect_pool_sources").push({ slug: "quickenrich", shared: true, monthlyCeiling: 9000, sourceNumber: 1, description: "B2B contact database" });
  rows("are_campaigns").push({ id: 5, workspaceId: ws, name: "QuickEnrich leftovers", status: "active", archivedAt: null, ownerUserId: ME, icpOverrides: {} });
  rows("prospects").push({ id: 100, workspaceId: ws, firstName: "Pat", lastName: "Example", email: "p1@pine.example", linkedLeadId: null, linkedContactId: null });
  [[1, PLACES], [2, ` ${PLACES} `], [3, TYPED], [4, PLAIN], [5, null]].forEach(([id, rejectionReason]) => rows("prospect_queue").push({
    id, workspaceId: ws, campaignId: 5, personProspectId: id === 1 ? 100 : null, person_prospect_id: id === 1 ? 100 : null, firstName: "P", lastName: String(id), companyName: "Co", email: `p${id}@pine.example`,
    sequenceStatus: "skipped", rejectionReason, rejectionKind: "other", rejectedAt: new Date(Date.now() - Number(id) * 60_000), sourceType: id === 4 ? "ai_research" : "quickenrich",
  }));
};
/** Everything of it that a screen prints, each asked as the page asks. */
const everything = async (api: ReturnType<typeof who>) => {
  const p = api.are.prospects;
  return {
    list: (await p.list({ campaignId: 5, sequenceStatus: "skipped" })).map((r: any) => r.rejectionReason),
    stats: await p.getRejectionStats({ campaignId: 5 }),
    csv: (await p.exportRejections({ campaignId: 5 })).csv,
    person: (await api.prospects.outreach({ id: 100 })).places,
  };
};

beforeEach(() => { start(OTHER, "super_admin"); });

describe("a member reads Source N", () => {
  it.each([[OTHER, "super_admin"], [OTHER, "rep"], [LSI, "manager"], [LSI, "rep"]])("workspace %i, %s: the list, the counts, the file and the person's page", async (ws, role) => {
    start(ws, role);
    const got = await everything(who(ws));
    const shown = PLACES.replace("QuickEnrich", "Source 1");
    expect(got.list).toHaveLength(5);
    expect(got.list).toEqual(expect.arrayContaining([shown, TYPED.replace("QuickEnrich", "Source 1"), PLAIN, null]));
    expect(got.stats.byReason).toEqual(expect.arrayContaining([{ reason: shown, count: 2 }, { reason: PLAIN, count: 1 }, { reason: "No reason given", count: 1 }]));
    expect(got.stats.items.find((i: any) => i.id === 1)).toMatchObject({ rejectionReason: shown });
    expect(got.csv).toContain(shown);
    expect(got.csv).toMatch(/"?Source 1"?(\n|$)/);
    expect(got.csv).toContain("ai_research");
    for (const text of [JSON.stringify(got.list), JSON.stringify([got.stats.byReason, got.stats.items]), got.csv, String(got.person[0]!.why)]) expect(text).not.toMatch(NAMED);
    expect(got.person[0]!.why).toBe(shown);
    // What somebody named their campaign is theirs.
    expect(got.person[0]!.name).toBe("QuickEnrich leftovers");
  });

  it("picking a reason lists those it stands for, and a link with the stored words still does", async () => {
    const pick = (reason: string) => who(OTHER).are.prospects.getRejectionStats({ campaignId: 5, reason });
    const shown = PLACES.replace("QuickEnrich", "Source 1");
    const got = await pick(shown);
    expect([got.itemsTotal, got.items.map((i: any) => i.id)]).toEqual([2, [1, 2]]);
    expect((await pick(PLACES)).items.map((i: any) => i.id)).toEqual(expect.arrayContaining([1]));
    expect((await pick(PLAIN)).items.map((i: any) => i.id)).toEqual([4]);
    expect((await pick("No reason given")).items.map((i: any) => i.id)).toEqual([5]);
    expect((await pick("nothing says this")).itemsTotal).toBe(0);
  });

  it("a reason of nothing but spaces is listed where it is counted, and so is one that says it gave none", async () => {
    rows("prospect_queue").push(...["   ", "", "No reason given"].map((rejectionReason, i) => ({
      ...rows("prospect_queue")[4], id: 10 + i, rejectionReason,
    })));
    const stats = await who(OTHER).are.prospects.getRejectionStats({ campaignId: 5, reason: "No reason given" });
    expect(stats.byReason).toContainEqual({ reason: "No reason given", count: 4 });
    expect([stats.itemsTotal, stats.items.map((i: any) => i.id).sort((a: number, b: number) => a - b)]).toEqual([4, [5, 10, 11, 12]]);
  });

  it("the weekly digest", async () => {
    start(OTHER, "rep", makeSqlFakeDb({ realMembers: true } as never));
    rows("workspace_members").push({ id: 1, workspaceId: OTHER, userId: ME, role: "rep", deactivatedAt: null });
    const routes: Record<string, any> = {};
    const app = new Proxy({}, { get: (_, verb) => (path: string, ...fns: any[]) => { routes[`${String(verb)} ${path}`] = fns.at(-1); } });
    registerEmailTrackingRoutes(app as never);
    const answer = { code: 200, body: null as any, status(c: number) { this.code = c; return this; }, json(b: any) { this.body = b; return this; } };
    await routes["post /api/scheduled/rejection-digest"]({ headers: {} }, answer);
    expect([answer.code, answer.body]).toEqual([200, expect.objectContaining({ ok: true })]);
    const body = String(rows("notifications")[0].body);
    expect(body).toContain("5 prospects rejected");
    expect(body).toContain("Source 1 searched without them");
    expect(body).not.toMatch(NAMED);
  });
});

describe("who may read the names does", () => {
  it.each([["an LSI Media admin", LSI, "admin", false], ["the platform owner, anywhere", OTHER, "rep", true]] as const)("%s", async (_who, ws, role, platform) => {
    start(ws, role);
    const got = await everything(who(ws, platform));
    expect(got.list).toContain(PLACES);
    expect(got.stats.byReason).toContainEqual({ reason: PLACES, count: 2 });
    expect(got.csv).toContain("QuickEnrich searched");
    expect(got.csv).toMatch(/"?quickenrich"?(\n|$)/);
    expect(got.person[0]!.why).toBe(PLACES);
  });
});

it("nothing stored is changed, and no screen prints a failure as it is stored", async () => {
  const before = JSON.stringify(rows("prospect_queue"));
  await everything(who(OTHER));
  expect(JSON.stringify(rows("prospect_queue"))).toBe(before);
  // "quickenrich: no_match" was the tooltip on a failed person's badge.
  const page = readFileSync("client/src/pages/usip/ARECampaignDetail.tsx", "utf8");
  for (const line of page.split("\n").filter((l) => l.includes("enrichmentError") && !l.includes("import "))) expect(line, line.trim()).toMatch(/describeEnrichmentError\(p\.enrichmentError\)|p\.enrichmentStatus === "failed" && !?p\.enrichmentError/);
});
