/**
 * Asking before unsaved edits are thrown away (2026-12-31).
 *
 * Some twenty places in the app know that something on them isn't saved, because
 * their Save button lights up, and one of them asked before letting go of it:
 * a campaign's Settings, and only for a link. A menu button, the command
 * palette, a shortcut or the browser's Back dropped the text without a word.
 *
 * A page calls `useUnsavedChangesGuard(dirty)`. While anything is held:
 *  - every move inside the app asks first. The router's own hook is
 *    `useGuardedLocation`, so links, buttons, the palette and shortcuts all
 *    come through here;
 *  - Back and Forward ask first;
 *  - closing or reloading the tab brings up the browser's own question;
 *  - a tab or a list on the page that swaps the editor for another asks
 *    through `askBeforeLeaving`, and so does switching workspace;
 *  - signing out asks, about text kept for later too (lib/keptDrafts).
 *
 * A move that stays on the same page (a filter or a tab written to the
 * address) and one that only tidies the address (`replace`) never ask.
 */
import { useEffect } from "react";
import { navigate, useBrowserLocation } from "wouter/use-browser-location";
/** What a link handed its page beside the address (`<Link state>`). Read only, so it passes no guard. */
export { useHistoryState } from "wouter/use-browser-location";
import { confirmAction } from "@/components/usip/Common";
import { anythingKept } from "@/lib/keptDrafts";

export const UNSAVED_MESSAGE = "What you changed here isn't saved yet. Leave without saving it?";

const held = new Map<symbol, string>();

/** What to ask before leaving, or null when nothing would be lost. */
export const unsavedMessage = (): string | null => [...held.values()].at(-1) ?? null;

/** Hold the page until the returned function is called. */
export function holdPage(message: string = UNSAVED_MESSAGE): () => void {
  const key = Symbol();
  held.set(key, message);
  return () => { held.delete(key); };
}

/** Let go of everything: the thing being edited was just deleted, so there is nothing left to save. */
export const dropUnsaved = () => held.clear();

/** Whether two addresses are the same page, whatever their query and hash. */
export const samePage = (a: string, b: string) => new URL(a, "http://x").pathname === new URL(b, "http://x").pathname;

/** Run `go` now, or once the person says the unsaved edits may go. */
export function askBeforeLeaving(go: () => void) {
  const message = unsavedMessage();
  if (!message) { go(); return; }
  confirmAction({ title: "Leave without saving?", description: message, confirmLabel: "Leave", cancelLabel: "Stay" }, go);
}

/** Signing out takes the unsaved edits, and whatever was started and is kept in this tab. */
export function askBeforeSigningOut(go: () => void) {
  const description = unsavedMessage() ? "What you changed here isn't saved yet. Signing out throws it away."
    : anythingKept() ? "A note, message or email you started isn't finished. Signing out throws it away."
    : null;
  if (!description) { go(); return; }
  confirmAction({ title: "Sign out anyway?", description, confirmLabel: "Sign out", cancelLabel: "Stay" }, () => { dropUnsaved(); go(); });
}

const guardedNavigate = (to: string | URL, options?: { replace?: boolean; state?: unknown }) => {
  const go = () => navigate(to, options as never);
  if (options?.replace || samePage(String(to), window.location.pathname)) go();
  else askBeforeLeaving(go);
};

/** The router's location hook: wouter's own, asking before a page with unsaved edits goes away. */
export function useGuardedLocation(options?: Parameters<typeof useBrowserLocation>[0]) {
  const [path] = useBrowserLocation(options);
  return [path, guardedNavigate] as ReturnType<typeof useBrowserLocation>;
}

/**
 * Back and Forward. The address has already changed when the browser says so:
 * put this page's address back on top, ask, and on a yes go back the one step
 * to where the person was heading. Listens in the capture phase, ahead of the
 * router, which therefore never sees the move that was held.
 */
export function installLeaveGuard(win: Window = window) {
  let here = win.location.href;
  let agreed = false;
  const noteAddress = () => { here = win.location.href; };
  const onPop = (e: Event) => {
    const message = unsavedMessage();
    if (agreed || !message || samePage(win.location.href, here)) {
      agreed = false;
      noteAddress();
      return;
    }
    e.stopImmediatePropagation();
    win.history.pushState(null, "", here);
    askBeforeLeaving(() => { agreed = true; win.history.back(); });
  };
  const onUnload = (e: BeforeUnloadEvent) => {
    if (!unsavedMessage()) return;
    e.preventDefault();
    e.returnValue = "";
  };
  win.addEventListener("popstate", onPop, true);
  // wouter announces every pushState and replaceState under these names.
  win.addEventListener("pushState", noteAddress);
  win.addEventListener("replaceState", noteAddress);
  win.addEventListener("beforeunload", onUnload);
}

/** Ask before this page's edits are left behind, for as long as `dirty` is true. */
export function useUnsavedChangesGuard(dirty: boolean, message: string = UNSAVED_MESSAGE) {
  useEffect(() => (dirty ? holdPage(message) : undefined), [dirty, message]);
}
