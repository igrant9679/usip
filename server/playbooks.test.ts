/**
 * Playbooks (owner, 2026-12-27: "build the first five playbooks").
 *
 * What each one promises: the preview is what the start button uses, nobody
 * who must be left alone goes in, everything it makes is a draft or a task,
 * and nothing crosses workspaces. Run through the real router against the
 * SQL-evaluating fake; the people are made up.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, role: "admin", audits: [] as any[], queued: [] as any[], campaigns: [] as any[] };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async (x: any) => { h.audits.push(x); } }));
vi.mock("./services/bulkByFilter", async (a) => ({ ...(await a<typeof import("./services/bulkByFilter")>()), queueBulk: async (x: any) => { h.queued.push(x); return { jobId: 9, total: x.ids.length }; } }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { DO_NOT_CONTACT_FLAG } from "./services/doNotContactCompanies";
import { addressAfterMove } from "./services/playbooks";
import { HELD_REASONS, PLAYBOOKS, afterEventSteps, changedJobsSteps, midSentence, newAudienceGuidance, openedTaskTitle, taskDueDays } from "@shared/playbooks";

const WS = 2, OTHER = 5, ME = 1, MATE = 3;
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);
const rows = (t: string) => h.db.rowsOf(t) as any[];
const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const caller = (user = ME) => appRouter.createCaller({
  user: { id: user, openId: "u", email: "a@lsi.example", name: "A", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS), host: "app.example" } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const refusal = async (p: Promise<unknown>) => { try { await p; } catch (e: any) { return { code: e.code as string, message: String(e.message) }; } throw new Error("it was allowed"); };
const held = (list: Array<{ reason: string; count: number }>) => Object.fromEntries(list.map((x) => [x.reason, x.count]));

let nextId = 1000;
const id = () => ++nextId;
function person(over: Record<string, unknown> = {}) {
  const n = id();
  const p = {
    id: n, workspaceId: WS, firstName: `First${n}`, lastName: "Example", title: "Clerk", company: "Pine County", companyDomain: null, email: `p${n}@pine.example`,
    phone: "+15550100", linkedinUrl: `https://www.linkedin.com/in/p${n}`, emailStatus: "valid", emailVerifiedAt: ago(5), verificationStatus: "verified", accountId: null, linkedContactId: null, linkedLeadId: null, fieldProvenance: null, ...over,
  };
  rows("prospects").push(p);
  return p;
}
/** A campaign row for them, with this many of its emails opened. */
function opened(p: { id: number; email: unknown } | null, emails: number, over: { ws?: number; days?: number; status?: string; campaignId?: number; email?: string } = {}) {
  const ws = over.ws ?? WS, q = id();
  rows("prospect_queue").push({ id: q, workspaceId: ws, campaignId: over.campaignId ?? 7, personProspectId: p?.id ?? null, linkedContactId: null, email: over.email ?? p?.email ?? `q${q}@pine.example`, sequenceStatus: over.status ?? "completed" });
  for (let i = 0; i < emails; i++) {
    const e = id();
    rows("are_execution_queue").push({ id: e, workspaceId: ws, campaignId: 7, prospectQueueId: q, messageContent: { subject: `Subject ${i + 1}`, body: "…" } });
    // Opened twice: still one email.
    for (let k = 0; k < 2; k++) rows("are_signal_log").push({ id: id(), workspaceId: ws, campaignId: 7, prospectQueueId: q, executionQueueId: e, signalType: "email_open", processedAt: ago((over.days ?? 10) + i) });
  }
  return q;
}
const signal = (q: number, signalType: string) => rows("are_signal_log").push({ id: id(), workspaceId: WS, campaignId: 7, prospectQueueId: q, executionQueueId: null, signalType, processedAt: ago(1) });
function moved(p: { id: number }, from: string | null, to: string, over: { ws?: number; days?: number; oldSite?: string; newSite?: string } = {}) {
  const base = { workspaceId: over.ws ?? WS, prospectId: p.id, changeType: "company_changed", detectedAt: ago(over.days ?? 20) };
  rows("prospect_linkedin_field_changes").push({ id: id(), ...base, fieldName: "current_company_name", oldValue: from, newValue: to });
  if (over.newSite) rows("prospect_linkedin_field_changes").push({ id: id(), ...base, fieldName: "current_company_domain", oldValue: over.oldSite ?? null, newValue: over.newSite });
}
const enrol = (over: Record<string, unknown>) => rows("enrollments").push({ id: id(), workspaceId: WS, sequenceId: 50, contactId: null, leadId: null, prospectId: null, status: "active", currentStep: 0, startedAt: ago(1), ...over });
const suppress = (email: string, over: Record<string, unknown> = {}) => rows("email_suppressions").push({ id: id(), workspaceId: WS, email, reason: "unsubscribe", prospectId: null, ...over });

