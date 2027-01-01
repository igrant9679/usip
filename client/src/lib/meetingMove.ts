/** An instant → the browser-local value a datetime-local input shows. */
export function toLocalInput(at: string | Date): string {
  const d = new Date(at);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** What moving a meeting told the other person, which depends on the calendar. */
export function movedSaid(calendar: string, who: string): string {
  return calendar === "done" ? `The calendar sent ${who} the new time.`
    : calendar === "gone" ? `The invite had been removed from the calendar, so nothing was sent: tell ${who} yourself.`
    : `It wasn't on a calendar, so nothing was sent: tell ${who} yourself.`;
}
