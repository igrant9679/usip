/**
 * The first seconds of an AI call (owner reports 2026-12-30: the agent stayed
 * silent when the person did, and the call had no summary). Plivo sends
 * "start" and the first "hello" while the agent is still loading; both used to
 * be lost. Driven through startRelay with a line that speaks at once.
 */
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";

type Row = Record<string, any>;
const h = vi.hoisted(() => ({ call: null as any, inserts: [] as any[], summarised: [] as number[], xai: [] as any[], gate: null as null | Promise<void> }));

vi.mock("ws", async () => {
  const { EventEmitter: Emitter } = await import("node:events");
  class FakeWs extends Emitter {
    static OPEN = 1;
    readyState = 1;
    out: any[] = [];
    closed = false;
    constructor() { super(); h.xai.push(this); }
    send(d: string) { this.out.push(JSON.parse(d)); }
    close() { this.closed = true; }
  }
  return { default: FakeWs, WebSocket: FakeWs, WebSocketServer: class {} };
});

const agent = { id: 1, workspaceId: 2, name: "Elsi", voice: "eve", model: "m", ownerUserId: 7, status: "active", plivoNumber: "+17037971086" };
const fakeDb: any = {
  select: () => ({
    from: (table: any) => {
      const name = getTableName(table);
      const rows = async () => {
        await h.gate; // loading takes a while
        return name === "voice_calls" ? [{ ...h.call }] : name === "voice_agents" ? [agent] : name === "workspaces" ? [{ name: "LSI Media" }]
          : name === "workspace_settings" ? [{ enc: "k" }] : name === "prospects" ? [{ id: 31, firstName: "Dana", lastName: "Lee" }] : [];
      };
      const q: any = { where: () => q, orderBy: () => q, limit: rows, then: (r: any, j: any) => rows().then(r, j) };
      return q;
    },
  }),
  insert: (table: any) => ({ values: async (v: Row) => { h.inserts.push({ table: getTableName(table), v }); return [{ insertId: 1 }, []]; } }),
  update: (table: any) => ({ set: (v: Row) => ({ where: async () => { if (getTableName(table) === "voice_calls") Object.assign(h.call, v); return [{ affectedRows: 1 }, []]; } }) }),
};
vi.mock("./db", () => ({ getDb: async () => fakeDb }));
vi.mock("./_core/crypto", () => ({ tryDecryptSecret: (v: unknown) => (typeof v === "string" ? v : "") }));
vi.mock("./_core/activeMembers", () => ({ activeOwnerOrNull: async (_w: number, id: number | null) => id ?? null, workspaceNotifyUserId: async () => 99 }));
vi.mock("./services/callInsights", async (orig) => ({ ...(await orig<object>()), summarizeCall: async (id: number) => { h.summarised.push(id); return "done"; } }));
vi.mock("./services/brandContext", () => ({ buildBrandContext: async () => "" }));
vi.mock("./services/research/context", () => ({ researchContextFor: async () => ({ block: "" }) }));
vi.mock("./services/research/recipient", () => ({ researchUseFor: async () => ({}), refFromRelated: () => ({}) }));
vi.mock("./services/knowledgeSearch", () => ({ hasKnowledge: async () => false, searchKnowledge: async () => [] }));
vi.mock("./services/personHistory", () => ({ personIdForRecord: async () => null, buildPersonHistory: async () => "" }));
vi.mock("./services/workspaceTimezone", () => ({ getWorkspaceTimezone: async () => "America/New_York" }));
vi.mock("./services/bookableCalendar", () => ({ bookableCalendarFor: async () => null }));
vi.mock("./services/meetingScheduler", () => ({ configuredProposalOwner: async () => null, openSlotsForOwner: async () => ({ slots: [] }), sendMeetingInvite: async () => ({ sent: false }) }));
vi.mock("./services/keyShares", () => ({ linkedKey: async () => "" }));
vi.mock("./services/plivo", async (orig) => ({ ...(await orig<object>()), plivoCreds: async () => null }));

import { callAnswered, dropPrepared, finalizeRelayedCall, loadCallContext, prepareCall, startRelay, voicemailReached } from "./services/voiceRelay";
import { buildCallInstructions, callTools } from "./services/voiceCallScript";
import { callsRefreshMs } from "@shared/callInsights";

class Line extends EventEmitter {
  readyState = 1;
  out: any[] = [];
  send(d: string) { this.out.push(JSON.parse(d)); }
  close() { this.emit("close"); }
  hears(o: unknown) { this.emit("message", Buffer.from(JSON.stringify(o))); }
}
const settle = () => new Promise((r) => setTimeout(r, 20));
const says = (type: string, transcript: string) => Buffer.from(JSON.stringify({ type, transcript }));

