/**
 * A name, a job title or a phone number put right on one record reaches the
 * others made from the same person (2027-01-01). Only the address did: a
 * contact has no page of its own to edit, so their deals, their company and
 * every sequence kept the name that had been corrected. Through the real
 * procedures on the SQL-evaluating fake; the people are made up.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "c".repeat(64);
  return { db: null as any, audit: [] as any[] };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async (e: unknown) => { h.audit.push(e); } }));
vi.mock("./services/workflowEngine", async (a) => ({
  ...(await a<typeof import("./services/workflowEngine")>()), fireRecordCreated: async () => {}, fireRecordUpdated: async () => {}, fireStageChanged: async () => {},
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { carryCorrectedDetails, detailsThatFollow } from "./services/addressFollow";
import { PERSON_FIELDS, personEditPatch } from "../client/src/lib/personEdit";

const WS = 2, OTHER = 9;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const row = (t: string, id: number) => rows(t).find((r) => r.id === id);
const api = () => appRouter.createCaller({
  user: { id: 1, openId: "u", email: "a@lsi.example", name: "A", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS), host: "app.example" } }, res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const names = () => ["prospects:301", "contacts:8", "leads:70", "prospect_queue:1"].map((k) => { const [t, id] = k.split(":"); const r = row(t, Number(id)); return `${r.firstName} ${r.lastName}`; });
const all = (name: string) => [name, name, name, name];

/** Jon, once in each place. */
beforeEach(() => {
  h.audit = [];
  h.db = makeSqlFakeDb({ roles: { [WS]: "admin" }, wsId: () => WS });
  const jon = { workspaceId: WS, firstName: "Jon", lastName: "Hale", title: "Clerk", phone: null, email: "jon@acme.example" };
  rows("prospects").push({ id: 301, ...jon, company: "Acme", linkedContactId: 8, linkedLeadId: 70, fieldProvenance: null });
  rows("contacts").push({ id: 8, ...jon, personProspectId: 301, customFields: null });
  rows("leads").push({ id: 70, ...jon, ownerUserId: 1, status: "new", customFields: null });
  rows("prospect_queue").push({ id: 1, ...jon, campaignId: 7, personProspectId: 301, sequenceStatus: "enrolled", identityVersion: 1 });
});

