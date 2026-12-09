/**
 * OAuth sign-in for the Claude connector (follow-up to MissionForge step 6),
 * per the MCP authorization spec: OAuth 2.1 with PKCE (S256 only), dynamic
 * client registration for public clients (no secrets), and short-lived
 * access tokens with rotating refresh tokens.
 *
 * Everything a client gets acts as one person in one workspace and only
 * reads, exactly like a connector token: resolveToken turns an access token
 * into the same owner, through the same checks (revoked, person left,
 * workspace archived). Only SHA-256 hashes of codes and tokens are stored.
 */
import crypto from "crypto";
import { and, desc, eq, gt, inArray, isNull } from "drizzle-orm";
import { oauthClients, oauthCodes, oauthGrants } from "../../drizzle/schema";
import type { getDb } from "../db";
import { affectedRowsOf } from "../_core/claim";
import { appUrl } from "../appUrl";
import { ownerFor } from "./mcpTokens";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

export const OAUTH_SCOPE = "velocity.read";
export const ACCESS_TTL_S = 60 * 60;
export const REFRESH_TTL_MS = 30 * 86_400_000;
export const CODE_TTL_MS = 10 * 60_000;
export const MAX_REDIRECT_URIS = 5;

const sha = (raw: string) => crypto.createHash("sha256").update(raw, "utf8").digest("hex");
const secret = (prefix: string) => `${prefix}${crypto.randomBytes(32).toString("base64url")}`;
const looksLike = (prefix: string, raw: unknown) => typeof raw === "string" && new RegExp(`^${prefix}[A-Za-z0-9_-]{43}$`).test(raw);

export const issuer = () => appUrl("/").replace(/\/$/, "");
export const resourceUrl = () => appUrl("/api/mcp");

export class OAuthError extends Error {
  constructor(public code: string, message: string, public status = 400) { super(message); }
}

/** https anywhere; http only to this machine (a desktop client's loopback). No fragments. */
export function validRedirectUri(raw: unknown): raw is string {
  if (typeof raw !== "string" || raw.length > 500) return false;
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  if (u.hash || u.username || u.password) return false;
  if (u.protocol === "https:") return true;
  return u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
}

export function protectedResourceMetadata() {
  return { resource: resourceUrl(), authorization_servers: [issuer()], scopes_supported: [OAUTH_SCOPE], bearer_methods_supported: ["header"], resource_name: "Velocity" };
}

export function authorizationServerMetadata() {
  return {
    issuer: issuer(),
    authorization_endpoint: appUrl("/oauth/authorize"),
    token_endpoint: appUrl("/api/oauth/token"),
    registration_endpoint: appUrl("/api/oauth/register"),
    scopes_supported: [OAUTH_SCOPE],
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    authorization_response_iss_parameter_supported: true,
  };
}

/** RFC 7591 registration of a public client. */
export async function registerClient(db: Db, body: Record<string, unknown>) {
  const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
  if (!uris.length || uris.length > MAX_REDIRECT_URIS || !uris.every(validRedirectUri)) {
    throw new OAuthError("invalid_redirect_uri", `Give 1 to ${MAX_REDIRECT_URIS} redirect URIs, each https (or http to localhost), without a fragment.`);
  }
  const grants = Array.isArray(body.grant_types) ? body.grant_types.map(String) : ["authorization_code", "refresh_token"];
  if (grants.some((g) => g !== "authorization_code" && g !== "refresh_token")) throw new OAuthError("invalid_client_metadata", "Only authorization_code and refresh_token are supported.");
  const name = (typeof body.client_name === "string" ? body.client_name.trim() : "").slice(0, 100) || "An MCP client";
  const clientId = `vlcid_${crypto.randomBytes(16).toString("base64url")}`;
  await db.insert(oauthClients).values({ clientId, name, redirectUris: uris } as never);
  return {
    client_id: clientId, client_id_issued_at: Math.floor(Date.now() / 1000), client_name: name, redirect_uris: uris,
    grant_types: grants, response_types: ["code"], token_endpoint_auth_method: "none", scope: OAUTH_SCOPE,
  };
}

export type AuthorizeParams = {
  response_type?: string; client_id?: string; redirect_uri?: string; code_challenge?: string;
  code_challenge_method?: string; state?: string; scope?: string; resource?: string;
};

/**
 * Whether an authorization request is one we will answer, and for whom. Until
 * the client and its exact redirect URI are known, nothing redirects anywhere:
 * an unknown redirect is an error shown on the page, never followed.
 */
