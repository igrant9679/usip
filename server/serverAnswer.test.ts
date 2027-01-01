/**
 * A server that doesn't answer is said in words a person can act on
 * (2027-01-01). Run through the client the app uses, because what people read
 * is what that client makes of the answer.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createTRPCClient, httpBatchLink } from "@trpc/client";
import superjson from "superjson";
import { NO_ANSWER, SERVER_BUSY, TOO_BIG, TOO_MUCH_AT_ONCE, answerOf } from "../client/src/lib/serverAnswer";
import { isPassingFault, shouldRetryQuery } from "../client/src/lib/queryRetry";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const html = (status: number) => new Response("<!DOCTYPE html><title>502</title>", { status, headers: { "content-type": "text/html" } });
const call = async (answer: () => Response | Promise<Response>, wrapped = true): Promise<any> => {
  const ask = async () => answer();
  const c: any = createTRPCClient<any>({ links: [httpBatchLink({ url: "http://app.example/api/trpc", transformer: superjson, fetch: () => (wrapped ? answerOf(ask) : ask()) as any })] });
  try { return { ok: await c.things.list.query({}) }; } catch (e) { return e; }
};
const dropped = () => { throw new TypeError("Failed to fetch"); };

describe("when the server doesn't answer", () => {
  it("a dropped connection, a restart page and a busy gateway each say what to do", async () => {
    expect((await call(dropped)).message).toBe(NO_ANSWER);
    expect((await call(() => html(502))).message).toBe(SERVER_BUSY);
    expect((await call(() => json({ status: "error", code: 502, message: "Application failed to respond" }, 502))).message).toBe(SERVER_BUSY);
    // The app's own page in place of an answer, with a 200.
    expect((await call(() => html(200))).message).toBe(SERVER_BUSY);
    expect((await call(() => new Response("slow down", { status: 429 }))).message).toBe(TOO_MUCH_AT_ONCE);
    expect((await call(() => new Response("", { status: 413 }))).message).toBe(TOO_BIG);
  });
  it("as the client alone would have said it", async () => {
    expect((await call(dropped, false)).message).toBe("Failed to fetch");
    expect((await call(() => html(502), false)).message).toMatch(/not valid JSON/);
  });
  it("a limit's own words are read, where they used to be lost", async () => {
    const limit = () => json({ error: { message: "You're sending messages very quickly — please wait a moment.", code: -32029 } }, 429);
    expect((await call(limit)).message).toBe("You're sending messages very quickly — please wait a moment.");
    expect((await call(limit, false)).message).not.toContain("very quickly");
  });
  it("our own answers and refusals pass as they are, with their code", async () => {
    expect((await call(() => json([{ result: { data: { json: [1, 2] } } }]))).ok).toEqual([1, 2]);
    const e = await call(() => json([{ error: { json: { message: "This form is closed.", code: -32004, data: { code: "NOT_FOUND", httpStatus: 404 } } } }], 404));
    expect(e.message).toBe("This form is closed.");
    expect(e.data.httpStatus).toBe(404);
  });
  it("a request the page gave up on stays one", async () => {
    const gone = Object.assign(new Error("aborted"), { name: "AbortError" });
    await expect(answerOf(async () => { throw gone; })).rejects.toBe(gone);
  });
  it("is tried again, and no page takes it for a dead link", async () => {
    for (const a of [dropped, () => html(502)]) {
      const e = await call(a);
      expect(isPassingFault(e)).toBe(true);
      expect(shouldRetryQuery(0, e)).toBe(true);
    }
  });
  it("every request goes through it", () => {
    expect(readFileSync("client/src/main.tsx", "utf8")).toContain("return answerOf(() => globalThis.fetch(input, {");
  });
});
