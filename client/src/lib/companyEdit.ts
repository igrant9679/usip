/**
 * What the company box sends (2027-01-01): a new company whole, and of an
 * edited one only what was changed, so a field nobody touched can't undo what
 * somebody else saved meanwhile. A cleared field is saved as cleared.
 */
export type CompanyEdited = {
  name: string; domain?: string | null; industry?: string | null; employeeCount?: number | null; companyPhone?: string | null;
  linkedinCompanyUrl?: string | null; hqCity?: string | null; hqState?: string | null; hqCountry?: string | null;
  description?: string | null; ownerUserId?: number | null;
};
type Form = { get(name: string): FormDataEntryValue | null };

const TEXTS = ["domain", "industry", "companyPhone", "linkedinCompanyUrl", "hqCity", "hqState", "hqCountry", "description"] as const;
const typed = (f: Form, name: string) => { const v = f.get(name); return v === null ? undefined : String(v).trim(); };

export function newCompanyInput(f: Form) {
  const out: { name: string } & Partial<Record<(typeof TEXTS)[number], string>> = { name: typed(f, "name") ?? "" };
  for (const k of TEXTS) { const v = typed(f, k); if (v) out[k] = v; }
  return out;
}

export function companyEditPatch(f: Form, company: CompanyEdited) {
  const patch: { name?: string; employeeCount?: number | null; ownerUserId?: number } & Partial<Record<(typeof TEXTS)[number], string | null>> = {};
  const name = typed(f, "name");
  if (name && name !== company.name.trim()) patch.name = name;
  for (const k of TEXTS) {
    const v = typed(f, k);
    if (v !== undefined && v !== (company[k] ?? "").trim()) patch[k] = v || null;
  }
  const count = typed(f, "employeeCount");
  if (count !== undefined && count !== String(company.employeeCount ?? "")) patch.employeeCount = count === "" ? null : Math.round(Number(count));
  const owner = Number(typed(f, "ownerUserId") || 0);
  if (owner > 0 && owner !== company.ownerUserId) patch.ownerUserId = owner;
  return patch;
}
