/**
 * One live AI call (services/voiceRelay.ts CallSession), driven with fake
 * sockets: audio passes through untouched, the agent waits for "hello" on
 * outbound calls, barge-in stops playback, it can only book a time Velocity
 * offered, "don't call me" sticks, and the call always ends and is recorded
 * exactly once.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./db", () => ({ getDb: async () => null }));

import { CallSession, GOODBYE_GRACE_MS, HELLO_GRACE_MS, OPENING_MAX_MS, QUIET_AFTER_GOODBYE_MS, REPLY_OVERDUE_MS, SILENT_PICKUP_MS, STUCK_AFTER_GOODBYE_MS, sessionUpdate, type CallContext, type SessionDeps } from "./services/voiceRelay";
import { MAX_CALL_MS } from "./services/voiceGuards";

const ctx = (over: Partial<CallContext> = {}): CallContext => ({
  workspaceId: 4,
  callRowId: 77,
  direction: "outbound",
  agentName: "Ava",
  voice: "eve",
  model: "grok-voice-think-fast-2.0",
  languageHint: null,
  apiKey: "k",
  instructions: "INSTR",
  tools: [{ type: "function", name: "end_call" }],
  canBook: true,
  ownerUserId: 5721,
  ownerName: "Khaja Syed",
  companyName: "CommunityForce",
  otherNumber: "+14155550100",
  prospectId: 9,
  personName: "Dana Lee",
  personCompany: "Acme",
  emailOnFile: "dana@acme.com",
  personTz: "America/Chicago",
  requestId: 3,
  plivoCallUuid: "uuid-1",
  isTest: false,
  transferTo: null,
  resumed: false,
  ...over,
});

type Timer = { fn: () => void; ms: number; cleared: boolean };
const clock = { t: 1_000_000 };

function harness(c: CallContext = ctx(), depOver: Partial<SessionDeps> = {}, pickedUpAt?: number) {
  const plivoOut: any[] = [];
  const xaiOut: any[] = [];
  const timers: Timer[] = [];
  const deps: SessionDeps = {
    findTimes: vi.fn(async () => [
      { option: "A", iso: "2026-10-07T14:00:00Z", spoken: "Wednesday, October 7 at 9:00 AM CDT" },
      { option: "B", iso: "2026-10-08T19:00:00Z", spoken: "Thursday, October 8 at 2:00 PM CDT" },
    ]),
    book: vi.fn(async () => ({ ok: true, meetingId: 501 })),
    doNotCall: vi.fn(async () => {}),
    searchKnowledge: vi.fn(async () => [{ title: "Pricing.pdf", page: 2, content: "Enterprise: $2,400 a year." }]),
    takeMessage: vi.fn(async () => {}),
    requestTransfer: vi.fn(async () => true),
    handOver: vi.fn(async () => {}),
    hangup: vi.fn(async () => {}),
    finalize: vi.fn(async () => {}),
    setTimeout: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; },
    now: () => clock.t,
    clearTimeout: (t) => { (t as Timer).cleared = true; },
    ...depOver,
  };
  const plivo = { send: (d: string) => plivoOut.push(JSON.parse(d)), close: vi.fn() };
  const xai = { send: (d: string) => xaiOut.push(JSON.parse(d)), close: vi.fn() };
  const s = new CallSession(c, plivo, xai, deps, pickedUpAt);
  const fire = (ms: number) => timers.filter((t) => t.ms === ms && !t.cleared).forEach((t) => t.fn());
  const fromPlivo = (o: unknown) => s.onPlivoMessage(JSON.stringify(o));
  const fromXai = (o: unknown) => s.onXaiMessage(JSON.stringify(o));
  return { s, deps, plivoOut, xaiOut, timers, fire, fromPlivo, fromXai, plivo, xai };
}

const types = (arr: any[]) => arr.map((m) => m.type ?? m.event);
async function ready(h: ReturnType<typeof harness>) {
  h.fromPlivo({ event: "start", start: { streamId: "st-1", callId: "uuid-1" } });
  await h.fromXai({ type: "session.updated" });
}
async function toolCall(h: ReturnType<typeof harness>, name: string, args: unknown, callId = "fc1") {
  await h.fromXai({ type: "response.function_call_arguments.done", name, call_id: callId, arguments: JSON.stringify(args) });
  await h.fromXai({ type: "response.done" });
  const out = [...h.xaiOut].reverse().find((m) => m.type === "conversation.item.create" && m.item?.call_id === callId);
  return JSON.parse(out.item.output);
}

describe("session setup and audio", () => {
  it("configures G.711 μ-law both ways, server VAD, no thinking pass, and the tools", () => {
    expect(sessionUpdate(ctx())).toEqual({
      type: "session.update",
      session: {
        voice: "eve",
        instructions: "INSTR",
        audio: { input: { format: { type: "audio/pcmu" } }, output: { format: { type: "audio/pcmu" } } },
        turn_detection: { type: "server_vad" },
        // No thinking pass before each reply (owner report 2026-10-06: long pauses).
        reasoning: { effort: "none" },
        tools: [{ type: "function", name: "end_call" }],
      },
    });
  });

  it("sends the agent's language hint beside the audio format (2026-12-29: it was saved and never sent)", () => {
    expect((sessionUpdate(ctx({ languageHint: "es-MX" })) as any).session.audio).toEqual({
      input: { format: { type: "audio/pcmu" }, transcription: { language_hint: "es-MX" } },
      output: { format: { type: "audio/pcmu" } },
    });
  });

  it("holds caller audio until the session is configured, then passes it through untouched", async () => {
    const h = harness();
    h.fromPlivo({ event: "start", start: { streamId: "st-1" } });
    h.fromPlivo({ event: "media", media: { track: "inbound", payload: "AAAA" } });
    expect(h.xaiOut).toEqual([]);
    await h.fromXai({ type: "session.updated" });
    h.fromPlivo({ event: "media", media: { track: "inbound", payload: "BBBB" } });
    h.fromPlivo({ event: "media", media: { track: "outbound", payload: "CCCC" } }); // not the caller
    expect(h.xaiOut.filter((m) => m.type === "input_audio_buffer.append").map((m) => m.audio)).toEqual(["AAAA", "BBBB"]);
  });

  it("plays the agent's audio back as μ-law in pieces Plivo accepts", async () => {
    const h = harness();
    await ready(h);
    const big = "Q".repeat(40000);
    await h.fromXai({ type: "response.output_audio.delta", delta: big });
    const plays = h.plivoOut.filter((m) => m.event === "playAudio");
    expect(plays.map((p) => p.media.payload.length)).toEqual([16000, 16000, 8000]);
    expect(plays[0].media).toMatchObject({ contentType: "audio/x-mulaw", sampleRate: 8000 });
    expect(plays.map((p) => p.media.payload).join("")).toBe(big);
  });

  it("barge-in: when the person starts talking, playback stops", async () => {
    const h = harness();
    await ready(h);
    await h.fromXai({ type: "input_audio_buffer.speech_started" });
    expect(h.plivoOut).toContainEqual({ event: "clearAudio", streamId: "st-1" });
  });
});

describe("who speaks first", () => {
  const spoke = (h: ReturnType<typeof harness>) => types(h.xaiOut).filter((t) => t === "response.create").length;

  it("outbound: waits for the person; greets them within a second of silence, once", async () => {
    const h = harness();
    await ready(h);
    expect(spoke(h)).toBe(0);
    expect(SILENT_PICKUP_MS).toBeLessThan(1000); // owner, 2026-12-30: "far quicker" than 2 s
    h.fire(SILENT_PICKUP_MS);
    expect(spoke(h)).toBe(1);
    h.fire(OPENING_MAX_MS);
    expect(spoke(h)).toBe(1);
  });
  it("outbound: getting ready counts as waiting, with a moment left to hear a hello said meanwhile", async () => {
    const some = harness(ctx(), {}, clock.t - 300);
    await ready(some);
    some.fire(SILENT_PICKUP_MS - 300);
    expect(spoke(some)).toBe(1);
    const all = harness(ctx(), {}, clock.t - 3000);
    await ready(all);
    expect(spoke(all)).toBe(0);
    all.fire(HELLO_GRACE_MS);
    expect(spoke(all)).toBe(1);
  });
  it("outbound: a noise that leads to no reply does not leave them in silence", async () => {
    const h = harness();
    await ready(h);
    await h.fromXai({ type: "input_audio_buffer.speech_started" });
    h.fire(SILENT_PICKUP_MS);
    expect(spoke(h)).toBe(0);
    h.fire(OPENING_MAX_MS);
    expect(spoke(h)).toBe(1);
  });
  it("outbound: they spoke and no reply came, so it greets them a second later, but not while they talk", async () => {
    const h = harness();
    await ready(h);
    await h.fromXai({ type: "input_audio_buffer.speech_started" });
    h.fire(REPLY_OVERDUE_MS);
    expect(spoke(h)).toBe(0);
    await h.fromXai({ type: "input_audio_buffer.speech_stopped" });
    h.fire(REPLY_OVERDUE_MS);
    expect(spoke(h)).toBe(1);
    // Later in the call it is never used again.
    const n = h.timers.length;
    await h.fromXai({ type: "input_audio_buffer.speech_stopped" });
    expect(h.timers.length).toBe(n);
  });
  it("outbound: the log says how long the hello took from pick-up, once", async () => {
    const h = harness(ctx(), {}, clock.t - 1100);
    await ready(h);
    await h.fromXai({ type: "response.output_audio.delta", delta: "AAAA" });
    clock.t += 5000;
    await h.fromXai({ type: "response.output_audio.delta", delta: "AAAA" });
    await h.s.finish();
    expect((h.deps.finalize as any).mock.calls[0][1].timing).toBe("Said hello 1.1 s after they picked up.");
  });
  it("outbound: does not talk over a person who already said hello", async () => {
    const h = harness();
    await ready(h);
    await h.fromXai({ type: "input_audio_buffer.speech_started" });
    await h.fromXai({ type: "response.created" }); // xAI answers them by itself
    h.fire(SILENT_PICKUP_MS);
    h.fire(OPENING_MAX_MS);
    expect(types(h.xaiOut)).not.toContain("response.create");
  });
  it("inbound: the agent greets at once", async () => {
    const h = harness(ctx({ direction: "inbound" }));
    await ready(h);
    expect(types(h.xaiOut)).toContain("response.create");
  });
});

describe("booking", () => {
  let h: ReturnType<typeof harness>;
  beforeEach(async () => { h = harness(); await ready(h); });

  it("offers only the times Velocity found, by letter", async () => {
    const out = await toolCall(h, "find_meeting_times", {});
    expect(out).toEqual({ options: [
      { option: "A", time: "Wednesday, October 7 at 9:00 AM CDT" },
      { option: "B", time: "Thursday, October 8 at 2:00 PM CDT" },
    ] });
    // One response.create after the outputs, so the agent carries on.
    expect(types(h.xaiOut).filter((t) => t === "response.create")).toHaveLength(1);
  });

  it("refuses an option it never offered", async () => {
    const out = await toolCall(h, "book_meeting", { option: "D", email: "dana@acme.com" });
    expect(out.ok).toBe(false);
    expect(out.error).toContain("not one of the offered options");
    expect(h.deps.book).not.toHaveBeenCalled();
  });

  it("refuses a misheard email before anything is sent", async () => {
    const out = await toolCall(h, "book_meeting", { option: "A", email: "dana at acme" });
    expect(out.ok).toBe(false);
    expect(out.error).toContain("spell it");
    expect(h.deps.book).not.toHaveBeenCalled();
  });

  it("books the chosen offered time for the confirmed email: a link to confirm it is emailed", async () => {
    const out = await toolCall(h, "book_meeting", { option: "b", email: "Dana@Acme.com" });
    // 2026-10-06: phone bookings wait for the person to confirm by email too.
    expect(out).toMatchObject({ ok: true, agreed: "Thursday, October 8 at 2:00 PM CDT", confirmation_sent_to: "dana@acme.com" });
    expect(out.say).toContain("emailed you a link to confirm");
    expect(h.deps.book).toHaveBeenCalledWith(expect.objectContaining({ callRowId: 77 }), "2026-10-08T19:00:00Z", "dana@acme.com", null);
  });

  it("a time taken meanwhile is dropped from the offer and the agent is told to offer another", async () => {
    (h.deps.book as any).mockResolvedValueOnce({ ok: false, meetingId: 501, reason: "time_taken" });
    const out = await toolCall(h, "book_meeting", { option: "A", email: "dana@acme.com" }, "fc1");
    expect(out.error).toContain("offer one of the other times");
    const again = await toolCall(h, "find_meeting_times", {}, "fc2");
    expect(again.options.map((o: any) => o.option)).toEqual(["B"]);
    // The retry reuses the same meeting row.
    await toolCall(h, "book_meeting", { option: "B", email: "dana@acme.com" }, "fc3");
    expect((h.deps.book as any).mock.calls[1][3]).toBe(501);
  });

  it("searches the knowledge base and hands back short, sourced passages", async () => {
    const out = await toolCall(h, "search_knowledge", { query: "enterprise price" });
    expect(h.deps.searchKnowledge).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 4 }), "enterprise price");
    expect(out).toEqual({ passages: [{ source: "Pricing.pdf, p. 2", text: "Enterprise: $2,400 a year." }] });
    (h.deps.searchKnowledge as any).mockResolvedValueOnce([]);
    const none = await toolCall(h, "search_knowledge", { query: "warranty on hardware" }, "fc2");
    expect(none.note).toContain("the team will follow up");
    const empty = await toolCall(h, "search_knowledge", { query: "  " }, "fc3");
    expect(empty.passages).toEqual([]);
  });

  it("cannot book when the owner has no calendar", async () => {
    const g = harness(ctx({ canBook: false }));
    await ready(g);
    const out = await toolCall(g, "book_meeting", { option: "A", email: "dana@acme.com" });
    expect(out.ok).toBe(false);
    expect(g.deps.book).not.toHaveBeenCalled();
    expect(g.deps.findTimes).not.toHaveBeenCalled();
  });
});

describe("ending the call", () => {
  it("end_call: waits for the goodbye to play, then hangs up and records the result once", async () => {
    const h = harness();
    await ready(h);
    await toolCall(h, "end_call", { result: "not_interested", note: "Using a competitor" });
    expect(h.plivoOut).toContainEqual({ event: "checkpoint", streamId: "st-1", name: "goodbye" });
    // No response.create after end_call: the agent has said goodbye.
    expect(types(h.xaiOut)).not.toContain("response.create");
    expect(h.deps.hangup).not.toHaveBeenCalled();
    h.fromPlivo({ event: "playedStream", name: "goodbye" });
    await Promise.resolve();
    expect(h.deps.hangup).toHaveBeenCalledTimes(1);
    await h.s.finish(); // the stream closing afterwards
    expect(h.deps.finalize).toHaveBeenCalledTimes(1);
    expect((h.deps.finalize as any).mock.calls[0][1]).toMatchObject({ result: "not_interested", note: "Using a competitor", answered: true });
  });

  it("end_call: hangs up anyway if the goodbye checkpoint never comes back", async () => {
    const h = harness();
    await ready(h);
    await toolCall(h, "end_call", { result: "call_back", note: "Try Friday" });
    h.fire(GOODBYE_GRACE_MS);
    expect(h.deps.hangup).toHaveBeenCalledTimes(1);
  });

  // Call 34, 2027-01-02: "It suddenly hung up after I agreed to a time."
  describe("a goodbye is heard to its end", () => {
    /** `sec` of the agent's voice, arriving at once as xAI sends it. */
    const say = (h: ReturnType<typeof harness>, sec: number) =>
      h.fromXai({ type: "response.output_audio.delta", delta: Buffer.alloc(sec * 8000).toString("base64") });
    const goodbyes = (h: ReturnType<typeof harness>) => h.plivoOut.filter((m) => m.event === "checkpoint").map((m) => m.name);

    it("a 17-second goodbye is not cut off: with no word from Plivo, the call ends after all of it", async () => {
      const h = harness();
      await ready(h);
      await say(h, 17);
      await toolCall(h, "end_call", { result: "booked" });
      const waits = h.timers.filter((t) => !t.cleared && t.ms !== MAX_CALL_MS).map((t) => t.ms);
      expect(waits).toContain(17_000 + GOODBYE_GRACE_MS);
      for (const ms of waits.filter((n) => n < 17_000)) h.fire(ms);
      expect(h.deps.hangup).not.toHaveBeenCalled();
      h.fire(17_000 + GOODBYE_GRACE_MS);
      expect(h.deps.hangup).toHaveBeenCalledTimes(1);
    });

    it("counts only what is still to be heard", async () => {
      const h = harness();
      await ready(h);
      await say(h, 10);
      clock.t += 4000;
      await say(h, 2);
      await toolCall(h, "end_call", { result: "booked" });
      expect(h.timers.map((t) => t.ms)).toContain(8000 + GOODBYE_GRACE_MS);
    });

    it("putting somebody through waits for the whole sentence too", async () => {
      const h = harness(ctx({ direction: "inbound", transferTo: "+17035550123" }));
      await ready(h);
      await say(h, 12);
      await toolCall(h, "transfer_to_person", { reason: "pricing" });
      expect(h.timers.map((t) => t.ms)).toContain(12_000 + GOODBYE_GRACE_MS);
    });

    it("speaking over the goodbye keeps the call open, and the agent can still act and answer", async () => {
      const h = harness();
      await ready(h);
      await say(h, 15);
      await toolCall(h, "end_call", { result: "booked" }, "f1");
      await h.fromXai({ type: "input_audio_buffer.speech_started" });
      // Plivo drops the goodbye and reports it as done; the old timer comes due.
      h.fromPlivo({ event: "playedStream", name: "goodbye" });
      h.fire(15_000 + GOODBYE_GRACE_MS);
      expect(h.deps.hangup).not.toHaveBeenCalled();

      await h.fromXai({ type: "input_audio_buffer.speech_stopped" });
      await h.fromXai({ type: "response.created" });
      const before = types(h.xaiOut).filter((t) => t === "response.create").length;
      await toolCall(h, "book_meeting", { option: "B", email: "dana@acme.com" }, "f2");
      expect(types(h.xaiOut).filter((t) => t === "response.create").length).toBe(before + 1);

      // The second goodbye: only its own report ends the call.
      await toolCall(h, "end_call", { result: "booked" }, "f3");
      expect(goodbyes(h)).toEqual(["goodbye", "goodbye-2"]);
      h.fromPlivo({ event: "playedStream", name: "goodbye" });
      expect(h.deps.hangup).not.toHaveBeenCalled();
      h.fromPlivo({ event: "playedStream", name: "goodbye-2" });
      expect(h.deps.hangup).toHaveBeenCalledTimes(1);
    });

    it("a last \"thanks, bye\" does not leave the line open: it ends once it is quiet", async () => {
      const h = harness();
      await ready(h);
      await say(h, 15);
      await toolCall(h, "end_call", { result: "booked" });
      await h.fromXai({ type: "input_audio_buffer.speech_started" });
      await h.fromXai({ type: "input_audio_buffer.speech_stopped" });
      await h.fromXai({ type: "response.created" });
      await say(h, 1);
      // While the answer is on its way, only the long wait is running.
      const live = () => h.timers.filter((t) => !t.cleared).map((t) => t.ms);
      expect(live()).toContain(STUCK_AFTER_GOODBYE_MS);
      expect(live()).not.toContain(1000 + QUIET_AFTER_GOODBYE_MS);
      await h.fromXai({ type: "response.done" });
      expect(live()).not.toContain(STUCK_AFTER_GOODBYE_MS);
      expect(h.deps.hangup).not.toHaveBeenCalled();
      h.fire(1000 + QUIET_AFTER_GOODBYE_MS);
      expect(h.deps.hangup).toHaveBeenCalledTimes(1);
      await new Promise((r) => setTimeout(r, 0));
      expect((h.deps.finalize as any).mock.calls[0][1]).toMatchObject({ result: "booked" });
    });

    it("quiet does not end the call while a tool is still working", async () => {
      let done!: (v: { ok: boolean; meetingId: number | null }) => void;
      const h = harness(ctx(), { book: vi.fn(() => new Promise<{ ok: boolean; meetingId: number | null }>((r) => { done = r; })) });
      await ready(h);
      await toolCall(h, "end_call", { result: "booked" }, "f1");
      await h.fromXai({ type: "input_audio_buffer.speech_started" });
      const booking = h.fromXai({ type: "response.function_call_arguments.done", name: "book_meeting", call_id: "f2", arguments: JSON.stringify({ option: "A", email: "dana@acme.com" }) });
      await new Promise((r) => setTimeout(r, 0));
      await h.fromXai({ type: "response.done" });
      h.fire(QUIET_AFTER_GOODBYE_MS);
      expect(h.deps.hangup).not.toHaveBeenCalled();
      done({ ok: true, meetingId: 501 });
      await booking;
    });

    it("a voicemail that keeps talking does not hold the agent on the line", async () => {
      const h = harness();
      await ready(h);
      await toolCall(h, "end_call", { result: "voicemail" });
      await h.fromXai({ type: "input_audio_buffer.speech_started" });
      h.fromPlivo({ event: "playedStream", name: "goodbye" });
      expect(h.deps.hangup).toHaveBeenCalledTimes(1);
    });
  });

  it("a booking or a do-not-call request outranks what end_call says", async () => {
    const h = harness();
    await ready(h);
    await toolCall(h, "mark_do_not_call", {}, "f1");
    expect(h.deps.doNotCall).toHaveBeenCalledTimes(1);
    await toolCall(h, "end_call", { result: "not_interested" }, "f2");
    h.fromPlivo({ event: "playedStream", name: "goodbye" });
    await new Promise((r) => setTimeout(r, 0));
    expect((h.deps.finalize as any).mock.calls[0][1].result).toBe("do_not_call");

    const b = harness();
    await ready(b);
    await toolCall(b, "book_meeting", { option: "A", email: "dana@acme.com" }, "f1");
    await toolCall(b, "end_call", { result: "no_decision" }, "f2");
    b.fire(GOODBYE_GRACE_MS);
    await new Promise((r) => setTimeout(r, 0));
    expect((b.deps.finalize as any).mock.calls[0][1]).toMatchObject({ result: "booked", meetingId: 501 });

    // Confirmed from the email while still on the call (2026-10-06): that is the booking.
    const c = harness();
    await ready(c);
    (c.deps.book as any).mockResolvedValueOnce({ ok: false, meetingId: 501, reason: "already_confirmed" });
    const out = await toolCall(c, "book_meeting", { option: "B", email: "dana@acme.com" }, "f1");
    expect(out.error).toContain("already confirmed a time from the email");
    await toolCall(c, "end_call", { result: "no_decision" }, "f2");
    c.fire(GOODBYE_GRACE_MS);
    await new Promise((r) => setTimeout(r, 0));
    expect((c.deps.finalize as any).mock.calls[0][1]).toMatchObject({ result: "booked", meetingId: 501 });
  });

  it("an unknown end_call result is recorded as no decision", async () => {
    const h = harness();
    await ready(h);
    await toolCall(h, "end_call", { result: "hostile_takeover" });
    h.fire(GOODBYE_GRACE_MS);
    await new Promise((r) => setTimeout(r, 0));
    expect((h.deps.finalize as any).mock.calls[0][1].result).toBe("no_decision");
  });

  it("the 30-minute cap hangs up", async () => {
    const h = harness();
    await ready(h);
    h.fire(MAX_CALL_MS);
    await new Promise((r) => setTimeout(r, 0));
    expect(h.deps.hangup).toHaveBeenCalledTimes(1);
    expect((h.deps.finalize as any).mock.calls[0][1].note).toContain("30-minute safety cap");
  });

  it("if xAI drops, the call ends rather than leaving the person in silence", async () => {
    const h = harness();
    await ready(h);
    h.s.onXaiClosed();
    await new Promise((r) => setTimeout(r, 0));
    expect(h.deps.hangup).toHaveBeenCalledTimes(1);
    expect(h.plivo.close).toHaveBeenCalled();
    expect(h.deps.finalize).toHaveBeenCalledTimes(1);
  });

  it("when the person hangs up, xAI is closed (it bills by the minute) and the call is recorded once", async () => {
    const h = harness();
    await ready(h);
    await h.fromXai({ type: "response.output_audio_transcript.done", transcript: "Hi, this is Ava." });
    await h.fromXai({ type: "conversation.item.input_audio_transcription.completed", transcript: "Not now, thanks." });
    await h.s.finish();
    await h.s.finish();
    expect(h.xai.close).toHaveBeenCalled();
    expect(h.deps.finalize).toHaveBeenCalledTimes(1);
    expect((h.deps.finalize as any).mock.calls[0][1].transcript).toEqual(["Agent: Hi, this is Ava.", "Person: Not now, thanks."]);
    expect(h.timers.every((t) => t.cleared)).toBe(true);
  });

  it("a call that never connected is recorded as not answered", async () => {
    const h = harness();
    await h.s.finish();
    expect((h.deps.finalize as any).mock.calls[0][1].answered).toBe(false);
  });
});

