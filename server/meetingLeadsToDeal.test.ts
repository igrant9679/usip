/**
 * A meeting that took place leads to its deal (2027-01-01).
 *
 * On the live data one workspace had three agreed meetings, two months old at
 * most, and no deal at all: nobody was asked how they went outside one view of
 * one page, and nothing led from "It took place" to a deal. Where there was
 * one, its page named no meeting and its minutes were filed on the person.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "d".repeat(64);
  return { db: null as any };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
const llm = vi.hoisted(() => ({ said: "{}", asked: "" }));
vi.mock("./_core/llm", async (a) => ({ ...(await a<typeof import("./_core/llm")>()), invokeLLM: async (q: unknown) => { llm.asked = JSON.stringify(q); return { choices: [{ message: { content: llm.said } }] }; } }));
vi.mock("./services/workflowEngine", async (a) => ({
  ...(await a<typeof import("./services/workflowEngine")>()),
  fireRecordCreated: async () => {}, fireRecordUpdated: async () => {}, fireStageChanged: async () => {},
}));

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { invalidateStageIndex } from "./_core/stageSemantics";
import { invalidateArchivedWorkspaceCache } from "./_core/workspaceArchive";
import { latestFirst } from "@shared/pastMeetings";
import { meetingWord } from "../client/src/components/usip/RecordMeetings";

const WS = 4, OTHER = 9, ADMIN = 1, REP = 2, REP_B = 3;
const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];
function caller(userId: number) {
  return appRouter.createCaller({
    user: { id: userId, name: `User ${userId}`, email: `u${userId}@us.example`, role: "user" },
    req: { protocol: "https", headers: { "x-workspace-id": String(WS) }, socket: { remoteAddress: "127.0.0.1" } },
    res: { clearCookie: () => {}, setHeader: () => {} },
  } as unknown as TrpcContext);
}

beforeEach(() => {
  invalidateStageIndex?.(WS);
  invalidateArchivedWorkspaceCache?.();
  h.db = makeSqlFakeDb({ roles: { [WS]: "admin" }, wsId: () => WS, realMembers: true } as any);
  rows("workspaces").push({ id: WS, name: "Us", slug: "us", ownerUserId: ADMIN, archivedAt: null, plan: "trial" });
  rows("workspace_settings").push({ workspaceId: WS, timezone: "UTC", notifyPolicy: null });
  for (const [id, role] of [[ADMIN, "admin"], [REP, "rep"], [REP_B, "rep"]] as const) {
    rows("users").push({ id, openId: `local:${id}`, name: `User ${id}`, email: `u${id}@us.example`, role: "user" });
    rows("workspace_members").push({ id, workspaceId: WS, userId: id, role, deactivatedAt: null, createdAt: new Date() });
  }
  rows("crm_pipelines").push({ id: 1, workspaceId: WS, name: "Default", isDefault: true, sortOrder: 0 });
  rows("crm_pipeline_stages").push(
    { id: 11, workspaceId: WS, pipelineId: 1, key: "lead_in", label: "Lead in", sortOrder: 10, defaultWinProb: 15, isWon: false, isLost: false },
    { id: 12, workspaceId: WS, pipelineId: 1, key: "signed", label: "Signed", sortOrder: 90, defaultWinProb: 100, isWon: true, isLost: false },
  );
  rows("accounts").push({ id: 80, workspaceId: WS, name: "Westbrook Library", domain: "westbrook.example" }, { id: 81, workspaceId: WS, name: "Elm Trust" });
  rows("contacts").push(
    { id: 70, workspaceId: WS, accountId: 80, firstName: "Nora", lastName: "Quill", email: "nora@westbrook.example", personProspectId: null },
    { id: 71, workspaceId: WS, accountId: null, firstName: "Ida", lastName: "Lone", email: "ida@lone.example", personProspectId: null },
    { id: 72, workspaceId: OTHER, accountId: 80, firstName: "Far", lastName: "Away", email: "far@away.example", personProspectId: 500 },
  );
  rows("prospects").push(
    { id: 500, workspaceId: WS, firstName: "Omar", lastName: "Finch", email: "omar@elmtrust.example", emailStatus: "risky", company: "Elm Trust", companyDomain: null, linkedContactId: null, accountId: null },
    { id: 501, workspaceId: WS, firstName: "Ann", lastName: "Hall", email: null, emailStatus: null, company: "Hall Ltd", companyDomain: null, linkedContactId: null, accountId: null },
  );
});
const DAY = 86_400_000;
const ago = (d: number) => new Date(Date.now() - d * DAY);
let next = 1;
beforeEach(() => { next = 1; });
/** A meeting as the table holds it. */
const meet = (over: Record<string, unknown> = {}) => {
  const id = next++;
  rows("meetings").push({
    id, workspaceId: WS, ownerUserId: REP, title: `Intro ${id}`, status: "completed", relatedType: "contact", relatedId: 70, contactName: "Nora Quill", contactEmail: "nora@westbrook.example",
    company: "Westbrook Library", scheduledAt: ago(3), createdAt: ago(10), durationMin: 30, source: "manual", minutes: null, proposedTimes: null, disposition: null, meetingUrl: null, ...over,
  });
  return id;
};
const deal = (id: number, over: Record<string, unknown> = {}, on: number[] = [70]) => {
  rows("opportunities").push({ id, workspaceId: WS, accountId: 80, name: `Deal ${id}`, stage: "lead_in", pipelineId: 1, value: "0", winProb: 15, wonAt: null, lostAt: null, createdAt: ago(5), updatedAt: ago(5), ...over });
  for (const c of on) rows("opportunity_contact_roles").push({ id: id * 10 + c, workspaceId: WS, opportunityId: id, contactId: c, role: "other", isPrimary: true });
  return id;
};
const listed = async (id: number) => (await caller(REP).meetings.list({})).find((m) => m.id === id)!;
const made = () => rows("opportunities").at(-1);

