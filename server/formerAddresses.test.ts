/**
 * What went to somebody, and what they answered, stays theirs when their
 * address is put right (2027-01-02). Their page said "Nobody has written to
 * them yet" the moment a new address was saved, and People's filter listed
 * them among the people to start with. Run through the real routers against
 * the SQL-evaluating fake; the people are made up.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { formerAddresses } from "./services/formerAddresses";
import { healthForAccounts } from "./services/relationshipHealth";
import { findSuppression, recordSuppressionTarget } from "./services/suppression";
import { addressesSearched } from "@shared/emailActivity";
import { OUTREACH_FILTER_IDS, outreachHeadline, outreachState, type OutreachFilter } from "@shared/outreach";

const WS = 2, OTHER = 5, PAT = 100, MODEL = 11;
const OLD = "pat@pine.example", NEW = "pat@home.example";
const rows = (t: string) => h.db.rowsOf(t) as any[];
const row = (t: string, id: number) => rows(t).find((r) => r.id === id);
const api = () => appRouter.createCaller({
  user: { id: 1, openId: "u", email: "a@lsi.example", name: "A", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS), host: "app.example" } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const standing = (id = PAT) => api().prospects.outreach({ id });
const day = (iso: string) => new Date(`${iso}T15:00:00Z`);

let next = 1000;
const person = (id = PAT, over: Record<string, unknown> = {}) => { const p = {
  id, workspaceId: WS, firstName: id === PAT ? "Pat" : `First${id}`, lastName: "Example", title: "Clerk", company: "Pine County", companyDomain: null, email: id === PAT ? OLD : `p${id}@pine.example`,
  linkedinUrl: null, emailStatus: "valid", emailVerifiedAt: new Date(), verificationStatus: null, linkedLeadId: null, linkedContactId: null, accountId: null, fieldProvenance: null, ...over };
  rows("prospects").push(p); return p; };
const sent = (toEmail = OLD, over: Record<string, unknown> = {}) => rows("email_log").push({
  id: ++next, workspaceId: WS, source: "campaign", sourceLabel: "Counties", toEmail, subject: "Hello", bodyPreview: "Hello Pat", status: "sent", bouncedAt: null, sentAt: day("2026-12-01"), ...over });
const reply = (fromEmail = OLD, over: Record<string, unknown> = {}) => rows("email_replies").push({
  id: ++next, workspaceId: WS, fromEmail, receivedAt: day("2026-12-03"), replyClass: "follow_up_question", copyOf: null, ...over });
const queued = (sequenceStatus: string, over: Record<string, unknown> = {}) => rows("prospect_queue").push({
  id: ++next, workspaceId: WS, campaignId: 50, personProspectId: PAT, person_prospect_id: PAT, email: OLD, sequenceStatus, rejectionKind: null, rejectionReason: null, rejectedAt: null, ...over });
const audited = (entityType: string, entityId: number, before: unknown, over: Record<string, unknown> = {}) => rows("audit_log").push({
  id: ++next, workspaceId: WS, actorUserId: 1, action: "update", entityType, entityId, before, after: null, createdAt: new Date(), ...over });
const ago = (days: number) => new Date(Date.now() - days * 86_400_000);
const mailbox = (to: string, at = ago(1)) => rows("unipile_emails_cache").push({
  id: ++next, workspaceId: WS, unipileAccountId: "box", role: "sent", lastEvent: "sent_folder", subject: null, emailDate: at, toJson: [{ identifier: to }], ccJson: null });
/** Somebody types a new address on the person's page and saves it. */
const putRight = (email: string | null = NEW, id = PAT) => api().prospects.update({ id, email });
const listed = async (outreach: OutreachFilter) => (await api().prospects.matchingIds({ filter: { outreach: [outreach] } })).ids.sort((a: number, b: number) => a - b);
/** Where they stand, and that exactly that filter lists them. */
const stands = async (id = PAT) => {
  const on = (await Promise.all(OUTREACH_FILTER_IDS.map(async (f) => ((await listed(f)).includes(id) ? f : null)))).filter(Boolean);
  const state = outreachState((await standing(id))!);
  expect(on, "the filter says what the page says").toEqual([state]);
  return state;
};

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { [WS]: "admin" }, wsId: () => WS }); next = 1000;
  rows("workspaces").push({ id: WS, name: "Team", slug: "team", ownerUserId: 1, archivedAt: null, plan: "trial" });
  rows("are_campaigns").push({ id: 50, workspaceId: WS, name: "Counties", status: "paused", archivedAt: null });
  rows("unipile_accounts").push({ id: 1, workspaceId: WS, unipileAccountId: "box", status: "OK" });
});

