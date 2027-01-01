/**
 * Home's "People to reach out to" (2026-12-31). It was called "Suggested
 * leads" and listed the five newest rows of People, whoever they were. Run
 * through the real router against the SQL-evaluating fake; the people are
 * made up.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { DO_NOT_CONTACT_FLAG } from "./services/doNotContactCompanies";
import { UNCONFIRMED_FITS, UNWRITTEN_FITS } from "./services/suggestedPeople";
import { UNCONFIRMED_FITS_HREF, UNWRITTEN_FITS_HREF } from "../client/src/lib/homeCards";

const WS = 2, OTHER = 5, ME = 1, MODEL = 11;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const api = () => appRouter.createCaller({
  user: { id: ME, openId: "u", email: "a@lsi.example", name: "A", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS), host: "app.example" } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const suggested = () => api().prospects.suggested();
const ids = async () => (await suggested()).people.map((p) => p.id);

let nextId = 1000;
/** Someone usable, with this fit score; `over` spoils one thing. */
function person(score: number | null, over: Record<string, unknown> = {}, result: Record<string, unknown> = {}) {
  const id = ++nextId;
  const p = {
    id, workspaceId: WS, firstName: `First${id}`, lastName: "Example", title: "Clerk", company: "Pine County", companyDomain: null, email: `p${id}@pine${id}.example`,
    linkedinUrl: null, emailStatus: "valid", emailVerifiedAt: new Date(), verificationStatus: null, linkedLeadId: null, linkedContactId: null, accountId: null, fieldProvenance: null, ...over,
  };
  rows("prospects").push(p);
  if (score !== null) rows("score_results").push({ id, workspaceId: WS, scoreModelId: MODEL, objectType: "person", objectId: id, normalizedScore: score, rating: score >= 40 ? "excellent" : score >= 32 ? "good" : "fair", isDisqualified: false, ...result });
  return p;
}

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { [WS]: "rep" }, wsId: () => WS });
  nextId = 1000;
  rows("score_models").push({ id: MODEL, workspaceId: WS, objectType: "person", isPrimary: true, status: "active", name: "Fit" });
});

