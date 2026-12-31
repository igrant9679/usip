/**
 * An email whose save fails is tried again (2026-12-31). The mail service is
 * told "ok" first, so it never sends the email a second time. Runs the real
 * webhook and the real save on a fake database that refuses the first writes.
 * The email is made up.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "c".repeat(64);
  delete process.env.UNIPILE_WEBHOOK_SECRET;
  return { db: null as any, wsId: 2, refusals: 0, down: 0 };
});
vi.mock("./db", async (a) => ({
  ...(await a<typeof import("./db")>()),
  getDb: async () => { if (h.down > 0) { h.down--; throw new Error("connect ECONNREFUSED"); } return h.db; },
}));
vi.mock("./_core/activeMembers", async (a) => ({
  ...(await a<typeof import("./_core/activeMembers")>()),
  activeOwnerOrNull: async (_ws: number, u: number | null | undefined) => u ?? null,
  workspaceNotifyUserId: async () => 1,
}));
vi.mock("./campaignCounters", async (a) => ({ ...(await a<typeof import("./campaignCounters")>()), bumpCampaignCounter: async () => {} }));

import { Readable } from "node:stream";
import { getTableName } from "drizzle-orm";
import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { RETRY_AFTER_MS, handledOrRetried } from "./services/handledOrRetried";
import { registerSendGridInboundRoute } from "./sendgridInbound";
import { registerUnipileWebhookRoutes } from "./unipileWebhook";

const rows = (t: string) => h.db.rowsOf(t) as any[];
const routes = new Map<string, (req: any, res: any) => Promise<void>>();
const app = { post: (p: string, f: any) => { routes.set(p, f); }, get: () => {} } as any;
registerUnipileWebhookRoutes(app);
registerSendGridInboundRoute(app);

const arrives = async () => {
  const answered: number[] = [];
  const res: any = { status: (c: number) => { answered.push(c); return res; }, json: () => res };
  await routes.get("/api/unipile/mail-webhook")!({ headers: {}, query: {}, body: {
    event: "mail_received", email_id: "e1", account_id: "acc1", message_id: "<m1@pike.example>", subject: "Re: Hello", date: new Date().toISOString(),
    from_attendee: { identifier: "pat@pike.example", display_name: "Pat Pike" }, to_attendees: [], body: "<p>Tuesday works.</p>", body_plain: "",
  } }, res);
  return answered;
};
/** A reply posted by SendGrid to the address with this code; what it was answered. */
const posted = async (token: string) => {
  const fields = { to: `r-${token}@in.example`, from: "Pat Pike <pat@pike.example>", subject: "Re: Hello", text: "Tuesday works.", headers: "Message-ID: <m2@pike.example>" };
  const form = Object.entries(fields).map(([k, v]) => `--x\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`).join("") + "--x--\r\n";
  const req: any = Readable.from([Buffer.from(form)]);
  req.headers = { "content-type": "multipart/form-data; boundary=x" };
  const answered: unknown[] = [];
  const res: any = { status: (c: number) => { answered.push(c); return res; }, send: (t: string) => { answered.push(t); return res; } };
  await routes.get("/api/sendgrid/inbound")!(req, res);
  return answered;
};
const replies = () => rows("email_replies").map((r) => r.bodyText);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.spyOn(console, "error").mockImplementation(() => {});
  h.refusals = 0; h.down = 0;
  const real = makeSqlFakeDb({ roles: { 2: "admin" }, wsId: () => h.wsId });
  h.db = new Proxy(real, { get(t: any, k) {
    if (k !== "insert") return typeof t[k] === "function" ? t[k].bind(t) : t[k];
    return (table: any) => {
      if (getTableName(table) === "email_replies" && h.refusals > 0) { h.refusals--; throw Object.assign(new Error("Lock wait timeout exceeded"), { errno: 1205 }); }
      return t.insert(table);
    };
  } });
  rows("unipile_accounts").push({ id: 1, workspaceId: 2, userId: 1, unipileAccountId: "acc1" });
  rows("sending_accounts").push({ id: 11, workspaceId: 2, unipileAccountId: "acc1", fromEmail: "sam@lsi.example", enabled: true });
  rows("contacts").push({ id: 40, workspaceId: 2, firstName: "Pat", lastName: "Pike", email: "pat@pike.example", accountId: null });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("an arriving email whose save fails", () => {
  it("is saved a few seconds later, once, with its one notification", async () => {
    h.refusals = 1;
    expect(await arrives()).toEqual([200]);
    expect(replies()).toEqual([]);
    await vi.advanceTimersByTimeAsync(RETRY_AFTER_MS[0]);
    expect(replies()).toEqual(["Tuesday works."]);
    expect(rows("notifications")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(replies()).toHaveLength(1);
  });
  it("also when the database can't be reached at all, up to three more times", async () => {
    h.down = 3;
    await arrives();
    await vi.advanceTimersByTimeAsync(RETRY_AFTER_MS[0] + RETRY_AFTER_MS[1]);
    expect(replies()).toEqual([]);
    await vi.advanceTimersByTimeAsync(RETRY_AFTER_MS[2]);
    expect(replies()).toEqual(["Tuesday works."]);
  });
  it("mail that comes in through SendGrid too, still answered ok, as an unknown code is", async () => {
    rows("workspace_settings").push({ id: 1, workspaceId: 2, sendgridInboundToken: "a1b2c3d4e5f6a7b8", sendgridInboundDomain: "in.example" });
    h.refusals = 1;
    expect([await posted("a1b2c3d4e5f6a7b8"), replies()]).toEqual([[200, "ok"], []]);
    expect(await posted("ffffffffffffffff")).toEqual([200, "ok"]);
    await vi.advanceTimersByTimeAsync(RETRY_AFTER_MS[0]);
    expect(replies()).toEqual(["Tuesday works."]);
  });
  it("the log says why, without the email", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    await handledOrRetried("x", async () => { throw new Error("Failed query: insert\nparams: 2,Tuesday works."); }, RETRY_AFTER_MS.length);
    expect(said.mock.calls).toEqual([["x failed 4 times; given up: Failed query: insert"]]);
  });
  it("stops after that", async () => {
    h.refusals = 99;
    await arrives();
    await vi.advanceTimersByTimeAsync(24 * 3_600_000);
    expect(99 - h.refusals).toBe(1 + RETRY_AFTER_MS.length);
  });
  it("an email that is saved the first time is handled once", async () => {
    await arrives();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(replies()).toHaveLength(1);
    expect(rows("notifications")).toHaveLength(1);
  });
});
