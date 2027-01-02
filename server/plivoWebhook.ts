/**
 * plivoWebhook.ts — Plivo's callbacks and the call-audio socket.
 *
 *   POST /api/voice/plivo/answer?ws=N[&call=R]  a call connected: answer with
 *        <Stream> to Velocity's relay. With `call` it is an approved outbound
 *        call the dialer placed; without, someone rang an agent's number.
 *   POST /api/voice/plivo/hangup?ws=N[&call=R]  the call ended: final status,
 *        duration, voicemail; closes the request.
 *   POST /api/voice/plivo/machine?ws=N&call=R  an answering machine took a call
 *        we placed: hang up, leave no message.
 *   POST /api/voice/plivo/next     the agent is putting the caller through:
 *        ring the person (services/callTransfer.ts has the whole path).
 *   POST /api/voice/plivo/confirm  they picked up: who is calling, press 1.
 *   POST /api/voice/plivo/dialed   that call ended, or nobody took it: hang
 *        up, or put the caller back on with the agent.
 *   WS   /api/voice/plivo/stream?c=R&t=TOKEN    the audio, relayed to xAI.
 *
 * Every callback must carry a valid X-Plivo-Signature-V3 for the Auth Token
 * of the account that carries the call, over the exact URL Plivo called, with a
 * nonce not seen before. That account is the workspace's own, or for an agent
 * another workspace lends it, that one's (services/lentVoiceAgents). The audio
 * socket needs the short-lived token minted in the signed answer
 * (services/plivo.ts says why).
 */
import type { Express, Request, Response } from "express";
import type { Server } from "http";
import { WebSocketServer } from "ws";
import { and, eq, inArray, or } from "drizzle-orm";
import { contacts, leads, prospects, voiceAgents, voiceCalls, workspaces } from "../drizzle/schema";
import { getDb } from "./db";
import { appBaseUrl } from "./appUrl";
import { activeOwnerOrNull } from "./_core/activeMembers";
import { isWorkspaceLive } from "./_core/workspaceArchive";
import { checkStreamToken, hangupCall, hangupXml, nonceIsFresh, streamXml, verifyV3 } from "./services/plivo";
import { toE164 } from "@shared/phoneFormat";
import { printableName } from "@shared/fieldHygiene";
import { admitInboundCall } from "./services/voiceGuards";
import { answeringAgent, callCreds } from "./services/lentVoiceAgents";
import { matchCallerToRecord } from "./services/voiceCrmLink";
import { callAnswered, dropPrepared, finishRequestForCall, resumeAfterMiss, settleTransfer, startRelay, voicemailReached } from "./services/voiceRelay";
import { answerXml, confirmXml, dialXml, moveTransfer, personTookCall } from "./services/callTransfer";
import { agentNumberMatching } from "@shared/voiceCapacity";

const digits = (s: unknown) => String(s ?? "").replace(/\D/g, "");

function sendXml(res: Response, xml: string): void {
  res.status(200).type("application/xml").send(xml);
}

/** The phone account a request about this workspace must be signed by: the one that carries the call it names. */
async function signer(ws: number, callId: number) {
  const db = Number.isInteger(callId) && callId > 0 ? await getDb() : null;
  const [call] = db ? await db.select({ workspaceId: voiceCalls.workspaceId, viaWorkspaceId: voiceCalls.viaWorkspaceId }).from(voiceCalls).where(and(eq(voiceCalls.id, callId), eq(voiceCalls.workspaceId, ws))).limit(1) : [];
  return callCreds({ workspaceId: ws, viaWorkspaceId: call?.viaWorkspaceId });
}

/** A call over this workspace's phone account: its own, or one of a workspace it lends an agent to. */
const overAccount = (ws: number) => or(eq(voiceCalls.workspaceId, ws), eq(voiceCalls.viaWorkspaceId, ws));

