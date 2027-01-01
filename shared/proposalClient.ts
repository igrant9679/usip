/**
 * How a proposal calls its client (2027-01-01). The abbreviation was filled in
 * with the client's own name, so the page, the list and the email said
 * "Elm Trust (Elm Trust)". One that says nothing new is left out.
 */
export function clientAbbr(p: { clientName?: string | null; orgAbbr?: string | null }): string {
  const abbr = (p.orgAbbr ?? "").trim(), name = (p.clientName ?? "").trim();
  // It was cut off at 32 characters.
  return abbr && !(name.toLowerCase() === abbr.toLowerCase() || (abbr.length > 28 && name.toLowerCase().startsWith(abbr.toLowerCase()))) ? abbr : "";
}

/** "Elm Trust (ET)", or the name alone. */
export function clientLabel(p: { clientName?: string | null; orgAbbr?: string | null }): string {
  const abbr = clientAbbr(p);
  return `${(p.clientName ?? "").trim()}${abbr ? ` (${abbr})` : ""}`;
}
