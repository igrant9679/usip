/**
 * useSourceNames — what this viewer calls each prospect source (owner
 * 2026-11-25): "Source N" and its description for every member, the
 * vendor's true name for the platform owner and, in LSI Media, for LSI
 * Media's admins (owner 2026-12-18; server/services/prospectPool
 * seesVendorNames). Every screen that names a
 * prospect source asks here (prospectSources.names), never a vendor label of
 * its own; the guard test server/sourceNamesGuard.test.ts holds that.
 *
 * Channels that are the member's own (LinkedIn, the internal CRM, news) and
 * Google Business keep their plain labels from @shared/areSources.
 */
import { trpc } from "@/lib/trpc";
import { ARE_SOURCES, toggledSources, type AreSourceId } from "@shared/areSources";
import { PROSPECT_DATABASE_SLUGS, isProspectDatabase } from "@shared/prospectSources";
import { anonymizeVendorText, type SourceName } from "@shared/sourceNames";

export type SourceNamer = {
  /** "Source N" (or the true name for a viewer who sees names); a channel's own label otherwise. */
  label: (slug: string) => string;
  description: (slug: string) => string;
  /** A sentence with every vendor name replaced by what this viewer may read. */
  text: (s: string) => string;
  /** This viewer reads the true names, so the cards for a source's own key may show. False until the names load. */
  seesNames: boolean;
  list: SourceName[];
};

const CHANNEL_LABEL: Record<string, string> = Object.fromEntries(ARE_SOURCES.map((s) => [s.id, s.label]));
const CHANNEL_DESCRIPTION: Record<string, string> = Object.fromEntries(ARE_SOURCES.map((s) => [s.id, s.description]));

/** The namer for a loaded (or not yet loaded) list. Pure, for tests and the hook alike. */
export function makeSourceNamer(data: { seesNames: boolean; sources: SourceName[] } | undefined): SourceNamer {
  const list = data?.sources ?? [];
  const bySlug = new Map(list.map((s) => [s.slug, s]));
  const seesNames = !!data?.seesNames;
  return {
    seesNames,
    list,
    label: (slug) => {
      if (!isProspectDatabase(slug)) return CHANNEL_LABEL[slug] ?? slug;
      // Until the names arrive, a prospect database is just "a source": never its vendor.
      return bySlug.get(slug)?.label ?? "Prospect source";
    },
    description: (slug) => {
      if (!isProspectDatabase(slug)) return CHANNEL_DESCRIPTION[slug] ?? "";
      return bySlug.get(slug)?.description ?? "";
    },
    text: (s) => {
      if (seesNames) return s;
      const vendors = list.length
        ? list.map((n) => ({ slug: n.slug, label: n.label }))
        : PROSPECT_DATABASE_SLUGS.map((slug) => ({ slug, label: "a prospect source" }));
      return anonymizeVendorText(s, vendors);
    },
  };
}

/**
 * The boxes that pick a campaign's sources, each under the name this viewer
 * reads. The shared list calls every prospect database "Prospect source", so a
 * screen that printed its labels showed four boxes nobody could tell apart, and
 * the wizard's review printed the ids, which are the vendors (2026-12-31).
 * Our own channels first, then the databases in the order of their numbers.
 */
export function sourceChoices(names: Pick<SourceNamer, "label" | "list">): Array<{ id: AreSourceId; label: string; description: string }> {
  const place = (id: string) => (isProspectDatabase(id) ? 1 + (names.list.find((n) => n.slug === id)?.number ?? 0) : 0);
  return ARE_SOURCES.map((s) => ({ id: s.id, label: names.label(s.id), description: s.description }))
    .sort((a, b) => place(a.id) - place(b.id));
}

/**
 * The boxes a campaign offers. A workspace on a plan finds people through one
 * prospect database at a time (prospectSourceChoice), so only that one is
 * offered: four boxes read as four searches, and three of them did nothing
 * (2027-01-01). `single` is that database, null for a workspace on no plan.
 */
export function offeredSources(names: Pick<SourceNamer, "label" | "description" | "list">, single: string | null): Array<{ id: string; label: string; description: string }> {
  const rows = sourceChoices(names);
  if (!single) return rows;
  const own = rows.filter((s) => !isProspectDatabase(s.id));
  return [...own, rows.find((s) => s.id === single) ?? { id: single, label: names.label(single), description: names.description(single) }];
}

/** Whether a box is ticked: the plan's one database stands for any database in the list, as the engine reads it. */
export function sourceTicked(list: readonly string[], id: string, single: string | null): boolean {
  return id === single ? list.some((s) => isProspectDatabase(s)) : list.includes(id);
}

/**
 * The list after a press on a box. Unticking the plan's one database takes
 * every database out. A plan may use one that a campaign's list can't name
 * (A-Leads and CluGTM are not in ARE_SOURCES); any database stands for it, so
 * the first one that can be stored is.
 */
export function toggledOffered(list: readonly string[], id: string, single: string | null): string[] {
  if (id !== single) return toggledSources(list, id);
  if (sourceTicked(list, id, single)) return list.filter((s) => !isProspectDatabase(s));
  const stored = ARE_SOURCES.some((s) => s.id === id) ? id : ARE_SOURCES.find((s) => isProspectDatabase(s.id))!.id;
  return [...list, stored];
}

/** Beside the boxes of a workspace on a plan. */
export const ONE_SOURCE_NOTE = "On your plan, new people come from one prospect source at a time. An admin can change which one under Settings → Data sources.";

/** The one prospect database this workspace's plan searches, or null (no plan, or not known yet). */
export function useSingleSource(enabled = true): string | null {
  const q = trpc.prospectSources.choices.useQuery(undefined, { enabled, retry: false, staleTime: 60_000 });
  return q.data?.onPlan ? q.data.current : null;
}

/**
 * The rows of the key-sharing panel this viewer may see: a prospect source's
 * key is listed by its vendor's name, so only a viewer who sees names gets
 * those rows; the AI, voice and verifier keys are listed for every admin.
 */
export function shareableKeysFor<T extends { kind: string }>(keys: readonly T[], seesNames: boolean): T[] {
  return keys.filter((k) => seesNames || !isProspectDatabase(k.kind));
}

export function useSourceNames(): SourceNamer {
  const q = trpc.prospectSources.names.useQuery(undefined, { staleTime: 5 * 60_000, retry: false });
  return makeSourceNamer(q.data);
}
