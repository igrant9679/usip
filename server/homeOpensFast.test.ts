/**
 * Home opened in two to three seconds (2027-01-01). Its people card asked the
 * mailboxes what they had sent, up to three times, in a form that made the
 * database open every stored email; and every other card waited for it, since a
 * page's questions are answered together. The people are made up.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { createTRPCClient, httpBatchLink, httpLink, splitLink } from "@trpc/client";
import { MySqlDialect, getTableConfig } from "drizzle-orm/mysql-core";
import superjson from "superjson";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, asked: [] as string[] };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db }));

import { unipileEmailsCache } from "../drizzle/schema";
import { ASK_ALONE, goesAlone } from "../client/src/lib/askAlone";
import { MIGRATIONS } from "./_core/rawMigrations";
import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { mailboxRecipients } from "./services/sentFromMailbox";
import { suggestedPeople } from "./services/suggestedPeople";

const WS = 2, OTHER = 4, MODEL = 11, NOW = Date.UTC(2027, 0, 1, 12), DAY = 86_400_000;
const ago = (d: number) => new Date(NOW - d * DAY);
const rows = (t: string) => h.db.rowsOf(t) as any[];
let id = 0;
const mail = (to: string, days: number, o: Record<string, unknown> = {}) => rows("unipile_emails_cache").push({
  id: ++id, workspaceId: WS, unipileAccountId: "box1", emailId: `m${id}`, role: "sent", lastEvent: "sent_folder", subject: null, toJson: [{ identifier: to }], ccJson: null, emailDate: ago(days), ...o,
});

beforeEach(() => {
  id = 0; h.asked = [];
  const fake = makeSqlFakeDb({ roles: { [WS]: "rep" }, wsId: () => WS });
  // Every question put to the mailboxes' emails, as it reaches the database.
  h.db = new Proxy(fake, {
    get(t: any, k) {
      if (k !== "select") return t[k];
      return (projection?: Record<string, unknown>) => {
        const b = t.select(projection);
        let from = "";
        const f = b.from.bind(b), w = b.where.bind(b);
        b.from = (x: any) => { from = getTableConfig(x).name; return f(x); };
        b.where = (c: any) => { if (from === "unipile_emails_cache") h.asked.push(new MySqlDialect().sqlToQuery(c).sql); return w(c); };
        return b;
      };
    },
  });
  rows("unipile_accounts").push({ id: 1, workspaceId: WS, unipileAccountId: "box1", status: "OK" }, { id: 2, workspaceId: WS, unipileAccountId: "box2", status: "OK" }, { id: 3, workspaceId: OTHER, unipileAccountId: "box9", status: "OK" });
});

describe("whom the mailboxes wrote to", () => {
  const to = async (days = 60) => (await mailboxRecipients(h.db, WS, ago(days))).map((m) => m.to);

  it("is in the Sent folder, or was sent and moved since; each email once, newest first", async () => {
    mail("old@pine.example", 9);
    mail("moved@pine.example", 5, { role: "archive", lastEvent: "mail_sent" });
    mail("both@pine.example", 7, { lastEvent: "mail_sent", unipileAccountId: "box2" });
    mail("new@pine.example", 1, { ccJson: [{ identifier: "Copy@pine.example" }] });
    expect(await to()).toEqual(["new@pine.example", "copy@pine.example", "moved@pine.example", "both@pine.example", "old@pine.example"]);
  });

  it("is not who wrote to them, an automatic reply, an older email or another workspace's", async () => {
    mail("in@pine.example", 1, { role: "inbox", lastEvent: "mail_received" });
    mail("away@pine.example", 1, { subject: "Automatic reply: Lunch" });
    mail("late@pine.example", 61); mail("late2@pine.example", 61, { role: "archive", lastEvent: "mail_sent" });
    mail("theirs@pine.example", 1, { workspaceId: OTHER, unipileAccountId: "box9" });
    expect(await to()).toEqual([]);
  });

  it("is asked in two questions, each one an index answers to its end", async () => {
    await to();
    expect(h.asked).toHaveLength(2);
    for (const sql of h.asked) expect(sql).not.toMatch(/ or /);
    const indexes = new Map(getTableConfig(unipileEmailsCache).indexes.map((i) => [i.config.name, i.config.columns.map((c: any) => c.name)]));
    for (const [i, name] of ["ix_uec_account_role_date", "ix_uec_account_event_date"].entries()) {
      expect(Array.from(h.asked[i]!.matchAll(/`unipile_emails_cache`\.`(\w+)`/g), (m) => m[1])).toEqual(indexes.get(name));
    }
    expect(MIGRATIONS.find((m) => m.name.startsWith("0488"))!.statements).toEqual([
      "CREATE INDEX `ix_uec_account_event_date` ON `unipile_emails_cache` (`workspaceId`, `unipileAccountId`, `lastEvent`, `emailDate`)",
    ]);
  });
});

describe("Home's people card", () => {
  it("reads what the mailboxes sent once, for the best fits and for the newest people", async () => {
    rows("score_models").push({ id: MODEL, workspaceId: WS, objectType: "person", isPrimary: true, status: "active", name: "Fit" });
    const person = (n: number, scored: boolean) => {
      rows("prospects").push({
        id: n, workspaceId: WS, firstName: `P${n}`, lastName: "Example", title: "Clerk", company: "Pine", companyDomain: null, email: `p${n}@pine${n}.example`,
        linkedinUrl: null, emailStatus: "valid", emailVerifiedAt: ago(1), verificationStatus: null, linkedLeadId: null, linkedContactId: null, accountId: null, fieldProvenance: null,
      });
      if (scored) rows("score_results").push({ id: n, workspaceId: WS, scoreModelId: MODEL, objectType: "person", objectId: n, normalizedScore: 50, rating: "excellent", isDisqualified: false });
    };
    person(1, true); person(2, true); person(3, false); person(4, false);
    mail("P1@pine1.example", 2); mail("p3@pine3.example", 2, { role: "archive", lastEvent: "mail_sent" });
    const got = await suggestedPeople(h.db, WS, 5, NOW);
    expect([got.basis, got.people.map((p) => p.id)]).toEqual(["both", [2, 4]]);
    expect(h.asked).toHaveLength(2);
  });

  it("is asked for by itself, so the other cards don't wait for it", async () => {
    const asked: string[] = [];
    const server = {
      url: "http://app.example/api/trpc", transformer: superjson,
      fetch: async (input: any) => {
        const names = new URL(String(input)).pathname.split("/").pop()!;
        asked.push(names);
        const one = { result: { data: { json: names } } };
        return new Response(JSON.stringify(String(input).includes("batch=1") ? names.split(",").map(() => one) : one), { status: 200, headers: { "content-type": "application/json" } });
      },
    };
    const c: any = createTRPCClient<any>({ links: [splitLink({ condition: goesAlone, true: httpLink(server as any), false: httpBatchLink(server as any) })] });
    const got = await Promise.all([c.tasks.list.query(), c.prospects.suggested.query(undefined, ASK_ALONE.trpc), c.accounts.list.query()]);
    expect(asked.sort()).toEqual(["prospects.suggested", "tasks.list,accounts.list"]);
    expect(got[1]).toBe("prospects.suggested");

    const read = (f: string) => readFileSync(f, "utf8");
    expect(read("client/src/main.tsx")).toContain("splitLink({ condition: goesAlone, true: httpLink(server), false: httpBatchLink(server) })");
    expect(read("client/src/pages/usip/Home.tsx")).toContain("trpc.prospects.suggested.useQuery(undefined, ASK_ALONE)");
  });
});
