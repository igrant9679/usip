/**
 * Four faults left from the app-wide review (owner, 2026-12-26: "yes, fix all
 * four, starting with the email clicks").
 *
 *   clicks        a mail scanner following a link counted as the person
 *                 clicking, and sent them down the Yes path of "If clicked"
 *   invitations   a campaign took a LinkedIn invitation from one colleague's
 *                 account for another's
 *   addresses     an address Velocity found itself stopped at the People row
 *   deals         "Last activity" in reports moved only on an email reply
 *
 * Run through the real routes, engines and procedures against the
 * SQL-evaluating fake; only what would leave the building is a stand-in. The
 * report's SQL is also written by drizzle itself, for the text MySQL receives.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { drizzle } from "drizzle-orm/mysql-proxy";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  delete process.env.UNIPILE_WEBHOOK_SECRET;
  return { db: null as any, bumps: [] as any[], rescored: [] as any[], dms: [] as any[], invites: [] as any[], found: null as any };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./campaignCounters", async (a) => ({ ...(await a<typeof import("./campaignCounters")>()), bumpCampaignCounter: async (...x: unknown[]) => { h.bumps.push(x); } }));
vi.mock("./services/leadRescoreQueue", async (a) => ({ ...(await a<typeof import("./services/leadRescoreQueue")>()), noteLeadEngagement: (...x: unknown[]) => { h.rescored.push(x); } }));
vi.mock("./services/linkedin/activityGate", async (a) => ({
  ...(await a<typeof import("./services/linkedin/activityGate")>()),
  checkLinkedInAction: async () => ({ allowed: true, reason: null, message: "ok", retryAfterMs: null }),
  recordLinkedInAction: async () => {},
}));
vi.mock("./lib/unipile", async (a) => ({
  ...(await a<typeof import("./lib/unipile")>()),
  sendMessage: async (x: any) => { h.dms.push(x); return { id: `m${h.dms.length}`, chatId: `c${h.dms.length}` }; },
  sendLinkedInInvitation: async (x: any) => { h.invites.push(x); return {}; },
}));
vi.mock("./services/quickenrich", async (a) => ({ ...(await a<typeof import("./services/quickenrich")>()), getQuickEnrichKey: async () => "k", quickenrichFindEmailByLinkedIn: async () => ({ email: h.found, reason: "found" }) }));
vi.mock("./services/reoon", async (a) => ({
  ...(await a<typeof import("./services/reoon")>()),
  getReoonKey: async () => "k",
  reoonVerifySingle: async () => ({ status: "safe" }),
  reoonCheckBalance: async () => ({ remaining_daily_credits: 5000 }),
}));
vi.mock("./services/scraper", async (a) => ({ ...(await a<typeof import("./services/scraper")>()), resolveVerifiedEmail: async () => (h.found ? { email: h.found, status: "valid", creditsQuick: 1, creditsPower: 1 } : null), lookupContactInfo: async () => null }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { registerEmailTrackingRoutes } from "./emailTracking";
import { registerUnipileWebhookRoutes } from "./unipileWebhook";
import { conditionMet } from "./sequenceConditions";
import { clickSignature } from "./services/trackedLinks";
import { ALREADY_INVITED_BY_COLLEAGUE, dispatchLinkedInStep } from "./services/are/linkedinStep";
import { handleNewRelation } from "./services/socialAutopilot";
import { shareFoundAddress } from "./services/addressFollow";
import { runComprehensiveEnrichment } from "./services/enrichment/comprehensivePass";
import { mergeIntoPerson, upsertPersonForRow } from "./services/personLink";
import { persistAsProspects, type ScoredCandidate } from "./services/discovery/consolidate";
import { runExplorerQuery } from "./services/assistantDataExplorer";
import { runSpec } from "./routers/reports";
import { _clearWorkspaceTimezoneCache } from "./services/workspaceTimezone";

const WS = 2, OTHER = 4;
const HOUR = 3_600_000, DAY = 24 * HOUR;
const BROWSER = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0 Safari/537.36";
const rows = (t: string) => h.db.rowsOf(t) as any[];
const row = (t: string, id: number) => rows(t).find((r) => r.id === id);
const ago = (ms: number) => new Date(Date.now() - ms);
const caller = () => appRouter.createCaller({
  user: { id: 1, openId: "u", email: "a@lsi.example", name: "A", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS), host: "app.example" } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { [WS]: "admin" }, wsId: () => WS });
  h.bumps = []; h.rescored = []; h.dms = []; h.invites = []; h.found = null;
  _clearWorkspaceTimezoneCache();
  rows("workspaces").push({ id: WS, name: "LSI", slug: "lsi", ownerUserId: 1, archivedAt: null, plan: "trial" });
  rows("workspace_settings").push({ workspaceId: WS, timezone: "UTC", socialAutopilotMode: "off", socialAutopilotDailyCap: 50 });
});

/* ── Email clicks ──────────────────────────────────────────────────────── */

