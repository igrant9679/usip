/**
 * An away note is no reply to answer (2026-12-31). On the live data 7 of the
 * 11 "replies to answer" were auto-responders. They are counted apart, on Home
 * and in Inbox, and one press resumes everyone who sent one.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => ({ db: null as any, asked: 0, audits: [] as any[] }));
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./audit", async (a) => ({ ...(await a<typeof import("./audit")>()), recordAudit: async (x: unknown) => { h.audits.push(x); } }));
vi.mock("./_core/llm", async (a) => ({ ...(await a<typeof import("./_core/llm")>()), invokeLLM: async () => { h.asked++; throw new Error("no AI here"); } }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { inboxStateFrom, replyFilterFrom } from "../client/src/lib/inboxTabs";
import { ATTENTION_QUEUES } from "../shared/attentionQueues";
import { appRouter } from "./routers";

const WS = 2, OTHER = 3, DAY = 86_400_000;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const row = (t: string, id: number) => rows(t).find((r) => r.id === id);
const caller = () => appRouter.createCaller({
  user: { id: 1, openId: "u", email: "a@ourfirm.example", name: "A", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS), host: "app.example" } }, res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const reply = (id: number, replyClass: string | null, over: Record<string, unknown> = {}) => rows("email_replies").push({
  id, workspaceId: WS, draftId: null, campaignId: 40, prospectQueueId: null, sendingAccountId: 5, userId: 1, fromEmail: `p${id}@hillside.example`, fromName: `Person ${id}`,
  subject: "Re: hello", bodyText: "I am away.", bodyHtml: null, receivedAt: new Date(Date.now() - DAY), prospectId: null, contactId: null, leadId: null, accountId: null,
  replyClass, classifiedAt: replyClass ? new Date() : null, handledAt: null, copyOf: null, pausedEnrollmentIds: null, oooReturnsAt: null, autoActionTaken: null, ...over,
});

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { [WS]: "rep" }, wsId: () => WS });
  h.asked = 0; h.audits = [];
  rows("workspaces").push({ id: WS, name: "Our Firm", slug: "f", ownerUserId: 1, archivedAt: null });
  rows("users").push({ id: 1, name: "A", email: "a@ourfirm.example" });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("counted apart", () => {
  beforeEach(() => {
    reply(1, "follow_up_question"); reply(2, null); reply(3, "out_of_office"); reply(4, "out_of_office", { receivedAt: new Date(Date.now() - 40 * DAY) });
    reply(5, "out_of_office", { handledAt: new Date() }); reply(6, "not_interested", { handledAt: new Date() }); reply(7, "out_of_office", { workspaceId: OTHER });
  });

  it("in Inbox: the number, the list behind it and the away notes agree", async () => {
    expect(await caller().conversations.stats()).toMatchObject({ total: 6, unhandled: 2, awayNotes: 2 });
    expect((await caller().conversations.list({ filter: "unhandled" })).map((r) => r.id).sort()).toEqual([1, 2]);
    expect((await caller().conversations.list({ filter: "out_of_office" })).map((r) => r.id).sort()).toEqual([3, 4, 5]);
    expect(await caller().conversations.list({})).toHaveLength(6);
  });

  it("on Home: each in its own queue, the old ones on the quiet line", async () => {
    const s = await caller().attention.summary();
    expect(s.unhandledReplies).toMatchObject({ count: 2, fresh: 2 });
    expect(s.unhandledReplies.items.map((i) => i.fromEmail).sort()).toEqual(["p1@hillside.example", "p2@hillside.example"]);
    expect(s.awayNotes).toEqual({ count: 2, fresh: 1 });
    expect(s.totalNeedingYou).toBe(3);
    expect(s.older.queues).toEqual([{ key: "awayNotes", count: 1 }]);
  });
});

describe("one press resumes them all", () => {
  const back = new Date(Date.now() + 9 * DAY);
  const paused = (id: number) => rows("enrollments").push({ id, workspaceId: WS, status: "paused", resumeAt: null });

  it("each from their own day, and what a person wrote is left alone", async () => {
    paused(11); paused(12); paused(13);
    reply(1, "out_of_office", { pausedEnrollmentIds: [11], oooReturnsAt: back });
    reply(2, "out_of_office", { pausedEnrollmentIds: [12] });
    reply(3, "follow_up_question", { pausedEnrollmentIds: [13] });
    reply(4, "out_of_office");
    expect(await caller().conversations.resumeAway()).toEqual({ resumed: 2, left: 0, moved: 0, noted: 1, failed: 0 });
    expect(new Date(row("enrollments", 11).resumeAt).getTime()).toBe(back.getTime());
    expect(row("enrollments", 12).resumeAt).not.toBeNull();
    expect(row("enrollments", 13).resumeAt).toBeNull();
    expect(row("email_replies", 3).handledAt).toBeNull();
    expect(await caller().conversations.stats()).toMatchObject({ unhandled: 1, awayNotes: 0 });
    expect([h.asked, rows("email_drafts").length]).toEqual([0, 0]);
    expect(h.audits).toEqual([expect.objectContaining({ after: { op: "resume_away", resumed: 2, left: 0, moved: 0, noted: 1, failed: 0 } })]);
  });

  it("somebody who writes that they have left is marked so instead", async () => {
    paused(11);
    reply(1, "out_of_office", { pausedEnrollmentIds: [11], bodyText: "I am no longer with Hillside High." });
    expect(await caller().conversations.resumeAway()).toEqual({ resumed: 0, left: 1, moved: 0, noted: 0, failed: 0 });
    expect(row("enrollments", 11).resumeAt).toBeNull();
  });

  it("another workspace's notes, and an email that answers nothing of ours, are not touched", async () => {
    reply(1, "out_of_office", { workspaceId: OTHER }); reply(2, "out_of_office", { campaignId: null });
    expect(await caller().conversations.resumeAway()).toEqual({ resumed: 0, left: 0, moved: 0, noted: 0, failed: 0 });
    expect(rows("email_replies").every((r) => r.handledAt === null)).toBe(true);
  });

  it("one that fails doesn't stop the others", async () => {
    paused(12);
    reply(1, "out_of_office", { pausedEnrollmentIds: [11], receivedAt: new Date() });
    reply(2, "out_of_office", { pausedEnrollmentIds: [12] });
    const update = h.db.update.bind(h.db);
    let n = 0;
    h.db.update = (t: unknown) => { if (n++ === 0) throw new Error("lost connection"); return update(t); };
    expect(await caller().conversations.resumeAway()).toEqual({ resumed: 1, left: 0, moved: 0, noted: 0, failed: 1 });
    expect([row("email_replies", 1).handledAt, row("email_replies", 2).handledAt === null]).toEqual([null, false]);
  });
});

describe("the way there", () => {
  it("Home's link opens Inbox on the away notes, and any other address on all replies", () => {
    const href = ATTENTION_QUEUES.awayNotes.href;
    expect(href.startsWith("/v2/inbox?")).toBe(true);
    const search = href.split("?")[1]!;
    expect([inboxStateFrom(search).tab, replyFilterFrom(search)]).toEqual(["replies", "out_of_office"]);
    expect([replyFilterFrom(""), replyFilterFrom("?filter=nonsense"), replyFilterFrom("?reply=3")]).toEqual(["all", "all", "all"]);
  });

  it("the page asks before it resumes them", () => {
    const src = readFileSync(join(__dirname, "../client/src/pages/usip/ConversationsV2.tsx"), "utf8");
    expect(src).toMatch(/confirm\(\{[^}]*(?:\{[^}]*\}[^}]*)*\}, \(\) => resumeAway\.mutate\(\)\)/);
    expect(src.split("resumeAway.mutate(").length).toBe(2);
  });
});
