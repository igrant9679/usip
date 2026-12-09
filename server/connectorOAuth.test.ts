/**
 * OAuth sign-in for the Claude connector (follow-up to MissionForge step 6):
 * discovery, client registration, the consent procedures, PKCE, one-time
 * codes, rotating refresh tokens, and every way a sign-in stops working. An
 * access token must act exactly like a connector token: one person, one
 * workspace, read-only.
 */
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import express from "express";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => ({ db: null as any }));

vi.mock("./db", async (importActual) => ({
  ...(await importActual<typeof import("./db")>()),
  getDb: async () => h.db,
}));
vi.mock("./audit", () => ({ recordAudit: async () => undefined }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { resolveToken } from "./services/mcpTokens";
import { handleMcpPost, registerMcpRoutes } from "./mcp/server";
import {
  ACCESS_TTL_S, CODE_TTL_MS, REFRESH_TTL_MS, authorizationServerMetadata, exchangeToken, listConnectedApps, pkceOk,
  protectedResourceMetadata, registerClient, validRedirectUri,
} from "./services/mcpOAuth";
import { publicBodyLimit, isPublicBodyPath } from "./_core/publicBodyLimit";
import { isEmbeddablePath } from "./_core/securityHeaders";

const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const rows = (t: string) => h.db.rowsOf(t) as any[];
const USER = (id: number) => rows("users").find((u) => u.id === id);
const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

function caller(ws: number, userId: number) {
  return appRouter.createCaller({
    user: USER(userId),
    req: { protocol: "https", headers: { "x-workspace-id": String(ws) } },
    res: { clearCookie: () => {} },
  } as unknown as TrpcContext);
}

async function post(token: string | null, body: unknown) {
  const res: any = { statusCode: 200, headers: {} as Record<string, string>, body: undefined as any };
  res.status = (c: number) => { res.statusCode = c; return res; };
  res.json = (b: unknown) => { res.body = b; return res; };
  res.setHeader = (k: string, v: string) => { res.headers[k] = v; };
  res.end = () => res;
  await handleMcpPost({ headers: token ? { authorization: `Bearer ${token}` } : {}, body } as any, res);
  return res;
}
const deals = async (token: string) => {
  const res = await post(token, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "deals", arguments: {} } });
  return res.statusCode === 200 ? (JSON.parse(res.body.result.content[0].text) as Array<{ name: string }>).map((d) => d.name) : res.statusCode;
};

// RFC 7636 appendix B.
const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";

async function register(uris = [REDIRECT]) {
  return registerClient(h.db, { client_name: "Claude", redirect_uris: uris });
}
const authParams = (clientId: string, over: Record<string, string> = {}) => ({
  response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: CHALLENGE,
  code_challenge_method: "S256", state: "st-123", ...over,
});
/** Register, consent as user 2 in workspace 2, and exchange: the whole happy path. */
async function signIn(ws = 2, userId = 2) {
  const client = await register();
  const { redirect } = await caller(ws, userId).mcpTokens.approveAuthorization(authParams(client.client_id));
  const code = new URL(redirect).searchParams.get("code")!;
  const tokens = await exchangeToken(h.db, { grant_type: "authorization_code", code, client_id: client.client_id, redirect_uri: REDIRECT, code_verifier: VERIFIER });
  return { client, code, redirect, tokens };
}

