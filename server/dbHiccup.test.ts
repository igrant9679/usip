/**
 * A moment when the database does not answer must not read as "signed out"
 * (2026-12-27).
 *
 * Every reader of the session cookie caught whatever the check threw and
 * called it signed out, so a few seconds of database trouble told signed-in
 * people "Please login" and put the sign-in form up. "Could not check" is its
 * own answer now: nobody is let in, the server says try again (503), and the
 * page waits instead of showing the form.
 *
 * The session check, the context, the router and the routes here are the real
 * ones; only the two database reads they depend on are made to fail.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

const h = vi.hoisted(() => {
  process.env.JWT_SECRET ||= "local-test-only-not-a-real-secret";
  // A session token names its app, and ENV reads this once, at import.
  process.env.VITE_APP_ID ||= "db-hiccup-test-app";
  return { db: null as any, userLookup: null as null | (() => Promise<any>), revoked: null as null | (() => Promise<boolean>) };
});
vi.mock("./db", async (a) => ({
  ...(await a<typeof import("./db")>()),
  getDb: async () => h.db,
  getUserByOpenId: async () => h.userLookup!(),
  checkPermission: async () => {},
}));
vi.mock("./_core/sessionRevocation", async (a) => ({
  ...(await a<typeof import("./_core/sessionRevocation")>()),
  isSessionRevoked: async () => h.revoked!(),
}));

import express from "express";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { COOKIE_NAME, SESSION_CHECK_ERR_MSG, UNAUTHED_ERR_MSG } from "@shared/const";
import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { createContext, type TrpcContext } from "./_core/context";
import { registerMediaRoutes } from "./_core/mediaRoutes";
import { registerStorageProxy } from "./_core/storageProxy";
import { resolveStreamAuth } from "./_core/streamHelpers";
import { couldNotCheckSession, dbFaultLabel } from "./_core/sessionCheck";
import { sdk } from "./_core/sdk";
import { appRouter } from "./routers";

const WS = 2;
const ME = { id: 22, openId: "local:22", email: "rep@lsi.example", name: "Rep", role: "user", sessionVersion: 0 };
/** What drizzle throws: the statement and its values in the message, the driver's error as the cause. */
const dbDown = () => Object.assign(new Error("Failed query: select * from users where openId = ?\nparams: local:22"), {
  cause: Object.assign(new Error("Connection lost: The server closed the connection."), { code: "PROTOCOL_CONNECTION_LOST" }),
});

let base = "";
let server: Server;
let good = "";
const cookie = (t: string) => ({ cookie: `${COOKIE_NAME}=${t}` });
const reqWith = (t?: string) => ({ headers: t ? cookie(t) : {} }) as any;

