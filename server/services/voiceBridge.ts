/**
 * voiceBridge.ts — answers inbound xAI SIP calls with the configured agent.
 *
 * The audio flows over the SIP leg entirely inside xAI — this bridge is the
 * CONTROL PLANE only: it opens wss://api.x.ai/v1/realtime?call_id={id} with
 * the workspace's xAI key, pushes the agent's session config (voice,
 * instructions, VAD), triggers the greeting via response.create, then follows
 * events to keep the voice_calls row truthful (in_progress → completed,
 * duration, transcript digest). Uses the `ws` package because the handshake
 * needs an Authorization header, which the global WebSocket cannot send --
 * so this stays even now that Railway runs a Node that HAS a global one.
 */
import WebSocket from "ws";
import { eq } from "drizzle-orm";
import { users, voiceAgents, voiceCalls, workspaceSettings, workspaces } from "../../drizzle/schema";
import { getDb } from "../db";
import { tryDecryptSecret } from "../_core/crypto";
import { linkedKey } from "./keyShares";
import { activeOwnerOrNull } from "../_core/activeMembers";
import { logCallActivity } from "./voiceCrmLink";
import { summarizeCall, transcriptFields } from "./callInsights";
import { callerIsCustomer, fileCallMessage, messageFromArgs, saveCallMessage } from "./callMessage";
import { buildBrandContext } from "./brandContext";
import { researchContextFor } from "./research/context";
import { refFromRelated, researchUseFor } from "./research/recipient";
import { hasKnowledge, searchKnowledge } from "./knowledgeSearch";
import { suppressNumber } from "../routers/aiCalls";
import { buildCallBackInstructions, doNotCallTool, historyBlock, knowledgeSearchRule, knowledgeSearchTool, knowledgeToolResult, takeMessageTool, VOICE_REASONING } from "./voiceCallScript";
import { buildPersonHistory, personIdForRecord } from "./personHistory";
import { ToolTurns } from "./voiceToolTurns";
// Hard safety cap — hang up runaway calls (also caps vendor spend at $0.05/min).
import { MAX_CALL_MS, hangupXaiCall } from "./voiceGuards";

const XAI_REALTIME_WS = "wss://api.x.ai/v1/realtime";

/**
 * Until 2026-12-24 a caller who rang back to say "stop calling me" was told
 * nothing would be done about it: only the calls we place could record it.
 */
const DO_NOT_CALL_RULE =
  "If the caller asks not to be called again, apologise, call mark_do_not_call, and once it is recorded confirm they will not be called again.";

type BridgeOpts = {
  workspaceId: number;
  agentId: number;
  callRowId: number;
  xaiCallId: string;
};

async function finalizeRow(
  callRowId: number,
  patch: { status: "completed" | "failed"; outcome?: string | null; transcript?: string[]; startedAtMs?: number },
): Promise<void> {
  try {
    const db = await getDb();
    if (!db) return;
    const [row] = await db.select({ startedAt: voiceCalls.startedAt }).from(voiceCalls).where(eq(voiceCalls.id, callRowId)).limit(1);
    const started = patch.startedAtMs ?? (row?.startedAt ? new Date(row.startedAt).getTime() : null);
    const ended = new Date();
    await db
      .update(voiceCalls)
      .set({
        status: patch.status,
        outcome: patch.outcome?.slice(0, 8000) ?? null,
        ...transcriptFields(patch.transcript ?? []),
        endedAt: ended,
        durationSec: started ? Math.max(0, Math.round((ended.getTime() - started) / 1000)) : null,
      })
      .where(eq(voiceCalls.id, callRowId));
  } catch (e) {
    console.error("[VoiceBridge] finalize failed:", e);
  }
}

/**
 * Answer an inbound call. Fire-and-forget from the webhook (the webhook must
 * ACK xAI quickly); all outcomes land on the voice_calls row.
 */
