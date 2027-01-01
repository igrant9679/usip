/**
 * What the workspace already knows about a person stops automatic outreach to
 * them, whichever door they come through (app-wide review, 2026-12-24).
 *
 * The review followed a member's question: why had Velocity emailed addresses
 * it could check? The same shape turned up elsewhere: a fact was recorded and
 * some of the senders never asked for it. An address marked invalid, a person
 * archived in People, a contact noted as having left, an opt-out recorded
 * against the person rather than the address, one of the two tracking switches.
 *
 * Run through the real procedures and engines against the SQL-evaluating fake;
 * only the providers are recorders.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, sent: [] as any[], dms: [] as any[], invites: [] as any[], companies: [] as any[], bookingUrl: "", links: [] as string[], raw: [] as any[] };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./sendLimits", async (a) => ({ ...(await a<typeof import("./sendLimits")>()), assertSendAllowed: async () => {}, accountsSentToday: async () => new Map<number, number>() }));
vi.mock("./mergeVars", async (a) => ({ ...(await a<typeof import("./mergeVars")>()), resolveBookingUrl: async () => h.bookingUrl, buildMergeContextFromDb: async () => ({}) }));
vi.mock("./campaignCounters", async (a) => ({ ...(await a<typeof import("./campaignCounters")>()), bumpCampaignCounter: async () => {} }));
vi.mock("./emailAdapter", async (a) => ({
  ...(await a<typeof import("./emailAdapter")>()),
  createEmailAdapter: () => ({ sendEmail: async (input: unknown) => { h.sent.push(input); return { messageId: "m1" }; } }),
}));
vi.mock("./emailDelivery", async (a) => ({ ...(await a<typeof import("./emailDelivery")>()), sendWorkspaceEmail: async (_ws: number, m: any) => { h.links.push(m.to); return { ok: true }; } }));
vi.mock("./services/sendWindow", async (a) => ({ ...(await a<typeof import("./services/sendWindow")>()), inSendWindow: async () => true }));
vi.mock("./services/linkedin/activityGate", async (a) => ({
  ...(await a<typeof import("./services/linkedin/activityGate")>()),
  checkLinkedInAction: async () => ({ allowed: true, reason: null, message: "ok", retryAfterMs: null }),
  recordLinkedInAction: async () => {},
}));
vi.mock("./lib/unipile", async (a) => ({
  ...(await a<typeof import("./lib/unipile")>()),
  sendEmail: async (m: unknown) => { h.raw.push(m); return { tracking_id: "t" }; },
  sendMessage: async (m: unknown) => { h.dms.push(m); return { id: "m", chatId: "c" }; },
  sendLinkedInInvitation: async (m: unknown) => { h.invites.push(m); return {}; },
}));
// Research's "do not contact now" companies have their own tests; here only what is done with the answer.
vi.mock("./services/doNotContactCompanies", async (a) => ({
  ...(await a<typeof import("./services/doNotContactCompanies")>()),
  doNotContactCompaniesFor: async (_ws: number, ids: any) => ({
    companies: h.companies,
    flagged: h.companies.length
      ? { contactIds: ids.contactIds ?? [], leadIds: ids.leadIds ?? [], prospectIds: ids.prospectIds ?? [] }
      : { contactIds: [], leadIds: [], prospectIds: [] },
  }),
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { deliverEmailDraft, screenEnrollmentCandidates } from "./routers/sequences";
import { processEnrollments } from "./sequenceEngine";
import { automaticEnrolmentRefusal } from "./services/enrollmentGuard";
import { knownInvalidEmails, markedDeparted, setAsidePeople } from "./services/personStanding";
import { describeSuppression, findSuppression, setAsideInPeople } from "./services/suppression";
import { trackingChoice } from "./services/email/trackingChoice";
import { sendHeldBookingLinks } from "./services/replyClassifier";
import { UnipileMailAdapter } from "./unipileMailAdapter";
import { hasOptedOut } from "./unsubscribe";

const WS = 2;
const ANN = "https://www.linkedin.com/in/ann-lee";
const rows = (t: string) => h.db.rowsOf(t) as any[];
const row = (t: string, id: number) => rows(t).find((r) => r.id === id);
const DAY = 86_400_000;
const caller = () => appRouter.createCaller({
  user: { id: 1, openId: "u", email: "a@lsi.example", name: "A", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS), host: "app.example" } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);

/** Ann is one person: a People row, the contact made from it, and the lead made from it. */
beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { [WS]: "admin" }, wsId: () => WS });
  h.sent = []; h.dms = []; h.invites = []; h.companies = []; h.links = []; h.raw = []; h.bookingUrl = "";
  rows("workspaces").push({ id: WS, name: "LSI", slug: "lsi", ownerUserId: 1, archivedAt: null, plan: "trial" });
  rows("users").push({ id: 1, name: "A", email: "a@lsi.example", emailSignature: null });
  rows("workspace_settings").push({ workspaceId: WS, blockInvalidEmailsFromSequences: true, outboundPausedAt: null, emailOpenTracking: true, emailClickTracking: true });
  rows("sending_accounts").push({ id: 5, workspaceId: WS, userId: 1, ownerUserId: 1, unipileAccountId: null, enabled: true, provider: "smtp", fromEmail: "a@lsi.example", fromName: "A", name: "A", connectionStatus: "connected", createdAt: new Date() });
  rows("unipile_accounts").push({ id: 9, workspaceId: WS, userId: 1, unipileAccountId: "acct-1", provider: "LINKEDIN", status: "connected" });
  rows("prospects").push({ id: 301, workspaceId: WS, firstName: "Ann", lastName: "Lee", email: "ann@acme.example", linkedinUrl: ANN, companyDomain: "acme.example", emailStatus: "valid", verificationStatus: "verified", linkedContactId: 8, linkedLeadId: 70 });
  rows("contacts").push({ id: 8, workspaceId: WS, firstName: "Ann", lastName: "Lee", email: "ann@acme.example", linkedinUrl: ANN, companyDomain: "acme.example", personProspectId: 301, emailVerificationStatus: "valid", customFields: null });
  rows("leads").push({ id: 70, workspaceId: WS, firstName: "Ann", lastName: "Lee", email: "ann@acme.example", ownerUserId: 1, status: "new", customFields: { linkedinUrl: ANN } });
  // Open all day: "23:59" is closed for the day's last minute (UTC), and a run in that minute failed.
  rows("sequences").push({ id: 60, workspaceId: WS, name: "S", status: "active", steps: [{ type: "email", subject: "Hi", body: "Hello" }], settings: { sendWindowStart: "00:00", sendWindowEnd: "24:00", skipWeekends: false }, ownerUserId: 1 });
});
const archive = () => { row("prospects", 301).verificationStatus = "rejected"; };
const depart = () => { row("contacts", 8).customFields = { departed: true }; };

