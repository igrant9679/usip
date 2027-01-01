/**
 * Layout step 6 (2026-12-07): a setup checklist on Home, and the rail tucks
 * away what is not set up.
 *
 *   - setup.status says, per workspace, whether each of the four steps is
 *     done (a mailbox, a data source, an active ICP, a launched campaign) and
 *     whether Calls, LinkedIn, Customers and Inbound have anything to show.
 *     Another workspace's rows never count.
 *   - Home shows the checklist to an admin, above the attention panel, until
 *     all four are done or the admin hides it.
 *   - The rail moves a page that is not in use into one closed "Not set up
 *     yet" group, and moves nothing before the answer has loaded.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Router } from "wouter";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return {
    db: null as any,
    roles: {} as Record<number, string>,
    /** Workspaces whose data source reads as configured. */
    sourceFor: new Set<number>(),
    status: undefined as any,
    settings: undefined as any,
    wsRole: "admin" as string | null,
  };
});

vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./services/prospectSources/credentials", async (a) => ({
  ...(await a<typeof import("./services/prospectSources/credentials")>()),
  credentialView: async (workspaceId: number) => ({ configured: h.sourceFor.has(workspaceId) }),
}));
vi.mock("@/lib/trpc", () => {
  const noop: any = new Proxy(() => undefined, { get: () => noop, apply: () => undefined });
  const node = (path: string[]): any => new Proxy({}, {
    get(_t, key: string) {
      if (key === "useQuery") return (_i: unknown, opts?: { enabled?: boolean }) => ({ data: opts?.enabled === false ? undefined : ({ "setup.status": h.status, "settings.get": h.settings } as Record<string, unknown>)[path.join(".")] });
      if (key === "useMutation") return () => ({ mutate: () => {}, isPending: false });
      if (key === "useUtils") return () => noop;
      return node([...path, key]);
    },
  });
  return { trpc: node([]) };
});
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ current: h.wsRole ? { id: 2, role: h.wsRole } : null, workspaces: [] }) }));
vi.mock("@/components/usip/Shell", () => ({ useAccentColor: () => "#123456" }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { getSetupState } from "./services/setupState";
import { SETUP_STEPS, TUCKABLE, checklistHiddenKey, setupProgress, tuckedAway } from "../client/src/lib/setupState";
import { SetupChecklist } from "../client/src/components/usip/SetupChecklist";

const WS = 2, OTHER = 9;
const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];
const NONE = { mailbox: false, dataSource: false, icp: false, campaign: false };
const UNUSED = { calls: false, linkedin: false, customers: false, inbound: false };

function caller(role = "rep") {
  h.roles[WS] = role;
  return appRouter.createCaller({
    user: { id: 1, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
    req: { protocol: "https", headers: { "x-workspace-id": String(WS) } },
    res: { clearCookie: () => {} },
  } as unknown as TrpcContext);
}

const store = new Map<string, string>();
beforeEach(() => {
  h.roles = { [WS]: "rep" };
  h.db = makeSqlFakeDb({ roles: h.roles, wsId: () => WS });
  h.sourceFor = new Set();
  h.status = undefined;
  h.wsRole = "admin";
  store.clear();
  (globalThis as any).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, String(v)); },
  };
});