describe("which deal a meeting is about", () => {
  it("the open one its person is on", async () => {
    const m = meet(); deal(90);
    expect((await listed(m)).deal).toEqual({ id: 90, name: "Deal 90", stage: "lead_in", closed: false });
  });
  it("the deal itself, where the meeting is filed on it, and a company's for a meeting with the company", async () => {
    deal(90, {}, []);
    const a = meet({ relatedType: "opportunity", relatedId: 90 }), b = meet({ relatedType: "account", relatedId: 80 }), c = meet({ relatedType: "account", relatedId: 81 });
    expect([(await listed(a)).deal?.id, (await listed(b)).deal?.id, (await listed(c)).deal]).toEqual([90, 90, null]);
  });
  it("a deal closed before the meeting is not; one still open then is, though it has been won since", async () => {
    const m = meet(); deal(90, { stage: "signed", wonAt: ago(40), createdAt: ago(60) });
    expect((await listed(m)).deal).toBeNull();
    deal(91, { stage: "signed", wonAt: ago(1), createdAt: ago(30) });
    expect((await listed(m)).deal).toMatchObject({ id: 91, closed: true });
  });
  it("of several, the newest open at the time; else the first made after it", async () => {
    const m = meet(); deal(90, { createdAt: ago(9) }); deal(91, { createdAt: ago(6) }); deal(92, { createdAt: ago(1) });
    expect((await listed(m)).deal?.id).toBe(91);
    const early = meet({ scheduledAt: ago(20) });
    expect((await listed(early)).deal?.id).toBe(90);
  });
  it("somebody in People: through their contact, either way the two are linked, and the campaign's own deal", async () => {
    const m = meet({ relatedType: "prospect", relatedId: 500 });
    expect((await listed(m)).deal).toBeNull();
    deal(90);
    rows("contacts").find((c) => c.id === 70).personProspectId = 500;
    expect((await listed(m)).deal?.id).toBe(90);
    rows("contacts").find((c) => c.id === 70).personProspectId = null;
    rows("prospects").find((p) => p.id === 500).linkedContactId = 70;
    expect((await listed(m)).deal?.id).toBe(90);
    rows("prospects").find((p) => p.id === 500).linkedContactId = null;
    rows("prospect_queue").push({ id: 7, workspaceId: WS, campaignId: 3, personProspectId: 500, linkedOpportunityId: deal(95, {}, []) });
    expect((await listed(m)).deal?.id).toBe(95);
  });
  it("a lead: the deal it became, or its person's; until then it says it has to be converted", async () => {
    rows("leads").push({ id: 30, workspaceId: WS, firstName: "L", convertedOpportunityId: null, convertedContactId: null });
    const m = meet({ relatedType: "lead", relatedId: 30 });
    expect(await listed(m)).toMatchObject({ deal: null, convertFirst: true });
    Object.assign(rows("leads")[0], { convertedContactId: 70 });
    expect(await listed(m)).toMatchObject({ deal: null, convertFirst: false });
    deal(90);
    expect((await listed(m)).deal?.id).toBe(90);
    Object.assign(rows("leads")[0], { convertedContactId: null, convertedOpportunityId: deal(91, {}, []) });
    expect((await listed(m)).deal?.id).toBe(91);
  });
  it("a meeting typed in by hand: by its address, however it was typed", async () => {
    deal(90);
    const m = meet({ relatedType: null, relatedId: null, contactEmail: " Nora@Westbrook.example " });
    expect((await listed(m)).deal?.id).toBe(90);
    expect((await listed(meet({ relatedType: null, relatedId: null, contactEmail: null }))).deal).toBeNull();
  });
  it("nothing from another workspace, and none for a proposal nobody agreed to", async () => {
    const m = meet({ relatedType: "prospect", relatedId: 500 });
    deal(90, { workspaceId: OTHER }, [70]);
    rows("opportunity_contact_roles")[0].contactId = 72;
    expect((await listed(m)).deal).toBeNull();
    // A stray row of ours that points at theirs.
    const stray = meet(); rows("opportunity_contact_roles")[0].contactId = 70;
    expect((await listed(stray)).deal).toBeNull();
    deal(91);
    expect((await listed(meet({ status: "proposed", scheduledAt: null }))).deal).toBeNull();
  });
});

