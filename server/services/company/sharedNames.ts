/**
 * Organizations that share a name with another one in a different state, and
 * how to tell which is meant (owner, 2026-12-27).
 *
 * There is a Washington County in thirty states. Half the names the first real
 * county news search listed were like that, and people already in People at
 * four of them weren't recognized, because a company is written "Pine County,
 * Virginia" or "Pine County MD" there. So a county, parish, township or "City
 * of …" is known by its name AND its state.
 *
 * The state is read from what is written, never guessed: the name itself, then
 * the web address ("pinecountync.gov", "co.pine.va.us"). Read against every
 * county name in the owner's own People on 2026-12-27.
 */
import { canonicalText } from "@shared/canonicalText";
import { US_STATES, countryName, splitRegion, stateName } from "@shared/places";
import { normalizeCompanyName } from "./normalize";

/** Newspaper abbreviations that aren't the postal code, without their dots. */
const PRESS: Record<string, string> = {
  ala: "Alabama", ariz: "Arizona", ark: "Arkansas", calif: "California", colo: "Colorado", conn: "Connecticut", del: "Delaware", fla: "Florida",
  ill: "Illinois", ind: "Indiana", kan: "Kansas", mass: "Massachusetts", mich: "Michigan", minn: "Minnesota", miss: "Mississippi", mont: "Montana",
  neb: "Nebraska", nev: "Nevada", okla: "Oklahoma", ore: "Oregon", penn: "Pennsylvania", tenn: "Tennessee", tex: "Texas", wash: "Washington",
  wva: "West Virginia", wis: "Wisconsin", wyo: "Wyoming",
};

/** A US state by its name, postal code or newspaper abbreviation; null for anything else. */
export function usState(raw: unknown): string | null {
  const t = canonicalText(String(raw ?? "").replace(/\./g, ""));
  const named = PRESS[t] ?? stateName(t);
  return US_STATES.includes(named) ? named : null;
}

/** "Northern Virginia", "Upstate New York": some of a state, so nothing outside it. */
const PART_OF = /^(?:the )?(?:north(?:ern)?|south(?:ern)?|east(?:ern)?|west(?:ern)?|central|coastal|upstate|rural|state of|commonwealth of) (.+)$/i;

/**
 * The US states a list of places keeps to, in order, or null when it keeps to
 * none: no places, a whole country, or one that can't be placed ("Northeast",
 * "Springfield"), which may reach anywhere. "Austin, TX" is in Texas. The
 * country named beside states is the one they are in, not the rest of it too.
 */
export function onlyStates(places: readonly string[]): string[] | null {
  const states = new Set<string>();
  for (const raw of places) {
    const place = raw.replace(/\s+/g, " ").trim();
    if (!place) continue;
    const state = usState(place) ?? usState(splitRegion(place).state) ?? usState(/ ([A-Z]{2})$/.exec(place.replace(/\./g, ""))?.[1]) ?? usState(PART_OF.exec(place)?.[1]);
    if (state) states.add(state);
    else if (countryName(place.replace(/^the /i, "")) !== "United States") return null;
  }
  return states.size ? US_STATES.filter((s) => states.has(s)) : null;
}

const KIND = "(?:county|parish|borough|township)";
/** A place's name with whatever follows it: "pine county…", "county of pine…", "city of pine…". */
const SHARED = new RegExp(`^(?:(?:county|city|town|township|village|borough) of [^ ,]|[^ ,].*? ${KIND}(?: |$))`);
/** Words that name the government itself, not a different organization. */
const ITSELF = /^(.+?) (?:governments?|administration|communications|commission|commissioners|council|board of (?:county )?(?:commissioners|supervisors))$/;

/** "Port Washington", "New Virginia": the word before says the state is part of the name. */
const NAMED_AFTER = / (?:port|fort|new|old|north|south|east|west|upper|lower|lake|mount|point)$/;

