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
import { isEmptyEmailBody } from "@shared/emailBody";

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
  if (kept.size === 0 && emails.size === 0) return;
  kept.clear();
  emails.clear();
  listenForReload();
  tell();
}

/**
 * An email that was closed without being sent (2026-12-31). The Mailbox's email
 * box covers the page, so looking something up meant closing it, and closing it
 * threw the email away. One is kept for each thread, and for each mailbox's new
 * email, with its attachments.
 */
export interface KeptEmail {
  to: string; cc: string; subject: string; body: string;
  attachments: Array<{ filename: string; contentType: string; content: string; size: number }>;
  /** What a forward still carries from the original. */
  forwarded: Array<{ filename: string; contentType: string; size: number; attachmentId: string }>;
  /** The AI's draft as it came, to tell the person's own words from it. */
  ai: string;
}
const emails = new Map<string, KeptEmail>();

export const keptEmail = (key: string): KeptEmail | undefined => emails.get(key);

/** Keep it, or with null let it go (sent, or discarded). */
export function keepEmail(key: string, email: KeptEmail | null) {
  if (email) emails.set(key, email); else if (!emails.delete(key)) return;
  listenForReload();
  tell();
}

const warnBeforeReload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
/** A kept email is on no screen, so the warning can't hang on one. */
function listenForReload() {
  if (typeof window === "undefined") return;
  window.removeEventListener("beforeunload", warnBeforeReload);
  if (emails.size > 0) window.addEventListener("beforeunload", warnBeforeReload);
}

/** Whether an unfinished email waits under this key. */
export function useHasKeptEmail(key: string): boolean {
  return useSyncExternalStore(watch, () => emails.has(key), () => false);
}

/**
 * The subject and body written in a lead's or contact's own email form, kept
 * under whom it is for. `key` names them: one record, or the leads ticked.
 */
export function useKeptLetter(key: string) {
  const [subject, setSubject] = useKeptDraft(`${key}:subject`);
  const [body, setRaw] = useKeptDraft(`${key}:body`);
  // An emptied rich editor still says "<p></p>".
  const setBody = useCallback((html: string) => {
    const blank = isEmptyEmailBody(html);
    setRaw(blank ? "" : html);
    if (blank) keepDraft(`${key}:ai`, "");
  }, [key, setRaw]);
  // Whether AI wrote it, for the sent email's record: true of this letter only, also after the form was closed.
  const byAi = useSyncExternalStore(watch, () => keptDraft(`${key}:ai`) !== "", () => false);
  const setByAi = useCallback(() => keepDraft(`${key}:ai`, "yes"), [key]);
  return { subject, setSubject, body, setBody, byAi, setByAi };
}

/** That letter went out, or was thrown away. */
export function dropLetter(key: string) {
  for (const part of ["subject", "body", "ai"]) keepDraft(`${key}:${part}`, "");
}

/** The leads ticked, whatever order they were ticked in. */
export const lettersToLeads = (ids: readonly number[]) => `leads:${[...ids].sort((a, b) => a - b).join(",")}`;

/** The browser asks before a reload or a closed tab takes away what is on the screen. */
export function useWarnBeforeReload(on: boolean) {
  useEffect(() => {
    if (!on) return;
    // Its own listener: one shared by several would go with the first to leave.
    const warn = (e: BeforeUnloadEvent) => warnBeforeReload(e);
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [on]);
}

const watch = (w: () => void) => { watchers.add(w); return () => { watchers.delete(w); }; };

/** `useState("")` for unfinished text, kept under `key` ("chat:…", "note:lead:7"). */
export function useKeptDraft(key: string): [string, (next: string | ((before: string) => string)) => void] {
  const text = useSyncExternalStore(watch, () => keptDraft(key), () => "");
  const set = useCallback((next: string | ((before: string) => string)) => keepDraft(key, typeof next === "function" ? next(keptDraft(key)) : next), [key]);
  useWarnBeforeReload(text.trim() !== "");
  return [text, set];
}
