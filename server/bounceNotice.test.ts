/**
 * A delivery-failure notice is a bounce, not a reply (owner report 2026-12-24).
 *
 * Only the Microsoft 365 webhook looked for them. Mail read by IMAP and mail
 * from SendGrid's inbound address filed the notice as a reply: 16 of them sat
 * in Replies, 13 people went on the do-not-contact list as unsubscribed, and
 * not one address was blocked.
 *
 * Everything here runs on the SQL fake with the real poller, the real
 * recorder and the real campaign signal, so what is asserted is what the
 * tables end up holding. Nothing is sent.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const h = vi.hoisted(() => ({ db: null as any, bumps: [] as any[] }));
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./campaignCounters", async (a) => ({
  ...(await a<typeof import("./campaignCounters")>()),
  bumpCampaignCounter: async (...args: unknown[]) => { h.bumps.push(args); },
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { processInboundReply } from "./inboundReplyPoller";
import { processBounceEvent } from "./emailTracking";
import { addressesToBlock, detectBounceNotice, handleBounceNotice } from "./services/bounceNotice";
import { correctBouncesFiledAsReplies } from "./services/bounceCorrection";
import { findSuppression } from "./services/suppression";
import { REJECTED_AFTER_REPLY, REJECTED_BOUNCED } from "@shared/rejectionKind";

const WS = 2;
const OTHER = 4;
const ANN = "ann@acme.example";
const MID = "<send-1@lsi.example>";
const rows = (t: string) => h.db.rowsOf(t) as any[];
const row = (t: string, id: number) => rows(t).find((r) => r.id === id);

/** The body Gmail puts on a refused address, cut to its working parts. */
const gmail = (to: string, status = "5.1.1", action = "failed") => [
  "** Address not found **", "",
  `Your message wasn't delivered to ${to} because the address couldn't be found.`, "",
  "Reporting-MTA: dns; googlemail.com", "",
  `Final-Recipient: rfc822; ${to}`, `Action: ${action}`, `Status: ${status}`,
].join("\n");

const inbound = (over: Record<string, unknown> = {}) => processInboundReply({
  workspaceId: WS, sendingAccountId: 1, userId: 1, fromEmail: "mailer-daemon@googlemail.com", fromName: "Mail Delivery Subsystem",
  subject: "Delivery Status Notification (Failure)", bodyText: gmail(ANN), bodyHtml: "", messageId: `<n${Math.random()}@mail.example>`,
  inReplyTo: MID, references: "", receivedAt: new Date(), ...over,
} as any);

const person = (id: number, over: Record<string, unknown> = {}) => rows("prospects").push({ id, workspaceId: WS, firstName: "Ann", lastName: "Lee", email: ANN, emailStatus: "accept_all", ...over });
const inCampaign = (id: number, over: Record<string, unknown> = {}) => rows("prospect_queue").push({
  id, workspaceId: WS, campaignId: 7, email: ANN, personProspectId: 50, sequenceStatus: "enrolled", rejectionReason: null, linkedinUrl: null, ...over,
});
const step = (id: number, over: Record<string, unknown> = {}) => rows("are_execution_queue").push({
  id, workspaceId: WS, campaignId: 7, prospectQueueId: 501, stepIndex: 0, channel: "email", status: "scheduled", scheduledAt: new Date(), ...over,
});
const logged = (over: Record<string, unknown> = {}) => rows("email_log").push({
  id: rows("email_log").length + 1, workspaceId: WS, source: "campaign", toEmail: ANN, cc: null, bcc: null, status: "sent", draftId: null,
  prospectQueueId: 501, campaignId: 7, executionQueueId: 900, messageId: MID, rfcMessageId: MID, sentAt: new Date(Date.now() - 60_000), bouncedAt: null, bounceType: null, ...over,
});

