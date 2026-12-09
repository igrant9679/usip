/**
 * The Claude connector (MissionForge review step 6): per-person tokens kept
 * only as a hash, a read-only MCP endpoint that acts as the token's person
 * through the app's own procedures, and every way a token stops working.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => ({ db: null as any }));

vi.mock("./db", async (importActual) => ({
  ...(await importActual<typeof import("./db")>()),
  getDb: async () => h.db,
}));
vi.mock("./audit", () => ({ recordAudit: async () => undefined }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { hashToken, looksLikeToken, resolveToken } from "./services/mcpTokens";
import { handleMcpPost, handleRpc, MCP_TOOLS } from "./mcp/server";

const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];
const USER = (id: number) => rows("users").find((u) => u.id === id);

function caller(ws: number, userId: number) {
  return appRouter.createCaller({
    user: USER(userId),
    req: { protocol: "https", headers: { "x-workspace-id": String(ws) } },
    res: { clearCookie: () => {} },
  } as unknown as TrpcContext);
}

async function post(token: string | null, body: unknown) {
  const res: any = { statusCode: 200, headers: {} as Record<string, string>, body: undefined as any, ended: false };
  res.status = (c: number) => { res.statusCode = c; return res; };
  res.json = (b: unknown) => { res.body = b; return res; };
  res.setHeader = (k: string, v: string) => { res.headers[k] = v; };
  res.end = () => { res.ended = true; return res; };
  await handleMcpPost({ headers: token ? { authorization: `Bearer ${token}` } : {}, body } as any, res);
  return res;
}
const call = (token: string, name: string, args: Record<string, unknown> = {}) =>
  post(token, { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name, arguments: args } });
const dataOf = (res: any) => JSON.parse(res.body.result.content[0].text);

beforeEach(() => {
  h.db = makeSqlFakeDb({ realMembers: true });
  rows("workspaces").push({ id: 2, name: "LSI Media", ownerUserId: 1, archivedAt: null }, { id: 4, name: "CommunityForce", ownerUserId: 3, archivedAt: null });
  rows("users").push(
    { id: 1, openId: "a", name: "Ada Admin", email: "ada@lsi.example", role: "user", loginMethod: "password", sessionVersion: 0, mfaTotpEnabledAt: null, createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
    { id: 2, openId: "r", name: "Rae Rep", email: "rae@lsi.example", role: "user", loginMethod: "password", sessionVersion: 0, mfaTotpEnabledAt: null, createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
    { id: 3, openId: "o", name: "Other", email: "o@cf.example", role: "user", loginMethod: "password", sessionVersion: 0, mfaTotpEnabledAt: null, createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  );
  const member = (id: number, workspaceId: number, userId: number, role: string) => ({ id, workspaceId, userId, role, deactivatedAt: null, inviteToken: null, lastActiveAt: new Date() });
  rows("workspace_members").push(member(1, 2, 1, "admin"), member(2, 2, 2, "rep"), member(3, 4, 3, "admin"));
  rows("workspace_settings").push({ workspaceId: 2, enforce2fa: false, timezone: "America/New_York" }, { workspaceId: 4, enforce2fa: false });
  rows("accounts").push({ id: 10, workspaceId: 2, name: "Pike County" }, { id: 11, workspaceId: 4, name: "Not ours" });
  rows("opportunities").push(
    { id: 20, workspaceId: 2, accountId: 10, name: "Phase 2", stage: "proposal", value: "48000", ownerUserId: 2, createdAt: new Date(), updatedAt: new Date() },
    { id: 21, workspaceId: 4, accountId: 11, name: "Their secret deal", stage: "proposal", value: "1", ownerUserId: 3, createdAt: new Date(), updatedAt: new Date() },
  );
  rows("email_drafts").push(
    { id: 1, workspaceId: 2, subject: "Checking in", body: "Hi Pat", toEmail: "pat@pike.gov", status: "pending_review", createdAt: new Date() },
    { id: 2, workspaceId: 4, subject: "Their draft", body: "x", toEmail: "x@y.z", status: "pending_review", createdAt: new Date() },
  );
});

describe("tokens", () => {
  it("are shown once, kept only as a hash, and never listed", async () => {
    const made = await caller(2, 2).mcpTokens.create({ name: "My Claude" });
    expect(looksLikeToken(made.token)).toBe(true);
    expect(made.url).toMatch(/\/api\/mcp$/);
    const stored = rows("mcp_tokens")[0];
    expect(stored).toMatchObject({ workspaceId: 2, userId: 2, name: "My Claude", tokenHash: hashToken(made.token), tokenHint: made.token.slice(-4) });
    expect(JSON.stringify(rows("mcp_tokens"))).not.toContain(made.token);
    const list = await caller(2, 2).mcpTokens.list();
    expect(JSON.stringify(list)).not.toContain(made.token);
    expect(JSON.stringify(list)).not.toContain(stored.tokenHash);
    expect(list.tokens.map((t) => t.name)).toEqual(["My Claude"]);
    // Each person sees only their own.
    expect((await caller(2, 1).mcpTokens.list()).tokens).toEqual([]);
  });

  it("are capped at five active per person, and only their owner revokes one", async () => {
    const c = caller(2, 2);
    const first = await c.mcpTokens.create({ name: "1" });
    for (const n of ["2", "3", "4", "5"]) await c.mcpTokens.create({ name: n });
    await expect(c.mcpTokens.create({ name: "6" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller(2, 1).mcpTokens.revoke({ id: first.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await c.mcpTokens.revoke({ id: first.id });
    await expect(c.mcpTokens.revoke({ id: first.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await c.mcpTokens.create({ name: "6" });
  });

  it("stop working when revoked, when the person leaves, or when the workspace is archived", async () => {
    const t = (await caller(2, 2).mcpTokens.create({ name: "x" })).token;
    expect(await resolveToken(h.db, t)).toMatchObject({ workspaceId: 2, user: { id: 2 } });
    expect(await resolveToken(h.db, t.slice(0, -1) + (t.endsWith("A") ? "B" : "A"))).toBeNull();
    expect(await resolveToken(h.db, "not-a-token")).toBeNull();
    // A malformed token is turned away before any database read.
    const noReads = { select: () => { throw new Error("read the database"); } } as any;
    for (const bad of ["", "not-a-token", "vlc_short", `vlc_${"a".repeat(42)}!`, `xyz_${"a".repeat(43)}`]) expect(await resolveToken(noReads, bad)).toBeNull();
    expect(rows("mcp_tokens")[0].lastUsedAt).toBeInstanceOf(Date);

    rows("workspace_members").find((m) => m.userId === 2).deactivatedAt = new Date();
    expect(await resolveToken(h.db, t)).toBeNull();
    rows("workspace_members").find((m) => m.userId === 2).deactivatedAt = null;

    rows("workspaces").find((w) => w.id === 2).archivedAt = new Date();
    expect(await resolveToken(h.db, t)).toBeNull();
    rows("workspaces").find((w) => w.id === 2).archivedAt = null;

    rows("mcp_tokens")[0].revokedAt = new Date();
    expect(await resolveToken(h.db, t)).toBeNull();
  });
});

describe("the endpoint", () => {
  it("refuses without a valid token", async () => {
    const r = await post(null, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(r.statusCode).toBe(401);
    expect(r.headers["WWW-Authenticate"]).toContain("Bearer");
    expect((await post("vlc_" + "x".repeat(43), { jsonrpc: "2.0", id: 1, method: "tools/list" })).statusCode).toBe(401);
  });

  it("speaks MCP: initialize, ping, notifications, unknown methods, no batches", async () => {
    const t = (await caller(2, 2).mcpTokens.create({ name: "x" })).token;
    const init = await post(t, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } });
    expect(init.body.result).toMatchObject({ protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "velocity" } });
    expect((await post(t, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "1999-01-01" } })).body.result.protocolVersion).toBe("2025-06-18");
    expect((await post(t, { jsonrpc: "2.0", id: 2, method: "ping" })).body).toEqual({ jsonrpc: "2.0", id: 2, result: {} });
    const note = await post(t, { jsonrpc: "2.0", method: "notifications/initialized" });
    expect([note.statusCode, note.ended]).toEqual([202, true]);
    expect((await post(t, { jsonrpc: "2.0", id: 3, method: "resources/list" })).body.error.code).toBe(-32601);
    expect((await post(t, [{ jsonrpc: "2.0", id: 4, method: "ping" }])).statusCode).toBe(400);
    expect((await post(t, { id: 5, method: "ping" })).body.error.code).toBe(-32600);
    expect((await call(t, "delete_everything")).body.error.code).toBe(-32602);
  });

  it("lists six tools, every one read-only, and each calls only app queries", async () => {
    const t = (await caller(2, 2).mcpTokens.create({ name: "x" })).token;
    const tools = (await post(t, { jsonrpc: "2.0", id: 1, method: "tools/list" })).body.result.tools;
    expect(tools.map((x: any) => x.name)).toEqual(["this_week", "find", "deals", "people", "tasks", "approvals"]);
    expect(tools.every((x: any) => x.annotations.readOnlyHint === true)).toBe(true);
    const src = read("server/mcp/server.ts");
    const used = Array.from(src.matchAll(/\bc\.(\w+)\.(\w+)\(/g)).map((m) => `${m[1]}.${m[2]}`);
    expect(used.length).toBeGreaterThanOrEqual(MCP_TOOLS.length);
    const procs = (appRouter as any)._def.procedures;
    for (const p of used) expect([p, procs[p]?._def?.type]).toEqual([p, "query"]);
  });

  it("answers as the token's person, in their workspace only", async () => {
    const t = (await caller(2, 2).mcpTokens.create({ name: "x" })).token;
    const deals = dataOf(await call(t, "deals", { limit: 500 }));
    expect(deals.map((d: any) => d.name)).toEqual(["Phase 2"]);
    expect(Object.keys(deals[0]).sort()).toEqual(["accountId", "id", "name", "nextStep", "ownerUserId", "stage", "updatedAt", "value"].filter((k) => k in deals[0]).sort());
    const approvals = dataOf(await call(t, "approvals"));
    expect(approvals).toEqual([expect.objectContaining({ id: 1, subject: "Checking in", toEmail: "pat@pike.gov", preview: "Hi Pat" })]);
    const other = (await caller(4, 3).mcpTokens.create({ name: "y" })).token;
    expect(dataOf(await call(other, "deals")).map((d: any) => d.name)).toEqual(["Their secret deal"]);
  });

  it("keeps the workspace's two-factor rule: no two-factor, no answers", async () => {
    const t = (await caller(2, 2).mcpTokens.create({ name: "x" })).token;
    rows("workspace_settings").find((s) => s.workspaceId === 2).enforce2fa = true;
    const { invalidateSecurityPolicyCache } = await import("./_core/securityPolicy");
    invalidateSecurityPolicyCache(2);
    const r = await call(t, "deals");
    expect(r.body.result.isError).toBe(true);
    expect(r.body.result.content[0].text).not.toContain("Phase 2");
  });

  it("a person can make a token from Settings, under where they are signed in", () => {
    expect(read("client/src/pages/usip/SettingsHub.tsx")).toContain("<ClaudeConnectorCard />");
    expect(read("server/_core/index.ts")).toContain("registerMcpRoutes(app);");
  });

  it("reads at most the public body limit before the token is checked", async () => {
    const { isPublicBodyPath } = await import("./_core/publicBodyLimit");
    expect(isPublicBodyPath("/api/mcp")).toBe(true);
  });

  it("handleRpc never answers a notification", async () => {
    expect(await handleRpc({ tokenId: 1, workspaceId: 2, user: USER(2) }, { jsonrpc: "2.0", method: "tools/list" })).toBeNull();
  });
});
