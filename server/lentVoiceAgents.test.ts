/**
 * A workspace lends its voice agents to another (owner, 2027-01-02: "Allow me
 * to share the Voice Agents from LSI Media workspace to other workspaces").
 * services/lentVoiceAgents; what these pin:
 *   - a link, not a copy: the borrower holds no account and no key, every call
 *     reads the lender's, and one that is paused, deleted, archived or has lost
 *     its connection stops calling at once
 *   - numbers, purpose, model and on/off are the lender's; what it says is the
 *     lender's until the borrower changes it
 *   - one number to the outside: calls a day and the lender's limits count
 *     everybody's, a ring-back reaches whoever called last, and who asked one
 *     workspace not to be called is left alone by the other
 *   - a call stays verifiable and can be hung up after the share ended
 *   - only an admin of both can lend; either side can end it
 *
 * Through the real procedures, dialer and webhook, on the SQL-evaluating fake.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  delete process.env.XAI_API_KEY;
  return { db: null as any, placed: [] as Array<{ creds: any; call: any }>, hungUp: [] as Array<{ creds: any; uuid: string }> };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, hasPermission: async () => true, checkPermission: async () => {} }));
vi.mock("./services/plivo", async (a) => ({
  ...(await a<typeof import("./services/plivo")>()),
  placeCall: async (creds: any, call: any) => { h.placed.push({ creds, call }); return { requestUuid: "req" }; },
  hangupCall: async (creds: any, uuid: string) => { h.hungUp.push({ creds, uuid }); },
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { encryptSecret } from "./_core/crypto";
import { invalidateArchivedWorkspaceCache } from "./_core/workspaceArchive";
import { registerPlivoWebhookRoutes } from "./plivoWebhook";
import { DO_NOT_CALL, dialWorkspace, WAIT } from "./services/aiCallDialer";
import { agentNames, endAgentSharesOf, forgetAgentShares, keepAllAgentsInStep } from "./services/lentVoiceAgents";
import { appBaseUrl } from "./appUrl";
import { __resetNoncesForTests, v3Signature } from "./services/plivo";
import { admitInboundCall, sweepStaleVoiceCalls } from "./services/voiceGuards";
import { loadCallContext } from "./services/voiceRelay";
import { MAX_CALLS_PER_NUMBER_PER_DAY } from "@shared/voiceCapacity";

const LENDER = 2, BORROWER = 7, THIRD = 4, GONE = 9;
const OWNER = 10; // admin everywhere
const ADMIN_L = 11; // admin of the lender, a rep in the borrower
const REP = 12; // a rep in the lender, admin of the borrower
const AGENT = 31, CALLBACK = 32;
const MAIN = "+12025550110", EXTRA = "+12025550111";
const PAT = "+14155550100";
// A Tuesday, 11:00 Eastern.
const OPEN = Date.parse("2026-10-06T15:00:00Z");

const rows = (t: string) => h.db.rowsOf(t) as any[];
const agentRow = (id: number) => rows("voice_agents").find((r) => r.id === id);
const settings = (ws: number) => rows("workspace_settings").find((r) => r.workspaceId === ws);
const workspace = (ws: number) => rows("workspaces").find((r) => r.id === ws);
const caller = (userId: number, ws: number) => appRouter.createCaller({
  user: { id: userId, openId: `u${userId}`, email: `u${userId}@example.com`, name: `U${userId}`, loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(), mfaTotpEnabledAt: null },
  req: { protocol: "https", headers: { "x-workspace-id": String(ws) } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const code = async (p: Promise<unknown>) => { try { await p; } catch (e: any) { return e.code as string; } return "OK"; };
const said = async (p: Promise<unknown>) => { try { await p; } catch (e: any) { return e.message as string; } return "OK"; };
/** Share it and hand back the borrower's own agent id. */
const lend = async (to = BORROWER, id = AGENT) => {
  await caller(OWNER, LENDER).workspaceSharing.shareVoiceAgents({ agentIds: [id], targetWorkspaceId: to });
  return rows("workspace_voice_agent_shares").find((s) => s.ownerAgentId === id && s.targetWorkspaceId === to)?.targetAgentId as number;
};
let nextId = 500;
const approved = (workspaceId: number, agentId: number, toNumber = PAT) => {
  const r = { id: ++nextId, workspaceId, agentId, prospectId: 900 + nextId, toNumber, timezone: "America/New_York", status: "approved", statusReason: null, ownerUserId: OWNER, approvedAt: new Date(OPEN - 3_600_000 + nextId), attempts: 0, voiceCallId: null, callNotes: null };
  rows("voice_call_requests").push(r);
  return r;
};
const call = (over: object) => {
  const c = { id: ++nextId, workspaceId: LENDER, viaWorkspaceId: null, agentId: AGENT, direction: "outbound", provider: "plivo", fromNumber: MAIN, toNumber: PAT, status: "completed", plivoCallUuid: null, startedAt: new Date(OPEN - 3_600_000), endedAt: new Date(OPEN - 3_500_000), durationSec: 60, requestId: null, relatedType: null, relatedId: null, transferStatus: null, result: null, testedByUserId: null, createdAt: new Date(OPEN - 3_600_000), ...over };
  rows("voice_calls").push(c);
  return c;
};

