/**
 * One spelling of a state and a country, for rules that compare them
 * (sweep 2026-12-12). Lead Routing and territory rules compared raw text
 * against `accounts.region`, so "Texas" matched neither "TX" nor
 * "Texas, United States", and the headquarters fields the Companies page shows
 * were never read at all.
 *
 * Anything not in these lists compares as typed, ignoring case: a country that
 * isn't named here still matches itself.
 */
const US: Record<string, string> = {
  al: "Alabama", ak: "Alaska", az: "Arizona", ar: "Arkansas", ca: "California", co: "Colorado", ct: "Connecticut", de: "Delaware",
  fl: "Florida", ga: "Georgia", hi: "Hawaii", id: "Idaho", il: "Illinois", in: "Indiana", ia: "Iowa", ks: "Kansas", ky: "Kentucky",
  la: "Louisiana", me: "Maine", md: "Maryland", ma: "Massachusetts", mi: "Michigan", mn: "Minnesota", ms: "Mississippi", mo: "Missouri",
  mt: "Montana", ne: "Nebraska", nv: "Nevada", nh: "New Hampshire", nj: "New Jersey", nm: "New Mexico", ny: "New York",
  nc: "North Carolina", nd: "North Dakota", oh: "Ohio", ok: "Oklahoma", or: "Oregon", pa: "Pennsylvania", ri: "Rhode Island",
  sc: "South Carolina", sd: "South Dakota", tn: "Tennessee", tx: "Texas", ut: "Utah", vt: "Vermont", va: "Virginia", wa: "Washington",
  wv: "West Virginia", wi: "Wisconsin", wy: "Wyoming", dc: "District of Columbia",
};
/** Every state's name, in order, with the District of Columbia. */
export const US_STATES: readonly string[] = Object.values(US).sort();
const CANADA: Record<string, string> = {
  on: "Ontario", qc: "Quebec", bc: "British Columbia", ab: "Alberta", mb: "Manitoba", sk: "Saskatchewan", ns: "Nova Scotia",
  nb: "New Brunswick", nl: "Newfoundland and Labrador", pe: "Prince Edward Island",
};
const COUNTRIES: Record<string, string> = {
  "united states": "United States", "united states of america": "United States", usa: "United States", us: "United States", america: "United States",
  "united kingdom": "United Kingdom", uk: "United Kingdom", gb: "United Kingdom", "great britain": "United Kingdom", england: "United Kingdom",
  canada: "Canada", ca: "Canada", australia: "Australia", au: "Australia", ireland: "Ireland", ie: "Ireland", "new zealand": "New Zealand", nz: "New Zealand",
  germany: "Germany", de: "Germany", france: "France", fr: "France", netherlands: "Netherlands", nl: "Netherlands", spain: "Spain", es: "Spain",
  italy: "Italy", it: "Italy", sweden: "Sweden", se: "Sweden", norway: "Norway", no: "Norway", denmark: "Denmark", dk: "Denmark",
  switzerland: "Switzerland", ch: "Switzerland", belgium: "Belgium", be: "Belgium", india: "India", in: "India", singapore: "Singapore", sg: "Singapore",
};

const tidy = (v: string | null | undefined) => (v ?? "").trim().replace(/\s+/g, " ");
const bare = (v: string) => v.toLowerCase().replace(/\./g, "");

/** A state or province this file knows, by name or code, with its country. */
function knownState(v: string): { state: string; country: string } | null {
  const k = bare(v);
  const named = (list: Record<string, string>) => list[k] ?? Object.values(list).find((n) => n.toLowerCase() === k);
  const us = named(US);
  if (us) return { state: us, country: "United States" };
  const ca = named(CANADA);
  return ca ? { state: ca, country: "Canada" } : null;
}
const knownCountry = (v: string): string | null => COUNTRIES[bare(v)] ?? null;

/** "TX" and "texas" are both "Texas"; anything unknown is itself. */
export const stateName = (v: string | null | undefined): string => { const t = tidy(v); return knownState(t)?.state ?? t; };
/** "US" and "usa" are both "United States"; anything unknown is itself. */
export const countryName = (v: string | null | undefined): string => { const t = tidy(v); return knownCountry(t) ?? t; };

export const sameState = (a: string | null | undefined, b: string | null | undefined) => stateName(a).toLowerCase() === stateName(b).toLowerCase();
export const sameCountry = (a: string | null | undefined, b: string | null | undefined) => countryName(a).toLowerCase() === countryName(b).toLowerCase();

export type CompanyPlace = { state: string | null; country: string | null };

/**
 * A free-text region ("Texas, United States", "TX, US", "Austin, TX", "Texas")
 * as a state and a country. The last part is the country when it names one, and
 * the part before it the state. A single part is whichever it names; one that
 * names neither is offered as both, as `region` always was.
 */
export function splitRegion(region: string | null | undefined): CompanyPlace {
  const parts = tidy(region).split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return { state: null, country: null };
  const last = parts[parts.length - 1]!;
  if (parts.length === 1) {
    const state = knownState(last);
    // "CA", "IN" and "DE" are states and countries both: on their own, the US state.
    if (state) return state;
    const country = knownCountry(last);
    return country ? { state: null, country } : { state: last, country: last };
  }
  const before = parts[parts.length - 2]!;
  const beforeState = knownState(before);
  const country = knownCountry(last);
  if (country && (beforeState?.country === country || !knownState(last))) return { state: stateName(before), country };
  const state = knownState(last);
  if (state) return state; // "Austin, TX"
  return { state: stateName(before), country: last };
}

/** Where a company is: its headquarters as the app shows them, else its region. */
export function companyPlace(c: { hqState?: string | null; hqCountry?: string | null; region?: string | null }): CompanyPlace {
  const region = splitRegion(c.region);
  const state = tidy(c.hqState) ? stateName(c.hqState) : region.state;
  const country = tidy(c.hqCountry) ? countryName(c.hqCountry)
    : (tidy(c.hqState) ? knownState(tidy(c.hqState))?.country : undefined) ?? region.country;
  return { state, country };
}