describe("a detail corrected on one record", () => {
  it("a person's name: their contact, lead and campaign have it too, and the campaign knows them by it", async () => {
    await api().prospects.update({ id: 301, firstName: "John" });
    expect(names()).toEqual(all("John Hale"));
    expect(row("prospect_queue", 1).identityVersion).toBe(0);
    expect(h.audit.find((a) => a.entityType === "contact")).toMatchObject({ workspaceId: WS, actorUserId: 1, entityId: 8, before: { firstName: "Jon", lastName: "Hale" }, after: { firstName: "John", lastName: "Hale" } });
  });

  it("on the lead, and on the contact: the same", async () => {
    await api().leads.update({ id: 70, patch: { lastName: "Hall" } } as never);
    expect(names()).toEqual(all("Jon Hall"));
    await api().contacts.update({ id: 8, patch: { firstName: "Joan" } });
    expect(names()).toEqual(all("Joan Hall"));
  });

  it("a job title and a phone number, where there was none too", async () => {
    await api().prospects.update({ id: 301, title: "Director", phone: "+1 555 0100" });
    for (const [t, id] of [["contacts", 8], ["leads", 70], ["prospect_queue", 1]] as const) expect(row(t, id)).toMatchObject({ title: "Director", phone: "+1 555 0100", firstName: "Jon" });
    await api().prospects.update({ id: 301, title: "" });
    expect(row("contacts", 8).title).toBeNull();
  });

  it("a record with no number at all takes the corrected one, and a cleared one clears only its own copy", async () => {
    row("prospects", 301).phone = "+1 555 0100"; row("leads", 70).phone = "+1 555 0177";
    await api().prospects.update({ id: 301, phone: "+1 555 0111" });
    expect([row("contacts", 8).phone, row("leads", 70).phone]).toEqual(["+1 555 0111", "+1 555 0177"]);
    await api().prospects.update({ id: 301, phone: null });
    expect([row("contacts", 8).phone, row("leads", 70).phone]).toEqual([null, "+1 555 0177"]);
  });

  it("what a record says differently by itself stays, and only that", async () => {
    Object.assign(row("contacts", 8), { title: "Head clerk" });
    Object.assign(row("leads", 70), { firstName: "Jonathan" });
    await api().prospects.update({ id: 301, firstName: "John", title: "Director" });
    expect(row("contacts", 8)).toMatchObject({ firstName: "John", title: "Head clerk" });
    expect(row("leads", 70)).toMatchObject({ firstName: "Jonathan", lastName: "Hale", title: "Director" });
  });

  it("not a finished campaign, nor another workspace's contact", async () => {
    row("prospect_queue", 1).sequenceStatus = "completed";
    rows("contacts").push({ id: 9, workspaceId: OTHER, personProspectId: 301, firstName: "Jon", lastName: "Hale" });
    await api().prospects.update({ id: 301, firstName: "John" });
    expect([row("prospect_queue", 1).firstName, row("contacts", 9).firstName]).toEqual(["Jon", "Jon"]);
  });

  it("any other edit carries nothing, and a failure here leaves what was typed saved", async () => {
    await api().prospects.update({ id: 301, city: "Salem", firstName: "Jon" });
    expect(h.audit.filter((a) => a.entityType !== "prospect")).toEqual([]);
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await carryCorrectedDetails({ select: () => { throw new Error("away"); } } as never, WS, { on: { personId: 301 }, before: { firstName: "a" }, after: { firstName: "b" }, actorUserId: 1 })).toBe(0);
    expect(spy).toHaveBeenCalledTimes(1);
    // Nothing was changed, so nothing is looked up.
    expect(await carryCorrectedDetails({ select: () => { throw new Error("away"); } } as never, WS, { on: { personId: 301 }, before: { firstName: "a" }, after: { firstName: "a" }, actorUserId: 1 })).toBe(0);
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  it("a name is one thing: both halves follow or neither, whatever the capitals", () => {
    const before = { firstName: "Jon", lastName: "Hale" };
    expect(detailsThatFollow({ firstName: "JON", lastName: "HALE" }, before, { lastName: "Hall" })).toEqual({ firstName: "Jon", lastName: "Hall" });
    expect(detailsThatFollow({ firstName: "Jo", lastName: "Hale" }, before, { lastName: "Hall" })).toEqual({});
    expect(detailsThatFollow(before, before, { lastName: "" })).toEqual({ firstName: "Jon", lastName: "" });
    expect(detailsThatFollow(before, before, { title: undefined, phone: null })).toEqual({});
  });
});

describe("what is typed is checked, and what was there holds nothing up", () => {
  const edit = (fields: object) => api().prospects.update({ id: 301, ...fields } as never);

  it("half an address, a page that is no profile and words for a website are refused, and nothing is saved", async () => {
    await expect(edit({ email: "jon@acme" })).rejects.toThrow("whole email address");
    await expect(edit({ linkedinUrl: "linkedin.com/company/acme" })).rejects.toThrow("LinkedIn profile");
    await expect(edit({ companyDomain: "the county" })).rejects.toThrow("isn't a website");
    await expect(api().leads.update({ id: 70, patch: { email: "jon acme" } } as never)).rejects.toThrow("whole email address");
    await expect(api().contacts.update({ id: 8, patch: { email: "jon@" } })).rejects.toThrow("whole email address");
    for (const [t, id] of [["prospects", 301], ["contacts", 8], ["leads", 70]] as const) expect(row(t, id).email).toBe("jon@acme.example");
  });

  it("a profile becomes a link that opens, nobody has confirmed yet; a website its domain; both can be cleared", async () => {
    row("prospects", 301).linkedinUrlVerified = true;
    await edit({ linkedinUrl: "linkedin.com/in/jon-hale/", companyDomain: "https://www.Acme.example/about" });
    expect(row("prospects", 301)).toMatchObject({ linkedinUrl: "https://www.linkedin.com/in/jon-hale", linkedinUrlVerified: false, companyDomain: "acme.example" });
    await edit({ linkedinUrl: "", companyDomain: "" });
    expect(row("prospects", 301)).toMatchObject({ linkedinUrl: null, companyDomain: null });
  });

  it("somebody stored with an odd address, or no last name, can still be put right", async () => {
    Object.assign(row("prospects", 301), { email: "jon hale@acme.example", linkedinUrl: "jon's page", linkedinUrlVerified: true });
    await edit({ email: "jon hale@acme.example", linkedinUrl: "jon's page", title: "Director" });
    expect(row("prospects", 301)).toMatchObject({ title: "Director", email: "jon hale@acme.example", linkedinUrl: "jon's page", linkedinUrlVerified: true });
    Object.assign(row("leads", 70), { lastName: "", email: "jon hale@acme.example" });
    await api().leads.update({ id: 70, patch: { firstName: "John", lastName: "", email: "jon hale@acme.example" } } as never);
    expect(row("leads", 70)).toMatchObject({ firstName: "John", lastName: "" });
    const box = readFileSync("client/src/components/usip/EditLeadDialog.tsx", "utf8");
    expect(box).toContain('<Field name="lastName" label="Last name" defaultValue');
    expect(box).not.toContain('type="email"');
    expect(PERSON_FIELDS.find((f) => f.name === "email")).toEqual({ name: "email", label: "Email" });
  });
});

describe("the Edit person box", () => {
  const form = (v: Record<string, string>) => ({ get: (k: string) => v[k] ?? null });
  const person = { firstName: "Jon", lastName: null, title: "Clerk", email: "jon@acme.example" };

  it("sends only what was changed, and a cleared field as cleared", () => {
    expect(personEditPatch(form({ firstName: " Jon ", lastName: "", title: "", email: "jon@acme.example", city: "Salem" }), person)).toEqual({ title: "", city: "Salem" });
    expect(personEditPatch(form({ firstName: "Jon" }), person)).toEqual({});
  });

  it("names its fields the way people do", () => {
    const labels = PERSON_FIELDS.map((f) => f.label);
    expect(labels).toEqual(expect.arrayContaining(["First name", "LinkedIn profile", "Company website", "Time zone"]));
    for (const l of labels) expect(l, l).toMatch(/^[A-Z][a-zI ]+$/);
    const page = readFileSync("client/src/pages/usip/ProspectDetail.tsx", "utf8");
    expect(page).toContain("{editing && <EditPersonDialog person={p} onClose={() => setEditing(false)} />}");
    expect(page).not.toContain("Edit prospect");
  });
});
