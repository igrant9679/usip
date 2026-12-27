/**
 * Rough edges, batch 1 (review 2026-12-09):
 *
 *   6 · A new booking link starts in the rep's own time zone, else the
 *       workspace's, never UTC by default. The availability dialog suggests
 *       the rep's zone and saves the zone it shows, UTC included.
 *   3 · The workspace "Email From-name" field is gone: no sender read it. The
 *       card says where the From name is really set.
 *   7 · Home, Pipeline alerts and Analytics show the stage name an admin
 *       gave a stage, not its key.
 *   8 · The public booking and meeting pages tell a load failure from a dead
 *       link, and offer a retry.
 *
 * (4, the Sequences opt-out wording, is pinned in phase1Sends.test.ts beside
 * the other footer tests.) Run against the SQL-evaluating fake.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "e".repeat(64);
  return { db: null as any };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./_core/llm", async (a) => ({ ...(await a<typeof import("./_core/llm")>()), invokeLLM: async () => { throw new Error("no AI in tests"); } }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { invalidateArchivedWorkspaceCache } from "./_core/workspaceArchive";
import { resolveBookingUrl, workspaceBookingZone } from "./mergeVars";
import { readableStageKey, stageLabelFrom } from "../client/src/lib/stageLabels";

const ROOT = join(__dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];
const WS = 2, OTHER = 3, REP = 7;

const rep = () => appRouter.createCaller({
  user: rows("users").find((u) => u.id === REP),
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) }, socket: { remoteAddress: "127.0.0.1" } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);

beforeEach(() => {
  h.db = makeSqlFakeDb({ realMembers: true });
  invalidateArchivedWorkspaceCache();
  rows("workspaces").push({ id: WS, name: "Acme", slug: "acme", ownerUserId: REP, archivedAt: null, plan: "trial" });
  rows("workspaces").push({ id: OTHER, name: "Other", slug: "other", ownerUserId: 99, archivedAt: null, plan: "trial" });
  rows("users").push({ id: REP, openId: "local:7", name: "Ann Lee", email: "ann@acme.example", role: "user", loginMethod: "password" });
  rows("workspace_members").push({ id: 1, workspaceId: WS, userId: REP, role: "admin", deactivatedAt: null, inviteToken: null, lastActiveAt: new Date(), createdAt: new Date() });
});

/* ── 6 · booking links start in a real time zone ───────────────────────── */

