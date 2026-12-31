/**
 * Streaming proposal section generator.
 *
 *   POST /api/proposals/:id/section/:key/stream
 *     Headers: x-workspace-id (required)
 *     Body:    { mode?: "draft" | "refine", instruction?: string, currentDraft?: string }
 *     Returns: text/event-stream — same event shape as /api/llm/stream
 *
 * The brief is built on the server from the proposal, its library and what is
 * already written (services/proposalDraft.ts, proposals step 1, 2026-12-08);
 * the client no longer sends the facts. proposals.generateSectionContent uses
 * the same builder.
 */
import type { Express, Request, Response } from "express";
import { memberMessage, noteFailure } from "./_core/memberError";
import { keepFailure } from "./failedCalls";
import { resolveStreamAuth } from "./_core/streamHelpers";
import { streamLLM } from "./_core/llmStream";
import { researchUseForProposal } from "./services/research/recipient";
import { buildSectionDraft } from "./services/proposalDraft";
import { SECTION_KEY_RE } from "@shared/proposalSections";

export function registerProposalsStreamRoutes(app: Express) {
  app.post(
    "/api/proposals/:id/section/:key/stream",
    async (req: Request, res: Response) => {
      // ── Auth + workspace ────────────────────────────────────────────────
      // One rule for all five streaming routes — see resolveStreamAuth.
      const auth = await resolveStreamAuth(req, res);
      if (!auth) return;
      const { workspaceId, userId, db } = auth;

      // ── Proposal access check ───────────────────────────────────────────
      const proposalId = Number(req.params.id);
      const sectionKey = String(req.params.key);
      if (!Number.isFinite(proposalId) || !SECTION_KEY_RE.test(sectionKey)) {
        res.status(400).json({ error: "Invalid proposal id or section key" });
        return;
      }

      // ── Build the brief (also proves the proposal is in this workspace) ─
      const body = (req.body ?? {}) as { mode?: string; instruction?: unknown; currentDraft?: unknown };
      let brief;
      try {
        brief = await buildSectionDraft(db, {
          workspaceId,
          proposalId,
          sectionKey,
          mode: body.mode === "refine" ? "refine" : "draft",
          instruction: typeof body.instruction === "string" ? body.instruction.slice(0, 2000) : null,
          currentDraft: typeof body.currentDraft === "string" ? body.currentDraft.slice(0, 60000) : null,
        });
      } catch (e) {
        // A key outside this proposal's sections is the caller's mistake; anything else is a missing proposal.
        if ((e as Error).message === "Unknown section") res.status(400).json({ error: "Invalid proposal id or section key" });
        else res.status(404).json({ error: "Proposal not found" });
        return;
      }
      const { system, user } = brief;
      // The client's market research, through the proposal's contact, account or client email.
      const research = await researchUseForProposal(workspaceId, proposalId);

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
          task: "documents",
          sendersBrand: true,
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
          research,
          workspaceId,
          userId,
          feature: "stream proposals.section",
          signal: abort.signal,
        })) {
          if (res.writableEnded) break;
          send({ type: "delta", text: delta });
        }
        if (!res.writableEnded) send({ type: "done", used: brief.used });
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
