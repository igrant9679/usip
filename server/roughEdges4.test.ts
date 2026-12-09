/**
 * Rough edges, batch 4 (review 2026-12-09):
 *
 *   2 · Settings → Integrations: the Stripe, Custom Webhook and Google Maps
 *       tiles stored keys and a URL nothing read, and the form closed before
 *       the save finished, so a failed save lost what was typed.
 *   5 · The IP allowlist saved and was never enforced. It is now, in the same
 *       gate as the 2FA rule, with guards so it cannot lock the workspace out.
 *   1 · The guided mailbox wizard's Google and Outlook tiles saved a typed
 *       address as a mailbox that could never send, and Test IMAP only
 *       checked that the fields were filled in.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "e".repeat(64);
  return { db: null as any, imapOpts: null as any, imapFail: null as any, imapConnected: 0 };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./_core/llm", async (a) => ({ ...(await a<typeof import("./_core/llm")>()), invokeLLM: async () => { throw new Error("no AI in tests"); } }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("imapflow", () => ({
  ImapFlow: class {
    constructor(opts: unknown) { h.imapOpts = opts; }
    on() { return this; }
    async connect() { if (h.imapFail) throw h.imapFail; h.imapConnected++; }
    async logout() {}
  },
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { invalidateArchivedWorkspaceCache } from "./_core/workspaceArchive";
import { invalidateSecurityPolicyCache } from "./_core/securityPolicy";
import { workspaceDoorRefusal } from "./_core/workspace";
import { SAVABLE_PROVIDERS } from "./routers/integrations";
import { OAUTH_MAILBOX_CANNOT_SEND, testImapConnection, testSmtpConnection } from "./routers/sendingAccounts";
import { handleRpc } from "./mcp/server";
import {
  IP_NOT_ALLOWED_ERR_PREFIX, invalidAllowlistEntries, ipFromNotAllowedMessage, ipMatchesAllowlist,
  ipNotAllowedMessage, isInternalIp, normalizeAllowlist, parseIp,
  enforcedAllowlist, readStoredAllowlist, storeAllowlist,
} from "@shared/ipAllowlist";

const ROOT = join(__dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8").replace(/\r\n/g, "\n");
const code = (p: string) => read(p).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const rows = (t: string) => h.db.rowsOf(t) as any[];
const WS = 2, ADMIN = 7, REP = 8, SUPER = 9;

const callerAs = (userId: number, ip?: string) => appRouter.createCaller({
  user: rows("users").find((u) => u.id === userId),
  req: { protocol: "https", headers: { "x-workspace-id": String(WS) }, ...(ip ? { ip } : {}) },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);

/** A list as the Security tab stores it since enforcement began. */
function setAllowlist(list: string[]) {
  rows("workspace_settings")[0].ipAllowlist = list.length ? { entries: list, enforcedSince: "2026-12-09T22:00:00.000Z" } : [];
  invalidateSecurityPolicyCache();
}
/** A list as the field stored it before July 2026, when nothing checked it. */
function setLegacyAllowlist(list: unknown) {
  rows("workspace_settings")[0].ipAllowlist = list;
  invalidateSecurityPolicyCache();
}

beforeEach(() => {
  h.db = makeSqlFakeDb({ realMembers: true });
  h.imapOpts = null; h.imapFail = null; h.imapConnected = 0;
  invalidateArchivedWorkspaceCache();
  invalidateSecurityPolicyCache();
  rows("workspaces").push({ id: WS, name: "Acme", slug: "acme", ownerUserId: ADMIN, archivedAt: null, plan: "trial" });
  rows("users").push(
    { id: ADMIN, openId: "local:7", name: "Ann Lee", email: "ann@acme.example", role: "user", loginMethod: "password" },
    { id: REP, openId: "local:8", name: "Raj Rao", email: "raj@acme.example", role: "user", loginMethod: "password" },
    { id: SUPER, openId: "local:9", name: "Sam Su", email: "sam@acme.example", role: "user", loginMethod: "password" },
  );
  rows("workspace_members").push(
    { id: 1, workspaceId: WS, userId: ADMIN, role: "admin", deactivatedAt: null, inviteToken: null, lastActiveAt: new Date(), createdAt: new Date() },
    { id: 2, workspaceId: WS, userId: REP, role: "rep", deactivatedAt: null, inviteToken: null, lastActiveAt: new Date(), createdAt: new Date() },
    { id: 3, workspaceId: WS, userId: SUPER, role: "super_admin", deactivatedAt: null, inviteToken: null, lastActiveAt: new Date(), createdAt: new Date() },
  );
  rows("workspace_settings").push({ id: 1, workspaceId: WS, enforce2fa: false, ipAllowlist: [], sessionTimeoutMin: 10080 });
});

