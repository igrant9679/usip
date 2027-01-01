/** What the customer boxes send (2027-01-01). */
import { storedToCalendarDate } from "@shared/calendarDate";

type Form = { get(name: string): FormDataEntryValue | null };
const day = (f: Form, name: string) => String(f.get(name) ?? "") || null;
const keeper = (f: Form) => Number(f.get("cmUserId") ?? "") || null;

export type Contract = { arr?: unknown; contractStart?: Date | string | null; contractEnd?: Date | string | null; cmUserId?: number | null };

export function newCustomerInput(f: Form) {
  return { accountId: Number(f.get("accountId") ?? "") || 0, arr: Number(f.get("arr") ?? 0) || 0, contractStart: day(f, "contractStart"), contractEnd: day(f, "contractEnd"), cmUserId: keeper(f) };
}

/** Only what was changed, so that somebody else's change in the meantime stays. */
export function contractPatch(f: Form, now: Contract) {
  const patch: { arr?: number; contractStart?: string | null; contractEnd?: string | null; cmUserId?: number | null } = {};
  const arr = Number(f.get("arr") ?? 0) || 0;
  if (arr !== Number(now.arr ?? 0)) patch.arr = arr;
  for (const k of ["contractStart", "contractEnd"] as const) {
    if (day(f, k) !== storedToCalendarDate(now[k])) patch[k] = day(f, k);
  }
  if (f.get("cmUserId") !== null && keeper(f) !== (now.cmUserId ?? null)) patch.cmUserId = keeper(f);
  return patch;
}
