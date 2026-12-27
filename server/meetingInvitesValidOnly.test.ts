/**
 * Owner, 2026-12-27: "meeting invites should only go to valid addresses", the
 * rule campaign email already follows (emailGate.test.ts).
 *
 *   1 · an address that isn't marked valid is held, and no confirm gets past it;
 *   2 · the person's valid address in People is used instead of the old copy a
 *       proposal was written with, so a held one is not stuck;
 *   3 · people who gave us their address themselves are not held;
 *   4 · the autopilot, Propose, Approve & send all, Home and the page agree.
 *
 * Real routers and scheduler over an in-memory database that evaluates their
 * SQL. Made-up people only.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, emailed: [] as any[], audits: [] as any[] };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async (r: any) => { h.audits.push(r); } }));
vi.mock("./_core/llm", async (a) => ({ ...(await a<typeof import("./_core/llm")>()), invokeLLM: async () => { throw new Error("no model in tests"); } }));
vi.mock("./services/brandContext", async (a) => ({ ...(await a<typeof import("./services/brandContext")>()), buildBrandContext: async () => "" }));
vi.mock("./calendarAdapter", async (a) => ({
  ...(await a<typeof import("./calendarAdapter")>()),
  createCalendarAdapter: () => ({ listEvents: async () => [], createEvent: async () => { throw new Error("nothing goes on the calendar"); } }),
}));
vi.mock("./services/meetingProposalEmail", async (a) => ({
  ...(await a<typeof import("./services/meetingProposalEmail")>()),
  sendProposalEmail: async (input: any) => { h.emailed.push(input.meeting.contactEmail); return { ok: true, fromEmail: "owner@lsi.example", messageId: `m${h.emailed.length}` }; },
}));
vi.mock("./routers/are/execution", async (a) => ({ ...(await a<typeof import("./routers/are/execution")>()), attributeMeetingBookingToAre: async () => {} }));
vi.mock("./services/outboundPause", async (a) => ({
  ...(await a<typeof import("./services/outboundPause")>()),
  isOutboundPaused: async () => false, assertOutboundNotPaused: async () => {}, assertOutboundNotPausedFor: async () => {},
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { INVITE_OVERRIDES, meetingRefusalShort, meetingRefusalText } from "@shared/meetingInviteRefusal";
import { runMeetingAutopilotForWorkspace, sendMeetingInvite, __resetLiveBusyCacheForTests } from "./services/meetingScheduler";
import { newestEmailVerdicts } from "./services/personStanding";
import { SEND_ALLOWLIST } from "./services/assistantActionCatalog";

const WS = 2;
const ME = 1;
const NOW = new Date("2026-12-07T15:00:00Z");
const WED = "2026-12-09T15:00:00.000Z";
const THU = "2026-12-10T15:00:00.000Z";

const rows = (t: string) => h.db.rowsOf(t) as any[];
const caller = () => appRouter.createCaller({
  user: { id: ME, openId: "u", email: "owner@lsi.example", name: "Owner", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);

let nextId = 1000;
const email = (first: string) => `${first.toLowerCase()}@example.org`;
function person(first: string, emailStatus: string | null, over: Record<string, unknown> = {}) {
  const id = nextId++;
  rows("prospects").push({
    id, workspaceId: WS, firstName: first, lastName: "Test", email: email(first), company: `Co ${id}`, title: "VP", linkedinUrl: null, companyDomain: null,
    confidenceScore: 50, verificationStatus: null, emailStatus, emailVerifiedAt: null, linkedContactId: null, linkedLeadId: null,
    createdAt: new Date(), updatedAt: new Date(), ...over,
  });
  return id;
}
function contact(address: string, status: string | null, over: Record<string, unknown> = {}) {
  const id = nextId++;
  rows("contacts").push({ id, workspaceId: WS, email: address, emailVerificationStatus: status, emailVerifiedAt: null, personProspectId: null, linkedinUrl: null, companyDomain: null, ...over });
  return id;
}
function proposal(to: string | null, over: Record<string, unknown> = {}) {
  const id = nextId++;
  rows("meetings").push({
    id, workspaceId: WS, ownerUserId: ME, relatedType: "prospect", relatedId: null, contactName: "Ada Test", contactEmail: to, company: "Co",
    title: `Intro ${id}`, status: "proposed", disposition: null, attendeeResponse: null, attendeeRespondedAt: null, proposedTimes: [WED, THU],
    scheduledAt: null, durationMin: 30, meetingUrl: null, inviteMessage: "Hi", source: "ai", inviteSent: false, proposalToken: null, proposalSentAt: null,
    minutes: null, createdAt: new Date(NOW.getTime() + id), updatedAt: new Date(), ...over,
  });
  return id;
}
const row = (id: number) => rows("meetings").find((m) => m.id === id);
const send = (id: number, anyway?: ("declined_before" | "public_holiday")[]) => caller().meetings.approveAndSend({ id, ...(anyway ? { anyway } : {}) });
const listed = async (id: number) => (await caller().meetings.list({ statuses: ["proposed"] })).find((m) => m.id === id)!;
const HELD = { sent: false, reason: "unconfirmed_address" };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  __resetLiveBusyCacheForTests();
  h.db = makeSqlFakeDb({ roles: { [WS]: "admin" }, wsId: () => WS });
  h.emailed = [];
  h.audits = [];
  rows("workspaces").push({ id: WS, name: "LSI Media", slug: "lsi", ownerUserId: ME, archivedAt: null, plan: "trial" });
  rows("workspace_settings").push({ id: 1, workspaceId: WS, meetingAutopilotMode: "approval", timezone: "America/New_York" });
  rows("users").push({ id: ME, name: "Owner", email: "owner@lsi.example" });
  rows("calendar_accounts").push({ id: 2, workspaceId: WS, userId: ME, calendarId: null, unipileAccountId: "acc", provider: "outlook" });
});
afterAll(() => { vi.useRealTimers(); });

/* ── what "marked valid" means ────────────────────────────────────────── */

