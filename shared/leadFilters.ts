/**
 * The Leads table's filter (layout step 5, owner 2026-12-06: "proceed with
 * step 5"). Leads moved onto the list template People uses, which puts the
 * filters in a column on the left; these are the values that column offers
 * and the rule that turns what is ticked into the server's filter. The
 * server (services/leadSearch) and the page both read this file, so a value
 * the page offers is one the server accepts.
 */

export const LEAD_STATUSES = ["new", "working", "qualified", "unqualified", "converted"] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

/** A–D, and NONE for a lead nobody has scored yet. */
export const LEAD_GRADES = ["A", "B", "C", "D", "none"] as const;
export type LeadGradeFilter = (typeof LEAD_GRADES)[number];

/** In a grade or source set: the lead has none recorded. */
export const NONE = "none";

export type LeadFilter = {
  search?: string;
  statuses?: LeadStatus[];
  grades?: LeadGradeFilter[];
  sources?: string[];
};

const isStatus = (v: string): v is LeadStatus => (LEAD_STATUSES as readonly string[]).includes(v);
const isGrade = (v: string): v is LeadGradeFilter => (LEAD_GRADES as readonly string[]).includes(v);

/**
 * What is ticked, as the server's filter: empty sets are left out, and a
 * status or grade the server does not know (an old or hand-typed address)
 * is dropped rather than refused.
 */
export function leadFilterFrom(search: string, statuses: Iterable<string>, grades: Iterable<string>, sources: Iterable<string>): LeadFilter {
  const st = Array.from(statuses).filter(isStatus);
  const gr = Array.from(grades).filter(isGrade);
  const so = Array.from(sources).map((s) => s.trim()).filter(Boolean).slice(0, 50);
  return {
    search: search.trim() || undefined,
    statuses: st.length ? st : undefined,
    grades: gr.length ? gr : undefined,
    sources: so.length ? so : undefined,
  };
}

/** How many filters are on, for "Clear all (n)" and the Filters button. */
export function leadFilterCount(f: LeadFilter): number {
  return (f.search ? 1 : 0) + (f.statuses?.length ?? 0) + (f.grades?.length ?? 0) + (f.sources?.length ?? 0);
}

export const LEAD_STATUS_LABEL: Record<LeadStatus, string> = {
  new: "New", working: "Working", qualified: "Qualified", unqualified: "Unqualified", converted: "Converted",
};
export const leadGradeLabel = (g: string) => (g === NONE ? "Not scored" : `Grade ${g}`);
/** A lead's source in words; one a person typed stays as they typed it. */
export function leadSourceLabel(s: string): string {
  if (s === NONE) return "No source";
  if (s === "webform") return "Website form";
  if (s === "booking_link") return "Booking page";
  const [, kind, slug] = /^(landing|chat):(.+)$/.exec(s) ?? [];
  return kind ? `${kind === "chat" ? "Website chat" : "Landing page"}: ${slug}` : s;
}
/** They came by themself: a form, a page, a chat or a booking, not a list or an import. */
export const cameToUs = (source: string | null | undefined): boolean => /^(webform|booking_link|landing:.+|chat:.+)$/.test(source ?? "");