describe("a new booking link starts in the rep's time zone, not UTC (6)", () => {
  it("the rep's browser zone wins", async () => {
    rows("workspace_settings").push({ id: 1, workspaceId: WS, timezone: "Europe/London" });
    const link = await rep().bookingLinks.mine({ timezone: "America/Chicago" });
    expect(link.timezone).toBe("America/Chicago");
    expect(rows("booking_links")).toHaveLength(1);
  });

  it("without one, the workspace's zone; without either, null (UTC)", async () => {
    rows("workspace_settings").push({ id: 1, workspaceId: WS, timezone: "Europe/London" });
    rows("workspace_settings").push({ id: 2, workspaceId: OTHER, timezone: "Asia/Tokyo" });
    expect((await rep().bookingLinks.mine()).timezone).toBe("Europe/London");
    h.db = makeSqlFakeDb({ realMembers: true });
    rows("workspaces").push({ id: WS, name: "Acme", slug: "acme", ownerUserId: REP, archivedAt: null, plan: "trial" });
    rows("users").push({ id: REP, openId: "local:7", name: "Ann Lee", email: "ann@acme.example", role: "user", loginMethod: "password" });
    rows("workspace_members").push({ id: 1, workspaceId: WS, userId: REP, role: "admin", deactivatedAt: null, inviteToken: null, lastActiveAt: new Date(), createdAt: new Date() });
    rows("workspace_settings").push({ id: 2, workspaceId: OTHER, timezone: "Asia/Tokyo" });
    expect((await rep().bookingLinks.mine()).timezone).toBeNull();
  });

  it("a made-up zone or a plain UTC is not taken as the rep's choice", async () => {
    rows("workspace_settings").push({ id: 1, workspaceId: WS, timezone: "America/New_York" });
    expect(await workspaceBookingZone(h.db, WS, "Mars/Olympus_Mons")).toBe("America/New_York");
    expect(await workspaceBookingZone(h.db, WS, "UTC")).toBe("America/New_York");
    rows("workspace_settings")[0].timezone = "UTC";
    expect(await workspaceBookingZone(h.db, WS, null)).toBeNull();
    rows("workspace_settings")[0].timezone = "Not/AZone";
    expect(await workspaceBookingZone(h.db, WS, undefined)).toBeNull();
  });

  it("an existing link keeps the zone it has, even null", async () => {
    rows("workspace_settings").push({ id: 1, workspaceId: WS, timezone: "Europe/London" });
    rows("booking_links").push({ id: 3, workspaceId: WS, userId: REP, slug: "ann-lee-7", title: "Intro", active: true, durationMin: 30, bookingCount: 0, startHour: 9, endHour: 17, workDays: "1,2,3,4,5", timezone: null });
    expect((await rep().bookingLinks.mine({ timezone: "America/Chicago" })).timezone).toBeNull();
    expect(rows("booking_links")[0].timezone).toBeNull();
  });

  it("{{bookingLink}}'s lazy provision uses the workspace zone too", async () => {
    rows("workspace_settings").push({ id: 1, workspaceId: WS, timezone: "Australia/Sydney" });
    await resolveBookingUrl(WS, REP, "https://app.example");
    expect(rows("booking_links")).toHaveLength(1);
    expect(rows("booking_links")[0].timezone).toBe("Australia/Sydney");
  });

  it("an explicit UTC saved from the dialog is stored as UTC, not cleared", async () => {
    await rep().bookingLinks.mine({ timezone: "America/Chicago" });
    await rep().bookingLinks.update({ timezone: "UTC" });
    expect(rows("booking_links")[0].timezone).toBe("UTC");
  });

  it("the dialog suggests the rep's zone, saves what it shows, and says when none is saved", () => {
    const src = read("client/src/pages/usip/MeetingsV2.tsx");
    expect(src).toContain('useState<string>(link?.timezone ?? browserTz ?? "UTC")');
    expect(src).toContain("save.mutate({ timezone: tz, startHour, endHour, workDays: days, skipHolidays })");
    expect(src).not.toContain('tz === "UTC" ? null : tz');
    expect(src).toMatch(/\{noZoneSaved && <p [^>]*data-booking-no-zone=""/);
    expect(src).toContain("trpc.bookingLinks.mine.useQuery({ timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }");
  });
});

/* ── 3 · the dead From-name field ──────────────────────────────────────── */

describe("the workspace From-name field no sender read is gone (3)", () => {
  it("Settings no longer offers it and says where the From name is set", () => {
    const src = read("client/src/pages/usip/Settings.tsx");
    const at = src.indexOf("function BrandingTab(");
    expect(at).toBeGreaterThan(-1);
    const card = src.slice(at, src.indexOf("\nfunction ", at + 10));
    expect(card).not.toContain('aria-label="Email From-name"');
    expect(card).not.toContain("emailFromName: fromName");
    expect(card).toContain('data-from-name-note=""');
    expect(card).toContain('<Link href="/v2/settings/sending-accounts"');
  });

  it("the Sending accounts form it points to does edit a mailbox's From name", () => {
    expect(read("client/src/pages/usip/SendingAccounts.tsx")).toContain('aria-label="From name"');
  });
});

/* ── 7 · stage names, not stage keys ───────────────────────────────────── */

describe("stage names come from the workspace's pipelines (7)", () => {
  function seedStages() {
    rows("crm_pipelines").push({ id: 10, workspaceId: WS, name: "Default", isDefault: true, sortOrder: 0 });
    rows("crm_pipelines").push({ id: 11, workspaceId: WS, name: "Renewals", isDefault: false, sortOrder: 1 });
    rows("crm_pipeline_stages").push(
      { id: 1, workspaceId: WS, pipelineId: 11, key: "proposal", label: "Renewal quote", sortOrder: 0 },
      { id: 2, workspaceId: WS, pipelineId: 10, key: "proposal", label: "Pricing sent", sortOrder: 2 },
      { id: 3, workspaceId: WS, pipelineId: 10, key: "discovery_call", label: "First call", sortOrder: 1 },
      { id: 4, workspaceId: WS, pipelineId: 11, key: "renewal_due", label: "Up for renewal", sortOrder: 1 },
      { id: 5, workspaceId: OTHER, pipelineId: 99, key: "secret_stage", label: "Theirs", sortOrder: 0 },
    );
  }

  it("stageLabels maps each key to its label, the default pipeline's first, this workspace only", async () => {
    seedStages();
    const labels = await rep().crmPipelines.stageLabels();
    expect(labels).toEqual({ proposal: "Pricing sent", discovery_call: "First call", renewal_due: "Up for renewal" });
  });

  it("a key with no label reads as words, capitalised", () => {
    expect(stageLabelFrom({ proposal: "Pricing sent" }, "proposal")).toBe("Pricing sent");
    expect(stageLabelFrom({ proposal: "Pricing sent" }, "closed_won")).toBe("Closed won");
    expect(stageLabelFrom(undefined, "negotiation")).toBe("Negotiation");
    expect(stageLabelFrom({}, null)).toBe("");
    expect(readableStageKey("")).toBe("");
  });

  it("Home, Pipeline alerts and Analytics ask for the label, not the key", () => {
    const home = read("client/src/pages/usip/Home.tsx");
    expect(home).toContain("secondary={[c.stageLabel(d.stage), d.value");
    expect(home).toContain("const stageLabel = useStageLabel();");
    const alerts = read("client/src/pages/usip/PipelineAlerts.tsx");
    expect(alerts).toContain('Stuck in <span className="font-medium">{stageLabel(deal.stage)}</span>');
    expect(alerts).toContain('<Badge variant="secondary" className="text-xs">{stageLabel(deal.stage)}</Badge>');
    const analytics = read("client/src/pages/usip/AnalyticsV2.tsx");
    expect(analytics).toContain("{stageLabel(s.stage)}</div>");
    for (const [name, src] of [["Home", home], ["PipelineAlerts", alerts], ["AnalyticsV2", analytics]] as const) {
      expect(src, name).not.toMatch(/stage\)?\??\.replace\(\/_\/g/);
    }
  });
});

/* ── 8 · a failed load is not a dead link ──────────────────────────────── */

describe("the public meeting pages tell a failed load from a dead link (8)", () => {
  for (const [file, deadLink] of [
    ["client/src/pages/BookingManagePage.tsx", "This booking link isn't valid any more"],
    ["client/src/pages/MeetingPickPage.tsx", "This link isn't valid any more"],
  ] as const) {
    it(`${file.split("/").pop()}: anything but NOT_FOUND offers Try again before the dead-link message`, () => {
      const src = read(file);
      const failed = src.indexOf('!d && view.error && view.error.data?.code !== "NOT_FOUND" ? (');
      const dead = src.indexOf(deadLink);
      expect(failed).toBeGreaterThan(-1);
      expect(dead).toBeGreaterThan(-1);
      expect(failed).toBeLessThan(dead);
      const branch = src.slice(failed, dead);
      expect(branch).toContain('data-load-failed=""');
      expect(branch).toContain("onClick={() => view.refetch()}");
      expect(branch).toContain("Try again");
    });
  }
});
