/**
 * Failures on our side that a member met, kept with the errors their browser
 * reports (2026-12-31).
 *
 * The member reads "Something went wrong" and the log had one line that nobody
 * looks at, so an admin asking "what went wrong for them this morning?" had
 * nowhere to look. The same words as that line (memberError.ts) now go to
 * client_errors with kind "server", and Engine status lists them.
 *
 * What is kept: the call's name (never its input), what failed and where in
 * our code, the workspace and the person. Emails, query strings and tokens are
 * taken out as they are from a browser's report, and a reply that could not be
 * read is not quoted. The same failure of the same call for the same person
 * counts once in five minutes: a page that asks again by itself is one
 * failure, not forty.
 *
 * A visitor's failures too, on a booking page, a form, a landing page, the
 * website chat, an invitation, an agreement or a proposal: they have no
 * account and nobody to tell, so a person who could not book was simply gone.
 * Those are kept with kind "visitor", and the workspace's owner gets one
 * notice a day for each of those places.
 */
import { and, eq, gte } from "drizzle-orm";
import type { TRPCError } from "@trpc/server";
import type { TrpcContext } from "./_core/context";
import { VISITOR_PLACES, visitorPlaceOf } from "@shared/visitorPlaces";
import { clientErrors, notifications } from "../drizzle/schema";
import { workspaceNotifyUserId } from "./_core/activeMembers";
import { clientIpOf } from "./_core/clientIp";
import { failureWords, noteFailedCall } from "./_core/memberError";
import { visitedWorkspaceOf } from "./_core/requestContext";
import { workspaceDoorRefusal } from "./_core/workspace";
import { allowForUser, scrubClientText } from "./clientErrors";
import { getDb } from "./db";
import { deployedCommit } from "./health";

const AGAIN_AFTER_MS = 5 * 60_000;
const REMEMBERED_MAX = 5000;
const lastKept = new Map<string, number>();

function countsNow(key: string, now: number): boolean {
  const last = lastKept.get(key);
  if (last !== undefined && now - last < AGAIN_AFTER_MS) return false;
  if (lastKept.size >= REMEMBERED_MAX) lastKept.clear(); // a bound on memory, not a policy
  lastKept.set(key, now);
  return true;
}
export function resetKeptFailures(): void { lastKept.clear(); }

/** Never throws and never rejects: what failed has already been answered. Says whether it was stored. */
export async function keepFailure(
  who: { userId: number; workspaceId: number },
  where: string,
  e: unknown,
  opts: { now?: number; visitor?: boolean; /** For a caller nobody has checked yet: may this person's report be stored there? */ allowed?: () => Promise<boolean> } = {},
): Promise<boolean> {
  try {
    const words = failureWords(e);
    if (!words) return false;
    const message = scrubClientText(words.what).trim().slice(0, 500);
    const now = opts.now ?? Date.now();
    if (!message || !countsNow(`${who.workspaceId}:${who.userId}:${where}:${message}`, now)) return false;
    if (opts.allowed && !(await opts.allowed())) return false;
    const db = await getDb();
    if (!db) return false;
    await db.insert(clientErrors).values({
      workspaceId: who.workspaceId, userId: who.userId, kind: opts.visitor ? "visitor" : "server", message,
      path: where.slice(0, 255), stack: scrubClientText(words.frames.join("\n")).slice(0, 4000) || null,
      release: deployedCommit().slice(0, 40), createdAt: new Date(now),
    });
    return true;
  } catch (err) {
    console.warn("[FailedCall] could not record:", (err as Error).message);
    return false;
  }
}

const DAY_MS = 24 * 60 * 60_000;

/** A failure a visitor met on one of the workspace's public pages. Never throws. */
export async function keepVisitorFailure(workspaceId: number, where: string, e: unknown, now: number = Date.now()): Promise<void> {
  // A visitor has no id, so the workspace's own number, negative, stands in for the limit of 20 in ten minutes.
  if (!allowForUser(-workspaceId, now)) return;
  if (!(await keepFailure({ userId: 0, workspaceId }, where, e, { now, visitor: true }))) return;
  try {
    const db = await getDb();
    const userId = await workspaceNotifyUserId(workspaceId);
    if (!db || !userId) return;
    const place = VISITOR_PLACES[visitorPlaceOf(where)];
    const title = `Something failed for a visitor on ${place}`;
    const [told] = await db.select({ id: notifications.id }).from(notifications)
      .where(and(eq(notifications.workspaceId, workspaceId), eq(notifications.userId, userId), eq(notifications.title, title), gte(notifications.createdAt, new Date(now - DAY_MS)))).limit(1);
    // The five-minute memory too: two failures at once both find nobody told yet.
    if (told || !countsNow(`told:${workspaceId}:${title}`, now)) return;
    await db.insert(notifications).values({
      workspaceId, userId, kind: "system", title,
      body: "Velocity could not do what they asked, and they were told to try again. Engine status shows what failed and how often. You get this at most once a day for each place.",
      relatedType: "engine_status", createdAt: new Date(now),
    });
  } catch (err) {
    console.warn("[FailedCall] could not tell the workspace:", (err as Error).message);
  }
}

/** tRPC's onError: the log line, and the record for the member's own workspace. */
export async function failedCall({ error, path, ctx }: { error: TRPCError; path?: string; ctx?: TrpcContext }): Promise<void> {
  noteFailedCall({ error, path });
  if (error.code !== "INTERNAL_SERVER_ERROR") return;
  const visited = visitedWorkspaceOf(error);
  if (visited) return keepVisitorFailure(visited, path ?? "unknown", error);
  if (!ctx?.user) return;
  const header = ctx.req.headers["x-workspace-id"];
  const workspaceId = Number(Array.isArray(header) ? header[0] : header);
  if (!Number.isInteger(workspaceId) || workspaceId <= 0) return;
  const { user, req } = ctx;
  await keepFailure({ userId: user.id, workspaceId }, path ?? "unknown", error, {
    // The header is only what the browser says: a report goes to a workspace its sender is in.
    allowed: async () => {
      const db = await getDb();
      return !!db && !(await workspaceDoorRefusal(db, user, workspaceId, clientIpOf(req)));
    },
  });
}