describe("a deal started from a meeting", () => {
  it("with the person and company they met, in the pipeline's first stage, owned by who started it", async () => {
    const m = meet();
    const r = await caller(REP).meetings.startDeal({ id: m, name: " Reading rooms ", value: 1200, closeDate: "2027-03-01" });
    expect(r.already).toBe(false);
    expect(made()).toMatchObject({ id: r.id, name: "Reading rooms", accountId: 80, stage: "lead_in", pipelineId: 1, winProb: 15, ownerUserId: REP, value: "1200" });
    expect(rows("opportunity_contact_roles").map((x) => [x.opportunityId, x.contactId])).toEqual([[r.id, 70]]);
    expect((await listed(m)).deal?.id).toBe(r.id);
  });
  it("somebody who was only in People joins the contacts at their company, verified address or not", async () => {
    const m = meet({ relatedType: "prospect", relatedId: 500, company: "Elm Trust" });
    const r = await caller(REP).meetings.startDeal({ id: m, name: "Elm" });
    const c = rows("contacts").at(-1);
    expect(c).toMatchObject({ firstName: "Omar", accountId: 81, personProspectId: 500 });
    expect(made()).toMatchObject({ id: r.id, accountId: 81, value: "0" });
    expect((await listed(m)).deal?.id).toBe(r.id);
  });
  it("pressed again, or after a colleague: the same open deal, not a second", async () => {
    const m = meet();
    const first = await caller(REP).meetings.startDeal({ id: m, name: "One" });
    expect(await caller(REP_B).meetings.startDeal({ id: m, name: "Two" })).toEqual({ id: first.id, already: true, stopped: 0 });
    expect(rows("opportunities")).toHaveLength(1);
  });
  it("a meeting typed in by hand: its person by address, else a new contact at the company named", async () => {
    const byHand = { relatedType: null, relatedId: null };
    const known = meet({ ...byHand, contactEmail: "Nora@Westbrook.example" });
    const a = await caller(REP).meetings.startDeal({ id: known, name: "A", company: "Ignored" });
    expect([made().accountId, rows("contacts").length, (await listed(known)).deal?.id]).toEqual([80, 3, a.id]);
    const fresh = meet({ ...byHand, contactName: "Lee van Dorn", contactEmail: "lee@newplace.example", company: null });
    const b = await caller(REP).meetings.startDeal({ id: fresh, name: "B", company: "New Place" });
    expect(rows("contacts").at(-1)).toMatchObject({ firstName: "Lee", lastName: "van Dorn", email: "lee@newplace.example", accountId: made().accountId, workspaceId: WS });
    expect(rows("accounts").find((x) => x.id === made().accountId).name).toBe("New Place");
    expect((await caller(REP).meetings.ofDeal({ opportunityId: b.id })).map((m) => m.id)).toEqual([fresh]);
    // Everybody among the contacts is in People too.
    await vi.waitFor(() => expect(rows("prospects").at(-1)).toMatchObject({ firstName: "Lee", lastName: "van Dorn", email: "lee@newplace.example" }));
    expect(rows("contacts").at(-1).personProspectId).toBe(rows("prospects").at(-1).id);
    // Nobody named: the deal is with the company.
    const n = rows("contacts").length;
    const nobody = meet({ ...byHand, contactName: null, contactEmail: null });
    const c = await caller(REP).meetings.startDeal({ id: nobody, name: "C", company: "Elm Trust" });
    expect([made().accountId, rows("contacts").length]).toEqual([81, n]);
    // Without an address to go by it would offer a second one.
    expect((await listed(nobody)).deal?.id).toBe(c.id);
    expect(await caller(REP).meetings.startDeal({ id: nobody, name: "C again", company: "Elm Trust" })).toEqual({ id: c.id, already: true, stopped: 0 });
  });
  it("a meeting typed in by hand with somebody in People: that person, not a second one", async () => {
    Object.assign(rows("prospects")[0], { accountId: 81 });
    const m = meet({ relatedType: null, relatedId: null, contactName: "O. Finch", contactEmail: "Omar@elmtrust.example", company: null });
    const r = await caller(REP).meetings.startDeal({ id: m, name: "Elm", company: "Somewhere else" });
    expect(made()).toMatchObject({ id: r.id, accountId: 81 });
    expect(rows("contacts").at(-1)).toMatchObject({ firstName: "Omar", lastName: "Finch", personProspectId: 500, accountId: 81 });
    expect([rows("prospects").length, rows("accounts").length]).toEqual([2, 2]);
  });
  it("the box knows their company and the deals open there before it asks, and changes nothing", async () => {
    const ask = (id: number) => caller(REP).meetings.beforeDeal({ id });
    const byHand = (contactEmail: string | null) => meet({ relatedType: null, relatedId: null, contactEmail, company: null });
    Object.assign(rows("prospects")[0], { accountId: 81 });
    const inPeople = byHand("Omar@elmtrust.example"), asPerson = meet({ relatedType: "prospect", relatedId: 500 }), nobody = byHand(null), stranger = byHand("new@nowhere.example");
    for (const id of [inPeople, asPerson]) expect(await ask(id)).toEqual({ company: "Elm Trust", open: [], productId: null });
    for (const id of [nobody, stranger]) expect(await ask(id)).toEqual({ company: null, open: [], productId: null });
    // Their own and their company's, while they are open.
    for (const [id, stage] of [[41, "lead_in"], [42, "signed"]]) rows("opportunities").push({ id, workspaceId: WS, accountId: 81, name: `D${id}`, stage, pipelineId: 1, value: "0", createdAt: new Date() });
    expect(await ask(inPeople)).toEqual({ company: "Elm Trust", open: [{ id: 41, name: "D41" }], productId: null });
    // A contact, by the record or by the address.
    Object.assign(rows("contacts")[0], { personProspectId: 500 });
    // What they bought before is no open deal of theirs.
    deal(43, { accountId: 80, stage: "signed" });
    for (const id of [meet({ relatedType: "contact", relatedId: 70 }), byHand(rows("contacts")[0].email)]) {
      const r = await ask(id);
      expect([r.company, r.open.map((d) => d.id)]).toEqual(["Elm Trust", [41]]);
    }
    rows("meetings").find((m) => m.id === asPerson).workspaceId = OTHER;
    expect(await ask(asPerson)).toEqual({ company: null, open: [], productId: null });
    expect([rows("contacts").length, rows("prospects").length, rows("accounts").length]).toEqual([3, 2, 2]);
  });
  it("a contact who isn't in People yet has a company all the same: it is known, not asked for and then ignored", async () => {
    const ask = (id: number) => caller(REP).meetings.beforeDeal({ id });
    Object.assign(rows("contacts")[0], { personProspectId: null, accountId: 81 });
    deal(44, { accountId: 81, stage: "lead_in" });
    const byAddress = meet({ relatedType: null, relatedId: null, contactEmail: rows("contacts")[0].email, company: null });
    for (const id of [byAddress, meet({ relatedType: "contact", relatedId: 70 }), meet({ relatedType: "account", relatedId: 81 })]) {
      const r = await ask(id);
      expect([r.company, r.open.map((d) => d.id)]).toEqual(["Elm Trust", [44]]);
    }
    // One whose company was deleted is asked for it.
    rows("accounts").find((a) => a.id === 81).workspaceId = OTHER;
    expect((await ask(byAddress)).company).toBeNull();
  });
  it("and with a contact that has no company: the one named with the meeting", async () => {
    const m = meet({ relatedType: null, relatedId: null, contactEmail: "ida@lone.example", company: null });
    await caller(REP).meetings.startDeal({ id: m, name: "Lone", company: "Elm Trust" });
    expect([made().accountId, rows("contacts").find((c) => c.id === 71).accountId, rows("contacts").length]).toEqual([81, 81, 3]);
  });
  it("the campaign that found them counts it, once", async () => {
    rows("are_campaigns").push({ id: 3, workspaceId: WS, name: "C", opportunitiesCreated: 2 }, { id: 4, workspaceId: WS, name: "D", opportunitiesCreated: 0 });
    rows("prospect_queue").push(
      { id: 7, workspaceId: WS, campaignId: 3, personProspectId: 500, linkedOpportunityId: null, linkedContactId: null },
      { id: 8, workspaceId: WS, campaignId: 4, personProspectId: 500, linkedOpportunityId: null, linkedContactId: null },
    );
    const r = await caller(REP).meetings.startDeal({ id: meet({ relatedType: "prospect", relatedId: 500 }), name: "Elm" });
    expect(rows("prospect_queue").map((q) => q.linkedOpportunityId)).toEqual([null, r.id]);
    expect(rows("prospect_queue")[1].linkedContactId).toBe(rows("contacts").at(-1).id);
    expect(made().campaignId).toBe(4);
    expect(rows("are_campaigns").map((c) => Number(c.opportunitiesCreated))).toEqual([2, 1]);
    // A second deal with them is not the campaign's doing.
    Object.assign(made(), { stage: "signed", wonAt: ago(30), createdAt: ago(40) });
    await caller(REP).meetings.startDeal({ id: meet({ relatedType: "prospect", relatedId: 500 }), name: "Elm again" });
    expect(rows("are_campaigns").map((c) => Number(c.opportunitiesCreated))).toEqual([2, 1]);
  });
  it("says what is missing when it can't", async () => {
    const no = (over: Record<string, unknown>) => caller(REP).meetings.startDeal({ id: meet(over), name: "X" }).catch((e) => e.message as string);
    rows("leads").push({ id: 30, workspaceId: WS, convertedContactId: null, convertedOpportunityId: null });
    expect([
      await no({ relatedType: "contact", relatedId: 71 }), await no({ relatedType: "prospect", relatedId: 501 }), await no({ relatedType: "prospect", relatedId: 999 }),
      await no({ relatedType: "lead", relatedId: 30 }), await no({ relatedType: "lead", relatedId: 31 }), await no({ relatedType: null, relatedId: null, contactEmail: "who@nobody.example", company: null }),
    ]).toEqual([
      "They have no company yet. Add one on their page, then start the deal.",
      "They have no email address yet. Add one on their page in People, then start the deal.",
      "This person isn't in People any more, so there is nobody to start a deal with.",
      "Convert this lead first: that makes its company, its person and the deal.",
      "This lead was deleted, so there is nobody to start a deal with. Start it on their company's page.",
      "Name the company this deal is with.",
    ]);
    expect(rows("opportunities")).toHaveLength(0);
    await expect(caller(REP).meetings.startDeal({ id: meet({ workspaceId: OTHER }), name: "X" })).rejects.toThrow("Meeting not found");
  });
});

