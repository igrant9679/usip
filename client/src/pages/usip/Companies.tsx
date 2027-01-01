/**
 * Companies (/v2/companies) — Apollo-style company/account discovery + management.
 *
 * Server-side search via `companies.search` (filters + sort + pagination +
 * per-row contact counts + logos). The left rail carries only FUNCTIONAL
 * filters (search, industry, location, has-contacts, score rating, employees,
 * revenue) — no fake locked filters. Rows show a CompanyAvatar (logo → favicon →
 * initials), links, linked-contact count, employees, Velocity score and
 * industry; clicking a company opens its full profile. Companies here include
 * those auto-created/linked from uploaded prospects.
 */
import { useEffect, useMemo, useState } from "react";
import { useLocation } from "wouter";
import { Shell, useAccentColor } from "@/components/usip/Shell";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuSeparator, DropdownMenuRadioGroup, DropdownMenuRadioItem,
} from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { CompanyAvatar } from "@/components/usip/company/CompanyAvatar";
import {
  Search, Upload, Building2, Globe, Link2, Users, Briefcase,
  MapPin, ArrowUpDown, Plus, RefreshCw, GitMerge, ListPlus, Sparkles, Gauge, Telescope, Archive, Loader2,
} from "lucide-react";
import { confirmAction } from "@/components/usip/Common";
import { isAdminRole } from "@shared/roleRank";
import { companySourceLabel, isResearchSource } from "@shared/researchSource";
import { useClearOnChange } from "@/hooks/useClearOnChange";
import { pressable } from "@/lib/pressable";
import {
  BulkBar, CheckRow, ChoiceRows, FacetList, FilterGroup, FilterRail, LIST_BODY, LIST_ROW, LIST_SECTION, LIST_TH,
  ListEmpty, ListError, ListHead, ListLoading, ListPage, ListPageHeader, ListPager, ListTable, ListTickCell, ListToolbar, SelectAllMatching,
} from "@/components/usip/ListKit";
import { useIsMobile } from "@/hooks/useMobile";
import { urlParam, useUrlState } from "@/lib/urlState";
import { HeaderActions } from "@/components/usip/HeaderActions";
import { RecordCards } from "@/components/usip/RecordCards";
import { AddToListMenu } from "@/components/usip/people/SelectionToolbar";
import { invalidateCompanyReads } from "@/lib/entityCache";
import { CompanyDialog } from "@/components/usip/CompanyDialog";
import { useReadOnlyWorkspace } from "@/hooks/useReadOnlyWorkspace";

const RATING_STYLE: Record<string, string> = {
  excellent: "bg-emerald-100 text-emerald-800", good: "bg-blue-100 text-blue-800",
  fair: "bg-amber-100 text-amber-800", not_a_fit: "bg-gray-100 text-gray-600",
};
function fmtNum(n: number) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

/**
 * Duplicate review — companies.duplicates groups active accounts by shared
 * normalized domain (CSV-imported accounts became visible to the matcher via
 * the normalized-fields backfill). Reviewer picks which account survives;
 * every other account in the group merges into it via the existing
 * companies.merge (admin-gated server-side, like the manual 2-selection
 * merge in the toolbar below).
 */
