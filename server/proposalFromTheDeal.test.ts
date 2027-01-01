/**
 * A deal leads on to its proposal and its customer (2027-01-01).
 *
 * Walked from a deal to a won customer: its page said nothing of proposals, so
 * one was started elsewhere by typing in what the deal knew; the proposal
 * called its deal "Opportunity #5" and opened the whole board; and only a
 * passing message said that a win had made a customer.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "d".repeat(64);
  return { db: null as any };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./services/workflowEngine", async (a) => ({
  ...(await a<typeof import("./services/workflowEngine")>()),
  fireRecordCreated: async () => {}, fireRecordUpdated: async () => {}, fireStageChanged: async () => {},
}));

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { invalidateStageIndex } from "./_core/stageSemantics";
import { invalidateArchivedWorkspaceCache } from "./_core/workspaceArchive";
import { newOpportunityInput } from "../client/src/components/usip/NewOpportunityDialog";
import { stageLabelFrom } from "../client/src/lib/stageLabels";

const WS = 4, OTHER = 9, ADMIN = 1, REP = 2, REP_B = 3;
const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];
function caller(userId: number) {
  return appRouter.createCaller({
    user: { id: userId, name: `User ${userId}`, email: `u${userId}@us.example`, role: "user" },
    req: { protocol: "https", headers: { "x-workspace-id": String(WS) }, socket: { remoteAddress: "127.0.0.1" } },
    res: { clearCookie: () => {}, setHeader: () => {} },
  } as unknown as TrpcContext);
}

beforeEach(() => {
  invalidateStageIndex?.(WS);
  invalidateArchivedWorkspaceCache?.();
  h.db = makeSqlFakeDb({ roles: { [WS]: "admin" }, wsId: () => WS, realMembers: true } as any);
  rows("workspaces").push({ id: WS, name: "Us", slug: "us", ownerUserId: ADMIN, archivedAt: null, plan: "trial" });
  rows("workspace_settings").push({ workspaceId: WS, timezone: "UTC", notifyPolicy: null });
  for (const [id, role] of [[ADMIN, "admin"], [REP, "rep"], [REP_B, "rep"]] as const) {
    rows("users").push({ id, openId: `local:${id}`, name: `User ${id}`, email: `u${id}@us.example`, role: "user" });
    rows("workspace_members").push({ id, workspaceId: WS, userId: id, role, deactivatedAt: null, createdAt: new Date() });
  }
  rows("crm_pipelines").push({ id: 1, workspaceId: WS, name: "Default", isDefault: true, sortOrder: 0 });
  rows("crm_pipeline_stages").push(
    { id: 11, workspaceId: WS, pipelineId: 1, key: "lead_in", label: "Lead in", sortOrder: 10, defaultWinProb: 15, isWon: false, isLost: false },
    { id: 12, workspaceId: WS, pipelineId: 1, key: "signed", label: "Signed", sortOrder: 90, defaultWinProb: 100, isWon: true, isLost: false },
  );
  rows("accounts").push({ id: 80, workspaceId: WS, name: "Westbrook Library" }, { id: 81, workspaceId: WS, name: "Elm Trust" });
  rows("contacts").push({ id: 70, workspaceId: WS, accountId: 80, firstName: "Nora", lastName: "Quill" }, { id: 71, workspaceId: WS, accountId: 81 }, { id: 72, workspaceId: OTHER, accountId: 80 });
});
const proposal = (id: number, over: Record<string, unknown> = {}) => rows("proposals").push({
  id, workspaceId: WS, title: `P${id}`, status: "draft", budget: "10", accountId: 80, linkedOpportunityId: 90, createdBy: REP, sentAt: null, createdAt: new Date(), ...over,
});

describe("the proposals of a deal and of a company", () => {
  const ids = async (who: number, what: { opportunityId?: number; accountId?: number }) => {
    const r = await caller(who).proposals.ofRecord(what);
    return [r.rows.map((p) => p.id), r.others];
  };
  beforeEach(() => {
    proposal(1); proposal(2, { createdBy: REP_B, sentAt: new Date() });
    proposal(3, { linkedOpportunityId: 91 }); proposal(4, { accountId: 81, linkedOpportunityId: null }); proposal(5, { workspaceId: OTHER });
  });

  it("a deal's own, and a company's from every deal, newest first", async () => {
    expect(await ids(ADMIN, { opportunityId: 90 })).toEqual([[2, 1], 0]);
    expect(await ids(ADMIN, { accountId: 80 })).toEqual([[3, 2, 1], 0]);
  });
  it("a rep reads their own, and hears that there are others", async () => {
    expect(await ids(REP, { opportunityId: 90 })).toEqual([[1], 1]);
    expect(await ids(REP_B, { accountId: 80 })).toEqual([[2], 2]);
  });
  it("neither named is refused, not the whole workspace", async () => {
    await expect(caller(ADMIN).proposals.ofRecord({})).rejects.toThrow();
  });
  it("one made from the deal carries its company, person and deal", async () => {
    rows("opportunities").push({ id: 90, workspaceId: WS, accountId: 80, name: "D", stage: "lead_in", pipelineId: 1, value: "8400" });
    const { id } = await caller(REP).proposals.create({ title: "Proposal for Westbrook Library", clientName: "Westbrook Library", contactId: 70, accountId: 80, linkedOpportunityId: 90, budget: 8400 });
    expect(rows("proposals").find((p) => p.id === id)).toMatchObject({ contactId: 70, accountId: 80, linkedOpportunityId: 90, budget: "8400" });
    expect((await ids(REP, { opportunityId: 90 }))[0]).toContain(id);
  });
});

describe("a won deal opens its customer", () => {
  const deal = (stage: string) => { rows("opportunities").push({ id: 90, workspaceId: WS, accountId: 80, name: "D", stage, pipelineId: 1, value: "1" }); };
  beforeEach(() => { rows("customers").push({ id: 30, workspaceId: OTHER, accountId: 80 }, { id: 31, workspaceId: WS, accountId: 80 }); });

  it("names the customer of this workspace once it is won", async () => {
    deal("signed");
    expect((await caller(REP).opportunities.getWithRelated({ id: 90 }))?.customerId).toBe(31);
  });
  it("and nothing while it is open: an old customer's new deal isn't won yet", async () => {
    deal("lead_in");
    expect((await caller(REP).opportunities.getWithRelated({ id: 90 }))?.customerId).toBeNull();
  });
});

describe("a new deal can say who it is with", () => {
  const make = (contactId?: number) => caller(REP).opportunities.create({ name: "D", accountId: 80, value: 5, stage: "lead_in", pipelineId: 1, contactId });
  const on = () => rows("opportunity_contact_roles").map((r) => [r.opportunityId, r.contactId, r.isPrimary]);

  it("the person is its main contact", async () => {
    const { id } = await make(70);
    expect(on()).toEqual([[id, 70, true]]);
  });
  it("nobody is fine", async () => {
    await make();
    expect(on()).toEqual([]);
  });
  it("somebody from another company, or another workspace, is refused and no deal is made", async () => {
    await expect(make(71)).rejects.toThrow("That person isn't at this company.");
    await expect(make(72)).rejects.toThrow("That person isn't at this company.");
    expect(rows("opportunities")).toEqual([]);
  });
  it("the box sends the one picked, or none", () => {
    const form = (o: Record<string, string>) => ({ get: (k: string) => o[k] ?? null });
    const sent = (contactId: string) => { const r = newOpportunityInput(form({ name: "D", accountId: "80", stage: "lead_in", value: "5", contactId }), 1); return r.ok && r.input.contactId; };
    expect([sent("70"), sent("")]).toEqual([70, undefined]);
  });
  it("an amount nobody gave is none, not an invented 10,000", () => {
    const r = newOpportunityInput({ get: (k: string) => ({ name: "D", accountId: "80", stage: "lead_in", value: "" } as Record<string, string>)[k] ?? null }, 1);
    expect(r.ok && r.input.value).toBe(0);
    expect(read("client/src/components/usip/NewOpportunityDialog.tsx")).not.toMatch(/name="value"[^>]*defaultValue/);
  });
});

describe("the pages", () => {
  const deal = read("client/src/pages/usip/OpportunityDetail.tsx"), company = read("client/src/pages/usip/CompanyProfile.tsx"), made = read("client/src/pages/usip/ProposalDetail.tsx");

  it("a closed deal starts no proposal; an open one sends what it knows", () => {
    expect(deal).toContain("<RecordProposals opportunityId={o.id} start={isClosedWon || isClosedLost ? undefined : {");
    expect(deal).toContain("accountId: account?.id ?? null, dealId: o.id, budget: Number(o.value) > 0 ? String(Number(o.value)) : \"\",");
    expect(company).toContain("<RecordProposals accountId={id} start={{ accountId: id,");
  });
  it("the customer is a link that opens that customer", () => {
    expect(deal).toContain("href={`/customers?customer=${data.customerId}`}");
    expect(company).toContain("href={`/customers?customer=${cust.id}`}");
    expect(read("client/src/pages/usip/Customers.tsx")).toContain('useUrlState("customer", urlParam.id())');
  });
  it("a proposal names its deal and opens it", () => {
    expect(made).toContain("href={`/opportunities/${linked.opportunity.id}`}");
    expect(made).not.toContain("Opportunity #{");
    expect(made).toContain('<Link href={dealId ? `/opportunities/${dealId}` : "/pipeline"}');
  });
  it("stages read by their names, never by their keys", () => {
    expect(stageLabelFrom({ lead_in: "Lead in" }, "lead_in")).toBe("Lead in");
    for (const raw of [">{h.toStage}<", ">{o.stage}</Badge>\n          <Badge variant=\"secondary\"", ">{intel.suggestedStage}<"]) expect(deal).not.toContain(raw);
    expect(company).not.toContain("{o.stage} ·");
    expect(made).not.toContain("{opp.stage} ·");
  });
});
