/**
 * voiceRelay.ts — one live Plivo call, relayed to xAI's voice agent.
 *
 * Plivo streams the caller's audio to Velocity over a WebSocket (G.711 μ-law,
 * 8 kHz); Velocity streams it to wss://api.x.ai/v1/realtime with the same
 * format, and streams the agent's audio back. Base64 passes through both ways
 * untouched (xAI's own phone-relay example does the same). Velocity sits in
 * the middle so it can run the agent's tools: offer real times from the
 * owner's calendar, book the meeting, honour "don't call me again", and hang
 * up (owner ask 2026-10-04: AI calls that book meetings).
 *
 * CallSession is socket-agnostic (tests drive it with fakes); startRelay
 * wires it to the real sockets.
 */
import WebSocket from "ws";
import { and, eq, inArray, isNull } from "drizzle-orm";
import {
  contacts,
  leads,
  meetings,
  notifications,
  prospects,
  users,
  voiceAgents,
  voiceCallRequests,
  voiceCalls,
  workspaceSettings,
  workspaces,
} from "../../drizzle/schema";
import { getDb } from "../db";
import { tryDecryptSecret } from "../_core/crypto";
import { linkedKey } from "./keyShares";
import { activeOwnerOrNull, workspaceNotifyUserId } from "../_core/activeMembers";
import { timezoneForRegion } from "@shared/callingHours";
import { formatPhone } from "@shared/phoneFormat";
import { printableName } from "@shared/fieldHygiene";
import { buildBrandContext } from "./brandContext";
import { researchContextFor } from "./research/context";
import { refFromRelated, researchUseFor } from "./research/recipient";
import { INVITE_OVERRIDES } from "@shared/meetingInviteRefusal";
import { configuredProposalOwner, openSlotsForOwner, sendMeetingInvite } from "./meetingScheduler";
import { getWorkspaceTimezone } from "./workspaceTimezone";
import { bookableCalendarFor } from "./bookableCalendar";
import { logCallActivity, matchCallerToRecord } from "./voiceCrmLink";
import { summarizeCall, transcriptFields } from "./callInsights";
import { callerIsCustomer, fileCallMessage, messageFromArgs, saveCallMessage, storedMessage, type CallMessage } from "./callMessage";
import { MAX_CALL_MS } from "./voiceGuards";
import { buildCallInstructions, callTools, CALL_RESULTS, knowledgeToolResult, plausibleEmail, spokenTime, VOICE_REASONING, type CallResult } from "./voiceCallScript";
import { callCreds, voiceKeyVia } from "./lentVoiceAgents";
import { hangupCall, transferCall } from "./plivo";
import { handoverFor, moveTransfer, requestTransfer, transferUrl } from "./callTransfer";
import { hasKnowledge, searchKnowledge } from "./knowledgeSearch";
import { buildPersonHistory, personIdForRecord } from "./personHistory";
import { suppressNumber } from "../routers/aiCalls";

const XAI_REALTIME = "wss://api.x.ai/v1/realtime";
export const DEFAULT_CALL_MODEL = "grok-voice-think-fast-2.0";
/** Plivo caps a WebSocket message at 64 KB and recommends ≤16 KB of base64. Multiple of 4: valid base64 per piece. */
const PLAY_CHUNK = 16000;
/** Outbound: if the person says nothing this long after they picked up, the agent greets them (owner ask 2026-12-30: "far quicker"; was 2 s). */
export const SILENT_PICKUP_MS = 800;
/** Opening the line can use all of that up: still listen this long first, so the agent does not talk over their "hello". */
export const HELLO_GRACE_MS = 400;
/** They spoke, stopped, and no reply has begun by now: greet them. */
export const REPLY_OVERDUE_MS = 1000;
/** Something is heard and never stops (a TV, a street): the agent speaks by now whatever happens. */
export const OPENING_MAX_MS = 4000;
/** An agent made ready for a call nobody answers is let go after this long (Plivo rings for 30 s). */
const READY_MAX_MS = 90_000;
/**
 * After end_call the call ends when the goodbye has finished playing. Plivo
 * says when that is; if it never does, the call ends this long after the last
 * of the audio sent should have been heard. It was a flat 8 s from end_call,
 * and audio arrives faster than it plays: on call 34 (2027-01-02) a 17-second
 * goodbye after a booking was cut off half way.
 */
export const GOODBYE_GRACE_MS = 2500;
/** They spoke after the goodbye began, and it has gone quiet since: end the call. */
export const QUIET_AFTER_GOODBYE_MS = 6000;
/** The same, while they are talking or an answer is on its way. */
export const STUCK_AFTER_GOODBYE_MS = 30_000;
/** G.711 μ-law at 8 kHz: eight bytes are one millisecond of sound. */
const BYTES_PER_MS = 8;
/** Caller audio buffered while the xAI session is configured (~5 s of 20 ms chunks). */
const MAX_BUFFERED_CHUNKS = 250;

export type Sock = { send(data: string): void; close(): void };

export type CallContext = {
  workspaceId: number;
  callRowId: number;
  direction: "outbound" | "inbound";
  agentName: string;
  voice: string;
  model: string;
  /** The agent's language hint (Settings), e.g. "es-MX"; null lets xAI work it out. */
  languageHint: string | null;
  apiKey: string;
  instructions: string;
  tools: Record<string, unknown>[];
  canBook: boolean;
  ownerUserId: number | null;
  ownerName: string | null;
  companyName: string;
  /** The other party's number: who was called, or who called. */
  otherNumber: string | null;
  prospectId: number | null;
  personName: string | null;
  personCompany: string | null;
  emailOnFile: string | null;
  personTz: string;
  requestId: number | null;
  plivoCallUuid: string | null;
  /** A test call (2026-10-05): nothing is written to anyone's record or the do-not-call list. */
  isTest: boolean;
  /** The phone to put them through to, when that can be offered now (callTransfer.ts). */
  transferTo: string | null;
  /** Back on the line after nobody took the call. */
  resumed: boolean;
};

/** What the session needs from the outside world. Real implementations below; tests pass fakes. */
export type SessionDeps = {
  findTimes(ctx: CallContext): Promise<{ option: string; iso: string; spoken: string }[]>;
  book(ctx: CallContext, iso: string, email: string, meetingId: number | null): Promise<{ ok: boolean; meetingId: number | null; reason?: string }>;
  doNotCall(ctx: CallContext): Promise<void>;
  searchKnowledge(ctx: CallContext, query: string): Promise<{ title: string; page: number | null; content: string }[]>;
  takeMessage(ctx: CallContext, message: CallMessage): Promise<void>;
  /** Ask for the caller to be put through. False when it cannot be done. */
  requestTransfer(ctx: CallContext, reason: string): Promise<boolean>;
  /** The agent's part is over and a person's phone is about to ring: keep what was said. */
  handOver(ctx: CallContext, f: { transcript: string[]; result: CallResult | null; meetingId: number | null; agentMs: number }): Promise<void>;
  hangup(ctx: CallContext): Promise<void>;
  finalize(ctx: CallContext, f: { transcript: string[]; result: CallResult | null; note: string | null; meetingId: number | null; answered: boolean; timing?: string | null; agentMs?: number }): Promise<void>;
  setTimeout(fn: () => void, ms: number): unknown;
  now(): number;
  clearTimeout(t: unknown): void;
};