beforeAll(async () => {
  good = await sdk.createSessionToken("local:22", { name: "Rep" });
  const app = express();
  registerStorageProxy(app);
  registerMediaRoutes(app);
  app.get("/stream", async (req, res) => {
    const auth = await resolveStreamAuth(req, res);
    if (auth) res.json(auth.userId);
  });
  app.use("/api/trpc", createExpressMiddleware({ router: appRouter, createContext }));
  await new Promise<void>((up) => { server = app.listen(0, "127.0.0.1", up); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);
afterAll(() => new Promise<void>((done) => { server.close(() => done()); }));

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { [WS]: "rep" }, wsId: () => WS });
  h.userLookup = async () => ({ ...ME });
  h.revoked = async () => false;
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

/** Each way the check can fail to reach an answer. */
const outages: Array<[string, () => void]> = [
  ["the user lookup fails", () => { h.userLookup = async () => { throw dbDown(); }; }],
  ["the signed-out list cannot be read", () => { h.revoked = async () => { throw dbDown(); }; }],
  ["there is no database at all", () => { h.db = null; h.userLookup = async () => undefined; }],
];

const call = async (proc: string, token?: string) => {
  const r = await fetch(`${base}/api/trpc/${proc}`, { headers: token ? cookie(token) : {} });
  const j: any = await r.json();
  return { status: r.status, message: j.error?.json?.message, httpStatus: j.error?.json?.data?.httpStatus, data: j.result?.data?.json };
};

describe("the session check says which it was", () => {
  it.each(outages)("%s: could not check, and nobody is let in", async (_n, fail) => {
    fail();
    const e = await sdk.authenticateRequest(reqWith(good)).then(() => "let in", (x) => x);
    expect(e).not.toBe("let in");
    expect(couldNotCheckSession(e)).toBe(true);
    expect(await createContext({ req: reqWith(good), res: {} } as any)).toMatchObject({ user: null, sessionUnchecked: true });
  });

  it("a session that is not good is still refused, not 'could not check'", async () => {
    const refused = async (token?: string) => {
      const e = await sdk.authenticateRequest(reqWith(token)).then(() => "let in", (x) => x);
      expect(e).toBeInstanceOf(Error);
      expect(couldNotCheckSession(e)).toBe(false);
      expect(await createContext({ req: reqWith(token), res: {} } as any)).toMatchObject({ user: null, sessionUnchecked: false });
    };
    await refused();
    await refused("not-a-token");
    h.userLookup = async () => undefined;
    await refused(good);
    h.userLookup = async () => ({ ...ME, sessionVersion: 1 });
    await refused(good);
    h.userLookup = async () => ({ ...ME });
    h.revoked = async () => true;
    await refused(good);
  });

  it("no cookie needs no database, so an outage does not touch someone signed out", async () => {
    h.db = null;
    h.userLookup = async () => { throw dbDown(); };
    expect(await createContext({ req: reqWith(), res: {} } as any)).toMatchObject({ user: null, sessionUnchecked: false });
  });

  it("a good session is let in", async () => {
    expect(await createContext({ req: reqWith(good), res: {} } as any)).toMatchObject({ user: { id: 22 }, sessionUnchecked: false });
  });

  it("the log names the fault and never the statement or its values", async () => {
    h.userLookup = async () => { throw dbDown(); };
    await sdk.authenticateRequest(reqWith(good)).catch(() => {});
    const said = (console.warn as any).mock.calls.flat().join(" ");
    expect(said).toContain("PROTOCOL_CONNECTION_LOST");
    expect(said).not.toContain("Failed query");
    expect(said).not.toContain("local:22");
    expect(dbFaultLabel(Object.assign(new Error("x"), { code: "ECONNREFUSED" }))).toBe("ECONNREFUSED");
    expect(dbFaultLabel(new TypeError("x"))).toBe("TypeError");
    expect(dbFaultLabel(null)).toBe("unknown");
  });
});

describe("what the page is told, over HTTP", () => {
  it.each(outages)("%s: try again (503), never Please login", async (_n, fail) => {
    fail();
    // auth.me is what puts the sign-in form up; workspace.list needs a user; admin needs a role.
    for (const proc of ["auth.me", "workspace.list"]) {
      expect(await call(proc, good), proc).toMatchObject({ status: 503, httpStatus: 503, message: SESSION_CHECK_ERR_MSG });
    }
  });

  it("signed out is still signed out", async () => {
    expect(await call("auth.me")).toMatchObject({ status: 200, data: null });
    expect(await call("workspace.list")).toMatchObject({ status: 401, message: UNAUTHED_ERR_MSG });
    expect(await call("workspace.list", "not-a-token")).toMatchObject({ status: 401, message: UNAUTHED_ERR_MSG });
  });

  it("signed in is answered", async () => {
    expect(await call("auth.me", good)).toMatchObject({ status: 200, data: { id: 22 } });
  });

  it("a public page still works for someone whose session could not be checked", async () => {
    h.userLookup = async () => { throw dbDown(); };
    const seen = await call(`system.health?input=${encodeURIComponent(JSON.stringify({ json: { timestamp: 1 } }))}`, good);
    expect(seen.status).toBe(200);
  });

  it("the platform-admin check says try again too, not 'no permission'", async () => {
    const { adminProcedure, router } = await import("./_core/trpc");
    const r = router({ x: adminProcedure.query(() => "in") });
    const ctx = (o: object) => ({ req: { headers: {} }, res: {}, user: null, ...o }) as unknown as TrpcContext;
    await expect(r.createCaller(ctx({ sessionUnchecked: true })).x()).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    await expect(r.createCaller(ctx({})).x()).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("the routes that read the cookie themselves", () => {
  const routes: Array<[string, string]> = [["a stored file", "/manus-storage/ws-2/a.png"], ["a company logo", "/api/media/account-logo/5"], ["a streamed answer", "/stream"]];

  it("the logo's address is the one the app serves", async () => {
    const paths: string[] = [];
    registerMediaRoutes({ get: (p: string) => { paths.push(p); } } as any);
    expect(paths.some((p) => p.replace(":id", "5") === routes[1][1]), paths.join()).toBe(true);
  });

  it.each(routes)("%s: 503 when it could not check, 401 when signed out", async (_n, path) => {
    h.userLookup = async () => { throw dbDown(); };
    expect((await fetch(base + path, { headers: cookie(good) })).status).toBe(503);
    expect((await fetch(base + path)).status).toBe(401);
  });
});

describe("a proposal opened during an outage", () => {
  const view = (o: object) => appRouter.createCaller({ req: { protocol: "https", headers: {} }, res: {}, user: null, ...o } as unknown as TrpcContext).proposals.recordView({ token: "tok" });
  beforeEach(() => {
    h.db.rowsOf("proposals").push({ id: 9, workspaceId: WS, status: "sent", shareToken: "tok", portalViewCount: 0, portalFirstViewedAt: null, portalLastViewedAt: null });
  });

  it("is not counted as a client's view when it may be a teammate", async () => {
    expect(await view({ sessionUnchecked: true })).toEqual({ counted: false });
    expect(h.db.rowsOf("proposals")[0].portalLastViewedAt).toBeNull();
  });

  it("is counted for a visitor who is not signed in", async () => {
    await view({});
    expect(h.db.rowsOf("proposals")[0].portalLastViewedAt).not.toBeNull();
  });
});