/** The line opens and `early` happens on it before the agent has loaded. */
async function pickUp(early: (l: Line) => void) {
  let load = () => {};
  h.gate = new Promise((r) => { load = r; });
  const line = new Line();
  const relay = startRelay(line as any, 77);
  early(line);
  load();
  await relay;
  return { line, xai: h.xai[0] };
}
const START = { event: "start", start: { streamId: "st-1", callId: "u" } };

beforeEach(() => {
  h.call = { id: 77, workspaceId: 2, agentId: 1, direction: "outbound", provider: "plivo", status: "ringing", plivoCallUuid: "u", toNumber: "+14155550100", fromNumber: "+17037971086",
    relatedType: null, relatedId: null, userId: 7, testedByUserId: null, requestId: null, startedAt: new Date(), endedAt: null, durationSec: null, result: null, outcome: null, message: null, transferStatus: null, transcript: null, insightsState: null };
  h.inserts = []; h.summarised = []; h.xai = []; h.gate = null;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("what is said while the agent loads", () => {
  it("the first hello reaches the agent", async () => {
    const { xai, line } = await pickUp((l) => { l.hears(START); l.hears({ event: "media", media: { track: "inbound", payload: "SEVMTE8=" } }); });
    expect(xai).toBeTruthy();
    xai.emit("open");
    xai.emit("message", Buffer.from(JSON.stringify({ type: "session.updated" })));
    await settle();
    expect(xai.out.filter((m: any) => m.type === "input_audio_buffer.append").map((m: any) => m.audio)).toEqual(["SEVMTE8="]);
    line.close();
    await settle();
  });

  it("the call is recorded as answered: transcript, summary and the owner's notice", async () => {
    const { xai, line } = await pickUp((l) => l.hears(START));
    xai.emit("message", says("conversation.item.input_audio_transcription.completed", "Hello? Please ring me about the audit."));
    xai.emit("message", says("response.output_audio_transcript.done", "Hello, this is Elsi."));
    await settle();
    line.close();
    await settle();
    expect(h.call).toMatchObject({ status: "completed", insightsState: "pending" });
    expect(h.call.transcript).toContain("Person: Hello? Please ring me about the audit.");
    expect(h.summarised).toEqual([77]);
    expect(h.inserts.filter((i) => i.table === "notifications")).toHaveLength(1);
  });

  it("audio alone proves they answered, if Plivo's start is ever missed", async () => {
    const { xai, line } = await pickUp((l) => l.hears({ event: "media", streamId: "st-9", media: { track: "inbound", payload: "AAAA" } }));
    xai.emit("message", Buffer.from(JSON.stringify({ type: "input_audio_buffer.speech_started" })));
    await settle();
    expect(line.out).toContainEqual({ event: "clearAudio", streamId: "st-9" });
    line.close();
    await settle();
    expect(h.call.status).toBe("completed");
  });

  it("hanging up before the agent is ready ends the call and closes xAI", async () => {
    const { xai } = await pickUp((l) => { l.hears(START); l.close(); });
    await settle();
    expect(xai.closed).toBe(true);
    expect(h.call.endedAt).toBeInstanceOf(Date);
  });
});

describe("ready before they answer (owner, 2026-12-30: say hello far quicker)", () => {
  const ok = Buffer.from(JSON.stringify({ type: "session.updated" }));
  afterEach(() => dropPrepared(77));

  it("loads while it rings, connects the voice on pick-up, and uses both when the audio opens", async () => {
    prepareCall(77);
    await settle();
    expect(h.xai).toHaveLength(0); // ringing costs no voice time
    await callAnswered(77);
    await callAnswered(77); // Plivo asking twice
    expect(h.xai).toHaveLength(1);
    h.xai[0].emit("open");
    expect(h.xai[0].out[0]).toMatchObject({ type: "session.update" });
    h.xai[0].emit("message", ok); // before anybody listens: kept
    // The audio opens. Nothing is loaded again: the database would hang here.
    h.gate = new Promise(() => {});
    const line = new Line();
    void startRelay(line as any, 77);
    line.hears(START);
    line.hears({ event: "media", media: { track: "inbound", payload: "SEVMTE8=" } });
    await settle();
    expect(h.xai).toHaveLength(1);
    expect(h.xai[0].out.map((m: any) => m.type)).toEqual(["session.update", "input_audio_buffer.append"]);
    await new Promise((r) => setTimeout(r, 900));
    expect(h.xai[0].out.at(-1)).toEqual({ type: "response.create" }); // said nothing: greeted
    h.gate = null;
    line.close();
  });

  it("connects again when the voice made ready has dropped", async () => {
    prepareCall(77);
    await callAnswered(77);
    h.xai[0].readyState = 3;
    h.xai[0].emit("close");
    const line = new Line();
    await startRelay(line as any, 77);
    expect(h.xai).toHaveLength(2);
    h.xai[1].emit("open");
    expect(h.xai[1].out[0]).toMatchObject({ type: "session.update" });
    line.close();
    await settle();
  });

  it("the audio opening first takes the call: one voice, not two", async () => {
    let load = () => {};
    h.gate = new Promise((r) => { load = r; });
    const answered = callAnswered(77);
    const line = new Line();
    const relay = startRelay(line as any, 77);
    load();
    await Promise.all([answered, relay]);
    expect(h.xai).toHaveLength(1);
    line.close();
    await settle();
  });

  it("a call that ends while the agent loads never connects a voice", async () => {
    let load = () => {};
    h.gate = new Promise((r) => { load = r; });
    const answered = callAnswered(77);
    dropPrepared(77); // they hung up
    load();
    await answered;
    expect(h.xai).toHaveLength(0);
  });

  it("a call nobody answered lets go of its voice", async () => {
    await callAnswered(77);
    dropPrepared(77);
    expect(h.xai[0].closed).toBe(true);
  });
});

describe("an answering machine, heard by Plivo beside the call", () => {
  it("takes the agent off the line and logs voicemail, with no summary or notice", async () => {
    const { xai, line } = await pickUp((l) => l.hears(START));
    xai.emit("message", says("conversation.item.input_audio_transcription.completed", "You have reached Dana."));
    await settle();
    expect(voicemailReached(77)).toBe(true);
    await settle();
    expect(xai.closed).toBe(true);
    expect(h.call).toMatchObject({ status: "voicemail", result: "voicemail" });
    expect(h.summarised).toEqual([]);
    expect(h.inserts).toEqual([]);
    line.close();
    expect(voicemailReached(77)).toBe(false); // nobody on any more
  });
});

describe("an open call log keeps up", () => {
  const now = Date.parse("2026-12-30T19:00:00Z");
  const at = (secAgo: number) => new Date(now - secAgo * 1000).toISOString();
  it("looks again soon while a call is live or being summarised, and slowly otherwise", () => {
    expect(callsRefreshMs([{ status: "queued", startedAt: at(20) }], now)).toBe(5000);
    expect(callsRefreshMs([{ status: "completed", endedAt: at(20), insightsState: "pending" }], now)).toBe(5000);
    expect(callsRefreshMs([{ status: "completed", endedAt: at(20), insightsState: "done" }], now)).toBe(30000);
    // Stuck rows do not keep a page busy for ever.
    expect(callsRefreshMs([{ status: "in_progress", startedAt: at(4 * 3600) }, { status: "completed", endedAt: at(900), insightsState: "pending" }], now)).toBe(30000);
    expect(callsRefreshMs(undefined, now)).toBe(30000);
  });
});

describe("a voicemail Plivo took for a person", () => {
  it("is logged as voicemail, with no summary and no notice", async () => {
    const ctx = (await loadCallContext(77))!;
    await finalizeRelayedCall(ctx, { transcript: ["Person: You have reached Dana, leave a message after the tone."], result: "voicemail", note: null, meetingId: null, answered: true });
    expect(h.call).toMatchObject({ status: "voicemail", result: "voicemail", transcript: null });
    expect(h.summarised).toEqual([]);
    expect(h.inserts).toEqual([]);
  });

  it("is something the agent can report, and is told to, on calls it places only", () => {
    const base = { agentName: "Elsi", ownerName: "Idris Grant", companyName: "LSI Media", brand: "", agentInstructions: null, callNotes: null, person: null, canBook: false };
    const out = buildCallInstructions({ ...base, direction: "outbound" });
    expect(out).toContain(`end_call with result "voicemail"`);
    expect(out).toContain("Speak first if they say nothing when they pick up. Open with this");
    expect(out).toContain("This call is transcribed.");
    expect(buildCallInstructions({ ...base, direction: "inbound" })).not.toContain(`result "voicemail"`);
    const end = callTools(false).find((t) => t.name === "end_call") as any;
    expect(end.parameters.properties.result.enum).toContain("voicemail");
  });
});
