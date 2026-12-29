/**
 * When a person's address changes, or stops being theirs, every copy of it
 * follows (owner, 2026-12-25: fix 5 of eight).
 *
 * A person can be a People row, a contact, a lead and a campaign's row, each
 * with its own copy of the address. Correcting one left the rest writing to
 * the wrong one; and someone LinkedIn showed at a new company kept their old
 * work address marked valid. Run through the real procedures and the real
 * enrichment against the SQL-evaluating fake; only the address checker and the
 * suppression of outside calls are stand-ins.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, reoon: "safe" };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./services/reoon", async (a) => ({
  ...(await a<typeof import("./services/reoon")>()),
  getReoonKey: async () => "k",
  reoonVerifySingle: async (email: string) => ({ email, status: h.reoon, is_safe_to_send: h.reoon === "safe", is_deliverable: h.reoon === "safe" }),
}));
// What else a LinkedIn read sets off has its own tests.
vi.mock("./services/linkedinEnrichment/jobChangeReengagement", async (a) => ({ ...(await a<typeof import("./services/linkedinEnrichment/jobChangeReengagement")>()), onJobChangeDetected: async () => {} }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { carryCorrectedAddress, retireOldWorkAddress, sameEmployer } from "./services/addressFollow";
import { applyEnrichment } from "./services/linkedinEnrichment/enrichmentService";
import { knownInvalidEmails, setAsidePeople } from "./services/personStanding";

const WS = 2;
const OLD = "ann@acme.example", NEW = "ann@newco.example";
const rows = (t: string) => h.db.rowsOf(t) as any[];
const row = (t: string, id: number) => rows(t).find((r) => r.id === id);
const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const caller = () => appRouter.createCaller({
  user: { id: 1, openId: "u", email: "a@lsi.example", name: "A", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS), host: "app.example" } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const emails = () => ({ person: row("prospects", 301).email, contact: row("contacts", 8).email, lead: row("leads", 70).email, campaign: row("prospect_queue", 1).email });

/** Ann, once in each place, all holding one address that was checked and passed. */
beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { [WS]: "admin" }, wsId: () => WS });
  h.reoon = "safe";
  rows("workspaces").push({ id: WS, name: "LSI", slug: "lsi", ownerUserId: 1, archivedAt: null, plan: "trial" });
  rows("workspace_settings").push({ workspaceId: WS, blockInvalidEmailsFromSequences: true });
  rows("prospects").push({
    id: 301, workspaceId: WS, firstName: "Ann", lastName: "Lee", email: OLD, company: "Acme Health", companyDomain: "acme.example",
    linkedinUrl: "https://www.linkedin.com/in/ann-lee", emailStatus: "valid", emailVerifiedAt: new Date(0), verificationStatus: "verified", linkedContactId: 8, linkedLeadId: 70,
    fieldProvenance: { email: { source: "quickenrich", confidence: 92, verification: "valid", at: "2026-01-01T00:00:00.000Z" } },
  });
  rows("contacts").push({ id: 8, workspaceId: WS, firstName: "Ann", lastName: "Lee", email: OLD, personProspectId: 301, emailVerificationStatus: "valid", emailVerifiedAt: new Date(0), customFields: null });
  rows("leads").push({ id: 70, workspaceId: WS, firstName: "Ann", lastName: "Lee", email: OLD, ownerUserId: 1, status: "new", customFields: null });
  rows("are_campaigns").push({ id: 7, workspaceId: WS, name: "Counties", status: "active", ownerUserId: 1, icpOverrides: {} });
  rows("prospect_queue").push({ id: 1, workspaceId: WS, campaignId: 7, personProspectId: 301, firstName: "Ann", lastName: "Lee", email: OLD, linkedinUrl: null, companyDomain: "acme.example", sequenceStatus: "approved" });
});