describe("the deal's page names its meetings", () => {
  const of = async (id: number) => (await caller(REP).meetings.ofDeal({ opportunityId: id })).map((m) => m.id);
  it("its own and its people's, latest first, and none that is about another deal", async () => {
    deal(90, { createdAt: ago(30) }); deal(91, { accountId: 81, createdAt: ago(30) }, []);
    const a = meet({ scheduledAt: ago(4) }), b = meet({ relatedType: "opportunity", relatedId: 90, scheduledAt: ago(2) });
    meet({ relatedType: "opportunity", relatedId: 91 }); meet({ workspaceId: OTHER }); meet({ status: "proposed", scheduledAt: null }); meet({ status: "cancelled" });
    const c = meet({ status: "scheduled", scheduledAt: new Date(Date.now() + DAY), relatedType: "account", relatedId: 80 });
    expect([await of(90), (await of(91)).length, await of(99)]).toEqual([[c, b, a], 1, []]);
  });
  it("of somebody on two deals, each meeting is on one", async () => {
    deal(90, { createdAt: ago(30), stage: "signed", wonAt: ago(10) }); deal(91, { createdAt: ago(5) });
    const then = meet({ scheduledAt: ago(20) }), now = meet({ scheduledAt: ago(1) });
    expect([await of(90), await of(91)]).toEqual([[then], [now]]);
  });
  it("somebody met before they were a contact, and the lead it came from", async () => {
    rows("prospects").find((p) => p.id === 500).linkedContactId = 70;
    rows("leads").push({ id: 30, workspaceId: WS, convertedOpportunityId: 90, convertedContactId: null });
    deal(90);
    const a = meet({ relatedType: "prospect", relatedId: 500, scheduledAt: ago(2) }), b = meet({ relatedType: "lead", relatedId: 30, scheduledAt: ago(4) });
    expect(await of(90)).toEqual([a, b]);
  });
  it("with what was said, never the transcript", async () => {
    deal(90); meet({ minutes: { summary: " They want it by May. " }, transcript: "secret" });
    const [m] = await caller(REP).meetings.ofDeal({ opportunityId: 90 });
    expect([m.hasMinutes, m.summary, JSON.stringify(m).includes("secret")]).toEqual([true, "They want it by May.", false]);
  });
  it("in words: agreed, took place, they didn't come, or the question nobody answered", () => {
    const at = (status: string, d: number) => meetingWord({ id: 1, status, scheduledAt: ago(d) }, Date.now());
    expect([at("scheduled", -2), at("scheduled", 2), at("completed", 2), at("no_show", 2)]).toEqual(["Agreed", "Did it take place?", "Took place", "They didn't come"]);
  });
});

