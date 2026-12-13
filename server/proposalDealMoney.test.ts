/**
 * Proposals and the deals they're linked to (sweep 2026-12-12, items 8-12, 14).
 *
 * Accepting a proposal with no budget won its deal at $0. Saving a proposal's
 * Overview wrote its budget over the deal's value whatever had changed, and
 * moved the RFP deadline back a day. A workflow that set a deal's stage wrote
 * the column and nothing else. Reset CS data counted only the rows on screen.
 * The PDF and Word exports left the price out.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, fired: [] as any[] };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./_core/activeMembers", async (a) => ({ ...(await a<typeof import("./_core/activeMembers")>()), workspaceNotifyUserId: async () => 1 }));
vi.mock("./services/workspaceTimezone", async (a) => ({ ...(await a<typeof import("./services/workspaceTimezone")>()), getWorkspaceTimezone: async () => "America/New_York" }));
vi.mock("./services/stageChange", async (a) => {
  const real = await a<typeof import("./services/stageChange")>();
  return { ...real, changeOpportunityStage: async (...args: Parameters<typeof real.changeOpportunityStage>) => { h.fired.push(args[1]); return real.changeOpportunityStage(...args); } };
});

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { proposalPrice } from "./routers/proposals";
import { executeRuleActions } from "./services/workflowEngine";
import { buildPrintHTML, exportDate, exportMoney } from "../client/src/pages/usip/proposalExports/buildPrintHTML";

const WS = 2;
const root = join(__dirname, "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];
const ctx = (wsId: number) => ({
  user: { id: 1, openId: "u", email: "a@lsi.example", name: "A", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(wsId) } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const caller = () => appRouter.createCaller(ctx(WS));
const deal = () => rows("opportunities").find((o) => o.id === 500);
const proposal = () => rows("proposals").find((p) => p.id === 60);

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { [WS]: "admin" }, wsId: () => WS });
  h.fired = [];
  rows("workspaces").push({ id: WS, name: "LSI", slug: "lsi", ownerUserId: 1, archivedAt: null, plan: "trial" });
  rows("users").push({ id: 1, name: "A", email: "a@lsi.example" });
  rows("pipelines").push({ id: 1, workspaceId: WS, name: "Sales", isDefault: true });
  [["discovery", 0, 0], ["proposal", 0, 0], ["won", 1, 0], ["lost", 0, 1]].forEach(([key, isWon, isLost], i) =>
    rows("pipeline_stages").push({ id: i + 1, workspaceId: WS, pipelineId: 1, key, label: key, sortOrder: i, isWon: !!isWon, isLost: !!isLost, defaultWinProb: 20 + i * 10 }));
  rows("accounts").push({ id: 30, workspaceId: WS, name: "Acme" });
  rows("opportunities").push({ id: 500, workspaceId: WS, accountId: 30, pipelineId: 1, name: "Acme deal", stage: "discovery", value: "40000.00", winProb: 20, ownerUserId: 1, stageEnteredAt: new Date("2026-12-01T00:00:00Z"), daysInStage: 3, wonAt: null, lostAt: null });
  rows("proposals").push({ id: 60, workspaceId: WS, title: "Site", clientName: "Acme", status: "sent", shareToken: "tok", linkedOpportunityId: 500, accountId: 30, contactId: null, budget: null, createdBy: 1, sectionPlan: null, requirements: [], description: "old", rfpDeadline: null, expiresAt: null, acceptedAt: null, createdAt: new Date(), updatedAt: new Date() });
});

describe("accepting a proposal (item 8)", () => {
  it("keeps the deal's own value when the proposal has no budget, from the app and from the client's page", async () => {
    await caller().proposals.acceptProposal({ id: 60 });
    expect(deal()).toMatchObject({ stage: "won", value: "40000.00", winProb: 100 });
    deal().stage = "discovery"; deal().wonAt = null; proposal().status = "sent"; proposal().acceptedAt = null;
    await caller().proposals.acceptByToken({ token: "tok", signerName: "Cy" } as any);
    expect(deal()).toMatchObject({ stage: "won", value: "40000.00" });
  });

  it("still takes the proposal's price when there is one", async () => {
    proposal().budget = "52500.00";
    await caller().proposals.acceptProposal({ id: 60 });
    expect(deal()).toMatchObject({ stage: "won", value: "52500.00" });
  });

  it("a budget of zero is no price", () => {
    expect([proposalPrice(null), proposalPrice("0.00"), proposalPrice(0), proposalPrice("52500.00")]).toEqual([null, null, null, "52500.00"]);
  });
});

describe("saving a proposal's Overview (items 9 and 10)", () => {
  it("leaves the deal alone unless the budget changed", async () => {
    proposal().budget = "10000.00";
    await caller().proposals.update({ id: 60, description: "new", budget: 10000 });
    expect(proposal().description).toBe("new");
    expect(deal().value).toBe("40000.00");
    await caller().proposals.update({ id: 60, budget: 12000 });
    expect(deal().value).toBe("12000");
  });

  it("leaves a closed deal alone, and never reaches another workspace's", async () => {
    deal().stage = "won";
    await caller().proposals.update({ id: 60, budget: 12000 });
    expect(deal().value).toBe("40000.00");
    Object.assign(deal(), { stage: "discovery", workspaceId: 4 });
    await caller().proposals.update({ id: 60, budget: 13000 });
    expect(deal().value).toBe("40000.00");
  });

  it("clearing the budget leaves the deal's value", async () => {
    proposal().budget = "10000.00";
    await caller().proposals.update({ id: 60, budget: null });
    expect(deal().value).toBe("40000.00");
  });

  it("stores a deadline as the end of that day in the workspace, however often it is saved", async () => {
    for (let i = 0; i < 3; i++) {
      await caller().proposals.update({ id: 60, rfpDeadline: "2027-01-05", completionDate: "2027-03-01" });
      expect(proposal().rfpDeadline.toLocaleDateString("en-US", { timeZone: "America/New_York" })).toBe("1/5/2027");
      expect(proposal().completionDate.toISOString()).toBe("2027-03-01T12:00:00.000Z");
    }
  });

  it("the page sends only what changed, and the client reads the workspace's day", async () => {
    const page = read("client/src/pages/usip/ProposalDetail.tsx");
    expect(page).toContain("updateMutation.mutate({ id: proposal.id, ...changed })");
    expect(page).toContain("const start = fromProposal();");
    const portal = read("client/src/pages/ProposalPortal.tsx");
    expect(portal).toContain("Due {new Date(proposal.rfpDeadline).toLocaleDateString(undefined, { timeZone: proposal.timezone })}");
    const served: any = await caller().proposals.getByShareToken({ token: "tok" });
    expect(served.proposal.timezone).toBe("America/New_York");
  });
});

describe("a workflow that sets a deal's stage (item 11)", () => {
  const set = (value: string) => executeRuleActions(WS, { id: 1, name: "Close it", actions: [{ type: "update_field", params: { field: "stage", value } }] }, { relatedType: "opportunity", relatedId: 500 } as any);

  it("makes the whole stage change: date, win %, history and customer", async () => {
    expect(await set("won")).toEqual([]);
    expect(deal()).toMatchObject({ stage: "won", winProb: 100, daysInStage: 0 });
    expect(deal().wonAt).toBeInstanceOf(Date);
    expect(rows("opportunity_stage_history")).toHaveLength(1);
    expect(rows("opportunity_stage_history")[0]).toMatchObject({ fromStage: "discovery", toStage: "won", note: 'Moved by the workflow "Close it"' });
    expect(rows("customers")).toHaveLength(1);
  });

  it("makes the win-back task on a loss", async () => {
    await set("lost");
    expect(deal().lostAt).toBeInstanceOf(Date);
    expect(rows("tasks").some((t) => t.title === "Win-back: Acme deal")).toBe(true);
  });

  it("refuses a stage the deal's pipeline doesn't have, and says so in the run", async () => {
    expect((await set("nonsense")).join()).toMatch(/"nonsense" is not a stage in this deal's pipeline/);
    expect(deal().stage).toBe("discovery");
  });

  it("does not set off other stage-change rules, so two rules can't chase each other", async () => {
    await set("won");
    expect(h.fired[0]).toMatchObject({ source: "workflow", fireRules: false });
    expect(read("server/services/stageChange.ts")).toContain("if (input.fireRules !== false) void import(\"./workflowEngine\")");
  });
});

describe("Reset CS data (item 12)", () => {
  it("counts every customer, not the ones on screen", async () => {
    for (let i = 1; i <= 60; i++) rows("customers").push({ id: i, workspaceId: WS, accountId: 30, healthScore: 50, healthTier: "healthy", arr: "0", npsScore: 0, contractEnd: null, renewalStage: i > 55 ? "churned" : "early" });
    rows("customers").push({ id: 99, workspaceId: 4, accountId: 1, healthScore: 50, healthTier: "healthy", arr: "0", npsScore: 0 });
    expect((await caller().cs.kpis())!.recordCount).toBe(60);
    const page = read("client/src/pages/usip/Customers.tsx");
    expect(page).toContain("count={{ n: kpis?.recordCount ?? 0");
    expect(page).not.toContain("${list?.length ?? 0} customer records");
  });
});

describe("the exports carry the price (item 14)", () => {
  const pricing = {
    lineItems: [
      { name: "Design <b>", description: "Phase one", quantity: 2, unitPrice: "1250.50", discountPct: "10.00", lineTotal: "2250.90" },
      { name: "Hosting", description: null, quantity: 1, unitPrice: "300.00", discountPct: "0.00", lineTotal: "300.00" },
    ],
    subtotal: "2801.00", discountTotal: "250.10", total: "2550.90", notes: "Net 30", terms: "Valid 60 days",
  };
  const doc = (over: Record<string, unknown> = {}) => buildPrintHTML({ proposal: { title: "Site", clientName: "Acme", rfpDeadline: "2027-01-05", completionDate: "2027-03-01" }, sections: { pricing: "Our price." }, pricing, ...over } as any);

  it("prints every line, the discount, the exact total, notes and terms, once, in the pricing section", () => {
    const html = doc();
    for (const part of ["Design &lt;b&gt;", "Phase one", "$1,250.50", "10%", "$2,250.90", "$2,801", "-$250.10", "$2,550.90", "Net 30", "Valid 60 days"]) expect(html, part).toContain(part);
    expect(html.match(/<table class="ptable">/g)).toHaveLength(1);
    expect(html.indexOf("Our price.")).toBeGreaterThan(-1);
    expect(html.indexOf('<table class="ptable">')).toBeGreaterThan(html.indexOf("Our price."));
  });

  it("still prints it when the pricing section has no text, or the plan has no pricing section", () => {
    expect(doc({ sections: {} })).toContain("$2,550.90");
    const html = doc({ sections: {}, outline: [{ key: "executive_summary", label: "Summary" }] });
    expect(html).toContain(". Pricing</h2>");
    expect(html).toContain("$2,550.90");
    expect(doc({ pricing: null })).not.toContain("ptable\">");
  });

  it("prints a day as that day for every reader", () => {
    expect(exportDate("2027-01-05")).toBe("Jan 5, 2027");
    expect([exportMoney("1200.00"), exportMoney("1200.5"), exportMoney(null)]).toEqual(["$1,200", "$1,200.50", "$0"]);
  });

  it("the Word export takes the same pricing, and the page waits for it", () => {
    const docx = read("client/src/pages/usip/proposalExports/buildDocx.ts");
    expect(docx).toContain("sectionChildren.push(...pricingChildren(pricing!)); pricingShown = true;");
    const page = read("client/src/pages/usip/ProposalDetail.tsx");
    expect(page.match(/pricing: pricingQ\.data\?\.current \?\? null,/g)).toHaveLength(2);
    expect(page.match(/if \(!pricingReady\(\)\) return;/g)).toHaveLength(2);
  });
});