/* ── 2 · integrations ──────────────────────────────────────────────────── */

describe("Settings → Integrations stores only what something reads (2)", () => {
  it("only SendGrid and Turnstile can be saved", () => {
    expect([...SAVABLE_PROVIDERS].sort()).toEqual(["sendgrid", "turnstile"]);
  });

  it("Stripe, Custom Webhook and Google Maps are refused, and nothing is stored", async () => {
    for (const provider of ["stripe", "webhook", "google_maps"]) {
      await expect(callerAs(ADMIN).integrations.save({ provider, config: { secretKey: "sk_x", url: "https://a.example" }, status: "connected" }))
        .rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(rows("workspace_integrations").filter((r) => ["stripe", "webhook", "google_maps"].includes(r.provider))).toEqual([]);
  });

  it("Turnstile still saves", async () => {
    await callerAs(ADMIN).integrations.save({ provider: "turnstile", config: { siteKey: "site-1", secretKey: "sec" }, status: "connected" });
    const row = rows("workspace_integrations").find((r) => r.provider === "turnstile");
    expect(row.config.siteKey).toBe("site-1");
    expect(row.config.secretKeyEnc).toBeTruthy();
  });

  it("the tab no longer offers the three, and SCIM opens its own page", () => {
    const s = read("client/src/pages/usip/Settings.tsx");
    const meta = s.slice(s.indexOf("const PROVIDER_META"), s.indexOf("const ALL_PROVIDERS"));
    expect(meta.length).toBeGreaterThan(100);
    for (const gone of ["google_maps:", "stripe:", "webhook:", "Custom Webhook", "publishableKey"]) expect(meta).not.toContain(gone);
    expect(meta).toContain('href: "/v2/settings/scim"');
  });

  it("the form closes when the save lands, not at the click", () => {
    const s = code("client/src/pages/usip/Settings.tsx");
    const saveConfig = s.slice(s.indexOf("const saveConfig = (provider: string) => {"), s.indexOf("const statusIcon"));
    expect(saveConfig).toContain("saveMut.mutate(");
    expect(saveConfig).not.toContain("setConfigOpen(null)");
    const mut = s.slice(s.indexOf("const saveMut = trpc.integrations.save.useMutation({"), s.indexOf("const testMut"));
    expect(mut).toMatch(/onSuccess: \(\) => \{[^}]*setConfigOpen\(null\);/);
  });
});

/* ── 5 · the IP allowlist ──────────────────────────────────────────────── */

describe("the allowlist reads addresses and ranges the way the gate does (5)", () => {
  it("matches single addresses and CIDR ranges, IPv4 and IPv6", () => {
    const list = ["203.0.113.0/24", "198.51.100.42", "2001:db8::/32"];
    expect(ipMatchesAllowlist("203.0.113.9", list)).toBe(true);
    expect(ipMatchesAllowlist("203.0.114.9", list)).toBe(false);
    expect(ipMatchesAllowlist("198.51.100.42", list)).toBe(true);
    expect(ipMatchesAllowlist("198.51.100.43", list)).toBe(false);
    expect(ipMatchesAllowlist("2001:db8:abcd::1", list)).toBe(true);
    expect(ipMatchesAllowlist("2001:db9::1", list)).toBe(false);
  });

  it("a range typed with its host part filled in still means the whole range", () => {
    // People paste their own address with a /24 on it; that is the /24.
    expect(ipMatchesAllowlist("203.0.113.9", ["203.0.113.77/24"])).toBe(true);
    expect(ipMatchesAllowlist("203.0.114.9", ["203.0.113.77/24"])).toBe(false);
    expect(ipMatchesAllowlist("2001:db8:ffff::1", ["2001:db8:1234::5/32"])).toBe(true);
  });

  it("an IPv4 caller reported as ::ffff:a.b.c.d matches a plain IPv4 entry", () => {
    expect(ipMatchesAllowlist("::ffff:198.51.100.42", ["198.51.100.42"])).toBe(true);
    expect(parseIp("::ffff:198.51.100.42")).toEqual(parseIp("198.51.100.42"));
  });

  it("refuses what it cannot read rather than guessing", () => {
    expect(invalidAllowlistEntries(["203.0.113.0/24", "203.0.113.0/33", "300.1.1.1", "010.1.1.1", "office", "2001:db8::/129", ""]))
      .toEqual(["203.0.113.0/33", "300.1.1.1", "010.1.1.1", "office", "2001:db8::/129"]);
    expect(ipMatchesAllowlist("10.0.0.1", ["office"])).toBe(false);
    expect(ipMatchesAllowlist("unknown", ["0.0.0.0/0"])).toBe(false);
  });

  it("normalises: trimmed, blanks and repeats dropped, order kept", () => {
    expect(normalizeAllowlist([" 203.0.113.0/24 ", "", "198.51.100.42", "203.0.113.0/24"])).toEqual(["203.0.113.0/24", "198.51.100.42"]);
  });

  it("knows an internal address when it sees one", () => {
    for (const ip of ["10.1.2.3", "172.16.0.1", "192.168.1.1", "127.0.0.1", "100.64.0.1", "169.254.1.1", "::1", "fd00::1", "fe80::1", "unknown"]) {
      expect(isInternalIp(ip), ip).toBe(true);
    }
    for (const ip of ["203.0.113.9", "8.8.8.8", "2001:db8::1", "172.32.0.1"]) expect(isInternalIp(ip), ip).toBe(false);
  });

  it("the refusal names the address, and the client can read it back", () => {
    const m = ipNotAllowedMessage("203.0.113.9");
    expect(m.startsWith(IP_NOT_ALLOWED_ERR_PREFIX)).toBe(true);
    expect(ipFromNotAllowedMessage(m)).toBe("203.0.113.9");
    expect(ipFromNotAllowedMessage(ipNotAllowedMessage("2001:db8::1"))).toBe("2001:db8::1");
    expect(ipFromNotAllowedMessage("Something else")).toBeNull();
  });
});

describe("the allowlist is enforced at the workspace door (5)", () => {
  it("a member outside the list is refused, naming their address", async () => {
    setAllowlist(["203.0.113.0/24"]);
    await expect(callerAs(REP, "198.51.100.7").settings.revenue()).rejects.toMatchObject({
      code: "FORBIDDEN", message: ipNotAllowedMessage("198.51.100.7"),
    });
  });

  it("a member inside the list is let in", async () => {
    setAllowlist(["203.0.113.0/24"]);
    await expect(callerAs(REP, "203.0.113.9").settings.revenue()).resolves.toBeTruthy();
  });

  it("a super admin is never refused, so somebody can always fix the list", async () => {
    setAllowlist(["203.0.113.0/24"]);
    await expect(callerAs(SUPER, "198.51.100.7").settings.revenue()).resolves.toBeTruthy();
  });

  it("an empty list lets everyone in", async () => {
    setAllowlist([]);
    await expect(callerAs(REP, "198.51.100.7").settings.revenue()).resolves.toBeTruthy();
  });

  it("a call made inside the server (no address) is not judged by it", async () => {
    setAllowlist(["203.0.113.0/24"]);
    await expect(callerAs(REP).settings.revenue()).resolves.toBeTruthy();
  });

  it("the archive message still comes first", async () => {
    setAllowlist(["203.0.113.0/24"]);
    rows("workspaces")[0].archivedAt = new Date();
    invalidateArchivedWorkspaceCache();
    await expect(callerAs(REP, "198.51.100.7").settings.revenue()).rejects.toMatchObject({ message: expect.stringContaining("archived") });
  });

  it("the doors outside tRPC judge the same address", async () => {
    setAllowlist(["203.0.113.0/24"]);
    const rep = rows("users").find((u) => u.id === REP);
    expect(await workspaceDoorRefusal(h.db, rep, WS, "198.51.100.7")).toBe(ipNotAllowedMessage("198.51.100.7"));
    expect(await workspaceDoorRefusal(h.db, rep, WS, "203.0.113.9")).toBeNull();
  });

  it("every door passes the caller's address", () => {
    for (const f of ["server/clientErrors.ts", "server/_core/mediaRoutes.ts", "server/_core/storageProxy.ts", "server/_core/streamHelpers.ts"]) {
      const src = code(f);
      const calls = src.match(/workspaceDoorRefusal\([^)]*\)/g) ?? [];
      expect(calls.length, f).toBeGreaterThan(0);
      for (const c of calls) expect(c, f).toContain("clientIpOf(req)");
    }
    expect(code("server/_core/workspace.ts")).toContain("workspaceGateRefusal(workspace, member, ctx.user, path, clientIpOf(ctx.req))");
  });

  it("the Claude connector is judged by its caller's address", async () => {
    setAllowlist(["203.0.113.0/24"]);
    const owner = { user: rows("users").find((u) => u.id === REP), workspaceId: WS } as any;
    const reply: any = await handleRpc(owner, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "approvals", arguments: {} } }, "198.51.100.7");
    expect(JSON.stringify(reply)).toContain(IP_NOT_ALLOWED_ERR_PREFIX);
    const mcp = code("server/mcp/server.ts");
    expect(mcp).toContain("handleRpc(owner, body ?? {}, clientIpOf(req))");
    expect(mcp).toContain("ip: clientIp");
  });
});

