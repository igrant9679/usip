/**
 * Where a person stands with outreach (2026-12-31). A good fit that a campaign
 * had set aside read "No activity yet" on their own page. Run through the real
 * router against the SQL-evaluating fake; the people are made up.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, query: null as any };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("@/lib/trpc", () => ({ trpc: { prospects: { outreach: { useQuery: () => h.query } } } }));
vi.mock("wouter", async () => { const { createElement } = await import("react"); return { Link: ({ href, children, ...p }: any) => createElement("a", { href, ...p }, children) }; });

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { REJECTED_AFTER_REPLY, REJECTED_BOUNCED } from "@shared/rejectionKind";
import { outreachHeadline, outreachStop, placeLine, whyLeftOut, type Outreach, type OutreachPlace } from "@shared/outreach";
import { OutreachStanding } from "../client/src/components/usip/people/OutreachStanding";

const WS = 2, OTHER = 5, ME = 1, PAT = 100;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const api = () => appRouter.createCaller({
  user: { id: ME, openId: "u", email: "a@lsi.example", name: "A", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS), host: "app.example" } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const standing = (id = PAT) => api().prospects.outreach({ id });

let next = 0;
const person = (over: Record<string, unknown> = {}) => { const p = {
  id: PAT, workspaceId: WS, firstName: "Pat", lastName: "Example", title: "Web Manager", company: "Pine County", companyDomain: null, email: "pat@pine.example", linkedinUrl: null,
  emailStatus: "valid", emailVerifiedAt: new Date(), verificationStatus: null, linkedLeadId: null, linkedContactId: null, accountId: null, fieldProvenance: null, ...over }; rows("prospects").push(p); return p; };
const campaign = (name: string, status = "active", ws = WS) => { const c = { id: ++next, workspaceId: ws, name, status, archivedAt: null }; rows("are_campaigns").push(c); return c.id; };
const queued = (campaignId: number, sequenceStatus: string, over: Record<string, unknown> = {}) => rows("prospect_queue").push({
  id: ++next, workspaceId: WS, campaignId, personProspectId: PAT, person_prospect_id: PAT, email: "pat@pine.example", sequenceStatus, rejectionKind: null, rejectionReason: null, rejectedAt: null, ...over });
const day = (iso: string) => new Date(`${iso}T15:00:00Z`);

beforeEach(() => { h.db = makeSqlFakeDb({ roles: { [WS]: "rep" }, wsId: () => WS }); next = 0; });

describe("what the page is told", () => {
  it("nobody has written, nothing has them, nothing stops anyone", async () => {
    person();
    expect(await standing()).toEqual({ places: [], sent: 0, lastSentAt: null, answeredAt: null, leftAt: null, addresses: ["pat@pine.example"], stop: null });
  });

  it("a campaign that left them out, with its reason, and the one still writing first", async () => {
    person();
    const out = campaign("Counties"), on = campaign("Schools", "paused");
    queued(out, "skipped", { rejectionKind: "person", rejectionReason: "Weaker fit: a city, not a county", rejectedAt: day("2026-12-20") });
    queued(on, "enrolled");
    const o = await standing();
    expect(o.places.map((p) => [p.name, p.state, p.parked, p.why])).toEqual([["Schools", "enrolled", "paused", null], ["Counties", "skipped", null, "Weaker fit: a city, not a county"]]);
    expect(o.places[1]!.at).toEqual(day("2026-12-20"));
    expect(o.stop).toBeNull(); // being worked is not a reason to leave them alone
  });

  it("held twice by one campaign, they are in it once, where they got furthest", async () => {
    person();
    const c = campaign("Counties");
    queued(c, "skipped", { rejectionKind: "dedupe", rejectionReason: "Audit & fix: the same person as row 41 in campaign 1" });
    queued(c, "replied", { personProspectId: null, person_prospect_id: null }); // found by the address
    queued(c, "skipped", { rejectionKind: "dedupe", rejectionReason: "Audit & fix: the same person as row 42 in this campaign" });
    const o = await standing();
    expect(o.places.map((p) => p.state)).toEqual(["replied"]);
  });

  it("sequences, by the person, their contact or their lead", async () => {
    person({ linkedLeadId: 7 });
    rows("contacts").push({ id: 5, workspaceId: WS, email: "pat@pine.example", personProspectId: null, customFields: null });
    rows("leads").push({ id: 7, workspaceId: WS, email: "old@pine.example", customFields: null });
    for (const [id, name, status] of [[31, "Welcome", "active"], [32, "Autumn", "archived"], [33, "Follow up", "active"]] as const) rows("sequences").push({ id, workspaceId: WS, name, status, steps: [] });
    rows("enrollments").push(
      { id: 1, workspaceId: WS, sequenceId: 31, prospectId: PAT, contactId: null, leadId: null, status: "finished", exitReason: null, startedAt: day("2026-11-01") },
      { id: 2, workspaceId: WS, sequenceId: 32, prospectId: null, contactId: 5, leadId: null, status: "exited", exitReason: "booked_meeting", startedAt: day("2026-11-02") },
      { id: 3, workspaceId: WS, sequenceId: 33, prospectId: null, contactId: null, leadId: 7, status: "active", exitReason: null, startedAt: day("2026-11-03") },
      { id: 4, workspaceId: WS, sequenceId: 33, prospectId: null, contactId: 999, leadId: null, status: "active", exitReason: null, startedAt: day("2026-11-03") },
    );
    const o = await standing();
    expect(o.places.map((p) => `${p.name}: ${placeLine(p)}`)).toEqual(["Follow up: In its steps now", "Welcome: Went through every step", "Autumn: Taken out: booked a meeting"]);
  });

  it("what was sent and when, from Velocity or a mailbox; a failed send is not one", async () => {
    person();
    rows("email_log").push(
      { id: 1, workspaceId: WS, toEmail: "pat@pine.example", status: "sent", sentAt: day("2026-12-01") },
      { id: 2, workspaceId: WS, toEmail: "pat@pine.example", status: "sent", sentAt: day("2026-12-09") },
      { id: 3, workspaceId: WS, toEmail: "pat@pine.example", status: "failed", sentAt: day("2026-12-19") },
      { id: 4, workspaceId: OTHER, toEmail: "pat@pine.example", status: "sent", sentAt: day("2026-12-21") },
    );
    const o = await standing();
    expect([o.sent, o.lastSentAt]).toEqual([2, day("2026-12-09")]);
    expect(o.answeredAt).toBeNull();
  });

  it("their answer; an away note or a copy is not one", async () => {
    person();
    const reply = (id: number, at: string, over: Record<string, unknown> = {}) => rows("email_replies").push({ id, workspaceId: WS, fromEmail: "pat@pine.example", receivedAt: day(at), replyClass: null, copyOf: null, ...over });
    reply(1, "2026-12-12", { replyClass: "out_of_office" });
    reply(2, "2026-12-13", { copyOf: 9 });
    expect((await standing()).answeredAt).toBeNull();
    reply(3, "2026-12-14", { replyClass: "follow_up_question" });
    expect((await standing()).answeredAt).toEqual(day("2026-12-14"));
  });

  it("what keeps outreach away: asking to stop comes before an address nobody checked", async () => {
    const p = person({ emailStatus: null, emailVerifiedAt: null });
    expect((await standing()).stop).toBe("not_checked");
    rows("email_suppressions").push({ id: 1, workspaceId: WS, email: "pat@pine.example", reason: "unsubscribe", createdAt: new Date() });
    expect((await standing()).stop).toBe("suppressed");
    p.verificationStatus = "rejected";
    rows("email_suppressions").length = 0;
    expect((await standing()).stop).toBe("set_aside");
  });

  it("no address: nothing is looked up by an empty one", async () => {
    person({ email: null });
    queued(campaign("Counties"), "skipped", { personProspectId: 555, person_prospect_id: 555, email: null });
    rows("email_log").push({ id: 1, workspaceId: WS, toEmail: null, status: "sent", sentAt: new Date() });
    expect(await standing()).toMatchObject({ places: [], sent: 0, lastSentAt: null, stop: "no_email" });
  });

  it("another workspace's person, campaign or sequence is not theirs to read", async () => {
    person();
    queued(campaign("Theirs", "active", OTHER), "enrolled", { workspaceId: OTHER });
    expect((await standing()).places).toEqual([]);
    rows("prospects").push({ ...person({ id: 200, workspaceId: OTHER }) });
    await expect(standing(200)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

const none: Outreach = { places: [], sent: 0, lastSentAt: null, answeredAt: null, leftAt: null, addresses: ["pat@pine.example"], stop: null };
const place = (over: Partial<OutreachPlace> = {}): OutreachPlace => ({ kind: "campaign", id: 8, name: "Counties", state: "enrolled", parked: null, why: null, at: null, ...over });

describe("in words", () => {
  it("the first line", () => {
    expect(outreachHeadline(none)).toBe("Nobody has written to them yet.");
    expect(outreachHeadline({ ...none, places: [place({ state: "skipped" })] })).toBe("Nobody has written to them yet.");
    expect(outreachHeadline({ ...none, places: [place({ state: "approved" })] })).toBe("Nothing has gone out to them yet.");
    expect(outreachHeadline({ ...none, sent: 1, lastSentAt: day("2026-12-09") })).toMatch(/^1 email from Velocity, the last on .*2026\. No answer yet\.$/);
    expect(outreachHeadline({ ...none, sent: 1200, lastSentAt: day("2026-12-09") })).toContain("1,200 emails");
    expect(outreachHeadline({ ...none, lastSentAt: day("2026-12-09") })).toMatch(/^Last written to on .*, from a connected mailbox/);
    expect(outreachHeadline({ ...none, sent: 3, lastSentAt: day("2026-12-09"), answeredAt: day("2026-12-10") })).toMatch(/^They answered on /);
  });

  it("a paused, unstarted or ended campaign says so while it has them, and not after", () => {
    expect(placeLine(place({ parked: "paused" }))).toBe("In its steps now. The campaign is paused");
    expect(placeLine(place({ kind: "sequence", state: "active", parked: "draft" }))).toBe("In its steps now. The sequence hasn't started");
    expect(placeLine(place({ state: "pending", parked: "ended" }))).toBe("Waiting for approval. The campaign has ended");
    expect(placeLine(place({ state: "skipped", parked: "paused", why: "No email address could be found for them" }))).toBe("Left out: no email address could be found for them");
    expect(placeLine(place({ state: "skipped", why: "Weaker fit: a city, not a county" }))).toBe("Left out. Weaker fit: a city, not a county");
  });

  it("why a campaign left them out, without its row numbers and gates; a person's words stay theirs", () => {
    expect(whyLeftOut("screen", "Auto-screened: ICP match 28/100 below floor 30")).toBe("Matched 28 of 100, and it takes 30 and up");
    expect(whyLeftOut("screen", "Auto-screened: ICP match 38/100 is below this campaign's enrichment gate of 40 — not worth a paid lookup")).toBe("Matched 38 of 100, and it takes 40 and up");
    expect(whyLeftOut("screen", "Auto-screened: ICP match 53/100 below approve threshold 55")).toBe("Matched 53 of 100, and it takes 55 and up");
    expect(whyLeftOut("person", "No verifiable email address found — enrichment exhausted every source (no-email rule 2026-09-16)")).toBe("No email address could be found for them");
    expect(whyLeftOut("screen", "something new")).toBe("Not close enough to who it is for");
    expect(whyLeftOut("screen", 'Never-target word "Consulting" in company name')).toBe('It leaves out anyone with "Consulting" in their company name');
    expect(whyLeftOut("dedupe", "Audit & fix: the same person as row 41 in campaign 12")).toBe("Already in another campaign");
    expect(whyLeftOut("dedupe", "Duplicate of an earlier row")).toBe("The same person was already in it");
    expect(whyLeftOut("suppression", REJECTED_BOUNCED)).toBe("Their email came back undelivered");
    expect(whyLeftOut("suppression", REJECTED_AFTER_REPLY)).toBe("They asked to stop");
    expect(whyLeftOut("person", "Weaker fit: a city, not a county")).toBe("Weaker fit: a city, not a county");
    expect(whyLeftOut(null, "  ")).toBe("No reason was noted");
    for (const kind of ["screen", "dedupe", "no_email", "suppression", "enrichment_failed", "no_steps", "unidentifiable", "territory", "distress"]) expect(whyLeftOut(kind, "row 41 gate 40 ICP")).not.toMatch(/row|gate|ICP/);
  });

  it("what keeps outreach away, and nothing when nothing does", () => {
    expect(outreachStop(none)).toBeNull();
    expect(outreachStop({ ...none, stop: "not_checked" })).toBe("Campaigns and playbooks leave them alone: their address hasn't been checked yet.");
  });
});

describe("on the page", () => {
  const draw = () => renderToStaticMarkup(createElement(OutreachStanding, { personId: PAT }));

  it("their emails open from here, where there are any, without the address in the page's own", () => {
    h.query = { data: none };
    expect(draw()).not.toContain("See the emails");
    h.query = { data: { ...none, sent: 2, lastSentAt: day("2026-12-09") } };
    expect(draw()).toMatch(/<a href="\/v2\/emails" state="\[object Object\]"[^>]*>See the emails/);
    h.query = { data: { ...none, sent: 2, lastSentAt: day("2026-12-09"), addresses: [] } };
    expect(draw()).not.toContain("See the emails");
    expect(readFileSync("client/src/components/usip/people/OutreachStanding.tsx", "utf8")).toContain('state={{ search: o.addresses.join(" ") }}');
    const page = readFileSync("client/src/pages/usip/EmailsV2.tsx", "utf8");
    expect(page).toContain('useState(typeof asked === "string" ? asked : "")');
    expect(page).toContain("useState(search);");
  });

  it("each opens where it happened; more than four wait behind one press", () => {
    h.query = { data: { ...none, stop: "set_aside", places: [place(), place({ kind: "sequence", id: 31, name: "Welcome", state: "exited" }), ...[1, 2, 3].map((id) => place({ id: id + 90, name: `Extra ${id}` }))] } };
    const html = draw();
    expect(html).toContain('href="/are/campaigns/8"');
    expect(html).toContain('href="/v2/sequences/31"');
    expect(html).toContain("Archived in People".replace("A", "a"));
    expect(html.indexOf("Extra 2")).toBeLessThan(html.indexOf("<details"));
    expect(html.slice(html.indexOf("<details"))).toMatch(/1 more[\s\S]*Extra 3/);
  });

  it("a failed read says so and offers another, never 'nobody has written'", () => {
    h.query = { isError: true, data: undefined, refetch: () => {} };
    expect(draw()).toMatch(/Couldn&#x27;t read their outreach\. .*Try again/);
    h.query = { data: undefined };
    expect(draw()).toContain("Loading");
  });

  it("is on the person's page and in the People panel", () => {
    const page = readFileSync("client/src/pages/usip/ProspectDetail.tsx", "utf8"), list = readFileSync("client/src/pages/usip/People.tsx", "utf8");
    expect(page).toMatch(/<DetailSection title="Outreach">\s*<OutreachStanding personId=\{id\} \/>/);
    expect(list).toMatch(/<Section title="Outreach">\s*<OutreachStanding personId=\{d\.id\} \/>/);
    // The industry is the company's, as the list and its filter have it.
    expect(page).toContain("{p.companyIndustry || p.industry || <Muted />}");
    expect(list).toContain("value={d.companyIndustry || d.industry}");
    // Someone never graded is not "—/100 · unscored".
    expect(page).toContain("{p.confidenceScore != null && <Badge");
  });

  it("the priority is a number: the fit's names are the fit's", () => {
    const panel = readFileSync("client/src/components/usip/scoring/ProspectScoringPanel.tsx", "utf8");
    expect(panel).not.toContain("priorityRating");
    expect(panel).toContain("Math.round(Number(prio.priorityScore))");
  });
});