const BOOK_FAIL: Record<string, string> = {
  time_taken: "That time was just taken. Apologise and offer one of the other times.",
  all_times_taken: "Those times were just taken. Apologise and say the team will email new times.",
  days_full: "That day just filled up. Offer one of the other times.",
  outside_window: "That time can no longer be booked. Offer one of the other times.",
  time_in_past: "That time has passed. Offer one of the other times.",
  already_invited: "They already have a meeting invite on the way from us. Tell them to look out for it.",
  no_attendee_email: "No email address to send the invite to. Ask for one and spell it back.",
  invalid_address: "Email to that address does not arrive. Ask for a different one and spell it back.",
  no_calendar_connected: "The calendar is not connected, so you cannot book. Say the team will email times.",
  provider_error: "The calendar did not respond. Apologise and say the team will email the invite shortly.",
  // The confirmation email (2026-10-06: phone bookings wait for it too).
  no_mailbox: "There is no mailbox to send the confirmation from. Apologise and say the team will email the invite shortly.",
  suppressed: "That address has unsubscribed from our emails. Ask whether there is another address, or say the team will follow up.",
  send_limit: "The confirmation email cannot go out right now. Apologise and say the team will email it shortly.",
  send_failed: "The confirmation email did not send. Apologise and say the team will email it shortly.",
  already_confirmed: "They have already confirmed a time from the email. Tell them it is booked.",
};

/**
 * How long the person waited for each reply (owner report 2026-10-06: "long
 * pauses 1-4 seconds"), from the moment they stopped talking to the first of
 * the agent's audio, for the call log. Null with nothing measured.
 */
export function responseTimeSummary(ms: number[]): string | null {
  const v = ms.filter((n) => Number.isFinite(n) && n >= 0).sort((a, b) => a - b);
  if (!v.length) return null;
  const median = v[Math.floor((v.length - 1) / 2)];
  const sec = (n: number) => `${(n / 1000).toFixed(1)} s`;
  return `Response times: typically ${sec(median)}, slowest ${sec(v[v.length - 1])}, over ${v.length} repl${v.length === 1 ? "y" : "ies"}.`;
}

/** "Said hello 1.1 s after they picked up." The first thing a person notices about a call. */
export function helloSummary(ms: number | null): string | null {
  return ms == null || ms < 0 ? null : `Said hello ${(ms / 1000).toFixed(1)} s after they picked up.`;
}

/** What xAI is told about a call before anybody speaks. */
export function sessionUpdate(ctx: CallContext): Record<string, unknown> {
  return {
    type: "session.update",
    session: {
      voice: ctx.voice || "eve",
      instructions: ctx.instructions,
      audio: {
        input: {
          format: { type: "audio/pcmu" },
          // Until 2026-12-29 the form saved a hint that calls through Plivo never sent.
          ...(ctx.languageHint ? { transcription: { language_hint: ctx.languageHint } } : {}),
        },
        output: { format: { type: "audio/pcmu" } },
      },
      turn_detection: { type: "server_vad" },
      reasoning: VOICE_REASONING,
      tools: ctx.tools,
    },
  };
}

export class CallSession {
  private streamId: string | null = null;
  private ready = false;
  private buffered: string[] = [];
  private transcript: string[] = [];
  private result: CallResult | null = null;
  private note: string | null = null;
  private meetingId: number | null = null;
  private options: { option: string; iso: string; spoken: string }[] | null = null;
  private speechSeen = false;
  /** The agent has started its first reply, so the opening is settled. */
  private opened = false;
  private answered = false;
  private finished = false;
  private ending = false;
  /** When the last of the agent's audio sent so far will have been heard. */
  private heardBy = 0;
  /** The goodbye Plivo is asked to report on. A number, so an earlier one's report does not end the call. */
  private goodbyes = 0;
  /** They spoke after end_call: the call carries on, and ends once it goes quiet. */
  private reopened = false;
  private quietTimer: unknown = null;
  private inflight = 0;
  private responseDone = false;
  private outputsSent = false;
  private timers: unknown[] = [];
  /** When the person stopped talking, until the agent's voice starts: how long they waited. */
  private waitingSince: number | null = null;
  private latencies: number[] = [];
  /** Pick-up to the agent's first sound, on a call we placed. */
  private helloMs: number | null = null;
  private startedAt: number;

  /** `pickedUpAt`: when their line opened, which is before the agent was ready. */
  constructor(private ctx: CallContext, private plivo: Sock, private xai: Sock, private deps: SessionDeps, private pickedUpAt: number = deps.now()) {
    this.startedAt = deps.now();
    this.timers.push(deps.setTimeout(() => this.hangupNow("Call ended by the 30-minute safety cap."), MAX_CALL_MS));
  }

  onPlivoMessage(raw: string): void {
    let m: any;
    try { m = JSON.parse(raw); } catch { return; }
    // Any of the caller's audio proves they are on the line, not only "start".
    if (m?.event === "start" || m?.event === "media") {
      this.answered = true;
      this.streamId ??= m.start?.streamId ?? m.streamId ?? null;
    }
    switch (m?.event) {
      case "media": {
        if (m.media?.track && m.media.track !== "inbound") return;
        const audio = m.media?.payload;
        if (typeof audio !== "string" || !audio) return;
        if (this.ready) this.xai.send(JSON.stringify({ type: "input_audio_buffer.append", audio }));
        else if (this.buffered.length < MAX_BUFFERED_CHUNKS) this.buffered.push(audio);
        return;
      }
      case "playedStream":
        if (this.ending && m.name === this.goodbyeName()) this.hangupNow();
        if (m.name === "handover") void this.handOverNow();
        return;
      default:
        return;
    }
  }