describe("who is set aside", () => {
  const aside = async () => {
    const s = await setAsidePeople(h.db, WS, { contactIds: [8], leadIds: [70], prospectIds: [301] });
    return { contact: s.contactIds.has(8), lead: s.leadIds.has(70), person: s.prospectIds.has(301) };
  };

  it("nobody, to start with", async () => {
    expect(await aside()).toEqual({ contact: false, lead: false, person: false });
  });

  it("someone archived in People, as a contact and a lead too", async () => {
    archive();
    expect(await aside()).toEqual({ contact: true, lead: true, person: true });
    expect((await setAsidePeople(h.db, 4, { contactIds: [8], leadIds: [70], prospectIds: [301] })).contactIds.size).toBe(0); // another workspace asks
  });

  it("a lead that two People rows name, only when both are archived", async () => {
    archive();
    rows("prospects").push({ id: 302, workspaceId: WS, email: "ann2@acme.example", linkedLeadId: 70, verificationStatus: null });
    expect((await aside()).lead).toBe(false);
    row("prospects", 302).verificationStatus = "rejected";
    expect((await aside()).lead).toBe(true);
  });

  it("a contact who has left, and their People row while it holds the address they left", async () => {
    depart();
    expect(await aside()).toEqual({ contact: true, lead: false, person: true });
    row("prospects", 301).email = "ann@newjob.example";
    expect(await aside()).toEqual({ contact: true, lead: false, person: false });
    expect([markedDeparted({ departed: true }), markedDeparted({ departed: false }), markedDeparted(null)]).toEqual([true, false, false]);
  });

  it("the mark goes when the contact is given a new address, and stays on any other edit", async () => {
    depart();
    await caller().contacts.update({ id: 8, patch: { title: "CFO" } });
    expect(row("contacts", 8).customFields).toEqual({ departed: true });
    await caller().contacts.update({ id: 8, patch: { email: "ann@newjob.example" } });
    expect(row("contacts", 8).customFields).toEqual({ departed: false });
  });
});