const barredCompany = () => { const n = id(); rows("accounts").push({ id: n, workspaceId: WS, name: "Barred Co", customFields: { downstreamFit: { flags: [DO_NOT_CONTACT_FLAG] } } }); return n; };

beforeEach(() => {
  h.role = "admin"; h.audits = []; h.queued = []; h.campaigns = [];
  h.db = makeSqlFakeDb({ realMembers: true });
  for (const ws of [WS, OTHER]) {
    rows("workspaces").push({ id: ws, name: `W${ws}`, slug: `w${ws}`, ownerUserId: 99, archivedAt: null, plan: "trial" });
    rows("workspace_settings").push({ workspaceId: ws, timezone: "America/New_York", blockInvalidEmailsFromSequences: true, followUpAutopilotMode: "off" });
    rows("are_campaigns").push({ id: ws === WS ? 7 : 70, workspaceId: ws, name: "Counties", status: "paused", ownerUserId: ME, icpOverrides: {} });
  }
  rows("users").push({ id: ME, name: "Me", email: "me@lsi.example" }, { id: MATE, name: "Mate", email: "mate@lsi.example" }, { id: 44, name: "Stranger", email: "s@other.example" });
  rows("workspace_members").push(
    { id: 1, workspaceId: WS, userId: ME, role: "admin", deactivatedAt: null }, { id: 2, workspaceId: WS, userId: MATE, role: "rep", deactivatedAt: null },
    { id: 3, workspaceId: OTHER, userId: 44, role: "admin", deactivatedAt: null });
  rows("sequences").push({ id: 50, workspaceId: WS, name: "Old one", status: "active", steps: [], settings: null });
});

/* ══ 1 ══ */