describe("a new address saved on a person's page", () => {
  it("leaves what was sent and answered where it was", async () => {
    person(); sent(); sent(OLD, { sentAt: day("2026-12-02") }); reply(); queued("replied");
    const was = await standing();
    expect(outreachHeadline(was!)).toMatch(/^They answered on /);
    await putRight();
    expect(row("prospects", PAT)).toMatchObject({ email: NEW, emailStatus: null });
    const is = await standing();
    expect({ ...is, stop: null }).toEqual({ ...was, stop: null, addresses: [NEW, OLD] });
    expect([is!.sent, is!.lastSentAt, is!.answeredAt]).toEqual([2, day("2026-12-02"), day("2026-12-03")]);
    expect(await stands()).toBe("answered");
  });

  it("with no campaign of theirs to go by either", async () => {
    person(); sent();
    await putRight();
    expect(outreachHeadline((await standing())!)).toMatch(/^1 email from Velocity, the last on /);
    expect(await stands()).toBe("written");
  });

  it("twice, and everything written at each of them counts once", async () => {
    person(); sent(); reply();
    await putRight("pat@second.example"); sent("pat@second.example", { sentAt: day("2026-12-05") });
    await putRight(); sent(NEW, { sentAt: day("2026-12-07") });
    const o = await standing();
    expect([o!.sent, o!.lastSentAt, o!.answeredAt]).toEqual([3, day("2026-12-07"), day("2026-12-03")]);
  });

  it("and back again: nothing is counted twice", async () => {
    person(); sent();
    await putRight(); await putRight(OLD);
    expect((await standing())!.sent).toBe(1);
    expect(await formerAddresses(h.db, WS, "prospect", [PAT])).toEqual(new Map([[PAT, [NEW]]]));
  });

  it("to none at all", async () => {
    person(); sent(); reply();
    await putRight(null);
    expect(await stands()).toBe("answered");
  });

  it("because their mail came back: nobody has reached them yet", async () => {
    person(); sent(OLD, { bouncedAt: day("2026-12-01"), bounceType: "hard" }); sent(OLD, { status: "failed" });
    await putRight();
    expect((await standing())!.sent).toBe(0);
    expect(await stands()).toBe("untouched");
  });

  it("nor has the same email, as the mailbox it went from keeps it", async () => {
    person(); sent(OLD, { sentAt: ago(20), bouncedAt: ago(20) }); mailbox(OLD, ago(20));
    await putRight();
    expect(await stands()).toBe("untouched");
    mailbox(OLD, ago(3)); // still dead when a colleague tried again
    expect(await stands()).toBe("untouched");
    mailbox(OLD, ago(40)); // it worked then
    expect(await stands()).toBe("written");
    expect((await standing())!.lastSentAt!.getTime()).toBeLessThan(ago(39).getTime());
  });

  it("nor one written in Outlook that the mail server sent back", async () => {
    person(); mailbox(OLD, ago(5)); rows("email_suppressions").push({ id: 1, workspaceId: WS, email: OLD, reason: "bounce", prospectId: null, createdAt: ago(4) });
    await putRight();
    expect(await stands()).toBe("untouched");
    rows("email_suppressions")[0].workspaceId = OTHER;
    expect(await stands()).toBe("written");
  });

  it("an away note, or the copy of an answer, is still no answer", async () => {
    person(); sent(); reply(OLD, { replyClass: "out_of_office" }); reply(OLD, { copyOf: 9 });
    await putRight();
    expect(await stands()).toBe("written");
  });

  it("what a colleague wrote from Outlook counts, and so does a campaign still holding the old one", async () => {
    person(); mailbox("Pat@Pine.example");
    await putRight();
    expect(await stands()).toBe("written");
    rows("unipile_emails_cache").length = 0;
    queued("enrolled", { personProspectId: null, person_prospect_id: null }); // found by the address alone
    expect(await stands()).toBe("waiting");
  });

  it("a sequence on a contact of theirs that kept the old one still has them", async () => {
    person(); rows("contacts").push({ id: 5, workspaceId: WS, email: OLD, personProspectId: null, customFields: null });
    rows("sequences").push({ id: 60, workspaceId: WS, name: "Welcome", status: "active", steps: [] });
    rows("enrollments").push({ id: 1, workspaceId: WS, sequenceId: 60, prospectId: null, contactId: 5, leadId: null, status: "active", exitReason: null, startedAt: day("2026-12-01") });
    await putRight();
    expect((await standing())!.places.map((p) => p.name)).toEqual(["Welcome"]);
    expect(await stands()).toBe("waiting");
  });
});

