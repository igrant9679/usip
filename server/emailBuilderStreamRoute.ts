/**
 * Streaming AI rewrite for email-builder blocks.
 *
 *   POST /api/email-builder/rewrite/stream
 *     Headers: x-workspace-id (required)
 *     Body: { content: string, instruction: "rewrite"|"shorten"|"lengthen"|"make_formal"|"make_casual", tone?: string, sectorId?: number, productId?: number }
 *     Returns: text/event-stream — same shape as /api/llm/stream
 *
 * Mirrors the prompt-building logic of `emailTemplates.rewriteBlock` in
 * server/routers/emailBuilder.ts:347. If that prompt changes, update both
 * — intentional duplication to keep the streaming path independent of the
 * tRPC router file.
 */
import type { Express, Request, Response } from "express";
import { HUMAN_COPY_RULES } from "./services/humanCopy";
import { memberMessage, noteFailure } from "./_core/memberError";
import { keepFailure } from "./failedCalls";
import { resolveStreamAuth } from "./_core/streamHelpers";
import { streamLLM } from "./_core/llmStream";

type Instruction = "rewrite" | "shorten" | "lengthen" | "make_formal" | "make_casual";

const INSTRUCTION_MAP: Record<Instruction, string> = {
  rewrite: "Rewrite the following email block content to be more compelling.",
  shorten: "Shorten the following email block content significantly while keeping the key message.",
  lengthen: "Expand the following email block content with more detail and context.",
  make_formal: "Rewrite the following email block content in a formal, professional tone.",
  make_casual: "Rewrite the following email block content in a friendly, conversational tone.",
};

function isInstruction(v: unknown): v is Instruction {
  return typeof v === "string" && v in INSTRUCTION_MAP;
}

export function registerEmailBuilderStreamRoutes(app: Express) {
  app.post(
    "/api/email-builder/rewrite/stream",
    async (req: Request, res: Response) => {
      // ── Auth + workspace ────────────────────────────────────────────────
      // One rule for all five streaming routes — see resolveStreamAuth.
      const auth = await resolveStreamAuth(req, res);
      if (!auth) return;
      const { workspaceId, userId } = auth;

      // ── Validate body ───────────────────────────────────────────────────
      const body = (req.body ?? {}) as { content?: unknown; instruction?: unknown; tone?: unknown; sectorId?: unknown; productId?: unknown };
      if (typeof body.content !== "string" || body.content.length === 0) {
        res.status(400).json({ error: "content (string) is required" });
        return;
      }
      if (!isInstruction(body.instruction)) {
        res.status(400).json({ error: "instruction must be one of: rewrite, shorten, lengthen, make_formal, make_casual" });
        return;
      }
      const tone = typeof body.tone === "string" ? body.tone : undefined;
      // The sector the template is written for, when the writer picked one (only this workspace's are matched).
      const sectorId = Number.isInteger(body.sectorId) && (body.sectorId as number) > 0 ? (body.sectorId as number) : undefined;
      // And the product it is for: one of another workspace is not found, so says nothing.
      const productId = Number.isInteger(body.productId) && (body.productId as number) > 0 ? (body.productId as number) : undefined;

      const systemPrompt = `You are an expert email copywriter. ${tone ? `Write in a ${tone} tone.` : ""} Return only the rewritten content with no extra commentary.

${HUMAN_COPY_RULES}`;
      const userPrompt = `${INSTRUCTION_MAP[body.instruction]}\n\n---\n${body.content}`;

      // ── SSE setup ───────────────────────────────────────────────────────
      res.status(200);
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders?.();

      const send = (event: Record<string, unknown>) => {
        res.write(`data: ${JSON.stringify(event)}\n\n`);
      };

      const abort = new AbortController();
      req.on("close", () => {
        if (!res.writableEnded) abort.abort();
      });

      const heartbeat = setInterval(() => {
        if (!res.writableEnded) res.write(": heartbeat\n\n");
      }, 15_000);

      try {
        for await (const delta of streamLLM({
          task: "outreach",
          sendersBrand: true,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userPrompt },
          ],
          research: sectorId || productId ? { surface: "outreach", sectorId, productId } : undefined,
          workspaceId,
          userId,
          feature: "stream emailBuilder.rewrite",
          signal: abort.signal,
        })) {
          if (res.writableEnded) break;
          send({ type: "delta", text: delta });
        }
        if (!res.writableEnded) send({ type: "done" });
      } catch (err) {
        noteFailure(`[stream] ${req.path}`, err);
        void keepFailure({ userId, workspaceId }, req.path, err);
        if (!res.writableEnded) send({ type: "error", error: memberMessage(err, "Stream failed") });
      } finally {
        clearInterval(heartbeat);
        if (!res.writableEnded) res.end();
      }
    },
  );
}
