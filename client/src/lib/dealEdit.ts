/**
 * What changed in the Edit deal box (2027-01-01). Only that is sent: a field
 * left alone keeps what a colleague wrote there in the meantime.
 */
export type DealEdited = { name: string; value: string | number | null; nextStep: string | null; ownerUserId: number | null };
export type DealPatch = { name?: string; value?: number; nextStep?: string | null; ownerUserId?: number };

export function dealEditPatch(f: { get(name: string): FormDataEntryValue | null }, deal: DealEdited): DealPatch {
  const said = (k: string) => { const v = f.get(k); return v === null ? null : String(v).trim(); };
  const patch: DealPatch = {};
  const name = said("name");
  if (name && name !== deal.name.trim()) patch.name = name;
  // Not in the box where the deal's lines add up to it. Emptied, it isn't known.
  const value = said("value");
  if (value !== null && Number(value) !== Number(deal.value ?? 0)) patch.value = Number(value);
  const nextStep = said("nextStep");
  if (nextStep !== null && nextStep !== (deal.nextStep ?? "").trim()) patch.nextStep = nextStep || null;
  const owner = Number(said("ownerUserId") ?? 0);
  if (owner > 0 && owner !== deal.ownerUserId) patch.ownerUserId = owner;
  return patch;
}
