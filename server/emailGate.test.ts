/**
 * A campaign emails only addresses marked valid, and uses the verified address
 * People holds (owner decisions 2026-12-24, services/are/emailGate.ts).
 *
 * The rule runs as SQL on the evaluating fake: every combination of verdicts
 * and hand release is either sendable or held, never both and never neither.
 * Then the real engine runs over it: held people are not enrolled, their due
 * email steps stay scheduled while LinkedIn goes on, and confirming or
 * releasing the address is all it takes to carry on.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, sends: [] as string[], checks: [] as number[], onCheck: null as null | ((personId: number) => void), onSend: null as null | (() => void) };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./routers/are/notify", async (a) => ({ ...(await a<typeof import("./routers/are/notify")>()), areNotify: async () => {} }));
vi.mock("./services/sendWindow", async (a) => ({ ...(await a<typeof import("./services/sendWindow")>()), inSendWindow: async () => true }));
vi.mock("./mergeVars", async (a) => ({ ...(await a<typeof import("./mergeVars")>()), resolveBookingUrl: async () => "" }));
vi.mock("./emailDelivery", async (a) => ({
  ...(await a<typeof import("./emailDelivery")>()),
  sendCampaignEmailViaPool: async (_ws: number, m: { to: string }) => { h.sends.push(m.to); h.onSend?.(); return { ok: true, accountId: 1, fromEmail: "me@example.com" }; },
}));
vi.mock("./services/enrichment/comprehensivePass", () => ({
  runComprehensiveEnrichment: async (o: { prospectId: number }) => { h.checks.push(o.prospectId); h.onCheck?.(o.prospectId); return { ok: true }; },
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { __resetEngineLogRepeatsForTests, enrollApprovedForCampaign, runAreEngine, withCurrentName } from "./areEngine";
import { addressHeld, addressSendable, adoptVerifiedAddresses, deletedFromPeople, releaseAddresses, verifiedAddressFor } from "./services/are/emailGate";
import { areCampaigns, prospectQueue } from "../drizzle/schema";

const WS = 2, OTHER = 9, CAMPAIGN = 7;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const find = (t: string, id: number) => rows(t).find((r) => r.id === id);
const logs = () => rows("are_engine_logs").map((l) => String(l.message)).join("\n");
const SEQUENCE = [
  { stepIndex: 0, channel: "email", subject: "Hello", body: "A short note." },
  { stepIndex: 1, channel: "email", subject: "Again", body: "Another note." },
];
const caller = () => appRouter.createCaller({
  user: { id: 1, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const setup = (role = "admin") => {
  h.db = makeSqlFakeDb({ roles: { [WS]: role }, wsId: () => WS });
  h.sends = []; h.checks = []; h.onCheck = null; h.onSend = null;
  __resetEngineLogRepeatsForTests();
  rows("workspaces").push({ id: WS, name: "LSI", slug: "lsi", ownerUserId: 20, archivedAt: null, plan: "trial" });
  rows("workspace_settings").push({ workspaceId: WS, timezone: "UTC", outboundPausedAt: null, emailOpenTracking: false });
  rows("are_campaigns").push({
    id: CAMPAIGN, workspaceId: WS, name: "Counties", status: "active", ownerUserId: 20, autonomyMode: "batch_approval",
    channelsEnabled: { email: true }, targetProspectCount: 0, dailySendCap: 50, stepGapDays: 3, prospectSources: [],
    icpOverrides: {}, discoveryQueryState: null, prospectsApproved: 0, prospectsEnrolled: 0, prospectsDiscovered: 0,
  });
};
/** A campaign row with its person: `verdict` is People's answer about `personEmail`. */
const person = (id: number, verdict: string | null, o: { status?: string; email?: string | null; personEmail?: string | null; sequence?: unknown; released?: string | null; row?: Record<string, unknown> } = {}) => {
  const email = o.email === undefined ? `p${id}@example.com` : o.email;
  rows("prospects").push({ id: 500 + id, workspaceId: WS, firstName: "Pat", lastName: `P${id}`, email: o.personEmail === undefined ? email : o.personEmail, emailStatus: verdict, lastEnrichedAt: new Date() });
  rows("prospect_queue").push({
    id, workspaceId: WS, campaignId: CAMPAIGN, firstName: "Pat", lastName: `P${id}`, email, linkedinUrl: null, companyDomain: null, personProspectId: 500 + id,
    sequenceStatus: o.status ?? "approved", enrichmentStatus: "complete", icpMatchScore: 80, addressReleasedFor: o.released ?? null, addressCheckedAt: null, ...o.row,
  });
  rows("prospect_intelligence").push({ id: 100 + id, workspaceId: WS, prospectQueueId: id, copyHoldReason: null, generatedSequence: o.sequence ?? SEQUENCE, cadenceDayOffsets: null });
};
const due = (id: number, prospectId: number, channel = "email", stepIndex = 0) => rows("are_execution_queue").push({
  id, workspaceId: WS, campaignId: CAMPAIGN, prospectQueueId: prospectId, stepIndex, channel, status: "scheduled",
  scheduledAt: new Date(Date.now() - 60_000 + id), messageContent: { subject: "Hello", body: "A short note." },
});
const step = (id: number) => find("are_execution_queue", id);
const enrol = async () => {
  const [campaign] = await h.db.select().from(areCampaigns).where(eq(areCampaigns.id, CAMPAIGN));
  const result = { campaignsProcessed: 1, enriched: 0, approved: 0, rejected: 0, sequencesGenerated: 0, enrolled: 0, sent: 0, discovered: 0 };
  await enrollApprovedForCampaign(campaign, result as never);
  return result;
};
const status = (id: number) => find("prospect_queue", id).sequenceStatus;

