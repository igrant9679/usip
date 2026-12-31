/**
 * A conversation opened in the Mailbox shows your own answers (2026-12-31).
 * It showed only the messages in the open folder, so what you had answered,
 * which is in Sent, was missing. Runs the real adapter on a fake mail
 * service. The people are made up.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  if (!process.env.ENCRYPTION_KEY && !process.env.JWT_SECRET) process.env.ENCRYPTION_KEY = "d".repeat(64);
  return { box: [] as any[], asked: [] as any[], wholeFails: false };
});
vi.mock("./lib/unipile", async (a) => ({
  ...(await a<typeof import("./lib/unipile")>()),
  listFolders: async () => ({ items: [{ id: "f-notices", provider_id: "p-notices", name: "Notices", role: "unknown" }] }),
  listEmails: async (q: any) => {
    h.asked.push(q);
    if (h.wholeFails && !q.role && !q.folder) throw new Error("Unipile GET /emails → 500");
    return { items: h.box.filter((m) => m.thread_id === q.threadId && (!q.role || m.role === q.role) && (!q.folder || m.in === q.folder)) };
  },
  getEmail: async () => null,
}));

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ScrollArea } from "../client/src/components/ui/scroll-area";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { firstSeenUnread, newestHere, replyAddressing } from "@shared/mailCompose";
import { UnipileMailAdapter } from "./unipileMailAdapter";

const ME = "sam@lsi.example", PAT = "pat@pike.example";
const mail = (id: string, role: string, day: number, from: string, over: Record<string, unknown> = {}) => ({
  id, thread_id: "t1", role, date: new Date(Date.UTC(2026, 11, day)).toISOString(), subject: "Re: Lunch", message_id: `<${id}@x.example>`,
  from_attendee: { identifier: from }, to_attendees: [{ identifier: from === ME ? PAT : ME }], body: "<p>Hi</p>", body_plain: "Hi", read_date: null, ...over,
});
const open = (folder?: string) => new UnipileMailAdapter({ id: 11, workspaceId: 2, unipileAccountId: "acc1" } as never).getThread("t1", folder);
const ids = async (folder?: string) => (await open(folder)).map((m) => m.messageId);

beforeEach(() => {
  h.asked = []; h.wholeFails = false;
  h.box = [mail("ask", "inbox", 1, PAT), mail("answer", "sent", 2, ME), mail("thanks", "inbox", 3, PAT), mail("answer2", "sent", 4, ME)];
});

describe("a conversation opened in the Mailbox", () => {
  it("shows your own answers between theirs, and says which are not in this folder", async () => {
    const got = await open("INBOX");
    expect(got.map((m) => [m.messageId, !!m.elsewhere])).toEqual([["ask", false], ["answer", true], ["thanks", false], ["answer2", true]]);
    // Nothing you sent is new to you, so opening it marks nothing in Sent.
    expect(got.filter((m) => m.unread).map((m) => m.messageId)).toEqual(["ask", "thanks"]);
  });
  it("opened from Sent, shows what they wrote", async () => {
    expect((await open("sent")).map((m) => [m.messageId, !!m.elsewhere])).toEqual([["ask", true], ["answer", false], ["thanks", true], ["answer2", false]]);
  });
  it("leaves out drafts, deleted mail, junk and second copies", async () => {
    h.box.push(mail("draft", "drafts", 5, ME), mail("gone", "trash", 5, PAT), mail("junk", "spam", 5, PAT), mail("copy", "archive", 1, PAT, { message_id: "<ask@x.example>" }), mail("filed", "unknown", 2, ME));
    expect(await ids("INBOX")).toEqual(["ask", "answer", "thanks", "answer2"]);
  });
  it("in another folder of yours too", async () => {
    h.box = [mail("ask", "unknown", 1, PAT, { in: "p-notices" }), mail("answer", "sent", 2, ME)];
    expect(await ids("f-notices")).toEqual(["ask", "answer"]);
  });
  it("in Trash or Drafts, only what is there", async () => {
    h.box.push(mail("gone", "trash", 5, PAT), mail("draft", "drafts", 5, ME));
    expect([await ids("trash"), await ids("drafts")]).toEqual([["gone"], ["draft"]]);
  });
  it("still opens when the rest can't be read, and reads once without a folder", async () => {
    h.wholeFails = true;
    expect(await ids("INBOX")).toEqual(["ask", "thanks"]);
    h.wholeFails = false; h.asked = [];
    expect(await ids()).toHaveLength(4);
    expect(h.asked).toHaveLength(1);
  });
});

describe("the box that scrolls", () => {
  it("never grows past its pane, its limit or its width, whatever a page passes", () => {
    const html = (className: string) => renderToStaticMarkup(createElement(ScrollArea, { className }, "Hi"));
    const classes = (h1: string, slot: string) => (h1.match(new RegExp(`data-slot="${slot}"[^>]*class="([^"]*)"|class="([^"]*)"[^>]*data-slot="${slot}"`)) ?? []).slice(1).join(" ").split(" ");
    for (const c of ["flex-1", "max-h-60", "h-80"]) {
      expect(classes(html(c), "scroll-area")).toEqual(expect.arrayContaining(["min-h-0", c]));
      expect(classes(html(c), "scroll-area-viewport")).toEqual(expect.arrayContaining(["size-full", "max-h-[inherit]", "[&amp;&gt;div]:block!"]));
    }
  });
});

describe("what its buttons act on", () => {
  it("Delete, Move and Forward take the newest message in the open folder, never your sent answer", async () => {
    const got = await open("INBOX");
    expect(newestHere(got)?.messageId).toBe("thanks");
    expect(newestHere(await open("sent"))?.messageId).toBe("answer2");
    expect(newestHere([])).toBeUndefined();
    expect(readFileSync(join(__dirname, "../client/src/pages/usip/Mailbox.tsx"), "utf8")).toContain("const lastMsg = newestHere(messages)!;");
  });
  it("opening marks it read once; what you then mark unread stays unread", async () => {
    const seen = new Set<string>();
    const got = await open("INBOX");
    expect(firstSeenUnread(got, seen).map((m) => m.messageId)).toEqual(["ask", "thanks"]);
    expect(firstSeenUnread(got.map((m) => ({ ...m, unread: m.messageId === "thanks" })), seen)).toEqual([]);
    h.box.push(mail("new", "inbox", 6, PAT));
    expect(firstSeenUnread(await open("INBOX"), seen).map((m) => m.messageId)).toEqual(["new"]);
  });
  it("Reply answers them, also when the conversation was opened from Sent", async () => {
    expect(replyAddressing(await open("sent"), ME)).toMatchObject({ to: PAT, inReplyTo: "thanks" });
  });
});
