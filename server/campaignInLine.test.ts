/**
 * Who would hear from a campaign if it ran (2027-01-01). The list said what
 * each campaign had done, so whoever chose which paused one to start had to
 * open every one of them. Counted as the engine picks people.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "c".repeat(64);
  return { db: null as any, paused: false };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { campaignStatusCard } from "./services/are/campaignStart";
import { inLineParts, inLineSentence } from "../shared/campaignInLine";
import { activateDialog } from "../shared/campaignStart";

const WS = 2, OTHER = 4, MAIL = 1, LINKEDIN = 2;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const caller = () => appRouter.createCaller({
  user: { id: 1, openId: "u", email: "a@us.example", name: "A", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const EMAILS = [{ channel: "email", subject: "Hello", body: "Hi" }];

let id = 0;
/** Somebody in a campaign: their address's verdict, their steps and what was written for them. */
function person(campaignId: number, sequenceStatus: string, o: { verdict?: string; enrichment?: string; steps?: Array<[string, string]>; written?: unknown; hold?: string; ws?: number } = {}) {
  const ws = o.ws ?? WS, me = ++id, email = `p${me}@them.example`;
  rows("prospects").push({ id: 1000 + me, workspaceId: ws, email, emailStatus: o.verdict ?? "valid" });
  rows("prospect_queue").push({ id: me, workspaceId: ws, campaignId, personProspectId: 1000 + me, email, sequenceStatus, enrichmentStatus: o.enrichment ?? "complete", addressReleasedFor: null });
  if (o.written !== undefined) rows("prospect_intelligence").push({ id: me, workspaceId: ws, prospectQueueId: me, generatedSequence: o.written, copyHoldReason: o.hold ?? null });
  for (const [channel, status] of o.steps ?? []) rows("are_execution_queue").push({ id: rows("are_execution_queue").length + 1, workspaceId: ws, campaignId, prospectQueueId: me, channel, status, stepIndex: 0, scheduledAt: new Date(0), messageContent: { subject: "S", body: "B" } });
  return me;
}
const inLine = async (...ids: number[]) => Object.fromEntries((await caller().are.campaigns.inLine({ ids })).map(({ id: c, ...l }) => [c, l]));

beforeEach(() => {
  id = 0;
  h.db = makeSqlFakeDb({ roles: { [WS]: "rep", [OTHER]: "rep" }, wsId: () => WS });
  const campaign = (cid: number, channelsEnabled: unknown, workspaceId = WS) => rows("are_campaigns").push({
    id: cid, workspaceId, name: `Campaign ${cid}`, status: "paused", channelsEnabled, autonomyMode: "batch_approval", autoApproveThreshold: null, dailySendCap: 50, startedAt: new Date(0), archivedAt: null, ownerUserId: 1, prospectSources: ["internal"], icpOverrides: {},
  });
  campaign(MAIL, { email: true, linkedin: false }); campaign(LINKEDIN, { email: false, linkedin: true }); campaign(9, { email: true }, OTHER);
});

