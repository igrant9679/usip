/**
 * A workspace follows another one's settings (owner, 2026-12-31: CommunityForce
 * shares its settings with FundMyOrg). services/sharedSettings; pinned here:
 *   - the lender's values, at once and after every later change there
 *   - what it had is kept, and stopping gives it back or leaves the new ones
 *   - while it follows, a change here is refused, and only of what it follows
 *   - only an admin of both can start it; no chains
 *   - pausing, keys, security and billing never travel: every column of
 *     workspace_settings is in a group or in the list of those kept apart
 *   - everything that writes a followed setting asks first
 *
 * Through the real procedures, on the SQL-evaluating fake with real members.
 */
import { readFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { getTableColumns } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, hasPermission: async () => true, checkPermission: async () => {} }));

import { workspaceSettings } from "../drizzle/schema";
import { SETTING_GROUPS, showSetting, settingGroup } from "@shared/settingGroups";
import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { endSettingSharesOf, forgetSettingShares, keepAllSettingsInStep, lendSettings, sameSetting } from "./services/sharedSettings";
import { getWorkspaceSendWindow, invalidateSendWindowCache } from "./services/sendWindow";

const CF = 4, FMO = 7, LSI = 2;
const OWNER = 10; // admin of CF, FMO and LSI
const ADMIN_CF = 11; // admin of CF, a rep in FMO
const REP = 12; // a rep in CF, admin of FMO