/** The workspace this request is about, once the right Plivo account has signed it, or null (and the response is sent). */
async function verified(req: Request, res: Response): Promise<number | null> {
  const ws = Number(req.query.ws);
  if (!Number.isInteger(ws) || ws <= 0) { res.status(400).end(); return null; }
  const creds = await signer(ws, Number(req.query.call));
  if (!creds) { res.status(403).end(); return null; }
  const nonce = String(req.headers["x-plivo-signature-v3-nonce"] ?? "");
  const sig = String(req.headers["x-plivo-signature-v3"] ?? "");
  const params = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
  const url = `${appBaseUrl()}${req.originalUrl}`;
  if (!verifyV3(url, params, nonce, sig, creds.authToken) || !nonceIsFresh(nonce)) {
    res.status(401).end();
    return null;
  }
  return ws;
}

export function registerPlivoWebhookRoutes(app: Express): void {
  registerTransferRoutes(app);
  app.post("/api/voice/plivo/answer", async (req: Request, res: Response) => {
    try {
      const ws = await verified(req, res);
      if (ws == null) return;
      const db = await getDb();
      if (!db) { sendXml(res, hangupXml()); return; }
      // An archived workspace answers nothing and calls nobody.
      if (!(await isWorkspaceLive(ws))) { sendXml(res, hangupXml()); return; }
      const b = req.body as Record<string, string>;
      const callUuid = String(b.CallUUID ?? "").slice(0, 64);

      // An approved outbound call the dialer placed.
      if (req.query.call) {
        const rowId = Number(req.query.call);
        const [row] = await db.select({ id: voiceCalls.id, status: voiceCalls.status, agentId: voiceCalls.agentId }).from(voiceCalls)
          .where(and(eq(voiceCalls.id, rowId), eq(voiceCalls.workspaceId, ws), eq(voiceCalls.direction, "outbound"), eq(voiceCalls.provider, "plivo"))).limit(1);
        if (!row || !["queued", "ringing", "in_progress"].includes(row.status)) { sendXml(res, hangupXml()); return; }
        // Connects the agent while the rest of this answer, and the audio, are on their way.
        void callAnswered(rowId).catch((e) => console.error("[PlivoWebhook] agent not made ready:", e));
        await db.update(voiceCalls).set({ plivoCallUuid: callUuid || null, status: "ringing" })
          .where(and(eq(voiceCalls.id, rowId), inArray(voiceCalls.status, ["queued", "ringing"])));
        const [caller] = await db.select().from(voiceAgents).where(and(eq(voiceAgents.id, row.agentId), eq(voiceAgents.workspaceId, ws))).limit(1);
        sendXml(res, answerXml(ws, rowId, caller));
        return;
      }

      // Someone rang an agent's Plivo number.
      const to = digits(b.To);
      // Stored as +E.164 (Plivo sends "15714798700"); shown with formatPhone.
      const from = toE164(String(b.From ?? ""))?.slice(0, 32) ?? null;
      const agents = await db.select().from(voiceAgents).where(and(eq(voiceAgents.workspaceId, ws), eq(voiceAgents.status, "active")));
      // Any of the agent's numbers (several per agent since 2026-10-06).
      const rung = agents.find((a) => agentNumberMatching(a, to)) ?? null;
      if (!rung) { sendXml(res, hangupXml()); return; }

      // Plivo retries an answer it thinks failed: one row per call.
      if (callUuid) {
        const [seen] = await db.select({ id: voiceCalls.id, workspaceId: voiceCalls.workspaceId, agentId: voiceCalls.agentId }).from(voiceCalls)
          .where(and(overAccount(ws), eq(voiceCalls.plivoCallUuid, callUuid))).limit(1);
        if (seen) {
          const [on] = seen.agentId === rung.id ? [rung] : await db.select().from(voiceAgents).where(and(eq(voiceAgents.id, seen.agentId), eq(voiceAgents.workspaceId, seen.workspaceId))).limit(1);
          sendXml(res, answerXml(seen.workspaceId, seen.id, on));
          return;
        }
      }

      // A shared number: the workspace that called them last answers, on this one's account.
      const agent = await answeringAgent(rung, from);
      const whose = agent.workspaceId;
      const via = whose === ws ? null : ws;
      const admission = await admitInboundCall(whose, from, undefined, undefined, via);
      const match = await matchCallerToRecord(whose, from).catch(() => null);
      const userId = await activeOwnerOrNull(whose, agent.ownerUserId);
      const ins = await db.insert(voiceCalls).values({
        workspaceId: whose,
        viaWorkspaceId: via,
        agentId: agent.id,
        direction: "inbound",
        provider: "plivo",
        plivoCallUuid: callUuid || null,
        fromNumber: from,
        toNumber: agentNumberMatching(rung, to) ?? rung.plivoNumber,
        status: admission.ok ? "ringing" : "failed",
        outcome: admission.ok ? null : admission.reason,
        relatedType: match?.relatedType ?? null,
        relatedId: match?.relatedId ?? null,
        userId,
        startedAt: new Date(),
        ...(admission.ok ? {} : { endedAt: new Date(), durationSec: 0 }),
      });
      const rowId = Number((ins as any)[0]?.insertId ?? (ins as any)?.insertId ?? 0);
      sendXml(res, admission.ok && rowId ? answerXml(whose, rowId, agent) : hangupXml());
    } catch (e) {
      console.error("[PlivoWebhook] answer failed:", e);
      if (!res.headersSent) sendXml(res, hangupXml());
    }
  });

  app.post("/api/voice/plivo/machine", async (req: Request, res: Response) => {
    try {
      const ws = await verified(req, res);
      if (ws == null) return;
      res.status(200).end();
      if (String((req.body as Record<string, string>)?.Machine ?? "").toLowerCase() !== "true") return;
      const db = await getDb();
      if (!db) return;
      const [row] = await db.select({ id: voiceCalls.id, uuid: voiceCalls.plivoCallUuid, workspaceId: voiceCalls.workspaceId, viaWorkspaceId: voiceCalls.viaWorkspaceId }).from(voiceCalls)
        .where(and(eq(voiceCalls.id, Number(req.query.call)), eq(voiceCalls.workspaceId, ws), eq(voiceCalls.direction, "outbound"), eq(voiceCalls.provider, "plivo"),
          inArray(voiceCalls.status, ["queued", "ringing", "in_progress"]))).limit(1);
      if (!row) return;
      // The agent on the line hangs up and records it; with none on yet, do both here.
      if (voicemailReached(row.id)) return;
      await db.update(voiceCalls).set({ status: "voicemail" }).where(eq(voiceCalls.id, row.id));
      const creds = await callCreds(row);
      if (creds) await hangupCall(creds, row.uuid ?? String((req.body as Record<string, string>).CallUUID ?? ""));
    } catch (e) {
      console.error("[PlivoWebhook] voicemail not handled:", e);
      if (!res.headersSent) res.status(200).end();
    }
  });

  app.post("/api/voice/plivo/hangup", async (req: Request, res: Response) => {
    try {
      const ws = await verified(req, res);
      if (ws == null) return;
      const db = await getDb();
      if (!db) { res.status(200).end(); return; }
      const b = req.body as Record<string, string>;
      const callUuid = String(b.CallUUID ?? "").slice(0, 64);
      const where = req.query.call
        ? and(eq(voiceCalls.id, Number(req.query.call)), eq(voiceCalls.workspaceId, ws))
        : callUuid ? and(eq(voiceCalls.plivoCallUuid, callUuid), overAccount(ws)) : null;
      if (!where) { res.status(200).end(); return; }
      const [row] = await db.select().from(voiceCalls).where(where).limit(1);
      if (!row) { res.status(200).end(); return; }
      dropPrepared(row.id);

      const status = hangupStatus(b, row.status);
      const dur = Number(b.Duration ?? b.BillDuration);
      await db.update(voiceCalls).set({
        status,
        ...(callUuid && !row.plivoCallUuid ? { plivoCallUuid: callUuid } : {}),
        ...(Number.isFinite(dur) && dur >= 0 ? { durationSec: Math.round(dur) } : {}),
        endedAt: row.endedAt ?? new Date(),
        ...(status === "voicemail" && !row.result ? { result: null } : {}),
      }).where(eq(voiceCalls.id, row.id));
      // Ended while with a person, or while their phone rang. A handover whose
      // first half is not saved yet (no agentSec) is still the relay's to finish.
      // Nobody took it and the caller was gone before the agent got back on:
      // no relay is left to record the call, so it is recorded here.
      const neverResumed = row.transferStatus === "failed" && row.status === "ringing" && !relaying.has(row.id);
      if (row.transferStatus === "dialing" || (row.transferStatus === "pending" && row.agentSec != null) || neverResumed) {
        await settleTransfer(row.id, row.transferStatus === "dialing" && personTookCall(row, null));
      }
      await finishRequestForCall(row.id);
      res.status(200).end();
    } catch (e) {
      console.error("[PlivoWebhook] hangup failed:", e);
      if (!res.headersSent) res.status(200).end();
    }
  });
}

