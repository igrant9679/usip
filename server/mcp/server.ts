/**
 * The Claude connector (MissionForge review section 5, step 6): a remote MCP
 * server at /api/mcp, Streamable HTTP, stateless JSON responses.
 *
 * Read-only. Every tool calls an existing app procedure as the token's
 * person in the token's workspace, through the same middleware a signed-in
 * screen goes through: role checks, the workspace's two-factor rule and the
 * workspace scoping all apply unchanged. Nothing here writes, sends or
 * spends credits. A person makes and revokes their own tokens in Settings,
 * Profile.
 */
import type { Express, Request, Response } from "express";
import rateLimit from "express-rate-limit";
import { rateLimitKey, clientIpOf } from "../_core/clientIp";
import { tellMember } from "../_core/memberError";
import { getDb } from "../db";
import { resolveToken, type TokenOwner } from "../services/mcpTokens";
import { OAuthError, authorizationServerMetadata, exchangeToken, protectedResourceMetadata, registerClient } from "../services/mcpOAuth";
import { appUrl } from "../appUrl";

export const MCP_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;
const LIMIT = (n: unknown, d: number, max: number) => Math.max(1, Math.min(max, Number.isInteger(n) ? Number(n) : d));
const str = (v: unknown, max = 200) => (typeof v === "string" ? v.trim().slice(0, max) : "");

type Caller = ReturnType<(typeof import("../routers"))["appRouter"]["createCaller"]>;

type Tool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run: (c: Caller, args: Record<string, unknown>) => Promise<unknown>;
};

const pick = <T extends Record<string, unknown>>(row: T, keys: string[]) => Object.fromEntries(keys.filter((k) => k in row).map((k) => [k, row[k]]));

export const MCP_TOOLS: Tool[] = [
  {
    name: "this_week",
    description: "Last week's numbers, relationships going quiet, this week's deadlines and each person's top three tasks.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: async (c) => (await c.mondayBrief.preview()).brief,
  },
  {
    name: "find",
    description: "Find people, companies and leads by name, email or company.",
    inputSchema: { type: "object", properties: { query: { type: "string", description: "What to look for" } }, required: ["query"], additionalProperties: false },
    run: async (c, a) => c.search.records({ q: str(a.query) }),
  },
  {
    name: "deals",
    description: "Deals, newest first. Optionally only open ones, or matching a name.",
    inputSchema: { type: "object", properties: { search: { type: "string" }, openOnly: { type: "boolean" }, limit: { type: "integer", minimum: 1, maximum: 50 } }, additionalProperties: false },
    run: async (c, a) => (await c.opportunities.list({ search: str(a.search) || undefined, openOnly: a.openOnly === true ? true : undefined, limit: LIMIT(a.limit, 20, 50) }) as Array<Record<string, unknown>>)
      .map((d) => pick(d, ["id", "name", "accountId", "stage", "value", "closeDate", "nextStep", "ownerUserId", "updatedAt"])),
  },
  {
    name: "people",
    description: "Contacts, matching a name or email.",
    inputSchema: { type: "object", properties: { search: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 50 } }, additionalProperties: false },
    run: async (c, a) => (await c.contacts.list({ search: str(a.search) || undefined, limit: LIMIT(a.limit, 20, 50) }) as Array<Record<string, unknown>>)
      .map((p) => pick(p, ["id", "firstName", "lastName", "title", "email", "phone", "accountId"])),
  },
  {
    name: "tasks",
    description: "Open tasks, soonest due first: yours, or everyone's if your role allows.",
    inputSchema: { type: "object", properties: { everyone: { type: "boolean" }, limit: { type: "integer", minimum: 1, maximum: 50 } }, additionalProperties: false },
    run: async (c, a) => (await c.tasks.list({ mine: a.everyone === true ? undefined : true, status: "open", order: "soonest", limit: LIMIT(a.limit, 20, 50) }) as Array<Record<string, unknown>>)
      .map((t) => pick(t, ["id", "title", "type", "priority", "dueAt", "relatedType", "relatedId", "recordName", "ownerUserId"])),
  },
  {
    name: "approvals",
    description: "Emails waiting for someone to approve them. Read-only: approving stays in Velocity.",
    inputSchema: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 50 } }, additionalProperties: false },
    run: async (c, a) => (await c.emailDrafts.list({ status: "pending_review", limit: LIMIT(a.limit, 20, 50) }) as Array<Record<string, unknown>>)
      .map((d) => ({ ...pick(d, ["id", "subject", "toEmail", "createdAt"]), preview: String(d.body ?? "").slice(0, 300) })),
  },
];

