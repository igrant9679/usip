/**
 * Claude connector tokens (MissionForge review section 5, step 6): each
 * person lists, makes and revokes their own. The token comes back once, from
 * create; list never returns it, only a name and its last four characters.
 */
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router } from "../_core/trpc";
import { workspaceProcedure } from "../_core/workspace";
import { getDb } from "../db";
import { recordAudit } from "../audit";
import { appUrl } from "../appUrl";
import { createToken, listTokens, revokeToken } from "../services/mcpTokens";

async function dbOrThrow() {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
  return db;
}

export const mcpTokensRouter = router({
  list: workspaceProcedure.query(async ({ ctx }) => ({
    url: appUrl("/api/mcp"),
    tokens: await listTokens(await dbOrThrow(), ctx.workspace.id, ctx.user.id),
  })),

  create: workspaceProcedure.input(z.object({ name: z.string().trim().min(1).max(80) })).mutation(async ({ ctx, input }) => {
    const db = await dbOrThrow();
    const made = await createToken(db, ctx.workspace.id, ctx.user.id, input.name)
      .catch((e: Error) => { throw new TRPCError({ code: "BAD_REQUEST", message: e.message }); });
    await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "create", entityType: "mcp_token", entityId: made.id, after: { name: input.name } });
    return { id: made.id, token: made.token, url: appUrl("/api/mcp") };
  }),

  revoke: workspaceProcedure.input(z.object({ id: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    const ok = await revokeToken(await dbOrThrow(), ctx.workspace.id, ctx.user.id, input.id);
    if (!ok) throw new TRPCError({ code: "NOT_FOUND", message: "That token isn't one of yours, or it's already revoked." });
    await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "delete", entityType: "mcp_token", entityId: input.id });
    return { ok: true };
  }),
});
