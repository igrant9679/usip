/**
 * callTransfer.ts — putting a caller through to a person (owner ask
 * 2026-12-29).
 *
 * The agent asks (transfer_to_person), says "one moment", and Velocity closes
 * the audio stream. Plivo then carries on with the XML after <Stream>, a
 * <Redirect> to /next, which answers with a <Dial> of the agent's transfer
 * number. The person hears who is calling and why and presses 1 to take the
 * call, so a voicemail greeting never counts as somebody picking up. When
 * nobody takes it, /dialed puts the caller back on with the agent, who
 * apologises and takes a message.
 *
 * voice_calls.transferStatus:
 *   pending    the agent asked; the stream is closing
 *   dialing    the person's phone is ringing, or they are talking
 *   connected  a person took the call
 *   failed     nobody did; the agent is back on the line
 *   abandoned  the caller hung up first
 *
 * Every step moves the status with a claim, because Plivo's requests can
 * repeat and overlap.
 *
 * What Plivo's docs leave open is handled here, not assumed: whether an
 * unpressed key reports "completed" (judged by how long it lasted), and
 * whether <Redirect> runs after a stream (if /next is not asked for in five
 * seconds, voiceRelay moves the call with the REST API).
 */
import { and, eq, isNull } from "drizzle-orm";
import { voiceCalls } from "../../drizzle/schema";
import { getDb } from "../db";
import { appBaseUrl } from "../appUrl";
import { claimRow } from "../_core/claim";
import { callableNumber, isWithinCallingHours } from "@shared/callingHours";
import { agentNumberMatching, type AgentNumberFields } from "@shared/voiceCapacity";
import { formatPhone } from "@shared/phoneFormat";
import { cleanFact } from "./voiceCallScript";
import { streamXml } from "./plivo";

/** How long the person's phone rings: under the ~30 s most voicemails wait. */
export const RING_SEC = 25;
/** After the message ends, how long they have to press 1. */
export const CONFIRM_KEY_SEC = 15;
/**
 * A pick-up that ended within this was a voicemail, or someone who did not
 * press 1: the message (read twice, about 20 s) and the wait for the key.
 */
export const CONFIRM_WINDOW_MS = 40_000;
/** The longest a person and the caller may talk. */
export const TRANSFER_LIMIT_SEC = 2 * 60 * 60;

const digits = (s: string | null | undefined) => String(s ?? "").replace(/\D/g, "");

export type TransferAgent = AgentNumberFields & { transferNumber?: string | null; transferAnyTime?: boolean | null };
/** yes: offer it. closed: there is a number, but nobody takes calls now. null: none set. */
export type Handover = "yes" | "closed" | null;

export function handoverFor(agent: TransferAgent, otherNumber: string | null, timezone: string, nowMs = Date.now()): Handover {
  const to = callableNumber(agent.transferNumber);
  if (!to) return null;
  // Ringing the caller's own phone, or the agent itself, goes nowhere.
  if (digits(to).slice(-10) === digits(otherNumber).slice(-10) || agentNumberMatching(agent, to)) return "closed";
  return agent.transferAnyTime || isWithinCallingHours(nowMs, timezone) ? "yes" : "closed";
}

/** A transfer number as an admin typed it. Throws a sentence to show them. */
export function checkedTransferNumber(raw: string | null | undefined, agents: (AgentNumberFields & { phoneNumber?: string | null })[]): string | null {
  if (!raw?.trim()) return null;
  const n = callableNumber(raw);
  // 900 numbers bill the workspace by the minute.
  if (!n || n.startsWith("+1900")) throw new Error("Enter a US or Canadian phone number for calls to be put through to.");
  if (agents.some((a) => agentNumberMatching(a, n) || digits(a.phoneNumber).slice(-10) === digits(n).slice(-10))) {
    throw new Error(`${formatPhone(n)} is answered by one of your voice agents. Use a phone a person answers.`);
  }
  return n;
}

/* ── claims ───────────────────────────────────────────────────────────── */