export async function checkAuthorization(db: Db, p: AuthorizeParams): Promise<{ clientId: string; clientName: string; redirectUri: string; redirectHost: string }> {
  const [client] = p.client_id ? await db.select().from(oauthClients).where(eq(oauthClients.clientId, String(p.client_id))).limit(1) : [];
  if (!client) throw new OAuthError("invalid_client", "This app isn't registered with Velocity. Start the connection again from the app.");
  const registered = Array.isArray(client.redirectUris) ? (client.redirectUris as unknown[]).map(String) : [];
  if (!p.redirect_uri || !registered.includes(p.redirect_uri)) throw new OAuthError("invalid_request", "The return address doesn't match the one this app registered.");
  if (p.response_type !== "code") throw new OAuthError("unsupported_response_type", "Only the authorization code flow is supported.");
  if (p.code_challenge_method !== "S256" || !/^[A-Za-z0-9_-]{43,128}$/.test(String(p.code_challenge ?? ""))) throw new OAuthError("invalid_request", "A PKCE code challenge (S256) is required.");
  if (p.resource && p.resource.replace(/\/$/, "") !== resourceUrl()) throw new OAuthError("invalid_target", "This sign-in is only for Velocity's connector.");
  if (p.scope && p.scope.split(/\s+/).some((s) => s && s !== OAUTH_SCOPE)) throw new OAuthError("invalid_scope", `The only scope is ${OAUTH_SCOPE}.`);
  return { clientId: client.clientId, clientName: client.name, redirectUri: p.redirect_uri, redirectHost: new URL(p.redirect_uri).host };
}

const withParams = (base: string, params: Record<string, string | undefined>) => {
  const u = new URL(base);
  for (const [k, v] of Object.entries(params)) if (v != null) u.searchParams.set(k, v);
  return u.toString();
};

/** The person said yes: a one-time code for the client, ten minutes to use it. */
export async function approveAuthorization(db: Db, workspaceId: number, userId: number, p: AuthorizeParams, now = Date.now()): Promise<string> {
  const ok = await checkAuthorization(db, p);
  const code = secret("vlx_");
  await db.insert(oauthCodes).values({
    codeHash: sha(code), clientId: ok.clientId, workspaceId, userId, redirectUri: ok.redirectUri,
    codeChallenge: String(p.code_challenge), expiresAt: new Date(now + CODE_TTL_MS),
  } as never);
  return withParams(ok.redirectUri, { code, state: p.state, iss: issuer() });
}

/** The person said no: back to the (registered) client with access_denied. */
export async function denyAuthorization(db: Db, p: AuthorizeParams): Promise<string> {
  const ok = await checkAuthorization(db, p);
  return withParams(ok.redirectUri, { error: "access_denied", state: p.state, iss: issuer() });
}

async function issueGrant(db: Db, g: { workspaceId: number; userId: number; clientId: string; codeId: number | null }, now: number) {
  const access = secret("vla_"), refresh = secret("vlr_");
  await db.insert(oauthGrants).values({
    workspaceId: g.workspaceId, userId: g.userId, clientId: g.clientId, codeId: g.codeId,
    accessHash: sha(access), accessExpiresAt: new Date(now + ACCESS_TTL_S * 1000),
    refreshHash: sha(refresh), refreshExpiresAt: new Date(now + REFRESH_TTL_MS),
  } as never);
  return { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL_S, refresh_token: refresh, scope: OAUTH_SCOPE };
}

