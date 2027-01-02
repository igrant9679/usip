/**
 * A company put right on a person, or renamed, reaches every copy of it
 * (2027-01-01). A campaign's row keeps the company's name of its own, and the
 * {{company}} of its emails is filled from that, so whoever's company had been
 * corrected was still written to under the old name. Through the real
 * procedures on the SQL-evaluating fake; people and companies are made up.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "c".repeat(64);
  return { db: null as any };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./services/workflowEngine", async (a) => ({
  ...(await a<typeof import("./services/workflowEngine")>()), fireRecordCreated: async () => {}, fireRecordUpdated: async () => {}, fireStageChanged: async () => {},
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";

const WS = 2, OTHER = 9;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const row = (t: string, id: number) => rows(t).find((r) => r.id === id);
const api = () => appRouter.createCaller({
  user: { id: 1, openId: "u", email: "a@lsi.example", name: "A", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS), host: "app.example" } }, res: { clearCookie: () => {} },
} as unknown as TrpcContext);
/** The company as the person, their contact, their lead and their campaign have it. */
const says = (n = 1) => [row("prospects", 300 + n).company, row("contacts", n).companyName, row("leads", 70 + n).company, row("prospect_queue", n).companyName];
const all = (v: string | null) => [v, v, v, v];

/** Jon and Mia at Acme, each once in every place. */
beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { [WS]: "admin" }, wsId: () => WS });
  rows("workspaces").push({ id: WS, name: "LSI", slug: "lsi", ownerUserId: 1, archivedAt: null, plan: "trial" });
  rows("accounts").push({ id: 1, workspaceId: WS, name: "Acme Helth", normalizedName: "acme helth", domain: "acme.example", normalizedDomain: "acme.example", archivedAt: null, ownerUserId: 1 });
  for (const [n, firstName] of [[1, "Jon"], [2, "Mia"]] as const) {
    const who = { workspaceId: WS, firstName, lastName: "Hale", email: `${firstName.toLowerCase()}@acme.example` };
    rows("prospects").push({ id: 300 + n, ...who, company: "Acme Helth", companyDomain: "acme.example", accountId: 1, linkedContactId: null, linkedLeadId: 70 + n, fieldProvenance: null });
    rows("contacts").push({ id: n, ...who, accountId: 1, companyName: "Acme Helth", companyDomain: "acme.example", personProspectId: 300 + n, customFields: null });
    rows("leads").push({ id: 70 + n, ...who, company: "Acme Helth", ownerUserId: 1, status: "new", customFields: null });
    rows("prospect_queue").push({ id: n, ...who, companyName: "Acme Helth", companyDomain: "acme.example", campaignId: 7, personProspectId: 300 + n, sequenceStatus: "enrolled", identityVersion: 1 });
  }
});

