/**
 * GET /api/workspace-export?workspaceId=N — the "Download everything" file
 * (services/workspaceExport). A plain GET, so the browser saves it as it
 * arrives; the screen asks dangerZone.exportUrl first, which says no in words
 * a person reads. Every check is made again here.
 *
 * Who: a super admin of the workspace who may export data. An ended
 * membership does not stop it: that is what the 30 days are for.
 */
import { pipeline } from "node:stream/promises";
import type { Express, Request, Response } from "express";
import { TRPCError } from "@trpc/server";
import { EXPORT_ROLE_MESSAGE, EXPORT_RUNNING_MESSAGE, WORKSPACE_EXPORT_PATH } from "@shared/workspaceExport";
import { canonicalText } from "@shared/canonicalText";
import { sdk } from "./_core/sdk";
import { couldNotCheckSession } from "./_core/sessionCheck";
import { clientIpOf } from "./_core/clientIp";
import { resolveWorkspace, workspaceGateRefusal } from "./_core/workspace";
import { checkPermission } from "./db";
import { recordAudit } from "./audit";
import { seesVendorNames } from "./services/prospectPool";
import { workspaceExportStream } from "./services/workspaceExport";

/** Workspaces with a download running on this server: one at a time each, since it reads every table. */
const running = new Set<number>();
export const isExportRunning = (workspaceId: number) => running.has(workspaceId);

export async function handleWorkspaceExport(req: Request, res: Response): Promise<void> {
  // A page elsewhere must not start it in someone's browser.
  if (req.headers["sec-fetch-site"] === "cross-site") { res.status(403).send("Open this from Velocity."); return; }
  let user: Awaited<ReturnType<typeof sdk.authenticateRequest>>;
  try {
    user = await sdk.authenticateRequest(req);
  } catch (e) {
    if (couldNotCheckSession(e)) res.status(503).send("Try again in a moment.");
    else res.status(401).send("Sign in to Velocity first.");
    return;
  }
  const workspaceId = Number(req.query.workspaceId);
  if (!Number.isInteger(workspaceId) || workspaceId <= 0) { res.status(400).send("Which workspace?"); return; }

  let ctx: { workspace: Awaited<ReturnType<typeof resolveWorkspace>>["workspace"]; member: Awaited<ReturnType<typeof resolveWorkspace>>["member"]; user: typeof user };
  try {
    ctx = { ...(await resolveWorkspace(user.id, String(workspaceId))), user };
    const refused = await workspaceGateRefusal(ctx.workspace, ctx.member, user, undefined, clientIpOf(req));
    if (refused) { res.status(403).send(refused); return; }
    if (ctx.member.role !== "super_admin") { res.status(403).send(EXPORT_ROLE_MESSAGE); return; }
    await checkPermission(ctx, "export_data");
  } catch (e) {
    if (e instanceof TRPCError && e.code === "FORBIDDEN") { res.status(403).send(e.message); return; }
    console.error("[WorkspaceExport] could not start:", (e as Error).message);
    res.status(500).send("The download could not start. Try again.");
    return;
  }
  if (running.has(workspaceId)) { res.status(429).send(EXPORT_RUNNING_MESSAGE); return; }

  running.add(workspaceId);
  const abort = new AbortController();
  res.on("close", () => abort.abort());
  try {
    const zip = await workspaceExportStream({
      workspace: ctx.workspace, userId: user.id, seesNames: seesVendorNames(ctx), signal: abort.signal,
    });
    await recordAudit({ workspaceId, actorUserId: user.id, action: "create", entityType: "data_export", entityId: workspaceId, after: { full: true } });
    const name = canonicalText(ctx.workspace.name).replace(/\s+/g, "-") || "workspace";
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="velocity-${name}-${new Date().toISOString().slice(0, 10)}.zip"`);
    res.setHeader("Cache-Control", "no-store");
    await pipeline(zip, res);
  } catch (e) {
    if (!abort.signal.aborted || !res.destroyed) console.error(`[WorkspaceExport] workspace ${workspaceId} did not finish:`, (e as Error).message);
    // Nothing sent yet: say so. Part way: pipeline has cut the connection, so the browser shows a failed download.
    if (!res.headersSent) res.status(500).send("The download could not start. Try again.");
    else if (!res.destroyed) res.destroy();
  } finally {
    running.delete(workspaceId);
  }
}

export function registerWorkspaceExportRoute(app: Express): void {
  app.get(WORKSPACE_EXPORT_PATH, (req, res) => { void handleWorkspaceExport(req, res); });
}
