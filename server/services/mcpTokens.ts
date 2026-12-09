/**
 * Claude connector tokens (MissionForge review section 5, step 6): one or
 * more per person per workspace. The token is shown once when it is made and
 * only its SHA-256 is kept. A token acts as its person in its workspace and
 * stops working when it is revoked, when the person leaves the workspace or
 * when the workspace is archived.
 */
import crypto from "crypto";
import { and, desc, eq, isNull } from "drizzle-orm";
import { mcpTokens, users, workspaceMembers, workspaces } from "../../drizzle/schema";
import type { getDb } from "../db";
import { affectedRowsOf } from "../_core/claim";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

export const TOKEN_PREFIX = "vlc_";
export const MAX_ACTIVE_TOKENS = 5;
const TOUCH_EVERY_MS = 5 * 60_000;

export const hashToken = (raw: string) => crypto.createHash("sha256").update(raw, "utf8").digest("hex");
export const newToken = () => `${TOKEN_PREFIX}${crypto.randomBytes(32).toString("base64url")}`;
/** A token's shape, checked before any read: prefix and 43 base64url characters. */
export const looksLikeToken = (raw: string) => /^vlc_[A-Za-z0-9_-]{43}$/.test(raw);

export async function createToken(db: Db, workspaceId: number, userId: number, name: string): Promise<{ id: number; token: string }> {
  const active = await db.select({ id: mcpTokens.id }).from(mcpTokens)
    .where(and(eq(mcpTokens.workspaceId, workspaceId), eq(mcpTokens.userId, userId), isNull(mcpTokens.revokedAt)));
  if (active.length >= MAX_ACTIVE_TOKENS) throw new Error(`You have ${MAX_ACTIVE_TOKENS} connector tokens already. Revoke one first.`);
  const token = newToken();
  const ins = await db.insert(mcpTokens).values({
    workspaceId, userId, name: name.trim().slice(0, 80) || "Claude", tokenHash: hashToken(token), tokenHint: token.slice(-4),
  } as never);
  const { insertIdOf } = await import("../_core/insertId");
  return { id: insertIdOf(ins), token };
}

export async function listTokens(db: Db, workspaceId: number, userId: number) {
  return db.select({ id: mcpTokens.id, name: mcpTokens.name, tokenHint: mcpTokens.tokenHint, createdAt: mcpTokens.createdAt, lastUsedAt: mcpTokens.lastUsedAt })
    .from(mcpTokens).where(and(eq(mcpTokens.workspaceId, workspaceId), eq(mcpTokens.userId, userId), isNull(mcpTokens.revokedAt)))
    .orderBy(desc(mcpTokens.id));
}

/** Revoke one of this person's own tokens. */
export async function revokeToken(db: Db, workspaceId: number, userId: number, id: number): Promise<boolean> {
  const res = await db.update(mcpTokens).set({ revokedAt: new Date() } as never)
    .where(and(eq(mcpTokens.id, id), eq(mcpTokens.workspaceId, workspaceId), eq(mcpTokens.userId, userId), isNull(mcpTokens.revokedAt)));
  return affectedRowsOf(res) === 1;
}

export type TokenOwner = { tokenId: number; workspaceId: number; user: typeof users.$inferSelect };

/** Who a presented token acts as, or null. Every condition is checked on every call. */
export async function resolveToken(db: Db, raw: string, now = Date.now()): Promise<TokenOwner | null> {
  if (!looksLikeToken(raw)) return null;
  const [t] = await db.select().from(mcpTokens).where(eq(mcpTokens.tokenHash, hashToken(raw))).limit(1);
  if (!t || t.revokedAt) return null;
  // Belt and braces: the hash matched, so compare it again in constant time.
  const a = Buffer.from(String(t.tokenHash), "hex"), b = Buffer.from(hashToken(raw), "hex");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  // Read fresh, not the 60-second archived-workspace cache the engines use:
  // this decides access, so archiving must cut it off at once.
  const [ws] = await db.select({ archivedAt: workspaces.archivedAt }).from(workspaces).where(eq(workspaces.id, t.workspaceId)).limit(1);
  if (!ws || ws.archivedAt) return null;
  const [m] = await db.select({ id: workspaceMembers.id }).from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, t.workspaceId), eq(workspaceMembers.userId, t.userId), isNull(workspaceMembers.deactivatedAt))).limit(1);
  if (!m) return null;
  const [user] = await db.select().from(users).where(eq(users.id, t.userId)).limit(1);
  if (!user) return null;
  if (!t.lastUsedAt || now - new Date(t.lastUsedAt).getTime() > TOUCH_EVERY_MS) {
    await db.update(mcpTokens).set({ lastUsedAt: new Date(now) } as never).where(and(eq(mcpTokens.id, t.id), eq(mcpTokens.workspaceId, t.workspaceId))).catch(() => undefined);
  }
  return { tokenId: t.id, workspaceId: t.workspaceId, user };
}
