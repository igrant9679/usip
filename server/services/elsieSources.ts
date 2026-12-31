/**
 * elsieSources.ts — what Elsie calls the prospect sources (owner 2026-11-25,
 * 2026-12-18: only the platform owner, and LSI Media's admins in LSI Media,
 * read a source's true name; everyone else reads "Source N").
 *
 * What she looks up carries the sources' ids (a campaign's prospectSources is
 * ["quickenrich", …]), and an id is the vendor's name. Her instructions said
 * not to name a vendor, but not which source is which, so she could only repeat
 * the id or guess a number. Now the prompt says what to call each one for the
 * person she is talking to, and what she wrote is read once more before it is
 * shown or kept, because a prompt is a request and this is a rule.
 */
import { forMembers, sourceNamesFor } from "./prospectPool";

type Viewer = { seesNames: boolean };

/** The line of the prompt that says what each source is called, for this user. */
export async function sourcesLine(viewer: Viewer): Promise<string> {
  let names: Array<{ slug: string; label: string }> = [];
  try { names = await sourceNamesFor(viewer); } catch { /* the rule below still holds */ }
  const list = names.map((n) => `${n.label} (id ${n.slug})`).join(", ");
  return viewer.seesNames
    ? `PROSPECT SOURCES: ${list}. This user may read these names.`
    : `PROSPECT SOURCES: ${list}. The ids are for tool calls only: each is a vendor's name, which this user may not be told. In everything the user reads, a title or a card included, say "Source N".`;
}

/**
 * Her words as this user may read them. `from` is what she worked from: when a
 * company there is called Apollo, a capitalised "Apollo" in her words is that
 * company and stays.
 */
export async function asElsieMaySay(text: string, from: string, viewer: Viewer): Promise<string> {
  if (viewer.seesNames || !text) return text;
  return forMembers(text, { aboutCompanies: /\bApollo\b/.test(from) });
}
