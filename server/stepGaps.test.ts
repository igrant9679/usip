/**
 * A campaign message with a gap in it waits for a person (2027-01-01,
 * services/are/stepGaps.ts). 28 of 1,420 written sequences had one:
 * "[Your Name]" under "Best,", "[calendar link]", "[Download it here]()". None
 * had gone out, because every campaign was paused, and nothing would have
 * stopped them.
 *
 * What Velocity knows is filled in; the rest holds that person's whole sequence
 * until somebody fills it in. The shapes are the ones found; the words around
 * them are made up.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, sends: [] as { to: string; subject: string; html: string; text: string }[], booking: "https://velocity.example/b/sam" };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./routers/are/notify", async (a) => ({ ...(await a<typeof import("./routers/are/notify")>()), areNotify: async () => {} }));
vi.mock("./services/sendWindow", async (a) => ({ ...(await a<typeof import("./services/sendWindow")>()), inSendWindow: async () => true }));
vi.mock("./mergeVars", async (a) => ({ ...(await a<typeof import("./mergeVars")>()), resolveBookingUrl: async () => h.booking }));
vi.mock("./emailDelivery", async (a) => ({
  ...(await a<typeof import("./emailDelivery")>()),
  sendCampaignEmailViaPool: async (_ws: number, m: any) => { h.sends.push(m); return { ok: true, accountId: 1, fromEmail: "me@example.com" }; },
}));

import { htmlBodyToText, linkAddresses, linkWritten, plainTextToHtml } from "@shared/emailBody";
import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { __resetEngineLogRepeatsForTests, runAreEngine } from "./areEngine";
import { bodyToHtmlDocument, textToHtml } from "./mergeVars";
import { appRouter } from "./routers";
import { campaignCandidates } from "./services/elsieAssistRules";
import { fillKnownGaps, gapsIn, gapsInStep, peopleWithGaps } from "./services/are/stepGaps";
import { applyMerge, stepSubject, subjectAsListed, subjectAsRead } from "./services/are/stepText";

const WS = 2, OTHER = 9, CAMPAIGN = 7;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const find = (t: string, id: number) => rows(t).find((r) => r.id === id);
const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const caller = () => appRouter.createCaller({
  user: { id: 1, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);

const FINE = "Hi {{firstName}},\n\nA short note.\n\nBest,\n{{senderName}}";
const GAP = "Hi {{firstName}},\n\nHere is the checklist: [your asset link]\n\nBest,\n{{senderName}}";
/** Somebody in the campaign, with one message per body. Queued when in a sequence. */
function person(id: number, status: string, bodies: string[], o: { subject?: string; channel?: string; copyHoldReason?: string; campaignId?: number; workspaceId?: number } = {}) {
  const workspaceId = o.workspaceId ?? WS, campaignId = o.campaignId ?? CAMPAIGN, channel = o.channel ?? "email";
  rows("prospects").push({ id: 500 + id, workspaceId, firstName: "Pat", lastName: `P${id}`, email: `p${id}@example.com`, emailStatus: "valid" });
  rows("prospect_queue").push({
    id, workspaceId, campaignId, firstName: "Pat", lastName: `P${id}`, email: `p${id}@example.com`, linkedinUrl: null, companyName: "Harbor", companyDomain: null,
    personProspectId: 500 + id, sequenceStatus: status, enrichmentStatus: "complete", icpMatchScore: 80, addressReleasedFor: null, addressCheckedAt: null,
  });
  const steps = bodies.map((body, stepIndex) => ({ stepIndex, channel, subject: o.subject ?? "Hello", body }));
  rows("prospect_intelligence").push({ id: 100 + id, workspaceId, prospectQueueId: id, copyHoldReason: o.copyHoldReason ?? null, generatedSequence: steps, sequenceVersion: 0, cadenceDayOffsets: null });
  if (status === "approved" || status === "pending") return;
  for (const s of steps) rows("are_execution_queue").push({
    id: id * 10 + s.stepIndex, workspaceId, campaignId, prospectQueueId: id, stepIndex: s.stepIndex, channel, status: status === "paused" ? "paused" : "scheduled",
    // The first is due now, the others later.
    scheduledAt: new Date(Date.now() + (s.stepIndex === 0 ? -60_000 : s.stepIndex * 86_400_000)), messageContent: { subject: s.subject, body: s.body },
  });
}
const step = (id: number) => find("are_execution_queue", id);
const logs = () => rows("are_engine_logs").map((l) => String(l.message)).join("\n");

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { [WS]: "admin" }, wsId: () => WS });
  h.sends = []; h.booking = "https://velocity.example/b/sam";
  __resetEngineLogRepeatsForTests();
  rows("workspaces").push({ id: WS, name: "LSI", slug: "lsi", ownerUserId: 1, archivedAt: null, plan: "trial" });
  rows("workspace_settings").push({ workspaceId: WS, timezone: "UTC", outboundPausedAt: null, emailOpenTracking: false });
  rows("are_campaigns").push({
    id: CAMPAIGN, workspaceId: WS, name: "Counties", status: "active", ownerUserId: 1, autonomyMode: "batch_approval", channelsEnabled: { email: true },
    targetProspectCount: 0, dailySendCap: 50, stepGapDays: 3, prospectSources: [], icpOverrides: {}, discoveryQueryState: null, prospectsApproved: 0, prospectsEnrolled: 0, prospectsDiscovered: 0,
  });
});

