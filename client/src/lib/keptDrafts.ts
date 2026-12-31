/**
 * Unfinished text stays with the person or record it was written for (2026-12-31).
 *
 * Inbox → Social kept one reply for the whole panel: text typed to one person
 * was still in the box, ready to send, when another person's chat was opened.
 * A note half written on a record was gone after a look at another tab, and
 * could turn up on the next record. Each now keeps its own: leave, come back,
 * and it is where you left it; open somebody else, and the box is empty.
 *
 * Kept in this browser tab's memory only: nothing is stored, a reload clears
 * it (the browser asks first), and so does signing out.
 */
import { useCallback, useEffect, useSyncExternalStore } from "react";

const kept = new Map<string, string>();
const watchers = new Set<() => void>();
const tell = () => { for (const w of watchers) w(); };

/** What is unfinished under this key, or "". */
export const keptDraft = (key: string): string => kept.get(key) ?? "";

export function keepDraft(key: string, text: string) {
  if (keptDraft(key) === text) return;
  if (text) kept.set(key, text); else kept.delete(key);
  tell();
}

/** It went out: clear it, unless the person has typed on since pressing Send. */
export function draftSent(key: string, sent: string) {
  if (keptDraft(key).trim() === sent.trim()) keepDraft(key, "");
}

/** Signing out leaves nothing behind for whoever signs in next. */
export function forgetDrafts() {
  if (kept.size === 0) return;
  kept.clear();
  tell();
}

const watch = (w: () => void) => { watchers.add(w); return () => { watchers.delete(w); }; };

/** `useState("")` for unfinished text, kept under `key` ("chat:…", "note:lead:7"). */
export function useKeptDraft(key: string): [string, (next: string | ((before: string) => string)) => void] {
  const text = useSyncExternalStore(watch, () => keptDraft(key), () => "");
  const set = useCallback((next: string | ((before: string) => string)) => keepDraft(key, typeof next === "function" ? next(keptDraft(key)) : next), [key]);
  const some = text.trim() !== "";
  useEffect(() => {
    if (!some) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [some]);
  return [text, set];
}