beforeEach(() => setup());

describe("which addresses may be emailed", () => {
  const which = async (cond: unknown) => (await h.db.select({ id: prospectQueue.id }).from(prospectQueue).where(cond)).map((r: any) => r.id).sort((a: number, b: number) => a - b);

  it("every combination is sendable or held, never both, never neither", async () => {
    const VERDICTS = [null, "unknown", "valid", "accept_all", "risky", "invalid"];
    let id = 0;
    let expected: number[] = [];
    /** Checked a batch at a time: every row is compared with every other in the table. */
    const settle = async () => {
      const all = rows("prospect_queue").map((r) => r.id);
      const sendable = await which(addressSendable(h.db));
      const held = await which(addressHeld(h.db));
      expect(sendable).toEqual(expected);
      expect(held).toEqual(all.filter((x) => !expected.includes(x)));
      setup();
      expected = [];
    };
    // The person's own record, another record of the same address, the person's
    // contact, and a hand release (this address, another one, none).
    for (const own of [...VERDICTS, "other address"]) for (const twin of [undefined, "valid", "accept_all", "invalid"]) for (const contact of [undefined, "valid", "invalid"]) for (const released of ["none", "this", "another"]) {
      id++;
      const email = `p${id}@example.com`;
      const ownAddress = own !== "other address";
      person(id, ownAddress ? own : "valid", { personEmail: ownAddress ? email : `new${id}@example.com`, released: released === "this" ? email : released === "another" ? "old@example.com" : null });
      if (twin) rows("prospects").push({ id: 5000 + id, workspaceId: WS, email, emailStatus: twin });
      if (contact) rows("contacts").push({ id: 9000 + id, workspaceId: WS, personProspectId: 500 + id, email, emailVerificationStatus: contact });
      // Said in words, apart from the SQL: the person's own verdict decides;
      // where it is silent another record's does; "invalid" anywhere outranks
      // both that and a release.
      const ownSays = ownAddress && own && own !== "unknown" ? own : null;
      const invalid = ownSays === "invalid" || twin === "invalid" || contact === "invalid";
      const ok = ownSays === "valid"
        || (!ownSays && (twin === "valid" || contact === "valid") && !invalid)
        || (released === "this" && !invalid);
      if (ok) expected.push(id);
      if (id % 18 === 0) await settle();
    }
    expect(id).toBe(252);
    expect(rows("prospect_queue")).toEqual([]);
  });

  it("nobody without an address is either, and another workspace's verdict counts for nothing", async () => {
    person(1, "valid", { email: null });
    person(2, "valid", { email: "" });
    person(3, null);
    rows("prospects").push({ id: 7001, workspaceId: OTHER, email: "p3@example.com", emailStatus: "valid" });
    person(4, "valid");
    rows("prospects").push({ id: 7002, workspaceId: OTHER, email: "p4@example.com", emailStatus: "invalid" });
    expect(await which(addressSendable(h.db))).toEqual([4]);
    expect(await which(addressHeld(h.db))).toEqual([3]);
  });

  it("the verified address to use: the person's own, marked valid, and different", () => {
    expect(verifiedAddressFor({ email: "jane@acme.example", emailStatus: "valid" }, "j.doe@acme.example")).toBe("jane@acme.example");
    expect(verifiedAddressFor({ email: "jane@acme.example", emailStatus: "valid" }, " Jane@ACME.example")).toBeNull();
    expect(verifiedAddressFor({ email: "jane@acme.example", emailStatus: "accept_all" }, null)).toBeNull();
    expect(verifiedAddressFor({ email: "info@acme.example", emailStatus: "valid" }, null)).toBeNull();
  });
});