/** Lowercase words, with a lone comma wherever the name is divided: "Pine County (N.C.)" is "pine county , nc". */
const words = (name: unknown): string => String(name ?? "").normalize("NFD").replace(/[\u0300-\u036f'’ʻ`.]/g, "")
  .split(/[,()|;]|\s[-–—]\s/).map(canonicalText).filter(Boolean).join(" , ").replace(/^the /, "");

/** Does another organization somewhere else plausibly carry this name? */
export const sharesItsName = (name: string | null | undefined): boolean => SHARED.test(words(name));

/** "Pine, Elm and Oak counties": several organizations in one breath, so nobody to write to. */
export const namesSeveral = (name: string | null | undefined): boolean => /\b(?:counties|cities|towns|townships|villages|boroughs|parishes)$/.test(words(name));

/**
 * One organization's name for comparing, and the state written in it.
 * "Pine County Government", "County of Pine" and "Pine County, N.C." are all
 * "pine county"; the last also says North Carolina. Only a shared name is
 * taken apart: "Bank of Virginia" is a name, not a bank in Virginia.
 */
export function orgName(name: string | null | undefined): { key: string; state: string | null } {
  let s = words(name);
  if (!SHARED.test(s)) return { key: normalizeCompanyName(name).replace(/^the /, "").replace(/ governments?$/, ""), state: null };
  const coded = /\b[A-Z]{2}\W*$/.test(String(name));
  let state: string | null = null;
  for (let before = ""; before !== s; ) {
    before = s;
    const w = s.split(" ");
    // Longest first: "west virginia" is not Virginia. A source can write it twice: "Pine County, Nc North Carolina".
    for (let n = Math.min(3, w.length - 2); n >= 1; n--) {
      const found = usState(w.slice(-n).join(" "));
      if (!found || (state && found !== state)) continue;
      const rest = w.slice(0, -n).join(" ");
      const place = rest.replace(/ ,$/, "");
      // "Town of Port Washington" is a name, and so far as anyone can tell "City of Hope in" is not Indiana.
      const apart = place !== rest || new RegExp(`(?:${KIND}|government)$`).test(place) || (w[w.length - 1]!.length === 2 ? coded || !!state : !NAMED_AFTER.test(place));
      if (apart && SHARED.test(place)) { state = found; s = place; break; }
    }
    // "Pine County Government - Human Resources" is the county.
    const itself = ITSELF.exec(s) ?? /^(.+?) government , .+$/.exec(s);
    if (itself && SHARED.test(itself[1]!)) s = itself[1]!;
  }
  const of = /^county of ([^,]+)$/.exec(s);
  return { key: normalizeCompanyName(of ? `${of[1]} county` : s), state };
}

/** "Pine County, N.C. officials say": the state printed right after a name in running text. */
export function stateAfterName(text: string, name: string): string | null {
  const at = name ? text.toLowerCase().indexOf(name.toLowerCase()) : -1;
  if (at < 0) return null;
  const next = /^\s*[,(]\s*([A-Za-z.]+(?: [A-Za-z.]+){0,2})/.exec(text.slice(at + name.length))?.[1]?.split(" ") ?? [];
  const shouting = text === text.toUpperCase();
  for (let n = next.length; n >= 1; n--) {
    const word = next.slice(0, n).join(" ");
    const found = usState(word);
    // "Pine County, in partnership with": a short form counts only as print sets it, "IN" or "Ind."
    if (found && (found.toLowerCase() === word.toLowerCase() || /[A-Za-z]\.$/.test(word) || (!shouting && /^[A-Z]{2}$/.test(word)))) return found;
  }
  return null;
}

/** The host of a web or email address. */
const hostOf = (address: string | null | undefined): string =>
  String(address ?? "").toLowerCase().trim().replace(/^[a-z]+:\/\//, "").replace(/^.*@/, "").replace(/[/?#:].*$/, "");

/**
 * Is this address the county government's own: "pinecounty.org",
 * "pinecountync.gov", "countyofpine.us", "co.pine.va.us"? Only what spells the
 * county out. "pineco.com" may be anybody, so "co" counts on a public address.
 */
export function isCountysOwnAddress(address: string | null | undefined, key: string): boolean {
  const name = /^(.+) county$/.exec(key)?.[1]?.replace(/ /g, "");
  if (!name) return false;
  const parts = hostOf(address).replace(/^www\./, "").split(".");
  if (parts.length === 4) return parts[0] === "co" && parts[1]!.replace(/-/g, "") === name && !!usState(parts[2]) && parts[3] === "us";
  if (parts.length !== 2) return false;
  const label = parts[0]!.replace(/-/g, "");
  if (label === `countyof${name}`) return true;
  const after = label.startsWith(name) ? /^(county|co)(gov|government|[a-z]{2})?$/.exec(label.slice(name.length)) : null;
  return !!after && (after[1] === "county" || /^(?:gov|us)$/.test(parts[1]!)) && (!after[2] || after[2].length > 2 || !!usState(after[2]));
}

/**
 * The state in a web address, for the organization with this key: a public
 * body's "….va.us", "….ca.gov" or "….maryland.gov", or its own name with the
 * code on the end. "pinopa.gov" ends in "pa" and is not in Pennsylvania, so
 * the name has to be there too, and something has to be left after it; and
 * "pineco.gov" may be short for Pine County, so it doesn't say Colorado.
 */
export function stateOfAddress(address: string | null | undefined, key: string): string | null {
  const host = hostOf(address);
  const body = /\.([a-z]{2})\.(?:us|gov)$/.exec(host)?.[1] ?? /(?:^|\.)([a-z]{4,})\.gov$/.exec(host)?.[1];
  const stated = body ? usState(body) : null;
  if (stated) return stated;
  const place = key.replace(/^(?:city|town|township|village|borough) of /, "").replace(new RegExp(` ${KIND}(?: .*)?$`), "");
  const name = place.replace(/ /g, "");
  const label = (host.split(".").slice(-2, -1)[0] ?? "").replace(/-/g, "").replace(/^(?:cityof|townof|countyof)/, "");
  if (name.length < 3 || name.startsWith(label)) return null;
  let code: string | undefined;
  const after = label.startsWith(name) ? label.slice(name.length) : "";
  const spelled = after.length > 3 ? US_STATES.find((s) => canonicalText(s).replace(/ /g, "") === after) : undefined;
  if (spelled) return spelled;
  if (after) code = /^(?:county|parish|city|co)?([a-z]{2})$/.exec(after)?.[1];
  // A public address can be shorter than the name: "pinenc.gov" or "pcnc.gov" for Pinewood County.
  else if (/\.(?:gov|us)$/.test(host) || label.endsWith("gov")) {
    const initials = place.split(" ").map((w) => w[0]).join("");
    code = label.length >= 6 && name.startsWith(label.slice(0, -2)) ? label.slice(-2) : new RegExp(`^${initials}co?([a-z]{2})(?:gov)?$`).exec(label)?.[1];
  }
  return !code || (code === "co" && !/(?:county|co)co$/.test(label)) ? null : usState(code);
}

/** Is this organization the one of that name in `state`? "unsure" when nothing on it says. */
export type StateMatch = "same" | "other" | "unsure";

/**
 * What a record says about its organization's state, strongest first: the name,
 * the web address, then its headquarters. A person's own home only ever agrees:
 * people work across a state line.
 */
export function stateMatch(
  state: string, key: string,
  rec: { names?: ReadonlyArray<string | null | undefined>; addresses?: ReadonlyArray<string | null | undefined>; headquarters?: string | null; home?: string | null },
): StateMatch {
  const said = (rec.names ?? []).map(orgName).find((o) => o.key === key && o.state)?.state
    ?? (rec.addresses ?? []).map((a) => stateOfAddress(a, key)).find(Boolean)
    ?? usState(rec.headquarters);
  if (said) return said === state ? "same" : "other";
  return usState(rec.home) === state ? "same" : "unsure";
}