describe("Opened but never replied", () => {
  const preview = (minOpens = 3, channel: "best" | "call" | "linkedin" = "best") => caller().playbooks.previewOpened({ minOpens, channel });

  it("counts emails, not opens, over the last six months, and puts the most opened first", async () => {
    const three = person(), five = person(), two = person(), old = person();
    opened(three, 3); opened(five, 5); opened(two, 2); opened(old, 4, { days: 181 });
    const r = await preview();
    expect(r.people.map((p) => [p.id, p.opens])).toEqual([[five.id, 5], [three.id, 3]]);
    expect(r.total).toBe(2);
    expect((await preview(2)).total).toBe(3);
    expect((await caller().playbooks.counts()).opened_no_reply).toBe(2);
  });

  it("adds up one person's emails across two campaigns", async () => {
    const p = person();
    opened(p, 2); opened(p, 1, { campaignId: 8 });
    expect((await preview()).people.map((x) => [x.id, x.opens])).toEqual([[p.id, 3]]);
  });

  it("leaves out everyone who answered: a reply, a meeting, an unsubscribe, in this campaign or another", async () => {
    for (const s of ["email_reply", "linkedin_reply", "meeting_booked", "email_unsubscribe", "opportunity_created"]) signal(opened(person(), 3), s);
    opened(person(), 3, { status: "replied" });
    opened(null, 3, { status: "replied" });
    const elsewhere = person();
    opened(elsewhere, 3);
    signal(opened(elsewhere, 0, { campaignId: 8 }), "email_reply");
    const wrote = person();
    opened(wrote, 3);
    rows("email_replies").push({ id: id(), workspaceId: WS, fromEmail: wrote.email });
    expect((await preview()).total).toBe(0);
    const silent = person();
    signal(opened(silent, 3), "email_bounce");
    expect((await preview()).people.map((p) => p.id)).toEqual([silent.id]);
  });

  it("says why each person is held back", async () => {
    opened(null, 3);
    opened(person({ phone: null, linkedinUrl: null }), 3);
    opened(person({ verificationStatus: "rejected" }), 3);
    const stopped = person(); opened(stopped, 3); suppress(stopped.email as string);
    opened(person({ accountId: barredCompany() }), 3);
    const busy = person(); opened(busy, 3);
    rows("tasks").push({ id: id(), workspaceId: WS, relatedType: "prospect", relatedId: busy.id, status: "open", autoSource: null, createdAt: ago(90) });
    const viaContact = person({ linkedContactId: 8 }); opened(viaContact, 3);
    rows("tasks").push({ id: id(), workspaceId: WS, relatedType: "contact", relatedId: 8, status: "in_progress", autoSource: null, createdAt: ago(90) });
    const rested = person(); opened(rested, 3);
    rows("tasks").push({ id: id(), workspaceId: WS, relatedType: "prospect", relatedId: rested.id, status: "done", autoSource: "playbook_opened", createdAt: ago(59) });
    const longAgo = person(); opened(longAgo, 3);
    rows("tasks").push({ id: id(), workspaceId: WS, relatedType: "prospect", relatedId: longAgo.id, status: "done", autoSource: "playbook_opened", createdAt: ago(61) });
    const r = await preview();
    expect(held(r.heldBack)).toEqual({ not_linked: 1, no_channel: 1, set_aside: 1, suppressed: 1, company_do_not_contact: 1, has_task: 2, tasked_before: 1 });
    expect(r.people.map((p) => p.id)).toEqual([longAgo.id]);
    expect(r.total).toBe(r.reachable + r.heldBack.reduce((a, x) => a + x.count, 0));
  });

  it("a stop list matches on the profile, the company and the record too", async () => {
    const li = person(), co = person({ email: "x@stopped.example" }), rec = person();
    for (const p of [li, co, rec]) opened(p, 3);
    rows("are_suppression_list").push(
      { id: id(), workspaceId: WS, email: null, linkedinUrl: String(li.linkedinUrl).replace("www.", "") + "/", companyDomain: null, reason: "manual", prospectId: null },
      { id: id(), workspaceId: WS, email: null, linkedinUrl: null, companyDomain: "https://www.stopped.example", reason: "competitor", prospectId: null });
    suppress("someone.else@old.example", { prospectId: rec.id });
    expect(held((await preview()).heldBack)).toEqual({ suppressed: 3 });
  });

  it("calls when there is a number, else LinkedIn, or only the one asked for", async () => {
    const both = person(), li = person({ phone: "  " });
    opened(both, 4); opened(li, 3);
    expect((await preview()).people.map((p) => p.channel)).toEqual(["call", "linkedin"]);
    expect((await preview(3, "call")).people.map((p) => p.id)).toEqual([both.id]);
    expect((await preview(3, "linkedin")).people.map((p) => p.channel)).toEqual(["linkedin", "linkedin"]);
  });

  it("starting makes the tasks the preview showed, a few each working day, and sends nothing", async () => {
    const people = Array.from({ length: 7 }, () => person());
    people.forEach((p, i) => opened(p, 3 + i));
    const before = await preview();
    const r = await caller().playbooks.startOpened({ minOpens: 3, channel: "best", people: 5, perDay: 3 } as never).catch((e) => e);
    // 3 a day is offered; 5 people are the first five of the preview.
    expect(r).toMatchObject({ created: 5 });
    const made = rows("tasks");
    expect(made.map((t) => t.relatedId)).toEqual(before.people.slice(0, 5).map((p) => p.id));
    expect(made[0]).toMatchObject({ workspaceId: WS, type: "call", status: "open", relatedType: "prospect", ownerUserId: ME, autoSource: "playbook_opened", source: "manual" });
    expect(made[0].description).toContain("- Subject 1");
    expect(made[0].description).toContain("don't mention the opens");
    const perDay = new Map<string, number>();
    for (const t of made) perDay.set(new Date(t.dueAt).toISOString().slice(0, 10), (perDay.get(new Date(t.dueAt).toISOString().slice(0, 10)) ?? 0) + 1);
    expect(Array.from(perDay.values())).toEqual([3, 2]);
    for (const t of made) expect(new Date(t.dueAt).getTime()).toBeGreaterThan(Date.now());
    for (const t of ["email_drafts", "enrollments", "are_execution_queue_sent"]) expect(rows(t)).toHaveLength(0);
    expect(rows("playbook_runs")).toMatchObject([{ workspaceId: WS, playbook: "opened_no_reply", madeType: "tasks", people: 5, startedByUserId: ME }]);
    expect(h.audits).toHaveLength(1);
    // Straight away again: those five have a task, so only the other two are left.
    expect((await preview()).reachable).toBe(2);
  });

  it("can be given to a teammate, who is told once; never to someone outside the workspace", async () => {
    opened(person(), 3); opened(person(), 3);
    expect((await refusal(caller().playbooks.startOpened({ ownerUserId: 44 }))).message).toMatch(/member|workspace/i);
    expect(rows("tasks")).toHaveLength(0);
    await caller().playbooks.startOpened({ ownerUserId: MATE });
    expect(rows("tasks").map((t) => t.ownerUserId)).toEqual([MATE, MATE]);
    expect(rows("notifications")).toHaveLength(1);
    expect(rows("notifications")[0]).toMatchObject({ userId: MATE, kind: "task_assigned" });
  });

  it("refuses when nobody is left, and never reads another workspace's people", async () => {
    const theirs = person({ workspaceId: OTHER });
    opened(theirs, 5, { ws: OTHER, campaignId: 70 });
    // Opens recorded there never count toward someone here.
    const q = opened(person(), 0);
    for (let i = 0; i < 3; i++) rows("are_signal_log").push({ id: id(), workspaceId: OTHER, campaignId: 70, prospectQueueId: q, executionQueueId: id(), signalType: "email_open", processedAt: ago(2) });
    expect((await preview()).total).toBe(0);
    expect((await refusal(caller().playbooks.startOpened({}))).code).toBe("PRECONDITION_FAILED");
    expect(rows("playbook_runs")).toHaveLength(0);
  });
});

