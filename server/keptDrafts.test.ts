/**
 * Unfinished text stays with the person or record it was written for (2026-12-31).
 *
 * Inbox → Social held one reply for the whole panel, so text typed to one
 * person was ready to send in the next person's chat, and it left as an email
 * editor's markup ("<p>Hello</p>").
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { draftSent, forgetDrafts, keepDraft, keptDraft } from "../client/src/lib/keptDrafts";

const read = (p: string) => readFileSync(join(__dirname, "..", p), "utf8").replace(/\r\n/g, "\n");
/** The words of a source file that run: its comments mention what it no longer does. */
const code = (p: string) => read(p).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

beforeEach(() => forgetDrafts());
afterEach(() => vi.unstubAllGlobals());

describe("kept drafts", () => {
  it("each key has its own, and a cleared one is gone", () => {
    keepDraft("chat:a", "Hello Ada");
    expect(keptDraft("chat:b")).toBe("");
    keepDraft("chat:b", "Hello Pat");
    expect([keptDraft("chat:a"), keptDraft("chat:b")]).toEqual(["Hello Ada", "Hello Pat"]);
    keepDraft("chat:a", "");
    expect([keptDraft("chat:a"), keptDraft("chat:b")]).toEqual(["", "Hello Pat"]);
  });

  it("a send clears what was sent, wherever the person has gone since", () => {
    keepDraft("chat:a", "  Hello Ada ");
    keepDraft("chat:b", "Hello Pat");
    draftSent("chat:a", "Hello Ada");
    expect([keptDraft("chat:a"), keptDraft("chat:b")]).toEqual(["", "Hello Pat"]);
  });

  it("words typed after pressing Send are not cleared with it", () => {
    keepDraft("chat:a", "Hello Ada. One more thing");
    draftSent("chat:a", "Hello Ada.");
    expect(keptDraft("chat:a")).toBe("Hello Ada. One more thing");
  });

  it("signing out forgets them all", () => {
    keepDraft("note:lead:7", "Call back");
    forgetDrafts();
    expect(keptDraft("note:lead:7")).toBe("");
    const out = code("client/src/_core/hooks/useAuth.ts");
    expect(out.slice(out.indexOf("const logout = useCallback"))).toMatch(/finally \{\s*forgetDrafts\(\);/);
  });

  it("nothing is written to the browser's storage", () => {
    expect(code("client/src/lib/keptDrafts.ts")).not.toMatch(/localStorage|sessionStorage|indexedDB/);
  });
});

describe("the social chats", () => {
  const src = code("client/src/pages/usip/UnifiedInbox.tsx");
  const panel = src.slice(src.indexOf("export function SocialChatsPanel"));

  it("the reply belongs to the chat that is open", () => {
    expect(panel).toContain('useKeptDraft(`chat:${selectedChat?.id ?? ""}`)');
    expect(panel).not.toContain('useState("");\n  const [isSending');
  });

  it("a send clears the chat it went to, not the one on screen", () => {
    expect(panel).toContain("draftSent(`chat:${sent.chatId}`, sent.text);");
    expect(panel).not.toContain('setReplyText("")');
  });

  it("the message is plain text, sent with the button or Ctrl+Enter", () => {
    expect(src).not.toContain("RichTextEditor");
    const box = panel.slice(panel.indexOf("<Textarea"), panel.indexOf("/>", panel.indexOf("<Textarea")));
    expect(box).toContain("onChange={(e) => setReplyText(e.target.value)}");
    expect(box).toContain("onKeyDown={handleKeyDown}");
    // The server refuses a longer one.
    expect(box).toContain("maxLength={4000}");
    expect(read("server/routers/unipile.ts")).toContain("text: z.string().min(1).max(4000),");
  });

  it("the list marks a chat with an unfinished reply, except the one open", () => {
    expect(panel).toContain('draft={selectedChat?.id === chat.id ? "" : keptDraft(`chat:${chat.id}`)}');
  });
});

describe("notes, debriefs and written replies", () => {
  it("a note belongs to its record, and saving clears that record's", () => {
    const s = code("client/src/components/usip/EntityDetail.tsx");
    expect(s).toContain("useKeptDraft(`note:${entityType}:${entityId}`)");
    expect(s).toContain("draftSent(`note:${sent.entityType}:${sent.entityId}`, sent.body);");
  });

  it("what happened on a call belongs to its meeting or deal, and is cleared once saved", () => {
    const s = code("client/src/components/usip/DebriefPanel.tsx");
    expect(s).toContain('useKeptDraft(meetingId ? `debrief:meeting:${meetingId}` : `debrief:deal:${opportunityId ?? ""}`)');
    const save = s.slice(s.indexOf("trpc.debrief.save.useMutation"), s.indexOf("trpc.debrief.draftFollowUp"));
    expect(save).toContain('setText("");');
  });

  it("a drafted reply somebody changed is asked about, one left as it came is not", () => {
    expect(code("client/src/components/usip/ReplyComposer.tsx")).toContain("useUnsavedChangesGuard(body !== draft.body,");
    expect(code("client/src/pages/usip/InboxWorkspace.tsx")).toContain("askBeforeLeaving(() => setLocation(inboxUrl(t, v), { replace: true }))");
  });
});