describe("an address corrected on one record", () => {
  it("on the contact: the person, the lead and the campaign follow, and the old check doesn't pass for the new address", async () => {
    await caller().contacts.update({ id: 8, patch: { email: NEW } });
    expect(emails()).toEqual({ person: NEW, contact: NEW, lead: NEW, campaign: NEW });
    expect(row("prospects", 301)).toMatchObject({ emailStatus: null, emailVerifiedAt: null, fieldProvenance: { email: { source: "user", confidence: 100 } } });
    expect(row("prospects", 301).fieldProvenance.email.verification).toBeUndefined();
    expect(row("contacts", 8).emailVerificationStatus).toBeNull();
  });

  it("someone whose last name nobody knows can still be corrected, but not left with no first name", async () => {
    await caller().prospects.update({ id: 301, lastName: "", email: NEW });
    expect(row("prospects", 301)).toMatchObject({ lastName: "", email: NEW });
    await expect(caller().prospects.update({ id: 301, firstName: "" })).rejects.toThrow();
  });

  it("on the person, and on the lead: the same", async () => {
    await caller().prospects.update({ id: 301, email: NEW });
    expect(emails()).toEqual({ person: NEW, contact: NEW, lead: NEW, campaign: NEW });
    expect(row("contacts", 8)).toMatchObject({ emailVerificationStatus: null, emailVerifiedAt: null });
    await caller().leads.update({ id: 70, patch: { email: "ann.lee@newco.example" } } as any);
    expect(new Set(Object.values(emails()))).toEqual(new Set(["ann.lee@newco.example"]));
  });

  it("a contact and a lead noted as having left are back in use at the new address", async () => {
    row("contacts", 8).customFields = { departed: true, tier: "A" };
    row("leads", 70).customFields = { departed: true };
    await caller().prospects.update({ id: 301, email: NEW });
    expect(row("contacts", 8).customFields).toEqual({ departed: false, tier: "A" });
    expect(row("leads", 70).customFields).toEqual({ departed: false });
    row("leads", 70).customFields = { departed: true };
    await caller().leads.update({ id: 70, patch: { email: OLD } } as any);
    expect(row("leads", 70).customFields).toEqual({ departed: false });
  });

  it("a record with another address of its own keeps it, and so does a finished campaign row and another workspace", async () => {
    row("leads", 70).email = "ann@home.example";
    row("prospect_queue", 1).sequenceStatus = "completed";
    rows("contacts").push({ id: 9, workspaceId: 4, email: OLD, personProspectId: 301, customFields: null });
    await caller().contacts.update({ id: 8, patch: { email: NEW } });
    expect(emails()).toEqual({ person: NEW, contact: NEW, lead: "ann@home.example", campaign: OLD });
    expect(row("contacts", 9).email).toBe(OLD);
    row("contacts", 8).email = OLD;
    expect(await carryCorrectedAddress(h.db, WS, { on: { personId: 301 }, from: OLD, to: NEW, actorUserId: 1 })).toEqual({ people: 0, contacts: 1, leads: 0, campaigns: 0 });
  });

  it("matches the old address whatever its case, and any other edit or a blank carries nothing", async () => {
    row("prospects", 301).email = "Ann@Acme.example";
    await caller().contacts.update({ id: 8, patch: { title: "CFO" } });
    expect(row("prospects", 301).email).toBe("Ann@Acme.example");
    await caller().contacts.update({ id: 8, patch: { email: NEW } });
    expect(row("prospects", 301).email).toBe(NEW);
    await caller().prospects.update({ id: 301, email: null });
    expect(emails()).toMatchObject({ person: null, contact: NEW, lead: NEW });
  });

  it("a campaign doesn't take it for someone who opted out, nor for a second copy of someone it is already writing to", async () => {
    rows("email_suppressions").push({ id: 1, workspaceId: WS, email: OLD, reason: "unsubscribe", prospectId: null });
    await caller().contacts.update({ id: 8, patch: { email: NEW } });
    expect(emails()).toMatchObject({ person: NEW, campaign: OLD });
    rows("email_suppressions").length = 0;
    rows("prospect_queue").push({ id: 2, workspaceId: WS, campaignId: 6, email: "ann2@newco.example", sequenceStatus: "enrolled" });
    row("contacts", 8).email = OLD; row("prospects", 301).email = OLD;
    await caller().contacts.update({ id: 8, patch: { email: "ann2@newco.example" } });
    expect(row("prospect_queue", 1).email).toBe(OLD);
  });

  it("replaced and checked in one go: the contact gets the answer with the address", async () => {
    expect(await caller().prospects.verifyEmail({ prospectId: 301, email: NEW })).toMatchObject({ replaced: true, status: "valid" });
    expect(emails()).toEqual({ person: NEW, contact: NEW, lead: NEW, campaign: NEW });
    expect(row("contacts", 8)).toMatchObject({ emailVerificationStatus: "valid" });
    expect(row("contacts", 8).emailVerifiedAt).toEqual(row("prospects", 301).emailVerifiedAt);
  });
});