describe("an invite goes only to an address marked valid", () => {
  it("every other answer holds it, and so does no answer; valid goes", async () => {
    for (const [name, status, says] of [["Nil", null, "unchecked"], ["Unk", "unknown", "unchecked"], ["All", "accept_all", "accept_all"], ["Ris", "risky", "risky"]] as const) {
      const id = proposal(email(name), { relatedId: person(name, status) });
      expect(await send(id), name).toMatchObject(HELD);
      expect(row(id), name).toMatchObject({ status: "proposed", proposalSentAt: null });
      expect((await listed(id)).addressUnconfirmed, name).toBe(says);
    }
    // Nobody on record has this address at all.
    expect(await send(proposal("stranger@example.org"))).toMatchObject(HELD);
    expect(h.emailed).toEqual([]);
    expect(await send(proposal(email("Val"), { relatedId: person("Val", "valid") }))).toMatchObject({ sent: true });
    expect(h.emailed).toEqual([email("Val")]);
  });

  it("no confirm gets past it, and invalid is still its own reason", async () => {
    const id = proposal(email("All"), { relatedId: person("All", "accept_all") });
    expect(await send(id, ["declined_before", "public_holiday"])).toMatchObject(HELD);
    expect(await sendMeetingInvite(WS, id, undefined, { anyway: INVITE_OVERRIDES })).toMatchObject(HELD);
    await expect(caller().meetings.approveAndSend({ id, anyway: ["unconfirmed_address"] as never })).rejects.toThrow();
    const dead = proposal(email("Dead"), { relatedId: person("Dead", "invalid") });
    expect(await send(dead)).toMatchObject({ sent: false, reason: "invalid_address" });
    expect(await listed(dead)).toMatchObject({ addressInvalid: true, addressUnconfirmed: null });
    expect(h.emailed).toEqual([]);
  });

  it("is free to go the moment the address is confirmed", async () => {
    const who = person("Unk", "unknown");
    const id = proposal(email("Unk"), { relatedId: who });
    expect(await send(id)).toMatchObject(HELD);
    rows("prospects").find((p) => p.id === who).emailStatus = "valid";
    expect(await listed(id)).toMatchObject({ addressUnconfirmed: null, addressInvalid: false });
    expect(await send(id)).toMatchObject({ sent: true });
  });

  it("the newest check counts, whichever record holds it; at the same moment the more careful one does", async () => {
    const said = async (address: string) => (await newestEmailVerdicts(h.db, WS, [address.toUpperCase()])).get(address);
    person("Ann", "accept_all", { emailVerifiedAt: new Date("2026-01-01") });
    contact(email("Ann"), "valid", { emailVerifiedAt: new Date("2026-06-01") });
    expect(await said(email("Ann"))).toBe("valid");
    person("Bea", "valid", { emailVerifiedAt: new Date("2026-01-01") });
    contact(email("Bea"), "accept_all", { emailVerifiedAt: new Date("2026-06-01") });
    expect(await said(email("Bea"))).toBe("accept_all");
    expect(await send(proposal(email("Bea")))).toMatchObject(HELD);
    person("Cam", "valid");
    contact(email("Cam"), "risky");
    expect(await said(email("Cam"))).toBe("risky");
    person("Dee", "risky");
    contact(email("Dee"), "valid");
    contact(email("Dee"), "invalid");
    expect(await said(email("Dee"))).toBe("invalid");
    // "unknown" is no answer, however new: the one before it stands.
    person("Eve", "valid", { emailVerifiedAt: new Date("2026-01-01") });
    contact(email("Eve"), "unknown", { emailVerifiedAt: new Date("2026-06-01") });
    expect(await said(email("Eve"))).toBe("valid");
    // Another workspace's check says nothing here.
    person("Fay", "valid", { workspaceId: 9 });
    expect(await said(email("Fay"))).toBeUndefined();
    expect(await send(proposal(email("Fay")))).toMatchObject(HELD);
  });
});

