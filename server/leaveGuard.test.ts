/**
 * Unsaved edits are asked about before their page goes away (2026-12-31).
 *
 * Some twenty places knew they had something unsaved; one asked, and only for a
 * link. These drive the guard itself against a made-up browser history, then
 * check that every page whose Save lights up for changes holds them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const h = vi.hoisted(() => ({ asked: [] as Array<{ title: string; description: string; go: () => void }>, went: [] as Array<[string, unknown]>, active: "2", reset: vi.fn() }));
vi.mock("@/components/usip/Common", () => ({
  confirmAction: (o: { title: string; description: string }, go: () => void) => { h.asked.push({ ...o, go }); },
}));
vi.mock("wouter/use-browser-location", () => ({
  navigate: (to: string, o?: unknown) => { h.went.push([to, o]); },
  useBrowserLocation: () => ["/here", () => {}],
}));

vi.mock("@/lib/activeWorkspace", async (a) => ({
  ...(await a<typeof import("../client/src/lib/activeWorkspace")>()), getActiveWorkspaceId: () => h.active, setActiveWorkspaceId: (id: number) => { h.active = String(id); },
}));
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({ resetQueries: h.reset }) }));
vi.mock("@/lib/trpc", () => ({ trpc: {
  useUtils: () => ({ workspace: { list: { invalidate: () => {} } } }),
  workspace: { list: { useQuery: () => ({ data: [{ id: 2, name: "Hill" }, { id: 4, name: "Lake" }], isLoading: false, errorUpdateCount: 0, refetch: () => {} }) } },
} }));

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { useWorkspace, WorkspaceProvider } from "../client/src/contexts/WorkspaceContext";
import { forgetDrafts, keepDraft, keepEmail } from "../client/src/lib/keptDrafts";
import { askBeforeLeaving, askBeforeSigningOut, dropUnsaved, holdPage, installLeaveGuard, samePage, UNSAVED_MESSAGE, unsavedMessage, useGuardedLocation } from "../client/src/lib/leaveGuard";

const ROOT = join(__dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8").replace(/\r\n/g, "\n");

beforeEach(() => { h.asked.length = 0; h.went.length = 0; dropUnsaved(); });
afterEach(() => vi.unstubAllGlobals());

describe("what is held", () => {
  it("nothing at first; the latest hold speaks; letting go of it leaves the other", () => {
    expect(unsavedMessage()).toBeNull();
    const a = holdPage("A");
    const b = holdPage();
    expect(unsavedMessage()).toBe(UNSAVED_MESSAGE);
    b();
    expect(unsavedMessage()).toBe("A");
    a();
    expect(unsavedMessage()).toBeNull();
  });

  it("a deleted record's edits are let go of, and its own release does no harm after", () => {
    const a = holdPage("A");
    dropUnsaved();
    expect(unsavedMessage()).toBeNull();
    a();
    expect(unsavedMessage()).toBeNull();
  });

  it("asks only when something is held, and goes only on a yes", () => {
    const go = vi.fn();
    askBeforeLeaving(go);
    expect(go).toHaveBeenCalledTimes(1);
    expect(h.asked).toEqual([]);
    holdPage("The brief isn't saved.");
    askBeforeLeaving(go);
    expect(go).toHaveBeenCalledTimes(1);
    expect(h.asked[0]).toMatchObject({ title: "Leave without saving?", description: "The brief isn't saved." });
    h.asked[0].go();
    expect(go).toHaveBeenCalledTimes(2);
  });
});

describe("moving inside the app", () => {
  const move = (to: string, o?: { replace?: boolean }) => {
    vi.stubGlobal("window", { location: { pathname: "/proposals/7" } });
    useGuardedLocation()[1](to, o);
  };

  it("goes straight there with nothing unsaved", () => {
    move("/v2/tasks");
    expect(h.went).toEqual([["/v2/tasks", undefined]]);
  });

  it("asks first with something unsaved, and a yes goes where the person was heading", () => {
    holdPage();
    move("/v2/tasks?tab=mine");
    expect(h.went).toEqual([]);
    h.asked[0].go();
    expect(h.went).toEqual([["/v2/tasks?tab=mine", undefined]]);
  });

  it("a filter written to the same page's address, and a tidied address, never ask", () => {
    holdPage();
    move("/proposals/7?tab=content");
    move("/v2/settings/profile", { replace: true });
    expect(h.asked).toEqual([]);
    expect(h.went.length).toBe(2);
  });

  it("one page is told from another by its path alone", () => {
    expect(samePage("/a?x=1#y", "https://app.example/a")).toBe(true);
    expect(samePage("/a/1", "/a/2")).toBe(false);
  });
});

/** A browser's history, enough of it: entries, a pointer, and popstate after the address moves. */
function browser(start: string[]) {
  const entries = start.map((p) => `https://app.example${p}`);
  let at = entries.length - 1;
  const listeners: Array<{ type: string; fn: (e: any) => void; capture: boolean }> = [];
  const fire = (type: string) => {
    let stopped = false;
    const e = { type, defaultPrevented: false, returnValue: undefined as unknown, preventDefault() { this.defaultPrevented = true; }, stopImmediatePropagation() { stopped = true; } };
    // A window's capture listeners hear an event of its own before the others do.
    for (const l of [...listeners].sort((a, b) => Number(b.capture) - Number(a.capture))) if (l.type === type && !stopped) l.fn(e);
    return e;
  };
  const go = (n: number) => { at += n; fire("popstate"); };
  const win = {
    location: { get href() { return entries[at]; } },
    history: {
      pushState: (_s: unknown, _t: string, to: string) => { entries.splice(at + 1); entries.push(new URL(to, entries[at]).href); at++; fire("pushState"); },
      back: () => go(-1),
    },
    addEventListener: (type: string, fn: (e: any) => void, capture = false) => { listeners.push({ type, fn, capture }); },
  };
  return { win: win as unknown as Window, entries, path: () => new URL(entries[at]).pathname, back: () => go(-1), forward: () => go(1), fire };
}