describe("a mail scanner that follows a link has not clicked it", () => {
  const LINK = "https://example.com/pricing";
  let base = "";
  let server: ReturnType<ReturnType<typeof express>["listen"]>;
  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    registerEmailTrackingRoutes(app);
    registerUnipileWebhookRoutes(app);
    server = app.listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => { server?.close(); });
  beforeEach(() => {
    rows("email_drafts").push({
      id: 31, workspaceId: WS, sequenceId: 60, enrollmentId: 11, status: "sent", trackingToken: "trk-1", sentAt: ago(HOUR), toLeadId: 70,
      openCount: 0, machineOpenCount: 0, clickCount: 0, lastOpenedAt: null, lastClickedAt: null,
    });
  });
  const draft = () => row("email_drafts", 31);
  const events = () => rows("email_tracking_events");
  const clicked = () => conditionMet(h.db, { id: 11, workspaceId: WS, contactId: 8, leadId: null, prospectId: null, startedAt: new Date(0) }, "clicked");
  const visit = async (userAgent: string, method = "GET") => {
    const before = events().length;
    const res = await fetch(`${base}/api/track/click/trk-1?url=${encodeURIComponent(LINK)}&sig=${clickSignature("trk-1", LINK)}`, { method, redirect: "manual", headers: { "user-agent": userAgent } });
    await vi.waitFor(() => expect(events().length).toBe(before + 1));
    // The counters are written after the event row.
    await new Promise((r) => setTimeout(r, 20));
    return res;
  };

  it("our own links: the scanner still gets the page, is kept as an event, and answers No to \"If clicked\"", async () => {
    const res = await visit("Mozilla/5.0 (compatible; Barracuda Sentinel)");
    expect([res.status, res.headers.get("location")]).toEqual([302, LINK]);
    expect(draft()).toMatchObject({ clickCount: 0, lastClickedAt: null });
    expect(events()).toMatchObject([{ draftId: 31, type: "click", url: LINK, isMachine: true, machineReason: "known_scanner" }]);
    expect(await clicked()).toBe(false);
    expect(h.rescored).toEqual([]);
  });

  it("a person's click counts, answers Yes and re-scores the lead (control)", async () => {
    await visit(BROWSER);
    expect(draft().clickCount).toBe(1);
    expect(draft().lastClickedAt).toBeInstanceOf(Date);
    expect(events()).toMatchObject([{ type: "click", isMachine: false, machineReason: null }]);
    expect(await clicked()).toBe(true);
    expect(h.rescored).toEqual([[WS, 70]]);
  });

  it("nor does an ordinary-looking browser seconds after the send, a probe, or a second visit in the same moment", async () => {
    draft().sentAt = ago(4_000);
    await visit(BROWSER);
    draft().sentAt = ago(HOUR);
    await visit(BROWSER, "HEAD");
    expect(events().map((e) => e.machineReason)).toEqual(["prefetch_window", "head_probe"]);
    expect(draft().clickCount).toBe(0);
    await visit(BROWSER);
    await visit(BROWSER);
    expect(events().at(-1)).toMatchObject({ isMachine: true, machineReason: "duplicate_fetch" });
    expect(draft().clickCount).toBe(1);
  });

  const hook = async (over: Record<string, unknown>) => {
    const before = events().length;
    await fetch(`${base}/api/unipile/email-tracking-webhook`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "mail_link_clicked", tracking_id: "trk-1", url: LINK, date: new Date().toISOString(), ...over }) });
    if (over.tracking_id) { await new Promise((r) => setTimeout(r, 60)); return; }
    await vi.waitFor(() => expect(events().length).toBe(before + 1));
    await new Promise((r) => setTimeout(r, 20));
  };

  it("a connected mailbox's report goes by the same rule, and a scanner doesn't reach the sequence's own total", async () => {
    await hook({ user_agent: "Mimecast URL Protect" });
    await hook({ date: new Date(draft().sentAt.getTime() + 2_000).toISOString() });
    expect(draft()).toMatchObject({ clickCount: 0, lastClickedAt: null });
    expect(events().map((e) => [e.type, e.url, e.isMachine])).toEqual([["click", LINK, true], ["click", LINK, true]]);
    expect(h.bumps).toEqual([]);
    // A person's, with no client named: the event's silence is no clue.
    await hook({});
    expect(draft().clickCount).toBe(1);
    expect(h.bumps).toEqual([[WS, 60, "totalClicked"]]);
    expect(h.rescored).toEqual([[WS, 70]]);
    expect(await clicked()).toBe(true);
  });

  it("an email this app doesn't know records nothing", async () => {
    await hook({ tracking_id: "someone-else" });
    expect(events()).toEqual([]);
    expect(h.bumps).toEqual([]);
  });

  it("the daily opens-and-clicks charts show people only", async () => {
    for (const [type, isMachine] of [["click", true], ["click", false], ["open", true], ["open", true], ["open", false]] as const) {
      rows("email_tracking_events").push({ id: events().length + 1, workspaceId: WS, draftId: 31, type, isMachine, createdAt: new Date() });
    }
    const series = await caller().smtpConfig.getTrackingTimeSeries({ days: 7 });
    expect(series.reduce((n, p) => [n[0] + p.opens, n[1] + p.clicks], [0, 0])).toEqual([1, 1]);
    const { dailyBreakdown } = await caller().smtpConfig.getAnalyticsSummary();
    expect(dailyBreakdown).toMatchObject([{ opens: 1, clicks: 1 }]);
  });
});

