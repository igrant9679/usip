/**
 * Which pages Elsie has already offered a walkthrough on, per account and per
 * browser.
 *
 * Owner, 2026-12-08: the "Elsie can walk you through this" card covered parts
 * of People, Home and Analytics, and came back on every page load. The memory
 * of what was offered lived in a React ref, so a reload (or the update bar's
 * Reload) forgot it and every page asked again. Kept here instead: each page
 * is offered once, ever, and after that its tour lives in Elsie's drawer (the
 * top-bar button) and the Help drawer.
 *
 * No dependencies and an injectable storage, so the tests run it as it is.
 * A browser that refuses storage (private mode, a full quota) simply forgets,
 * which is the old behaviour, never an error.
 */

type KeyValueStore = Pick<Storage, "getItem" | "setItem">;

const PREFIX = "velocity.elsie.offered.v1:";

/** At most this many page keys are remembered; there are far fewer pages. */
const MAX_KEYS = 200;

function storeOrNull(storage?: KeyValueStore | null): KeyValueStore | null {
  if (storage !== undefined) return storage;
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function tourOffersKey(userId: string | number): string {
  return `${PREFIX}${userId}`;
}

/** The page keys already offered to this account in this browser. */
export function loadOfferedPages(userId: string | number, storage?: KeyValueStore | null): Set<string> {
  const store = storeOrNull(storage);
  if (!store) return new Set();
  try {
    const raw = store.getItem(tourOffersKey(userId));
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((k): k is string => typeof k === "string" && k.length > 0));
  } catch {
    return new Set();
  }
}

/** Remember that this page was offered. Returns the updated set. */
export function markPageOffered(userId: string | number, pageKey: string, storage?: KeyValueStore | null): Set<string> {
  const pages = loadOfferedPages(userId, storage);
  if (!pageKey || pages.has(pageKey)) return pages;
  pages.add(pageKey);
  const store = storeOrNull(storage);
  if (store) {
    try {
      store.setItem(tourOffersKey(userId), JSON.stringify(Array.from(pages).slice(-MAX_KEYS)));
    } catch {
      /* storage refused: forgetting is the old behaviour, not an error */
    }
  }
  return pages;
}
