/**
 * What failed on our side for a member is kept for their admins (2026-12-31).
 *
 * The member read "Something went wrong" and the log had one line. The call's
 * name and what failed now stand beside the errors their browser reported.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import { readFileSync, readdirSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { TRPCError } from "@trpc/server";
import { DrizzleQueryError } from "drizzle-orm";
import { z } from "zod";

const h = vi.hoisted(() => ({ db: null as any, userId: 0 }));
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { failureWords } from "./_core/memberError";
import { publicProcedure, router } from "./_core/trpc";
import { failedCall, keepFailure, resetKeptFailures } from "./failedCalls";

const WS = 2, OTHER = 9;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const settled = () => new Promise((r) => setTimeout(r, 30));
const deadlock = () => new DrizzleQueryError("select `email` from `users` where `email` = ?", ["ann@acme.example"],
  Object.assign(new Error("Deadlock found"), { code: "ER_LOCK_DEADLOCK", errno: 1, sqlState: "40001", sqlMessage: "Deadlock found" }));

const failing: Record<string, () => unknown> = {
  bug: () => (undefined as any).name,
  database: () => { throw deadlock(); },
  worded: () => { throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Couldn't reach the mailbox of ann@acme.example" }); },
  missing: () => { throw new TRPCError({ code: "NOT_FOUND", message: "Campaign not found" }); },
  stopped: () => { throw Object.assign(new Error("aborted"), { name: "AbortError" }); },
};
const testRouter = router({
  people: router({ list: publicProcedure.input(z.string()).query(({ input }) => { failing[input](); return "ok"; }) }),
});

let base = "", server: Server;
beforeAll(async () => {
  const app = express();
  app.use("/trpc", createExpressMiddleware({
    router: testRouter,
    createContext: ({ req, res }) => ({ req, res, user: rows("users").find((u) => u.id === h.userId) ?? null }) as never,
    onError: failedCall,
  }));
  await new Promise<void>((up) => { server = app.listen(0, "127.0.0.1", up); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((done) => { server.close(() => done()); }));

beforeEach(() => {
  h.db = makeSqlFakeDb({ realMembers: true });
  h.userId = 3;
  rows("workspaces").push({ id: WS, name: "LSI", slug: "lsi", ownerUserId: 1, archivedAt: null }, { id: OTHER, name: "Other", slug: "other", ownerUserId: 9, archivedAt: null });
  rows("users").push({ id: 3, openId: "o3", name: "Rep", role: "user", sessionVersion: 0, mfaTotpEnabledAt: null }, { id: 9, openId: "o9", name: "Stranger", role: "user", sessionVersion: 0, mfaTotpEnabledAt: null });
  rows("workspace_members").push({ id: 3, workspaceId: WS, userId: 3, role: "rep", deactivatedAt: null, inviteToken: null }, { id: 9, workspaceId: OTHER, userId: 9, role: "rep", deactivatedAt: null, inviteToken: null });
  resetKeptFailures();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

async function call(what: string, workspace: string | null = String(WS)) {
  const r = await fetch(`${base}/trpc/people.list?input=${encodeURIComponent(JSON.stringify({ json: what }))}`, { headers: workspace === null ? {} : { "x-workspace-id": workspace } });
  await settled();
  return r.status;
}

describe("a failed call is kept", () => {
  it("under the member's workspace, by the call's name, with where it failed and never its input", async () => {
    expect(await call("bug")).toBe(500);
    const [row, ...more] = rows("client_errors");
    expect(more).toEqual([]);
    expect(row).toMatchObject({ workspaceId: WS, userId: 3, kind: "server", path: "people.list", message: "TypeError: Cannot read properties of undefined (reading 'name')" });
    expect(row.stack).toContain("failedCalls.test.ts");
    expect(row.stack.split("\n").every((l: string) => l.startsWith("at "))).toBe(true);
  });

  it("without the statement or its values, an address or a token", async () => {
    await call("database"); await call("worded");
    expect(rows("client_errors").map((r) => r.message)).toEqual(["The database refused it (ER_LOCK_DEADLOCK)", "Couldn't reach the mailbox of <email>"]);
    expect(JSON.stringify(rows("client_errors"))).not.toContain("ann@acme.example");
  });

  it("an answer the member can act on, and a Stop, are no failure of ours", async () => {
    await call("missing"); await call("stopped");
    expect(rows("client_errors")).toEqual([]);
  });

  it("nobody signed in, no workspace named, or one they are not in: nothing is stored", async () => {
    await call("bug", String(OTHER)); await call("bug", null); await call("bug", "x");
    h.userId = 0;
    await call("bug");
    expect(rows("client_errors")).toEqual([]);
  });

  it("the member's own answer does not wait for it or change when it cannot be stored", async () => {
    h.db.insert = () => { throw new Error("table is gone"); };
    expect(await call("bug")).toBe(500);
    await expect(keepFailure({ userId: 3, workspaceId: WS }, "x", new Error("y"))).resolves.toBeUndefined();
  });
});

describe("how often", () => {
  const who = { userId: 3, workspaceId: WS };
  const keep = (at: number, over: Partial<{ who: typeof who; where: string; message: string }> = {}) =>
    keepFailure(over.who ?? who, over.where ?? "people.list", new Error(over.message ?? "no answer"), { now: at });

  it("a page asking again by itself is one failure; five minutes later it is another", async () => {
    const t = Date.now();
    await keep(t); await keep(t + 1_000); await keep(t + 299_999);
    expect(rows("client_errors")).toHaveLength(1);
    await keep(t + 300_000);
    expect(rows("client_errors")).toHaveLength(2);
  });

  it("another person, another call and another reason each count", async () => {
    const t = Date.now();
    await keep(t); await keep(t, { who: { userId: 4, workspaceId: WS } }); await keep(t, { where: "leads.list" }); await keep(t, { message: "too slow" });
    expect(rows("client_errors")).toHaveLength(4);
  });
});

describe("the words", () => {
  const caught = (f: () => unknown) => { try { f(); } catch (e) { return e; } throw new Error("did not throw"); };

  it("a reply that could not be read is not quoted", () => {
    for (const reply of ["Dear Ann Example, thank you", "{\"note\": Ann Example is \"away\" }", "Ann"]) {
      const { what } = failureWords(caught(() => JSON.parse(reply)))!;
      expect(what).toMatch(/^SyntaxError: /);
      expect(what).not.toMatch(/Ann|Dear|away/);
    }
  });

  it("a check that failed in our own code names its fields, not a list in JSON", () => {
    const cause = caught(() => z.object({ subject: z.string(), steps: z.array(z.object({ day: z.number() })) }).parse({ steps: [{}] })) as Error;
    expect(failureWords(new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: cause.message, cause }))!.what).toBe("A check in our own code failed on subject, steps.0.day");
  });
});

describe("the wiring", () => {
  const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");

  it("every stream that logs a failure keeps it too", () => {
    const files = ["server/_core/streamHelpers.ts", ...readdirSync(__dirname).filter((f) => /StreamRoute\.ts$/.test(f)).map((f) => `server/${f}`)].filter((f) => read(f).includes("noteFailure("));
    expect(files.length).toBeGreaterThanOrEqual(5);
    for (const f of files) {
      const logs = read(f).match(/\n\s*noteFailure\(`\[stream\] \$\{req\.path\}`, err\);\n\s*(.*)/g) ?? [];
      expect(logs.length, f).toBeGreaterThan(0);
      for (const l of logs) expect(l, f).toContain("void keepFailure({ userId, workspaceId }, req.path, err);");
    }
  });
});