const routes = new Map<string, (req: any, res: any) => Promise<void>>();
registerPlivoWebhookRoutes({ post: (p: string, f: any) => routes.set(p, f), get: (p: string, f: any) => routes.set(p, f) } as any);
/** A request from Plivo, signed with one account's token. */
async function plivo(path: string, query: string, body: Record<string, string>, token: string) {
  const originalUrl = `/api/voice/plivo/${path}?${query}`;
  const nonce = `n${++nextId}`;
  const out: { status: number; body?: string } = { status: 200 };
  const res: any = { status: (s: number) => { out.status = s; return res; }, type: () => res, set: () => res, setHeader: () => res, send: (b: string) => { out.body = b; return res; }, end: () => res, json: () => res };
  await routes.get(`/api/voice/plivo/${path}`)!({ originalUrl, query: Object.fromEntries(new URLSearchParams(query)), body, headers: { "x-plivo-signature-v3": v3Signature(`${appBaseUrl()}${originalUrl}`, body, nonce, token), "x-plivo-signature-v3-nonce": nonce } }, res);
  return out;
}

beforeEach(() => {
  h.db = makeSqlFakeDb({ realMembers: true });
  h.placed = [];
  h.hungUp = [];
  forgetAgentShares();
  invalidateArchivedWorkspaceCache();
  __resetNoncesForTests();
  const user = (id: number) => ({ id, openId: `u${id}`, email: `u${id}@example.com`, name: `U${id}`, loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(), mfaTotpEnabledAt: null });
  rows("users").push(user(OWNER), user(ADMIN_L), user(REP));
  const ws = (id: number, name: string, archivedAt: Date | null = null) => ({ id, name, slug: `ws${id}`, ownerUserId: OWNER, archivedAt, plan: "trial" });
  rows("workspaces").push(ws(LENDER, "Lender Co"), ws(BORROWER, "Borrower Org"), ws(THIRD, "Third Media"), ws(GONE, "Old", new Date("2026-01-01T00:00:00Z")));
  let mid = 0;
  const member = (workspaceId: number, userId: number, role: string) => ({ id: ++mid, workspaceId, userId, role, deactivatedAt: null, inviteToken: null, lastActiveAt: new Date() });
  rows("workspace_members").push(
    member(LENDER, OWNER, "super_admin"), member(BORROWER, OWNER, "super_admin"), member(THIRD, OWNER, "admin"), member(GONE, OWNER, "super_admin"),
    member(LENDER, ADMIN_L, "admin"), member(BORROWER, ADMIN_L, "rep"), member(LENDER, REP, "rep"), member(BORROWER, REP, "admin"),
  );
  const set = (workspaceId: number, more: object = {}) => ({ workspaceId, enforce2fa: false, timezone: "America/New_York", outboundPausedAt: null, aiCallsPausedAt: null, aiCallsMaxConcurrent: null, aiCallsDialsPerMinute: null, aiCallsDailyMinutes: null, plivoAuthId: null, plivoAuthTokenEnc: null, xaiApiKeyEnc: null, ...more });
  rows("workspace_settings").push(
    set(LENDER, { plivoAuthId: "MALENDER", plivoAuthTokenEnc: encryptSecret("lender-token"), xaiApiKeyEnc: encryptSecret("xai-lender-key") }),
    set(BORROWER), set(THIRD));
  const agent = (id: number, over: object = {}) => ({ id, workspaceId: LENDER, ownerUserId: null, name: "Riley", purpose: "outbound_outreach", voice: "ara", model: "grok-voice-latest", languageHint: "en", instructions: "You call for Lender Co. Be brief.", discoveryQuestions: ["How do you do it today?"], phoneNumber: null, plivoNumber: MAIN, plivoExtraNumbers: [EXTRA], sipWebhookSecretEnc: null, transferNumber: "+12025550190", transferAnyTime: false, status: "active", createdAt: new Date(), ...over });
  rows("voice_agents").push(agent(AGENT, { phoneNumber: "+12025550177", sipWebhookSecretEnc: "sealed-secret" }), agent(CALLBACK, { name: "Front desk", purpose: "callback_receptionist", ownerUserId: OWNER, plivoNumber: null, plivoExtraNumbers: null }));
});

