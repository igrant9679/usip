/**
 * Kept drafts come along when the tab reloads (2026-12-31): lib/lazyChunk
 * reloads it by itself after an update, and every unfinished reply went with it.
 */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const src = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const KEY = "usip_kept_over_reload";
type Drafts = typeof import("../client/src/lib/keptDrafts");
const letter = (over: object = {}) => ({ to: "ada@example.com", cc: "", subject: "Hello", body: "<p>Hi</p>", attachments: [], forwarded: [], ai: "", ...over });

/** One browser tab: its session storage outlives each page load, and nothing else does. */
class Tab {
  store = new Map<string, string>();
  room = Infinity;
  blocked = false;
  reload = vi.fn();
  private on = new Map<string, Set<(e: any) => void>>();
  async load(how: string, now = 0): Promise<Drafts> {
    this.on.clear();
    const check = () => { if (this.blocked) throw new Error("blocked"); };
    vi.stubGlobal("sessionStorage", {
      getItem: (k: string) => { check(); return this.store.get(k) ?? null; },
      setItem: (k: string, v: string) => { check(); if (v.length > this.room) throw new Error("QuotaExceededError"); this.store.set(k, v); },
      removeItem: (k: string) => { check(); this.store.delete(k); },
    });
    vi.stubGlobal("window", {
      location: { reload: this.reload },
      addEventListener: (t: string, f: any) => { if (!this.on.has(t)) this.on.set(t, new Set()); this.on.get(t)!.add(f); },
      removeEventListener: (t: string, f: any) => { this.on.get(t)?.delete(f); },
    });
    vi.resetModules();
    const drafts = await import("../client/src/lib/keptDrafts");
    drafts.carryDraftsOverReloads(how, now);
    return drafts;
  }
  leave(now = 0) { vi.setSystemTime(now); for (const f of this.on.get("pagehide") ?? []) f({}); }
  asks() { let asked = false; for (const f of this.on.get("beforeunload") ?? []) f({ preventDefault: () => { asked = true; } }); return asked; }
}

describe("a reload brings unfinished text along", () => {
  let tab: Tab;
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(0); tab = new Tab(); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("a reply, a note and an email with its file are back, and storage is empty again", async () => {
    const a = await tab.load("navigate");
    a.keepDraft("chat:1", "Half a reply");
    a.keepDraft("note:lead:7", "Half a note");
    const file = { filename: "offer.pdf", contentType: "application/pdf", content: "AAAA", size: 3 };
    a.keepEmail("new:4", letter({ attachments: [file] }));
    tab.leave(1000);
    const b = await tab.load("reload", 3000);
    expect([b.keptDraft("chat:1"), b.keptDraft("note:lead:7"), b.keptEmail("new:4")]).toEqual(["Half a reply", "Half a note", letter({ attachments: [file] })]);
    expect(tab.store.size).toBe(0);
    // The browser goes on warning before the tab is closed.
    expect(tab.asks()).toBe(true);
  });

  it("not after a sign-in or any other new page load, and nothing stays behind", async () => {
    for (const how of ["navigate", "back_forward", undefined as unknown as string]) {
      const a = await tab.load("navigate");
      a.keepDraft("chat:1", "Private");
      tab.leave();
      // An absent entry must not count as a reload either.
      if (how === undefined) vi.stubGlobal("performance", { getEntriesByType: () => [], now: () => 0 });
      const b = await tab.load(how);
      expect([b.keptDraft("chat:1"), tab.store.size], String(how)).toEqual(["", 0]);
      // Nor on the reload after that one.
      tab.leave();
      expect((await tab.load("reload")).keptDraft("chat:1")).toBe("");
    }
  });

  it("not when it is old, as in a tab opened again days later", async () => {
    (await tab.load("navigate")).keepDraft("chat:1", "Old");
    tab.leave(0);
    expect((await tab.load("reload", 2 * 60_000)).keptDraft("chat:1")).toBe("");
    expect(tab.store.size).toBe(0);
  });

  it("signing out leaves nothing to bring along", async () => {
    const a = await tab.load("navigate");
    a.keepDraft("chat:1", "Private");
    tab.leave(); // a page put aside, not gone
    a.forgetDrafts();
    expect(tab.store.size).toBe(0);
    tab.leave();
    expect((await tab.load("reload")).keptDraft("chat:1")).toBe("");
  });

  it("what was sent or cleared since the last time doesn't come back", async () => {
    const a = await tab.load("navigate");
    a.keepDraft("chat:1", "Sent already");
    tab.leave();
    a.draftSent("chat:1", "Sent already");
    tab.leave();
    expect((await tab.load("reload")).keptDraft("chat:1")).toBe("");
  });

  it("a box still open, which keeps its text only as it closes, is asked for it first", async () => {
    const a = await tab.load("navigate");
    const closed = a.keepAtReload(() => a.keepEmail("new:4", letter({ subject: "Still open" })));
    tab.leave();
    const b = await tab.load("reload");
    expect(b.keptEmail("new:4")?.subject).toBe("Still open");
    // Velocity's own reload asks for it too, and so has nothing to warn about.
    const c = await tab.load("navigate");
    c.keepAtReload(() => c.keepEmail("new:4", letter()));
    c.reloadKeepingDrafts();
    expect([!!c.keptEmail("new:4"), tab.asks()]).toEqual([true, false]);
    // Closed since: not asked any more.
    closed();
    a.keepEmail("new:4", null);
    tab.leave();
    expect(a.keptEmail("new:4")).toBeUndefined();
  });

  it("damaged storage, or none, never stops the app from starting", async () => {
    tab.store.set(KEY, "{not json");
    expect((await tab.load("reload")).keptDraft("x")).toBe("");
    expect(tab.store.size).toBe(0);
    tab.blocked = true;
    const b = await tab.load("reload");
    b.keepDraft("chat:1", "Still works");
    expect(() => { tab.leave(); b.forgetDrafts(); }).not.toThrow();
  });
});