function DuplicateReview() {
  const utils = trpc.useUtils();
  const [open, setOpen] = useState(false);
  const { data: groups, isLoading } = trpc.companies.duplicates.useQuery(undefined, { enabled: open });
  // Per-group primary choice; default = most linked contacts, then oldest.
  const [primaries, setPrimaries] = useState<Record<string, number>>({});
  const [mergingKey, setMergingKey] = useState<string | null>(null);
  const merge = trpc.companies.merge.useMutation();

  /** Does this domain plausibly belong to a company of this name?
   *  "Takoma Children's School" + takomachildren.org → yes; + dc.gov → no. */
  const domainFitsName = (name: string, domain: string | null) => {
    if (!domain) return false;
    const root = domain.replace(/^www\./, "").split(".")[0].toLowerCase();
    const squashed = name.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (!root || root.length < 3) return false;
    return squashed.includes(root) || root.includes(squashed.slice(0, Math.max(4, Math.min(12, squashed.length))));
  };

  const defaultPrimary = (g: NonNullable<typeof groups>[number]) =>
    [...g.accounts].sort((a, b) =>
      // For a same-NAME collision the accounts hold different domains and only
      // one is likely the company's own — that beats popularity. (For a
      // same-domain collision this is a no-op: the domains are identical.)
      (Number(domainFitsName(b.name, b.domain)) - Number(domainFitsName(a.name, a.domain)))
      || (b.contactCount - a.contactCount)
      || (new Date(a.createdAt ?? 0).getTime() - new Date(b.createdAt ?? 0).getTime()),
    )[0]?.id;

  const mergeGroup = async (g: NonNullable<typeof groups>[number]) => {
    const primaryId = primaries[g.key] ?? defaultPrimary(g);
    const dups = g.accounts.filter((a) => a.id !== primaryId);
    setMergingKey(g.key);
    try {
      // Sequential on purpose: each merge re-points rows the next one reads.
      for (const d of dups) {
        await merge.mutateAsync({ primaryAccountId: primaryId, duplicateAccountId: d.id });
      }
      toast.success(`Merged ${dups.length} duplicate${dups.length === 1 ? "" : "s"} into the surviving account`);
      invalidateCompanyReads(utils);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setMergingKey(null);
    }
  };

  return (
    <>
      <Button variant="outline" size="sm" className="h-7 gap-1.5" onClick={() => setOpen(true)} title="Find accounts sharing a domain and merge them">
        <GitMerge className="size-3.5" /> Review duplicates
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-[calc(100%-2rem)] sm:max-w-2xl max-h-[80dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Duplicate companies</DialogTitle>
            <DialogDescription>
              Accounts that look like the same company — either sharing a domain, or sharing a name while holding different domains (one company's people can carry unrelated mailbox domains, which creates an account per domain). Pick the one that survives — contacts, prospects and deals from the others move onto it, and the empties are archived. Merging needs an admin role.
            </DialogDescription>
          </DialogHeader>
          {isLoading ? (
            <div className="space-y-2">{Array.from({ length: 3 }).map((_, i) => <div key={i} className="h-16 rounded-md bg-muted/50 animate-pulse" />)}</div>
          ) : !groups || groups.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">No duplicates — every active account has its own domain.</p>
          ) : (
            <div className="space-y-4">
              {groups.map((g) => {
                const primaryId = primaries[g.key] ?? defaultPrimary(g);
                return (
                  <div key={g.key} className="rounded-lg border border-border">
                    <div className="flex items-center justify-between border-b border-border/60 bg-muted/30 px-3 py-1.5">
                      <span className="text-xs font-medium">
                        {g.reason === "name" ? g.key.replace(/^name:/, "") : g.key}
                        <span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">
                          {g.reason === "name" ? "same name, different domains" : "same domain"}
                        </span>
                      </span>
                      <Button size="sm" className="h-7 gap-1.5" disabled={mergingKey !== null} onClick={() => mergeGroup(g)}>
                        {mergingKey === g.key ? <RefreshCw className="size-3.5 animate-spin" /> : <GitMerge className="size-3.5" />}
                        Merge {g.accounts.length - 1} into selected
                      </Button>
                    </div>
                    <div className="divide-y divide-border/60">
                      {g.accounts.map((a) => (
                        <label key={a.id} className="flex cursor-pointer items-center gap-3 px-3 py-2">
                          <input
                            type="radio"
                            name={`primary-${g.key}`}
                            checked={primaryId === a.id}
                            onChange={() => setPrimaries((p) => ({ ...p, [g.key]: a.id }))}
                            className="size-3.5"
                          />
                          <CompanyAvatar name={a.name} domain={a.domain} size="sm" />
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[13px] font-medium">{a.name}</div>
                            <div className="text-[11px] text-muted-foreground">
                              {a.contactCount} contact{a.contactCount === 1 ? "" : "s"}
                              {a.createdAt ? ` · added ${new Date(a.createdAt).toLocaleDateString()}` : ""}
                            </div>
                          </div>
                          {primaryId === a.id && <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-medium text-emerald-800">survives</span>}
                        </label>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

export default function Companies() {
  const [, setLocation] = useLocation();
  const [adding, setAdding] = useState(false);
  const canAdd = !useReadOnlyWorkspace();
  const accent = useAccentColor();
  const utils = trpc.useUtils();

  // filters, sort and page, all in the address (audit 2026-10-20, U6): a
  // refresh keeps the view and a copied link opens the same one.
  const [q, setQ] = useUrlState("q", urlParam.string());
  const [searchInput, setSearchInput] = useState(q);
  const [industries, setIndustries] = useUrlState("industry", urlParam.set());
  const [locations, setLocations] = useUrlState("location", urlParam.set());
  const [hasContacts, setHasContacts] = useUrlState("hasContacts", urlParam.bool());
  // Archived companies, where a restore starts (R64).
  const [archivedOnly, setArchivedOnly] = useUrlState("archived", urlParam.bool());
  const [minRating, setMinRating] = useUrlState("rating", urlParam.oneOf(["", "fair", "good", "excellent"] as const, ""));
  const [empMin, setEmpMin] = useUrlState("empMin", urlParam.string()); const [empMax, setEmpMax] = useUrlState("empMax", urlParam.string());
  // Research (2026-10-16): companies sourced by Research, or in a research sector.
  const [research, setResearch] = useUrlState("research", urlParam.oneOf(["", "sourced", "in_sector"] as const, ""));
  const [researchSectors, setResearchSectors] = useUrlState("sector", urlParam.set());
  const [sortField, setSortField] = useUrlState("sort", urlParam.string("contactCount"));
  const [sortDir, setSortDir] = useUrlState("dir", urlParam.oneOf(["asc", "desc"] as const, "desc"));
  const sort = useMemo(() => ({ field: sortField as any, direction: sortDir }), [sortField, sortDir]);
  const setSort = (s: { field: string; direction: "asc" | "desc" }) => { setSortField(s.field); setSortDir(s.direction); };
  const [page, setPage] = useUrlState("page", urlParam.int(1));
  const perPage = 50;

  const [hideFilters, setHideFilters] = useState(false);
  // Below md the filter rail is a sheet the toolbar's Filters button opens.
  const phone = useIsMobile();
  const [filtersSheet, setFiltersSheet] = useState(false);
  const [checked, setChecked] = useState<Set<number>>(new Set());
  const [openGroups, setOpenGroups] = useState<Set<string>>(new Set(["quick", "industry", "location", "score"]));
  const toggleGroup = (g: string) => setOpenGroups((p) => { const n = new Set(p); n.has(g) ? n.delete(g) : n.add(g); return n; });
  const toggleIn = (s: Set<string>, setter: (x: Set<string>) => void, v: string) => { const n = new Set(s); n.has(v) ? n.delete(v) : n.add(v); setter(n); setPage(1); };

  // The box already says what the address does (first render, a restored
  // view): nothing to apply, and the page the address names stays (U6).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (searchInput === q) return; const t = setTimeout(() => { setQ(searchInput); setPage(1); }, 300); return () => clearTimeout(t); }, [searchInput]);

  // Industry / location options with counts, counted on the server.
  const { data: facets } = trpc.companies.facets.useQuery(undefined, { staleTime: 60_000 });
  const industryFacet = facets?.industries ?? [];
  const { data: sectorOptions } = trpc.research.sectors.options.useQuery(undefined, { staleTime: 60_000 });
  const sectorName = useMemo(() => new Map((sectorOptions ?? []).map((s) => [s.id, s.name])), [sectorOptions]);
  const locationFacet = facets?.locations ?? [];

  const filters = {
    q: q || undefined,
    industries: industries.size ? [...industries] : undefined,
    locations: locations.size ? [...locations] : undefined,
    hasContacts: hasContacts || undefined,
    archivedOnly: archivedOnly || undefined,
    minRating: minRating || undefined,
    employeeMin: empMin ? Number(empMin) : undefined,
    employeeMax: empMax ? Number(empMax) : undefined,
    research: research || undefined,
    researchSectorIds: researchSectors.size ? Array.from(researchSectors).map(Number) : undefined,
  };
  // The previous page stays on screen while the next one loads, with the pager
  // (audit 2026-10-20, U28): it dropped to a skeleton and lost the pager.
  const { data, isLoading, isPlaceholderData, error, refetch } = trpc.companies.search.useQuery({ filters, sort, page, perPage }, { placeholderData: (prev) => prev });
  // "Select all N matching" (audit 2026-10-20, F30): the search's filters,
  // acted on by the server as a job.
  const [matchingAll, setMatchingAll] = useState(false);
  // Selection belongs to the rows it was made on (R4).
  useClearOnChange({ filters, sort, page }, () => { setChecked(new Set()); setMatchingAll(false); });
  const [matchingJob, setMatchingJob] = useState<number | null>(null);
  const enrichMatching = trpc.companies.bulkByFilter.useMutation({
    onSuccess: (r) => { setMatchingJob(r.jobId); toast.info(`Enriching ${r.total.toLocaleString()} ${r.total === 1 ? "company" : "companies"} in the background.`); },
    onError: (e) => toast.error(e.message),
  });
  const matchingJobQ = trpc.prospects.bulkJob.useQuery({ jobId: matchingJob ?? 0 }, {
    enabled: matchingJob != null,
    refetchInterval: (q) => { const s = (q.state.data as { status?: string } | undefined)?.status; return s === "queued" || s === "running" ? 2500 : false; },
  });
  useEffect(() => {
    const j = matchingJobQ.data;
    if (!j || matchingJob == null || j.id !== matchingJob || j.status === "queued" || j.status === "running") return;
    if (j.status === "done") toast.success(`${j.message ?? "Done"}.`); else toast.error(`Enrich ${j.status}${j.message ? `: ${j.message}` : ""}.`);
    invalidateCompanyReads(utils);
    setMatchingJob(null);
  }, [matchingJobQ.data, matchingJob]); // eslint-disable-line react-hooks/exhaustive-deps
  const rows = (data?.data ?? []) as any[];
  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / perPage));

  const activeCount = (q ? 1 : 0) + industries.size + locations.size + (hasContacts ? 1 : 0) + (archivedOnly ? 1 : 0) + (minRating ? 1 : 0) + (empMin ? 1 : 0) + (empMax ? 1 : 0) + (research ? 1 : 0) + researchSectors.size;
  const clearAll = () => { setSearchInput(""); setQ(""); setIndustries(new Set()); setLocations(new Set()); setHasContacts(false); setArchivedOnly(false); setMinRating(""); setEmpMin(""); setEmpMax(""); setResearch(""); setResearchSectors(new Set()); setPage(1); };

  const allChecked = rows.length > 0 && rows.every((r) => checked.has(r.id));
  const toggleAll = () => { setMatchingAll(false); setChecked((prev) => { const n = new Set(prev); if (allChecked) rows.forEach((r) => n.delete(r.id)); else rows.forEach((r) => n.add(r.id)); return n; }); };

  const me = trpc.profile.getMe.useQuery();
  const isAdmin = isAdminRole(me.data?.role);

  // A selection is enriched by the same background job as "all matching"
  // (audit X4.4): up to 500 were enriched inside one request.
  const bulkEnrich = trpc.companies.enrichSelection.useMutation({
    onSuccess: (r) => { setMatchingJob(r.jobId); toast.info(`Enriching ${r.total.toLocaleString()} compan${r.total === 1 ? "y" : "ies"} in the background.`); },
    onError: (e) => toast.error(e.message),
  });
  const merge = trpc.companies.merge.useMutation({
    onSuccess: () => { toast.success("Companies merged"); setChecked(new Set()); setMergePair(null); invalidateCompanyReads(utils); },
    onError: (e) => toast.error(e.message),
  });
  const backfill = trpc.companies.backfill.useMutation({
    onSuccess: (r) => { toast.success(`Synced companies — ${r.created} created, ${r.linked} linked from prospects`); invalidateCompanyReads(utils); },
    onError: (e) => toast.error(e.message),
  });

  /**
   * Resolve brands in bulk: repair URL-shaped account names, then search
   * Brandfetch for the accounts still missing a verified identity. One call is
   * one bounded pass, so the loop lives here — it stops when the remaining
   * count STOPS FALLING, which is the real finish line: an account Brandfetch
   * can't match stays unverified until its 7-day negative cache expires, so
   * waiting for zero would spin forever.
   */
  const resolveBrands = trpc.companies.resolveBrandsBatch.useMutation();
  const [resolving, setResolving] = useState(false);
  const runResolveBrands = async () => {
    setResolving(true);
    const t = toast.loading("Resolving company brands…");
    let renamed = 0, applied = 0, filled = 0, searched = 0, passes = 0, prev = Infinity;
    try {
      for (let i = 0; i < 40; i++) {
        const r = await resolveBrands.mutateAsync({ searchLimit: 50 });
        passes++;
        renamed += r.urlNames.renamed;
        applied += r.sweep.applied + r.sweep.corroborated;
        filled += r.adopted.filled;
        searched += r.sweep.searched;
        toast.loading(`Pass ${passes} — ${filled + applied} companies resolved, ${r.remainingWithoutDomain} still without a domain`, { id: t });
        // A failed search means the lookup service didn't answer (bad key, rate
        // limit) — not that the company is unknown. Stop and say so rather than
        // grinding through the rest.
        if (r.sweep.failed > 0) {
          toast.error(`Brand lookup is not answering — ${r.sweep.failed} search${r.sweep.failed === 1 ? "" : "es"} failed. Check the Brandfetch key in Settings → Data sources.`, { id: t });
          invalidateCompanyReads(utils);
          return;
        }
        // Nothing searched means every remaining account is negative-cached or
        // already verified; another pass would repeat the same no-op.
        if (r.sweep.searched === 0) break;
        // Track domains, not verification: a name match fills a domain without
        // ever verifying, so remainingUnverified would stall this immediately.
        if (r.remainingWithoutDomain >= prev && r.adopted.filled === 0 && r.sweep.applied === 0) break;
        prev = r.remainingWithoutDomain;
      }
      toast.success(`Brands resolved — ${filled + applied} ${filled + applied === 1 ? "company" : "companies"} got a domain, ${renamed} name${renamed === 1 ? "" : "s"} repaired (${searched} search${searched === 1 ? "" : "es"} over ${passes} pass${passes === 1 ? "" : "es"})`, { id: t });
      invalidateCompanyReads(utils);
    } catch (e) {
      toast.error((e as Error).message || "Brand resolution failed", { id: t });
    } finally {
      setResolving(false);
    }
  };

  // Which of the two selected companies survives (audit 2026-10-20, R12):
  // the confirm said "the first", and the first was whichever box happened
  // to be ticked first — the user never saw which one would be kept.
  const [mergePair, setMergePair] = useState<{ a: { id: number; name: string }; b: { id: number; name: string } } | null>(null);
  const [survivorId, setSurvivorId] = useState<number | null>(null);
  const doMerge = () => {
    const ids = Array.from(checked);
    if (ids.length !== 2) { toast.error("Select exactly two companies to merge"); return; }
    const nameOf = (id: number) => (rows.find((r) => r.id === id)?.name as string | undefined) ?? `Company #${id}`;
    setMergePair({ a: { id: ids[0], name: nameOf(ids[0]) }, b: { id: ids[1], name: nameOf(ids[1]) } });
    setSurvivorId(null);
  };

  return (
    <Shell title="Companies">
      <ListPage accent={accent} tourId="companies-table">
        <ListPageHeader icon={Building2} title="Find companies" accent={accent}>
          {canAdd && <Button size="sm" className="h-7 gap-1.5" onClick={() => setAdding(true)}><Plus className="size-3.5" /> Add a company</Button>}
          {/* On a phone these fold into a More menu (audit U8). */}
          <HeaderActions keep={0} label="More company actions">
          <DuplicateReview />
          <Button variant="outline" size="sm" className="h-7 gap-1.5" disabled={backfill.isPending} onClick={() => backfill.mutate({})} title="Create/link companies from uploaded prospects">
            <RefreshCw className={`size-3.5 ${backfill.isPending ? "animate-spin" : ""}`} /> Sync from prospects
          </Button>
          {isAdmin && (
            <Button variant="outline" size="sm" className="h-7 gap-1.5" disabled={resolving} onClick={runResolveBrands} title="Repair URL-shaped company names, then look up domains and logos for companies missing them">
              <Sparkles className={`size-3.5 ${resolving ? "animate-pulse" : ""}`} /> {resolving ? "Resolving…" : "Resolve brands"}
            </Button>
          )}
          <Button variant="outline" size="sm" className="h-7 gap-1.5" onClick={() => setLocation("/v2/data-enrichment?tab=import-contacts")}><Upload className="size-3.5" /> Import</Button>
          </HeaderActions>
        </ListPageHeader>

        <div className="flex flex-1 min-h-0">
          {(phone || !hideFilters) && (
            <FilterRail
              open={filtersSheet}
              onOpenChange={setFiltersSheet}
              accent={accent}
              // `rows` is the CURRENT PAGE — next to a workspace-wide Total, an
              // unqualified "With contacts" read as workspace-wide too and the
              // pair quietly disagreed (audit 2026-09-20).
              stats={[{ label: "Total", value: fmtNum(total) }, { label: "With contacts (page)", value: fmtNum(rows.filter((r) => r.contactCount > 0).length) }]}
              activeCount={activeCount}
              onClearAll={clearAll}
            >
              <FilterGroup label="Quick search" icon={Search} id="quick" open={openGroups.has("quick")} onToggle={toggleGroup}>
                <Input aria-label="Company name or domain" value={searchInput} onChange={(e) => setSearchInput(e.target.value)} placeholder="Company name or domain…" className="h-7 text-[13px]" />
              </FilterGroup>
              <FilterGroup label="Industry" icon={Briefcase} id="industry" count={industries.size} open={openGroups.has("industry")} onToggle={toggleGroup}>
                <FacetList options={industryFacet} selected={industries} onToggle={(v) => toggleIn(industries, setIndustries, v)} empty="No industries yet." />
              </FilterGroup>
              <FilterGroup label="Location" icon={MapPin} id="location" count={locations.size} open={openGroups.has("location")} onToggle={toggleGroup}>
                <FacetList options={locationFacet} selected={locations} onToggle={(v) => toggleIn(locations, setLocations, v)} empty="No locations yet." />
              </FilterGroup>
              <FilterGroup label="Score" icon={Gauge} id="score" count={minRating ? 1 : 0} open={openGroups.has("score")} onToggle={toggleGroup}>
                <ChoiceRows value={minRating} options={[["", "Any rating"], ["fair", "Fair or better"], ["good", "Good or better"], ["excellent", "Excellent only"]] as const} onChange={(v) => { setMinRating(v); setPage(1); }} />
              </FilterGroup>
              <FilterGroup label="# Employees" icon={Users} id="emp" count={(empMin ? 1 : 0) + (empMax ? 1 : 0)} open={openGroups.has("emp")} onToggle={toggleGroup}>
                <div className="flex items-center gap-2">
                  <Input aria-label="Minimum employees" value={empMin} onChange={(e) => { setEmpMin(e.target.value.replace(/[^0-9]/g, "")); setPage(1); }} placeholder="Min" inputMode="numeric" className="h-7 text-[13px]" />
                  <span className="text-muted-foreground text-xs">–</span>
                  <Input aria-label="Maximum employees" value={empMax} onChange={(e) => { setEmpMax(e.target.value.replace(/[^0-9]/g, "")); setPage(1); }} placeholder="Max" inputMode="numeric" className="h-7 text-[13px]" />
                </div>
              </FilterGroup>
              <FilterGroup label="Research" icon={Telescope} id="research" count={(research ? 1 : 0) + researchSectors.size} open={openGroups.has("research")} onToggle={toggleGroup}>
                <ChoiceRows value={research} options={[["", "Any company"], ["sourced", "Sourced by Research"], ["in_sector", "In a research sector"]] as const} onChange={(v) => { setResearch(v); setPage(1); }} />
                {(sectorOptions ?? []).length > 0 && (
                  <div className="mt-1.5 pt-1.5 border-t border-border/60">
                    <div className="text-[11px] text-muted-foreground mb-0.5">Research sector</div>
                    <FacetList
                      options={(sectorOptions ?? []).map((s) => [String(s.id), 0] as [string, number])}
                      selected={researchSectors}
                      onToggle={(v) => toggleIn(researchSectors, setResearchSectors, v)}
                      empty="No research sectors yet."
                      labelOf={(v) => sectorName.get(Number(v)) ?? v}
                    />
                  </div>
                )}
              </FilterGroup>
              <FilterGroup label="Has contacts" icon={Users} id="hasc" count={hasContacts ? 1 : 0} open={openGroups.has("hasc")} onToggle={toggleGroup}>
                <CheckRow checked={hasContacts} onChange={() => { setHasContacts(!hasContacts); setPage(1); }} label="Only companies with linked people" />
              </FilterGroup>
              <FilterGroup label="Archived" icon={Archive} id="archived" count={archivedOnly ? 1 : 0} open={openGroups.has("archived")} onToggle={toggleGroup}>
                <CheckRow checked={archivedOnly} onChange={() => { setArchivedOnly(!archivedOnly); setPage(1); }} label="Only archived companies" />
              </FilterGroup>
            </FilterRail>
          )}

          <section className={LIST_SECTION}>
            <ListToolbar
              phone={phone}
              filtersHidden={hideFilters}
              onFilters={() => (phone ? setFiltersSheet(true) : setHideFilters((v) => !v))}
              activeCount={activeCount}
              search={searchInput}
              onSearch={setSearchInput}
              searchLabel="Search companies"
            >
              <DropdownMenu>
                <DropdownMenuTrigger asChild><Button variant="ghost" size="sm" className="gap-1.5"><ArrowUpDown className="size-4" /> Sort</Button></DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuLabel>Sort by</DropdownMenuLabel>
                  <DropdownMenuRadioGroup value={`${sort.field}_${sort.direction}`} onValueChange={(v) => { const i = v.lastIndexOf("_"); setSort({ field: v.slice(0, i), direction: v.slice(i + 1) as any }); setPage(1); }}>
                    <DropdownMenuRadioItem value="contactCount_desc">Most contacts</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="name_asc">Name (A → Z)</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="employeeCount_desc">Employees (high → low)</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="score_desc">Score (high → low)</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="lastEnriched_desc">Recently enriched</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="createdAt_desc">Recently added</DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </ListToolbar>

            {(checked.size > 0 || matchingAll) && (
              <BulkBar count={matchingAll ? total : checked.size} onClear={() => { setChecked(new Set()); setMatchingAll(false); }}>
                <Button variant="ghost" size="sm" className="gap-1.5" disabled={bulkEnrich.isPending || enrichMatching.isPending || matchingJob != null}
                  onClick={() => (matchingAll
                    ? confirmAction({ title: `Enrich ${total.toLocaleString()} companies?`, count: { n: total, one: "company", many: "companies" }, description: `Everyone matching the filters: ${total.toLocaleString()} ${total === 1 ? "company" : "companies"}. Enrichment reads the evidence already on file and calls no paid source. It runs on the server in the background.`, confirmLabel: `Enrich ${total.toLocaleString()}`, destructive: false },
                      () => enrichMatching.mutate({ action: "enrich", filters, expectedTotal: total }))
                    : bulkEnrich.mutate({ accountIds: [...checked] }))}>
                  {matchingJob != null ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />} Enrich
                </Button>
                {matchingAll
                  ? <Button variant="ghost" size="sm" className="gap-1.5" disabled title="Tick the companies to add them to a list"><ListPlus className="size-4" /> Add to list</Button>
                  : <AddToListMenu of="companies" selectedIds={[...checked]} />}
                <Button variant="ghost" size="sm" className="gap-1.5" disabled={matchingAll || checked.size !== 2} onClick={doMerge} title={checked.size !== 2 ? "Tick exactly two companies to merge them" : undefined}><GitMerge className="size-4" /> Merge</Button>
              </BulkBar>
            )}
            {/* Select all N matching (audit 2026-10-20, F30). */}
            <SelectAllMatching
              matchingAll={matchingAll}
              pageAllTicked={allChecked}
              pageCount={rows.length}
              total={total}
              noun="companies"
              scope="these filters"
              onSelectAll={() => setMatchingAll(true)}
              onClear={() => { setMatchingAll(false); setChecked(new Set()); }}
            />

            <div className={LIST_BODY}>
              {isLoading ? (
                <ListLoading />
              ) : error ? (
                <ListError noun="companies" message={error.message} onRetry={() => refetch()} />
              ) : total === 0 ? (
                <ListEmpty
                  icon={Building2}
                  title={activeCount ? "No companies match these filters" : "No companies yet"}
                  body={activeCount ? "Try loosening the filters." : "Companies come with the people you import or find, or you add one yourself."}
                >
                  {activeCount ? <Button variant="outline" size="sm" className="mt-3" onClick={clearAll}>Clear filters</Button>
                    : (
                      <div className="mt-3 flex flex-wrap justify-center gap-2">
                        <Button size="sm" className="gap-1.5" onClick={() => setLocation("/v2/data-enrichment?tab=import-contacts")}><Upload className="size-4" /> Import people</Button>
                        <Button size="sm" variant="outline" className="gap-1.5" disabled={backfill.isPending} onClick={() => backfill.mutate({})}><Sparkles className="size-4" /> Sync companies from prospects</Button>
                      </div>
                    )}
                </ListEmpty>
              ) : phone ? (
                // One card per company on a phone (audit U8): the same columns, stacked.
                <RecordCards
                  label="Companies"
                  rows={rows}
                  rowKey={(a) => a.id}
                  busy={isPlaceholderData}
                  primary={(a) => (
                    <div className="flex items-center gap-2 min-w-0">
                      <CompanyAvatar name={a.name} domain={a.domain} logoUrl={a.logo?.url} faviconUrl={a.logo?.faviconUrl} size="md" />
                      <div className="min-w-0">
                        <span className="block truncate">{a.name}{isResearchSource(a.sourceType) ? <span className="ml-1.5 rounded-full bg-violet-500/15 px-1.5 py-px text-[10px] font-medium text-violet-700 dark:text-violet-300">Research</span> : null}</span>
                        {a.domain && <span className="block truncate text-[11px] font-normal text-muted-foreground">{a.domain}</span>}
                      </div>
                    </div>
                  )}
                  fields={[
                    { key: "contacts", label: "Contacts", render: (a) => (a.contactCount > 0 ? a.contactCount : "—") },
                    { key: "employees", label: "Employees", render: (a) => (a.employeeCount ? a.employeeCount.toLocaleString() : (a.employeeBand || "—")) },
                    { key: "score", label: "Score", render: (a) => (a.accountRating ? <span className={`rounded-full px-1.5 py-0.5 text-[11px] font-medium ${RATING_STYLE[a.accountRating] ?? RATING_STYLE.not_a_fit}`}>{a.accountScore != null ? Math.round(a.accountScore) : "–"}</span> : "—") },
                    { key: "industry", label: "Industry", render: (a) => a.industry ?? "—" },
                    { key: "location", label: "Location", render: (a) => [a.hqCity, a.hqState, a.hqCountry].filter(Boolean).join(", ") || a.region || "—" },
                  ]}
                  footer={(a) => (
                    <>
                      {a.domain && <a href={`https://${a.domain}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"><Globe className="size-3.5" /> Website</a>}
                      {a.linkedinCompanyUrl && <a href={a.linkedinCompanyUrl.startsWith("http") ? a.linkedinCompanyUrl : `https://${a.linkedinCompanyUrl}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"><Link2 className="size-3.5" /> LinkedIn</a>}
                    </>
                  )}
                  onOpen={(a) => setLocation(`/v2/companies/${a.id}`)}
                  checked={(a) => checked.has(a.id)}
                  onCheck={(a) => setChecked((p) => { const n = new Set(p); n.has(a.id) ? n.delete(a.id) : n.add(a.id); return n; })}
                  checkLabel="Select company"
                  allChecked={allChecked}
                  onCheckAll={toggleAll}
                />
              ) : (
                <ListTable busy={isPlaceholderData}>
                  <ListHead allTicked={allChecked} onTickAll={toggleAll}>
                    <th className={LIST_TH}>Company</th>
                    <th className={LIST_TH}>Links</th>
                    <th className={`${LIST_TH} text-right`}>Contacts</th>
                    <th className={`${LIST_TH} text-right`}>Employees</th>
                    <th className={LIST_TH}>Score</th>
                    <th className={LIST_TH}>Industry</th>
                    <th className={LIST_TH}>Location</th>
                  </ListHead>
                  <tbody>
                    {rows.map((a) => {
                      const loc = [a.hqCity, a.hqState, a.hqCountry].filter(Boolean).join(", ") || a.region;
                      return (
                        <tr key={a.id} className={LIST_ROW} {...pressable(() => setLocation(`/v2/companies/${a.id}`), { row: true })}>
                          <ListTickCell label={`Select ${a.name}`} checked={checked.has(a.id)} onChange={() => setChecked((p) => { const n = new Set(p); n.has(a.id) ? n.delete(a.id) : n.add(a.id); return n; })} />
                          <td className="px-2 py-1.5">
                            <div className="flex items-center gap-2 min-w-0">
                              <CompanyAvatar name={a.name} domain={a.domain} logoUrl={a.logo?.url} faviconUrl={a.logo?.faviconUrl} size="md" />
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="font-medium truncate max-w-[190px]" title={a.name}>{a.name}</span>
                                  {isResearchSource(a.sourceType) && (
                                    <span
                                      className="shrink-0 rounded-full bg-violet-500/15 px-1.5 py-px text-[10px] font-medium text-violet-700 dark:text-violet-300"
                                      title={[companySourceLabel(a.sourceType), a.researchSectorId != null ? sectorName.get(a.researchSectorId) : null].filter(Boolean).join(" · ")}
                                    >Research</span>
                                  )}
                                </div>
                                {a.domain && <span className="text-[11px] text-muted-foreground truncate block max-w-[190px]">{a.domain}</span>}
                              </div>
                            </div>
                          </td>
                          <td className="px-2 py-1.5" onClick={(e) => e.stopPropagation()}>
                            <div className="flex items-center gap-1.5 text-muted-foreground">
                              {a.domain ? <a href={`https://${a.domain}`} target="_blank" rel="noopener noreferrer" title="Website" className="hover:text-foreground"><Globe className="size-3.5" /></a> : <span className="opacity-30"><Globe className="size-3.5" /></span>}
                              {a.linkedinCompanyUrl ? <a href={a.linkedinCompanyUrl.startsWith("http") ? a.linkedinCompanyUrl : `https://${a.linkedinCompanyUrl}`} target="_blank" rel="noopener noreferrer" title="LinkedIn" className="hover:text-foreground"><Link2 className="size-3.5" /></a> : <span className="opacity-30"><Link2 className="size-3.5" /></span>}
                            </div>
                          </td>
                          <td className="px-2 py-1.5 text-right tabular-nums">{a.contactCount > 0 ? <span className="font-medium">{a.contactCount}</span> : <span className="text-muted-foreground">—</span>}</td>
                          <td className="px-2 py-1.5 text-right tabular-nums">{a.employeeCount ? a.employeeCount.toLocaleString() : (a.employeeBand || <span className="text-muted-foreground">—</span>)}</td>
                          <td className="px-2 py-1.5">{a.accountRating ? <span className={`rounded-full px-1.5 py-0.5 text-[11px] font-medium ${RATING_STYLE[a.accountRating] ?? RATING_STYLE.not_a_fit}`}>{a.accountScore != null ? Math.round(a.accountScore) : "–"}</span> : <span className="text-muted-foreground">—</span>}</td>
                          <td className="px-2 py-1.5"><div className="max-w-[150px] truncate" title={a.industry ?? undefined}>{a.industry ?? "—"}</div></td>
                          <td className="px-2 py-1.5 text-muted-foreground"><div className="max-w-[140px] truncate">{loc || "—"}</div></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </ListTable>
              )}
            </div>

            <ListPager page={page} totalPages={totalPages} perPage={perPage} shown={rows.length} total={total} onPage={(p) => { setPage(p); setChecked(new Set()); }} />
          </section>
        </div>
      </ListPage>
      {adding && <CompanyDialog onClose={() => setAdding(false)} onAdded={(c) => setLocation(`/v2/companies/${c.id}`)} />}
      <Dialog open={!!mergePair} onOpenChange={(o) => { if (!o) setMergePair(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>Merge two companies</DialogTitle></DialogHeader>
          {mergePair && (
            <div className="space-y-3 text-sm">
              <p className="text-muted-foreground">Pick the company to keep. Everything on the other — people, deals, proposals, tasks, notes, files, list memberships and its customer record — moves to it, and the other is archived.</p>
              {[mergePair.a, mergePair.b].map((c) => (
                <label key={c.id} className="flex items-center gap-2">
                  <input type="radio" name="survivor" checked={survivorId === c.id} onChange={() => setSurvivorId(c.id)} />
                  <span>Keep <strong>{c.name}</strong></span>
                </label>
              ))}
            </div>
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setMergePair(null)}>Cancel</Button>
            <Button disabled={!mergePair || survivorId == null || merge.isPending}
              onClick={() => {
                if (!mergePair || survivorId == null) return;
                const dupId = survivorId === mergePair.a.id ? mergePair.b.id : mergePair.a.id;
                merge.mutate({ primaryAccountId: survivorId, duplicateAccountId: dupId });
              }}>
              {merge.isPending ? "Merging…" : "Merge"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Shell>
  );
}