describe("enrolment", () => {
  it("enrols the valid ones and leaves the rest approved, saying how many and where to look", async () => {
    person(1, "valid"); person(2, "accept_all"); person(3, null); person(4, "invalid");
    expect((await enrol()).enrolled).toBe(1);
    expect([1, 2, 3, 4].map(status)).toEqual(["enrolled", "approved", "approved", "approved"]);
    expect(rows("are_execution_queue").map((s) => s.prospectQueueId)).toEqual([1, 1]);
    expect(logs()).toContain('3 approved prospects are not enrolled: their addresses are not marked valid. Review them under "Address on hold"');
  });

  it("held people do not fill the page: the valid one behind thirty of them is still reached", async () => {
    for (let id = 1; id <= 30; id++) person(id, "accept_all");
    person(31, "valid");
    expect((await enrol()).enrolled).toBe(1);
    expect(status(31)).toBe("enrolled");
  });

  it("a LinkedIn-only sequence needs no address, and neither does a campaign with email off", async () => {
    person(1, "invalid", { sequence: [{ stepIndex: 0, channel: "linkedin", body: "Hi" }] });
    await enrol();
    expect(status(1)).toBe("enrolled");
    person(2, "invalid");
    rows("are_campaigns")[0].channelsEnabled = { email: false, linkedin: true };
    await enrol();
    expect(status(2)).toBe("enrolled");
  });

  it("each held person gets one final check, five a run, and enrols if it confirms the address", async () => {
    for (let id = 1; id <= 7; id++) person(id, null);
    h.onCheck = (personId) => { if (personId === 502) find("prospects", personId).emailStatus = "valid"; };
    await enrol();
    expect(h.checks).toEqual([501, 502, 503, 504, 505]);
    expect(status(2)).toBe("enrolled");
    await enrol();
    expect(h.checks).toEqual([501, 502, 503, 504, 505, 506, 507]);
    await enrol();
    expect(h.checks).toHaveLength(7);
  });

  it("a check that finds the address is bad stops that person's enrolment there and then", async () => {
    person(1, "valid");
    find("prospects", 501).lastEnrichedAt = new Date(Date.now() - 60 * 86_400_000);
    h.onCheck = (personId) => { find("prospects", personId).emailStatus = "invalid"; };
    expect((await enrol()).enrolled).toBe(0);
    expect(h.checks).toEqual([501]);
    expect(status(1)).toBe("approved");
    expect(rows("are_execution_queue")).toEqual([]);
  });
});

describe("sending", () => {
  it("a due email to an unconfirmed address waits, and the person's LinkedIn step does not", async () => {
    person(1, "valid", { status: "enrolled" }); person(2, "accept_all", { status: "enrolled" });
    due(51, 1); due(52, 2);
    // Settled one way or another: with the LinkedIn channel off here, that is "skipped".
    due(53, 2, "linkedin", 1);
    await runAreEngine({ workspaceId: WS });
    expect(h.sends).toEqual(["p1@example.com"]);
    expect(step(52)).toMatchObject({ status: "scheduled" });
    expect(step(53).status).toBe("skipped");
    expect(logs()).toContain("1 due email step waits: the prospect's address is not marked valid");
    // Confirmed since: it goes, with nothing else to press.
    find("prospects", 502).emailStatus = "valid";
    await runAreEngine({ workspaceId: WS });
    expect(h.sends).toEqual(["p1@example.com", "p2@example.com"]);
  });

  it("held steps do not use up the page: the confirmed one behind them goes the same tick", async () => {
    rows("are_campaigns")[0].dailySendCap = 2;
    for (const id of [1, 2, 3]) { person(id, "accept_all", { status: "enrolled" }); due(50 + id, id); }
    person(4, "valid", { status: "enrolled" }); due(54, 4);
    await runAreEngine({ workspaceId: WS });
    expect(h.sends).toEqual(["p4@example.com"]);
  });

  it("an address that goes bad while the tick is sending is not mailed", async () => {
    person(1, "valid", { status: "enrolled" }); person(2, "valid", { status: "enrolled" });
    due(51, 1); due(52, 2);
    h.onSend = () => { find("prospects", 502).emailStatus = "invalid"; };
    await runAreEngine({ workspaceId: WS });
    expect(h.sends).toEqual(["p1@example.com"]);
    expect(step(52).status).toBe("scheduled");
  });

  it("a paused or skipped person's step is still settled, whatever their address", async () => {
    person(1, "accept_all", { status: "paused" }); person(2, "accept_all", { status: "skipped" });
    due(51, 1); due(52, 2);
    await runAreEngine({ workspaceId: WS });
    expect(h.sends).toEqual([]);
    expect([step(51).status, step(52).status]).toEqual(["paused", "skipped"]);
  });
});