describe("setup.status — what this workspace has set up", () => {
  it("a new workspace has done nothing and uses none of the four pages", async () => {
    expect(await caller().setup.status()).toEqual({ checklist: NONE, inUse: UNUSED });
  });

  it("another workspace's rows never count", async () => {
    const w = OTHER;
    rows("sending_accounts").push({ id: 1, workspaceId: w });
    rows("icp_profiles").push({ id: 1, workspaceId: w, isActive: true });
    rows("are_campaigns").push({ id: 1, workspaceId: w, status: "active" });
    rows("voice_agents").push({ id: 1, workspaceId: w });
    rows("unipile_accounts").push({ id: 1, workspaceId: w, provider: "LINKEDIN" });
    rows("customers").push({ id: 1, workspaceId: w });
    rows("forms").push({ id: 1, workspaceId: w });
    h.sourceFor.add(w);
    expect(await getSetupState(WS)).toEqual({ checklist: NONE, inUse: UNUSED });
  });

  it("each checklist step is done by its own row", async () => {
    rows("sending_accounts").push({ id: 1, workspaceId: WS });
    expect((await getSetupState(WS)).checklist).toEqual({ ...NONE, mailbox: true });
    h.sourceFor.add(WS);
    expect((await getSetupState(WS)).checklist).toEqual({ ...NONE, mailbox: true, dataSource: true });
    rows("icp_profiles").push({ id: 1, workspaceId: WS, isActive: true });
    rows("are_campaigns").push({ id: 1, workspaceId: WS, name: "Libraries", status: "paused" });
    expect((await getSetupState(WS)).checklist).toEqual({ mailbox: true, dataSource: true, icp: true, campaign: true });
  });

  it("a draft campaign was never launched and an inactive ICP says nothing", async () => {
    rows("are_campaigns").push({ id: 1, workspaceId: WS, name: "Libraries", status: "draft" });
    rows("icp_profiles").push({ id: 1, workspaceId: WS, isActive: false });
    const c = (await getSetupState(WS)).checklist;
    expect(c.campaign).toBe(false);
    expect(c.icp).toBe(false);
    rows("are_campaigns").push({ id: 2, workspaceId: WS, name: "Schools", status: "completed" });
    expect((await getSetupState(WS)).checklist.campaign).toBe(true);
  });

  it("the sample campaign is not one of its own (2027-01-01)", async () => {
    rows("are_campaigns").push({ id: 1, workspaceId: WS, name: "[Demo] Autonomous Outbound — SaaS RevOps VPs", status: "paused" });
    expect((await getSetupState(WS)).checklist.campaign).toBe(false);
    rows("are_campaigns").push({ id: 2, workspaceId: WS, name: "Demo requests from libraries", status: "paused" });
    expect((await getSetupState(WS)).checklist.campaign).toBe(true);
  });

  it("a page is in use once it is set up OR holds work", async () => {
    // Calls: a call task with no voice agent still counts.
    rows("tasks").push({ id: 1, workspaceId: WS, type: "todo" });
    expect((await getSetupState(WS)).inUse.calls).toBe(false);
    rows("tasks").push({ id: 2, workspaceId: WS, type: "call" });
    expect((await getSetupState(WS)).inUse.calls).toBe(true);
    // Inbound: a lead with no form or chat agent still counts.
    rows("leads").push({ id: 1, workspaceId: WS });
    expect((await getSetupState(WS)).inUse.inbound).toBe(true);
    // LinkedIn: only a LinkedIn account, not another Unipile provider.
    rows("unipile_accounts").push({ id: 1, workspaceId: WS, provider: "WHATSAPP" });
    expect((await getSetupState(WS)).inUse.linkedin).toBe(false);
    rows("unipile_accounts").push({ id: 2, workspaceId: WS, provider: "LINKEDIN" });
    rows("customers").push({ id: 1, workspaceId: WS });
    expect((await getSetupState(WS)).inUse).toEqual({ calls: true, linkedin: true, customers: true, inbound: true });
  });

  it("each of a voice agent, a form, a landing page and a chat agent counts alone", async () => {
    rows("voice_agents").push({ id: 1, workspaceId: WS });
    expect((await getSetupState(WS)).inUse.calls).toBe(true);
    for (const t of ["forms", "landing_pages", "chat_agents"]) {
      h.db = makeSqlFakeDb({ roles: h.roles, wsId: () => WS });
      rows(t).push({ id: 1, workspaceId: WS });
      expect((await getSetupState(WS)).inUse.inbound, t).toBe(true);
    }
  });

  it("with no database it tucks nothing away and shows no checklist", async () => {
    h.db = null;
    const s = await getSetupState(WS);
    expect(Object.values(s.checklist).every(Boolean)).toBe(true);
    expect(Object.values(s.inUse).every(Boolean)).toBe(true);
  });
});

