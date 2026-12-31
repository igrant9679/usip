/**
 * The end of a membership on a REAL MySQL (Terms, section 17; owner,
 * 2026-12-29): the download, the delete, what is refused, and a delete that
 * stops part way. The fast tests (endedMembership, workspaceExport,
 * workspaceDeletion) run against a stand-in; this one is for what only a
 * database knows: real column types, locks, batches and unique keys.
 *
 * Skipped unless TEST_MYSQL_URL names a server on THIS computer, e.g.
 *   TEST_MYSQL_URL=mysql://root@127.0.0.1:43306 npx vitest run server/endedMembership.mysql.test.ts
 * It makes its own database there and drops it at the end. Never DATABASE_URL:
 * that could be the live one. Stored files and connected accounts are a small
 * server in this file, email is a list, and any other address is refused.
 */
import { createServer, type Server } from "node:http";
import { randomBytes } from "node:crypto";
import { inflateRawSync } from "node:zlib";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getTableColumns, getTableName } from "drizzle-orm";
import type { MySqlColumn, MySqlTable } from "drizzle-orm/mysql-core";
import type { Connection } from "mysql2/promise";

const LOCAL = ["127.0.0.1", "localhost", "[::1]"];
const base = process.env.TEST_MYSQL_URL ? new URL(process.env.TEST_MYSQL_URL) : null;
if (base && !LOCAL.includes(base.hostname)) throw new Error("TEST_MYSQL_URL must be a server on this computer.");

const h = vi.hoisted(() => ({ mails: [] as Array<{ to: string; subject: string }>, mailOk: true }));
vi.mock("./emailDelivery", async (a) => ({
  ...(await a<typeof import("./emailDelivery")>()),
  sendSystemEmail: async (_from: number, o: { to: string; subject: string }) => {
    if (!h.mailOk) return { ok: false, reason: "the provider said no" };
    h.mails.push({ to: o.to, subject: o.subject });
    return { ok: true, delivered: 1 };
  },
}));

type Row = Record<string, any>;
const DAY = 86_400_000;
const LSI = 2, OPERATOR = 1;
const DB_NAME = `velocity_test_${randomBytes(4).toString("hex")}`;