/** Putting a caller through to a person: the three requests Plivo makes on the way. */
function registerTransferRoutes(app: Express): void {
  /** The signed request's call, or null when it is not one of this workspace's (nothing sent yet). */
  const callOf = async (req: Request, ws: number) => {
    const db = await getDb();
    const id = Number(req.query.call);
    if (!db || !Number.isInteger(id) || id <= 0) return null;
    const [row] = await db.select().from(voiceCalls).where(and(eq(voiceCalls.id, id), eq(voiceCalls.workspaceId, ws), eq(voiceCalls.provider, "plivo"))).limit(1);
    return row ? { db, row } : null;
  };
  const live = (status: string) => ["ringing", "in_progress"].includes(status);

  const route = (step: "next" | "confirm" | "dialed", handle: (ws: number, c: NonNullable<Awaited<ReturnType<typeof callOf>>>, b: Record<string, string>) => Promise<string>) => {
    app.post(`/api/voice/plivo/${step}`, async (req: Request, res: Response) => {
      try {
        const ws = await verified(req, res);
        if (ws == null) return;
        const c = (await isWorkspaceLive(ws)) ? await callOf(req, ws) : null;
        sendXml(res, c ? await handle(ws, c, (req.body ?? {}) as Record<string, string>) : hangupXml());
      } catch (e) {
        console.error(`[PlivoWebhook] ${step} failed:`, e);
        if (!res.headersSent) sendXml(res, hangupXml());
      }
    });
  };

  // The audio closed. Only a call the agent is putting through goes anywhere.
  route("next", async (ws, { row }) => {
    if (!live(row.status) || !row.transferTo) return hangupXml();
    // Already ringing: Plivo is asking again, so it gets the same answer.
    if (row.transferStatus !== "dialing" && !(await moveTransfer(row.id, "pending", "dialing", { transferAt: new Date() }))) return hangupXml();
    return dialXml({ workspaceId: ws, callRowId: row.id, to: row.transferTo, callerId: row.direction === "inbound" ? row.toNumber : row.fromNumber });
  });

  route("confirm", async (ws, { db, row }) => {
    if (row.transferStatus !== "dialing") return hangupXml();
    if (!row.transferAnsweredAt) await db.update(voiceCalls).set({ transferAnsweredAt: new Date() }).where(eq(voiceCalls.id, row.id));
    const [agent] = await db.select({ name: voiceAgents.name }).from(voiceAgents).where(and(eq(voiceAgents.id, row.agentId), eq(voiceAgents.workspaceId, ws))).limit(1);
    const [w] = await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, ws)).limit(1);
    const from = row.relatedType === "contact" ? contacts : row.relatedType === "lead" ? leads : row.relatedType === "prospect" ? prospects : null;
    const [p] = from && row.relatedId
      ? await db.select({ firstName: from.firstName, lastName: from.lastName }).from(from).where(and(eq(from.id, row.relatedId), eq(from.workspaceId, ws))).limit(1)
      : [];
    return confirmXml({ agentName: agent?.name ?? "", companyName: w?.name ?? "", who: p ? printableName(`${p.firstName ?? ""} ${p.lastName ?? ""}`.trim()) : null, reason: row.transferReason });
  });

  route("dialed", async (_ws, { row }, b) => {
    // Asked again after the agent went back on: the same stream.
    if (row.transferStatus === "failed" && row.status === "ringing") return streamXml(row.id);
    if (row.transferStatus !== "dialing") return hangupXml();
    const taken = personTookCall(row, String(b.DialStatus ?? ""));
    // Plivo's docs do not say what an unpressed key reports; this is how we find out.
    console.log(`[PlivoWebhook] call ${row.id} transfer ended: ${JSON.stringify({ status: b.DialStatus, ring: b.DialRingStatus, cause: b.DialHangupCause, answered: !!row.transferAnsweredAt, taken })}`);
    if (!live(row.status) || taken) {
      await settleTransfer(row.id, taken);
      return hangupXml();
    }
    return (await resumeAfterMiss(row.id)) ? streamXml(row.id) : hangupXml();
  });
}

