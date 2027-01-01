/**
 * Pages that waited for the replies table (2026-12-31). A company's page took
 * 2.3 seconds and Campaign results 2.0, each held up by one question about
 * replies that no index could answer.
 *
 * What is checked: the answers are the ones they were, each question is put in
 * a form its index can serve, and the counts need nothing but their index.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect, getTableConfig } from "drizzle-orm/mysql-core";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, asked: [] as Array<{ table: string; sql: string; params: unknown[] }> };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db }));

import { emailReplies } from "../drizzle/schema";
import { MIGRATIONS } from "./_core/rawMigrations";
import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { getRepPerformance, getReplyMix } from "./services/performanceMetrics";
import { healthForAccounts } from "./services/relationshipHealth";
import { genuineReplyScope } from "./services/replyScope";

const WS = 2, OTHER = 4, NOW = Date.UTC(2026, 11, 31, 18), DAY = 86_400_000;
const ago = (d: number) => new Date(NOW - d * DAY);
const rows = (t: string) => h.db.rowsOf(t) as any[];
let id = 0;
const reply = (o: Record<string, unknown>) => rows("email_replies").push({ id: ++id, workspaceId: WS, sendingAccountId: 1, fromEmail: "x@x.example", receivedAt: ago(5), ...o });

beforeEach(() => {
  id = 0; h.asked = [];
  const fake = makeSqlFakeDb({ roles: { [WS]: "rep" }, wsId: () => WS });
  // Every question put to the replies, as it reaches the database.
  h.db = new Proxy(fake, {
    get(t: any, k) {
      if (k !== "select") return t[k];
      return (projection?: Record<string, unknown>) => {
        const b = t.select(projection);
        let from = "";
        const f = b.from.bind(b), w = b.where.bind(b);
        b.from = (x: any) => { from = getTableConfig(x).name; return f(x); };
        b.where = (c: any) => { if (from === "email_replies") h.asked.push({ table: from, ...new MySqlDialect().sqlToQuery(c) } as any); return w(c); };
        return b;
      };
    },
  });
});

describe("when a company last wrote", () => {
  beforeEach(() => {
    rows("accounts").push({ id: 10, workspaceId: WS, name: "Hill" }, { id: 11, workspaceId: WS, name: "Lake" }, { id: 12, workspaceId: WS, name: "Quiet" });
    rows("contacts").push({ id: 40, workspaceId: WS, accountId: 10, email: "kim@hill.example" }, { id: 41, workspaceId: WS, accountId: 11, email: "sam@lake.example" });
  });
  const last = async (ids = [10, 11, 12]) => Object.fromEntries((await healthForAccounts(h.db, WS, ids, NOW)).map((c) => [c.accountId, [c.daysSinceTouch, c.inputs.touches60d]]));

  it("is by the company on the email, or by its person when the email names none", async () => {
    reply({ accountId: 10, contactId: null, receivedAt: ago(9) });
    reply({ accountId: 10, contactId: 40, receivedAt: ago(4) }); // names both: counted once
    reply({ accountId: null, contactId: 41, receivedAt: ago(7) });
    // Not this company's, though its person wrote it: it names another one.
    reply({ accountId: 77, contactId: 41, receivedAt: ago(1) });
    // A bounce, a second copy, one older than a year, another workspace's.
    reply({ accountId: 12, replyClass: "bounce", receivedAt: ago(2) });
    reply({ accountId: 12, copyOf: 1, receivedAt: ago(2) });
    reply({ accountId: 12, receivedAt: ago(400) });
    reply({ accountId: 12, workspaceId: OTHER, receivedAt: ago(2) });
    expect(await last()).toEqual({ 10: [4, 2], 11: [7, 1], 12: [null, 0] });
  });

  it("asks by company and by person apart, each led by the workspace, with a company's own index", async () => {
    await last();
    expect(h.asked).toHaveLength(2);
    expect(h.asked[0].sql).toContain("`email_replies`.`accountId` in (?, ?, ?)");
    expect(h.asked[0].sql).not.toContain("`contactId`");
    expect(h.asked[1].sql).toContain("`email_replies`.`contactId` in (?, ?)");
    expect(h.asked[1].sql).toContain("`email_replies`.`accountId` is null");
    for (const q of h.asked) expect(q.sql).toMatch(/^\(?`email_replies`\.`workspaceId` = \?/);
  });

  it("asks nothing about people when there are none", async () => {
    rows("contacts").length = 0;
    await last();
    expect(h.asked).toHaveLength(1);
  });
});

describe("the counts on Campaign results and Team performance", () => {
  it("mail that answers nothing we sent: neither a draft, a campaign nor an email written by hand, no bounce, no second copy", async () => {
    reply({}); reply({ replyClass: "not_interested" });
    reply({ draftId: 5 }); reply({ campaignId: 3 }); reply({ answersLogId: 9 }); reply({ replyClass: "bounce" }); reply({ copyOf: 1 }); reply({ workspaceId: OTHER });
    expect((await getReplyMix(WS)).unattributedInbound).toBe(2);
    const q = h.asked.find((x) => x.sql.includes("`email_replies`.`draftId` is null"))!;
    expect(q.sql).toMatch(/`workspaceId` = \?.*`draftId` is null.*`campaignId` is null.*`answersLogId` is null/);
  });

  it("a teammate's replies: to their own emails, in this workspace", async () => {
    rows("email_drafts").push(
      { id: 5, workspaceId: WS, createdByUserId: 1, status: "sent" }, { id: 6, workspaceId: WS, createdByUserId: 1, status: "sent" },
      { id: 7, workspaceId: OTHER, createdByUserId: 1, status: "sent" }, { id: 8, workspaceId: WS, createdByUserId: null, status: "sent" },
    );
    reply({ draftId: 5, replyClass: "willing_to_meet" }); reply({ draftId: 6 }); reply({ draftId: 6, copyOf: 2 });
    reply({ draftId: 7, workspaceId: OTHER }); reply({ draftId: 8 }); reply({});
    expect(await getRepPerformance(WS)).toMatchObject([{ userId: 1, sent: 2, replies: 2, positiveReplies: 1 }]);
    expect(h.asked.at(-1)!.sql).toContain("`email_replies`.`workspaceId` = ?");
  });
});

describe("the indexes", () => {
  const made = MIGRATIONS.find((m) => m.name.startsWith("0482"))!.statements.join("\n");
  const cols = (name: string) => getTableConfig(emailReplies).indexes.find((i) => i.config.name === name)!.config.columns.map((c: any) => c.name);
  it("are made as declared, column for column", () => {
    for (const name of ["ix_er_ws_company", "ix_er_ws_contact", "ix_er_ws_answered"]) {
      expect(made).toContain(`CREATE INDEX \`${name}\` ON \`email_replies\` (${cols(name).map((c: string) => `\`${c}\``).join(", ")})`);
    }
    const listed = MIGRATIONS.find((m) => m.name.startsWith("0486"))!.statements.join("\n");
    expect(listed).toContain(`\`ix_er_ws_listed\` ON \`email_replies\` (${cols("ix_er_ws_listed").map((c: string) => `\`${c}\``).join(", ")})`);
  });
  it("every way onto the Replies list starts an index of its own", () => {
    // The list asks for one way OR another, and the database joins what each
    // one's index gives. On 2027-01-01 the third way had none: it read every
    // stored email, and the list took 7 to 12 seconds instead of 0.2.
    const ways = Array.from(new MySqlDialect().sqlToQuery(genuineReplyScope()).sql.matchAll(/`email_replies`\.`(\w+)` is not null/g), (m) => m[1]);
    expect(ways).toEqual(["draftId", "campaignId", "answersLogId"]);
    const starts = getTableConfig(emailReplies).indexes.map((i) => (i.config.columns[0] as any).name);
    expect(ways.filter((w) => !starts.includes(w))).toEqual([]);
    expect(MIGRATIONS.find((m) => m.name.startsWith("0487"))!.statements).toEqual(["CREATE INDEX `ix_er_answers` ON `email_replies` (`answersLogId`)"]);
  });
  it("the counts read nothing but their index: 61,000 emails are kept with their text", async () => {
    await getReplyMix(WS, { since: ago(30), until: ago(0) });
    const q = h.asked.find((x) => x.sql.includes("`email_replies`.`draftId` is null"))!;
    const used = new Set(Array.from(q.sql.matchAll(/`email_replies`\.`(\w+)`/g), (m) => m[1]));
    expect([...used].filter((c) => !cols("ix_er_ws_listed").includes(c))).toEqual([]);
    expect(used).toContain("receivedAt");
  });
});
