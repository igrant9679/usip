/**
 * Who really wrote (2026-12-31). Every email that arrived rang as "Reply from
 * …": 44 of 50 unread notifications on one live day, nearly all newsletters
 * and cold pitches. Now a notification says what the email is, a mass mailing
 * makes none, each kind has a switch, and "Waiting on you" lists people. The
 * emails are made up.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "c".repeat(64);
  return { db: null as any, wsId: 2, emails: [] as any[] };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./emailDelivery", async (a) => ({ ...(await a<typeof import("./emailDelivery")>()), sendSystemEmail: async (...x: any[]) => { h.emails.push(x); return { ok: true }; } }));
vi.mock("./_core/activeMembers", async (a) => ({
  ...(await a<typeof import("./_core/activeMembers")>()),
  activeOwnerOrNull: async (_ws: number, u: number | null | undefined) => u ?? null,
  workspaceNotifyUserId: async () => 1,
}));
vi.mock("./campaignCounters", async (a) => ({ ...(await a<typeof import("./campaignCounters")>()), bumpCampaignCounter: async () => {} }));
vi.mock("./routers/are/execution", async (a) => ({ ...(await a<typeof import("./routers/are/execution")>()), processSignal: async () => {} }));

import { NOTIFY_EVENTS, defaultNotifyPolicy, isEmailEnabled, isInAppEnabled } from "@shared/notifyPolicy";
import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { processInboundReply } from "./inboundReplyPoller";
import { isAutomatedAddress } from "./services/introductions";
import { isMailing, isNoReplyAddress } from "./services/mailings";
import { waitingOnYou } from "./services/waitingOnYou";

const rows = (t: string) => h.db.rowsOf(t) as any[];
const caller = () => appRouter.createCaller({
  user: { id: 1, openId: "u1", email: "u1@lsi.example", name: "Sam Rep", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": "2" } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);

const NEWSLETTER = `<p>Ten tips for the new year.</p><p><a href="https://news.example/u/123">Unsubscribe</a> from these emails</p>`;
let n = 0;
const mail = async (over: Partial<Parameters<typeof processInboundReply>[0]> = {}) => {
  const before = rows("notifications").length;
  await processInboundReply({
    workspaceId: 2, sendingAccountId: 11, userId: 1, fromEmail: "pat@pike.example", fromName: "Pat Pike", subject: "A question",
    bodyText: "Can you call me?", bodyHtml: "", messageId: `<${++n}@x.example>`, inReplyTo: "", references: "", receivedAt: new Date(), ...over,
  });
  return rows("notifications").slice(before).filter((x) => x.kind === "email_reply").map((x) => `${x.title} | ${x.body}`);
};

beforeEach(() => {
  h.emails = [];
  h.db = makeSqlFakeDb({ roles: { 2: "admin" }, wsId: () => h.wsId });
  rows("workspaces").push({ id: 2, name: "LSI Media" });
  rows("workspace_settings").push({ id: 1, workspaceId: 2, notifyPolicy: null, stageMoveAutopilotMode: "off" });
  rows("users").push({ id: 1, name: "Sam Rep", email: "sam@lsi.example" });
  rows("sending_accounts").push({ id: 11, workspaceId: 2, name: "Sam", fromEmail: "sam@lsi.example", enabled: true });
  rows("contacts").push({ id: 40, workspaceId: 2, firstName: "Pat", lastName: "Pike", email: "pat@pike.example", accountId: null });
  rows("accounts").push(
    { id: 60, workspaceId: 2, name: "Oak Trust", domain: "oak.example", normalizedDomain: "oak.example" },
    { id: 61, workspaceId: 2, name: "LSI Media", domain: "lsi.example", normalizedDomain: "lsi.example" });
  rows("prospect_queue").push({ id: 70, workspaceId: 2, campaignId: 9, email: "ann@elm.example", companyDomain: "elm.example" });
});

describe("the notification says what arrived", () => {
  it("a reply to our email is a reply; a person you know writing first is an email", async () => {
    expect(await mail({ fromEmail: "ann@elm.example", fromName: "Ann Elm", subject: "Re: Hello" })).toEqual(["Reply from Ann Elm | Re: Hello"]);
    expect(await mail({ fromEmail: "ann@elm.example", fromName: "Ann Elm", subject: "Automatic reply: Hello" })).toEqual(["Automatic reply from Ann Elm | Automatic reply: Hello"]);
    expect(await mail()).toEqual(["Email from Pat Pike | A question"]);
    expect(await mail({ subject: "" })).toEqual(["Email from Pat Pike | Can you call me?"]);
  });
  it("a new person at a company you know, or in a campaign, is known too", async () => {
    expect(await mail({ fromEmail: "lee@oak.example", fromName: "Lee Oak" })).toEqual(["Email from Lee Oak | A question"]);
    expect(await mail({ fromEmail: "bo@elm.example", fromName: "Bo Elm" })).toEqual(["Email from Bo Elm | A question"]);
  });
  it("a mass mailing, a no-reply address, a stranger and a teammate make none, and are still saved", async () => {
    expect(await mail({ bodyText: "", bodyHtml: NEWSLETTER })).toEqual([]);
    expect(await mail({ fromEmail: "partners-noreply@oak.example" })).toEqual([]);
    expect(await mail({ fromEmail: "kim@pitch.example", fromName: "Kim Pitch" })).toEqual([]);
    expect(await mail({ fromEmail: "sue@lsi.example", fromName: "Sue" })).toEqual([]);
    expect(rows("email_replies")).toHaveLength(4);
  });
  it("a reply to us rings even when it carries an unsubscribe link", async () => {
    // Even with no "Re:", which is what a mailing looks like.
    expect(await mail({ fromEmail: "ann@elm.example", fromName: "Ann Elm", subject: "Hello", bodyText: "", bodyHtml: NEWSLETTER })).toEqual(["Reply from Ann Elm | Hello"]);
  });
});

describe("each kind has its switch", () => {
  const policy = (p: any) => { rows("workspace_settings")[0].notifyPolicy = { ...defaultNotifyPolicy(), ...p }; };
  it("an admin can turn strangers on, and any kind off", async () => {
    policy({ emailFromOthers: { inApp: true, email: false }, emailFromKnown: { inApp: false, email: false } });
    expect(await mail({ fromEmail: "kim@pitch.example", fromName: "Kim Pitch" })).toEqual(["Email from Kim Pitch | A question"]);
    expect(await mail()).toEqual([]);
  });
  it("a policy saved before these existed gives them their own defaults", () => {
    const old = { mention: { inApp: true, email: true } };
    expect(["emailReply", "emailFromKnown", "emailFromOthers", "mention", "somethingNew"].map((k) => isInAppEnabled(old, k))).toEqual([true, true, false, true, true]);
  });
  it("no email is ever sent about an arriving email: it would arrive too, without end", async () => {
    const on = { inApp: true, email: true };
    policy({ emailReply: on, emailFromKnown: on, emailFromOthers: on });
    await mail(); await mail({ fromEmail: "kim@pitch.example" }); await mail({ fromEmail: "ann@elm.example" });
    await new Promise((r) => setTimeout(r, 20));
    expect(h.emails).toEqual([]);
    const bellOnly = NOTIFY_EVENTS.filter((e) => e.noEmail).map((e) => e.key);
    expect(bellOnly).toEqual(["emailReply", "emailFromKnown", "emailFromOthers"]);
    for (const k of bellOnly) expect(isEmailEnabled({ [k]: on }, k)).toBe(false);
  });
  it("a member sees which switches the workspace has off", async () => {
    rows("workspace_members").push({ id: 1, workspaceId: 2, userId: 1, role: "admin", notifPrefs: null, notifEmail: null });
    const p = await caller().team.getNotifPrefs();
    expect(p.allowed.emailFromOthers).toEqual({ inApp: false, email: false });
    expect(p.allowed.emailFromKnown).toEqual({ inApp: true, email: false });
    const page = readFileSync(join(__dirname, "../client/src/pages/usip/NotificationPrefs.tsx"), "utf8");
    expect(page).toContain('disabled={!allowed(key, "inApp")}');
    expect(page).toContain('disabled={!allowed(key, "email")}');
  });
});

describe("what is a mass mailing", () => {
  const html = (bodyHtml: string, over = {}) => isMailing({ subject: "News", inReplyTo: "", bodyText: "", bodyHtml, ...over });
  it("one with a link to stop it, by its words or its address, or the footer's own phrases", () => {
    expect(html(NEWSLETTER)).toBe(true);
    expect(html(`<a class="x" href="https://e.example/optout?x=1">click</a>`)).toBe(true);
    expect(html(`<a href="https://e.example/1"><span>Manage your <b>preferences</b></span></a>`)).toBe(true);
    expect(html(`<p>Visit our <a href="https://e.example/2">email preference</a> center to unsubscribe</p>`)).toBe(true);
    for (const footer of [
      "You are receiving this email because you signed up.",
      "This email was sent to members of Partner Questions.",
      "To change or turn off Partner Community emails, log in.",
      "If you no longer wish to receive these, tell us.",
      "If you don't want to receive marketing emails, tell us.",
      "You have received this email as a member of Oak.",
      "Trouble reading this? View this email in your browser.",
      "Update your email preferences or leave the list.",
      "Oak Trust | Email preferences | Privacy",
    ]) expect([footer, isMailing({ subject: "News", bodyText: `Tips.\n\n${footer}` })]).toEqual([footer, true]);
  });
  it("not a person asking to be taken off, nor any answer or forward", () => {
    for (const words of [
      "Please unsubscribe me from your list.",
      "I no longer wish to receive your emails.",
      "This email was sent to the wrong person, I think.",
      "Can you turn off the lights? I will send two emails.",
      "If you don't want to meet, tell me.",
      "The proposal won't load. Can I open it in a browser?",
      "We need to change our subscription to the yearly plan.",
      "How do I turn off the reminder emails?",
      "Are you receiving this email? My last one bounced.",
      "If you don't want to receive the invoice by post, say so.",
      "What are your communication preferences, phone or email?",
    ]) expect([words, isMailing({ subject: "Your emails", bodyText: words })]).toEqual([words, false]);
    expect(html(`<p>Please unsubscribe me.</p><a href="https://pike.example">Pike Ltd</a>`)).toBe(false);
    expect(html(NEWSLETTER, { subject: "Re: News" })).toBe(false);
    expect(html(NEWSLETTER, { subject: "Fwd: News" })).toBe(false);
    for (const subject of ["[EXTERNAL] Re: News", "[Ticket 12] RE: News", "EXT: RE : News"]) expect([subject, html(NEWSLETTER, { subject })]).toEqual([subject, false]);
    expect(html(NEWSLETTER, { subject: "[Weekly] News: reply today" })).toBe(true);
    expect(html(`<p>Is this right?</p><a href="https://pike.example/manage-subscription">our plan</a>`)).toBe(false);
    expect(html(NEWSLETTER, { inReplyTo: "<1@x>" })).toBe(false);
    expect(html(`<p>Our settings page has a <a href="https://pike.example/plan">plan</a>.</p>`)).toBe(false);
  });
  it("not a calendar's email: a person pressed the button, whatever its footer says", () => {
    const footer = "You are receiving this email because you are the event organizer. Invitation from Google Calendar.";
    for (const subject of ["Accepted: Intro call", "Declined: Intro call", "Tentatively accepted: Intro call", "New Time Proposed: Intro call", "Invitation: Intro call @ Tue", "Updated invitation: Intro call", "Canceled event: Intro call"]) {
      expect([subject, isMailing({ subject, bodyText: footer })]).toEqual([subject, false]);
    }
    expect(isMailing({ subject: "Invitation: our spring gala", bodyText: "", bodyHtml: NEWSLETTER })).toBe(true);
  });
  it("stays quick on HTML made to be slow", () => {
    const t = performance.now();
    for (const bad of ["<a ", "<a href=", "<a x><", "<a x>unsub"]) html(bad.repeat(Math.ceil(64_000 / bad.length)));
    expect(performance.now() - t).toBeLessThan(4000);
  });
  it("an address nobody reads, wherever the words stand; a shared mailbox is not one", () => {
    for (const a of ["noreply@x.example", "partners-noreply@x.example", "x.do-not-reply@x.example", "no-reply+7@x.example", "MicrosoftExchange329e71ec@x.example", "mailer-daemon@x.example", "no.reply@x.example", "no_reply@x.example", "do_not_reply@x.example"]) {
      expect([a, isNoReplyAddress(a), isAutomatedAddress(a)]).toEqual([a, true, true]);
    }
    for (const a of ["info@x.example", "team@x.example"]) expect([a, isNoReplyAddress(a), isAutomatedAddress(a)]).toEqual([a, false, true]);
    for (const a of ["norma.reply@x.example", "pat@noreply.example", "alertson@x.example"]) expect([a, isAutomatedAddress(a)]).toEqual([a, false]);
  });
});

describe("a mass mailing is not contact with the deal", () => {
  const deals = () => {
    rows("opportunities").push({ id: 80, workspaceId: 2, name: "Pike deal", stage: "discovery", accountId: 60, lastActivityAt: null }, { id: 81, workspaceId: 2, name: "Pat deal", stage: "discovery", accountId: null, lastActivityAt: null });
    rows("opportunity_contact_roles").push({ id: 1, workspaceId: 2, opportunityId: 81, contactId: 40 });
  };
  const touched = () => [rows("opportunities").map((o) => o.lastActivityAt != null), rows("activities").map((a) => a.relatedType)];
  it("a newsletter goes on the person's or company's own timeline only", async () => {
    deals();
    await mail({ bodyText: "", bodyHtml: NEWSLETTER });
    await mail({ fromEmail: "digest@oak.example", bodyText: "", bodyHtml: NEWSLETTER });
    expect(touched()).toEqual([[false, false], ["contact", "account"]]);
  });
  it("a person's email goes on the deal too", async () => {
    deals();
    await mail();
    await mail({ fromEmail: "lee@oak.example" });
    expect(touched()).toEqual([[true, true], ["contact", "opportunity", "account", "opportunity"]]);
  });
});

describe("Waiting on you lists people", () => {
  const HOUR = 3600_000;
  const stored = (hoursAgo: number, over: Record<string, unknown>) => rows("email_replies").push({
    id: 500 + rows("email_replies").length, workspaceId: 2, sendingAccountId: 11, userId: 1, fromEmail: "pat@pike.example", fromName: "Pat Pike", subject: "A question",
    bodyText: "Can you call me?", bodyHtml: "", messageId: `<${++n}@x>`, inReplyTo: "", contactId: 40, accountId: null, replyClass: null, handledAt: null, copyOf: null,
    receivedAt: new Date(Date.now() - hoursAgo * HOUR), ...over,
  });
  const listed = async () => (await waitingOnYou(h.db, 2, { userId: 1 })).map((r) => [r.fromEmail, r.preview]);
  it("a mailing is left out, and the person's own email before it still shows, newest first", async () => {
    stored(1, { subject: "Our news", bodyText: "", bodyHtml: NEWSLETTER });
    stored(2, { subject: "More news", bodyText: "", bodyHtml: NEWSLETTER });
    stored(3, {});
    stored(4, { fromEmail: "lee@oak.example", contactId: null, accountId: 60, bodyText: "", bodyHtml: "<p>See you <b>Friday</b></p>" });
    stored(1, { fromEmail: "digest@oak.example", contactId: null, accountId: 60, bodyText: "", bodyHtml: NEWSLETTER });
    expect(await listed()).toEqual([["pat@pike.example", "Can you call me?"], ["lee@oak.example", "See you Friday"]]);
  });
  it("someone who declined is waiting; an acceptance is not, and hides no question asked before it", async () => {
    stored(1, { subject: "Accepted: Intro call", bodyText: "Pat has accepted" });
    stored(3, { fromEmail: "lee@oak.example", contactId: null, accountId: 60, subject: "Declined: Intro call", bodyText: "Lee has declined" });
    expect(await listed()).toEqual([["lee@oak.example", "Lee has declined"]]);
    stored(2, { subject: "A question about the contract" });
    expect((await listed())[0]).toEqual(["pat@pike.example", "Can you call me?"]);
  });
  describe("an answer from Outlook or Gmail itself", () => {
    const sent = (hoursAgo: number, over: Record<string, unknown> = {}) => rows("unipile_emails_cache").push({
      id: 900 + rows("unipile_emails_cache").length, workspaceId: 2, unipileAccountId: "acc1", subject: "Re: A question", role: "sent", lastEvent: "mail_sent",
      toJson: [{ identifier: "Pat@Pike.example" }], ccJson: null, emailDate: new Date(Date.now() - hoursAgo * HOUR), ...over,
    });
    beforeEach(() => { rows("unipile_accounts").push({ id: 1, workspaceId: 2, userId: 1, unipileAccountId: "acc1" }, { id: 2, workspaceId: 4, userId: 9, unipileAccountId: "acc9" }); stored(5, {}); });
    it("takes them off the list, sent to them or copying them in, moved to a folder since or not", async () => {
      expect(await listed()).toHaveLength(1);
      sent(4);
      expect(await listed()).toEqual([]);
      rows("unipile_emails_cache").length = 0;
      sent(4, { toJson: [{ identifier: "ann@elm.example" }], ccJson: [{ identifier: "pat@pike.example" }], role: "archive" });
      expect(await listed()).toEqual([]);
      rows("unipile_emails_cache").length = 0;
      sent(4, { lastEvent: "mail_moved" });
      expect(await listed()).toEqual([]);
    });
    it("but not an email sent before theirs, to someone else, by an away message, by them, or in another workspace", async () => {
      sent(6);
      sent(4, { toJson: [{ identifier: "ann@elm.example" }] });
      sent(4, { subject: "Automatic reply: A question" });
      sent(4, { role: "inbox", lastEvent: "mail_received" });
      sent(4, { workspaceId: 4, unipileAccountId: "acc9" });
      sent(4, { toJson: "nonsense", ccJson: [null, {}] });
      expect(await listed()).toHaveLength(1);
    });
  });
  it("Done on an answer closes its conversation through an [EXTERNAL] tag too", async () => {
    stored(1, { subject: "RE : [EXTERNAL] Re: Pricing", handledAt: new Date() });
    stored(2, { subject: "Pricing" });
    expect(await listed()).toEqual([]);
  });
});
