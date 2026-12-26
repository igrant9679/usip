/**
 * "If opened" can be answered for a mailbox that reports no opens (owner,
 * 2026-12-25: fix 6 of eight). A connected Google or Microsoft mailbox tells
 * Velocity when an email was opened; one on its own mail server or on SendGrid
 * does not, so its emails now carry our own open image, as campaigns do.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, sent: [] as any[] };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./sendLimits", async (a) => ({ ...(await a<typeof import("./sendLimits")>()), assertSendAllowed: async () => {}, accountsSentToday: async () => new Map<number, number>() }));
vi.mock("./mergeVars", async (a) => ({ ...(await a<typeof import("./mergeVars")>()), resolveBookingUrl: async () => "", buildMergeContextFromDb: async () => ({}) }));
vi.mock("./emailAdapter", async (a) => ({
  ...(await a<typeof import("./emailAdapter")>()),
  createEmailAdapter: () => ({ sendEmail: async (input: unknown) => { h.sent.push(input); return { messageId: "<m1@lsi.example>", rfcMessageId: "<m1@lsi.example>" }; } }),
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { registerEmailTrackingRoutes } from "./emailTracking";
import { deliverEmailDraft } from "./routers/sequences";
import { conditionMet } from "./sequenceConditions";
import { mailboxReportsOpens, withOpenImage } from "./services/email/openImage";
import { classifyOpen } from "@shared/openTracking";

const WS = 2;
const HOUR = 3_600_000;
const MAIL_APP = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";
const rows = (t: string) => h.db.rowsOf(t) as any[];
const caller = () => appRouter.createCaller({
  user: { id: 1, openId: "u", email: "a@lsi.example", name: "A", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS), host: "app.example" } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { [WS]: "admin" }, wsId: () => WS });
  h.sent = [];
  rows("workspaces").push({ id: WS, name: "LSI", slug: "lsi", ownerUserId: 1, archivedAt: null, plan: "trial" });
  rows("users").push({ id: 1, name: "A", email: "a@lsi.example", emailSignature: null });
  rows("workspace_settings").push({ workspaceId: WS, outboundPausedAt: null, emailOpenTracking: true, emailClickTracking: true });
  rows("sending_accounts").push({ id: 5, workspaceId: WS, userId: 1, ownerUserId: 1, unipileAccountId: null, enabled: true, provider: "smtp", fromEmail: "a@lsi.example", fromName: "A", name: "A", connectionStatus: "connected", createdAt: new Date() });
  rows("contacts").push({ id: 8, workspaceId: WS, firstName: "Ann", lastName: "Lee", email: "ann@acme.example", customFields: null });
  rows("leads").push({ id: 70, workspaceId: WS, firstName: "Ben", lastName: "Orr", email: "ben@acme.example", ownerUserId: 1, status: "new", customFields: null });
  rows("sequences").push({ id: 60, workspaceId: WS, name: "S", status: "active", steps: [], settings: {}, ownerUserId: 1 });
});

const draft = () => rows("email_drafts").find((d) => d.id === 31);
const send = async () => {
  rows("email_drafts").push({ id: 31, workspaceId: WS, subject: "Hi", body: "Hello, see https://example.com/pricing", status: "approved", toEmail: "ann@acme.example", toContactId: 8, toLeadId: null, toProspectId: null, sequenceId: 60, enrollmentId: null, createdByUserId: 1, createdAt: new Date(), openCount: 0, machineOpenCount: 0, clickCount: 0, lastOpenedAt: null });
  await deliverEmailDraft({ workspaceId: WS, userId: 1, draftId: 31 });
  return String(h.sent[0].bodyHtml);
};
const imageIn = (html: string) => /<img src="[^"]*(\/api\/track\/open\/([^"]+))"/.exec(html);

describe("a sequence email from a mailbox that reports no opens", () => {
  let base = "";
  let server: ReturnType<ReturnType<typeof express>["listen"]>;
  beforeAll(async () => {
    const app = express();
    registerEmailTrackingRoutes(app);
    server = app.listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => { server?.close(); });
  const fetchImage = async (path: string, userAgent: string) => { await (await fetch(`${base}${path}`, { headers: { "user-agent": userAgent } })).arrayBuffer(); };

  it("carries our image, and opening it answers \"If opened\"", async () => {
    const image = imageIn(await send());
    expect(image?.[2]).toMatch(/^[0-9a-f]{32}$/);
    expect(draft()).toMatchObject({ status: "sent", trackingToken: image![2], messageId: "<m1@lsi.example>" });
    Object.assign(draft(), { sentAt: new Date(Date.now() - HOUR), enrollmentId: 11 });
    const opened = () => conditionMet(h.db, { id: 11, workspaceId: WS, contactId: 8, startedAt: new Date(0) } as any, "opened");
    await fetchImage(image![1], "Proofpoint URL Defense");
    await vi.waitFor(() => expect(draft().machineOpenCount).toBe(1));
    expect(await opened()).toBe(false);
    await fetchImage(image![1], MAIL_APP);
    await vi.waitFor(() => expect(draft().openCount).toBe(1));
    expect(await opened()).toBe(true);
    expect(rows("email_tracking_events").map((e) => [e.draftId, e.isMachine])).toEqual([[31, true], [31, false]]);
  });

  it("leaves the links as written", async () => {
    expect(await send()).not.toContain("/api/track/click/");
  });

  it("SendGrid too", async () => {
    Object.assign(rows("sending_accounts")[0], { provider: "sendgrid" });
    expect(imageIn(await send())).not.toBeNull();
  });

  it("not with open tracking off, though click tracking is on", async () => {
    rows("workspace_settings")[0].emailOpenTracking = false;
    expect(imageIn(await send())).toBeNull();
    expect(draft().trackingToken).toBe("<m1@lsi.example>");
  });

  it("not from a connected mailbox: it reports opens itself, by the id it gave", async () => {
    Object.assign(rows("sending_accounts")[0], { provider: "outlook_oauth", unipileAccountId: "mail-1" });
    rows("unipile_accounts").push({ id: 9, workspaceId: WS, userId: 1, unipileAccountId: "mail-1", provider: "OUTLOOK", status: "connected" });
    expect(imageIn(await send())).toBeNull();
    expect(h.sent[0].track).toEqual({ opens: true, links: true });
    expect(draft().trackingToken).toBe("<m1@lsi.example>");
  });
});

describe("a one-off email to a contact or a lead", () => {
  it("carries it too, one image an email", async () => {
    await caller().contacts.sendAdHocEmail({ contactIds: [8], subject: "Hi", body: "Hello" } as any);
    await caller().leads.sendAdHocEmail({ leadId: 70, subject: "Hi", body: "Hello" } as any);
    const tokens = h.sent.map((m) => imageIn(String(m.bodyHtml))?.[2]);
    expect(new Set(tokens).size).toBe(2);
    expect(rows("email_drafts").map((d) => d.trackingToken)).toEqual(tokens);
  });
});

describe("the rules", () => {
  it("which mailboxes report opens", () => {
    expect([{ provider: "smtp" }, { provider: "sendgrid" }, { provider: "outlook_oauth", unipileAccountId: "x" }, { provider: "sendgrid", unipileAccountId: "x" }].map(mailboxReportsOpens)).toEqual([false, false, true, false]);
  });

  it("nothing is added to an email with no HTML, or with tracking off", () => {
    expect(withOpenImage({ provider: "smtp" }, { opens: true, links: true }, " ")).toEqual({ html: " ", token: null });
    expect(withOpenImage({ provider: "smtp" }, false, "<p>x</p>")).toEqual({ html: "<p>x</p>", token: null });
  });

  it("a fetch that seems to come just before the send, because saved times are rounded, is still a scanner's", () => {
    expect(classifyOpen({ userAgent: MAIL_APP, msSinceSend: -400 })).toEqual({ machine: true, reason: "prefetch_window" });
    expect(classifyOpen({ userAgent: MAIL_APP, msSinceSend: HOUR, msSinceLastOpen: -400 })).toEqual({ machine: true, reason: "duplicate_fetch" });
  });
});
