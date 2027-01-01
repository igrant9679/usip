/**
 * A person whose company is edited belongs to the company it names now
 * (2027-01-01). Their page showed the new name and opened the old company,
 * whose own page still listed them, and a deal started with them went to it.
 * Through the real router against the SQL-evaluating fake; everybody is made up.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "e".repeat(64);
  return { db: null as any };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { MIGRATIONS } from "./_core/rawMigrations";
import { getCompanyContacts, linkedPeopleCounts } from "./services/company/profileService";
import { associateProspectToCompany } from "./services/company/associationService";
import { upsertPersonForContact } from "./services/personLink";
import { promoteProspectRow } from "./services/prospectPromotion";

const WS = 4;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const person = () => rows("prospects")[0];
const edit = (patch: Record<string, unknown>) => appRouter.createCaller({
  user: { id: 2, openId: "u2", name: "Ada Hill", email: "ada@us.example", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) } }, res: { clearCookie: () => {} },
} as unknown as TrpcContext).prospects.update({ id: 500, ...patch });
const at = async (accountId: number) => (await getCompanyContacts(WS, accountId)).map((p) => p.id);

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { [WS]: "rep" }, wsId: () => WS });
  rows("accounts").push(
    { id: 80, workspaceId: WS, name: "Westbrook Library", normalizedName: "westbrook library", domain: "westbrook.example", normalizedDomain: "westbrook.example", archivedAt: null },
    { id: 81, workspaceId: WS, name: "Elm Trust", normalizedName: "elm trust", domain: "elm.example", normalizedDomain: "elm.example", archivedAt: null },
  );
  rows("prospects").push({ id: 500, workspaceId: WS, firstName: "Nora", lastName: "Quill", email: null, title: "Director", company: "Westbrook Library", companyDomain: "westbrook.example", linkedContactId: null, accountId: 80 });
  rows("contact_account_links").push({ id: 1, workspaceId: WS, personType: "prospect", personId: 500, accountId: 80, relationshipType: "current_employer", sourceType: "discovery", isCurrent: true });
});

describe("a person's company, edited", () => {
  it("moves them to it, off the old company's page", async () => {
    await edit({ company: "Elm Trust" });
    expect(person()).toMatchObject({ company: "Elm Trust", accountId: 81 });
    expect([await at(80), await at(81)]).toEqual([[], [500]]);
    expect(Array.from(await linkedPeopleCounts(WS, [80, 81]))).toEqual([[81, 1]]);
    expect(rows("accounts")).toHaveLength(2);
  });

  it("with their contact, and nobody else's", async () => {
    rows("contacts").push({ id: 70, workspaceId: WS, accountId: 80, personProspectId: 500 }, { id: 71, workspaceId: WS, accountId: 80, personProspectId: null }, { id: 72, workspaceId: WS, accountId: null, personProspectId: 500 }, { id: 73, workspaceId: WS, accountId: 99, personProspectId: 500 });
    // The contact's own link would keep them on the old page in the person's place.
    for (const personId of [70, 71]) rows("contact_account_links").push({ id: personId, workspaceId: WS, personType: "contact", personId, accountId: 80, relationshipType: "crm_contact", sourceType: "prospect_promotion", isCurrent: true });
    await edit({ company: "Elm Trust" });
    expect(rows("contacts").map((c) => c.accountId)).toEqual([81, 80, 81, 99]);
    expect([await at(80), await at(81)]).toEqual([[71], [500]]);
  });

  it("the old web address goes with the old company, unless the new name speaks for it", async () => {
    rows("contacts").push({ id: 70, workspaceId: WS, accountId: 80, personProspectId: 500, companyDomain: "westbrook.example" });
    await edit({ company: "Elm Trust" });
    expect([person().companyDomain, rows("contacts")[0].companyDomain]).toEqual(["elm.example", "elm.example"]);
    // Approved in a campaign next, they stay where they were put.
    await associateProspectToCompany(person(), { sourceType: "are_approval" });
    expect(person().accountId).toBe(81);
    // A name put right beside the web address it belongs to.
    Object.assign(person(), { company: "Hall and Sons", companyDomain: "westbrook.example", accountId: 80 });
    await edit({ company: "Westbrook" });
    expect(person()).toMatchObject({ companyDomain: "westbrook.example", accountId: 80 });
  });

  it("and back again", async () => {
    await edit({ company: "Elm Trust", companyDomain: "elm.example" });
    await edit({ company: "Westbrook Library", companyDomain: "westbrook.example" });
    expect([person().accountId, await at(80), await at(81)]).toEqual([80, [500], []]);
    expect(rows("contact_account_links")).toHaveLength(2);
  });

  it("to one nobody has yet: it is made, without the old one's web address", async () => {
    await edit({ company: "Hall Gardens" });
    const made = rows("accounts").find((a) => a.name === "Hall Gardens");
    expect(made).toBeTruthy();
    expect(made.domain ?? null).toBeNull();
    expect(person().accountId).toBe(made.id);
    expect(await at(80)).toEqual([]);
  });

  it("not when only its spelling changes, or its name grew and the web address stands", async () => {
    await edit({ company: "WESTBROOK LIBRARY" });
    await edit({ company: "Westbrook Library Foundation" });
    expect([person().accountId, await at(80), rows("accounts").length]).toEqual([80, [500], 2]);
  });

  it("emptied: they are at no company", async () => {
    await edit({ company: "", companyDomain: "" });
    expect([person().accountId, await at(80)]).toEqual([null, []]);
  });

  it("at a company that was put away: an edit does not bring them back to it", async () => {
    Object.assign(rows("accounts")[0], { archivedAt: new Date() });
    await edit({ company: "Westbrook Libraries", companyDomain: null });
    expect(person().accountId).not.toBe(80);
  });

  it("an edit of something else leaves it alone, though the company was linked by hand", async () => {
    Object.assign(person(), { accountId: 81 });
    await edit({ title: "Head", company: "Westbrook Library" });
    expect(person().accountId).toBe(81);
  });
});

describe("everybody at a company is on its page, once", () => {
  const contact = (over: Record<string, unknown> = {}) => rows("contacts").push({ id: 70, workspaceId: WS, accountId: 81, firstName: "Omar", lastName: "Finch", email: "omar@elm.example", personProspectId: null, ...over });
  const shape = { id: 70, firstName: "Omar", lastName: "Finch", email: "omar@elm.example", linkedinUrl: null, phone: null, title: "Trustee", companyName: "Elm Trust", companyDomain: null };

  it("a contact added there is, as the person they become in People", async () => {
    contact();
    const made = await upsertPersonForContact(WS, shape);
    const people = await getCompanyContacts(WS, 81);
    expect(people).toMatchObject([{ kind: "prospect", id: made!.personId, linkedContactId: 70 }]);
    expect(rows("prospects").find((p) => p.id === made!.personId).accountId).toBe(81);
    // Known from the contact's side only: "Saved" stays a person's own decision.
    expect(rows("prospects").find((p) => p.id === made!.personId).linkedContactId ?? null).toBeNull();
  });

  it("but somebody who has a company keeps it", async () => {
    contact();
    Object.assign(person(), { email: "omar@elm.example" });
    expect(await upsertPersonForContact(WS, shape)).toMatchObject({ personId: 500, created: false });
    expect([person().accountId, await at(80), await at(81)]).toEqual([80, [500], []]);
  });

  it("somebody made a contact is, and not twice", async () => {
    Object.assign(person(), { accountId: null, email: "nora@westbrook.example" });
    rows("contact_account_links").length = 0;
    expect(await promoteProspectRow(WS, 500, { requireVerified: false })).toMatchObject({ promoted: true, accountId: 80 });
    expect(rows("contact_account_links").map((l) => l.personType).sort()).toEqual(["contact", "prospect"]);
    expect([await at(80), (await linkedPeopleCounts(WS, [80])).get(80)]).toEqual([[500], 1]);
    // Nor where only the contact names the person.
    Object.assign(person(), { linkedContactId: null });
    expect(rows("contacts").map((c) => c.personProspectId)).toEqual([500]);
    // What the table itself fills in, and this database doesn't.
    for (const l of rows("contact_account_links")) l.isCurrent ??= true;
    expect([await at(80), (await linkedPeopleCounts(WS, [80])).get(80)]).toEqual([[500], 1]);
  });

  it("a contact without a person stands for itself", async () => {
    contact();
    rows("contact_account_links").push({ id: 2, workspaceId: WS, personType: "contact", personId: 70, accountId: 81, relationshipType: "current_employer", sourceType: "lead_convert", isCurrent: true });
    expect(await getCompanyContacts(WS, 81)).toMatchObject([{ kind: "contact", id: 70 }]);
  });

  it("those missed before are added, and links to a company they left are past", () => {
    const m = MIGRATIONS.find((x) => x.name === "0489_everybody_on_their_company.sql")!;
    expect(m.statements).toHaveLength(3);
    // Only of one workspace, only where there is none yet: running it again adds nothing.
    expect(m.statements[0]).toContain("a.`workspaceId` = p.`workspaceId`");
    expect(m.statements[0]).toMatch(/WHERE l\.`id` IS NULL$/);
    for (const [s, type] of [[m.statements[1], "prospect"], [m.statements[2], "contact"]]) {
      expect(s).toContain(`SET l.\`is_current\` = 0 WHERE l.\`person_type\` = '${type}'`);
      expect(s).toMatch(/p\.`account_id` IS NOT NULL AND p\.`account_id` <> l\.`account_id`$/);
    }
  });
});
