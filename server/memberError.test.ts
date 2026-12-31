/**
 * What a member reads when something fails (2026-12-27): the words somebody
 * wrote for them, and never database text or the language's own complaint.
 * Database errors here have NOT been reworded at the source (dbErrorText.ts),
 * so this is the second check, at the door, on its own.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const h = vi.hoisted(() => ({ getDb: async (): Promise<any> => null, stream: null as null | (() => AsyncGenerator<string>) }));
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: () => h.getDb() }));
vi.mock("./_core/sdk", () => ({ sdk: { authenticateRequest: async () => ({ id: 1, role: "user" }) } }));
vi.mock("./_core/llmStream", async (a) => ({ ...(await a<typeof import("./_core/llmStream")>()), streamLLM: () => h.stream!() }));
vi.mock("./_core/workspace", async (a) => ({ ...(await a<typeof import("./_core/workspace")>()), workspaceDoorRefusal: async () => null }));

import express from "express";
import { TRPCError } from "@trpc/server";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { z } from "zod";
import { UNEXPECTED_ERR_MSG } from "@shared/const";
import { memberMessage, noteFailedCall, noteFailure, tellMember } from "./_core/memberError";
import { runSSEStream } from "./_core/streamHelpers";
import { publicProcedure, router } from "./_core/trpc";
import { handleRpc } from "./mcp/server";

const PERSON = "someone@example.com";
const driver = (code: string, sqlMessage: string) => Object.assign(new Error(sqlMessage), { code, errno: 1, sqlState: "HY000", sqlMessage });
const failedQuery = (cause: Error = driver("ER_LOCK_DEADLOCK", "Deadlock found when trying to get lock")) =>
  new DrizzleQueryError("select `email` from `users` where `email` = ?", [PERSON], cause);
const broken = () => (undefined as any).name;
const caught = (f: () => unknown): Error => { try { f(); } catch (e) { return e as Error; } throw new Error("did not throw"); };

const throwing: Record<string, () => unknown> = {
  query: () => { throw failedQuery(); },
  queryInput: () => { throw failedQuery(driver("ER_DATA_TOO_LONG", "Data too long for column 'job_title' at row 1")); },
  copied: () => { throw new TRPCError({ code: "BAD_REQUEST", message: failedQuery().message }); },
  prefixed: () => { throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: `AI analysis failed: ${failedQuery().message}` }); },
  driverText: () => { const d = driver("ER_X", "Unknown column 'secret' in 'field list'"); throw new TRPCError({ code: "BAD_REQUEST", message: `Couldn't load: ${d.message}`, cause: d }); },
  bug: () => broken(),
  plain: () => { throw new Error("No mailbox is connected. Connect one in Settings."); },
  deliberate: () => { throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" }); },
  worded: () => { throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Couldn't save this person. Try again.", cause: failedQuery() }); },
  missing: () => { throw new TRPCError({ code: "NOT_FOUND", message: "Campaign not found" }); },
  url: () => new URL("not an address"),
  ownCheck: () => z.object({ subject: z.string() }).parse({}),
};
const testRouter = router({
  run: publicProcedure.input(z.string()).query(({ input }) => { throwing[input](); return "ok"; }),
  number: publicProcedure.input(z.object({ weight: z.number().max(40) })).query(() => "ok"),
});

let base = "";
let server: Server;
let logged: string[] = [];
beforeAll(async () => {
  const app = express();
  app.use("/trpc", createExpressMiddleware({ router: testRouter, createContext: () => ({ req: { headers: {} }, res: {}, user: null }) as never, onError: noteFailedCall }));
  app.get("/stream/:when", (req, res) => runSSEStream(req, res, {
    buildMessages: async () => { if (req.params.when === "before") throw failedQuery(); if (req.params.when === "refused") throw new Error("Pick an account first."); return { messages: [] } as never; },
    onComplete: async () => { if (req.params.when === "after") throw failedQuery(); },
  } as never));
  await new Promise<void>((up) => { server = app.listen(0, "127.0.0.1", up); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((done) => { server.close(() => done()); }));
beforeEach(() => {
  logged = [];
  h.getDb = async () => ({});
  h.stream = async function* () { yield "Hello"; };
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => { logged.push(a.map(String).join(" ")); });
});

const call = async (proc: string, input: unknown) => {
  const raw = await (await fetch(`${base}/trpc/${proc}?input=${encodeURIComponent(JSON.stringify({ json: input }))}`)).text();
  const e = JSON.parse(raw).error.json;
  return { raw, message: e.message as string, code: e.data.code as string, httpStatus: e.data.httpStatus as number };
};

describe("over HTTP", () => {
  it.each([
    ["query", UNEXPECTED_ERR_MSG, "INTERNAL_SERVER_ERROR", 500],
    ["queryInput", "That couldn't be saved: job title is too long.", "INTERNAL_SERVER_ERROR", 500],
    ["copied", UNEXPECTED_ERR_MSG, "BAD_REQUEST", 400],
    ["prefixed", UNEXPECTED_ERR_MSG, "INTERNAL_SERVER_ERROR", 500],
    ["driverText", UNEXPECTED_ERR_MSG, "BAD_REQUEST", 400],
    ["bug", UNEXPECTED_ERR_MSG, "INTERNAL_SERVER_ERROR", 500],
  ])("%s: replaced, with the same code and status", async (what, message, code, httpStatus) => {
    const r = await call("run", what);
    expect(r).toMatchObject({ message, code, httpStatus });
    expect(r.message).not.toMatch(/Failed query|users|someone@|column|undefined/);
  });

  it.each([
    ["plain", "No mailbox is connected. Connect one in Settings.", "INTERNAL_SERVER_ERROR", 500],
    ["deliberate", "Database unavailable", "INTERNAL_SERVER_ERROR", 500],
    ["worded", "Couldn't save this person. Try again.", "INTERNAL_SERVER_ERROR", 500],
    ["missing", "Campaign not found", "NOT_FOUND", 404],
    ["url", "Invalid URL", "INTERNAL_SERVER_ERROR", 500],
  ])("%s: somebody's words, untouched", async (what, message, code, httpStatus) => {
    expect(await call("run", what)).toMatchObject({ message, code, httpStatus });
  });

  it("a field that was filled in wrongly: a sentence that says which, and the list beside it for a page with better names", async () => {
    const r = await call("number", { weight: 90 });
    expect(r).toMatchObject({ code: "BAD_REQUEST", httpStatus: 400, message: "The weight must be 40 or less." });
    expect(JSON.parse(r.raw).error.json.data.inputIssues).toMatchObject([{ path: ["weight"], code: "too_big" }]);
    expect(JSON.parse((await call("run", "missing")).raw).error.json.data.inputIssues).toBeNull();
  });
  it("a check that failed inside our own code is our side, not the form", async () => {
    expect(await call("run", "ownCheck")).toMatchObject({ message: UNEXPECTED_ERR_MSG, code: "INTERNAL_SERVER_ERROR", httpStatus: 500 });
  });
});

describe("the log keeps it", () => {
  it("which call failed, why, and where in our code; never the values", async () => {
    await call("run", "query");
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatch(/^\[tRPC\] run failed \(database, ER_LOCK_DEADLOCK\) \| at .*memberError\.test/);
    await call("run", "bug");
    expect(logged[1]).toContain("TypeError: Cannot read properties of undefined (reading 'name')");
    expect(logged[1]).toContain("memberError.test");
    await call("run", "prefixed");
    expect(logged[2]).toContain("(database)");
    expect(logged.join("\n")).not.toContain(PERSON);
  });

  it("nothing for a refusal, or for a stream the person stopped", async () => {
    await call("run", "missing");
    await call("number", { weight: 90 });
    noteFailure("[stream] /x", Object.assign(new Error("aborted"), { name: "AbortError" }));
    expect(logged).toEqual([]);
    noteFailure("[stream] /x", "text");
    expect(logged).toEqual(["[stream] /x failed (text)"]);
  });
});

describe("streamed answers", () => {
  const read = async (when: string) => {
    const r = await fetch(`${base}/stream/${when}`, { headers: { "x-workspace-id": "2" } });
    return { status: r.status, text: await r.text() };
  };

  it("fail in plain words before, during and after", async () => {
    expect(await read("before")).toEqual({ status: 400, text: JSON.stringify({ error: UNEXPECTED_ERR_MSG }) });
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatch(/^\[stream\] \/stream\/before failed \(database, ER_LOCK_DEADLOCK\)/);
    expect((await read("after")).text).toContain(`data: ${JSON.stringify({ type: "error", error: UNEXPECTED_ERR_MSG })}`);
    h.stream = async function* () { yield "Hel"; throw failedQuery(); };
    const during = await read("during");
    expect(during.text).toContain(`data: ${JSON.stringify({ type: "error", error: UNEXPECTED_ERR_MSG })}`);
    expect(during.text).not.toContain("Failed query");
    expect(logged.some((l) => l.startsWith("[stream] /stream/during failed (database, ER_LOCK_DEADLOCK)"))).toBe(true);
  });

  it("a refusal before it starts is sent as written, and is nothing for the log", async () => {
    expect(await read("refused")).toEqual({ status: 400, text: JSON.stringify({ error: "Pick an account first." }) });
    expect(logged).toEqual([]);
  });

  it("keep the provider's own words", async () => {
    h.stream = async function* () { yield "Hel"; throw new Error("This workspace has reached its monthly AI budget"); };
    expect((await read("during")).text).toContain("This workspace has reached its monthly AI budget");
  });
});

describe("a connected assistant", () => {
  it("is told in plain words too", async () => {
    h.getDb = async () => { throw failedQuery(); };
    const { MCP_TOOLS } = await import("./mcp/server");
    const owner = { userId: 1, workspaceId: 2, user: { id: 1, role: "user" } } as never;
    const r: any = await handleRpc(owner, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: MCP_TOOLS[0].name, arguments: {} } } as never);
    expect(r.result.isError).toBe(true);
    expect(r.result.content[0].text).toBe(UNEXPECTED_ERR_MSG);
    expect(logged.some((l) => l.startsWith("[mcp] tool failed (database, ER_LOCK_DEADLOCK)"))).toBe(true);
  }, 60_000);
});

describe("the message itself", () => {
  it("falls back when there is none", () => {
    expect(memberMessage(new Error(""), "Stream failed")).toBe("Stream failed");
    expect(memberMessage("text", "Stream failed")).toBe("Stream failed");
    expect(memberMessage(null)).toBe(UNEXPECTED_ERR_MSG);
    expect(memberMessage(caught(broken), "Stream failed")).toBe(UNEXPECTED_ERR_MSG);
  });
});

describe("where tRPC's log line does not reach", () => {
  it("what was replaced is logged, and what somebody wrote is not", () => {
    expect(tellMember("[x]", caught(broken))).toBe(UNEXPECTED_ERR_MSG);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain("[x] failed (TypeError: Cannot read properties of undefined (reading 'name'))");
    expect(tellMember("[x]", new Error("Pick an account first."))).toBe("Pick an account first.");
    expect(logged).toHaveLength(1);
  });
});

describe("the wiring", () => {
  const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");

  it("the server logs a failed call", () => {
    const at = read("server/_core/index.ts").split("createExpressMiddleware({");
    expect(at).toHaveLength(2);
    expect(at[1].split("})")[0]).toContain("onError: noteFailedCall,");
  });

  it("the in-app assistant tells a member through it, in all three places", () => {
    const src = read("server/routers/assistant.ts");
    expect(src).toContain("const emsg = tellMember(`[assistant] ${name}`, e, \"failed\").slice(0, 200);");
    expect(src).toContain("notSent.push(`#${id} (${tellMember(\"[assistant] meeting invite\", e).slice(0, 80)})`);");
    expect(src).toContain("const msg = tellMember(\"[assistant] approved action\", e);");
  });

  it("no web route sends an error's own message", () => {
    const files = [
      ...readdirSync(__dirname).filter((f) => /StreamRoute\.ts$/.test(f)).map((f) => `server/${f}`),
      "server/_core/streamHelpers.ts", "server/emailTracking.ts", "server/mcp/server.ts",
    ];
    expect(files.length).toBeGreaterThanOrEqual(8);
    for (const f of files) {
      const src = read(f);
      // Its own check, or the shared stream that has it.
      expect(src, f).toMatch(/memberMessage\(|tellMember\(|runSSEStream\(/);
      expect(src, f).not.toMatch(/error: (String\(e|\(?(e|err)( as Error\))?\??\.message)/);
      expect(src, f).not.toMatch(/const message = (e|err) instanceof Error/);
    }
  });
});
