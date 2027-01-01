/**
 * Text an AI writes while you watch (2027-01-01).
 *
 * Four screens read the stream by hand. A refusal was shown as code, a stream
 * that broke off looked finished, and what it broke off into was the email
 * template itself, the proposal's Replace button, or the reply being typed.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

vi.mock("../client/src/lib/activeWorkspace", () => ({ getActiveWorkspaceId: () => "2" }));
import { CUT_OFF, CutOff, readAiStream } from "../client/src/lib/aiStream";
import { NO_ANSWER, SERVER_BUSY } from "../client/src/lib/serverAnswer";
import { ownWriting } from "../shared/mailCompose";

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const enc = new TextEncoder();
const event = (e: unknown) => `data: ${JSON.stringify(e)}\n\n`;
const delta = (text: string) => event({ type: "delta", text });
const DONE = event({ type: "done", used: { team: 2 } });

/** What the server sends, in these pieces; then it ends, or the line breaks. */
function answers(pieces: (string | Uint8Array)[], breaks = false) {
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      for (const p of pieces) c.enqueue(typeof p === "string" ? enc.encode(p) : p);
      if (!breaks) c.close();
    },
    pull(c) { if (breaks) c.error(new TypeError("network error")); },
  });
  return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream; charset=utf-8" } });
}
const fetched = (r: () => Response | Promise<Response>) => vi.stubGlobal("fetch", vi.fn(async () => r()));
async function run(signal = new AbortController().signal) {
  const seen: string[] = [], events: string[] = [];
  try {
    const out = await readAiStream("/api/x/stream", { body: { a: 1 }, signal, onText: (t) => seen.push(t), onEvent: (e) => events.push(e.type) });
    return { seen, events, out, error: null as any };
  } catch (error) { return { seen, events, out: null, error: error as any }; }
}
afterEach(() => vi.unstubAllGlobals());

describe("reading the stream", () => {
  it("gives the text as it grows, a route's own events, and the whole at the end", async () => {
    fetched(() => answers([delta("Dear "), ": heartbeat\n\n", delta("Sam"), event({ type: "saved", briefId: 3 }), DONE]));
    const r = await run();
    expect(r.seen).toEqual(["Dear ", "Dear Sam"]);
    expect(r.events).toEqual(["saved"]);
    expect(r.out).toMatchObject({ text: "Dear Sam", end: { used: { team: 2 } } });
    const [path, init] = (fetch as any).mock.calls[0];
    expect(path).toBe("/api/x/stream");
    expect(init).toMatchObject({ method: "POST", credentials: "include", body: '{"a":1}', headers: { "x-workspace-id": "2" } });
  });
  it("puts a line and a letter back together when they arrive in two pieces", async () => {
    const bytes = enc.encode(delta("Café") + DONE);
    const at = bytes.indexOf(0xc3) + 1; // in the middle of the é
    fetched(() => answers([bytes.slice(0, at), bytes.slice(at)]));
    expect((await run()).out?.text).toBe("Café");
  });
});

describe("when it doesn't come whole", () => {
  it("ended without the server saying it was done", async () => {
    fetched(() => answers([delta("Half a sen")]));
    const r = await run();
    expect(r.error).toBeInstanceOf(CutOff);
    expect(r.error.message).toBe(CUT_OFF);
    expect(r.seen.at(-1)).toBe("Half a sen");
  });
  it("the line broke", async () => {
    fetched(() => answers([delta("Half")], true));
    expect((await run()).error).toBeInstanceOf(CutOff);
  });
  it("the server said why, before or after the first words", async () => {
    fetched(() => answers([event({ type: "error", error: "The month's AI budget is used up." })]));
    const none = await run();
    expect(none.error.message).toBe("The month's AI budget is used up.");
    expect(none.error).not.toBeInstanceOf(CutOff);
    fetched(() => answers([delta("Half"), event({ type: "error", error: "The provider stopped." })]));
    const some = await run();
    expect(some.error).toBeInstanceOf(CutOff);
    expect(some.error.message).toBe("The provider stopped.");
  });
  it("a refusal is read in its words, not as code; no answer says what to do", async () => {
    fetched(() => new Response(JSON.stringify({ error: "You're no longer a member of this workspace." }), { status: 403, headers: { "content-type": "application/json" } }));
    expect((await run()).error.message).toBe("You're no longer a member of this workspace.");
    fetched(() => new Response("<!DOCTYPE html><p>Bad gateway", { status: 502, headers: { "content-type": "text/html" } }));
    expect((await run()).error.message).toBe(SERVER_BUSY);
    fetched(() => { throw new TypeError("Failed to fetch"); });
    expect((await run()).error.message).toBe(NO_ANSWER);
  });
  it("stopped by the person is not a fault", async () => {
    const stop = new AbortController();
    const gone = Object.assign(new Error("aborted"), { name: "AbortError" });
    fetched(() => { stop.abort(); throw gone; });
    expect((await run(stop.signal)).error).toBe(gone);
    // Halfway too: the words so far are kept, and no fault is told.
    const half = new AbortController();
    fetched(() => new Response(new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(enc.encode(delta("Half"))); },
      pull(c) { half.abort(); c.error(gone); },
    }), { status: 200, headers: { "content-type": "text/event-stream" } }));
    const r = await run(half.signal);
    expect(r.seen).toEqual(["Half"]);
    expect(r.error).toBe(gone);
  });
});