describe("Velocity's own reload", () => {
  let tab: Tab;
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(0); tab = new Tab(); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("doesn't ask about what comes along, and asks again if the page stayed after all", async () => {
    const a = await tab.load("navigate");
    a.keepEmail("new:4", letter());
    expect(tab.asks()).toBe(true);
    a.reloadKeepingDrafts();
    expect([tab.reload.mock.calls.length, tab.asks()]).toEqual([1, false]);
    vi.advanceTimersByTime(3000);
    expect(tab.asks()).toBe(true);
  });

  it("asks when a file is too large to come along, and still brings the rest", async () => {
    const a = await tab.load("navigate");
    a.keepDraft("chat:1", "Half a reply");
    a.keepEmail("small", letter());
    a.keepEmail("large", letter({ attachments: [{ filename: "a", contentType: "b", content: "A".repeat(5000), size: 5000 }] }));
    tab.room = 2000;
    a.reloadKeepingDrafts();
    expect(tab.asks()).toBe(true);
    tab.leave();
    const b = await tab.load("reload");
    expect([b.keptDraft("chat:1"), !!b.keptEmail("small"), !!b.keptEmail("large")]).toEqual(["Half a reply", true, false]);
  });

  it("asks when nothing can be stored at all", async () => {
    const a = await tab.load("navigate");
    a.keepEmail("new:4", letter());
    tab.blocked = true;
    a.reloadKeepingDrafts();
    expect(tab.asks()).toBe(true);
  });

  it("is the one every reload for a new version uses", () => {
    expect(src("client/src/lib/lazyChunk.ts")).toMatch(/reloadKeepingDrafts\(\);\n\s+return true;/);
    for (const p of ["client/src/lib/lazyChunk.ts", "client/src/components/UpdateBar.tsx", "client/src/components/ErrorBoundary.tsx"]) expect(src(p), p).not.toContain("location.reload");
    const main = src("client/src/main.tsx");
    expect(main).toMatch(/\ncarryDraftsOverReloads\(\);\n\ncreateRoot/);
  });
});

describe("pages that change without loading the whole app again", () => {
  it("a meeting in Calendar and a new mind map open in place", () => {
    expect(src("client/src/pages/usip/Calendar.tsx")).toContain('setLocation("/v2/meetings");');
    expect(src("client/src/pages/usip/Mindmaps.tsx")).toContain("setLocation(`/mindmaps/${data.id}`);");
    for (const p of ["Calendar", "Mindmaps"]) expect(src(`client/src/pages/usip/${p}.tsx`)).not.toMatch(/window\.location\.(assign|href =)/);
  });

});