describe("the verified address from People", () => {
  it("replaces the campaign's old copy before anything is held or sent", async () => {
    person(1, "valid", { status: "enrolled", email: "old@example.com", personEmail: "pat@example.com" });
    due(51, 1);
    await runAreEngine({ workspaceId: WS });
    expect(h.sends).toEqual(["pat@example.com"]);
    expect(find("prospect_queue", 1).email).toBe("pat@example.com");
    expect(logs()).toContain("1 prospect now uses the verified address from People");
  });

  it("only when it is marked valid, is the person's own, and the row can still send", async () => {
    person(1, "accept_all", { email: "a@example.com", personEmail: "new1@example.com" });
    person(2, "valid", { email: "b@example.com", personEmail: "info@example.com" });
    person(3, "valid", { email: "c@example.com", personEmail: "new3@example.com", status: "replied" });
    person(4, "valid", { email: "d@example.com", personEmail: "new4@example.com" });
    expect(await adoptVerifiedAddresses(h.db, WS, CAMPAIGN)).toEqual([4]);
    expect([1, 2, 3, 4].map((id) => find("prospect_queue", id).email)).toEqual(["a@example.com", "b@example.com", "c@example.com", "new4@example.com"]);
  });

  it("not for someone who opted out at the old address, and not onto an address already in a sequence", async () => {
    person(1, "valid", { email: "left@example.com", personEmail: "new1@example.com" });
    rows("email_suppressions").push({ id: 1, workspaceId: WS, email: "left@example.com", reason: "unsubscribe" });
    person(2, "valid", { email: "b@example.com", personEmail: "shared@example.com" });
    person(3, "valid", { email: "shared@example.com", status: "enrolled" });
    expect(await adoptVerifiedAddresses(h.db, WS, CAMPAIGN)).toEqual([]);
    expect(find("prospect_queue", 1).email).toBe("left@example.com");
    expect(find("prospect_queue", 2).email).toBe("b@example.com");
  });
});