describe("a caller leaves a message (2026-12-29)", () => {
  const inbound = () => harness(ctx({ direction: "inbound", otherNumber: "+14155550100" }));

  it("is saved at once, under the name their number matched, and is what the call came to", async () => {
    const h = inbound();
    await ready(h);
    expect(await toolCall(h, "take_message", { about: "The invoice is wrong", urgent: false })).toEqual({ ok: true });
    expect(h.deps.takeMessage).toHaveBeenCalledWith(expect.anything(), { name: "Dana Lee", number: "+14155550100", about: "The invoice is wrong", bestTime: null, urgent: false });
    await toolCall(h, "end_call", { result: "no_decision" }, "fc2");
    h.s.hangupNow();
    expect((h.deps.finalize as any).mock.calls[0][1].result).toBe("message_taken");
  });

  it("does not hide a booking or a do-not-call request on the same call", async () => {
    const h = inbound();
    await ready(h);
    await toolCall(h, "mark_do_not_call", {});
    await toolCall(h, "take_message", { about: "Close my account", urgent: true }, "fc2");
    h.s.hangupNow();
    expect((h.deps.finalize as any).mock.calls[0][1].result).toBe("do_not_call");
  });

  it("the agent is not told it was saved when it was not", async () => {
    const h = harness(ctx({ direction: "inbound" }), { takeMessage: vi.fn(async () => { throw new Error("db"); }) });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await ready(h);
    expect((await toolCall(h, "take_message", { about: "x", urgent: false })).ok).toBe(false);
  });
});

