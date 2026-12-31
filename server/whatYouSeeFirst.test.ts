/**
 * What a member meets on opening Velocity (2026-12-31).
 *
 *   1 · What's new had 69 entries on one day and 140 in a week, all alike. It
 *       names and opens with the few that matter; the rest are folded.
 *   2 · Elsie's pane lies over the page where there is no room beside it. An
 *       account that left it open on a desktop found every page covered on a
 *       phone: there it opens only when asked for, and isn't remembered.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ saved: [] as unknown[], asked: [] as Array<{ enabled?: boolean }>, went: [] as string[], prompts: [] as string[], clicks: new Map<string, () => void>() }));
vi.mock("@/lib/trpc", () => ({
  trpc: new Proxy({}, {
    get: (_t, ns: string) => ns === "useUtils" ? () => new Proxy({}, { get: () => new Proxy({}, { get: () => ({ invalidate: () => {}, setData: () => {} }) }) }) : new Proxy({}, {
      get: (_u, proc: string) => ({
        useQuery: (_i: unknown, o?: { enabled?: boolean }) => {
          if (ns === "elsieAssist" && proc === "get") { h.asked.push(o ?? {}); return { data: o?.enabled ? { suggestions: [{ id: "s1", kind: "replies_waiting", title: "Two replies wait", why: "Since Monday.", action: { type: "navigate", label: "Open the Inbox", href: "/v2/inbox" } }], muted: [], passes: null } : undefined }; }
          if (ns === "elsieAssist" && proc === "prefs") return { data: { open: true, muted: [] } };
          return { data: undefined };
        },
        useMutation: () => ({ mutate: (v: unknown) => { h.saved.push([`${ns}.${proc}`, v]); }, isPending: false }),
      }),
    }),
  }),
}));
vi.mock("wouter", () => ({ useLocation: () => ["/v2/home", (to: string) => { h.went.push(to); }], useSearch: () => "", Link: ({ children }: any) => createElement("a", null, children) }));
vi.mock("@/hooks/useWorkspaceRole", () => ({ useWorkspaceRole: () => ({ isAdmin: false }) }));
vi.mock("@/lib/assistantStore", () => ({ assistantStore: { open: () => {}, ask: (p: string) => { h.prompts.push(p); } } }));
vi.mock("@/components/usip/Elsie", () => ({ ELSIE_NAME: "Elsie" }));
// Buttons are found by their name and pressed through their handler: there is no browser here.
vi.mock("react/jsx-dev-runtime", async (a) => {
  const real = await a<typeof import("react/jsx-dev-runtime")>();
  const text = (c: any): string => c == null || typeof c === "boolean" ? "" : Array.isArray(c) ? c.map(text).join("") : typeof c === "object" ? text(c.props?.children) : String(c);
  return {
    ...real,
    jsxDEV: (type: any, props: any, ...rest: any[]) => {
      if (type === "button" && props?.onClick) h.clicks.set(String(props["aria-label"] ?? text(props.children)), props.onClick);
      return (real as any).jsxDEV(type, props, ...rest);
    },
  };
});

import { WHATS_NEW, WHATS_NEW_SHORT, whatsNewParts, whatsNewThisWeek, type WhatsNewEntry } from "@shared/whatsNew";
import { bannerSummary, EntryList } from "../client/src/components/usip/WhatsNew";
import { ElsieAssistButton, ElsieAssistPane } from "../client/src/components/usip/ElsieAssistPane";
import { assistPaneStore } from "../client/src/lib/assistPaneStore";

const E = (id: string, main?: true): WhatsNewEntry => ({ id, at: "2026-12-31T00:00:00Z", title: `T-${id}`, body: `B-${id}`, ...(main ? { main } : {}) });
const many = [E("a"), E("b", true), E("c"), E("d"), E("e", true), E("f"), E("g"), E("h")];

describe("What's new", () => {
  it("opens with the main entries, and keeps the order within both", () => {
    const { first, smaller } = whatsNewParts(many);
    expect(first.map((e) => e.id)).toEqual(["b", "e"]);
    expect(smaller.map((e) => e.id)).toEqual(["a", "c", "d", "f", "g", "h"]);
  });
  it("a short list is shown whole; a long one without a main entry opens with its newest", () => {
    expect(whatsNewParts(many.slice(0, WHATS_NEW_SHORT))).toEqual({ first: many.slice(0, WHATS_NEW_SHORT), smaller: [] });
    const plain = many.map(({ main: _m, ...e }) => e);
    expect(whatsNewParts(plain).first.map((e) => e.id)).toEqual(["a", "b", "c", "d", "e", "f"]);
    expect(whatsNewParts(plain).smaller.map((e) => e.id)).toEqual(["g", "h"]);
  });
  it("the banner names what matters, and counts everything else", () => {
    expect(bannerSummary(many)).toBe("T-b, T-e and 6 more");
    expect(bannerSummary([E("x"), E("y", true)])).toBe("T-x and T-y");
    expect(bannerSummary([E("a"), E("c"), E("d"), E("f"), E("g"), E("h"), E("b", true)])).toBe("T-b, T-a and 5 more");
  });
  it("the smaller ones are behind a button that says how many", () => {
    const html = renderToStaticMarkup(createElement(EntryList, { entries: many, onOpen: () => {} }));
    expect(html).toContain("T-b");
    expect(html).not.toContain("T-a");
    expect(html).toMatch(/<button[^>]*aria-expanded="false"[^>]*>.*6 smaller improvements<\/button>/);
    expect(renderToStaticMarkup(createElement(EntryList, { entries: many.slice(0, 3), onOpen: () => {} }))).not.toContain("<button");
  });
  it("the main ones stay few: a list of everything is what this replaced", () => {
    const main = WHATS_NEW.filter((e) => e.main);
    expect(main.length).toBeGreaterThan(5);
    expect(main.length / WHATS_NEW.length).toBeLessThan(0.25);
    // The week that brought it on.
    const week = whatsNewThisWeek(new Date("2026-12-31T23:00:00Z"));
    expect(week.length).toBeGreaterThan(100);
    expect(whatsNewParts(week).first.length).toBeLessThanOrEqual(30);
  });
});

/** A window this wide, as far as the pane can tell. */
function windowOf(width: number) {
  const store = new Map<string, string>();
  vi.stubGlobal("window", { matchMedia: (q: string) => ({ matches: width >= Number(/min-width: (\d+)px/.exec(q)![1]), addEventListener: () => {}, removeEventListener: () => {} }) });
  vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } });
  return store;
}
const pane = () => renderToStaticMarkup(createElement(ElsieAssistPane));
const press = (name: string) => { h.clicks.clear(); renderToStaticMarkup(createElement(ElsieAssistButton)); pane(); const f = h.clicks.get(name); expect(f, name).toBeTypeOf("function"); f!(); };
const OPEN = "Open Elsie Assist, her suggestions for this page", CLOSE = "Close Elsie Assist, her suggestions for this page";

