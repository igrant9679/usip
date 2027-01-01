/**
 * A deal or a customer begins, and the campaigns that were writing to them
 * stand aside (2027-01-01). Campaigns never found such people by themselves,
 * but went on with the ones they had already. Through the real routers on the
 * SQL-evaluating fake; the people are made up.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { execSync } from "node:child_process";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "e".repeat(64);
  return { db: null as any };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./services/workflowEngine", async (a) => ({
  ...(await a<typeof import("./services/workflowEngine")>()), fireRecordCreated: async () => {}, fireRecordUpdated: async () => {}, fireStageChanged: async () => {},
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { invalidateStageIndex } from "./_core/stageSemantics";
import { stopCampaignsFor } from "./services/are/businessBegins";
import { HELD_PAUSED } from "./services/are/stepHold";
import { outOfCampaigns } from "../client/src/lib/outOfCampaigns";

const WS = 4, OTHER = 9, REP = 2;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const api = () => appRouter.createCaller({
  user: { id: REP, openId: "u2", name: "Ada Hill", email: "ada@us.example", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) } }, res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const read = (f: string) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");

const inLine = (id: number, email: string, over: Record<string, unknown> = {}) => {
  rows("prospect_queue").push({ id, workspaceId: WS, campaignId: 7, firstName: "P", lastName: String(id), email, linkedinUrl: null, companyName: null, companyDomain: null, linkedContactId: null, personProspectId: null, sequenceStatus: "enrolled", ...over });
  rows("are_execution_queue").push({ id: id * 10, workspaceId: over.workspaceId ?? WS, campaignId: 7, prospectQueueId: id, stepIndex: 1, channel: "email", status: "scheduled", failureReason: null, scheduledAt: new Date("2027-03-01T12:00:00Z") });
};
const at = (id: number) => rows("prospect_queue").find((p) => p.id === id);
const step = (id: number) => rows("are_execution_queue").find((s) => s.prospectQueueId === id);
const states = (...ids: number[]) => ids.map((id) => at(id).sequenceStatus);

beforeEach(() => {
  invalidateStageIndex?.(WS);
  h.db = makeSqlFakeDb({ roles: { [WS]: "admin" }, wsId: () => WS });
  rows("crm_pipelines").push({ id: 1, workspaceId: WS, name: "Default", isDefault: true, sortOrder: 0 });
  rows("crm_pipeline_stages").push(
    { id: 11, workspaceId: WS, pipelineId: 1, key: "lead_in", label: "Lead in", sortOrder: 10, defaultWinProb: 15, isWon: false, isLost: false },
    { id: 14, workspaceId: WS, pipelineId: 1, key: "talks", label: "Talks", sortOrder: 20, defaultWinProb: 40, isWon: false, isLost: false },
    { id: 12, workspaceId: WS, pipelineId: 1, key: "signed", label: "Signed", sortOrder: 90, defaultWinProb: 100, isWon: true, isLost: false },
    { id: 13, workspaceId: WS, pipelineId: 1, key: "gone", label: "Gone", sortOrder: 95, defaultWinProb: 0, isWon: false, isLost: true },
  );
  rows("accounts").push({ id: 80, workspaceId: WS, name: "Westbrook Library", domain: "westbrook.example", archivedAt: null }, { id: 81, workspaceId: WS, name: "Elm Trust", domain: "elm.example", archivedAt: null });
  rows("contacts").push(
    { id: 70, workspaceId: WS, accountId: 80, firstName: "Nora", lastName: "Quill", email: "nora@westbrook.example" },
    { id: 71, workspaceId: WS, accountId: 81, firstName: "Ida", lastName: "Lone", email: "ida@elm.example" },
  );
  rows("are_campaigns").push({ id: 7, workspaceId: WS, name: "Libraries", status: "active" });
  inLine(1, "nora@westbrook.example");
  inLine(2, "colleague@westbrook.example", { sequenceStatus: "approved" });
  inLine(3, "ida@elm.example");
});
const start = (over: Record<string, unknown> = {}) => api().opportunities.create({ name: "Library site", accountId: 80, contactId: 70, stage: "lead_in", pipelineId: 1, ...over });

describe("a new deal", () => {
  it("holds the emails of whoever it is with, keeps their colleagues out, and leaves everybody else", async () => {
    expect((await start()).stopped).toBe(2);
    expect(states(1, 2, 3)).toEqual(["paused", "skipped", "enrolled"]);
    expect(step(1)).toMatchObject({ status: "paused", failureReason: "Held: has a deal open, or works at a company that does" });
    expect(at(2)).toMatchObject({ rejectionKind: "business", rejectionReason: "Has a deal open, or works at a company that does" });
    expect(at(2).rejectedAt).toBeInstanceOf(Date);
    expect(step(2).status).toBe("skipped");
    expect(step(3).status).toBe("scheduled");
    expect(rows("are_engine_logs")).toMatchObject([{ workspaceId: WS, campaignId: 7, phase: "business", message: expect.stringMatching(/^2 people get no more from this campaign: has a deal open/) }]);
  });

  it("somebody put back by hand goes on, whatever happens to the deal's people later", async () => {
    await start();
    await api().are.prospects.resumeSequence({ prospectId: 1 });
    await api().are.prospects.restore({ prospectId: 2 });
    expect(states(1, 2)).toEqual(["enrolled", "pending"]);
    rows("contacts").push({ id: 72, workspaceId: WS, accountId: 81, firstName: "Ray", lastName: "Fox", email: "ray@adviser.example" });
    inLine(4, "ray@adviser.example");
    const deal = rows("opportunities")[0].id;
    await api().opportunities.addRole({ opportunityId: deal, contactId: 72, role: "influencer" });
    expect(states(1, 2, 4)).toEqual(["enrolled", "pending", "paused"]);
  });

  it("found by their record in People, and by nothing at all when they belong to somebody else", async () => {
    rows("prospects").push({ id: 500, workspaceId: WS, accountId: 80 }, { id: 501, workspaceId: OTHER, accountId: 80 });
    inLine(5, "x@home.example", { personProspectId: 500 });
    inLine(6, "y@home.example", { personProspectId: 501 });
    inLine(8, "nora@westbrook.example", { workspaceId: OTHER });
    await start();
    expect(states(5, 6, 8)).toEqual(["paused", "enrolled", "enrolled"]);
    expect(step(8).status).toBe("scheduled");
  });

  it("only who is in line: not somebody who answered, was paused or was turned down", async () => {
    at(1).sequenceStatus = "replied"; at(2).sequenceStatus = "paused";
    inLine(5, "z@westbrook.example", { sequenceStatus: "skipped", rejectionKind: "person" });
    inLine(6, "w@westbrook.example", { sequenceStatus: "pending" });
    expect((await start()).stopped).toBe(1);
    expect(states(1, 2, 5, 6)).toEqual(["replied", "paused", "skipped", "skipped"]);
    expect(at(5).rejectionKind).toBe("person");
    expect(rows("are_engine_logs")[0].message).toMatch(/^1 person gets no more/);
  });

  it("one that is lost already stops nobody; opened again, it does, and a move between open stages doesn't", async () => {
    const { id, stopped } = await start({ stage: "gone" });
    expect([stopped, ...states(1)]).toEqual([0, "enrolled"]);
    await api().opportunities.setStage({ id, stage: "lead_in" });
    expect(states(1, 2, 3)).toEqual(["paused", "skipped", "enrolled"]);
    await api().are.prospects.resumeSequence({ prospectId: 1 });
    await api().opportunities.setStage({ id, stage: "talks" });
    await api().opportunities.setStage({ id, stage: "gone" });
    expect(states(1)).toEqual(["enrolled"]);
  });

  it("opened again: everybody named on it too, wherever they work", async () => {
    const { id } = await start({ stage: "gone" });
    rows("opportunity_contact_roles").push({ id: 900, workspaceId: WS, opportunityId: id, contactId: 71, role: "influencer", isPrimary: false });
    await api().opportunities.setStage({ id, stage: "lead_in" });
    expect(states(1, 2, 3)).toEqual(["paused", "skipped", "paused"]);
  });

  it("another workspace's deal is nobody's here", async () => {
    rows("opportunities").push({ id: 950, workspaceId: OTHER, accountId: 80, name: "Theirs", stage: "lead_in" });
    expect(await stopCampaignsFor(h.db, WS, { deal: 950 })).toBe(0);
    expect(states(1, 2, 3)).toEqual(["enrolled", "approved", "enrolled"]);
  });

  it("from a proposal, or from an enquiry that became a deal", async () => {
    rows("proposals").push({ id: 30, workspaceId: WS, accountId: 81, contactId: 71, title: "New site", status: "draft", budget: null, linkedOpportunityId: null });
    await api().proposals.createOpportunity({ proposalId: 30 });
    expect(states(1, 3)).toEqual(["enrolled", "paused"]);
    rows("leads").push({ id: 40, workspaceId: WS, firstName: "Nora", lastName: "Quill", email: "nora@westbrook.example", company: "Westbrook Library", status: "new", ownerUserId: REP });
    await api().leads.convert({ id: 40, accountId: 80, createOpportunity: true } as never);
    expect(rows("opportunities")).toHaveLength(2);
    expect(states(1, 2)).toEqual(["paused", "skipped"]);
  });

  it("moved to another company: whoever works there, and only then", async () => {
    const { id } = await start();
    await api().are.prospects.resumeSequence({ prospectId: 1 });
    await api().opportunities.update({ id, patch: { accountId: 80, nextStep: "Call" } });
    expect(states(1, 3)).toEqual(["enrolled", "enrolled"]);
    await api().opportunities.update({ id, patch: { accountId: 81 } });
    expect(states(3)).toEqual(["paused"]);
  });

  it("is made all the same when the campaigns can't be read", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await stopCampaignsFor({ select: () => { throw new Error("away"); } } as never, WS, { deal: 1 })).toBe(0);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe("a new customer", () => {
  it("added by hand: whoever works there gets no more of it", async () => {
    await api().cs.add({ accountId: 81, arr: 0 } as never);
    expect(states(1, 2, 3)).toEqual(["enrolled", "approved", "paused"]);
    expect(step(3).failureReason).toBe("Held: works at a customer");
    expect(rows("are_engine_logs")[0].message).toContain("works at a customer");
  });

  it("through a won deal, where somebody new was added since", async () => {
    const { id } = await start();
    inLine(9, "new@westbrook.example");
    await api().opportunities.setStage({ id, stage: "signed" });
    expect(rows("customers")).toHaveLength(1);
    expect(states(9, 3)).toEqual(["paused", "enrolled"]);
  });
});

describe("one step, paused by hand", () => {
  it("only while it is still to come: a sent one could be resumed and go out again", async () => {
    await api().are.execution.pause({ id: 30 });
    expect(step(3).status).toBe("paused");
    step(3).status = "sent";
    await expect(api().are.execution.pause({ id: 30 })).rejects.toThrow("hasn't gone out yet");
    expect(step(3).status).toBe("sent");
  });
});

describe("what the screens say of it", () => {
  it("the deal's box, and why a person is on hold", async () => {
    expect([outOfCampaigns(0), outOfCampaigns(undefined)]).toEqual([undefined, undefined]);
    expect(outOfCampaigns(1)).toMatch(/^One person/);
    expect(outOfCampaigns(4)).toMatch(/^4 people/);
    await start();
    rows("are_execution_queue").push({ ...step(3), id: 999, stepIndex: 2, status: "paused", failureReason: HELD_PAUSED });
    const shown = await api().are.execution.getStepStates({ campaignId: 7 });
    expect(shown.filter((s) => s.heldBecause).map((s) => [s.prospectQueueId, s.heldBecause])).toEqual([[1, "has a deal open, or works at a company that does"]]);
    expect(shown.every((s) => !("reason" in s))).toBe(true);
    expect(read("client/src/components/usip/are/ActiveSequenceTimeline.tsx")).toContain("On hold: {held}. Press Resume to go on with them.");
    for (const f of ["StartDealDialog", "NewOpportunityDialog"]) expect(read(`client/src/components/usip/${f}.tsx`)).toMatch(/description: outOfCampaigns\((r\.)?stopped\)/);
  });
});

/** Every place that makes one says so to the campaigns. A new one fails here until it does. */
describe("every path that makes a deal or a customer", () => {
  const files = execSync("git ls-files server", { encoding: "utf8" }).split("\n").filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !f.includes("__fakes__"));
  const making = (table: string) => files.filter((f) => read(f).includes(`.insert(${table})`));
  const SAMPLES = "server/seed.ts"; // made-up records, and no campaign writes to them

  it("calls stopCampaignsFor after it", () => {
    expect(making("opportunities").sort()).toEqual(["server/routers/are/execution.ts", "server/routers/crm.ts", "server/routers/proposals.ts", SAMPLES]);
    expect(making("customers").sort()).toEqual([SAMPLES, "server/services/customerRevenue.ts", "server/services/wonToCustomer.ts"]);
    for (const f of [...making("opportunities"), ...making("customers")]) {
      if (f === SAMPLES) continue;
      const src = read(f);
      const made = src.split(/\.insert\((?:opportunities|customers)\)/).slice(1);
      // An accepted proposal makes a deal that is won already: the customer it makes says it.
      for (const after of made) expect(after.slice(0, 2400), f).toMatch(/stopCampaignsFor\(|ensureCustomerForWonOpp\(/);
    }
  });
});