/** The agent asked to put them through. One try per call. */
export async function requestTransfer(callRowId: number, to: string, reason: string, nowMs = Date.now()): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;
  return claimRow(db.update(voiceCalls)
    .set({ transferStatus: "pending", transferTo: to, transferReason: cleanFact(reason, 280) || null, transferAt: new Date(nowMs) })
    .where(and(eq(voiceCalls.id, callRowId), isNull(voiceCalls.transferStatus))));
}

/** Move a transfer on, if it is still where the caller of this thinks it is. */
export async function moveTransfer(callRowId: number, from: string, to: string, set: Partial<typeof voiceCalls.$inferInsert> = {}): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;
  return claimRow(db.update(voiceCalls).set({ ...set, transferStatus: to })
    .where(and(eq(voiceCalls.id, callRowId), eq(voiceCalls.transferStatus, from))));
}

/* ── did a person take it? ────────────────────────────────────────────── */

/**
 * Plivo documents DialStatus "completed" for an answered call and nothing
 * for a key that was never pressed. So "completed" counts as a person only
 * when it outlasted the message and the wait for the key. A very short real
 * conversation is misread; the agent then comes back to a caller whose
 * person has hung up, which is better than dropping one who reached a
 * voicemail.
 */
export function personTookCall(
  c: { transferAt: Date | string | null; transferAnsweredAt: Date | string | null },
  dialStatus: string | null,
  nowMs = Date.now(),
): boolean {
  if (dialStatus != null && dialStatus.toLowerCase() !== "completed") return false;
  const ms = (d: Date | string) => new Date(d).getTime();
  const from = c.transferAnsweredAt ? ms(c.transferAnsweredAt) : c.transferAt ? ms(c.transferAt) + RING_SEC * 1000 : NaN;
  return nowMs - from > CONFIRM_WINDOW_MS;
}

/* ── the XML ──────────────────────────────────────────────────────────── */

const xmlText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const DOC = `<?xml version="1.0" encoding="UTF-8"?>\n`;

export function transferUrl(step: "next" | "dialed" | "confirm", workspaceId: number, callRowId: number): string {
  return `${appBaseUrl()}/api/voice/plivo/${step}?ws=${workspaceId}&call=${callRowId}`;
}

/** The audio stream; for an agent that can put calls through, with where to go when it closes. */
export function answerXml(workspaceId: number, callRowId: number, agent: TransferAgent | null | undefined): string {
  const xml = streamXml(callRowId);
  if (!agent?.transferNumber) return xml;
  return xml.replace("</Response>", `<Redirect method="POST">${xmlText(transferUrl("next", workspaceId, callRowId))}</Redirect></Response>`);
}

/** Ring the person. `callerId` is the agent's own number, which the account holds. */
export function dialXml(p: { workspaceId: number; callRowId: number; to: string; callerId: string | null }): string {
  const url = (step: "dialed" | "confirm") => xmlText(transferUrl(step, p.workspaceId, p.callRowId));
  const from = digits(p.callerId);
  return (
    `${DOC}<Response><Dial action="${url("dialed")}" method="POST" timeout="${RING_SEC}" timeLimit="${TRANSFER_LIMIT_SEC}"` +
    `${from ? ` callerId="${from}"` : ""} confirmSound="${url("confirm")}" confirmKey="1" confirmTimeout="${CONFIRM_KEY_SEC}" dialMusic="real">` +
    `<Number>${digits(p.to)}</Number></Dial></Response>`
  );
}

/** What the person hears before they press 1, read twice. */
export function confirmXml(p: { agentName: string; companyName: string; who: string | null; reason: string | null }): string {
  const about = p.reason ? ` about: ${cleanFact(p.reason, 160)}` : "";
  const line = xmlText(
    `This is ${cleanFact(p.agentName, 60) || "the assistant"}, the AI assistant for ${cleanFact(p.companyName, 80) || "your company"}. ` +
    `I have ${cleanFact(p.who, 80) || "a caller"} on the line${about}. Press 1 to take the call.`,
  );
  const speak = `<Speak voice="WOMAN" language="en-US">${line}</Speak>`;
  return `${DOC}<Response>${speak}${speak}</Response>`;
}