describe("what Velocity knows is filled in", () => {
  it("who signs it", () => {
    for (const w of ["[Your Name]", "[your name]", "[My name]", "[Your full name]", "[Sender's Name]", "[sender name]", "[YOUR_NAME]"]) {
      expect(fillKnownGaps(`Best,\n${w}`), w).toBe("Best,\n{{senderName}}");
    }
    // "[Name]" under the closing is the sender; in the greeting it is the reader, and a person looks.
    expect(fillKnownGaps("Hi [Name],\n\nA note.\n\nBest,\n[Name]")).toBe("Hi [Name],\n\nA note.\n\nBest,\n{{senderName}}");
    expect(gapsIn("Hi [Name],\n\nA note.\n\nBest,\n[Name]")).toEqual(["[Name]"]);
  });

  it("where to book", () => {
    for (const w of [
      "[calendar link]", "[Calendar Link]", "[CALENDAR_URL]", "[calendar]", "[Schedule Here]", "[link to schedule]", "[booking link]", "[your calendar link]",
      "[insert calendar link]", "[Link to calendar / reply to schedule]", "[Link to calendar / reply-to-schedule]", "[Calendar link: {{scheduleLink}}]",
    ]) expect(fillKnownGaps(`Grab a time: ${w}`), w).toBe("Grab a time: {{bookingLink}}");
    expect(fillKnownGaps("Calendar: [link]")).toBe("Calendar: {{bookingLink}}");
    // "[link]" on its own could be to anything.
    expect(fillKnownGaps("The checklist: [link]")).toBe("The checklist: [link]");
  });

  it("a stray brace goes, and a finished message stays word for word", () => {
    expect(fillKnownGaps("Grab a time: {{bookingLink}}}")).toBe("Grab a time: {{bookingLink}}");
    expect(fillKnownGaps("{{{ firstName }}}, hello")).toBe("{{firstName}}, hello");
    const done = "Hi {{firstName}},\n\n[Grab 15 minutes]({{bookingLink}}) or [read more](https://example.com/a).\n\n[Schedule](https://example.com/b) [Your name](https://example.com/c)\n\nBest,\n{{senderName}}";
    expect(fillKnownGaps(done)).toBe(done);
    expect(fillKnownGaps(null as never)).toBe("");
  });

  it("so the message goes out signed, with the address, or without the sentence when there is none", () => {
    const p = { firstName: "Pat", lastName: "Reed", companyName: "Harbor", title: null };
    const body = "A note.\n\nReply, or grab time here: [calendar link]\n\nBest,\n[Your Name]";
    expect(applyMerge(body, p, "https://velocity.example/b/sam")).toBe("A note.\n\nReply, or grab time here: https://velocity.example/b/sam\n\nBest,\n{{senderName}}");
    const without = applyMerge(body, p, "");
    expect(without).not.toMatch(/\[|calendar|grab time/i);
    expect(without).toContain("{{senderName}}");
  });
});

describe("what it doesn't know is a gap", () => {
  it("words in square brackets, and a link that leads nowhere", () => {
    expect(gapsIn("It's here: [your asset link].")).toEqual(["[your asset link]"]);
    expect(gapsIn("Does [time] work?")).toEqual(["[time]"]);
    expect(gapsIn("[Resource Link: Spend Checklist]")).toEqual(["[Resource Link: Spend Checklist]"]);
    expect(gapsIn("[Download it here]({{resourceLink}})")).toEqual(["[Download it here]"]);
    expect(gapsIn("[Download it here]()")).toEqual(["[Download it here]"]);
    expect(gapsIn("[Download it here](#)")).toEqual(["[Download it here]"]);
    expect(gapsIn("[Download it here](link)")).toEqual(["[Download it here]"]);
  });

  it("a merge field nobody fills, and a word that says there is none", () => {
    expect(gapsIn("Work in {{industry}} is busy.")).toEqual(["{{industry}}"]);
    expect(gapsIn("Dear <UNKNOWN>,")).toEqual(["<UNKNOWN>"]);
    expect(gapsIn("See <insert link>")).toEqual(["<insert link>"]);
  });

  it("each said once", () => {
    expect(gapsIn("[time] or [time], at {{place}} or {{place}}")).toEqual(["[time]", "{{place}}"]);
    expect(gapsInStep({ subject: "About [time]", body: "[time]?" })).toEqual(["[time]"]);
  });

  it("a finished message has none", () => {
    for (const s of [
      FINE, "", "Hi {{first_name}}, {{company}} {{companyName}} {{title}} {{lastName}}", "{{industry|your field}}", "{{senderFirstName}} {{senderEmail}}",
      "[Grab 15 minutes]({{bookingLink}})", "[Read it](https://example.com/a_(b))", "[Write](mailto:sam@example.com) or [call](tel:+15550100)",
      "We saw it [sic] on page [12].", "Costs are < 5% and > 2%", "[x] done",
    ]) expect(gapsIn(s), s).toEqual([]);
    expect(gapsInStep(null)).toEqual([]);
    expect(gapsInStep({ body: 5 })).toEqual([]);
  });

  it("in a message edited in the rich editor too, where a real link is one", () => {
    expect(gapsIn('<p>Hi,</p><p><a href="{{bookingLink}}">Grab 15 minutes</a></p>')).toEqual([]);
    expect(gapsIn('<p>Hi,</p><p>It is here: [your <b>asset</b> link]</p>')).toEqual(["[your asset link]"]);
    expect(gapsIn('<p>Best,</p><p>[Your Name]</p>')).toEqual([]);
  });

  it("a subject that says <UNKNOWN> is none, and the standard one is used", () => {
    expect(gapsInStep({ subject: "<UNKNOWN>", body: "Fine." })).toEqual([]);
    const p = { firstName: "Pat", lastName: null, companyName: null, title: null };
    for (const s of ["<UNKNOWN>", "", null, undefined, "N/A"]) expect(stepSubject(s, p), String(s)).toBe("A quick note for Pat");
    expect(stepSubject("<UNKNOWN>", { firstName: null })).toBe("A quick note for you");
    expect(stepSubject("About {{company}}", p)).toBe("About {{company}}");
    // The Emails page and the message box say what the person will read.
    expect(subjectAsListed("<UNKNOWN>", p)).toBe("A quick note for Pat");
    expect(subjectAsRead("<UNKNOWN>", p)).toBe("A quick note for Pat");
    // A LinkedIn message has no subject, and isn't given one.
    expect(subjectAsListed("", p)).toBeNull();
    expect(subjectAsListed(null, p)).toBeNull();
  });
});

describe("who waits", () => {
  it("people in a sequence by what is still to go, and approved people by what was written", async () => {
    person(1, "enrolled", [FINE, GAP, FINE]);
    person(2, "enrolled", [FINE]);
    person(3, "approved", [FINE, FINE, GAP]);
    person(4, "paused", [GAP]);
    person(5, "pending", [GAP]);
    person(6, "replied", [GAP]);
    person(7, "enrolled", [GAP], { campaignId: 8 });
    person(8, "enrolled", [GAP], { workspaceId: OTHER });
    person(9, "enrolled", [GAP, FINE]);
    step(90).status = "sent"; // gone already
    const gaps = await peopleWithGaps(h.db, WS, { campaignId: CAMPAIGN });
    expect(Object.fromEntries(gaps)).toEqual({
      1: [{ stepIndex: 1, gaps: ["[your asset link]"] }], 3: [{ stepIndex: 2, gaps: ["[your asset link]"] }], 4: [{ stepIndex: 0, gaps: ["[your asset link]"] }],
    });
    expect([...(await peopleWithGaps(h.db, WS, { campaignId: CAMPAIGN, ids: [2, 4] })).keys()]).toEqual([4]);
  });
});

describe("sending", () => {
  it("nothing goes to somebody while a message of theirs has a gap, and the others get theirs", async () => {
    person(1, "enrolled", [FINE, GAP]); // the gap is in a later message
    person(2, "enrolled", [GAP]);
    person(3, "enrolled", [FINE]);
    const before = Date.now();
    await runAreEngine();
    expect(h.sends.map((s) => s.to)).toEqual(["p3@example.com"]);
    for (const id of [10, 20]) {
      expect(step(id).status).toBe("scheduled");
      expect(step(id).scheduledAt.getTime()).toBeGreaterThan(before + 30 * 60_000); // looked at again later, not every tick
    }
    expect(logs()).toContain("2 due steps were not sent: a message to that person still has a gap in it");
    expect(logs()).not.toContain("breaks an avoid rule");
  });

  it("once it is filled in, it goes", async () => {
    person(1, "enrolled", [GAP]);
    await runAreEngine();
    expect(h.sends).toEqual([]);
    const r = await caller().are.prospects.editSequenceStep({ prospectId: 1, arrayIndex: 0, body: "Hi {{firstName}},\n\nI can send the checklist if you like.\n\nBest,\n{{senderName}}" });
    expect(r).toMatchObject({ success: true, gapsLeft: [] });
    step(10).scheduledAt = new Date(Date.now() - 1000);
    await runAreEngine();
    expect(h.sends).toHaveLength(1);
    expect(h.sends[0].text).toContain("I can send the checklist");
  });

  it("the blanks Velocity knows go out filled in, and a subject of <UNKNOWN> as the standard one", async () => {
    person(1, "enrolled", ["A note.\n\nGrab a time: [calendar link].\n\nBest,\n[Your Name]"], { subject: "<UNKNOWN>" });
    await runAreEngine();
    expect(h.sends).toHaveLength(1);
    expect(h.sends[0].subject).toBe("A quick note for Pat");
    expect(h.sends[0].html).toContain('<a href="https://velocity.example/b/sam">https://velocity.example/b/sam</a>.');
    expect(h.sends[0].text).toContain("{{senderName}}"); // the mailbox fills it
    expect(h.sends[0].text).not.toMatch(/\[/);
  });

  it("a link written in words is one in a message saved from the rich editor", async () => {
    person(1, "enrolled", ["<p>Hi {{firstName}},</p><p>[Grab 15 minutes]({{bookingLink}})</p>"]);
    await runAreEngine();
    expect(h.sends[0].html).toContain('<a href="https://velocity.example/b/sam">Grab 15 minutes</a>');
  });
});

describe("editing a held message", () => {
  it("changes the one that waits, and says what still stands in it", async () => {
    person(1, "paused", [FINE, GAP]);
    const r = await caller().are.prospects.editSequenceStep({ prospectId: 1, arrayIndex: 1, body: "Now it's [time]." });
    expect(r).toMatchObject({ success: true, scheduledRowsUpdated: 1, gapsLeft: ["[time]"] });
    // It kept the old words, and would have gone out with them after Resume.
    expect(step(11).messageContent.body).toBe("Now it's [time].");
    expect(step(11).status).toBe("paused");
    step(10).status = "sent";
    await caller().are.prospects.editSequenceStep({ prospectId: 1, arrayIndex: 0, body: "Changed." });
    expect(step(10).messageContent.body).toBe(FINE);
  });
});

describe("where a person sees it", () => {
  it("the Sequences tab counts them, lists them whatever their status, and says which step", async () => {
    person(1, "enrolled", [FINE, GAP]);
    person(2, "enrolled", [FINE]);
    person(3, "approved", [GAP]);
    const active = await caller().are.prospects.listSequences({ campaignId: CAMPAIGN, status: "enrolled" });
    expect(active.gapCount).toBe(2);
    expect(Object.fromEntries(active.rows.map((r) => [r.prospectId, r.gaps]))).toEqual({ 1: [{ stepIndex: 1, gaps: ["[your asset link]"] }], 2: [] });
    const gaps = await caller().are.prospects.listSequences({ campaignId: CAMPAIGN, status: "gaps" });
    expect(gaps.total).toBe(2);
    expect(gaps.rows.map((r) => r.prospectId).sort()).toEqual([1, 3]);
    expect(gaps.countsByStatus).toEqual({ enrolled: 2, approved: 1 });
    const found = await caller().are.prospects.listSequences({ campaignId: CAMPAIGN, status: "gaps", search: "p3" });
    expect([found.total, found.gapCount, found.rows.map((r) => r.prospectId)]).toEqual([1, 1, [3]]);
    const none = await caller().are.prospects.listSequences({ campaignId: CAMPAIGN, status: "gaps", search: "nobody" });
    expect([none.total, none.rows]).toEqual([0, []]);
  });

  it("the start box says how many, with an example and the way there", async () => {
    person(1, "paused", [GAP]);
    const pre = async () => (await caller().are.campaigns.preflight({ id: CAMPAIGN })).checks.find((c) => c.key === "gaps");
    expect(await pre()).toMatchObject({
      ok: false, blocking: false, href: `/are/campaigns/${CAMPAIGN}?tab=sequences&seq=gaps#lists`,
      detail: "1 person's message has a gap to fill in, like [your asset link]. Nothing goes to them until somebody fills it in.",
    });
    person(2, "approved", [GAP]);
    expect((await pre())!.detail).toBe("2 people's messages have a gap to fill in, like [your asset link]. Nothing goes to those people until somebody fills it in.");
    rows("are_execution_queue").length = 0; rows("prospect_intelligence").length = 0;
    expect(await pre()).toBeUndefined();
  });

  it("Elsie and the campaign's own panel lead to them", () => {
    const [s] = campaignCandidates({ id: 7, name: "Counties", status: "active" }, { topReason: "gaps", gates: { gaps: 2 }, sending: {} }, 0);
    expect(s.title).toBe("2 people's messages have a gap to fill in");
    expect(s.action).toMatchObject({ type: "navigate", href: "/are/campaigns/7?tab=sequences&seq=gaps#lists" });
    expect(campaignCandidates({ id: 7, name: "Counties", status: "active" }, { topReason: "gaps", gates: { gaps: 1 }, sending: {} }, 0)[0].title).toBe("1 person's message has a gap to fill in");
    const page = read("client/src/pages/usip/ARECampaignDetail.tsx");
    expect(page).toContain("onJump={jumpTo}");
    const jump = page.slice(page.indexOf("const jumpTo = "), page.indexOf("const openInSequences"));
    expect(jump).toContain('setSeqFilter("gaps")');
    expect(jump).toContain('setSeqSearch("")');
    expect(page).toContain("{row.gaps?.length > 0 && (");
    expect(page).toContain("still stands in it.");
  });
});

describe("the side panel it is read in", () => {
  it("keeps its heading whole when it is longer than the screen, and its content off the edges", () => {
    // A .flex may shrink in this app, so a heading without shrink-0 was printed over the line under it.
    expect(read("client/src/index.css")).toMatch(/\.flex \{\s*min-height: 0;/);
    const sheet = read("client/src/components/ui/sheet.tsx");
    for (const slot of ["sheet-header", "sheet-footer"]) expect(sheet.slice(sheet.indexOf(`data-slot="${slot}"`)).match(/className=\{cn\("([^"]*)"/)![1], slot).toMatch(/\bshrink-0\b/);
    const page = read("client/src/pages/usip/ARECampaignDetail.tsx");
    const drawer = page.slice(page.indexOf("</SheetHeader>", page.indexOf("pb-3 border-b")));
    expect(drawer.slice(0, drawer.indexOf("row.addressOnHold"))).toContain('className="px-4 pb-4 space-y-3"');
  });
});

describe("links", () => {
  it("the full stop after an address is the sentence's", () => {
    expect(linkAddresses("Grab a time here: https://velocity.example/b/sam.")).toBe('Grab a time here: <a href="https://velocity.example/b/sam">https://velocity.example/b/sam</a>.');
    const ends: [string, string][] = [
      ["https://example.com/a,", ","], ["https://example.com/a!?", "!?"], ["(https://example.com/a)", ")"], ["https://example.com/a).", ")."], ["https://example.com/a&quot;.", "&quot;."],
    ];
    for (const [text, rest] of ends) {
      const out = linkAddresses(text);
      expect(out, text).toContain('<a href="https://example.com/a">https://example.com/a</a>');
      expect(out.endsWith(`</a>${rest}`), text).toBe(true);
    }
    // What belongs to the address stays.
    for (const url of ["https://example.com/a_(b)", "https://example.com/?a=1&amp;b=2", "https://example.com/a.html", "https://example.com/?a=1&amp;"]) {
      expect(linkAddresses(url), url).toBe(`<a href="${url}">${url}</a>`);
    }
    expect(linkAddresses("[Read it](https://example.com/a).")).toBe('<a href="https://example.com/a">Read it</a>.');
  });

  it("every plain-text email is written with it", () => {
    expect(textToHtml("See https://example.com/a.")).toContain('<a href="https://example.com/a">https://example.com/a</a>.');
    for (const f of ["server/areEngine.ts", "server/mergeVars.ts", "server/services/meetingProposalEmail.ts"]) expect(read(f), f).toContain("linkAddresses(");
  });

  it("the rich editor opens a written link as one, and keeps its merge field", () => {
    expect(plainTextToHtml("Hi,\n\n[Grab 15 minutes]({{bookingLink}})")).toBe('<p>Hi,</p><p><a href="{{bookingLink}}">Grab 15 minutes</a></p>');
    expect(plainTextToHtml("[A & B](https://example.com/?a=1&b=2)")).toBe('<p><a href="https://example.com/?a=1&amp;b=2">A &amp; B</a></p>');
    expect(htmlBodyToText(plainTextToHtml("[Read it](https://example.com/a)"))).toBe("Read it (https://example.com/a)");
    // Not a script, and a quote in it can't end the tag.
    expect(plainTextToHtml("[x](javascript:alert(1))")).not.toContain("<a ");
    expect(plainTextToHtml('[x](https://example.com/"onclick=alert)')).toBe('<p><a href="https://example.com/&quot;onclick=alert">x</a></p>');
  });

  it("a message saved with one still in words goes out with it, and a real one is left alone", () => {
    expect(bodyToHtmlDocument("<p>[Read it](https://example.com/a)</p>")).toContain('<a href="https://example.com/a">Read it</a>');
    const real = '<p><a href="https://example.com/a">Read it</a></p>';
    expect(linkWritten(real)).toBe(real);
  });
});