describe("saving a list cannot lock the workspace out (5)", () => {
  it("an entry the gate cannot read is refused", async () => {
    await expect(callerAs(ADMIN, "203.0.113.9").settings.save({ ipAllowlist: ["203.0.113.0/24", "office wifi"] }))
      .rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("office wifi") });
  });

  it("an admin cannot save a list that leaves out their own address", async () => {
    await expect(callerAs(ADMIN, "198.51.100.7").settings.save({ ipAllowlist: ["203.0.113.0/24"] }))
      .rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("198.51.100.7") });
    expect(rows("workspace_settings")[0].ipAllowlist).toEqual([]);
  });

  it("a super admin may, since they are never blocked", async () => {
    await callerAs(SUPER, "198.51.100.7").settings.save({ ipAllowlist: ["203.0.113.0/24"] });
    expect(rows("workspace_settings")[0].ipAllowlist).toMatchObject({ entries: ["203.0.113.0/24"], enforcedSince: expect.any(String) });
  });

  it("no list is saved while the app reads this request as an internal address", async () => {
    for (const ip of ["10.0.0.5", undefined]) {
      await expect(callerAs(SUPER, ip).settings.save({ ipAllowlist: ["10.0.0.0/8"] }))
        .rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("internal network address") });
    }
  });

  it("a good list is stored normalised, and takes effect at once", async () => {
    await callerAs(ADMIN, "203.0.113.9").settings.save({ ipAllowlist: [" 203.0.113.0/24", "", "203.0.113.0/24"] });
    expect(rows("workspace_settings")[0].ipAllowlist).toMatchObject({ entries: ["203.0.113.0/24"] });
    await expect(callerAs(REP, "198.51.100.7").settings.revenue()).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("an empty list turns it off from anywhere", async () => {
    setAllowlist(["203.0.113.0/24"]);
    await callerAs(SUPER, "198.51.100.7").settings.save({ ipAllowlist: [] });
    expect(rows("workspace_settings")[0].ipAllowlist).toEqual([]);
    await expect(callerAs(REP, "198.51.100.7").settings.revenue()).resolves.toBeTruthy();
  });
});