  async onXaiMessage(raw: string): Promise<void> {
    let e: any;
    try { e = JSON.parse(raw); } catch { return; }
    switch (e?.type) {
      case "session.updated": {
        if (this.ready) return;
        this.ready = true;
        for (const audio of this.buffered) this.xai.send(JSON.stringify({ type: "input_audio_buffer.append", audio }));
        this.buffered = [];
        // Back after nobody took the call: they are waiting to hear what happened.
        if (this.ctx.direction === "inbound" || this.ctx.resumed) {
          this.xai.send(JSON.stringify({ type: "response.create" }));
        } else {
          // Outbound: let the person say "hello" first; greet them if they don't.
          const waited = this.deps.now() - this.pickedUpAt;
          this.timers.push(this.deps.setTimeout(() => { if (!this.speechSeen) this.greet(); }, Math.max(HELLO_GRACE_MS, SILENT_PICKUP_MS - waited)));
          this.timers.push(this.deps.setTimeout(() => this.greet(), Math.max(HELLO_GRACE_MS, OPENING_MAX_MS - waited)));
        }
        return;
      }
      case "input_audio_buffer.speech_stopped":
        this.waitingSince = this.deps.now();
        this.endWhenQuiet(STUCK_AFTER_GOODBYE_MS);
        // Only until the agent has spoken once; greet() does nothing after that.
        if (this.ready && !this.opened) this.timers.push(this.deps.setTimeout(() => this.greet(), REPLY_OVERDUE_MS));
        return;
      case "input_audio_buffer.speech_started":
        this.speechSeen = true;
        // Barge-in: stop whatever the agent was saying.
        if (this.streamId) this.plivo.send(JSON.stringify({ event: "clearAudio", streamId: this.streamId }));
        this.heardBy = this.deps.now();
        this.reopen();
        return;
      case "response.output_audio.delta":
      case "response.audio.delta": {
        if (this.helloMs == null && this.ctx.direction === "outbound" && !this.ctx.resumed) this.helloMs = this.deps.now() - this.pickedUpAt;
        if (this.waitingSince != null) {
          this.latencies.push(this.deps.now() - this.waitingSince);
          this.waitingSince = null;
        }
        const delta = typeof e.delta === "string" ? e.delta : "";
        this.heardBy = Math.max(this.heardBy, this.deps.now()) + Buffer.byteLength(delta, "base64") / BYTES_PER_MS;
        for (let i = 0; i < delta.length; i += PLAY_CHUNK) {
          this.plivo.send(JSON.stringify({
            event: "playAudio",
            media: { contentType: "audio/x-mulaw", sampleRate: 8000, payload: delta.slice(i, i + PLAY_CHUNK) },
          }));
        }
        return;
      }
      case "response.output_audio_transcript.done":
        if (typeof e.transcript === "string" && e.transcript.trim()) this.transcript.push(`Agent: ${e.transcript.trim()}`);
        return;
      case "conversation.item.input_audio_transcription.completed":
        if (typeof e.transcript === "string" && e.transcript.trim()) {
          this.transcript.push(`${this.ctx.direction === "outbound" ? "Person" : "Caller"}: ${e.transcript.trim()}`);
        }
        return;
      case "response.created":
        this.opened = true;
        this.responseDone = false;
        this.endWhenQuiet(STUCK_AFTER_GOODBYE_MS);
        return;
      case "response.done":
        this.responseDone = true;
        this.endWhenQuiet(this.stillPlayingMs() + QUIET_AFTER_GOODBYE_MS);
        this.maybeContinue();
        return;
      case "response.function_call_arguments.done":
        await this.runTool(String(e.name ?? ""), String(e.call_id ?? ""), String(e.arguments ?? "{}"));
        return;
      case "error":
        console.error("[VoiceRelay] xAI error:", JSON.stringify(e).slice(0, 400));
        if (e.error?.type === "max_duration") this.hangupNow("The voice session reached its maximum length.");
        return;
      default:
        return;
    }
  }

  /** Speak first on a call we placed, once. */
  private greet(): void {
    if (this.opened || this.finished) return;
    this.opened = true;
    this.xai.send(JSON.stringify({ type: "response.create" }));
  }

  private goodbyeName(): string {
    return this.goodbyes > 1 ? `goodbye-${this.goodbyes}` : "goodbye";
  }

  /** How much of what the agent has said is still to be heard. */
  private stillPlayingMs(): number {
    return Math.max(0, this.heardBy - this.deps.now());
  }

  /**
   * They spoke while the agent was saying goodbye ("actually, could we make
   * it Tuesday?"). Hanging up then cut them off mid-sentence, so the agent
   * hears them out; end_call again, or quiet, ends it. Not for a voicemail,
   * whose greeting would keep the agent on the line.
   */
  private reopen(): void {
    if (this.goodbyes === 0 || this.result === "voicemail") return;
    this.ending = false;
    this.reopened = true;
    this.endWhenQuiet(STUCK_AFTER_GOODBYE_MS);
  }

  /** Once they have spoken after the goodbye, every sound puts this off; silence lets it run. */
  private endWhenQuiet(ms: number): void {
    if (!this.reopened || this.ending || this.finished) return;
    if (this.quietTimer != null) this.deps.clearTimeout(this.quietTimer);
    this.quietTimer = this.deps.setTimeout(() => {
      if (this.ending) return;
      if (this.inflight > 0) this.endWhenQuiet(QUIET_AFTER_GOODBYE_MS);
      else this.hangupNow();
    }, ms);
    this.timers.push(this.quietTimer);
  }

  private async runTool(name: string, callId: string, argsJson: string): Promise<void> {
    if (!callId) return;
    let args: any = {};
    try { args = JSON.parse(argsJson || "{}"); } catch { args = {}; }
    this.inflight++;
    let output: unknown;
    try {
      output = await this.tool(name, args);
    } catch (err) {
      console.error(`[VoiceRelay] tool ${name} failed:`, err);
      output = { ok: false, error: "Something went wrong. Apologise and say the team will follow up." };
    }
    this.xai.send(JSON.stringify({ type: "conversation.item.create", item: { type: "function_call_output", call_id: callId, output: JSON.stringify(output) } }));
    this.outputsSent = true;
    this.inflight--;
    this.maybeContinue();
  }

  /** All tool outputs of a response are in: let the agent carry on (one response.create). */
  private maybeContinue(): void {
    if (this.inflight > 0 || !this.responseDone || !this.outputsSent) return;
    this.outputsSent = false;
    this.responseDone = false;
    if (!this.ending && !this.finished) this.xai.send(JSON.stringify({ type: "response.create" }));
  }