/* ══ 2 ══ */

describe("Changed jobs", () => {
  const preview = (days = 90) => caller().playbooks.previewMovers({ days });

  it("someone with a valid address at the new company is ready; each other person says what is missing", async () => {
    const ready = person({ company: "Newco Health", email: "a@newcohealth.example" });
    const old = person({ company: "Newco Health", email: "b@acmelabs.example" });
    const none = person({ company: "Newco Health", email: null });
    const unchecked = person({ company: "Newco Health", email: "c@newcohealth.example", emailStatus: null });
    const catchAll = person({ company: "Newco Health", email: "d@newcohealth.example", emailStatus: "accept_all" });
    const stale = person({ company: "Acme Labs", email: "e@newcohealth.example" });
    const free = person({ company: "Newco Health", email: "first.example@gmail.com" });
    for (const p of [ready, old, none, unchecked, catchAll, stale, free]) moved(p, "Acme Labs", "Newco Health");
    const r = await preview();
    expect(Object.fromEntries(r.people.map((p) => [p.id, p.status]))).toEqual({
      [ready.id]: "ready", [old.id]: "needs_address", [none.id]: "needs_address", [unchecked.id]: "not_checked", [catchAll.id]: "not_valid", [stale.id]: "old_company", [free.id]: "ready",
    });
    expect(r).toMatchObject({ total: 7, ready: 2, needsAddress: 2, toCheck: [unchecked.id] });
    expect((await caller().playbooks.counts()).changed_jobs).toBe(7);
  });

  it("an address at the old company, or one that can't be tied to the new, is never theirs", () => {
    const at = (email: string | null, over: Record<string, unknown> = {}, move: Record<string, unknown> = {}) =>
      addressAfterMove({ email, companyDomain: null, fieldProvenance: null, ...over }, { from: "Acme Labs", to: "Newco Health", oldSite: null, newSite: null, ...move });
    expect(at("x@acmelabs.example")).toBe("needs_address");
    expect(at("x@acmelabs.example", { companyDomain: "acmelabs.example" })).toBe("needs_address");
    expect(at("x@al-group.example", { companyDomain: "al-group.example" }, { oldSite: "https://al-group.example" })).toBe("needs_address");
    expect(at("x@nch.example")).toBe("needs_address");
    expect(at("x@nch.example", {}, { newSite: "www.nch.example" })).toBe("theirs");
    expect(at("x@nch.example", { companyDomain: "nch.example" })).toBe("theirs");
    expect(at("x@newcohealth.example", { fieldProvenance: { email: { leftCompany: { at: "2026-12-26" } } } })).toBe("needs_address");
    expect(at("  ")).toBe("needs_address");
  });

  it("a first sighting, a respelling, an older move and another workspace's move aren't job changes", async () => {
    moved(person(), null, "Newco Health");
    moved(person(), "Acme Labs, Inc.", "Acme Labs");
    moved(person(), "Acme Labs", "Newco Health", { days: 91 });
    moved(person({ workspaceId: OTHER }), "Acme Labs", "Newco Health", { ws: OTHER });
    moved(person(), "Acme Labs", "Newco Health", { ws: OTHER });
    expect((await preview()).total).toBe(0);
    expect((await preview(180)).total).toBe(1);
  });

  it("leaves out people already being worked, on a stop list, or written to since they moved", async () => {
    const mk = () => { const p = person({ company: "Newco Health", email: `m${nextId}@newcohealth.example` }); moved(p, "Acme Labs", "Newco Health"); return p; };
    const seq = mk(), camp = mk(), stop = mk(), since = mk(), before = mk();
    enrol({ prospectId: seq.id, startedAt: ago(40) });
    rows("prospect_queue").push({ id: id(), workspaceId: WS, campaignId: 7, personProspectId: camp.id, email: camp.email, sequenceStatus: "enrolled" });
    suppress(stop.email as string);
    enrol({ prospectId: since.id, status: "finished", startedAt: ago(3) });
    enrol({ prospectId: before.id, status: "finished", startedAt: ago(60) });
    const status = Object.fromEntries((await preview()).people.map((p) => [p.id, p.status]));
    expect(status).toEqual({ [seq.id]: "in_sequence", [camp.id]: "in_campaign", [stop.id]: "suppressed", [since.id]: "since_move", [before.id]: "ready" });
  });

  it("nobody who must be left alone has an address looked for", async () => {
    const wants = person({ company: "Newco Health", email: "w@acmelabs.example" });
    const stopped = person({ company: "Newco Health", email: "s@acmelabs.example" });
    const archivedOne = person({ company: "Newco Health", email: "r@acmelabs.example", verificationStatus: "rejected" });
    const left = person({ company: "Newco Health", email: "l@acmelabs.example", fieldProvenance: { email: { source: "x", confidence: 90, leftCompany: { at: "2026-12-26" } } } });
    for (const p of [wants, stopped, archivedOne, left]) moved(p, "Acme Labs", "Newco Health");
    suppress(stopped.email as string);
    expect((await preview()).needsAddress).toBe(2);
    await caller().playbooks.findNewAddresses({ days: 90 });
    expect(h.queued).toHaveLength(1);
    expect(h.queued[0]).toMatchObject({ workspaceId: WS, entity: "people", action: "enrichFull", ids: [wants.id, left.id] });
    // The old company's address was put aside first, or the search would stop at it.
    expect(rows("prospects").find((p) => p.id === wants.id).fieldProvenance?.email?.leftCompany).toBeTruthy();
    expect(rows("prospects").find((p) => p.id === stopped.id).fieldProvenance).toBeNull();
  });

  it("starting makes a draft sequence set to review, with exactly the ready people in it", async () => {
    const a = person({ company: "Newco Health", email: "a@newcohealth.example" }), b = person({ company: "Newco Health", email: "b@newcohealth.example", emailStatus: null });
    moved(a, "Acme Labs", "Newco Health"); moved(b, "Acme Labs", "Newco Health");
    const r = await caller().playbooks.startMovers({ days: 90, name: "Congrats", help: "a website check." });
    expect(r).toMatchObject({ people: 1, name: "Congrats" });
    const seq = rows("sequences").find((s) => s.id === r.sequenceId);
    expect(seq).toMatchObject({ workspaceId: WS, status: "draft", settings: { autoSend: "review" }, ownerUserId: ME });
    expect(seq.steps.filter((s: any) => s.type === "email")).toHaveLength(3);
    expect(seq.steps[0].body).toContain("I'd be glad to help with a website check.");
    expect(rows("enrollments").map((e) => [e.sequenceId, e.prospectId])).toEqual([[r.sequenceId, a.id]]);
    expect(rows("email_drafts")).toHaveLength(0);
    expect((await caller().playbooks.recent())[0]).toMatchObject({ playbookName: "Changed jobs", name: "Congrats", people: 1, startedBy: "Me", href: `/v2/sequences/${r.sequenceId}` });
  });

  it("with nobody ready, nothing is made", async () => {
    moved(person({ company: "Newco Health", email: null }), "Acme Labs", "Newco Health");
    expect((await refusal(caller().playbooks.startMovers({ days: 90, name: "Congrats" }))).code).toBe("PRECONDITION_FAILED");
    expect(rows("sequences")).toHaveLength(1);
    expect(rows("playbook_runs")).toHaveLength(0);
  });
});

