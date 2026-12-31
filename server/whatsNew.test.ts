/**
 * What's new (owner, 2026-12-09): the entries members read, which of them the
 * banner shows (since the last look, or the last week), and marking it seen
 * per person.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => ({ db: null as any }));
vi.mock("./db", async (importActual) => ({
  ...(await importActual<typeof import("./db")>()),
  getDb: async () => h.db,
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { WHATS_NEW, WHATS_NEW_WEEK_MS, whatsNewSince, whatsNewThisWeek, type WhatsNewEntry } from "@shared/whatsNew";
import { bannerSummary, unseenEntries } from "../client/src/components/usip/WhatsNew";

const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];
const VENDOR_NAMES = /apollo|quick\s?enrich|warmy\s?sender|lead\s?ocean|hunter\.io|zoominfo|unipile/i;

function caller(userId: number | null) {
  return appRouter.createCaller({
    user: userId == null ? null : rows("users").find((u) => u.id === userId),
    req: { protocol: "https", headers: {} },
    res: { clearCookie: () => {} },
  } as unknown as TrpcContext);
}

beforeEach(() => {
  h.db = makeSqlFakeDb({});
  const u = (id: number) => ({ id, openId: `o${id}`, name: `U${id}`, email: `${id}@x.example`, role: "user", loginMethod: "password", sessionVersion: 0, whatsNewSeenAt: null, createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() });
  rows("users").push(u(1), u(2));
});

const E = (id: string, at: string): WhatsNewEntry => ({ id, at, title: id, body: "b" });

describe("the entries", () => {
  it("have unique ids, real times, newest first", () => {
    expect(new Set(WHATS_NEW.map((e) => e.id)).size).toBe(WHATS_NEW.length);
    const t = WHATS_NEW.map((e) => new Date(e.at).getTime());
    expect(t.every((x) => Number.isFinite(x))).toBe(true);
    expect(t).toEqual([...t].sort((a, b) => b - a));
    for (const e of WHATS_NEW) expect(e.at, e.id).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  });

  it("are not dated ahead: an entry stays hidden until its time, so one dated tomorrow tells nobody today", () => {
    // Can only start passing as time goes by, never stop.
    for (const e of WHATS_NEW) expect(new Date(e.at).getTime(), e.id).toBeLessThan(Date.now() + 2 * 3_600_000);
  });

  it("are written for members: plain text, no vendor names, links to real pages", () => {
    const routes = [...read("client/src/App.tsx").matchAll(/<Route path="([^"]+)"/g)].map((m) => m[1]);
    for (const e of WHATS_NEW) {
      expect(`${e.title} ${e.body}`, e.id).not.toMatch(VENDOR_NAMES);
      expect(e.title.length, e.id).toBeLessThanOrEqual(70);
      expect(e.body.length, e.id).toBeLessThanOrEqual(400);
      if (e.href) {
        expect(e.href, e.id).toMatch(/^\/[^/]/);
        const path = e.href.split("?")[0];
        const matches = routes.some((r) => {
          const re = new RegExp(`^${r.replace(/\/:[^/]+\?/g, "(?:/[^/]+)?").replace(/:[^/]+/g, "[^/]+")}$`);
          return re.test(path);
        });
        expect(matches, `${e.id} → ${path}`).toBe(true);
      }
    }
  });
});

describe("which entries show", () => {
  const list = [E("c", "2026-12-09T12:00:00Z"), E("b", "2026-12-05T12:00:00Z"), E("a", "2026-11-20T12:00:00Z")];

  it("since a time: strictly newer; everything when never", () => {
    expect(whatsNewSince("2026-12-05T12:00:00Z", list).map((e) => e.id)).toEqual(["c"]);
    expect(whatsNewSince("2026-12-01T00:00:00Z", list).map((e) => e.id)).toEqual(["c", "b"]);
    expect(whatsNewSince(null, list).map((e) => e.id)).toEqual(["c", "b", "a"]);
  });

  it("this week: the last seven days, nothing in the future", () => {
    expect(whatsNewThisWeek(new Date("2026-12-10T00:00:00Z"), list).map((e) => e.id)).toEqual(["c", "b"]);
    expect(whatsNewThisWeek(new Date("2026-12-09T11:00:00Z"), list).map((e) => e.id)).toEqual(["b"]);
    expect(whatsNewThisWeek(new Date("2026-12-20T00:00:00Z"), list)).toEqual([]);
  });

  it("the banner: since the last look, or the last week for someone who never looked, never an entry not yet live", () => {
    const newest = WHATS_NEW[0];
    const at = new Date(newest.at).getTime();
    expect(unseenEntries(null, at + 1000).map((e) => e.id)).toEqual(whatsNewThisWeek(new Date(at + 1000)).map((e) => e.id));
    expect(unseenEntries(new Date(at + 1), at + 1000)).toEqual([]);
    // Entries shipped together share a time; all of them are new.
    expect(unseenEntries(new Date(at - 1), at + 1000).map((e) => e.id)).toEqual(WHATS_NEW.filter((e) => e.at === newest.at).map((e) => e.id));
    expect(unseenEntries(new Date(at - 1), at + 1000).map((e) => e.id)).toContain(newest.id);
    expect(unseenEntries(new Date(at - 1), at - 1)).toEqual([]);
    expect(unseenEntries(null, at + WHATS_NEW_WEEK_MS * 10)).toEqual([]);
  });

  it("somebody who never looked isn't told what changed before they joined", () => {
    const at = new Date(WHATS_NEW[0].at).getTime(), now = at + 1000;
    expect(unseenEntries(null, now, new Date(at + 1))).toEqual([]);
    expect(unseenEntries(null, now, new Date(at - 1)).map((e) => e.id)).toEqual(WHATS_NEW.filter((e) => e.at === WHATS_NEW[0].at).map((e) => e.id));
    // Joined long ago: the last week, as before. Looked since: that is what counts.
    expect(unseenEntries(null, now, "2026-04-01T00:00:00Z")).toEqual(unseenEntries(null, now));
    expect(unseenEntries(new Date(at - 1), now, new Date(at + 1)).length).toBeGreaterThan(0);
  });

  it("the banner names two and counts the rest", () => {
    const [a, b, c] = list;
    expect(bannerSummary([a])).toBe("c");
    expect(bannerSummary([a, b])).toBe("c and b");
    expect(bannerSummary([a, b, c])).toBe("c, b and 1 more");
  });
});

describe("seen, per person", () => {
  it("starts unseen, marks only the caller, and needs a sign-in", async () => {
    const joinedAt = rows("users").find((u) => u.id === 1).createdAt;
    expect(await caller(1).whatsNew.status()).toEqual({ seenAt: null, joinedAt });
    const before = Date.now();
    const r = await caller(1).whatsNew.markSeen();
    expect(new Date(r.seenAt).getTime()).toBeGreaterThanOrEqual(before);
    expect(new Date((await caller(1).whatsNew.status()).seenAt!).getTime()).toBe(new Date(r.seenAt).getTime());
    expect((await caller(2).whatsNew.status()).seenAt).toBeNull();
    expect(rows("users").find((u) => u.id === 2).whatsNewSeenAt).toBeNull();
    await expect(caller(null).whatsNew.status()).rejects.toThrow();
    await expect(caller(null).whatsNew.markSeen()).rejects.toThrow();
  });
});

describe("wiring", () => {
  it("every page shows the banner, and Help opens the list any time", () => {
    expect(read("client/src/components/usip/Shell.tsx")).toContain("        <WhatsNewBanner />\n");
    expect(read("client/src/components/usip/HelpDrawer.tsx")).toContain("onClick={() => { onClose(); openWhatsNew(); }}");
    expect(read("client/src/components/usip/WhatsNew.tsx")).toContain("unseenEntries(status.data.seenAt, Date.now(), status.data.joinedAt)");
    expect(read("server/_core/rawMigrations.ts")).toContain("ALTER TABLE `users` ADD COLUMN `whatsNewSeenAt` timestamp NULL");
  });
});