describe("the minutes go on the deal", () => {
  const save = (meetingId: number, stageMove: { toStage: string } | null = null) => caller(REP).debrief.save({
    meetingId, summary: "They want it by May.", minutes: [], decisions: [], actions: [{ title: "Send the plan", dueInDays: 2 }], stageMove,
  });
  it("the deal its person is on gets them and the tasks, and they can move it on", async () => {
    rows("crm_pipeline_stages").push({ id: 13, workspaceId: WS, pipelineId: 1, key: "talks", label: "Talks", sortOrder: 20, defaultWinProb: 40, isWon: false, isLost: false });
    deal(90);
    const r = await save(meet(), { toStage: "talks" });
    expect(rows("activities").filter((a) => a.type === "meeting").map((a) => [a.relatedType, a.relatedId, a.subject])).toEqual([["opportunity", 90, "Minutes: Intro 1"]]);
    expect(rows("tasks").map((t) => [t.relatedType, t.relatedId])).toEqual([["opportunity", 90]]);
    expect([r.stageChanged, rows("opportunities")[0].stage]).toEqual([true, "talks"]);
  });
  it("and are still on the person's own timeline", async () => {
    deal(90); await save(meet());
    const seen = await caller(REP).activities.list({ relatedType: "contact", relatedId: 70 });
    expect(seen.map((a) => a.subject)).toEqual(["Minutes: Intro 1"]);
    expect(await caller(REP).activities.list({ relatedType: "contact", relatedId: 71 })).toEqual([]);
  });
  it("and still count when the person's relationship is scored", async () => {
    deal(90); await save(meet());
    llm.said = JSON.stringify({ relStrengthScore: 50, label: "active" });
    await caller(REP).contactsAi.scoreRelStrength({ contactId: 70 });
    expect(llm.asked).toContain("Meetings: 1");
  });
  it("without a deal they stay on the person, once", async () => {
    await save(meet());
    expect(rows("activities").map((a) => [a.relatedType, a.relatedId])).toEqual([["contact", 70]]);
    expect(await caller(REP).activities.list({ relatedType: "contact", relatedId: 70 })).toHaveLength(1);
  });
});