const change = (fieldName: string, oldValue: string | null, newValue: string | null, over = {}) =>
  ({ fieldName, changeType: "company_changed", priority: "high", label: "Company changed", oldValue, newValue, ...over }) as any;
const moved = (over = {}) => [change("current_company_name", "Acme Health", "Newco Partners", over), change("current_company_domain", "acme.example", "newco.example", over)];
const aside = async () => {
  const s = await setAsidePeople(h.db, WS, { contactIds: [8], leadIds: [70], prospectIds: [301] });
  return { contact: s.contactIds.has(8), lead: s.leadIds.has(70), person: s.prospectIds.has(301) };
};

describe("a move to another company", () => {
  it("sets the old work address aside on every record, and says so on the person", async () => {
    expect(await aside()).toEqual({ contact: false, lead: false, person: false });
    expect(await retireOldWorkAddress(h.db, WS, 301, moved())).toBe(true);
    expect(row("prospects", 301)).toMatchObject({ email: OLD, emailStatus: "invalid", fieldProvenance: { email: { confidence: 0, verification: "invalid", leftCompany: "Acme Health" } } });
    expect(row("contacts", 8)).toMatchObject({ email: OLD, emailVerificationStatus: "invalid", customFields: { departed: true } });
    expect(await aside()).toEqual({ contact: true, lead: true, person: true });
    expect(Array.from(await knownInvalidEmails(h.db, WS, [OLD]))).toEqual([OLD]);
    expect(rows("activities")[0]).toMatchObject({ relatedType: "prospect", relatedId: 301, subject: "Old work address set aside", body: expect.stringContaining("from Acme Health to Newco Partners") });
  });

  it("is known from the company on file, or from the name itself, when LinkedIn gives no web address", async () => {
    const byName = () => [change("current_company_name", "Acme Health", "Newco Partners")];
    row("prospects", 301).email = "ann@ah-systems.example";
    expect(await retireOldWorkAddress(h.db, WS, 301, byName())).toBe(false);
    rows("accounts").push({ id: 1, workspaceId: WS, name: "Acme Health", normalizedName: "acme health", domain: "ah-systems.example" });
    expect(await retireOldWorkAddress(h.db, WS, 301, byName())).toBe(true);
    Object.assign(row("prospects", 301), { email: "ann@acmehealth.com", emailStatus: "valid" });
    expect(await retireOldWorkAddress(h.db, WS, 301, byName())).toBe(true);
  });

  it("leaves alone an address that is not plainly the old company's, and one they may still use", async () => {
    const untouched = async (changes: any[]) => {
      expect(await retireOldWorkAddress(h.db, WS, 301, changes)).toBe(false);
      expect(row("prospects", 301).emailStatus).toBe("valid");
    };
    for (const email of ["ann@gmail.com", NEW, "ann@elsewhere.example"]) {
      row("prospects", 301).email = email;
      await untouched(moved());
    }
    row("prospects", 301).email = OLD;
    await untouched(moved({ firstObservation: true })); // the first look at a profile is not a move
    await untouched([change("current_company_name", "Acme Health", "Acme Health Partners, Inc."), moved()[1]]);
    await untouched([change("current_company_name", "Acme Health", null)]);
    // The same company under a longer name, known only from the company on file.
    rows("accounts").push({ id: 1, workspaceId: WS, name: "Acme Health", normalizedName: "acme health", domain: "ah-systems.example" });
    row("prospects", 301).email = "ann@ah-systems.example";
    await untouched([change("current_company_name", "Acme Health", "Acme Health Partners, Inc.")]);
    row("prospects", 301).email = OLD;
    await untouched([{ ...change("current_title", "CFO", "CEO"), changeType: "title_changed" }]);
    rows("prospect_linkedin_enrichments").push({ id: 1, workspaceId: WS, prospectId: 301, experienceHistoryJson: [{ company: "Newco Partners", current: true }, { company: "Acme Health", current: true }] });
    await untouched(moved());
    rows("prospect_linkedin_enrichments")[0].experienceHistoryJson[1].current = false;
    expect(await retireOldWorkAddress(h.db, WS, 301, moved())).toBe(true);
  });

  it("touches no linked record that has another address", async () => {
    row("contacts", 8).email = NEW; row("leads", 70).email = "ann@home.example";
    await retireOldWorkAddress(h.db, WS, 301, moved());
    expect(row("contacts", 8)).toMatchObject({ emailVerificationStatus: "valid", customFields: null });
    expect(await aside()).toMatchObject({ contact: false, person: true });
    expect(row("leads", 70).customFields).toBeNull();
  });

  it("a new address puts them back in use; so does verifying the old one, but only if it passes", async () => {
    await retireOldWorkAddress(h.db, WS, 301, moved());
    h.reoon = "catch_all";
    await caller().prospects.verifyEmail({ prospectId: 301 });
    expect(await aside()).toEqual({ contact: true, lead: true, person: true });
    h.reoon = "safe";
    await caller().prospects.verifyEmail({ prospectId: 301 });
    expect(await aside()).toEqual({ contact: false, lead: false, person: false });
    expect(row("contacts", 8).emailVerificationStatus).toBe("valid");

    await retireOldWorkAddress(h.db, WS, 301, moved());
    await caller().prospects.update({ id: 301, email: NEW });
    expect(await aside()).toEqual({ contact: false, lead: false, person: false });
    expect(row("prospects", 301).fieldProvenance.email.leftCompany).toBeUndefined();
  });

  it("someone who said they had left stays left when the old address passes a check", async () => {
    row("contacts", 8).customFields = { departed: true, departedSource: "reply" };
    row("prospects", 301).fieldProvenance = { email: { source: "quickenrich", confidence: 0, leftCompany: "Acme Health" } };
    await caller().prospects.verifyEmail({ prospectId: 301 });
    expect(row("contacts", 8).customFields.departed).toBe(true);
  });

  it("knows one company under two spellings", () => {
    expect([sameEmployer("Acme", "Acme, Inc."), sameEmployer("Acme Health", "Acme Health Partners"), sameEmployer("Acme Health", "Newco Partners"), sameEmployer("Art", "Smart Systems")]).toEqual([true, true, false, false]);
  });
});

