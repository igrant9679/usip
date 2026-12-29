/**
 * callMessage.ts — a message a caller leaves with the AI phone agent
 * (owner ask 2026-12-29).
 *
 * The message is written to the call the moment the agent takes it, so a
 * dropped line cannot lose it. When the call ends it becomes one task to call
 * them back, and one notice to whoever the call was for. The model that later
 * reads the transcript is not needed for either.
 */
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { customers, contacts, leads, notifications, prospects, tasks, voiceCalls } from "../../drizzle/schema";
import { getDb } from "../db";
import { claimRow } from "../_core/claim";
import { activeOwnerOrNull, workspaceNotifyUserId } from "../_core/activeMembers";
import { formatPhone, toE164 } from "@shared/phoneFormat";
import { cleanFact } from "./voiceCallScript";

const DAY = 86_400_000;

export type CallMessage = {
  name: string | null;
  /** The number to ring them on, E.164 where it is one. */
  number: string | null;
  about: string;
  bestTime: string | null;
  urgent: boolean;
};

/** The agent's tool arguments as a message, or what to ask for when something is missing. */
export function messageFromArgs(args: any, callerNumber: string | null): { message: CallMessage } | { error: string } {
  const about = cleanFact(args?.about, 600);
  if (!about) return { error: "Ask what the message is about, then call take_message again." };
  const said = cleanFact(args?.callback_number, 40);
  // A misheard number should fail here, while they are still on the line.
  if (said && said.replace(/\D/g, "").length < 10) return { error: "That number is not complete. Ask them to repeat it, and read it back." };
  const number = toE164(said || callerNumber);
  if (!number || !/\d{7}/.test(number)) return { error: "Their number is hidden. Ask which number to call back, and read it back." };
  return { message: { name: cleanFact(args?.name, 120) || null, number, about, bestTime: cleanFact(args?.best_time, 120) || null, urgent: args?.urgent === true } };
}

/** Put the message on the call. A second one, a correction, replaces the first. */
export async function saveCallMessage(callRowId: number, message: CallMessage): Promise<void> {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  await db.update(voiceCalls).set({ message }).where(eq(voiceCalls.id, callRowId));
}

export function storedMessage(v: unknown): CallMessage | null {
  const m = v as CallMessage | null;
  return m && typeof m === "object" && typeof m.about === "string" && m.about ? m : null;
}

/** "Call Dana Lee back: the November invoice" */
export function messageTaskTitle(m: CallMessage): string {
  return `Call ${m.name || formatPhone(m.number) || "the caller"} back: ${m.about}`.slice(0, 200);
}

/**
 * The call is over: one task and one notice for its message, once however
 * many times this runs. False when there was no message, or it was filed.
 */
export async function fileCallMessage(callRowId: number, nowMs = Date.now()): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;
  const won = await claimRow(db.update(voiceCalls).set({ messageFiledAt: new Date(nowMs) })
    .where(and(eq(voiceCalls.id, callRowId), isNotNull(voiceCalls.message), isNull(voiceCalls.messageFiledAt))));
  if (!won) return false;
  const [call] = await db.select().from(voiceCalls).where(eq(voiceCalls.id, callRowId)).limit(1);
  const m = storedMessage(call?.message);
  if (!call || !m) return false;
  const ownerUserId = (await activeOwnerOrNull(call.workspaceId, call.userId)) ?? (await workspaceNotifyUserId(call.workspaceId));
  if (!ownerUserId) return false;
  const details = [
    `Number: ${formatPhone(m.number) || "not given"}`,
    m.bestTime && `Best time: ${m.bestTime}`,
    `About: ${m.about}`,
  ].filter(Boolean).join("\n");
  const isTest = !!call.testedByUserId;
  if (!isTest) {
    await db.insert(tasks).values({
      workspaceId: call.workspaceId,
      title: messageTaskTitle(m),
      description: `${details}\n\nLeft with the AI phone agent (call #${call.id}).`,
      type: "call",
      priority: m.urgent ? "urgent" : "high",
      status: "open",
      source: "ai",
      dueAt: new Date(nowMs + (m.urgent ? 0 : DAY)),
      ownerUserId,
      ...(call.relatedType && call.relatedId ? { relatedType: call.relatedType, relatedId: call.relatedId } : {}),
    });
  }
  await db.insert(notifications).values({
    workspaceId: call.workspaceId,
    userId: ownerUserId,
    kind: "system",
    title: `${isTest ? "Test call: " : ""}${m.urgent ? "Urgent message" : "Message"} from ${m.name || formatPhone(m.number) || "a caller"}`.slice(0, 240),
    body: details,
    relatedType: "voice_call",
    relatedId: call.id,
  });
  return true;
}

/** Does the caller's company already buy from this workspace? Churned customers do not count. */
export async function callerIsCustomer(workspaceId: number, relatedType: string | null | undefined, relatedId: number | null | undefined): Promise<boolean> {
  try {
    const db = await getDb();
    if (!db || !relatedId) return false;
    let accountId: number | null = null;
    if (relatedType === "contact") {
      const [c] = await db.select({ accountId: contacts.accountId }).from(contacts).where(and(eq(contacts.id, relatedId), eq(contacts.workspaceId, workspaceId))).limit(1);
      accountId = c?.accountId ?? null;
    } else if (relatedType === "lead") {
      const [l] = await db.select({ accountId: leads.convertedAccountId }).from(leads).where(and(eq(leads.id, relatedId), eq(leads.workspaceId, workspaceId))).limit(1);
      accountId = l?.accountId ?? null;
    } else if (relatedType === "prospect") {
      const [p] = await db.select({ accountId: prospects.accountId }).from(prospects).where(and(eq(prospects.id, relatedId), eq(prospects.workspaceId, workspaceId))).limit(1);
      accountId = p?.accountId ?? null;
    }
    if (!accountId) return false;
    const [row] = await db.select({ stage: customers.renewalStage }).from(customers)
      .where(and(eq(customers.workspaceId, workspaceId), eq(customers.accountId, accountId))).limit(1);
    return !!row && row.stage !== "churned";
  } catch (e) {
    console.error("[CallMessage] customer lookup failed:", (e as Error).message);
    return false;
  }
}