describe("a company put right on a person", () => {
  it("is the one their contact, their lead and their campaign's emails name, and nobody else's", async () => {
    await api().prospects.update({ id: 301, company: "Acme Health" });
    expect(says(1)).toEqual(all("Acme Health"));
    expect(row("prospect_queue", 1).identityVersion).toBe(0);
    expect(says(2)).toEqual(all("Acme Helth"));
  });

  it("only its capitals, or its web address: the same", async () => {
    await api().prospects.update({ id: 301, company: "ACME Helth", companyDomain: "acme-health.example" });
    expect(says(1)).toEqual(all("ACME Helth"));
    expect([row("contacts", 1).companyDomain, row("prospect_queue", 1).companyDomain]).toEqual(["acme-health.example", "acme-health.example"]);
  });

  it("another company: its web address goes along, so the campaign can't take them back by the old one", async () => {
    rows("accounts").push({ id: 2, workspaceId: WS, name: "Borough Library", normalizedName: "borough library", domain: "borough.example", normalizedDomain: "borough.example", archivedAt: null, ownerUserId: 1 });
    await api().prospects.update({ id: 301, company: "Borough Library" });
    expect(says(1)).toEqual(all("Borough Library"));
    expect(row("prospect_queue", 1).companyDomain).toBe(row("prospects", 301).companyDomain);
    expect(row("prospect_queue", 1).companyDomain).not.toBe("acme.example");
  });

  it("a copy that says something else by itself stays, a finished campaign too, and another workspace's row", async () => {
    Object.assign(row("leads", 71), { company: "Acme Clinics" });
    Object.assign(row("prospect_queue", 1), { sequenceStatus: "completed" });
    rows("prospect_queue").push({ id: 9, workspaceId: OTHER, personProspectId: 301, companyName: "Acme Helth", sequenceStatus: "enrolled" });
    await api().prospects.update({ id: 301, company: "Acme Health" });
    expect(says(1)).toEqual(["Acme Health", "Acme Health", "Acme Clinics", "Acme Helth"]);
    expect(row("prospect_queue", 9).companyName).toBe("Acme Helth");
  });

  it("a copy that names no company takes the one put right", async () => {
    row("contacts", 1).companyName = null;
    row("prospect_queue", 1).companyName = " ";
    await api().prospects.update({ id: 301, company: "Acme Health" });
    expect(says(1)).toEqual(all("Acme Health"));
  });

  it("put right on the lead: the person has it, and so their contact and campaign; a cleared one is the lead's own", async () => {
    await api().leads.update({ id: 71, patch: { company: "Acme Health" } } as never);
    expect(says(1)).toEqual(all("Acme Health"));
    await api().leads.update({ id: 71, patch: { company: null } } as never);
    expect(says(1)).toEqual(["Acme Health", "Acme Health", null, "Acme Health"]);
    Object.assign(row("leads", 71), { company: "Acme Clinics" });
    await api().leads.update({ id: 71, patch: { company: "Acme Clinic" } } as never);
    expect(row("prospects", 301).company).toBe("Acme Health");
  });
});

describe("a company that is renamed", () => {
  it("is renamed for everybody at it, in their campaigns and leads too", async () => {
    await api().accounts.update({ id: 1, patch: { name: "Acme Health", domain: "acme-health.example" } } as never);
    expect([says(1), says(2)]).toEqual([all("Acme Health"), all("Acme Health")]);
    for (const n of [1, 2]) expect(row("prospect_queue", n)).toMatchObject({ companyDomain: "acme-health.example", identityVersion: 0 });
  });

  it("a change that is neither name nor website writes to nobody, and somebody at another company keeps theirs", async () => {
    Object.assign(row("prospects", 302), { accountId: 5, company: "Elsewhere" });
    Object.assign(row("prospect_queue", 2), { companyName: "Elsewhere" });
    await api().accounts.update({ id: 1, patch: { industry: "Health" } } as never);
    expect(says(1)).toEqual(all("Acme Helth"));
    expect(row("prospect_queue", 1).identityVersion).toBe(1);
    await api().accounts.update({ id: 1, patch: { name: "Acme Health" } } as never);
    expect(row("prospect_queue", 2).companyName).toBe("Elsewhere");
  });

  it("more people than one question may name are all reached", async () => {
    for (let i = 0; i < 160; i++) {
      rows("prospects").push({ id: 1000 + i, workspaceId: WS, firstName: "P", lastName: String(i), company: "Acme Helth", companyDomain: "acme.example", accountId: 1, linkedContactId: null, linkedLeadId: null });
      rows("prospect_queue").push({ id: 1000 + i, workspaceId: WS, companyName: "Acme Helth", companyDomain: "acme.example", campaignId: 7, personProspectId: 1000 + i, sequenceStatus: "approved", identityVersion: 1 });
    }
    await api().accounts.update({ id: 1, patch: { name: "Acme Health" } } as never);
    expect(rows("prospect_queue").filter((q) => q.companyName === "Acme Health")).toHaveLength(162);
  });
});
