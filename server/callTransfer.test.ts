/**
 * Putting a caller through to a person (owner ask 2026-12-29), driven through
 * Plivo's own requests: next → the person's phone rings → confirm (press 1)
 * → dialed. A voicemail is not a person; nobody picking up puts the caller
 * back on with the agent; every ending is recorded once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";

type Row = Record<string, any>;
const h = vi.hoisted(() => ({ call: null as any, agent: null as any, agents: [] as any[], inserts: [] as any[], updates: [] as any[], sumarised: [] as number[], live: true }));

const dialect = new MySqlDialect();
/** One voice_calls row; a conditional update applies only when its transferStatus condition holds. */
const fakeDb: any = {
  select: () => ({
    from: (table: any) => {
      const name = getTableName(table);
      const rows = () =>
        name === "voice_calls" ? (h.call ? [{ ...h.call }] : [])
        : name === "voice_agents" ? (h.agent ? [{ ...h.agent }] : [])
        : name === "workspaces" ? [{ name: "LSI Media" }]
        : name === "contacts" ? [{ firstName: "Dana", lastName: "Lee", accountId: null }]
        : name === "workspace_settings" ? [{ enc: "k", plivoAuthId: "MA", id: "MA" }]
        : [];
      const q: any = { where: () => q, orderBy: () => q, limit: async () => rows(), then: (r: any, j: any) => Promise.resolve(rows()).then(r, j) };
      return q;
    },
  }),
  insert: (table: any) => ({ values: async (v: Row) => { h.inserts.push({ table: getTableName(table), v }); return [{ insertId: 1 }, []]; } }),
  update: (table: any) => ({
    set: (v: Row) => ({
      where: async (cond: any) => {
        if (getTableName(table) !== "voice_calls") return [{ affectedRows: 1 }, []];
        const q = dialect.sqlToQuery(cond);
        if (q.sql.includes("`transferStatus` = ?") && !q.params.includes(h.call.transferStatus)) return [{ affectedRows: 0 }, []];
        if (q.sql.includes("`transferStatus` is null") && h.call.transferStatus) return [{ affectedRows: 0 }, []];
        if (q.sql.includes("`messageFiledAt` is null") && (h.call.messageFiledAt || !h.call.message)) return [{ affectedRows: 0 }, []];
        h.updates.push(v);
        Object.assign(h.call, v);
        return [{ affectedRows: 1 }, []];
      },
    }),
  }),
};
vi.mock("./db", () => ({ getDb: async () => fakeDb }));
vi.mock("./_core/crypto", () => ({ tryDecryptSecret: (v: unknown) => (typeof v === "string" ? v : "") }));
vi.mock("./_core/activeMembers", () => ({ activeOwnerOrNull: async (_w: number, id: number | null) => id ?? null, workspaceNotifyUserId: async () => 99 }));
vi.mock("./_core/workspaceArchive", () => ({ isWorkspaceLive: async () => h.live, archivedWorkspaceIds: async () => new Set() }));
vi.mock("./services/callInsights", async (orig) => ({ ...(await orig<object>()), summarizeCall: async (id: number) => { h.sumarised.push(id); return "done"; } }));
vi.mock("./services/brandContext", () => ({ buildBrandContext: async () => "" }));
vi.mock("./services/research/context", () => ({ researchContextFor: async () => ({ block: "" }) }));
vi.mock("./services/research/recipient", () => ({ researchUseFor: async () => ({}), refFromRelated: () => ({}) }));
vi.mock("./services/knowledgeSearch", () => ({ hasKnowledge: async () => false, searchKnowledge: async () => [] }));
vi.mock("./services/personHistory", () => ({ personIdForRecord: async () => null, buildPersonHistory: async () => "" }));
vi.mock("./services/workspaceTimezone", () => ({ getWorkspaceTimezone: async () => "America/New_York" }));
vi.mock("./services/bookableCalendar", () => ({ bookableCalendarFor: async () => null }));
vi.mock("./services/meetingScheduler", () => ({ configuredProposalOwner: async () => null, openSlotsForOwner: async () => ({ slots: [] }), sendMeetingInvite: async () => ({ sent: false }) }));
vi.mock("./services/keyShares", () => ({ linkedKey: async () => "" }));
vi.mock("./services/plivo", async (orig) => ({ ...(await orig<object>()), plivoCreds: async () => ({ authId: "MA", authToken: "tok" }) }));

