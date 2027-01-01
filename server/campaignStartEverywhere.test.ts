/**
 * Starting a campaign says the same thing wherever it is done (2026-12-31).
 * It emails strangers, and the campaign page and list said who, when, how many
 * a day and what is missing. Start on the Autopilots page asked "The campaign
 * starts finding and contacting prospects" with no check, and Elsie's card said
 * "Set campaign #13 to ACTIVE", then failed after Confirm when it could not
 * start. One hook now starts it on every page, one rule refuses it, and her
 * card is written with the same words from the same check.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "9".repeat(64);
  return {
    db: null as any, turns: [] as any[], sent: [] as any[],
    // The hook's surroundings: what it asked, what it told, what it sent.
    asked: [] as any[], told: [] as any[], ran: [] as any[], opts: null as any, checks: [] as any[] | null,
  };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./_core/llm", async (a) => ({
  ...(await a<typeof import("./_core/llm")>()),
  invokeLLM: async (params: any) => {
    h.sent.push(params.messages.map((m: any) => ({ ...m })));
    return { choices: [{ message: h.turns.shift() ?? { content: "Done." } }] };
  },
}));
vi.mock("react", async (a) => ({ ...(await a<typeof import("react")>()), useRef: (v: unknown) => ({ current: v }) }));
vi.mock("sonner", () => ({ toast: { success: (t: string) => h.told.push(t), error: (t: string) => h.told.push(`error: ${t}`) } }));
vi.mock("@/components/usip/Common", () => ({ confirmAction: (o: any, yes: () => void) => h.asked.push({ ...o, yes }) }));
vi.mock("@/lib/entityCache", () => ({ invalidateCampaignReads: () => h.told.push("read again") }));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    settings: { get: { useQuery: () => ({ data: { timezone: "America/New_York", sendWindowStartHour: 9, sendWindowEndHour: 17, sendWindowDays: [1, 2, 3, 4, 5] } }) } },
    are: { campaigns: { setStatus: { useMutation: (o: any) => { h.opts = o; return { isPending: false, mutate: (v: any) => h.ran.push(v) }; } } } },
    useUtils: () => ({ are: { campaigns: { preflight: { fetch: async () => { if (!h.checks) throw new Error("offline"); return { checks: h.checks }; } } } } }),
  },
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { TIMEZONE_UNSET_ON_LAUNCH } from "@shared/sendWindow";
import { useCampaignSwitch } from "../client/src/components/usip/are/activateConfirm";

const ROOT = join(__dirname, "..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");
const WS = 5, ME = 1, DAY = 86_400_000;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const caller = () => appRouter.createCaller({
  user: { id: ME, openId: "u", email: "o@example.com", name: "O", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const campaign = () => rows("are_campaigns")[0];
const settings = () => rows("workspace_settings")[0];

beforeEach(() => {
  Object.assign(h, { turns: [], sent: [], asked: [], told: [], ran: [], opts: null, checks: [] });
  h.db = makeSqlFakeDb({ realMembers: true });
  rows("users").push({ id: ME, name: "Me", email: "o@example.com" });
  rows("workspace_members").push({ id: 1, workspaceId: WS, userId: ME, role: "admin", deactivatedAt: null, inviteToken: null, lastActiveAt: new Date() });
  rows("workspaces").push({ id: WS, name: "W", slug: "w", ownerUserId: ME, archivedAt: null, plan: "trial" });
  rows("workspace_settings").push({ id: 1, workspaceId: WS, timezone: "America/New_York", sendWindowStartHour: 8, sendWindowEndHour: 17, sendWindowDays: [1, 2, 3, 4, 5], outboundPausedAt: null });
  rows("sending_accounts").push({ id: 1, workspaceId: WS, enabled: true, provider: "smtp", fromEmail: "sam@lsi.example" });
  rows("are_campaigns").push({
    id: 13, workspaceId: WS, name: "Example counties", status: "paused", autonomyMode: "batch_approval", autoApproveThreshold: null, dailySendCap: 40,
    channelsEnabled: { email: true }, prospectSources: ["internal"], ownerUserId: ME, startedAt: new Date(Date.now() - 90 * DAY), archivedAt: null, targetProspectCount: 100,
    icpOverrides: { targetTitles: ["County Administrator"] },
  });
  rows("ai_help_conversations").push({ id: 55, workspaceId: WS, userId: ME, lastMessageAt: new Date() });
});

describe("Elsie's card", () => {
  const uses = (name: string, args: unknown) => ({ content: "", tool_calls: [{ id: "c1", type: "function", function: { name, arguments: JSON.stringify(args) } }] });
  const chat = (turn: unknown) => { h.turns = [turn, { content: "Here is why." }]; return caller().assistant.chat({ conversationId: 55, message: "Start the counties campaign" }); };
  const byName = (status: string, campaignId = 13) => uses("set_campaign_status", { campaignId, status });
  const byPath = (input: unknown) => uses("run_action", { path: "are.campaigns.setStatus", input });
  const card = async (turn: unknown) => { const r = await chat(turn); expect(r.pendingActions).toHaveLength(1); return r.pendingActions[0].description as string; };
  /** What she was handed back in place of a card. */
  const refused = async (turn: unknown) => {
    const r = await chat(turn);
    expect(r.pendingActions).toEqual([]);
    expect(rows("ai_assistant_proposals")).toEqual([]);
    return String(h.sent.at(-1).map((m: any) => m.content).find((c: string) => /^\[tool_result \w+\]: \{"error"/.test(c)));
  };

  it("names the campaign and says whom it writes to, when and how many, by either tool", async () => {
    const text = await card(byName("active"));
    expect(text).toContain('Activate "Example counties" and start sending?');
    expect(text).toContain("This starts real sending.");
    expect(text).toContain("up to 40 a day for this campaign");
    expect(text).toContain("America/New_York");
    expect(text).toContain("Batch approval: only the people you approve are sequenced and sent.");
    expect(rows("ai_assistant_proposals")[0].description).toBe(text);
    expect(await card(byPath({ id: 13, status: "active" }))).toBe(text);
  });

  it("lists what the Activate dialog lists, each on a line of its own", async () => {
    settings().outboundPausedAt = new Date();
    rows("prospects").push({ id: 107, workspaceId: WS, email: "p7@them.example", emailStatus: "valid" });
    rows("prospect_queue").push({ id: 7, workspaceId: WS, campaignId: 13, personProspectId: 107, email: "p7@them.example", sequenceStatus: "enrolled" });
    rows("are_execution_queue").push(
      { id: 1, workspaceId: WS, campaignId: 13, prospectQueueId: 7, channel: "email", status: "sent", executedAt: new Date(Date.now() - 41 * DAY - 3_600_000) },
      { id: 2, workspaceId: WS, campaignId: 13, prospectQueueId: 7, channel: "email", status: "scheduled", executedAt: null },
    );
    const text = await card(byName("active"));
    expect(text).toContain("Outbound is paused for this workspace right now");
    expect(text).toContain("\nWorth knowing before it starts:\n• ");
    expect(text).toContain("\n• Long silence: 1 person last heard from this campaign more than 30 days ago (41 days)");
    expect(read("client/src/components/usip/AssistantChat.tsx")).toContain('whitespace-pre-line break-words">{a.description}</p>');
  });

  it("a campaign that can't start gets no card, and she is told why", async () => {
    rows("sending_accounts").length = 0;
    expect(await refused(byName("active"))).toContain("can't start yet: No sending account and no Email-Delivery settings");
    rows("sending_accounts").push({ id: 1, workspaceId: WS, enabled: true });
    campaign().archivedAt = new Date();
    expect(await refused(byPath({ id: 13, status: "active" }))).toContain("This campaign is archived.");
    campaign().archivedAt = null;
    Object.assign(campaign(), { startedAt: null, status: "draft" });
    settings().timezone = "UTC";
    expect(await refused(byName("active"))).toContain(JSON.stringify(TIMEZONE_UNSET_ON_LAUNCH).slice(1, -1));
  });

  it("nor does one more than the workspace may run at once", async () => {
    settings().areMaxConcurrentCampaigns = 1;
    rows("are_campaigns").push({ ...campaign(), id: 15, name: "Example schools", status: "active" });
    const said = await refused(byName("active"));
    expect(said).toContain("ask a workspace admin");
    await expect(caller().are.campaigns.setStatus({ id: 13, status: "active" })).rejects.toThrow(/ask a workspace admin/);
    // The one that is running holds its own place: saving it again is not a second one.
    await caller().are.campaigns.setStatus({ id: 15, status: "active" });
    settings().areMaxConcurrentCampaigns = 2;
    expect(await card(byName("active"))).toContain('Activate "Example counties"');
  });

  it("nor does one that isn't here, or is that way already", async () => {
    rows("are_campaigns").push({ ...campaign(), id: 14, workspaceId: WS + 1, name: "Someone else's" });
    const r = await refused(byName("active", 14));
    expect(r).toContain("There is no campaign #14 in this workspace.");
    expect(r).not.toContain("Someone else");
    expect(await refused(byName("paused"))).toContain('\\"Example counties\\" is paused already.');
  });

  it("pausing or ending one names it and says what stops", async () => {
    campaign().status = "active";
    expect(await card(byName("paused"))).toBe('Pause: "Example counties". It stops finding people and sending. Everyone in it keeps their place, and it goes on from there when it is started again.');
    expect(await card(byPath({ id: 13, status: "completed" }))).toBe('Mark completed: "Example counties". It is marked as finished: it stops finding people and sending.');
  });
});

