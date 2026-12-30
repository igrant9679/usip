/**
 * The token in a "confirm your email" link (audit 2026-10-20, F1; reworked
 * 2026-12-30).
 *
 * It used to be a random string whose hash sat on the account, one at a time.
 * So Resend killed the link already in the inbox, and once the address was
 * confirmed the hash was gone: a second press, an older email and a day-old
 * link all got the same refusal, and someone already confirmed was told to
 * press a Resend button they no longer had.
 *
 * Now it is signed, like a sign-in email change (emailChangeToken.ts), and
 * says which account it is for, which address it proves and when it runs out.
 * Every link sent in the last day works, and one opened later can still be
 * told apart: already confirmed, run out, or not ours. It is honoured only
 * while the account has the address it was sent to. The address itself is not
 * in the token (links end up in browser histories), only a digest of it.
 */
import { createHash, createHmac, timingSafeEqual } from "crypto";

/** A day: long enough to find the mail tomorrow morning; after that the link offers a new one. */
export const EMAIL_VERIFY_TTL_MS = 24 * 60 * 60 * 1000;

export type EmailVerifyClaim = { userId: number; emailKey: string; expired: boolean };

function secret(): string {
  const k = process.env.JWT_SECRET || process.env.ENCRYPTION_KEY || "";
  if (!k && process.env.NODE_ENV === "production") throw new Error("No server secret for email confirmation links");
  return `email-verify:${k || "dev-only"}`;
}

const sign = (payload: string) => createHmac("sha256", secret()).update(payload).digest("base64url");

/** What a token carries in place of the address it was sent to. */
export function emailVerifyKey(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase(), "utf8").digest("base64url").slice(0, 22);
}

export function makeEmailVerifyToken(c: { userId: number; email: string }, nowMs = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({ u: c.userId, e: emailVerifyKey(c.email), x: nowMs + EMAIL_VERIFY_TTL_MS }), "utf8").toString("base64url");
  return `${payload}.${sign(payload)}`;
}

/** The claim in a token, run out or not; null when it is malformed or not one of ours. */
export function readEmailVerifyToken(token: string, nowMs = Date.now()): EmailVerifyClaim | null {
  const [payload, sig, extra] = String(token ?? "").split(".");
  if (!payload || !sig || extra !== undefined) return null;
  const want = Buffer.from(sign(payload));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const o = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!Number.isInteger(o.u) || typeof o.e !== "string" || typeof o.x !== "number") return null;
    return { userId: o.u, emailKey: o.e, expired: o.x <= nowMs };
  } catch {
    return null;
  }
}