describe("Back, Forward and closing the tab", () => {
  /** The router: it re-reads the address on every popstate it hears. */
  const open = (start: string[]) => {
    const b = browser(start);
    const seen: string[] = [];
    b.win.addEventListener("popstate", () => { seen.push(b.path()); });
    installLeaveGuard(b.win);
    return { ...b, seen };
  };

  it("Back just works with nothing unsaved", () => {
    const b = open(["/v2/home", "/personas"]);
    b.back();
    expect(b.path()).toBe("/v2/home");
    expect(b.seen).toEqual(["/v2/home"]);
    expect(h.asked).toEqual([]);
  });

  it("Back with something unsaved stays, asks, and the router never hears of it", () => {
    const b = open(["/v2/home", "/personas"]);
    holdPage();
    b.back();
    expect(b.path()).toBe("/personas");
    expect(b.seen).toEqual([]);
    expect(h.asked.length).toBe(1);
  });

  it("a yes goes where Back was heading, and it asks once", () => {
    const b = open(["/v2/home", "/personas"]);
    const release = holdPage();
    b.back();
    h.asked[0].go();
    expect(b.path()).toBe("/v2/home");
    expect(b.seen).toEqual(["/v2/home"]);
    expect(h.asked.length).toBe(1);
    release();
    // The page is gone; the next Forward is an ordinary one.
    b.forward();
    expect(b.path()).toBe("/personas");
    expect(h.asked.length).toBe(1);
  });

  it("Stay, then Back again, asks again", () => {
    const b = open(["/v2/home", "/personas"]);
    holdPage();
    b.back();
    b.back();
    expect(b.path()).toBe("/personas");
    expect(h.asked.length).toBe(2);
    h.asked[1].go();
    expect(b.path()).toBe("/v2/home");
  });

  it("Forward is asked about too, and a yes goes forward", () => {
    const b = open(["/v2/home", "/personas", "/v2/tasks"]);
    b.back();
    holdPage();
    b.forward();
    expect(b.path()).toBe("/personas");
    h.asked[0].go();
    expect(b.path()).toBe("/v2/tasks");
  });

  it("Back between two addresses of the same page never asks", () => {
    const b = open(["/are/campaigns/9?tab=settings", "/are/campaigns/9?tab=logs"]);
    holdPage();
    b.back();
    expect(h.asked).toEqual([]);
    expect(b.seen.length).toBe(1);
  });

  it("follows the address as the app moves, so Back is measured from the page on screen", () => {
    const b = open(["/v2/home"]);
    b.win.history.pushState(null, "", "/personas");
    holdPage();
    b.back();
    expect(b.path()).toBe("/personas");
    expect(h.asked.length).toBe(1);
  });

  it("closing the tab brings up the browser's own question only with something unsaved", () => {
    const b = open(["/personas"]);
    expect(b.fire("beforeunload").defaultPrevented).toBe(false);
    holdPage();
    expect(b.fire("beforeunload").defaultPrevented).toBe(true);
  });
});