describe("Home asks how a past meeting went", () => {
  const home = async () => (await caller(REP).attention.summary()).meetingsToClose;
  it("agreed and gone by for an hour, new by when it was to take place, latest three named", async () => {
    for (const d of [2, 5, 9, 12, 50]) meet({ status: "scheduled", scheduledAt: ago(d), createdAt: ago(60) });
    meet({ status: "scheduled", scheduledAt: new Date(Date.now() - 20 * 60_000) }); meet({ status: "scheduled", scheduledAt: new Date(Date.now() + DAY) });
    meet({ status: "completed" }); meet({ status: "invited" }); meet({ status: "scheduled", workspaceId: OTHER });
    const r = await home();
    expect([r.count, r.fresh, r.items.map((m) => m.id)]).toEqual([5, 4, [1, 2, 3]]);
  });
  it("and stops once somebody says", async () => {
    const m = meet({ status: "scheduled" });
    expect((await home()).count).toBe(1);
    await caller(REP).meetings.complete({ id: m });
    expect((await home()).count).toBe(0);
  });
});

describe("past meetings", () => {
  it("come by when they took place, not by when they were added", async () => {
    const [old, none, recent] = [meet({ scheduledAt: ago(30), createdAt: ago(1) }), meet({ status: "cancelled", scheduledAt: null, createdAt: ago(9) }), meet({ status: "no_show", scheduledAt: ago(1), createdAt: ago(60) })];
    const ids = async (input: object) => (await caller(REP).meetings.list(input as any)).map((m) => m.id);
    expect(await ids({ statuses: ["completed", "no_show", "cancelled"] })).toEqual([recent, none, old]);
    // The latest is among the few the page asks for.
    expect(await ids({ statuses: ["completed", "no_show", "cancelled"], limit: 1 })).toEqual([recent]);
    // A list with open ones in it stays as it was.
    expect((await ids({})).at(-1)).toBe(recent);
    expect(read("client/src/pages/usip/MeetingsV2.tsx")).toContain('m.status === "cancelled").sort(latestFirst)');
    expect(rows("meetings").slice().sort(latestFirst).map((m) => m.id)).toEqual([recent, none, old]);
  });
});

