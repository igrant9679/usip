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
import { eachThreadOnce, firstSeenUnread, newestHere, olderPage, replyAddressing } from "@shared/mailCompose";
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

describe("the list", () => {
  const page = readFileSync(join(__dirname, "../client/src/pages/usip/Mailbox.tsx"), "utf8").replace(/\r\n/g, "\n");
  it("goes on where the last page ended, and tries a page that failed again", () => {
    expect(olderPage({ nextPageToken: "2", error: null }, null)).toBe("2");
    expect(olderPage({ error: "busy" }, "3")).toBe("3");
    expect(olderPage({ nextPageToken: undefined, error: null }, "3")).toBeNull();
    expect(olderPage({ error: "busy" }, undefined)).toBeNull();
  });
  it("lists a conversation with emails on two pages once, where its newest one is", () => {
    const t = (threadId: string, subject: string) => ({ threadId, subject });
    expect(eachThreadOnce([t("a", "Re: Lunch"), t("b", "Hi"), t("a", "Lunch"), t("c", "Yes")])).toEqual([t("a", "Re: Lunch"), t("b", "Hi"), t("c", "Yes")]);
  });
  it("Load more adds to it, in the folder and in the Central Inbox", () => {
    expect(page).toContain("trpc.mailbox.listThreads.useInfiniteQuery(");
    expect(page).not.toMatch(/listThreads\.useQuery|setPageToken/);
    expect(page).toContain("threads: eachThreadOnce(pages.flatMap(");
    expect(page.split("<LoadOlder ").length - 1).toBe(2);
  });
  it("is read again after Delete, Move and Mark read", () => {
    const view = page.slice(page.indexOf("function ThreadView("), page.indexOf("function ThreadRow("));
    const lists = view.slice(view.indexOf("const refreshLists = () => {"), view.indexOf("const markRead ="));
    for (const q of ["getThread", "listFolders", "listThreads", "searchThreads"]) expect(lists).toContain(`utils.mailbox.${q}.invalidate(`);
    expect(view).toContain('toast.success("Moved to trash"); refreshLists(); onDeleted();');
    expect(view).toContain('toast.success("Message moved"); refreshLists(); onMoved();');
  });
});

describe("on a phone", () => {
  // Drawn and measured at 375, 784 and 1040 px when it was made; this keeps the pieces in place.
  const page = readFileSync(join(__dirname, "../client/src/pages/usip/Mailbox.tsx"), "utf8").replace(/\r\n/g, "\n");
  const panel = page.slice(page.indexOf("export function MailboxPanel"));
  it("one column shows at a time: the folders, the list or the email", () => {
    expect(panel).toContain('cn("@container flex flex-col", className)');
    expect(panel).toContain('w-full @2xl:w-52 @2xl:flex",\n          showFolders ? "flex" : "hidden", selectedThreadId && "@2xl:hidden @5xl:flex")');
    expect(panel).toContain('w-full @2xl:w-80 @2xl:flex", showFolders || selectedThreadId ? "hidden" : "flex")');
    expect(panel).toContain('overflow-hidden @2xl:flex", selectedThreadId && !showFolders ? "flex" : "hidden")');
  });
  it("choosing a mailbox or a folder goes to its list", () => {
    const picks = panel.split("\n").filter((l) => /onClick=\{\(\) => \{ setSelected(View|Folder)\(/.test(l));
    expect(picks).toHaveLength(3);
    for (const l of picks) expect(l).toContain("setShowFolders(false)");
  });
  it("a button that is only an icon there has a name, and Back shows wherever the folders stepped aside", () => {
    const view = page.slice(page.indexOf("function ThreadView("), page.indexOf("export function MailboxPanel"));
    for (const n of ["Move", "Delete"]) expect(view).toContain(`aria-label="${n}"`);
    for (const n of ["Reply", "Reply all", "Forward"]) expect(view).toContain(`<AnswerButton label="${n}"`);
    expect(page).toContain("aria-label={says}");
    expect(view).toContain('onClick={onBack} className="@5xl:hidden shrink-0"');
  });
});