  private async tool(name: string, args: any): Promise<unknown> {
    switch (name) {
      case "find_meeting_times": {
        if (!this.ctx.canBook) return { options: [], note: "You cannot book on this call." };
        this.options ??= await this.deps.findTimes(this.ctx);
        if (!this.options.length) return { options: [], note: "No open times in the next two weeks. Say the team will email some times." };
        return { options: this.options.map((o) => ({ option: o.option, time: o.spoken })) };
      }
      case "book_meeting": {
        if (!this.ctx.canBook) return { ok: false, error: "You cannot book on this call." };
        this.options ??= await this.deps.findTimes(this.ctx);
        const pick = this.options.find((o) => o.option.toUpperCase() === String(args.option ?? "").trim().toUpperCase());
        if (!pick) return { ok: false, error: "That is not one of the offered options. Call find_meeting_times and offer those times." };
        const email = plausibleEmail(args.email);
        if (!email) return { ok: false, error: "That email address is not complete. Ask them to spell it, and read it back." };
        const r = await this.deps.book(this.ctx, pick.iso, email, this.meetingId);
        if (r.meetingId) this.meetingId = r.meetingId;
        if (r.reason === "already_confirmed") {
          // They confirmed the first link while still on the call: that is the booking.
          this.result = "booked";
          return { ok: false, error: BOOK_FAIL.already_confirmed };
        }
        if (!r.ok) {
          if (r.reason === "time_taken" || r.reason === "days_full") this.options = this.options.filter((o) => o !== pick);
          return { ok: false, error: BOOK_FAIL[r.reason ?? ""] ?? BOOK_FAIL.provider_error };
        }
        this.result = "booked";
        // Not on the calendar yet: they confirm it from the email (2026-10-06).
        this.transcript.push(`[Agreed: ${pick.spoken}; a link to confirm it was emailed to ${email}]`);
        return { ok: true, agreed: pick.spoken, confirmation_sent_to: email, say: "I've emailed you a link to confirm that time. Once you press Confirm, the calendar invite follows." };
      }
      case "search_knowledge": {
        const q = String(args.query ?? "").trim().slice(0, 300);
        // Short: the agent reads these mid-conversation.
        return knowledgeToolResult(q, q ? await this.deps.searchKnowledge(this.ctx, q) : []);
      }
      case "take_message": {
        const m = messageFromArgs(args, this.ctx.otherNumber);
        if ("error" in m) return { ok: false, error: m.error };
        // They are matched from their number and need not say it again.
        m.message.name ??= this.ctx.personName;
        await this.deps.takeMessage(this.ctx, m.message);
        if (this.result !== "booked" && this.result !== "do_not_call") this.result = "message_taken";
        this.transcript.push(`[Message taken: ${m.message.about}]`);
        return { ok: true };
      }
      case "transfer_to_person": {
        const reason = String(args.reason ?? "").trim().slice(0, 280);
        if (!this.ctx.transferTo || !(await this.deps.requestTransfer(this.ctx, reason))) {
          return { ok: false, error: "Nobody can take the call right now. Say so, and offer to take a message." };
        }
        this.transcript.push(`[Putting them through to a person${reason ? `: ${reason}` : ""}]`);
        this.ending = true;
        // As with end_call: let "one moment" finish playing first.
        if (this.streamId) this.plivo.send(JSON.stringify({ event: "checkpoint", streamId: this.streamId, name: "handover" }));
        this.timers.push(this.deps.setTimeout(() => { void this.handOverNow(); }, this.stillPlayingMs() + GOODBYE_GRACE_MS));
        return { ok: true };
      }
      case "mark_do_not_call":
        await this.deps.doNotCall(this.ctx);
        this.result = "do_not_call";
        this.transcript.push("[Asked not to be called again: number added to the do-not-call list]");
        return { ok: true };
      case "end_call": {
        const r = String(args.result ?? "");
        // A booking, a do-not-call request or a message outranks whatever the agent says at the end.
        if (this.result !== "booked" && this.result !== "do_not_call" && this.result !== "message_taken") {
          this.result = (CALL_RESULTS as readonly string[]).includes(r) ? (r as CallResult) : "no_decision";
        }
        if (typeof args.note === "string" && args.note.trim()) this.note = args.note.trim().slice(0, 500);
        this.ending = true;
        // Hang up once the goodbye has played (Plivo answers a checkpoint when
        // everything before it has played), or a little after it should have.
        const nth = ++this.goodbyes;
        if (this.streamId) this.plivo.send(JSON.stringify({ event: "checkpoint", streamId: this.streamId, name: this.goodbyeName() }));
        this.timers.push(this.deps.setTimeout(() => { if (this.ending && this.goodbyes === nth) this.hangupNow(); }, this.stillPlayingMs() + GOODBYE_GRACE_MS));
        return { ok: true };
      }
      default:
        return { ok: false, error: `Unknown tool ${name}` };
    }
  }

  /**
   * The agent leaves; the call goes on. What was said is kept first, then the
   * audio closes, which is what makes Plivo ask Velocity where to go next.
   * Nothing is finalized: that happens when the whole call is over.
   */
  async handOverNow(): Promise<void> {
    if (this.finished) return;
    this.finished = true;
    for (const t of this.timers) this.deps.clearTimeout(t);
    try { this.xai.close(); } catch { /* noop */ }
    try {
      await this.deps.handOver(this.ctx, { transcript: this.transcript, result: this.result, meetingId: this.meetingId, agentMs: this.deps.now() - this.startedAt });
    } catch (e) {
      console.error("[VoiceRelay] handover not recorded:", e);
    }
    try { this.plivo.close(); } catch { /* noop */ }
  }

  /** Plivo recognised an answering machine: leave no message. */
  voicemail(): void {
    if (this.finished) return;
    this.result = "voicemail";
    this.hangupNow();
  }

  /** End the call in Plivo; the stream closing then finishes the session. */
  hangupNow(note?: string): void {
    if (this.finished) return;
    if (note) this.note = this.note ? `${this.note} ${note}` : note;
    void this.deps.hangup(this.ctx).catch(() => {});
    try { this.plivo.close(); } catch { /* noop */ }
    void this.finish();
  }

  /** The Plivo stream closed (call over) or xAI went away: finish once. */
  async finish(): Promise<void> {
    if (this.finished) return;
    this.finished = true;
    for (const t of this.timers) this.deps.clearTimeout(t);
    try { this.xai.close(); } catch { /* noop */ }
    await this.deps.finalize(this.ctx, {
      transcript: this.transcript,
      result: this.result,
      note: this.note,
      meetingId: this.meetingId,
      answered: this.answered,
      timing: [helloSummary(this.helloMs), responseTimeSummary(this.latencies)].filter(Boolean).join(" ") || null,
      agentMs: this.deps.now() - this.startedAt,
    });
  }

  /** xAI dropped mid-call: the agent is gone, so the call ends rather than leaving the person in silence. */
  onXaiClosed(): void {
    if (!this.finished) this.hangupNow("The voice agent disconnected.");
  }
}

/* ── context ──────────────────────────────────────────────────────────── */

