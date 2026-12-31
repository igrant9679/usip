/**
 * "Download everything" (Terms, section 17; owner, 2026-12-29). Held here:
 *   1. every table of the schema is sorted: whatever a workspace owns is
 *      deleted with it, and is in the download unless it is listed as left out;
 *   2. the ZIP opens, and holds this workspace's rows and files and nobody
 *      else's;
 *   3. no key, password or token comes out, and no prospect source's name;
 *   4. only a super admin who may export gets it, an ended membership included;
 *   5. a failure part way is a failed download, never a short ZIP.
 *
 * The real service and route against the SQL-evaluating fake; the ZIP is read
 * back with zlib.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { inflateRawSync } from "node:zlib";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getTableColumns, getTableName } from "drizzle-orm";
import type { MySqlColumn, MySqlTable } from "drizzle-orm/mysql-core";

const h = vi.hoisted(() => ({
  db: null as any, user: null as any, denied: false, audits: [] as any[],
  files: new Map<string, string>(), erased: [] as string[],
}));
vi.mock("./db", async (a) => {
  const { TRPCError } = await import("@trpc/server");
  return { ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => { if (h.denied) throw new TRPCError({ code: "FORBIDDEN", message: "You may not export." }); } };
});
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async (x: unknown) => { h.audits.push(x); } }));
vi.mock("./_core/sdk", () => ({ sdk: { authenticateRequest: async () => { if (!h.user) throw new Error("no session"); return h.user; } } }));
vi.mock("./storage", () => ({
  storageGetSignedUrl: async (k: string) => `https://files.test/${k}`,
  storageErase: async (k: string) => { h.erased.push(k); },
}));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { ALL_TABLE_NAMES, BY_CONNECTED_ACCOUNT, CHILD_TABLES, KEPT_TABLES, TWO_SIDED, WORKSPACE_TABLES } from "./services/workspaceTables";
import { LEFT_OUT, OWN_ROWS_ONLY, eraseReplaced, exportedColumns, fileNameOf, sourceHider, workspaceExportStream } from "./services/workspaceExport";
import { handleWorkspaceExport } from "./workspaceExportRoute";
import { invalidatePoolCache } from "./services/prospectPool";

const rows = (t: string) => h.db.rowsOf(t) as any[];
const MINE = 7, OTHER = 8, ME = 5, COLLEAGUE = 6;

/** Every entry of a ZIP, read from its central directory. */
function unzip(buf: Buffer): Map<string, string> {
  const out = new Map<string, string>();
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  if (end < 0) throw new Error("not a finished ZIP");
  let at = buf.readUInt32LE(end + 16);
  for (let i = 0; i < buf.readUInt16LE(end + 10); i++) {
    const method = buf.readUInt16LE(at + 10), size = buf.readUInt32LE(at + 20), nameLen = buf.readUInt16LE(at + 28);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.toString("utf8", at + 46, at + 46 + nameLen);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const body = buf.subarray(start, start + size);
    out.set(name, (method === 8 ? inflateRawSync(body) : body).toString("utf8"));
    at += 46 + nameLen + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
  }
  return out;
}
async function collect(s: NodeJS.ReadableStream): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const c of s) parts.push(c as Buffer);
  return Buffer.concat(parts);
}
const download = async (over: Partial<Parameters<typeof workspaceExportStream>[0]> = {}) =>
  unzip(await collect(await workspaceExportStream({ workspace: { id: MINE, name: "Acme" }, userId: ME, seesNames: false, ...over })));

const SECRETISH = /password|secret|token|credential|api_?key|webhook_?url|hash$|nonce|jti$|enc$/i;
/** A row with something in every column: a marked secret where one would be, a source's name in the rest. */
function filled(t: MySqlTable, id: number, ws: number): Record<string, unknown> {
  const row: Record<string, unknown> = {};
  for (const [key, c] of Object.entries(getTableColumns(t)) as Array<[string, MySqlColumn]>) {
    if (SECRETISH.test(c.name)) row[key] = c.dataType === "number" ? 987654321 : `SEKRIT-${c.name}`;
    else if (c.dataType === "number") row[key] = id;
    else if (c.dataType === "date") row[key] = new Date("2026-12-01T00:00:00Z");
    else if (c.dataType === "boolean") row[key] = true;
    else if (c.dataType === "json") row[key] = { note: `from warmysender ws${ws}`, apiKey: "SEKRIT-json", nested: [{ accessToken: "SEKRIT-deep" }] };
    else row[key] = `${key} quickenrich ws${ws}`;
  }
  row.id = "id" in row ? id : undefined;
  row.workspaceId = ws;
  // The names of people's own files are theirs, and are left as typed.
  if ("fileName" in row) row.fileName = `plan ws${ws}.pdf`;
  if ("quoteNumber" in row) row.quoteNumber = `Q-1 ws${ws}`;
  return row;
}