describe("whose an earlier address is", () => {
  it("nobody has one who only had something else edited", async () => {
    person();
    await api().prospects.update({ id: PAT, title: "Head clerk" });
    expect(rows("audit_log").length).toBeGreaterThan(0);
    expect(await formerAddresses(h.db, WS, "prospect")).toEqual(new Map());
  });

  it("not theirs when it is somebody else's: typed on the wrong person, and put right", async () => {
    person(); person(101, { firstName: "Robin", email: OLD }); sent(); reply();
    await putRight();
    expect([await stands(PAT), await stands(101)]).toEqual(["untouched", "answered"]);
  });

  it("theirs when the other row is them again", async () => {
    person(); person(101, { firstName: " PAT", email: OLD }); sent(); reply();
    await putRight();
    expect([await stands(PAT), await stands(101)]).toEqual(["answered", "answered"]);
  });

  it("the ones a merge dropped, the one a lookup replaced, and the one a campaign wrote to", async () => {
    for (const id of [100, 101, 102, 103]) person(id, { firstName: `First${id}`, email: `now${id}@pine.example` });
    audited("person_merge", 100, { rows: [] }, { action: "delete", after: { discardedEmails: ["Merged@Pine.example", "other@pine.example"] } });
    rows("prospect_field_history").push(
      { id: 1, workspaceId: WS, prospectId: 101, field: "email", oldValue: "looked@pine.example", newValue: "now101@pine.example", changedAt: new Date() },
      { id: 2, workspaceId: WS, prospectId: 101, field: "title", oldValue: "a@b.example", newValue: "Clerk", changedAt: new Date() });
    queued("completed", { personProspectId: 102, email: "campaign@pine.example" });
    queued("completed", { personProspectId: 103, email: "NOW103@pine.example" });
    audited("prospect_email_verify", 103, { email: "typed@pine.example", emailStatus: "invalid" });
    expect(await formerAddresses(h.db, WS, "prospect")).toEqual(new Map([
      [100, ["merged@pine.example", "other@pine.example"]], [101, ["looked@pine.example"]], [102, ["campaign@pine.example"]], [103, ["typed@pine.example"]]]));
    sent("other@pine.example"); reply("looked@pine.example"); sent("campaign@pine.example"); sent("typed@pine.example");
    expect([await stands(100), await stands(101), await stands(102), await stands(103)]).toEqual(["written", "answered", "written", "written"]);
  });

  it("a merge's list may come as text, and what is no address is none", async () => {
    person(PAT, { email: NEW }); person(101, { email: null });
    audited("person_merge", PAT, null, { after: { discardedEmails: JSON.stringify([OLD, null, 7]) } });
    audited("prospect", PAT, { email: null }); audited("prospect", PAT, { email: "  " }); audited("prospect", PAT, { title: "Clerk" }); audited("prospect", PAT, null);
    audited("prospect", 101, { email: null }); audited("prospect", 999, { email: "gone@pine.example" });
    expect(await formerAddresses(h.db, WS, "prospect")).toEqual(new Map([[PAT, [OLD]]]));
  });

  it("only of those asked about, however many, and never another workspace's", async () => {
    for (let id = 200; id < 560; id++) { person(id); audited("prospect", id, { email: `was${id}@pine.example` }); }
    person(700, { workspaceId: OTHER }); audited("prospect", 700, { email: "was700@pine.example" }, { workspaceId: OTHER });
    audited("prospect", 200, { email: "elsewhere@pine.example" }, { workspaceId: OTHER });
    rows("prospect_field_history").push({ id: 1, workspaceId: OTHER, prospectId: 200, field: "email", oldValue: "elsewhere@pine.example", newValue: null, changedAt: new Date() });
    queued("completed", { workspaceId: OTHER, personProspectId: 200, email: "elsewhere@pine.example" });
    expect((await formerAddresses(h.db, WS, "prospect", [200, 201])).size).toBe(2);
    expect((await formerAddresses(h.db, WS, "prospect", [200])).get(200)).toEqual(["was200@pine.example"]);
    const many = Array.from({ length: 300 }, (_, i) => 200 + i);
    expect([...(await formerAddresses(h.db, WS, "prospect", many)).keys()].sort((a, b) => a - b)).toEqual(many);
    expect((await formerAddresses(h.db, WS, "prospect", [])).size).toBe(0);
    sent("was700@pine.example", { workspaceId: OTHER }); sent("was200@pine.example", { workspaceId: OTHER }); reply("was201@pine.example", { workspaceId: OTHER });
    expect(await listed("written")).toEqual([]); expect(await listed("answered")).toEqual([]);
    for (let id = 200; id < 560; id++) sent(`was${id}@pine.example`);
    expect((await listed("written")).length).toBe(360);
  });
});