beforeEach(() => {
  h.db = makeSqlFakeDb({ realMembers: true });
  rows("workspaces").push({ id: 2, name: "LSI Media", ownerUserId: 1, archivedAt: null }, { id: 4, name: "CommunityForce", ownerUserId: 3, archivedAt: null });
  const u = (id: number, name: string) => ({ id, openId: `o${id}`, name, email: `${id}@x.example`, role: "user", loginMethod: "password", sessionVersion: 0, mfaTotpEnabledAt: null, createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() });
  rows("users").push(u(1, "Ada"), u(2, "Rae"), u(3, "Other"));
  const member = (id: number, workspaceId: number, userId: number, role: string) => ({ id, workspaceId, userId, role, deactivatedAt: null, inviteToken: null, lastActiveAt: new Date() });
  rows("workspace_members").push(member(1, 2, 1, "admin"), member(2, 2, 2, "rep"), member(3, 4, 3, "admin"));
  rows("workspace_settings").push({ workspaceId: 2, enforce2fa: false }, { workspaceId: 4, enforce2fa: false });
  rows("accounts").push({ id: 10, workspaceId: 2, name: "Pike County" }, { id: 11, workspaceId: 4, name: "Not ours" });
  rows("opportunities").push(
    { id: 20, workspaceId: 2, accountId: 10, name: "Phase 2", stage: "proposal", value: "48000", ownerUserId: 2, createdAt: new Date(), updatedAt: new Date() },
    { id: 21, workspaceId: 4, accountId: 11, name: "Their secret deal", stage: "proposal", value: "1", ownerUserId: 3, createdAt: new Date(), updatedAt: new Date() },
  );
});