/* ══ 3 ══ */

describe("Launch to a new audience", () => {
  beforeEach(() => {
    rows("research_sectors").push(
      { id: 11, workspaceId: WS, marketId: 1, name: "County governments", status: "researched", targeting: { titles: ["County Clerk", "IT Director"], industries: ["Government"], geographies: ["Virginia"], exclude: ["Vendors"], employeeMin: 20, employeeMax: 900 } },
      { id: 12, workspaceId: WS, marketId: 1, name: "Empty", status: "draft", targeting: {} },
      { id: 13, workspaceId: OTHER, marketId: 1, name: "Theirs", status: "researched", targeting: { titles: ["CEO"] } });
    rows("personas").push({ id: 21, workspaceId: WS, name: "Grant managers", targetTitles: ["Grants Manager"], targetIndustries: [], targetGeographies: [], employeeMin: null, employeeMax: null });
  });

  it("lists this workspace's sectors and personas, and shows the targeting", async () => {
    const a = await caller().playbooks.audiences();
    expect(a.sectors.map((s) => s.id).sort()).toEqual([11, 12]);
    expect(a.personas.map((p) => p.id)).toEqual([21]);
    expect(await caller().playbooks.previewAudience({ sectorId: 11 })).toMatchObject({ name: "County governments", titles: ["County Clerk", "IT Director"], places: ["Virginia"], employeeMin: 20, employeeMax: 900 });
    expect(await caller().playbooks.previewAudience({ personaId: 21 })).toMatchObject({ titles: ["Grants Manager"] });
    expect((await caller().playbooks.counts()).new_audience).toBe(3);
  });

  it("makes a small DRAFT campaign from it, launched by nobody", async () => {
    const r = await caller().playbooks.startAudience({ sectorId: 11, name: "Counties: first test", offer: "Accessible websites" });
    const c = rows("are_campaigns").find((x) => x.id === r.campaignId);
    expect(c).toMatchObject({ workspaceId: WS, name: "Counties: first test", targetProspectCount: 50, dailySendCap: 20 });
    // Left at the column's default, "draft": only a launch writes a status or a start.
    expect(c.status ?? "draft").toBe("draft");
    expect(c.startedAt ?? null).toBeNull();
    expect(c.icpOverrides).toMatchObject({ targetTitles: ["County Clerk", "IT Director"], targetGeographies: ["Virginia"] });
    expect(JSON.stringify(c)).toContain("What we offer them: Accessible websites");
    expect(rows("playbook_runs")[0]).toMatchObject({ playbook: "new_audience", madeType: "campaign", madeId: r.campaignId });
  });

  it("refuses an audience with no job titles, two at once, none, or another workspace's", async () => {
    const start = (x: Record<string, unknown>) => refusal(caller().playbooks.startAudience({ name: "Test one", ...x } as never));
    expect((await start({ sectorId: 12 })).message).toMatch(/no job titles/);
    expect((await start({ sectorId: 13 })).code).toBe("NOT_FOUND");
    expect((await refusal(caller().playbooks.previewAudience({ sectorId: 13 }))).code).toBe("NOT_FOUND");
    expect((await start({ sectorId: 11, personaId: 21 })).code).toBe("BAD_REQUEST");
    expect((await start({})).code).toBe("BAD_REQUEST");
    expect(rows("are_campaigns")).toHaveLength(2);
  });
});

