/**
 * Words cut off with "…" show in full when the pointer rests on them
 * (2027-01-01). A name, a job title or a place too long for its column ends in
 * an ellipsis; some had the full text as a tooltip and many did not, so there
 * was no way to read them without opening the record. One listener does it for
 * every page: what is cut off at that moment gets its text as the browser's own
 * tooltip, and loses it again when the pointer leaves, so a title never goes
 * stale or covers one a page set itself.
 */
type Box = Pick<HTMLElement, "scrollWidth" | "clientWidth" | "scrollHeight" | "clientHeight">;
type Look = { textOverflow: string; webkitLineClamp?: string };

/** Is this element's text cut, in one line or after its last allowed one? A pixel over is rounding. */
export function isCut(el: Box, look: Look): boolean {
  if (look.textOverflow === "ellipsis" && el.scrollWidth > el.clientWidth + 1) return true;
  const lines = look.webkitLineClamp;
  return !!lines && lines !== "none" && el.scrollHeight > el.clientHeight + 1;
}

/** Up from what the pointer is on, the cut-off element to give a tooltip; null when there is none, or something has its own. */
export function cutElement(from: Element | null, lookOf: (el: Element) => Look): HTMLElement | null {
  let el = from;
  for (let up = 0; el && up < 5; up++, el = el.parentElement) {
    if (el.closest("[title], [role=tooltip], input, textarea, select")) return null;
    if (isCut(el as HTMLElement, lookOf(el))) return (el.textContent ?? "").trim() ? (el as HTMLElement) : null;
  }
  return null;
}

/** Listens once for the whole app. Returns the function that stops it. */
export function showCutOffTitles(doc: Document = document): () => void {
  let given: HTMLElement | null = null;
  const take = () => { given?.removeAttribute("title"); given = null; };
  const over = (e: Event) => {
    const on = e.target instanceof Element ? e.target : null;
    if (given && on && given.contains(on)) return;
    take();
    const el = cutElement(on, (x) => getComputedStyle(x) as unknown as Look);
    if (!el) return;
    el.title = (el.textContent ?? "").replace(/\s+/g, " ").trim();
    given = el;
  };
  doc.addEventListener("mouseover", over, { passive: true });
  return () => { take(); doc.removeEventListener("mouseover", over); };
}