describe("what People and Sequences know, asked by the engine (2026-12-24)", () => {
  const archived = (id: number) => { find("prospects", 500 + id).verificationStatus = "rejected"; };

  it("someone archived in People is not enrolled, and their row says so", async () => {
    person(1, "valid"); person(2, "valid"); archived(2);
    await enrol();
    expect([1, 2].map(status)).toEqual(["enrolled", "skipped"]);
    expect(find("prospect_queue", 2)).toMatchObject({ rejectionKind: "suppression", rejectionReason: "Archived in People — not enrolled" });
  });

  it("nor someone put into a workspace Sequence since they were queued, unless they have finished it", async () => {
    person(1, "valid"); person(2, "valid");
    rows("sequences").push({ id: 60, workspaceId: WS, name: "Autumn follow-up", status: "active" });
    rows("enrollments").push(
      { id: 1, workspaceId: WS, sequenceId: 60, prospectId: 501, contactId: null, leadId: null, status: "active" },
      { id: 2, workspaceId: WS, sequenceId: 60, prospectId: 502, contactId: null, leadId: null, status: "finished" },
    );
    await enrol();
    expect([1, 2].map(status)).toEqual(["skipped", "enrolled"]);
    expect(find("prospect_queue", 1)).toMatchObject({ rejectionKind: "dedupe", rejectionReason: 'Already in the sequence "Autumn follow-up" — not enrolled in a campaign as well' });
  });

  it("someone archived while in the campaign gets no further email", async () => {
    person(1, "valid", { status: "enrolled" }); person(2, "valid", { status: "enrolled" }); archived(2);
    due(51, 1); due(52, 2);
    await runAreEngine({ workspaceId: WS });
    expect(h.sends).toEqual(["p1@example.com"]);
    expect(step(52)).toMatchObject({ status: "skipped", failureReason: "Archived in People" });
  });

  // 2027-01-01: the campaign's row keeps its own name and address, so a person deleted halfway went on hearing from it.
  const deleted = (id: number) => { const people = rows("prospects"); people.splice(people.findIndex((p) => p.id === 500 + id), 1); };

  it("someone deleted from People gets no further email, and is not enrolled", async () => {
    person(1, "valid", { status: "enrolled" }); person(2, "valid", { status: "enrolled" }); deleted(2);
    due(51, 1); due(52, 2);
    await runAreEngine({ workspaceId: WS });
    expect(h.sends).toEqual(["p1@example.com"]);
    expect(step(52)).toMatchObject({ status: "skipped", failureReason: "Deleted from People" });
    person(3, "valid"); deleted(3);
    await enrol();
    expect(status(3)).toBe("skipped");
    expect(find("prospect_queue", 3)).toMatchObject({ rejectionKind: "suppression", rejectionReason: "Deleted from People — not enrolled" });
  });

  it("nor a LinkedIn step, nor an email to an address a manager had let through", async () => {
    rows("are_campaigns")[0].channelsEnabled = { email: true, linkedin: true };
    person(1, "accept_all", { status: "enrolled", released: "p1@example.com" }); person(2, "valid", { status: "enrolled", email: null }); deleted(1); deleted(2);
    due(51, 1); due(52, 2, "linkedin");
    await runAreEngine({ workspaceId: WS });
    expect(h.sends).toEqual([]);
    expect([step(51), step(52)].map((s) => [s.status, s.failureReason])).toEqual([["skipped", "Deleted from People"], ["skipped", "Deleted from People"]]);
  });

  it("and they are not counted as waiting for an address, nor is one looked up for them", async () => {
    person(1, "accept_all"); person(2, "accept_all"); deleted(2);
    await enrol();
    expect([1, 2].map(status)).toEqual(["approved", "skipped"]);
    expect(h.checks).toEqual([501]);
    expect(logs()).toContain("1 approved prospect is not enrolled: the address is not marked valid");
  });

  it("exactly them: the condition itself, against every other way a row can look", async () => {
    const row = (id: number, o: { link?: number | null; email?: string | null }) => rows("prospect_queue").push({ id, workspaceId: WS, campaignId: CAMPAIGN, sequenceStatus: "approved", personProspectId: o.link === undefined ? 900 + id : o.link, email: o.email === undefined ? `q${id}@example.com` : o.email });
    const inPeople = (id: number, email: string, workspaceId = WS) => rows("prospects").push({ id, workspaceId, email });
    row(1, {});                                  // deleted
    row(2, { email: null }); row(3, { email: "" }); inPeople(700, "");  // deleted, and no address to look by
    row(4, { link: null });                      // never in People
    row(5, {}); inPeople(905, "new5@example.com");  // in People, under another address
    row(6, {}); inPeople(706, "q6@example.com"); // another record of theirs is there
    row(7, {}); inPeople(907, "q7@example.com", OTHER); // another workspace's People say nothing
    const gone = await h.db.select({ id: prospectQueue.id }).from(prospectQueue).where(deletedFromPeople(h.db));
    expect(gone.map((r: any) => r.id).sort()).toEqual([1, 2, 3, 7]);
  });

  it("someone never in People, with an address nobody confirmed, still waits", async () => {
    person(1, "accept_all", { row: { personProspectId: null } }); deleted(1);
    await enrol();
    expect(status(1)).toBe("approved");
  });

  it("unless People still holds the address: a duplicate was deleted, or they were added again", async () => {
    person(1, "valid", { status: "enrolled" }); person(2, "valid", { status: "enrolled" }); deleted(1); deleted(2);
    rows("prospects").push({ id: 601, workspaceId: WS, email: "p1@example.com", emailStatus: "valid", verificationStatus: "pending" });
    rows("prospects").push({ id: 602, workspaceId: WS, email: "p2@example.com", emailStatus: "valid", verificationStatus: "rejected" });
    rows("prospects").push({ id: 603, workspaceId: WS + 1, email: "p2@example.com", emailStatus: "valid", verificationStatus: "pending" });
    due(51, 1); due(52, 2);
    await runAreEngine({ workspaceId: WS });
    expect(h.sends).toEqual(["p1@example.com"]);
    expect(step(52)).toMatchObject({ status: "skipped", failureReason: "Archived in People" });
  });

  it("the greeting uses the name People holds now; the row keeps its own when People has none", async () => {
    person(1, "valid", { status: "enrolled" });
    const row = find("prospect_queue", 1);
    Object.assign(find("prospects", 501), { firstName: "Patricia", lastName: "Stone" });
    expect(await withCurrentName(h.db, WS, row)).toMatchObject({ firstName: "Patricia", lastName: "Stone", email: "p1@example.com" });
    expect(await withCurrentName(h.db, OTHER, row)).toMatchObject({ firstName: "Pat" });
    find("prospects", 501).firstName = null;
    expect(await withCurrentName(h.db, WS, row)).toMatchObject({ firstName: "Pat", lastName: "P1" });
    const engine = readFileSync(join(__dirname, "areEngine.ts"), "utf8").replace(/\r\n/g, "\n");
    expect(engine).toContain("const named = await withCurrentName(db, wsId, p);");
    expect(engine).toContain("applyMerge(mc.body ?? \"\", named, bookingUrl)");
  });
});