/* ── LinkedIn invitations ──────────────────────────────────────────────── */

describe("an invitation belongs to the account that sent it", () => {
  const prospect = { id: 9, workspaceId: WS, campaignId: 7, personProspectId: 50, firstName: "Dana", lastName: "Reyes", email: null, linkedinUrl: "https://www.linkedin.com/in/dana-reyes" } as any;
  const step = () => dispatchLinkedInStep({ workspaceId: WS, campaignId: 7, campaignOwnerUserId: 20, prospect, body: "Hi Dana, a quick note.", stepIndex: 0 });
  const invite = (id: number, over: Record<string, unknown> = {}) => rows("unipile_invites").push({ id, workspaceId: WS, userId: 21, unipileAccountId: "acct-2", recipientProviderId: "dana-reyes", status: "pending", sentAt: ago(2 * DAY), ...over });
  const mine = { userId: 20, unipileAccountId: "acct-1" };
  beforeEach(() => {
    rows("unipile_accounts").push(
      { id: 1, workspaceId: WS, userId: 20, unipileAccountId: "acct-1", provider: "LINKEDIN" },
      { id: 2, workspaceId: WS, userId: 21, unipileAccountId: "acct-2", provider: "LINKEDIN" },
    );
  });
  const connected = () => rows("prospect_linkedin_enrichments").push({ id: 1, workspaceId: WS, prospectId: 50, linkedinSourceAccountId: "acct-1", linkedinConnectionDegree: "FIRST_DEGREE" });

  it("a colleague's, accepted or waiting, ends the step: no message from someone they aren't connected to, no second invitation", async () => {
    invite(1, { status: "accepted" });
    expect(await step()).toEqual({ kind: "skipped", reason: ALREADY_INVITED_BY_COLLEAGUE });
    row("unipile_invites", 1).status = "pending";
    expect(await step()).toEqual({ kind: "skipped", reason: ALREADY_INVITED_BY_COLLEAGUE });
    expect([h.dms, h.invites]).toEqual([[], []]);
    expect(rows("unipile_invites")).toHaveLength(1);
  });

  it("but someone this account is connected to gets the message, whoever else invited them", async () => {
    invite(1);
    connected();
    expect(await step()).toMatchObject({ kind: "sent", via: "message" });
    expect(h.dms[0].accountId).toBe("acct-1");
  });

  it("this account's own invitation decides, though a colleague's is newer", async () => {
    invite(1, { ...mine, status: "pending" });
    invite(2, { status: "accepted", sentAt: ago(HOUR) });
    expect(await step()).toMatchObject({ kind: "deferred", stopChannel: false });
    row("unipile_invites", 1).status = "accepted";
    row("unipile_invites", 2).status = "declined";
    expect(await step()).toMatchObject({ kind: "sent", via: "message" });
  });

  it("an invitation this rep sent before connecting LinkedIn again is still theirs; one from a second account of theirs is not", async () => {
    invite(1, { userId: 20, unipileAccountId: "acct-old", status: "accepted" });
    expect(await step()).toMatchObject({ kind: "sent", via: "message" });
    rows("unipile_accounts").push({ id: 3, workspaceId: WS, userId: 20, unipileAccountId: "acct-old", provider: "LINKEDIN" });
    h.db.rowsOf("unipile_messages").length = 0;
    expect(await step()).toMatchObject({ kind: "skipped" });
  });

  it("nobody has invited them, or only another workspace has: the invitation goes (control)", async () => {
    invite(1, { workspaceId: OTHER });
    expect(await step()).toMatchObject({ kind: "sent", via: "invite" });
    expect(h.invites).toHaveLength(1);
  });

  it("an accepted request is noted on the invitation from that account, not on a colleague's", async () => {
    invite(1, mine);
    invite(2);
    invite(3, { userId: 20, unipileAccountId: "acct-old" });
    await handleNewRelation({ account_id: "acct-1", user_provider_id: "ACoAAB-dana", user_public_identifier: "dana-reyes", user_full_name: "Dana Reyes" } as any);
    expect(rows("unipile_invites").map((i) => i.status)).toEqual(["accepted", "pending", "accepted"]);
  });
});