describe("signing out", () => {
  afterEach(() => forgetDrafts());

  it("just signs out with nothing unsaved and nothing started", () => {
    const go = vi.fn();
    askBeforeSigningOut(go);
    expect(go).toHaveBeenCalledTimes(1);
    expect(h.asked).toEqual([]);
  });

  it("asks about unsaved edits, and lets go of them on a yes", () => {
    const go = vi.fn();
    holdPage("The brief isn't saved.");
    askBeforeSigningOut(go);
    expect(go).not.toHaveBeenCalled();
    expect(h.asked[0]).toMatchObject({ title: "Sign out anyway?", description: "What you changed here isn't saved yet. Signing out throws it away.", confirmLabel: "Sign out" });
    h.asked[0].go();
    expect(go).toHaveBeenCalledTimes(1);
    expect(unsavedMessage()).toBeNull();
  });

  it("asks about a note or an email kept for later, wherever it is", () => {
    const go = vi.fn();
    keepDraft("note:lead:7", "   ");
    askBeforeSigningOut(go);
    expect(go).toHaveBeenCalledTimes(1);
    keepDraft("note:lead:7", "Call back in May");
    askBeforeSigningOut(go);
    keepDraft("note:lead:7", "");
    keepEmail("new:4", { to: "", cc: "", subject: "Hello", body: "", attachments: [], forwarded: [], ai: null } as never);
    askBeforeSigningOut(go);
    expect(go).toHaveBeenCalledTimes(1);
    expect(h.asked.map((a) => a.description)).toEqual(Array(2).fill("A note, message or email you started isn't finished. Signing out throws it away."));
  });

  it("the menu's Sign out goes through it", () => {
    expect(read("client/src/components/usip/Shell.tsx")).toContain("onSignOut={() => askBeforeSigningOut(() => void logout())}");
  });
});

describe("switching workspace", () => {
  /** The provider, with what its page gets to use. */
  const open = () => {
    let ctx!: ReturnType<typeof useWorkspace>;
    const Page = () => { ctx = useWorkspace(); return null; };
    renderToStaticMarkup(createElement(WorkspaceProvider, null, createElement(Page)));
    return ctx;
  };
  beforeEach(() => { h.reset.mockClear(); h.active = "2"; });

  it("goes at once with nothing unsaved", () => {
    open().switchTo(4);
    expect(h.active).toBe("4");
    expect(h.reset).toHaveBeenCalledTimes(1);
  });

  it("asks first with something unsaved: Stay changes nothing, a yes switches and lets go of it", () => {
    holdPage();
    open().switchTo(4);
    expect(h.active).toBe("2");
    expect(h.reset).not.toHaveBeenCalled();
    expect(h.asked[0]).toMatchObject({ title: "Leave without saving?" });
    h.asked[0].go();
    expect(h.active).toBe("4");
    expect(h.reset).toHaveBeenCalledTimes(1);
    expect(unsavedMessage()).toBeNull();
  });
});

describe("where it is used", () => {
  const files = (dir: string): string[] => readdirSync(join(ROOT, dir)).flatMap((f) => {
    const p = `${dir}/${f}`;
    return statSync(join(ROOT, p)).isDirectory() ? files(p) : /\.tsx$/.test(f) ? [p] : [];
  });

  it("every move in the app goes through it", () => {
    const app = read("client/src/App.tsx");
    expect(app).toContain("installLeaveGuard();");
    const inside = app.slice(app.indexOf("<Wouter hook={useGuardedLocation}>"), app.indexOf("</Wouter>"));
    for (const part of ["<TourEngineProvider>", "<Router />", "<ElsieController />"]) expect(inside, part).toContain(part);
    // Nothing moves behind its back: the router's bare navigate is this file's alone.
    expect(files("client/src").filter((f) => read(f).includes("use-browser-location"))).toEqual([]);
  });

  it("every page whose Save lights up for changes holds them", () => {
    // Saves by itself when the page is left (mindmapSave, obEmailBuilderLeave).
    const SAVES_ON_LEAVING = ["client/src/pages/usip/MindmapCanvas.tsx"];
    const knows = files("client/src").filter((f) => /\bconst \[?(dirty|isDirty)\b/.test(read(f)));
    expect(knows.length).toBeGreaterThan(12);
    const silent = knows.filter((f) => !read(f).includes("useUnsavedChangesGuard(") && !read(f).includes("useRegisterDraft(") && !SAVES_ON_LEAVING.includes(f));
    expect(silent).toEqual([]);
  });

  it("a proposal's tabs and the list of workflow rules ask before swapping the editor", () => {
    expect(read("client/src/pages/usip/ProposalDetail.tsx")).toContain("onValueChange={(v) => askBeforeLeaving(() => setTab(v))}");
    expect(read("client/src/pages/usip/Workflows.tsx")).toContain("askBeforeLeaving(() => setSelected(r.id))");
  });

  it("deleting the thing being edited never asks about its edits", () => {
    const after = (f: string, move: string) => { const s = read(f); const i = s.indexOf(move); expect(i, `${f}: ${move}`).toBeGreaterThan(0); return s.slice(Math.max(0, i - 60), i); };
    expect(after("client/src/pages/usip/ARECampaignDetail.tsx", 'setLocation("/are/campaigns");')).toContain("dropUnsaved();");
    expect(after("client/src/pages/usip/ProposalDetail.tsx", 'navigate("/proposals");')).toContain("dropUnsaved();");
    expect(after("client/src/pages/usip/research/ResearchMarket.tsx", 'navigate("/research");')).toContain("dropUnsaved();");
    expect(after("client/src/pages/usip/research/ResearchSector.tsx", "navigate(`/research/markets/${r.marketId}`);")).toContain("dropUnsaved();");
  });
});