describe("the other places that ask", () => {
  it("their timeline keeps the emails, and says which went to the old address", async () => {
    person(); sent(); sent(OLD, { bouncedAt: day("2026-12-09"), sentAt: day("2026-12-09") });
    await putRight(); sent(NEW, { sentAt: day("2026-12-10") });
    const got = (await api().activities.list({ relatedType: "prospect", relatedId: PAT })).filter((a) => a.type === "email");
    expect(got.map((a) => a.body!.split("\n")[0])).toEqual([
      "Sent by the campaign Counties.",
      `Came back undelivered. Sent by the campaign Counties. It went to ${OLD}, an address they had before.`,
      `Sent by the campaign Counties. It went to ${OLD}, an address they had before.`,
    ]);
  });

  it("\"See the emails\" finds them all on the Emails page, sent and answered, and nobody else's", async () => {
    person(); sent(); reply(OLD, { campaignId: 50, subject: "Re: Hello", bodyText: "Yes" }); sent("patty@pine.example"); reply("robin@pine.example", { campaignId: 50, bodyText: `Ask ${OLD}` });
    await putRight(); sent(NEW); queued("enrolled", { email: OLD });
    const { addresses } = (await standing())!;
    const { rows: got } = await api().emailActivity.list({ search: addresses.join(" ") });
    expect(got.map((r) => `${r.direction} ${r.toEmail ?? r.fromEmail}`).sort()).toEqual(expect.arrayContaining([`outbound ${NEW}`, `outbound ${OLD}`]));
    expect(got.filter((r) => r.direction === "inbound").map((r) => r.fromEmail)).toEqual([OLD]);
    expect(got).toHaveLength(3);
  });

  it("several addresses are looked for one by one; anything else as it was typed", () => {
    expect(addressesSearched(" Pat@Home.example  pat@pine.example ")).toEqual(["pat@home.example", "pat@pine.example"]);
    expect(addressesSearched("a@b.example, c@d.example")).toEqual(["a@b.example", "c@d.example"]);
    for (const other of ["", "pat@home.example", "reading rooms", "pat@home.example reading", "@home.example @pine.example"]) expect(addressesSearched(other), other).toBeNull();
  });

  it("so do a contact's and a lead's", async () => {
    rows("contacts").push({ id: 5, workspaceId: WS, firstName: "Pat", lastName: "Example", email: NEW }); rows("leads").push({ id: 7, workspaceId: WS, firstName: "Pat", lastName: "Example", email: NEW });
    audited("contact", 5, { email: OLD }); audited("lead", 7, { email: OLD }); sent(OLD, { source: "mailbox", fromEmail: "ada@lsi.example" });
    for (const [type, id] of [["contact", 5], ["lead", 7]] as const) {
      const got = await api().activities.list({ relatedType: type, relatedId: id });
      expect(got.map((a) => a.body!.split("\n")[0]), type).toEqual([`Written by hand, from ada@lsi.example. It went to ${OLD}, an address they had before.`]);
    }
  });

  it("Home suggests nobody it has written to at an earlier address, and somebody its mail never reached", async () => {
    rows("score_models").push({ id: MODEL, workspaceId: WS, objectType: "person", isPrimary: true, status: "active", name: "Fit" });
    for (const id of [100, 101, 102, 103, 104]) { person(id, { email: `was${id}@pine.example` }); rows("score_results").push({ id, workspaceId: WS, scoreModelId: MODEL, objectType: "person", objectId: id, normalizedScore: 50, rating: "excellent", isDisqualified: false }); }
    sent("was100@pine.example"); reply("was101@pine.example"); sent("was102@pine.example", { bouncedAt: ago(9), sentAt: ago(9) }); mailbox("was102@pine.example", ago(9)); mailbox("was104@pine.example");
    for (const id of [100, 101, 102, 103, 104]) { await putRight(`now${id}@pine.example`, id); Object.assign(row("prospects", id), { emailStatus: "valid", emailVerifiedAt: new Date() }); }
    expect((await api().prospects.suggested()).people.map((p) => p.id).sort()).toEqual([102, 103]);
  });

  it("a company whose contact got a new address isn't quiet because of it", async () => {
    rows("accounts").push({ id: 30, workspaceId: WS, name: "Pine County" });
    rows("contacts").push({ id: 5, workspaceId: WS, firstName: "Pat", lastName: "Example", accountId: 30, email: NEW });
    audited("contact", 5, { email: OLD });
    reply(OLD, { contactId: 5, accountId: 30, receivedAt: ago(9) });
    const health = async () => { const [one] = await healthForAccounts(h.db, WS, [30], Date.now()); return [one!.daysSinceTouch, one!.inputs.theyWroteLast]; };
    sent(OLD, { sentAt: ago(1), bouncedAt: ago(1) });
    expect(await health()).toEqual([9, true]); // it came back: they are still the last to have written
    sent(OLD, { sentAt: ago(3) });
    expect(await health()).toEqual([3, false]);
  });
});

