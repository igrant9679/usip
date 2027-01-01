/**
 * A colleague's first day (2027-01-01): somebody who had just accepted an
 * invitation opened on a page of zeros. What is theirs to set up is on Home
 * for their first month, as an admin's list for the workspace is.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const store = new Map<string, string>();
(globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "d".repeat(64);
  return { db: null as any, role: "rep", mine: undefined as any, status: undefined as any, asked: [] as string[] };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("@/lib/trpc", () => {
  const noop: any = new Proxy(() => undefined, { get: () => noop, apply: () => undefined });
  const node = (path: string[]): any => new Proxy({}, {
    get(_t, key: string) {
      if (key === "useQuery") return (_i: unknown, opts?: { enabled?: boolean }) => {
        // Not asked again, but what was read before is still there, as the real one keeps it.
        if (opts?.enabled !== false) h.asked.push(path.join("."));
        return { data: { "setup.mine": h.mine, "setup.status": h.status }[path.join(".")] };
      };
      if (key === "useMutation") return () => ({ mutate: () => {}, isPending: false });
      if (key === "useUtils") return () => noop;
      return node([...path, key]);
    },
  });
  return { trpc: node([]) };
});
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ current: { id: 4, name: "Lender Media", role: h.role }, workspaces: [] }) }));
vi.mock("@/components/usip/Shell", () => ({ useAccentColor: () => "#123456" }));

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Router } from "wouter";
import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { NEW_FOR_DAYS, getMySetup } from "./services/setupState";
import { MY_STEPS, checklistHiddenKey, myStepsHiddenKey } from "../client/src/lib/setupState";
import { SetupChecklist } from "../client/src/components/usip/SetupChecklist";

const WS = 4, OTHER = 9, ME = 2, DAY = 86_400_000;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const here = () => rows("workspace_members").find((m) => m.workspaceId === WS);
const mine = () => appRouter.createCaller({
  user: { id: ME, name: "Robin", email: "r@us.example", role: "user" },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) }, socket: { remoteAddress: "127.0.0.1" } },
  res: { clearCookie: () => {}, setHeader: () => {} },
} as unknown as TrpcContext).setup.mine();

beforeEach(() => {
  store.clear(); h.role = "rep"; h.mine = h.status = undefined; h.asked = [];
  h.db = makeSqlFakeDb({ roles: { [WS]: "rep" }, wsId: () => WS, realMembers: true } as any);
  rows("workspaces").push({ id: WS, name: "Us", slug: "us", ownerUserId: 1, archivedAt: null, plan: "trial" });
  rows("users").push({ id: ME, openId: "local:2", name: "Robin", email: "r@us.example", role: "user", emailSignature: null }, { id: 3, name: "Sam", emailSignature: "Sam" });
  rows("workspace_members").push(
    { id: 2, workspaceId: OTHER, userId: ME, role: "rep", title: "Head of Elsewhere", deactivatedAt: null, createdAt: new Date(0) },
    { id: 1, workspaceId: WS, userId: ME, role: "rep", title: null, deactivatedAt: null, createdAt: new Date(Date.now() - 2 * DAY) },
  );
});

describe("what a member has set up for themself", () => {
  it("nothing yet: all three to do, and somebody else's or another workspace's don't count", async () => {
    rows("calendar_accounts").push({ id: 1, workspaceId: WS, userId: 3 }, { id: 2, workspaceId: OTHER, userId: ME });
    rows("workspace_settings").push({ workspaceId: OTHER, emailSignature: "Elsewhere" });
    expect(await mine()).toEqual({ isNew: true, steps: { profile: false, calendar: false, signature: false } });
  });
  it("each is done by its own page", async () => {
    here().title = "Account lead";
    expect((await mine()).steps).toEqual({ profile: true, calendar: false, signature: false });
    rows("calendar_accounts").push({ id: 1, workspaceId: WS, userId: ME });
    expect((await mine()).steps.calendar).toBe(true);
    rows("users")[0].emailSignature = "  ";
    expect((await mine()).steps.signature).toBe(false);
    rows("users")[0].emailSignature = "Robin, Us";
    expect((await mine()).steps.signature).toBe(true);
  });
  it("the workspace's signature is one, as it is used where a person has none", async () => {
    rows("workspace_settings").push({ workspaceId: WS, emailSignature: "Us Ltd" });
    expect((await mine()).steps.signature).toBe(true);
  });
  it("new for a month, and never when there is nobody to ask", async () => {
    here().createdAt = new Date(Date.now() - (NEW_FOR_DAYS + 1) * DAY);
    expect((await mine()).isNew).toBe(false);
    expect((await getMySetup(WS, 77)).isNew).toBe(false);
    h.db = null;
    expect(await getMySetup(WS, ME)).toEqual({ isNew: false, steps: { profile: true, calendar: true, signature: true } });
  });
});

describe("on Home", () => {
  const html = () => renderToStaticMarkup(createElement(Router, { ssrPath: "/v2/home" }, createElement(SetupChecklist)));
  const TODO = { profile: false, calendar: false, signature: false };
  const ALL = { mailbox: true, dataSource: true, icp: true, campaign: true };

  it("somebody new sees their own steps, with the way into each that is left", () => {
    h.mine = { isNew: true, steps: { ...TODO, profile: true } };
    const out = html();
    expect(out).toContain("Your first steps");
    expect(out).toContain("1 of 3 done");
    expect(out).toContain('data-setup-step="profile" data-done="true"');
    expect(out).toContain('href="/v2/meetings/calendar"');
    expect(out).toContain('href="/v2/settings/signature"');
    expect(out).not.toContain('href="/v2/settings/profile"');
    // The workspace's list is the admins'.
    expect(out).not.toContain("Set up Velocity");
    expect(h.asked).not.toContain("setup.status");
  });
  it("gone once all are done, after the first month, and where it was put away", () => {
    h.mine = { isNew: true, steps: { profile: true, calendar: true, signature: true } };
    expect(html()).toBe("");
    h.mine = { isNew: false, steps: TODO };
    expect(html()).toBe("");
    h.mine = { isNew: true, steps: TODO };
    store.set(myStepsHiddenKey(9), "1");
    expect(html()).toContain("Your first steps");
    store.set(myStepsHiddenKey(WS), "1"); h.asked = [];
    expect([html(), h.asked]).toEqual(["", []]);
  });
  it("an admin has the workspace's first, and their own once that is done or put away", () => {
    h.role = "admin"; h.mine = { isNew: true, steps: TODO };
    expect(html()).toBe("");
    h.status = { checklist: { ...ALL, campaign: false } };
    expect(html()).toContain("Set up Velocity");
    expect(html()).not.toContain("Your first steps");
    store.set(checklistHiddenKey(WS), "1");
    expect(html()).toContain("Your first steps");
    store.clear(); h.status = { checklist: ALL };
    expect(html()).toContain("Your first steps");
  });
  it("every step's page is one a member of any role can open", () => {
    const hub = readFileSync(join(__dirname, "../client/src/pages/usip/SettingsHub.tsx"), "utf8");
    for (const s of MY_STEPS) {
      const id = /^\/v2\/settings\/(.+)$/.exec(s.href)?.[1];
      if (id) expect(hub.split("\n").find((l) => l.includes(`{ id: "${id}"`)), s.key).not.toMatch(/adminOnly|^$/);
    }
  });
});