describe.skipIf(!base)("an ended membership on a real MySQL", () => {
  vi.setConfig({ testTimeout: 180_000, hookTimeout: 300_000 });
  let sql: Connection;
  let outside: Server, app: Server, appAt = "";
  /** What the pretend store holds, what it refuses to erase, and what the pretend connection was asked to remove. */
  const files = new Map<string, string>();
  let storeRefuses: string | null = null;
  let onErase: ((key: string) => void | Promise<void>) | null = null;
  const disconnected: string[] = [];
  const realFetch = globalThis.fetch;

  let S: typeof import("../drizzle/schema");
  let T: typeof import("./services/workspaceTables");
  let X: typeof import("./services/workspaceExport");
  let D: typeof import("./services/workspaceDeletion");
  let N: typeof import("./services/membershipNotices");
  let M: typeof import("./services/membership");
  let sdk: typeof import("./_core/sdk")["sdk"];
  let appRouter: typeof import("./routers")["appRouter"];
  let forget: () => void;

  const q = async (s: string, p: unknown[] = []): Promise<Row[]> => (await sql.query(s, p))[0] as Row[];

  beforeAll(async () => {
    const mysql = (await import("mysql2/promise")).default;
    const at = new URL(base!);
    at.pathname = "/";
    const admin = await mysql.createConnection({ uri: at.toString() });
    await admin.query(`CREATE DATABASE \`${DB_NAME}\``);
    await admin.end();
    at.pathname = `/${DB_NAME}`;

    outside = createServer((req, res) => {
      void (async () => {
        const u = new URL(req.url!, "http://127.0.0.1");
        const here = `http://127.0.0.1:${(outside.address() as { port: number }).port}`;
        const send = (code: number, body = "") => { res.statusCode = code; res.end(body); };
        if (u.pathname.startsWith("/v1/storage/presign/")) {
          send(200, JSON.stringify({ url: `${here}/bucket/${encodeURIComponent(u.searchParams.get("path")!)}` })); return;
        }
        if (u.pathname.startsWith("/bucket/")) {
          const key = decodeURIComponent(u.pathname.slice(8));
          if (req.method === "GET") { if (files.has(key)) send(200, files.get(key)); else send(404); return; }
          let body = "";
          for await (const c of req) body += c;
          await onErase?.(key);
          if (storeRefuses === key) { send(500); return; }
          files.set(key, body); send(200); return;
        }
        const acct = /^\/api\/v1\/accounts\/(.+)$/.exec(u.pathname);
        if (acct && req.method === "DELETE") { disconnected.push(acct[1]); send(200, "{}"); return; }
        send(404);
      })();
    });
    await new Promise<void>((r) => outside.listen(0, "127.0.0.1", r));
    const outsideAt = `http://127.0.0.1:${(outside.address() as { port: number }).port}`;
    vi.stubGlobal("fetch", (u: any, o: any) => {
      if (!LOCAL.includes(new URL(String(u?.url ?? u)).hostname)) throw new Error(`refused: ${u}`);
      return realFetch(u, o);
    });

    vi.stubEnv("DATABASE_URL", at.toString());
    vi.stubEnv("JWT_SECRET", "a-test-secret-that-is-long-enough-0123456789");
    vi.stubEnv("ENCRYPTION_KEY", "e".repeat(64));
    vi.stubEnv("VITE_APP_ID", "ended-membership-test");
    vi.stubEnv("BUILT_IN_FORGE_API_URL", outsideAt);
    vi.stubEnv("BUILT_IN_FORGE_API_KEY", "test");
    vi.stubEnv("UNIPILE_DSN", outsideAt);
    vi.stubEnv("UNIPILE_API_KEY", "test");

    // As a release does it: drizzle's own files, then the app's list.
    const { drizzle } = await import("drizzle-orm/mysql2");
    const { migrate } = await import("drizzle-orm/mysql2/migrator");
    const mconn = await mysql.createConnection({ uri: at.toString(), multipleStatements: true });
    await migrate(drizzle(mconn), { migrationsFolder: path.join(import.meta.dirname, "../drizzle") });
    await mconn.end();
    const failed: unknown[] = [];
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const err = vi.spyOn(console, "error").mockImplementation((...a) => { failed.push(a.join(" ")); });
    await (await import("./_core/rawMigrations")).runRawMigrations();
    log.mockRestore(); err.mockRestore();
    expect(failed).toEqual([]);

    sql = await mysql.createConnection({ uri: at.toString(), timezone: "Z" });
    S = await import("../drizzle/schema");
    T = await import("./services/workspaceTables");
    X = await import("./services/workspaceExport");
    D = await import("./services/workspaceDeletion");
    N = await import("./services/membershipNotices");
    M = await import("./services/membership");
    ({ sdk } = await import("./_core/sdk"));
    ({ appRouter } = await import("./routers"));
    const { invalidateArchivedWorkspaceCache } = await import("./_core/workspaceArchive");
    const { invalidatePoolCache } = await import("./services/prospectPool");
    forget = () => { invalidateArchivedWorkspaceCache(); invalidatePoolCache(); };

    await q("INSERT INTO users (id, openId, name, email, loginMethod, role, passwordHash, email_verified_at) VALUES (?, 'local:op', 'Olive Operator', 'op@platform.example.com', 'password', 'admin', 'x', NOW())", [OPERATOR]);
    await q("INSERT INTO workspaces (id, name, slug, ownerUserId) VALUES (?, 'LSI Media', 'lsi', ?)", [LSI, OPERATOR]);
    await q("INSERT INTO workspace_members (workspaceId, userId, role) VALUES (?, ?, 'super_admin')", [LSI, OPERATOR]);

    const express = (await import("express")).default;
    const web = express();
    (await import("./workspaceExportRoute")).registerWorkspaceExportRoute(web);
    app = await new Promise<Server>((r) => { const s = web.listen(0, "127.0.0.1", () => r(s)); });
    appAt = `http://127.0.0.1:${(app.address() as { port: number }).port}`;
  });

  afterAll(async () => {
    app?.close(); outside?.close();
    const { getDb } = await import("./db");
    await ((await getDb()) as any)?.$client?.end?.();
    await sql?.query(`DROP DATABASE IF EXISTS \`${DB_NAME}\``);
    await sql?.end();
    vi.unstubAllEnvs(); vi.unstubAllGlobals();
  });

  /* ─── Members and their workspaces ─── */

  let n = 0;
  /** Buys a membership. Their account exists and is confirmed, so the workspace is theirs at once. */
  async function buy(name: string, userId?: number) {
    const k = ++n;
    let id = userId;
    if (!id) {
      await q("INSERT INTO users (openId, name, email, loginMethod, role, passwordHash, email_verified_at) VALUES (?, ?, ?, 'password', 'user', 'x', NOW())", [`local:m${k}`, `Member ${k}`, `m${k}@example.com`]);
      id = Number((await q("SELECT LAST_INSERT_ID() AS id"))[0].id);
    }
    const [u] = await q("SELECT email FROM users WHERE id = ?", [id]);
    const { parseProvision } = await import("@shared/membership");
    const p = parseProvision({ externalId: `sub-${k}`, email: u.email, plan: "contributor", workspaceName: name });
    if (!p.ok) throw new Error(p.error);
    const made = await M.provisionMembership(p.value);
    return { ws: made.workspaceId, userId: id, externalId: `sub-${k}`, email: u.email as string, name };
  }
  type Member = Awaited<ReturnType<typeof buy>>;
  const site = (m: Member, status: "ended" | "active") => M.updateMembership({ externalId: m.externalId, plan: null, status } as never).finally(forget);
  /** The membership ended this many days ago. Whole seconds, as the column keeps them. */
  async function endedAgo(m: Member, days: number, also: number[] = []) {
    const when = new Date(Math.floor((Date.now() - days * DAY) / 1000) * 1000);
    await q("UPDATE membership_links SET endedAt = ? WHERE workspaceId = ?", [when, m.ws]);
    await q("UPDATE workspaces SET archivedAt = ? WHERE id IN (?)", [when, [m.ws, ...also]]);
    forget();
  }
  const warnedAgo = (ws: number, days: number) => q("UPDATE membership_notices SET createdAt = ? WHERE workspaceId = ? AND noticeKey LIKE 'delete-soon%'", [new Date(Date.now() - days * DAY), ws]);
  /** Bought, ended 31 days ago and warned eight days ago: ready to delete. */
  async function due(name: string) {
    const m = await buy(name);
    await site(m, "ended");
    await endedAgo(m, 31);
    await N.sweepMembershipNotices();
    await warnedAgo(m.ws, 8);
    h.mails.length = 0;
    return m;
  }
  const begin = (m: { ws: number; name: string }, typedName = m.name) => D.beginDeletion({ workspaceId: m.ws, typedName, userId: OPERATOR });
  async function caller(userId: number, ws: number) {
    const { getDb } = await import("./db");
    const { eq } = await import("drizzle-orm");
    const [user] = await (await getDb())!.select().from(S.users).where(eq(S.users.id, userId));
    return appRouter.createCaller({
      user, req: { protocol: "https", headers: { "x-workspace-id": String(ws) }, socket: { remoteAddress: "127.0.0.1" } }, res: { clearCookie: () => {} },
    } as never);
  }
  async function why(p: Promise<unknown>): Promise<string> {
    try { await p; } catch (e) { return (e as Error).message; }
    throw new Error("expected a refusal, but it was allowed");
  }
  const quietly = async <V>(f: () => Promise<V>) => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try { return await f(); } finally { spy.mockRestore(); }
  };

  /* ─── Rows in every table ─── */

  const wsColumn = (t: MySqlTable) => (getTableColumns(t) as Record<string, MySqlColumn>).workspaceId.name;
  let described: Map<string, Row[]> | null = null;
  async function columnsOf(table: string): Promise<Row[]> {
    if (!described) {
      described = new Map();
      for (const c of await q("SELECT table_name AS t, column_name AS name, data_type AS type, column_type AS full, character_maximum_length AS len, extra AS more FROM information_schema.columns WHERE table_schema = ? ORDER BY ordinal_position", [DB_NAME])) {
        described.set(c.t, [...(described.get(c.t) ?? []), c]);
      }
    }
    return described.get(table)!;
  }
  const SECRETISH = /password|secret|token|credential|api_?key|webhook_?url|hash$|nonce|jti$|enc$/i;
  let serial = 1000;
  /** One row with something in every column the database has, marked as this workspace's. */
  async function insert(table: string, mark: string, over: Row): Promise<number> {
    const k = ++serial;
    const row: Row = {};
    for (const c of await columnsOf(table)) {
      if (/auto_increment|(VIRTUAL|STORED) GENERATED/i.test(c.more)) continue;
      const text = SECRETISH.test(c.name) ? `SEKRIT-${mark}-${k}` : `${mark}-${k}`;
      if (/char|text|blob/.test(c.type)) row[c.name] = Number(c.len) >= 60 ? `${text} é🚀 "q", two\nlines` : Number(c.len) >= text.length ? text : k.toString(36).slice(-Number(c.len));
      else if (c.type === "enum") row[c.name] = /'([^']*)'/.exec(c.full)![1];
      else if (c.type === "json") row[c.name] = JSON.stringify({ note: `${mark}-${k}`, apiKey: `SEKRIT-${mark}`, list: [1, { accessToken: `SEKRIT-${mark}` }] });
      else if (/timestamp|datetime|^date$/.test(c.type)) row[c.name] = "2026-11-02 03:04:05".slice(0, c.type === "date" ? 10 : 19);
      else if (c.type === "time") row[c.name] = "03:04:05";
      else if (c.type === "tinyint") row[c.name] = 1;
      else if (/decimal|float|double/.test(c.type)) row[c.name] = "1.5";
      else row[c.name] = c.type === "smallint" ? k % 30000 : k;
    }
    Object.assign(row, over);
    const r = (await sql.query("INSERT INTO ?? SET ?", [table, row]))[0] as { insertId: number };
    return r.insertId;
  }
  /** Made by the sign-up, or written by hand where a made-up row would mean something. */
  const NOT_FILLED = ["workspace_members", "workspace_settings", "membership_links", "workspace_shared_allowance", "membership_notices"];
  async function fill(m: { ws: number; userId: number }, mark: string) {
    const ids = new Map<string, number>();
    for (const t of T.WORKSPACE_TABLES) {
      const name = getTableName(t);
      if (NOT_FILLED.includes(name)) continue;
      for (let i = 0; i < 2; i++) {
        const over: Row = { [wsColumn(t)]: m.ws };
        const mine = X.OWN_ROWS_ONLY[name];
        if (mine) over[(getTableColumns(t) as Record<string, MySqlColumn>)[mine].name] = i ? 999_999 : m.userId;
        const key = `ws-${m.ws}/${name}-${i}.pdf`;
        if (name === "attachments") { over.fileKey = key; over.fileName = `plan ${i}.pdf`; }
        if (name === "quotes") { over.pdfFileKey = key; over.pdfUrl = `/manus-storage/${key}`; over.quoteNumber = `Q/${m.ws}/${i}`; }
        if (name === "account_briefs") over.pdfUrl = `/manus-storage/${key}`;
        if (["attachments", "quotes", "account_briefs"].includes(name)) files.set(key, `file of ${mark} ${name} ${i}`);
        if (name === "unipile_accounts") over.unipileAccountId = `acct-${mark}-${i}`;
        try {
          const id = await insert(name, mark, over);
          if (!i) ids.set(name, id);
        } catch (e) {
          // One row a workspace: the first, or the sign-up's own, is there.
          if ((e as { errno?: number }).errno !== 1062) throw new Error(`${name}: ${(e as Error).message}`);
        }
      }
    }
    for (const c of T.CHILD_TABLES) await insert(getTableName(c.table), mark, { [c.column.name]: ids.get(getTableName(c.parent)) });
    await insert("linkedin_daily_usage", mark, { [S.linkedinDailyUsage.unipileAccountId.name]: `acct-${mark}-0` });
  }

  type Dump = Map<string, string[]>;
  async function dump(): Promise<Dump> {
    const out: Dump = new Map();
    for (const { t } of await q("SELECT table_name AS t FROM information_schema.tables WHERE table_schema = ?", [DB_NAME])) {
      out.set(t, (await q("SELECT * FROM ??", [t])).map((r) => JSON.stringify(r)).sort());
    }
    return out;
  }

  /** Every row but this workspace's own, told by the row itself and not by the code under test. */
  function notIts(d: Dump, ws: number, mark: string): Dump {
    const read = (t: string) => (d.get(t) ?? []).map((r) => JSON.parse(r) as Row);
    const its = (o: Row) => o.workspaceId === ws || o.workspace_id === ws;
    const out: Dump = new Map();
    for (const [t, rows] of d) {
      const child = T.CHILD_TABLES.find((c) => getTableName(c.table) === t);
      const parents = new Set(child ? read(getTableName(child.parent)).filter(its).map((o) => o.id) : []);
      out.set(t, rows.filter((r) => {
        const o = JSON.parse(r) as Row;
        return !(r.includes(`${mark}-`) || its(o) || (t === "workspaces" && o.id === ws) || (!!child && parents.has(o[child.column.name])));
      }));
    }
    return out;
  }

  /* ─── The download ─── */

  function unzip(buf: Buffer): Map<string, string> {
    const out = new Map<string, string>();
    const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
    if (end < 0) throw new Error("not a finished ZIP");
    let at = buf.readUInt32LE(end + 16);
    for (let i = 0; i < buf.readUInt16LE(end + 10); i++) {
      const size = buf.readUInt32LE(at + 20), nameLen = buf.readUInt16LE(at + 28), local = buf.readUInt32LE(at + 42);
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const body = buf.subarray(start, start + size);
      out.set(buf.toString("utf8", at + 46, at + 46 + nameLen), (buf.readUInt16LE(at + 10) === 8 ? inflateRawSync(body) : body).toString("utf8"));
      at += 46 + nameLen + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
    }
    return out;
  }
  /** Rows of a CSV as a spreadsheet reads them. */
  function csv(text: string): Row[] {
    const lines: string[][] = [[""]];
    let quoted = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i], line = lines[lines.length - 1];
      if (quoted) { if (c !== '"') line[line.length - 1] += c; else if (text[i + 1] === '"') { line[line.length - 1] += '"'; i++; } else quoted = false; }
      else if (c === '"') quoted = true;
      else if (c === ",") line.push("");
      else if (c === "\r" && text[i + 1] === "\n") { lines.push([""]); i++; }
      else line[line.length - 1] += c;
    }
    const [head, ...body] = lines.filter((l) => l.length > 1 || l[0]);
    return body.map((l) => Object.fromEntries(head.map((k, i) => [k, l[i]])));
  }
  async function get(m: { ws: number; userId: number }) {
    const [u] = await q("SELECT openId, session_version AS sv FROM users WHERE id = ?", [m.userId]).catch(() => q("SELECT openId, sessionVersion AS sv FROM users WHERE id = ?", [m.userId]));
    const cookie = `app_session_id=${await sdk.createSessionToken(u.openId, { name: "t", sessionVersion: u.sv ?? 0 })}`;
    return realFetch(`${appAt}/api/workspace-export?workspaceId=${m.ws}`, { headers: { cookie } });
  }
  const without = (v: unknown): unknown => JSON.parse(JSON.stringify(v, (k, x) => (SECRETISH.test(k) ? undefined : x)));
  function same(db: unknown, cell: string): boolean {
    if (db == null) return cell === "";
    if (db instanceof Date) return new Date(cell).getTime() === db.getTime();
    if (typeof db === "object") return JSON.stringify(without(db)) === JSON.stringify(JSON.parse(cell));
    if (cell === "true" || cell === "false") return Number(db) === Number(cell === "true");
    return typeof db === "number" ? Number(cell) === db : cell === String(db) || (Number(cell) === Number(db) && cell !== "") || cell === `'${db}`;
  }

  // One life of four workspaces, in order: each test starts where the last one ended.
  let ended: Member, live: Member, shared: { ws: number; userId: number; name: string };

  it("the 30 days: it opens and downloads, and nothing in it can be changed", async () => {
    ended = await buy("Acme Übung");
    live = await buy("Rival");
    // The same person belongs to both.
    await q("INSERT INTO workspace_members (workspaceId, userId, role) VALUES (?, ?, 'admin')", [live.ws, ended.userId]);
    // An extra workspace on the ended one's plan.
    await q("INSERT INTO workspaces (name, slug, ownerUserId) VALUES ('Acme Two', 'acme-two', ?)", [ended.userId]);
    const two = Number((await q("SELECT LAST_INSERT_ID() AS id"))[0].id);
    await q("INSERT INTO workspace_members (workspaceId, userId, role) VALUES (?, ?, 'super_admin')", [two, ended.userId]);
    const { linkSharedAllowance } = await import("./services/allowanceSharing");
    const { getDb } = await import("./db");
    await linkSharedAllowance((await getDb())!, { workspaceId: two, sharesWith: ended.ws });
    shared = { ws: two, userId: ended.userId, name: "Acme Two" };

    await fill(ended, "wsA"); await fill(live, "wsB"); await fill(shared, "wsC");
    for (const [owner, target] of [[ended.ws, live.ws], [live.ws, ended.ws], [LSI, live.ws]]) {
      await insert("workspace_key_shares", owner === ended.ws || target === ended.ws ? "wsA" : "wsB", { [T.TWO_SIDED[0].ownerWorkspaceId.name]: owner, [T.TWO_SIDED[0].targetWorkspaceId.name]: target });
    }
    // More than a batch of the download (200) and of the delete (1000).
    const cols = (await columnsOf("tasks")).map((c) => c.name).filter((c) => c !== "id").map((c) => `\`${c}\``).join(", ");
    const [task] = await q("SELECT id FROM tasks WHERE workspaceId = ? ORDER BY id LIMIT 1", [ended.ws]);
    for (let have = 1; have < 2500; have *= 2) await q(`INSERT INTO tasks (${cols}) SELECT ${cols} FROM tasks WHERE workspaceId = ? AND id >= ?`, [ended.ws, task.id]);
    await q("UPDATE tasks SET title = '=HYPERLINK(\"https://evil.example\")' WHERE id = ?", [task.id]);

    await site(ended, "ended");
    expect((await q("SELECT id FROM workspaces WHERE archivedAt IS NOT NULL ORDER BY id")).map((r) => r.id)).toEqual([ended.ws, shared.ws]);
    for (const w of [ended, shared]) {
      const me = await caller(w.userId, w.ws);
      expect((await me.workspace.current())?.readOnly).toBeTruthy();
      expect(await why(me.tasks.create({ title: "no" } as never))).toMatch(/nothing here can be changed/);
      expect((await me.dangerZone.exportUrl()).url).toBe(`/api/workspace-export?workspaceId=${w.ws}`);
    }
    // The person's other workspace works as before.
    expect((await (await caller(ended.userId, live.ws)).workspace.current())?.readOnly).toBeNull();
  });

  it("the download holds every row of the workspace, exactly, and nothing of another's", async () => {
    const res = await get(ended);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toContain(".zip");
    const zip = unzip(Buffer.from(await res.arrayBuffer()));
    const everything = [...zip].map(([p, t]) => `${p}\n${t}`).join("\n");
    expect(everything).not.toMatch(/wsB|wsC|SEKRIT/);

    const absent = new Map<string, string[]>();
    let compared = 0;
    const check = async (name: string, where: string, ids: unknown[]) => {
      const rows = await q(`SELECT * FROM \`${name}\` WHERE ${where}`, ids);
      const got = zip.has(X.fileNameOf(name)) ? csv(zip.get(X.fileNameOf(name))!) : [];
      expect(got.length, name).toBe(rows.length);
      if (!rows.length) return;
      const keys = Object.keys(got[0]).filter((k) => k in rows[0]);
      absent.set(name, Object.keys(rows[0]).filter((k) => !keys.includes(k)));
      const left = new Map(got.map((g) => [g.id ?? JSON.stringify(g), g]));
      expect(left.size, name).toBe(rows.length);
      for (const r of rows) {
        const g = r.id != null ? left.get(String(r.id)) : got.find((x) => keys.every((k) => same(r[k], x[k])));
        expect(g, `${name} ${r.id}`).toBeTruthy();
        for (const k of keys) { if (!same(r[k], g![k])) throw new Error(`${name}.${k}: ${JSON.stringify(r[k])} came out as ${JSON.stringify(g![k])}`); compared++; }
      }
    };
    for (const t of T.WORKSPACE_TABLES) {
      const name = getTableName(t);
      if (name in X.LEFT_OUT) { expect(zip.has(X.fileNameOf(name)), name).toBe(false); continue; }
      const mine = X.OWN_ROWS_ONLY[name] ? (getTableColumns(t) as Record<string, MySqlColumn>)[X.OWN_ROWS_ONLY[name]].name : null;
      // Rows the download itself wrote after its table was read are not in it.
      if (name === "audit_log") continue;
      await check(name, `\`${wsColumn(t)}\` = ?${mine ? ` AND \`${mine}\` = ?` : ""}`, mine ? [ended.ws, ended.userId] : [ended.ws]);
    }
    for (const c of T.CHILD_TABLES) {
      const name = getTableName(c.table), parent = getTableName(c.parent);
      if (name in X.LEFT_OUT) continue;
      const mine = X.OWN_ROWS_ONLY[parent] ? ` AND userId = ${ended.userId}` : "";
      await check(name, `\`${c.column.name}\` IN (SELECT id FROM \`${parent}\` WHERE \`${wsColumn(c.parent)}\` = ?${mine})`, [ended.ws]);
    }
    expect(csv(zip.get("data/tasks.csv")!).length).toBeGreaterThan(2500);
    expect(compared).toBeGreaterThan(50_000);
    expect(csv(zip.get("data/tasks.csv")!)[0].title).toBe(`'=HYPERLINK("https://evil.example")`);
    for (const [key, body] of files) {
      const name = [...zip].find(([p, t]) => p.startsWith("files/") && t === body)?.[0];
      if (key.startsWith(`ws-${ended.ws}/`)) expect(name, key).toBeTruthy(); else expect(name, key).toBeUndefined();
    }
    expect(zip.get("CONTENTS.txt")).not.toContain("could not be read");
    if (process.env.SHOW_ABSENT) console.log([...absent].filter(([, c]) => c.length).map(([t, c]) => `${t}: ${c.join(", ")}`).join("\n"));
  });

  it("refuses a download to someone who may not have it", async () => {
    expect((await get({ ws: live.ws, userId: ended.userId })).status).toBe(403); // an admin there, not a super admin
    expect((await get({ ws: ended.ws, userId: live.userId })).status).toBe(403); // not a member
    expect((await realFetch(`${appAt}/api/workspace-export?workspaceId=${ended.ws}`)).status).toBe(401);
  });

  it("refuses the delete: inside the 30 days, not warned, warned under 7 days ago, still shared, or the wrong name", async () => {
    const op = await caller(OPERATOR, LSI);
    const ask = (ws: number, typedName: string) => why(op.spend.deleteWorkspace({ workspaceId: ws, typedName }));
    expect(await ask(live.ws, "Rival")).toMatch(/membership has not ended/);
    expect(await ask(ended.ws, ended.name)).toMatch(/It is read-only until/);
    await endedAgo(ended, 29, [shared.ws]);
    expect(await ask(ended.ws, ended.name)).toMatch(/It is read-only until/);
    await endedAgo(ended, 31, [shared.ws]);
    expect(await ask(ended.ws, ended.name)).toMatch(/Other workspaces share its membership: Acme Two/);
    expect(await ask(shared.ws, shared.name)).toMatch(/has not had the 7-day warning/);
    h.mails.length = 0;
    expect(await N.sweepMembershipNotices()).toEqual({ sent: 1, failed: 0 }); // one email that names both
    expect(await N.sweepMembershipNotices()).toEqual({ sent: 0, failed: 0 });
    expect(h.mails.map((x) => x.to)).toEqual([ended.email]);
    expect(await ask(shared.ws, shared.name)).toMatch(/Its owner was warned on .*it can be deleted from/);
    await warnedAgo(shared.ws, 6.9);
    expect(await ask(shared.ws, shared.name)).toMatch(/it can be deleted from/);
    await warnedAgo(shared.ws, 7.1); await warnedAgo(ended.ws, 7.1);
    for (const wrong of ["acme two", "Acme", "", "Acme Two."]) expect(await ask(shared.ws, wrong)).toMatch(/not the workspace's name/);
    expect(await why((await caller(ended.userId, shared.ws)).spend.deleteWorkspace({ workspaceId: shared.ws, typedName: shared.name }))).toMatch(/permission/i);
    expect(await q("SELECT id FROM workspace_deletions")).toEqual([]);
    expect(await q("SELECT id FROM workspaces WHERE id IN (?)", [[ended.ws, shared.ws, live.ws]])).toHaveLength(3);
  });

  it("deletes everything of it, its keys too, and nothing of anybody else's", async () => {
    const op = await caller(OPERATOR, LSI);
    for (const [w, mark] of [[shared, "wsC"], [ended, "wsA"]] as const) {
      const before = await dump();
      expect(JSON.stringify([...before])).toContain(`SEKRIT-${mark}`);
      h.mails.length = 0; disconnected.length = 0;
      const preview = await op.spend.deletionPreview({ workspaceId: w.ws });
      expect(preview).toMatchObject({ blocked: null, emails: [ended.email], usingItsKeys: mark === "wsA" ? ["Rival"] : [] });
      expect(preview.holds.files).toBeGreaterThanOrEqual(5);

      await op.spend.deleteWorkspace({ workspaceId: w.ws, typedName: w.name });
      await vi.waitFor(async () => expect((await q("SELECT emailedAt FROM workspace_deletions WHERE workspaceId = ?", [w.ws]))[0].emailedAt).toBeTruthy(), { timeout: 60_000, interval: 200 });

      const after = await dump();
      const rest = notIts(before, w.ws, mark);
      const gone = [...before].reduce((sum, [t, rows]) => sum + rows.length - rest.get(t)!.length, 0);
      for (const [t, rows] of rest) if (t !== "workspace_deletions") expect(after.get(t), t).toEqual(rows);
      const [record] = await q("SELECT * FROM workspace_deletions WHERE workspaceId = ?", [w.ws]);
      expect(record).toMatchObject({ workspaceName: w.name, notifyTo: null, lastError: null, workingAt: null });
      expect(record.rowsRemoved).toBeGreaterThan(200);
      expect(record.rowsRemoved).toBeLessThanOrEqual(gone);
      expect(JSON.stringify([...after])).not.toMatch(new RegExp(`${mark}-`));
      expect([...files].filter(([k, v]) => k.startsWith(`ws-${w.ws}/`) && v !== "")).toEqual([]);
      expect(disconnected.sort()).toEqual([`acct-${mark}-0`, `acct-${mark}-1`]);
      expect(h.mails).toEqual([{ to: ended.email, subject: `Your Velocity workspace "${w.name}" has been deleted` }]);
    }
    expect([...files].filter(([k, v]) => k.startsWith(`ws-${live.ws}/`) && v === "")).toEqual([]);
    // The person keeps their sign-in and their other workspace.
    const me = await caller(ended.userId, live.ws);
    expect(await me.workspace.current()).toMatchObject({ workspace: { id: live.ws }, readOnly: null });
    await me.tasks.create({ title: "still works" } as never);
    expect(await why((await caller(ended.userId, ended.ws)).tasks.list())).toBeTruthy();
    expect((await get({ ws: ended.ws, userId: ended.userId })).status).toBe(403);
    // And may buy again: a new workspace.
    const again = await buy("Acme again", ended.userId);
    expect(again.ws).toBeGreaterThan(shared.ws);
  });

  it("a renewal reopens everything and stops the delete, also when both come at once", async () => {
    const m = await due("Renewed");
    await site(m, "active");
    expect(await why(begin(m))).toMatch(/membership has not ended/);
    expect((await (await caller(m.userId, m.ws)).workspace.current())?.readOnly).toBeNull();
    await (await caller(m.userId, m.ws)).tasks.create({ title: "back" } as never);

    let deleted = 0, renewed = 0;
    for (let i = 0; i < 8; i++) {
      const r = await due(`Race ${i}`);
      const [d, u] = await Promise.allSettled([begin(r), new Promise((ok) => setTimeout(ok, i * 4)).then(() => site(r, "active"))]);
      forget();
      const [link] = await q("SELECT status FROM membership_links WHERE workspaceId = ?", [r.ws]);
      const [w] = await q("SELECT archivedAt FROM workspaces WHERE id = ?", [r.ws]);
      const members = await q("SELECT id FROM workspace_members WHERE workspaceId = ?", [r.ws]);
      if (d.status === "fulfilled") {
        // Taken away: closed, with nothing left that could reopen it.
        deleted++;
        expect([link, !!w.archivedAt, members.length], `round ${i}`).toEqual([undefined, true, 0]);
        expect(u.status, `round ${i}: the site is told the renewal did not work`).toBe("rejected");
      } else {
        renewed++;
        expect([u.status, link.status, w.archivedAt, members.length], `round ${i}: ${d.reason.message}`).toEqual(["fulfilled", "active", null, 1]);
      }
    }
    if (process.env.SHOW_ABSENT) console.log({ deleted, renewed });
  });

  it("asked for twice at once, it is begun once and run once", async () => {
    const m = await due("Twice");
    const begun = await Promise.allSettled([begin(m), begin(m), begin(m)]);
    expect(begun.filter((b) => b.status === "fulfilled")).toHaveLength(1);
    for (const b of begun) if (b.status === "rejected") expect(b.reason.message).toBe("It is already being deleted.");
    h.mails.length = 0;
    expect((await Promise.all([D.runDeletion(m.ws), D.runDeletion(m.ws), D.runDeletion(m.ws)])).filter(Boolean)).toHaveLength(1);
    expect(h.mails).toHaveLength(1);
  });

  it("one that stops part way is closed to everyone, says why, and carries on to the end", async () => {
    const m = await due("Halfway");
    await fill(m, "wsH");
    const theirs = notIts(await dump(), m.ws, "wsH");
    const record = async () => (await q("SELECT * FROM workspace_deletions WHERE workspaceId = ?", [m.ws]))[0];
    h.mails.length = 0;

    // The store says no to one file.
    storeRefuses = `ws-${m.ws}/quotes-0.pdf`;
    await begin(m);
    expect(await quietly(() => D.runDeletion(m.ws))).toBe(false);
    expect(await record()).toMatchObject({ finishedAt: null, workingAt: null, lastError: expect.stringMatching(/stored file could not be erased/) });
    expect((await q("SELECT COUNT(*) AS n FROM prospects WHERE workspaceId = ?", [m.ws]))[0].n).toBe(2);
    expect(await why((await caller(m.userId, m.ws)).tasks.list())).toBeTruthy();
    expect(await why(site(m, "active"))).toBeTruthy();
    storeRefuses = null;

    // The database drops every connection of the app's while rows are going.
    let cut = false;
    onErase = async () => {
      if (cut) return;
      cut = true;
      const watch = setInterval(() => void (async () => {
        const [r] = await q("SELECT rowsRemoved AS n FROM workspace_deletions WHERE workspaceId = ?", [m.ws]);
        if (r.n < 40) return;
        clearInterval(watch);
        for (const p of await q("SELECT id FROM information_schema.processlist WHERE db = ? AND id <> CONNECTION_ID()", [DB_NAME])) await q("KILL ?", [p.id]).catch(() => {});
      })(), 5);
    };
    const first = await quietly(() => D.runDeletion(m.ws).catch(() => false));
    onErase = null;
    if (process.env.SHOW_ABSENT) console.log("after the cut:", first, (await record()).rowsRemoved, (await record()).lastError);
    if (!first) {
      expect(h.mails).toEqual([]);
      // Where even the note could not be written, another may carry on after ten minutes.
      await q("UPDATE workspace_deletions SET workingAt = IF(workingAt IS NULL, NULL, ?) WHERE workspaceId = ?", [new Date(Date.now() - 11 * 60_000), m.ws]);
      // Pressed again while a connection it was given is one of the dead ones.
      await quietly(() => vi.waitFor(async () => expect(await D.runDeletion(m.ws)).toBe(true), { timeout: 10_000, interval: 100 }));
    }
    const left = await dump();
    expect(JSON.stringify([...left])).not.toMatch(/wsH-/);
    expect(await q("SELECT id FROM workspaces WHERE id = ?", [m.ws])).toEqual([]);
    for (const [t, rows] of theirs) if (t !== "workspace_deletions") expect(left.get(t), t).toEqual(rows);
    expect(await record()).toMatchObject({ lastError: null, workingAt: null, finishedAt: expect.any(Date) });
    expect(h.mails).toHaveLength(1);
  });
});