export async function loadCallContext(callRowId: number): Promise<CallContext | null> {
  const db = await getDb();
  if (!db) return null;
  const [row] = await db.select().from(voiceCalls).where(eq(voiceCalls.id, callRowId)).limit(1);
  if (!row) return null;
  const wsId = row.workspaceId;
  const [agent] = await db.select().from(voiceAgents).where(and(eq(voiceAgents.id, row.agentId), eq(voiceAgents.workspaceId, wsId))).limit(1);
  if (!agent) return null;
  const [settings] = await db.select({ enc: workspaceSettings.xaiApiKeyEnc }).from(workspaceSettings).where(eq(workspaceSettings.workspaceId, wsId)).limit(1);
  // A borrowed agent speaks with its lender's key; any other with the workspace's
  // own, or one another workspace lends it (services/keyShares).
  const apiKey = (await voiceKeyVia(row.viaWorkspaceId)) || tryDecryptSecret(settings?.enc) || (await linkedKey(wsId, "xai"));
  if (!apiKey) return null;
  const [ws] = await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, wsId)).limit(1);
  const companyName = ws?.name?.trim() || "our company";
  const wsTz = await getWorkspaceTimezone(wsId);
  const direction = row.direction;

  let request: typeof voiceCallRequests.$inferSelect | null = null;
  if (row.requestId) {
    [request] = await db.select().from(voiceCallRequests).where(and(eq(voiceCallRequests.id, row.requestId), eq(voiceCallRequests.workspaceId, wsId))).limit(1);
  }

  // Who the meeting is with: the request's owner (outbound), else the
  // agent's member, else the workspace's proposal owner. Only a member who
  // still works here: the agent says this name out loud and books on this
  // calendar, so a leaver falls through to the next candidate.
  let ownerUserId: number | null = null;
  for (const cand of [request?.ownerUserId, agent.ownerUserId, await configuredProposalOwner(wsId)]) {
    ownerUserId = await activeOwnerOrNull(wsId, cand ?? null);
    if (ownerUserId) break;
  }
  let ownerName: string | null = null;
  let canBook = false;
  if (ownerUserId) {
    const [u] = await db.select({ name: users.name }).from(users).where(eq(users.id, ownerUserId)).limit(1);
    ownerName = u?.name ?? null;
    canBook = !!(await bookableCalendarFor(db, wsId, ownerUserId));
  }

  // The person: from the request (outbound), or matched from the caller's number (inbound).
  let prospectId: number | null = null;
  let person: { name: string | null; title: string | null; company: string | null; email: string | null; tz: string | null } = { name: null, title: null, company: null, email: null, tz: null };
  let historyFor: number | null = null;
  if (row.testedByUserId) {
    // A test call (2026-10-05): the person on the line is the tester, so a
    // booking invites them. Playing a chosen person (2026-10-06), the agent
    // gets that person's name, role, company, research and history, but the
    // email stays the tester's and prospectId stays null: no meeting, note
    // or do-not-call entry ever lands on the real person.
    const [u] = await db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, row.testedByUserId)).limit(1);
    person = { name: u?.name ?? null, title: null, company: null, email: u?.email ?? null, tz: null };
    if (row.testAsProspectId) {
      const [p] = await db.select().from(prospects).where(and(eq(prospects.id, row.testAsProspectId), eq(prospects.workspaceId, wsId))).limit(1);
      if (p) {
        person = { name: `${p.firstName} ${p.lastName}`.trim() || person.name, title: p.title, company: p.company, email: u?.email ?? null, tz: timezoneForRegion(p.state, p.country) };
        historyFor = p.id;
      }
    }
  } else if (request) {
    prospectId = request.prospectId;
    const [p] = await db.select({ title: prospects.title, state: prospects.state, country: prospects.country }).from(prospects)
      .where(and(eq(prospects.id, request.prospectId), eq(prospects.workspaceId, wsId))).limit(1);
    person = { name: request.personName, title: p?.title ?? null, company: request.company, email: request.email, tz: request.timezone };
  } else if (row.relatedType && row.relatedId) {
    if (row.relatedType === "prospect") {
      const [p] = await db.select().from(prospects).where(and(eq(prospects.id, row.relatedId), eq(prospects.workspaceId, wsId))).limit(1);
      if (p) {
        prospectId = p.id;
        person = { name: `${p.firstName} ${p.lastName}`.trim(), title: p.title, company: p.company, email: p.email, tz: timezoneForRegion(p.state, p.country) };
      }
    } else if (row.relatedType === "contact") {
      const [c] = await db.select().from(contacts).where(and(eq(contacts.id, row.relatedId), eq(contacts.workspaceId, wsId))).limit(1);
      if (c) person = { name: `${(c as any).firstName ?? ""} ${(c as any).lastName ?? ""}`.trim() || null, title: (c as any).title ?? null, company: null, email: c.email, tz: null };
    } else if (row.relatedType === "lead") {
      const [l] = await db.select().from(leads).where(and(eq(leads.id, row.relatedId), eq(leads.workspaceId, wsId))).limit(1);
      if (l) person = { name: `${(l as any).firstName ?? ""} ${(l as any).lastName ?? ""}`.trim() || null, title: (l as any).title ?? null, company: (l as any).company ?? null, email: l.email, tz: null };
    }
  }

  // The agent says this name out loud, so never "(unknown)".
  person.name = printableName(person.name) || null;

  // The brand block carries the knowledge base's overview; the search tool
  // reaches the rest. History: what the team already knows about them.
  const brand = await buildBrandContext(wsId).catch(() => "");
  // The person's market (Research phase 3): a short spoken brief, by their record or title.
  const researchUse = await researchUseFor(wsId, "voice", refFromRelated(row.relatedType, row.relatedId));
  const research = (await researchContextFor(wsId, { ...researchUse, prospectTitle: researchUse.prospectTitle ?? person.title ?? null })).block;
  const canSearch = await hasKnowledge(wsId);
  // A call-in matched to a contact or lead still finds the person behind it (2026-10-05).
  const historyPersonId = row.testedByUserId ? historyFor : prospectId ?? (await personIdForRecord(wsId, row.relatedType, row.relatedId));
  const history = historyPersonId ? await buildPersonHistory(wsId, historyPersonId) : null;
  const customer = row.testedByUserId ? false : await callerIsCustomer(wsId, prospectId ? "prospect" : row.relatedType, prospectId ?? row.relatedId);
  // Put through to a person: offered once per call, when somebody can take it.
  const otherNumber = direction === "outbound" ? (request?.toNumber ?? row.toNumber) : row.fromNumber;
  const resumed = row.transferStatus === "failed";
  const handover = row.transferStatus ? null : handoverFor(agent, otherNumber, wsTz);
  const instructions = buildCallInstructions({
    handover,
    resumedFrom: resumed ? row.transcript ?? "" : null,
    direction,
    agentName: agent.name,
    ownerName,
    companyName,
    brand,
    research,
    agentInstructions: agent.instructions,
    callNotes: request?.callNotes ?? null,
    person: person.name || person.company ? { ...person, customer } : null,
    canBook,
    canSearch,
    history,
    discoveryQuestions: Array.isArray(agent.discoveryQuestions) ? (agent.discoveryQuestions as unknown[]).map(String) : null,
  });

  return {
    workspaceId: wsId,
    callRowId,
    direction,
    agentName: agent.name,
    voice: agent.voice,
    model: agent.model || DEFAULT_CALL_MODEL,
    languageHint: agent.languageHint?.trim() || null,
    apiKey,
    instructions,
    tools: callTools(canBook, canSearch, { messages: direction === "inbound" || handover != null || resumed, transfer: handover === "yes" }),
    canBook,
    ownerUserId,
    ownerName,
    companyName,
    otherNumber,
    prospectId,
    personName: person.name,
    personCompany: person.company,
    emailOnFile: person.email,
    personTz: person.tz ?? wsTz,
    requestId: request?.id ?? null,
    plivoCallUuid: row.plivoCallUuid,
    isTest: !!row.testedByUserId,
    transferTo: handover === "yes" ? agent.transferNumber : null,
    resumed,
  };
}

/* ── the real dependencies ────────────────────────────────────────────── */