describe("lending", () => {
  it("gives the borrower an agent of its own that holds no account and no key", async () => {
    const id = await lend();
    expect(agentRow(id)).toMatchObject({ workspaceId: BORROWER, ownerUserId: null, name: "Riley", purpose: "outbound_outreach", voice: "ara", instructions: "You call for Lender Co. Be brief.", plivoNumber: MAIN, plivoExtraNumbers: [EXTRA], transferNumber: "+12025550190", status: "active" });
    // A number in xAI's own console is answered by its secret, which stays with the lender.
    expect(agentRow(id).phoneNumber ?? null).toBeNull();
    expect(agentRow(id).sipWebhookSecretEnc ?? null).toBeNull();
    const there = (await caller(OWNER, BORROWER).voiceAgents.list()).find((a) => a.id === id);
    expect(there).toMatchObject({ sharedBy: "Lender Co", sharedWith: [], ownWords: false, namesLender: true });
    expect((await caller(OWNER, LENDER).voiceAgents.list()).find((a) => a.id === AGENT)).toMatchObject({ sharedBy: null, sharedWith: ["Borrower Org"], namesLender: false });
    const said = JSON.stringify([there, await caller(OWNER, BORROWER).workspaceSharing.voiceAgents(), await caller(OWNER, LENDER).workspaceSharing.voiceAgents()]);
    expect(said).not.toMatch(/Enc"|lender-token|xai-lender|MALENDER|sealed/);
  });

  it("is written in both workspaces' logs, and twice is once", async () => {
    await lend();
    expect(await caller(OWNER, LENDER).workspaceSharing.shareVoiceAgents({ agentIds: [AGENT, AGENT], targetWorkspaceId: BORROWER })).toEqual({ shared: [], refused: [] });
    expect(rows("workspace_voice_agent_shares")).toHaveLength(1);
    expect(rows("voice_agents").filter((r) => r.workspaceId === BORROWER)).toHaveLength(1);
    expect(rows("audit_log").filter((r) => r.entityType === "voice_agent_share").map((r) => r.workspaceId).sort()).toEqual([LENDER, BORROWER]);
  });

  it("takes an admin of both workspaces, for sharing and for looking", async () => {
    const ask = (who: number, from: number, to: number) => code(caller(who, from).workspaceSharing.shareVoiceAgents({ agentIds: [AGENT], targetWorkspaceId: to }));
    expect(await ask(REP, LENDER, BORROWER)).toBe("FORBIDDEN");
    expect(await ask(ADMIN_L, LENDER, BORROWER)).toBe("FORBIDDEN");
    expect(await ask(OWNER, LENDER, GONE)).toBe("FORBIDDEN");
    expect(await ask(OWNER, LENDER, LENDER)).toBe("BAD_REQUEST");
    expect(await code(caller(REP, LENDER).workspaceSharing.voiceAgents())).toBe("FORBIDDEN");
    expect((await caller(ADMIN_L, LENDER).workspaceSharing.voiceAgents()).workspaces).toEqual([]);
    expect(rows("workspace_voice_agent_shares")).toHaveLength(0);
  });

  it("refuses a call-back agent, one of another workspace, and a borrowed one", async () => {
    const ask = async (id: number, from = LENDER, to = BORROWER) => (await caller(OWNER, from).workspaceSharing.shareVoiceAgents({ agentIds: [id], targetWorkspaceId: to })).refused[0];
    expect(await ask(CALLBACK)).toMatch(/Front desk can't be shared. Answers for one person/);
    expect(await ask(AGENT, THIRD)).toMatch(/not in this workspace/);
    const id = await lend();
    expect(await ask(id, BORROWER, THIRD)).toMatch(/can't be passed on/);
    expect(rows("workspace_voice_agent_shares")).toHaveLength(1);
  });

  it("says what each agent would lack, whose calls are on hold, and that its words name the lender", async () => {
    settings(LENDER).aiCallsPausedAt = new Date();
    let o = await caller(OWNER, LENDER).workspaceSharing.voiceAgents();
    expect(o).toMatchObject({ pausedHere: true, lacks: { phoneAccount: false, voiceKey: false }, borrowed: [] });
    expect(o.workspaces).toEqual([{ id: BORROWER, name: "Borrower Org", paused: false }, { id: THIRD, name: "Third Media", paused: false }]);
    expect(o.own.find((a) => a.id === AGENT)).toMatchObject({ active: true, numbers: [MAIN, EXTRA], namesUs: true, cannot: null, sharedWith: [] });
    expect(o.own.find((a) => a.id === CALLBACK)?.cannot).toMatch(/one person/);
    Object.assign(settings(LENDER), { plivoAuthTokenEnc: null, xaiApiKeyEnc: null });
    await lend();
    o = await caller(OWNER, LENDER).workspaceSharing.voiceAgents();
    expect(o.lacks).toEqual({ phoneAccount: true, voiceKey: true });
    expect(o.own.find((a) => a.id === AGENT)?.sharedWith.map((s) => s.name)).toEqual(["Borrower Org"]);
    expect((await caller(OWNER, BORROWER).workspaceSharing.voiceAgents()).borrowed).toMatchObject([{ name: "Riley", from: "Lender Co", active: true }]);
  });

  it("finds the lender's name in any case, in the questions too, and no two-letter name", () => {
    const a = { name: "Riley", instructions: null, discoveryQuestions: ["Did you hear from LENDER co before?"] };
    expect(agentNames(a, "Lender Co")).toBe(true);
    expect(agentNames(a, "Borrower Org")).toBe(false);
    expect(agentNames(a, "Di")).toBe(false);
  });
});

describe("whose say it is", () => {
  it("follows the lender's words until the borrower changes them, and its numbers always", async () => {
    const id = await lend();
    const here = caller(OWNER, LENDER).voiceAgents, there = caller(OWNER, BORROWER).voiceAgents;
    await here.update({ id: AGENT, instructions: "Newer words.", voice: "rex" });
    expect(agentRow(id)).toMatchObject({ instructions: "Newer words.", voice: "rex" });
    await there.update({ id, instructions: "We are Borrower Org." });
    await here.update({ id: AGENT, instructions: "Newest words.", name: "Robin" });
    await here.setPlivoNumbers({ agentId: AGENT, numbers: [] });
    expect(agentRow(id)).toMatchObject({ instructions: "We are Borrower Org.", name: "Riley", plivoNumber: null });
    expect(agentRow(AGENT)).toMatchObject({ instructions: "Newest words.", name: "Robin" });
    expect((await there.list())[0]).toMatchObject({ ownWords: true, namesLender: false });
    await there.useSharedWords({ id });
    expect(agentRow(id)).toMatchObject({ instructions: "Newest words.", name: "Robin" });
    expect((await there.list())[0]).toMatchObject({ ownWords: false });
  });

  it("lets the borrower change only what it says, and takes the rest sent back as it was", async () => {
    const id = await lend();
    const there = caller(OWNER, BORROWER).voiceAgents;
    for (const change of [{ purpose: "callback_receptionist" as const }, { model: "another-model" }, { phoneNumber: "+12025550188" }, { sipWebhookSecret: "whsec_x" }]) {
      expect(await said(there.update({ id, ...change }))).toMatch(/^Lender Co shares this agent, so its numbers, purpose and model are set there/);
    }
    expect(await said(there.setPlivoNumbers({ agentId: id, numbers: [] }))).toBe("Lender Co shares this agent, so its numbers are set there.");
    const before = { ...agentRow(id) };
    await there.update({ id, purpose: "outbound_outreach", model: "grok-voice-latest", ownerUserId: null, phoneNumber: null, name: "Riley", transferNumber: "+12025550190", transferAnyTime: false, discoveryQuestions: ["How do you do it today?"] });
    expect(agentRow(id)).toEqual(before);
    expect((await there.list())[0]!.ownWords).toBe(false);
  });

  it("calls only while both have it on", async () => {
    const id = await lend();
    const here = caller(OWNER, LENDER).voiceAgents, there = caller(OWNER, BORROWER).voiceAgents;
    await there.update({ id, status: "paused" });
    expect([agentRow(AGENT).status, agentRow(id).status]).toEqual(["active", "paused"]);
    await here.update({ id: AGENT, status: "paused" });
    expect(await said(there.update({ id, status: "active" }))).toBe("Lender Co shares this agent and has paused it. It can be switched on here once it is on there.");
    await here.update({ id: AGENT, status: "active" });
    expect(agentRow(id).status).toBe("paused"); // the borrower's own pause stands
    await there.update({ id, status: "active" });
    expect(agentRow(id).status).toBe("active");
  });

  it("does not turn a lent agent into a call-back one, which would place no calls", async () => {
    await lend();
    const here = caller(OWNER, LENDER).voiceAgents;
    expect(await said(here.update({ id: AGENT, purpose: "callback_receptionist" }))).toMatch(/Riley is shared with Borrower Org.*Stop sharing it first/);
    await caller(OWNER, LENDER).workspaceSharing.unshareVoiceAgents({ agentIds: [AGENT], targetWorkspaceId: BORROWER });
    await here.update({ id: AGENT, purpose: "callback_receptionist" });
    expect(agentRow(AGENT).purpose).toBe("callback_receptionist");
  });
});

describe("ending it", () => {
  it("is for either side, and only for the two it is between", async () => {
    const id = await lend();
    const third = await lend(THIRD);
    expect(await code(caller(OWNER, THIRD).voiceAgents.remove({ id }))).toBe("NOT_FOUND");
    expect(await caller(OWNER, LENDER).workspaceSharing.unshareVoiceAgents({ agentIds: [AGENT, 999], targetWorkspaceId: BORROWER })).toEqual({ removed: 1 });
    expect(agentRow(id)).toBeUndefined();
    expect(agentRow(third)).toBeDefined();
    await caller(OWNER, THIRD).voiceAgents.remove({ id: third });
    expect(rows("workspace_voice_agent_shares")).toHaveLength(0);
    expect(rows("voice_agents").map((a) => a.id).sort()).toEqual([AGENT, CALLBACK]);
  });

  it("comes with the agent's deletion, the workspace's, and its archiving", async () => {
    const id = await lend();
    workspace(LENDER).archivedAt = new Date();
    await keepAllAgentsInStep();
    expect(agentRow(id).status).toBe("paused");
    workspace(LENDER).archivedAt = null;
    await keepAllAgentsInStep();
    expect(agentRow(id).status).toBe("active");
    expect(await endAgentSharesOf(BORROWER)).toBe(0);
    expect(await endAgentSharesOf(LENDER)).toBe(1);
    expect(agentRow(id)).toBeUndefined();
    const again = await lend();
    await caller(OWNER, LENDER).voiceAgents.remove({ id: AGENT });
    expect(agentRow(again)).toBeUndefined();
    expect(rows("workspace_voice_agent_shares")).toHaveLength(0);
  });
});

describe("calling", () => {
  it("goes out over the lender's account, for the borrower", async () => {
    const id = await lend();
    const r = approved(BORROWER, id);
    expect(await dialWorkspace(h.db, BORROWER, OPEN)).toBe(1);
    expect(h.placed[0]!.creds).toEqual({ authId: "MALENDER", authToken: "lender-token" });
    expect(h.placed[0]!.call).toMatchObject({ from: MAIN, to: PAT, callerName: "Borrower Org" });
    const row = rows("voice_calls").at(-1);
    expect(row).toMatchObject({ workspaceId: BORROWER, viaWorkspaceId: LENDER, agentId: id, requestId: r.id });
    expect(h.placed[0]!.call.answerUrl).toContain(`ws=${BORROWER}&call=${row.id}`);
  });

  it("leaves a workspace's own agent as it was", async () => {
    await lend();
    approved(LENDER, AGENT);
    expect(await dialWorkspace(h.db, LENDER, OPEN)).toBe(1);
    expect(rows("voice_calls").at(-1)).toMatchObject({ workspaceId: LENDER, viaWorkspaceId: null, agentId: AGENT });
    Object.assign(settings(LENDER), { plivoAuthTokenEnc: null });
    const r = approved(LENDER, AGENT, "+14155550101");
    expect(await dialWorkspace(h.db, LENDER, OPEN)).toBe(0);
    expect(r.statusReason).toBe(WAIT.noPlivo);
  });

  it("waits, and says why, when the lender paused it, was archived, or lost an account", async () => {
    const id = await lend();
    const r = approved(BORROWER, id);
    const why = async () => { expect(await dialWorkspace(h.db, BORROWER, OPEN)).toBe(0); return r.statusReason; };
    // Written past the lender's own page, so the borrower's row is behind.
    agentRow(AGENT).status = "paused";
    expect(await why()).toBe("Waiting: Lender Co shares this agent and has paused it.");
    expect(agentRow(id).status).toBe("paused");
    agentRow(AGENT).status = "active";
    workspace(LENDER).archivedAt = new Date();
    expect(await why()).toBe("Waiting: Lender Co no longer shares this agent.");
    workspace(LENDER).archivedAt = null;
    await keepAllAgentsInStep();
    settings(LENDER).plivoAuthTokenEnc = null;
    expect(await why()).toMatch(/Lender Co shares this agent, and its phone account is not connected/);
    settings(LENDER).plivoAuthTokenEnc = encryptSecret("lender-token");
    // A key the lender only borrows is not its to pass on.
    settings(LENDER).xaiApiKeyEnc = null;
    settings(THIRD).xaiApiKeyEnc = encryptSecret("xai-third");
    rows("workspace_key_shares").push({ id: 1, ownerWorkspaceId: THIRD, targetWorkspaceId: LENDER, kind: "xai", createdAt: new Date() });
    expect(await why()).toMatch(/has no xAI key of its own/);
    settings(LENDER).xaiApiKeyEnc = encryptSecret("xai-lender-key");
    expect(await dialWorkspace(h.db, BORROWER, OPEN)).toBe(1);
  });

  it("says so when the agent is gone", async () => {
    const id = await lend();
    const r = approved(BORROWER, id);
    await caller(OWNER, LENDER).workspaceSharing.unshareVoiceAgents({ agentIds: [AGENT], targetWorkspaceId: BORROWER });
    expect(await dialWorkspace(h.db, BORROWER, OPEN)).toBe(0);
    expect(r.statusReason).toBe(WAIT.gone);
  });

  it("counts a number's calls for the day, whoever made them", async () => {
    const id = await lend();
    agentRow(AGENT).plivoExtraNumbers = null;
    for (let i = 0; i < MAX_CALLS_PER_NUMBER_PER_DAY / 2; i++) { call({ toNumber: `+1415555${2000 + i}`, durationSec: 1 }); call({ workspaceId: THIRD, viaWorkspaceId: LENDER, agentId: 77, toNumber: `+1415555${3000 + i}`, durationSec: 1 }); }
    const r = approved(BORROWER, id);
    expect(await dialWorkspace(h.db, BORROWER, OPEN)).toBe(0);
    expect(r.statusReason).toBe(WAIT.numberDay);
    // And the lender's own calls stop at the same count.
    const own = approved(LENDER, AGENT);
    expect(await dialWorkspace(h.db, LENDER, OPEN)).toBe(0);
    expect(own.statusReason).toBe(WAIT.numberDay);
  });

  it("holds to the lender's limits as well as its own, and names whose it was", async () => {
    const id = await lend();
    settings(LENDER).aiCallsDailyMinutes = 10;
    call({ durationSec: 600 });
    const r = approved(BORROWER, id), second = approved(BORROWER, id, "+14155550102");
    expect(await dialWorkspace(h.db, BORROWER, OPEN)).toBe(0);
    for (const x of [r, second]) expect(x.statusReason).toBe("Waiting: Lender Co's agents, this shared one included, have used their 10 minutes for the last 24 hours.");
    // The borrower's calls use up the lender's minutes too.
    rows("voice_calls").length = 0;
    call({ workspaceId: BORROWER, viaWorkspaceId: LENDER, agentId: id, durationSec: 600 });
    expect(await admitInboundCall(LENDER, null, OPEN)).toMatchObject({ ok: false, reason: expect.stringContaining("this workspace's agents have used their 10 minutes") });
    expect(await admitInboundCall(THIRD, null, OPEN)).toMatchObject({ ok: true });
    // Its own limit, with the lender's wide open.
    settings(LENDER).aiCallsDailyMinutes = null;
    settings(BORROWER).aiCallsDailyMinutes = 10;
    expect(await admitInboundCall(BORROWER, null, OPEN, undefined, LENDER)).toMatchObject({ ok: false, reason: expect.stringContaining("this workspace's agents") });
  });

  it("leaves alone who asked the other workspace not to be called, while they share", async () => {
    const id = await lend();
    rows("call_suppressions").push({ id: 1, workspaceId: LENDER, phone: PAT }, { id: 2, workspaceId: BORROWER, phone: "+14155550103" }, { id: 3, workspaceId: THIRD, phone: "+14155550104" });
    const theirs = approved(BORROWER, id), own = approved(BORROWER, id, "+14155550103"), strangers = approved(BORROWER, id, "+14155550104"), back = approved(LENDER, AGENT, "+14155550103");
    expect(await dialWorkspace(h.db, BORROWER, OPEN)).toBe(1);
    expect([theirs, own].map((r) => [r.status, r.statusReason])).toEqual([["skipped", DO_NOT_CALL.shared], ["skipped", DO_NOT_CALL.here]]);
    expect(strangers.status).toBe("dialing");
    expect(await dialWorkspace(h.db, LENDER, OPEN)).toBe(0);
    expect([back.status, back.statusReason]).toEqual(["skipped", DO_NOT_CALL.shared]);
    await caller(OWNER, LENDER).workspaceSharing.unshareVoiceAgents({ agentIds: [AGENT], targetWorkspaceId: BORROWER });
    const later = approved(LENDER, AGENT, "+14155550103");
    expect(await dialWorkspace(h.db, LENDER, OPEN)).toBe(1);
    expect(later.status).toBe("dialing");
  });

  it("speaks with the lender's key, for the borrower's company", async () => {
    const id = await lend();
    settings(BORROWER).xaiApiKeyEnc = encryptSecret("xai-borrower-key");
    const c = call({ workspaceId: BORROWER, viaWorkspaceId: LENDER, agentId: id, status: "in_progress", endedAt: null });
    const ctx = await loadCallContext(c.id);
    expect(ctx).toMatchObject({ apiKey: "xai-lender-key", workspaceId: BORROWER });
    expect(JSON.stringify(ctx)).toContain("Borrower Org");
    const own = call({ workspaceId: BORROWER, viaWorkspaceId: null, agentId: id, status: "in_progress", endedAt: null });
    expect((await loadCallContext(own.id))?.apiKey).toBe("xai-borrower-key");
  });

  it("places a test call over the lender's account, and refuses one it can't", async () => {
    const id = await lend();
    const r = await caller(OWNER, BORROWER).aiCalls.testCall({ agentId: id, toNumber: "+15715550142" });
    expect(r).toMatchObject({ to: "+15715550142", from: MAIN });
    expect(h.placed[0]!.creds.authId).toBe("MALENDER");
    expect(rows("voice_calls").at(-1)).toMatchObject({ workspaceId: BORROWER, viaWorkspaceId: LENDER });
    settings(LENDER).plivoAuthTokenEnc = null;
    expect(await said(caller(OWNER, BORROWER).aiCalls.testCall({ agentId: id, toNumber: "+15715550142" }))).toMatch(/phone account is not connected/);
  });
});

describe("what the phone company tells us", () => {
  const LT = "lender-token";

  it("is believed about a borrower's call when the lender's account signed it, and not otherwise", async () => {
    const id = await lend();
    settings(BORROWER).plivoAuthId = "MABORROW";
    settings(BORROWER).plivoAuthTokenEnc = encryptSecret("borrower-token");
    const c = call({ workspaceId: BORROWER, viaWorkspaceId: LENDER, agentId: id, status: "queued", endedAt: null });
    expect((await plivo("answer", `ws=${BORROWER}&call=${c.id}`, { CallUUID: "u1" }, "borrower-token")).status).toBe(401);
    expect(c.status).toBe("queued");
    expect((await plivo("answer", `ws=${BORROWER}&call=${c.id}`, { CallUUID: "u1" }, LT)).body).toContain("<Stream");
    // Its own calls are still its own account's to sign.
    const own = call({ workspaceId: BORROWER, agentId: id, status: "queued", endedAt: null });
    expect((await plivo("answer", `ws=${BORROWER}&call=${own.id}`, { CallUUID: "u2" }, LT)).status).toBe(401);
  });

  it("still ends a call, and hangs up a forgotten one, after the sharing stopped", async () => {
    const id = await lend();
    const c = call({ workspaceId: BORROWER, viaWorkspaceId: LENDER, agentId: id, status: "in_progress", endedAt: null, plivoCallUuid: "u5" });
    const stuck = call({ workspaceId: BORROWER, viaWorkspaceId: LENDER, agentId: id, status: "in_progress", endedAt: null, plivoCallUuid: "u6", startedAt: new Date(Date.now() - 6 * 3_600_000) });
    await caller(OWNER, LENDER).workspaceSharing.unshareVoiceAgents({ agentIds: [AGENT], targetWorkspaceId: BORROWER });
    expect((await plivo("hangup", `ws=${BORROWER}&call=${c.id}`, { CallUUID: "u5", CallStatus: "completed", Duration: "42" }, LT)).status).toBe(200);
    expect(c).toMatchObject({ status: "completed", durationSec: 42 });
    await sweepStaleVoiceCalls();
    expect(h.hungUp).toEqual([{ creds: { authId: "MALENDER", authToken: LT }, uuid: "u6" }]);
    expect(stuck.status).not.toBe("in_progress");
  });

  it("brings a ring-back to the workspace that called last, and to the lender when none of them did", async () => {
    const id = await lend();
    const ring = async (from: string, uuid: string) => { await plivo("answer", `ws=${LENDER}`, { CallUUID: uuid, From: from.slice(1), To: EXTRA.slice(1), Direction: "inbound" }, LT); return rows("voice_calls").at(-1); };
    expect(await ring(PAT, "r1")).toMatchObject({ workspaceId: LENDER, viaWorkspaceId: null, agentId: AGENT, direction: "inbound", toNumber: EXTRA });
    call({ startedAt: new Date(OPEN - 7_200_000) });
    call({ workspaceId: BORROWER, viaWorkspaceId: LENDER, agentId: id, startedAt: new Date(OPEN - 3_600_000) });
    expect(await ring(PAT, "r2")).toMatchObject({ workspaceId: BORROWER, viaWorkspaceId: LENDER, agentId: id, status: "ringing", fromNumber: PAT });
    call({ startedAt: new Date(OPEN - 60_000) });
    expect(await ring(PAT, "r3")).toMatchObject({ workspaceId: LENDER, agentId: AGENT });
    expect(await ring("+14155550199", "r4")).toMatchObject({ workspaceId: LENDER, agentId: AGENT });
    // The borrower's own pause: the lender answers.
    call({ workspaceId: BORROWER, viaWorkspaceId: LENDER, agentId: id, startedAt: new Date(OPEN) });
    await caller(OWNER, BORROWER).voiceAgents.update({ id, status: "paused" });
    expect(await ring(PAT, "r5")).toMatchObject({ workspaceId: LENDER, agentId: AGENT });
  });

  it("is one call when Plivo asks twice, and ends by its id alone", async () => {
    const id = await lend();
    call({ workspaceId: BORROWER, viaWorkspaceId: LENDER, agentId: id });
    const ring = () => plivo("answer", `ws=${LENDER}`, { CallUUID: "twice", From: PAT.slice(1), To: MAIN.slice(1), Direction: "inbound" }, LT);
    const first = await ring();
    const n = rows("voice_calls").length;
    expect((await ring()).body).toContain(`c=${rows("voice_calls").at(-1).id}&`);
    expect(first.body).toContain("<Stream");
    expect(rows("voice_calls")).toHaveLength(n);
    await plivo("hangup", `ws=${LENDER}`, { CallUUID: "twice", CallStatus: "completed", Duration: "30" }, LT);
    expect(rows("voice_calls").at(-1)).toMatchObject({ workspaceId: BORROWER, status: "completed", durationSec: 30 });
  });
});
