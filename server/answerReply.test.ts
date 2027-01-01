/**
 * Answering a reply where it is read (2027-01-01).
 *
 * Inbox → Replies had a box for an answer and no Send. Its link to the Mailbox
 * tab was no help for the workspace's shared mailboxes, which most campaign
 * email leaves from. Run through the real routers against the SQL-evaluating
 * fake; the mail adapter is mocked, so nothing is sent, and the people are
 * made up.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import type { TrpcContext } from "./_core/context";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "b".repeat(64);
  return { db: null as any, sent: [] as any[], fails: false };
});
vi.mock("./db", async (a) => ({ ...(await a<typeof import("./db")>()), getDb: async () => h.db, checkPermission: async () => {} }));
vi.mock("./emailAdapter", async (a) => ({
  ...(await a<typeof import("./emailAdapter")>()),
  createEmailAdapter: () => ({ sendEmail: async (input: unknown) => { if (h.fails) throw new Error("the provider said no"); h.sent.push(input); return { messageId: "m1" }; } }),
}));
vi.mock("./sendLimits", async (a) => ({ ...(await a<typeof import("./sendLimits")>()), assertSendAllowed: async () => {} }));

import { makeSqlFakeDb } from "./__fakes__/sqlFakeDb";
import { appRouter } from "./routers";
import { invalidateSendWindowCache } from "./services/sendWindow";
import { blanksLeft } from "@shared/letterFields";

const WS = 2, OTHER = 5, ME = 1, COLLEAGUE = 9;
const rows = (t: string) => h.db.rowsOf(t) as any[];
const api = () => appRouter.createCaller({
  user: { id: ME, openId: "u", email: "ada@lender.example", name: "Ada Hill", loginMethod: "password", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
  req: { protocol: "https", headers: { "x-workspace-id": String(WS), host: "app.example" } }, res: { clearCookie: () => {} },
} as unknown as TrpcContext);
const read = (f: string) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");
const day = (iso: string) => new Date(`${iso}T15:00:00Z`);
const mailbox = (id: number, fromEmail: string, over: Record<string, unknown> = {}) => rows("sending_accounts").push({ id, workspaceId: WS, name: fromEmail, fromEmail, provider: "smtp", unipileAccountId: null, enabled: true, isDefault: false, ...over });
const reply = (id: number, over: Record<string, unknown> = {}) => rows("email_replies").push({
  id, workspaceId: WS, sendingAccountId: 12, userId: null, campaignId: 8, draftId: null, fromEmail: "pat@pine.example", fromName: "Pat Moss", subject: "Our library", bodyText: "What does it cost?",
  messageId: `<r${id}@pine.example>`, inReplyTo: "<out1@lender.example>", replyClass: "follow_up_question", receivedAt: day("2026-12-10"), readAt: null, handledAt: null, handledBy: null, ...over,
});
const wrote = (id: number, over: Record<string, unknown> = {}) => rows("email_log").push({ id, workspaceId: WS, source: "mailbox", userId: COLLEAGUE, toEmail: "pat@pine.example", fromEmail: "team@lender.example", sendingAccountId: 12, subject: "S", status: "sent", sentAt: day("2026-12-11"), ...over });
const handled = () => rows("email_replies").filter((r) => r.handledAt).map((r) => r.id);

beforeEach(() => {
  h.db = makeSqlFakeDb({ roles: { [WS]: "rep" }, wsId: () => WS });
  h.sent = [];
  h.fails = false;
  invalidateSendWindowCache();
  rows("users").push({ id: ME, name: "Ada Hill", email: "ada@lender.example", emailSignature: null }, { id: COLLEAGUE, name: "Bo Reed", email: "bo@lender.example", emailSignature: null });
  mailbox(11, "hello@lender.example", { isDefault: true });
  mailbox(12, "team@lender.example");
  mailbox(13, "ada@lender.example", { provider: "outlook_oauth", unipileAccountId: "U1" });
  mailbox(14, "bo@lender.example", { provider: "outlook_oauth", unipileAccountId: "U9" });
  rows("unipile_accounts").push({ id: 1, workspaceId: WS, userId: ME, unipileAccountId: "U1", provider: "OUTLOOK" }, { id: 2, workspaceId: WS, userId: COLLEAGUE, unipileAccountId: "U9", provider: "OUTLOOK" });
});

describe("what an answer needs", () => {
  const ask = async (id = 1) => (await api().conversations.answering({ id }))!;

  it("leaves from the mailbox they wrote to, a shared one too; the others come after it", async () => {
    reply(1);
    const a = await ask();
    expect(a.mailboxes.map((m) => m.email)).toEqual(["team@lender.example", "ada@lender.example", "hello@lender.example"]);
    expect(a).toMatchObject({ to: "pat@pine.example", instead: null, inOwnMailbox: false, refused: null, answered: null });
  });

  it("stays in the conversation: the subject, the message it answers and the ones before it", async () => {
    reply(1);
    reply(2, { subject: "RE: Our library", inReplyTo: null });
    reply(3, { subject: null, messageId: null });
    expect(await ask(1)).toMatchObject({ subject: "Re: Our library", inReplyTo: "<r1@pine.example>", references: "<out1@lender.example> <r1@pine.example>", threadId: "<r1@pine.example>" });
    expect(await ask(2)).toMatchObject({ subject: "RE: Our library", references: "<r2@pine.example>" });
    expect(await ask(3)).toMatchObject({ subject: "Re:", inReplyTo: undefined, threadId: undefined });
  });

  it("the person's own mailbox is said to hold the whole conversation", async () => {
    reply(1, { sendingAccountId: 13 });
    expect(await ask()).toMatchObject({ inOwnMailbox: true, instead: null });
    expect((await ask()).mailboxes[0]).toEqual({ id: 13, email: "ada@lender.example", own: true });
  });

  it("a mailbox they can't use is named, with the reason, and the answer leaves from the person's own", async () => {
    mailbox(15, "off@lender.example", { enabled: false });
    mailbox(16, "theirs@borrower.example", { workspaceId: OTHER });
    reply(1, { sendingAccountId: 14 });
    reply(2, { sendingAccountId: 15 });
    reply(3, { sendingAccountId: 99 });
    reply(4, { sendingAccountId: 16 });
    const gone = "The mailbox they wrote to is no longer in Velocity.";
    const said = ["They wrote to bo@lender.example, a colleague's own mailbox.", "They wrote to off@lender.example, which is switched off.", gone, gone];
    for (const [i, instead] of said.entries()) {
      const a = await ask(i + 1);
      expect(a.instead).toBe(instead);
      expect(a.mailboxes[0].email).toBe("ada@lender.example");
      // Another mailbox has no such conversation to put it in.
      expect(a.threadId).toBeUndefined();
      expect(a.mailboxes.map((m) => m.id)).not.toContain([14, 15, 99, 16][i]);
    }
  });

  it("says what stops it before anything is written: an opt-out, and sending being paused", async () => {
    reply(1);
    rows("email_suppressions").push({ id: 1, workspaceId: WS, email: "pat@pine.example", reason: "unsubscribe", prospectId: null, createdAt: day("2026-12-12") });
    expect((await ask()).refused).toMatch(/^Velocity won't send to pat@pine\.example: the /);
    rows("email_suppressions").length = 0;
    rows("workspace_settings").push({ id: 1, workspaceId: WS, outboundPausedAt: day("2026-12-12") });
    invalidateSendWindowCache();
    expect((await ask()).refused).toMatch(/paused/i);
  });

  it("names whoever wrote to them since; not before, not a campaign, not a send that failed", async () => {
    reply(1);
    wrote(1, { sentAt: day("2026-12-09") });
    wrote(2, { source: "campaign", userId: null, sentAt: day("2026-12-12") });
    wrote(3, { status: "failed", sentAt: day("2026-12-13") });
    wrote(4, { workspaceId: OTHER, sentAt: day("2026-12-13") });
    wrote(5, { toEmail: "sam@pine.example", sentAt: day("2026-12-13") });
    expect((await ask()).answered).toBeNull();
    wrote(6);
    expect((await ask()).answered).toEqual({ at: day("2026-12-11"), by: "Bo Reed", from: "team@lender.example" });
  });

  it("is for what the Replies list shows: not newsletters, nor another workspace's", async () => {
    reply(1, { campaignId: null });
    reply(2, { workspaceId: OTHER });
    expect(await api().conversations.answering({ id: 1 })).toBeNull();
    expect(await api().conversations.answering({ id: 2 })).toBeNull();
  });
});

describe("an answer that went", () => {
  const answer = (over: Record<string, unknown> = {}) => api().mailbox.sendReply({ accountId: 12, threadId: "", inReplyTo: "<r1@pine.example>", to: "Pat@Pine.example", subject: "Re: Our library", bodyHtml: "<p>Hi</p>", bodyText: "Hi", ...over });

  it("leaves from a shared mailbox, and takes every reply of theirs off Need an answer", async () => {
    reply(1);
    reply(2, { receivedAt: day("2026-12-08"), replyClass: null });
    await answer();
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatchObject({ fromEmail: "team@lender.example", inReplyTo: "<r1@pine.example>" });
    expect(handled()).toEqual([1, 2]);
    expect(rows("email_replies")[0]).toMatchObject({ handledBy: "user" });
    expect(rows("email_replies")[0].readAt).toBeTruthy();
  });

  it("leaves everybody else's, an away note, a request to be left alone and other mail as they are", async () => {
    reply(1);
    reply(2, { fromEmail: "sam@pine.example" });
    reply(3, { workspaceId: OTHER });
    reply(4, { replyClass: "out_of_office" });
    reply(5, { replyClass: "unsubscribe" });
    reply(6, { campaignId: null });
    const before = day("2026-12-11");
    reply(7, { handledAt: before, handledBy: "ai" });
    await answer({ cc: "sam@pine.example" });
    expect(handled()).toEqual([1, 7]);
    expect(rows("email_replies")[6]).toMatchObject({ handledAt: before, handledBy: "ai" });
  });

  it("one nobody has classified yet counts: MySQL finds an empty class neither equal to nor different from a word", () => {
    expect(read("server/services/answerReply.ts")).toContain('or(isNull(emailReplies.replyClass), ne(emailReplies.replyClass, "unsubscribe"))');
  });

  it("one that didn't go leaves them waiting", async () => {
    reply(1);
    h.fails = true;
    await expect(answer()).rejects.toThrow();
    expect(handled()).toEqual([]);
  });
});

describe("the link in a notice", () => {
  it("knows whether the email is under Replies, where one from a shared mailbox is answered", async () => {
    reply(1);
    reply(2, { campaignId: null });
    expect(await api().mailbox.locateReply({ replyId: 1 })).toMatchObject({ sendingAccountId: 12, fromEmail: "pat@pine.example", inReplies: true });
    expect(await api().mailbox.locateReply({ replyId: 2 })).toMatchObject({ inReplies: false });
  });

  it("goes there once the person's own mailboxes are known, and stays in the Mailbox for one of them", () => {
    const view = read("client/src/pages/usip/Mailbox.tsx");
    expect(view).toContain("if (!r || accountsLoading) return;");
    expect(view).toContain("if (r.inReplies && !(accounts as Account[]).some((a) => a.id === r.sendingAccountId)) {\n      setLocation(`/v2/inbox?reply=${replyId}`, { replace: true });");
  });
});

describe("the blanks in an answer", () => {
  it("a template's fields and an AI's brackets; not a number, a link, or plain words", () => {
    expect(blanksLeft("Hi {{firstName}}, it is [the price] a year. [Your name] [Your name]")).toEqual(["{{firstName}}", "[the price]", "[Your name]"]);
    expect(blanksLeft("See [12] and [our page](https://lender.example). Nothing else.")).toEqual([]);
  });
});

describe("the answer box", () => {
  const box = read("client/src/components/usip/AnswerBox.tsx");
  const dialog = read("client/src/pages/usip/ConversationsV2.tsx");

  it("sends on a press alone, and asks about a blank first", () => {
    expect(box.split("send.mutate(")).toHaveLength(2);
    expect(box.split("onClick={go}")).toHaveLength(2);
    expect(box).toContain("if (!blanks.length) { it(); return; }");
    expect(box).toContain("disabled={!answer.text.trim() || !!refused || send.isPending} onClick={go}");
  });

  it("the AI's suggestion isn't offered again once the reply is handled, and isn't kept as the person's own", () => {
    expect(box).toContain('useState(reply && !reply.handledAt ? reply.suggestedReply ?? "" : "")');
    expect(box).toContain('keepDraft(key, next === from ? "" : next);');
  });

  it("an AI draft doesn't cost a person their own words", () => {
    expect(box).toContain("setReplaced(own ? text : null);");
    expect(box).toContain("onClick={answer.putBack}>Put mine back</button>");
  });

  it("the bigger box starts from the same words, and the Mailbox link is there only for one's own mailbox", () => {
    expect(box).toContain("state={{ ...state, body: answer.text }}");
    expect(dialog).toContain("if (bigger) return <BiggerAnswer answer={answer} answering={answering} onClose={() => setBigger(false)} onSent={sent} />;");
    expect(dialog).toContain("{answering.d?.inOwnMailbox && (");
  });

  it("the bigger box sends from the mailbox chosen in it, and keeps the conversation only in the one that has it", () => {
    const view = read("client/src/pages/usip/Mailbox.tsx");
    expect(view).toContain('accountId: fromId, threadId: fromId === state.accountId ? state.threadId ?? "" : "",');
    expect(view).toContain("const openedFor = (state.person?.email ?? state.to).trim().toLowerCase();");
    expect(view).toContain("if (sent) onSent?.();");
  });

  it("the lists an answer changes are read again", () => {
    const cache = read("client/src/lib/entityCache.ts");
    const sent = cache.slice(cache.indexOf("export function invalidateSentEmailReads("), cache.indexOf("export function invalidatePeopleReads("));
    expect(sent).toContain("utils.conversations.invalidate()");
    expect(sent).toContain("utils.attention.invalidate()");
  });
});