export const realDeps: SessionDeps = {
  async findTimes(ctx) {
    if (!ctx.ownerUserId) return [];
    const { slots } = await openSlotsForOwner(ctx.workspaceId, ctx.ownerUserId, 3, { soonest: true });
    return slots.map((iso, i) => ({ option: String.fromCharCode(65 + i), iso, spoken: spokenTime(iso, ctx.personTz) }));
  },

  /**
   * One meeting row per call: a proposal with the agreed time, then the same
   * sendMeetingInvite every proposal goes through (calendar check, one live
   * invite per person). The time is emailed to them as a link to confirm
   * (owner ask 2026-10-06: "make phone bookings wait for email confirmation
   * too"): nothing goes on the calendar, and nothing counts, until they press
   * Confirm. A second pick on the same call replaces the first email's link.
   */
  async book(ctx, iso, email, meetingId) {
    const db = await getDb();
    if (!db) return { ok: false, meetingId, reason: "provider_error" };
    let id = meetingId;
    const name = ctx.personName || "there";
    const fields = {
      contactEmail: email,
      proposedTimes: [iso],
      inviteMessage: `Thanks for taking the call. Please confirm the time we agreed: ${spokenTime(iso, ctx.personTz)}.`,
    };
    if (id) {
      const [cur] = await db.select({ scheduledAt: meetings.scheduledAt }).from(meetings)
        .where(and(eq(meetings.id, id), eq(meetings.workspaceId, ctx.workspaceId))).limit(1);
      // They confirmed from the email while still on the call: it is booked.
      if (cur?.scheduledAt) return { ok: false, meetingId: id, reason: "already_confirmed" };
      // A new pick on the same call: back to a proposal, so a fresh link goes out
      // and the first one stops working.
      await db.update(meetings).set({ ...fields, status: "proposed", proposalToken: null, proposalSentAt: null, inviteSent: false } as never)
        .where(and(eq(meetings.id, id), eq(meetings.workspaceId, ctx.workspaceId), isNull(meetings.scheduledAt)));
    } else {
      const ins = await db.insert(meetings).values({
        workspaceId: ctx.workspaceId,
        ownerUserId: ctx.ownerUserId,
        relatedType: ctx.prospectId ? "prospect" : null,
        relatedId: ctx.prospectId,
        contactName: name,
        company: ctx.personCompany,
        // A test call's meeting is real (once confirmed it is on the owner's calendar), so it says it is a test.
        title: `${ctx.isTest ? "[Test] " : ""}${ctx.companyName} <> ${ctx.personCompany || name} intro`.slice(0, 200),
        status: "proposed",
        durationMin: 30,
        source: "ai",
        aiReasoning: `Agreed on an AI phone call (call #${ctx.callRowId}).`,
        ...fields,
      } as never);
      id = Number((ins as any)[0]?.insertId ?? (ins as any)?.insertId ?? 0) || null;
    }
    if (!id) return { ok: false, meetingId: null, reason: "provider_error" };
    // They agreed this time on the call, so an earlier no, or a holiday, is theirs to set aside.
    // And they said where to write, so the address need not be marked valid; a dead one is refused.
    const sent = await sendMeetingInvite(ctx.workspaceId, id, iso, { anyway: INVITE_OVERRIDES, gaveAddress: true });
    return { ok: sent.sent, meetingId: id, reason: sent.reason };
  },

  async doNotCall(ctx) {
    if (ctx.isTest) return; // a test: nobody is added to the do-not-call list
    if (ctx.otherNumber) await suppressNumber(ctx.workspaceId, ctx.otherNumber, "asked_on_call", ctx.prospectId, null);
  },

  async searchKnowledge(ctx, query) {
    return searchKnowledge(ctx.workspaceId, query, 3);
  },

  async takeMessage(ctx, message) {
    await saveCallMessage(ctx.callRowId, message);
  },

  async requestTransfer(ctx, reason) {
    return !!ctx.transferTo && requestTransfer(ctx.callRowId, ctx.transferTo, reason);
  },

  async handOver(ctx, f) {
    // Whatever becomes of the write, make sure the call moves on.
    setTimeout(() => { void nudgeTransfer(ctx.callRowId); }, NUDGE_MS);
    const db = await getDb();
    await db?.update(voiceCalls).set({ transcript: f.transcript.join("\n"), result: f.result, meetingId: f.meetingId, agentSec: Math.max(0, Math.round(f.agentMs / 1000)) })
      .where(eq(voiceCalls.id, ctx.callRowId));
  },

  async hangup(ctx) {
    const db = await getDb();
    const [row] = db ? await db.select({ uuid: voiceCalls.plivoCallUuid, viaWorkspaceId: voiceCalls.viaWorkspaceId }).from(voiceCalls).where(eq(voiceCalls.id, ctx.callRowId)).limit(1) : [];
    const creds = await callCreds({ workspaceId: ctx.workspaceId, viaWorkspaceId: row?.viaWorkspaceId });
    if (creds) await hangupCall(creds, row?.uuid ?? ctx.plivoCallUuid);
  },

  async finalize(ctx, f) {
    await finalizeRelayedCall(ctx, f);
  },

  setTimeout: (fn, ms) => setTimeout(fn, ms),
  now: () => Date.now(),
  clearTimeout: (t) => clearTimeout(t as NodeJS.Timeout),
};

const RESULT_TITLE: Record<string, string> = {
  booked: "meeting agreed, link to confirm emailed",
  not_interested: "not interested",
  call_back: "asked for a call back",
  wrong_person: "wrong person",
  do_not_call: "asked not to be called again",
  no_decision: "no decision",
  answered: "questions answered",
  message_taken: "message taken",
  voicemail: "reached voicemail, no message left",
  transferred: "put through to a person",
  transfer_missed: "asked for a person, nobody picked up",
};

/** Plivo asks for the next step as soon as the audio closes; give it this long before moving the call ourselves. */
const NUDGE_MS = 5000;

