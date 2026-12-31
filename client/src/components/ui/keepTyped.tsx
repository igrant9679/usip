/**
 * A stray tap beside a box keeps the box, once something was typed in it.
 *
 * Found 2026-12-31 on the live site: a press outside any of eight boxes closed it, and in
 * five of them (New Event, New Snippet, New persona, Add Field, New deal) what had been typed
 * was gone. 66 boxes have text fields and none held on to them.
 *
 * Every dialog and side panel uses this through ui/dialog and ui/sheet. The first press
 * outside, or Esc, says that the text is still there; a second one closes the box. The X,
 * Cancel and Save are never asked about. Nothing typed, nothing asked.
 *
 * Fields inside `data-kept` wait for their person or record when the box closes
 * (lib/keptDrafts), so the notice doesn't say their text goes with it.
 */
import * as React from "react";
import { toast } from "sonner";

const TEXT_TYPES = new Set(["text", "email", "url", "tel", "number", "password", "date", "time", "datetime-local", "month", "week"]);
const SEARCH_WORDS = /^\s*(search|find|filter|look up|type to)\b/i;

type FieldLike = {
  tagName: string;
  isContentEditable?: boolean;
  getAttribute(name: string): string | null;
};

/** A field whose text a person would mind losing. A search box isn't one. */
export function isTypedField(el: FieldLike): boolean {
  const tag = el.tagName.toUpperCase();
  if (el.getAttribute("role") === "combobox" || el.getAttribute("cmdk-input") !== null) return false;
  if ([el.getAttribute("placeholder"), el.getAttribute("aria-label")].some((t) => t && SEARCH_WORDS.test(t))) return false;
  if (tag === "TEXTAREA") return true;
  if (tag === "INPUT") return TEXT_TYPES.has((el.getAttribute("type") ?? "text").toLowerCase());
  return el.isContentEditable === true;
}

type TextLike = { value?: unknown; textContent: string | null; isConnected: boolean };

const textOf = (el: TextLike) => (typeof el.value === "string" ? el.value : el.textContent ?? "");

/** Whether any field still on the screen holds text it didn't have when it was first entered. */
export function somethingTyped(first: Iterable<readonly [TextLike, string]>): boolean {
  for (const [el, was] of first) {
    if (!el.isConnected) continue;
    const now = textOf(el);
    if (now !== was && now.trim() !== "") return true;
  }
  return false;
}

/** How long the notice stands, and how soon after it a press is still the same double tap. */
export const NOTICE_MS = 6000;
const DOUBLE_TAP_MS = 600;

export type CloseAnswer = "ask" | "wait" | "close";

/** What a press outside does, given when the last one was answered with the notice. */
export function answerPress(askedAt: number | null, now: number): CloseAnswer {
  if (askedAt === null || now - askedAt > NOTICE_MS || now < askedAt) return "ask";
  return now - askedAt < DOUBLE_TAP_MS ? "wait" : "close";
}

const TOAST_ID = "keep-typed";

/** Takes the notice away with the box it is about. */
export function KeepTypedNotice() {
  React.useEffect(() => () => { toast.dismiss(TOAST_ID); }, []);
  return null;
}

/** What closing the box does to the text in it. */
export function closingWords(first: ReadonlyMap<TextLike & { closest(selector: string): unknown }, string>): string {
  const goes = [...first].filter(([el]) => !el.closest("[data-kept]"));
  return somethingTyped(goes)
    ? "Press outside the box again, or Esc, to close it without that text."
    : "Press outside the box again, or Esc, to close it. The text will wait for you.";
}

type Closing = { defaultPrevented: boolean; preventDefault(): void; detail?: unknown };

type Box = { left: number; right: number; top: number; bottom: number };

/** Whether a press landed on one of the notices in the corner. They lie outside every box, and may let a press through. */
export function pressedOn(at: { clientX: number; clientY: number }, boxes: readonly Box[]): boolean {
  return boxes.some((b) => at.clientX >= b.left && at.clientX <= b.right && at.clientY >= b.top && at.clientY <= b.bottom);
}

function onANotice(e: Closing): boolean {
  const press = (e.detail as { originalEvent?: { clientX?: number; clientY?: number } } | null | undefined)?.originalEvent;
  if (typeof press?.clientX !== "number" || typeof press.clientY !== "number") return false;
  return pressedOn({ clientX: press.clientX, clientY: press.clientY },
    [...document.querySelectorAll("[data-sonner-toast]")].map((t) => t.getBoundingClientRect()));
}

/** Handlers for an overlay's content: put the first two on it, and call `hold` where it would close by itself. */
export function useKeepTyped() {
  const first = React.useRef(new Map<HTMLElement, string>());
  const askedAt = React.useRef<number | null>(null);

  // Portals pass React events up to the box that opened them, so each box looks only at its own fields.
  const own = (e: React.SyntheticEvent<HTMLElement>) => {
    const el = e.target as HTMLElement;
    return e.currentTarget.contains(el) && isTypedField(el) ? el : null;
  };

  const onFocusCapture = (e: React.FocusEvent<HTMLElement>) => {
    const el = own(e);
    if (el && !first.current.has(el)) first.current.set(el, textOf(el));
  };
  // A field typed in without being entered first (a browser's autofill) had nothing to start from.
  const onInputCapture = (e: React.FormEvent<HTMLElement>) => {
    const el = own(e);
    if (el && !first.current.has(el)) first.current.set(el, "");
  };

  const hold = (e: Closing) => {
    if (e.defaultPrevented) return;
    // Pressing a notice (its Undo, or to read it) never closes the box behind it.
    if (onANotice(e)) { e.preventDefault(); return; }
    for (const el of first.current.keys()) if (!el.isConnected) first.current.delete(el);
    if (!somethingTyped(first.current)) return;
    const answer = answerPress(askedAt.current, Date.now());
    if (answer === "close") { askedAt.current = null; return; }
    e.preventDefault();
    if (answer === "wait") return;
    askedAt.current = Date.now();
    toast("What you typed is still here", {
      id: TOAST_ID,
      duration: NOTICE_MS,
      description: closingWords(first.current),
    });
  };

  return { onFocusCapture, onInputCapture, hold };
}
