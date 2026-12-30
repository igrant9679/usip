/**
 * Email verification for self-registered accounts (audit 2026-10-20, F1;
 * final pass 2026-11-07), and the sign-up policy it completes (F2).
 *
 * Register gave a session with no confirmation email. Now a stranger's new
 * account is marked as waiting, a signed link goes out through the system
 * sender a password reset uses (honouring the outbound pause), the
 * account shows a banner with Resend until it is opened, and accepting an
 * invitation, completing a password reset or confirming a new sign-in email
 * verifies it too. Every existing account counts as verified (migration
 * 0312's idempotent backfill).
 *
 * The register route runs for real on an ephemeral port against the SQL fake
 * with real membership rows.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => ({
  db: null as any,
  sent: [] as Array<{ ws: number; to: string; subject: string; html: string }>,
}));
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./emailDelivery", async (a) => ({
  ...(await a<typeof import("./emailDelivery")>()),
  sendSystemEmail: async (ws: number, msg: any) => { h.sent.push({ ws, ...msg }); return { ok: true }; },
}));

import express from "express";
import bcrypt from "bcryptjs";
import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { registerPasswordAuthRoutes } from "./passwordAuth";
import { appRouter } from "./routers";
import { publicUser } from "./_core/safeProjections";
import { resetAccountLockouts } from "./services/accountLockout";
import { hashResetToken } from "./services/passwordReset";
import { makeEmailChangeToken } from "./services/emailChangeToken";
import { isEmailVerificationPending } from "./services/accountEmailVerification";
import { EMAIL_VERIFY_TTL_MS, emailVerifyKey, makeEmailVerifyToken, readEmailVerifyToken } from "./services/emailVerifyToken";
import { invalidateSendWindowCache } from "./services/sendWindow";

const root = join(__dirname, "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];
const userBy = (email: string) => rows("users").find((u) => u.email === email);
const between = (src: string, from: string, to: string) => {
  const a = src.indexOf(from);
  expect(a, `anchor "${from}"`).toBeGreaterThan(-1);
  const b = src.indexOf(to, a + from.length);
  expect(b, `anchor "${to}"`).toBeGreaterThan(-1);
  return src.slice(a, b);
};

let base = "";
let server: ReturnType<ReturnType<typeof express>["listen"]>;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  registerPasswordAuthRoutes(app);
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server?.close(); });

async function post(path: string, body: Record<string, unknown>) {
  const res = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
}
/** The mail is sent after the answer; wait for it. */
async function settle() {
  for (let i = 0; i < 100 && h.sent.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
}
const linkToken = (html: string) => decodeURIComponent(/verify-email\?token=([^"&]+)/.exec(html)![1]);

function caller(userId: number | null) {
  const user = userId == null ? null : rows("users").find((u) => u.id === userId);
  return appRouter.createCaller({
    user,
    req: { protocol: "https", headers: {}, socket: { remoteAddress: "127.0.0.1" } },
    res: { clearCookie: () => {}, cookie: () => {} },
  } as unknown as TrpcContext);
}

const PLATFORM_WS = 7;
beforeEach(() => {
  resetAccountLockouts();
  // The pause is read through a short cache; each test starts from the rows it seeds.
  invalidateSendWindowCache();
  h.sent = [];
  h.db = makeSqlFakeDb({ realMembers: true });
  // The platform owner (users.role = "admin") and the workspace they own:
  // the sender for a stranger who belongs nowhere.
  rows("users").push({ id: 99, openId: "local:99", name: "Platform", email: "owner@platform.example", role: "admin", passwordHash: "x", sessionVersion: 0, createdAt: new Date() });
  rows("users").push({ id: 98, openId: "local:98", name: "Client", email: "client@client.example", role: "user", passwordHash: "x", sessionVersion: 0, createdAt: new Date() });
  rows("workspaces").push(
    { id: 3, name: "A client", slug: "client", ownerUserId: 98, archivedAt: null, plan: "trial" },
    { id: PLATFORM_WS, name: "Platform", slug: "platform", ownerUserId: 99, archivedAt: null, plan: "trial" },
  );
});

describe("a stranger who registers must confirm the address", () => {
  it("the new account waits on a link, which goes to that address through the platform's sender", async () => {
    const out = await post("/api/auth/register", { email: "New.Person@Example.com", password: "a long enough password", name: "New Person" });
    expect(out.status).toBe(200);
    expect(out.body.emailVerificationPending).toBe(true);
    const u = userBy("new.person@example.com");
    expect(u.emailVerifiedAt).toBeNull();
    expect(u.emailVerifyTokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(isEmailVerificationPending(u)).toBe(true);
    await settle();
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatchObject({ ws: PLATFORM_WS, to: "new.person@example.com" });
    // The link names the account and the address it proves, for a day. Nothing
    // on the row can be turned into it, and the address isn't readable in it.
    const token = linkToken(h.sent[0].html);
    expect(readEmailVerifyToken(token)).toEqual({ userId: u.id, emailKey: emailVerifyKey("new.person@example.com"), expired: false });
    expect(hashResetToken(token)).not.toBe(u.emailVerifyTokenHash);
    expect(Buffer.from(token.split(".")[0], "base64url").toString("utf8")).not.toContain("example.com");
    expect((h.sent[0] as any).logPreview).toContain("link withheld");
  });

  it("auth.me says so, and never hands out the hash", async () => {
    await post("/api/auth/register", { email: "a@example.com", password: "a long enough password" });
    const me = publicUser(userBy("a@example.com"))!;
    expect(me.emailVerificationPending).toBe(true);
    expect(JSON.stringify(me)).not.toContain(userBy("a@example.com").emailVerifyTokenHash);
    // Every account without a pending link counts as verified.
    expect(publicUser(rows("users").find((r) => r.id === 98))!.emailVerificationPending).toBe(false);
  });

  it("opening the link verifies the account, and opening it again says it is already confirmed", async () => {
    await post("/api/auth/register", { email: "b@example.com", password: "a long enough password" });
    await settle();
    const token = linkToken(h.sent[0].html);
    expect(await caller(null).accountVerification.confirm({ token })).toEqual({ ok: true, email: "b@example.com", already: false });
    const u = userBy("b@example.com");
    const at = u.emailVerifiedAt;
    expect(at).toBeInstanceOf(Date);
    expect(u.emailVerifyTokenHash).toBeNull();
    expect(isEmailVerificationPending(u)).toBe(false);
    expect(await caller(null).accountVerification.confirm({ token })).toEqual({ ok: true, email: "b@example.com", already: true });
    expect(userBy("b@example.com").emailVerifiedAt).toBe(at);
    // However old the link is by then.
    const old = makeEmailVerifyToken({ userId: u.id, email: "b@example.com" }, Date.now() - 40 * EMAIL_VERIFY_TTL_MS);
    expect(await caller(null).accountVerification.confirm({ token: old })).toMatchObject({ already: true });
  });

  it("a link past its day verifies nothing, and says that rather than that it is no good", async () => {
    await post("/api/auth/register", { email: "c@example.com", password: "a long enough password" });
    await settle();
    const { id } = userBy("c@example.com");
    const token = makeEmailVerifyToken({ userId: id, email: "c@example.com" }, Date.now() - EMAIL_VERIFY_TTL_MS - 1000);
    await expect(caller(null).accountVerification.confirm({ token })).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: expect.stringContaining("more than a day old") });
    expect(isEmailVerificationPending(userBy("c@example.com"))).toBe(true);
    // A minute inside the day it still works.
    const inTime = makeEmailVerifyToken({ userId: id, email: "c@example.com" }, Date.now() - EMAIL_VERIFY_TTL_MS + 60_000);
    expect(await caller(null).accountVerification.confirm({ token: inTime })).toMatchObject({ already: false });
  });

  it("a made-up, altered or half-copied link, or one for another address, verifies nothing and sends nothing", async () => {
    await post("/api/auth/register", { email: "c2@example.com", password: "a long enough password" });
    await settle();
    const u = userBy("c2@example.com");
    const good = linkToken(h.sent[0].html);
    const [payload, sig] = good.split(".");
    // This account and address, given another month, under the link's own
    // signature: only checking the signature refuses it. The same payload
    // signed for a sign-in email change is refused by the separate secret.
    const longer = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, "base64url").toString("utf8")), x: Date.now() + 30 * EMAIL_VERIFY_TTL_MS }), "utf8").toString("base64url");
    const otherSecret = `email-change:${process.env.JWT_SECRET || process.env.ENCRYPTION_KEY || "dev-only"}`;
    const signedForOther = createHmac("sha256", otherSecret).update(payload).digest("base64url");
    const bad = [
      "", "f".repeat(64), payload, `${payload}.`, `${longer}.${sig}`, `${payload}.${signedForOther}`, good.slice(0, -4), `${good}.x`,
      makeEmailVerifyToken({ userId: u.id, email: "someone.else@example.com" }),
      makeEmailVerifyToken({ userId: 123_456, email: "c2@example.com" }),
      // A sign-in email change is signed too, for something else.
      makeEmailChangeToken({ userId: u.id, oldEmail: "c2@example.com", newEmail: "c2@example.com" }),
    ];
    for (const token of bad) {
      await expect(caller(null).accountVerification.confirm({ token }), token).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("This link doesn't work") });
      await expect(caller(null).accountVerification.resendFromLink({ token }), token).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(isEmailVerificationPending(userBy("c2@example.com"))).toBe(true);
    expect(h.sent).toHaveLength(1);
  });

  it("a link sent before links were signed still works for its day, then offers a new one", async () => {
    await post("/api/auth/register", { email: "old@example.com", password: "a long enough password" });
    await settle();
    const token = "0123456789abcdef".repeat(4);
    Object.assign(userBy("old@example.com"), { emailVerifyTokenHash: hashResetToken(token), emailVerifyExpiresAt: new Date(Date.now() - 1000) });
    await expect(caller(null).accountVerification.confirm({ token })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(await caller(null).accountVerification.resendFromLink({ token })).toMatchObject({ sent: true });
    expect(h.sent).toHaveLength(2);
    // Sending another leaves the old one as it was.
    userBy("old@example.com").emailVerifyExpiresAt = new Date(Date.now() + 60_000);
    expect(await caller(null).accountVerification.confirm({ token })).toEqual({ ok: true, email: "old@example.com", already: false });
  });

  it("while the sender's workspace has outbound paused, no link is sent, and Resend says why", async () => {
    rows("workspace_settings").push({ id: 1, workspaceId: PLATFORM_WS, outboundPausedAt: new Date(), timezone: "UTC" });
    await post("/api/auth/register", { email: "d@example.com", password: "a long enough password" });
    await new Promise((r) => setTimeout(r, 100));
    expect(h.sent).toHaveLength(0);
    const id = userBy("d@example.com").id;
    const out = await caller(id).accountVerification.resend();
    expect(out.sent).toBe(false);
    expect(out.message).toContain("paused");
    expect(h.sent).toHaveLength(0);
  });

  it("Resend sends another link, the first one goes on working, and it is capped", async () => {
    await post("/api/auth/register", { email: "e@example.com", password: "a long enough password" });
    await settle();
    const first = linkToken(h.sent[0].html);
    const id = userBy("e@example.com").id;
    for (let i = 0; i < 5; i++) expect((await caller(id).accountVerification.resend()).sent).toBe(true);
    expect(h.sent).toHaveLength(6);
    await expect(caller(id).accountVerification.resend()).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
    // The link's page and the banner count together.
    await expect(caller(null).accountVerification.resendFromLink({ token: first })).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
    expect(h.sent).toHaveLength(6);
    expect(isEmailVerificationPending(userBy("e@example.com"))).toBe(true);
    expect(await caller(null).accountVerification.confirm({ token: first })).toMatchObject({ already: false });
    // The newest, opened after that, says it's done; and a verified account is sent nothing.
    expect(await caller(null).accountVerification.confirm({ token: linkToken(h.sent[5].html) })).toMatchObject({ already: true });
    expect((await caller(98).accountVerification.resend()).alreadyVerified).toBe(true);
  });

  it("a link that ran out can ask for a new one without signing in, sent only to the account's own address", async () => {
    await post("/api/auth/register", { email: "m@example.com", password: "a long enough password" });
    await settle();
    const token = makeEmailVerifyToken({ userId: userBy("m@example.com").id, email: "m@example.com" }, Date.now() - 3 * EMAIL_VERIFY_TTL_MS);
    expect(await caller(null).accountVerification.resendFromLink({ token })).toMatchObject({ sent: true, alreadyVerified: false });
    expect(h.sent).toHaveLength(2);
    expect(h.sent[1].to).toBe("m@example.com");
    expect(await caller(null).accountVerification.confirm({ token: linkToken(h.sent[1].html) })).toMatchObject({ already: false });
    // Once confirmed, the same old link sends nothing.
    expect(await caller(null).accountVerification.resendFromLink({ token })).toMatchObject({ sent: false, alreadyVerified: true });
    expect(h.sent).toHaveLength(2);
  });

  it("an activation-link member's link comes from their own workspace's sender", async () => {
    rows("workspace_invite_links").push({ id: 1, workspaceId: 3, token: "activation-link-token-0001", role: "rep", title: null, quota: null, usedAt: null, expiresAt: null });
    await post("/api/auth/register", { email: "f@example.com", password: "a long enough password", inviteLinkToken: "activation-link-token-0001" });
    await settle();
    expect(h.sent.map((m) => m.ws)).toEqual([3]);
  });
});