/** Write what happened onto the call row, the request, the timeline, and tell the owner. */
export async function finalizeRelayedCall(
  ctx: CallContext,
  f: { transcript: string[]; result: CallResult | null; note: string | null; meetingId: number | null; answered: boolean; timing?: string | null; agentMs?: number; handover?: "taken" | "missed" },
): Promise<void> {
  const db = await getDb();
  if (!db) return;
  const [row] = await db.select().from(voiceCalls).where(eq(voiceCalls.id, ctx.callRowId)).limit(1);
  if (!row) return;
  const ended = new Date();
  const started = row.startedAt ? new Date(row.startedAt).getTime() : ended.getTime();
  // Before anybody was rung, then after: one call, one transcript.
  const lines = row.transferStatus && row.transcript ? [row.transcript, ...f.transcript] : f.transcript;
  // What was settled before the handover stands: a booking is not undone by a chat with a person.
  const settled = ["booked", "do_not_call", "message_taken"].includes(row.result ?? "") && f.result !== "booked" && f.result !== "do_not_call";
  let result: string | null = settled ? row.result : f.handover === "taken" ? "transferred" : f.result;
  // They asked for a person, got nobody and left no message: the team still has to ring them.
  const missed = f.handover === "missed" || row.transferStatus === "pending" || row.transferStatus === "failed";
  if (missed && !storedMessage(row.message) && [null, "no_decision", "call_back"].includes(result)) {
    result = "transfer_missed";
    await saveCallMessage(ctx.callRowId, {
      name: ctx.personName, number: ctx.otherNumber, bestTime: null, urgent: true,
      about: `Asked for a person and nobody picked up${row.transferReason ? `: ${row.transferReason}` : ""}`,
    }).catch((e) => console.error("[VoiceRelay] missed handover not saved:", e));
  }
  const outcome = [
    result ? `Result: ${RESULT_TITLE[result] ?? result}` : null,
    f.note,
    f.timing,
    lines.length ? lines.join("\n") : null,
  ].filter(Boolean).join("\n\n") || null;
  // The hangup callback may already have set voicemail/no_answer/busy: keep it.
  const live = ["queued", "ringing", "in_progress"].includes(row.status);
  // The agent recognised a recorded greeting that Plivo had taken for a person.
  const machine = result === "voicemail";
  await db.update(voiceCalls).set({
    ...(machine ? { status: "voicemail" as const } : live ? { status: f.answered ? "completed" as const : "failed" as const } : {}),
    outcome: outcome?.slice(0, 8000) ?? row.outcome,
    ...transcriptFields(f.answered && !machine ? lines : []),
    ...(row.transferStatus === "pending" ? { transferStatus: "abandoned" } : {}),
    ...(row.transferStatus && f.agentMs != null ? { agentSec: (row.agentSec ?? 0) + Math.max(0, Math.round(f.agentMs / 1000)) } : {}),
    result: result ?? row.result,
    meetingId: f.meetingId ?? row.meetingId,
    endedAt: row.endedAt ?? ended,
    durationSec: row.durationSec ?? Math.max(0, Math.round((ended.getTime() - started) / 1000)),
  }).where(eq(voiceCalls.id, ctx.callRowId));
  await finishRequestForCall(ctx.callRowId);

  if (!f.answered || machine) return;
  await logCallActivity(ctx.callRowId, ctx.agentName).catch((e) => console.error("[VoiceRelay] activity log failed:", e));
  // A message has its own notice, with the number and what it is about.
  const messageFiled = await fileCallMessage(ctx.callRowId).catch((e) => { console.error("[VoiceRelay] message not filed:", e); return false; });
  const notifyUserId = messageFiled ? null : ctx.ownerUserId ?? (await workspaceNotifyUserId(ctx.workspaceId));
  if (notifyUserId) {
    const who = ctx.personName || formatPhone(ctx.otherNumber) || "a caller";
    await db.insert(notifications).values({
      workspaceId: ctx.workspaceId,
      userId: notifyUserId,
      kind: "system",
      title: `${ctx.isTest ? "Test call: " : ""}AI call ${ctx.direction === "outbound" ? "to" : "from"} ${who}: ${RESULT_TITLE[result ?? "no_decision"] ?? "finished"}`,
      body: result === "booked"
        ? `${ctx.agentName} agreed a time with ${who} and emailed them a link to confirm it. It goes on your calendar, and counts, once they confirm.`
        : `${ctx.agentName} finished a call with ${who}.${f.note ? ` Note: ${f.note}` : ""}`,
      relatedType: "voice_call",
      relatedId: ctx.callRowId,
    }).catch(() => {});
  }
  // Last, and not waited for: the record above stands whatever the model does.
  void summarizeCall(ctx.callRowId);
}

/**
 * The end of a call that left the agent for a person: they talked and hung
 * up, or the caller gave up while the phone rang. Recorded like any other
 * call, once, whichever of Plivo's requests gets here first.
 */
export async function settleTransfer(callRowId: number, taken: boolean): Promise<void> {
  const to = taken ? "connected" : "abandoned";
  const moved = (await moveTransfer(callRowId, "dialing", to)) || (await moveTransfer(callRowId, "pending", to))
    || (!taken && (await moveTransfer(callRowId, "failed", to)));
  if (!moved) return;
  const ctx = await loadCallContext(callRowId);
  if (!ctx) return;
  await finalizeRelayedCall(ctx, {
    transcript: [taken ? "[A person took the call from here. That part is not transcribed.]" : "[They hung up]"],
    result: null, note: null, meetingId: null, answered: true, handover: taken ? "taken" : "missed",
  });
}

/** Nobody took the call: the agent is going back on, and whoever it was for hears about it now. */
export async function resumeAfterMiss(callRowId: number): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;
  const [row] = await db.select().from(voiceCalls).where(eq(voiceCalls.id, callRowId)).limit(1);
  if (!row) return false;
  const transcript = [row.transcript, "[Nobody picked up]"].filter(Boolean).join("\n");
  // "ringing" lets the audio stream open again (plivoWebhook attachPlivoStream).
  if (!(await moveTransfer(callRowId, "dialing", "failed", { status: "ringing", transcript }))) return false;
  const userId = (await activeOwnerOrNull(row.workspaceId, row.userId)) ?? (await workspaceNotifyUserId(row.workspaceId));
  if (userId) {
    const who = formatPhone(row.direction === "outbound" ? row.toNumber : row.fromNumber) || "A caller";
    await db.insert(notifications).values({
      workspaceId: row.workspaceId,
      userId,
      kind: "system",
      title: `${row.testedByUserId ? "Test call: " : ""}Missed call: ${who} asked for a person`,
      body: `Nobody picked up at ${formatPhone(row.transferTo)}.${row.transferReason ? ` ${row.transferReason}` : ""} The agent is going back to them to take a message.`,
      relatedType: "voice_call",
      relatedId: callRowId,
    }).catch(() => {});
  }
  return true;
}

/** The audio closed but Plivo never asked where to go next: move the call with the REST API. */
export async function nudgeTransfer(callRowId: number): Promise<void> {
  try {
    const db = await getDb();
    const [row] = db ? await db.select().from(voiceCalls).where(eq(voiceCalls.id, callRowId)).limit(1) : [];
    if (row?.transferStatus !== "pending") return;
    if (row.endedAt) { await settleTransfer(callRowId, false); return; }
    const creds = await callCreds(row);
    try {
      if (!creds) throw new Error("Plivo is not connected");
      await transferCall(creds, row.plivoCallUuid, transferUrl("next", row.workspaceId, callRowId));
    } catch (e) {
      console.error(`[VoiceRelay] call ${callRowId} could not be put through:`, (e as Error).message);
      if (creds) await hangupCall(creds, row.plivoCallUuid);
      await settleTransfer(callRowId, false);
    }
  } catch (e) {
    console.error("[VoiceRelay] handover check failed:", e);
  }
}

const STATUS_RESULT: Record<string, string> = { voicemail: "voicemail", no_answer: "no_answer", busy: "busy", failed: "failed", canceled: "failed" };

