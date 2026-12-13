/**
 * The 2026-12-12 sweep, "Getting in, and security" (items 15 to 18 and 20),
 * against the real routers on the SQL fake. Item 19, the chat agent that booked
 * its creator with nobody chosen, is in s1bPublicCapture.test.ts beside the
 * other chat booking rules.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => ({
  db: null as any,
  sent: [] as { workspaceId: number; to: string; subject: string; html: string; logPreview?: string }[],
  audits: [] as any[],
  mailOk: true,
}));
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async (x: any) => { h.audits.push(x); } }));
vi.mock("./emailDelivery", async (a) => ({
  ...(await a<typeof import("./emailDelivery")>()),
  sendSystemEmail: async (workspaceId: number, msg: any) => { h.sent.push({ workspaceId, ...msg }); return h.mailOk ? { ok: true } : { ok: false, reason: "no sender" }; },
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { invalidateArchivedWorkspaceCache } from "./_core/workspaceArchive";
import { inviteStateOf } from "../client/src/lib/inviteState";

const read = (p: string) => readFileSync(join(__dirname, "..", p), "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];
const row = (t: string, id: number) => rows(t).find((r) => r.id === id);
const LSI = 2;
const CF = 4;
const ADMIN = 20; // admin of LSI Media
const REP = 21; // rep in LSI Media
const SSO = 23; // rep in LSI Media who never had a password
const PAT = 10; // already uses Velocity, in CommunityForce

function caller(userId: number, ws: number) {
  return appRouter.createCaller({
    user: rows("users").find((u) => u.id === userId),
    req: { protocol: "https", headers: { "x-workspace-id": String(ws) }, socket: { remoteAddress: "127.0.0.1" } },
    res: { clearCookie: () => {} },
  } as unknown as TrpcContext);
}
const anon = () => appRouter.createCaller({ user: null, req: { headers: {}, socket: { remoteAddress: "127.0.0.1" } }, res: {} } as unknown as TrpcContext);
async function refusal(p: Promise<unknown>): Promise<{ code: string; message: string }> {
  try { await p; } catch (e: any) { return { code: e.code, message: e.message }; }
  throw new Error("expected a refusal, but it resolved");
}

beforeEach(() => {
  h.db = makeSqlFakeDb({ realMembers: true });
  h.sent = [];
  h.audits = [];
  h.mailOk = true;
  invalidateArchivedWorkspaceCache();
  rows("workspaces").push(
    { id: LSI, name: "LSI Media", slug: "lsi", ownerUserId: ADMIN, archivedAt: null, plan: "trial" },
    { id: CF, name: "CommunityForce", slug: "cf", ownerUserId: PAT, archivedAt: null, plan: "trial" },
  );
  const user = (id: number, email: string, over: Record<string, unknown> = {}) => ({
    id, openId: `local:${id}`, name: `User ${id}`, email, loginMethod: "password", role: "user", passwordHash: `hash-of-${id}`,
    mfaTotpSecret: null, mfaTotpEnabledAt: null, sessionVersion: 0, createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(), ...over,
  });
  rows("users").push(
    user(ADMIN, "admin@lsi.example"), user(REP, "rep@lsi.example"),
    user(SSO, "sso@lsi.example", { loginMethod: "google", passwordHash: null }),
    user(PAT, "pat@cf.example"),
  );
  const member = (id: number, workspaceId: number, userId: number, role: string) => ({
    id, workspaceId, userId, role, title: null, quota: null, deactivatedAt: null, lastActiveAt: new Date(),
    notifEmail: null, notifPrefs: null, inviteToken: null, inviteExpiresAt: null, createdAt: new Date(),
  });
  rows("workspace_members").push(member(1, LSI, ADMIN, "admin"), member(2, LSI, REP, "rep"), member(3, CF, PAT, "super_admin"), member(4, LSI, SSO, "rep"));
});

const invitePat = async () => {
  await caller(ADMIN, LSI).team.invite({ email: "pat@cf.example", role: "rep", sendEmail: false, origin: "https://getvelocityai.app" });
  return rows("workspace_members").find((m) => m.workspaceId === LSI && m.userId === PAT);
};

describe("15: somebody who already has an account joins from the invitation email", () => {
  it("the link says they have an account, so the page asks them to accept and not for a password", async () => {
    const m = await invitePat();
    const p = await anon().team.acceptInvitePreview({ token: m.inviteToken });
    expect(p).toMatchObject({ workspaceName: "LSI Media", userEmail: "pat@cf.example", hasAccount: true });
    // A brand-new person has none.
    await caller(ADMIN, LSI).team.invite({ email: "new@x.example", role: "rep", sendEmail: false, origin: "https://getvelocityai.app" });
    const fresh = rows("workspace_members").find((x) => x.inviteToken && x.userId !== PAT);
    expect((await anon().team.acceptInvitePreview({ token: fresh.inviteToken })).hasAccount).toBe(false);
  });

  it("accepting joins them, opens that workspace, records it, and leaves the account alone", async () => {
    const m = await invitePat();
    const before = JSON.stringify(row("users", PAT));
    const out = await caller(PAT, CF).team.finaliseAcceptance({ token: m.inviteToken });
    expect(out).toEqual({ ok: true, workspaceId: LSI, workspaceName: "LSI Media", role: "rep" });
    expect(row("workspace_members", m.id).inviteToken).toBeNull();
    expect((await caller(PAT, LSI).workspace.current()).workspace.id).toBe(LSI);
    expect(JSON.stringify(row("users", PAT))).toBe(before);
    expect(h.audits.filter((a) => a.after?.inviteAccepted)).toEqual([
      expect.objectContaining({ workspaceId: LSI, actorUserId: PAT, entityId: m.id, after: { inviteAccepted: true, via: "invitation_link" } }),
    ]);
  });

  it("an invitation is not a way round the current password", async () => {
    const m = await invitePat();
    const r = await refusal(caller(PAT, CF).team.setInvitePassword({ token: m.inviteToken, password: "new-password-1" }));
    expect(r.code).toBe("BAD_REQUEST");
    expect(row("users", PAT).passwordHash).toBe(`hash-of-${PAT}`);
  });

  it("the page accepts for everyone, asks no one with an account for a password, and opens the workspace joined", () => {
    const page = read("client/src/pages/InviteAccept.tsx");
    expect(page).not.toContain("passwordSetupOnly");
    expect(page).toContain('if (user && !wrongAccount && !hasAccount && passwordStep === "pending")');
    expect(page).toContain("accountExists || hasAccount ? (");
    expect(page).toContain("setActiveWorkspaceId(data.workspaceId)");
  });

  it("until they accept they can be resent the invitation and their link copied; after, neither", async () => {
    const m = await invitePat();
    const team = caller(ADMIN, LSI).team;
    const first = m.inviteToken;
    expect((await team.copyInviteLink({ memberId: m.id, origin: "https://getvelocityai.app" })).url).toContain(first);
    expect(await team.resendInvitation({ memberId: m.id })).toMatchObject({ emailSent: true });
    expect(h.sent[0].to).toBe("pat@cf.example");
    const now = row("workspace_members", m.id).inviteToken;
    expect(now).not.toBe(first);
    await caller(PAT, CF).team.finaliseAcceptance({ token: now });
    expect((await refusal(team.resendInvitation({ memberId: m.id }))).message).toMatch(/already accepted/);
    expect((await refusal(team.copyInviteLink({ memberId: m.id, origin: "https://getvelocityai.app" }))).message).toMatch(/already accepted/);
  });

  it("Team shows them as invited until they accept", async () => {
    const m = await invitePat();
    const seen = async () => inviteStateOf((await caller(ADMIN, LSI).team.list()).find((x: any) => x.memberId === m.id) as any);
    expect(await seen()).toBe("pending");
    row("workspace_members", m.id).inviteExpiresAt = new Date(Date.now() - 1000);
    expect(await seen()).toBe("expired");
    row("workspace_members", m.id).inviteToken = null;
    expect(await seen()).toBe("active");
    row("workspace_members", m.id).deactivatedAt = new Date();
    expect(await seen()).toBe("deactivated");
  });

  it("and a person who has never signed in is still pending or expired by this workspace's own date", () => {
    const base = { loginMethod: "invite", hasPassword: 0, invitePending: 1, deactivatedAt: null };
    const soon = new Date(Date.now() + 1000_000), past = new Date(Date.now() - 1000);
    expect(inviteStateOf({ ...base, inviteExpiresAt: soon })).toBe("pending");
    expect(inviteStateOf({ ...base, inviteExpiresAt: past })).toBe("expired");
    // Marked expired by another workspace's lapsed invitation; this one is live.
    expect(inviteStateOf({ ...base, loginMethod: "expired_invite", inviteExpiresAt: soon })).toBe("pending");
    expect(inviteStateOf({ ...base, loginMethod: "expired_invite", inviteExpiresAt: null })).toBe("expired");
  });
});

describe("16: Send Password Setup never takes the member's access away", () => {
  it("emails the account's own password link and leaves the membership as it was", async () => {
    const before = JSON.stringify(row("workspace_members", 4));
    expect(await caller(ADMIN, LSI).team.resendPasswordSetup({ memberId: 4 })).toEqual({ ok: true, emailSent: true, emailError: null });
    expect(JSON.stringify(row("workspace_members", 4))).toBe(before);
    expect((await caller(SSO, LSI).workspace.current()).workspace.id).toBe(LSI);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatchObject({ to: "sso@lsi.example", subject: "Set your Velocity password" });
    expect(h.sent[0].html).toMatch(/reset-password\?token=/);
    expect(h.sent[0].html).not.toMatch(/reset your password|invite\/accept/i);
    expect(h.sent[0].logPreview).toMatch(/link withheld/);
    expect(row("users", SSO).passwordResetTokenHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("says when the email didn't go, and refuses the invited, the deactivated and those with a password", async () => {
    h.mailOk = false;
    expect(await caller(ADMIN, LSI).team.resendPasswordSetup({ memberId: 4 })).toMatchObject({ emailSent: false, emailError: expect.stringMatching(/sender/) });
    const team = caller(ADMIN, LSI).team;
    expect((await refusal(team.resendPasswordSetup({ memberId: 2 }))).message).toMatch(/already set a password/);
    row("workspace_members", 4).inviteToken = "waiting";
    expect((await refusal(team.resendPasswordSetup({ memberId: 4 }))).message).toMatch(/not yet accepted/);
    Object.assign(row("workspace_members", 4), { inviteToken: null, deactivatedAt: new Date() });
    expect((await refusal(team.resendPasswordSetup({ memberId: 4 }))).message).toMatch(/deactivated/);
  });

  it("the ordinary reset email still says reset", async () => {
    await caller(ADMIN, LSI).team.sendPasswordReset({ memberId: 2 });
    expect(h.sent[0]).toMatchObject({ subject: "Reset your Velocity password" });
    expect(h.sent[0].html).toMatch(/Choose a new password/);
  });
});

describe("17: signed out everywhere includes Claude", () => {
  const live = () => [...rows("mcp_tokens"), ...rows("oauth_grants")].filter((t) => !t.revokedAt).map((t) => `${t.userId}:${t.name}`).sort();
  beforeEach(() => {
    rows("mcp_tokens").push(
      { id: 1, workspaceId: LSI, userId: REP, name: "token here", tokenHash: "a", revokedAt: null },
      { id: 2, workspaceId: CF, userId: REP, name: "token elsewhere", tokenHash: "b", revokedAt: null },
      { id: 3, workspaceId: LSI, userId: ADMIN, name: "admin token", tokenHash: "c", revokedAt: null },
    );
    rows("oauth_grants").push(
      { id: 1, workspaceId: LSI, userId: REP, name: "app", accessHash: "d", revokedAt: null },
      { id: 2, workspaceId: LSI, userId: ADMIN, name: "admin app", accessHash: "e", revokedAt: null },
    );
  });
  const OTHERS = [`${ADMIN}:admin app`, `${ADMIN}:admin token`];

  it("Sign out everywhere ends the person's sessions and every Claude connection, and nobody else's", async () => {
    await caller(REP, LSI).profile.signOutEverywhere();
    expect(live()).toEqual(OTHERS);
    expect(row("users", REP).sessionVersion).toBe(1);
  });

  it("so does an admin resetting their 2FA", async () => {
    await caller(ADMIN, LSI).team.resetMemberMfa({ memberId: 2 });
    expect(live()).toEqual(OTHERS);
    expect(row("users", REP).sessionVersion).toBe(1);
  });

  it("and an admin setting their password", async () => {
    await caller(ADMIN, LSI).team.setMemberPassword({ memberId: 2, password: "a-new-password" });
    expect(live()).toEqual(OTHERS);
  });

  it("changing your own password ends the sessions and keeps Claude connected", async () => {
    row("users", REP).passwordHash = null;
    await caller(REP, LSI).profile.changeMyPassword({ newPassword: "my-own-new-one" });
    expect(row("users", REP).sessionVersion).toBe(1);
    expect(live()).toHaveLength(5);
  });

  it("an emailed reset ends the connections too, after the password is saved", () => {
    const src = read("server/passwordAuth.ts");
    const block = src.slice(src.indexOf('app.post("/api/auth/reset-password"'), src.indexOf('"/api/auth/password-login"'));
    expect(block).toContain("revokeAllConnections(db, user.id)");
    expect(block.split("revokeAllConnections")[0]).toContain("passwordResetTokenHash: null");
  });
});

describe("18: a personal alert address can be cleared", () => {
  it("null clears it and leaving it out does not", async () => {
    row("workspace_members", 2).notifEmail = "old@home.example";
    const team = caller(REP, LSI).team;
    await team.updateNotifPrefs({ notifPrefs: {} });
    expect(row("workspace_members", 2).notifEmail).toBe("old@home.example");
    await team.updateNotifPrefs({ notifEmail: null, notifPrefs: {} });
    expect(row("workspace_members", 2).notifEmail).toBeNull();
  });

  it("the page sends null for a blank box, and keeps Save available when the save fails", () => {
    const page = read("client/src/pages/usip/NotificationPrefs.tsx");
    expect(page).toContain("notifEmail: email.trim() || null");
    const save = page.slice(page.indexOf("const handleSave"), page.indexOf("return (", page.indexOf("const handleSave")));
    expect(save).not.toContain("setDirty");
  });
});

// How the two resolve is in permissionEnforcement.test.ts: the resolver reads db.ts's own handle, which this file's mock doesn't reach.
describe("20: Manage API keys and Manage integrations are an admin's", () => {
  it("granting one to a rep is refused and nothing is stored; a role template stores only what applies", async () => {
    rows("users").push({ id: 24, openId: "local:24", name: "Owner", email: "o@lsi.example", loginMethod: "password", role: "user", passwordHash: "x" });
    rows("workspace_members").push({ id: 9, workspaceId: LSI, userId: 24, role: "super_admin", deactivatedAt: null, inviteToken: null, createdAt: new Date(), lastActiveAt: new Date() });
    const team = caller(24, LSI).team;
    const r = await refusal(team.setPermissions({ memberId: 2, permissions: { manage_api_keys: true, export_data: true } }));
    expect(r.message).toMatch(/Only an admin/);
    expect(rows("member_permissions")).toHaveLength(0);
    await team.setPermissions({ memberId: 2, permissions: { manage_api_keys: false, manage_integrations: false, export_data: true } });
    expect(rows("member_permissions").map((p) => p.feature)).toEqual(["export_data"]);
    // An admin's are stored, both ways.
    await team.setPermissions({ memberId: 1, permissions: { manage_api_keys: false } });
    expect(rows("member_permissions").find((p) => p.userId === ADMIN)).toMatchObject({ feature: "manage_api_keys", granted: false });
  });
});
