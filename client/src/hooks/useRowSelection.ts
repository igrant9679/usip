import { useMemo, useState } from "react";

/** Selection over the rows a list currently shows. Select-all means all of
 *  them (the list's own filter/search is the scope the user is looking at). */
export function useRowSelection(ids: number[]) {
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const idSet = useMemo(() => new Set(ids), [ids]);
  // Rows that fell out of the list (filter changed, row moved) leave the selection.
  const live = useMemo(() => new Set(Array.from(selected).filter((id) => idSet.has(id))), [selected, idSet]);
  const allSelected = ids.length > 0 && live.size === ids.length;
  return {
    selected: live,
    count: live.size,
    allSelected,
    isSelected: (id: number) => live.has(id),
    toggle: (id: number) => setSelected((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; }),
    toggleAll: () => setSelected(allSelected ? new Set() : new Set(ids)),
    clear: () => setSelected(new Set()),
  };
}
