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

import { draftSent, dropLetter, forgetDrafts, keepDraft, keptDraft, lettersToLeads, logKey } from "../client/src/lib/keptDrafts";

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

  it("is written down only for a reload of this tab, and taken out again (draftsOverReload.test.ts)", () => {
    const lib = code("client/src/lib/keptDrafts.ts");
    // Never where another tab, or tomorrow's visitor, could read it.
    expect(lib).not.toMatch(/localStorage|indexedDB|document\.cookie/);
    const between = (a: string, b: string) => { const i = lib.indexOf(a), j = lib.indexOf(b, i); expect(i, a).toBeGreaterThan(-1); expect(j, b).toBeGreaterThan(i); return lib.slice(i, j); };
    const carry = between("function carry(", "function readCarried("), read = between("function readCarried(", "export function carryDraftsOverReloads(");
    expect(lib.split("sessionStorage").length).toBe(carry.split("sessionStorage").length + read.split("sessionStorage").length - 1);
    expect(read.indexOf("removeItem(CARRIED)")).toBeGreaterThan(-1);
    expect(read.indexOf("removeItem(CARRIED)")).toBeLessThan(read.indexOf("JSON.parse"));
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

describe("an email to leads or a contact, and a LinkedIn message", () => {
  const leads = code("client/src/components/usip/SendEmailModal.tsx"), drawer = code("client/src/components/usip/RecordDrawer.tsx"), linkedin = code("client/src/components/usip/detail/LinkedInActionsPanel.tsx");

  it("belongs to the leads ticked, in whatever order", () => {
    expect(lettersToLeads([30, 4, 200])).toBe(lettersToLeads([200, 30, 4]));
    expect(new Set([lettersToLeads([4]), lettersToLeads([4, 30]), lettersToLeads([43, 0]), lettersToLeads([])]).size).toBe(4);
    expect(leads).toContain("useKeptLetter(lettersToLeads(leadIds))");
    expect(leads).not.toMatch(/\[subject, setSubject\] = useState/);
  });

  it("is gone whole once it is sent, and nobody else's goes with it", () => {
    for (const part of ["subject", "body", "ai"]) { keepDraft(`leads:4:${part}`, "x"); keepDraft(`leads:5:${part}`, "y"); }
    dropLetter("leads:4");
    expect(["subject", "body", "ai"].map((p) => keptDraft(`leads:4:${p}`) + keptDraft(`leads:5:${p}`))).toEqual(["y", "y", "y"]);
    const send = leads.slice(leads.indexOf("trpc.leads.sendAdHocEmailBulk.useMutation"), leads.indexOf("function sendAll()"));
    // Not when nothing went out: that returns first.
    expect(send).toMatch(/if \(r\.sent === 0\) \{[^}]*return; \}[\s\S]*dropLetter\(lettersToLeads\(sent\.leadIds\)\);/);
    expect(drawer.split("onSent={() => { dropLetter(letter); setEmailSent(true); refresh(); }}")).toHaveLength(3);
  });

  it("the drawer keeps it on its record, and its tab says so", () => {
    expect(drawer).toContain('const letter = `letter:${relatedType}:${relatedId ?? ""}`;');
    expect(drawer).toContain('label: emailSubject.trim() || emailBody ? "Send Email (draft)" : "Send Email"');
  });

  it("is marked AI-written when that letter was, not when the last one was", () => {
    expect(leads).toContain("aiGenerated: byAi }");
    expect(drawer.split("aiGenerated: byAi }")).toHaveLength(3);
    expect(leads + drawer).not.toMatch(/aiGenerated: \w+\.isSuccess/);
  });

  it("a LinkedIn note and message stay with their person", () => {
    expect(linkedin).toContain("const who = `${relatedType}:${relatedId}`;");
    for (const k of ["linkedin-note", "linkedin-message"]) {
      expect(linkedin).toContain(`useKeptDraft(\`${k}:\${who}\`)`);
      expect(linkedin).toContain(`draftSent(\`${k}:\${who}\`, sent.`);
    }
  });
});

describe("a call or meeting being logged", () => {
  const drawer = code("client/src/components/usip/RecordDrawer.tsx"), page = code("client/src/components/usip/EntityDetail.tsx");

  it("is the record's own, and a call's notes never land in a meeting", () => {
    expect(new Set([logKey("call", "lead", 7), logKey("call", "lead", 77), logKey("call", "contact", 7), logKey("meeting", "lead", 7), logKey("call", "lead", null)]).size).toBe(5);
    // Fields are found by "key:", so lead 7's can't take lead 77's along.
    expect(`${logKey("call", "lead", 77)}:notes`.startsWith(`${logKey("call", "lead", 7)}:`)).toBe(false);
  });

  it("keeps every field of both forms, in the drawer and on the page alike", () => {
    const form = (tab: string) => drawer.slice(drawer.indexOf(`{tab === "${tab}" && (`), drawer.indexOf("</form>", drawer.indexOf(`{tab === "${tab}" && (`)));
    const pageForm = page.slice(page.indexOf("function CallLogForm("), page.indexOf("</form>", page.indexOf("function CallLogForm(")));
    const fields = (s: string) => [...s.matchAll(/<(?:input|select|textarea|Textarea|Input)\b/g)].length;
    const names = (s: string) => [...s.matchAll(/field\("(\w+)"/g)].map((m) => m[1]);
    expect(names(form("call"))).toEqual(["disposition", "durationSec", "outcome", "notes"]);
    expect(names(form("meeting"))).toEqual(["subject", "attendees", "agenda", "notes"]);
    expect(names(pageForm)).toEqual(["disposition", "minutes", "outcome", "notes"]);
    for (const f of [form("call"), form("meeting"), pageForm]) {
      expect(fields(f)).toBe(names(f).length);
      expect(f).toContain("<form data-kept ");
      // What is sent is read back under the names it was kept by.
      for (const n of names(f)) expect(f, n).toMatch(new RegExp(`(?:fd\\.get|text)\\("${n}"\\)`));
    }
    expect(page).toContain('useKeptFields(logKey("call", entityType, entityId))');
    expect(drawer).toContain('useKeptFields(logKey("call", relatedType, relatedId))');
    expect(drawer).toContain('useKeptFields(logKey("meeting", relatedType, relatedId))');
  });

  it("is gone once it was logged, and only then", () => {
    expect(drawer).toContain("logCall.useMutation({ onSuccess: () => { callForm.drop();");
    expect(drawer).toContain("logMeeting.useMutation({ onSuccess: () => { meetingForm.drop();");
    expect(page).toContain("logCall.useMutation({ onSuccess: () => { callForm.drop();");
    expect((drawer.match(/Form\.drop\(\)/g) ?? []).length + (page.match(/Form\.drop\(\)/g) ?? []).length).toBe(3);
  });

  it("says so where it waits", () => {
    for (const s of ['callForm.filled ? "Log call (draft)" : "Log call"', 'meetingForm.filled ? "Log meeting (draft)" : "Log meeting"']) expect(drawer).toContain(s);
    expect(page).toContain('callForm.filled ? "Log call (draft)" : "Log call"');
  });
});

describe("the LinkedIn page", () => {
  const page = code("client/src/pages/usip/Social.tsx");

  it("a post waits until it is published", () => {
    expect(page).toContain("useKeptDraft(postKey)");
    expect(page).toContain("onSuccess: (_r, sent) => { draftSent(postKey, sent.text);");
    // In its own workspace: another one has other LinkedIn accounts.
    expect(page).toContain('const postKey = `linkedin-post:${useWorkspace().current?.id ?? ""}`;');
  });

  it("a comment belongs to its own post, also when another one is being written as it goes out", () => {
    expect(page).toContain("useKeptDraft(`linkedin-comment:${commentFor ?? \"\"}`)");
    expect(page).toContain("draftSent(`linkedin-comment:${sent.socialId}`, sent.text);");
    expect(page).toContain("setCommentFor((open) => (open === sent.socialId ? null : open));");
    expect(page).toContain("onClick={() => setCommentFor(String(sid))}");
  });
});
