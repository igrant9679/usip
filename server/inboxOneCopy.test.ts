/**
 * One email, one row (2026-12-31). The mail service can announce the same
 * email twice in the same instant; both used to be saved, and everything that
 * follows from an email happened twice. Copies saved before then are marked
 * and left out. "Waiting on you": Done clears the conversation. The save path
 * is the real one, on a fake database that refuses a second equal key the way
 * MySQL's unique index does. The emails are made up.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "c".repeat(64);
  return { db: null as any, wsId: 2, signals: [] as any[], failWith: null as any };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async () => {} }));
vi.mock("./_core/activeMembers", async (a) => ({
  ...(await a<typeof import("./_core/activeMembers")>()),
  activeOwnerOrNull: async (_ws: number, u: number | null | undefined) => u ?? null,
  workspaceNotifyUserId: async () => 1,
}));
vi.mock("./campaignCounters", async (a) => ({ ...(await a<typeof import("./campaignCounters")>()), bumpCampaignCounter: async () => {} }));
vi.mock("./routers/are/execution", async (a) => ({
  ...(await a<typeof import("./routers/are/execution")>()),
  processSignal: async (...args: any[]) => { h.signals.push(args); },
}));

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { inboundEmailKey, processInboundReply } from "./inboundReplyPoller";
import { conversationOf, waitingOnYou } from "./services/waitingOnYou";
import { GENUINE_REPLY_SQL } from "./services/replyScope";
import { viewerScope } from "./services/assistantDataExplorer";
import { MIGRATIONS } from "./_core/rawMigrations";

const rows = (t: string) => h.db.rowsOf(t) as any[];
const caller = () => appRouter.createCaller({
  user: { id: 1, openId: "u1", email: "u1@lsi.example", name: "Sam Rep", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": "2" } },
  res: { clearCookie: () => {} },
} as unknown as TrpcContext);

/** The fake keeps every row; the unique index is what this change rests on. */
function withUniqueKey(db: any) {
  return new Proxy(db, {
    get(t, k) {
      if (k !== "insert") return typeof t[k] === "function" ? t[k].bind(t) : t[k];
      return (table: any) => {
        const real = t.insert(table);
        if (getTableName(table) !== "email_replies") return real;
        return { ...real, values: (v: any) => {
          if (h.failWith) throw h.failWith;
          if (v.emailKey != null && t.rowsOf("email_replies").some((r: any) => r.workspaceId === v.workspaceId && r.emailKey === v.emailKey)) {
            throw Object.assign(new Error("Failed query: insert into `email_replies`"), { cause: { code: "ER_DUP_ENTRY", errno: 1062 } });
          }
          return real.values(v);
        } };
      };
    },
  });
}

const EMAIL = {
  workspaceId: 2, sendingAccountId: 11, userId: 1, fromEmail: "pat@pike.example", fromName: "Pat Pike",
  subject: "Re: Hello", bodyText: "Tuesday works.", bodyHtml: "", messageId: "<one@pike.example>",
  inReplyTo: "", references: "", receivedAt: new Date(),
};
const mail = (over: Partial<Parameters<typeof processInboundReply>[0]> = {}) => processInboundReply({ ...EMAIL, ...over });

beforeEach(() => {
  h.failWith = null;
  h.signals = [];
  h.db = withUniqueKey(makeSqlFakeDb({ roles: { 2: "admin" }, wsId: () => h.wsId }));
  rows("workspaces").push({ id: 2, name: "LSI Media" }, { id: 4, name: "CommunityForce" });
  rows("users").push({ id: 1, name: "Sam Rep", email: "sam@lsi.example" });
  rows("sending_accounts").push({ id: 11, workspaceId: 2, name: "Sam", fromEmail: "sam@lsi.example", enabled: true });
  rows("contacts").push({ id: 40, workspaceId: 2, firstName: "Pat", lastName: "Pike", email: "pat@pike.example", accountId: null });
  rows("prospect_queue").push({ id: 70, workspaceId: 2, campaignId: 9, email: "pat@pike.example" });
});

