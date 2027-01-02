/**
 * lentVoiceAgents.ts — a workspace lends its voice agents to another (owner,
 * 2027-01-02: "Allow me to share the Voice Agents from LSI Media workspace to
 * other workspaces"). Built like shared mailboxes (services/lentMailboxes).
 *
 * The borrower gets a `voice_agents` row of its own, so everything that lists,
 * picks or calls with an agent by workspace works as it does for any other.
 * `workspace_voice_agent_shares` ties that row to the lender's:
 *
 *   The phone account and the voice key are never copied. Every call reads the
 *     lender's at that moment (`phoneLineOf`, `voiceKeyVia`), so an agent that
 *     is paused, deleted or in an archived workspace stops at once.
 *   Numbers, model and on/off are the lender's (`keepAgentsInStep`).
 *   What it says (name, voice, instructions, questions, whom it puts callers
 *     through to) is the lender's too, until the borrower changes any of it;
 *     from then on all of that is the borrower's own (`ownWords`).
 *   It speaks for the workspace that calls: that one's name, knowledge,
 *     calendar, and that one's people, approvals and call log.
 *   Somebody who rings the number back reaches the workspace that called them
 *     last, and the lender when none of the others did (`answeringAgent`).
 *   One number and one account to the outside: the calls a number places a day
 *     and the lender's limits count everybody's calls (voiceGuards, the
 *     dialer), and who asked one of them not to be called is not called by the
 *     others while they share an agent (`doNotCallLists`).
 *   Each workspace's own AI calls switch decides for its own calls.
 *
 * `voice_calls.viaWorkspaceId` says on every call whose account carried it, so
 * a call that is running when the share ends is still hung up and recorded.
 *
 * A borrowed agent cannot be lent on. A call-back agent answers for one person
 * of the lender's and places no calls, so it is not lent (`whyAgentNotLendable`).
 */
import { and, desc, eq, inArray } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { voiceAgents, voiceCalls, workspaces, workspaceVoiceAgentShares, type WorkspaceVoiceAgentShare } from "../../drizzle/schema";
import { agentNumbers } from "@shared/voiceCapacity";
import { isWorkspaceLive } from "../_core/workspaceArchive";
import { getDb } from "../db";
import { ownKeyOf } from "./keyShares";
import { isMissingTable, namesOf } from "./lentMailboxes";
import { plivoCreds, type PlivoCreds } from "./plivo";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
export type VoiceAgent = typeof voiceAgents.$inferSelect;

/* ─── who shares what ────────────────────────────────────────────────────── */

/** A handful of rows that every call and every list of agents asks for, so they are kept for a moment. */
const FRESH_MS = 30_000;
let kept: { at: number; rows: WorkspaceVoiceAgentShare[] } | null = null;

/** After a change, and for tests. */
export function forgetAgentShares(): void { kept = null; }

/** Every shared agent there is. Throws when they can't be read: a caller must not guess whose account to use. */
export async function agentShares(): Promise<WorkspaceVoiceAgentShare[]> {
  if (kept && Date.now() - kept.at < FRESH_MS) return kept.rows;
  const db = await getDb();
  if (!db) return kept?.rows ?? [];
  try {
    const rows = await db.select().from(workspaceVoiceAgentShares);
    kept = { at: Date.now(), rows: Array.isArray(rows) ? rows : [] };
    return kept.rows;
  } catch (e) {
    if (isMissingTable(e)) return [];
    throw e;
  }
}

/** The share behind this agent of the borrower's, or null when it is the workspace's own. */
export async function agentShareOf(agentId: number): Promise<WorkspaceVoiceAgentShare | null> {
  return (await agentShares()).find((s) => s.targetAgentId === agentId) ?? null;
}

const nameIn = (names: Map<number, string>, id: number) => names.get(id) ?? "Another workspace";