describe("who is in line", () => {
  it("somebody in a sequence is, once, while a step of theirs may go", async () => {
    person(MAIL, "enrolled", { steps: [["email", "sent"], ["email", "scheduled"], ["email", "scheduled"]], written: EMAILS });
    person(MAIL, "enrolled", { steps: [["email", "sent"]], written: EMAILS });
    person(MAIL, "paused", { steps: [["email", "paused"], ["email", "scheduled"]], written: EMAILS });
    person(MAIL, "replied", { steps: [["email", "scheduled"]], written: EMAILS });
    expect(await inLine(MAIL)).toEqual({ [MAIL]: { next: 1, first: 0, toApprove: 0, held: 0 } });
  });
  it("not while their address isn't marked valid: they are on hold", async () => {
    person(MAIL, "enrolled", { verdict: "accept_all", steps: [["email", "scheduled"]], written: EMAILS });
    person(MAIL, "approved", { verdict: "unknown", written: EMAILS });
    expect(await inLine(MAIL)).toEqual({ [MAIL]: { next: 0, first: 0, toApprove: 0, held: 2 } });
  });
  it("an approved person who was written for is, for their first message", async () => {
    person(MAIL, "approved", { written: EMAILS });
    person(MAIL, "approved");
    person(MAIL, "approved", { written: [] });
    person(MAIL, "approved", { written: EMAILS, hold: "Says something it may not" });
    expect((await inLine(MAIL))[MAIL]).toEqual({ next: 0, first: 1, toApprove: 0, held: 0 });
  });
  it("whoever waits for approval is counted apart, once their details are in", async () => {
    person(MAIL, "pending"); person(MAIL, "pending", { enrichment: "pending" }); person(MAIL, "skipped");
    expect((await inLine(MAIL))[MAIL]).toEqual({ next: 0, first: 0, toApprove: 1, held: 0 });
  });
  it("a campaign without email holds nobody for an address, and sends nothing by it", async () => {
    person(LINKEDIN, "enrolled", { verdict: "invalid", steps: [["linkedin", "scheduled"]], written: [{ channel: "linkedin", body: "Hi" }] });
    person(LINKEDIN, "enrolled", { steps: [["email", "scheduled"]], written: EMAILS });
    person(LINKEDIN, "approved", { verdict: "risky", written: EMAILS });
    // Nor does one without LinkedIn send a LinkedIn step.
    person(MAIL, "enrolled", { steps: [["linkedin", "scheduled"]], written: EMAILS });
    expect(await inLine(LINKEDIN, MAIL)).toEqual({ [LINKEDIN]: { next: 1, first: 1, toApprove: 0, held: 0 }, [MAIL]: { next: 0, first: 0, toApprove: 0, held: 0 } });
  });
  it("each campaign has its own, and another workspace's isn't told", async () => {
    person(MAIL, "approved", { written: EMAILS }); person(LINKEDIN, "pending"); person(9, "pending", { ws: OTHER });
    expect(await inLine(MAIL, LINKEDIN, 9)).toEqual({ [MAIL]: { next: 0, first: 1, toApprove: 0, held: 0 }, [LINKEDIN]: { next: 0, first: 0, toApprove: 1, held: 0 } });
    expect(await inLine()).toEqual({});
  });
});