/* ── the address now on their record ──────────────────────────────────── */

describe("a held proposal takes the person's valid address", () => {
  const OLD = "ada.old@example.org";

  it("the list shows it before anything changes; sending goes there, and the proposal keeps it", async () => {
    const who = person("Ada", "valid");
    const id = proposal(OLD, { relatedId: who });
    expect(await listed(id)).toMatchObject({ contactEmail: email("Ada"), writtenForEmail: OLD, addressUnconfirmed: null });
    expect(row(id).contactEmail).toBe(OLD); // reading changes nothing
    expect(await send(id)).toMatchObject({ sent: true });
    expect(h.emailed).toEqual([email("Ada")]);
    expect(row(id).contactEmail).toBe(email("Ada"));
    expect(h.audits).toContainEqual(expect.objectContaining({ entityType: "meeting", entityId: id, before: { contactEmail: OLD }, after: expect.objectContaining({ contactEmail: email("Ada") }) }));
  });

  it("whatever was wrong with the old one, missing included, and from a contact or a lead too", async () => {
    contact(OLD, "invalid");
    expect(await send(proposal(OLD, { relatedId: person("Ada", "valid") }))).toMatchObject({ sent: true });
    expect(await send(proposal(null, { relatedId: person("Bo", "valid") }))).toMatchObject({ sent: true });
    expect(await send(proposal(OLD, { relatedType: "contact", relatedId: contact("cy@example.org", "valid") }))).toMatchObject({ sent: true });
    // A lead holds no verdict of its own: its address is valid because People says so.
    rows("leads").push({ id: 70, workspaceId: WS, email: "di@example.org", customFields: null });
    person("Di", "valid");
    expect(await send(proposal(OLD, { relatedType: "lead", relatedId: 70 }))).toMatchObject({ sent: true });
    expect(h.emailed).toEqual([email("Ada"), email("Bo"), "cy@example.org", "di@example.org"]);
  });

  it("not when the new one isn't valid either, is a shared inbox, or belongs to another workspace's record", async () => {
    // The other workspace's person has an address that happens to be valid here too: still not this record's.
    contact(email("Far"), "valid");
    const cases = [
      person("Ada", "accept_all"),
      person("Info", "valid", { email: "info@example.org" }),
      person("Far", "valid", { workspaceId: 9 }),
    ];
    for (const relatedId of cases) {
      const id = proposal(OLD, { relatedId });
      expect(await send(id)).toMatchObject(HELD);
      expect(row(id).contactEmail).toBe(OLD);
      expect((await listed(id)).contactEmail).toBe(OLD);
    }
    expect(h.emailed).toEqual([]);
  });

  it("not for someone who opted out at the old address", async () => {
    const id = proposal(OLD, { relatedId: person("Ada", "valid") });
    rows("email_suppressions").push({ id: 1, workspaceId: WS, email: OLD, reason: "unsubscribe", prospectId: null });
    expect(await send(id)).toMatchObject(HELD);
    expect(h.emailed).toEqual([]);
    expect(row(id).contactEmail).toBe(OLD);
  });

  it("a valid address stays, whatever else is on the record", async () => {
    contact(OLD, "valid");
    expect(await send(proposal(OLD, { relatedId: person("Ada", "valid") }))).toMatchObject({ sent: true });
    expect(h.emailed).toEqual([OLD]);
  });

  it("a no given at the old address still stands, and so does an invite already out to the new one", async () => {
    rows("email_replies").push({ id: 1, workspaceId: WS, fromEmail: OLD, subject: "Declined: Intro @ Tue", receivedAt: new Date("2026-12-01T10:00:00Z"), meetingId: null });
    const ada = person("Ada", "valid");
    const id = proposal(OLD, { relatedId: ada });
    expect((await listed(id)).declinedAt).toEqual(new Date("2026-12-01T10:00:00Z"));
    expect(await send(id)).toMatchObject({ sent: false, reason: "declined_before" });
    const bo = person("Bo", "valid");
    proposal(email("Bo"), { status: "invited", proposalSentAt: new Date() });
    expect(await send(proposal("bo.old@example.org", { relatedId: bo }))).toMatchObject({ sent: false, reason: "already_invited" });
    expect(h.emailed).toEqual([]);
  });
});