describe("Elsie's pane", () => {
  beforeEach(() => {
    h.saved = []; h.asked = []; h.went = []; h.prompts = []; windowOf(1440);
    // An account that left it open on a desktop, on a page just loaded.
    assistPaneStore.setOpen(true); assistPaneStore.setOver(false);
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("on a wide screen: beside the page, as it was left, and the choice is saved", () => {
    expect(pane()).toContain('data-tour-id="elsie-assist-pane"');
    press(CLOSE);
    expect(pane()).toBe("");
    expect(h.saved).toEqual([["elsieAssist.setPrefs", { open: false }]]);
    press(OPEN);
    expect(h.saved.at(-1)).toEqual(["elsieAssist.setPrefs", { open: true }]);
    expect(pane()).not.toBe("");
  });

  it("on a phone: not on screen until asked for, and it asks the server for nothing", () => {
    windowOf(375);
    expect(pane()).toBe("");
    expect(h.asked.every((o) => o.enabled === false)).toBe(true);
    press(OPEN);
    expect(pane()).toContain("Two replies wait");
  });

  it("on a phone: opening and closing it changes nothing for the desktop", () => {
    const kept = windowOf(375);
    press(OPEN); press(CLOSE);
    expect(pane()).toBe("");
    expect(h.saved).toEqual([]);
    expect(kept.size).toBe(0);
    windowOf(1440);
    expect(pane()).not.toBe("");
  });

  it("on a phone: following a suggestion takes it off the page it leads to; beside the page it stays", () => {
    windowOf(375);
    press(OPEN);
    press("Open the Inbox");
    expect(h.went).toEqual(["/v2/inbox"]);
    expect(pane()).toBe("");
    windowOf(1440);
    press("Open the Inbox");
    expect(pane()).not.toBe("");
  });

  it("a column from exactly the width its classes say", () => {
    windowOf(1279); expect(pane()).toBe("");
    windowOf(1280); expect(pane()).toContain("xl:static");
  });
});