/* ══ 4 ══ */

describe("After an event", () => {
  const list = (over: Record<string, unknown> = {}) => { const n = id(); rows("record_lists").push({ id: n, workspaceId: WS, name: "Spring conference", entityType: "people", updatedAt: ago(1), ...over }); return n; };
  const member = (listId: number, recordType: string, recordId: number, ws = WS) => rows("record_list_members").push({ id: id(), workspaceId: ws, listId, recordType, recordId });
  const contact = (over: Record<string, unknown> = {}) => { const n = id(); const c = { id: n, workspaceId: WS, firstName: `C${n}`, lastName: "Example", title: null, email: `c${n}@oak.example`, companyDomain: null, linkedinUrl: null, personProspectId: null, accountId: null, customFields: null, emailVerificationStatus: "valid", emailVerifiedAt: ago(2), ...over }; rows("contacts").push(c); return c; };

  it("sorts a list of people and contacts into ready and left out", async () => {
    const l = list();
    const ok = person(), okC = contact(), unchecked = person({ emailStatus: null }), uncheckedC = contact({ emailVerificationStatus: null }), bad = person({ emailStatus: "invalid" }), none = person({ email: null });
    const twin = contact({ email: String(ok.email).toUpperCase() });
    for (const p of [ok, unchecked, bad, none]) member(l, "prospect", p.id);
    for (const c of [okC, uncheckedC, twin]) member(l, "contact", c.id);
    const r = await caller().playbooks.previewEvent({ kind: "list", id: l });
    expect(r).toMatchObject({ name: "Spring conference", total: 7, ready: 2, alreadyKnown: 0, toCheck: { prospectIds: [unchecked.id], contactIds: [uncheckedC.id] } });
    expect(held(r.heldBack)).toEqual({ not_checked: 2, not_valid: 1, no_email: 1, duplicate: 1 });
  });

  it("a contact in a sequence, and one at a company marked do not contact, stay out", async () => {
    const l = list();
    member(l, "contact", contact({ accountId: barredCompany() }).id);
    member(l, "prospect", person({ accountId: barredCompany() }).id);
    const c = contact();
    member(l, "contact", c.id);
    enrol({ contactId: c.id, status: "paused" });
    expect(held((await caller().playbooks.previewEvent({ kind: "list", id: l })).heldBack)).toEqual({ company_do_not_contact: 2, in_sequence: 1 });
  });

  it("starting makes one draft sequence that names the event, with only the ready people", async () => {
    const l = list();
    const p = person(), c = contact(), no = person({ emailStatus: "accept_all" });
    member(l, "prospect", p.id); member(l, "contact", c.id); member(l, "prospect", no.id);
    const r = await caller().playbooks.startEvent({ source: { kind: "list", id: l }, name: "After Spring", event: "the Spring Conference.", met: true, offer: "grant forms" });
    expect(r.people).toBe(2);
    const seq = rows("sequences").find((s) => s.id === r.sequenceId);
    expect(seq).toMatchObject({ status: "draft", settings: { autoSend: "review" } });
    expect(seq.steps[0]).toMatchObject({ subject: "Good to meet you at the Spring Conference", emailMode: "typed" });
    const enrolled = rows("enrollments");
    expect(enrolled).toHaveLength(2);
    expect(enrolled.some((e) => e.prospectId === no.id)).toBe(false);
  });

  it("reads what an import added, and says how many it already had", async () => {
    const p = person();
    const imp = (over: Record<string, unknown> = {}) => { const n = id(); rows("contact_imports").push({ id: n, workspaceId: WS, filename: "attendees.csv", status: "completed", importedRows: 1, undoneAt: null, createdAt: ago(1), ...over }); rows("contact_import_rows").push({ id: id(), importId: n, status: "imported", contactId: null, prospectId: p.id }, { id: id(), importId: n, status: "duplicate", contactId: null, prospectId: null }); return n; };
    const mine = imp(), undone = imp({ undoneAt: ago(1) }), theirs = imp({ workspaceId: OTHER });
    expect(await caller().playbooks.previewEvent({ kind: "import", id: mine })).toMatchObject({ name: "attendees.csv", total: 1, ready: 1, alreadyKnown: 1 });
    for (const x of [undone, theirs]) expect((await refusal(caller().playbooks.previewEvent({ kind: "import", id: x }))).code).toBe("NOT_FOUND");
    expect((await caller().playbooks.eventSources()).imports.map((i) => i.id)).toEqual([mine]);
  });

  it("another workspace's list, and a list of companies, can't be used", async () => {
    const theirs = list({ workspaceId: OTHER }), companies = list({ entityType: "companies" });
    for (const x of [theirs, companies]) {
      expect((await refusal(caller().playbooks.previewEvent({ kind: "list", id: x }))).code).toBe("NOT_FOUND");
      expect((await refusal(caller().playbooks.startEvent({ source: { kind: "list", id: x }, name: "After it", event: "It all", met: false }))).code).toBe("NOT_FOUND");
    }
    expect((await caller().playbooks.eventSources()).lists).toHaveLength(0);
  });
});

