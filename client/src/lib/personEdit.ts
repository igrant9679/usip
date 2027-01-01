/**
 * What the "Edit person" box sends (2027-01-01): only what was changed, so a
 * field nobody touched can't undo what somebody else saved meanwhile. A
 * cleared field is saved as cleared.
 */
type Name = "firstName" | "lastName" | "title" | "company" | "companyDomain" | "industry" | "email" | "phone" | "linkedinUrl" | "city" | "state" | "country" | "timezone";
export const PERSON_FIELDS: ReadonlyArray<{ name: Name; label: string; type?: string; placeholder?: string }> = [
  { name: "firstName", label: "First name" },
  { name: "lastName", label: "Last name" },
  { name: "title", label: "Job title" },
  { name: "company", label: "Company" },
  { name: "companyDomain", label: "Company website", placeholder: "example.org" },
  { name: "industry", label: "Industry" },
  // No type "email": the browser would hold back every other correction to
  // somebody whose stored address is odd. The server checks a new one.
  { name: "email", label: "Email" },
  { name: "phone", label: "Phone", type: "tel" },
  { name: "linkedinUrl", label: "LinkedIn profile", placeholder: "linkedin.com/in/…" },
  { name: "city", label: "City" },
  { name: "state", label: "State or region" },
  { name: "country", label: "Country" },
  { name: "timezone", label: "Time zone", placeholder: "America/Chicago" },
];

export type PersonEdited = Partial<Record<Name, string | null>>;

export function personEditPatch(f: { get(name: string): FormDataEntryValue | null }, person: PersonEdited): Partial<Record<Name, string>> {
  const out: Partial<Record<Name, string>> = {};
  for (const { name } of PERSON_FIELDS) {
    const v = f.get(name);
    if (v === null) continue;
    const now = String(v).trim();
    if (now !== (person[name] ?? "").trim()) out[name] = now;
  }
  return out;
}