describe("a list nobody has looked at since it stopped being checked does not bite (5)", () => {
  it("a bare list, as the field saved it before July, is not enforced", async () => {
    setLegacyAllowlist(["203.0.113.0/24"]);
    await expect(callerAs(REP, "198.51.100.7").settings.revenue()).resolves.toBeTruthy();
    expect(enforcedAllowlist(["203.0.113.0/24"])).toEqual([]);
  });

  it("a list with nothing the gate can read blocks nobody, rather than everybody", async () => {
    setLegacyAllowlist({ entries: ["office wifi", "300.1.1.1"], enforcedSince: "2026-12-09T22:00:00.000Z" });
    await expect(callerAs(REP, "198.51.100.7").settings.revenue()).resolves.toBeTruthy();
    expect(enforcedAllowlist({ entries: ["office wifi", "203.0.113.0/24"], enforcedSince: "x" })).toEqual(["203.0.113.0/24"]);
  });

  it("the tab is told which it is, and saving the old list turns it on through the same guards", async () => {
    setLegacyAllowlist(["203.0.113.0/24"]);
    const before: any = await callerAs(ADMIN, "203.0.113.9").settings.get();
    expect(before.ipAllowlist).toEqual(["203.0.113.0/24"]);
    expect(before.ipAllowlistEnforced).toBe(false);
    await expect(callerAs(ADMIN, "198.51.100.7").settings.save({ ipAllowlist: ["203.0.113.0/24"] }))
      .rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("198.51.100.7") });
    await callerAs(ADMIN, "203.0.113.9").settings.save({ ipAllowlist: ["203.0.113.0/24"] });
    invalidateSecurityPolicyCache();
    const after: any = await callerAs(ADMIN, "203.0.113.9").settings.get();
    expect(after.ipAllowlistEnforced).toBe(true);
    await expect(callerAs(REP, "198.51.100.7").settings.revenue()).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("reads and writes the two shapes", () => {
    expect(readStoredAllowlist(["a", "", 3])).toEqual({ entries: ["a"], enforced: false });
    expect(readStoredAllowlist({ entries: ["a"], enforcedSince: "x" })).toEqual({ entries: ["a"], enforced: true });
    expect(readStoredAllowlist({ entries: [] })).toEqual({ entries: [], enforced: false });
    expect(readStoredAllowlist(null)).toEqual({ entries: [], enforced: false });
    expect(storeAllowlist([])).toEqual([]);
    expect(storeAllowlist(["203.0.113.0/24"], new Date("2026-12-09T22:00:00Z"))).toEqual({ entries: ["203.0.113.0/24"], enforcedSince: "2026-12-09T22:00:00.000Z" });
  });

  it("the Security tab says an old list isn't checked, and counts saving it as a change", () => {
    const src = read("client/src/pages/usip/Settings.tsx");
    expect(src).toMatch(/const ipChanged = ipList\.join\([^)]*\) !== normalizeAllowlist\(savedList\)\.join\([^)]*\) \|\| \(ipList\.length > 0 && !savedEnforced\);/);
    expect(src).toContain("{savedList.length > 0 && !savedEnforced && (");
    expect(src).toContain("This list was saved before the allowlist was enforced, so nothing checks it yet.");
    expect(read("server/_core/securityPolicy.ts")).toContain("ipAllowlist: enforcedAllowlist(row.ipAllowlist),");
    expect(read("server/routers/admin.ts")).toContain("if (allowlist !== undefined) patch.ipAllowlist = storeAllowlist(allowlist);");
  });
});