describe("somebody who asked to be left alone", () => {
  const optOut = (over: Record<string, unknown> = {}) => rows("email_suppressions").push({ id: ++next, workspaceId: WS, email: OLD, reason: "unsubscribe", prospectId: null, ...over });
  const stopped = async (id = PAT) => (await findSuppression(WS, await recordSuppressionTarget(WS, { relatedType: "prospect", relatedId: id }), "email"))?.reason ?? null;

  it("still is at the new address, though they were on the list before anybody added them", async () => {
    person(); optOut();
    expect(await stopped()).toBe("unsubscribe");
    await putRight();
    expect(await stopped()).toBe("unsubscribe");
    expect((await standing())!.stop).toBe("suppressed");
    expect(rows("email_suppressions")[1]).toMatchObject({ email: NEW, reason: "unsubscribe", source: "correction", prospectId: PAT, notes: `Carried from ${OLD} when their address was corrected.` });
    await putRight("pat@third.example");
    expect(rows("email_suppressions")).toHaveLength(2); // the second one names them, and stops them at any address
    expect(await stopped()).toBe("unsubscribe");
  });

  it("through the campaigns' own list as well", async () => {
    person(); rows("are_suppression_list").push({ id: 1, workspaceId: WS, email: OLD, reason: "do_not_contact", prospectId: null });
    await putRight();
    expect(await stopped()).toBe("do_not_contact");
    expect(rows("are_suppression_list")).toHaveLength(2);
    expect(rows("are_suppression_list")[1]).toMatchObject({ workspaceId: WS, email: NEW, reason: "do_not_contact", prospectId: PAT, addedByUserId: 1 });
    expect(rows("email_suppressions")).toHaveLength(0);
  });

  it("nothing is added when the entry names them already, or the new address is listed", async () => {
    person(); optOut({ prospectId: PAT });
    await putRight();
    expect(rows("email_suppressions")).toHaveLength(1);
    expect(await stopped()).toBe("unsubscribe");
    rows("email_suppressions").length = 0;
    optOut({ email: NEW }); optOut({ email: "pat@third.example" });
    await putRight("pat@third.example");
    expect(rows("email_suppressions")).toHaveLength(2);
  });

  it("their other row's goes with them; somebody else's, another workspace's and a bounce do not", async () => {
    person(); person(101, { firstName: "Pat", email: OLD }); optOut({ prospectId: 101 });
    await putRight();
    expect(await stopped()).toBe("unsubscribe");

    person(200); person(201, { firstName: "Robin" });
    optOut({ email: "p200@pine.example", prospectId: 201 }); optOut({ email: "p200@pine.example", reason: "bounce" }); optOut({ email: "p200@pine.example", workspaceId: OTHER });
    rows("are_suppression_list").push({ id: 1, workspaceId: WS, email: "p200@pine.example", reason: "bounce", prospectId: null });
    const n = rows("email_suppressions").length;
    await putRight("robin.not@pine.example", 200);
    expect([rows("email_suppressions").length, rows("are_suppression_list").length, await stopped(200)]).toEqual([n, 1, null]);
  });

  it("a contact nobody in People stands behind keeps theirs too", async () => {
    rows("contacts").push({ id: 5, workspaceId: WS, firstName: "Pat", lastName: "Example", email: OLD, personProspectId: null, customFields: null, emailVerificationStatus: null });
    optOut();
    await api().contacts.update({ id: 5, patch: { email: NEW } });
    expect(rows("email_suppressions")[1]).toMatchObject({ email: NEW, contactId: 5, prospectId: null });
  });
});