describe("letting a held address through by hand", () => {
  it("covers this address only, and never one marked invalid", async () => {
    person(1, "accept_all"); person(2, "invalid"); person(3, "valid"); person(4, null, { row: { campaignId: 8 } });
    expect(await releaseAddresses(h.db, WS, CAMPAIGN, [1, 2, 3, 4])).toEqual({ released: [1], notHeld: [3, 4], invalid: [2] });
    await enrol();
    expect([1, 2, 3].map(status)).toEqual(["enrolled", "approved", "enrolled"]);
    // A new address, not yet confirmed, is held again.
    find("prospect_queue", 1).email = "changed@example.com";
    expect((await h.db.select({ id: prospectQueue.id }).from(prospectQueue).where(addressHeld(h.db))).map((r: any) => r.id)).toContain(1);
  });

  it("is a manager's, runs on a selection, and is written down", async () => {
    person(1, "accept_all"); person(2, "invalid");
    setupRole("rep");
    await expect(caller().are.prospects.bulk({ campaignId: CAMPAIGN, prospectIds: [1], action: "releaseAddress" })).rejects.toThrow(/manager/i);
    expect(find("prospect_queue", 1).addressReleasedFor).toBeNull();
    setupRole("manager");
    const r = await caller().are.prospects.bulk({ campaignId: CAMPAIGN, prospectIds: [1, 2], action: "releaseAddress" });
    expect(r).toMatchObject({ ok: 1, failed: [{ id: 2, error: expect.stringMatching(/invalid/) }] });
    expect(find("prospect_queue", 1).addressReleasedFor).toBe("p1@example.com");
    expect(rows("audit_log").length).toBeGreaterThan(0);
  });
});

/** Same data, another role: the fake answers membership from its role map. */
function setupRole(role: string) {
  const old = h.db;
  h.db = makeSqlFakeDb({ roles: { [WS]: role }, wsId: () => WS });
  for (const t of ["workspaces", "workspace_settings", "are_campaigns", "prospects", "prospect_queue", "prospect_intelligence", "contacts"]) rows(t).push(...old.rowsOf(t));
}

describe("the campaign page shows what is held", () => {
  beforeEach(() => {
    person(1, "valid"); person(2, "accept_all"); person(3, null, { status: "enrolled" }); person(4, "accept_all", { status: "pending" });
  });

  it("counts and lists the held people that are approved or in a sequence", async () => {
    const counts = await caller().are.prospects.statusCounts({ campaignId: CAMPAIGN, view: "review" });
    expect(counts.addressOnHold).toBe(2);
    const held = await caller().are.prospects.statusCounts({ campaignId: CAMPAIGN, view: "review", addressOnHold: true });
    expect(held.matching).toBe(2);
  });

  it("with email off, nothing is on hold", async () => {
    rows("are_campaigns")[0].channelsEnabled = { email: false, linkedin: true };
    expect((await caller().are.prospects.statusCounts({ campaignId: CAMPAIGN })).addressOnHold).toBe(0);
  });
});
