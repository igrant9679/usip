/**
 * An import says what happens to the people without an email (2027-01-01).
 *
 * Found by importing three people into an empty workspace. The one with no
 * address was refused, since a CRM contact needs one, and the check step said
 * of the same row that it "will import even if already present" and that it
 * had no company, which it had. Nothing said that People takes it as it is.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => ({ db: null as any, wsId: 4 }));
vi.mock("./db", async (importActual) => ({
  ...(await importActual<typeof import("./db")>()),
  getDb: async () => h.db,
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";

const caller = () => appRouter.createCaller({
  user: { id: 1, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(h.wsId) } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);

beforeEach(() => { h.db = makeSqlFakeDb({ roles: { 4: "admin" }, wsId: () => h.wsId }); });

const file = {
  csvText: "First,Last,Email,Company\nAda,Marsh,ada@example.com,Riverside Library\nCleo,Tran,,Lakeside Museum\n",
  filename: "f.csv",
  fieldMapping: { First: "firstName", Last: "lastName", Email: "email", Company: "company" },
};

describe("someone with no email address", () => {
  it("as a CRM contact: refused, and not counted among those who come in", async () => {
    const r = await caller().imports.validateRows({ ...file, destination: "contacts" });
    expect(r.errorRows).toEqual([{ rowIndex: 2, reason: "Missing Email" }]);
    expect(r).toMatchObject({ importCount: 1, noEmailCount: 0, unmatchableCount: 0 });
  });

  it("into People: comes in, and is said not to be checked for duplicates", async () => {
    const r = await caller().imports.validateRows({ ...file, destination: "prospects" });
    expect(r).toMatchObject({ importCount: 2, errorCount: 0, noEmailCount: 1, unmatchableCount: 0 });
    const done = await caller().imports.commit({ ...file, destination: "prospects" });
    expect(done).toMatchObject({ importedRows: 2, noEmailCount: 1 });
    expect((await caller().imports.commit({ ...file, destination: "contacts" })).noEmailCount).toBe(0);
  });
});

describe("the check step", () => {
  const page = readFileSync("client/src/pages/usip/ImportContacts.tsx", "utf8").replace(/\r\n/g, "\n");

  it("offers People where an address is all that's missing, and checks the file again for it", () => {
    expect(page).toContain('destination === "contacts" ? errorRows.filter((r) => r.reason === "Missing Email").length : 0');
    expect(page).toContain('onClick={() => { setDestination("prospects"); void handleValidate({ destination: "prospects" }); }}');
    expect(page).toContain("destination: override?.destination ?? destination,");
  });

  it("says what People is, not that a sweep which may be off cleans it first", () => {
    expect(page).not.toMatch(/cleaned by the sweeper|"Prospects"|for Prospects/);
  });
});
