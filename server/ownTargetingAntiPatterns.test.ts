/**
 * A campaign with its own targeting is scored without the workspace ICP's
 * anti-patterns (owner, 2026-12-30: "let campaigns with their own targeting
 * ignore that list").
 *
 * The ICP is learned from the deals a workspace has already had. When those
 * were with one market, its list of poor fits marked down the very people a
 * campaign for another market names. Read here from the text the scoring model
 * is given, on every path that asks it: enrichment, Re-evaluate and
 * Re-evaluate All.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, prompts: [] as string[] };
});

vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./routers/are/notify", async (a) => ({ ...(await a<typeof import("./routers/are/notify")>()), areNotify: async () => {} }));
vi.mock("./_core/llm", async (a) => ({
  ...(await a<typeof import("./_core/llm")>()),
  invokeLLM: async (p: any) => {
    if (p?.response_format?.json_schema?.name === "icp_match_score") {
      h.prompts.push(p.messages.map((m: any) => m.content).join("\n"));
      return { choices: [{ message: { content: JSON.stringify({ industry: 15, title: 15, companySize: 15, geography: 15, antiPatternPenalty: 0, total: 64 }) } }] };
    }
    return { choices: [{ message: { content: JSON.stringify({
      triggerEvents: [], painSignals: [], personalisationHooks: [], techStack: [], recentNews: [], industryEvents: [],
      linkedinSummary: "s", companyOneLiner: "c", inferredCompanyName: "", recommendedChannel: "email",
      recommendedTiming: { dayOfWeek: "Tue", hourOfDay: 10, timezone: "UTC" }, enrichmentConfidence: 70,
    }) } }] };
  },
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { runEnrichAgent } from "./routers/are/prospects";
import { buildEffectiveIcp, namesItsOwnBuyers } from "./services/are/effectiveIcp";
import { __resetJobRunnerForTests, tickJobs } from "./services/jobs/runner";

const WS = 2;
const ADMIN = 20;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const caller = () => appRouter.createCaller({
  user: { id: ADMIN, openId: "u20", email: "u20@example.com", name: "U20", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(), mfaTotpEnabledAt: null },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);

const POOR_FIT = [
  { dimension: "Title", value: "Managers below director level", reason: "No deal closed with one" },
  { dimension: "Industry", value: "School districts", reason: "Lost on budget" },
];
const ICP = {
  id: 1, workspaceId: WS, isActive: true,
  targetTitles: [{ title: "County Administrator", seniority: "", role: "", weight: 0.9 }],
  targetIndustries: [{ industry: "Government Administration", weight: 0.8, examples: [] }],
  targetGeographies: [{ country: "United States", region: "Ohio", weight: 0.6 }],
  targetCompanySizeMin: 100, targetCompanySizeMax: 2500, antiPatterns: POOR_FIT,
};
const WITH_LIST = "- Anti-patterns: Managers below director level (No deal closed with one); School districts (Lost on budget)\n";
const WITHOUT_LIST = "- Anti-patterns: none\n";

const setOverrides = (o: unknown) => { rows("are_campaigns")[0].icpOverrides = o; };

beforeEach(() => {
  h.db = makeSqlFakeDb({ realMembers: true });
  h.prompts = [];
  __resetJobRunnerForTests();
  rows("users").push({ id: ADMIN, openId: "u20", email: "u20@example.com", name: "U20", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(), mfaTotpEnabledAt: null });
  rows("workspaces").push({ id: WS, name: "Example", slug: "example", ownerUserId: ADMIN, archivedAt: null, plan: "trial" });
  rows("workspace_members").push({ id: 1, workspaceId: WS, userId: ADMIN, role: "admin", deactivatedAt: null, inviteToken: null, lastActiveAt: new Date() });
  rows("workspace_settings").push({ workspaceId: WS, enforce2fa: false, timezone: "America/New_York" });
  rows("icp_profiles").push({ ...ICP });
  rows("are_campaigns").push({ id: 7, workspaceId: WS, name: "Schools", status: "active", autoApproveThreshold: 60, icpOverrides: {}, researchSectorId: null, ownerUserId: ADMIN });
  rows("prospect_queue").push({
    id: 1, workspaceId: WS, campaignId: 7, firstName: "Pat", lastName: "Lee", email: "pat@acme.example", title: "Accessibility Manager",
    companyName: "Acme Schools", companyDomain: "acme.example", sourceType: "apollo", icpMatchScore: 40, rejectedByUserId: null,
    enrichmentStatus: "pending", sequenceStatus: "pending", enrichAttempts: 0, enrichRetryAt: null, updatedAt: new Date(),
  });
});

const enrich = async () => { expect(await runEnrichAgent(1, WS)).toBe(true); };
const reEvaluate = async () => { await caller().are.prospects.reEvaluate({ prospectId: 1 }); };
const reEvaluateAll = async () => {
  Object.assign(rows("prospect_queue")[0], { sequenceStatus: "skipped", rejectionReason: "Auto-screened: ICP match 40/100 below approve threshold 60" });
  await caller().are.prospects.reEvaluateAll({ campaignId: 7 });
  await tickJobs();
};

describe.each([
  ["scoring a new prospect", enrich],
  ["Re-evaluate", reEvaluate],
  ["Re-evaluate All", reEvaluateAll],
])("%s", (_name, run) => {
  it("leaves the workspace's poor-fit list out when the campaign has its own job titles", async () => {
    setOverrides({ targetTitles: ["Accessibility Manager"] });
    await run();
    expect(h.prompts).toHaveLength(1);
    expect(h.prompts[0]).toContain("- Target Titles: Accessibility Manager\n");
    expect(h.prompts[0]).toContain(WITHOUT_LIST);
    expect(h.prompts[0]).not.toContain("School districts");
  });

  it("and when it has its own industries", async () => {
    setOverrides({ targetIndustries: ["Primary/Secondary Education"] });
    await run();
    expect(h.prompts).toHaveLength(1);
    expect(h.prompts[0]).toContain("- Target Industries: Primary/Secondary Education\n");
    expect(h.prompts[0]).toContain(WITHOUT_LIST);
  });

  it("still uses it for a campaign that leaves who to look for to the ICP", async () => {
    setOverrides({ targetGeographies: ["Texas"], employeeMin: 50, keywords: ["website"], targetTitles: [], targetIndustries: [] });
    await run();
    expect(h.prompts).toHaveLength(1);
    expect(h.prompts[0]).toContain("- Target Titles: County Administrator (0.9)\n");
    expect(h.prompts[0]).toContain("- Target Geographies: Texas\n");
    expect(h.prompts[0]).toContain(WITH_LIST);
  });
});

describe("the campaign's own never-target words", () => {
  it("still rule a person out, without asking the model", async () => {
    setOverrides({ targetTitles: ["Accessibility Manager"], exclude: ["schools"] });
    await enrich();
    expect(h.prompts).toHaveLength(0);
    expect(rows("prospect_queue")[0].icpMatchScore).toBe(0);
  });
});

describe("which campaigns name their own buyers", () => {
  it("job titles or industries do, in either stored form", () => {
    expect(namesItsOwnBuyers({ targetTitles: ["CFO"] })).toBe(true);
    expect(namesItsOwnBuyers({ targetIndustries: [{ industry: "Banking", weight: 0.5, examples: [] }] })).toBe(true);
  });

  it("places, size, keywords, never-target words and empty or unreadable lists do not", () => {
    for (const o of [null, undefined, {}, { targetGeographies: ["Ohio"] }, { employeeMin: 10, employeeMax: 90 }, { keywords: ["x"], exclude: ["y"] },
      { targetTitles: [], targetIndustries: null }, { targetTitles: ["[object Object]", " "] }]) {
      expect(namesItsOwnBuyers(o), JSON.stringify(o)).toBe(false);
    }
  });

  it("the workspace's stored profile is not changed", () => {
    const icp = { ...ICP } as never;
    expect(buildEffectiveIcp(icp, { targetTitles: ["CFO"] })!.antiPatterns).toEqual([]);
    expect((icp as typeof ICP).antiPatterns).toBe(POOR_FIT);
    expect(buildEffectiveIcp(icp, {})!.antiPatterns).toBe(POOR_FIT);
  });
});
