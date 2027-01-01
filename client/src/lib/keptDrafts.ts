/**
 * Unfinished text stays with the person or record it was written for (2026-12-31).
 *
 * Inbox → Social kept one reply for the whole panel: text typed to one person
 * was still in the box, ready to send, when another person's chat was opened.
 * A note half written on a record was gone after a look at another tab, and
 * could turn up on the next record. Each now keeps its own: leave, come back,
 * and it is where you left it; open somebody else, and the box is empty.
 *
 * Kept in this browser tab's memory only: closing the tab clears it (the
 * browser asks first), and so do signing out and signing in. A reload carries it
 * over (see "Over a reload" below).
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

/** Whether anything started and unfinished is kept, on whatever record. */
export const anythingKept = (): boolean => emails.size > 0 || [...kept.values()].some((text) => text.trim() !== "");

/** Signing out leaves nothing behind for whoever signs in next. */
export function forgetDrafts() {
  readCarried();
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
  /** The mailbox it leaves from, where there was a choice. */
  from?: number;
}
const emails = new Map<string, KeptEmail>();

export const keptEmail = (key: string): KeptEmail | undefined => emails.get(key);

/** Keep it, or with null let it go (sent, or discarded). */
export function keepEmail(key: string, email: KeptEmail | null) {
  if (email) emails.set(key, email); else if (!emails.delete(key)) return;
  listenForReload();
  tell();
}

/** Not when Velocity itself reloads and everything comes along: then there is nothing to ask. */
const warnBeforeReload = (e: BeforeUnloadEvent) => { if (!carriedByUs) { e.preventDefault(); e.returnValue = ""; } };
/** A kept email is on no screen, so the warning can't hang on one. */
function listenForReload() {
  if (typeof window === "undefined") return;
  window.removeEventListener("beforeunload", warnBeforeReload);
  if (emails.size > 0) window.addEventListener("beforeunload", warnBeforeReload);
}

/**
 * Over a reload (2026-12-31). After an update the next page opened can be a file
 * that is gone, and lib/lazyChunk reloads the tab to get the new version: every
 * draft kept here went with it. What is kept is now written to this tab's session
 * storage as the page goes, and taken out again the moment the new one starts.
 * Only a reload gets it back: a sign-in, or a session that ended, is a new page
 * load, so nothing is left for whoever comes next.
 */
const CARRIED = "usip_kept_over_reload";
const CARRIED_FOR_MS = 2 * 60_000;
let carriedByUs = false;

/** A box that keeps its text as it closes doesn't close at a reload, so it is asked for it. Returns the undo. */
const stillOpen = new Set<() => void>();
export function keepAtReload(keep: () => void): () => void {
  stillOpen.add(keep);
  return () => { stillOpen.delete(keep); };
}

/** Write it down. False when it didn't all fit (large attachments) or can't be stored. */
function carry(now: number = Date.now()): boolean {
  for (const keep of stillOpen) keep();
  const write = (some: Array<[string, KeptEmail]>) => sessionStorage.setItem(CARRIED, JSON.stringify({ at: now, kept: [...kept], emails: some }));
  try {
    sessionStorage.removeItem(CARRIED);
    if (kept.size === 0 && emails.size === 0) return true;
    try { write([...emails]); return true; } catch { /* too large: the rest still comes along */ }
    write([...emails].filter(([, e]) => e.attachments.length === 0));
  } catch { /* storage is blocked */ }
  return false;
}

/** Take out what the page before this one wrote, and leave nothing behind. */
function readCarried(): { at: number; kept: Array<[string, string]>; emails: Array<[string, KeptEmail]> } | null {
  try {
    const raw = sessionStorage.getItem(CARRIED);
    if (raw === null) return null;
    sessionStorage.removeItem(CARRIED);
    return JSON.parse(raw);
  } catch { return null; }
}

/** Once, before the app is drawn (main.tsx). `how` is the browser's word for how this page was opened. */
export function carryDraftsOverReloads(
  how: string | undefined = (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type,
  now: number = Date.now(),
) {
  const was = readCarried();
  if (was && how === "reload" && now - was.at < CARRIED_FOR_MS) {
    for (const [key, text] of was.kept) kept.set(key, text);
    for (const [key, email] of was.emails) emails.set(key, email);
    listenForReload();
  }
  window.addEventListener("pagehide", () => { carry(); });
}

/** Velocity's own reload, for a new version: drafts come along, and the browser asks only where they can't. */
export function reloadKeepingDrafts() {
  carriedByUs = carry();
  // Somebody can still say no, to a question about something else on the page.
  setTimeout(() => { carriedByUs = false; }, 3000);
  window.location.reload();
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

/**
 * The fields of a form somebody fills in while talking, such as a call's notes,
 * kept under `key`: `{...field("notes")}` on each, `drop()` once it is saved.
 * The form can go off the screen (another tab, a closed drawer) at any moment.
 */
export function useKeptFields(key: string) {
  const prefix = `${key}:`;
  const filled = useSyncExternalStore(watch, () => [...kept.keys()].some((k) => k.startsWith(prefix)), () => false);
  useWarnBeforeReload(filled);
  const field = (name: string, start = "") => ({
    name,
    defaultValue: keptDraft(prefix + name) || start,
    onChange: (e: { currentTarget: { value: string } }) => keepDraft(prefix + name, e.currentTarget.value === start ? "" : e.currentTarget.value),
  });
  const drop = () => { for (const k of [...kept.keys()]) if (k.startsWith(prefix)) keepDraft(k, ""); };
  return { filled, field, drop };
}

/** A call or meeting being logged on a record, the same in its drawer and on its page. */
export const logKey = (what: "call" | "meeting", type: string, id: number | null | undefined) => `log-${what}:${type}:${id ?? ""}`;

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