/* ══ 5 ══ */

describe("After a meeting or proposal", () => {
  const settings = () => rows("workspace_settings").find((s) => s.workspaceId === WS);

  it("shows what is due, less what was already drafted", async () => {
    for (const n of [31, 32]) rows("meetings").push({ id: n, workspaceId: WS, title: `Call ${n}`, status: "completed", contactEmail: `m${n}@oak.example`, contactName: "Someone", scheduledAt: new Date(Date.now() - 5 * 3_600_000), ownerUserId: ME, relatedType: null, relatedId: null });
    rows("follow_up_drafts").push({ id: 1, workspaceId: WS, key: "meeting:32", kind: "meeting" });
    const r = await caller().playbooks.previewFollowUps();
    expect(r).toMatchObject({ mode: "off", canTurnOn: true });
    expect(r.due.map((d) => d.key)).toEqual(["meeting:31"]);
  });

  it("an admin turns drafts on, to Approve and never to Auto", async () => {
    // No row yet: the fake doesn't merge into one on its primary key.
    rows("workspace_settings").splice(0, rows("workspace_settings").length, rows("workspace_settings").find((s) => s.workspaceId === OTHER));
    await caller().playbooks.startFollowUps();
    expect(settings().followUpAutopilotMode).toBe("approval");
    expect(rows("workspace_settings").find((s) => s.workspaceId === OTHER).followUpAutopilotMode).toBe("off");
    expect((await refusal(caller().playbooks.startFollowUps())).message).toMatch(/already on/);
    settings().followUpAutopilotMode = "auto";
    await refusal(caller().playbooks.startFollowUps());
    expect(settings().followUpAutopilotMode).toBe("auto");
  });

  it("a rep sees it and can't switch it", async () => {
    expect(await caller(MATE).playbooks.previewFollowUps()).toMatchObject({ canTurnOn: false });
    expect((await refusal(caller(MATE).playbooks.startFollowUps())).code).toBe("FORBIDDEN");
    expect(settings().followUpAutopilotMode).toBe("off");
    expect(rows("playbook_runs")).toHaveLength(0);
  });
});