describe("the same email announced twice in the same instant", () => {
  it("is saved once, and what follows from it happens once", async () => {
    await Promise.all([mail(), mail()]);
    expect(rows("email_replies")).toHaveLength(1);
    expect(rows("notifications").filter((n) => n.kind === "email_reply")).toHaveLength(1);
    expect(rows("activities").filter((a) => a.relatedType === "contact")).toHaveLength(1);
    expect(h.signals).toHaveLength(1);
  });
  it("a delivery notice too", async () => {
    const notice = { fromEmail: "mailer-daemon@mail.example", subject: "Undeliverable: Hello", bodyText: "Your message could not be delivered.\nFinal-Recipient: rfc822; gone@pike.example\nStatus: 5.1.1" };
    await expect(Promise.all([mail(notice), mail(notice)])).resolves.toBeDefined();
    expect(rows("email_replies")).toHaveLength(1);
    expect(rows("email_replies")[0].replyClass).toBe("bounce");
  });
  it("two different emails, or one email in two workspaces, are each saved", async () => {
    await Promise.all([mail(), mail({ messageId: "<two@pike.example>" }), mail({ workspaceId: 4, sendingAccountId: 12 })]);
    expect(rows("email_replies").map((r) => r.workspaceId).sort()).toEqual([2, 2, 4]);
  });
  it("any other trouble saving it is still an error, so the mailbox is read again", async () => {
    h.failWith = Object.assign(new Error("lost connection"), { code: "ECONNRESET" });
    await expect(mail()).rejects.toThrow("lost connection");
    expect(rows("notifications")).toHaveLength(0);
  });
  it("the key is the email's own id, else the mail service's, else none", () => {
    expect(inboundEmailKey({ messageId: "<a@b>" })).toBe(inboundEmailKey({ messageId: " a@b ", unipileEmailId: "x" }));
    expect(inboundEmailKey({ messageId: "<a@b>" })).toMatch(/^[0-9a-f]{64}$/);
    expect(inboundEmailKey({ messageId: "", unipileEmailId: "x" })).toMatch(/^[0-9a-f]{64}$/);
    expect(inboundEmailKey({ messageId: "", unipileEmailId: "a@b" })).not.toBe(inboundEmailKey({ messageId: "a@b" }));
    expect(inboundEmailKey({ messageId: " " })).toBeNull();
  });
});

const HOUR = 3600_000;
let nextId = 500;
const stored = (over: Record<string, unknown> = {}) => {
  const r = {
    id: nextId++, workspaceId: 2, sendingAccountId: 11, userId: 1, fromEmail: "pat@pike.example", fromName: "Pat Pike", subject: "Re: Hello",
    bodyText: "Tuesday works.", bodyHtml: "", messageId: "<one@pike.example>", contactId: 40, leadId: null, accountId: null, prospectId: null,
    draftId: null, campaignId: 9, prospectQueueId: 70, replyClass: null, handledAt: null, copyOf: null, meetingId: null,
    receivedAt: new Date(Date.now() - HOUR), createdAt: new Date(), ...over,
  };
  rows("email_replies").push(r);
  return r;
};

