/**
 * The page asks again by itself until the server answers, then stops
 * (2026-12-27). The real React Query, which only runs an interval in a
 * browser, so a window has to exist before it is imported.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => { (globalThis as any).window ??= {}; });

import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { SESSION_CHECK_ERR_MSG } from "@shared/const";
import { RECONNECT_EVERY_MS, neverAnswered, reconnectInterval } from "../client/src/lib/connection";
import { MAX_QUERY_RETRIES, MAX_SESSION_CHECK_RETRIES, isSessionCheckError, shouldRetryQuery } from "../client/src/lib/queryRetry";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const watch = (answers: Array<unknown>) => {
  let calls = 0;
  const client = new QueryClient();
  const observer = new QueryObserver(client, {
    queryKey: ["me"], retry: false, refetchOnWindowFocus: false, refetchInterval: reconnectInterval,
    queryFn: async () => { const a = answers[Math.min(calls++, answers.length - 1)]; if (a instanceof Error) throw a; return a; },
  });
  const seen: boolean[] = [];
  const stop = observer.subscribe((r) => { seen.push(neverAnswered(r)); });
  return { calls: () => calls, now: () => observer.getCurrentResult(), seen, observer, stop: () => { stop(); client.clear(); } };
};

describe("reconnecting", () => {
  it("keeps asking while nothing has answered, and stops once something does", async () => {
    const w = watch([new Error("down"), new Error("down"), { id: 1 }]);
    await vi.advanceTimersByTimeAsync(0);
    expect(neverAnswered(w.now())).toBe(true);
    await vi.advanceTimersByTimeAsync(RECONNECT_EVERY_MS);
    expect(w.calls()).toBe(2);
    await vi.advanceTimersByTimeAsync(RECONNECT_EVERY_MS);
    expect(w.calls()).toBe(3);
    expect(w.now().data).toEqual({ id: 1 });
    expect(neverAnswered(w.now())).toBe(false);
    await vi.advanceTimersByTimeAsync(RECONNECT_EVERY_MS * 5);
    expect(w.calls(), "no polling once it has answered").toBe(3);
    w.stop();
  });

  it("does not flicker back to loading between tries", async () => {
    const w = watch([new Error("down")]);
    await vi.advanceTimersByTimeAsync(RECONNECT_EVERY_MS * 3);
    const first = w.seen.indexOf(true);
    expect(first).toBeGreaterThan(-1);
    expect(w.seen.slice(first).every(Boolean)).toBe(true);
    w.stop();
  });

  it("'nobody is signed in' is an answer: it shows the form and is not asked again", async () => {
    const w = watch([null]);
    await vi.advanceTimersByTimeAsync(RECONNECT_EVERY_MS * 3);
    expect(w.calls()).toBe(1);
    expect(neverAnswered(w.now())).toBe(false);
    w.stop();
  });

  it("an outage that ends with 'nobody is signed in' ends the reconnecting too", async () => {
    const w = watch([new Error("down"), null]);
    await vi.advanceTimersByTimeAsync(0);
    expect(neverAnswered(w.now())).toBe(true);
    await vi.advanceTimersByTimeAsync(RECONNECT_EVERY_MS * 4);
    expect(neverAnswered(w.now())).toBe(false);
    expect(w.calls()).toBe(2);
    w.stop();
  });

  it("an ordinary first load is loading, not reconnecting, however long it takes", async () => {
    const w = watch([new Promise(() => {})]);
    await vi.advanceTimersByTimeAsync(RECONNECT_EVERY_MS * 3);
    expect(w.now().isLoading).toBe(true);
    expect(neverAnswered(w.now())).toBe(false);
    w.stop();
  });

  it("a refresh that fails later keeps the person on their page", async () => {
    const w = watch([{ id: 1 }, new Error("down")]);
    await vi.advanceTimersByTimeAsync(0);
    await w.observer.refetch();
    expect(w.now().isError).toBe(true);
    expect(w.now().data).toEqual({ id: 1 });
    expect(neverAnswered(w.now())).toBe(false);
    await vi.advanceTimersByTimeAsync(RECONNECT_EVERY_MS * 3);
    expect(w.calls()).toBe(2);
    w.stop();
  });
});

describe("everything else on the page waits out the outage", () => {
  const unchecked = { message: SESSION_CHECK_ERR_MSG, data: { httpStatus: 503, code: "SERVICE_UNAVAILABLE" } };

  it("is tried for longer than the outage seen, and then gives up", () => {
    expect(isSessionCheckError(unchecked)).toBe(true);
    expect(isSessionCheckError(new TypeError("Failed to fetch"))).toBe(false);
    expect(isSessionCheckError(null)).toBe(false);
    expect(shouldRetryQuery(MAX_SESSION_CHECK_RETRIES - 1, unchecked)).toBe(true);
    expect(shouldRetryQuery(MAX_SESSION_CHECK_RETRIES, unchecked)).toBe(false);
    // React Query waits 1, 2, 4, 8 … seconds between tries.
    const waited = Array.from({ length: MAX_SESSION_CHECK_RETRIES }, (_, i) => Math.min(2 ** i, 30)).reduce((a, b) => a + b, 0);
    expect(waited).toBeGreaterThan(21);
  });

  it("another server error still gets the usual three", () => {
    expect(shouldRetryQuery(MAX_QUERY_RETRIES, { message: "boom", data: { httpStatus: 500 } })).toBe(false);
  });
});
