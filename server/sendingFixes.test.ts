/**
 * The seven sending fixes of the 2026-12-12 sweep (items 13, 21, 22, 23, 25,
 * 34 and 35), approved by the owner on 2026-12-13. The mail server and
 * LinkedIn are faked; the adapter, the pool, the routers and the jobs are the
 * real ones, on the SQL fake.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "s".repeat(64);
  return {
    db: null as any,
    /** What a mail server says: an error for a mailbox's username or for a recipient, or nothing. */
    refuses: {} as Record<string, Error | undefined>,
    tried: [] as string[],
    mail: [] as { user: string; to: string; subject: string; html: string }[],
    inWindow: true,
    invites: [] as { accountId: string; providerId: string }[],
    inviteFails: [] as string[],
    blocked: [] as string[],
  };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./sendLimits", async (a) => ({
  ...(await a<typeof import("./sendLimits")>()),
  assertSendAllowed: async () => {},
  accountsSentToday: async (_ws: number, ids: number[]) =>
    new Map(ids.map((id) => [id, (h.db.rowsOf("email_log") as any[]).filter((r) => r.sendingAccountId === id && r.status === "sent").length])),
}));
vi.mock("./mergeVars", async (a) => ({ ...(await a<typeof import("./mergeVars")>()), resolveBookingUrl: async () => "" }));
vi.mock("./services/sendWindow", async (a) => ({ ...(await a<typeof import("./services/sendWindow")>()), inSendWindow: async () => h.inWindow }));
vi.mock("./_core/llm", async (a) => ({ ...(await a<typeof import("./_core/llm")>()), invokeLLM: async () => ({ choices: [{ message: { content: "Hello, let's connect." } }] }) }));
vi.mock("nodemailer", () => ({
  default: {
    createTransport: (o: any) => ({
      verify: async () => true,
      sendMail: async (m: any) => {
        h.tried.push(o.auth.user);
        const no = h.refuses[o.auth.user] ?? h.refuses[m.to];
        if (no) throw no;
        h.mail.push({ user: o.auth.user, to: m.to, subject: m.subject, html: m.html });
        return { messageId: `<${h.mail.length}@x.example>` };
      },
    }),
  },
}));
vi.mock("./services/linkedin/activityGate", async (a) => ({
  ...(await a<typeof import("./services/linkedin/activityGate")>()),
  // The gap the limits ask for: once an account has acted it may not again this run.
  checkLinkedInAction: async (i: any) => ({ allowed: !h.blocked.includes(i.unipileAccountId), reason: null, message: "gate" }),
  recordLinkedInAction: async (i: any) => { h.blocked.push(i.unipileAccountId); },
}));
vi.mock("./lib/unipile", async (a) => ({
  ...(await a<typeof import("./lib/unipile")>()),
  sendLinkedInInvitation: async (m: any) => { if (h.inviteFails.includes(m.providerId)) throw new Error("no such profile"); h.invites.push(m); return {}; },
  listUserPosts: async () => ({ items: [] }),
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { registerEmailTrackingRoutes } from "./emailTracking";
import { choosePoolAccount, sendCampaignEmailViaPool, sendSystemEmail } from "./emailDelivery";
import { isMailboxResting, LOGIN_REST_MS, mailboxFaultOf, resetMailboxRests, SERVER_REST_MS } from "./services/mailboxHealth";
import { mailboxForPerson } from "./services/mailboxChoice";
import { proposalSender } from "./services/meetingProposalEmail";
import { expiryCountdown, runProposalExpiryReminders } from "./services/proposalExpiryReminder";
import { runSocialAutopilotInvitesForWorkspace } from "./services/socialAutopilot";
import { notifyIfEnabled } from "./services/policyNotify";
import { emailSavedReport } from "./services/reportScheduler";
import { _clearWorkspaceTimezoneCache } from "./services/workspaceTimezone";
import { AccountCreateInput } from "./routers/sendingAccounts";
import { deliverEmailDraft } from "./routers/sequences";
import { readableMentions } from "@shared/mentions";

const WS = 2, OTHER = 4, ME = 1, PAL = 3;
const NY = "America/New_York";
const DAY = 86_400_000, HOUR = 3_600_000;
/** Tuesday 2026-12-15, 10:00 in New York. */
const T0 = new Date("2026-12-15T15:00:00Z");
const read = (p: string) => readFileSync(join(__dirname, "..", p), "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];
const row = (t: string, id: number) => rows(t).find((r) => r.id === id);
const caller = (userId = ME) => appRouter.createCaller({
  user: rows("users").find((u) => u.id === userId),
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) }, socket: { remoteAddress: "127.0.0.1" } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const smtpError = (over: Record<string, unknown>, message = "refused") => Object.assign(new Error(message), over);
const badLogin = () => smtpError({ code: "EAUTH", command: "AUTH PLAIN", responseCode: 535 }, "535 5.7.8 Username and Password not accepted");

function mailbox(id: number, over: Record<string, unknown> = {}) {
  rows("sending_accounts").push({
    id, workspaceId: WS, name: `Box ${id}`, provider: "generic_smtp", fromEmail: `box${id}@lsi.example`, fromName: `Box ${id}`, replyTo: null,
    smtpHost: "smtp.lsi.example", smtpPort: 587, smtpSecure: false, smtpUsername: `box${id}`, smtpPassword: "plain-test-value",
    enabled: true, isDefault: false, unipileAccountId: null, connectionStatus: "connected", lastTestedAt: null, lastTestError: null,
    dailySendLimit: 50, hourlySendLimit: 6, sendingLimitsCompleted: false, signature: null, optOutEnabled: null, optOutMessage: null, createdAt: new Date(), ...over,
  });
}
const linkTo = (id: number, userId: number, workspaceId = WS) =>
  rows("unipile_accounts").push({ id, workspaceId, userId, unipileAccountId: `uni-${id}`, provider: "OUTLOOK", status: "OK" });
/** A mailbox a person signed in to themselves. */
function personal(id: number, userId: number) {
  mailbox(id, { unipileAccountId: `uni-${id}` });
  linkTo(id, userId);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  h.db = makeSqlFakeDb({ realMembers: true });
  Object.assign(h, { refuses: {}, tried: [], mail: [], inWindow: true, invites: [], inviteFails: [], blocked: [] });
  resetMailboxRests();
  _clearWorkspaceTimezoneCache();
  for (const id of [WS, OTHER]) rows("workspaces").push({ id, name: id === WS ? "LSI <Media>" : "Other", slug: `w${id}`, ownerUserId: ME, archivedAt: null, plan: "trial" });
  const user = (id: number, name: string) => ({ id, openId: `u${id}`, name, email: `u${id}@x.example`, emailSignature: null, loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() });
  rows("users").push(user(ME, "Me"), user(PAL, "Pal"));
  const member = (id: number, userId: number, role: string) => ({ id, workspaceId: WS, userId, role, deactivatedAt: null, inviteToken: null, lastActiveAt: new Date(), notifEmail: null, notifPrefs: null });
  rows("workspace_members").push(member(1, ME, "admin"), member(2, PAL, "rep"));
  rows("workspace_settings").push({ workspaceId: WS, timezone: NY, outboundPaused: false, socialAutopilotMode: "auto", socialAutopilotDailyCap: 20, notifyPolicy: null, systemSenderAccountId: null });
  rows("contacts").push({ id: 8, workspaceId: WS, firstName: "Ann", lastName: "Lee", email: "ann@acme.example", linkedinUrl: null, companyDomain: "acme.example", personProspectId: null, emailVerificationStatus: "valid", accountId: null });
  rows("leads").push({ id: 70, workspaceId: WS, firstName: "Ann", lastName: "Lee", email: "ann@acme.example", title: "VP", company: "Acme", ownerUserId: ME, status: "new", customFields: {} });
});
afterEach(() => { vi.useRealTimers(); _clearWorkspaceTimezoneCache(); });

describe("21: a mailbox that can't sign in can't hold up campaign email", () => {
  const send = (to = "ann@acme.example") => sendCampaignEmailViaPool(WS, { to, subject: "Hi from {{senderName}}", html: "<p>Hi</p>", text: "Hi" });

  it("tells a mailbox's fault from a refused recipient and from an email that may have gone", () => {
    expect(mailboxFaultOf(badLogin())).toBe("login");
    expect(mailboxFaultOf(new Error("SMTP not configured"))).toBe("login");
    expect(mailboxFaultOf(new Error("Unipile POST /emails → 401: {}"))).toBe("login");
    expect(mailboxFaultOf(smtpError({ code: "ECONNECTION", command: "CONN" }))).toBe("server");
    expect(mailboxFaultOf(smtpError({ code: "EENVELOPE", command: "MAIL FROM", responseCode: 550 }))).toBe("server");
    expect(mailboxFaultOf(smtpError({ code: "EENVELOPE", command: "MAIL FROM", responseCode: 552 }))).toBeNull();
    expect(mailboxFaultOf(smtpError({ code: "EENVELOPE", command: "RCPT TO", responseCode: 550 }))).toBeNull();
    expect(mailboxFaultOf(smtpError({ code: "ETIMEDOUT", command: "DATA" }))).toBeNull();
    expect(mailboxFaultOf(new Error("Unipile POST /emails → 500: {}"))).toBeNull();
    expect(mailboxFaultOf(null)).toBeNull();
  });

  it("the email goes from the next mailbox, signed by it, and the broken one is marked, said once, and skipped", async () => {
    mailbox(5); mailbox(6);
    h.refuses.box5 = badLogin();
    expect(await send()).toMatchObject({ ok: true, accountId: 6, fromEmail: "box6@lsi.example" });
    expect(h.mail).toMatchObject([{ user: "box6", subject: "Hi from Box 6" }]);
    expect(row("sending_accounts", 5)).toMatchObject({ connectionStatus: "error", lastTestError: expect.stringContaining("not accepted") });
    expect(rows("notifications")).toMatchObject([{ userId: ME, workspaceId: WS, title: "box5@lsi.example can't sign in" }]);

    h.tried = [];
    await send("b@acme.example");
    await send("c@acme.example");
    expect(h.tried).toEqual(["box6", "box6"]);
    expect(rows("notifications")).toHaveLength(1);
  });

  it("it is tried again after an hour; still broken, nobody is told twice; working, it is connected again", async () => {
    mailbox(5); mailbox(6);
    h.refuses.box5 = badLogin();
    await send();
    vi.setSystemTime(new Date(T0.getTime() + LOGIN_REST_MS + 1000));
    h.tried = [];
    await send("b@acme.example");
    expect(h.tried).toEqual(["box5", "box6"]);
    expect(rows("notifications")).toHaveLength(1);
    h.refuses = {};
    vi.setSystemTime(new Date(T0.getTime() + 3 * LOGIN_REST_MS));
    expect(await send("c@acme.example")).toMatchObject({ ok: true, accountId: 5 });
    expect(row("sending_accounts", 5)).toMatchObject({ connectionStatus: "connected", lastTestError: null });
  });

  it("with every mailbox refused the email is held, not failed, and says why", async () => {
    mailbox(5); mailbox(6);
    h.refuses = { box5: badLogin(), box6: badLogin() };
    const first = await send();
    expect(first).toMatchObject({ ok: false, blocked: "hourly" });
    expect(first.reason).toMatch(/^No mailbox can sign in right now/);
    expect(await choosePoolAccount(WS)).toMatchObject({ kind: "blocked", blocked: "hourly" });
    expect(h.mail).toEqual([]);
  });

  it("three refusals end one email's tries", async () => {
    for (const id of [5, 6, 7, 8]) { mailbox(id); h.refuses[`box${id}`] = badLogin(); }
    const r = await send();
    expect(h.tried).toEqual(["box5", "box6", "box7"]);
    expect(r).toMatchObject({ ok: false, blocked: "hourly", reason: expect.stringContaining("box7@lsi.example") });
  });

  it("an unreachable server rests that mailbox ten minutes without marking it", async () => {
    mailbox(5); mailbox(6);
    h.refuses.box5 = smtpError({ code: "ECONNECTION", command: "CONN" });
    expect(await send()).toMatchObject({ ok: true, accountId: 6 });
    expect(row("sending_accounts", 5).connectionStatus).toBe("connected");
    expect(rows("notifications")).toEqual([]);
    expect(isMailboxResting(row("sending_accounts", 5))).toBe(true);
    expect(isMailboxResting(row("sending_accounts", 5), Date.now() + SERVER_REST_MS + 1)).toBe(false);
  });

  it("a refused recipient still fails at once, from one mailbox, and the mailbox stays in use", async () => {
    mailbox(5); mailbox(6);
    h.refuses.box5 = smtpError({ code: "EENVELOPE", command: "RCPT TO", responseCode: 550 }, "550 no such user");
    const r = await send();
    expect(r).toMatchObject({ ok: false, reason: "Pool send failed: 550 no such user" });
    expect(r.blocked).toBeUndefined();
    expect(h.tried).toEqual(["box5"]);
    expect(isMailboxResting(row("sending_accounts", 5))).toBe(false);
  });

  it("a sequence sending from a pool skips it too", async () => {
    mailbox(5); mailbox(6);
    rows("campaigns").push({ id: 1, workspaceId: WS, sequenceId: 9, status: "live", senderType: "pool", senderPoolId: 4, sendingAccountId: null });
    rows("sender_pool_members").push({ id: 1, poolId: 4, accountId: 5, position: 0 }, { id: 2, poolId: 4, accountId: 6, position: 1 });
    for (const id of [1, 2]) rows("email_drafts").push({ id, workspaceId: WS, sequenceId: 9, subject: "Hi", body: "Hello", toContactId: 8, toLeadId: null, toProspectId: null, toEmail: null, enrollmentId: null, status: "pending_review", createdByUserId: ME, sendingAccountId: null, sentAt: null, trackingToken: null });
    h.refuses.box5 = badLogin();
    await expect(deliverEmailDraft({ workspaceId: WS, userId: ME, draftId: 1 })).rejects.toThrow(/not accepted/);
    await deliverEmailDraft({ workspaceId: WS, userId: ME, draftId: 2 });
    expect(h.tried).toEqual(["box5", "box6"]);
  });

  it("an email that may have gone is never sent again from another mailbox", async () => {
    mailbox(5); mailbox(6);
    h.refuses.box5 = smtpError({ code: "ETIMEDOUT", command: "DATA" }, "timed out");
    expect(await send()).toMatchObject({ ok: false, reason: "Send state unknown: timed out" });
    expect(h.tried).toEqual(["box5"]);
  });
});

describe("22: an email to a contact or a lead leaves from the right mailbox", () => {
  const toContact = (over: Record<string, unknown> = {}) => caller().contacts.sendAdHocEmail({ contactIds: [8], subject: "Hi", body: "Hello", ...over } as any);
  const toLead = (over: Record<string, unknown> = {}) => caller().leads.sendAdHocEmail({ leadId: 70, subject: "Hi", body: "Hello", ...over } as any);
  const from = () => h.mail.map((m) => m.user);

  it("never one that is switched off: the next one on is used, and with none on it is refused in words", async () => {
    mailbox(5, { enabled: false }); mailbox(6);
    await toContact(); await toLead();
    expect(from()).toEqual(["box6", "box6"]);
    row("sending_accounts", 6).enabled = false;
    await expect(toContact()).rejects.toThrow(/every mailbox in this workspace is switched off/);
    await expect(toLead()).rejects.toThrow(/every mailbox in this workspace is switched off/);
    await expect(toContact({ fromAccountId: 5 })).rejects.toThrow(/box5@lsi\.example is switched off/);
    expect(h.mail).toHaveLength(2);
  });

  it("never a colleague's own mailbox, even when it is the only one or is asked for", async () => {
    mailbox(5, { unipileAccountId: "uni-5" }); linkTo(5, PAL);
    await expect(toContact()).rejects.toThrow(/No sending account available/);
    await expect(toLead({ fromAccountId: 5 })).rejects.toThrow(/a colleague's own mailbox/);
    mailbox(6);
    await toContact(); await toLead();
    expect(from()).toEqual(["box6", "box6"]);
  });

  it("a mailbox of another workspace is not found", async () => {
    mailbox(5); mailbox(9, { workspaceId: OTHER });
    await expect(toContact({ fromAccountId: 9 })).rejects.toThrow(/not found in this workspace/);
    expect(h.mail).toEqual([]);
  });

  it("bulk to leads follows the same rule, one result per lead", async () => {
    mailbox(5, { enabled: false });
    const r = await caller().leads.sendAdHocEmailBulk({ leadIds: [70], subject: "Hi", body: "Hello" } as any);
    expect(r).toMatchObject({ sent: 0, failed: 1 });
    expect(r.results[0].error).toMatch(/switched off/);
  });

  it("a proposal may go from the sender's own mailbox, not from a colleague's", async () => {
    mailbox(5); personal(7, ME);
    rows("proposals").push({ id: 1, workspaceId: WS, title: "Site", clientName: "Ann", clientEmail: "ann@acme.example", status: "draft", shareToken: "tok", expiresAt: null });
    const from7 = (as: number) => caller(as).proposals.sendToClient({ id: 1, origin: "https://app.example", sendingAccountId: 7 } as any).then(() => "sent", (e: Error) => e.message);
    expect(await from7(PAL)).toMatch(/disabled or no longer in this workspace/);
    // Mine is taken; the personal mailbox's own transport isn't available in a test.
    expect(await from7(ME)).not.toMatch(/disabled or no longer in this workspace/);
  });

  it("the person's own mailbox comes first, unless it is off or was connected in another workspace", async () => {
    mailbox(5); personal(6, PAL); personal(7, ME);
    const pick = async (userId: number | null) => (await proposalSender(WS, userId))?.id;
    expect([await pick(ME), await pick(PAL), await pick(null)]).toEqual([7, 6, 5]);
    // What contact and lead emails ask.
    const mine = async (userId: number) => (await mailboxForPerson(h.db, { workspaceId: WS, userId })).id;
    expect([await mine(ME), await mine(PAL)]).toEqual([7, 6]);
    row("sending_accounts", 7).enabled = false;
    expect(await pick(ME)).toBe(5);
    row("sending_accounts", 7).enabled = true;
    row("unipile_accounts", 7).workspaceId = OTHER;
    expect(await pick(ME)).toBe(5);
  });
});

describe("23: Set as default works, and the controls that did nothing are gone", () => {
  it("the default sends what nobody sends from their own; a broken default steps aside", async () => {
    mailbox(5); mailbox(6); personal(7, PAL);
    await caller().sendingAccounts.setDefault({ id: 6 });
    expect(rows("sending_accounts").filter((a) => a.isDefault).map((a) => a.id)).toEqual([6]);
    await caller().contacts.sendAdHocEmail({ contactIds: [8], subject: "Hi", body: "Hello" } as any);
    expect(h.mail.map((m) => m.user)).toEqual(["box6"]);
    // The proposal picker's first entry is what "Auto" uses; a colleague's is not on it.
    expect((await caller().proposals.listSendingAccounts()).map((a: any) => a.id)).toEqual([6, 5]);
    expect((await caller(PAL).proposals.listSendingAccounts()).map((a: any) => a.id)).toEqual([6, 5, 7]);
    Object.assign(row("sending_accounts", 6), { connectionStatus: "error", lastTestedAt: new Date() });
    expect((await proposalSender(WS, null))?.id).toBe(5);
  });

  it("an id that isn't a workspace mailbox here changes nothing", async () => {
    mailbox(5, { isDefault: true }); personal(7, PAL); mailbox(9, { workspaceId: OTHER });
    for (const id of [7, 9, 404]) await expect(caller().sendingAccounts.setDefault({ id })).rejects.toThrow(/not in this workspace/);
    expect(row("sending_accounts", 5).isDefault).toBe(true);
  });

  it("the delay, the rotation and the weights are not asked for, sent or saved", async () => {
    expect(Object.keys(AccountCreateInput.shape)).not.toContain("delaySeconds");
    mailbox(5); mailbox(6);
    await caller().senderPools.create({ name: "P", members: [{ accountId: 5, weight: 9 }, { accountId: 6 }], rotationStrategy: "random" } as any);
    expect(rows("sender_pools")[0]).toMatchObject({ name: "P" });
    expect(rows("sender_pools")[0].rotationStrategy).not.toBe("random");
    expect(rows("sender_pool_members").map((m) => m.accountId)).toEqual([5, 6]);
    expect(rows("sender_pool_members").map((m) => m.weight)).not.toContain(9);
    const screens = [
      "client/src/pages/usip/SenderPools.tsx", "client/src/pages/usip/Deliverability.tsx", "client/src/pages/usip/SendingAccounts.tsx",
      "client/src/components/usip/EntityPicker.tsx", "client/src/components/usip/settings/GuidedMailboxSetup.tsx", "client/public/mailbox-import-sample.csv",
      "server/routers/sendingAccounts.ts", "server/seedHelpContent.ts",
    ];
    for (const f of screens) expect(read(f), f).not.toMatch(/delaySeconds|delay between emails|Delay Seconds|round.robin|weighted, or random|"weighted"/i);
    expect(read("client/src/pages/usip/SenderPools.tsx")).toContain("has sent the least today");
  });
});

describe("13: a client is reminded before their proposal expires", () => {
  const endOf = (day: string) => new Date(`${day}T23:59:59.999-05:00`);
  const proposal = (id: number, over: Record<string, unknown> = {}) => rows("proposals").push({
    id, workspaceId: WS, title: "Site <b>refresh</b>", clientName: "Ann & Co", clientEmail: "ann@acme.example", status: "sent", shareToken: "tok",
    sentAt: new Date(T0.getTime() - 5 * DAY), emailOpenedAt: new Date(T0.getTime() - 4 * DAY), expiresAt: endOf("2026-12-16"), ...over,
  });
  const logged = () => rows("activities").map((a) => a.subject);
  async function dailyJob() {
    const routes: Record<string, any> = {};
    registerEmailTrackingRoutes({ get: () => {}, post: (p: string, ...fns: any[]) => { routes[p] = fns[fns.length - 1]; }, use: () => {} } as any);
    let body: any;
    const res: any = { json: (b: any) => { body = b; return res; }, status: () => res };
    // The secret the app's own scheduler sends (scheduledTaskAuth.ts).
    const headers: Record<string, string> = { "x-scheduled-secret": (await import("./scheduledTaskAuth")).scheduledSecret() };
    await routes["/api/scheduled/proposal-followup"]({ headers, get: (k: string) => headers[k.toLowerCase()] }, res);
    return body;
  }

  it("greets the person the proposal is for (2027-01-01)", async () => {
    mailbox(5);
    rows("contacts").push({ id: 61, workspaceId: WS, firstName: "Ann", lastName: "Reed", email: "ann@acme.example" });
    proposal(1, { contactId: 61 });
    expect(await runProposalExpiryReminders()).toBe(1);
    expect(h.mail[0].html).toContain("Hi Ann,");
  });

  it("once a workspace day, from a shared mailbox, with the client's values escaped", async () => {
    personal(4, PAL); mailbox(5);
    proposal(1);
    expect(await runProposalExpiryReminders()).toBe(1);
    expect(h.mail).toMatchObject([{ user: "box5", to: "ann@acme.example", subject: 'Reminder: "Site <b>refresh</b>" proposal expires tomorrow' }]);
    expect(h.mail[0].html).toContain("Site &lt;b&gt;refresh&lt;/b&gt;");
    expect(h.mail[0].html).toContain("Hi Ann &amp; Co,");
    expect(h.mail[0].html).toContain("LSI &lt;Media&gt;");
    expect(h.mail[0].html).toContain("December 16, 2026");
    expect(rows("email_log")).toMatchObject([{ source: "proposal", status: "sent" }]);
    expect(logged()).toEqual(["Expiry reminder email sent"]);
    expect(rows("notifications")).toMatchObject([{ userId: ME, title: expect.stringContaining("expiring tomorrow") }]);
    vi.setSystemTime(new Date(T0.getTime() + HOUR));
    expect(await runProposalExpiryReminders()).toBe(0);
    // The evening of the same New York day is already the next day in UTC.
    vi.setSystemTime(new Date("2026-12-16T02:00:00Z"));
    expect(await runProposalExpiryReminders()).toBe(0);
    vi.setSystemTime(new Date(T0.getTime() + DAY));
    expect(await runProposalExpiryReminders()).toBe(1);
    expect(h.mail[1].subject).toContain("expires today");
  });

  it("only for a proposal out with a client and near its date, and only in the send window", async () => {
    mailbox(5);
    proposal(1, { status: "accepted" }); proposal(2, { status: "draft" }); proposal(3, { expiresAt: new Date(T0.getTime() + 3 * DAY) });
    proposal(4, { expiresAt: new Date(T0.getTime() - HOUR) }); proposal(5, { clientEmail: null }); proposal(6, { shareToken: null });
    expect(await runProposalExpiryReminders()).toBe(0);
    proposal(7);
    h.inWindow = false;
    expect(await runProposalExpiryReminders()).toBe(0);
    expect(logged()).toEqual([]);
    h.inWindow = true;
    expect(await runProposalExpiryReminders()).toBe(1);
  });

  it("one that fails is not logged as sent: it is said once and tried every hour until it goes", async () => {
    mailbox(5);
    h.refuses.box5 = smtpError({ code: "EENVELOPE", command: "RCPT TO", responseCode: 450 }, "mailbox busy");
    proposal(1);
    for (const at of [0, HOUR]) {
      vi.setSystemTime(new Date(T0.getTime() + at));
      expect(await runProposalExpiryReminders()).toBe(0);
    }
    expect(h.tried).toHaveLength(2);
    expect(logged()).toEqual(["Expiry reminder not sent"]);
    expect(rows("notifications")).toMatchObject([{ body: expect.stringContaining("was not sent: mailbox busy") }]);
    h.refuses = {};
    vi.setSystemTime(new Date(T0.getTime() + 2 * HOUR));
    expect(await runProposalExpiryReminders()).toBe(1);
    expect(logged()).toEqual(["Expiry reminder not sent", "Expiry reminder email sent"]);
  });

  it("one that may have gone is not repeated that day", async () => {
    mailbox(5);
    h.refuses.box5 = smtpError({ code: "ETIMEDOUT", command: "DATA" }, "timed out");
    proposal(1);
    await runProposalExpiryReminders();
    h.refuses = {};
    vi.setSystemTime(new Date(T0.getTime() + HOUR));
    expect(await runProposalExpiryReminders()).toBe(0);
    expect(logged()).toEqual(["Expiry reminder may not have arrived"]);
    expect(h.tried).toHaveLength(1);
  });

  it("goes from the next mailbox when one can't sign in, but tries a refused address only once", async () => {
    mailbox(5); mailbox(6);
    h.refuses.box5 = badLogin();
    proposal(1);
    expect(await runProposalExpiryReminders()).toBe(1);
    expect(h.mail.map((m) => m.user)).toEqual(["box6"]);
    h.tried = [];
    h.refuses = { box6: smtpError({ code: "EENVELOPE", command: "RCPT TO", responseCode: 550 }, "no such user") };
    proposal(2);
    expect(await runProposalExpiryReminders()).toBe(0);
    expect(h.tried).toEqual(["box6"]);
  });

  it("not to someone on a stop list, and with no mailbox and no email settings it says so", async () => {
    proposal(1);
    expect(await runProposalExpiryReminders()).toBe(0);
    expect(rows("notifications")[0].body).toContain("was not sent: No SMTP config found");
    mailbox(5);
    rows("email_suppressions").push({ id: 1, workspaceId: WS, email: "ann@acme.example", reason: "unsubscribe", createdAt: new Date() });
    expect(await runProposalExpiryReminders()).toBe(0);
    expect(h.mail).toEqual([]);
  });

  it("counts days on the workspace's calendar", () => {
    const now = new Date("2026-12-16T03:30:00Z"); // 22:30 on the 15th in New York
    expect(expiryCountdown(endOf("2026-12-15"), NY, now)).toBe("today");
    expect(expiryCountdown(endOf("2026-12-16"), NY, now)).toBe("tomorrow");
    expect(expiryCountdown(endOf("2026-12-17"), NY, now)).toBe("in 2 days");
  });

  it("the daily job expires a proposal and chases an extension with nothing sitting unopened", async () => {
    proposal(1, { expiresAt: new Date(T0.getTime() - HOUR) });
    proposal(2, { expiresAt: new Date(T0.getTime() + 9 * DAY) });
    proposal(3, { status: "accepted", expiresAt: null });
    for (const relatedId of [2, 3]) rows("activities").push({ id: 50 + relatedId, workspaceId: WS, type: "system", relatedType: "proposal", relatedId, subject: "Extension requested", body: null, occurredAt: new Date(T0.getTime() - 4 * DAY) });
    expect(await dailyJob()).toMatchObject({ ok: true, processed: 0, autoExpired: 1, slaNotifsent: 1, slaTasksCreated: 1 });
    expect(row("proposals", 1).status).toBe("not_accepted");
    expect(row("proposals", 2).status).toBe("sent");
    expect(rows("notifications")).toMatchObject([{ title: "Extension request overdue" }]);
    expect(rows("tasks")).toMatchObject([{ relatedId: 2 }]); // the accepted one needs no more time
    expect(await dailyJob()).toMatchObject({ autoExpired: 0, slaNotifsent: 0, slaTasksCreated: 0 });
  });

  it("a proposal accepted while the job runs stays accepted", async () => {
    let raced = false;
    h.db = makeSqlFakeDb({ realMembers: true, beforeUpdate: (t) => { if (t === "proposals" && !raced) { raced = true; row("proposals", 1).status = "accepted"; } } });
    proposal(1, { expiresAt: new Date(T0.getTime() - HOUR) });
    expect(await dailyJob()).toMatchObject({ autoExpired: 0 });
    expect(raced).toBe(true);
    expect(row("proposals", 1).status).toBe("accepted");
    expect(logged()).toEqual([]);
  });

  it("the reminders run every hour", () => {
    const src = read("server/_core/index.ts");
    expect(src).toContain("setInterval(runExpiryReminders, 60 * 60 * 1000)");
    expect(src).toContain('guardOverlap("ProposalExpiryReminder", runProposalExpiryReminders)');
  });
});

describe("25: Social Autopilot reaches older leads, at the pace the limits allow", () => {
  const lead = (id: number, over: Record<string, unknown> = {}) => rows("leads").push({
    id, workspaceId: WS, firstName: `F${id}`, lastName: "L", email: null, title: "VP", company: "Acme", ownerUserId: null, status: "new",
    customFields: { linkedinUrl: `https://www.linkedin.com/in/p${id}` }, createdAt: new Date(), ...over,
  });
  const account = (id: string, userId: number | null) => rows("unipile_accounts").push({ id: rows("unipile_accounts").length + 1, workspaceId: WS, userId, unipileAccountId: id, provider: "LINKEDIN", status: "OK" });
  const invited = (id: number) => rows("unipile_invites").push({ id, workspaceId: WS, recipientProviderId: `p${id}`, unipileAccountId: "a1", status: "pending", sentAt: new Date(T0.getTime() - 9 * DAY) });
  const mode = (m: string) => { rows("workspace_settings")[0].socialAutopilotMode = m; };
  const suggestion = (id: number, relatedId: number, status: string) => rows("tasks").push({
    id, workspaceId: WS, relatedType: "lead", relatedId, type: "social_touch", source: "ai", title: `Send LinkedIn invite to N${relatedId}`, status, disposition: null, createdAt: new Date(T0.getTime() - 9 * DAY),
  });
  const run = () => runSocialAutopilotInvitesForWorkspace(WS);

  it("with every newer lead invited it goes on to the older ones, past the first page", async () => {
    account("a1", ME);
    for (let i = 100; i < 350; i++) { lead(i); if (i > 110) invited(i); }
    expect(await run()).toMatchObject({ sent: 1 });
    expect(h.invites).toMatchObject([{ accountId: "a1", providerId: "p110" }]);
  });

  it("one account at its limit leaves the others sending, and each sends once a run", async () => {
    account("a1", ME); account("a2", PAL);
    lead(101, { ownerUserId: PAL }); lead(102, { ownerUserId: PAL }); lead(103, { ownerUserId: ME });
    h.blocked = ["a1"];
    expect(await run()).toMatchObject({ sent: 1 });
    expect(h.invites).toMatchObject([{ accountId: "a2", providerId: "p102" }]);
    h.blocked = [];
    expect(await run()).toMatchObject({ sent: 2 });
    expect(h.invites.map((i) => [i.accountId, i.providerId])).toEqual([["a2", "p102"], ["a1", "p103"], ["a2", "p101"]]);
    h.blocked = ["a1", "a2"];
    expect(await run()).toEqual({ sent: 0, tasked: 0, skipped: 0 });
  });

  it("a profile LinkedIn refuses is left alone for a day, so it can't hold up the rest", async () => {
    account("a1", ME); lead(201); lead(202);
    h.inviteFails = ["p202"];
    expect(await run()).toMatchObject({ sent: 0, skipped: 1 });
    expect(await run()).toMatchObject({ sent: 1 });
    expect(h.invites.map((i) => i.providerId)).toEqual(["p201"]);
  });

  it("never past the day's cap", async () => {
    account("a1", ME); account("a2", PAL); lead(101, { ownerUserId: ME }); lead(102, { ownerUserId: PAL });
    for (let i = 1; i <= 19; i++) rows("unipile_invites").push({ id: i, workspaceId: WS, recipientProviderId: `x${i}`, unipileAccountId: "a1", status: "pending", sentAt: new Date(T0.getTime() - HOUR) });
    expect(await run()).toMatchObject({ sent: 1 });
  });

  it("the same person on two leads is invited once, and a closed suggestion is an answer", async () => {
    account("a1", ME);
    lead(101); lead(102, { customFields: { linkedinUrl: "https://www.linkedin.com/in/P101/" } }); lead(103); lead(104);
    suggestion(1, 103, "cancelled"); suggestion(2, 104, "open");
    for (let i = 0; i < 4; i++) { await run(); h.blocked = []; }
    // 104 was only suggested while on Approve; nobody has answered, so Autonomous may invite them.
    expect(h.invites.map((i) => i.providerId.toLowerCase())).toEqual(["p104", "p101"]);
  });

  it("on Approve it sends nothing, suggests a day's worth once, and never the same person again", async () => {
    mode("approval"); account("a1", ME);
    for (let i = 101; i <= 150; i++) lead(i);
    const fresh = () => { for (const t of rows("tasks")) t.createdAt ??= new Date(); };
    expect(await run()).toMatchObject({ sent: 0, tasked: 20 });
    fresh();
    expect(rows("tasks").map((t) => t.relatedId)).toEqual(Array.from({ length: 20 }, (_, i) => 150 - i));
    expect(await run()).toMatchObject({ tasked: 0 });
    for (const t of rows("tasks")) t.status = "cancelled";
    expect(await run()).toMatchObject({ tasked: 0 }); // closing them all is not a request for twenty more today
    vi.setSystemTime(new Date(T0.getTime() + DAY));
    expect(await run()).toMatchObject({ tasked: 20 });
    expect(new Set(rows("tasks").map((t) => t.relatedId)).size).toBe(40);
    expect(h.invites).toEqual([]);
  });

  it("on Approve nobody is suggested twice: not while their suggestion waits, nor from a second lead", async () => {
    mode("approval"); account("a1", ME);
    lead(101); lead(102); lead(103, { customFields: { linkedinUrl: "https://www.linkedin.com/in/P102/" } });
    suggestion(1, 101, "open");
    expect(await run()).toMatchObject({ tasked: 1 });
    expect(rows("tasks").map((t) => t.relatedId)).toEqual([101, 103]);
  });

  it("on Approve at most 80 wait at once", async () => {
    mode("approval"); account("a1", ME);
    for (let i = 1; i <= 75; i++) suggestion(i, 9000 + i, "open");
    for (let i = 101; i <= 150; i++) lead(i);
    expect(await run()).toMatchObject({ tasked: 5 });
  });

  it("runs every ten minutes", () => {
    const src = read("server/_core/index.ts");
    expect(src).toContain("setInterval(runSocialAutopilot, 10 * 60 * 1000)");
    expect(src).toContain('guardOverlap("SocialAutopilot", runSocialAutopilotAllWorkspaces)');
  });
});

describe("34 and 35: alert emails come from the System Sender, and mentions are emailed", () => {
  const policy = (p: unknown) => { rows("workspace_settings")[0].notifyPolicy = p; };
  const systemSender = (id: number) => { mailbox(id); rows("workspace_settings")[0].systemSenderAccountId = id; };
  const mailOut = (n: number) => vi.waitFor(() => expect(h.mail).toHaveLength(n));

  it("from the System Sender where one is chosen, even with no Email delivery settings", async () => {
    mailbox(5); systemSender(6);
    policy({ dealMoved: { inApp: true, email: true } });
    await notifyIfEnabled({ workspaceId: WS, userId: PAL, event: "dealMoved", kind: "system", title: "Deal moved", body: "Acme <3" });
    await mailOut(1);
    expect(h.mail).toMatchObject([{ user: "box6", to: "u3@x.example", subject: "Deal moved" }]);
    expect(h.mail[0].html).toContain("Acme &lt;3");
    expect(h.mail[0].html).toContain("/v2/inbox?tab=notifications");
  });

  it("a mention in a note on a record is emailed, by name, when the switch is on", async () => {
    systemSender(6);
    rows("accounts").push({ id: 5, workspaceId: WS, name: "Acme", archivedAt: null, ownerUserId: ME });
    policy({ mention: { inApp: true, email: true } });
    const body = `Hi @[Pal](user:${PAL}), look`;
    await caller().activities.addNote({ relatedType: "account", relatedId: 5, body });
    await caller().crmNotes.create({ entityType: "account", entityId: 5, body } as any);
    await mailOut(2);
    for (const m of h.mail) {
      expect(m).toMatchObject({ to: "u3@x.example", subject: "Me mentioned you" });
      expect(m.html).toContain("Hi @Pal, look");
      expect(m.html).not.toContain("user:");
    }
    expect(rows("notifications").map((n) => n.body)).toEqual(["Hi @Pal, look", "Hi @Pal, look"]);
  });

  it("a prospect note's email leaves out the line the Inbox opens it by", async () => {
    systemSender(6);
    policy({ mention: { inApp: true, email: true } });
    await notifyIfEnabled({ workspaceId: WS, userId: PAL, event: "mention", kind: "mention", title: "T", body: '{"campaignId":1,"prospectId":2}\nSee this, @[Pal](user:3)' });
    await mailOut(1);
    expect(h.mail[0].html).toContain("<p>See this, @Pal</p>");
    expect(h.mail[0].html).not.toContain("campaignId");
    expect(rows("notifications")[0].body).toContain('{"campaignId":1,"prospectId":2}'); // the bell still needs it
    expect(readableMentions("a @[B C](user:9) d @[E](user:1)")).toBe("a @B C d @E");
  });

  it("a report for three people reaches three, one message each", async () => {
    systemSender(6);
    expect(await sendSystemEmail(WS, { to: ["a@x.example", "b@x.example", "c@x.example", "a@x.example"], subject: "R", html: "<p>R</p>" })).toMatchObject({ ok: true, delivered: 3 });
    expect(h.mail.map((m) => m.to)).toEqual(["a@x.example", "b@x.example", "c@x.example"]);
    // One address refused: the others still get it, and the report says two.
    h.mail = [];
    h.refuses = { "b@x.example": smtpError({ code: "EENVELOPE", command: "RCPT TO", responseCode: 550 }, "no such user") };
    rows("saved_reports").push({ id: 7, workspaceId: WS, ownerUserId: ME, name: "Pipeline", object: "deals", config: { object: "deals", columns: ["name"], filters: [], limit: 50 }, scheduleFreq: "daily", scheduleRecipients: "a@x.example, b@x.example, c@x.example", scheduleLastSentAt: null });
    expect(await emailSavedReport(7, WS)).toMatchObject({ ok: true, sentTo: 2 });
    expect(h.mail.map((m) => m.to)).toEqual(["a@x.example", "c@x.example"]);
    h.refuses.box6 = badLogin();
    expect(await sendSystemEmail(WS, { to: "a@x.example", subject: "R", html: "<p>R</p>" })).toMatchObject({ ok: false });
  });
});