beforeEach(() => {
  h.db = makeSqlFakeDb({ realMembers: true });
  h.user = { id: ME, role: "user", mfaTotpEnabledAt: null };
  h.denied = false; h.audits = []; h.files = new Map(); h.erased = [];
  invalidatePoolCache();
  for (const id of [MINE, OTHER]) rows("workspaces").push({ id, name: id === MINE ? "Acme" : "Rival", slug: `w${id}`, ownerUserId: ME, archivedAt: null });
  rows("users").push({ id: ME, name: "Pat", email: "pat@example.com" }, { id: COLLEAGUE, name: "Sam", email: "sam@example.com" });
  rows("workspace_members").push(
    { id: 1, workspaceId: MINE, userId: ME, role: "super_admin", deactivatedAt: null, inviteToken: null, createdAt: new Date() },
    { id: 2, workspaceId: MINE, userId: COLLEAGUE, role: "admin", deactivatedAt: null, inviteToken: "SEKRIT-invite", createdAt: new Date() },
  );
  vi.stubGlobal("fetch", async (u: string) => {
    const key = String(u).replace("https://files.test/", "");
    return h.files.has(key) ? new Response(h.files.get(key)) : new Response("gone", { status: 404 });
  });
});

describe("1. every table is sorted", () => {
  const owned = [...WORKSPACE_TABLES, ...CHILD_TABLES.map((c) => c.table)].map((t) => getTableName(t));

  it("belongs to a workspace, or is kept with a reason, and never both", () => {
    const groups = [...owned, ...Object.keys(KEPT_TABLES), ...TWO_SIDED.map((t) => getTableName(t)), getTableName(BY_CONNECTED_ACCOUNT), "workspaces"];
    expect(ALL_TABLE_NAMES.filter((n) => !groups.includes(n)), "a new table: add it to services/workspaceTables").toEqual([]);
    expect(groups.filter((n, i) => groups.indexOf(n) !== i)).toEqual([]);
    expect(groups.filter((n) => !ALL_TABLE_NAMES.includes(n))).toEqual([]);
  });

  it("no left-out or own-rows entry names a table that is gone", () => {
    for (const n of [...Object.keys(LEFT_OUT), ...Object.keys(OWN_ROWS_ONLY)]) expect(owned).toContain(n);
  });

  it("a kept table that names a workspace is only the record of deletions", async () => {
    const schema = await import("../drizzle/schema");
    const named = Object.values(schema as Record<string, unknown>).filter((t): t is MySqlTable => !!t && typeof t === "object" && Symbol.for("drizzle:IsDrizzleTable") in (t as object));
    expect(named.filter((t) => getTableName(t) in KEPT_TABLES && "workspaceId" in getTableColumns(t)).map((t) => getTableName(t))).toEqual(["workspace_deletions"]);
  });

  it("no two tables share a file name", () => {
    const names = owned.filter((n) => !(n in LEFT_OUT)).map(fileNameOf);
    expect(new Set(names).size).toBe(names.length);
  });

  // A file kept somewhere new must reach storedFiles, or neither the download nor the delete finds it.
  it("only the three known places store files", () => {
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.ts$/.test(f) && !/\.test\.ts$/.test(f) && f !== "storage.ts" && /\bstoragePut\(/.test(readFileSync(p, "utf8"))) found.push(f);
      }
    };
    walk("server");
    expect(found.sort()).toEqual(["accountBriefs.ts", "activities.ts", "operations.ts"]);
  });
});