/* ── people who gave us the address ───────────────────────────────────── */

describe("not held: people who gave us their address themselves", () => {
  it("their own reply, and a time they already agreed", async () => {
    expect(await send(proposal("wrote@example.org", { source: "inbound" }))).toMatchObject({ sent: true });
    // The calendar in these tests refuses everything, which is how we see it was asked.
    expect(await send(proposal("agreed@example.org", { scheduledAt: new Date(WED) }))).toMatchObject({ reason: "provider_error" });
  });

  it("an address given on a phone call is written to as given, during the call and after it", async () => {
    const who = person("Ada", "valid");
    const during = proposal("ada.home@example.org", { relatedId: who });
    expect(await sendMeetingInvite(WS, during, WED, { anyway: INVITE_OVERRIDES, gaveAddress: true })).toMatchObject({ sent: true });
    // The email could not go out on the call; a person approves it later.
    const after = proposal("bo.home@example.org", { relatedId: person("Bo", "valid") });
    rows("voice_calls").push({ id: 5, workspaceId: WS, meetingId: after });
    expect(await listed(after)).toMatchObject({ contactEmail: "bo.home@example.org", addressUnconfirmed: null });
    expect(await send(after)).toMatchObject({ sent: true });
    expect(h.emailed).toEqual(["ada.home@example.org", "bo.home@example.org"]);
  });

  it("but never one known to be dead", async () => {
    contact("dead@example.org", "invalid");
    expect(await sendMeetingInvite(WS, proposal("dead@example.org"), WED, { anyway: INVITE_OVERRIDES, gaveAddress: true })).toMatchObject({ reason: "invalid_address" });
  });

  it("another workspace's call does not count", async () => {
    const id = proposal("ada.home@example.org");
    rows("voice_calls").push({ id: 5, workspaceId: 9, meetingId: id });
    expect(await send(id)).toMatchObject(HELD);
  });
});

/* ── everywhere a meeting is proposed or approved ─────────────────────── */