describe("the client's reading of it", () => {
  it("four steps in order, each opening the page where it is done", () => {
    expect(SETUP_STEPS.map((s) => [s.key, s.title, s.href])).toEqual([
      ["mailbox", "Connect a mailbox", "/v2/settings/mailboxes"],
      ["dataSource", "Add a data source", "/v2/settings/data-sources"],
      ["icp", "Say who you sell to", "/are/icp"],
      ["campaign", "Launch a campaign", "/are/campaigns"],
    ]);
    expect(setupProgress({ ...NONE, icp: true, mailbox: true })).toEqual({ done: 2, total: 4 });
  });

  it("tucks away exactly the pages not in use, and nothing before the answer loads", () => {
    expect(Object.keys(TUCKABLE).sort()).toEqual(["/customers", "/social", "/v2/calls", "/v2/inbound"]);
    expect([...tuckedAway(undefined)]).toEqual([]);
    expect([...tuckedAway(null)]).toEqual([]);
    expect([...tuckedAway(UNUSED)].sort()).toEqual(["/customers", "/social", "/v2/calls", "/v2/inbound"]);
    expect([...tuckedAway({ calls: true, linkedin: false, customers: true, inbound: true })]).toEqual(["/social"]);
  });
});

describe("the checklist on Home", () => {
  const html = () => renderToStaticMarkup(createElement(Router, { ssrPath: "/v2/home" }, createElement(SetupChecklist)));

  it("shows an admin the steps left, with a link to each, and the ones done crossed off", () => {
    h.status = { checklist: { ...NONE, mailbox: true }, inUse: UNUSED };
    const out = html();
    expect(out).toContain("Set up Velocity");
    expect(out).toContain("1 of 4 done");
    expect(out).toContain('data-setup-step="mailbox" data-done="true"');
    for (const k of ["dataSource", "icp", "campaign"]) expect(out).toContain(`data-setup-step="${k}" data-done="false"`);
    expect(out).toContain('href="/v2/settings/data-sources"');
    expect(out).toContain('href="/are/icp"');
    expect(out).toContain('href="/are/campaigns"');
    // A done step has no link.
    expect(out).not.toContain('href="/v2/settings/mailboxes"');
  });

  it("is gone once all four are done", () => {
    h.status = { checklist: { mailbox: true, dataSource: true, icp: true, campaign: true }, inUse: UNUSED };
    expect(html()).toBe("");
  });

  it("is not shown to a manager or a rep", () => {
    h.status = { checklist: NONE, inUse: UNUSED };
    for (const role of ["manager", "rep"]) {
      h.wsRole = role;
      expect(html(), role).toBe("");
    }
  });

  it("stays hidden in this browser once an admin hides it, for that workspace only", () => {
    h.status = { checklist: NONE, inUse: UNUSED };
    store.set(checklistHiddenKey(9), "1");
    expect(html()).toContain("Set up Velocity");
    store.set(checklistHiddenKey(2), "1");
    expect(html()).toBe("");
  });

  it("shows nothing before the answer loads", () => {
    h.status = undefined;
    expect(html()).toBe("");
  });
});

describe("Home and the rail use it", () => {
  it("Home draws the checklist first, then the attention panel", () => {
    const src = read("client/src/pages/usip/Home.tsx");
    const from = src.indexOf("{!editing && <SetupChecklist />}");
    expect(from).toBeGreaterThan(0);
    const after = src.slice(from);
    expect(after).toContain("{!editing && <AttentionPanel />}");
    expect(src.slice(0, from)).not.toContain("{!editing && <AttentionPanel />}");
  });

  it("the rail filters tucked rows out of their sections into one closed group", () => {
    const src = read("client/src/components/usip/Shell.tsx");
    expect(src).toContain("const setupQ = trpc.setup.status.useQuery(undefined, { enabled: !!current, staleTime: 60_000 });");
    expect(src).toContain("const tucked = tuckedAway(setupQ.data?.inUse);");
    expect(src).toContain("const items = visibleItems(s).filter((it) => !tucked.has(it.href));");
    expect(src).toContain("if (items.length === 0) return null;");
    expect(src).toContain("{items.map((it) => renderNavLink(it, { color: s.color, darkColor: s.darkColor }))}");
    const group = src.slice(src.indexOf("data-nav-unset"));
    expect(src).toContain("data-nav-unset");
    expect(group).toContain("Not set up yet");
    // Closed until opened, and open by itself on one of its pages.
    expect(src).toContain('return localStorage.getItem(NAV_UNSET_OPEN_KEY) === "1";');
    expect(src).toContain("const open = unsetOpen || onUnsetPage;");
  });
});