describe("putting them through to a person (2026-12-29)", () => {
  const withPhone = (over: Partial<SessionDeps> = {}) => harness(ctx({ direction: "inbound", transferTo: "+17035550123" }), over);

  it("lets 'one moment' finish, keeps what was said, then closes the audio without hanging up", async () => {
    const h = withPhone();
    await ready(h);
    await h.fromXai({ type: "response.output_audio_transcript.done", transcript: "One moment, I'll try to put you through." });
    expect(await toolCall(h, "transfer_to_person", { reason: "Dana Lee, site is down" })).toEqual({ ok: true });
    expect(h.deps.requestTransfer).toHaveBeenCalledWith(expect.anything(), "Dana Lee, site is down");
    expect(h.plivoOut).toContainEqual({ event: "checkpoint", streamId: "st-1", name: "handover" });
    expect(h.plivo.close).not.toHaveBeenCalled();
    clock.t += 42_000;
    h.fromPlivo({ event: "playedStream", name: "handover" });
    await vi.waitFor(() => expect(h.plivo.close).toHaveBeenCalledTimes(1));
    expect(h.deps.handOver).toHaveBeenCalledWith(expect.anything(), {
      transcript: ["Agent: One moment, I'll try to put you through.", "[Putting them through to a person: Dana Lee, site is down]"],
      result: null, meetingId: null, agentMs: 42_000,
    });
    expect((h.deps.handOver as any).mock.invocationCallOrder[0]).toBeLessThan(h.plivo.close.mock.invocationCallOrder[0]);
    expect(h.xai.close).toHaveBeenCalled();
    expect(h.deps.hangup).not.toHaveBeenCalled();
    // Both sockets closing afterwards is not the end of the call.
    h.s.onXaiClosed();
    await h.s.finish();
    expect(h.deps.finalize).not.toHaveBeenCalled();
    expect(h.deps.hangup).not.toHaveBeenCalled();
  });

  it("does not wait for ever on the checkpoint", async () => {
    const h = withPhone();
    await ready(h);
    await toolCall(h, "transfer_to_person", { reason: "x" });
    h.fire(GOODBYE_GRACE_MS);
    await vi.waitFor(() => expect(h.plivo.close).toHaveBeenCalled());
    expect(h.deps.handOver).toHaveBeenCalledTimes(1);
  });

  it("the caller hanging up first ends the call like any other", async () => {
    const h = withPhone();
    await ready(h);
    await toolCall(h, "transfer_to_person", { reason: "x" });
    await h.s.finish();
    expect(h.deps.finalize).toHaveBeenCalledTimes(1);
    h.fire(GOODBYE_GRACE_MS);
    expect(h.deps.handOver).not.toHaveBeenCalled();
  });

  it("with no phone set, or a second try, the agent is told to take a message and stays on", async () => {
    for (const h of [harness(ctx({ direction: "inbound" })), withPhone({ requestTransfer: vi.fn(async () => false) })]) {
      await ready(h);
      const out = await toolCall(h, "transfer_to_person", { reason: "x" });
      expect(out.ok).toBe(false);
      expect(out.error).toContain("take a message");
      expect(h.plivoOut.some((m) => m.event === "checkpoint")).toBe(false);
      expect(types(h.xaiOut).filter((t) => t === "response.create")).toHaveLength(2); // the greeting, then carrying on
    }
  });

  it("a call moves on even when what was said could not be saved", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const h = withPhone({ handOver: vi.fn(async () => { throw new Error("db"); }) });
    await ready(h);
    await toolCall(h, "transfer_to_person", { reason: "x" });
    h.fire(GOODBYE_GRACE_MS);
    await vi.waitFor(() => expect(h.plivo.close).toHaveBeenCalled());
  });

  it("back on the line after nobody picked up, the agent speaks first, even on a call we placed", async () => {
    const h = harness(ctx({ direction: "outbound", resumed: true }));
    await ready(h);
    expect(types(h.xaiOut)).toContain("response.create");
  });
});
