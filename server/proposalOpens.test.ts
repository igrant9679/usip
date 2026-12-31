/**
 * A mail scanner reading a proposal's email is not the client opening it
 * (owner, 2026-12-25: fix 7 of eight). Any fetch of the image was "Client
 * opened the proposal email", which can also push back the expiry date, and
 * any fetch of the button was a click. Both now go by the rules every other
 * email's opens go by (@shared/openTracking).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, asked: 0 };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => { h.asked++; return h.db; } }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { registerEmailTrackingRoutes } from "./emailTracking";

const WS = 2;
const HOUR = 3_600_000, DAY = 24 * HOUR;
const PERSON = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36";
const SCANNER = "Mimecast-URL-Protect/1.0";
const rows = (t: string) => h.db.rowsOf(t) as any[];
const proposal = () => rows("proposals")[0];
const said = () => rows("activities").map((a) => a.subject);

let base = "";
let server: ReturnType<ReturnType<typeof express>["listen"]>;
beforeAll(async () => {
  const app = express();
  // The image is answered first and the visit noted after, so the test waits for
  // the handler itself: a fixed 40 ms was too short on a busy machine (2026-12-31).
  const get = app.get.bind(app) as (path: string, ...fns: unknown[]) => unknown;
  (app as { get: unknown }).get = (path: string, ...fns: Array<(...a: unknown[]) => unknown>) =>
    get(path, ...fns.map((fn) => (...a: unknown[]) => { const p = Promise.resolve(fn(...a)); running.push(p); return p; }));
  registerEmailTrackingRoutes(app);
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server?.close(); });

/** Handlers still at work after their answer went out. */
const running: Array<Promise<unknown>> = [];
/** One fetch, and everything that follows its answer. */
const hit = async (kind: "open" | "click", userAgent = PERSON, method = "GET") => {
  const res = await fetch(`${base}/api/track/proposal-${kind}/tok-1`, { method, redirect: "manual", headers: { "user-agent": userAgent } });
  await res.arrayBuffer();
  expect(running.length).toBeGreaterThan(0);
  await Promise.all(running.splice(0));
  return res;
};

const EXPIRES = new Date(Date.now() + 3 * DAY);
beforeEach(() => {
  h.db = makeSqlFakeDb({});
  rows("workspace_settings").push({ workspaceId: WS, autoExtendOnOpen: true, autoExtendDays: 7 });
  rows("proposals").push({ id: 5, workspaceId: WS, title: "Website", status: "sent", shareToken: "tok-1", sentAt: new Date(Date.now() - 2 * HOUR), emailOpenedAt: null, emailClickedAt: null, expiresAt: EXPIRES, skipAutoExtend: false });
});
const untouched = () => {
  expect(proposal()).toMatchObject({ emailOpenedAt: null, emailClickedAt: null, expiresAt: EXPIRES });
  expect(said()).toEqual([]);
};

describe("the client", () => {
  it("opens it: noted, and the expiry date moves", async () => {
    await hit("open");
    expect(proposal().emailOpenedAt).toBeInstanceOf(Date);
    expect(proposal().expiresAt.getTime()).toBe(EXPIRES.getTime() + 7 * DAY);
    expect(said()).toEqual(["Expiry auto-extended by 7 days (client opened email)", "Client opened the proposal email"]);
  });

  it("presses the button: noted, and taken to the proposal", async () => {
    const res = await hit("click");
    expect(res.headers.get("location")).toBe("/p/tok-1");
    expect(proposal().emailClickedAt).toBeInstanceOf(Date);
    expect(said()).toEqual(["Client clicked the proposal link"]);
  });

  it("opens it again another day: noted again", async () => {
    await hit("open");
    for (const a of rows("activities")) a.occurredAt = new Date(Date.now() - HOUR);
    await hit("open");
    expect(said().filter((s) => s === "Client opened the proposal email")).toHaveLength(2);
  });
});

describe("a machine", () => {
  it("that says what it is changes nothing, whichever it fetches, and the button still leads there", async () => {
    await hit("open", SCANNER);
    expect((await hit("click", SCANNER)).headers.get("location")).toBe("/p/tok-1");
    await hit("open", PERSON, "HEAD");
    await hit("click", PERSON, "HEAD");
    untouched();
  });

  it("nor does one that looks like a person but fetches it as it arrives", async () => {
    proposal().sentAt = new Date(Date.now() - 3_000);
    await hit("open"); await hit("click");
    untouched();
    proposal().sentAt = null; // the email has gone; that it went is not saved yet
    await hit("open"); await hit("click");
    untouched();
  });

  it("two fetches at once are one open, and one move of the date", async () => {
    await hit("open"); await hit("open");
    expect(said().filter((s) => s === "Client opened the proposal email")).toHaveLength(1);
    expect(proposal().expiresAt.getTime()).toBe(EXPIRES.getTime() + 7 * DAY);
  });
});
