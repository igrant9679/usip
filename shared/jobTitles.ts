/**
 * One rule for a job title written another way: "Finance Director" is also
 * "Director of Finance", "Director, Finance" and "Finance Director, North".
 *
 * Asked for by the owner for In the news on 2026-12-27 and for Source search
 * and campaigns on 2026-12-29. The campaign's own score needed it most: in
 * the owner's campaigns 473 people had been found and then screened out only
 * because their title was the other way round ("Director of IT" for "IT
 * Director"), and some 70 more over "VP" against "Vice President".
 */
const words = (s: string) => s.replace(/[^A-Za-z0-9& ]+/g, " ").replace(/\s+/g, " ").trim();
const norm = (s: string) => words(s).toLowerCase();

const ROLE = "(?:vice president|vp|director|manager|officer|head|lead|coordinator|administrator|supervisor|superintendent|specialist)";
/** The roles also written straight before what they are over: "Director, Finance", "VP Finance". */
const LEADS = "(?:vice president|vp|director|head)";
/** "Assistant County Manager", "Chief Administrative Officer": rank or place before the role, not what it is over. */
const RANK = /^(?:chief .+|(?:(?:county|city|town|state|district|regional|area|general|executive|managing|assistant|associate|deputy|senior|vice|chief|interim|acting|program|project|office) ?)+)$/i;

const OVER_ROLE = new RegExp(`^(.+) (${ROLE})$`, "i");
const ROLE_OF_OVER = new RegExp(`^(${ROLE}) of (.+)$`, "i");
const LEAD_OVER = new RegExp(`^(${LEADS}) (?!of )(.+)$`, "i");
const IS_LEAD = new RegExp(`^${LEADS}$`, "i");

/** [role, what it is over], or null for a title that is not written that way. */
function partsOf(title: string): [string, string] | null {
  const t = words(title);
  const over = OVER_ROLE.exec(t);
  if (over) return RANK.test(over[1]!) ? null : [over[2]!, over[1]!];
  const of = ROLE_OF_OVER.exec(t) ?? LEAD_OVER.exec(t);
  return of ? [of[1]!, of[2]!] : null;
}

/**
 * The titles as typed, first and in their order, then the same roles written
 * the other ways, in the capitals they were typed in. "Manager, X" is left
 * out: read on the owner's 2,123 titles, all it found was "Project Manager -
 * Communications".
 */
export function titleWordings(titles: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of titles) {
    if (!norm(raw) || out.includes(raw)) continue;
    out.push(raw);
    seen.add(norm(raw));
  }
  const add = (t: string) => {
    if (seen.has(norm(t))) return;
    seen.add(norm(t));
    out.push(t);
  };
  for (const raw of out.slice()) {
    const parts = partsOf(raw);
    if (!parts) continue;
    const [role, over] = parts;
    const roles = /^vp$/i.test(role) ? [role, "Vice President"] : /^vice president$/i.test(role) ? [role, "VP"] : [role];
    for (const r of roles) {
      add(`${r} of ${over}`);
      if (IS_LEAD.test(r)) add(`${r} ${over}`);
      add(`${over} ${r}`);
    }
  }
  return out;
}

/** titleWordings, plus "Director, Finance", for a search that reads commas too. */
export function titleSpellings(titles: readonly string[]): string[] {
  const all = titleWordings(titles);
  const out = all.slice();
  for (const t of all) {
    const m = LEAD_OVER.exec(t);
    if (m && !out.includes(`${m[1]}, ${m[2]}`)) out.push(`${m[1]}, ${m[2]}`);
  }
  return out;
}

/** The length of the longest of `titles` found in `title` (word-bounded), or 0. */
export function titleMatchLength(title: string, titles: string[]): number {
  const t = ` ${norm(title)} `;
  let best = 0;
  for (const raw of titles) {
    const x = norm(raw);
    if (x.length < 3) continue;
    if (t.includes(` ${x} `) && x.length > best) best = x.length;
  }
  return best;
}