describe("the screens", () => {
  const page = read("client/src/pages/usip/MeetingsV2.tsx");
  it("a meeting that took place offers a deal, a lead its conversion with the deal ticked, and one with a deal names it", () => {
    expect(page).toContain('{m.status === "completed" && !m.deal && (');
    expect(page).toContain("(m.convertFirst ? setConvertLead(m.relatedId!) : setDealFor(m))");
    expect(page).toContain("leadId={convertLead} dealToo");
    const convert = read("client/src/components/usip/ConvertLeadDialog.tsx");
    expect(convert).toContain("setWithDeal(dealToo);");
    // Nobody knows the value after a first talk: empty is fine.
    expect(convert).toContain("if (withDeal && !(Number(dealValue) >= 0)) {");
    expect(page).toContain("href={`/opportunities/${m.deal.id}`}");
    // The deal once, and no record by its inner name ("opportunity", "prospect").
    expect(page).toContain('{href && !(m.deal && m.relatedType === "opportunity") && <Link');
    expect(page).not.toContain("{m.relatedType}</Link>");
  });
  it("the box asks for a company only where none is known, and keeps what is typed while it is open", () => {
    const box = read("client/src/components/usip/StartDealDialog.tsx");
    expect(box).toContain('{unlinked && !company && <Field name="company" label="Company" required />}');
    expect(box).toContain("retry: false, gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false");
    expect(box.match(/<OpenAlready /g)).toHaveLength(2);
  });
  it("Home's card opens the view that asks, and the deal's page lists its meetings", () => {
    expect(read("client/src/components/usip/AttentionPanel.tsx")).toContain("s.meetingsToClose.fresh > 0");
    expect(read("shared/attentionQueues.ts")).toContain('meetingsToClose: { href: "/v2/meetings?view=past"');
    expect(read("client/src/pages/usip/OpportunityDetail.tsx")).toContain("<RecordMeetings opportunityId={o.id} />");
  });
});