describe("what each screen does with half a text", () => {
  const SCREENS = ["pages/usip/Mailbox", "pages/usip/EmailBuilder", "pages/usip/ProposalDetail", "components/usip/company/AccountBriefPanel"];
  it("all four read it through the one reader", () => {
    for (const s of SCREENS) {
      const src = read(`client/src/${s}.tsx`);
      expect(src, s).toContain("await readAiStream(");
      expect(src, s).not.toMatch(/getReader\(\)|text\/event-stream/);
    }
  });
  it("email builder: the block changes once the rewrite is whole, and the old text can come back", () => {
    const src = read("client/src/pages/usip/EmailBuilder.tsx");
    const fn = src.slice(src.indexOf("const rewriteBlock = async"), src.indexOf("const suggestSubjectsMutation"));
    expect(fn.match(/\bput\(/g)).toHaveLength(2); // the finished text, and the old one on request
    expect(fn.indexOf("put(text);")).toBeGreaterThan(fn.indexOf("await readAiStream("));
    expect(fn).toContain("onText: (soFar) => setRewriting({ blockId: block.id, soFar })");
    expect(fn).toContain('label: "Put the old text back", onClick: () => put(old)');
    expect(fn.indexOf("const old = String(latestDraft.current.blocks")).toBeLessThan(fn.indexOf("put(text);"));
    // Only the text: a colour changed meanwhile stays.
    expect(fn).toContain("{ ...b, props: { ...b.props, [field]: text } }");
    expect(src).toContain("useEffect(() => () => { rewriteAbortRef.current?.abort(); toast.dismiss(REWRITTEN); }, []);");
  });
  it("proposal: a cut draft says so, and one that never began leaves no empty Replace", () => {
    const src = read("client/src/pages/usip/ProposalDetail.tsx");
    expect(src).toContain("if (here()) { if (began) setCut(true); else { setPreview(before.preview); setUsed(before.used); setCut(before.cut); } }");
    expect(src).toContain('cut ? "This draft stopped before its end. Nothing changes until you choose."');
  });
  it("mailbox: what was typed stays until the draft has words, and can be put back", () => {
    const src = read("client/src/pages/usip/Mailbox.tsx");
    const fn = src.slice(src.indexOf("const streamAIDraft = async"), src.indexOf("  useEffect(() => {\n    // An AI draft would write over"));
    expect(fn).not.toContain('setBody("")');
    expect(fn).toContain("const written = body;");
    expect(fn).toContain('if (began && own) setMine({ body: written, by: "AI draft" });');
    expect(fn).toContain("if (err instanceof CutOff && began) setCutShort(true);");
    expect(src).toContain("{cutShort && !ownWriting(body, state.body, aiText.current) && (");
    // In the box itself: a notice would lie over Send.
    // A template brings a subject too, and the one it replaced comes back with the words.
    expect(src).toContain("onClick={() => { setBody(mine.body); if (mine.subject !== undefined) setSubject(mine.subject); setMine(null); }}>Put mine back</button>");
    expect(ownWriting("<p>My own words</p>", "", "An AI draft")).toBe(true);
    expect(ownWriting("<p>An AI draft</p>", "", "An AI draft")).toBe(false);
    expect(ownWriting("<p></p>", "", "")).toBe(false);
    expect(ownWriting("Signature", "<p>Signature</p>", "")).toBe(false);
  });
  it("company brief: one that wasn't saved says so", () => {
    const src = read("client/src/components/usip/company/AccountBriefPanel.tsx");
    expect(src).toContain("setUnsaved(true);");
    expect(src).toContain("{unsaved && !streaming && (");
  });
});
