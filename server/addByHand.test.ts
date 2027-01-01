/**
 * A person or a company typed in, and a company changed (2027-01-01). No
 * screen could do any of it: people and companies came with an import, and a
 * company kept the name and website the import gave it. Run through the real
 * procedures against the SQL-evaluating fake.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, audits: [] as any[] };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async (e: any) => { h.audits.push(e); } }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { mergeAccountField } from "./services/company/accountProvenance";
import { relationshipHealth } from "@shared/relationshipHealth";
import { companyEditPatch, newCompanyInput } from "../client/src/lib/companyEdit";
import { companyTyped } from "../client/src/components/usip/AddPersonDialog";

const WS = 2, OTHER = 4, REP = 1, BOSS = 9;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const row = (t: string, id: number) => rows(t).find((r) => r.id === id);
const caller = () => appRouter.createCaller({
  user: { id: REP, openId: "u", email: "rep@lender.example", name: "Rep", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS), host: "app.example" } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const form = (v: Record<string, string>) => ({ get: (k: string) => (k in v ? v[k] : null) });
const linksOf = (personId: number) => rows("contact_account_links").filter((l) => l.personId === personId && l.isCurrent).map((l) => l.accountId);

beforeEach(() => {
  h.db = makeSqlFakeDb({ realMembers: true });
  h.audits = [];
  rows("workspaces").push({ id: WS, name: "Lender Media", slug: "lm", ownerUserId: BOSS, archivedAt: null, plan: "trial" });
  rows("workspace_members").push({ workspaceId: WS, userId: REP, role: "rep" }, { workspaceId: WS, userId: BOSS, role: "admin" });
  rows("users").push({ id: REP, name: "Rep" }, { id: BOSS, name: "Boss" });
  rows("accounts").push(
    { id: 21, workspaceId: WS, name: "Maple Street Library", domain: "maplestreet.example", normalizedName: "maple street library", normalizedDomain: "maplestreet.example", websiteUrl: "https://maplestreet.example", archivedAt: null, ownerUserId: REP, employeeCount: 40, fieldProvenance: { name: { source: "linkedin_quickenrich", confidence: 85, at: "2026-01-01" } } },
    { id: 22, workspaceId: WS, name: "Harbor Trust", domain: null, normalizedName: "harbor trust", normalizedDomain: null, archivedAt: null, ownerUserId: BOSS },
    { id: 90, workspaceId: OTHER, name: "Elsewhere", domain: "elsewhere.example", normalizedName: "elsewhere", normalizedDomain: "elsewhere.example", archivedAt: null },
  );
  rows("prospects").push(
    { id: 901, workspaceId: WS, firstName: "Nora", lastName: "Field", email: "nora@maplestreet.example", company: "Maple Street Library", companyDomain: "maplestreet.example", accountId: 21, linkedinUrl: "https://www.linkedin.com/in/nora-field", verificationStatus: null, fieldProvenance: null },
    { id: 990, workspaceId: OTHER, firstName: "Omar", lastName: "Vale", email: "omar@harbor.example", company: "Harbor Trust" },
  );
  rows("contacts").push({ id: 51, workspaceId: WS, firstName: "Nora", lastName: "Field", email: "nora@maplestreet.example", accountId: 21, companyName: "Maple Street Library", companyDomain: "maplestreet.example", personProspectId: 901 });
});

describe("a person added by hand", () => {
  it("is in People as typed, at the company picked, whose page lists them", async () => {
    const r = await caller().prospects.addByHand({ firstName: "Omar", lastName: "Vale", email: "Omar@Harbor.example", phone: "555 0100", title: "Treasurer", linkedinUrl: "linkedin.com/in/omar-vale/", accountId: 22 });
    expect(r).toMatchObject({ existed: false, name: "Omar Vale", doNotEmail: false });
    expect(row("prospects", r.id)).toMatchObject({
      workspaceId: WS, firstName: "Omar", lastName: "Vale", email: "omar@harbor.example", phone: "555 0100", title: "Treasurer",
      linkedinUrl: "https://www.linkedin.com/in/omar-vale", company: "Harbor Trust", accountId: 22, companyMatchStatus: "linked",
      fieldProvenance: { email: { source: "user", confidence: 100 } },
    });
    // Nobody checked the address: it isn't "valid" because somebody typed it.
    expect(row("prospects", r.id).emailStatus ?? null).toBeNull();
    expect(linksOf(r.id)).toEqual([22]);
    expect(h.audits).toEqual([expect.objectContaining({ action: "create", entityType: "prospect", entityId: r.id, actorUserId: REP })]);
  });

  it("brings a company that isn't here yet, and joins the one their address is at when none is named", async () => {
    const a = await caller().prospects.addByHand({ firstName: "Ida", lastName: "Moss", company: "Cedar Credit Union" });
    const made = rows("accounts").find((x) => x.name === "Cedar Credit Union");
    expect(made).toMatchObject({ workspaceId: WS });
    expect(row("prospects", a.id)).toMatchObject({ accountId: made.id, company: "Cedar Credit Union" });
    const b = await caller().prospects.addByHand({ firstName: "Ben", email: "ben@maplestreet.example" });
    expect(row("prospects", b.id)).toMatchObject({ accountId: 21, company: "Maple Street Library" });
    expect(linksOf(b.id)).toEqual([21]);
    // Their own mail says nothing about where they work.
    const c = await caller().prospects.addByHand({ firstName: "Cal", lastName: "Dunn", email: "cal.dunn@gmail.com" });
    expect(row("prospects", c.id).accountId ?? null).toBeNull();
    expect(rows("accounts").filter((x) => x.workspaceId === WS)).toHaveLength(3);
  });

  it("who is here already is named and left as they are", async () => {
    const before = structuredClone(row("prospects", 901));
    const byEmail = await caller().prospects.addByHand({ firstName: "N.", lastName: "Fields", email: "nora@maplestreet.example", phone: "555 0111", anotherOne: true });
    expect(byEmail).toMatchObject({ id: 901, name: "Nora Field", existed: true, sure: true, archived: false });
    expect(await caller().prospects.addByHand({ firstName: "Nora", linkedinUrl: "https://linkedin.com/in/nora-field?x=1" })).toMatchObject({ id: 901, existed: true, sure: true });
    expect(row("prospects", 901)).toEqual(before);
    row("prospects", 901).verificationStatus = "rejected";
    expect(await caller().prospects.addByHand({ firstName: "Nora", email: "nora@maplestreet.example" })).toMatchObject({ existed: true, archived: true });
    expect(rows("prospects")).toHaveLength(2);
    expect(h.audits).toHaveLength(0);
  });

  it("the same name at the same company is asked about, and can be somebody else", async () => {
    const same = { firstName: "Nora", lastName: "Field", accountId: 21, phone: "555 0123" };
    expect(await caller().prospects.addByHand(same)).toMatchObject({ id: 901, existed: true, sure: false });
    const r = await caller().prospects.addByHand({ ...same, anotherOne: true });
    expect(r).toMatchObject({ existed: false });
    expect(r.id).not.toBe(901);
    expect(row("prospects", r.id)).toMatchObject({ phone: "555 0123", accountId: 21 });
  });

  it("says so when their address is on a list that stops email", async () => {
    rows("email_suppressions").push({ id: 1, workspaceId: WS, email: "ida@cedar.example", reason: "unsubscribe" });
    expect(await caller().prospects.addByHand({ firstName: "Ida", email: "ida@cedar.example" })).toMatchObject({ existed: false, doNotEmail: true });
  });

  it("refuses half an address, something that is no profile, and another workspace's company", async () => {
    await expect(caller().prospects.addByHand({ firstName: "Ida", email: "ida@" })).rejects.toThrow("That isn't a whole email address.");
    await expect(caller().prospects.addByHand({ firstName: "Ida", linkedinUrl: "https://linkedin.com/company/cedar" })).rejects.toThrow("LinkedIn profile");
    await expect(caller().prospects.addByHand({ firstName: "Ida", accountId: 90 })).rejects.toThrow("no longer here");
    await expect(caller().prospects.addByHand({ firstName: " " })).rejects.toThrow();
    expect(rows("prospects")).toHaveLength(2);
  });
});

describe("a company added by hand", () => {
  it("is there as typed, its website as a website, and stays that way", async () => {
    const r = await caller().accounts.create({ name: " Cedar Credit Union ", domain: "https://www.Cedar.example/about", companyPhone: "555 0100", hqCity: "Salem" });
    expect(r).toMatchObject({ name: "Cedar Credit Union", existed: false });
    const a = row("accounts", r.id);
    expect(a).toMatchObject({ workspaceId: WS, name: "Cedar Credit Union", domain: "cedar.example", normalizedDomain: "cedar.example", websiteUrl: "https://cedar.example", companyPhone: "555 0100", hqCity: "Salem", ownerUserId: REP });
    const nightly = mergeAccountField("name", { value: a.name, provenance: a.fieldProvenance.name }, { value: "Cedar CU", source: "brand", confidence: 95, at: "2027-02-01" });
    expect(nightly.action).toBe("kept");
  });

  it("the one that is here is named: by its website surely, by its name only to ask", async () => {
    expect(await caller().accounts.create({ name: "The Library", domain: "maplestreet.example", anotherOne: true })).toEqual({ id: 21, name: "Maple Street Library", existed: true, sure: true });
    expect(await caller().accounts.create({ name: "Harbor Trust, Inc." })).toEqual({ id: 22, name: "Harbor Trust", existed: true, sure: false });
    expect(rows("accounts")).toHaveLength(3);
    const r = await caller().accounts.create({ name: "Harbor Trust", domain: "harbortrust.example", anotherOne: true });
    expect(r.existed).toBe(false);
    expect(rows("accounts")).toHaveLength(4);
  });

  it("refuses what is no website", async () => {
    await expect(caller().accounts.create({ name: "Cedar", domain: "cedar" })).rejects.toThrow("That isn't a website.");
    await expect(caller().accounts.create({ name: "Cedar", domain: "gmail.com" })).rejects.toThrow("their own mail");
    await expect(caller().accounts.create({ name: "  " })).rejects.toThrow();
  });
});

describe("a company changed", () => {
  it("its new name and website are on its people too, and no lookup puts the old ones back", async () => {
    rows("prospects").push({ id: 902, workspaceId: WS, firstName: "Ben", lastName: "Ash", company: "Maple St.", companyDomain: null, accountId: 21 }, { id: 903, workspaceId: WS, firstName: "Cal", lastName: "Dunn", company: "Maple St.", companyDomain: "maple-foundation.example", accountId: 21 });
    await caller().accounts.update({ id: 21, patch: { name: "Maple City Library", domain: "www.maplecity.example" } });
    const a = row("accounts", 21);
    expect(a).toMatchObject({ name: "Maple City Library", normalizedName: "maple city library", domain: "maplecity.example", normalizedDomain: "maplecity.example", websiteUrl: "https://maplecity.example" });
    expect(mergeAccountField("domain", { value: a.domain, provenance: a.fieldProvenance.domain }, { value: "maplestreet.example", source: "linkedin_quickenrich", confidence: 85, at: "2027-02-01" }).action).toBe("kept");
    for (const id of [901, 902]) expect(row("prospects", id)).toMatchObject({ company: "Maple City Library", companyDomain: "maplecity.example" });
    // A website of their own that wasn't the company's stays.
    expect(row("prospects", 903)).toMatchObject({ company: "Maple City Library", companyDomain: "maple-foundation.example" });
    expect(row("contacts", 51)).toMatchObject({ companyName: "Maple City Library", companyDomain: "maplecity.example", email: "nora@maplestreet.example" });
  });

  it("a website another company has too renames nobody there; somebody linked to no company yet is found by it", async () => {
    Object.assign(row("accounts", 22), { domain: "harbor.example", normalizedDomain: "harbor.example" });
    rows("prospects").push({ id: 905, workspaceId: WS, firstName: "Omar", lastName: "Vale", company: "Harbor Trust", companyDomain: "harbor.example", accountId: 22 }, { id: 906, workspaceId: WS, firstName: "Ivy", lastName: "Moss", company: "Maple St.", companyDomain: "harbor.example", accountId: null });
    await caller().accounts.update({ id: 21, patch: { name: "Maple City Library", domain: "harbor.example" } });
    expect([905, 906, 901].map((id) => row("prospects", id).company)).toEqual(["Harbor Trust", "Maple City Library", "Maple City Library"]);
  });

  it("the old website's logo and verified mark go with it; a logo of its own stays, as does all of it when only the name changes", async () => {
    const was = { logoUrl: "https://icons.example/maplestreet.png", logoSourceType: "website_favicon", logoStatus: "available", brandVerifiedAt: new Date("2026-06-01") };
    Object.assign(row("accounts", 21), was);
    await caller().accounts.update({ id: 21, patch: { name: "Maple City Library", domain: "maplestreet.example" } });
    expect(row("accounts", 21)).toMatchObject(was);
    await caller().accounts.update({ id: 21, patch: { domain: "maplecity.example" } });
    expect(row("accounts", 21)).toMatchObject({ logoUrl: null, logoStatus: "unknown", brandVerifiedAt: null });
    Object.assign(row("accounts", 21), { logoUrl: "https://icons.example/own.png", logoSourceType: "manual_entry", logoStatus: "available" });
    await caller().accounts.update({ id: 21, patch: { domain: null } });
    expect(row("accounts", 21)).toMatchObject({ logoUrl: "https://icons.example/own.png", logoStatus: "available" });
  });

  it("a pinned brand follows what was typed, and a page of its own as website stays", async () => {
    Object.assign(row("accounts", 21), { websiteUrl: "https://library.city.example/maple", brandOverride: { name: "Maple Street Library", byUserId: BOSS, at: "2026-01-01" } });
    await caller().accounts.update({ id: 21, patch: { name: "Maple City Library", domain: "maplecity.example" } });
    expect(row("accounts", 21)).toMatchObject({ websiteUrl: "https://library.city.example/maple", brandOverride: { name: "Maple City Library", byUserId: REP } });
    expect(row("accounts", 21).brandOverride.domain).toBeUndefined();
    row("accounts", 21).brandOverride = { domain: "maplecity.example", byUserId: BOSS, at: "2026-01-01" };
    await caller().accounts.update({ id: 21, patch: { domain: null } });
    expect(row("accounts", 21).brandOverride.domain).toBeUndefined();
  });

  it("names the other company that has this website", async () => {
    expect(await caller().accounts.update({ id: 22, patch: { domain: "maplestreet.example" } })).toEqual({ ok: true, twin: { id: 21, name: "Maple Street Library" } });
    // Its own record isn't another company with that website.
    expect(await caller().accounts.update({ id: 22, patch: { domain: "harbortrust.example" } })).toEqual({ ok: true, twin: null });
    expect(await caller().accounts.update({ id: 22, patch: { domain: null } })).toEqual({ ok: true, twin: null });
    expect(row("accounts", 22)).toMatchObject({ domain: null, normalizedDomain: null, websiteUrl: null });
    expect(row("accounts", 22).fieldProvenance.domain).toBeUndefined();
    await expect(caller().accounts.update({ id: 22, patch: { domain: "not a site" } })).rejects.toThrow("That isn't a website.");
    expect(await caller().accounts.update({ id: 22, patch: { companyPhone: "555 0100", ownerUserId: BOSS } })).toEqual({ ok: true, twin: null });
    expect(row("accounts", 22)).toMatchObject({ companyPhone: "555 0100", ownerUserId: BOSS });
  });
});

describe("what the boxes say and send", () => {
  it("Enter never answers \"is it another one?\": only its button does", () => {
    const box = readFileSync(join(__dirname, "..", "client/src/components/usip/CompanyDialog.tsx"), "utf8");
    const ask = box.slice(box.indexOf("export function AlreadyHere"), box.indexOf("export function CompanyDialog"));
    expect(ask).toContain('<Button type="button" size="sm" variant="ghost"');
    expect(ask).not.toContain('type="submit"');
  });
  it("a company nobody has been in touch with isn't at risk, and nobody \"wrote last\"", () => {
    const h = relationshipHealth({ daysSinceTouch: null, touches60d: 0, meetingOrCall60d: false, theyWroteLast: false, openDealDaysInStage: null, proposal90d: false, hasNextStep: false });
    expect(h.parts.find((p) => p.key === "two_way")?.reason).toBe("Nothing from them yet");
    const card = readFileSync(join(__dirname, "..", "client/src/components/usip/RelationshipHealthCard.tsx"), "utf8");
    expect(card).toContain("const fresh = h.daysSinceTouch == null && !h.quiet;");
    expect(card).toContain("{fresh ? <p");
  });

  const company = { name: "Harbor Trust", domain: "harbor.example", industry: null, employeeCount: 40, ownerUserId: 9, description: "A bank" };
  it("a new company: only what was filled in", () => {
    expect(newCompanyInput(form({ name: " Cedar ", domain: "cedar.example", industry: " ", hqCity: "Salem" }))).toEqual({ name: "Cedar", domain: "cedar.example", hqCity: "Salem" });
  });
  it("an edited one: only what was changed, and a cleared field as cleared", () => {
    const same = { name: "Harbor Trust", domain: "harbor.example", industry: "", employeeCount: "40", ownerUserId: "9", description: "A bank" };
    expect(companyEditPatch(form(same), company)).toEqual({});
    expect(companyEditPatch(form({ ...same, description: "", employeeCount: "", industry: "Banking", ownerUserId: "" }), company)).toEqual({ description: null, employeeCount: null, industry: "Banking" });
    expect(companyEditPatch(form({ ...same, name: "", employeeCount: "55", ownerUserId: "1" }), company)).toEqual({ employeeCount: 55, ownerUserId: 1 });
  });
  it("a company typed is the one of that name, if there is exactly one that isn't archived", () => {
    const list = [{ id: 1, name: "Harbor Trust" }, { id: 2, name: "Cedar" }, { id: 3, name: "cedar" }, { id: 4, name: "Old Mill", archivedAt: new Date() }];
    expect(companyTyped(" harbor trust ", list)?.id).toBe(1);
    expect(companyTyped("Cedar", list)).toBeNull();
    expect(companyTyped("Old Mill", list)).toBeNull();
    expect(companyTyped("", list)).toBeNull();
  });
});
