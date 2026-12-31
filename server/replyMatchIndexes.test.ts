/**
 * Two questions that read whole tables (Engine status, 2026-12-31).
 *
 *   1 · Which of our emails a reply answers is found by the Message-ID it
 *       quotes. Three of the tables looked in had no index for it: every
 *       incoming reply read them from end to end, 1.3 s for one of them.
 *   2 · The Meetings list asked for the emails behind 206 meetings at once.
 *       From 200 on MySQL guesses what an index saves, guessed wrong, and read
 *       all 61,000 replies.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getTableConfig, MySqlDialect, type MySqlTable } from "drizzle-orm/mysql-core";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, asked: [] as Array<{ table: string; sql: string; params: unknown[] }> };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));

import { areExecutionQueue, emailDrafts, emailLog, unipileEmailsCache } from "../drizzle/schema";
import { MIGRATIONS } from "./_core/rawMigrations";
import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { matchSentByMessageId } from "./services/email/messageIds";

const WS = 2, OTHER = 4;
const rows = (t: string) => h.db.rowsOf(t) as any[];
beforeEach(() => {
  h.asked = [];
  const fake = makeSqlFakeDb({ roles: { [WS]: "rep" }, wsId: () => WS });
  // Every question, as it reaches the database.
  h.db = new Proxy(fake, {
    get(t: any, k) {
      if (k !== "select") return t[k];
      return (projection?: Record<string, unknown>) => {
        const b = t.select(projection);
        let table = "";
        const f = b.from.bind(b), w = b.where.bind(b);
        b.from = (x: any) => { table = getTableConfig(x).name; return f(x); };
        b.where = (c: any) => { h.asked.push({ table, ...new MySqlDialect().sqlToQuery(c) } as any); return w(c); };
        return b;
      };
    },
  });
});

const TABLES: MySqlTable[] = [emailDrafts, emailLog, areExecutionQueue, unipileEmailsCache];
const indexes = (t: MySqlTable) => getTableConfig(t).indexes.map((i) => ({ name: i.config.name, cols: i.config.columns.map((c: any) => c.name as string) }));

describe("the email a reply answers", () => {
  it("is looked for in four tables, each by an index of the workspace and that id", async () => {
    await matchSentByMessageId(h.db, WS, ["<nobody-sent-this-long-one-that-no-token-could-hold-because-it-is-far-over-64@mail.example>"]);
    expect(h.asked.map((q) => q.table)).toEqual(["email_drafts", "email_log", "are_execution_queue", "unipile_emails_cache"]);
    for (const q of h.asked) {
      const table = TABLES.find((t) => getTableConfig(t).name === q.table)!;
      expect(q.sql).toContain(`\`${q.table}\`.\`workspaceId\` = ?`);
      const asked = Array.from(q.sql.matchAll(/`(\w+)` in \(/g), (m) => m[1]);
      expect(asked.length).toBeGreaterThan(0);
      for (const col of asked) {
        expect(indexes(table).some((i) => i.cols[0] === "workspaceId" && i.cols[1] === col), `${q.table}.${col}`).toBe(true);
      }
    }
  });

  it("the new indexes are made as declared, column for column", () => {
    const made = MIGRATIONS.find((m) => m.name.startsWith("0483"))!.statements;
    const want = ([[emailLog, "ix_elog_msgid"], [areExecutionQueue, "ix_aeq_external"], [unipileEmailsCache, "ix_uec_msgid"]] as Array<[MySqlTable, string]>)
      .map(([t, name]) => `CREATE INDEX \`${name}\` ON \`${getTableConfig(t).name}\` (${indexes(t).find((i) => i.name === name)!.cols.map((c) => `\`${c}\``).join(", ")})`);
    expect(made).toEqual(want);
  });
});

describe("the Meetings list", () => {
  const list = () => appRouter.createCaller({
    user: { id: 1, openId: "u", email: "owner@lsi.example", name: "Owner", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
    req: { protocol: "https", headers: { "x-workspace-id": String(WS) } }, res: { clearCookie: () => {} },
  } as unknown as TrpcContext).meetings.list({});

  it("asks for the emails behind them in parts, and every meeting still finds its own", async () => {
    for (let i = 1; i <= 206; i++) {
      rows("meetings").push({ id: i, workspaceId: WS, ownerUserId: 1, title: `Call ${i}`, status: "completed", scheduledAt: new Date(Date.UTC(2026, 10, 2)), createdAt: new Date(Date.UTC(2026, 10, 1) + i * 1000) });
    }
    // Newest first: 206 is in the first part, 1 in the last.
    rows("email_replies").push(
      { id: 901, workspaceId: WS, meetingId: 206 }, { id: 902, workspaceId: WS, meetingId: 1 }, { id: 903, workspaceId: WS, meetingId: 1 },
      { id: 904, workspaceId: OTHER, meetingId: 7 }, { id: 905, workspaceId: WS, meetingId: null },
    );
    const got = new Map((await list()).map((m: any) => [m.id, m.sourceReplyId]));
    expect(got.size).toBe(206);
    expect([...got].filter(([, reply]) => reply != null)).toEqual([[206, 901], [1, 902]]);
    const asked = h.asked.filter((q) => q.table === "email_replies" && q.sql.includes("`meetingId` in ("));
    // The workspace, then the ids. MySQL looks for itself only under 200.
    expect(asked.map((q) => q.params.length - 1)).toEqual([150, 56]);
    expect(new Set(asked.flatMap((q) => q.params.slice(1))).size).toBe(206);
  });

  it("asks nothing of the emails when there are no meetings", async () => {
    expect(await list()).toEqual([]);
    expect(h.asked.some((q) => q.table === "email_replies")).toBe(false);
  });
});
