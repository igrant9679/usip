/**
 * A stray tap beside a box doesn't throw away what was typed in it (2026-12-31).
 *
 * On the live site a press outside any of eight boxes closed it, and five of them forgot the
 * text. The rule lives in ui/keepTyped and every dialog and side panel uses it. The suite has
 * no browser, so the decisions are tested as functions and the wiring as source; the whole
 * path was pressed through in a browser before it shipped.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NOTICE_MS, answerPress, closingWords, isTypedField, pressedOn, somethingTyped } from "../client/src/components/ui/keepTyped";

const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const field = (tagName: string, attrs: Record<string, string> = {}, isContentEditable = false) =>
  ({ tagName, isContentEditable, getAttribute: (n: string) => attrs[n] ?? null });
const holding = (value: string, isConnected = true) => ({ value, textContent: null, isConnected });

describe("which fields count", () => {
  it.each([
    ["a plain input", field("INPUT")],
    ["an email address", field("INPUT", { type: "email" })],
    ["a number", field("INPUT", { type: "number" })],
    ["a date", field("INPUT", { type: "date" })],
    ["a long text", field("TEXTAREA", { placeholder: "Notes" })],
    ["the email editor", field("DIV", {}, true)],
  ])("%s does", (_n, el) => { expect(isTypedField(el)).toBe(true); });

  it.each([
    ["a tick box", field("INPUT", { type: "checkbox" })],
    ["a slider", field("INPUT", { type: "range" })],
    ["a file", field("INPUT", { type: "file" })],
    ["a search box", field("INPUT", { type: "search" })],
    ["a box that says Search", field("INPUT", { placeholder: "Search people…" })],
    ["a box labelled as a filter", field("INPUT", { "aria-label": "Filter by name" })],
    ["a picker", field("INPUT", { role: "combobox" })],
    ["the command box", field("INPUT", { "cmdk-input": "" })],
    ["a button", field("BUTTON")],
    ["ordinary text", field("DIV")],
  ])("%s doesn't", (_n, el) => { expect(isTypedField(el)).toBe(false); });

  it("a word that only starts like one of those still counts", () => {
    expect(isTypedField(field("INPUT", { placeholder: "Findings" }))).toBe(true);
  });
});

describe("whether something was typed", () => {
  it("new text counts, and so does changed text", () => {
    expect(somethingTyped([[holding("Example"), ""]])).toBe(true);
    expect(somethingTyped([[holding("Example two"), "Example"]])).toBe(true);
    expect(somethingTyped([[{ textContent: "Hello", isConnected: true }, ""]])).toBe(true);
  });
  it("an untouched field, one put back, one left empty and one no longer there don't", () => {
    expect(somethingTyped([])).toBe(false);
    expect(somethingTyped([[holding("Example"), "Example"]])).toBe(false);
    expect(somethingTyped([[holding("   "), ""]])).toBe(false);
    expect(somethingTyped([[holding("Example", false), ""]])).toBe(false);
  });
});

describe("what a press outside does", () => {
  const T = 1_000_000;
  it("asks first, takes a double tap as one press, and closes on the next", () => {
    expect(answerPress(null, T)).toBe("ask");
    expect(answerPress(T, T + 250)).toBe("wait");
    expect(answerPress(T, T + 1500)).toBe("close");
  });
  it("asks again once the notice has gone", () => {
    expect(answerPress(T, T + NOTICE_MS)).toBe("close");
    expect(answerPress(T, T + NOTICE_MS + 1)).toBe("ask");
  });
  it("a press on a notice in the corner isn't a press beside the box", () => {
    const notice = { left: 900, right: 1256, top: 684, bottom: 776 };
    expect(pressedOn({ clientX: 1100, clientY: 730 }, [notice])).toBe(true);
    expect(pressedOn({ clientX: 60, clientY: 700 }, [notice])).toBe(false);
    expect(pressedOn({ clientX: 1100, clientY: 730 }, [])).toBe(false);
  });
});

describe("every dialog and side panel uses it", () => {
  it.each([
    ["dialog", "<DialogPrimitive.Content", "</DialogPrimitive.Content>"],
    ["sheet", "<SheetPrimitive.Content", "</SheetPrimitive.Content>"],
  ])("ui/%s", (name, from, to) => {
    const src = read(`client/src/components/ui/${name}.tsx`);
    const at = src.indexOf(from);
    expect(at).toBeGreaterThan(-1);
    const box = src.slice(at, src.indexOf(to, at));
    expect(box).toContain("{...typed}");
    expect(box).toContain("onPointerDownOutside={(e) => { onPointerDownOutside?.(e); hold(e); }}");
    expect(box).toMatch(/onEscapeKeyDown=/);
    expect(box).toContain("<KeepTypedNotice />");
    // The caller's own handlers are taken out of props, or spreading props would drop these.
    const args = src.slice(src.lastIndexOf("function ", at), at);
    expect(args).toMatch(/onEscapeKeyDown,\n\s+onPointerDownOutside,\n\s+\.\.\.props/);
    expect(src.match(/\bhold\(e\)/g)).toHaveLength(2);
  });
});

describe("what closing the box does to the text", () => {
  const field = (value: string, kept: boolean) => ({ value, textContent: null, isConnected: true, closest: (s: string) => (kept && s === "[data-kept]" ? {} : null) });

  it("is said as it is: gone, or waiting", () => {
    expect(closingWords(new Map([[field("typed", false), ""]]))).toContain("without that text");
    expect(closingWords(new Map([[field("typed", true), ""]]))).toContain("will wait for you");
    // One that goes is enough to say so; one that wasn't touched is not.
    expect(closingWords(new Map([[field("typed", true), ""], [field("a prompt", false), ""]]))).toContain("without that text");
    expect(closingWords(new Map([[field("typed", true), ""], [field("as it was", false), "as it was"]]))).toContain("will wait for you");
  });

  it("each box whose text waits is marked", () => {
    const src = (p: string) => readFileSync(new URL(`../client/src/${p}`, import.meta.url), "utf8");
    expect(src("pages/usip/Mailbox.tsx")).toContain("<DialogContent data-kept ");
    expect(src("components/usip/SendEmailModal.tsx")).toMatch(/<div data-kept [^>]*>\s*<Input aria-label="Subject"/);
    expect(src("components/usip/EntityDetail.tsx")).toContain('<Textarea data-kept aria-label="New note"');
    expect(src("components/usip/DebriefPanel.tsx")).toContain("<Textarea data-kept aria-label={meetingId");
    expect(src("components/usip/detail/LinkedInActionsPanel.tsx").match(/<Textarea data-kept /g)).toHaveLength(2);
    const drawer = src("components/usip/RecordDrawer.tsx");
    expect(drawer.match(/<Input data-kept aria-label="Subject"/g)).toHaveLength(2);
    expect(drawer.match(/<div data-kept className="space-y-1.5">\s*<label[^>]*>Body</g)).toHaveLength(2);
  });
});