export function answerInboundCall(opts: BridgeOpts): void {
  void (async () => {
    const db = await getDb();
    if (!db) return;

    const [agent] = await db.select().from(voiceAgents).where(eq(voiceAgents.id, opts.agentId)).limit(1);
    if (!agent) {
      await finalizeRow(opts.callRowId, { status: "failed", outcome: "Agent no longer exists" });
      return;
    }
    const [ws] = await db
      .select({ enc: workspaceSettings.xaiApiKeyEnc, model: workspaceSettings.xaiVoiceModel })
      .from(workspaceSettings)
      .where(eq(workspaceSettings.workspaceId, opts.workspaceId))
      .limit(1);
    // Its own key, or one another workspace lends it (services/keyShares).
    const apiKey = tryDecryptSecret(ws?.enc) || (await linkedKey(opts.workspaceId, "xai"));
    if (!apiKey) {
      await finalizeRow(opts.callRowId, { status: "failed", outcome: "No xAI API key configured — call not answered" });
      return;
    }
    /**
     * 🔴 THIS NAME IS SPOKEN TO A LIVE CALLER. `buildCallBackInstructions` puts it
     * in the agent's system prompt as "an AI assistant answering calls for
     * {ownerName} at {company}" — so an agent whose owner has left the
     * company introduces itself on their behalf, out loud, to a customer.
     *
     * A DELETED member happened to be safe by accident (no users row, so the
     * lookup returned nothing). A DEACTIVATED one was not: the users row
     * survives, so the name kept being spoken. Membership is the question, not
     * whether a user row exists.
     *
     * With no active owner the clause is omitted entirely — the prompt already
     * handles null by dropping it, and an assistant that simply doesn't name
     * anyone is correct, where one naming a leaver is not.
     */
    let ownerName: string | null = null;
    const voiceOwnerUserId = await activeOwnerOrNull(agent.workspaceId, agent.ownerUserId);
    if (voiceOwnerUserId) {
      const [owner] = await db.select({ name: users.name }).from(users).where(eq(users.id, voiceOwnerUserId)).limit(1);
      ownerName = owner?.name ?? null;
    }
    const [workspace] = await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, agent.workspaceId)).limit(1);
    // The caller hears the workspace's own company facts and voice (owner ask
    // 2026-09-24: every AI communication informed by the workspace's messaging).
    const brand = await buildBrandContext(agent.workspaceId).catch(() => "");

    // Documents in the knowledge base: the agent may search them (2026-10-05).
    const canSearch = await hasKnowledge(agent.workspaceId);

    // What the team already knows about the caller, when their number matched
    // a contact, lead or person (2026-10-05). Fenced as information.
    const [callRow] = await db.select({ relatedType: voiceCalls.relatedType, relatedId: voiceCalls.relatedId, fromNumber: voiceCalls.fromNumber }).from(voiceCalls).where(eq(voiceCalls.id, opts.callRowId)).limit(1);
    const customer = await callerIsCustomer(agent.workspaceId, callRow?.relatedType, callRow?.relatedId);
    const script = buildCallBackInstructions({ agentName: agent.name, ownerName, companyName: workspace?.name ?? "", agentInstructions: agent.instructions, canSearch, customer });
    const personId = await personIdForRecord(agent.workspaceId, callRow?.relatedType, callRow?.relatedId);
    const history = personId ? await buildPersonHistory(agent.workspaceId, personId) : "";
    // The caller's market, when their number matched a record (2026-11-14):
    // the same short spoken brief the outbound agent gets (voiceRelay). An
    // unmatched caller matches nothing, so the agent behaves as before.
    const researchUse = await researchUseFor(agent.workspaceId, "voice", refFromRelated(callRow?.relatedType, callRow?.relatedId));
    const research = (await researchContextFor(agent.workspaceId, researchUse)).block;

    const startedAtMs = Date.now();
    const transcript: string[] = [];
    let opened = false;
    let finalized = false;
    const finishOnce = async (status: "completed" | "failed", note?: string) => {
      if (finalized) return;
      finalized = true;
      turns.stop();
      clearTimeout(capTimer);
      /**
       * Whatever ended our side, end xAI's too. Closing the socket does not
       * end a SIP call, so a dropped socket used to leave the call running
       * with the cap timer already cleared: unbounded minutes on the
       * workspace's key, and a transcript nobody records. When the caller
       * hung up first this is a harmless no-op.
       */
      void hangupXaiCall(apiKey, opts.xaiCallId);
      const digest = transcript.length ? transcript.join("\n") : null;
      await finalizeRow(opts.callRowId, {
        status,
        outcome: [note, digest].filter(Boolean).join("\n\n") || null,
        transcript,
        startedAtMs,
      });
      // Completed calls that matched a CRM record land on its timeline as a
      // real `call` activity (no-op when unmatched).
      if (status === "completed") {
        await logCallActivity(opts.callRowId, agent.name).catch((e) =>
          console.error("[VoiceBridge] activity log failed:", e),
        );
        await fileCallMessage(opts.callRowId).catch((e) => console.error("[VoiceBridge] message not filed:", e));
        void summarizeCall(opts.callRowId);
      }
    };

    const sock = new WebSocket(`${XAI_REALTIME_WS}?call_id=${encodeURIComponent(opts.xaiCallId)}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    // Function calls (the knowledge search) answered on this socket.
    const turns = new ToolTurns((e) => { if (sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify(e)); });

    const capTimer = setTimeout(() => {
      // REST hangup is authoritative (finishOnce sends it); closing the WS
      // alone doesn't end the call.
      void finishOnce("completed", "Call ended by 30-minute safety cap.");
      try { sock.close(); } catch { /* noop */ }
    }, MAX_CALL_MS);

    sock.on("open", () => {
      opened = true;
      const instructions = [script, brand, research].filter(Boolean).join("\n\n");
      const session: Record<string, unknown> = {
        voice: agent.voice || "eve",
        // The brand block carries the knowledge base's overview; with
        // documents, the agent can also search them mid-call (2026-10-05).
        instructions: [instructions, historyBlock(history), canSearch ? knowledgeSearchRule(ownerName) : "", DO_NOT_CALL_RULE].filter(Boolean).join("\n\n"),
        turn_detection: { type: "server_vad" },
        reasoning: VOICE_REASONING,
        tools: [...(canSearch ? [knowledgeSearchTool()] : []), takeMessageTool(), doNotCallTool()],
      };
      const languageHint = agent.languageHint?.trim();
      if (languageHint) {
        session.audio = { input: { transcription: { language_hint: languageHint } } };
      }
      sock.send(JSON.stringify({ type: "session.update", session }));
      // Trigger the greeting — the agent speaks first on a call-back.
      sock.send(JSON.stringify({ type: "response.create" }));
    });

    sock.on("message", (buf: WebSocket.RawData) => {
      try {
        const evt = JSON.parse(buf.toString());
        turns.onEvent(String(evt?.type ?? ""));
        // The knowledge-base search, and "don't call me again".
        if (evt?.type === "response.function_call_arguments.done") {
          const name = String(evt.name ?? "");
          let query = "";
          try { query = String(JSON.parse(String(evt.arguments ?? "{}"))?.query ?? "").trim().slice(0, 300); } catch { /* malformed: empty query */ }
          void turns.run(String(evt.call_id ?? ""), async () => {
            if (name === "search_knowledge") return knowledgeToolResult(query, query ? await searchKnowledge(agent.workspaceId, query, 3) : []);
            if (name === "take_message") {
              let args: unknown = {};
              try { args = JSON.parse(String(evt.arguments ?? "{}")); } catch { /* malformed: nothing said */ }
              const m = messageFromArgs(args, callRow?.fromNumber ?? null);
              if ("error" in m) return { ok: false, error: m.error };
              await saveCallMessage(opts.callRowId, m.message);
              transcript.push(`[Message taken: ${m.message.about}]`);
              return { ok: true };
            }
            if (name === "mark_do_not_call") {
              if (!callRow?.fromNumber) return { ok: false, error: "The caller's number is hidden. Ask which number not to call, and say the team will see to it." };
              await suppressNumber(agent.workspaceId, callRow.fromNumber, "asked_on_call", personId, null);
              transcript.push("[Asked not to be called again: number added to the do-not-call list]");
              return { ok: true };
            }
            return { ok: false, error: `Unknown tool ${name}` };
          });
        }
        if (evt?.type === "session.created") {
          void (async () => {
            const dbi = await getDb();
            await dbi?.update(voiceCalls).set({ status: "in_progress" }).where(eq(voiceCalls.id, opts.callRowId));
          })();
        }
        // Best-effort transcript: item texts + audio transcripts.
        if (evt?.type === "conversation.item.created" && evt.item?.content) {
          const role = evt.item.role ?? "unknown";
          for (const c of evt.item.content) {
            const text = c?.text ?? c?.transcript;
            if (typeof text === "string" && text.trim()) transcript.push(`${role}: ${text.trim()}`);
          }
        }
        if (evt?.type === "response.output_audio_transcript.done" && typeof evt.transcript === "string") {
          transcript.push(`assistant: ${evt.transcript.trim()}`);
        }
        if (evt?.type === "error") {
          console.error("[VoiceBridge] xAI event error:", JSON.stringify(evt).slice(0, 500));
        }
      } catch {
        /* non-JSON frame — ignore */
      }
    });

    sock.on("close", () => {
      void finishOnce(opened ? "completed" : "failed", opened ? undefined : "WebSocket closed before the session was established");
    });
    sock.on("error", (err: Error) => {
      console.error("[VoiceBridge] WS error:", err.message);
      void finishOnce(opened ? "completed" : "failed", `Bridge error: ${err.message}`);
    });
  })().catch(async (e) => {
    console.error("[VoiceBridge] fatal:", e);
    await finalizeRow(opts.callRowId, { status: "failed", outcome: `Bridge crashed: ${e instanceof Error ? e.message : String(e)}` });
  });
}