beforeEach(() => {
  h.db = makeSqlFakeDb({ realMembers: true });
  h.bumps = [];
  rows("workspaces").push({ id: WS, name: "LSI", slug: "lsi", ownerUserId: 1, archivedAt: null });
  rows("users").push({ id: 1, name: "Rep", email: "rep@lsi.example" });
  rows("workspace_members").push({ id: 1, workspaceId: WS, userId: 1, role: "admin", deactivatedAt: null });
  rows("sending_accounts").push({ id: 1, workspaceId: WS, name: "Rep box", fromEmail: "rep@lsi.example", enabled: true, provider: "smtp" });
  rows("are_campaigns").push({ id: 7, workspaceId: WS, name: "Autumn", ownerUserId: 1 });
});

describe("what is a bounce", () => {
  it("a Gmail failure names the refused address, and is hard", () => {
    expect(detectBounceNotice({ fromEmail: "mailer-daemon@googlemail.com", subject: "Delivery Status Notification (Failure)", bodyText: gmail(ANN) }))
      .toMatchObject({ recipient: ANN, bounceType: "hard" });
  });
  it("a 4.x status is soft, and an HTML-only notice is read too", () => {
    expect(detectBounceNotice({ fromEmail: "postmaster@acme.example", subject: "Undeliverable: Hello", bodyHtml: `<p>${gmail(ANN, "4.2.2").replace(/\n/g, "<br>\n")}</p>` }))
      .toMatchObject({ recipient: ANN, bounceType: "soft", delayed: false });
  });
  it("a notice that the mail system is still trying says so", () => {
    const m = { fromEmail: "mailer-daemon@googlemail.com", subject: "Delivery Status Notification (Delay)" };
    expect(detectBounceNotice({ ...m, bodyText: gmail(ANN, "4.4.1", "delayed") })).toMatchObject({ recipient: ANN, delayed: true });
    expect(detectBounceNotice({ fromEmail: "postmaster@acme.example", subject: "Delivery delayed: Hello", bodyText: `Final-Recipient: rfc822; ${ANN}` })).toMatchObject({ delayed: true });
    expect(detectBounceNotice({ ...m, subject: "Undeliverable: Your delayed parcel", bodyText: gmail(ANN) })).toMatchObject({ delayed: false, bounceType: "hard" });
  });
  it("a receipt that the email was delivered is not a bounce", () => {
    for (const action of ["delivered", "relayed"]) {
      expect(detectBounceNotice({ fromEmail: "postmaster@acme.example", subject: "Delivery Status Notification", bodyText: gmail(ANN, "2.0.0", action), answersOurSend: true })).toBeNull();
    }
  });
  it("an ordinary email is never one, whatever addresses it mentions", () => {
    expect(detectBounceNotice({ fromEmail: ANN, subject: "Re: Hello", bodyText: `Final-Recipient: rfc822; ${ANN}`, answersOurSend: true })).toBeNull();
    expect(detectBounceNotice({ fromEmail: ANN, subject: "Undeliverable parcels", bodyText: `write to bob@acme.example`, answersOurSend: true })).toBeNull();
    expect(detectBounceNotice({ fromEmail: "noreply@acme.example", subject: "Your ticket", bodyText: gmail(ANN) })).toBeNull();
  });
  it("a notice that names no address counts only as an answer to our own send that says it failed", () => {
    const m = { fromEmail: "postmaster@acme.example", subject: "Undeliverable: Hello", bodyText: "The email account that you tried to reach does not exist." };
    expect(detectBounceNotice({ ...m, answersOurSend: true })).toMatchObject({ recipient: null, bounceType: "hard" });
    expect(detectBounceNotice(m)).toBeNull();
    expect(detectBounceNotice({ fromEmail: "postmaster@acme.example", subject: "Your mailbox report", bodyText: "All is well.", answersOurSend: true })).toBeNull();
  });
});