import { appBaseUrl } from "./appUrl";
import { registerPlivoWebhookRoutes } from "./plivoWebhook";
import { v3Signature, __resetNoncesForTests, transferCall } from "./services/plivo";
import { answerXml, checkedTransferNumber, confirmXml, CONFIRM_WINDOW_MS, handoverFor, personTookCall, requestTransfer, RING_SEC, TRANSFER_LIMIT_SEC } from "./services/callTransfer";
import { finalizeRelayedCall, loadCallContext, nudgeTransfer } from "./services/voiceRelay";
import { decideAdmission, STALE_TRANSFER_MS } from "./services/voiceGuards";
import { outboundTimeLimit, OUTBOUND_TIME_LIMIT_SEC } from "./services/aiCallDialer";
import { buildCallInstructions } from "./services/voiceCallScript";
import { transferPatch } from "./routers/voiceAgents";

const routes = new Map<string, (req: any, res: any) => Promise<void>>();
registerPlivoWebhookRoutes({ post: (p: string, fn: any) => routes.set(p, fn) } as any);
async function plivo(step: string, body: Row = {}, token = "tok"): Promise<{ status: number; body: string }> {
  const originalUrl = `/api/voice/plivo/${step}?ws=2&call=77`;
  const nonce = `n-${Math.random()}`;
  const sig = v3Signature(`${appBaseUrl()}${originalUrl}`, body, nonce, token);
  const out = { status: 0, body: "" };
  const r: any = { headersSent: false, status: (c: number) => { out.status = c; return r; }, type: () => r, send: (b: string) => { out.body = b; r.headersSent = true; return r; }, end: () => { r.headersSent = true; return r; } };
  await routes.get(`/api/voice/plivo/${step}`)!({ originalUrl, query: { ws: "2", call: "77" }, body, headers: { "x-plivo-signature-v3": sig, "x-plivo-signature-v3-nonce": nonce } }, r);
  return out;
}
const of = (table: string) => h.inserts.filter((i) => i.table === table).map((i) => i.v);
const ago = (ms: number) => new Date(Date.now() - ms);

beforeEach(() => {
  __resetNoncesForTests();
  h.agent = { id: 1, workspaceId: 2, name: "Elsi", voice: "eve", model: "m", ownerUserId: 7, status: "active", plivoNumber: "+17037971086", transferNumber: "+17035550123", transferAnyTime: true };
  h.call = {
    id: 77, workspaceId: 2, agentId: 1, direction: "inbound", provider: "plivo", status: "in_progress", plivoCallUuid: "uuid-1",
    fromNumber: "+14155550100", toNumber: "+17037971086", relatedType: "contact", relatedId: 31, userId: 7, testedByUserId: null, requestId: null,
    startedAt: ago(90_000), endedAt: null, durationSec: null, result: null, meetingId: null, outcome: null, message: null, messageFiledAt: null,
    transcript: "Agent: How can I help?\nCaller: Our site is down, I need a person.", transferStatus: "pending", transferTo: "+17035550123",
    transferReason: "site is down", transferAt: ago(6000), transferAnsweredAt: null, agentSec: 60, insightsState: null,
  };
  h.inserts = []; h.updates = []; h.sumarised = []; h.live = true;
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("Plivo heard an answering machine on a call we placed (2026-12-30)", () => {
  const deleted = () => (globalThis.fetch as any).mock.calls.filter((c: any[]) => c[1]?.method === "DELETE").map((c: any[]) => String(c[0]));
  beforeEach(() => {
    Object.assign(h.call, { direction: "outbound", status: "ringing", transferStatus: null, transcript: null });
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 204, text: async () => "", json: async () => ({}) })));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("is logged as voicemail and hung up, before any agent is on the line", async () => {
    expect((await plivo("machine", { Machine: "true", Event: "MachineDetection", CallUUID: "uuid-1" })).status).toBe(200);
    expect(h.call.status).toBe("voicemail");
    expect(deleted()).toEqual([expect.stringContaining("/Call/uuid-1/")]);
  });
  it("a person, or a request Plivo did not sign, changes nothing", async () => {
    await plivo("machine", { Machine: "false", CallUUID: "uuid-1" });
    expect((await plivo("machine", { Machine: "true", CallUUID: "uuid-1" }, "wrong")).status).toBe(401);
    expect(h.call.status).toBe("ringing");
    expect(deleted()).toEqual([]);
  });
});

