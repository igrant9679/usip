/**
 * Which product you are looking at (owner, 2027-01-01): one of them, or all.
 *
 * One choice, set by the switch in the top bar or by "What it sells" in a
 * list's filters, and obeyed by every page whose records can belong to a
 * product. It is the person's, apart for each workspace, and remembered in
 * this browser. Another tab keeps its own until it is opened again, as the
 * workspace choice does (lib/activeWorkspace).
 */
import { useSyncExternalStore } from "react";
import { useAuth } from "@/_core/hooks/useAuth";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useProductChoices } from "@/components/usip/ProductSelect";
import { loadPerUserPref, savePerUserPref } from "@/lib/perUserPref";

const chosen = new Map<string, number | null>();
const listeners = new Set<() => void>();
const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };

export function useProductView() {
  const { user } = useAuth();
  const { current } = useWorkspace();
  const products = useProductChoices();
  const pref = `product_ws${current?.id ?? ""}`;
  const key = `${user?.id ?? ""}/${pref}`;
  const kept = useSyncExternalStore(subscribe, () => {
    if (!chosen.has(key)) {
      const saved = current ? loadPerUserPref<unknown>(user?.id, pref) : null;
      // Not known yet who or where: read again when it is.
      if (!current || user?.id == null) return null;
      chosen.set(key, typeof saved === "number" ? saved : null);
    }
    return chosen.get(key) ?? null;
  }, () => null);
  // One deleted since hides nothing.
  const productId = products.loaded && !products.all.some((p) => p.id === kept) ? null : kept;
  return {
    products,
    productId,
    name: products.nameOf(productId),
    /** What something made now starts on: the one being looked at, unless it is archived. */
    startOn: products.all.some((p) => p.id === productId && p.active) ? productId : null,
    set: (id: number | null) => {
      chosen.set(key, id);
      savePerUserPref(user?.id, pref, id);
      listeners.forEach((f) => f());
    },
  };
}
