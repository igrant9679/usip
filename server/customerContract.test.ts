/**
 * A customer by hand, and a contract put right (2027-01-01). Only a won deal
 * made a customer, with the deal's amount and a year from that day, and the
 * one way to correct either was to record a renewal that never was.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "a".repeat(64);
  return { db: null as any, audits: [] as any[], asked: [] as string[], answer: null as string | null };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async (x: unknown) => { h.audits.push(x); } }));

vi.mock("./_core/llm", async (a) => ({
  ...(await a<typeof import("./_core/llm")>()),
  invokeLLM: async (x: any) => {
    h.asked.push(x.messages.map((m: any) => m.content).join("\n"));
    if (h.answer == null) throw new Error("provider down");
    return { choices: [{ message: { content: h.answer } }] };
  },
}));

import { calcHealth, healthShown, isUnscored } from "@shared/customerHealth";
import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { _clearWorkspaceTimezoneCache } from "./services/workspaceTimezone";
import { ensureCustomerForWonOpp } from "./services/wonToCustomer";
import { contractPatch, newCustomerInput } from "../client/src/lib/customerContract";

const WS = 2, ME = 1, GONE = 3;
const src = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];
const caller = () => appRouter.createCaller({
  user: { id: ME, openId: "u1", email: "u1@example.com", name: "U1", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const day = (v: unknown) => (v ? new Date(v as string).toISOString() : v);
const form = (o: Record<string, string>) => ({ get: (k: string) => o[k] ?? null });

beforeEach(() => {
  h.db = makeSqlFakeDb({ realMembers: true });
  h.audits = [];
  h.asked = [];
  h.answer = null;
  _clearWorkspaceTimezoneCache();
  rows("workspaces").push({ id: WS, name: "W", slug: "w", ownerUserId: ME, archivedAt: null, plan: "trial" });
  rows("workspace_settings").push({ id: 1, workspaceId: WS, timezone: "America/New_York" });
  rows("workspace_members").push(
    { id: 1, workspaceId: WS, userId: ME, role: "rep", deactivatedAt: null, inviteToken: null, lastActiveAt: new Date() },
    { id: 2, workspaceId: WS, userId: GONE, role: "rep", deactivatedAt: new Date(), inviteToken: null, lastActiveAt: new Date() },
  );
  rows("accounts").push(
    { id: 11, workspaceId: WS, name: "Maple Street Library", archivedAt: null },
    { id: 12, workspaceId: WS, name: "Harbor Trust", archivedAt: null },
    { id: 13, workspaceId: WS, name: "Old Mill", archivedAt: new Date() },
    { id: 99, workspaceId: 9, name: "Foreign", archivedAt: null },
  );
  rows("customers").push({
    id: 1, workspaceId: WS, accountId: 11, arr: "18500.00", contractStart: new Date("2026-06-01T12:00:00Z"), contractEnd: new Date("2030-06-01T12:00:00Z"), cmUserId: GONE,
    healthScore: 50, healthTier: "watch", usageScore: 50, engagementScore: 50, supportScore: 50, npsScore: 0, renewalStage: "early", churnedAt: null, churnReason: null,
  });
});

describe("a customer without a deal", () => {
  it("is added with its amount, days and who looks after it", async () => {
    const r = await caller().cs.add({ accountId: 12, arr: 9600, contractStart: "2026-03-01", contractEnd: "2030-03-01", cmUserId: ME });
    expect(r).toMatchObject({ name: "Harbor Trust", existed: false });
    const c = rows("customers").find((x) => x.accountId === 12);
    expect(c).toMatchObject({ id: r.id, workspaceId: WS, arr: "9600", cmUserId: ME, renewalStage: "early" });
    expect([day(c.contractStart), day(c.contractEnd)]).toEqual(["2026-03-01T12:00:00.000Z", "2030-03-01T12:00:00.000Z"]);
    expect(rows("contract_amendments")).toEqual([]);
    expect(h.audits).toEqual([expect.objectContaining({ action: "create", entityType: "customer", entityId: r.id })]);
  });
  it("a contract over already is past due, one without an end is not", async () => {
    await caller().cs.add({ accountId: 12, arr: 0, contractEnd: "2026-02-01" });
    expect(rows("customers").find((x) => x.accountId === 12)).toMatchObject({ renewalStage: "at_risk", contractStart: null, cmUserId: null });
  });
  it("twice is once", async () => {
    expect(await caller().cs.add({ accountId: 11, arr: 1 })).toEqual({ id: 1, name: "Maple Street Library", existed: true });
    expect(rows("customers")).toHaveLength(1);
    expect(h.audits).toEqual([]);
  });
  it("not an archived company, another workspace's, nor somebody who has left", async () => {
    for (const accountId of [13, 99, 404]) await expect(caller().cs.add({ accountId, arr: 1 })).rejects.toThrow("isn't in Companies any more");
    await expect(caller().cs.add({ accountId: 12, arr: 1, cmUserId: GONE })).rejects.toThrow("Pick somebody who works in this workspace.");
    await expect(caller().cs.add({ accountId: 12, arr: 1, contractStart: "2027-02-01", contractEnd: "2027-02-01" })).rejects.toThrow("must end after it starts");
    expect(rows("customers")).toHaveLength(1);
  });
});

describe("a contract put right", () => {
  it("changes what was sent and nothing else, and records no renewal", async () => {
    await caller().cs.updateContract({ id: 1, arr: 12000 });
    expect(rows("customers")[0]).toMatchObject({ arr: "12000", cmUserId: GONE, renewalStage: "early" });
    expect(day(rows("customers")[0].contractEnd)).toBe("2030-06-01T12:00:00.000Z");
    expect(rows("contract_amendments")).toEqual([]);
    expect(h.audits).toEqual([expect.objectContaining({ action: "update", before: expect.objectContaining({ arr: "18500.00" }), after: { arr: "12000" } })]);
  });
  it("the renewal stage follows the new end", async () => {
    await caller().cs.updateContract({ id: 1, contractEnd: "2026-12-01" });
    expect(rows("customers")[0]).toMatchObject({ renewalStage: "at_risk", arr: "18500.00" });
    await caller().cs.updateContract({ id: 1, contractEnd: null });
    expect(rows("customers")[0]).toMatchObject({ renewalStage: "early", contractEnd: null });
    expect(day(rows("customers")[0].contractStart)).toBe("2026-06-01T12:00:00.000Z");
  });
  it("one day is read with the other that stays", async () => {
    await expect(caller().cs.updateContract({ id: 1, contractEnd: "2026-05-01" })).rejects.toThrow("must end after it starts");
    await expect(caller().cs.updateContract({ id: 1, contractStart: "2031-01-01" })).rejects.toThrow("must end after it starts");
  });
  it("goes to somebody who works here, or to nobody", async () => {
    await expect(caller().cs.updateContract({ id: 1, cmUserId: 404 })).rejects.toThrow("Pick somebody who works in this workspace.");
    await caller().cs.updateContract({ id: 1, cmUserId: ME });
    expect(rows("customers")[0].cmUserId).toBe(ME);
    await caller().cs.updateContract({ id: 1, cmUserId: null });
    expect(rows("customers")[0].cmUserId).toBeNull();
  });
  it("a churned customer comes back by a renewal, and another workspace's isn't found", async () => {
    rows("customers")[0].renewalStage = "churned";
    await expect(caller().cs.updateContract({ id: 1, arr: 1 })).rejects.toThrow("Record a renewal to bring them back");
    rows("customers").push({ id: 2, workspaceId: 9, accountId: 99, arr: "5", renewalStage: "early", contractEnd: null });
    await expect(caller().cs.updateContract({ id: 2, arr: 1 })).rejects.toThrow("Customer not found");
  });
});

describe("the day a deal was won", () => {
  it("is the workspace's day, not the next one in UTC", async () => {
    vi.useFakeTimers({ now: new Date("2027-01-02T02:30:00Z"), toFake: ["Date"] }); // 9:30 PM on January 1 in New York
    try { await ensureCustomerForWonOpp(h.db, WS, { accountId: 12, value: "100", ownerUserId: ME }, ME); } finally { vi.useRealTimers(); }
    const c = rows("customers").find((x) => x.accountId === 12);
    expect([day(c.contractStart), day(c.contractEnd)]).toEqual(["2027-01-01T12:00:00.000Z", "2028-01-01T12:00:00.000Z"]);
  });
});

describe("what the boxes send", () => {
  const now = { arr: "18500.00", contractStart: "2026-06-01T12:00:00.000Z", contractEnd: new Date("2030-06-01T12:00:00Z"), cmUserId: 3 };
  const same = { arr: "18500", contractStart: "2026-06-01", contractEnd: "2030-06-01", cmUserId: "3" };
  it("only what was changed; an emptied box clears", () => {
    expect(contractPatch(form(same), now)).toEqual({});
    expect(contractPatch(form({ ...same, arr: "", contractEnd: "", cmUserId: "" }), now)).toEqual({ arr: 0, contractEnd: null, cmUserId: null });
    expect(contractPatch(form({ ...same, contractStart: "2026-07-01" }), now)).toEqual({ contractStart: "2026-07-01" });
    // The list of colleagues hadn't loaded: nobody was taken off.
    expect(contractPatch({ get: (k) => (k === "cmUserId" ? null : (same as Record<string, string>)[k]) }, now)).toEqual({});
  });
  it("a new one, with the boxes left empty", () => {
    expect(newCustomerInput(form({ accountId: "12", arr: "", contractStart: "2027-01-01", contractEnd: "", cmUserId: "" })))
      .toEqual({ accountId: 12, arr: 0, contractStart: "2027-01-01", contractEnd: null, cmUserId: null });
  });
  it("the renewal box is the customer's in front, each time it opens", () => {
    const box = src("client/src/components/usip/RecordRenewalOrChurn.tsx");
    const dialog = box.slice(box.indexOf("<DialogContent"), box.indexOf("</DialogContent>"));
    expect(dialog).toContain("<Outcome key={customer.id} customer={customer} onDone={() => setOpen(false)} />");
    const button = box.slice(box.indexOf("export function RecordRenewalOrChurn("), box.indexOf("function Outcome("));
    expect(button.match(/useState/g)).toHaveLength(1);
  });
});

describe("where it is offered", () => {
  it("Customers adds one and shows the contract; with none yet, the empty page adds the first", () => {
    const page = src("client/src/pages/usip/Customers.tsx");
    expect(page).toContain("{(kpis?.recordCount ?? 0) > 0 && <AddCustomer onAdded={setSelected} />}");
    expect(page).toContain("<CustomerContract key={detail.data.id} customer={detail.data} />");
    expect(src("client/src/components/usip/NoCustomersYet.tsx")).toContain("<AddCustomer onAdded={(id) => setLocation(`/customers?customer=${id}`)} />");
    expect(src("client/src/components/usip/CustomerContract.tsx")).toContain('if (readOnly || customer.renewalStage === "churned") return null;');
  });
  it("a review asks before it is cancelled, moves from its own day, and says whether its actions become tasks", () => {
    const page = src("client/src/pages/usip/QBRs.tsx");
    expect(page).toMatch(/onClick=\{\(\) => confirmAction\(\{\s+title: "Cancel this review\?"/);
    expect(page).toContain("type=\"time\" defaultValue={q && qbrHasTime(q) && q.scheduledAt ? toLocalInput(q.scheduledAt).slice(11) : undefined}");
    expect(page).toContain("{whenFields((data ?? []).find((q) => q.id === moveFor) as QbrLike | undefined)}");
    expect(page).toContain('asTasks: f.get("asTasks") === "on",');
    expect(page).toContain('{q.status === "scheduled" && <Button size="sm" variant="ghost" onClick={() => genPrep');
  });
});

describe("a customer nobody has scored", () => {
  const start = { healthScore: 50, healthTier: "watch" };

  it("is told apart from every score there is", () => {
    expect(isUnscored(start)).toBe(true);
    const same = calcHealth({ usageScore: 50, engagementScore: 50, supportScore: 50, npsScore: 0 });
    expect(isUnscored({ healthScore: same.score, healthTier: same.tier })).toBe(false);
    expect(isUnscored({ healthScore: 60, healthTier: "watch" })).toBe(false);
    // Worked out again from the starting numbers alone, it is no better known.
    const again = { healthScore: same.score, healthTier: same.tier, usageScore: 50, engagementScore: 50, supportScore: 50, npsHistory: null };
    expect(isUnscored(again)).toBe(true);
    for (const said of [{ usageScore: 60 }, { engagementScore: 30 }, { supportScore: 90 }, { npsHistory: [{ month: 0, score: 0 }] }]) expect(isUnscored({ ...again, ...said })).toBe(false);
    expect(isUnscored({ ...again, healthScore: 52 })).toBe(false);
    expect(healthShown(start)).toEqual({ label: "Not scored", tone: "muted", score: "—" });
    expect(healthShown({ healthScore: 60, healthTier: "watch" })).toEqual({ label: "Watch", tone: "info", score: "60" });
  });

  it("is not counted as at risk", async () => {
    const atRisk = async () => (await caller().cs.kpis()).atRisk;
    const [c] = rows("customers");
    Object.assign(c, { healthScore: 50, healthTier: "at_risk", usageScore: 50, engagementScore: 50, supportScore: 50, npsScore: 0, npsHistory: null, churnedAt: null });
    const without = await atRisk();
    c.supportScore = 49;
    expect(await atRisk()).toBe(without + 1);
  });

  it("is not at a churn risk on any page", () => {
    const page = src("client/src/pages/usip/Customers.tsx");
    expect(page).toContain('return r.tier !== "low" && !isUnscored(detail.data) ? (');
    for (const f of ["Customers", "Renewals", "CompanyProfile"]) expect(src(`client/src/pages/usip/${f}.tsx`)).toContain("healthShown(c");
    expect(src("client/src/pages/usip/Renewals.tsx")).toContain("{isUnscored(c) ? healthShown(c).label : c.healthScore}");
  });

  it("the AI is told so, and a failed AI call makes up no risk for them", async () => {
    await expect(caller().csAi.scoreChurnRisk({ customerId: 1 })).rejects.toThrow("nothing was saved");
    expect(h.asked[0]).toContain("nobody has scored this customer yet");
    expect(h.asked[0]).not.toContain("50/100");
    expect(rows("customers")[0].churnRiskScore ?? null).toBeNull();
    h.answer = '{"churnRiskScore": 20, "rationale": "Long contract."}';
    expect(await caller().csAi.scoreChurnRisk({ customerId: 1 })).toMatchObject({ churnRiskScore: 20 });
  });

  it("one that is scored is described by its scores, and a failed call falls back on them", async () => {
    Object.assign(rows("customers")[0], { healthScore: 62, usageScore: 80 });
    expect(await caller().csAi.scoreChurnRisk({ customerId: 1 })).toMatchObject({ churnRiskScore: 15, rationale: "Heuristic: health score 62/100 (watch)." });
    expect(h.asked[0]).toContain("Health: 62/100 (watch); usage 80/100, engagement 50/100, support 50/100");
  });
});