/** Close the request a call carried out (idempotent; either the relay or the hangup callback gets here first). */
export async function finishRequestForCall(callRowId: number): Promise<void> {
  const db = await getDb();
  if (!db) return;
  const [row] = await db.select({ requestId: voiceCalls.requestId, status: voiceCalls.status, result: voiceCalls.result, workspaceId: voiceCalls.workspaceId })
    .from(voiceCalls).where(eq(voiceCalls.id, callRowId)).limit(1);
  if (!row?.requestId) return;
  const result = row.result ?? STATUS_RESULT[row.status] ?? (row.status === "completed" ? "no_decision" : null);
  if (!result) return; // still live
  await db.update(voiceCallRequests).set({ status: "done", result, voiceCallId: callRowId })
    .where(and(eq(voiceCallRequests.id, row.requestId), eq(voiceCallRequests.workspaceId, row.workspaceId), inArray(voiceCallRequests.status, ["dialing", "approved"])));
  // A later, better answer (the relay's result after a bare hangup) still lands.
  await db.update(voiceCallRequests).set({ result })
    .where(and(eq(voiceCallRequests.id, row.requestId), eq(voiceCallRequests.workspaceId, row.workspaceId), eq(voiceCallRequests.status, "done")));
}

/* ── wiring to the real sockets ───────────────────────────────────────── */

/**
 * Keep what the phone line says until the agent is ready to hear it. Plivo
 * sends "start" and the first "hello" at once, while loading the agent takes
 * a second or more; until 2026-12-30 nothing was listening then, so both were
 * lost, and the call was recorded as never answered (no summary, no notice).
 */
export function holdLine(ws: Pick<WebSocket, "on">): (onMessage: (raw: string) => void, onEnd: () => void) => void {
  const held: string[] = [];
  let ended = false;
  let message: ((raw: string) => void) | null = null;
  let end: (() => void) | null = null;
  ws.on("message", (buf: unknown) => { const raw = String(buf); if (message) message(raw); else held.push(raw); });
  const over = () => { ended = true; end?.(); };
  ws.on("close", over);
  ws.on("error", over);
  return (onMessage, onEnd) => {
    message = onMessage;
    end = onEnd;
    for (const raw of held.splice(0)) onMessage(raw);
    if (ended) onEnd();
  };
}

type Voice = { ws: WebSocket; listen: ReturnType<typeof holdLine> };

/** Connect the agent's voice and tell it about the call. What it answers is kept until somebody listens. */
function openVoice(ctx: CallContext): Voice {
  const ws = new WebSocket(`${XAI_REALTIME}?model=${encodeURIComponent(ctx.model)}`, { headers: { Authorization: `Bearer ${ctx.apiKey}` } });
  ws.on("open", () => ws.send(JSON.stringify(sessionUpdate(ctx))));
  ws.on("error", (err) => console.error("[VoiceRelay] xAI socket error:", err.message));
  return { ws, listen: holdLine(ws) };
}

/**
 * Calls we placed, made ready before anybody is on the line (owner report
 * 2026-12-30: the agent took too long to say hello). Loading the agent and
 * connecting its voice used to start only once the person had picked up. Now
 * the loading happens while their phone rings, and the voice connects the
 * moment they answer, while Plivo is still opening the audio.
 */
type Ready = { ctx: Promise<CallContext | null>; voice: Voice | null; answeredAt: number | null; timer: NodeJS.Timeout };
const readied = new Map<number, Ready>();

/** Their phone is ringing: load the agent. */
export function prepareCall(callRowId: number): void {
  if (!callRowId || readied.has(callRowId)) return;
  const timer = setTimeout(() => dropPrepared(callRowId), READY_MAX_MS);
  timer.unref?.();
  readied.set(callRowId, { ctx: loadCallContext(callRowId).catch(() => null), voice: null, answeredAt: null, timer });
}

/** They picked up: connect the voice. */
export async function callAnswered(callRowId: number): Promise<void> {
  prepareCall(callRowId); // Velocity restarted while it rang
  const r = readied.get(callRowId);
  if (!r || r.answeredAt != null) return; // Plivo asks again when it thinks an answer failed
  r.answeredAt = Date.now();
  const ctx = await r.ctx;
  // The audio may have opened meanwhile, and taken the call from here.
  if (ctx && readied.get(callRowId) === r) r.voice = openVoice(ctx);
}

function takePrepared(callRowId: number): Ready | null {
  const r = readied.get(callRowId) ?? null;
  if (r) { clearTimeout(r.timer); readied.delete(callRowId); }
  return r;
}

/** The call ended, or never got anywhere. */
export function dropPrepared(callRowId: number): void {
  try { takePrepared(callRowId)?.voice?.ws.close(); } catch { /* noop */ }
}

/** Calls an agent is on right now, in this process. */
const live = new Map<number, CallSession>();

/** Plivo heard an answering machine. True when an agent was on the line, and has now left it. */
export function voicemailReached(callRowId: number): boolean {
  dropPrepared(callRowId);
  const session = live.get(callRowId);
  session?.voicemail();
  return !!session;
}

/** Plivo's audio socket for call row `callRowId` is open (token already checked). */
export async function startRelay(plivoWs: WebSocket, callRowId: number): Promise<void> {
  const openedAt = Date.now();
  const listen = holdLine(plivoWs); // before anything is awaited
  const ready = takePrepared(callRowId);
  const ctx = (await ready?.ctx) ?? await loadCallContext(callRowId).catch((e) => { console.error("[VoiceRelay] context failed:", e); return null; });
  if (!ctx) {
    try { plivoWs.close(); } catch { /* noop */ }
    const db = await getDb();
    await db?.update(voiceCalls).set({ status: "failed", outcome: "Could not start the agent (no xAI key, or the agent is gone).", endedAt: new Date() })
      .where(eq(voiceCalls.id, callRowId)).catch(() => {});
    await finishRequestForCall(callRowId).catch(() => {});
    return;
  }
  const usable = ready?.voice && ready.voice.ws.readyState <= WebSocket.OPEN ? ready.voice : null;
  if (ready?.voice && !usable) console.error(`[VoiceRelay] call ${callRowId}: the voice made ready had dropped; connecting again`);
  const voice = usable ?? openVoice(ctx);
  const xaiWs = voice.ws;
  const session = new CallSession(
    ctx,
    { send: (d) => { if (plivoWs.readyState === WebSocket.OPEN) plivoWs.send(d); }, close: () => plivoWs.close() },
    { send: (d) => { if (xaiWs.readyState === WebSocket.OPEN) xaiWs.send(d); }, close: () => xaiWs.close() },
    realDeps,
    ready?.answeredAt ?? openedAt,
  );
  live.set(callRowId, session);
  voice.listen((raw) => { void session.onXaiMessage(raw); }, () => session.onXaiClosed());
  listen((raw) => session.onPlivoMessage(raw), () => {
    if (live.get(callRowId) === session) live.delete(callRowId);
    void session.finish();
  });
  // Not waited for: the person is already on the line.
  const db = await getDb();
  await db?.update(voiceCalls).set({ status: "in_progress" }).where(and(eq(voiceCalls.id, callRowId), inArray(voiceCalls.status, ["queued", "ringing"])));
}
