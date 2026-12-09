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
import { OAuthError, approveAuthorization, checkAuthorization, denyAuthorization, listConnectedApps, revokeConnectedApp } from "../services/mcpOAuth";

/** The authorization request as the consent page received it, passed through untouched. */
const authorizeInput = z.object({
  response_type: z.string().max(20).optional(),
  client_id: z.string().max(64).optional(),
  redirect_uri: z.string().max(500).optional(),
  code_challenge: z.string().max(128).optional(),
  code_challenge_method: z.string().max(10).optional(),
  state: z.string().max(500).optional(),
  scope: z.string().max(200).optional(),
  resource: z.string().max(500).optional(),
});

const asTrpc = (e: unknown): never => {
  if (e instanceof OAuthError) throw new TRPCError({ code: "BAD_REQUEST", message: e.message });
  throw e;
};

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

  /** The consent page: which app is asking, and where it will send you back. */
  describeAuthorization: workspaceProcedure.input(authorizeInput).query(async ({ input }) => {
    const ok = await checkAuthorization(await dbOrThrow(), input).catch(asTrpc);
    return { clientName: ok.clientName, redirectHost: ok.redirectHost };
  }),

  /** Yes: a one-time code for this person in this workspace. Returns where to send the browser. */
  approveAuthorization: workspaceProcedure.input(authorizeInput).mutation(async ({ ctx, input }) => {
    const db = await dbOrThrow();
    const redirect = await approveAuthorization(db, ctx.workspace.id, ctx.user.id, input).catch(asTrpc);
    await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "create", entityType: "mcp_oauth_grant", entityId: 0, after: { clientId: input.client_id } });
    return { redirect };
  }),

  /** No: back to the app with access_denied. */
  denyAuthorization: workspaceProcedure.input(authorizeInput).mutation(async ({ input }) => ({
    redirect: await denyAuthorization(await dbOrThrow(), input).catch(asTrpc),
  })),

  /** Apps you connected by signing in, in this workspace. */
  connectedApps: workspaceProcedure.query(async ({ ctx }) => listConnectedApps(await dbOrThrow(), ctx.workspace.id, ctx.user.id)),

  disconnectApp: workspaceProcedure.input(z.object({ id: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    const ok = await revokeConnectedApp(await dbOrThrow(), ctx.workspace.id, ctx.user.id, input.id);
    if (!ok) throw new TRPCError({ code: "NOT_FOUND", message: "That app isn't connected with your sign-in, or it's already disconnected." });
    await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "delete", entityType: "mcp_oauth_grant", entityId: input.id });
    return { ok: true };
  }),

  revoke: workspaceProcedure.input(z.object({ id: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    const ok = await revokeToken(await dbOrThrow(), ctx.workspace.id, ctx.user.id, input.id);
    if (!ok) throw new TRPCError({ code: "NOT_FOUND", message: "That token isn't one of yours, or it's already revoked." });
    await recordAudit({ workspaceId: ctx.workspace.id, actorUserId: ctx.user.id, action: "delete", entityType: "mcp_token", entityId: input.id });
    return { ok: true };
  }),
});