describe("which address is blocked", () => {
  it("the one mailed, the one named too when mail is passed on, and a copied-in one only itself", () => {
    expect(addressesToBlock(ANN, { toEmail: "Ann@Acme.example" })).toEqual({ block: [ANN], toFailed: true });
    expect(addressesToBlock("ann.l@parent.example", { toEmail: ANN })).toEqual({ block: [ANN, "ann.l@parent.example"], toFailed: true });
    expect(addressesToBlock("bob@acme.example", { toEmail: ANN, cc: "Bob <bob@acme.example>" })).toEqual({ block: ["bob@acme.example"], toFailed: false });
    expect(addressesToBlock(null, { toEmail: ANN })).toEqual({ block: [ANN], toFailed: true });
    // Two people in To and no name: nobody can say which one failed.
    expect(addressesToBlock(null, { toEmail: `${ANN}, bob@acme.example` })).toEqual({ block: [], toFailed: false });
    expect(addressesToBlock(ANN, null)).toEqual({ block: [ANN], toFailed: false });
  });
});

describe("a notice read by IMAP or SendGrid's inbound address", () => {
  beforeEach(() => {
    person(50);
    inCampaign(501);
    step(900, { status: "sent", externalId: MID });
    step(901, { stepIndex: 1 });
    step(902, { stepIndex: 2, channel: "linkedin" });
    logged();
  });

  it("is recorded as a bounce of the campaign email, and the person leaves the campaign", async () => {
    await inbound();
    expect(rows("email_suppressions")).toMatchObject([{ workspaceId: WS, email: ANN, reason: "bounce", prospectId: null }]);
    expect(rows("email_log")[0]).toMatchObject({ bounceType: "hard", bouncedAt: expect.any(Date) });
    expect(row("prospects", 50).emailStatus).toBe("invalid");
    expect(row("prospect_queue", 501)).toMatchObject({ sequenceStatus: "skipped", rejectionKind: "suppression", rejectionReason: REJECTED_BOUNCED });
    expect(rows("are_execution_queue").map((s) => s.status)).toEqual(["sent", "skipped", "skipped"]);
    expect(rows("are_suppression_list")).toMatchObject([{ email: ANN, reason: "bounce", prospectId: null, linkedinUrl: null }]);
    expect(rows("are_signal_log").map((s) => s.signalType)).toEqual(["email_bounce"]);
  });

  it("is kept off Replies: filed as a bounce, already handled, and nobody is told they have a reply", async () => {
    await inbound();
    expect(rows("email_replies")).toMatchObject([{ replyClass: "bounce", campaignId: 7, prospectQueueId: 501, handledBy: "system", handledAt: expect.any(Date) }]);
    expect(rows("notifications").filter((n) => n.kind === "email_reply")).toEqual([]);
    expect(h.bumps.filter((b) => b[2] === "totalReplied")).toEqual([]);
  });

  it("stops email to the address, and never the person on LinkedIn or at another address", async () => {
    await inbound();
    expect(await findSuppression(WS, { email: ANN, personId: 50 }, "email")).toMatchObject({ reason: "bounce" });
    expect(await findSuppression(WS, { email: ANN, personId: 50 }, "linkedin")).toBeNull();
    expect(await findSuppression(WS, { email: "ann.lee@acme.example", personId: 50 }, "email")).toBeNull();
  });

  it("blocks the address that was mailed when the campaign has a newer one by now", async () => {
    row("prospect_queue", 501).email = "ann.lee@acme.example";
    await inbound();
    expect(rows("are_suppression_list")).toMatchObject([{ email: ANN, reason: "bounce" }]);
  });

  it("read twice, it is recorded once", async () => {
    await inbound();
    await inbound();
    expect(rows("email_suppressions")).toHaveLength(1);
    expect(rows("are_suppression_list")).toHaveLength(1);
    expect(rows("are_signal_log")).toHaveLength(1);
  });

  it("does not undo a real reply that came first", async () => {
    row("prospect_queue", 501).sequenceStatus = "replied";
    await inbound();
    expect(row("prospect_queue", 501)).toMatchObject({ sequenceStatus: "replied", rejectionReason: null });
    expect(rows("email_suppressions")).toHaveLength(1);
  });

  it("finds the send by the address when the notice quotes no Message-ID", async () => {
    await inbound({ inReplyTo: "" });
    expect(rows("email_log")[0].bounceType).toBe("hard");
    expect(row("prospect_queue", 501).sequenceStatus).toBe("skipped");
  });

  it("a copied-in address that fails blocks only itself: the person stays in the campaign", async () => {
    rows("email_log")[0].cc = "bob@acme.example";
    await inbound({ bodyText: gmail("bob@acme.example") });
    expect(rows("email_suppressions")).toMatchObject([{ email: "bob@acme.example" }]);
    expect(row("prospect_queue", 501).sequenceStatus).toBe("enrolled");
    expect(rows("email_log")[0].bouncedAt).toBeNull();
    expect(row("prospects", 50).emailStatus).toBe("accept_all");
  });

  it("a person's own answer still files as a reply", async () => {
    await inbound({ fromEmail: ANN, fromName: "Ann", subject: "Re: Hello", bodyText: "Sounds good" });
    expect(rows("email_replies")[0].replyClass ?? null).toBeNull();
    expect(rows("email_suppressions")).toEqual([]);
    expect(rows("notifications").filter((n) => n.kind === "email_reply")).toHaveLength(1);
  });
});