describe("when it is offered", () => {
  const agent = { plivoNumber: "+17037971086", transferNumber: "+17035550123", transferAnyTime: false };
  const tue = (utc: string) => Date.parse(`2026-12-29T${utc}:00Z`);
  it("in working hours, or any time when the admin said so", () => {
    expect(handoverFor(agent, "+14155550100", "America/New_York", tue("15:00"))).toBe("yes");
    expect(handoverFor(agent, "+14155550100", "America/New_York", tue("23:00"))).toBe("closed");
    expect(handoverFor({ ...agent, transferAnyTime: true }, "+14155550100", "America/New_York", tue("23:00"))).toBe("yes");
  });
  it("not without a number, to the caller's own phone, or back to the agent", () => {
    expect(handoverFor({ ...agent, transferNumber: null }, null, "America/New_York", tue("15:00"))).toBeNull();
    expect(handoverFor(agent, "17035550123", "America/New_York", tue("15:00"))).toBe("closed");
    expect(handoverFor({ ...agent, transferNumber: "+17037971086" }, null, "America/New_York", tue("15:00"))).toBe("closed");
  });
  it("the number an admin types is a real one a person answers", () => {
    expect(checkedTransferNumber("(703) 555-0123", [])).toBe("+17035550123");
    expect(checkedTransferNumber("  ", [])).toBeNull();
    expect(() => checkedTransferNumber("+44 20 7946 0958", [])).toThrow(/US or Canadian/);
    expect(() => checkedTransferNumber("900-555-0123", [])).toThrow(/US or Canadian/);
    expect(() => checkedTransferNumber("703-797-1086", [agent])).toThrow(/voice agents/);
  });
  it("the agent is told how, and only then has the tool", async () => {
    h.call.transferStatus = null;
    const ctx = await loadCallContext(77);
    expect(ctx?.transferTo).toBe("+17035550123");
    expect(ctx?.tools.map((t) => t.name)).toContain("transfer_to_person");
    expect(ctx?.instructions).toContain("call transfer_to_person with a short reason");
    h.agent.transferNumber = null;
    const without = await loadCallContext(77);
    expect(without?.transferTo).toBeNull();
    expect(without?.tools.map((t) => t.name)).not.toContain("transfer_to_person");
    expect(without?.instructions).toContain("you cannot put calls through");
  });
  it("one try per call", async () => {
    h.call.transferStatus = null;
    expect(await requestTransfer(77, "+17035550123", "x")).toBe(true);
    expect(await requestTransfer(77, "+17035550123", "x")).toBe(false);
  });
});

describe("who may set the number", () => {
  it("admins only, whichever field it is, even to clear it", async () => {
    for (const input of [{ transferNumber: "+17035550123" }, { transferNumber: null }, { transferAnyTime: true }]) {
      await expect(transferPatch(2, "rep", input)).rejects.toThrow(/Only admins/);
      await expect(transferPatch(2, "manager", input)).rejects.toThrow(/Only admins/);
    }
  });
  it("a member saving their own agent, which sends neither, is not stopped", async () => {
    expect(await transferPatch(2, "rep", {})).toEqual({});
  });
  it("an admin's number is stored in one form, and refused when an agent answers it", async () => {
    expect(await transferPatch(2, "admin", { transferNumber: "(703) 555-0123", transferAnyTime: true })).toEqual({ transferNumber: "+17035550123", transferAnyTime: true });
    expect(await transferPatch(2, "admin", { transferNumber: "" })).toEqual({ transferNumber: null });
    await expect(transferPatch(2, "admin", { transferNumber: "703-797-1086" })).rejects.toThrow(/voice agents/);
  });
});

describe("the XML", () => {
  it("an agent with no transfer number answers exactly as before", () => {
    expect(answerXml(2, 77, { plivoNumber: "+17037971086" })).not.toContain("Redirect");
    expect(answerXml(2, 77, null)).toMatch(/<\/Stream><\/Response>$/);
  });
  it("one with a number says where to go when the audio closes", () => {
    expect(answerXml(2, 77, h.agent)).toMatch(/<\/Stream><Redirect method="POST">[^<]*\/api\/voice\/plivo\/next\?ws=2&amp;call=77<\/Redirect><\/Response>$/);
  });
  it("what the person hears cannot break the XML", () => {
    const xml = confirmXml({ agentName: "Elsi", companyName: "A & B", who: "Dana <b>", reason: 'say "hi" </Speak><Dial>' });
    expect(xml).toContain("the AI assistant for A &amp; B");
    expect(xml).not.toContain("<Dial>");
    expect(xml.match(/<Speak /g)).toHaveLength(2);
    expect(xml).toContain("Press 1 to take the call.");
  });
});