/* ══ the words, the days and the page ══ */

describe("the shared pieces", () => {
  it("due days skip weekends and public holidays, starting tomorrow", () => {
    // Wed 30 Dec 2026: Thu 31, (Fri 1 Jan is New Year's Day), Mon 4, Tue 5.
    expect(taskDueDays(5, 2, { y: 2026, m: 12, d: 30 }, "America/New_York")).toEqual(["2026-12-31", "2026-12-31", "2027-01-04", "2027-01-04", "2027-01-05"]);
    expect(taskDueDays(0, 5, { y: 2026, m: 12, d: 30 }, null)).toEqual([]);
  });

  it("what someone types can't break a sentence or a merge tag", () => {
    expect(midSentence("  the {{Spring}}\n Conference!! ")).toBe("the Spring Conference");
    const text = JSON.stringify([...afterEventSteps({ event: "X {{firstName}}", met: false, offer: "" }), ...changedJobsSteps()]);
    expect(text).not.toMatch(/undefined|null|\{\{firstName\}\}/);
  });

  it("every email greets with a fallback, waits before the next, and claims nothing", () => {
    for (const steps of [changedJobsSteps({ help: "x" }), afterEventSteps({ event: "it", met: true })]) {
      expect(steps.map((s) => s.type)).toEqual(["email", "wait", "email", "wait", "email"]);
      for (const s of steps) if (s.type === "email") expect(s.body.startsWith("Hi {{firstName|there}},")).toBe(true);
    }
    expect(newAudienceGuidance(null)).not.toContain("What we offer");
    expect(openedTaskTitle("linkedin", "Jo Example", null, 3)).toBe("Message on LinkedIn: Jo Example (opened 3 of your emails)");
  });

  it("the page has a card and a window for each, and says why in plain words", () => {
    const panels = read("client/src/components/usip/playbooks/PlaybookPanels.tsx"), page = read("client/src/pages/usip/Playbooks.tsx");
    for (const p of PLAYBOOKS) { expect(panels).toContain(`  ${p.key}: `); expect(page).toContain(`${p.key}: (n) =>`); }
    for (const label of Object.values(HELD_REASONS)) expect(label).not.toMatch(/_|suppress|enrol/i);
    expect(read("server/routers/playbooks.ts")).not.toMatch(/mode: "auto"|launch: true/);
  });
});