describe("discovery", () => {
  it("points the connector at this server's sign-in, S256 and public clients only", () => {
    const pr = protectedResourceMetadata();
    expect(pr.resource).toMatch(/\/api\/mcp$/);
    expect(pr.authorization_servers).toHaveLength(1);
    const as = authorizationServerMetadata();
    expect(as.issuer).toBe(pr.authorization_servers[0]);
    expect(as.code_challenge_methods_supported).toEqual(["S256"]);
    expect(as.token_endpoint_auth_methods_supported).toEqual(["none"]);
    expect(as.response_types_supported).toEqual(["code"]);
    expect(as.authorization_endpoint).toMatch(/\/oauth\/authorize$/);
    expect(as.registration_endpoint).toMatch(/\/api\/oauth\/register$/);
    expect(as.token_endpoint).toMatch(/\/api\/oauth\/token$/);
  });

  it("a call without a token is told where the sign-in is", async () => {
    const res = await post(null, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(res.statusCode).toBe(401);
    expect(res.headers["WWW-Authenticate"]).toMatch(/^Bearer realm="velocity", resource_metadata="https?:\/\/[^"]+\/\.well-known\/oauth-protected-resource\/api\/mcp"$/);
  });
});

describe("registration", () => {
  it("accepts https and loopback http return addresses only, with no fragment", () => {
    expect(validRedirectUri(REDIRECT)).toBe(true);
    expect(validRedirectUri("http://localhost:6274/oauth/callback")).toBe(true);
    expect(validRedirectUri("http://127.0.0.1:33418/cb")).toBe(true);
    for (const bad of ["http://evil.example/cb", "javascript:alert(1)", "https://x.example/cb#frag", "https://user:pw@x.example/cb", "not a url", "", `https://x.example/${"a".repeat(500)}`, 42]) {
      expect(validRedirectUri(bad), String(bad)).toBe(false);
    }
  });

  it("stores a public client and returns no secret", async () => {
    const c = await register();
    expect(c.client_id).toMatch(/^vlcid_/);
    expect(c.token_endpoint_auth_method).toBe("none");
    expect(c).not.toHaveProperty("client_secret");
    expect(rows("oauth_clients")).toHaveLength(1);
    expect(rows("oauth_clients")[0]).toMatchObject({ clientId: c.client_id, name: "Claude" });
  });

  it("refuses no, too many or bad return addresses, and other grant types", async () => {
    await expect(registerClient(h.db, {})).rejects.toThrow(/redirect URIs/);
    await expect(registerClient(h.db, { redirect_uris: ["http://evil.example/cb"] })).rejects.toThrow(/redirect URIs/);
    await expect(registerClient(h.db, { redirect_uris: Array.from({ length: 6 }, (_, i) => `https://x.example/${i}`) })).rejects.toThrow(/redirect URIs/);
    await expect(registerClient(h.db, { redirect_uris: [REDIRECT], grant_types: ["client_credentials"] })).rejects.toThrow(/Only authorization_code/);
    expect(rows("oauth_clients")).toHaveLength(0);
  });
});

describe("consent", () => {
  it("names the app and where it returns to", async () => {
    const c = await register();
    expect(await caller(2, 2).mcpTokens.describeAuthorization(authParams(c.client_id))).toEqual({ clientName: "Claude", redirectHost: "claude.ai" });
  });

  it("refuses an unknown app, an unregistered return address, no PKCE, plain PKCE, another resource or scope", async () => {
    const c = await register();
    const d = (p: Record<string, string | undefined>) => caller(2, 2).mcpTokens.describeAuthorization(p as any);
    await expect(d(authParams("vlcid_nope"))).rejects.toThrow(/isn't registered/);
    await expect(d(authParams(c.client_id, { redirect_uri: "https://evil.example/cb" }))).rejects.toThrow(/return address/);
    await expect(d(authParams(c.client_id, { redirect_uri: `${REDIRECT}/x` }))).rejects.toThrow(/return address/);
    await expect(d(authParams(c.client_id, { response_type: "token" }))).rejects.toThrow(/authorization code/);
    await expect(d({ ...authParams(c.client_id), code_challenge: undefined })).rejects.toThrow(/PKCE/);
    await expect(d(authParams(c.client_id, { code_challenge_method: "plain" }))).rejects.toThrow(/PKCE/);
    await expect(d(authParams(c.client_id, { code_challenge: "short" }))).rejects.toThrow(/PKCE/);
    await expect(d(authParams(c.client_id, { resource: "https://other.example/mcp" }))).rejects.toThrow(/only for Velocity/);
    await expect(d(authParams(c.client_id, { scope: "velocity.read velocity.write" }))).rejects.toThrow(/only scope/);
    // A resource or scope that names this server is fine.
    await expect(d(authParams(c.client_id, { resource: protectedResourceMetadata().resource, scope: "velocity.read" }))).resolves.toBeTruthy();
  });

  it("an unmatched request is never redirected, and approving it stores nothing", async () => {
    const c = await register();
    await expect(caller(2, 2).mcpTokens.approveAuthorization(authParams(c.client_id, { redirect_uri: "https://evil.example/cb" }))).rejects.toThrow(/return address/);
    await expect(caller(2, 2).mcpTokens.denyAuthorization(authParams(c.client_id, { redirect_uri: "https://evil.example/cb" }))).rejects.toThrow(/return address/);
    expect(rows("oauth_codes")).toHaveLength(0);
  });

  it("yes returns to the app with a one-time code, the state and the issuer; only its hash is kept", async () => {
    const c = await register();
    const { redirect } = await caller(2, 2).mcpTokens.approveAuthorization(authParams(c.client_id));
    const u = new URL(redirect);
    expect(`${u.origin}${u.pathname}`).toBe(REDIRECT);
    const code = u.searchParams.get("code")!;
    expect(code).toMatch(/^vlx_[A-Za-z0-9_-]{43}$/);
    expect(u.searchParams.get("state")).toBe("st-123");
    expect(u.searchParams.get("iss")).toBe(authorizationServerMetadata().issuer);
    expect(rows("oauth_codes")[0]).toMatchObject({ codeHash: sha(code), clientId: c.client_id, workspaceId: 2, userId: 2, redirectUri: REDIRECT, codeChallenge: CHALLENGE, usedAt: null });
    expect(JSON.stringify(rows("oauth_codes"))).not.toContain(code);
  });

  it("no returns to the app with access_denied and no code", async () => {
    const c = await register();
    const { redirect } = await caller(2, 2).mcpTokens.denyAuthorization(authParams(c.client_id));
    const u = new URL(redirect);
    expect(u.searchParams.get("error")).toBe("access_denied");
    expect(u.searchParams.get("state")).toBe("st-123");
    expect(u.searchParams.has("code")).toBe(false);
    expect(rows("oauth_codes")).toHaveLength(0);
  });
});

describe("PKCE", () => {
  it("matches the RFC 7636 example and nothing else", () => {
    expect(pkceOk(VERIFIER, CHALLENGE)).toBe(true);
    expect(pkceOk(VERIFIER.slice(0, -1) + "a", CHALLENGE)).toBe(false);
    expect(pkceOk(VERIFIER, CHALLENGE.slice(0, -1))).toBe(false);
    expect(pkceOk(CHALLENGE, CHALLENGE)).toBe(false);
    expect(pkceOk("short", CHALLENGE)).toBe(false);
    expect(pkceOk(undefined, CHALLENGE)).toBe(false);
  });
});

describe("token exchange", () => {
  it("a code becomes an access and refresh token that act as that person in that workspace, read-only", async () => {
    const { tokens } = await signIn();
    expect(tokens).toMatchObject({ token_type: "Bearer", expires_in: ACCESS_TTL_S, scope: "velocity.read" });
    expect(tokens.access_token).toMatch(/^vla_[A-Za-z0-9_-]{43}$/);
    expect(tokens.refresh_token).toMatch(/^vlr_[A-Za-z0-9_-]{43}$/);
    const g = rows("oauth_grants")[0];
    expect(g).toMatchObject({ workspaceId: 2, userId: 2, accessHash: sha(tokens.access_token), refreshHash: sha(tokens.refresh_token), revokedAt: null });
    expect(JSON.stringify(rows("oauth_grants"))).not.toContain(tokens.access_token);
    expect(JSON.stringify(rows("oauth_grants"))).not.toContain(tokens.refresh_token);
    const owner = await resolveToken(h.db, tokens.access_token);
    expect(owner).toMatchObject({ tokenId: null, grantId: g.id, workspaceId: 2 });
    expect(owner!.user.id).toBe(2);
    expect(await deals(tokens.access_token)).toEqual(["Phase 2"]);
  });

  it("refuses a wrong verifier, another app, another return address, or an expired code", async () => {
    const c = await register();
    const codeFor = async () => new URL((await caller(2, 2).mcpTokens.approveAuthorization(authParams(c.client_id))).redirect).searchParams.get("code")!;
    const base = { grant_type: "authorization_code", client_id: c.client_id, redirect_uri: REDIRECT, code_verifier: VERIFIER };
    await expect(exchangeToken(h.db, { ...base, code: await codeFor(), code_verifier: "x".repeat(43) })).rejects.toThrow(/verifier/);
    await expect(exchangeToken(h.db, { ...base, code: await codeFor(), client_id: "vlcid_other" })).rejects.toThrow(/different app/);
    await expect(exchangeToken(h.db, { ...base, code: await codeFor(), redirect_uri: "https://claude.ai/other" })).rejects.toThrow(/different app/);
    const late = await codeFor();
    await expect(exchangeToken(h.db, { ...base, code: late }, Date.now() + CODE_TTL_MS + 1000)).rejects.toThrow(/expired/);
    await expect(exchangeToken(h.db, { ...base, code: "vlx_" + "a".repeat(43) })).rejects.toThrow(/not valid/);
    await expect(exchangeToken(h.db, { ...base, code: "nonsense" })).rejects.toThrow(/not valid/);
    await expect(exchangeToken(h.db, { ...base, grant_type: "password" })).rejects.toThrow(/authorization_code or refresh_token/);
    expect(rows("oauth_grants")).toHaveLength(0);
  });

  it("a code works once; using it again also stops what it issued", async () => {
    const { client, code, tokens } = await signIn();
    expect(await deals(tokens.access_token)).toEqual(["Phase 2"]);
    await expect(exchangeToken(h.db, { grant_type: "authorization_code", code, client_id: client.client_id, redirect_uri: REDIRECT, code_verifier: VERIFIER })).rejects.toThrow(/already used/);
    expect(rows("oauth_grants")).toHaveLength(1);
    expect(rows("oauth_grants")[0].revokedAt).not.toBeNull();
    expect(await deals(tokens.access_token)).toBe(401);
  });

  it("refresh rotates both tokens; the old refresh and old access tokens stop", async () => {
    const { client, tokens } = await signIn();
    const next = await exchangeToken(h.db, { grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: client.client_id });
    expect(next.access_token).not.toBe(tokens.access_token);
    expect(next.refresh_token).not.toBe(tokens.refresh_token);
    expect(await deals(next.access_token)).toEqual(["Phase 2"]);
    expect(await deals(tokens.access_token)).toBe(401);
    await expect(exchangeToken(h.db, { grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: client.client_id })).rejects.toThrow(/not valid/);
    expect(rows("oauth_grants")).toHaveLength(1);
    expect(rows("oauth_grants")[0]).toMatchObject({ accessHash: sha(next.access_token), refreshHash: sha(next.refresh_token) });
    expect(JSON.stringify(rows("oauth_grants"))).not.toContain(next.access_token);
  });

  it("two refreshes racing with the same token: only one wins", async () => {
    const { client, tokens } = await signIn();
    const r = () => exchangeToken(h.db, { grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: client.client_id });
    const out = await Promise.allSettled([r(), r()]);
    expect(out.map((o) => o.status).sort()).toEqual(["fulfilled", "rejected"]);
    const won = (out.find((o) => o.status === "fulfilled") as PromiseFulfilledResult<{ access_token: string }>).value;
    expect(rows("oauth_grants")[0].accessHash).toBe(sha(won.access_token));
  });

  it("refresh refuses another app, an expired refresh token and a malformed one", async () => {
    const { client, tokens } = await signIn();
    await expect(exchangeToken(h.db, { grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: "vlcid_other" })).rejects.toThrow(/not valid/);
    await expect(exchangeToken(h.db, { grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: client.client_id }, Date.now() + REFRESH_TTL_MS + 1000)).rejects.toThrow(/expired/);
    await expect(exchangeToken(h.db, { grant_type: "refresh_token", refresh_token: "vlr_short", client_id: client.client_id })).rejects.toThrow(/not valid/);
  });
});

describe("a sign-in stops working", () => {
  it("when its access token expires", async () => {
    const { tokens } = await signIn();
    expect(await resolveToken(h.db, tokens.access_token, Date.now() + ACCESS_TTL_S * 1000 + 1000)).toBeNull();
  });

  it("when the person disconnects it in Settings; nobody else can", async () => {
    const { tokens } = await signIn();
    const apps = await caller(2, 2).mcpTokens.connectedApps();
    expect(apps).toEqual([expect.objectContaining({ name: "Claude" })]);
    expect(await caller(2, 1).mcpTokens.connectedApps()).toEqual([]);
    await expect(caller(2, 1).mcpTokens.disconnectApp({ id: apps[0].id })).rejects.toThrow(/isn't connected/);
    expect(await deals(tokens.access_token)).toEqual(["Phase 2"]);
    await caller(2, 2).mcpTokens.disconnectApp({ id: apps[0].id });
    expect(await deals(tokens.access_token)).toBe(401);
    expect(await caller(2, 2).mcpTokens.connectedApps()).toEqual([]);
  });

  it("once it can no longer refresh, it is no longer listed as connected", async () => {
    await signIn();
    expect(await listConnectedApps(h.db, 2, 2)).toHaveLength(1);
    expect(await listConnectedApps(h.db, 2, 2, Date.now() + REFRESH_TTL_MS + 1000)).toEqual([]);
  });

  it("when the person leaves the workspace, and it can't refresh either", async () => {
    const { client, tokens } = await signIn();
    rows("workspace_members").find((m) => m.userId === 2).deactivatedAt = new Date();
    expect(await deals(tokens.access_token)).toBe(401);
    await expect(exchangeToken(h.db, { grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: client.client_id })).rejects.toThrow(/no longer has access/);
  });

  it("when the workspace is archived", async () => {
    const { client, tokens } = await signIn();
    rows("workspaces").find((w) => w.id === 2).archivedAt = new Date();
    expect(await deals(tokens.access_token)).toBe(401);
    await expect(exchangeToken(h.db, { grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: client.client_id })).rejects.toThrow(/no longer has access/);
  });

  it("and a sign-in in one workspace never sees another's", async () => {
    const { tokens } = await signIn(4, 3);
    expect(await deals(tokens.access_token)).toEqual(["Their secret deal"]);
    const mine = await signIn(2, 2);
    expect(await deals(mine.tokens.access_token)).toEqual(["Phase 2"]);
  });
});

describe("over HTTP", () => {
  async function withServer(fn: (base: string) => Promise<void>) {
    const app = express();
    app.use(publicBodyLimit);
    registerMcpRoutes(app);
    const server = app.listen(0);
    try { await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`); } finally { server.close(); }
  }

  it("serves discovery, registers with JSON and exchanges with a form, all open to any origin and never cached", async () => {
    await withServer(async (base) => {
      const pr = await fetch(`${base}/.well-known/oauth-protected-resource/api/mcp`);
      expect(pr.status).toBe(200);
      expect(pr.headers.get("access-control-allow-origin")).toBe("*");
      expect((await pr.json()).resource).toMatch(/\/api\/mcp$/);
      expect((await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json()).code_challenge_methods_supported).toEqual(["S256"]);
      expect((await fetch(`${base}/api/oauth/token`, { method: "OPTIONS" })).status).toBe(204);

      const reg = await fetch(`${base}/api/oauth/register`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ client_name: "Claude", redirect_uris: [REDIRECT] }) });
      expect(reg.status).toBe(201);
      expect(reg.headers.get("cache-control")).toBe("no-store");
      const client = await reg.json();
      const bad = await fetch(`${base}/api/oauth/register`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ redirect_uris: ["http://evil.example"] }) });
      expect(bad.status).toBe(400);
      expect((await bad.json()).error).toBe("invalid_redirect_uri");

      const { redirect } = await caller(2, 2).mcpTokens.approveAuthorization(authParams(client.client_id));
      const code = new URL(redirect).searchParams.get("code")!;
      const form = new URLSearchParams({ grant_type: "authorization_code", code, client_id: client.client_id, redirect_uri: REDIRECT, code_verifier: VERIFIER });
      const tok = await fetch(`${base}/api/oauth/token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: form });
      expect(tok.status).toBe(200);
      expect(tok.headers.get("cache-control")).toBe("no-store");
      const tokens = await tok.json();
      const again = await fetch(`${base}/api/oauth/token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: form });
      expect(again.status).toBe(400);
      expect((await again.json()).error).toBe("invalid_grant");

      const mcp = await fetch(`${base}/api/mcp`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokens.access_token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
      expect(mcp.status).toBe(401); // the reused code revoked the grant
      const none = await fetch(`${base}/api/mcp`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      expect(none.status).toBe(401);
      expect(none.headers.get("access-control-expose-headers")).toBe("WWW-Authenticate");
      expect(none.headers.get("www-authenticate")).toContain("resource_metadata=");
    });
  });
});

describe("wiring", () => {
  it("the consent page needs a sign-in, can't be framed, and its calls read at most the public body limit", () => {
    expect(read("client/src/App.tsx")).toContain('<Route path="/oauth/authorize"><AuthGate><OAuthAuthorize /></AuthGate></Route>');
    expect(isEmbeddablePath("/oauth/authorize")).toBe(false);
    expect(isPublicBodyPath("/api/oauth/token")).toBe(true);
    expect(isPublicBodyPath("/api/oauth/register")).toBe(true);
  });

  it("the consent procedures go through the workspace middleware like every screen", () => {
    const src = read("server/routers/mcpTokens.ts");
    for (const p of ["describeAuthorization", "approveAuthorization", "denyAuthorization", "connectedApps", "disconnectApp"]) {
      expect(src, p).toMatch(new RegExp(`  ${p}: workspaceProcedure`));
    }
  });
});