type RpcReq = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
const rpcError = (id: RpcReq["id"], code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

/**
 * `clientIp` is the connector request's own address, so the workspace's IP
 * allowlist (2026-12-09) judges a connector call as it judges the app.
 */
async function callerFor(owner: TokenOwner, clientIp?: string): Promise<Caller> {
  const { appRouter } = await import("../routers");
  return appRouter.createCaller({
    user: owner.user,
    req: { protocol: "https", headers: { "x-workspace-id": String(owner.workspaceId) }, ip: clientIp },
    res: { clearCookie: () => undefined, cookie: () => undefined },
  } as never);
}

/** One JSON-RPC message, answered. Null for a notification (no reply). */
export async function handleRpc(owner: TokenOwner, msg: RpcReq, clientIp?: string): Promise<Record<string, unknown> | null> {
  if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return rpcError(msg?.id, -32600, "Invalid request");
  const isNotification = msg.id === undefined;
  if (isNotification) return null;
  switch (msg.method) {
    case "initialize": {
      const asked = String(msg.params?.protocolVersion ?? "");
      const protocolVersion = (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(asked) ? asked : MCP_PROTOCOL_VERSIONS[0];
      return { jsonrpc: "2.0", id: msg.id, result: {
        protocolVersion, capabilities: { tools: { listChanged: false } }, serverInfo: { name: "velocity", version: "1.0.0" },
        instructions: "Velocity, read-only: this week, find, deals, people, tasks and approvals, as the person who made the token.",
      } };
    }
    case "ping":
      return { jsonrpc: "2.0", id: msg.id, result: {} };
    case "tools/list":
      return { jsonrpc: "2.0", id: msg.id, result: { tools: MCP_TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema, annotations: { readOnlyHint: true } })) } };
    case "tools/call": {
      const tool = MCP_TOOLS.find((t) => t.name === msg.params?.name);
      if (!tool) return rpcError(msg.id, -32602, "Unknown tool");
      const args = (msg.params?.arguments && typeof msg.params.arguments === "object" ? msg.params.arguments : {}) as Record<string, unknown>;
      try {
        const data = await tool.run(await callerFor(owner, clientIp), args);
        return { jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: JSON.stringify(data) }], isError: false } };
      } catch (e) {
        // The procedure's own message (e.g. "two-factor required"), never a stack.
        const message = tellMember("[mcp] tool", e, "That didn't work.").slice(0, 300);
        return { jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: message }], isError: true } };
      }
    }
    default:
      return rpcError(msg.id, -32601, "Method not found");
  }
}

const mcpLimiter = rateLimit({
  windowMs: 60_000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: rateLimitKey,
  handler: (_req: Request, res: Response) => { res.status(429).json(rpcError(null, -32000, "Too many requests. Wait a minute.")); },
  skip: () => process.env.NODE_ENV === "test",
});