describe("the call goes through", () => {
  it("next rings the person from the agent's own number, and answers a repeat the same way", async () => {
    const first = await plivo("next");
    expect(h.call.transferStatus).toBe("dialing");
    expect(first.body).toContain("<Number>17035550123</Number>");
    expect(first.body).toContain('callerId="17037971086"');
    expect(first.body).toContain('confirmKey="1"');
    expect(first.body).toContain("/api/voice/plivo/dialed?ws=2&amp;call=77");
    expect((await plivo("next")).body).toBe(first.body);
  });
  it("an ordinary call whose audio closed just ends", async () => {
    h.call.transferStatus = null;
    expect((await plivo("next")).body).toContain("<Hangup/>");
    h.call.transferStatus = "pending";
    h.call.status = "completed";
    expect((await plivo("next")).body).toContain("<Hangup/>");
  });
  it("unsigned requests get nothing", async () => {
    for (const step of ["next", "confirm", "dialed"]) expect((await plivo(step, {}, "forged")).status).toBe(401);
    expect(h.updates).toHaveLength(0);
  });
  it("an archived workspace rings nobody", async () => {
    h.live = false;
    expect((await plivo("next")).body).toContain("<Hangup/>");
    expect(h.call.transferStatus).toBe("pending");
  });
  it("the person hears who it is and why", async () => {
    h.call.transferStatus = "dialing";
    const out = await plivo("confirm");
    expect(out.body).toContain("I have Dana Lee on the line about: site is down. Press 1");
    expect(h.call.transferAnsweredAt).toBeInstanceOf(Date);
  });
});

describe("did a person take it?", () => {
  const t = 1_000_000_000_000;
  const row = { transferAt: new Date(t), transferAnsweredAt: new Date(t + 10_000) };
  it("only a completed call that outlasted the message and the wait for the key", () => {
    expect(personTookCall(row, "completed", t + 10_000 + CONFIRM_WINDOW_MS + 1)).toBe(true);
    expect(personTookCall(row, "completed", t + 10_000 + 20_000)).toBe(false);
    for (const s of ["no-answer", "busy", "failed", "cancel", "timeout", ""]) expect(personTookCall(row, s, t + 10 * 60_000)).toBe(false);
  });
  it("without a pick-up time, counts from the end of the ringing", () => {
    const r = { transferAt: new Date(t), transferAnsweredAt: null };
    expect(personTookCall(r, "completed", t + RING_SEC * 1000 + CONFIRM_WINDOW_MS)).toBe(false);
    expect(personTookCall(r, "completed", t + RING_SEC * 1000 + CONFIRM_WINDOW_MS + 1)).toBe(true);
  });
});

describe("they talked", () => {
  beforeEach(() => { h.call.transferStatus = "dialing"; h.call.transferAt = ago(200_000); h.call.transferAnsweredAt = ago(190_000); });
  it("is recorded once as put through, with what was said before, and no message", async () => {
    expect((await plivo("dialed", { DialStatus: "completed" })).body).toContain("<Hangup/>");
    expect(h.call).toMatchObject({ transferStatus: "connected", result: "transferred", status: "completed", agentSec: 60, insightsState: "pending" });
    expect(h.call.transcript).toContain("Caller: Our site is down");
    expect(h.call.transcript).toContain("A person took the call from here");
    expect(h.call.outcome).toContain("Result: put through to a person");
    expect(of("tasks")).toHaveLength(0);
    expect(of("notifications")).toHaveLength(1);
    await plivo("dialed", { DialStatus: "completed" });
    await plivo("hangup", { CallUUID: "uuid-1", CallStatus: "completed", Duration: "250" });
    expect(of("notifications")).toHaveLength(1);
    expect(of("activities")).toHaveLength(1);
    expect(h.sumarised).toEqual([77]);
    expect(h.call.durationSec).toBe(250);
  });
  it("the same when the caller hung up and only the hangup is reported", async () => {
    await plivo("hangup", { CallUUID: "uuid-1", CallStatus: "completed", Duration: "250" });
    expect(h.call).toMatchObject({ transferStatus: "connected", result: "transferred", durationSec: 250 });
    expect((await plivo("dialed", { DialStatus: "completed" })).body).toContain("<Hangup/>");
    expect(of("notifications")).toHaveLength(1);
  });
  it("a meeting booked before the handover is still what the call came to", async () => {
    h.call.result = "booked";
    h.call.meetingId = 501;
    await plivo("dialed", { DialStatus: "completed" });
    expect(h.call).toMatchObject({ result: "booked", meetingId: 501 });
  });
});