/** For a list of a workspace's agents: who lends each borrowed one, and who borrows each lent one. */
export async function agentSharingOf(workspaceId: number): Promise<{ from: Map<number, { name: string; ownWords: boolean }>; to: Map<number, string[]> }> {
  const shares = (await agentShares()).filter((s) => s.ownerWorkspaceId === workspaceId || s.targetWorkspaceId === workspaceId);
  const names = await namesOf(Array.from(new Set(shares.flatMap((s) => [s.ownerWorkspaceId, s.targetWorkspaceId]))));
  const from = new Map<number, { name: string; ownWords: boolean }>();
  const to = new Map<number, string[]>();
  for (const s of shares) {
    if (s.targetWorkspaceId === workspaceId) from.set(s.targetAgentId, { name: nameIn(names, s.ownerWorkspaceId), ownWords: s.ownWords });
    else to.set(s.ownerAgentId, [...(to.get(s.ownerAgentId) ?? []), nameIn(names, s.targetWorkspaceId)]);
  }
  return { from, to };
}

/** The workspaces whose do-not-call lists hold here: its own, and those it shares an agent with. */
export async function doNotCallLists(workspaceId: number): Promise<number[]> {
  const shares = await agentShares();
  const agents = new Set(shares.filter((s) => s.ownerWorkspaceId === workspaceId || s.targetWorkspaceId === workspaceId).map((s) => s.ownerAgentId));
  const all = shares.filter((s) => agents.has(s.ownerAgentId)).flatMap((s) => [s.ownerWorkspaceId, s.targetWorkspaceId]);
  return Array.from(new Set([workspaceId, ...all]));
}

/* ─── calling ────────────────────────────────────────────────────────────── */

export type PhoneLine =
  | { ok: true; creds: PlivoCreds; numbers: string[]; via: number | null }
  /** `why` null: the workspace's own phone account is not connected. */
  | { ok: false; why: string | null };

/**
 * The phone account an agent calls with right now, and its numbers: the
 * workspace's own, or the lender's. Never store or return the account.
 */
export async function phoneLineOf(agent: VoiceAgent): Promise<PhoneLine> {
  const share = await agentShareOf(agent.id);
  if (!share) {
    const creds = await plivoCreds(agent.workspaceId);
    return creds ? { ok: true, creds, numbers: agentNumbers(agent), via: null } : { ok: false, why: null };
  }
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  const [own] = await db.select().from(voiceAgents)
    .where(and(eq(voiceAgents.id, share.ownerAgentId), eq(voiceAgents.workspaceId, share.ownerWorkspaceId))).limit(1);
  const [lender] = await db.select({ name: workspaces.name, archivedAt: workspaces.archivedAt }).from(workspaces).where(eq(workspaces.id, share.ownerWorkspaceId)).limit(1);
  const who = lender?.name ?? "the workspace that shared it";
  const gone = !own || !lender || !!lender.archivedAt;
  if (gone || own.status !== "active") {
    // The borrower's row was behind: put it right, so its own pages say so too.
    await keepAgentsInStep(share.ownerWorkspaceId).catch((e) => console.error("[lentVoiceAgents] could not bring an agent in line:", (e as Error).message));
    return { ok: false, why: gone ? `${who} no longer shares this agent.` : `${who} shares this agent and has paused it.` };
  }
  const creds = await plivoCreds(share.ownerWorkspaceId);
  if (!creds) return { ok: false, why: `${who} shares this agent, and its phone account is not connected.` };
  if (!(await ownKeyOf(share.ownerWorkspaceId, "xai"))) return { ok: false, why: `${who} shares this agent, and has no xAI key of its own for it to speak with.` };
  return { ok: true, creds, numbers: agentNumbers(own), via: share.ownerWorkspaceId };
}

/** The phone account that carries a call: the lender's when the agent is borrowed. */
export const callCreds = (call: { workspaceId: number; viaWorkspaceId?: number | null }): Promise<PlivoCreds | null> => plivoCreds(call.viaWorkspaceId ?? call.workspaceId);