describe("the one recorder", () => {
  const draft = (id: number, over: Record<string, unknown> = {}) => rows("email_drafts").push({
    id, workspaceId: WS, toEmail: ANN, sequenceId: 3, status: "sent", sentAt: new Date(Date.now() - (100 - id) * 60_000), bouncedAt: null, toProspectId: null, toContactId: null, ...over,
  });

  it("a provider's webhook marks the send, the contact and People, once", async () => {
    draft(10);
    person(50);
    person(51, { workspaceId: OTHER });
    rows("contacts").push({ id: 5, workspaceId: WS, email: ANN, emailVerificationStatus: "valid" }, { id: 6, workspaceId: OTHER, email: ANN, emailVerificationStatus: "valid" });
    await processBounceEvent(h.db, { email: ANN, bounceType: "hard" });
    await processBounceEvent(h.db, { email: ANN, bounceType: "hard" });
    expect(row("email_drafts", 10).bounceType).toBe("hard");
    expect(row("contacts", 5).emailVerificationStatus).toBe("invalid");
    expect(row("contacts", 6).emailVerificationStatus).toBe("valid");
    expect(row("prospects", 50).emailStatus).toBe("invalid");
    expect(row("prospects", 51).emailStatus).toBe("accept_all");
    expect(h.bumps).toEqual([[WS, 3, "totalBounced"]]);
  });

  it("a campaign email's bounce does not mark an older sequence email to the same address", async () => {
    draft(10);
    person(50);
    inCampaign(501);
    logged();
    await processBounceEvent(h.db, { email: ANN, bounceType: "hard" });
    expect(row("email_drafts", 10).bouncedAt).toBeNull();
    expect(rows("email_log")[0].bouncedAt).toBeInstanceOf(Date);
    expect(row("prospect_queue", 501).sequenceStatus).toBe("skipped");
  });

  describe("a temporary failure", () => {
    const soft = (over: Record<string, unknown> = {}) => processBounceEvent(h.db, { email: ANN, bounceType: "soft", workspaceId: WS, ...over } as any);
    beforeEach(() => {
      person(50);
      inCampaign(501);
      step(901, { stepIndex: 1 });
      logged();
    });

    it("is noted on the email and blocks nobody", async () => {
      await soft();
      expect(rows("email_log")[0]).toMatchObject({ bounceType: "soft", bouncedAt: expect.any(Date) });
      expect(rows("email_suppressions")).toEqual([]);
      expect(rows("are_suppression_list")).toEqual([]);
      expect(rows("are_signal_log")).toEqual([]);
      expect(row("prospect_queue", 501).sequenceStatus).toBe("enrolled");
      expect(row("are_execution_queue", 901).status).toBe("scheduled");
      expect(row("prospects", 50).emailStatus).toBe("accept_all");
    });

    it("blocks on the third email it happens to, counting emails and not notices", async () => {
      await soft();
      await soft();
      await soft();
      expect(rows("email_suppressions")).toEqual([]);
      logged({ id: 2 });
      await soft({ send: { draftId: null, logId: 2, queue: { id: 501, campaignId: 7 } } });
      expect(rows("email_suppressions")).toEqual([]);
      logged({ id: 3 });
      await soft({ send: { draftId: null, logId: 3, queue: { id: 501, campaignId: 7 } } });
      expect(rows("email_suppressions")).toMatchObject([{ email: ANN, reason: "bounce" }]);
      expect(row("prospect_queue", 501)).toMatchObject({ sequenceStatus: "skipped", rejectionReason: REJECTED_BOUNCED });
      // Still not a verdict on the address: nobody said it does not exist.
      expect(row("prospects", 50).emailStatus).toBe("accept_all");
      await soft({ send: { draftId: null, logId: 3, queue: { id: 501, campaignId: 7 } } });
      expect(rows("are_signal_log")).toHaveLength(1);
    });

    it("does not count old ones, another workspace's, or another address's", async () => {
      const old = new Date(Date.now() - 91 * 86_400_000);
      logged({ id: 6, bouncedAt: new Date(), bounceType: "soft" }); // one that does: with this one, two of three
      logged({ id: 2, bouncedAt: old, bounceType: "soft" });
      logged({ id: 3, bouncedAt: new Date(), bounceType: "soft", workspaceId: OTHER });
      logged({ id: 4, bouncedAt: new Date(), bounceType: "soft", toEmail: "bob@acme.example" });
      logged({ id: 5, bouncedAt: new Date(), bounceType: "hard" });
      await soft({ send: { draftId: null, logId: 1, queue: null } });
      expect(rows("email_suppressions")).toEqual([]);
    });

    it("that turns final blocks at once and tells the campaign; a late soft one does not undo it", async () => {
      const send = { draftId: null, logId: 1, queue: { id: 501, campaignId: 7 } };
      await soft({ send });
      await soft({ send, bounceType: "hard" });
      expect(rows("email_suppressions")).toMatchObject([{ email: ANN, reason: "bounce" }]);
      expect(row("prospect_queue", 501).sequenceStatus).toBe("skipped");
      expect(row("prospects", 50).emailStatus).toBe("invalid");
      await soft({ send });
      expect(rows("email_log")[0].bounceType).toBe("hard");
    });

    it("still being tried is filed as a notice, with nothing against the email", async () => {
      await inbound({ subject: "Delivery Status Notification (Delay)", bodyText: gmail(ANN, "4.4.1", "delayed") });
      expect(rows("email_log")[0].bouncedAt).toBeNull();
      expect(rows("email_suppressions")).toEqual([]);
      expect(rows("email_replies")).toMatchObject([{ replyClass: "bounce", campaignId: 7, handledBy: "system" }]);
      expect(row("prospect_queue", 501).sequenceStatus).toBe("enrolled");
    });
  });

  it("a soft bounce leaves the verdict alone, and a complaint is no bounce of the campaign", async () => {
    person(50);
    inCampaign(501);
    logged();
    await processBounceEvent(h.db, { email: ANN, bounceType: "spam" });
    expect(row("prospects", 50).emailStatus).toBe("accept_all");
    expect(rows("are_signal_log")).toEqual([]);
    expect(rows("email_suppressions")).toMatchObject([{ reason: "spam_complaint" }]);
  });

  it("the Microsoft 365 route uses the same rule and recorder, and leaves other mail alone", async () => {
    person(50);
    inCampaign(501);
    logged();
    const at = new Date();
    expect(await handleBounceNotice(h.db, WS, { fromEmail: ANN, subject: "Re: Hello", bodyText: "Hi", receivedAt: at })).toBeNull();
    expect(await handleBounceNotice(h.db, WS, { fromEmail: "postmaster@acme.example", subject: "Undeliverable: Hello", bodyHtml: gmail(ANN), inReplyTo: MID, receivedAt: at }))
      .toMatchObject({ addresses: [ANN], queue: { id: 501, campaignId: 7 } });
    expect(row("prospect_queue", 501).sequenceStatus).toBe("skipped");
    const src = readFileSync(join(__dirname, "unipileWebhook.ts"), "utf8");
    expect(src).toContain("handleBounceNotice(db, acct.workspaceId,");
    expect(src).not.toMatch(/function detectBounce\(/);
  });
});

describe("the ones already filed as replies", () => {
  const when = new Date(Date.now() - 5 * 86_400_000);
  const soon = new Date(when.getTime() + 2_000);
  /** What the old path left behind: a reply, its signal, an unsubscribe nobody asked for. */
  const misfiled = (over: { status?: string; listed?: boolean } = {}) => {
    person(50);
    inCampaign(501, { sequenceStatus: over.status ?? "skipped", rejectionKind: "suppression", rejectionReason: over.status ? null : REJECTED_AFTER_REPLY, linkedinUrl: "https://www.linkedin.com/in/ann" });
    step(900, { status: "sent", externalId: MID });
    step(901, { stepIndex: 1, status: "paused", failureReason: "Held: the prospect replied" });
    logged({ sentAt: new Date(when.getTime() - 60_000) });
    rows("email_replies").push({
      id: 1, workspaceId: WS, draftId: null, campaignId: 7, prospectQueueId: 501, sendingAccountId: 1, fromEmail: "mailer-daemon@googlemail.com",
      subject: "Delivery Status Notification (Failure)", bodyText: gmail(ANN), inReplyTo: MID, receivedAt: when, createdAt: when, replyClass: "already_left_company_or_not_right_person", handledAt: null, handledBy: null, classifiedAt: when,
    });
    rows("are_signal_log").push({ id: 1, workspaceId: WS, prospectQueueId: 501, campaignId: 7, signalType: "email_reply", rawPayload: { fromEmail: "mailer-daemon@googlemail.com" }, processedAt: soon, sentiment: "negative" });
    rows("notifications").push({ id: 1, workspaceId: WS, userId: 1, kind: "email_reply", relatedType: "email_reply", relatedId: 1, readAt: null });
    if (over.listed !== false) rows("are_suppression_list").push({ id: 1, workspaceId: WS, email: ANN, linkedinUrl: "https://www.linkedin.com/in/ann", reason: "unsubscribe", addedByUserId: null, addedAt: soon, prospectId: 50 });
  };

  it("become bounces, and the person is no longer down as having unsubscribed", async () => {
    misfiled();
    expect(await correctBouncesFiledAsReplies()).toEqual({ looked: 1, corrected: 1, suppressions: 1, signals: 1, prospects: 1 });
    expect(row("email_replies", 1)).toMatchObject({ replyClass: "bounce", handledBy: "system" });
    expect(rows("are_suppression_list")).toMatchObject([{ email: ANN, reason: "bounce", prospectId: null, linkedinUrl: null }]);
    expect(rows("are_signal_log")).toMatchObject([{ signalType: "email_bounce", sentiment: null }]);
    expect(row("prospect_queue", 501)).toMatchObject({ sequenceStatus: "skipped", rejectionReason: REJECTED_BOUNCED });
    expect(rows("notifications")[0].readAt).toBeInstanceOf(Date);
    expect(rows("email_suppressions")).toMatchObject([{ email: ANN, reason: "bounce" }]);
    expect(rows("email_log")[0].bounceType).toBe("hard");
    // LinkedIn, and a working address found later, are open to them again.
    expect(await findSuppression(WS, { linkedinUrl: "https://www.linkedin.com/in/ann", personId: 50 }, "linkedin")).toBeNull();
  });

  it("someone who only looked as if they replied leaves the campaign, and their held steps stop", async () => {
    misfiled({ status: "replied", listed: false });
    await correctBouncesFiledAsReplies();
    expect(row("prospect_queue", 501)).toMatchObject({ sequenceStatus: "skipped", rejectionReason: REJECTED_BOUNCED });
    expect(row("are_execution_queue", 901).status).toBe("skipped");
  });

  it("someone who really replied stays replied, and a real unsubscribe stays one", async () => {
    misfiled({ status: "replied" });
    rows("are_suppression_list")[0].addedAt = new Date(when.getTime() + 3 * 86_400_000);
    rows("email_replies").push({ id: 2, workspaceId: WS, draftId: null, campaignId: 7, prospectQueueId: 501, sendingAccountId: 1, fromEmail: ANN, subject: "Re: Hello", bodyText: "Please stop", receivedAt: new Date(), createdAt: new Date(), replyClass: "unsubscribe" });
    await correctBouncesFiledAsReplies();
    expect(row("prospect_queue", 501).sequenceStatus).toBe("replied");
    expect(rows("are_suppression_list")[0]).toMatchObject({ reason: "unsubscribe", prospectId: 50 });
    expect(row("email_replies", 2).replyClass).toBe("unsubscribe");
  });

  it("a second run finds nothing to do, and other workspaces' lists are not touched", async () => {
    misfiled();
    rows("are_suppression_list").push({ id: 2, workspaceId: OTHER, email: ANN, reason: "unsubscribe", addedByUserId: null, addedAt: soon, prospectId: 50, linkedinUrl: null });
    await correctBouncesFiledAsReplies();
    expect(row("are_suppression_list", 2).reason).toBe("unsubscribe");
    expect(await correctBouncesFiledAsReplies()).toEqual({ looked: 0, corrected: 0, suppressions: 0, signals: 0, prospects: 0 });
    expect(rows("email_suppressions")).toHaveLength(1);
  });
});

describe("where bounces are counted", () => {
  const src = (...p: string[]) => readFileSync(join(__dirname, ...p), "utf8");
  it("every read of stored replies leaves them out, by the shared scope or by name", () => {
    expect(src("services", "replyScope.ts")).toMatch(/return and\(or\(isNotNull\(emailReplies\.draftId\), isNotNull\(emailReplies\.campaignId\), isNotNull\(emailReplies\.answersLogId\)\), notABounce\(\), notACopy\(\)\)!;/);
    expect((src("services", "performanceMetrics.ts").match(/notABounce\(\)/g) ?? []).length).toBe(3);
    expect(src("services", "relationshipHealth.ts")).toContain("notABounce()");
    expect(src("services", "research", "results.ts")).toContain("notABounce()");
    expect(src("services", "waitingOnYou.ts")).toMatch(/SKIP_CLASSES = \[[^\]]*"bounce"/);
    expect(src("services", "stageSuggestions.ts")).toMatch(/"already_left_company_or_not_right_person", "bounce"\]\.includes/);
  });
  it("the Emails page and the bounce rate read campaign bounces from the email log", () => {
    const feed = src("routers", "emailActivity.ts");
    expect(feed.split("(${emailDrafts.bouncedAt} IS NOT NULL OR ${emailLog.bouncedAt} IS NOT NULL)").length - 1).toBe(2);
    const stats = src("routers", "smtpConfig.ts");
    const block = stats.slice(stats.indexOf("getBounceStats: workspaceProcedure"));
    expect(block).toContain("isNull(emailLog.draftId), isNotNull(emailLog.bouncedAt)");
  });
});
