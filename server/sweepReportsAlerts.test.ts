/**
 * The 2026-12-12 sweep, "Reports and alerts" (items 32, 33, 35 to 38), against
 * the real routers on the SQL fake. Nothing here starts an email that did not
 * go before: a mention's email half is the owner's call (item 35).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "r".repeat(64);
  return { db: null as any, mail: [] as any[], ran: [] as string[], agingThrows: false };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./emailDelivery", async (a) => ({
  ...(await a<typeof import("./emailDelivery")>()),
  sendSystemEmail: async (_ws: number, msg: unknown) => { h.mail.push(msg); return { ok: true }; },
  sendWorkspaceEmail: async (_ws: number, msg: unknown) => { h.mail.push(msg); return { ok: true }; },
}));
vi.mock("./routers/operations", async (a) => ({
  ...(await a<typeof import("./routers/operations")>()),
  checkDealAging: async () => { h.ran.push("aging"); if (h.agingThrows) throw new Error("boom"); return { rulesChecked: 0, dealsMatched: 0, actionsTriggered: 0 }; },
}));
vi.mock("./routers/sequences", async (a) => ({
  ...(await a<typeof import("./routers/sequences")>()),
  checkAndPromoteAbVariants: async () => { h.ran.push("ab"); return { promoted: 0 }; },
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { _clearWorkspaceTimezoneCache } from "./services/workspaceTimezone";
import { renderReportHtml } from "./services/reportScheduler";
import { renderWidgetHtml, widgetLines } from "./services/dashboardEmail";
import { customWebhookBody } from "./services/webhookBody";
import { notifyIfEnabled } from "./services/policyNotify";
import { runNightlyBatch } from "./nightlyBatch";
import { npsOf, npsTotals } from "@shared/nps";
import { filterOnField, reportOpsFor, runnableFilters } from "../client/src/lib/reportFilters";

const read = (p: string) => readFileSync(join(__dirname, "..", p), "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];
const WS = 2, ME = 1, PAL = 3;
const NY = "America/New_York";
const caller = () => appRouter.createCaller({
  user: rows("users").find((u) => u.id === ME),
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) }, socket: { remoteAddress: "127.0.0.1" } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);
async function refusal(p: Promise<unknown>): Promise<string> {
  try { await p; } catch (e: any) { return `${e.code}: ${e.message}`; }
  throw new Error("expected a refusal, but it resolved");
}

beforeEach(() => {
  h.db = makeSqlFakeDb({ realMembers: true });
  h.mail = [];
  h.ran = [];
  h.agingThrows = false;
  _clearWorkspaceTimezoneCache();
  rows("workspaces").push({ id: WS, name: "W", slug: "w", ownerUserId: ME, archivedAt: null, plan: "trial" });
  const user = (id: number, name: string) => ({ id, openId: `u${id}`, name, email: `u${id}@x.example`, loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() });
  rows("users").push(user(ME, "Me"), user(PAL, "Pal"));
  const member = (id: number, userId: number, role: string) => ({ id, workspaceId: WS, userId, role, deactivatedAt: null, inviteToken: null, lastActiveAt: new Date(), notifEmail: null, notifPrefs: null });
  rows("workspace_members").push(member(1, ME, "admin"), member(2, PAL, "rep"));
  rows("workspace_settings").push({ workspaceId: WS, timezone: NY });
});
afterEach(() => { _clearWorkspaceTimezoneCache(); });

describe("32: report filters on dates and people", () => {
  // Close dates are stored at noon UTC of their own day; created is an instant.
  const deal = (id: number, close: string | null, created = "2026-12-10T12:00:00Z") => rows("opportunities").push({
    id, workspaceId: WS, accountId: 1, name: `D${id}`, stage: "discovery", value: 10, ownerUserId: ME, daysInStage: 0,
    closeDate: close ? new Date(`${close}T12:00:00Z`) : null, createdAt: new Date(created),
  });
  const names = async (filters: unknown[]) =>
    ((await caller().reports.run({ object: "deals", columns: ["name"], filters, aggregate: "count" } as never)).rows as any[]).map((r) => r.name).sort();

  it("the last day is inside 'on or before', and 'on' finds the day", async () => {
    deal(1, "2026-12-30");
    deal(2, "2026-12-31");
    deal(3, "2027-01-01");
    const f = (op: string, value = "2026-12-31") => [{ field: "closeDate", op, value }];
    expect(await names(f("lte"))).toEqual(["D1", "D2"]);
    expect(await names(f("eq"))).toEqual(["D2"]);
    expect(await names(f("neq"))).toEqual(["D1", "D3"]);
    expect(await names(f("gt"))).toEqual(["D3"]);
    expect(await names(f("gte"))).toEqual(["D2", "D3"]);
    expect(await names(f("lt"))).toEqual(["D1"]);
  });

  it("'is empty' and 'is not empty' work on a date", async () => {
    deal(1, "2026-12-30");
    deal(2, null);
    expect(await names([{ field: "closeDate", op: "is_empty" }])).toEqual(["D2"]);
    expect(await names([{ field: "closeDate", op: "not_empty" }])).toEqual(["D1"]);
  });

  it("an instant's day is the workspace's, not UTC's", async () => {
    deal(1, null, "2026-12-11T03:30:00Z"); // 22:30 on the 10th in New York
    deal(2, null, "2026-12-11T06:30:00Z"); // 01:30 on the 11th
    expect(await names([{ field: "createdAt", op: "eq", value: "2026-12-10" }])).toEqual(["D1"]);
    expect(await names([{ field: "createdAt", op: "gte", value: "2026-12-11" }])).toEqual(["D2"]);
  });

  it("a date that isn't one is refused in words", async () => {
    expect(await refusal(names([{ field: "closeDate", op: "eq", value: "soon" }]))).toBe('BAD_REQUEST: "soon" is not a date');
    expect(await refusal(names([{ field: "closeDate", op: "eq", value: "" }]))).toBe('BAD_REQUEST: Pick a date for the "Close date" filter.');
  });

  it("the builder offers what each kind of field can take, and keeps what a saved report holds", () => {
    const ops = (kind: any, cur?: string, field = "x") => reportOpsFor("deals", field, kind, cur).map((o) => o.value);
    expect(ops("user")).toEqual(["eq", "neq", "is_empty", "not_empty"]);
    expect(ops("date")).not.toContain("contains");
    expect(ops("text", undefined, "stage")).toContain("is_won");
    expect(ops("text")).not.toContain("is_won");
    expect(ops("date", "contains")).toContain("contains");
    expect(filterOnField({ field: "name", op: "contains", value: "acme" }, { key: "closeDate", kind: "date" }, "text", "deals")).toEqual({ field: "closeDate", op: "gte", value: "" });
  });

  it("a filter still waiting for a date or a person is left out of the run", () => {
    const kindOf = (f: string) => ({ closeDate: "date", owner: "user", name: "text" } as const)[f as "name"];
    const f = [{ field: "closeDate", op: "eq", value: "" }, { field: "owner", op: "eq", value: " " }, { field: "closeDate", op: "is_empty" }, { field: "name", op: "eq", value: "" }, { field: "owner", op: "eq", value: "3" }];
    expect(runnableFilters(f, "deals", kindOf as never)).toEqual([f[2], f[3], f[4]]);
  });
});

describe("33: emailed reports and dashboards carry the right numbers", () => {
  const base = { columns: [{ key: "g", label: "Stage", kind: "text" }, { key: "agg", label: "Average value", kind: "number" }], rows: [{ g: "a", agg: 10 }, { g: "b", agg: 30 }], grouped: true, truncated: true, total: 41, offset: 0 };

  it("an average is the average of everything, not the groups' averages added up", () => {
    const html = renderReportHtml("R", { ...base, totals: { agg: 12.5 }, totalKinds: { agg: "avg" } } as never, NY);
    expect(html).toContain("12.5");
    expect(html).not.toMatch(/<b>40<\/b>/);
    expect(html).toContain("<b>41</b> groups");
    expect(html).toContain("of 41 groups");
  });

  it("every kind of widget is written out, not as a dash", () => {
    const w = (data: any) => widgetLines(data, NY);
    expect(w({ type: "kpi", value: 1250, format: "currency" }).value).toBe("$1,250");
    expect(w({ type: "kpi", value: 41.25, format: "percent" }).value).toBe("41.3%");
    expect(w({ type: "funnel", series: [{ stage: "closed_won", count: 1, value: 500 }] }).lines).toEqual([{ label: "Closed won", value: "1 deal · $500" }]);
    expect(w({ type: "leaderboard", rows: [{ rank: 1, name: "Pal", count: 2, value: 900 }] }).lines).toEqual([{ label: "1. Pal", value: "2 deals won · $900" }]);
    expect(w({ type: "goal_progress", current: 50, target: 200, pct: 25 }).value).toBe("$50 of $200 (25%)");
    expect(w({ type: "bar", series: [{ label: "Oct", value: 3 }] }).lines).toEqual([{ label: "Oct", value: "$3" }]);
    for (const type of ["funnel", "bar", "pie", "table", "leaderboard", "rep_performance", "activity_feed", "email_health", "proposal_expiry_funnel", "heatmap", "scatter"]) {
      expect(renderWidgetHtml({ type, title: "T", series: [], rows: [], items: [] }, NY), type).not.toContain(">—<");
    }
  });

  it("names in a widget are escaped, and a long list says how much was left out", () => {
    const html = renderWidgetHtml({ type: "table", title: "<b>T</b>", rows: Array.from({ length: 15 }, (_, i) => ({ name: `<i>${i}</i>`, value: i })) }, NY);
    expect(html).toContain("&lt;b&gt;T&lt;/b&gt;");
    expect(html).toContain("&lt;i&gt;0&lt;/i&gt;");
    expect(html).not.toContain("<i>");
    expect(html).toContain("3 more on the dashboard.");
  });
});

describe("35: the mention switch mutes mentions in the app", () => {
  beforeEach(() => { rows("accounts").push({ id: 5, workspaceId: WS, name: "Acme", archivedAt: null, ownerUserId: ME }); });
  const mention = () => caller().activities.addNote({ relatedType: "account", relatedId: 5, body: `Hi @[Pal](user:${PAL})` });

  it("on: a notice in the app and no email; off: neither", async () => {
    await mention();
    expect(rows("notifications").filter((n) => n.userId === PAL && n.kind === "mention")).toHaveLength(1);
    expect(h.mail).toEqual([]);
    rows("notifications").length = 0;
    rows("workspace_settings")[0].notifyPolicy = { mention: { inApp: false, email: true } };
    await mention();
    expect(rows("notifications")).toEqual([]);
    expect(h.mail).toEqual([]);
  });

  it("an in-app-only notice never becomes an email, whatever the switch says", async () => {
    rows("workspace_settings")[0].notifyPolicy = { mention: { inApp: true, email: true } };
    const notice = { workspaceId: WS, userId: PAL, event: "mention" as const, kind: "mention" as const, title: "T", body: "B" };
    await notifyIfEnabled({ ...notice, inAppOnly: true });
    await notifyIfEnabled({ ...notice, title: "Emailed" });
    // The email leaves after the call returns; the in-app-only one's would be here first.
    await vi.waitFor(() => expect(h.mail).toHaveLength(1));
    expect(h.mail[0].subject).toBe("Emailed");
    // Its link opens a page that exists.
    expect(JSON.stringify(h.mail[0])).toContain("/v2/inbox?tab=notifications");
  });
});

describe("36: stuck deals and A/B winners don't depend on the nightly pipeline", () => {
  it("both run with it off everywhere, and one failing leaves the other", async () => {
    rows("workspace_settings")[0].nightlyPipelineEnabled = false;
    expect(await runNightlyBatch()).toMatchObject({ workspacesProcessed: 0 });
    expect(h.ran).toEqual(["aging", "ab"]);
    h.ran = [];
    h.agingThrows = true;
    await runNightlyBatch();
    expect(h.ran).toEqual(["aging", "ab"]);
  });
});

describe("37: a workflow's webhook sends the event unless a body was typed", () => {
  it("blank, {} and nothing mean the event; JSON goes as JSON; other text as a string", () => {
    for (const blank of [undefined, null, "", "  ", "{}", " { } ", "[]", {}, "null"]) expect(customWebhookBody(blank), JSON.stringify(blank)).toBeNull();
    expect(customWebhookBody('{"a": 1}')).toBe('{"a":1}');
    expect(customWebhookBody({ a: 1 })).toBe('{"a":1}');
    expect(customWebhookBody("hello")).toBe('"hello"');
  });

  it("the sender and both test runs read it the same way", () => {
    for (const f of ["workflowEngine", "workflowDryRun", "workflowRecordDryRun"]) expect(read(`server/services/${f}.ts`), f).toContain("customWebhookBody(");
  });
});

describe("38: NPS is blank until somebody is asked", () => {
  it("the default 0 is not a score; a 0 somebody gave is", () => {
    expect(npsOf({ npsScore: 0, npsHistory: null })).toBeNull();
    expect(npsOf({ npsScore: 0, npsHistory: [{ score: 0 }] })).toBe(0);
    expect(npsOf({ npsScore: 60 })).toBe(60);
    expect(npsTotals([{ npsScore: 0 }, { npsScore: 0 }])).toEqual({ surveyed: 0, avg: null, band: null });
    expect(npsTotals([{ npsScore: 0 }, { npsScore: 80 }, { npsScore: 0, npsHistory: [{}] }])).toEqual({ surveyed: 2, avg: 40, band: 0 });
  });

  it("a workspace that asked nobody reads blank, not -100", async () => {
    rows("accounts").push({ id: 5, workspaceId: WS, name: "Acme", archivedAt: null });
    rows("customers").push({ id: 1, workspaceId: WS, accountId: 5, arr: "100", healthScore: 50, healthTier: "healthy", npsScore: 0, npsHistory: null, expansionPotential: "0", contractEnd: null, churnedAt: null });
    expect(await caller().cs.kpis()).toMatchObject({ avgNps: null, npsBand: null, npsSurveyed: 0 });
  });
});