/** RFC 7636 S256: base64url(sha256(verifier)) is always 43 characters. */
export function pkceOk(verifier: unknown, challenge: string): boolean {
  if (typeof verifier !== "string" || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  const want = Buffer.from(crypto.createHash("sha256").update(verifier, "ascii").digest("base64url"));
  const got = Buffer.from(challenge);
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

/** POST /api/oauth/token. */
export async function exchangeToken(db: Db, body: Record<string, unknown>, now = Date.now()) {
  const grant = String(body.grant_type ?? "");
  const clientId = String(body.client_id ?? "");
  if (grant === "authorization_code") {
    const code = body.code;
    if (!looksLike("vlx_", code)) throw new OAuthError("invalid_grant", "The code is not valid.");
    const hash = sha(code as string);
    const claimed = await db.update(oauthCodes).set({ usedAt: new Date(now) } as never)
      .where(and(eq(oauthCodes.codeHash, hash), isNull(oauthCodes.usedAt), gt(oauthCodes.expiresAt, new Date(now))));
    const [row] = await db.select().from(oauthCodes).where(eq(oauthCodes.codeHash, hash)).limit(1);
    if (affectedRowsOf(claimed) !== 1 || !row) {
      // A code used twice may have been stolen: whatever it already issued stops (RFC 6749 §4.1.2).
      if (row?.usedAt) await db.update(oauthGrants).set({ revokedAt: new Date(now) } as never).where(and(eq(oauthGrants.codeId, row.id), isNull(oauthGrants.revokedAt)));
      throw new OAuthError("invalid_grant", "The code is not valid, has expired or was already used.");
    }
    if (row.clientId !== clientId || row.redirectUri !== String(body.redirect_uri ?? "")) throw new OAuthError("invalid_grant", "The code was issued to a different app or return address.");
    if (!pkceOk(body.code_verifier, row.codeChallenge)) throw new OAuthError("invalid_grant", "The PKCE code verifier doesn't match.");
    if (body.resource && String(body.resource).replace(/\/$/, "") !== resourceUrl()) throw new OAuthError("invalid_target", "This token is only for Velocity's connector.");
    return issueGrant(db, { workspaceId: row.workspaceId, userId: row.userId, clientId: row.clientId, codeId: row.id }, now);
  }
  if (grant === "refresh_token") {
    const refresh = body.refresh_token;
    if (!looksLike("vlr_", refresh)) throw new OAuthError("invalid_grant", "The refresh token is not valid.");
    const oldHash = sha(refresh as string);
    const [g] = await db.select().from(oauthGrants).where(eq(oauthGrants.refreshHash, oldHash)).limit(1);
    if (!g || g.revokedAt || new Date(g.refreshExpiresAt).getTime() <= now || g.clientId !== clientId) throw new OAuthError("invalid_grant", "The refresh token is not valid, has expired or was revoked.");
    // Someone who has left, or an archived workspace, gets nothing new.
    if (!(await ownerFor(db, g.workspaceId, g.userId))) throw new OAuthError("invalid_grant", "This sign-in no longer has access to the workspace.");
    // Rotate: the old refresh token stops the moment the new pair exists.
    const access = secret("vla_"), next = secret("vlr_");
    const res = await db.update(oauthGrants).set({
      accessHash: sha(access), accessExpiresAt: new Date(now + ACCESS_TTL_S * 1000),
      refreshHash: sha(next), refreshExpiresAt: new Date(now + REFRESH_TTL_MS),
    } as never).where(and(eq(oauthGrants.id, g.id), eq(oauthGrants.refreshHash, oldHash), isNull(oauthGrants.revokedAt)));
    if (affectedRowsOf(res) !== 1) throw new OAuthError("invalid_grant", "The refresh token was already used.");
    return { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL_S, refresh_token: next, scope: OAUTH_SCOPE };
  }
  throw new OAuthError("unsupported_grant_type", "Use authorization_code or refresh_token.");
}

/** The apps a person has connected with sign-in, still able to refresh. */
export async function listConnectedApps(db: Db, workspaceId: number, userId: number, now = Date.now()) {
  const rows = await db.select({ id: oauthGrants.id, clientId: oauthGrants.clientId, createdAt: oauthGrants.createdAt, lastUsedAt: oauthGrants.lastUsedAt, refreshExpiresAt: oauthGrants.refreshExpiresAt })
    .from(oauthGrants).where(and(eq(oauthGrants.workspaceId, workspaceId), eq(oauthGrants.userId, userId), isNull(oauthGrants.revokedAt)))
    .orderBy(desc(oauthGrants.id));
  const live = rows.filter((r) => new Date(r.refreshExpiresAt).getTime() > now);
  const ids = [...new Set(live.map((r) => r.clientId))];
  const clients = ids.length ? await db.select({ clientId: oauthClients.clientId, name: oauthClients.name }).from(oauthClients).where(inArray(oauthClients.clientId, ids)) : [];
  const nameOf = new Map(clients.map((c) => [c.clientId, c.name]));
  return live.map((r) => ({ id: r.id, name: nameOf.get(r.clientId) ?? "An MCP client", createdAt: r.createdAt, lastUsedAt: r.lastUsedAt }));
}

export async function revokeConnectedApp(db: Db, workspaceId: number, userId: number, id: number, now = Date.now()): Promise<boolean> {
  const res = await db.update(oauthGrants).set({ revokedAt: new Date(now) } as never)
    .where(and(eq(oauthGrants.id, id), eq(oauthGrants.workspaceId, workspaceId), eq(oauthGrants.userId, userId), isNull(oauthGrants.revokedAt)));
  return affectedRowsOf(res) === 1;
}
