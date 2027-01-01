/**
 * An email closed without being sent waits to be finished (2026-12-31).
 *
 * The Mailbox's email box covers the page, so looking something up meant
 * closing it, and that threw the email away. What a person wrote is kept, one
 * for each thread and mailbox; an AI draft nobody touched isn't.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { emailChanged, emailKey } from "../shared/mailCompose";
import { plainTextToHtml } from "../shared/emailBody";
import { forgetDrafts, keepDraft, keepEmail, keptEmail, type KeptEmail } from "../client/src/lib/keptDrafts";

const page = readFileSync(join(__dirname, "../client/src/pages/usip/Mailbox.tsx"), "utf8").replace(/\r\n/g, "\n");
const email = (over: Partial<KeptEmail> = {}): KeptEmail => ({ to: "ada@example.com", cc: "", subject: "Re: Dates", body: "<p>Hello</p>", attachments: [], forwarded: [], ai: "", ...over });

beforeEach(() => forgetDrafts());

describe("which email a box is", () => {
  const reply = { mode: "reply" as const, accountId: 4, threadId: "t1" };
  it("a thread's reply, reply to all and forward, and each mailbox's new email, are kept apart", () => {
    const keys = [
      emailKey(reply), emailKey({ ...reply, all: true }), emailKey({ ...reply, threadId: "t2" }), emailKey({ ...reply, accountId: 5 }),
      emailKey({ mode: "forward", accountId: 4, threadId: "t1", originalMessage: { messageId: "m1" } }),
      emailKey({ mode: "new", accountId: 4 }), emailKey({ mode: "new", accountId: 5 }),
    ];
    expect(new Set(keys).size).toBe(keys.length);
  });
  it("a reply goes on after a new email arrives in its thread", () => {
    expect(emailKey({ ...reply, inReplyTo: "m1" })).toBe(emailKey({ ...reply, inReplyTo: "m2" }));
  });
});

describe("whether closing would lose something", () => {
  const start = { to: "ada@example.com", cc: "", subject: "Re: Dates", body: "" };
  const now = (over = {}) => ({ ...start, attachments: 0, dropped: 0, ...over });
  const AI = "Hello Ada,\n\nTuesday & Thursday work.\nBest";
  it("nothing written, nothing kept", () => {
    expect(emailChanged(now(), start, "")).toBe(false);
    expect(emailChanged(now({ body: "<p></p>" }), start, "")).toBe(false);
  });
  it("an AI draft as it came isn't the person's, in either of its forms", () => {
    expect(emailChanged(now({ body: AI }), start, AI)).toBe(false);
    expect(emailChanged(now({ body: plainTextToHtml(AI) }), start, AI)).toBe(false);
  });
  it("one word changed in it is", () => expect(emailChanged(now({ body: plainTextToHtml(AI.replace("Tuesday", "Monday")) }), start, AI)).toBe(true));
  it("so is every other part of the email", () => {
    for (const over of [{ to: "pat@example.com" }, { cc: "pat@example.com" }, { subject: "Dates" }, { attachments: 1 }, { dropped: 1 }, { body: "Hi" }])
      expect(emailChanged(now(over), start, AI), JSON.stringify(over)).toBe(true);
  });
});

describe("the store", () => {
  it("keeps an email whole, lets go of it, and forgets all on signing out", () => {
    const file = { filename: "a.pdf", contentType: "application/pdf", content: "QQ==", size: 1 };
    keepEmail("reply:4:t1", email({ attachments: [file] }));
    keepEmail("new:4", email());
    expect(keptEmail("reply:4:t1")?.attachments).toEqual([file]);
    keepEmail("reply:4:t1", null);
    expect([keptEmail("reply:4:t1"), keptEmail("new:4")]).toEqual([undefined, email()]);
    forgetDrafts();
    expect(keptEmail("new:4")).toBeUndefined();
  });

  it("the browser warns before a reload for as long as one waits", () => {
    const on: string[] = [];
    vi.stubGlobal("window", { addEventListener: (t: string) => on.push(t), removeEventListener: (t: string) => { const i = on.indexOf(t); if (i >= 0) on.splice(i, 1); } });
    try {
      keepEmail("new:4", email()); keepEmail("new:5", email());
      expect(on).toEqual(["beforeunload"]);
      keepEmail("new:4", null);
      expect(on).toEqual(["beforeunload"]);
      keepEmail("new:5", null);
      expect(on).toEqual([]);
      keepDraft("chat:a", "Hi"); keepEmail("new:4", email()); forgetDrafts();
      expect(on).toEqual([]);
    } finally { vi.unstubAllGlobals(); }
  });
});

describe("the Mailbox's email box", () => {
  const box = page.slice(page.indexOf("function ComposeDialog("), page.indexOf("// ─── Attachment Badge"));

  it("starts from what was kept, and lets no AI draft write over it", () => {
    for (const p of ["to", "subject", "body", "cc"]) expect(box).toContain(`useState(kept?.${p} ?? state.${p})`);
    expect(box).toContain('useState<KeptEmail["attachments"]>(kept?.attachments ?? [])');
    expect(box).toMatch(/useEffect\(\(\) => \{\s*\/\/[^\n]*\n\s*if \(kept\) \{ toast\.dismiss\(KEPT_NOTICE\); return; \}\s*if \(state\.mode === "reply"/);
  });

  it("keeps it however the box goes, unless it was sent or discarded", () => {
    expect(box).toContain("const keep = () => { if (!done.current) keepEmail(key, unfinished.current); };");
    expect(box).toContain('const closed = keepAtReload(keep);\n    return () => { closed(); keep(); };\n  }, [key]);');
    expect(box).toContain("const finish = (sent = false) => { done.current = true; keepEmail(key, null); if (sent) onSent?.(); onClose(); };");
    // Both ways of sending, and nothing else that closes the box behind its back.
    expect(box.match(/finish\(true\); \},/g)).toHaveLength(2);
    expect(box).toContain("<Dialog open onOpenChange={close}>");
    expect(box).not.toContain("onClick={onClose}");
  });

  it("discarding can be undone", () => {
    expect(box).toMatch(/const was = unfinished\.current;\s*finish\(\);\s*toast\("Email discarded", \{ id: KEPT_NOTICE, action: \{ label: "Undo", onClick: \(\) => keepEmail\(key, was\) \} \}\);/);
  });

  it("the buttons that open it say one is waiting", () => {
    expect(page.match(/<AnswerButton label="/g)).toHaveLength(3);
    expect(page.match(/newWaits \? CONTINUE_LABEL\.new :/g)).toHaveLength(3);
  });

  it("says which mailbox it goes out from", () => expect(box).toMatch(/>From<\/span>\s*<span[^>]*>\{account\.email\}<\/span>/));
});
