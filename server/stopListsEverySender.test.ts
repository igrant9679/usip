/**
 * Someone who said stop is stopped everywhere (sweep 2026-12-12, items 1-4, 6).
 *
 * Velocity keeps two stop lists: email_suppressions (the Suppressions page)
 * and are_suppression_list (do not contact: people who told a campaign to
 * stop, people with no address, whole companies). Sequences and campaigns
 * asked both. The one-off senders asked only the first, by address; Social
 * Autopilot asked neither; "stop" in a LinkedIn message was labelled and
 * nothing else; and nothing showed the second list.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, sent: [] as any[], dms: [] as any[], invites: [] as any[], likes: [] as any[], reply: "Hi there" };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async (x: any) => { h.db.rowsOf("audit_log").push(x); } }));
vi.mock("./sendLimits", async (a) => ({ ...(await a<typeof import("./sendLimits")>()), assertSendAllowed: async () => {} }));
vi.mock("./mergeVars", async (a) => ({ ...(await a<typeof import("./mergeVars")>()), resolveBookingUrl: async () => "" }));
vi.mock("./_core/llm", async (a) => ({ ...(await a<typeof import("./_core/llm")>()), invokeLLM: async () => ({ choices: [{ message: { content: h.reply } }] }) }));
vi.mock("./emailAdapter", async (a) => ({
  ...(await a<typeof import("./emailAdapter")>()),
  createEmailAdapter: () => ({ sendEmail: async (input: unknown) => { h.sent.push(input); return { messageId: "m1" }; } }),
}));
vi.mock("./emailDelivery", async (a) => ({ ...(await a<typeof import("./emailDelivery")>()), sendWorkspaceEmail: async (_ws: number, m: unknown) => { h.sent.push(m); return { ok: true }; } }));
vi.mock("./services/sendWindow", async (a) => ({ ...(await a<typeof import("./services/sendWindow")>()), inSendWindow: async () => true }));
vi.mock("./services/linkedin/activityGate", async (a) => ({
  ...(await a<typeof import("./services/linkedin/activityGate")>()),
  checkLinkedInAction: async () => ({ allowed: true, reason: null, message: "ok" }),
  recordLinkedInAction: async () => {},
}));
vi.mock("./lib/unipile", async (a) => ({
  ...(await a<typeof import("./lib/unipile")>()),
  sendMessage: async (m: unknown) => { h.dms.push(m); return { id: "m", chatId: "c" }; },
  sendLinkedInInvitation: async (m: unknown) => { h.invites.push(m); return {}; },
  reactToPost: async (m: unknown) => { h.likes.push(m); return {}; },
  listUserPosts: async () => ({ items: [{ social_id: "p1" }] }),
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { findSuppression, recordSuppressionTarget } from "./services/suppression";
import { sendProposalEmail } from "./services/meetingProposalEmail";
import { previewMeetingCandidates } from "./services/meetingScheduler";
import { writeFollowUpDraft } from "./services/followUpAutopilot";
import { sendChatFollowUpTask, sendSocialInviteTask } from "./services/approvalTasks";
import { runChatFollowUps } from "./services/chatFollowUp";
import { handleNewRelation } from "./services/socialAutopilot";
import { classifyAndHandleSocialMessage } from "./services/replyClassifier";
import { automaticEnrolmentRefusal, isBadPeopleEmail } from "./services/enrollmentGuard";
import { screenEnrollmentCandidates } from "./routers/sequences";
import { executeRuleActions } from "./services/workflowEngine";
import { autoEnrollByTriggers } from "./sequenceEngine";

const WS = 2;
const root = join(__dirname, "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];
const ANN = "https://www.linkedin.com/in/ann-lee";
const caller = () => appRouter.createCaller({
  user: { id: 1, openId: "u", email: "a@lsi.example", name: "A", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS), host: "app.example" } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const stopByProfile = (over: Record<string, unknown> = {}) =>
  rows("are_suppression_list").push({ id: 1, workspaceId: WS, email: null, linkedinUrl: ANN, companyDomain: null, reason: "unsubscribe", prospectId: null, addedAt: new Date(), ...over });
const stopCompany = () => stopByProfile({ linkedinUrl: null, companyDomain: "acme.example", reason: "existing_customer" });

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { [WS]: "admin" }, wsId: () => WS });
  h.sent = []; h.dms = []; h.invites = []; h.likes = []; h.reply = "Hi there";
  rows("workspaces").push({ id: WS, name: "LSI", slug: "lsi", ownerUserId: 1, archivedAt: null, plan: "trial" });
  rows("users").push({ id: 1, name: "A", email: "a@lsi.example", emailSignature: null });
  rows("workspace_settings").push({ workspaceId: WS, socialAutopilotMode: "auto", socialAutopilotDailyCap: 20, blockInvalidEmailsFromSequences: false, outboundPaused: false });
  rows("sending_accounts").push({ id: 5, workspaceId: WS, userId: 1, ownerUserId: 1, enabled: true, provider: "smtp", fromEmail: "a@lsi.example", fromName: "A", name: "A", connectionStatus: "connected", createdAt: new Date() });
  rows("unipile_accounts").push({ id: 9, workspaceId: WS, userId: 1, unipileAccountId: "acct-1", provider: "LINKEDIN", status: "connected" });
  rows("prospects").push({ id: 301, workspaceId: WS, firstName: "Ann", lastName: "Lee", email: "ann@acme.example", linkedinUrl: ANN, companyDomain: "acme.example", emailStatus: "valid", company: "Acme" });
  rows("contacts").push({ id: 8, workspaceId: WS, firstName: "Ann", lastName: "Lee", email: "ann@acme.example", linkedinUrl: ANN, companyDomain: "acme.example", personProspectId: 301, emailVerificationStatus: "valid", accountId: null });
  rows("leads").push({ id: 70, workspaceId: WS, firstName: "Ann", lastName: "Lee", email: "ann@acme.example", title: "VP", company: "Acme", ownerUserId: 1, status: "new", customFields: { linkedinUrl: ANN } });
});

describe("who a record is", () => {
  it("reads the profile and person from a contact, a lead and a People row, and keeps the address in hand", async () => {
    expect(await recordSuppressionTarget(WS, { relatedType: "contact", relatedId: 8, email: "new@x.example" })).toEqual({ email: "new@x.example", linkedinUrl: ANN, companyDomain: "acme.example", personId: 301 });
    expect(await recordSuppressionTarget(WS, { relatedType: "lead", relatedId: 70 })).toEqual({ email: "ann@acme.example", linkedinUrl: ANN, personId: null });
    // The link is on the People side (2026-12-24): a lead's person is found through it.
    rows("prospects")[0].linkedLeadId = 70;
    expect(await recordSuppressionTarget(WS, { relatedType: "lead", relatedId: 70 })).toMatchObject({ personId: 301 });
    expect(await recordSuppressionTarget(WS, { relatedType: "prospect", relatedId: 301 })).toMatchObject({ linkedinUrl: ANN, personId: 301 });
    expect(await recordSuppressionTarget(4, { relatedType: "contact", relatedId: 8, email: "x@y.example" })).toEqual({ email: "x@y.example" }); // another workspace's record
  });
});

describe("one-off emails ask both lists (item 1)", () => {
  const proposal = () => sendProposalEmail({
    workspaceId: WS,
    meeting: { id: 1, title: "Chat", inviteMessage: "Hi", contactEmail: "ann@acme.example", contactName: "Ann", ownerUserId: 1, relatedType: "contact", relatedId: 8 },
    times: [new Date("2027-01-05T15:00:00Z")], timezone: "UTC",
  } as any);
  const chatTask = () => {
    rows("tasks").push({ id: 40, workspaceId: WS, type: "follow_up", status: "open", title: "Follow up: Ann left chat without booking", description: "Suggested email\nTo: ann@acme.example\n\nSubject: Hi\n\nStill keen?", relatedType: "lead", relatedId: 70, ownerUserId: 1 });
    return sendChatFollowUpTask(WS, 40, 1);
  };

  it("a contact's email is skipped for someone who told a campaign to stop, by their profile", async () => {
    stopByProfile();
    const r: any = await caller().contacts.sendAdHocEmail({ contactIds: [8], subject: "Hi", body: "Hello" } as any);
    expect(JSON.stringify(r)).toContain("do-not-contact");
    expect(h.sent).toEqual([]);
  });

  it("a lead's email is refused for the same person", async () => {
    stopByProfile();
    await expect(caller().leads.sendAdHocEmail({ leadId: 70, subject: "Hi", body: "Hello" } as any)).rejects.toThrow(/Not sent: this person's/);
    expect(h.sent).toEqual([]);
  });

  it("a meeting proposal is not emailed", async () => {
    stopByProfile();
    expect(await proposal()).toEqual({ ok: false, reason: "suppressed" });
    expect(h.sent).toEqual([]);
  });

  it("an approved chat follow-up is not emailed, and its task closes", async () => {
    stopByProfile();
    expect(await chatTask()).toMatchObject({ ok: false, reason: expect.stringMatching(/^not sent: this person's/) });
    expect(h.sent).toEqual([]);
    expect(rows("tasks").find((t) => t.id === 40)).toMatchObject({ status: "done", disposition: "suppressed" });
  });

  it("the chat agent's own follow-up is not emailed, and the visitor isn't asked about again", async () => {
    h.reply = JSON.stringify({ subject: "Still keen?", body: "Happy to help with the numbers you asked about." });
    const left = new Date(Date.now() - 3 * 3_600_000);
    const chat = { agentId: 6, workspaceId: WS, visitorEmail: "ann@acme.example", visitorName: "Ann", meetingId: null, status: "open", followUpAt: null, updatedAt: left, messageCount: 4, leadId: 70, messages: [{ role: "user", content: "What does it cost?" }, { role: "assistant", content: "It depends." }, { role: "user", content: "On what?" }, { role: "assistant", content: "Seats." }] };
    rows("chat_agents").push({ id: 6, workspaceId: WS, status: "published", followUpMode: "auto", followUpDelayMin: 30, displayName: "Vee", persona: "", bookingUserId: 1, createdByUserId: 1 });
    // The control: nobody stopped them, so it goes.
    rows("chat_sessions").push({ id: 90, ...chat });
    expect(await runChatFollowUps()).toMatchObject({ sent: 1, suppressed: 0 });
    expect(h.sent).toHaveLength(1);
    stopByProfile();
    rows("chat_sessions").push({ id: 91, ...chat });
    expect(await runChatFollowUps()).toMatchObject({ sent: 0, suppressed: 1 });
    expect(h.sent).toHaveLength(1);
    expect(rows("chat_sessions").find((s) => s.id === 91).followUpAt).toBeInstanceOf(Date);
  });

  it("a follow-up draft is not written", async () => {
    stopByProfile();
    const r = await writeFollowUpDraft(h.db, WS, { kind: "quiet", key: "k", toEmail: "ann@acme.example", toName: "Ann", toContactId: 8, ownerUserId: 1, label: "L", facts: "" } as any);
    expect(r).toEqual({ draftId: null, skipped: "suppressed" });
  });

  it("a rep can still write to someone when only their company is listed", async () => {
    stopCompany();
    await caller().contacts.sendAdHocEmail({ contactIds: [8], subject: "Hi", body: "Hello" } as any);
    expect(h.sent).toHaveLength(1);
    expect(await chatTask()).toMatchObject({ ok: true });
    expect(h.sent).toHaveLength(2);
  });

  it("the Meeting Autopilot leaves them out of its own pick, company list included", async () => {
    rows("prospects").push({ id: 302, workspaceId: WS, firstName: "Bo", lastName: "Ng", email: "bo@beta.example", company: "Beta", emailStatus: "valid" });
    const ids = async () => (await previewMeetingCandidates(WS, 5)).map((p) => p.id).sort();
    const before = await ids();
    expect(before).toEqual([301, 302]);
    stopByProfile();
    expect(await ids()).toEqual([302]);
    rows("are_suppression_list").length = 0;
    stopCompany();
    expect(await ids()).toEqual([302]);
  });

  it("no sender asks the one-list checks any more", () => {
    const ALLOWED = new Set([
      "server/unsubscribe.ts", // defines isSuppressed, for suppressIfNew and the public page
      "server/routers/emailSuppressions.ts", // defines isEmailSuppressed
      "server/services/scoring/fieldResolver.ts", // a lead-score field about the address, sends nothing
    ]);
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`;
        if (e.isDirectory()) { if (e.name !== "node_modules" && e.name !== "__fakes__") walk(rel); continue; }
        if (!/\.ts$/.test(e.name) || /\.test\.ts$/.test(e.name) || ALLOWED.has(rel)) continue;
        const code = readFileSync(join(root, rel), "latin1").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
        if (/\b(isSuppressed|isEmailSuppressed)\(/.test(code)) offenders.push(rel);
      }
    };
    walk("server");
    expect(offenders).toEqual([]);
  });
});

describe("Social Autopilot asks both lists (item 2)", () => {
  const accept = { account_id: "acct-1", user_provider_id: "ACoAAann", user_public_identifier: "ann-lee", user_full_name: "Ann Lee" };

  it("sends no opener and leaves no task", async () => {
    stopByProfile();
    expect(await handleNewRelation(accept)).toBe("suppressed");
    expect(h.dms).toEqual([]);
    expect(rows("tasks")).toEqual([]);
  });

  it("reads the Suppressions page too, through the contact it matched", async () => {
    rows("email_suppressions").push({ id: 1, workspaceId: WS, email: "ann@acme.example", reason: "unsubscribe", prospectId: 301 });
    expect(await handleNewRelation(accept)).toBe("suppressed");
  });

  it("still opens with someone on neither list", async () => {
    await handleNewRelation(accept);
    expect(h.dms).toHaveLength(1);
  });

  it("an approved invite is refused too, and its task closes", async () => {
    stopByProfile();
    rows("tasks").push({ id: 41, workspaceId: WS, type: "social_touch", status: "open", title: "Send LinkedIn invite to Ann Lee", description: ANN, relatedType: "lead", relatedId: 70, ownerUserId: 1 });
    expect(await sendSocialInviteTask(WS, 41, 1)).toMatchObject({ ok: false, reason: expect.stringMatching(/^not sent/) });
    expect(h.invites).toEqual([]);
    expect(rows("tasks")[0]).toMatchObject({ status: "done", disposition: "suppressed" });
  });
});

describe("\"stop\" in a LinkedIn message stops them (item 3)", () => {
  const say = async (over: Record<string, unknown> = {}) => {
    h.reply = JSON.stringify({ replyClass: "unsubscribe", confidence: 0.95, summary: "Asked to stop" });
    const msg = { id: 900 + rows("unipile_messages").length, workspaceId: WS, unipileAccountId: "acct-1", provider: "LINKEDIN", chatId: "chat-1", messageId: "x", direction: "inbound", senderName: "Ann Lee", senderProviderId: "ACoAAB1234567890", linkedContactId: null, linkedLeadId: null, text: "Please stop messaging me", ...over };
    rows("unipile_messages").push(msg);
    await classifyAndHandleSocialMessage(WS, msg, 1, "approval", "conversation" as any);
    return rows("unipile_messages").find((m) => m.id === msg.id);
  };

  it("puts the linked contact on the do-not-contact list, once", async () => {
    const m = await say({ linkedContactId: 8 });
    expect(m.autoActionTaken).toBe("suppressed");
    expect(rows("are_suppression_list")).toHaveLength(1);
    expect(rows("are_suppression_list")[0]).toMatchObject({ workspaceId: WS, email: "ann@acme.example", linkedinUrl: ANN, companyDomain: null, reason: "unsubscribe", prospectId: 301 });
    for (const ch of ["email", "linkedin"] as const) expect(await findSuppression(WS, { personId: 301 }, ch)).not.toBeNull();
    await say({ linkedContactId: 8 });
    expect(rows("are_suppression_list")).toHaveLength(1);
  });

  it("finds an unlinked person by the profile we wrote to", async () => {
    rows("unipile_messages").push({ id: 1, workspaceId: WS, chatId: "chat-1", direction: "outbound", recipientProviderId: "ann-lee" });
    const m = await say();
    expect(m.autoActionTaken).toBe("suppressed");
    expect(rows("are_suppression_list")[0]).toMatchObject({ prospectId: 301, email: "ann@acme.example" });
  });

  it("asks a person to do it when the sender matches nobody on file", async () => {
    const m = await say({ senderName: "Someone Else" });
    expect(m.autoActionTaken).toBe("task_created");
    expect(rows("tasks")[0].title).toBe("Someone Else asked to stop (LINKEDIN) — add them to Suppressions");
  });
});

describe("the Suppressions page shows both lists (item 4)", () => {
  it("lists do-not-contact entries with the person's name, and finds them by search", async () => {
    stopByProfile({ prospectId: 301 });
    rows("are_suppression_list").push({ id: 2, workspaceId: 4, email: "z@z.example", reason: "manual", addedAt: new Date() });
    const all = await caller().emailSuppressions.doNotContact({});
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ id: 1, personName: "Ann Lee", linkedinUrl: ANN, reason: "unsubscribe" });
    expect(await caller().emailSuppressions.doNotContact({ search: "ANN-LEE" })).toHaveLength(1);
    expect(await caller().emailSuppressions.doNotContact({ search: "nobody" })).toHaveLength(0);
    expect((await caller().emailSuppressions.summary()).doNotContact).toBe(1);
  });

  it("removing an address says when the other list still stops them, and leaves that list alone", async () => {
    rows("email_suppressions").push({ id: 1, workspaceId: WS, email: "ann@acme.example", reason: "unsubscribe", prospectId: 301 });
    stopByProfile({ email: "ann@acme.example" });
    const r = await caller().emailSuppressions.remove({ id: 1 });
    expect(r.stillStopped).toContain("do-not-contact");
    expect(rows("email_suppressions")).toEqual([]);
    expect(rows("are_suppression_list")).toHaveLength(1);
    expect((await caller().emailSuppressions.removeDoNotContact({ id: 1 })).stillStopped).toBeNull();
    expect(rows("are_suppression_list")).toEqual([]);
    expect(rows("audit_log")).toContainEqual(expect.objectContaining({ entityType: "do_not_contact", action: "delete", entityId: 1 }));
  });

  it("only an admin can take someone off, and never another workspace's entry", async () => {
    rows("are_suppression_list").push({ id: 2, workspaceId: 4, email: "z@z.example", reason: "manual", addedAt: new Date() });
    await expect(caller().emailSuppressions.removeDoNotContact({ id: 2 })).rejects.toThrow(/no longer on the list/);
    expect(rows("are_suppression_list")).toHaveLength(1);
    expect(read("server/routers/emailSuppressions.ts")).toContain("removeDoNotContact: adminWsProcedure");
  });

  it("the page has the second list as a tab and no longer promises sending is back on", () => {
    const page = read("client/src/pages/usip/EmailSuppressions.tsx");
    expect(page).toContain("<DoNotContactList />");
    expect(page).toContain("if (r.stillStopped)");
  });
});

describe("the invalid-address block and automatic enrolment (item 6)", () => {
  it("a People row marked invalid is kept out when the workspace says so, and let in when it doesn't", async () => {
    rows("prospects")[0].emailStatus = "invalid";
    const screen = () => screenEnrollmentCandidates(h.db, WS, 60, { contactIds: [], leadIds: [], prospectIds: [301] });
    expect(await screen()).toMatchObject({ prospectIds: [301], skipped: { invalidEmail: 0 } });
    rows("workspace_settings")[0].blockInvalidEmailsFromSequences = true;
    expect(await screen()).toMatchObject({ prospectIds: [], skipped: { invalidEmail: 1 } });
    expect([isBadPeopleEmail("Invalid"), isBadPeopleEmail("unavailable"), isBadPeopleEmail("accept_all"), isBadPeopleEmail(null)]).toEqual([true, true, false, false]);
  });

  it("the shared check names the stop list, then the address, and passes a clean person", async () => {
    expect(await automaticEnrolmentRefusal(h.db, WS, { contactId: 8 })).toBeNull();
    rows("workspace_settings")[0].blockInvalidEmailsFromSequences = true;
    rows("contacts")[0].emailVerificationStatus = "invalid";
    expect(await automaticEnrolmentRefusal(h.db, WS, { contactId: 8 })).toMatch(/address is invalid/);
    stopByProfile();
    expect(await automaticEnrolmentRefusal(h.db, WS, { leadId: 70 })).toMatch(/do-not-contact/);
  });

  it("a workflow rule and a sequence trigger enrol nobody who is stopped, and still enrol others", async () => {
    rows("sequences").push({ id: 60, workspaceId: WS, name: "S", status: "active", enrollmentTrigger: [{ type: "tag_applied", value: "hot" }], steps: [], settings: {} });
    const rule = { id: 1, name: "R", actions: [{ type: "enroll_sequence", params: { sequenceId: 60 } }] };
    const fire = () => executeRuleActions(WS, rule as any, { relatedType: "contact", relatedId: 8 } as any);
    const tag = () => autoEnrollByTriggers({ kind: "tag_applied", workspaceId: WS, contactId: 8, tag: "hot" } as any);
    stopByProfile();
    expect((await fire()).join()).toMatch(/skipped, this person's/);
    await tag();
    expect(rows("enrollments")).toEqual([]);
    rows("are_suppression_list").length = 0;
    expect(await fire()).toEqual([]);
    expect(rows("enrollments")).toHaveLength(1);
    rows("enrollments").length = 0;
    await tag();
    expect(rows("enrollments")).toHaveLength(1);
  });
});

describe("what the import page says about addresses (item 7)", () => {
  it("no longer says addresses in the file are verified, or points at a setting that doesn't exist", () => {
    const page = read("client/src/pages/usip/ImportContacts.tsx");
    for (const gone of ["clean them first", "Settings → Prospects", "finds and verifies an", "let the sweeper find one"]) expect(page).not.toContain(gone);
    expect(page).toContain("are not checked");
    expect(page).toContain("Settings → Enrichment sweep");
  });
});