/** The voice key of a call through a lender's account, or "": the voice belongs to that account. */
export const voiceKeyVia = async (viaWorkspaceId: number | null | undefined): Promise<string> => (viaWorkspaceId ? ownKeyOf(viaWorkspaceId, "xai") : "");

/**
 * Somebody rings one of an agent's numbers. Whoever called them from it last
 * answers, so a person the borrower called is not greeted by a company they
 * never heard of. The lender's own agent otherwise, and whenever this can't be
 * told: a caller is never left unanswered over it.
 */
export async function answeringAgent(agent: VoiceAgent, from: string | null): Promise<VoiceAgent> {
  try {
    const shares = (await agentShares()).filter((s) => s.ownerAgentId === agent.id);
    const db = await getDb();
    if (shares.length === 0 || !from || !db) return agent;
    const [last] = await db.select({ agentId: voiceCalls.agentId }).from(voiceCalls).where(and(
      inArray(voiceCalls.agentId, [agent.id, ...shares.map((s) => s.targetAgentId)]),
      eq(voiceCalls.direction, "outbound"),
      eq(voiceCalls.toNumber, from),
    )).orderBy(desc(voiceCalls.startedAt)).limit(1);
    const share = shares.find((s) => s.targetAgentId === last?.agentId);
    if (!share || !(await isWorkspaceLive(share.targetWorkspaceId))) return agent;
    const [theirs] = await db.select().from(voiceAgents)
      .where(and(eq(voiceAgents.id, share.targetAgentId), eq(voiceAgents.workspaceId, share.targetWorkspaceId), eq(voiceAgents.status, "active"))).limit(1);
    return theirs ?? agent;
  } catch (e) {
    console.error("[lentVoiceAgents] could not tell who called them:", (e as Error).message);
    return agent;
  }
}

/* ─── lending ────────────────────────────────────────────────────────────── */

/** Why an agent can't be lent, in words for its row; null when it can. */
export function whyAgentNotLendable(a: Pick<VoiceAgent, "purpose">): string | null {
  return a.purpose === "callback_receptionist" ? "Answers for one person here and places no calls." : null;
}

/** What the borrower's row always takes from the lender's. */
const followed = (own: VoiceAgent, offInTarget: boolean, archived: boolean) => ({
  purpose: own.purpose,
  model: own.model,
  plivoNumber: own.plivoNumber,
  plivoExtraNumbers: own.plivoExtraNumbers,
  status: own.status === "active" && !offInTarget && !archived ? ("active" as const) : ("paused" as const),
});

/** What it says and how: the lender's until the borrower changes any of it. */
const WORDS = ["name", "voice", "languageHint", "instructions", "discoveryQuestions", "transferNumber", "transferAnyTime"] as const;
const wordsOf = (own: VoiceAgent) => ({
  name: own.name,
  voice: own.voice,
  languageHint: own.languageHint,
  instructions: own.instructions,
  discoveryQuestions: own.discoveryQuestions,
  transferNumber: own.transferNumber,
  transferAnyTime: own.transferAnyTime,
});

/** What it is told to say names this company: wrong in the mouth of another one's agent. */
export function agentNames(a: Pick<VoiceAgent, "name" | "instructions" | "discoveryQuestions">, company: string): boolean {
  const words = company.trim().toLowerCase();
  const said = [a.name, a.instructions, ...(Array.isArray(a.discoveryQuestions) ? a.discoveryQuestions : [])].join("\n").toLowerCase();
  return words.length > 2 && said.includes(words);
}

/** Same value, a list compared by what is in it and an empty field by being empty. */
const same = (a: unknown, b: unknown): boolean => {
  const plain = (v: unknown) => (v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0) ? null : v);
  return JSON.stringify(plain(a)) === JSON.stringify(plain(b));
};

/**
 * A change to a borrowed agent, less the fields the form sends back as they
 * were. Throws when one that is the lender's would really change.
 */