/* ── Found addresses ───────────────────────────────────────────────────── */

describe("an address Velocity found reaches the person's other records", () => {
  const OLD = "ann@acme.example", NEW = "ann@newco.example";
  const person = () => row("prospects", 301), contact = () => row("contacts", 8), lead = () => row("leads", 70);
  beforeEach(() => {
    rows("prospects").push({
      id: 301, workspaceId: WS, firstName: "Ann", lastName: "Lee", email: null, emailStatus: null, company: "Newco", companyDomain: "newco.example", title: "CFO", phone: "+15550100",
      linkedinUrl: "https://www.linkedin.com/in/ann-lee", linkedContactId: 8, linkedLeadId: 70, fieldProvenance: null, enrichmentData: { scraped: true }, verificationStatus: "verified", catchAllEmail: null,
    });
    rows("contacts").push({ id: 8, workspaceId: WS, firstName: "Ann", lastName: "Lee", email: null, personProspectId: null, emailVerificationStatus: null, emailVerifiedAt: null, customFields: null });
    rows("leads").push({ id: 70, workspaceId: WS, firstName: "Ann", lastName: "Lee", email: null, customFields: null });
  });
  const share = (from: string | null, to: string, status: string | null = "valid") =>
    shareFoundAddress(h.db, WS, { id: 301, email: from, linkedinUrl: null, companyDomain: "newco.example", linkedContactId: 8, linkedLeadId: 70 }, { email: to, status, at: status ? new Date(5) : null });

  it("found while filling in someone's details: the linked contact had none, and gets it with its check", async () => {
    h.found = NEW;
    await runComprehensiveEnrichment({ workspaceId: WS, prospectId: 301, userId: 1, trigger: "test", queueLinkedInJob: false });
    expect(person()).toMatchObject({ email: NEW, emailStatus: "valid" });
    expect(contact()).toMatchObject({ email: NEW, emailVerificationStatus: "valid" });
    expect(contact().emailVerifiedAt).toEqual(person().emailVerifiedAt);
    // Not a lead with none of its own: only a lead still holding the old one follows.
    expect(lead().email).toBeNull();
    expect(rows("activities")).toMatchObject([{ type: "system", relatedType: "prospect", relatedId: 301, subject: "New email address shared" }]);
  });

  it("found by a campaign, by a row matched to the person, and by a people search: the same", async () => {
    const clear = () => { Object.assign(person(), { email: null, emailStatus: null, fieldProvenance: null }); Object.assign(contact(), { email: null, emailVerificationStatus: null }); };
    await mergeIntoPerson(WS, 301, { email: NEW, emailVerification: "valid", source: "test" });
    expect(contact()).toMatchObject({ email: NEW, emailVerificationStatus: "valid" });
    clear();
    await upsertPersonForRow(WS, { id: 1, campaignId: 7, sourceType: "web", firstName: "Ann", lastName: "Lee", email: NEW, linkedinUrl: "https://www.linkedin.com/in/ann-lee", phone: null, title: null, companyName: null, companyDomain: null });
    // Nobody checked this one, and the contact says so.
    expect(contact()).toMatchObject({ email: NEW, emailVerificationStatus: null, emailVerifiedAt: null });
    clear();
    await persistAsProspects(WS, 9, [found({ email: NEW })]);
    expect(person().email).toBe(NEW);
    expect(contact().email).toBe(NEW);
  });
  const found = (over: Record<string, unknown>) => ({
    firstName: "Ann", lastName: "Lee", title: null, companyName: "Newco", companyDomain: null, linkedinUrl: "https://www.linkedin.com/in/ann-lee", phone: null, location: null,
    sourceUrls: [], sourceRows: [], sources: new Set(["web"]), conflicts: {}, score: 90, tier: "high", status: "verified", notes: [], linkedinUrlVerified: false, ...over,
  }) as unknown as ScoredCandidate;

  it("a contact and a lead still holding the replaced address follow; one with an address of its own never does", async () => {
    contact().email = "Ann@Acme.example"; lead().email = OLD;
    rows("contacts").push({ id: 9, workspaceId: WS, email: "ann@home.example", personProspectId: 301, customFields: null }, { id: 10, workspaceId: OTHER, email: OLD, personProspectId: 301, customFields: null });
    expect(await share(OLD, NEW)).toEqual({ contacts: 1, leads: 1 });
    expect([contact().email, lead().email, row("contacts", 9).email, row("contacts", 10).email]).toEqual([NEW, NEW, "ann@home.example", OLD]);
  });

  it("nor when it is their only contact, or the lead has an address of its own", async () => {
    contact().email = "ann@home.example"; lead().email = "ann@home.example";
    expect(await share(OLD, NEW)).toEqual({ contacts: 0, leads: 0 });
    expect(await share(null, NEW)).toEqual({ contacts: 0, leads: 0 });
    expect([contact().email, lead().email]).toEqual(["ann@home.example", "ann@home.example"]);
  });

  it("a contact's checked address gives way only to a checked one", async () => {
    Object.assign(contact(), { email: OLD, emailVerificationStatus: "valid" });
    expect(await share(OLD, NEW, "risky")).toEqual({ contacts: 0, leads: 0 });
    expect(contact().email).toBe(OLD);
    expect(await share(OLD, NEW)).toEqual({ contacts: 1, leads: 0 });
  });

  it("\"has left the company\" goes when the new address is somewhere else, and stays for a second one at the same company", async () => {
    contact().email = OLD; contact().customFields = { departed: true, departedSource: "reply #4", tier: "A" };
    lead().email = OLD; lead().customFields = { departed: true };
    await share(OLD, "ann.lee@acme.example");
    expect([contact().email, contact().customFields.departed, lead().customFields.departed]).toEqual(["ann.lee@acme.example", true, true]);
    await share("ann.lee@acme.example", NEW);
    expect(contact().customFields).toEqual({ departed: false, departedSource: "reply #4", tier: "A" });
    expect(lead().customFields).toEqual({ departed: false });
  });

  it("not for someone who opted out, and not an address another contact already has", async () => {
    contact().email = OLD;
    rows("email_suppressions").push({ id: 1, workspaceId: WS, email: OLD, reason: "unsubscribe" });
    expect(await share(OLD, NEW)).toEqual({ contacts: 0, leads: 0 });
    rows("email_suppressions")[0].reason = "bounce";
    rows("contacts").push({ id: 9, workspaceId: WS, email: NEW, customFields: null });
    expect(await share(OLD, NEW)).toEqual({ contacts: 0, leads: 0 });
    row("contacts", 9).workspaceId = OTHER;
    expect(await share(OLD, NEW)).toEqual({ contacts: 1, leads: 0 });
  });

  it("a people search that meets someone by LinkedIn profile doesn't replace an address that said no", async () => {
    person().email = OLD;
    person().fieldProvenance = { email: { source: "web", confidence: 1, at: "2026-01-01T00:00:00.000Z" } };
    contact().email = OLD;
    rows("email_suppressions").push({ id: 1, workspaceId: WS, email: OLD, reason: "unsubscribe" });
    await persistAsProspects(WS, 9, [found({ email: NEW })]);
    expect([person().email, contact().email]).toEqual([OLD, OLD]);
    expect(person().lastDiscoveryRunId).toBe(9);
    // A bounce is about the address, not the person (control).
    rows("email_suppressions")[0].reason = "bounce";
    await persistAsProspects(WS, 9, [found({ email: NEW })]);
    expect([person().email, contact().email]).toEqual([NEW, NEW]);
  });

  it("nothing found, or the same address again, changes nothing; and a failure here never undoes the find", async () => {
    contact().email = OLD;
    expect(await share(OLD, "ANN@acme.example")).toEqual({ contacts: 0, leads: 0 });
    expect(rows("activities")).toEqual([]);
    const real = h.db.select;
    h.db.select = () => { throw new Error("deadlock"); };
    expect(await share(OLD, NEW)).toEqual({ contacts: 0, leads: 0 });
    h.db.select = real;
  });
});

