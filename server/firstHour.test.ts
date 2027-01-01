/**
 * A new workspace's first hour (walked through as a newcomer, 2026-12-31).
 *
 *   1. who you sell to can be written by hand while there is nothing to learn
 *      from, and the AI is not asked to make it up
 *   2. the time zone is the newcomer's own, and a workspace left on UTC is offered it
 *   3. the setup list is on both of Home's views, and the reads refused before
 *      the first workspace existed are not its first screen
 *   4. nothing on a new workspace's pages was made up, or is about a past it doesn't have
 *   5. a first launch that can't go stays in the box, with a way to put it right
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
  return { db: null as any, llm: 0, prior: "", role: "manager", here: "America/New_York" as string | undefined, zone: "UTC", saved: [] as unknown[], buttons: [] as any[] };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./routers/are/notify", async (a) => ({ ...(await a<typeof import("./routers/are/notify")>()), areNotify: async () => {} }));
vi.mock("./services/research/targetingPrior", async (a) => ({ ...(await a<typeof import("./services/research/targetingPrior")>()), researchPriorForIcp: async () => h.prior }));
vi.mock("./_core/llm", async (a) => ({
  ...(await a<typeof import("./_core/llm")>()),
  invokeLLM: async () => {
    h.llm++;
    return { choices: [{ message: { content: JSON.stringify({ targetIndustries: [{ industry: "Retail", weight: 100, examples: [] }], targetTitles: [{ title: "Store Manager", seniority: "", role: "", weight: 50 }], targetGeographies: [], targetTechStack: [], antiPatterns: [], topConversionSignals: [], aiRationale: "From the deals." }) } }] };
  },
}));
vi.mock("@/lib/trpc", () => {
  const noop: any = new Proxy(() => undefined, { get: () => noop, apply: () => undefined });
  const node = (path: string[]): any => new Proxy({}, {
    get(_t, key: string) {
      const at = path.join(".");
      if (key === "useQuery") return () => ({ data: at === "setup.status" ? { checklist: { mailbox: false, dataSource: false, icp: false, campaign: false }, inUse: {} } : at === "settings.get" ? { timezone: h.zone } : undefined });
      if (key === "useMutation") return () => ({ mutate: (v: unknown) => h.saved.push([at, v]), isPending: false });
      if (key === "useUtils") return () => noop;
      return node([...path, key]);
    },
  });
  return { trpc: node([]) };
});
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ current: { id: 2, role: "admin" }, workspaces: [] }) }));
vi.mock("@/components/usip/Shell", () => ({ useAccentColor: () => "#123456" }));
vi.mock("@/lib/browserTimezone", async (a) => ({ ...(await a<typeof import("../client/src/lib/browserTimezone")>()), browserTimezone: () => h.here }));
vi.mock("@/components/ui/button", () => ({ Button: (p: any) => { h.buttons.push(p); return createElement("button", null, p.children); } }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { FIRST_ICP_NEEDS, ICP_NO_EVIDENCE, runIcpInference } from "./routers/are/icp";
import { runDiscovery, __resetEngineLogRepeatsForTests } from "./areEngine";
import { campaignPreflight, preflightRefusal } from "./services/are/campaignPreflight";
import { LINKEDIN_HREF, NO_AUDIENCE, NO_LINKEDIN, NO_SENDER, SENDER_HREF, TARGETING_STEP, startRefusal } from "@shared/startRefusal";
import { sameClock } from "../client/src/lib/browserTimezone";
import { tabMove } from "../client/src/lib/activeWorkspace";
import { SetupChecklist } from "../client/src/components/usip/SetupChecklist";

const WS = 2, OTHER = 9;
const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
/** The text between two anchors; an anchor that is gone fails instead of passing as -1. */
const between = (src: string, from: string, to: string) => {
  const a = src.indexOf(from);
  expect(a, `anchor: ${from}`).toBeGreaterThan(-1);
  const b = src.indexOf(to, a + from.length);
  expect(b, `anchor: ${to}`).toBeGreaterThan(-1);
  return src.slice(a, b);
};
const rows = (t: string) => h.db.rowsOf(t) as any[];
const mine = () => rows("icp_profiles").filter((p) => p.workspaceId === WS);
const caller = () => appRouter.createCaller({
  user: { id: 1, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const store = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } });

beforeEach(() => {
  h.llm = 0; h.prior = ""; h.role = "manager"; h.here = "America/New_York"; h.zone = "UTC"; h.saved = []; h.buttons = [];
  store.clear();
  h.db = makeSqlFakeDb({ roles: new Proxy({}, { get: (_t, k) => (Number(k) === WS ? h.role : undefined) }) as Record<number, string>, wsId: () => WS });
  rows("workspaces").push({ id: WS, name: "Harbor Point", slug: "harbor", ownerUserId: 1, archivedAt: null, plan: "trial" });
  rows("icp_profiles").push({ id: 50, workspaceId: OTHER, version: 4, isActive: true, targetTitles: [{ title: "Theirs" }], manualOverrides: null });
});

/* ── 1. Who you sell to ──────────────────────────────────────────────────── */

describe("the first profile, written by hand", () => {
  const save = (input: Record<string, unknown>) => caller().are.icp.override({ baseProfileId: null, ...input } as any);

  it("stores and keeps only what was filled in, and says it was not inferred", async () => {
    expect(await save({ targetTitles: ["Finance Director", "Controller"], targetGeographies: ["Ohio, United States"], targetIndustries: [], targetCompanySizeMin: 50 }))
      .toMatchObject({ success: true, version: 1, pinned: ["targetTitles", "targetGeographies", "targetCompanySizeMin"] });
    expect(mine()).toHaveLength(1);
    const p = mine()[0];
    expect(p).toMatchObject({ version: 1, isActive: true, targetCompanySizeMin: 50 });
    expect(p.targetTitles.map((t: any) => t.title)).toEqual(["Finance Director", "Controller"]);
    expect(p.targetGeographies[0]).toMatchObject({ country: "United States", region: "Ohio" });
    expect(p.targetIndustries ?? null).toBeNull();
    expect(Object.keys(p.manualOverrides).sort()).toEqual(["targetCompanySizeMin", "targetGeographies", "targetTitles"]);
    expect(p.confidenceScore || 0).toBe(0);
    expect(h.llm).toBe(0);
    // Another workspace's profile is not touched, nor read as this one's version.
    expect(rows("icp_profiles").find((x) => x.id === 50).isActive).toBe(true);
  });

  it("once there are deals the AI fills in the rest and keeps what was written", async () => {
    await save({ targetTitles: ["Finance Director"] });
    rows("opportunities").push({ id: 1, workspaceId: WS, name: "Won", stage: "won", value: "1000.00", createdAt: new Date("2026-09-01"), closeDate: new Date("2026-10-01") });
    await runIcpInference(WS);
    const now = mine().find((p) => p.isActive);
    expect(now.version).toBe(2);
    expect(now.targetTitles.map((t: any) => t.title)).toEqual(["Finance Director"]);
    expect(now.targetIndustries.map((t: any) => t.industry)).toEqual(["Retail"]);
  });

  it("asks for who or where, whatever else is filled in", async () => {
    await expect(save({ targetTechStack: ["Excel"], targetCompanySizeMin: 10, targetTitles: [] })).rejects.toMatchObject({ code: "BAD_REQUEST", message: FIRST_ICP_NEEDS });
    expect(mine()).toHaveLength(0);
    for (const one of [{ targetTitles: ["Controller"] }, { targetIndustries: ["Education"] }, { targetGeographies: ["Ohio"] }]) {
      h.db.rowsOf("icp_profiles").splice(1);
      await expect(save(one), JSON.stringify(one)).resolves.toMatchObject({ success: true });
    }
  });

  it("a box opened on no profile can't save over one made meanwhile, nor one opened on a profile that is gone", async () => {
    await save({ targetTitles: ["Controller"] });
    await expect(save({ targetTitles: ["Late"] })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(mine().map((p) => p.targetTitles[0].title)).toEqual(["Controller"]);
    mine()[0].isActive = false;
    await expect(save({ baseProfileId: 77, targetTitles: ["Gone"] })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(save({ releasePins: true })).rejects.toMatchObject({ code: "NOT_FOUND" });
    // The next one counts on from the last version there was.
    expect(await save({ targetTitles: ["Again"] })).toMatchObject({ version: 2 });
    expect(mine().filter((p) => p.isActive)).toHaveLength(1);
  });

  it("is a manager's to write", async () => {
    h.role = "rep";
    await expect(save({ targetTitles: ["Controller"] })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("the page offers both ways, and calls a hand-written one by its name", () => {
    const page = read("client/src/pages/usip/AREIcpAgent.tsx");
    const empty = between(page, ") : !icp ? (", "/>\n        ) : (");
    expect(empty).toContain("Nobody has said who you sell to yet");
    expect(empty).toContain("onClick={() => setOverrideOpen(true)}");
    expect(empty).toContain("onClick={askRegenerate}");
    expect(page).toContain("{icp?.confidenceScore != null && !writtenByHand(icp) && (");
    expect(page).toContain("utils.setup.status.invalidate();");
  });
});

describe("nothing to learn from", () => {
  it("is said, and the AI is not asked to invent it", async () => {
    await expect(caller().are.icp.regenerate()).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: ICP_NO_EVIDENCE });
    expect(h.llm).toBe(0);
    expect(mine()).toHaveLength(0);
  });

  it("one deal of either kind, or a researched market, is something", async () => {
    for (const stage of ["won", "lost"]) {
      rows("opportunities").splice(0);
      rows("opportunities").push({ id: 1, workspaceId: WS, name: "D", stage, value: "10.00", createdAt: new Date("2026-09-01"), closeDate: new Date("2026-10-01") });
      await expect(runIcpInference(WS), stage).resolves.toBeUndefined();
    }
    rows("opportunities").splice(0);
    h.prior = "## Researched sectors\n- Education";
    await expect(runIcpInference(WS)).resolves.toBeUndefined();
    expect(h.llm).toBe(3);
  });
});

/* ── 2. The clock ────────────────────────────────────────────────────────── */

describe("the workspace's time zone", () => {
  const html = () => renderToStaticMarkup(createElement(Router, { ssrPath: "/v2/home" }, createElement(SetupChecklist)));

  it("is offered from this computer while the workspace is on UTC, and one press sets it", () => {
    const out = html();
    expect(out).toContain("This workspace runs on UTC and your computer on America/New_York.");
    h.buttons.find((b) => [b.children].flat().join("").includes("Use America/New_York")).onClick();
    expect(h.saved).toEqual([["settings.save", { timezone: "America/New_York" }]]);
  });

  it("is not asked about once it is chosen, on a computer that is on UTC itself, or when the browser won't say", () => {
    h.zone = "America/Chicago";
    expect(html()).not.toContain("data-setup-timezone");
    h.zone = "UTC";
    for (const here of ["UTC", "Etc/UTC", undefined]) {
      h.here = here;
      expect(html(), String(here)).not.toContain("data-setup-timezone");
      expect(html()).toContain("Set up Velocity");
    }
  });

  it("two zones are the same only if their clocks agree in winter and in summer", () => {
    const winter = new Date("2027-01-15T12:00:00Z");
    expect(sameClock("UTC", "Etc/UTC", winter)).toBe(true);
    expect(sameClock("UTC", "Europe/London", winter)).toBe(false);
    expect(sameClock("UTC", "America/New_York", winter)).toBe(false);
    expect(sameClock("UTC", "Not/AZone", winter)).toBe(true);
  });

  it("the sign-up form sends the browser's zone", () => {
    expect(read("client/src/components/usip/CreateOwnWorkspace.tsx")).toContain("timezone: browserTimezone()");
  });
});

/* ── 3. The first screen ─────────────────────────────────────────────────── */

describe("the first screen", () => {
  it("the setup list is on Pipeline, where a new account opens, as on Today", () => {
    const home = read("client/src/pages/usip/Home.tsx");
    const pipeline = between(home, 'data-tour-id="home-pipeline"', "<DashboardOverview />");
    expect(pipeline).toContain("<SetupChecklist />");
    expect(home.split("<SetupChecklist />")).toHaveLength(3);
  });

  it("what was refused before the first workspace existed is dropped once it does", () => {
    const one = [{ id: 5, archivedAt: null }] as any;
    expect(tabMove(one, null, true)).toEqual({ to: 5, clear: true });
    // Already moved there by the form that made it: still cleared.
    expect(tabMove(one, 5, true)).toEqual({ to: null, clear: true });
    // An ordinary load keeps what it has; a tab that lost its workspace doesn't.
    expect(tabMove(one, null, false)).toEqual({ to: 5, clear: false });
    expect(tabMove(one, 5, false)).toEqual({ to: null, clear: false });
    expect(tabMove(one, 4, false)).toEqual({ to: 5, clear: true });
    expect(tabMove([], 4, true)).toEqual({ to: null, clear: false });
    const ctx = read("client/src/contexts/WorkspaceContext.tsx");
    expect(ctx).toContain("if (data.length === 0) { hadNone.current = true; return; }");
  });
});

/* ── 4. Nothing made up ──────────────────────────────────────────────────── */

describe("a new workspace's numbers", () => {
  it("the Dashboard has no goal until someone sets one", () => {
    const src = read("client/src/pages/usip/Dashboard.tsx");
    expect(src).toContain("const NO_GOALS: Record<string, number> = {};");
    expect(src).not.toContain("DEFAULT_GOALS");
    expect(src).toContain("<span>No {word} set</span>");
    expect(src).toContain("{chosen ? (\n        <div className=\"h-1.5 rounded-full bg-secondary overflow-hidden\">");
  });
});

/* ── 5. The first launch ─────────────────────────────────────────────────── */

describe("a launch that can't go yet", () => {
  const campaign = { id: 0, ownerUserId: 1, prospectSources: ["internal"], icpOverrides: { targetTitles: ["Controller"] } as unknown };
  const refusal = async (channelsEnabled: unknown) => preflightRefusal((await campaignPreflight(h.db, WS, { ...campaign, channelsEnabled })).blockers);

  it("says what is missing and which page mends it", async () => {
    const noMailbox = startRefusal(await refusal({ email: true }));
    expect(noMailbox).toEqual({ why: NO_SENDER, fixes: [{ label: "add a mailbox", href: SENDER_HREF }] });
    expect(SENDER_HREF).toBe("/v2/settings/mailboxes");
    expect(startRefusal(await refusal({ email: false, linkedin: true }))).toEqual({ why: NO_LINKEDIN, fixes: [{ label: "connect LinkedIn", href: LINKEDIN_HREF }] });
    // Nobody in it and nowhere to look: mended in the box itself.
    rows("sending_accounts").push({ id: 1, workspaceId: WS, enabled: true });
    const nobody = startRefusal(preflightRefusal((await campaignPreflight(h.db, WS, { ...campaign, prospectSources: [], channelsEnabled: { email: true } })).blockers));
    expect(nobody!.fixes).toEqual([]);
    expect(nobody!.why).toContain("Tick a source");
  });

  it("any other message is not one of these", () => {
    expect(startRefusal("You already run 5 campaigns.")).toBeNull();
    expect(startRefusal(NO_SENDER)).toBeNull();
  });

  it("the box keeps the words, saves what was filled in, and goes to that page", () => {
    const src = read("client/src/pages/usip/ARECampaigns.tsx");
    const failed = between(src, "onError: (e, vars) => {\n      if (askLaunchOnUtc(", "  retryCreate.current = create.mutate;");
    expect(failed).toContain("setRefused(why);\n      if (!why) toast.error(e.message);");
    const panel = between(src, "{refused && (", "<DialogFooter");
    expect(panel).toContain("{refused.why}");
    expect(panel).toContain('onClick={() => ("step" in f ? setStep(f.step) : submitCampaign(false, f.href))}');
    expect(src).toContain(`{step === ${TARGETING_STEP} && (`);
    expect(between(src, `{step === ${TARGETING_STEP} && (`, "{step === 3 && (")).toContain("form.targetTitles");
    expect(src).toContain("navigate(goNext.current ?? `/are/campaigns/${data.id}`);");
    expect(between(src, "const submitCampaign = (", "const icpOverrides = {")).toContain("goNext.current = next;");
    // Gone as soon as another step is opened, or the box is.
    expect(src).toContain("useEffect(() => setRefused(null), [step]);");
  });

  describe("nobody to look for", () => {
    const audience = async (icpOverrides: unknown, over: Record<string, unknown> = {}) =>
      (await campaignPreflight(h.db, WS, { ...campaign, icpOverrides, channelsEnabled: { email: true }, ...over })).checks.find((c) => c.key === "audience");
    const EMPTY = { targetTitles: [], targetIndustries: [], targetGeographies: [], keywords: [] };
    const profile = (over: Record<string, unknown>) => rows("icp_profiles").push({ id: 1, workspaceId: WS, version: 1, isActive: true, manualOverrides: null, ...over });

    it("holds the start, and the box goes back to its Targeting step", async () => {
      for (const none of [null, {}, EMPTY]) expect(await audience(none), JSON.stringify(none)).toMatchObject({ ok: false, blocking: true, detail: NO_AUDIENCE });
      // What the box can mend comes before what another page does.
      const both = startRefusal(preflightRefusal((await campaignPreflight(h.db, WS, { ...campaign, icpOverrides: EMPTY, channelsEnabled: { email: true } })).blockers))!;
      expect(both.fixes).toEqual([{ label: "Add targeting", step: TARGETING_STEP }, { label: "add a mailbox", href: SENDER_HREF }]);
    });

    it("any field of its own is enough, and so is what the workspace says it sells to", async () => {
      for (const one of [{ targetTitles: ["Controller"] }, { targetIndustries: ["Education"] }, { targetGeographies: ["Ohio"] }, { keywords: ["audit"] }, { employeeMax: 200 }])
        expect(await audience({ ...EMPTY, ...one }), JSON.stringify(one)).toMatchObject({ ok: true, blocking: false });
      profile({ targetTitles: [{ title: "Finance Director" }], targetGeographies: [{ country: "United States", region: "Ohio" }] });
      // A company size of its own narrows the workspace's people; it doesn't replace them.
      for (const t of [EMPTY, { ...EMPTY, employeeMin: 50 }]) {
        const said = await audience(t);
        expect(said).toMatchObject({ ok: true, blocking: false });
        expect(said!.detail, JSON.stringify(t)).toContain("Finance Director");
      }
    });

    it("another workspace's profile, or one that is no longer active, is not this one's", async () => {
      profile({ isActive: false, targetTitles: [{ title: "Finance Director" }] });
      expect((await audience(EMPTY))!.blocking).toBe(true);
    });

    it("with people already in it the campaign may start, and says it finds nobody new", async () => {
      rows("prospect_queue").push({ id: 1, workspaceId: WS, campaignId: 7, sequenceStatus: "pending" });
      const c = await audience(EMPTY, { id: 7 });
      expect(c).toMatchObject({ ok: false, blocking: false });
      expect(c!.detail).toContain("The people already in it go through it.");
    });

    it("is not asked where discovery is off", async () => {
      expect(await audience(EMPTY, { prospectSources: [] })).toBeUndefined();
    });

    it("agrees with the engine: it holds exactly what discovery would skip", async () => {
      rows("workspace_settings").push({ workspaceId: WS, icpFallback: null, areSourceOrder: null, areScraperSources: { quickenrich: false, warmysender: false, linkedin: false, apollo: false, google_business: false, news: false, leadocean: false } });
      const skipped = async (icpOverrides: unknown) => {
        __resetEngineLogRepeatsForTests();
        rows("are_engine_logs").splice(0);
        await runDiscovery({ id: 7, workspaceId: WS, name: "C", status: "active", targetProspectCount: 5, prospectSources: ["internal"], icpOverrides, discoveryQueryState: null, researchSectorId: null, researchPersonaId: null } as any);
        return rows("are_engine_logs").some((l) => /campaign has no targeting \(/.test(l.message));
      };
      for (const t of [EMPTY, { ...EMPTY, employeeMin: 50 }, { ...EMPTY, targetTitles: ["Controller"] }, { ...EMPTY, keywords: ["audit"] }])
        expect((await audience(t))!.blocking, JSON.stringify(t)).toBe(await skipped(t));
      for (const p of [{ targetIndustries: [{ industry: "Education" }] }, { targetCompanySizeMin: 20 }]) {
        h.db.rowsOf("icp_profiles").splice(1);
        profile(p);
        expect(await skipped(EMPTY), JSON.stringify(p)).toBe(false);
        expect((await audience(EMPTY))!.blocking, JSON.stringify(p)).toBe(false);
      }
    });
  });

  it("Elsie's offer stays under an open box: it lay over the Launch button", () => {
    const offer = between(read("client/src/components/usip/Elsie.tsx"), "// Under any open box (z-50)", "slide-in-from-bottom-4");
    expect(offer).toContain('className="fixed bottom-6 right-6 z-30 ');
  });

  it("the check counts one database for a workspace on a plan, whatever is ticked", async () => {
    rows("workspace_settings").push({ workspaceId: WS, timezone: "America/New_York", membershipPlan: "trial", prospectSource: "leadocean" });
    const sources = async () => (await campaignPreflight(h.db, WS, { ...campaign, prospectSources: ["internal", "quickenrich", "apollo"], channelsEnabled: { email: true } })).checks.find((c) => c.key === "sources")!.detail;
    const one = await sources();
    expect(one).toMatch(/^Discovery searches Internal CRM, Source \d\.$/);
    rows("workspace_settings").find((s) => s.workspaceId === WS).membershipPlan = null;
    expect(await sources()).toMatch(/^Discovery searches Internal CRM, Source \d, Source \d\.$/);
  });
});