describe("an address known to be bad", () => {
  const bad = async (...emails: string[]) => Array.from(await knownInvalidEmails(h.db, WS, emails));

  it("is known from People or the contact, by address, whoever holds it", async () => {
    expect(await bad("ann@acme.example")).toEqual([]);
    Object.assign(row("prospects", 301), { emailStatus: "invalid", emailVerifiedAt: new Date() });
    expect(await bad("Ann@acme.example ")).toEqual(["ann@acme.example"]);
    expect(Array.from(await knownInvalidEmails(h.db, 4, ["ann@acme.example"]))).toEqual([]);
  });

  it("the newest check wins, and \"unknown\" is not one", async () => {
    Object.assign(row("prospects", 301), { emailStatus: "invalid", emailVerifiedAt: new Date(Date.now() - 9 * DAY) });
    Object.assign(row("contacts", 8), { emailVerificationStatus: "valid", emailVerifiedAt: new Date() });
    expect(await bad("ann@acme.example")).toEqual([]);
    row("contacts", 8).emailVerificationStatus = "unknown";
    expect(await bad("ann@acme.example")).toEqual(["ann@acme.example"]);
  });
});

describe("enrolment asks, at every door", () => {
  const screen = (opts = {}) => screenEnrollmentCandidates(h.db, WS, 60, { contactIds: [8], leadIds: [], prospectIds: [] }, opts);
  const enrolled = () => rows("enrollments").filter((e) => e.sequenceId === 60);

  it("a clean person goes in by each of them", async () => {
    await caller().sequences.enroll({ sequenceId: 60, leadId: 70 } as any);
    expect(enrolled()).toHaveLength(1);
    rows("enrollments").length = 0;
    expect(await caller().sequences.bulkEnroll({ sequenceId: 60, prospectIds: [301] } as any)).toMatchObject({ enrolled: 1, skippedSetAside: 0 });
    rows("enrollments").length = 0;
    expect(await caller().contacts.bulkAddToSequence({ sequenceId: 60, contactIds: [8] })).toMatchObject({ enrolled: 1 });
    expect(enrolled()[0].currentStep).toBe(0); // from the first step, not the second
    rows("enrollments").length = 0;
    expect(await automaticEnrolmentRefusal(h.db, WS, { leadId: 70 })).toBeNull();
  });

  it("someone archived doesn't, and each says why", async () => {
    archive();
    await expect(caller().sequences.enroll({ sequenceId: 60, leadId: 70 } as any)).rejects.toThrow(/Not enrolled: they are archived in People/);
    expect(await caller().sequences.bulkEnroll({ sequenceId: 60, prospectIds: [301], contactIds: [8], leadIds: [70] } as any)).toMatchObject({ enrolled: 0, skippedSetAside: 3 });
    const r = await caller().contacts.bulkAddToSequence({ sequenceId: 60, contactIds: [8] });
    expect(r.results[0]).toMatchObject({ status: "skipped", reason: expect.stringContaining("Archived") });
    expect(await automaticEnrolmentRefusal(h.db, WS, { contactId: 8 })).toMatch(/archived in People/);
    expect(enrolled()).toEqual([]);
  });

  it("a lead or contact whose address People marks invalid doesn't, unless the workspace lets those in", async () => {
    Object.assign(row("prospects", 301), { emailStatus: "invalid", emailVerifiedAt: new Date() });
    Object.assign(row("contacts", 8), { emailVerificationStatus: null });
    await expect(caller().sequences.enroll({ sequenceId: 60, leadId: 70 } as any)).rejects.toThrow(/address is invalid/);
    expect((await screen()).skipped).toMatchObject({ invalidEmail: 1 });
    expect(await automaticEnrolmentRefusal(h.db, WS, { leadId: 70 })).toMatch(/address is invalid/);
    rows("workspace_settings")[0].blockInvalidEmailsFromSequences = false;
    expect((await screen()).contactIds).toEqual([8]);
    expect(await automaticEnrolmentRefusal(h.db, WS, { leadId: 70 })).toBeNull();
  });

  it("an opt-out recorded against the person stops their lead at any address", async () => {
    rows("email_suppressions").push({ id: 1, workspaceId: WS, email: "old@acme.example", reason: "unsubscribe", prospectId: 301 });
    await expect(caller().sequences.enroll({ sequenceId: 60, leadId: 70 } as any)).rejects.toThrow(/Not enrolled: this person's person is on the email suppression list/);
    expect(await caller().sequences.bulkEnroll({ sequenceId: 60, leadIds: [70] } as any)).toMatchObject({ enrolled: 0, skippedSuppressed: 1 });
    rows("email_suppressions")[0].prospectId = 999;
    expect(await caller().sequences.bulkEnroll({ sequenceId: 60, leadIds: [70] } as any)).toMatchObject({ enrolled: 1 });
  });

  it("twice into the same sequence is refused in words", async () => {
    await caller().sequences.enroll({ sequenceId: 60, contactId: 8 } as any);
    await expect(caller().sequences.enroll({ sequenceId: 60, contactId: 8 } as any)).rejects.toThrow(/already in this sequence/);
    expect(enrolled()).toHaveLength(1);
  });

  it("a rule or trigger also leaves out a campaign's people and do-not-contact companies; a person may still choose", async () => {
    rows("are_campaigns").push({ id: 7, workspaceId: WS, name: "Counties", status: "active" });
    rows("prospect_queue").push({ id: 1, workspaceId: WS, campaignId: 7, personProspectId: 301, sequenceStatus: "enrolled", email: "ann@acme.example" });
    expect(await automaticEnrolmentRefusal(h.db, WS, { contactId: 8 })).toBe('the campaign "Counties" is already working them');
    rows("prospect_queue").length = 0;
    h.companies = [{ name: "Acme" }];
    expect(await automaticEnrolmentRefusal(h.db, WS, { contactId: 8 })).toBe("research on Acme says not to contact it now");
    expect((await screen({ automatic: true })).skipped).toMatchObject({ setAside: 1 });
    expect((await screen()).contactIds).toEqual([8]);
  });
});

describe("and again when the email is due", () => {
  const run = async () => {
    rows("enrollments").push({ id: 11, workspaceId: WS, sequenceId: 60, contactId: null, leadId: 70, prospectId: null, status: "active", currentStep: 0, startedAt: new Date(), nextActionAt: new Date(Date.now() - 60_000), resumeAt: null });
    await processEnrollments();
    return rows("email_drafts").length;
  };
  it("a clean person's step writes its email", async () => { expect(await run()).toBe(1); });
  it("not for someone archived since", async () => { archive(); expect(await run()).toBe(0); });
  it("not to an address found invalid since", async () => {
    Object.assign(row("prospects", 301), { emailStatus: "invalid", emailVerifiedAt: new Date() });
    expect(await run()).toBe(0);
  });
  it("not for a lead whose person opted out at another address", async () => {
    rows("email_suppressions").push({ id: 1, workspaceId: WS, email: "old@acme.example", reason: "unsubscribe", prospectId: 301 });
    expect(await run()).toBe(0);
  });
});

describe("a draft that waited for approval", () => {
  const draft = (over: Record<string, unknown> = {}) => {
    rows("email_drafts").push({ id: 31, workspaceId: WS, subject: "Hi", body: "Hello", status: "approved", toEmail: "ann@acme.example", toContactId: 8, toLeadId: null, toProspectId: null, sequenceId: 60, enrollmentId: null, createdByUserId: 1, createdAt: new Date(), ...over });
    return deliverEmailDraft({ workspaceId: WS, userId: 1, draftId: 31 });
  };

  it("goes, to the address the record has now", async () => {
    row("contacts", 8).email = "ann.lee@acme.example";
    await draft();
    expect(h.sent.map((m) => m.to ?? m.toEmail)).toEqual(["ann.lee@acme.example"]);
  });

  it("a draft that isn't a sequence's keeps the address it was written to", async () => {
    row("contacts", 8).email = "ann.lee@acme.example";
    await draft({ sequenceId: null, toEmail: "assistant@acme.example" });
    expect(h.sent.map((m) => m.to ?? m.toEmail)).toEqual(["assistant@acme.example"]);
  });

  it("does not go once they are archived, have left, or the address is bad; the draft says why", async () => {
    for (const [change, why] of [[archive, /archived in People/], [depart, /archived in People/], [() => Object.assign(row("contacts", 8), { emailVerificationStatus: "invalid", emailVerifiedAt: new Date() }), /marked invalid/]] as const) {
      Object.assign(row("prospects", 301), { verificationStatus: "verified" });
      row("contacts", 8).customFields = null;
      change();
      await expect(draft()).rejects.toThrow(why);
      expect(rows("email_drafts")[0]).toMatchObject({ status: "rejected", sendError: expect.stringMatching(why) });
      rows("email_drafts").length = 0;
    }
    expect(h.sent).toEqual([]);
  });

  it("someone's own email to an archived contact still goes: they have just decided to write", async () => {
    archive();
    await draft({ sequenceId: null });
    expect(h.sent).toHaveLength(1);
  });

  it("the stop lists are asked by profile too", async () => {
    rows("are_suppression_list").push({ id: 1, workspaceId: WS, email: null, linkedinUrl: ANN, companyDomain: null, reason: "unsubscribe", prospectId: null });
    await expect(draft()).rejects.toThrow(/suppression list/);
    expect(h.sent).toEqual([]);
  });
});

describe("a LinkedIn message or invite by hand", () => {
  const stop = () => rows("are_suppression_list").push({ id: 1, workspaceId: WS, email: null, linkedinUrl: ANN, companyDomain: null, reason: "unsubscribe", prospectId: 301 });
  const invite = (over = {}) => caller().unipile.sendLinkedInInvite({ unipileAccountId: "acct-1", recipientProviderId: "ann-lee", ...over } as any);
  const message = (over = {}) => caller().unipile.sendMessage({ unipileAccountId: "acct-1", attendeesIds: ["ann-lee"], text: "Hi", ...over } as any);

  it("goes to someone on neither list", async () => {
    await invite(); await message();
    expect([h.invites.length, h.dms.length]).toEqual([1, 1]);
  });

  it("is refused for someone who asked us to stop, by the profile typed or the record it is for", async () => {
    stop();
    await expect(invite()).rejects.toThrow(/Not sent: this person's/);
    await expect(message()).rejects.toThrow(/Not sent: this person's/);
    await expect(invite({ recipientProviderId: "ACoAAB1234567890", linkedLeadId: 70 })).rejects.toThrow(/Not sent/);
    // By the lead's own profile too, where the listing names no person.
    rows("are_suppression_list")[0].prospectId = null;
    await expect(invite({ recipientProviderId: "ACoAAB1234567890", linkedLeadId: 70 })).rejects.toThrow(/Not sent/);
    expect([h.invites.length, h.dms.length]).toEqual([0, 0]);
  });

  it("answering in a conversation that already exists is still the rep's to do", async () => {
    stop();
    await message({ chatId: "chat-1", attendeesIds: undefined, linkedLeadId: 70 });
    expect(h.dms).toHaveLength(1);
  });
});

describe("a booking link held for the morning", () => {
  const held = async () => {
    h.bookingUrl = "https://app.example/book/a";
    rows("workspace_settings")[0].conversationAutopilotMode = "auto";
    rows("email_replies").push({ id: 1, workspaceId: WS, userId: 1, fromEmail: "ann@acme.example", fromName: "Ann Lee", subject: "Re: Hi", contactId: 8, leadId: null, prospectId: null, draftId: 31, campaignId: null, replyClass: null, bookingLinkPendingAt: new Date(Date.now() - 3_600_000) });
    await sendHeldBookingLinks();
    return h.links;
  };

  it("goes in the morning, also to someone whose address once bounced: they have written to us", async () => {
    rows("email_suppressions").push({ id: 1, workspaceId: WS, email: "ann@acme.example", reason: "bounce", prospectId: null });
    expect(await held()).toEqual(["ann@acme.example"]);
  });

  it("is dropped when they have asked us to stop since, by address or as a person", async () => {
    rows("email_suppressions").push({ id: 1, workspaceId: WS, email: "old@acme.example", reason: "unsubscribe", prospectId: 301 });
    expect(await held()).toEqual([]);
    expect(rows("email_replies")[0]).toMatchObject({ bookingLinkPendingAt: null });
  });
});

describe("the stop-list check itself", () => {
  it("asks the domain of the address as well as the one on the record", async () => {
    rows("are_suppression_list").push({ id: 1, workspaceId: WS, email: null, linkedinUrl: null, companyDomain: "acme.example", reason: "existing_customer", prospectId: null });
    expect(await findSuppression(WS, { email: "x@acme.example", companyDomain: "acme-group.example" }, "any")).toMatchObject({ matched: "domain" });
    expect(await findSuppression(WS, { email: "x@other.example", companyDomain: "acme.example" }, "any")).toMatchObject({ matched: "domain" });
    expect(await findSuppression(WS, { email: "x@other.example", companyDomain: "other.example" }, "any")).toBeNull();
  });

  it("asks \"archived\" only of automatic outreach", async () => {
    archive();
    expect(await findSuppression(WS, { personId: 301 }, "email")).toBeNull();
    expect(await findSuppression(WS, { personId: 301 }, "email", { archived: true })).toEqual({ list: "people", matched: "person", reason: "archived" });
    expect(await findSuppression(WS, { email: "ann@acme.example" }, "linkedin", { archived: true })).toMatchObject({ list: "people" });
  });

  it("asks \"deleted\" only of the campaigns, and only about somebody People once held", async () => {
    expect(await findSuppression(WS, { personId: 999, email: "gone@acme.example" }, "any", { archived: true })).toBeNull();
    const ask = (t: object) => findSuppression(WS, t, "any", { archived: true, deleted: true });
    const hit = await ask({ personId: 999, email: "gone@acme.example" });
    expect(hit).toEqual({ list: "people", matched: "person", reason: "deleted" });
    expect(setAsideInPeople(hit!)).toBe("Deleted from People");
    expect(describeSuppression(hit!)).toBe("record was deleted from People");
    expect(await ask({ personId: 999 })).toMatchObject({ reason: "deleted" }); // LinkedIn only
    expect(await ask({ email: "never-in-people@acme.example" })).toBeNull();
    expect(await ask({ personId: 999, email: "Ann@acme.example" })).toBeNull(); // another record of theirs is still there
    expect(await ask({ personId: 301 })).toBeNull();
  });

  it("a bounced address is not an opt-out, so unsubscribing after a bounce is still recorded", async () => {
    rows("email_suppressions").push({ id: 1, workspaceId: WS, email: "ann@acme.example", reason: "bounce", prospectId: null });
    expect(await hasOptedOut(WS, "ann@acme.example")).toBe(false);
    rows("email_suppressions").push({ id: 2, workspaceId: WS, email: "ann@acme.example", reason: "unsubscribe", prospectId: null });
    expect(await hasOptedOut(WS, " Ann@acme.example")).toBe(true);
  });
});

describe("in a campaign", () => {
  beforeEach(() => {
    rows("are_campaigns").push({ id: 7, workspaceId: WS, name: "Counties", status: "active", icpOverrides: {}, ownerUserId: 1 });
  });

  it("\"never contact\" is recorded for a person whose address had bounced before", async () => {
    rows("prospect_queue").push({ id: 1, workspaceId: WS, campaignId: 7, firstName: "Ann", lastName: "Lee", personProspectId: 301, sequenceStatus: "pending", email: "ann@acme.example" });
    rows("email_suppressions").push({ id: 1, workspaceId: WS, email: "ann@acme.example", reason: "bounce", prospectId: null });
    const suppress = () => caller().are.prospects.bulk({ campaignId: 7, prospectIds: [1], action: "suppress", suppressionReason: "do_not_contact" } as any);
    await suppress();
    expect(rows("email_suppressions").map((s) => [s.reason, s.prospectId])).toEqual([["bounce", null], ["manual", 301]]);
    expect(await findSuppression(WS, { personId: 301 }, "linkedin")).not.toBeNull();
    await suppress();
    expect(rows("email_suppressions")).toHaveLength(2); // once is enough
  });

  it("Enrich batch spends its credits on people still in play, best fit first", async () => {
    const waiting = (id: number, sequenceStatus: string, icpMatchScore: number) =>
      rows("prospect_queue").push({ id, workspaceId: WS, campaignId: 7, firstName: "P", lastName: String(id), sequenceStatus, enrichmentStatus: "pending", icpMatchScore, updatedAt: new Date(0) });
    waiting(1, "skipped", 99); waiting(2, "canceled", 98); waiting(3, "pending", 40); waiting(4, "approved", 90); waiting(5, "completed", 97);
    // No key and no network here: an enrichment claims its row, then fails.
    vi.stubGlobal("fetch", async () => { throw new Error("offline"); });
    const taken = () => rows("prospect_queue").filter((r) => r.enrichmentStatus !== "pending").map((r) => r.id);
    const settled = () => vi.waitFor(() => expect(rows("prospect_queue").some((r) => r.enrichmentStatus === "enriching")).toBe(false), { timeout: 4000 });
    try {
      expect(await caller().are.prospects.enrichBatch({ campaignId: 7, limit: 1 })).toEqual({ started: 1 });
      await vi.waitFor(() => expect(taken()).toEqual([4]));
      await settled();
      await expect(caller().are.prospects.enrichBatch({ campaignId: 7, limit: 0 })).rejects.toThrow();
      expect(await caller().are.prospects.enrichBatch({ campaignId: 7 })).toEqual({ started: 1 });
      await vi.waitFor(() => expect(taken()).toEqual([3, 4]));
      await settled();
    } finally { vi.unstubAllGlobals(); }
  });
});

describe("the two tracking switches", () => {
  it("are two: either, both or neither, and on until someone turns them off", () => {
    expect(trackingChoice({ emailOpenTracking: true, emailClickTracking: false })).toEqual({ opens: true, links: false });
    expect(trackingChoice({ emailOpenTracking: false, emailClickTracking: true })).toEqual({ opens: false, links: true });
    expect(trackingChoice({ emailOpenTracking: false, emailClickTracking: false })).toBe(false);
    expect(trackingChoice(null)).toEqual({ opens: true, links: true });
  });

  it("a mailbox is told which of the two, not just yes", async () => {
    const send = (track?: any) => new UnipileMailAdapter({ unipileAccountId: "mail-1", workspaceId: WS } as any).sendEmail({ to: "ann@acme.example", subject: "Hi", bodyText: "Hello", ...(track === undefined ? {} : { track }) } as any);
    await send({ opens: false, links: true }); await send(false); await send();
    expect(h.raw.map((m) => m.trackingOptions)).toEqual([{ opens: false, links: true }, { opens: false, links: false }, { opens: false, links: false }]);
  });

  it("one-off emails to a contact or a lead keep to them", async () => {
    Object.assign(rows("workspace_settings")[0], { emailOpenTracking: false, emailClickTracking: false });
    await caller().contacts.sendAdHocEmail({ contactIds: [8], subject: "Hi", body: "Hello" } as any);
    await caller().leads.sendAdHocEmail({ leadId: 70, subject: "Hi", body: "Hello" } as any);
    expect(h.sent.map((m) => m.track)).toEqual([false, false]);
    h.sent = [];
    rows("workspace_settings")[0].emailClickTracking = true;
    await caller().contacts.sendAdHocEmail({ contactIds: [8], subject: "Hi", body: "Hello" } as any);
    expect(h.sent[0].track).toEqual({ opens: false, links: true });
  });
});