describe("copies saved before", () => {
  it("are left out of the list, the counts and Waiting on you; an old link opens the one kept", async () => {
    const kept = stored();
    const copy = stored({ copyOf: kept.id });
    expect((await caller().conversations.list({})).map((r) => r.id)).toEqual([kept.id]);
    expect((await caller().conversations.stats()).total).toBe(1);
    expect((await waitingOnYou(h.db, 2, { userId: 1 })).map((r) => r.id)).toEqual([kept.id]);
    expect((await caller().conversations.get({ id: copy.id }))?.id).toBe(kept.id);
    expect((await caller().conversations.get({ id: kept.id }))?.id).toBe(kept.id);
    expect(GENUINE_REPLY_SQL).toContain("`copyOf` IS NULL");
  });
  it("are marked, never deleted, and only where the id and the sender are the same", () => {
    const m = MIGRATIONS.find((x) => x.name === "0479_email_replies_mark_copies.sql")!;
    expect(m.statements).toHaveLength(1);
    expect(m.statements[0]).not.toMatch(/DELETE/i);
    expect(m.statements[0]).toContain("GROUP BY `workspaceId`, `messageId`, `fromEmail` HAVING COUNT(*) > 1");
    expect(m.statements[0]).toMatch(/SET r\.`copyOf` = d\.keepId WHERE r\.`id` <> d\.keepId AND r\.`copyOf` IS NULL$/);
    // The columns come first, a release earlier.
    const names = MIGRATIONS.map((x) => x.name);
    expect(names.indexOf("0478_email_replies_one_copy_columns.sql")).toBe(names.indexOf(m.name) - 1);
  });
});

describe("where copies are counted", () => {
  const src = (...p: string[]) => readFileSync(join(__dirname, ...p), "utf8");
  it("every read that counts or lists received emails leaves them out", () => {
    expect(src("services", "replyScope.ts")).toMatch(/return and\(or\([^;]+notABounce\(\), notACopy\(\)\)!;/);
    expect((src("services", "performanceMetrics.ts").match(/notACopy\(\)/g) ?? []).length).toBe(2);
    expect(src("services", "relationshipHealth.ts")).toContain("notABounce(), notACopy(),");
    // The assistant's own questions, for a manager who reads every mailbox and for a member.
    for (const role of ["admin", "rep"] as const) {
      const sql = new MySqlDialect().sqlToQuery(viewerScope("email_replies", { userId: 1, role })!).sql;
      expect(sql).toMatch(/`copyOf` is null\)?$/);
    }
  });
});

describe("Done in Waiting on you", () => {
  const waiting = async () => (await waitingOnYou(h.db, 2, { userId: 1 })).map((r) => r.id);
  it("clears the conversation: the message before it does not come back", async () => {
    stored({ subject: "Hello", messageId: "<a@p>", receivedAt: new Date(Date.now() - 5 * HOUR) });
    const last = stored({ subject: "RE: Fwd: hello ", messageId: "<b@p>" });
    expect(await waiting()).toEqual([last.id]);
    await caller().conversations.markHandled({ id: last.id });
    expect(await waiting()).toEqual([]);
  });
  it("an email on another matter then shows, and so does a new one in the same conversation", async () => {
    const other = stored({ subject: "Invoice", messageId: "<a@p>", receivedAt: new Date(Date.now() - 5 * HOUR) });
    const last = stored({ messageId: "<b@p>", receivedAt: new Date(Date.now() - 3 * HOUR) });
    await caller().conversations.markHandled({ id: last.id });
    expect(await waiting()).toEqual([other.id]);
    const again = stored({ messageId: "<c@p>" });
    expect(await waiting()).toEqual([again.id]);
  });
  it("two emails with no subject are not taken for one conversation", async () => {
    const first = stored({ subject: "", messageId: "<a@p>", receivedAt: new Date(Date.now() - 5 * HOUR) });
    const last = stored({ subject: null, messageId: "<b@p>" });
    // Its second copy, saved before 2026-12-31: nothing but the mark says so.
    stored({ subject: null, messageId: "<b@p>", copyOf: last.id });
    await caller().conversations.markHandled({ id: last.id });
    expect(await waiting()).toEqual([first.id]);
  });
  it("the conversation is the subject without its prefixes", () => {
    for (const s of ["Plan for May", "Re: Plan for May", "RE: re: Fwd: plan  for May", "FW:Plan for May", "Re[2]: Plan for May"]) expect(conversationOf(s)).toBe("plan for may");
    expect(conversationOf("Regarding: the plan")).toBe("regarding: the plan");
    expect(conversationOf(null)).toBe("");
  });
});