describe("other ways the address is proven", () => {
  const pending = (id: number, email: string, over: Record<string, unknown> = {}) => ({
    id, openId: `local:${id}`, name: "P", email, role: "user", passwordHash: bcrypt.hashSync("old password", 4), loginMethod: "password",
    sessionVersion: 0, emailVerifiedAt: null, emailVerifyTokenHash: "a".repeat(64), emailVerifyExpiresAt: new Date(Date.now() + 60_000), ...over,
  });

  it("accepting an invitation, whose token was emailed to the address", async () => {
    rows("users").push(pending(50, "g@example.com"));
    rows("workspace_members").push({ id: 1, workspaceId: 3, userId: 50, role: "rep", inviteToken: "i".repeat(40), inviteExpiresAt: null, deactivatedAt: null, createdAt: new Date() });
    await caller(50).team.finaliseAcceptance({ token: "i".repeat(40) });
    expect(isEmailVerificationPending(userBy("g@example.com"))).toBe(false);
    expect(userBy("g@example.com").emailVerifiedAt).toBeInstanceOf(Date);
  });

  it("registering on an invitation's own placeholder is verified at once, and sends no link", async () => {
    rows("users").push({ id: 51, openId: "invite:h@example.com", name: null, email: "h@example.com", role: "user", passwordHash: null, loginMethod: "invite", sessionVersion: 0 });
    rows("workspace_members").push({ id: 2, workspaceId: 3, userId: 51, role: "rep", inviteToken: "j".repeat(40), inviteExpiresAt: null, deactivatedAt: null, createdAt: new Date() });
    const out = await post("/api/auth/register", { email: "h@example.com", password: "a long enough password", inviteToken: "j".repeat(40) });
    expect(out.status).toBe(200);
    expect(out.body.emailVerificationPending).toBe(false);
    expect(userBy("h@example.com").emailVerifiedAt).toBeInstanceOf(Date);
    await new Promise((r) => setTimeout(r, 50));
    expect(h.sent).toHaveLength(0);
  });

  it("completing a password reset", async () => {
    const token = "r".repeat(64);
    rows("users").push(pending(52, "i@example.com", { passwordResetTokenHash: hashResetToken(token), passwordResetExpiresAt: new Date(Date.now() + 60_000) }));
    expect((await post("/api/auth/reset-password", { token, password: "a brand new password" })).status).toBe(200);
    expect(isEmailVerificationPending(userBy("i@example.com"))).toBe(false);
    // The sign-up link, opened after that, says there is nothing left to do.
    expect(await caller(null).accountVerification.confirm({ token: makeEmailVerifyToken({ userId: 52, email: "i@example.com" }) })).toMatchObject({ already: true });
  });

  it("confirming a new sign-in email", async () => {
    rows("users").push(pending(53, "j@example.com"));
    const token = makeEmailChangeToken({ userId: 53, oldEmail: "j@example.com", newEmail: "k@example.com" });
    await caller(null).profile.confirmEmailChange({ token });
    expect(isEmailVerificationPending(userBy("k@example.com"))).toBe(false);
    // The sign-up link went to the address the account no longer has.
    await expect(caller(null).accountVerification.confirm({ token: makeEmailVerifyToken({ userId: 53, email: "j@example.com" }) })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

describe("existing accounts count as verified", () => {
  it("migration 0312 backfills them, skipping any account with a pending link, so it is safe to run again", () => {
    const src = read("server/_core/rawMigrations.ts");
    const m = between(src, 'name: "0312_user_email_verification.sql"', "],");
    expect(m).toContain("UPDATE `users` SET `email_verified_at` = `createdAt` WHERE `email_verified_at` IS NULL AND `email_verify_token_hash` IS NULL");
  });

  it("a row with no pending link is not waiting, whatever else it lacks", () => {
    expect(isEmailVerificationPending({ emailVerifiedAt: null, emailVerifyTokenHash: null })).toBe(false);
    expect(isEmailVerificationPending({ emailVerifiedAt: new Date(), emailVerifyTokenHash: "x" })).toBe(false);
    expect(isEmailVerificationPending({ emailVerifiedAt: null, emailVerifyTokenHash: "x" })).toBe(true);
  });
});

describe("the screens", () => {
  it("the banner, with Resend, is in the shell and on the no-workspace screen", () => {
    const banner = read("client/src/components/usip/EmailVerificationBanner.tsx");
    expect(banner).toContain("emailVerificationPending");
    expect(banner).toContain("trpc.accountVerification.resend.useMutation({");
    expect(read("client/src/components/usip/Shell.tsx")).toContain("<EmailVerificationBanner />");
    expect(read("client/src/components/usip/WorkspaceAccessGate.tsx")).toContain("notice={<EmailVerificationBanner compact />}");
  });

  it("/verify-email is public and confirms on a button press, not on load", () => {
    const app = read("client/src/App.tsx");
    expect(app).toContain('<Route path="/verify-email"><VerifyEmail /></Route>');
    const page = read("client/src/pages/VerifyEmail.tsx");
    expect(page).toContain("onClick={() => { setError(null); confirm.mutate({ token }); }}");
    expect(page).not.toMatch(/useEffect\([^)]*confirm\.mutate/);
  });

  it("the page offers a new link only for one that ran out, and never the same button for one that can't work", () => {
    const page = read("client/src/pages/VerifyEmail.tsx");
    const expired = between(page, 'outcome?.kind === "expired" ? (', ") : (");
    expect(expired).toContain("resend.mutate({ token })");
    const dead = between(page, 'outcome?.kind === "dead" ? (', ") : outcome");
    expect(dead).toContain('<GoTo label="Go to sign in" />');
    expect(dead).not.toContain("mutate(");
    expect(page).toContain('e.data?.code === "PRECONDITION_FAILED") setOutcome({ kind: "expired"');
    expect(page).toContain('e.data?.code === "BAD_REQUEST") setOutcome({ kind: "dead"');
  });

  it("the two public actions share the public write limit", () => {
    const list = between(read("server/publicRateLimit.ts"), "const PUBLIC_WRITE_PROCEDURES = [", "];");
    expect(list).toContain('"accountVerification.confirm"');
    expect(list).toContain('"accountVerification.resendFromLink"');
  });
});

describe("F2: the sign-up policy is decided", () => {
  it("sign-up creates no workspace for a stranger, and workspace creation stays with super admins", () => {
    const seed = read("server/seed.ts");
    const may = between(seed, "export async function mayBootstrapOwnWorkspace(", "\n}\n");
    expect(may).toContain('if (user.role === "admin") return true;');
    expect(read("server/routers/workspace.ts")).toContain("if (mine.length === 0 && (await mayBootstrapOwnWorkspace(ctx.user))) {");
  });
});