describe("a refused member is told why, on a screen that works (5)", () => {
  it("main.tsx raises the panel's event on the refusal", () => {
    const m = code("client/src/main.tsx");
    expect(m).toContain("isIpNotAllowedError(error.message)");
    expect(m).toContain("new CustomEvent(IP_NOT_ALLOWED_EVENT, { detail: error.message })");
  });

  it("the panel is mounted for every authed page, beside the 2FA one", () => {
    const app = read("client/src/App.tsx");
    const gate = app.slice(app.indexOf("function AuthGate("), app.indexOf("function PageLoading("));
    expect(gate).toContain("<MfaRequiredGate /><IpNotAllowedGate />");
    const panel = code("client/src/components/usip/IpNotAllowedGate.tsx");
    expect(panel).toContain("IP_NOT_ALLOWED_EVENT");
    expect(panel).toContain("ipFromNotAllowedMessage(message)");
  });

  it("the Security tab's list is editable, says what it does, and checks before saving", () => {
    const s = read("client/src/pages/usip/Settings.tsx");
    const tab = /function SecurityTab\([\s\S]*?\n}/.exec(s)![0];
    const field = tab.slice(tab.indexOf("IP allowlist (one per line"));
    expect(field).not.toContain("Not enforced yet.");
    expect(field).toContain("disabled={!canEdit}");
    expect(field).toContain("Add my address");
    expect(tab).toContain("const ipNote = allowlistNote();");
    expect(tab).toContain("if (ipNote === false) return;");
  });
});

/* ── 1 · the mailbox wizard ────────────────────────────────────────────── */