describe("one rule refuses a start", () => {
  it("setStatus refuses what the card refuses, and starts the rest", async () => {
    campaign().archivedAt = new Date();
    await expect(caller().are.campaigns.setStatus({ id: 13, status: "active" })).rejects.toThrow(/archived/);
    campaign().archivedAt = null;
    await caller().are.campaigns.setStatus({ id: 13, status: "active" });
    expect(campaign().status).toBe("active");
  });
});

describe("every Start button", () => {
  const c = { id: 13, name: "Example counties", autonomyMode: "batch_approval", autoApproveThreshold: null, dailySendCap: 40 };
  const settle = () => new Promise((r) => setTimeout(r, 0));

  it("reads the check, asks, and starts only after a yes", async () => {
    h.checks = [{ key: "quiet", label: "Long silence", ok: false, blocking: false, detail: "85 people." }];
    useCampaignSwitch().start(c); await settle();
    expect(h.ran).toEqual([]);
    expect(h.asked).toHaveLength(1);
    expect(h.asked[0]).toMatchObject({ title: 'Activate "Example counties" and start sending?', confirmLabel: "Activate" });
    expect(JSON.stringify(h.asked[0].description)).toContain("Long silence: 85 people.");
    h.asked[0].yes();
    expect(h.ran).toEqual([{ id: 13, status: "active" }]);
  });

  it("offers no start when something would make it fail; still asks when the check can't be read", async () => {
    h.checks = [{ key: "sender", label: "Sender accounts", ok: false, blocking: true, detail: "No sending account." }];
    useCampaignSwitch().start(c); await settle();
    expect(h.asked[0]).toMatchObject({ title: `"Example counties" can't start yet`, confirmLabel: "OK" });
    h.asked[0].yes();
    expect(h.ran).toEqual([]);
    h.checks = null;
    useCampaignSwitch().start(c); await settle();
    expect(h.asked[1].confirmLabel).toBe("Activate");
  });

  it("asks about UTC on a first launch, and a yes starts that campaign on it", () => {
    useCampaignSwitch();
    h.opts.onError(new Error(TIMEZONE_UNSET_ON_LAUNCH), { id: 13, status: "active" });
    expect(h.told).toEqual([]);
    h.asked[0].yes();
    expect(h.ran).toEqual([{ id: 13, status: "active", confirmTimezone: true }]);
    h.opts.onError(new Error("No room."), { id: 13, status: "active" });
    expect(h.told).toEqual(["error: No room."]);
  });

  it("pausing just does it, and either way the page is read again", () => {
    useCampaignSwitch().pause(13);
    expect(h.asked).toEqual([]);
    expect(h.ran).toEqual([{ id: 13, status: "paused" }]);
    h.opts.onSuccess({}, { id: 13, status: "paused" });
    expect(h.told).toEqual(["Campaign paused. Nothing more is sent from it.", "read again"]);
  });

  it("is this one: no page changes a campaign's status by itself", () => {
    const hits: string[] = [];
    const walk = (d: string) => {
      for (const f of readdirSync(join(ROOT, d))) {
        const p = `${d}/${f}`;
        if (statSync(join(ROOT, p)).isDirectory()) walk(p);
        else if (/\.tsx?$/.test(f) && /are\.campaigns\.setStatus/.test(read(p))) hits.push(p);
      }
    };
    walk("client/src");
    expect(hits).toEqual(["client/src/components/usip/are/activateConfirm.ts"]);
    for (const page of ["ARECampaigns", "ARECampaignDetail", "WorkflowsV2"]) expect(read(`client/src/pages/usip/${page}.tsx`), page).toMatch(/campaignSwitch\.start\(c(ampaign)?\)/);
  });
});
