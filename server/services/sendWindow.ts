/**
 * The workspace send window, read for the senders (see @shared/sendWindow).
 * Cached for a minute per workspace: every engine tick asks, and the answer
 * changes only when an admin saves Settings (which clears the cache).
 *
 * A read that fails counts as PAUSED, and is not cached (audit 2026-10-20,
 * O50): it used to count as "not paused" for a minute, so a database blip on
 * a paused workspace opened it to every sender until the next read.
 */
import { eq } from "drizzle-orm";
import { workspaceSettings } from "../../drizzle/schema";
import { getDb } from "../db";
import { DEFAULT_SEND_WINDOW, isWithinSendWindow, normalizeSendWindow, type SendWindow } from "@shared/sendWindow";

const TTL_MS = 60_000;
/** `outsideHoursUntil` (ms) is set only while an admin has it on or it has just run out; compare it with now. */
export type WorkspaceSendWindow = { timezone: string; window: SendWindow; paused: boolean; outsideHoursUntil?: number };
const cache = new Map<number, { at: number } & WorkspaceSendWindow>();

export function invalidateSendWindowCache(workspaceId?: number): void {
  if (workspaceId === undefined) cache.clear();
  else cache.delete(workspaceId);
}

export async function getWorkspaceSendWindow(workspaceId: number, nowMs = Date.now()): Promise<WorkspaceSendWindow> {
  const hit = cache.get(workspaceId);
  if (hit && hit.at <= nowMs && nowMs - hit.at < TTL_MS) { const { at: _at, ...sw } = hit; return sw; }
  let tz = "UTC";
  let window: SendWindow = DEFAULT_SEND_WINDOW;
  let paused = false;
  let outsideHoursUntil: number | undefined;
  try {
    const db = await getDb();
    if (!db) throw new Error("no database");
    const [row] = await db.select({
      timezone: workspaceSettings.timezone,
      startHour: workspaceSettings.sendWindowStartHour,
      endHour: workspaceSettings.sendWindowEndHour,
      days: workspaceSettings.sendWindowDays,
      pausedAt: workspaceSettings.outboundPausedAt,
      outsideHoursUntil: workspaceSettings.outsideHoursUntil,
    }).from(workspaceSettings).where(eq(workspaceSettings.workspaceId, workspaceId)).limit(1);
    if (row) {
      tz = row.timezone || "UTC";
      window = normalizeSendWindow({ startHour: row.startHour, endHour: row.endHour, days: row.days });
      paused = !!row.pausedAt;
      if (row.outsideHoursUntil) outsideHoursUntil = new Date(row.outsideHoursUntil).getTime();
    }
  } catch (e) {
    // Fail to the default window, never to "always open": a read failure
    // must not become a 3 AM send. And to paused: an unreadable pause may be
    // on, so nothing goes until a read says otherwise. Not cached, so the
    // next ask reads again.
    console.error(`[SendWindow] read failed for workspace ${workspaceId}:`, (e as Error).message);
    return { timezone: tz, window, paused: true };
  }
  const sw: WorkspaceSendWindow = { timezone: tz, window, paused, ...(outsideHoursUntil === undefined ? {} : { outsideHoursUntil }) };
  cache.set(workspaceId, { at: nowMs, ...sw });
  return sw;
}

/** Has an admin switched on sending outside business hours, and has it not run out? */
export function outsideHoursOn(sw: WorkspaceSendWindow, nowMs: number): boolean {
  return sw.outsideHoursUntil !== undefined && nowMs < sw.outsideHoursUntil;
}

/** The whole answer: not paused, and inside the hours or allowed outside them. */
export function sendWindowOpen(sw: WorkspaceSendWindow, nowMs: number): boolean {
  // Pause all outbound (owner ask 2026-09-28): the window stays shut, whatever else is on.
  if (sw.paused) return false;
  return outsideHoursOn(sw, nowMs) || isWithinSendWindow(nowMs, sw.timezone, sw.window);
}

/** For a sequence's own hours: may they be passed over right now? Never while paused. */
export async function maySendOutsideHours(workspaceId: number, nowMs = Date.now()): Promise<boolean> {
  const sw = await getWorkspaceSendWindow(workspaceId, nowMs);
  return !sw.paused && outsideHoursOn(sw, nowMs);
}

/** May Velocity send to prospects on its own in this workspace right now? */
export async function inSendWindow(workspaceId: number, nowMs = Date.now()): Promise<boolean> {
  return sendWindowOpen(await getWorkspaceSendWindow(workspaceId, nowMs), nowMs);
}
