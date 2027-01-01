/** How a field on a public form or landing page is asked for: its keyboard, and what the browser may fill in. */
const KNOWN: Record<string, { type?: "email" | "tel"; autoComplete: string }> = {
  name: { autoComplete: "name" },
  fullname: { autoComplete: "name" },
  firstname: { autoComplete: "given-name" },
  lastname: { autoComplete: "family-name" },
  email: { type: "email", autoComplete: "email" },
  phone: { type: "tel", autoComplete: "tel" },
  company: { autoComplete: "organization" },
  organization: { autoComplete: "organization" },
  title: { autoComplete: "organization-title" },
  jobtitle: { autoComplete: "organization-title" },
  // Left as text: the browser refuses "example.org" in a web-address box.
  website: { autoComplete: "url" },
};

export function publicFieldProps(key: string): { type: string; autoComplete?: string } {
  const known: (typeof KNOWN)[string] | undefined = KNOWN[key.toLowerCase().replace(/[^a-z]/g, "")];
  return { type: known?.type ?? "text", ...(known?.autoComplete ? { autoComplete: known.autoComplete } : {}) };
}
