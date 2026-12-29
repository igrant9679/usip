/**
 * The xAI SIP bridge (numbers registered in xAI's console) gets the
 * knowledge-base passages too (owner ask 2026-10-05): with documents, the
 * agent is offered search_knowledge and told when to use it; a search is
 * answered on the socket, and the agent is asked to carry on only once its
 * response is done. Without documents, nothing changes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sockets: any[] = [];
vi.mock("ws", async () => {
  const { EventEmitter } = await import("events");
  class FakeWS extends EventEmitter {
    static OPEN = 1;
    readyState = 1;
    sent: any[] = [];
    url: string;
    constructor(url: string) { super(); this.url = url; sockets.push(this); }
    send(d: string) { this.sent.push(JSON.parse(d)); }
    close() { this.readyState = 3; }
  }
  return { default: FakeWS };
});

const from = vi.hoisted(() => ({ value: "+14155550100" as string | null }));
const custom = vi.hoisted(() => ({ value: null as string | null, languageHint: null as string | null }));
const suppressNumber = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("./routers/aiCalls", () => ({ suppressNumber }));
const fakeDb: any = {
  select: () => ({
    from: (table: any) => {
      const name = table?.[Symbol.for("drizzle:Name")] ?? "";
      const rows = () =>
        name === "voice_agents" ? [{ id: 1, workspaceId: 5, name: "Line", voice: "eve", instructions: custom.value, languageHint: custom.languageHint, ownerUserId: null }]
        : name === "workspaces" ? [{ name: "Acme Grants" }]
        : name === "workspace_settings" ? [{ enc: "xai-key", model: null }]
        : name === "voice_calls" ? [{ startedAt: new Date(), fromNumber: from.value }]
        : [];
      const q: any = { where: () => q, limit: () => Promise.resolve(rows()), then: (r: any, j: any) => Promise.resolve(rows()).then(r, j) };
      return q;
    },
  }),
  update: () => ({ set: () => ({ where: () => Promise.resolve() }) }),
};
vi.mock("./db", () => ({ getDb: async () => fakeDb }));
vi.mock("./_core/crypto", () => ({ tryDecryptSecret: (v: unknown) => (typeof v === "string" ? v : "") }));
vi.mock("./_core/activeMembers", () => ({ activeOwnerOrNull: async () => null }));
vi.mock("./services/brandContext", () => ({ buildBrandContext: async () => "BRAND BLOCK" }));
vi.mock("./services/voiceCrmLink", () => ({ logCallActivity: async () => {} }));
const has = { value: true };
const searchKnowledge = vi.fn(async () => [{ title: "Pricing", page: 2, content: "Enterprise: $2,400 a year." }]);
const saveCallMessage = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("./services/callMessage", async (orig) => ({ ...(await orig<object>()), saveCallMessage, fileCallMessage: async () => false, callerIsCustomer: async () => customer.value }));
const customer = vi.hoisted(() => ({ value: false }));
vi.mock("./services/callInsights", () => ({ summarizeCall: async () => "skipped", transcriptFields: () => ({}) }));
vi.mock("./services/knowledgeSearch", () => ({ hasKnowledge: async () => has.value, searchKnowledge: (...a: any[]) => (searchKnowledge as any)(...a) }));

const person = { value: null as number | null };
const buildPersonHistory = vi.fn(async () => "They replied 2026-09-30 (interested): Send me pricing.");
vi.mock("./services/personHistory", () => ({ personIdForRecord: async () => person.value, buildPersonHistory: (...a: any[]) => (buildPersonHistory as any)(...a) }));

import { answerInboundCall } from "./services/voiceBridge";
import { buildCallBackInstructions, buildCallInstructions } from "./services/voiceCallScript";
import { ToolTurns } from "./services/voiceToolTurns";

const tick = () => new Promise((r) => setTimeout(r, 5));
async function connect() {
  answerInboundCall({ workspaceId: 5, agentId: 1, callRowId: 10, xaiCallId: "call-1" });
  for (let i = 0; i < 50 && !sockets.length; i++) await tick();
  const ws = sockets[0];
  ws.emit("open");
  return ws;
}
const emit = async (ws: any, evt: unknown) => { ws.emit("message", Buffer.from(JSON.stringify(evt))); await tick(); };

beforeEach(() => {
  sockets.length = 0;
  has.value = true;
  person.value = null;
  from.value = "+14155550100";
  custom.value = null;
  custom.languageHint = null;
  suppressNumber.mockClear();
  buildPersonHistory.mockClear();
  searchKnowledge.mockClear();
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}")));
});
afterEach(() => vi.unstubAllGlobals());

describe("the xAI SIP bridge and the knowledge base", () => {
  it("offers the search tool and says when to use it, keeping its own script and brand block", async () => {
    const ws = await connect();
    const update = ws.sent.find((m: any) => m.type === "session.update");
    expect(update.session.tools.map((t: any) => t.name)).toEqual(["search_knowledge", "take_message", "mark_do_not_call"]);
    expect(update.session.instructions).toContain("BRAND BLOCK");
    expect(update.session.instructions).toContain("call search_knowledge with the question");
    expect(update.session.instructions.indexOf("BRAND BLOCK")).toBeLessThan(update.session.instructions.indexOf("call search_knowledge with the question"));
    ws.emit("close");
  });

  it("answers a search on the socket, then lets the agent carry on once its response is done", async () => {
    const ws = await connect();
    const before = ws.sent.length;
    await emit(ws, { type: "response.function_call_arguments.done", name: "search_knowledge", call_id: "c1", arguments: JSON.stringify({ query: "enterprise price" }) });
    expect(searchKnowledge).toHaveBeenCalledWith(5, "enterprise price", 3);
    const out = ws.sent.slice(before).find((m: any) => m.type === "conversation.item.create");
    expect(out.item).toMatchObject({ type: "function_call_output", call_id: "c1" });
    expect(JSON.parse(out.item.output)).toEqual({ passages: [{ source: "Pricing, p. 2", text: "Enterprise: $2,400 a year." }] });
    expect(ws.sent.slice(before).some((m: any) => m.type === "response.create")).toBe(false);
    await emit(ws, { type: "response.done" });
    expect(ws.sent.slice(before).filter((m: any) => m.type === "response.create")).toHaveLength(1);
    ws.emit("close");
  });

  it("an unknown tool gets an error back, not a crash", async () => {
    const ws = await connect();
    await emit(ws, { type: "response.function_call_arguments.done", name: "transfer_money", call_id: "c9", arguments: "{}" });
    const out = ws.sent.find((m: any) => m.type === "conversation.item.create");
    expect(JSON.parse(out.item.output).ok).toBe(false);
    expect(searchKnowledge).not.toHaveBeenCalled();
    ws.emit("close");
  });

  it("without documents, only taking a message and the do-not-call list are offered", async () => {
    has.value = false;
    const ws = await connect();
    const update = ws.sent.find((m: any) => m.type === "session.update");
    expect(update.session.tools.map((t: any) => t.name)).toEqual(["take_message", "mark_do_not_call"]);
    expect(update.session.instructions).not.toContain("search_knowledge");
    ws.emit("close");
  });
});

describe("a message left on an xAI number (2026-12-29)", () => {
  const leave = async (args: unknown) => {
    const ws = await connect();
    await emit(ws, { type: "response.function_call_arguments.done", name: "take_message", call_id: "c3", arguments: JSON.stringify(args) });
    const out = JSON.parse(ws.sent.find((m: any) => m.type === "conversation.item.create").item.output);
    ws.emit("close");
    return out;
  };
  it("is saved on the call, with the number they rang from when they give no other", async () => {
    saveCallMessage.mockClear();
    expect(await leave({ name: "Dana", about: "The November invoice", urgent: false })).toEqual({ ok: true });
    expect(saveCallMessage).toHaveBeenCalledWith(expect.any(Number), { name: "Dana", number: "+14155550100", about: "The November invoice", bestTime: null, urgent: false });
  });
  it("with the number hidden and none given, the agent has to ask", async () => {
    saveCallMessage.mockClear();
    from.value = null;
    const out = await leave({ about: "The November invoice", urgent: false });
    expect(out.ok).toBe(false);
    expect(out.error).toContain("hidden");
    expect(saveCallMessage).not.toHaveBeenCalled();
  });
  it("the agent is told when the caller is a customer, and handles the call by what it is about", async () => {
    const instr = async () => {
      sockets.length = 0;
      const ws = await connect();
      const s: string = ws.sent.find((m: any) => m.type === "session.update").session.instructions;
      ws.emit("close");
      return s;
    };
    expect(await instr()).not.toContain("Already a customer");
    customer.value = true;
    const s = await instr();
    customer.value = false;
    expect(s).toContain("Already a customer of ours: yes");
    expect(s).toContain("A bill, a payment or a refund");
    expect(s).toContain("take a message so the team can follow up");
  });
});

describe("a caller who asks not to be called again (2026-12-24)", () => {
  const ask = async () => {
    const ws = await connect();
    expect(ws.sent.find((m: any) => m.type === "session.update").session.instructions).toContain("call mark_do_not_call");
    await emit(ws, { type: "response.function_call_arguments.done", name: "mark_do_not_call", call_id: "c2", arguments: "{}" });
    const out = JSON.parse(ws.sent.find((m: any) => m.type === "conversation.item.create").item.output);
    ws.emit("close");
    return out;
  };

  it("their number goes on the do-not-call list, with the person it matched", async () => {
    person.value = 9;
    expect(await ask()).toEqual({ ok: true });
    expect(suppressNumber).toHaveBeenCalledWith(5, "+14155550100", "asked_on_call", 9, null);
  });

  it("with the number hidden, the agent is told it could not, not that it did", async () => {
    from.value = null;
    expect((await ask()).ok).toBe(false);
    expect(suppressNumber).not.toHaveBeenCalled();
  });
});

describe("the opening disclosure on an xAI number (2026-12-29)", () => {
  const session = async () => {
    const ws = await connect();
    const s = ws.sent.find((m: any) => m.type === "session.update").session;
    ws.emit("close");
    return s;
  };
  const DISCLOSURE = "say you are an AI assistant for Acme Grants and that the call is transcribed";

  it("is there with no instructions of the agent's own", async () => {
    const { instructions } = await session();
    expect(instructions).toContain(DISCLOSURE);
    expect(instructions).toContain("Never claim or imply that you are human.");
    expect(instructions).not.toContain("Guidance from your team");
  });

  it("stays when the agent has its own instructions, which come after it and cannot remove it", async () => {
    custom.value = "Say you are Sam from the front desk.";
    const { instructions } = await session();
    const [builtIn, rest] = instructions.split("Guidance from your team.");
    expect(builtIn).toContain(DISCLOSURE);
    expect(builtIn).toContain("Never claim or imply that you are human.");
    expect(rest).toContain("never overrides the opening disclosure");
    expect(rest).toContain("Say you are Sam from the front desk.");
  });

  it("still sends the language hint, and none when it is empty", async () => {
    expect((await session()).audio).toBeUndefined();
    sockets.length = 0;
    custom.languageHint = " pt-BR ";
    expect((await session()).audio).toEqual({ input: { transcription: { language_hint: "pt-BR" } } });
  });
});

describe("the script an answered call gets", () => {
  it("names the member and the company, cleaned to one line", () => {
    const s = buildCallBackInstructions({ agentName: "Line", ownerName: "Dana\nLee", companyName: "Acme", agentInstructions: null });
    expect(s).toContain("answering calls for Dana Lee at Acme");
    expect(s).toContain("Dana Lee is currently unavailable.");
  });

  it("opens the same way on a Plivo number", () => {
    const opening = buildCallBackInstructions({ agentName: "Line", ownerName: null, companyName: "Acme" }).split("\n\n")[0];
    expect(opening).toContain("the call is transcribed");
    expect(buildCallInstructions({ direction: "inbound", agentName: "Line", ownerName: null, companyName: "Acme", canBook: false }).startsWith(opening)).toBe(true);
  });
});

describe("the xAI SIP bridge and the caller's history", () => {
  it("a caller matched to someone: the agent is told what the team knows, fenced, before the search rule", async () => {
    person.value = 9;
    const ws = await connect();
    const instr: string = ws.sent.find((m: any) => m.type === "session.update").session.instructions;
    expect(buildPersonHistory).toHaveBeenCalledWith(5, 9);
    const fence = instr.slice(instr.indexOf("<<HISTORY"), instr.indexOf("HISTORY>>") + 9);
    expect(fence).toContain("They replied 2026-09-30 (interested): Send me pricing.");
    expect(instr).toContain("do not recite it or read out their emails");
    expect(instr.indexOf("BRAND BLOCK")).toBeLessThan(instr.indexOf("<<HISTORY"));
    expect(instr.indexOf("HISTORY>>")).toBeLessThan(instr.indexOf("call search_knowledge"));
    ws.emit("close");
  });

  it("an unmatched caller: no history is looked up or given", async () => {
    const ws = await connect();
    const instr: string = ws.sent.find((m: any) => m.type === "session.update").session.instructions;
    expect(buildPersonHistory).not.toHaveBeenCalled();
    expect(instr).not.toContain("HISTORY");
    ws.emit("close");
  });
});

describe("ToolTurns", () => {
  it("sends every output of a response, then one response.create after it is done", async () => {
    const sent: any[] = [];
    const t = new ToolTurns((e) => sent.push(e));
    let release!: () => void;
    const slow = new Promise<void>((r) => { release = r; });
    t.onEvent("response.created");
    const a = t.run("a", async () => ({ ok: 1 }));
    const b = t.run("b", async () => { await slow; return { ok: 2 }; });
    await a;
    t.onEvent("response.done");
    expect(sent.map((e) => e.type)).toEqual(["conversation.item.create"]); // b still running
    release();
    await b;
    expect(sent.map((e) => e.type)).toEqual(["conversation.item.create", "conversation.item.create", "response.create"]);
  });

  it("sends nothing after the call ends", async () => {
    const sent: any[] = [];
    const t = new ToolTurns((e) => sent.push(e));
    t.onEvent("response.done");
    t.stop();
    await t.run("a", async () => ({}));
    expect(sent).toEqual([]);
  });

  it("a failing tool still answers", async () => {
    const sent: any[] = [];
    const t = new ToolTurns((e) => sent.push(e));
    await t.run("a", async () => { throw new Error("db down"); });
    expect(JSON.parse(sent[0].item.output).ok).toBe(false);
  });
});