/**
 * The final status from Plivo's hangup parameters. Voicemail wins (Plivo hung
 * up on a machine); a call the relay already finished keeps "completed";
 * otherwise Plivo's CallStatus decides.
 */
export function hangupStatus(b: Record<string, string>, current: string): "completed" | "failed" | "no_answer" | "voicemail" | "busy" | "canceled" {
  if (String(b.Machine ?? "").toLowerCase() === "true") return "voicemail";
  const s = String(b.CallStatus ?? "").toLowerCase();
  if (current === "voicemail") return "voicemail"; // the agent recognised it
  if (current === "completed") return "completed";
  if (s === "busy") return "busy";
  if (s === "no-answer" || s === "timeout") return "no_answer";
  if (s === "failed") return "failed";
  if (s === "cancel" || s === "canceled" || s === "cancelled") return "canceled";
  if (current === "in_progress") return "completed";
  // Completed but never streamed: it rang out or was rejected.
  return s === "completed" && Number(b.Duration ?? b.BillDuration ?? 0) > 0 ? "completed" : "no_answer";
}

/** Rows with a relay running in this process: a token opens one relay, once. */
const relaying = new Set<number>();

export function attachPlivoStream(server: Server): void {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  server.on("upgrade", (req, socket, head) => {
    let url: URL;
    try { url = new URL(req.url ?? "/", "http://local"); } catch { return; }
    if (url.pathname !== "/api/voice/plivo/stream") return; // not ours (e.g. Vite HMR)
    const rowId = Number(url.searchParams.get("c"));
    const token = url.searchParams.get("t") ?? "";
    void (async () => {
      const ok = Number.isInteger(rowId) && rowId > 0 && checkStreamToken(rowId, token) && !relaying.has(rowId);
      const db = ok ? await getDb() : null;
      const [row] = db ? await db.select({ status: voiceCalls.status }).from(voiceCalls).where(eq(voiceCalls.id, rowId)).limit(1) : [];
      if (!ok || !row || !["queued", "ringing"].includes(row.status)) {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
        return;
      }
      relaying.add(rowId);
      wss.handleUpgrade(req, socket, head, (ws) => {
        ws.on("close", () => relaying.delete(rowId));
        void startRelay(ws, rowId);
      });
    })().catch(() => { try { socket.destroy(); } catch { /* noop */ } });
  });
}

/** How many calls this process is relaying right now (deploy check). */
export function liveRelayCount(): number {
  return relaying.size;
}