export async function handleMcpPost(req: Request, res: Response): Promise<void> {
  const auth = String(req.headers.authorization ?? "");
  const raw = /^Bearer\s+(\S+)$/i.exec(auth)?.[1] ?? "";
  const db = await getDb();
  const owner = db && raw ? await resolveToken(db, raw) : null;
  if (!owner) {
    // Points an OAuth client at the sign-in (RFC 9728); a token still works as before.
    res.setHeader("WWW-Authenticate", `Bearer realm="velocity", resource_metadata="${appUrl("/.well-known/oauth-protected-resource/api/mcp")}"`);
    res.status(401).json(rpcError(null, -32001, "Sign in to Velocity, or use a connector token from Settings, Profile."));
    return;
  }
  const body = req.body as RpcReq | RpcReq[] | undefined;
  if (Array.isArray(body)) { res.status(400).json(rpcError(null, -32600, "Batches are not supported")); return; }
  const reply = await handleRpc(owner, body ?? {}, clientIpOf(req));
  if (!reply) { res.status(202).end(); return; }
  res.json(reply);
}

const oauthLimiter = (max: number) => rateLimit({
  windowMs: 60_000, max, standardHeaders: true, legacyHeaders: false, keyGenerator: rateLimitKey,
  handler: (_req: Request, res: Response) => { res.status(429).json({ error: "slow_down", error_description: "Too many requests. Wait a minute." }); },
  skip: () => process.env.NODE_ENV === "test",
});

/** No cookies are involved in any of these, so any origin may call them. */
function openCors(req: Request, res: Response, next: () => void) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, MCP-Protocol-Version");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Expose-Headers", "WWW-Authenticate");
  if (req.method === "OPTIONS") { res.status(204).end(); return; }
  next();
}

function oauthFailure(res: Response, e: unknown) {
  if (e instanceof OAuthError) { res.status(e.status).json({ error: e.code, error_description: e.message }); return; }
  res.status(500).json({ error: "server_error", error_description: "That didn't work. Try again." });
}

const formOrJson = (req: Request) => (req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {});

export function registerOAuthMetadataAndEndpoints(app: Express) {
  for (const path of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/api/mcp"]) {
    app.options(path, openCors);
    app.get(path, openCors, (_req, res) => { res.json(protectedResourceMetadata()); });
  }
  app.options("/.well-known/oauth-authorization-server", openCors);
  app.get("/.well-known/oauth-authorization-server", openCors, (_req, res) => { res.json(authorizationServerMetadata()); });
  app.options("/api/oauth/register", openCors);
  app.post("/api/oauth/register", openCors, oauthLimiter(10), (req, res) => {
    void (async () => {
      const db = await getDb();
      if (!db) throw new OAuthError("temporarily_unavailable", "Try again in a minute.", 503);
      const client = await registerClient(db, formOrJson(req));
      res.setHeader("Cache-Control", "no-store");
      res.status(201).json(client);
    })().catch((e) => oauthFailure(res, e));
  });
  app.options("/api/oauth/token", openCors);
  app.post("/api/oauth/token", openCors, oauthLimiter(30), (req, res) => {
    void (async () => {
      const db = await getDb();
      if (!db) throw new OAuthError("temporarily_unavailable", "Try again in a minute.", 503);
      const tokens = await exchangeToken(db, formOrJson(req));
      res.setHeader("Cache-Control", "no-store");
      res.json(tokens);
    })().catch((e) => { res.setHeader("Cache-Control", "no-store"); oauthFailure(res, e); });
  });
}

export function registerMcpRoutes(app: Express) {
  registerOAuthMetadataAndEndpoints(app);
  app.options("/api/mcp", openCors);
  app.use("/api/mcp", (req, res, next) => (req.method === "OPTIONS" ? next() : openCors(req, res, next)));
  app.post("/api/mcp", mcpLimiter, (req, res) => { void handleMcpPost(req, res).catch(() => res.status(500).json(rpcError(null, -32603, "Internal error"))); });
  // No server-sent stream and no sessions: GET and DELETE are not offered.
  app.get("/api/mcp", (_req, res) => { res.setHeader("Allow", "POST"); res.status(405).end(); });
  app.delete("/api/mcp", (_req, res) => { res.setHeader("Allow", "POST"); res.status(405).end(); });
}