describe("said where a campaign is started", () => {
  const none = { next: 0, first: 0, toApprove: 0, held: 0 };
  it("in words", () => {
    expect(inLineSentence(none)).toBe("Nobody in it is in line for a message yet.");
    expect(inLineSentence({ ...none, next: 1 })).toBe("1 person is in line for their next message.");
    expect(inLineSentence({ ...none, first: 3, toApprove: 1 })).toBe("3 people are in line for their first message. 1 person waits for approval.");
    expect(inLineSentence({ next: 1200, first: 3, toApprove: 9, held: 43 })).toBe(
      "1,203 people are in line for a message: 1,200 carry on where they stopped, and 3 get their first. 9 people wait for approval, and 43 people have an address that isn't marked valid, so their email waits.");
    expect(inLineParts(none)).toBeNull();
    expect(inLineParts({ ...none, toApprove: 9 })).toEqual({ total: 0, line: "Nobody in line", toApprove: "9 to approve", held: null });
    expect(inLineParts({ next: 82, first: 3, toApprove: 0, held: 43 })).toEqual({ total: 85, line: "85 in line", toApprove: null, held: "43 on hold" });
  });
  it("first thing in the Activate box, and left out when it couldn't be counted", () => {
    const c = { id: 1, name: "Cities", autonomyMode: "batch_approval", autoApproveThreshold: null, dailySendCap: 50 };
    expect(activateDialog(c, undefined, [], { ...none, next: 85 })).toMatchObject({ who: "85 people are in line for their next message.", lead: expect.stringMatching(/^This starts real sending\./) });
    expect(activateDialog(c, undefined, [])).toMatchObject({ who: null, lead: expect.stringMatching(/^This starts real sending\./) });
  });
  it("read with the pre-flight, by the box and by Elsie's card", async () => {
    person(MAIL, "approved", { written: EMAILS });
    rows("sending_accounts").push({ id: 1, workspaceId: WS, enabled: true });
    expect((await caller().are.campaigns.preflight({ id: MAIL })).inLine).toEqual({ ...none, first: 1 });
    const card = await campaignStatusCard(h.db, WS, { id: MAIL, status: "active" }, { seesNames: false });
    expect((card as { description: string }).description).toContain("1 person is in line for their first message.");
    const box = readFileSync(join(__dirname, "../client/src/components/usip/are/activateConfirm.ts"), "utf8");
    expect(box).toContain("ask(r.checks, r.inLine)");
    expect(box).toContain("dialogBody(d.lead, d.lines, WORTH_KNOWING, d.who)");
  });
  it("a long silence is named for whoever carries on, not for whoever is on hold", async () => {
    const quiet = async () => (await caller().are.campaigns.preflight({ id: MAIL })).checks.find((k) => k.key === "quiet")?.detail ?? null;
    const heard = (who: number) => { rows("are_execution_queue").find((r) => r.prospectQueueId === who && r.status === "sent").executedAt = new Date(Date.now() - 45 * 86_400_000); };
    heard(person(MAIL, "enrolled", { verdict: "risky", steps: [["email", "sent"], ["email", "scheduled"]], written: EMAILS }));
    expect(await quiet()).toBeNull();
    heard(person(MAIL, "enrolled", { steps: [["email", "sent"], ["email", "scheduled"]], written: EMAILS }));
    expect(await quiet()).toMatch(/^1 person last heard from this campaign more than 30 days ago \(45 days\)/);
  });
  it("the campaign's own panel opens the people each of its counts is about, and brings them into view", async () => {
    const { STALL_JUMPS } = await import("../client/src/components/usip/are/CampaignStallPanel");
    const people = (to: keyof typeof STALL_JUMPS) => STALL_JUMPS[to].people;
    expect(people("held")).toMatchObject({ hold: true, enrich: null });
    expect(people("approved")).toEqual({ view: "approved", hold: false, enrich: null });
    expect(people("failed")).toEqual({ view: "all", hold: false, enrich: "failed" });
    const panel = readFileSync(join(__dirname, "../client/src/components/usip/are/CampaignStallPanel.tsx"), "utf8");
    const gate = (label: string) => /onJump\("(\w+)"\)/.exec(panel.slice(panel.indexOf(`label="${label}"`)))?.[1];
    expect(["Waiting for an email address", "Address on hold", "Enrichment failed", "No written sequence yet", "Copy held for something it says", "Message with a gap to fill in"].map(gate))
      .toEqual(["approved", "held", "failed", "approved", "approved", "gaps"]);
    const page = readFileSync(join(__dirname, "../client/src/pages/usip/ARECampaignDetail.tsx"), "utf8");
    const jump = page.slice(page.indexOf("const jumpTo = "), page.indexOf("const openInSequences"));
    for (const s of ["setHoldFilter(j.people.hold)", "setProspectView(j.people.view)", "setEnrichFilter(j.people.enrich)", 'setProspectSearch("")', "bringListsIntoView()"]) expect(jump).toContain(s);
    expect(page).toContain("window.location.hash === `#${CAMPAIGN_LISTS}`");
    expect(page).toContain("<TabsList id={CAMPAIGN_LISTS}");
  });
  it("on the list, in the table and on a phone's cards, with the way to whoever waits", () => {
    const page = readFileSync(join(__dirname, "../client/src/pages/usip/ARECampaigns.tsx"), "utf8");
    expect(page.split("{campaignInLine(c)").length - 1).toBeGreaterThanOrEqual(2);
    expect(page).toContain("href={`/are/campaigns/${c.id}?hold=1#lists`}");
    // Its people are made up, and it can't be started.
    expect(page).toContain("filter((c) => !isSampleCampaign(c.name))");
  });
});