describe("reading a LinkedIn profile again", () => {
  const profile = (company: string, domain: string) => ({
    provider: "unipile", profileUrl: "https://www.linkedin.com/in/ann-lee", identifier: "ann-lee", publicId: "ann-lee", fullName: "Ann Lee", firstName: "Ann", lastName: "Lee",
    headline: `CFO at ${company}`, location: null, profileImageUrl: null, currentTitle: "CFO", currentCompanyName: company, currentCompanyLinkedinUrl: null, currentCompanyDomain: domain,
    currentCompanyStartDate: null, experience: [{ company, title: "CFO", current: true, start: null, end: null }], education: [], skills: [], summaryAbout: null, industry: null, languages: [], connectionDegree: null,
  }) as any;
  const look = (company: string, domain: string) => applyEnrichment({ workspaceId: WS, prospectId: 301, profile: profile(company, domain), matchStatus: "exact_match", imageAllowed: false });

  it("the move is acted on before the read returns", async () => {
    await look("Acme Health", "acme.example");
    expect(row("prospects", 301).emailStatus).toBe("valid");
    await look("Newco Partners", "newco.example");
    expect(row("prospects", 301)).toMatchObject({ email: OLD, emailStatus: "invalid" });
  });

  it("a full look-up carries on from what the profile changed", () => {
    const pass = read("server/services/enrichment/comprehensivePass.ts");
    const applied = pass.slice(pass.indexOf("await applyEnrichment({"), pass.indexOf('phases.linkedinRetrieve = retrieve.profile.profileImageUrl'));
    expect(applied).toContain("p = (await load()) ?? p;");
  });
});