export function borrowedAgentPart(row: VoiceAgent, patch: Record<string, unknown>, lender: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) {
    if (same(v, (row as Record<string, unknown>)[k])) continue;
    // Calls it books with nobody else named: a member of this workspace.
    if (k !== "ownerUserId" && !(WORDS as readonly string[]).includes(k)) {
      throw new TRPCError({ code: "FORBIDDEN", message: `${lender} shares this agent, so its numbers, purpose and model are set there. Here you can change its name, voice, what it says and who calls are put through to.` });
    }
    out[k] = v;
  }
  return out;
}

/** The borrower changes its agent: once it changes what it says, those words are its own. */
export async function changeBorrowedAgent(share: WorkspaceVoiceAgentShare, part: Record<string, unknown>): Promise<void> {
  if (Object.keys(part).length === 0) return;
  const db = await need();
  if (Object.keys(part).some((k) => (WORDS as readonly string[]).includes(k)) && !share.ownWords) await setShare(db, share, { ownWords: true });
  await db.update(voiceAgents).set(part).where(and(eq(voiceAgents.id, share.targetAgentId), eq(voiceAgents.workspaceId, share.targetWorkspaceId)));
}

/** The borrower wants the lender's words again, and every change to them from now on. */
export async function useLendersWords(share: WorkspaceVoiceAgentShare): Promise<void> {
  await setShare(await need(), share, { ownWords: false });
  await keepAgentsInStep(share.ownerWorkspaceId);
}

async function need(): Promise<Db> {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  return db;
}

async function setShare(db: Db, share: WorkspaceVoiceAgentShare, set: { ownWords?: boolean; offInTarget?: boolean }): Promise<void> {
  await db.update(workspaceVoiceAgentShares).set(set)
    .where(and(eq(workspaceVoiceAgentShares.id, share.id), eq(workspaceVoiceAgentShares.targetWorkspaceId, share.targetWorkspaceId)));
  forgetAgentShares();
}

export async function lendAgent(input: { ownerWorkspaceId: number; agentId: number; targetWorkspaceId: number; userId: number }): Promise<{ agentId: number; already: boolean; name: string }> {
  const db = await need();
  const { ownerWorkspaceId, targetWorkspaceId } = input;
  forgetAgentShares();
  const shares = await agentShares();
  const [own] = await db.select().from(voiceAgents)
    .where(and(eq(voiceAgents.id, input.agentId), eq(voiceAgents.workspaceId, ownerWorkspaceId))).limit(1);
  if (!own) throw new TRPCError({ code: "NOT_FOUND", message: "That voice agent is not in this workspace." });
  if (shares.some((s) => s.targetAgentId === own.id)) throw new TRPCError({ code: "BAD_REQUEST", message: `${own.name} is shared with this workspace by another one, so it can't be passed on.` });
  const not = whyAgentNotLendable(own);
  if (not) throw new TRPCError({ code: "BAD_REQUEST", message: `${own.name} can't be shared. ${not}` });
  const before = shares.find((s) => s.ownerAgentId === own.id && s.targetWorkspaceId === targetWorkspaceId);
  if (before) return { agentId: before.targetAgentId, already: true, name: own.name };

  // No number in xAI's own console and no signing secret: calls to that number are the lender's.
  const [res] = await db.insert(voiceAgents).values({ workspaceId: targetWorkspaceId, ownerUserId: null, ...wordsOf(own), ...followed(own, false, false) });
  const targetAgentId = Number((res as { insertId?: number })?.insertId ?? 0);
  try {
    await db.insert(workspaceVoiceAgentShares).values({ ownerWorkspaceId, ownerAgentId: own.id, targetWorkspaceId, targetAgentId, createdByUserId: input.userId });
  } catch (e) {
    // Two clicks at once: the first one's share stands, and this row goes again.
    await db.delete(voiceAgents).where(and(eq(voiceAgents.id, targetAgentId), eq(voiceAgents.workspaceId, targetWorkspaceId)));
    throw e;
  } finally {
    forgetAgentShares();
  }
  return { agentId: targetAgentId, already: false, name: own.name };
}

