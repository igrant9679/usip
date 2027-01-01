/**
 * A deal started from a person's or a company's page, and the deals their
 * page shows (2027-01-01). Run through the real router against the
 * SQL-evaluating fake; the people are made up.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "d".repeat(64);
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
import { missingForADeal, peopleForADeal } from "../client/src/components/usip/PersonDeals";

const WS = 4, OTHER = 9, REP = 2;
const h2 = { role: "rep" };
const rows = (t: string) => h.db.rowsOf(t) as any[];
const api = () => appRouter.createCaller({
  user: { id: REP, openId: "u2", name: "Ada Hill", email: "ada@us.example", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) } }, res: { clearCookie: () => {} },
} as unknown as TrpcContext).opportunities;
const read = (f: string) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");
const deal = (id: number, over: Record<string, unknown> = {}, on: number[] = []) => {
  rows("opportunities").push({ id, workspaceId: WS, accountId: 80, name: `Deal ${id}`, stage: "lead_in", pipelineId: 1, value: "0", winProb: 15, wonAt: null, lostAt: null, createdAt: new Date(), updatedAt: new Date(), campaignId: null, ...over });
  for (const c of on) rows("opportunity_contact_roles").push({ id: id * 100 + c, workspaceId: WS, opportunityId: id, contactId: c, role: "other", isPrimary: true });
};
const person = (id: number) => rows("prospects").find((p) => p.id === id);
const names = (ds: Array<{ name: string }>) => ds.map((d) => d.name);

beforeEach(() => {
  invalidateStageIndex?.(WS);
  h2.role = "rep";
  h.db = makeSqlFakeDb({ roles: { get [WS]() { return h2.role; } }, wsId: () => WS });
  rows("crm_pipelines").push({ id: 1, workspaceId: WS, name: "Default", isDefault: true, sortOrder: 0 });
  rows("crm_pipeline_stages").push(
    { id: 11, workspaceId: WS, pipelineId: 1, key: "lead_in", label: "Lead in", sortOrder: 10, defaultWinProb: 15, isWon: false, isLost: false },
    { id: 12, workspaceId: WS, pipelineId: 1, key: "signed", label: "Signed", sortOrder: 90, defaultWinProb: 100, isWon: true, isLost: false },
    { id: 13, workspaceId: WS, pipelineId: 1, key: "gone", label: "Gone", sortOrder: 95, defaultWinProb: 0, isWon: false, isLost: true },
  );
  rows("accounts").push({ id: 80, workspaceId: WS, name: "Westbrook Library", domain: "westbrook.example" }, { id: 81, workspaceId: WS, name: "Elm Trust", domain: "elm.example" }, { id: 90, workspaceId: OTHER, name: "Theirs" });
  rows("contacts").push(
    { id: 70, workspaceId: WS, accountId: 80, firstName: "Nora", lastName: "Quill", email: "nora@westbrook.example", personProspectId: 500 },
    { id: 71, workspaceId: WS, accountId: 81, firstName: "Ida", lastName: "Lone", email: "ida@elm.example", personProspectId: null },
  );
  rows("prospects").push(
    { id: 500, workspaceId: WS, firstName: "Nora", lastName: "Quill", email: "nora@westbrook.example", company: "Westbrook Library", linkedContactId: 70, accountId: 80 },
    { id: 501, workspaceId: WS, firstName: "Omar", lastName: "Finch", email: "omar@elm.example", emailStatus: "risky", company: "Elm Trust", companyDomain: "elm.example", linkedContactId: null, accountId: null },
    { id: 502, workspaceId: WS, firstName: "Ann", lastName: "Hall", email: null, company: "Hall Ltd", linkedContactId: null, accountId: null },
    { id: 600, workspaceId: OTHER, firstName: "Far", lastName: "Away", email: "far@away.example", company: "Away", linkedContactId: null, accountId: 90 },
  );
});

describe("a deal from a person's page", () => {
  it("is with them and their company, in the pipeline's first open stage", async () => {
    const { id } = await api().start({ person: { kind: "prospect", id: 500 }, name: " Library site ", value: 1200, closeDate: "2027-03-01" });
    expect(rows("opportunities").find((o) => o.id === id)).toMatchObject({ workspaceId: WS, accountId: 80, name: "Library site", value: "1200", stage: "lead_in", pipelineId: 1, winProb: 15, ownerUserId: REP });
    expect(rows("opportunity_contact_roles")).toMatchObject([{ opportunityId: id, contactId: 70, isPrimary: true }]);
  });

  it("makes a contact of somebody who is only in People, address checked or not", async () => {
    const { id } = await api().start({ person: { kind: "prospect", id: 501 }, name: "Elm" });
    const c = rows("contacts").find((x) => x.email === "omar@elm.example");
    expect(c).toMatchObject({ workspaceId: WS, accountId: 81, firstName: "Omar", lastName: "Finch" });
    expect(rows("opportunities").find((o) => o.id === id)).toMatchObject({ accountId: 81, value: "0" });
    expect(rows("opportunity_contact_roles")).toMatchObject([{ opportunityId: id, contactId: c.id }]);
  });

  it("says what is missing, and makes nothing, for somebody without an address or from another workspace", async () => {
    await expect(api().start({ person: { kind: "prospect", id: 502 }, name: "X" })).rejects.toThrow(/no email address yet/);
    await expect(api().start({ person: { kind: "prospect", id: 600 }, name: "X" })).rejects.toThrow(/isn't in People/);
    expect(rows("opportunities")).toHaveLength(0);
    // The page says the same, as the server tells it.
    expect((await api().ofPerson({ prospectId: 502 })).lacks).toEqual(["email address"]);
    Object.assign(person(502), { company: " " });
    expect(missingForADeal((await api().ofPerson({ prospectId: 502 })).lacks)).toBe("To start a deal with them, add their email address and their company first: press Edit above.");
    for (const prospectId of [500, 501]) expect(missingForADeal((await api().ofPerson({ prospectId })).lacks)).toBeNull();
  });

  it("a contact already, though People has no address for them and the contact no company", async () => {
    rows("contacts").push({ id: 72, workspaceId: WS, accountId: null, firstName: "Ann", lastName: "Hall", email: null, personProspectId: 502 });
    Object.assign(person(502), { accountId: 81, company: null });
    expect(await api().ofPerson({ prospectId: 502 })).toMatchObject({ lacks: [], isContact: true, company: { id: 81, name: "Elm Trust" } });
    const { id } = await api().start({ person: { kind: "prospect", id: 502 }, name: "Elm" });
    expect(rows("opportunities").find((o) => o.id === id).accountId).toBe(81);
    expect(rows("opportunity_contact_roles")).toMatchObject([{ opportunityId: id, contactId: 72 }]);
    expect(rows("contacts")).toHaveLength(3);
    expect(rows("contacts")[2].accountId).toBe(81);
    // "Saved" on People stays a person's own decision.
    expect(person(502).linkedContactId).toBeNull();
  });

  it("with the company only their contact names, where People knows none", async () => {
    rows("contacts").push({ id: 72, workspaceId: WS, accountId: 81, firstName: "Ann", lastName: "Hall", email: null, personProspectId: 502 });
    Object.assign(person(502), { company: null });
    expect(await api().ofPerson({ prospectId: 502 })).toMatchObject({ lacks: [], company: { id: 81, name: "Elm Trust" } });
    const { id } = await api().start({ person: { kind: "prospect", id: 502 }, name: "Elm" });
    expect(rows("opportunities").find((o) => o.id === id).accountId).toBe(81);
  });

  it("is with the company they are linked to, however its name is written in People", async () => {
    Object.assign(person(501), { accountId: 81, company: "Elm Trust, Inc. (head office)", companyDomain: null });
    expect((await api().ofPerson({ prospectId: 501 })).company).toEqual({ id: 81, name: "Elm Trust" });
    const { id } = await api().start({ person: { kind: "prospect", id: 501 }, name: "Elm" });
    expect(rows("opportunities").find((o) => o.id === id).accountId).toBe(81);
    expect([rows("accounts").length, person(501).accountId]).toEqual([3, 81]);
  });

  it("but not with one that was put away: then the one of that name that is there", async () => {
    rows("accounts").push({ id: 82, workspaceId: WS, name: "Elm Trust", domain: null, archivedAt: new Date() });
    Object.assign(person(501), { accountId: 82 });
    const { id } = await api().start({ person: { kind: "prospect", id: 501 }, name: "Elm" });
    expect(rows("opportunities").find((o) => o.id === id).accountId).toBe(81);
  });

  it("somebody whose contact was left at their last company: the one their page shows", async () => {
    Object.assign(person(500), { accountId: 81 });
    expect((await api().ofPerson({ prospectId: 500 })).company?.id).toBe(81);
    const { id } = await api().start({ person: { kind: "prospect", id: 500 }, name: "X" });
    expect(rows("opportunities").find((o) => o.id === id).accountId).toBe(81);
    expect(rows("opportunity_contact_roles")).toMatchObject([{ opportunityId: id, contactId: 70 }]);
  });

  it("counts for the campaign that wrote to them, and for no campaign that only listed them", async () => {
    rows("are_campaigns").push({ id: 8, workspaceId: WS, name: "C", opportunitiesCreated: 0 });
    rows("prospect_queue").push({ id: 30, workspaceId: WS, campaignId: 8, personProspectId: 500, linkedOpportunityId: null, linkedContactId: null, sequenceStatus: "skipped" });
    await api().start({ person: { kind: "prospect", id: 500 }, name: "First" });
    expect(rows("prospect_queue")[0].linkedOpportunityId).toBeNull();
    rows("are_execution_queue").push({ id: 1, workspaceId: WS, campaignId: 8, prospectQueueId: 30, status: "scheduled" });
    await api().start({ person: { kind: "prospect", id: 500 }, name: "Second" });
    expect(rows("prospect_queue")[0].linkedOpportunityId).toBeNull();
    rows("are_execution_queue")[0].status = "sent";
    const { id } = await api().start({ person: { kind: "prospect", id: 500 }, name: "Third" });
    expect(rows("prospect_queue")[0].linkedOpportunityId).toBe(id);
    expect(rows("opportunities").find((o) => o.id === id).campaignId).toBe(8);
  });

  it("counts for the campaign that wrote, not for a newer one that hasn't", async () => {
    rows("are_campaigns").push({ id: 8, workspaceId: WS, name: "Wrote", opportunitiesCreated: 0 }, { id: 9, workspaceId: WS, name: "Newer", opportunitiesCreated: 0 }, { id: 10, workspaceId: WS, name: "Wrote before", opportunitiesCreated: 0 });
    for (const [id, campaignId] of [[30, 8], [31, 9], [32, 10]]) rows("prospect_queue").push({ id, workspaceId: WS, campaignId, personProspectId: 500, linkedOpportunityId: null, linkedContactId: null, sequenceStatus: "enrolled" });
    const step = (id: number, q: number, status: string, day: number) => rows("are_execution_queue").push({ id, workspaceId: WS, prospectQueueId: q, status, executedAt: new Date(Date.UTC(2026, 10, day)) });
    step(1, 30, "sent", 20); step(2, 31, "scheduled", 25); step(3, 32, "sent", 5);
    const { id } = await api().start({ person: { kind: "prospect", id: 500 }, name: "Third" });
    expect(rows("prospect_queue").map((q) => q.linkedOpportunityId)).toEqual([id, null, null]);
    expect(rows("are_campaigns").map((c) => Number(c.opportunitiesCreated))).toEqual([1, 0, 0]);
  });

  it("needs somebody who may make deals", async () => {
    h2.role = "viewer";
    for (const id of [500, 501]) await expect(api().start({ person: { kind: "prospect", id }, name: "X" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    // Refused before anything is made, the contact included.
    expect(rows("contacts")).toHaveLength(2);
  });
});

describe("a deal from a company's page", () => {
  it("is with the company alone, or with one of its people", async () => {
    const a = await api().start({ accountId: 80, name: "Alone" }), b = await api().start({ accountId: 80, person: { kind: "contact", id: 70 }, name: "Nora's" });
    expect(rows("opportunities").map((o) => [o.id, o.accountId])).toEqual([[a.id, 80], [b.id, 80]]);
    expect(rows("opportunity_contact_roles")).toMatchObject([{ opportunityId: b.id, contactId: 70 }]);
  });

  it("not with somebody who is at another company, another workspace's company, or nobody", async () => {
    await expect(api().start({ accountId: 80, person: { kind: "contact", id: 71 }, name: "X" })).rejects.toThrow(/at another company in your contacts/);
    // Nor somebody in People who is elsewhere, and then nothing is made of them.
    await expect(api().start({ accountId: 80, person: { kind: "prospect", id: 501 }, name: "X" })).rejects.toThrow(/at another company/);
    expect([rows("contacts").length, person(501).linkedContactId]).toEqual([2, null]);
    await expect(api().start({ accountId: 90, name: "X" })).rejects.toThrow();
    await expect(api().start({ name: "X" })).rejects.toThrow("Say who the deal is with.");
    expect(rows("opportunities")).toHaveLength(0);
  });

  it("offers each person once, by name, and nobody who can't be a contact", () => {
    expect(peopleForADeal([
      { kind: "contact", id: 70, firstName: "Nora", lastName: "Quill", title: "Director" },
      { kind: "prospect", id: 500, linkedContactId: 70, firstName: "Nora", lastName: "Quill", title: "Director" },
      { kind: "prospect", id: 501, firstName: "Omar", lastName: "Finch", email: "omar@elm.example" },
      { kind: "prospect", id: 502, firstName: "Ann", lastName: "Hall", email: null },
      { kind: "contact", id: 71, firstName: "Ida", lastName: "Lone" }, { kind: "contact", id: 71, firstName: "Ida", lastName: "Lone" },
    ])).toEqual([{ kind: "contact", id: 71, name: "Ida Lone" }, { kind: "prospect", id: 500, name: "Nora Quill, Director" }, { kind: "prospect", id: 501, name: "Omar Finch" }]);
  });
});

describe("the deals on a person's page", () => {
  it("are those they are on, open or closed, and apart from them the open ones at their company", async () => {
    deal(1, { value: "500.00" }, [70]); deal(2, { stage: "signed" }, [70]); deal(3); deal(4, { stage: "gone" }); deal(5, { accountId: 81 }); deal(6, { workspaceId: OTHER });
    const r = await api().ofPerson({ prospectId: 500 });
    expect(r.theirs).toEqual([{ id: 2, name: "Deal 2", stage: "signed", value: "0", closed: true }, { id: 1, name: "Deal 1", stage: "lead_in", value: "500.00", closed: false }]);
    expect(names(r.atCompany)).toEqual(["Deal 3"]);
  });

  it("with the company's, for somebody who is only named with it", async () => {
    deal(5, { accountId: 81 });
    expect(names((await api().ofPerson({ prospectId: 501 })).atCompany)).toEqual(["Deal 5"]);
    // By the web address when the name is written another way, and by the name alone.
    Object.assign(rows("prospects").find((p) => p.id === 501), { company: "The Elm Trust" });
    expect(names((await api().ofPerson({ prospectId: 501 })).atCompany)).toEqual(["Deal 5"]);
    Object.assign(rows("prospects").find((p) => p.id === 501), { company: "Elm Trust", companyDomain: null });
    expect(names((await api().ofPerson({ prospectId: 501 })).atCompany)).toEqual(["Deal 5"]);
    expect(rows("accounts")).toHaveLength(3);
  });

  it("with the deal a campaign opened for them, though they aren't a contact", async () => {
    deal(7, { accountId: 81 });
    rows("prospect_queue").push({ id: 31, workspaceId: WS, campaignId: 8, personProspectId: 501, linkedOpportunityId: 7 });
    expect(names((await api().ofPerson({ prospectId: 501 })).theirs)).toEqual(["Deal 7"]);
  });

  it("none for somebody without a company or a deal, and none of another workspace's people", async () => {
    deal(3);
    Object.assign(rows("prospects").find((p) => p.id === 600), { company: "Westbrook Library", accountId: null });
    for (const prospectId of [502, 600]) expect(await api().ofPerson({ prospectId })).toMatchObject({ theirs: [], atCompany: [] });
    expect(await api().ofPerson({ prospectId: 600 })).toEqual({ theirs: [], atCompany: [], company: null, isContact: false, lacks: [] });
  });

  it("stand on both pages", () => {
    expect(read("client/src/pages/usip/ProspectDetail.tsx")).toContain("<PersonDeals personId={p.id} name={fullName} />");
    expect(read("client/src/pages/usip/CompanyProfile.tsx")).toContain("{!(c as any).archivedAt && <CompanyStartDeal company={{ id, name: c.name }}");
    const box = read("client/src/components/usip/PersonDeals.tsx");
    expect(box).toContain("openDeals={[...theirs.filter((d) => !d.closed), ...atCompany]}");
    expect(box).toContain("openOnly: true");
    expect(box).toContain("joins={!data.isContact || !company?.id}");
    // An address added under Edit frees the button at once.
    expect(read("client/src/lib/entityCache.ts")).toContain("utils.opportunities.ofPerson.invalidate()");
    expect(box.match(/useReadOnlyWorkspace\(\)/g)).toHaveLength(2);
  });
});
