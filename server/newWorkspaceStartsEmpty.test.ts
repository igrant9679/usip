/**
 * A new workspace has no sample data in it unless somebody asked (2027-01-01).
 *
 * "New workspace" says "Add sample data … Leave off for a real client
 * workspace". The sample campaign came all the same: it was added to every
 * workspace each time the server started, which is at every release. One made
 * with the switch off had twelve made-up people in it within the day, "2
 * meetings booked" in its numbers, and the setup list on Home said a campaign
 * had been launched.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./seedHelpContent", async (a) => ({ ...(await a<typeof import("./seedHelpContent")>()), seedHelpContent: async () => {} }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { getSetupState } from "./services/setupState";
import { activateDialog } from "@shared/campaignStart";
import { SAMPLE_CANT_START, isSampleCampaign } from "@shared/sampleCampaign";

const HOME = 2, ME = 1;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const caller = (ws = HOME) => appRouter.createCaller({
  user: rows("users")[0],
  req: { protocol: "https", headers: { "x-workspace-id": String(ws) } }, res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const campaigns = (ws: number) => rows("are_campaigns").filter((c) => c.workspaceId === ws);

beforeEach(() => {
  h.db = makeSqlFakeDb({ realMembers: true });
  rows("users").push({ id: ME, openId: "u", name: "Me", email: "o@example.com", loginMethod: "password", role: "admin", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() });
  rows("workspaces").push({ id: HOME, name: "W", slug: "w", ownerUserId: ME, archivedAt: null, plan: "trial" });
  rows("workspace_members").push({ id: 1, workspaceId: HOME, userId: ME, role: "super_admin", deactivatedAt: null, inviteToken: null, lastActiveAt: new Date() });
  rows("workspace_settings").push({ id: 1, workspaceId: HOME, timezone: "America/New_York" });
});

describe("a new workspace", () => {
  it("made without sample data has none, and the next start of the server adds none", async () => {
    const { id } = await caller().workspace.create({ name: "Client Co" });
    expect(campaigns(id)).toEqual([]);
    expect(rows("prospect_queue")).toEqual([]);
    expect(rows("accounts")).toEqual([]);
    // What put it there: nothing that runs by itself may know the sample campaign.
    expect(readFileSync("server/_core/index.ts", "utf8")).not.toMatch(/seedAreDemo|seedWorkspace\(/);
  });

  it("made with it has the sample campaign at once, paused, and only there", async () => {
    const { id } = await caller().workspace.create({ name: "Show Me", seedDemoData: true });
    expect(campaigns(id)).toHaveLength(1);
    expect(campaigns(id)[0]).toMatchObject({ status: "paused", prospectSources: [] });
    expect(isSampleCampaign(campaigns(id)[0].name)).toBe(true);
    expect(campaigns(HOME)).toEqual([]);
    expect(rows("prospect_queue").filter((p) => p.workspaceId === id)).toHaveLength(12);
  });

  it("the demo extras add it to the workspace they were asked for, and to no other", async () => {
    await caller().dangerZone.seedDemoExtras();
    expect(rows("are_campaigns").map((c) => c.workspaceId)).toEqual([HOME]);
  });
});

describe("the sample campaign", () => {
  const sample = { id: 9, workspaceId: HOME, name: "[Demo] Autonomous Outbound — SaaS RevOps VPs", status: "paused", autonomyMode: "batch_approval", autoApproveThreshold: 85, dailySendCap: 50,
    channelsEnabled: { email: true }, prospectSources: [], ownerUserId: ME, startedAt: new Date("2026-12-20T10:00:00Z"), archivedAt: null };
  beforeEach(() => {
    rows("are_campaigns").push({ ...sample });
    rows("prospect_queue").push({ id: 1, workspaceId: HOME, campaignId: 9, sequenceStatus: "enrolled", email: "dana@sample.example" });
    rows("sending_accounts").push({ id: 1, workspaceId: HOME, enabled: true, provider: "smtp", fromEmail: "sam@lender.example" });
  });

  it("can't be started: its people are made up, and a mailbox would have written to them", async () => {
    await expect(caller().are.campaigns.setStatus({ id: 9, status: "active" })).rejects.toThrow(SAMPLE_CANT_START);
    expect(campaigns(HOME)[0].status).toBe("paused");
    // The same for a campaign with its people, under a name of its own.
    campaigns(HOME)[0].name = "Libraries";
    await caller().are.campaigns.setStatus({ id: 9, status: "active" });
    expect(campaigns(HOME)[0].status).toBe("active");
  });

  it("the Activate box says so instead of listing things to fix", () => {
    expect(activateDialog(sample, null, [{ key: "sender", label: "Sender accounts", ok: false, blocking: true, detail: "No mailbox." }]))
      .toEqual({ blocked: true, title: `"${sample.name}" can't be started`, lead: SAMPLE_CANT_START, lines: [], confirmLabel: "OK" });
  });

  it("is not the workspace's own first campaign", async () => {
    expect((await getSetupState(HOME)).checklist.campaign).toBe(false);
  });

  it.each([["[Demo] x", true], ["[demo] y", true], ["Demo requests", false], ["Our [demo] push", false], ["", false], [null, false]])("%s", (name, is) => {
    expect(isSampleCampaign(name)).toBe(is);
  });
});
