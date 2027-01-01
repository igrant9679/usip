import { useCallback, useEffect } from "react";
import { useUnsavedChangesGuard } from "@/lib/leaveGuard";
import { useFormFrom } from "./useFormFrom";

/**
 * One form of a settings page (2027-01-01).
 *
 * A settings page is several forms that read one answer, and every save brings
 * that answer again. Saving the time zone put the nightly pipeline back to what
 * was stored, whatever had been changed in it; its Save was always on, so the
 * page didn't say; and leaving asked nothing.
 *
 * `stored` is what the server holds for this form alone, or null until it is
 * known. It fills the boxes nobody has touched (useFormFrom), and while one of
 * the others says something else, `dirty` turns Save on and leaving asks.
 * `record` is which one it is about, where the same page can show another.
 */
export function useSettingsForm<T extends object>(blank: T, stored: T | null, canEdit = true, record: string | number = "") {
  const f = useFormFrom(blank, record);
  const { fill, saved: sentIs } = f;
  // By content: the page makes the object anew on every render.
  const key = stored ? JSON.stringify(stored) : null;
  useEffect(() => { if (key !== null) fill(JSON.parse(key) as T); }, [key, fill]);
  const dirty = canEdit && key !== null && f.dirty;
  useUnsavedChangesGuard(dirty);
  /**
   * A save of `sent` landed. `as` is what it is stored as, where rounding or a
   * limit makes that something else than what was typed: when that is what was
   * stored before too, no new answer comes to put the box right.
   */
  const saved = useCallback((sent: T, as: T = sent) => { sentIs(sent); fill(as); }, [sentIs, fill]);
  return { ...f, saved, dirty };
}