/* ── Deal reports ──────────────────────────────────────────────────────── */

describe("a deal's last activity, in reports and to Elsie", () => {
  // Fixed days well in the past, at noon UTC, the workspace's zone.
  const on = (day: string) => new Date(`${day}T12:00:00Z`);
  const act = (relatedId: number, day: string | Date, over: Record<string, unknown> = {}) => rows("activities").push({
    id: rows("activities").length + 1, workspaceId: WS, type: "call", relatedType: "opportunity", relatedId, occurredAt: day instanceof Date ? day : on(day), ...over,
  });
  beforeEach(() => {
    const deal = (id: number, value: number, lastActivityAt: Date | null, workspaceId = WS) => rows("opportunities").push({ id, workspaceId, name: `D${id}`, stage: "discovery", value, winProb: 20, ownerUserId: 1, daysInStage: 0, createdAt: on("2026-01-02"), lastActivityAt });
    deal(1, 10, on("2026-03-02")); deal(2, 20, null); deal(3, 40, on("2026-05-20")); deal(4, 80, null); deal(5, 1000, null, OTHER);
    act(1, "2026-04-06"); act(1, "2026-04-15", { type: "note" });
    act(2, "2026-04-07", { type: "meeting" });
    act(3, "2026-02-03");
    // None of these is someone in touch about deal 4.
    act(4, "2026-06-01", { type: "system" }); act(4, new Date(Date.now() + 9 * DAY)); act(4, "2026-06-01", { relatedType: "lead" }); act(4, "2026-06-01", { workspaceId: OTHER });
  });
  const run = (spec: Record<string, unknown>) => runSpec(WS, { object: "deals", columns: ["name", "lastActivityAt"], filters: [], limit: 50, ...spec } as never);
  const names = (r: { rows: Record<string, unknown>[] }) => r.rows.map((x) => x.name);
  const filter = (op: string, value?: string) => ({ filters: [{ field: "lastActivityAt", op, value }] });

  it("is the newest call, meeting, note or reply, and blank when there is none", async () => {
    const r = await run({ sort: { field: "name", dir: "asc" } });
    expect(r.rows).toEqual([
      { name: "D1", lastActivityAt: on("2026-04-15") }, { name: "D2", lastActivityAt: on("2026-04-07") },
      { name: "D3", lastActivityAt: on("2026-05-20") }, { name: "D4", lastActivityAt: null },
    ]);
    expect(r.total).toBe(4);
  });

  it("sorts, filters and counts by it, shown or not", async () => {
    expect(names(await run({ columns: ["name"], sort: { field: "lastActivityAt", dir: "desc" } })).slice(0, 3)).toEqual(["D3", "D1", "D2"]);
    const april = await run({ columns: ["name", "value"], filters: [{ field: "lastActivityAt", op: "gte", value: "2026-04-07" }, { field: "lastActivityAt", op: "lte", value: "2026-04-15" }], sort: { field: "name", dir: "asc" } });
    expect(names(april)).toEqual(["D1", "D2"]);
    expect(april).toMatchObject({ total: 2, totals: { value: 30 } });
    expect(names(await run(filter("eq", "2026-04-15")))).toEqual(["D1"]);
    expect(names(await run(filter("lt", "2026-04-15T12:00:00Z")))).toEqual(["D2"]);
    expect(names(await run(filter("is_empty")))).toEqual(["D4"]);
    expect(names(await run(filter("not_empty")))).toEqual(["D1", "D2", "D3"]);
  });

  it("groups by it, one row a deal however much was logged", async () => {
    const r = await run({ columns: ["lastActivityAt"], groupBy: "lastActivityAt", groupBucket: "month", aggregate: "sum_value", aggregateField: "value" });
    expect(r.rows).toEqual([{ group: "Apr 2026", agg: 30, n: 2 }, { group: "May 2026", agg: 40, n: 1 }, { group: "(no date)", agg: 80, n: 1 }]);
    expect(r.totals).toEqual({ agg: 150, n: 4 });
    // Grouping by something else still filters by it.
    expect((await run({ columns: ["stage"], groupBy: "stage", aggregate: "count", ...filter("not_empty") })).rows).toEqual([{ group: "discovery", agg: 3, n: 3 }]);
  });

  it("a report that doesn't ask for it reads the deals alone (control)", async () => {
    const real = h.db.select;
    const asked: string[][] = [];
    h.db.select = (p?: Record<string, unknown>) => { asked.push(Object.keys(p ?? {})); return real(p); };
    await run({ columns: ["name"] });
    h.db.select = real;
    expect(asked).toEqual([["name"], ["n"]]);
  });

  it("Elsie answers with the same dates", async () => {
    const ask = (spec: Record<string, unknown>) => runExplorerQuery(WS, { entity: "deals", ...spec }, { userId: 1, role: "admin" });
    expect((await ask({ select: ["name", "lastActivityAt"], sort: [{ by: "lastActivityAt", direction: "desc" }], limit: 2 })).rows)
      .toEqual([{ name: "D3", lastActivityAt: on("2026-05-20") }, { name: "D1", lastActivityAt: on("2026-04-15") }]);
    const quiet = await ask({ select: ["name"], filters: [{ column: "lastActivityAt", op: "lt", value: "2026-04-10T00:00:00Z" }] });
    expect(quiet).toEqual({ rows: [{ name: "D2" }], total: 1 });
    expect((await ask({ select: ["name"], filters: [{ column: "lastActivityAt", op: "is_null" }] })).rows).toEqual([{ name: "D4" }]);
    expect((await ask({ aggregate: [{ fn: "max", column: "lastActivityAt", as: "newest" }] })).rows).toEqual([{ newest: on("2026-05-20") }]);
    // A question that doesn't name it is answered as before (control).
    expect((await ask({ aggregate: [{ fn: "count" }] })).rows).toEqual([{ count: 4 }]);
  });

  it("the SQL MySQL receives: one summary joined once, and the same expression grouped by as is selected", async () => {
    const sent: { sql: string; params: unknown[] }[] = [];
    const fake = h.db;
    h.db = drizzle(async (text, params) => { sent.push({ sql: text, params }); return { rows: [] }; });
    const NEWER = "(case when `opportunities`.`lastActivityAt` is null then `deal_touches`.`touchedAt` when `deal_touches`.`touchedAt` > `opportunities`.`lastActivityAt` then `deal_touches`.`touchedAt` else `opportunities`.`lastActivityAt` end)";
    const JOIN = "from `opportunities` left join (select `relatedId`, max(`occurredAt`) as `touchedAt` from `activities` where (`activities`.`workspaceId` = ? and `activities`.`relatedType` = ? and `activities`.`type` <> ? and `activities`.`occurredAt` <= ?) group by `activities`.`relatedId`) `deal_touches` on `deal_touches`.`relatedId` = `opportunities`.`id`";
    try {
      await run({ filters: [{ field: "lastActivityAt", op: "gte", value: "2026-04-07" }], sort: { field: "lastActivityAt", dir: "desc" } });
      await run({ columns: ["lastActivityAt"], groupBy: "lastActivityAt", groupBucket: "week", aggregate: "count" });
    } finally { h.db = fake; }
    const flat = sent.find((q) => q.sql.startsWith("select `opportunities`.`name`"))!;
    expect(flat.sql).toBe(`select \`opportunities\`.\`name\`, ${NEWER} ${JOIN} where (\`opportunities\`.\`workspaceId\` = ? and ${NEWER} >= ?) order by ${NEWER} desc limit ?`);
    // Dates leave as MySQL's own text, in UTC, the computed one's bound included.
    expect(flat.params.filter((p) => p instanceof Date)).toEqual([]);
    expect(flat.params).toContain("2026-04-07 00:00:00.000");
    const slots = sent.find((q) => q.sql.includes("unix_timestamp"))!.sql;
    expect(slots.split(`floor(unix_timestamp(${NEWER}) / ?)`)).toHaveLength(3);
    expect(slots).toContain(JOIN);
  });
});
