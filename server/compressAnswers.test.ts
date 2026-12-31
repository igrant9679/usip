/**
 * The API's answers are compressed for whoever takes it (2026-12-31): the
 * hosting compresses the page and its scripts, and left 583 KB of JSON on every
 * visit to Tasks as it was.
 *
 * Asked over a real connection, of the real tRPC middleware, in the order the
 * server mounts them.
 */
import express from "express";
import { readFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { gunzipSync } from "node:zlib";
import { initTRPC, TRPCError } from "@trpc/server";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { compressAnswers, takesGzip } from "./_core/compressAnswers";

const t = initTRPC.context<{ res: express.Response }>().create();
const LONG = Array.from({ length: 400 }, (_, i) => ({ id: i, title: `Réponse ${i} à lire ✓`, description: null }));
const router = t.router({
  long: t.procedure.query(() => LONG),
  short: t.procedure.query(() => "ok"),
  refused: t.procedure.query(() => { throw new TRPCError({ code: "FORBIDDEN", message: "No. ".repeat(500) }); }),
  signIn: t.procedure.input(z.object({ name: z.string() })).mutation(({ ctx, input }) => { ctx.res.cookie("session", "made-up", { httpOnly: true }); return { hello: input.name, LONG }; }),
});

let server: http.Server, port = 0, finished = 0, threw: unknown = null;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((_req, res, next) => { res.on("finish", () => { finished++; }); next(); });
  app.use("/api/trpc", compressAnswers, createExpressMiddleware({ router, createContext: ({ res }) => ({ res }) }));
  app.use("/events", compressAnswers, async (_req, res) => {
    res.setHeader("Content-Type", "text/event-stream");
    res.write("data: one\n\n");
    setTimeout(() => { res.write("data: two\n\n"); res.end(); }, 150);
  });
  app.use("/already", compressAnswers, (_req, res) => { res.setHeader("Content-Type", "application/json"); res.setHeader("Content-Encoding", "br"); res.end("x".repeat(5000)); });
  app.use("/empty", compressAnswers, (_req, res) => { res.status(204).end(); });
  app.use("/twice", compressAnswers, (_req, res) => { res.setHeader("Content-Type", "application/json"); res.write(JSON.stringify(LONG)); res.end(); res.write("more"); res.end("more"); });
  app.use("/twice-short", compressAnswers, (_req, res) => { res.setHeader("Content-Type", "application/json"); res.end('"ok"'); try { res.end(); } catch (e) { threw = e; } });
  app.use("/express", compressAnswers, (_req, res) => { res.json({ LONG }); });
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((r) => { server.close(() => r()); }));

type Got = { status: number; headers: http.IncomingHttpHeaders; raw: Buffer; chunks: Array<{ at: number; text: string }> };
const ask = (path: string, o: { accept?: string; method?: string; body?: unknown } = {}) => new Promise<Got>((resolve, reject) => {
  const started = Date.now();
  const req = http.request({ port, path, method: o.method ?? "GET", headers: { ...(o.accept === undefined ? {} : { "accept-encoding": o.accept }), ...(o.body ? { "content-type": "application/json" } : {}) } }, (res) => {
    const all: Buffer[] = [], chunks: Got["chunks"] = [];
    res.on("data", (d: Buffer) => { all.push(d); chunks.push({ at: Date.now() - started, text: d.toString() }); });
    res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, raw: Buffer.concat(all), chunks }));
  });
  req.on("error", reject);
  req.end(o.body ? JSON.stringify(o.body) : undefined);
});
const BROWSER = "gzip, deflate, br, zstd";
const read = (g: Got) => JSON.parse((g.headers["content-encoding"] === "gzip" ? gunzipSync(g.raw) : g.raw).toString("utf8"));

