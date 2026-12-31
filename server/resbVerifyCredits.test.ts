/**
 * Verify People from the screen, and the credits card (audit 2026-10-20,
 * batch RESB: F39, F10). Against the real routers, the real job runner and
 * the SQL fake; Reoon is mocked and never called.
 *
 *   F39  a People selection is verified by one background job that runs each
 *        person through prospects.verifyEmail; people with no address are left
 *        out; the shared key's allowance is checked first; a second click gets
 *        the running job; the Data health "valid" count moves
 *   F10  dataHealth.credits: the Reoon balance on the workspace's own key, the
 *        allowance (never the platform's balance) on the shared key, a failed
 *        balance read said as such, QuickEnrich emails this month, LinkedIn
 *        lookups left today
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => ({
  db: null as any,
  reoonKey: "",
  verified: [] as string[],
  balance: null as null | (() => Promise<any>),
  balanceCalls: 0,
  accounts: [] as any[],
}));
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./services/enrichment/fieldHistory", async (a) => ({ ...(await a<typeof import("./services/enrichment/fieldHistory")>()), recordFieldHistory: async () => {} }));
vi.mock("./services/reoon", async (a) => ({
  ...(await a<typeof import("./services/reoon")>()),
  getReoonKey: async () => h.reoonKey,
  reoonVerifySingle: async (email: string) => { h.verified.push(email); return { status: email.startsWith("bad") ? "invalid" : email.startsWith("huh") ? "unknown" : "safe" }; },
  reoonCheckBalance: async () => { h.balanceCalls++; return h.balance!(); },
}));
vi.mock("./services/linkedinLookup", async (a) => ({ ...(await a<typeof import("./services/linkedinLookup")>()), listUsableAccounts: async () => h.accounts }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { tickJobs, __resetJobRunnerForTests } from "./services/jobs/runner";
import { PEOPLE_VERIFY_JOB } from "./services/peopleVerify";
import { shareVerdict } from "./services/addressFollow";
import { spendDay } from "./services/spend";

const WS = 2;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const row = (t: string, id: number) => rows(t).find((r) => r.id === id);
const user = { id: 1, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() };
const caller = () => appRouter.createCaller({
  user,
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);
let role = "manager";
const person = (id: number, email: string | null) => rows("prospects").push({
  id, workspaceId: WS, firstName: `P${id}`, lastName: "X", email, emailStatus: null, fieldProvenance: {}, verificationStatus: "verified",
});

beforeEach(() => {
  role = "manager";
  h.db = makeSqlFakeDb({ roles: new Proxy({}, { get: () => role }) as Record<number, string>, wsId: () => WS });
  h.reoonKey = "own-key";
  h.verified = [];
  h.balance = async () => ({ api_status: "success", remaining_daily_credits: 420, remaining_instant_credits: 1500, status: "ok" });
  h.balanceCalls = 0;
  h.accounts = [];
  delete process.env.REOON_API_KEY;
  __resetJobRunnerForTests();
  rows("workspaces").push({ id: WS, name: "LSI", slug: "lsi", ownerUserId: 1, archivedAt: null, plan: "trial" });
  rows("users").push({ ...user });
});

describe("verify People from the screen (F39)", () => {
  it("queues one job of the people with an address and runs each through verifyEmail, writing the column Data health counts", async () => {
    person(1, "ann@acme.example"); person(2, null); person(3, "bad@acme.example");
    const r = await caller().prospects.verifyEmailBulk({ ids: [1, 2, 3] });
    expect(r).toMatchObject({ queued: 2, noEmail: 1, existing: false });
    expect(rows("bulk_jobs")[0]).toMatchObject({ kind: PEOPLE_VERIFY_JOB, total: 2, status: "queued" });
    expect(h.verified).toHaveLength(0);

    // A second click while it is queued gets the same job.
    const again = await caller().prospects.verifyEmailBulk({ ids: [1, 3] });
    expect(again).toMatchObject({ jobId: r.jobId, existing: true });
    expect(rows("bulk_jobs")).toHaveLength(1);

    await tickJobs(5_000);
    expect(h.verified.sort()).toEqual(["ann@acme.example", "bad@acme.example"]);
    expect(row("prospects", 1).emailStatus).toBe("valid");
    expect(row("prospects", 3).emailStatus).toBe("invalid");
    expect(row("prospects", 2).emailStatus).toBeNull();

    const job = await caller().prospects.verifyJob({ jobId: r.jobId });
    expect(job).toMatchObject({ status: "done", done: 2, total: 2, failed: 0 });

    // Data health counts exactly this column on People (dataHealth.getMetrics).
    const dh = readFileSync(join(__dirname, "routers/dataHealth.ts"), "utf8");
    expect(dh).toContain("verifiedValid: sql<number>`SUM(CASE WHEN ${prospects.emailStatus} = 'valid' THEN 1 ELSE 0 END)`");
  });

  it("an address several people hold is checked once, and each of them gets the verdict", async () => {
    person(1, "ann@acme.example"); person(2, "Ann@acme.example"); person(3, "bad@acme.example"); person(4, null); person(5, "ann@acme.example"); person(6, "ann@acme.example"); person(7, "ann@acme.example.org");
    Object.assign(row("prospects", 5), { workspaceId: 3 });
    // Not chosen, and with a history of its own.
    Object.assign(row("prospects", 6), { emailStatus: "risky", fieldProvenance: { email: { source: "csv", confidence: 20 }, title: { source: "csv" } } });
    // The database compares addresses without regard to case; the fake doesn't.
    row("prospects", 2).email = "ann@acme.example";
    expect(await caller().prospects.verifyEmailBulk({ ids: [1, 2, 3, 4] })).toMatchObject({ queued: 2, noEmail: 1, left: 0 });
    await tickJobs(5_000);
    expect(h.verified.sort()).toEqual(["ann@acme.example", "bad@acme.example"]);
    expect([1, 2, 3, 5, 6, 7].map((id) => row("prospects", id).emailStatus)).toEqual(["valid", "valid", "invalid", null, "valid", null]);
    expect(row("prospects", 2).emailVerifiedAt).toEqual(row("prospects", 1).emailVerifiedAt);
    // Whose rows were written, for the audit entry: nobody of another workspace.
    expect(await shareVerdict(h.db, WS, { id: 1, email: "ann@acme.example" }, { status: "valid", at: new Date() })).toEqual([2, 6]);
    expect(row("prospects", 6).fieldProvenance).toMatchObject({ email: { source: "csv", verification: "valid" }, title: { source: "csv" } });
  });

  it("a check that settles nothing takes no verdict from the others, and somebody who left stays set aside", async () => {
    person(1, "huh@acme.example"); person(2, "huh@acme.example"); person(3, "huh@acme.example");
    row("prospects", 2).emailStatus = "valid";
    await caller().prospects.verifyEmail({ prospectId: 1 });
    expect([1, 2, 3].map((id) => row("prospects", id).emailStatus)).toEqual(["unknown", "valid", "unknown"]);
    person(4, "ann@acme.example"); person(5, "ann@acme.example");
    const gone = { emailStatus: "invalid", fieldProvenance: { email: { source: "csv", confidence: 0, leftCompany: "Acme" } } };
    Object.assign(row("prospects", 5), structuredClone(gone));
    await caller().prospects.verifyEmail({ prospectId: 4 });
    expect(row("prospects", 4).emailStatus).toBe("valid");
    expect(row("prospects", 5)).toMatchObject(gone);
    // Verified themselves, they are back.
    await caller().prospects.verifyEmail({ prospectId: 5 });
    expect(row("prospects", 5).emailStatus).toBe("valid");
    expect(row("prospects", 5).fieldProvenance.email.leftCompany).toBeUndefined();
  });

  it("is a manager's, needs someone with an address, and stays inside the shared key's allowance", async () => {
    person(1, "ann@acme.example"); person(2, "bo@acme.example"); person(3, null);
    role = "rep";
    await expect(caller().prospects.verifyEmailBulk({ ids: [1] })).rejects.toMatchObject({ code: "FORBIDDEN" });
    role = "manager";
    await expect(caller().prospects.verifyEmailBulk({ ids: [3] })).rejects.toMatchObject({ code: "BAD_REQUEST" });

    h.reoonKey = "shared-key";
    process.env.REOON_API_KEY = "shared-key";
    rows("workspace_settings").push({ workspaceId: WS, sharedReoonKey: true, sharedReoonDailyCap: 10 });
    rows("spend_ledger").push({ id: 1, workspaceId: WS, day: spendDay(), vendor: "reoon", meter: "daily_credits", model: "", keySource: "shared", feature: "x", quantity: 9, calls: 9 });
    await expect(caller().prospects.verifyEmailBulk({ ids: [1, 2] })).rejects.toThrow(/room for 1 more/);
    expect(rows("bulk_jobs")).toHaveLength(0);

    h.reoonKey = "";
    await expect(caller().prospects.verifyEmailBulk({ ids: [1] })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
  });

  describe("more people than one run takes", () => {
    const many = (from: number, to: number, over: Record<string, unknown> = {}) => { for (let id = from; id <= to; id++) { person(id, `p${id}@acme.example`); Object.assign(row("prospects", id), over); } };
    const score = (id: number, n: number, over: Record<string, unknown> = {}) => rows("score_results").push({ id: rows("score_results").length + 1, workspaceId: WS, scoreModelId: 7, objectType: "person", objectId: id, normalizedScore: String(n), isDisqualified: false, ...over });
    const all = () => rows("prospects").map((p) => p.id);
    const taken = () => rows("bulk_jobs").at(-1).payload.prospectIds as number[];
    beforeEach(() => { rows("score_models").push({ id: 7, workspaceId: WS, objectType: "person", isPrimary: true, status: "active" }); });

    it("the best fits nobody has checked go first, then the others, and the oldest checks last", async () => {
      many(1, 190); // no score
      many(191, 196, { emailStatus: "valid", emailVerifiedAt: new Date("2026-12-01T00:00:00Z") });
      many(197, 199, { emailStatus: "invalid", emailVerifiedAt: new Date("2026-06-01T00:00:00Z") });
      many(200, 202, { emailStatus: "unknown", emailVerifiedAt: new Date("2026-11-01T00:00:00Z") });
      many(203, 205, { emailStatus: "unknown" });
      person(206, null);
      score(204, 40); score(205, 90); score(203, 95, { isDisqualified: true }); score(202, 99); score(5, 0); score(191, 100);
      // Not by these rules: another workspace's, and a set since replaced.
      rows("score_models").push({ id: 8, workspaceId: WS, objectType: "person", isPrimary: false, status: "archived" });
      score(9, 99, { workspaceId: 3 }); score(10, 99, { scoreModelId: 8 });
      const r = await caller().prospects.verifyEmailBulk({ ids: all() });
      expect(r).toMatchObject({ queued: 200, left: 5, noEmail: 1, existing: false });
      const got = taken();
      expect(got.slice(0, 4)).toEqual([205, 204, 5, 1]);
      expect(got.slice(192, 200)).toEqual([203, 202, 200, 201, 197, 198, 199, 191]);
    });

    it("pressed again, it goes on with the rest and never takes anybody twice", async () => {
      many(1, 450);
      const first = await caller().prospects.verifyEmailBulk({ ids: all() });
      const a = taken();
      const second = await caller().prospects.verifyEmailBulk({ ids: all() });
      const b = taken();
      const third = await caller().prospects.verifyEmailBulk({ ids: all() });
      const c = taken();
      expect([first, second, third].map((r) => [r.queued, r.left])).toEqual([[200, 250], [200, 50], [50, 0]]);
      expect(new Set([...a, ...b, ...c]).size).toBe(450);
      await expect(caller().prospects.verifyEmailBulk({ ids: all() })).rejects.toThrow(/being verified already/);
      expect(rows("bulk_jobs")).toHaveLength(3);
    });

    it("somebody a finished run had can be verified again", async () => {
      many(1, 201);
      await caller().prospects.verifyEmailBulk({ ids: all() });
      rows("bulk_jobs")[0].status = "done";
      expect(await caller().prospects.verifyEmailBulk({ ids: all() })).toMatchObject({ queued: 200, left: 1 });
    });

    it("exactly 200 are all taken, as before", async () => {
      many(1, 200);
      expect(await caller().prospects.verifyEmailBulk({ ids: all() })).toMatchObject({ queued: 200, left: 0 });
      expect(await caller().prospects.verifyEmailBulk({ ids: all() })).toMatchObject({ existing: true });
    });

    it("takes no more than the shared key's allowance has room for, and none when it is used up", async () => {
      many(1, 201);
      h.reoonKey = "shared-key";
      process.env.REOON_API_KEY = "shared-key";
      rows("workspace_settings").push({ workspaceId: WS, sharedReoonKey: true, sharedReoonDailyCap: 30 });
      const used = { id: 1, workspaceId: WS, day: spendDay(), vendor: "reoon", meter: "daily_credits", model: "", keySource: "shared", feature: "x", quantity: 9, calls: 9 };
      rows("spend_ledger").push(used);
      expect(await caller().prospects.verifyEmailBulk({ ids: all() })).toMatchObject({ queued: 21, left: 180 });
      used.quantity = 30;
      await expect(caller().prospects.verifyEmailBulk({ ids: all() })).rejects.toThrow(/used today's allowance/);
      expect(rows("bulk_jobs")).toHaveLength(1);
    });

    it("everyone matching the filters is taken in turn too, and is still a manager's", async () => {
      many(1, 203);
      score(203, 80);
      expect(await caller().prospects.bulkByFilter({ action: "verify", filter: { emailStatus: "unknown" }, expectedTotal: 203 })).toMatchObject({ verify: true, queued: 200, left: 3, total: 203 });
      expect(taken()[0]).toBe(203);
      role = "rep";
      await expect(caller().prospects.bulkByFilter({ action: "verify", filter: { emailStatus: "unknown" }, expectedTotal: 203 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    });
  });

  it("someone removed from the workspace since does not keep verifying in it", async () => {
    person(1, "ann@acme.example");
    const r = await caller().prospects.verifyEmailBulk({ ids: [1] });
    role = "rep";
    await tickJobs(5_000);
    expect(h.verified).toHaveLength(0);
    const job = await caller().prospects.verifyJob({ jobId: r.jobId });
    expect(job.failed).toBe(1);
  });
});

describe("the credits card (F10)", () => {
  it("shows the Reoon balance on the workspace's own key, QuickEnrich's month and LinkedIn's day", async () => {
    h.accounts = [{ unipileAccountId: "a", remainingToday: 64 }];
    const first = `${spendDay().slice(0, 8)}01`;
    rows("spend_ledger").push(
      { id: 1, workspaceId: WS, day: first, vendor: "quickenrich", meter: "email_hits", model: "", keySource: "workspace", feature: "a", quantity: 30, calls: 30 },
      { id: 2, workspaceId: WS, day: spendDay(), vendor: "quickenrich", meter: "email_hits", model: "", keySource: "workspace", feature: "b", quantity: 5, calls: 5 },
      { id: 3, workspaceId: 4, day: spendDay(), vendor: "quickenrich", meter: "email_hits", model: "", keySource: "workspace", feature: "b", quantity: 99, calls: 1 },
    );
    const c = await caller().dataHealth.credits();
    expect(c.reoon).toMatchObject({ configured: true, keySource: "workspace", balance: { daily: 420, instant: 1500 }, error: null });
    expect(c.quickenrich.emailsThisMonth).toBe(35);
    expect(c.linkedin).toEqual({ accounts: 1, left: 64, cap: 100 });
  });

  it("on the shared key it shows today's allowance and never asks for the platform's balance", async () => {
    h.reoonKey = "shared-key";
    process.env.REOON_API_KEY = "shared-key";
    rows("workspace_settings").push({ workspaceId: WS, sharedReoonKey: true, sharedReoonDailyCap: 500 });
    rows("spend_ledger").push({ id: 1, workspaceId: WS, day: spendDay(), vendor: "reoon", meter: "daily_credits", model: "", keySource: "shared", feature: "x", quantity: 120, calls: 120 });
    const c = await caller().dataHealth.credits();
    expect(c.reoon).toMatchObject({ keySource: "shared", balance: null, allowance: { used: 120, cap: 500 } });
    expect(h.balanceCalls).toBe(0);
  });

  it("a balance that cannot be read is said, not shown as zero; no key says no key", async () => {
    h.balance = async () => { throw new Error("Reoon balance error: 503"); };
    let c = await caller().dataHealth.credits();
    expect(c.reoon.balance).toBeNull();
    expect(c.reoon.error).toContain("503");
    h.reoonKey = "";
    c = await caller().dataHealth.credits();
    expect(c.reoon).toMatchObject({ configured: false, balance: null });
  });
});