describe("2. the ZIP", () => {
  it("holds every table's rows of this workspace and no other's, with nothing secret and no source's name", async () => {
    for (const t of WORKSPACE_TABLES) {
      const n = getTableName(t);
      if (n === "workspace_members") continue;
      rows(n).push({ ...filled(t, 11, MINE), ...(OWN_ROWS_ONLY[n] ? { [OWN_ROWS_ONLY[n]]: ME } : {}) }, filled(t, 12, OTHER));
    }
    for (const c of CHILD_TABLES) rows(getTableName(c.table)).push(
      { ...filled(c.table, 21, MINE), [keyOf(c.table, c.column)]: 11 }, { ...filled(c.table, 22, OTHER), [keyOf(c.table, c.column)]: 12 },
    );
    const zip = await download();
    for (const t of [...WORKSPACE_TABLES, ...CHILD_TABLES.map((c) => c.table)]) {
      const n = getTableName(t);
      expect(zip.has(fileNameOf(n)), n).toBe(!(n in LEFT_OUT));
    }
    const everything = [...zip].map(([name, text]) => `${name}\n${text}`).join("\n");
    expect(everything).not.toMatch(/ws8/);
    expect(everything).not.toMatch(/SEKRIT|987654321/);
    expect(everything).not.toMatch(/warmysender|quickenrich|apollo|leadocean|aleads|clugtm|clodura/i);
    expect(everything).toMatch(/Source \d/);
    expect(zip.get("CONTENTS.txt")).toMatch(/ 1 {2}data\/people\.csv/);
  });
  const keyOf = (t: MySqlTable, c: MySqlColumn) => Object.entries(getTableColumns(t)).find(([, x]) => x === c)![0];

  it("reads a table longer than one batch whole, and says who the team are", async () => {
    for (let i = 1; i <= 450; i++) rows("tasks").push({ id: i, workspaceId: i % 3 ? MINE : OTHER, title: `Task ${i}` });
    const zip = await download();
    const lines = zip.get("data/tasks.csv")!.trim().split("\r\n");
    expect(lines).toHaveLength(301);
    expect(new Set(lines).size).toBe(301);
    expect(zip.get("data/team.csv")).toMatch(/Pat,pat@example\.com/);
    expect([...zip.keys()][0]).toBe("README.txt");
    expect([...zip.keys()].at(-1)).toBe("CONTENTS.txt");
  });

  it("a cell cannot start a formula", async () => {
    rows("tasks").push({ id: 1, workspaceId: MINE, title: '=HYPERLINK("https://evil.example")' });
    expect((await download()).get("data/tasks.csv")).toContain(`"'=HYPERLINK(""https://evil.example"")"`);
  });

  it("holds the stored files, and names the ones it could not read", async () => {
    rows("attachments").push(
      { id: 3, workspaceId: MINE, fileKey: "ws-7/a/plan.pdf", fileName: "../plan.pdf" },
      { id: 4, workspaceId: MINE, fileKey: "ws-7/a/gone.pdf", fileName: "gone.pdf" },
      { id: 5, workspaceId: MINE, fileKey: "ws-8/a/theirs.pdf", fileName: "theirs.pdf" },
    );
    h.files.set("ws-7/a/plan.pdf", "PLAN").set("ws-8/a/theirs.pdf", "THEIRS");
    const zip = await download();
    const names = [...zip.keys()].filter((k) => k.startsWith("files/"));
    expect(names.every((n) => !n.includes("../"))).toBe(true);
    expect(zip.get(names.find((n) => n.includes("/3-"))!)).toBe("PLAN");
    expect(zip.get("CONTENTS.txt")).toMatch(/could not be read[^]*4-gone\.pdf[^]*5-theirs\.pdf/);
    expect([...zip.values()].join()).not.toContain("THEIRS");
  });

  it("a colleague's private chats and saved searches stay theirs", async () => {
    for (const [id, userId] of [[1, ME], [2, COLLEAGUE]]) {
      rows("ai_help_conversations").push({ id, workspaceId: MINE, userId, title: `chat of ${userId}` });
      rows("ai_help_messages").push({ id, conversationId: id, role: "user", body: `asked by ${userId}` });
      rows("saved_searches").push({ id, workspaceId: MINE, ownerUserId: userId, name: `search of ${userId}` });
    }
    const all = [...(await download()).values()].join("\n");
    expect(all).toContain("asked by 5");
    expect(all).not.toMatch(/(asked by|chat of|search of) 6/);
  });
});