describe("nobody picked up", () => {
  beforeEach(() => { h.call.transferStatus = "dialing"; });
  it("the agent goes back on, the owner is told, and the call is not over", async () => {
    const out = await plivo("dialed", { DialStatus: "no-answer" });
    expect(out.body).toContain("<Stream");
    expect(h.call).toMatchObject({ transferStatus: "failed", status: "ringing", endedAt: null });
    expect(of("notifications")).toEqual([expect.objectContaining({ userId: 7, title: "Missed call: +1 415-555-0100 asked for a person" })]);
    expect((await plivo("dialed", { DialStatus: "no-answer" })).body).toContain("<Stream"); // asked again
    expect(of("notifications")).toHaveLength(1);
  });
  it("a voicemail that answered is nobody", async () => {
    h.call.transferAt = ago(35_000);
    h.call.transferAnsweredAt = ago(20_000);
    expect((await plivo("dialed", { DialStatus: "completed" })).body).toContain("<Stream");
  });
  it("back on, the agent says sorry, knows what was said, and does not try again", async () => {
    await plivo("dialed", { DialStatus: "busy" });
    const ctx = await loadCallContext(77);
    expect(ctx).toMatchObject({ resumed: true, transferTo: null });
    expect(ctx?.instructions).toContain("nobody could pick up just now");
    expect(ctx?.instructions).toContain("do not greet them again");
    expect(ctx?.instructions).toMatch(/<<CALL\n[^]*Caller: Our site is down[^]*CALL>>/);
    const tools = ctx!.tools.map((t) => t.name);
    expect(tools).toContain("take_message");
    expect(tools).not.toContain("transfer_to_person");
  });
  it("one call, one transcript, and the agent's own time", async () => {
    await plivo("dialed", { DialStatus: "busy" });
    const ctx = await loadCallContext(77);
    h.call.message = { name: "Dana Lee", number: "+14155550100", about: "Site down", bestTime: null, urgent: true };
    await finalizeRelayedCall(ctx!, { transcript: ["Agent: I'm sorry, nobody could pick up."], result: "message_taken", note: null, meetingId: null, answered: true, agentMs: 30_000 });
    expect(h.call.transcript.split("\n")).toEqual(["Agent: How can I help?", "Caller: Our site is down, I need a person.", "[Nobody picked up]", "Agent: I'm sorry, nobody could pick up."]);
    expect(h.call).toMatchObject({ agentSec: 90, result: "message_taken" });
    expect(of("tasks")).toEqual([expect.objectContaining({ title: "Call Dana Lee back: Site down", priority: "urgent" })]);
  });
  it("a caller who leaves no message still gets a call back", async () => {
    await plivo("dialed", { DialStatus: "busy" });
    const ctx = await loadCallContext(77);
    await finalizeRelayedCall(ctx!, { transcript: [], result: null, note: null, meetingId: null, answered: true, agentMs: 2000 });
    expect(h.call.result).toBe("transfer_missed");
    expect(of("tasks")[0]).toMatchObject({ title: "Call Dana Lee back: Asked for a person and nobody picked up: site is down", priority: "urgent", ownerUserId: 7 });
  });
  it("so does one who hangs up while it rings", async () => {
    await plivo("hangup", { CallUUID: "uuid-1", CallStatus: "completed", Duration: "70" });
    expect(h.call).toMatchObject({ transferStatus: "abandoned", result: "transfer_missed", status: "completed" });
    expect(of("tasks")).toHaveLength(1);
  });
});

describe("the caller hangs up as the ringing stops", () => {
  beforeEach(() => { h.call.transferStatus = "dialing"; });
  it("before the agent is back on: recorded once, and somebody rings them back", async () => {
    await plivo("dialed", { DialStatus: "cancel" });
    expect(h.call.transferStatus).toBe("failed");
    await plivo("hangup", { CallUUID: "uuid-1", CallStatus: "completed", Duration: "70" });
    expect(h.call).toMatchObject({ transferStatus: "abandoned", result: "transfer_missed", status: "completed", insightsState: "pending" });
    await plivo("hangup", { CallUUID: "uuid-1", CallStatus: "completed", Duration: "70" });
    expect(of("tasks")).toHaveLength(1);
    expect(of("activities")).toHaveLength(1);
  });
  it("after the agent is back on, the relay records it, not the hangup", async () => {
    await plivo("dialed", { DialStatus: "no-answer" });
    h.call.status = "in_progress"; // startRelay
    await plivo("hangup", { CallUUID: "uuid-1", CallStatus: "completed", Duration: "90" });
    expect(h.call.transferStatus).toBe("failed");
    expect(of("tasks")).toHaveLength(0);
  });
});