/** End one share: the borrower's agent goes. Its calls stay in the borrower's log. */
export async function endAgentShare(share: WorkspaceVoiceAgentShare): Promise<void> {
  const db = await need();
  // The row first: without its share it would look like an agent of the borrower's own.
  await db.delete(voiceAgents).where(and(eq(voiceAgents.id, share.targetAgentId), eq(voiceAgents.workspaceId, share.targetWorkspaceId)));
  await db.delete(workspaceVoiceAgentShares).where(and(eq(workspaceVoiceAgentShares.id, share.id), eq(workspaceVoiceAgentShares.targetWorkspaceId, share.targetWorkspaceId)));
  forgetAgentShares();
}

/** The lender deleted an agent, or itself: it ends for everyone who borrowed it. */
export async function endAgentSharesOf(ownerWorkspaceId: number, ownerAgentId?: number): Promise<number> {
  forgetAgentShares();
  const mine = (await agentShares()).filter((s) => s.ownerWorkspaceId === ownerWorkspaceId && (ownerAgentId === undefined || s.ownerAgentId === ownerAgentId));
  for (const s of mine) await endAgentShare(s);
  return mine.length;
}

/** Bring every borrower's row of these agents in line with the lender's. Called after the lender changes one. */
export async function keepAgentsInStep(ownerWorkspaceId: number): Promise<void> {
  const shares = (await agentShares()).filter((s) => s.ownerWorkspaceId === ownerWorkspaceId);
  if (shares.length === 0) return;
  const db = await getDb();
  if (!db) return;
  const [ws] = await db.select({ archivedAt: workspaces.archivedAt }).from(workspaces).where(eq(workspaces.id, ownerWorkspaceId)).limit(1);
  const owns = await db.select().from(voiceAgents)
    .where(and(eq(voiceAgents.workspaceId, ownerWorkspaceId), inArray(voiceAgents.id, Array.from(new Set(shares.map((s) => s.ownerAgentId))))));
  for (const s of shares) {
    const own = owns.find((o) => o.id === s.ownerAgentId);
    if (!own) { await endAgentShare(s); continue; }
    await db.update(voiceAgents).set({ ...followed(own, s.offInTarget, !!ws?.archivedAt), ...(s.ownWords ? {} : wordsOf(own)) })
      .where(and(eq(voiceAgents.id, s.targetAgentId), eq(voiceAgents.workspaceId, s.targetWorkspaceId)));
  }
}

/** Every lender's, on a timer: whatever changed an agent without saying so here, an archived workspace above all. */
export async function keepAllAgentsInStep(): Promise<void> {
  forgetAgentShares();
  for (const id of Array.from(new Set((await agentShares()).map((s) => s.ownerWorkspaceId)))) await keepAgentsInStep(id);
}

/** The borrower switches its own use on or off. On only while the lender's is on. */
export async function switchBorrowedAgent(share: WorkspaceVoiceAgentShare, on: boolean): Promise<void> {
  const db = await need();
  if (on) {
    const [own] = await db.select({ status: voiceAgents.status }).from(voiceAgents)
      .where(and(eq(voiceAgents.id, share.ownerAgentId), eq(voiceAgents.workspaceId, share.ownerWorkspaceId))).limit(1);
    const live = await isWorkspaceLive(share.ownerWorkspaceId);
    if (own?.status !== "active" || !live) {
      const who = nameIn(await namesOf([share.ownerWorkspaceId]), share.ownerWorkspaceId);
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: own && live ? `${who} shares this agent and has paused it. It can be switched on here once it is on there.` : `${who} no longer shares this agent.` });
    }
  }
  await setShare(db, share, { offInTarget: !on });
  await keepAgentsInStep(share.ownerWorkspaceId);
}