describe("an answer of the API", () => {
  it("comes compressed, a tenth of its size, and reads the same to the letter", async () => {
    const small = await ask("/api/trpc/long", { accept: BROWSER }), plain = await ask("/api/trpc/long");
    expect(small.headers["content-encoding"]).toBe("gzip");
    expect(plain.headers["content-encoding"]).toBeUndefined();
    expect(gunzipSync(small.raw).equals(plain.raw)).toBe(true);
    expect(small.raw.length * 8).toBeLessThan(plain.raw.length);
    expect(small.headers["content-length"]).toBe(String(small.raw.length));
    expect(small.headers["transfer-encoding"]).toBeUndefined();
    expect(small.headers["content-type"]).toBe("application/json");
    expect(read(small).result.data).toEqual(LONG);
  });

  it("several asked at once are one answer, with their own statuses", async () => {
    const g = await ask("/api/trpc/long,refused,short?batch=1&input=%7B%7D", { accept: BROWSER });
    expect(g.status).toBe(207);
    const [long, refused, short] = read(g);
    expect(long.result.data).toHaveLength(400);
    expect(refused.error.data.code).toBe("FORBIDDEN");
    expect(short.result.data).toBe("ok");
  });

  it("a refusal keeps its status, compressed or not", async () => {
    const g = await ask("/api/trpc/refused", { accept: BROWSER });
    expect([g.status, g.headers["content-encoding"], read(g).error.data.httpStatus]).toEqual([403, "gzip", 403]);
  });

  it("a sign-in's cookie arrives with it", async () => {
    const g = await ask("/api/trpc/signIn", { accept: BROWSER, method: "POST", body: { name: "Pat" } });
    expect(g.status).toBe(200);
    expect(g.headers["set-cookie"]?.[0]).toContain("session=made-up");
    expect(read(g).result.data.hello).toBe("Pat");
  });

  it("a short one goes as it is", async () => {
    const g = await ask("/api/trpc/short", { accept: BROWSER });
    expect(g.headers["content-encoding"]).toBeUndefined();
    expect(read(g).result.data).toBe("ok");
  });

  it("tells a cache that it depends on who asks, beside what tRPC tells it", async () => {
    for (const path of ["/api/trpc/long", "/api/trpc/short"]) {
      expect((await ask(path, { accept: BROWSER })).headers.vary!.toLowerCase().split(/, */).sort()).toEqual(["accept-encoding", "trpc-accept"]);
    }
  });

  it("goes plain to whoever doesn't take gzip, or refuses it", async () => {
    for (const accept of [undefined, "br", "gzip;q=0, br", "identity"]) {
      const g = await ask("/api/trpc/long", accept === undefined ? {} : { accept });
      expect(g.headers["content-encoding"], String(accept)).toBeUndefined();
      expect(read(g).result.data).toHaveLength(400);
    }
    expect(["gzip", "br, GZIP;q=0.5", "gzip; q=1.0"].map((a) => takesGzip(a))).toEqual([true, true, true]);
    expect(["", "x-gzip-not", "gzip;q=0.0"].map((a) => takesGzip(a))).toEqual([false, false, false]);
  });

  it("the server's own watchers hear it finish, once", async () => {
    const before = finished;
    await ask("/api/trpc/long", { accept: BROWSER });
    expect(finished).toBe(before + 1);
  });
});

it("an answer ended twice is sent once", async () => {
  const before = finished;
  expect(read(await ask("/twice", { accept: BROWSER }))).toEqual(LONG);
  await new Promise((r) => setTimeout(r, 50));
  expect(finished).toBe(before + 1);
  // A short one has gone by then: ending it again must not raise an error inside the API.
  expect(read(await ask("/twice-short", { accept: BROWSER }))).toBe("ok");
  expect(threw).toBeNull();
});

describe("what it leaves alone", () => {
  it("a stream of events goes out as it comes", async () => {
    const g = await ask("/events", { accept: BROWSER });
    expect(g.headers["content-encoding"]).toBeUndefined();
    expect(g.chunks.map((c) => c.text)).toEqual(["data: one\n\n", "data: two\n\n"]);
    expect(g.chunks[1]!.at - g.chunks[0]!.at).toBeGreaterThan(80);
  });
  it("an answer compressed already, and one with nothing in it", async () => {
    const g = await ask("/already", { accept: BROWSER });
    expect([g.headers["content-encoding"], g.raw.length]).toEqual(["br", 5000]);
    const e = await ask("/empty", { accept: BROWSER });
    expect([e.status, e.raw.length, e.headers["content-encoding"]]).toEqual([204, 0, undefined]);
  });
  it("works for express's own json() too", async () => {
    const g = await ask("/express", { accept: BROWSER });
    expect([g.headers["content-encoding"], g.headers["content-length"], read(g).LONG.length]).toEqual(["gzip", String(g.raw.length), 400]);
  });
});

describe("the server", () => {
  it("puts it before the API and after the guard on writes, and nowhere else", () => {
    const src = readFileSync("server/_core/index.ts", "utf8").replace(/\r\n/g, "\n");
    expect(src).toContain('  app.use("/api/trpc", trpcCsrfGuard);\n');
    expect(src).toMatch(/app\.use\(\s*"\/api\/trpc",\s*compressAnswers,\s*createExpressMiddleware\(/);
    expect(src.match(/\bcompressAnswers,/g)).toHaveLength(1);
  });
});