describe("a Google or Outlook mailbox is never saved unable to send (1)", () => {
  it("create refuses one made from a typed address alone", async () => {
    for (const provider of ["google_oauth", "outlook_oauth"] as const) {
      await expect(callerAs(ADMIN).sendingAccounts.create({ name: "x", provider, fromEmail: "x@acme.example" } as any))
        .rejects.toMatchObject({ code: "BAD_REQUEST", message: OAUTH_MAILBOX_CANNOT_SEND });
    }
    expect(rows("sending_accounts")).toEqual([]);
  });

  it("the connection test tells the truth: only a Microsoft sign-in sends", async () => {
    expect(await testSmtpConnection({ provider: "outlook_oauth", oauthAccessToken: "tok" })).toEqual({ ok: false, error: OAUTH_MAILBOX_CANNOT_SEND });
    expect(await testSmtpConnection({ provider: "google_oauth" })).toEqual({ ok: false, error: OAUTH_MAILBOX_CANNOT_SEND });
    expect(await testSmtpConnection({ provider: "outlook_oauth", unipileAccountId: "u1", unipileStatus: "OK" })).toEqual({ ok: true });
    const stale = await testSmtpConnection({ provider: "outlook_oauth", unipileAccountId: "u1", unipileStatus: "CREDENTIALS" });
    expect(stale.ok).toBe(false);
    expect(stale.error).toContain("reconnecting");
  });

  it("Check connection on a bridged mailbox reads its sign-in's status", async () => {
    rows("sending_accounts").push({ id: 40, workspaceId: WS, name: "M", provider: "outlook_oauth", fromEmail: "m@acme.example", unipileAccountId: "u-40", connectionStatus: "untested" });
    rows("unipile_accounts").push({ id: 1, workspaceId: WS, userId: ADMIN, unipileAccountId: "u-40", provider: "OUTLOOK", status: "OK" });
    const r: any = await callerAs(ADMIN).sendingAccounts.testConnection({ id: 40 });
    expect(r.ok).toBe(true);
    expect(rows("sending_accounts")[0].connectionStatus).toBe("connected");
  });
});

describe("Test IMAP Connection signs in (1)", () => {
  const ok = { host: "93.184.216.34", port: 993, secure: true, username: "me@acme.example", password: "app-pass" };

  it("a good login passes, with the settings the mailbox is saved with", async () => {
    expect(await testImapConnection(ok)).toEqual({ ok: true });
    expect(h.imapConnected).toBe(1);
    expect(h.imapOpts).toMatchObject({ host: "93.184.216.34", port: 993, secure: true, auth: { user: "me@acme.example", pass: "app-pass" } });
  });

  it("a refused password says so", async () => {
    h.imapFail = Object.assign(new Error("Command failed"), { authenticationFailed: true });
    const r = await testImapConnection(ok);
    expect(r.ok).toBe(false);
    expect(r.error).toContain("username or password");
  });

  it("an internal host is refused before any connection", async () => {
    const r = await testImapConnection({ ...ok, host: "127.0.0.1" });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("refused");
    expect(h.imapOpts).toBeNull();
  });

  it("missing fields are named", async () => {
    expect((await testImapConnection({ ...ok, host: " " })).error).toContain("host");
    expect((await testImapConnection({ ...ok, password: "" })).error).toContain("password");
  });

  it("is an admin's procedure, wired to the wizard's button", async () => {
    await expect(callerAs(REP).sendingAccounts.testImap(ok)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await callerAs(ADMIN).sendingAccounts.testImap(ok)).ok).toBe(true);
    const w = code("client/src/components/usip/settings/GuidedMailboxSetup.tsx");
    expect(w).toContain("trpc.sendingAccounts.testImap.useMutation()");
    expect(w).not.toContain("IMAP details look valid");
  });
});

describe("the wizard's tiles each lead somewhere that sends (1)", () => {
  const w = code("client/src/components/usip/settings/GuidedMailboxSetup.tsx");

  it("no tile saves a typed address as a Google or Outlook mailbox", () => {
    expect(w).not.toContain("OauthLinkDialog");
    expect(w).not.toMatch(/provider:\s*"(google|outlook)_oauth"/);
  });

  it("Google opens the SMTP form with Google's servers and app-password steps", () => {
    expect(w).toContain('if (provider === "google") { setSmtpPreset("gmail"); setModal("smtp"); return; }');
    expect(w).toContain('gmail: { smtpHost: "smtp.gmail.com", smtpPort: "465", smtpEnc: "SSL"');
    expect(w).toContain("myaccount.google.com/apppasswords");
  });

  it("Outlook opens Sign in with Microsoft", () => {
    expect(w).toContain('setModal(provider === "imap" ? "choice" : "microsoft")');
    expect(w).toContain("trpc.unipile.generateConnectLink.useMutation(");
  });

  it("port 465 is saved as TLS from the first byte", () => {
    expect(w).toContain('smtpSecure: f.smtpEnc === "SSL" || Number(f.smtpPort) === 465,');
  });

  it("the sending accounts form no longer offers a new pasted-token Outlook mailbox", () => {
    const sa = read("client/src/pages/usip/SendingAccounts.tsx");
    expect(sa).toContain('.filter(([k]) => editId || k !== "outlook_oauth")');
  });
});
