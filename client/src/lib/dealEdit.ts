/**
 * What changed in the Edit deal box (2027-01-01). Only that is sent: a field
 * left alone keeps what a colleague wrote there in the meantime.
 */
export type DealEdited = { name: string; value: string | number | null; nextStep: string | null; ownerUserId: number | null; productId?: number | null };
export type DealPatch = { name?: string; value?: number; nextStep?: string | null; ownerUserId?: number; productId?: number | null };

/** The product chosen in a deal's box (DealProductField). Undefined: not asked, or not known yet. Null: nothing in particular. */
export function aboutIn(f: { get(name: string): FormDataEntryValue | null }): number | null | undefined {
  const said = String(f.get("productId") ?? "");
  return said === "none" ? null : Number(said) || undefined;
}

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
  const about = aboutIn(f);
  if (about !== undefined && about !== (deal.productId ?? null)) patch.productId = about;
  return patch;
}