describe("the autopilot and Propose ask first", () => {
  it("only people marked valid are proposed to, however many others score higher", async () => {
    for (let i = 0; i < 60; i++) person(`Top${i}`, [null, "unknown", "accept_all", "risky"][i % 4], { confidenceScore: 99 });
    person("Val", "valid", { confidenceScore: 10 });
    person("Doubt", "valid", { confidenceScore: 20, emailVerifiedAt: new Date("2026-01-01") });
    contact(email("Doubt"), "accept_all", { emailVerifiedAt: new Date("2026-06-01") });
    expect((await caller().meetings.previewFindMeetings({ limit: 8 })).candidates.map((c) => c.email)).toEqual([email("Val")]);
    expect(await runMeetingAutopilotForWorkspace(WS, 8, ME, { send: true })).toMatchObject({ proposed: 1, sent: 1 });
    expect(h.emailed).toEqual([email("Val")]);
  });

  it("proposing by hand says why, and drafts nothing", async () => {
    await expect(caller().meetings.propose({ relatedId: person("All", "accept_all") })).rejects.toThrow("all@example.org is not marked valid, and meeting invites go only to valid addresses. Check it with Verify on their page first, or add another one.");
    await expect(caller().meetings.propose({ relatedId: person("Dead", "invalid") })).rejects.toThrow("doesn't work");
    expect(rows("meetings")).toHaveLength(0);
    expect((await caller().meetings.propose({ relatedId: person("Val", "valid") })).id).toBeGreaterThan(0);
  });
});

describe("the queue", () => {
  it("Approve & send all passes over the held ones, and they never keep it from the rest", async () => {
    person("Val", "valid");
    person("Van", "valid");
    proposal(email("Val"));
    proposal(email("Van"));
    contact("dead@example.org", "invalid");
    for (let i = 0; i < 55; i++) proposal(`held${i}@example.org`); // newer than both
    proposal("dead@example.org");
    expect(await caller().meetings.approveAllProposed()).toEqual({ sent: 2, attempted: 58, skipped: { unconfirmed_address: 55, invalid_address: 1 } });
    expect([...h.emailed].sort()).toEqual([email("Val"), email("Van")]);
  });

  it("and still sends no more than 50 a press", async () => {
    for (let i = 0; i < 53; i++) { person(`P${i}`, "valid"); proposal(email(`P${i}`)); }
    const r = await caller().meetings.approveAllProposed();
    expect(r.attempted).toBe(50);
    expect(h.emailed.length + Object.values(r.skipped).reduce((a, b) => a + b, 0)).toBe(50);
  });

  it("Home counts them all and offers Approve only on ones that can go", async () => {
    person("Val", "valid");
    const good = proposal(email("Val"));
    for (let i = 0; i < 4; i++) proposal(`held${i}@example.org`);
    const { proposedMeetings } = await caller().attention.summary();
    expect(proposedMeetings.count).toBe(5);
    expect(proposedMeetings.items).toEqual([{ id: good, title: row(good).title, contactName: "Ada Test" }]);
  });
});

describe("what people read", () => {
  const page = readFileSync("client/src/pages/usip/MeetingsV2.tsx", "utf8").replace(/\r\n/g, "\n");
  const card = page.slice(page.indexOf("function ProposalCard({"), page.indexOf("function NewMeetingDialog({"));

  it("the card turns Approve off, says which it is, and shows an address that changed", () => {
    expect(card).toContain("const badAddress = !noEmail && (!!m.addressInvalid || !!unconfirmed);");
    expect(card).toContain("disabled={pending || expired || noEmail || badAddress}");
    expect(card).toContain('{unconfirmed === "accept_all"');
    expect(card).toContain("A manager can check it with Verify on their page.");
    expect(card).toContain("Goes to {m.contactEmail}, the valid address now on their record.");
  });

  it("Approve & send all states how many go, not how many wait", () => {
    expect(page).toContain("const ready = proposals.length - held;");
    expect(page).toContain('consequence={{ kind: "sends", channel: "email", n: ready }}');
    expect(page).toContain("Approve & send all ({ready})");
    expect(page).not.toContain("Approve & send all ({proposals.length})");
  });

  it("the refusal and the assistant say it in the same words", () => {
    expect(meetingRefusalShort("unconfirmed_address")).toBe("address not marked valid");
    expect(meetingRefusalText("unconfirmed_address")).toContain("meeting invites go only to valid addresses. Nothing was sent.");
    expect(SEND_ALLOWLIST["meetings.approveAllProposed"]).toContain("addresses not marked valid");
    expect(INVITE_OVERRIDES).toEqual(["declined_before", "public_holiday"]);
    const elsie = readFileSync("server/routers/assistant.ts", "utf8");
    const draft = elsie.slice(elsie.indexOf('case "propose_meetings": {'), elsie.indexOf('case "create_campaign": {'));
    expect(draft).toContain("failed.push(`#${id}: ${(e as Error).message}`)");
  });
});
