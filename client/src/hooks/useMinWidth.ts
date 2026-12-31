/**
 * Whether the window is at least this wide, the same way the stylesheet asks
 * (`xl:` is 1280). For what changes behaviour and not only looks.
 */
import { useSyncExternalStore } from "react";

export function useMinWidth(px: number): boolean {
  const query = `(min-width: ${px}px)`;
  const read = () => typeof window === "undefined" || window.matchMedia(query).matches;
  return useSyncExternalStore((changed) => {
    const list = window.matchMedia(query);
    list.addEventListener("change", changed);
    return () => list.removeEventListener("change", changed);
  }, read, read);
}