describe("when Plivo does not ask where to go next", () => {
  const fetchMock = vi.fn(async () => new Response("{}", { status: 202 }));
  beforeEach(() => { fetchMock.mockClear(); vi.stubGlobal("fetch", fetchMock); });
  it("the call is moved with the REST API", async () => {
    await nudgeTransfer(77);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.plivo.com/v1/Account/MA/Call/uuid-1/");
    expect(JSON.parse(String(init.body))).toEqual({ legs: "aleg", aleg_url: `${appBaseUrl()}/api/voice/plivo/next?ws=2&call=77`, aleg_method: "POST" });
  });
  it("nothing is sent once it has moved", async () => {
    h.call.transferStatus = "dialing";
    await nudgeTransfer(77);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("if that fails too, the call ends and somebody rings them back", async () => {
    fetchMock.mockResolvedValueOnce(new Response('{"error":"no such call"}', { status: 404 }));
    await nudgeTransfer(77);
    expect(h.call).toMatchObject({ transferStatus: "abandoned", result: "transfer_missed" });
    expect(of("tasks")).toHaveLength(1);
  });
  it("never sends a transfer without the call's own id", async () => {
    await expect(transferCall({ authId: "MA", authToken: "t" }, "", "https://x")).rejects.toThrow(/no call/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("a person's time is not the agent's", () => {
  const now = Date.now();
  const row = (over: Row) => ({ status: "in_progress", startedAt: new Date(now - 10 * 60_000), durationSec: null, fromNumber: null, transferStatus: null, agentSec: null, ...over });
  it("a call with a person holds no agent, and only the agent's minutes count", () => {
    const limits = { maxConcurrent: 1, dialsPerMinute: 1, dailyMinutes: 5 };
    expect(decideAdmission([row({})], null, now, limits).ok).toBe(false);
    expect(decideAdmission([row({ transferStatus: "dialing", agentSec: 60 })], null, now, limits).ok).toBe(true);
    expect(decideAdmission([row({ status: "completed", durationSec: 3600, agentSec: 60 })], null, now, limits).ok).toBe(true);
    expect(decideAdmission([row({ status: "completed", durationSec: 3600 })], null, now, limits).ok).toBe(false);
  });
  it("the safety sweep and the carrier's limit leave room for them to talk", () => {
    expect(STALE_TRANSFER_MS).toBeGreaterThan(TRANSFER_LIMIT_SEC * 1000);
    expect(outboundTimeLimit({ transferNumber: null })).toBe(OUTBOUND_TIME_LIMIT_SEC);
    expect(outboundTimeLimit({ transferNumber: "+17035550123" })).toBe(OUTBOUND_TIME_LIMIT_SEC + TRANSFER_LIMIT_SEC);
  });
});

describe("the script never names a tool the agent does not have", () => {
  it("on every kind of call", async () => {
    for (const direction of ["inbound", "outbound"]) for (const transferStatus of [null, "failed"]) for (const number of [null, "+17035550123", "+14155550100"]) {
      Object.assign(h.call, { direction, transferStatus });
      if (direction === "outbound") h.call.toNumber = "+14155550100";
      h.agent.transferNumber = number;
      const ctx = (await loadCallContext(77))!;
      const names = ctx.tools.map((t) => String(t.name));
      for (const tool of ["take_message", "transfer_to_person", "find_meeting_times", "search_knowledge"]) {
        expect({ direction, transferStatus, number, tool, said: ctx.instructions.includes(tool) }).toEqual({ direction, transferStatus, number, tool, said: names.includes(tool) });
      }
    }
  });
  it("a call we place with no transfer number is told nothing new", () => {
    const base = { direction: "outbound" as const, agentName: "Ava", ownerName: "Dana", companyName: "Acme", canBook: true };
    expect(buildCallInstructions({ ...base, handover: null, resumedFrom: null })).toBe(buildCallInstructions(base));
    expect(buildCallInstructions(base)).not.toMatch(/person who|put you through|take_message/);
  });
});