const rows = (t: string) => h.db.rowsOf(t) as any[];
const settings = (ws: number) => rows("workspace_settings").find((r) => r.workspaceId === ws);
const voice = (ws: number) => rows("brand_voice_profiles").find((r) => r.workspaceId === ws);
const shares = () => rows("workspace_setting_shares");
const caller = (userId: number, ws: number) => appRouter.createCaller({
  user: { id: userId, openId: `u${userId}`, email: `u${userId}@example.com`, name: `U${userId}`, loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(), mfaTotpEnabledAt: null },
  req: { protocol: "https", headers: { "x-workspace-id": String(ws) } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const code = async (p: Promise<unknown>) => { try { await p; } catch (e: any) { return e.code as string; } return "OK"; };
const said = async (p: Promise<unknown>) => { try { await p; } catch (e: any) { return e.message as string; } return "OK"; };
type G = Parameters<ReturnType<typeof caller>["workspaceSharing"]["shareSettings"]>[0]["groups"];
const lend = (...groups: G) => caller(OWNER, CF).workspaceSharing.shareSettings({ groups, targetWorkspaceId: FMO });

beforeEach(() => {
  h.db = makeSqlFakeDb({ realMembers: true });
  forgetSettingShares();
  invalidateSendWindowCache();
  const user = (id: number) => ({ id, openId: `u${id}`, email: `u${id}@example.com`, name: `U${id}`, loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(), mfaTotpEnabledAt: null });
  rows("users").push(user(OWNER), user(ADMIN_CF), user(REP));
  const ws = (id: number, name: string) => ({ id, name, slug: `ws${id}`, ownerUserId: OWNER, archivedAt: null, plan: "trial" });
  rows("workspaces").push(ws(CF, "Lender Co"), ws(FMO, "Borrower Org"), ws(LSI, "Third Media"));
  let mid = 0;
  const member = (workspaceId: number, userId: number, role: string) => ({ id: ++mid, workspaceId, userId, role, deactivatedAt: null, inviteToken: null, lastActiveAt: new Date() });
  rows("workspace_members").push(
    member(CF, OWNER, "super_admin"), member(FMO, OWNER, "super_admin"), member(LSI, OWNER, "admin"),
    member(CF, ADMIN_CF, "admin"), member(FMO, ADMIN_CF, "rep"), member(CF, REP, "rep"), member(FMO, REP, "admin"),
  );
  const set = (workspaceId: number, more: object = {}) => ({
    workspaceId, enforce2fa: false, timezone: "UTC", currency: "USD", fiscalYearStartMonth: 1, sendWindowStartHour: 6, sendWindowEndHour: 21, sendWindowDays: "1,2,3,4,5",
    outboundPausedAt: null, companyDescription: null, valueProposition: null, companyKeywords: null, brandPrimary: "#14B89A", emailSignature: null, emailOpenTracking: true, emailClickTracking: true,
    taskAutopilotMode: "off", taskAutopilotDailyCap: 50, dealAutopilotMode: "off", dealAutopilotDailyCap: 50, nightlyPipelineEnabled: false, aiDefaultProvider: null, areScraperSources: null, areDefaultDailySendCap: 50, ...more,
  });
  rows("workspace_settings").push(
    set(CF, { timezone: "America/New_York", sendWindowStartHour: 9, outboundPausedAt: new Date(), companyDescription: "Grant software for foundations.", companyKeywords: ["grants", "awards"], emailSignature: "<p>The Lender team</p>",
      taskAutopilotMode: "approval", nightlyPipelineEnabled: true, aiDefaultProvider: "anthropic", anthropicApiKeyEnc: "secret-of-lender", areScraperSources: { leadocean: true }, areDefaultDailySendCap: 20 }),
    set(FMO, { companyDescription: "What it said before." }), set(LSI),
  );
  rows("brand_voice_profiles").push({ workspaceId: CF, tone: "direct", vocabulary: ["fund"], avoidWords: ["synergy"], applyToAI: true });
});

describe("following", () => {
  it("takes the lender's values now, keeps what it had on file, and leaves the rest alone", async () => {
    const r = await lend("company", "sending");
    expect(r).toEqual({ shared: ["Company profile", "Sending rules"], refused: [] });
    expect(settings(FMO)).toMatchObject({ companyDescription: "Grant software for foundations.", companyKeywords: ["grants", "awards"], sendWindowStartHour: 9 });
    // Groups that were not ticked, and what is never shared.
    expect(settings(FMO)).toMatchObject({ timezone: "UTC", taskAutopilotMode: "off", emailSignature: null, outboundPausedAt: null });
    expect(settings(FMO).anthropicApiKeyEnc ?? null).toBeNull();
    expect(shares().find((s) => s.settingGroup === "company").before).toMatchObject({ companyDescription: "What it said before.", companyKeywords: null });
  });

  it("gives the borrower a brand voice when it had none", async () => {
    await lend("brand");
    expect(voice(FMO)).toMatchObject({ tone: "direct", vocabulary: ["fund"], avoidWords: ["synergy"], applyToAI: true });
    expect(settings(FMO).emailSignature).toBe("<p>The Lender team</p>");
  });

  it("has the lender's values as the share starts, not when something passes them on", async () => {
    const done = await lendSettings({ ownerWorkspaceId: CF, targetWorkspaceId: FMO, targetName: "Borrower Org", groupId: "company", userId: OWNER });
    expect(done).toMatchObject({ already: false });
    expect(done.changed).toBeGreaterThan(0);
    expect(settings(FMO).companyDescription).toBe("Grant software for foundations.");
  });

  it("passes every later change on at once, whichever page made it", async () => {
    await lend("company", "sending", "brand", "autopilots");
    const cf = caller(OWNER, CF);
    await getWorkspaceSendWindow(FMO); // remembered for a minute, and must not be
    await cf.settings.save({ valueProposition: "Awards in half the time.", sendWindowStartHour: 10, outboundPaused: true });
    await cf.brandVoice.save({ tone: "empathetic" });
    await cf.tasks.setAutopilotSettings({ mode: "auto", dailyCap: 7 });
    expect(settings(FMO)).toMatchObject({ valueProposition: "Awards in half the time.", sendWindowStartHour: 10, taskAutopilotMode: "auto", taskAutopilotDailyCap: 7, outboundPausedAt: null });
    expect(await getWorkspaceSendWindow(FMO)).toMatchObject({ window: { startHour: 10 }, paused: false });
    expect(voice(FMO).tone).toBe("empathetic");
    // The follower's own log says where it came from.
    const log = rows("audit_log").filter((a) => a.workspaceId === FMO && a.entityType === "settings_share" && a.actorUserId === null);
    expect(log.map((a) => (typeof a.after === "string" ? JSON.parse(a.after) : a.after))).toContainEqual(expect.objectContaining({ followsWorkspaceId: CF, settings: "Autopilots", changed: 2 }));
  });

  it("the timer catches a change that no page made", async () => {
    await lend("campaigns");
    settings(CF).areDefaultDailySendCap = 33;
    await keepAllSettingsInStep();
    expect(settings(FMO).areDefaultDailySendCap).toBe(33);
    expect(settings(LSI).areDefaultDailySendCap).toBe(50);
  });

  it("writes nothing when nothing differs", async () => {
    await lend("company");
    const before = rows("audit_log").length;
    await keepAllSettingsInStep();
    expect(rows("audit_log").length).toBe(before);
  });
});

describe("while it follows", () => {
  it("refuses a change to what is followed, and says whose it is", async () => {
    await lend("company", "autopilots", "brand", "models", "campaigns");
    const fmo = caller(OWNER, FMO);
    expect(await said(fmo.settings.save({ companyDescription: "Something else." }))).toBe('Not saved: "What the company does" follows Lender Co. Change it there, or stop following it under Settings → Sharing.');
    expect(await code(fmo.tasks.setAutopilotSettings({ mode: "auto" }))).toBe("FORBIDDEN");
    expect(await code(fmo.brandVoice.save({ tone: "professional" }))).toBe("FORBIDDEN");
    expect(await code(fmo.aiCredentials.setDefaultProvider({ provider: "openai" }))).toBe("FORBIDDEN");
    expect(await code(fmo.settings.updateAreSettings({ areDefaultDailySendCap: 99 }))).toBe("FORBIDDEN");
    expect(settings(FMO)).toMatchObject({ companyDescription: "Grant software for foundations.", taskAutopilotMode: "approval", aiDefaultProvider: "anthropic", areDefaultDailySendCap: 20 });
    expect(voice(FMO).tone).toBe("direct");
  });

  it("still saves the rest, and a form that sends a followed setting unchanged", async () => {
    await lend("company");
    await caller(OWNER, FMO).settings.save({ companyDescription: "Grant software for foundations.", companyKeywords: ["grants", "awards"], currency: "EUR", outboundPaused: true });
    expect(settings(FMO).currency).toBe("EUR");
    expect(settings(FMO).outboundPausedAt).toBeTruthy();
    expect(settings(CF).currency).toBe("USD");
  });

  it("tells every member of the borrower whose settings they are, and shows a rep no switch", async () => {
    await lend("company");
    expect(await caller(ADMIN_CF, FMO).workspaceSharing.followed()).toEqual([{ group: "company", label: "Company profile", from: "Lender Co" }]);
    expect(await caller(OWNER, CF).workspaceSharing.followed()).toEqual([]);
    expect(await code(caller(ADMIN_CF, FMO).workspaceSharing.settings())).toBe("FORBIDDEN");
  });
});

describe("stopping", () => {
  it("gives back what it had, from the lender's side", async () => {
    await lend("company", "brand");
    await caller(OWNER, CF).settings.save({ companyDescription: "Newer words." });
    await caller(ADMIN_CF, CF).workspaceSharing.unshareSettings({ groups: ["company"], targetWorkspaceId: FMO, keep: false });
    expect(settings(FMO)).toMatchObject({ companyDescription: "What it said before.", companyKeywords: null });
    expect(shares().map((s) => s.settingGroup)).toEqual(["brand"]);
    await caller(OWNER, CF).settings.save({ companyDescription: "Newest words." });
    expect(settings(FMO).companyDescription).toBe("What it said before.");
  });

  it("for one workspace leaves the others following", async () => {
    await lend("company", "brand");
    await caller(OWNER, CF).workspaceSharing.shareSettings({ groups: ["company", "brand"], targetWorkspaceId: LSI });
    expect(await caller(OWNER, CF).workspaceSharing.unshareSettings({ groups: ["company", "brand", "models"], targetWorkspaceId: FMO, keep: true })).toEqual({ removed: 2 });
    expect(shares().map((s) => [s.targetWorkspaceId, s.settingGroup])).toEqual([[LSI, "company"], [LSI, "brand"]]);
  });

  it("or keeps them as its own, from the borrower's side, free to change", async () => {
    await lend("company");
    const fmo = caller(REP, FMO);
    await fmo.workspaceSharing.stopFollowing({ group: "company", keep: true });
    expect(settings(FMO).companyDescription).toBe("Grant software for foundations.");
    await fmo.settings.save({ companyDescription: "Ours now." });
    expect(settings(FMO).companyDescription).toBe("Ours now.");
    expect(settings(CF).companyDescription).toBe("Grant software for foundations.");
    expect(await fmo.workspaceSharing.stopFollowing({ group: "company", keep: false })).toEqual({ ok: true, removed: false });
    expect(settings(FMO).companyDescription).toBe("Ours now.");
  });

  it("a deleted lender leaves its settings with those that follow them", async () => {
    await lend("company");
    expect(await endSettingSharesOf(CF)).toBe(1);
    expect(shares()).toEqual([]);
    expect(settings(FMO).companyDescription).toBe("Grant software for foundations.");
  });
});

describe("who may, and with whom", () => {
  it("takes an admin of both workspaces", async () => {
    const ask = { groups: ["company" as const], targetWorkspaceId: FMO };
    expect(await code(caller(ADMIN_CF, CF).workspaceSharing.shareSettings(ask))).toBe("FORBIDDEN");
    expect(await code(caller(ADMIN_CF, CF).workspaceSharing.compareSettings(ask))).toBe("FORBIDDEN");
    expect(await code(caller(REP, CF).workspaceSharing.shareSettings(ask))).toBe("FORBIDDEN");
    expect(await code(caller(OWNER, CF).workspaceSharing.shareSettings({ ...ask, targetWorkspaceId: CF }))).toBe("BAD_REQUEST");
    expect(shares()).toEqual([]);
  });

  it("no chains, and one lender a group", async () => {
    await lend("company");
    const there = await caller(OWNER, FMO).workspaceSharing.shareSettings({ groups: ["company", "region"], targetWorkspaceId: LSI });
    expect(there).toEqual({ shared: ["Time zone and currency"], refused: ['"Company profile" follows another workspace here, so it can\'t be passed on.'] });
    const third = caller(OWNER, LSI).workspaceSharing;
    expect((await third.shareSettings({ groups: ["company"], targetWorkspaceId: FMO })).refused[0]).toContain("already follows another workspace in Borrower Org");
    expect((await third.shareSettings({ groups: ["company"], targetWorkspaceId: CF })).refused[0]).toContain("Lender Co shares its own");
    const seen = (await third.settings()).find((g) => g.id === "company")!;
    expect(seen.cannot).toHaveLength(2);
    expect(seen.cannot).toContainEqual({ workspaceId: CF, why: "Lender Co shares its own with another workspace." });
    expect(seen.cannot).toContainEqual({ workspaceId: FMO, why: "Follows another workspace in Borrower Org already." });
    expect(await lend("company")).toEqual({ shared: [], refused: [] });
    expect(shares().filter((s) => s.settingGroup === "company")).toHaveLength(1);
  });

  it("the page shows who follows what", async () => {
    await lend("company");
    const cf = (await caller(OWNER, CF).workspaceSharing.settings()).find((g) => g.id === "company")!;
    expect(cf).toMatchObject({ from: null, sharedWith: [{ workspaceId: FMO, name: "Borrower Org" }], inText: "company profile" });
    const fmo = (await caller(REP, FMO).workspaceSharing.settings()).find((g) => g.id === "company")!;
    expect(fmo).toMatchObject({ from: "Lender Co", sharedWith: [] });
  });
});

describe("what is said before", () => {
  it("names what would change, in words, and each autopilot it starts", async () => {
    const [sending, campaigns, autopilots, models] = await caller(OWNER, CF).workspaceSharing.compareSettings({ groups: ["models", "sending", "autopilots", "campaigns"], targetWorkspaceId: FMO });
    expect(sending).toEqual({ group: "sending", label: "Sending rules", changes: [{ label: "Sends from", from: "6 AM", to: "9 AM" }], turnsOn: [] });
    expect(autopilots!.turnsOn).toEqual(["Task Autopilot", "AI Nightly Pipeline"]);
    expect(autopilots!.changes).toContainEqual({ label: "Task Autopilot", from: "Off", to: "Approve" });
    expect(models!.changes).toEqual([{ label: "Default provider", from: "not set", to: "anthropic" }]);
    // Which prospect sources these are is not for every member to read.
    expect(campaigns!.changes).toContainEqual({ label: "Prospect sources that are on", from: "", to: "" });
    expect(JSON.stringify(campaigns)).not.toContain("leadocean");
    expect(settings(FMO).sendWindowStartHour).toBe(6);
  });

  it("reads like words", () => {
    const s = (g: string, k: string) => settingGroup(g)!.settings.find((x) => x.key === k)!;
    expect(showSetting(s("sending", "sendWindowDays"), "1,2,5")).toBe("Mon, Tue, Fri");
    expect(showSetting(s("sending", "sendWindowEndHour"), 12)).toBe("noon");
    expect(showSetting(s("region", "fiscalYearStartMonth"), 7)).toBe("July");
    expect(showSetting(s("campaigns", "areDefaultChannels"), { email: true, linkedin: false })).toBe("email");
    expect(showSetting(s("sending", "emailOpenTracking"), false)).toBe("off");
    expect(showSetting(s("company", "companyKeywords"), [])).toBe("not set");
    expect(showSetting(s("brand", "emailSignature"), "<p>Pat</p><p>Lender</p>")).toBe("Pat Lender");
    expect(showSetting(s("company", "companyDescription"), "word ".repeat(60)).length).toBeLessThan(92);
  });

  it("the same list in another order of keys is the same setting", () => {
    expect(sameSetting({ a: 1, b: [1, 2] }, { b: [1, 2], a: 1 })).toBe(true);
    expect(sameSetting(null, undefined)).toBe(true);
    expect(sameSetting([1, 2], [2, 1])).toBe(false);
    expect(sameSetting("", null)).toBe(false);
  });
});

/* ─── nothing forgotten ──────────────────────────────────────────────────── */

/** Columns no other workspace ever follows, and why. */
const KEPT_APART: Record<string, string[]> = {
  "each workspace's own hold": ["outboundPausedAt", "aiCallsPausedAt", "outsideHoursUntil"],
  "email sent without anybody approving it": ["aiAutoSendEnabled", "aiAutoSendScoreMin", "aiAutoSendConfidenceMin", "aiAutoSendAllowUnscored"],
  "keys and what comes with them": ["anthropicApiKeyEnc", "openaiApiKeyEnc", "geminiApiKeyEnc", "deepseekApiKeyEnc", "openrouterApiKeyEnc", "xaiApiKeyEnc", "xaiVoiceModel", "apolloApiKeyEnc", "reoonApiKeyEnc", "reoonVerificationEnabled", "quickenrichApiKeyEnc", "plivoAuthId", "plivoAuthTokenEnc", "plivoAppId", "sharedReoonKey", "sharedQuickenrichKey"],
  "sign-in, security and who is told": ["enforce2fa", "ipAllowlist", "sessionTimeoutMin", "inviteExpiryDays", "notifyPolicy", "slackWebhookUrl", "teamsWebhookUrl"],
  "plan and spending limits": ["membershipPlan", "prospectSource", "llmMonthlyTokenCap", "researchDailyRuns", "elsieAssistDailyCap", "apolloDailyPullCap", "quickenrichDailyPullCap", "sharedReoonDailyCap", "sharedQuickenrichDailyCap", "aiCallsMaxConcurrent", "aiCallsDialsPerMinute", "aiCallsDailyMinutes"],
  "names a person or a mailbox of the workspace": ["systemSenderAccountId", "meetingProposalOwnerUserId"],
  "the workspace's own domains and knowledge": ["sendgridInboundDomain", "sendgridInboundToken", "trackedSiteDomains", "knowledgeSummary", "knowledgeSummaryUpdatedAt"],
  "goes with something that is not shared (its fit profile, its proposals)": ["icpFallback", "autoExtendOnOpen", "autoExtendDays"],
  "read by nothing": ["emailFromName"],
  "a record, not a setting": ["workspaceId", "updatedAt", "campaignRoutingLastRunAt", "enrichmentSweepLastRunAt", "enrichmentSweepLastResult", "companyBackfillLastRunAt", "taskAutopilotLastRunAt", "meetingAutopilotLastRunAt", "conversationAutopilotLastRunAt", "dealAutopilotLastRunAt", "socialAutopilotLastRunAt", "jobChangeAutopilotLastRunAt", "followUpAutopilotLastRunAt", "mondayBriefLastAt", "optimizationLastRunAt"],
};

describe("nothing forgotten", () => {
  const shared = SETTING_GROUPS.flatMap((g) => g.settings.map((s) => s.key));
  const columns = shared.filter((k) => !k.startsWith("voice."));

  it("every setting is in one group, or kept apart for a reason", () => {
    const apart = Object.values(KEPT_APART).flat();
    expect(new Set(shared).size).toBe(shared.length);
    expect(columns.filter((k) => apart.includes(k))).toEqual([]);
    expect([...columns, ...apart].sort()).toEqual(Object.keys(getTableColumns(workspaceSettings)).sort());
  });

  it("everything that writes one asks first", () => {
    const files = execSync("git ls-files --cached --others --exclude-standard server", { encoding: "utf8" }).split("\n")
      .filter((f) => f.endsWith(".ts") && !/\.test\.ts$|__fakes__|rawMigrations|services\/sharedSettings\.ts$|demoSeed/.test(f));
    const unguarded: string[] = [];
    let writes = 0;
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      for (const m of src.matchAll(/\.?(update|insert)\((workspaceSettings|brandVoiceProfiles)\)/g)) {
        // From the start of the procedure or function it stands in, to the end of the statement.
        const before = src.slice(0, m.index);
        const start = Math.max(...["Procedure\n", "Procedure.", "async function "].map((s) => before.lastIndexOf(s)), 0);
        const end = src.indexOf(";", m.index! + 1);
        const block = src.slice(start, end);
        const statement = src.slice(m.index!, end);
        const names = m[2] === "brandVoiceProfiles" || columns.some((c) => new RegExp(`\\b${c}\\b`).test(block));
        // `values({ workspaceId })`, a new row's defaults and the "last run" stamps change no setting.
        // A workspace being made has only its time zone, and nothing it could have borrowed yet.
        const seedOnly = /values\(\{\s*workspaceId(: [\w.]+)?,?\s*\}\)/.test(statement) || /LastRunAt|LastAt/.test(statement) || block.startsWith("async function getOrSeedSettings(")
          || (f === "server/services/workspaceCreation.ts" && /^\.?insert\(workspaceSettings\)\.values\(\{ workspaceId, timezone: [^}]*\}\)$/.test(statement));
        if (!names || seedOnly) continue;
        writes++;
        if (!/assertOwnSettings\(|borrowedGroups\(/.test(block)) unguarded.push(`${f}:${before.split("\n").length}`);
      }
    }
    expect(writes).toBeGreaterThan(20);
    expect(unguarded).toEqual([]);
  });

  it("the middleware passes changes on only after a change went through", () => {
    const src = readFileSync("server/_core/workspace.ts", "utf8");
    const at = src.indexOf("await keepSettingsInStep(workspace.id)");
    expect(at).toBeGreaterThan(src.indexOf("await writeAutoAudit("));
    expect(src.slice(at - 120, at)).toContain('if (type === "mutation" && result.ok) {');
  });
});