describe("who is suggested", () => {
  it("the five best fits, best first, each with its rating", async () => {
    const low = person(20), best = person(61), good = person(35);
    const rest = [50, 49, 48].map((s) => person(s));
    const got = await suggested();
    expect(got.basis).toBe("fit");
    expect(got.people.map((p) => p.id)).toEqual([best.id, ...rest.map((p) => p.id), good.id]);
    expect(got.people.map((p) => p.fit)).toEqual(["excellent", "excellent", "excellent", "excellent", "good"]);
    expect(got.people.map((p) => p.id)).not.toContain(low.id);
    expect(got.people[0]).toEqual({ id: best.id, name: `First${best.id} Example`, title: "Clerk", company: "Pine County", fit: "excellent" });
  });

  it("not somebody whose address isn't marked valid, who is archived, or who is saved as a lead or contact", async () => {
    person(90, { emailStatus: "risky" }); person(90, { emailStatus: null }); person(90, { email: null }); person(90, { email: "" });
    person(90, { verificationStatus: "rejected" }); person(90, { linkedLeadId: 4 }); person(90, { linkedContactId: 4 });
    const fine = person(40, { verificationStatus: "verified" });
    expect(await ids()).toEqual([fine.id]);
  });

  it("not somebody who is a contact or a lead under the same address, though nothing links them", async () => {
    const contact = person(90), lead = person(90), fine = person(40);
    rows("contacts").push({ id: 1, workspaceId: WS, email: contact.email, emailVerificationStatus: null }, { id: 2, workspaceId: OTHER, email: fine.email, emailVerificationStatus: null });
    rows("leads").push({ id: 1, workspaceId: WS, email: lead.email }, { id: 2, workspaceId: OTHER, email: fine.email });
    expect(await ids()).toEqual([fine.id]);
  });

  it("not somebody in People twice whose other row is another workspace's, or is the one that was checked", async () => {
    // The address counts as valid through the saved row; the row itself doesn't.
    const saved = person(90, { linkedLeadId: 4 });
    person(90, { workspaceId: OTHER, email: saved.email });
    person(90, { emailStatus: null, email: saved.email });
    const fine = person(40);
    expect(await ids()).toEqual([fine.id]);
  });

  it("not somebody the fit model rules out, or in another workspace", async () => {
    person(90, {}, { isDisqualified: true }); person(90, {}, { rating: "not_a_fit" });
    person(90, { workspaceId: OTHER });
    const fine = person(40);
    expect(await ids()).toEqual([fine.id]);
  });

  it("not somebody a campaign or sequence has or had, by record or by address", async () => {
    const inCampaign = person(90), screenedOut = person(90), byAddress = person(90), done = person(90);
    rows("prospect_queue").push(
      { id: 1, workspaceId: WS, campaignId: 7, personProspectId: inCampaign.id, email: null, sequenceStatus: "enrolled" },
      { id: 2, workspaceId: WS, campaignId: 7, personProspectId: screenedOut.id, email: null, sequenceStatus: "skipped" },
      { id: 3, workspaceId: WS, campaignId: 7, personProspectId: null, email: String(byAddress.email).toUpperCase(), sequenceStatus: "completed" },
    );
    rows("enrollments").push({ id: 4, workspaceId: WS, sequenceId: 3, prospectId: done.id, status: "finished" });
    const fine = person(40);
    // Another workspace's campaign says nothing about them here.
    rows("prospect_queue").push({ id: 5, workspaceId: OTHER, campaignId: 9, personProspectId: fine.id, email: fine.email, sequenceStatus: "enrolled" });
    expect(await ids()).toEqual([fine.id]);
  });

  it("not somebody already written to, who wrote, or who has an open task", async () => {
    const sent = person(90), wrote = person(90), byHand = person(90), busy = person(90), was = person(80);
    rows("email_log").push({ id: 1, workspaceId: WS, toEmail: sent.email, status: "sent" });
    rows("email_replies").push({ id: 1, workspaceId: WS, fromEmail: wrote.email });
    rows("unipile_accounts").push({ id: 1, workspaceId: WS, unipileAccountId: "box" });
    rows("unipile_emails_cache").push({ id: 1, workspaceId: WS, unipileAccountId: "box", role: "sent", lastEvent: "sent_folder", subject: null, toJson: [{ identifier: byHand.email }], ccJson: null, emailDate: new Date(Date.now() - 86_400_000) });
    rows("tasks").push(
      { id: 1, workspaceId: WS, relatedType: "prospect", relatedId: busy.id, status: "open" },
      { id: 2, workspaceId: WS, relatedType: "prospect", relatedId: was.id, status: "cancelled" },
      // The same number, another kind of record.
      { id: 3, workspaceId: WS, relatedType: "lead", relatedId: was.id, status: "open" },
    );
    expect(await ids()).toEqual([was.id]);
  });

  it("not somebody with a meeting, whatever became of it, by record or by address", async () => {
    const waiting = person(90), dismissed = person(89), held = person(88), byAddress = person(87), theirs = person(40);
    rows("meetings").push(
      { id: 1, workspaceId: WS, relatedType: "prospect", relatedId: waiting.id, contactEmail: waiting.email, status: "proposed" },
      { id: 2, workspaceId: WS, relatedType: "prospect", relatedId: dismissed.id, contactEmail: null, status: "cancelled", disposition: "dismissed" },
      { id: 3, workspaceId: WS, relatedType: "prospect", relatedId: held.id, contactEmail: "old@held.example", status: "completed" },
      { id: 4, workspaceId: WS, relatedType: "contact", relatedId: 77, contactEmail: byAddress.email, status: "scheduled" },
      // Another workspace's meeting, and a contact who happens to have the same number.
      { id: 5, workspaceId: OTHER, relatedType: "prospect", relatedId: theirs.id, contactEmail: theirs.email, status: "scheduled" },
      { id: 6, workspaceId: WS, relatedType: "contact", relatedId: theirs.id, contactEmail: "somebody@else.example", status: "scheduled" },
    );
    expect(await ids()).toEqual([theirs.id]);
  });

  it("not somebody with a finished task, or a call, meeting or email on their timeline", async () => {
    const done = person(90), called = person(89), met = person(88), wrote = person(87), looked = person(40), noted = person(39);
    rows("tasks").push({ id: 1, workspaceId: WS, relatedType: "prospect", relatedId: done.id, status: "done" });
    const at = (id: number, p: { id: number }, type: string, over = {}) => ({ id, workspaceId: WS, relatedType: "prospect", relatedId: p.id, type, occurredAt: new Date(), ...over });
    rows("activities").push(at(1, called, "call"), at(2, met, "meeting"), at(3, wrote, "email"),
      // Nobody has been in touch by looking somebody up, or by writing a note.
      at(4, looked, "linkedin"), at(5, looked, "system"), at(6, noted, "note"),
      at(7, looked, "call", { workspaceId: OTHER }), at(8, noted, "call", { relatedType: "contact" }));
    expect(await ids()).toEqual([looked.id, noted.id]);
  });

  it("not somebody on a stop list, or at a company marked do not contact now", async () => {
    const out = person(90), domain = person(90, { companyDomain: "stop.example" }), barred = person(90, { accountId: 31 });
    rows("email_suppressions").push({ id: 1, workspaceId: WS, email: out.email, reason: "unsubscribe", prospectId: null });
    rows("are_suppression_list").push({ id: 1, workspaceId: WS, email: null, linkedinUrl: null, companyDomain: "stop.example", reason: "manual", prospectId: null });
    rows("accounts").push({ id: 31, workspaceId: WS, name: "Shut Bank", customFields: { downstreamFit: { flags: [DO_NOT_CONTACT_FLAG] } } });
    const fine = person(40);
    expect(domain.id && barred.id).toBeTruthy();
    expect(await ids()).toEqual([fine.id]);
  });

  it("reads on until it has five, however many of the best are taken", async () => {
    // More than the 200 it used to stop at: most of them can't be written to, the others are begun with.
    for (let i = 0; i < 215; i++) {
      const p = person(90);
      if (i < 205) rows("email_suppressions").push({ id: 100 + i, workspaceId: WS, email: p.email, reason: "unsubscribe", prospectId: null });
      else rows("tasks").push({ id: 100 + i, workspaceId: WS, relatedType: "prospect", relatedId: p.id, status: "open" });
    }
    const free = [60, 59, 58, 57, 56, 55].map((s) => person(s));
    expect(await ids()).toEqual(free.slice(0, 5).map((p) => p.id));
  });

  it("without a fit score it is the newest, and says so", async () => {
    h.db.rowsOf("score_models").length = 0;
    const a = person(null), b = person(null), c = person(null, { emailStatus: "risky" });
    const got = await suggested();
    expect(got.basis).toBe("newest");
    expect(got.people.map((p) => [p.id, p.fit])).toEqual([[b.id, null], [a.id, null]]);
    expect(got.people.map((p) => p.id)).not.toContain(c.id);
  });

  it("too few good fits: the newest without a score follow, and never somebody scored as not a fit", async () => {
    const a = person(null), b = person(null), best = person(50);
    person(90, {}, { rating: "not_a_fit" }); person(90, {}, { isDisqualified: true });
    // Scored by another model, or in another workspace, is not scored here.
    const elsewhere = person(90, {}, { scoreModelId: 12 }), theirs = person(90, {}, { workspaceId: OTHER });
    // Nor is a company that happens to have the same number.
    rows("score_results").push({ id: 9001, workspaceId: WS, scoreModelId: MODEL, objectType: "company", objectId: a.id, normalizedScore: 99, rating: "excellent", isDisqualified: false });
    const got = await suggested();
    expect(got.basis).toBe("both");
    expect(got.people.map((p) => [p.id, p.fit])).toEqual([[best.id, "excellent"], [theirs.id, null], [elsewhere.id, null], [b.id, null], [a.id, null]]);
  });

  it("the best fits are all taken: the newest, and it doesn't call them fits", async () => {
    const taken = person(90), free = person(null);
    rows("tasks").push({ id: 1, workspaceId: WS, relatedType: "prospect", relatedId: taken.id, status: "open" });
    expect(await suggested()).toMatchObject({ basis: "newest", people: [{ id: free.id, fit: null }] });
  });

  it("the same address twice is one suggestion, the scored one", async () => {
    const scored = person(60);
    person(null, { email: String(scored.email).toUpperCase() });
    expect(await ids()).toEqual([scored.id]);
  });

  it("a model that has scored nobody is no basis either; and nobody at all is an empty list", async () => {
    expect(await suggested()).toEqual({ basis: "newest", people: [], unconfirmed: 0, unchecked: 0, unwritten: 0 });
    const a = person(null);
    expect(await suggested()).toMatchObject({ basis: "newest", people: [{ id: a.id }] });
  });

  it("a name leaves its credentials behind, and nobody goes nameless", async () => {
    const a = person(60, { firstName: "Ada", lastName: "Example, PMP" }), b = person(50, { firstName: null, lastName: null });
    expect((await suggested()).people.map((p) => p.name)).toEqual(["Ada Example", b.email]);
    expect(a.id).toBeTruthy();
  });

  it("counts the good fits whose address isn't confirmed, as the list it opens does", async () => {
    const a = person(90, { emailStatus: null }), b = person(35, { emailStatus: "unknown" });
    person(20, { emailStatus: null }); // only a fair fit
    person(null, { emailStatus: null }); person(90); person(90, { emailStatus: "invalid" }); person(90, { emailStatus: "accept_all" });
    person(90, { emailStatus: null, email: null }); person(90, { emailStatus: null, email: "" });
    person(90, { emailStatus: null, verificationStatus: "rejected" }); person(90, { emailStatus: null, workspaceId: OTHER });
    expect(await suggested()).toMatchObject({ unconfirmed: 2, unchecked: 0 });
    a.emailVerifiedAt = null as never;
    expect(await suggested()).toMatchObject({ unconfirmed: 2, unchecked: 1 });
    // The address the card links to is the same filter, read as the People page reads it.
    const at = new URLSearchParams(UNCONFIRMED_FITS_HREF.split("?")[1]);
    expect({ fits: at.get("fit")!.split(","), emailStatus: at.get("emailStatus"), hasEmail: at.get("hasEmail") === "1" }).toEqual(UNCONFIRMED_FITS);
    expect((await api().prospects.list({ page: 1, perPage: 50, ...UNCONFIRMED_FITS } as never)).data.map((p: any) => p.id).sort()).toEqual([a.id, b.id]);
  });

  it("no good fit is new: counts those without an email yet, as the list it opens does", async () => {
    const out = person(90), tasked = person(60), written = person(90), fair = person(20);
    rows("are_campaigns").push({ id: 9, workspaceId: WS, name: "Schools", status: "active", archivedAt: null });
    rows("prospect_queue").push({ id: 9, workspaceId: WS, campaignId: 9, personProspectId: out.id, person_prospect_id: out.id, email: out.email, sequenceStatus: "skipped" });
    for (const p of [tasked, fair]) rows("tasks").push({ id: p.id, workspaceId: WS, relatedType: "prospect", relatedId: p.id, status: "open" });
    rows("email_log").push({ id: 9, workspaceId: WS, toEmail: written.email, status: "sent", sentAt: new Date() });
    person(90, { emailStatus: "accept_all" }); person(90, { workspaceId: OTHER });
    expect(await suggested()).toMatchObject({ basis: "newest", people: [], unwritten: 2 });
    const at = new URLSearchParams(UNWRITTEN_FITS_HREF.split("?")[1]);
    expect({ fits: at.get("fit")!.split(","), emailStatus: at.get("emailStatus"), outreach: [at.get("outreach")] }).toEqual(UNWRITTEN_FITS);
    expect((await api().prospects.list({ page: 1, perPage: 50, ...UNWRITTEN_FITS } as never)).data.map((p: any) => p.id).sort()).toEqual([out.id, tasked.id]);
    // While a fit is suggested, that is the way on.
    const free = person(50);
    expect(await suggested()).toMatchObject({ basis: "fit", people: [{ id: free.id }], unwritten: 0 });
  });

  it("counts none where there are no fit rules", async () => {
    person(90, { emailStatus: null });
    h.db.rowsOf("score_models").length = 0;
    expect(await suggested()).toMatchObject({ unconfirmed: 0, unwritten: 0 });
  });

  it("changes nothing", async () => {
    person(60);
    const before = JSON.stringify(["prospects", "score_results", "tasks", "prospect_queue", "enrollments", "email_log"].map((t) => rows(t)));
    await suggested();
    expect(JSON.stringify(["prospects", "score_results", "tasks", "prospect_queue", "enrollments", "email_log"].map((t) => rows(t)))).toBe(before);
    expect(readFileSync("server/services/suggestedPeople.ts", "utf8")).not.toMatch(/\.(insert|update|delete)\(/);
  });
});
