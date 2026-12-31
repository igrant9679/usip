/**
 * LinkedIn, WhatsApp and the like show a message as it is given (2026-12-31).
 *
 * The chat box and the campaign step editor were the email editor, so what was
 * handed over was its markup: a person could read "<p>Hello</p>". The boxes are
 * plain now, and the two calls that send turn any markup left in a saved step
 * into the words it stands for. The real calls run here; only fetch is replaced.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { chatText } from "../shared/emailBody";
import { sendLinkedInInvitation, sendMessage } from "./lib/unipile";
import { INVITE_NOTE_MAX, toInviteNote } from "./services/are/linkedinStep";

const read = (p: string) => readFileSync(join(__dirname, "..", p), "utf8").replace(/\r\n/g, "\n");
const HTML = "<p>Hello Ada,</p><p></p><p>Terms &amp; dates at <a href=\"https://example.com/t\">this page</a>.</p>";
const WORDS = "Hello Ada,\n\nTerms & dates at this page (https://example.com/t).";

let bodies: unknown[] = [];
beforeEach(() => {
  bodies = [];
  vi.stubEnv("UNIPILE_API_KEY", "test-only");
  vi.stubEnv("UNIPILE_DSN", "https://unipile.example.test:1234");
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    bodies.push(init.body);
    return new Response(JSON.stringify({ message_id: "m1", chat_id: "c1" }), { status: 200, headers: { "content-type": "application/json" } });
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("chatText", () => {
  it("markup becomes the words it stands for", () => expect(chatText(HTML)).toBe(WORDS));
  it("plain text is left alone, angle brackets and line breaks included", () => {
    for (const s of ["Hi Ada,\n\nIs revenue <5M or >5M?", "<your name here> asked", " spaced  out "]) expect(chatText(s)).toBe(s);
    expect([chatText(null), chatText(undefined), chatText("<p></p>")]).toEqual(["", "", ""]);
  });
});

describe("what is handed over", () => {
  it("a message in an open chat, and one that starts a chat", async () => {
    await sendMessage({ chatId: "c1", text: HTML });
    await sendMessage({ accountId: "a1", attendeesIds: ["ada"], text: HTML });
    await sendMessage({ chatId: "c1", text: "Is it <5?" });
    expect(bodies.map((b) => (b as FormData).get("text"))).toEqual([WORDS, WORDS, "Is it <5?"]);
  });

  it("the note on a connection request", async () => {
    await sendLinkedInInvitation({ accountId: "a1", providerId: "ada", message: "<p>Hello Ada</p>" });
    await sendLinkedInInvitation({ accountId: "a1", providerId: "ada" });
    expect(bodies.map((b) => JSON.parse(b as string).message)).toEqual(["Hello Ada", ""]);
  });

  it("markup doesn't use up the room in a note", () => {
    const words = "a word ".repeat(20).trim();
    expect(words.length).toBeLessThan(INVITE_NOTE_MAX);
    expect(toInviteNote(`<p class="${"x".repeat(200)}">${words}</p>`)).toBe(words);
  });

  it("a sequence keeps on record what it sent", () => {
    expect(read("server/sequenceEngine.ts")).toContain("isInvite ? toInviteNote(rendered, LINKEDIN_NOTE_MAX) : chatText(rendered);");
  });
});

describe("editing a LinkedIn step in a campaign", () => {
  const src = read("client/src/pages/usip/ARECampaignDetail.tsx");
  const box = src.slice(src.indexOf("<DialogTitle>Edit sequence step</DialogTitle>"), src.indexOf("/* ─── Logs tab"));

  it("opens the words in a plain box, with no subject", () => {
    expect(src).toContain("body: linkedin ? chatText(body) : body");
    expect(box).toContain('<Textarea aria-label="LinkedIn message"');
    expect(box).toMatch(/\{!editing\.linkedin && <div className="space-y-1\.5">\s*<Label className="text-xs">Subject<\/Label>/);
  });

  it("an email step keeps the email editor", () => {
    const plain = box.indexOf("{editing.linkedin ? (");
    expect(plain).toBeGreaterThan(-1);
    expect(box.slice(plain)).toMatch(/<Textarea[\s\S]*\) : \(\s*<RichTextEditor/);
  });
});
