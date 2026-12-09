/**
 * MissionForge review step 6: introducer credit (I4) and the deal
 * qualification scorecard (section 5).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => ({ db: null as any, wsId: 2, calls: [] as any[], reply: "{}" }));

vi.mock("./db", async (importActual) => ({
  ...(await importActual<typeof import("./db")>()),
  getDb: async () => h.db,
}));
vi.mock("./audit", () => ({ recordAudit: async () => undefined }));
vi.mock("./_core/env", async (importActual) => {
  const actual = await importActual<typeof import("./_core/env")>();
  return { ...actual, ENV: { ...actual.ENV, anthropicApiKey: "test-key", aiDefaultProvider: "anthropic" } };
});
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = {
      create: async (params: any) => {
        h.calls.push(JSON.parse(JSON.stringify(params)));
        return { id: "m", model: "m", content: [{ type: "text", text: h.reply }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } };
      },
    };
  },
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { cleanScores, qualificationBand, qualificationScore } from "@shared/qualification";

const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);

function caller(ws: number) {
  h.wsId = ws;
  return appRouter.createCaller({
    user: { id: 1, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
    req: { protocol: "https", headers: { "x-workspace-id": String(ws) } },
    res: { clearCookie: () => {} },
  } as unknown as TrpcContext);
}

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { 2: "admin", 4: "rep" }, wsId: () => h.wsId });
  h.calls = [];
  h.reply = "{}";
  rows("workspaces").push({ id: 2, name: "LSI Media" }, { id: 4, name: "CommunityForce" });
  rows("accounts").push({ id: 10, workspaceId: 2, name: "Pike County" }, { id: 11, workspaceId: 2, name: "Ash Town" }, { id: 12, workspaceId: 4, name: "Theirs" });
  rows("pipeline_stages").push(
    { id: 1, workspaceId: 2, pipelineId: null, key: "proposal", label: "Proposal", isWon: false, isLost: false, sortOrder: 1 },
    { id: 2, workspaceId: 2, pipelineId: null, key: "won", label: "Won", isWon: true, isLost: false, sortOrder: 2 },
  );
  rows("opportunities").push(
    { id: 20, workspaceId: 2, accountId: 10, name: "Phase 2", stage: "won", value: "48000", pipelineId: null },
    { id: 21, workspaceId: 2, accountId: 11, name: "Ash site", stage: "proposal", value: "9000", pipelineId: null, nextStep: "Budget approved by council on 3 March", closeDate: new Date("2027-04-01T12:00:00Z") },
    { id: 22, workspaceId: 4, accountId: 12, name: "Theirs", stage: "won", value: "999999", pipelineId: null },
  );
});

describe("introducer credit", () => {
  function intro(o: Record<string, unknown>) {
    rows("introductions").push({ id: rows("introductions").length + 1, workspaceId: 2, status: "open", introducedAt: daysAgo(10), source: "inbox", ...o });
  }

  it("counts only confirmed introductions in this workspace and the last year, crediting won deals", async () => {
    intro({ introducerName: "Lee", introducerEmail: null, accountId: 11 });
    intro({ introducerName: "Sam Ray", introducerEmail: "sam@partner.com", introducedEmail: "pat@pike.gov", accountId: 10, opportunityId: 20 });
    intro({ introducerName: "Sam R.", introducerEmail: "SAM@partner.com", status: "replied", accountId: 11, opportunityId: 21, introducedAt: daysAgo(3) });
    intro({ introducerName: "Sam Ray", introducerEmail: "sam@partner.com", status: "suggested", accountId: 11 });
    intro({ introducerName: "Sam Ray", introducerEmail: "sam@partner.com", status: "dismissed", accountId: 11 });
    intro({ introducerName: "Sam Ray", introducerEmail: "sam@partner.com", accountId: 11, introducedAt: daysAgo(400) });
    intro({ introducerName: "Sam Ray", introducerEmail: "sam@partner.com", opportunityId: 22, workspaceId: 4 });
    intro({ introducerName: "Sam Ray", introducerEmail: "sam@partner.com", opportunityId: 22 });
    const r = await caller(2).introductions.introducers({ days: 365 });
    expect(r.map((x) => [x.name, x.email, x.introductions, x.companies, x.deals, x.won, x.wonValue])).toEqual([
      ["Sam Ray", "sam@partner.com", 3, 2, 2, 1, 48000],
      ["Lee", null, 1, 1, 0, 0, 0],
    ]);
    expect(new Date(r[0].lastAt!).getTime()).toBeGreaterThan(daysAgo(4).getTime());
    expect(await caller(4).introductions.introducers({ days: 365 })).toHaveLength(1);
  });

  it("names who introduced a company, a deal or a person, confirmed ones only", async () => {
    intro({ introducerName: "Sam Ray", introducerEmail: "sam@partner.com", introducedEmail: "pat@pike.gov", accountId: 10, opportunityId: 20 });
    intro({ introducerName: "Not yet", status: "suggested", accountId: 11, introducedEmail: "x@ash.gov" });
    intro({ introducerName: "Other space", workspaceId: 4, accountId: 10 });
    const c = caller(2);
    expect((await c.introductions.creditFor({ accountId: 10 })).map((r) => r.introducerName)).toEqual(["Sam Ray"]);
    expect((await c.introductions.creditFor({ opportunityId: 20 })).map((r) => r.introducerName)).toEqual(["Sam Ray"]);
    expect((await c.introductions.creditFor({ email: "Pat@Pike.gov" })).map((r) => r.introducerName)).toEqual(["Sam Ray"]);
    expect(await c.introductions.creditFor({ accountId: 11 })).toEqual([]);
    expect(await c.introductions.creditFor({ email: "x@ash.gov" })).toEqual([]);
    expect(await c.introductions.creditFor({})).toEqual([]);
    expect(await caller(4).introductions.creditFor({ accountId: 10 })).toHaveLength(1);
  });

  it("shows on company, deal and person pages and in the Introductions tab", () => {
    expect(read("client/src/pages/usip/CompanyProfile.tsx")).toContain("<IntroducedBy accountId={id} />");
    expect(read("client/src/pages/usip/OpportunityDetail.tsx")).toContain("<IntroducedBy opportunityId={o.id}");
    expect(read("client/src/pages/usip/ProspectDetail.tsx")).toContain("<IntroducedBy email={p.email} />");
    expect(read("client/src/components/usip/IntroductionsPanel.tsx")).toContain("{credit && <IntroducersReport />}");
  });
});

describe("qualification scorecard", () => {
  it("weights the answers to 0-100 with Go at 70 and Review at 55", () => {
    expect(qualificationScore(null)).toBeNull();
    expect(qualificationScore({})).toBeNull();
    expect(qualificationScore({ need: 5, budget: 5, authority: 5, timeline: 5, fit: 5, competition: 5 })).toBe(100);
    expect(qualificationScore({ need: 5 })).toBe(25);
    expect(qualificationScore({ need: 0 })).toBe(0);
    expect(qualificationScore({ need: 9, budget: -3 })).toBe(25);
    // 25*4/5 + 20*4/5 + 20*3/5 + 15*3/5 + 10*2/5 + 10*2/5 = 20+16+12+9+4+4
    expect(qualificationScore({ need: 4, budget: 4, authority: 3, timeline: 3, fit: 2, competition: 2 })).toBe(65);
    expect(qualificationBand(70)).toBe("go");
    expect(qualificationBand(69)).toBe("review");
    expect(qualificationBand(55)).toBe("review");
    expect(qualificationBand(54)).toBe("no_go");
    expect(qualificationBand(null)).toBeNull();
    expect(cleanScores({ need: 6, budget: -1, authority: 2.5, timeline: "3", fit: 0, bogus: 4 })).toEqual({ timeline: 3, fit: 0 });
  });

  it("saves one scorecard per deal with its score, in this workspace only", async () => {
    const c = caller(2);
    expect(await c.qualification.get({ opportunityId: 21 })).toBeNull();
    const r = await c.qualification.save({ opportunityId: 21, scores: { need: 5, budget: 4, bogus: 3 }, notes: { need: "Accessibility deadline", bogus: "x" } });
    expect(r).toEqual({ score: 41, band: "no_go" });
    await c.qualification.save({ opportunityId: 21, scores: { need: 5, budget: 5, authority: 4, timeline: 4 }, notes: {} });
    expect(rows("deal_qualifications")).toHaveLength(1);
    const got = await c.qualification.get({ opportunityId: 21 });
    expect(got).toMatchObject({ scores: { need: 5, budget: 5, authority: 4, timeline: 4 }, notes: {}, score: 73, band: "go" });
    expect(rows("deal_qualifications")[0]).toMatchObject({ workspaceId: 2, opportunityId: 21, score: 73, updatedBy: 1 });
    await expect(c.qualification.save({ opportunityId: 22, scores: { need: 5 } })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await caller(4).qualification.get({ opportunityId: 21 })).toBeNull();
    await expect(c.qualification.save({ opportunityId: 21, scores: { need: 7 } })).rejects.toThrow();
    // A stored row is read through the same cleaning.
    rows("deal_qualifications")[0].scores = { need: 5, budget: 9, junk: 4 };
    expect((await caller(2).qualification.get({ opportunityId: 21 }))!.scores).toEqual({ need: 5 });
  });

  it("suggests scores from the deal's records with reasons, storing nothing", async () => {
    rows("activities").push(
      { id: 1, workspaceId: 2, type: "call", subject: "Council meeting", body: "They must meet the accessibility rule", relatedType: "opportunity", relatedId: 21, createdAt: daysAgo(2) },
      { id: 2, workspaceId: 2, type: "note", subject: "Someone else's deal", relatedType: "opportunity", relatedId: 20, createdAt: daysAgo(2) },
    );
    h.reply = JSON.stringify({ answers: [
      { key: "need", score: 5, reason: "Must meet the accessibility rule" },
      { key: "budget", score: 4, reason: "Council approved budget on 3 March" },
      { key: "timeline", score: 9, reason: "out of range" },
      { key: "bogus", score: 3, reason: "x" },
    ] });
    const s = await caller(2).qualification.suggest({ opportunityId: 21 });
    expect(s).toEqual({ scores: { need: 5, budget: 4 }, notes: { need: "Must meet the accessibility rule", budget: "Council approved budget on 3 March" } });
    const user = JSON.stringify(h.calls[0].messages);
    for (const t of ["Ash site", "Ash Town", "Budget approved by council", "2027-04-01", "Council meeting", "accessibility rule"]) expect(user).toContain(t);
    expect(user).not.toContain("Someone else's deal");
    expect(String(h.calls[0].system?.[0]?.text ?? h.calls[0].system)).toContain("never guess");
    expect(rows("deal_qualifications")).toHaveLength(0);
    await expect(caller(2).qualification.suggest({ opportunityId: 22 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(h.calls).toHaveLength(1);
  });

  it("sits on the deal page", () => {
    expect(read("client/src/pages/usip/OpportunityDetail.tsx")).toContain("<QualificationPanel opportunityId={o.id} />");
  });
});