describe("3. source names", () => {
  const labels = [{ slug: "apollo", displayName: "Apollo", label: "Source 6" }, { slug: "warmysender", displayName: "WarmySender", label: "Source 1" }];
  it("a customer called Apollo keeps its name; where a record came from does not", () => {
    const hide = sourceHider(labels);
    expect(hide("name", "Apollo Theater")).toBe("Apollo Theater");
    expect(hide("lostReason", "went with Apollo")).toBe("went with Apollo");
    expect(hide("source", "apollo_search")).toBe("Source 6_search");
    expect(hide("notes", "found by WarmySender")).toBe("found by Source 1");
  });
  it("someone who sees the names in the app sees them here", async () => {
    rows("tasks").push({ id: 1, workspaceId: MINE, title: "check quickenrich" });
    expect((await download({ seesNames: true })).get("data/tasks.csv")).toContain("quickenrich");
  });
  it("no exported column is named after a source or a secret", () => {
    for (const t of WORKSPACE_TABLES) for (const c of exportedColumns(t)) {
      if (getTableName(t) in LEFT_OUT) continue;
      expect(c.name, getTableName(t)).not.toMatch(/apollo|quickenrich|warmysender|leadocean|aleads|clugtm|clodura|ApiKey|Password/i);
    }
  });
});

describe("4 and 5. the address", () => {
  function ask(query: Record<string, string> = { workspaceId: String(MINE) }, headers: Record<string, string> = {}) {
    const res = new PassThrough() as any;
    res.headers = {}; res.statusCode = 200; res.headersSent = false;
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.send = (t: string) => { res.said = t; res.headersSent = true; res.end(); };
    res.setHeader = (k: string, v: string) => { res.headers[k] = v; };
    const body = collect(res).catch((e) => e as Error);
    const done = handleWorkspaceExport({ query, headers, ip: "10.0.0.1", socket: {} } as never, res);
    return { res, body, done };
  }
  const said = async (r: ReturnType<typeof ask>) => { await r.done; return [r.res.statusCode, r.res.said]; };

  it("gives a super admin the file, and records it", async () => {
    const r = ask();
    await r.done;
    expect(r.res.headers["Content-Disposition"]).toMatch(/velocity-acme-\d{4}-\d\d-\d\d\.zip/);
    expect(unzip(await r.body as Buffer).has("README.txt")).toBe(true);
    expect(h.audits).toEqual([expect.objectContaining({ workspaceId: MINE, actorUserId: ME, entityType: "data_export" })]);
  });

  it("works while the workspace is archived, which is what the 30 days are for", async () => {
    rows("workspaces")[0].archivedAt = new Date();
    const r = ask(); await r.done;
    expect(r.res.headers["Content-Type"]).toBe("application/zip");
  });

  it("refuses everyone else", async () => {
    expect((await said(ask({ workspaceId: "8" })))[0]).toBe(403); // not a member there
    expect((await said(ask({ workspaceId: "x" })))[0]).toBe(400);
    expect((await said(ask(undefined, { "sec-fetch-site": "cross-site" })))[0]).toBe(403);
    h.denied = true;
    expect(await said(ask())).toEqual([403, "You may not export."]);
    h.denied = false;
    h.user = { id: COLLEAGUE, role: "user" };
    rows("workspace_members")[1].inviteToken = null;
    expect(await said(ask())).toEqual([403, "Only super admins can export workspace data"]);
    h.user = null;
    expect((await said(ask()))[0]).toBe(401);
    expect(h.audits).toEqual([]);
  });

  it("one at a time for each workspace", async () => {
    const first = ask(), second = ask();
    await Promise.all([first.done, second.done]);
    expect([first.res.statusCode, second.res.statusCode].sort()).toEqual([200, 429]);
    const again = ask(); await again.done;
    expect(again.res.statusCode).toBe(200);
  });

  it("a read that fails part way cuts the download off", async () => {
    rows("tasks").push({ id: 1, workspaceId: MINE, title: "one" });
    const select = h.db.select;
    let reads = 0;
    h.db.select = (p?: unknown) => {
      const b = select(p); const from = b.from;
      b.from = (t: MySqlTable) => { if (getTableName(t) === "tasks" && ++reads === 2) throw new Error("connection lost"); return from(t); };
      return b;
    };
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = ask(); await r.done;
    expect(await r.body).toBeInstanceOf(Error);
    quiet.mockRestore();
  });
});

describe("a PDF made again", () => {
  it("erases the one it replaced, and only this workspace's own", async () => {
    await eraseReplaced("ws-7/quotes/Q1_ab.pdf", MINE);
    await eraseReplaced("/manus-storage/ws-7/account-briefs/A-1_cd.pdf", MINE);
    await eraseReplaced("ws-8/quotes/Q9.pdf", MINE);
    await eraseReplaced(null, MINE);
    expect(h.erased).toEqual(["ws-7/quotes/Q1_ab.pdf", "ws-7/account-briefs/A-1_cd.pdf"]);
  });
});
