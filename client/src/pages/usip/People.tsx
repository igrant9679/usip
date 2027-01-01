/**
 * People — the redesigned "Prospect and enrich → People" surface (/v2/people).
 *
 * TWO TABS (layout step 2, owner 2026-12-06: "go ahead with step 2"). Saved is
 * everyone already in the workspace: everything below. Net new is people in
 * the prospect sources who are not here yet (NetNewPanel): the name lookup,
 * the prospect-database search and web discovery, which were Find prospects,
 * Source search and a name dialog until then. The tab is in the address
 * (?tab=net-new), so the old /find-prospects links land on it.
 *
 * Modelled on Apollo's "Find people" page: the LEFT FILTER RAIL is the fulcrum.
 * Every filter change re-shapes the centre view (results table) and the stats
 * strip. A right-hand detail panel opens for the selected person, and an AI
 * empty-state with quick filters shows when there's nothing to display.
 *
 * The top-action shelf (Default view · Research with AI · Create workflow ·
 * Save as new search · Sort · Search settings) and the selected-rows toolbar
 * live in dedicated components under components/usip/people/. The results table
 * is COLUMN-DRIVEN: `visibleColumns` (a list of ColumnKey) is rendered from the
 * shared COLUMN_REGISTRY, and the Search-settings → Fields panel mutates it.
 *
 * Data source: the existing `prospects.list` tRPC query (server-side paginated,
 * with confidence scoring + email/verification status from the ARE engine).
 *
 * Filter split (intentional, see comments at the query):
 *   - SERVER filters change the *whole-dataset* query (and therefore the Total
 *     stat + pagination): emailStatus, verificationStatus, promoted, hasEmail,
 *     enrolled, and the debounced text filters.
 *   - CLIENT refinement filters narrow the *loaded page* without another round
 *     trip: seniority, confidence tier, has-phone, has-linkedin, and the sort.
 */
import { accentText, accentFill, accentVarFill, accentVars } from "@/lib/accentFill";
import { useSourceNames } from "@/lib/sourceNames";
import { useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "wouter";
import { Shell, useAccentColor } from "@/components/usip/Shell";
import { ListPageHeader } from "@/components/usip/ListKit";
import { ProspectAvatar } from "@/components/usip/ProspectAvatar";
import { CompanyLogo } from "@/components/usip/company/CompanyLogo";
import { BatchPhotoUpload } from "@/components/usip/BatchPhotoUpload";
import { AddPersonDialog } from "@/components/usip/AddPersonDialog";
import { useReadOnlyWorkspace } from "@/hooks/useReadOnlyWorkspace";
import { trpc } from "@/lib/trpc";
import { toast } from "sonner";
import { confirmAction } from "@/components/usip/Common";
import { invalidatePeopleReads } from "@/lib/entityCache";
import { useSourceBudgets } from "@/components/usip/SpendPreview";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { NetNewPanel } from "@/components/usip/people/NetNewPanel";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import {
  Loader2,
  Search,
  Upload,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Filter,
  X,
  Sparkles,
  Plus,
  Mail,
  Phone,
  ExternalLink,
  Building2,
  MapPin,
  Pin,
  PinOff,
  Users,
  Briefcase,
  GraduationCap,
  Globe,
  Target,
  CheckCircle2,
  Workflow,
  Lock,
  Wand2,
  Layers,
  Bookmark,
  ImagePlus,
  Settings2,
  SlidersHorizontal,
  Gauge,
  Send,
} from "lucide-react";
import { FIT_FILTERS, fitFilters, type FitFilter } from "@shared/fitRules";
import { OUTREACH_FILTERS, outreachFilters, type OutreachFilter } from "@shared/outreach";
import {
  type Prospect,
  type ColumnKey,
  type SortField,
  type SortDir,
  type SavedView,
  type ViewConfig,
  type ViewFilters,
  type TierValue,
  fitBadge,
  CONFIDENCE_HIGH,
  CONFIDENCE_MEDIUM,
  emailStatusBadge,
  genericInboxBadge,
  fmtNum,

  COLUMN_REGISTRY,
  DEFAULT_COLUMNS,
  SYSTEM_DEFAULT_VIEW,
  rowToSavedView,
} from "@/components/usip/people/peopleShared";
import { DefaultViewMenu } from "@/components/usip/people/DefaultViewMenu";
import { ResearchAiMenu } from "@/components/usip/people/ResearchAiMenu";
import { CreateWorkflowMenu } from "@/components/usip/people/CreateWorkflowMenu";
import { MANAGEMENT_LEVELS } from "@shared/managementLevel";
import { SortMenu } from "@/components/usip/people/SortMenu";
import { AddToListMenu } from "@/components/usip/people/SelectionToolbar";
import { AddToMenu } from "@/components/usip/AddToMenu";
import { ProspectScoringPanel } from "@/components/usip/scoring/ProspectScoringPanel";
import { SelectionToolbar } from "@/components/usip/people/SelectionToolbar";
import { SearchSettingsSheet, type AppliedFilter } from "@/components/usip/people/SearchSettingsSheet";
import { OutreachStanding } from "@/components/usip/people/OutreachStanding";
import { LinkedInEnrichmentSummaryCard, EnrichButton } from "@/components/usip/people/LinkedInEnrichment";
import { useClearOnChange } from "@/hooks/useClearOnChange";
import { pressable } from "@/lib/pressable";
import { ResponsiveRail } from "@/components/usip/ResponsiveRail";
import { useIsMobile } from "@/hooks/useMobile";
import { hasAnyParam, urlParam, useUrlState } from "@/lib/urlState";
import { HeaderActions } from "@/components/usip/HeaderActions";
import { RecordCards } from "@/components/usip/RecordCards";
import { tablistProps, tabProps } from "@/lib/tabs";
import { SORT_FIELD_VALUES } from "@/components/usip/people/savedSearchConfig";
import { EmailAddress } from "@/components/usip/WriteEmail";

/**
 * The view in the address (audit 2026-10-20, U6): every filter, the sort, the
 * page and the open person, so a refresh keeps the view and a copied link
 * opens it for someone else. The first five keys are the deep links other
 * pages already send (Data Health's cards, a company's "Open in People",
 * the /contacts/:id redirect), unchanged.
 */
const PEOPLE_URL_KEYS = [
  "emailStatus", "hasEmail", "missingEmail", "q", "companyId",
  "verification", "promoted", "page", "title", "company", "location", "industry", "education", "linkedin",
  "enrolled", "hasPhone", "hasLinkedin", "tier", "fit", "outreach", "seniority", "sort", "dir", "person",
  // Saved or Net new (layout step 2). Not a filter: it is left out below, so
  // ?tab=net-new does not stop the remembered search from being restored.
  "tab",
] as const;
const VIEW_FILTER_KEYS = PEOPLE_URL_KEYS.filter((k) => k !== "page" && k !== "person" && k !== "tab");

/* ─────────────────────────── filter rail ──────────────────────────────── */

/**
 * The industries most people here are in. A guess at the wording ("healthcare"
 * for "Hospitals and Health Care") finds nobody; one of these always does.
 */
function IndustryPicks({ value, onPick }: { value: string; onPick: (v: string) => void }) {
  const { data = [] } = trpc.prospects.industries.useQuery(undefined, { staleTime: 5 * 60_000 });
  if (!data.length) return null;
  return (
    <div role="group" aria-label="Most common industries here" className="flex flex-wrap gap-1">
      {data.map((name) => {
        const on = value.trim().toLowerCase() === name.toLowerCase();
        return (
          <button
            key={name}
            type="button"
            aria-pressed={on}
            onClick={() => onPick(on ? "" : name)}
            className={cn("min-h-6 max-w-full rounded-full border px-2 py-0.5 text-left text-xs leading-snug", on ? "border-primary bg-primary/10 font-medium text-foreground" : "border-border text-muted-foreground hover:bg-muted hover:text-foreground")}
          >
            {name}
          </button>
        );
      })}
    </div>
  );
}

/** A single collapsible, pinnable filter group in the left rail. */
function FilterGroup({
  id,
  label,
  icon: Icon,
  count,
  open,
  pinned,
  locked,
  onToggle,
  onPin,
  children,
}: {
  id: string;
  label: string;
  icon: any;
  count?: number;
  open: boolean;
  pinned?: boolean;
  locked?: boolean;
  onToggle: (id: string) => void;
  onPin?: (id: string) => void;
  children?: React.ReactNode;
}) {
  return (
    <div className="border-b border-border/60" data-filter-group={id}>
      <div className="group/grp flex items-center gap-1.5 px-3 py-1.5">
        <button
          type="button"
          onClick={() => !locked && onToggle(id)}
          className="flex flex-1 items-center gap-2 text-[13px] font-medium text-foreground min-w-0"
          aria-expanded={open}
        >
          <Icon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate text-left">{label}</span>
          {count ? (
            <span
              className="ml-0.5 inline-flex items-center justify-center rounded-full text-[10px] font-semibold size-4 shrink-0"
              style={accentVarFill}
            >
              {count}
            </span>
          ) : null}
        </button>
        {locked ? (
          <Lock className="size-3.5 shrink-0 text-muted-foreground/70" />
        ) : (
          <>
            {onPin && (
              <button
                type="button"
                onClick={() => onPin(id)}
                title={pinned ? "Unpin filter" : "Pin filter"}
                className={cn(
                  "shrink-0 p-0.5 rounded text-muted-foreground hover:text-foreground transition-opacity",
                  pinned ? "opacity-100 text-foreground" : "opacity-0 group-hover/grp:opacity-100",
                )}
              >
                {pinned ? <Pin className="size-3.5" /> : <PinOff className="size-3.5" />}
              </button>
            )}
            <button
              type="button"
              onClick={() => onToggle(id)}
              className="shrink-0 p-0.5 text-muted-foreground hover:text-foreground"
              aria-label={open ? "Collapse" : "Expand"}
            >
              <ChevronDown className={cn("size-4 transition-transform", !open && "-rotate-90")} />
            </button>
          </>
        )}
      </div>
      {open && !locked && children && <div className="px-3 pb-2 pt-0 space-y-1.5">{children}</div>}
    </div>
  );
}

/** A labelled checkbox row used inside filter groups. */
function CheckRow({ checked, onChange, label, hint }: { checked: boolean; onChange: () => void; label: string; hint?: string }) {
  return (
    <label className="flex items-center gap-2 cursor-pointer text-[13px] text-foreground py-0.5">
      <Checkbox checked={checked} onCheckedChange={onChange} className="size-3.5" />
      <span className="flex-1 truncate">{label}</span>
      {hint && <span className="text-[11px] text-muted-foreground tabular-nums">{hint}</span>}
    </label>
  );
}

const SENIORITY_OPTIONS = MANAGEMENT_LEVELS;

const cap = (s: string) => s.replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

/* ─────────────────────────────── page ─────────────────────────────────── */

export default function People() {
  const [, setLocation] = useLocation();
  const accent = useAccentColor();

  // ── server-backed filters (drive prospects.list → Total + pagination) ──
  // Both seedable from the URL so other pages can deep-link into a filtered
  // People list: /v2/people?emailStatus=invalid, /v2/people?missingEmail=1.
  // Data Health's "Fix now" cards use these (they pointed at the retired
  // Contacts page before 2026-08-17).
  const urlParams = typeof window === "undefined" ? null : new URLSearchParams(window.location.search);
  const [emailStatus, setEmailStatus] = useUrlState("emailStatus", urlParam.string()); // "" = any
  const [hasEmail, setHasEmail] = useUrlState("hasEmail", urlParam.bool());
  const [missingEmail, setMissingEmail] = useUrlState("missingEmail", urlParam.bool());
  const [verification, setVerification] = useUrlState("verification", urlParam.oneOf<string>(["", "verified", "needs_review", "rejected"], ""));
  const [promoted, setPromoted] = useUrlState("promoted", urlParam.oneOf(["all", "promoted", "not"] as const, "all"));
  // One company's people: /v2/people?companyId=42, the company page's "Open in
  // People" (audit 2026-10-20, F36). A saved search can keep it, like any pill.
  const [companyId, setCompanyId] = useUrlState("companyId", urlParam.id());
  const companyRecordQ = trpc.accounts.get.useQuery({ id: companyId ?? 0 }, { enabled: companyId != null, staleTime: 60_000 });
  const companyName = (companyRecordQ.data as { name?: string } | null | undefined)?.name ?? (companyId ? `Company #${companyId}` : "");
  const [page, setPage] = useUrlState("page", urlParam.int(1));
  const perPage = 50;

  // ── client refinement filters (narrow the loaded page) ──
  // Seedable from the URL: /v2/people?q=jane doe. Used by the /contacts/:id
  // redirect when a contact has no linked person yet — it lands here with the
  // name searched rather than dead-ending — and by anything else that wants
  // to deep-link into a filtered People list.
  const [search, setSearch] = useUrlState("q", urlParam.string());
  const [titleQ, setTitleQ] = useUrlState("title", urlParam.string());
  const [companyQ, setCompanyQ] = useUrlState("company", urlParam.string());
  const [locationQ, setLocationQ] = useUrlState("location", urlParam.string());
  const [industryQ, setIndustryQ] = useUrlState("industry", urlParam.string());
  const [educationQ, setEducationQ] = useUrlState("education", urlParam.string());
  const [linkedinQ, setLinkedinQ] = useUrlState("linkedin", urlParam.string());
  const [enrolled, setEnrolled] = useUrlState("enrolled", urlParam.oneOf(["all", "yes", "no"] as const, "all"));
  const [hasPhone, setHasPhone] = useUrlState("hasPhone", urlParam.bool());
  const [hasLinkedin, setHasLinkedin] = useUrlState("hasLinkedin", urlParam.bool());
  const [tiers, setTiers] = useUrlState("tier", urlParam.set());
  const [seniorities, setSeniorities] = useUrlState("seniority", urlParam.set());
  // Only ratings there are: the server refuses the whole list over a word it doesn't know.
  const [fitWords, setFitWords] = useUrlState("fit", urlParam.set());
  const fits = useMemo(() => fitFilters(fitWords), [fitWords]);
  const toggleFit = (id: FitFilter) => { setFitWords(new Set(fits.includes(id) ? fits.filter((f) => f !== id) : [...fits, id])); };
  const [outreachWords, setOutreachWords] = useUrlState("outreach", urlParam.set());
  const outreach = useMemo(() => outreachFilters(outreachWords), [outreachWords]);
  const toggleOutreach = (id: OutreachFilter) => { setOutreachWords(new Set(outreach.includes(id) ? outreach.filter((o) => o !== id) : [...outreach, id])); };

  // ── sort (field + direction, applied by the Sort popover) ──
  const [sortField, setSortField] = useUrlState<SortField>("sort", urlParam.oneOf(SORT_FIELD_VALUES, "relevance"));
  const [sortDir, setSortDir] = useUrlState<SortDir>("dir", urlParam.oneOf(["asc", "desc"] as const, "desc"));

  // ── view / column state ──
  const [visibleColumns, setVisibleColumns] = useState<ColumnKey[]>(DEFAULT_COLUMNS);
  // Saved searches are SERVER state (migration 0185). They were useState here,
  // so "Save as new search" wrote a row into memory and nothing else: none
  // survived a navigation, let alone an F5 or a second device.
  const viewsQ = trpc.savedSearches.list.useQuery({ surface: "people" });
  const views = useMemo<SavedView[]>(
    () => [SYSTEM_DEFAULT_VIEW].concat((viewsQ.data ?? []).map(rowToSavedView)),
    [viewsQ.data],
  );
  const [activeViewId, setActiveViewId] = useState("default");
  // A DEEP LINK WINS over the remembered search. Data Health's "Fix now" cards
  // land on /v2/people?missingEmail=1 and /v2/people?emailStatus=invalid, and
  // the /contacts/:id redirect lands on ?q=<name>; restoring a saved search
  // over the top would quietly show a different population than the card that
  // sent the user here promised. Seeding `viewRestored` true is how the
  // one-shot restore below is skipped without a second flag.
  const [viewRestored, setViewRestored] = useState(
    // Any view filter in the address counts: a shared or refreshed view (U6).
    hasAnyParam(urlParams?.toString() ?? "", VIEW_FILTER_KEYS),
  );

  // ── view state ──
  const [hideFilters, setHideFilters] = useState(false);
  // Below md the filter rail is a sheet the toolbar's Filters button opens.
  const phone = useIsMobile();
  const [filtersSheet, setFiltersSheet] = useState(false);
  // The open person is in the address too (?person=), so a link opens them.
  const [selectedId, setSelectedId] = useUrlState("person", urlParam.id());
  const [photoBatchOpen, setPhotoBatchOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const canAdd = !useReadOnlyWorkspace();
  // Saved (in the workspace) or Net new (in the prospect sources), layout step 2.
  const [tab, setTab] = useUrlState("tab", urlParam.oneOf(["saved", "net-new"] as const, "saved"));
  // Discovery finds waiting for a decision: said on the Net new tab, where they are reviewed.
  const needsReviewQ = trpc.prospects.list.useQuery({ verificationStatus: "needs_review", perPage: 10, page: 1 });
  const needsReview = Number((needsReviewQ.data as { total?: number } | undefined)?.total ?? 0);
  const [checked, setChecked] = useState<Set<number>>(new Set());
  const [moreOpen, setMoreOpen] = useState(false);
  const [aiPrompt, setAiPrompt] = useState("");
  const [settings, setSettings] = useState<{ open: boolean; mode: "settings" | "create"; initialView?: "main" | "fields" | "filters" }>({
    open: false,
    mode: "settings",
  });
  const [pinned, setPinned] = useState<Set<string>>(new Set(["emailStatus", "jobTitles"]));
  const [openGroups, setOpenGroups] = useState<Set<string>>(
    new Set(["quick", "fitScore", "emailStatus", "jobTitles", ...(urlParams?.get("companyId") ? ["company"] : []), ...(urlParams?.get("outreach") ? ["outreach"] : [])]),
  );

  const toggleGroup = (id: string) =>
    setOpenGroups((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  const togglePin = (id: string) =>
    setPinned((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  const toggleIn = (set: Set<string>, setter: (s: Set<string>) => void, v: string) => {
    const next = new Set(set);
    next.has(v) ? next.delete(v) : next.add(v);
    setter(next);
  };

  // Debounce the text filters so server queries fire after typing settles
  // (not per keystroke). Changing any text filter resets to page 1.
  // Seeded from the address, so a restored view's first query is the right one.
  const [qText, setQText] = useState(() => ({ search, titleQ, companyQ, locationQ, industryQ, educationQ, linkedinQ }));
  useEffect(() => {
    const next = { search, titleQ, companyQ, locationQ, industryQ, educationQ, linkedinQ };
    // Unchanged (the first render, or a restored page): keep the page the
    // address names instead of resetting it to 1 (U6).
    if (JSON.stringify(next) === JSON.stringify(qText)) return;
    const t = setTimeout(() => {
      setQText(next);
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, titleQ, companyQ, locationQ, industryQ, educationQ, linkedinQ]);

  // ── server query ──
  // Client SortField → prospects.list sort enum. "relevance" is the server's
  // "fit", which is data confidence; the fit score sorts through sortByScore.
  // "employees" is the company's headcount, sorted on the server (R96); it
  // mapped to the company name.
  const SERVER_SORT: Record<SortField, "fit" | "name" | "title" | "company" | "email" | "phone" | "industry" | "employees"> = {
    relevance: "fit", fit: "fit", name: "name", title: "title", emails: "email",
    company: "company", phone: "phone", employees: "employees", industries: "industry",
  };
  // Tier / seniority / sort are whole-dataset (server) filters — reset paging
  // whenever they change so Total + page 1 reflect the new query.
  useEffect(() => { setPage(1); }, [tiers, seniorities, fits, outreach, sortField, sortDir]);
  const listQuery = {
    page,
    perPage,
    emailStatus: emailStatus || undefined,
    // The server predicate is three-valued: true → IS NOT NULL, false → IS
    // NULL, undefined → no filter. "Missing email" is the false branch.
    hasEmail: missingEmail ? false : (hasEmail || undefined),
    verificationStatus: (verification || undefined) as any,
    promoted: promoted === "promoted" ? true : promoted === "not" ? false : undefined,
    companyId: companyId ?? undefined,
    enrolled: enrolled === "all" ? undefined : enrolled,
    search: qText.search || undefined,
    titleQ: qText.titleQ || undefined,
    companyQ: qText.companyQ || undefined,
    locationQ: qText.locationQ || undefined,
    industryQ: qText.industryQ || undefined,
    educationQ: qText.educationQ || undefined,
    linkedinQ: qText.linkedinQ || undefined,
    tiers: tiers.size ? ([...tiers] as ("high" | "medium" | "low")[]) : undefined,
    seniorities: seniorities.size ? [...seniorities] : undefined,
    fits: fits.length ? fits : undefined,
    outreach: outreach.length ? outreach : undefined,
    hasPhone: hasPhone || undefined,
    hasLinkedin: hasLinkedin || undefined,
    sortField: SERVER_SORT[sortField],
    sortDir,
    sortByScore: sortField === "fit" ? sortDir : undefined,
  };
  // The previous page stays on screen while the next one loads, pager and all
  // (audit 2026-10-20, U28): a page turn dropped to the skeleton and hid the pager.
  const { data, isLoading, isPlaceholderData, error, refetch } = trpc.prospects.list.useQuery(listQuery, { placeholderData: (prev) => prev });
  // "Select all N matching" (audit 2026-10-20, F30): the selection becomes
  // the list's filter, and the bulk actions run on the server by it.
  const [matchingAll, setMatchingAll] = useState(false);
  // A new search, filter, sort or page is a new set of rows; a selection
  // made on the old one must not ride along to the bulk actions (R4).
  useClearOnChange(listQuery, () => { setChecked(new Set()); setMatchingAll(false); });
  // The filter "all matching" means: the list's query without its paging or sort.
  const { page: _page, perPage: _perPage, sortField: _sortField, sortDir: _sortDir, sortByScore: _sortByScore, ...matchFilter } = listQuery;

  const total = data?.total ?? 0;
  const pageRows = (data?.data ?? []) as Prospect[];

  // ── no client refinement ──
  // EVERY filter is server-side now, including the contact-info checkboxes,
  // which used to drop rows from the visible page while total/pagination
  // ignored them — a filter either narrows the whole view or it lies.
  const rows = pageRows;

  const onPage = useMemo(() => rows.find((r) => r.id === selectedId) ?? pageRows.find((r) => r.id === selectedId) ?? null, [rows, pageRows, selectedId]);
  // A shared ?person= link names someone who may not be on this page: read
  // them by id so the panel still opens on them (U6).
  const linkedPersonQ = trpc.prospects.get.useQuery({ id: selectedId ?? 0 }, { enabled: selectedId != null && !onPage });
  const selected = onPage ?? ((selectedId != null && linkedPersonQ.data ? linkedPersonQ.data : null) as Prospect | null);

  // Compact LinkedIn change indicators for the visible rows (batched — returns
  // only prospects that have unacknowledged updates, so the table stays light).
  const visibleIds = useMemo(() => rows.map((r) => r.id), [rows]);
  const { data: liSummaries } = trpc.linkedinEnrichment.getChangeSummaries.useQuery(
    { prospectIds: visibleIds },
    { enabled: visibleIds.length > 0 },
  );
  const liSummaryMap = useMemo(
    () => new Map((liSummaries ?? []).map((s: any) => [s.prospect_id, s])),
    [liSummaries],
  );
  // Where each visible person is right now — the "In: campaign" chip
  // (seams audit, phase 2). One batched call per page, same shape as the
  // LinkedIn indicators above; returns only people who are in something.
  const { data: enrollmentMap } = trpc.prospects.enrollmentsFor.useQuery(
    { ids: visibleIds },
    { enabled: visibleIds.length > 0 },
  );

  // Velocity Priority Scores for the visible rows (batched). Drives the Score
  // column badge; the popover fetches the full breakdown lazily on open.
  const { data: scoreData } = trpc.scoring.scoreMap.useQuery(
    { objectType: "person", ids: visibleIds },
    { enabled: visibleIds.length > 0, staleTime: 30_000 },
  );
  const scoreMap = useMemo(
    () => new Map(Object.entries((scoreData?.fit ?? {}) as Record<string, { normalized: number; rating: string }>)
      .map(([id, v]) => [Number(id), { score: v.normalized, rating: v.rating }])),
    [scoreData],
  );

  // stats — whole-dataset counts from the server (they exclude the
  // saved-status filter itself, so the three tiles always partition the same
  // population). The old version counted Net new/Saved on the LOADED PAGE
  // while Total spanned the dataset: "Net new 50" was just the page size.
  const savedCount = (data as any)?.savedCount ?? 0;
  const netNewCount = (data as any)?.netNewCount ?? 0;

  // whether any *server-backed* filter is set — distinguishes "no results for
  // this query" (show the adjust-filters state) from "empty workspace".
  const serverFilterActive = !!(
    fits.length || outreach.length || tiers.size || seniorities.size || missingEmail || hasPhone || hasLinkedin ||
    emailStatus || hasEmail || verification || promoted !== "all" || enrolled !== "all" || companyId ||
    qText.search || qText.titleQ || qText.companyQ || qText.locationQ || qText.industryQ || qText.educationQ || qText.linkedinQ
  );

  // active filter count for "Clear all" / "Hide filters" / Search settings
  // missingEmail is a server filter like hasEmail — leaving it out of the
  // count/pills/clearAll made "Clear all" claim zero filters while the list
  // stayed filtered to email-less people (audit 2026-09-20).
  const activeCount =
    (emailStatus ? 1 : 0) +
    (hasEmail ? 1 : 0) +
    (missingEmail ? 1 : 0) +
    (verification ? 1 : 0) +
    (promoted !== "all" ? 1 : 0) +
    (companyId ? 1 : 0) +
    (search ? 1 : 0) +
    (titleQ ? 1 : 0) +
    (companyQ ? 1 : 0) +
    (locationQ ? 1 : 0) +
    (industryQ ? 1 : 0) +
    (educationQ ? 1 : 0) +
    (linkedinQ ? 1 : 0) +
    (enrolled !== "all" ? 1 : 0) +
    (hasPhone ? 1 : 0) +
    (hasLinkedin ? 1 : 0) +
    tiers.size +
    fits.length +
    outreach.length +
    seniorities.size;

  // applied filters for the Search-settings → Filters panel (removable pills)
  const appliedFilters = useMemo<AppliedFilter[]>(() => {
    const f: AppliedFilter[] = [];
    if (emailStatus) f.push({ id: "emailStatus", group: "Email Status", label: cap(emailStatus) });
    if (hasEmail) f.push({ id: "hasEmail", group: "Email Status", label: "Has email" });
    if (missingEmail) f.push({ id: "missingEmail", group: "Email Status", label: "Missing email" });
    if (verification) f.push({ id: "verification", group: "Stage", label: cap(verification) });
    if (promoted !== "all") f.push({ id: "promoted", group: "Lead or contact", label: promoted === "promoted" ? "A lead or contact" : "Not yet a lead or contact" });
    if (companyId) f.push({ id: "companyId", group: "Company", label: companyName });
    if (enrolled !== "all") f.push({ id: "enrolled", group: "Sequence", label: enrolled === "yes" ? "In a sequence" : "Not in a sequence" });
    if (qText.search) f.push({ id: "search", group: "Keywords", label: qText.search });
    if (qText.titleQ) f.push({ id: "titleQ", group: "Job titles", label: qText.titleQ });
    if (qText.companyQ) f.push({ id: "companyQ", group: "Company", label: qText.companyQ });
    if (qText.locationQ) f.push({ id: "locationQ", group: "Location", label: qText.locationQ });
    if (qText.industryQ) f.push({ id: "industryQ", group: "Industry", label: qText.industryQ });
    if (qText.educationQ) f.push({ id: "educationQ", group: "Education", label: qText.educationQ });
    if (qText.linkedinQ) f.push({ id: "linkedinQ", group: "Work URLs", label: qText.linkedinQ });
    if (hasPhone) f.push({ id: "hasPhone", group: "Contact info", label: "Has phone" });
    if (hasLinkedin) f.push({ id: "hasLinkedin", group: "Contact info", label: "Has LinkedIn" });
    fits.forEach((r) => f.push({ id: `fit:${r}`, group: "Fit score", label: FIT_FILTERS.find((x) => x.id === r)!.label }));
    outreach.forEach((o) => f.push({ id: `outreach:${o}`, group: "Outreach", label: OUTREACH_FILTERS.find((x) => x.id === o)!.label }));
    tiers.forEach((t) => f.push({ id: `tier:${t}`, group: "Data confidence", label: cap(t) }));
    seniorities.forEach((s) => f.push({ id: `sen:${s}`, group: "Management level", label: cap(s) }));
    return f;
  }, [emailStatus, hasEmail, missingEmail, verification, promoted, companyId, companyName, enrolled, qText, hasPhone, hasLinkedin, tiers, fits, outreach, seniorities]);

  const removeFilter = (id: string) => {
    // Dropping a filter means the table is no longer the saved search, so the
    // picker must stop claiming it is. A button reading "Q4 VPs" over a list
    // that is not Q4 VPs is a promise the screen is not keeping.
    setActiveViewId("default");
    if (id.startsWith("fit:")) { setFitWords(new Set(fits.filter((f) => f !== id.slice(4)))); return; }
    if (id.startsWith("outreach:")) { setOutreachWords(new Set(outreach.filter((o) => o !== id.slice(9)))); return; }
    if (id.startsWith("tier:")) { const v = id.slice(5); setTiers((p) => { const n = new Set(p); n.delete(v); return n; }); return; }
    if (id.startsWith("sen:")) { const v = id.slice(4); setSeniorities((p) => { const n = new Set(p); n.delete(v); return n; }); return; }
    switch (id) {
      case "emailStatus": setEmailStatus(""); resetPage(); break;
      case "hasEmail": setHasEmail(false); resetPage(); break;
      case "missingEmail": setMissingEmail(false); resetPage(); break;
      case "verification": setVerification(""); resetPage(); break;
      case "promoted": setPromoted("all"); resetPage(); break;
      case "companyId": setCompanyId(null); resetPage(); break;
      case "enrolled": setEnrolled("all"); resetPage(); break;
      case "search": setSearch(""); break;
      case "titleQ": setTitleQ(""); break;
      case "companyQ": setCompanyQ(""); break;
      case "locationQ": setLocationQ(""); break;
      case "industryQ": setIndustryQ(""); break;
      case "educationQ": setEducationQ(""); break;
      case "linkedinQ": setLinkedinQ(""); break;
      case "hasPhone": setHasPhone(false); break;
      case "hasLinkedin": setHasLinkedin(false); break;
    }
  };

  const clearAll = () => {
    setEmailStatus(""); setHasEmail(false); setMissingEmail(false); setVerification(""); setPromoted("all"); setCompanyId(null);
    setSearch(""); setTitleQ(""); setCompanyQ(""); setLocationQ(""); setIndustryQ(""); setEducationQ("");
    setLinkedinQ(""); setEnrolled("all");
    setHasPhone(false); setHasLinkedin(false); setTiers(new Set()); setFitWords(new Set()); setOutreachWords(new Set()); setSeniorities(new Set());
    setPage(1);
    // Same reason as removeFilter: an unfiltered table is not the saved search.
    setActiveViewId("default");
  };

  // changing a server filter should reset to page 1
  const resetPage = () => setPage(1);

  // ── saved searches (server-backed, private per user — migration 0185) ──
  const utils = trpc.useUtils();
  const saveView = trpc.savedSearches.save.useMutation({
    onSuccess: (r) => {
      utils.savedSearches.list.invalidate();
      setActiveViewId(String(r.id));
      toast.success("Search saved");
    },
    onError: (e) => toast.error(e.message),
  });
  const removeView = trpc.savedSearches.remove.useMutation({
    // Only the DELETED search loses the label — deleting a search you are not
    // currently on must not silently switch the one you are.
    onSuccess: (_r, vars) => {
      utils.savedSearches.list.invalidate();
      setActiveViewId((cur) => (cur === String(vars.id) ? "default" : cur));
    },
    onError: (e) => toast.error(e.message),
  });
  // meta: { silentError: true } — a failed "remember where I was" stamp costs
  // the user nothing and must not shout at them mid-click.
  const markApplied = trpc.savedSearches.markApplied.useMutation({ meta: { silentError: true } });
  // Choosing the Default view is remembered too (R59), the same quiet way.
  const clearApplied = trpc.savedSearches.clearApplied.useMutation({ meta: { silentError: true } });

  /** What the page is showing right now, in the stored vocabulary. Only the
   *  ACTIVE filters go in, so a round trip through normalizeViewConfig is the
   *  identity rather than a config full of "all"/"" placeholders. */
  const currentViewConfig = (): ViewConfig => {
    const filters: ViewFilters = {};
    if (emailStatus) filters.emailStatus = emailStatus;
    if (hasEmail) filters.hasEmail = true;
    if (missingEmail) filters.missingEmail = true;
    if (verification) filters.verification = verification;
    if (promoted !== "all") filters.promoted = promoted;
    if (enrolled !== "all") filters.enrolled = enrolled;
    if (search) filters.search = search;
    if (titleQ) filters.titleQ = titleQ;
    if (companyQ) filters.companyQ = companyQ;
    if (locationQ) filters.locationQ = locationQ;
    if (industryQ) filters.industryQ = industryQ;
    if (educationQ) filters.educationQ = educationQ;
    if (linkedinQ) filters.linkedinQ = linkedinQ;
    if (hasPhone) filters.hasPhone = true;
    if (hasLinkedin) filters.hasLinkedin = true;
    // Array.from, never [...set] — a Set spread is TS2802 at this target.
    // The Data confidence checkboxes are the only writers, so the cast is safe here
    // the same way the prospects.list call's is.
    if (tiers.size) filters.tiers = Array.from(tiers) as TierValue[];
    if (fits.length) filters.fits = fits;
    if (outreach.length) filters.outreach = outreach;
    if (seniorities.size) filters.seniorities = Array.from(seniorities);
    if (companyId) filters.companyId = companyId;
    return { columns: visibleColumns, filters, sort: { field: sortField, dir: sortDir } };
  };

  /**
   * Applying a search restores the WHOLE page, not just its columns — columns
   * were all a view ever carried, which is why "my saved search" never showed
   * the same people twice.
   *
   * `stamp` is false on the one-shot restore below: re-stamping on every page
   * load is a write nobody asked for.
   */
  const applyView = (v: SavedView, stamp = true) => {
    const f = v.config.filters;
    setActiveViewId(v.id);
    setVisibleColumns(v.config.columns);
    setEmailStatus(f.emailStatus ?? "");
    setHasEmail(!!f.hasEmail);
    setMissingEmail(!!f.missingEmail);
    setVerification(f.verification ?? "");
    setPromoted(f.promoted ?? "all");
    setEnrolled(f.enrolled ?? "all");
    setHasPhone(!!f.hasPhone);
    setHasLinkedin(!!f.hasLinkedin);
    setTiers(new Set(f.tiers ?? []));
    setFitWords(new Set(f.fits ?? []));
    setOutreachWords(new Set(f.outreach ?? []));
    setSeniorities(new Set(f.seniorities ?? []));
    setCompanyId(f.companyId ?? null);
    setSearch(f.search ?? "");
    setTitleQ(f.titleQ ?? "");
    setCompanyQ(f.companyQ ?? "");
    setLocationQ(f.locationQ ?? "");
    setIndustryQ(f.industryQ ?? "");
    setEducationQ(f.educationQ ?? "");
    setLinkedinQ(f.linkedinQ ?? "");
    // The server query reads qText, which the 300 ms debounce writes. Without
    // this DIRECT write the table shows the PREVIOUS search's people for a
    // third of a second and then flips — "the saved search showed the wrong
    // people" is that bug wearing a stopwatch.
    setQText({
      search: f.search ?? "", titleQ: f.titleQ ?? "", companyQ: f.companyQ ?? "",
      locationQ: f.locationQ ?? "", industryQ: f.industryQ ?? "",
      educationQ: f.educationQ ?? "", linkedinQ: f.linkedinQ ?? "",
    });
    setSortField(v.config.sort.field);
    setSortDir(v.config.sort.dir);
    setPage(1);
    if (stamp && !v.system) markApplied.mutate({ id: Number(v.id) });
    if (stamp && v.system) clearApplied.mutate({ surface: "people" });
  };

  const createSavedSearch = (name: string) => {
    if (!name) return;
    saveView.mutate({ surface: "people", name, config: currentViewConfig() });
  };
  /** The edit path. Without it the only way to change a saved search is
   *  delete-and-recreate, so every column or filter tweak made while one is
   *  active is discarded on the next navigation — the same complaint this
   *  table was created to end, one level down. */
  const updateSavedSearch = (v: SavedView) => {
    if (v.system) return;
    saveView.mutate({ id: Number(v.id), surface: "people", name: v.name, config: currentViewConfig() });
  };
  const removeSavedSearch = (v: SavedView) => {
    if (v.system) return;
    confirmAction({
      title: `Delete the saved view "${v.name}"?`,
      description: "The people in it are not affected.",
      consequence: { kind: "permanent" },
      confirmLabel: "Delete view",
    }, () => removeView.mutate({ id: Number(v.id) }));
  };

  // One-shot restore: come back to the search you were last on. Derived from
  // max(lastAppliedAt) rather than a stored isDefault flag, so two rows can
  // never both claim it. Runs once — after the first load the user's own
  // clicks own the picker, and a background refetch must not yank them back.
  useEffect(() => {
    if (viewRestored || !viewsQ.data) return;
    setViewRestored(true);
    // Indexes, not a running `row | null` — a `let` seeded with null and
    // reassigned inside a callback is narrowed to `never` after the loop,
    // which is a tsc error rather than a runtime one.
    const rows = viewsQ.data;
    let bestIdx = -1;
    let bestAt = 0;
    rows.forEach((r, i) => {
      const at = r.lastAppliedAt ? new Date(r.lastAppliedAt).getTime() : 0;
      if (at > bestAt) { bestAt = at; bestIdx = i; }
    });
    if (bestIdx >= 0) applyView(rowToSavedView(rows[bestIdx]), false);
  }, [viewsQ.data, viewRestored]);

  // row quick-actions (Actions/Links columns): "open" navigates to the full
  // record; everything else opens the Quick Preview panel. Add-to-list,
  // sequence, enrich and mailto are real controls rendered inside the cell.
  const onAction = (action: string, p: Prospect) => {
    if (action === "open") { setLocation(`/prospects/${p.id}`); return; }
    setSelectedId(p.id);
  };

  const totalPages = Math.max(1, Math.ceil(total / perPage));
  const rangeStart = total === 0 ? 0 : (page - 1) * perPage + 1;
  const rangeEnd = Math.min(page * perPage, rangeStart + pageRows.length - 1);

  const allOnPageChecked = rows.length > 0 && rows.every((r) => checked.has(r.id));
  const toggleAll = () => {
    // Changing the page's ticks is a page selection again, not "all matching".
    setMatchingAll(false);
    setChecked((prev) => {
      const next = new Set(prev);
      if (allOnPageChecked) rows.forEach((r) => next.delete(r.id));
      else rows.forEach((r) => next.add(r.id));
      return next;
    });
  };

  /* ── pinned groups render first ── */
  const groupOrder = ["quick", "fitScore", "outreach", "sequence", "emailStatus", "verification", "saved", "jobTitles", "seniority", "company", "location", "industry", "education", "linkedinUrl", "fit", "contactInfo"];

  // More Filters "+" → open THAT group in the rail and scroll to it. The
  // dialog used to be a static catalogue whose + icons did nothing.
  const pickFilterGroup = (gid: string) => {
    setMoreOpen(false);
    setOpenGroups((prev) => { const next = new Set(prev); next.add(gid); return next; });
    setTimeout(() => {
      document.querySelector(`[data-filter-group="${gid}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 80);
  };
  const orderedGroups = [...groupOrder].sort((a, b) => Number(pinned.has(b)) - Number(pinned.has(a)));

  /* ── render a single filter group by id ── */
  const renderGroup = (id: string) => {
    const common = {
      id,
      open: openGroups.has(id),
      pinned: pinned.has(id),
      onToggle: toggleGroup,
      onPin: togglePin,
    };
    switch (id) {
      case "quick":
        return (
          <FilterGroup key={id} {...common} label="Quick search" icon={Search} onPin={undefined}>
            <Input aria-label="Quick search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Name, title, company, email…"
              className="h-7 text-[13px]"
            />
          </FilterGroup>
        );
      case "emailStatus":
        return (
          <FilterGroup key={id} {...common} label="Email status" icon={Mail} count={(emailStatus ? 1 : 0) + (hasEmail ? 1 : 0) + (missingEmail ? 1 : 0)}>
            <div className="space-y-0.5">
              {/* Reoon's verdict vocabulary — what the rows ACTUALLY hold.
                  This offered verified/unverified/unavailable (the schema
                  comment's stale wording) against an exact-match server
                  predicate, and ZERO rows in either workspace carry those
                  values, so the filter had never matched anything (checked
                  2026-08-17: 1,505 + 1,205 People, all four buckets below
                  populated, all three old ones empty). */}
              {[
                { v: "valid", l: "Valid" },
                { v: "accept_all", l: "Accept-all" },
                { v: "risky", l: "Risky" },
                { v: "invalid", l: "Invalid" },
                { v: "unknown", l: "Unknown" },
              ].map((o) => (
                <CheckRow
                  key={o.v}
                  checked={emailStatus === o.v}
                  onChange={() => { setEmailStatus(emailStatus === o.v ? "" : o.v); resetPage(); }}
                  label={o.l}
                />
              ))}
            </div>
            <div className="pt-1 border-t border-border/60">
              <CheckRow checked={hasEmail} onChange={() => { setHasEmail(!hasEmail); if (!hasEmail) setMissingEmail(false); resetPage(); }} label="Has an email address" />
              <CheckRow checked={missingEmail} onChange={() => { setMissingEmail(!missingEmail); if (!missingEmail) setHasEmail(false); resetPage(); }} label="Missing an email address" />
            </div>
          </FilterGroup>
        );
      case "verification":
        return (
          <FilterGroup key={id} {...common} label="Stage" icon={CheckCircle2} count={verification ? 1 : 0}>
            <div className="space-y-0.5">
              {[
                { v: "verified", l: "Verified" },
                { v: "needs_review", l: "Needs review" },
                // Archive sets this; archived people are hidden unless it is picked (R64).
                { v: "rejected", l: "Archived" },
              ].map((o) => (
                <CheckRow
                  key={o.v}
                  checked={verification === o.v}
                  onChange={() => { setVerification(verification === o.v ? "" : o.v); resetPage(); }}
                  label={o.l}
                />
              ))}
            </div>
          </FilterGroup>
        );
      case "saved":
        // "Saved" and "Net new" are the page's tabs since layout step 2, so
        // this filter says what it counts in its own words: whether the
        // person is a lead or a contact yet (R56).
        return (
          <FilterGroup key={id} {...common} label="Lead or contact" icon={Bookmark} count={promoted !== "all" ? 1 : 0}>
            <div className="space-y-0.5">
              {[
                { v: "all", l: "Any" },
                // The server's "saved" is a lead OR a contact, as the tile says (R56).
                { v: "promoted", l: "A lead or contact" },
                { v: "not", l: "Not yet a lead or contact" },
              ].map((o) => (
                <CheckRow
                  key={o.v}
                  checked={promoted === o.v}
                  onChange={() => { setPromoted(o.v as any); resetPage(); }}
                  label={o.l}
                />
              ))}
            </div>
          </FilterGroup>
        );
      case "jobTitles":
        return (
          <FilterGroup key={id} {...common} label="Job titles" icon={Briefcase} count={titleQ ? 1 : 0}>
            <Input aria-label="Job titles" value={titleQ} onChange={(e) => setTitleQ(e.target.value)} placeholder="e.g. VP of Sales" className="h-7 text-[13px]" />
          </FilterGroup>
        );
      case "seniority":
        return (
          <FilterGroup key={id} {...common} label="Management level" icon={Layers} count={seniorities.size}>
            <div className="space-y-0.5">
              {SENIORITY_OPTIONS.map((s) => (
                <CheckRow key={s} checked={seniorities.has(s)} onChange={() => toggleIn(seniorities, setSeniorities, s)} label={cap(s)} />
              ))}
            </div>
          </FilterGroup>
        );
      case "company":
        return (
          <FilterGroup key={id} {...common} label="Company" icon={Building2} count={(companyQ ? 1 : 0) + (companyId ? 1 : 0)}>
            {companyId != null && (
              <div className="flex items-center gap-1.5 rounded-md border bg-muted/40 px-2 py-1 text-xs">
                <span className="min-w-0 flex-1 truncate">People at <strong>{companyName}</strong></span>
                <button type="button" aria-label="Show every company's people" onClick={() => removeFilter("companyId")} className="shrink-0 text-muted-foreground hover:text-foreground"><X className="size-3.5" /></button>
              </div>
            )}
            <Input aria-label="Company" value={companyQ} onChange={(e) => setCompanyQ(e.target.value)} placeholder="Company name…" className="h-7 text-[13px]" />
          </FilterGroup>
        );
      case "location":
        return (
          <FilterGroup key={id} {...common} label="Location" icon={MapPin} count={locationQ ? 1 : 0}>
            <Input aria-label="Location" value={locationQ} onChange={(e) => setLocationQ(e.target.value)} placeholder="City, state, or country…" className="h-7 text-[13px]" />
          </FilterGroup>
        );
      case "industry":
        return (
          <FilterGroup key={id} {...common} label="Industry" icon={Globe} count={industryQ ? 1 : 0}>
            <Input aria-label="Industry" value={industryQ} onChange={(e) => setIndustryQ(e.target.value)} placeholder="Theirs or their company's…" className="h-7 text-[13px]" />
            <IndustryPicks value={industryQ} onPick={setIndustryQ} />
          </FilterGroup>
        );
      case "education":
        return (
          <FilterGroup key={id} {...common} label="Education" icon={GraduationCap} count={educationQ ? 1 : 0}>
            <Input aria-label="Education" value={educationQ} onChange={(e) => setEducationQ(e.target.value)} placeholder="School or university…" className="h-7 text-[13px]" />
            <p className="text-[11px] text-muted-foreground">Matches the prospect's school/university. Populated as prospects are enriched.</p>
          </FilterGroup>
        );
      case "fitScore":
        return (
          <FilterGroup key={id} {...common} label="Fit score" icon={Gauge} count={fits.length}>
            <div className="space-y-0.5">
              {FIT_FILTERS.map((o) => <CheckRow key={o.id} checked={fits.includes(o.id)} onChange={() => toggleFit(o.id)} label={o.label} />)}
            </div>
            <p className="text-[11px] text-muted-foreground">
              How good a fit by your workspace's own rules. <Link href="/v2/settings/fit-rules" className="underline underline-offset-2">See the fit rules</Link>
            </p>
          </FilterGroup>
        );
      case "outreach":
        return (
          <FilterGroup key={id} {...common} label="Outreach" icon={Send} count={outreach.length}>
            <div className="space-y-0.5">
              {OUTREACH_FILTERS.map((o) => <CheckRow key={o.id} checked={outreach.includes(o.id)} onChange={() => toggleOutreach(o.id)} label={o.label} />)}
            </div>
            <p className="text-[11px] text-muted-foreground">Sequences count as campaigns here. A campaign that left somebody out doesn't have them.</p>
          </FilterGroup>
        );
      case "fit":
        return (
          <FilterGroup key={id} {...common} label="Data confidence" icon={Target} count={tiers.size}>
            <div className="space-y-0.5">
              {[
                { v: "high", l: `High (${CONFIDENCE_HIGH}–100)` },
                { v: "medium", l: `Medium (${CONFIDENCE_MEDIUM}–${CONFIDENCE_HIGH - 1})` },
                { v: "low", l: `Low (0–${CONFIDENCE_MEDIUM - 1})` },
              ].map((o) => (
                <CheckRow key={o.v} checked={tiers.has(o.v)} onChange={() => toggleIn(tiers, setTiers, o.v)} label={o.l} />
              ))}
            </div>
            <p className="text-[11px] text-muted-foreground">How complete and well-sourced the record is, not how well the person matches your ICP.</p>
          </FilterGroup>
        );
      case "sequence":
        return (
          <FilterGroup key={id} {...common} label="Sequence" icon={Workflow} count={enrolled !== "all" ? 1 : 0}>
            <div className="space-y-0.5">
              {[
                { v: "all", l: "Any" },
                { v: "yes", l: "In a sequence" },
                { v: "no", l: "Not in a sequence" },
              ].map((o) => (
                <CheckRow
                  key={o.v}
                  checked={enrolled === o.v}
                  onChange={() => { setEnrolled(enrolled === o.v ? "all" : (o.v as "all" | "yes" | "no")); resetPage(); }}
                  label={o.l}
                />
              ))}
            </div>
          </FilterGroup>
        );
      case "linkedinUrl":
        return (
          <FilterGroup key={id} {...common} label="Work URLs" icon={ExternalLink} count={linkedinQ ? 1 : 0}>
            <Input aria-label="Work URLs" value={linkedinQ} onChange={(e) => setLinkedinQ(e.target.value)} placeholder="LinkedIn / work URL…" className="h-7 text-[13px]" />
          </FilterGroup>
        );
      case "contactInfo":
        return (
          <FilterGroup key={id} {...common} label="Contact info" icon={Phone} count={(hasPhone ? 1 : 0) + (hasLinkedin ? 1 : 0)}>
            <CheckRow checked={hasPhone} onChange={() => { setHasPhone(!hasPhone); resetPage(); }} label="Has a phone number" />
            <CheckRow checked={hasLinkedin} onChange={() => { setHasLinkedin(!hasLinkedin); resetPage(); }} label="Has a LinkedIn profile" />
          </FilterGroup>
        );
      default:
        return null;
    }
  };

  return (
    <Shell title="People">
      <div data-tour-id="people-table" className="flex flex-col h-full min-h-0" style={accentVars("people", accent)}>
        {/* Compact title row */}
        {/* People and Leads stay two lists by design (audit X6.3, 2026-11-08):
            this is the person database; a lead is an inbound enquiry still to
            be qualified. Said here so the two read as different jobs. */}
        <ListPageHeader
          icon={Users}
          title="People"
          accent={accent}
          purposeTestId="people-purpose"
          purpose={<>
            {/* The link comes first (2026-12-08): the line is cut to one row, and
                at 1024 it has about 300px, so a link at its end was never seen. */}
            Inbound enquiries are on{" "}
            <button type="button" className="underline hover:text-foreground" onClick={() => setLocation("/v2/inbound/leads")}>Leads</button>.{" "}
            Every person you have imported or sourced: the database outreach draws on.
          </>}
        >
          {canAdd && <Button size="sm" className="h-7 gap-1.5" onClick={() => setAdding(true)}><Plus className="size-3.5" /> Add a person</Button>}
          {/* The name search is the first thing on the Net new tab (layout step 2). */}
          <Button variant="outline" size="sm" className="h-7 gap-1.5" onClick={() => setTab("net-new")} data-people-name-lookup>
            <Search className="size-3.5" /> Look up by name
          </Button>
          <Button variant="outline" size="sm" className="h-7 gap-1.5" onClick={() => setPhotoBatchOpen(true)}>
            <ImagePlus className="size-3.5" /> Photos
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm" className="h-7 gap-1.5">
                <Upload className="size-3.5" /> Import <ChevronDown className="size-3 opacity-60" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => setLocation("/v2/data-enrichment?tab=import-contacts")}><Upload className="size-4 mr-2" /> Import a CSV</DropdownMenuItem>
              <DropdownMenuItem onClick={() => setLocation("/v2/data-enrichment?tab=linkedin-import")}><ExternalLink className="size-4 mr-2" /> Enrich from LinkedIn</DropdownMenuItem>
              <DropdownMenuItem onClick={() => setTab("net-new")}><Search className="size-4 mr-2" /> Find people not here yet</DropdownMenuItem>
              <DropdownMenuItem onClick={() => setLocation("/are")}><Sparkles className="size-4 mr-2" /> Auto-discover (Revenue Engine)</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </ListPageHeader>

        {/* Saved | Net new (layout step 2). */}
        <div {...tablistProps("People")} className="shrink-0 border-b border-border px-4 flex items-center gap-1 bg-card/40" data-people-tabs>
          {([
            { v: "saved" as const, l: "Saved", hint: "Everyone already in this workspace" },
            { v: "net-new" as const, l: "Net new", hint: "People in your prospect sources who are not here yet" },
          ]).map((t) => (
            <button {...tabProps(tab === t.v)} key={t.v} type="button" title={t.hint} onClick={() => setTab(t.v)}
              className={cn("relative px-3 py-2 text-[13px] whitespace-nowrap transition-colors", tab === t.v ? "font-semibold" : "text-muted-foreground hover:text-foreground")}
              style={tab === t.v ? { color: accentText(accent) } : undefined}>
              <span className="inline-flex items-center gap-1.5">
                {t.l}
                {t.v === "saved" && total > 0 && <span className="text-[11px] font-normal tabular-nums text-muted-foreground">{fmtNum(total)}</span>}
                {t.v === "net-new" && needsReview > 0 && (
                  <span className="text-[10px] font-semibold px-1 py-0.5 rounded-full tabular-nums" style={accentFill(accent)}
                    title={`${needsReview} discovered ${needsReview === 1 ? "person is" : "people are"} waiting for review`}>{needsReview}</span>
                )}
              </span>
              {tab === t.v && <span className="absolute inset-x-2 bottom-0 h-0.5 rounded-full" style={{ backgroundColor: accent }} />}
            </button>
          ))}
        </div>

        {tab === "net-new" ? <NetNewPanel /> : (
        /* body: filter rail | results | detail panel */
        <div className="flex flex-1 min-h-0">
          {/* ── filter rail (the fulcrum) ── */}
          {(phone || !hideFilters) && (
            <ResponsiveRail
              title="Filters"
              open={filtersSheet}
              onOpenChange={setFiltersSheet}
              className="w-64 shrink-0 border-r border-border flex-col min-h-0 bg-card/30"
            >
              {/* stats strip — each tile IS the saved-status filter: Total
                  clears it, Net new / Saved apply it, and the counts come
                  from the server across the whole filtered dataset so the
                  number on the tile is exactly what clicking it shows. */}
              <div className="grid grid-cols-3 gap-px bg-border/60 shrink-0">
                {[
                  { l: "All", v: fmtNum(netNewCount + savedCount), mode: "all" as const, title: "Show everyone" },
                  { l: "Lead/contact", v: fmtNum(savedCount), mode: "promoted" as const, title: "Show people who are already a lead or a contact" },
                  { l: "Not yet", v: fmtNum(netNewCount), mode: "not" as const, title: "Show people who are not a lead or a contact yet" },
                ].map((s) => (
                  <button
                    key={s.l}
                    type="button"
                    title={s.title}
                    onClick={() => { setPromoted(s.mode); resetPage(); }}
                    className={cn(
                      "bg-card px-2 py-1.5 text-center leading-tight transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-1",
                      promoted === s.mode && "ring-1 ring-inset",
                    )}
                    style={{
                      backgroundImage: `linear-gradient(180deg, ${accent}${promoted === s.mode ? "33" : "1f"}, transparent)`,
                      ...(promoted === s.mode ? { ["--tw-ring-color" as string]: accent } : {}),
                    }}
                  >
                    <div className="text-[13px] font-bold tabular-nums" style={{ color: accentText(accent) }}>{s.v}</div>
                    <div className="text-[10px] uppercase tracking-wide text-muted-foreground">{s.l}</div>
                  </button>
                ))}
              </div>

              {/* filter groups */}
              <div className="flex-1 min-h-0 overflow-y-auto">
                {orderedGroups.map((id) => renderGroup(id))}
              </div>

              {/* footer */}
              <div className="shrink-0 border-t border-border flex items-center justify-between px-3 py-2 bg-card">
                <button
                  type="button"
                  onClick={clearAll}
                  disabled={activeCount === 0}
                  className="text-xs text-muted-foreground hover:text-foreground disabled:opacity-40 inline-flex items-center gap-1"
                >
                  <X className="size-3.5" /> Clear all{activeCount ? ` (${activeCount})` : ""}
                </button>
                <button
                  type="button"
                  onClick={() => setMoreOpen(true)}
                  className="text-xs font-medium text-foreground hover:underline inline-flex items-center gap-1"
                >
                  <SlidersHorizontal className="size-3.5" /> More filters
                </button>
              </div>
            </ResponsiveRail>
          )}

          {/* ── centre column ── */}
          <section className="flex-1 min-w-0 flex flex-col min-h-0">
            {/* toolbar */}
            <div className="@container/tb shrink-0 border-b border-border px-3 py-1.5 flex items-center gap-x-0.5 gap-y-1 flex-wrap sm:flex-nowrap min-w-0 overflow-x-auto bg-card/40 [&_button]:h-7 [&_button]:px-1.5 [&_button]:gap-1 [&_button]:text-[11px] [&_button]:shrink-0 [&_button]:whitespace-nowrap [&_button_svg]:size-3">
              <DefaultViewMenu
                views={views}
                activeViewId={activeViewId}
                onSelect={applyView}
                onCreate={() => setSettings({ open: true, mode: "create" })}
                onUpdate={updateSavedSearch}
                onRemove={removeSavedSearch}
              />

              <Button variant="ghost" size="sm" className="gap-1.5" onClick={() => (phone ? setFiltersSheet(true) : setHideFilters((v) => !v))}>
                <Filter className="size-4" /> {phone ? "Filters" : `${hideFilters ? "Show" : "Hide"} filters`}{activeCount ? ` (${activeCount})` : ""}
              </Button>

              <div className="flex items-center gap-1.5 px-2 h-7 rounded-md border bg-background text-[11px] min-w-36 sm:min-w-[104px] flex-1 max-w-none sm:max-w-[160px]">
                <Search className="size-4 text-muted-foreground shrink-0" />
                <input aria-label="Search people"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="bg-transparent outline-none flex-1 min-w-0 text-[13px]"
                  placeholder="Search people"
                />
                {search && <button aria-label="Clear search" onClick={() => setSearch("")}><X className="size-3.5 text-muted-foreground" /></button>}
              </div>

              <div className="flex-1" />

              {/* On a phone these fold into one More menu (audit U8). From md up
                  Sort and Research with AI stay and the rest fold (2026-12-08):
                  five actions beside the search ran off the right edge. */}
              <HeaderActions bare keep={0} desktopKeep={2} label="More people actions">
                <SortMenu narrowLabel current={{ field: sortField, dir: sortDir }} onApply={(field, dir) => { setSortField(field); setSortDir(dir); }} />
                <ResearchAiMenu narrowLabel />
                <CreateWorkflowMenu />
                <Button variant="outline" size="sm" onClick={() => setSettings({ open: true, mode: "create" })}>Save as new search</Button>
                <Button variant="outline" size="sm" className="gap-1.5" onClick={() => setSettings({ open: true, mode: "settings" })}>
                  <Settings2 className="size-4" /> Search settings
                </Button>
              </HeaderActions>
            </div>

            {/* selection action bar */}
            {(checked.size > 0 || matchingAll) && (
              <SelectionToolbar
                selectedIds={[...checked]}
                onClear={() => { setChecked(new Set()); setMatchingAll(false); }}
                matching={matchingAll ? { filter: matchFilter, total } : undefined}
              />
            )}
            {/* Select all N matching (F30): offered once the whole page is selected
                and more match than the page shows. */}
            {(matchingAll || (allOnPageChecked && total > rows.length)) && (
              <div className="shrink-0 border-b border-border bg-muted/40 px-3 py-1.5 text-center text-xs" role="status">
                {matchingAll ? (
                  <>
                    All <strong>{fmtNum(total)}</strong> people matching these filters are selected.{" "}
                    <button type="button" className="font-medium underline underline-offset-2" onClick={() => { setMatchingAll(false); setChecked(new Set()); }}>Clear the selection</button>
                  </>
                ) : (
                  <>
                    All {rows.length} people on this page are selected.{" "}
                    <button type="button" className="font-medium underline underline-offset-2" onClick={() => setMatchingAll(true)}>Select all {fmtNum(total)} matching</button>
                  </>
                )}
              </div>
            )}

            {/* results / states */}
            <div className="flex-1 min-h-0 overflow-auto">
              {isLoading ? (
                <div className="p-3 space-y-2">
                  {Array.from({ length: 8 }).map((_, i) => (
                    <div key={i} className="h-12 rounded-md bg-muted/50 animate-pulse" />
                  ))}
                </div>
              ) : error ? (
                <div className="text-center py-20 px-4">
                  <p className="text-sm text-muted-foreground">Couldn’t load people. {error.message}</p>
                  <Button variant="outline" size="sm" className="mt-3" onClick={() => refetch()}>Retry</Button>
                </div>
              ) : total === 0 && !serverFilterActive ? (
                <AiEmptyState
                  prompt={aiPrompt}
                  setPrompt={setAiPrompt}
                  quick={{
                    highFit: () => { setTiers(new Set(["high"])); if (!openGroups.has("fit")) toggleGroup("fit"); },
                    hasEmail: () => { setHasEmail(true); resetPage(); },
                    // "valid" is the verdict rows hold; "verified" matched nobody (R59).
                    verified: () => { setEmailStatus("valid"); resetPage(); },
                    cLevel: () => { setSeniorities(new Set(["c-level", "vp"])); },
                  }}
                  onImport={() => setLocation("/v2/data-enrichment?tab=import-contacts")}
                  onDiscover={(q) => setLocation(q ? `/v2/people?tab=net-new&discover=${encodeURIComponent(q)}` : "/v2/people?tab=net-new")}
                />
              ) : rows.length === 0 ? (
                <div className="text-center py-20 px-4">
                  <div className="mx-auto size-12 rounded-full bg-secondary flex items-center justify-center mb-3">
                    <Filter className="size-5 text-muted-foreground" />
                  </div>
                  <h3 className="text-sm font-semibold">No people match these filters</h3>
                  <p className="text-sm text-muted-foreground mt-1">Try loosening the filters on the left.</p>
                  <Button variant="outline" size="sm" className="mt-3" onClick={clearAll}>Clear all filters</Button>
                </div>
              ) : phone ? (
                // One card per person on a phone, from the table's own cells (audit U8).
                <RecordCards
                  label="People"
                  rows={rows}
                  rowKey={(p) => p.id}
                  busy={isPlaceholderData}
                  primary={(p) => COLUMN_REGISTRY.name.cell(p, { onAction, changeSummary: liSummaryMap.get(p.id), scoreCell: scoreMap.get(p.id), enrollments: enrollmentMap })}
                  footer={(p) => COLUMN_REGISTRY.actions.cell(p, { onAction })}
                  fields={visibleColumns.filter((k) => k !== "name" && k !== "actions").map((k) => ({
                    key: k,
                    label: COLUMN_REGISTRY[k].label,
                    empty: (p: Prospect) => COLUMN_REGISTRY[k].empty?.(p, { scoreCell: scoreMap.get(p.id) }) ?? false,
                    render: (p: Prospect) => COLUMN_REGISTRY[k].cell(p, { onAction, changeSummary: liSummaryMap.get(p.id), scoreCell: scoreMap.get(p.id), enrollments: enrollmentMap }),
                  }))}
                  onOpen={(p) => setSelectedId(p.id)}
                  selected={(p) => selectedId === p.id}
                  checked={(p) => matchingAll || checked.has(p.id)}
                  onCheck={(p) => (setMatchingAll(false), setChecked((prev) => {
                    const next = new Set(prev);
                    next.has(p.id) ? next.delete(p.id) : next.add(p.id);
                    return next;
                  }))}
                  checkLabel="Select person"
                  allChecked={allOnPageChecked}
                  onCheckAll={toggleAll}
                />
              ) : (
                <table className={cn("w-full border-separate border-spacing-0 text-[13px] transition-opacity", isPlaceholderData && "opacity-60")} aria-busy={isPlaceholderData}>
                  {/* Sticky axes live on the CELLS (not thead/tr): every th is
                      sticky-top; the checkbox + name cells are also sticky-left
                      so identity stays visible under horizontal scroll. Body
                      sticky cells use bg-inherit — row bg tokens are solid so
                      scrolled content never bleeds through. */}
                  <thead>
                    <tr className="text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                      <th className="sticky left-0 top-0 z-30 w-10 min-w-10 border-b border-border bg-card px-3 py-2">
                        <Checkbox aria-label="Select all on this page" checked={allOnPageChecked} onCheckedChange={toggleAll} className="size-3.5" />
                      </th>
                      {visibleColumns.map((key) => (
                        <th
                          key={key}
                          className={cn(
                            "sticky top-0 z-20 border-b border-border bg-card px-2 py-2 font-semibold whitespace-nowrap",
                            key === "name" && "left-10 z-30 min-w-[200px]",
                          )}
                        >
                          {COLUMN_REGISTRY[key].label}
                        </th>
                      ))}
                      <th className="sticky top-0 z-20 w-28 border-b border-border bg-card px-2 py-2">
                        <button
                          type="button"
                          onClick={() => setSettings({ open: true, mode: "settings", initialView: "fields" })}
                          className="inline-flex items-center gap-1 text-[11px] font-medium normal-case text-muted-foreground hover:text-foreground"
                        >
                          <Plus className="size-3.5" /> Add column
                        </button>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((p) => (
                      <tr
                        key={p.id}
                        {...pressable(() => setSelectedId(p.id), { row: true })}
                        className={cn(
                          "cursor-pointer bg-background transition-colors hover:bg-muted",
                          selectedId === p.id && "bg-muted",
                        )}
                      >
                        <td className="sticky left-0 z-10 w-10 min-w-10 border-b border-border/60 bg-inherit px-3 py-1.5" onClick={(e) => e.stopPropagation()}>
                          {selectedId === p.id && (
                            <span aria-hidden className="absolute inset-y-0 left-0 w-[3px]" style={{ backgroundColor: "var(--people-accent, var(--foreground))" }} />
                          )}
                          <Checkbox aria-label="Select person"
                            checked={matchingAll || checked.has(p.id)}
                            onCheckedChange={() =>
                              (setMatchingAll(false), setChecked((prev) => {
                                const next = new Set(prev);
                                next.has(p.id) ? next.delete(p.id) : next.add(p.id);
                                return next;
                              }))
                            }
                            className="size-3.5"
                          />
                        </td>
                        {visibleColumns.map((key) => (
                          <td
                            key={key}
                            className={cn(
                              "border-b border-border/60 px-2 py-1.5 align-middle",
                              key === "name" && "sticky left-10 z-10 bg-inherit",
                            )}
                          >
                            {COLUMN_REGISTRY[key].cell(p, { onAction, changeSummary: liSummaryMap.get(p.id), scoreCell: scoreMap.get(p.id), enrollments: enrollmentMap })}
                          </td>
                        ))}
                        <td className="border-b border-border/60 px-2 py-1.5" />
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            {/* pagination — count left, compact pager right, stuck under the table */}
            {total > 0 && (
              <div className="shrink-0 flex h-10 items-center justify-between border-t border-border bg-card/40 px-3 text-xs">
                <span className="text-muted-foreground tabular-nums">
                  {rangeStart} - {rangeEnd} of {fmtNum(total)}
                  {rows.length !== pageRows.length && <span className="ml-1">· {rows.length} shown</span>}
                </span>
                <div className="flex items-center gap-1">
                  <Button variant="outline" size="sm" className="h-7 gap-1 px-2 text-xs" disabled={page <= 1} onClick={() => { setPage((p) => Math.max(1, p - 1)); setChecked(new Set()); }}>
                    <ChevronLeft className="size-3.5" /> Prev
                  </Button>
                  <span className="min-w-12 text-center text-muted-foreground tabular-nums">{page} / {totalPages}</span>
                  <Button variant="outline" size="sm" className="h-7 gap-1 px-2 text-xs" disabled={page >= totalPages} onClick={() => { setPage((p) => Math.min(totalPages, p + 1)); setChecked(new Set()); }}>
                    Next <ChevronRight className="size-3.5" />
                  </Button>
                </div>
              </div>
            )}
          </section>

          {/* ── detail panel ── */}
          {selected && (
            <DetailPanel
              // One panel per person (R95): its Enrich fully must not finish
              // against whoever is selected by then.
              key={selected.id}
              p={selected}
              onClose={() => setSelectedId(null)}
              onOpenFull={() => setLocation(`/prospects/${selected.id}`)}
            />
          )}
        </div>
        )}
      </div>

      <MoreFiltersDialog open={moreOpen} onClose={() => setMoreOpen(false)} count={total} onPick={pickFilterGroup} />
      <BatchPhotoUpload open={photoBatchOpen} onClose={() => setPhotoBatchOpen(false)} />
      {adding && <AddPersonDialog onClose={() => setAdding(false)} />}
      <SearchSettingsSheet
        open={settings.open}
        onOpenChange={(o) => setSettings((s) => ({ ...s, open: o }))}
        mode={settings.mode}
        initialView={settings.initialView}
        columns={visibleColumns}
        onColumnsChange={setVisibleColumns}
        filters={appliedFilters}
        onRemoveFilter={removeFilter}
        onCreateSearch={createSavedSearch}
      />
    </Shell>
  );
}

/* ─────────────────── Quick Preview panel (detail panel) ───────────────── */

const fmtShortDate = (d: string | Date | null | undefined) => {
  if (!d) return null;
  const dt = typeof d === "string" ? new Date(d) : d;
  if (Number.isNaN(dt.getTime())) return null;
  return dt.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
};

function DetailPanel({ p, onClose, onOpenFull }: { p: Prospect; onClose: () => void; onOpenFull: () => void }) {
  const sourceNames = useSourceNames();
  // A 384 px panel beside the table on a desktop; the whole screen on a phone (R78).
  // The list row (p) renders instantly; the full record carries the resolved
  // profile_image (stripped from search results) so the avatar can show here.
  const { data: full } = trpc.prospects.get.useQuery({ id: p.id });
  // Enrichment record powers Recent activity (field-change history + current
  // company) and the Professional summary (LinkedIn About / headline).
  const { data: enr } = trpc.linkedinEnrichment.getProspectEnrichment.useQuery({ prospectId: p.id });
  const utils = trpc.useUtils();
  const enrichBudgets = useSourceBudgets();
  const enrichFull = trpc.prospects.enrichFull.useMutation({
    onSuccess: (r, vars) => {
      const changed = (r.decisions as Array<{ action: string; field: string }>).filter((x) => x.action === "filled" || x.action === "replaced");
      const corroborated = (r.decisions as Array<{ action: string }>).filter((x) => x.action === "corroborated").length;
      toast.success(
        changed.length
          ? `Enriched — ${changed.map((x) => x.field).join(", ")} updated${corroborated ? `, ${corroborated} confirmed` : ""}`
          : corroborated
            ? `Profile confirmed — ${corroborated} field(s) corroborated, nothing needed changing`
            : "Nothing new found — all sources checked",
        { description: Object.entries(r.phases as Record<string, string>).map(([k, v]) => `${k}: ${v}`).join(" · ").slice(0, 200) },
      );
      if (r.queuedLinkedInJob) toast("LinkedIn profile lookup queued — profile fields land shortly");
      // The person the run was for, from its own input (R95).
      invalidatePeopleReads(utils);
      utils.linkedinEnrichment.getProspectEnrichment.invalidate({ prospectId: vars.prospectId });
    },
    onError: (e2) => toast.error(e2.message),
  });
  const d = (full ?? p) as Prospect & { profile_image?: any; fieldProvenance?: unknown };
  const e = (enr as any)?.enrichment;
  const history = ((enr as any)?.history ?? []) as any[];
  const loc = [d.city, d.state, d.country].filter(Boolean).join(", ");
  const fullName = `${d.firstName} ${d.lastName}`.trim();

  const activity: { label: string; sub?: string | null }[] = [];
  if (e?.currentCompanyName || d.company) {
    activity.push({
      label: `Current company — ${e?.currentCompanyName ?? d.company}`,
      sub: e?.currentCompanyStartDate ? `Since ${fmtShortDate(e.currentCompanyStartDate)}` : null,
    });
  }
  for (const h of history.slice(0, 4)) {
    activity.push({
      label: `${cap(String(h.fieldName ?? h.changeType ?? "profile"))} updated${h.newValue ? ` → ${h.newValue}` : ""}`,
      sub: fmtShortDate(h.detectedAt),
    });
  }
  const summary: string | null = e?.summaryAbout || e?.linkedinHeadline || null;

  return (
    <ResponsiveRail
      title="Quick Preview"
      side="right"
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      className="w-96 shrink-0 border-l border-border flex-col min-h-0 bg-card shadow-lg"
      sheetClassName="w-full max-w-none sm:max-w-md"
      ownHeader
    >
      {/* panel header */}
      <div className="relative shrink-0 flex h-11 items-center justify-between border-b border-border px-4">
        <span aria-hidden className="absolute inset-x-0 top-0 h-0.5" style={{ backgroundColor: "var(--people-accent, var(--foreground))" }} />
        <span className="text-sm font-semibold">Quick Preview</span>
        <button onClick={onClose} className="rounded-md p-1 text-muted-foreground hover:text-foreground" aria-label="Close preview">
          <X className="size-4" />
        </button>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto">
        {/* identity */}
        <div className="flex flex-col items-center gap-2 border-b border-border/60 bg-muted/30 px-4 pb-4 pt-5 text-center">
          <ProspectAvatar image={(full as any)?.profile_image ?? p.profile_image} name={fullName} size="lg" />
          <div className="min-w-0 w-full px-2">
            <div className="flex items-center justify-center gap-1.5 min-w-0">
              <span className="truncate text-base font-semibold leading-tight">{fullName}</span>
              {d.linkedinUrl ? (
                <a
                  href={d.linkedinUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  title="Open LinkedIn profile"
                  className="tap inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[3px] bg-[#0A66C2] text-[10px] font-bold leading-none text-white hover:opacity-80"
                >
                  in
                </a>
              ) : null}
            </div>
            <div className="truncate text-sm text-muted-foreground">{d.title || "—"}</div>
            {d.company ? <div className="mt-0.5 truncate text-xs text-muted-foreground">{d.company}</div> : null}
          </div>
        </div>

        <div className="p-4 space-y-5 text-sm">
          <Section title="Outreach">
            <OutreachStanding personId={d.id} email={d.email} />
          </Section>

          <Section title="Recent activity">
            {activity.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                No activity captured yet — run Enrich via LinkedIn to pull the latest profile.
              </p>
            ) : (
              <div className="space-y-2">
                {activity.map((a, i) => (
                  <div key={i} className="flex gap-2">
                    <span
                      aria-hidden
                      className={cn("mt-1.5 size-1.5 shrink-0 rounded-full", i > 0 && "bg-border")}
                      style={i === 0 ? { backgroundColor: "var(--people-accent, var(--foreground))" } : undefined}
                    />
                    <div className="min-w-0">
                      <div className="truncate text-xs leading-snug" title={a.label}>{a.label}</div>
                      {a.sub ? <div className="text-[11px] text-muted-foreground">{a.sub}</div> : null}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Section>

          <Section title="Contact info">
            <Field icon={Mail} label="Email" value={d.email ? <EmailAddress email={d.email} name={fullName} className="hover:underline" /> : null} extra={<>{emailStatusBadge(d.emailStatus)}{genericInboxBadge(d.email)}</>} />
            {(d as any).catchAllEmail && (d as any).catchAllEmail !== d.email ? (
              <Field icon={Mail} label="Catch-all (generic inbox)" value={(d as any).catchAllEmail} />
            ) : null}
            <Field icon={Phone} label="Phone" value={d.phone} />
            <Field icon={MapPin} label="Location" value={loc || null} />
            {d.linkedinUrl ? (
              <a href={d.linkedinUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 text-blue-600 dark:text-blue-400 hover:underline">
                <ExternalLink className="size-4 shrink-0" /> <span className="truncate">LinkedIn profile</span>
              </a>
            ) : null}
          </Section>

          <Section title="Professional summary">
            {summary ? (
              <p className="whitespace-pre-line text-xs leading-relaxed text-foreground/90">{summary}</p>
            ) : (
              <p className="text-xs text-muted-foreground">
                No summary yet — enrich this prospect to pull their LinkedIn About section.
              </p>
            )}
          </Section>

          <Section title="Data confidence & signals">
            <div className="flex flex-wrap items-center gap-2">
              {fitBadge(d.confidenceScore)}
              {d.confidenceTier && <Badge variant="outline" className="text-[10px] capitalize">{d.confidenceTier} confidence</Badge>}
              {d.verificationStatus && <Badge variant="secondary" className="text-[10px] capitalize">{d.verificationStatus.replace(/_/g, " ")}</Badge>}
              {d.seniority && <Badge variant="outline" className="text-[10px] capitalize">{d.seniority}</Badge>}
            </div>
          </Section>

          <Section title="Company">
            {d.company ? (
              <div className="flex items-center gap-2 px-1 pb-1.5">
                <CompanyLogo name={d.company} domain={d.companyDomain} size="sm" />
                <span className="truncate text-[13px] font-medium">{d.company}</span>
              </div>
            ) : null}
            <Field icon={Building2} label="Company" value={d.company} />
            <Field icon={Globe} label="Domain" value={d.companyDomain} />
            <Field icon={Briefcase} label="Industry" value={d.companyIndustry || d.industry} />
            <Field icon={GraduationCap} label="Education" value={d.education} />
          </Section>

          <div className="rounded-lg border border-border p-3">
            <ProspectScoringPanel objectType="person" objectId={d.id} />
          </div>

          <LinkedInEnrichmentSummaryCard prospectId={d.id} />

          {/* Where each field's value came from — the provenance ledger the
              comprehensive pass maintains (source · confidence). */}
          {!!d.fieldProvenance && Object.keys(d.fieldProvenance as Record<string, unknown>).length > 0 && (
            <Section title="Data sources">
              <div className="flex flex-wrap gap-1.5">
                {Object.entries(d.fieldProvenance as Record<string, { source: string; confidence: number; verification?: string; corroboratedBy?: string[] }>).map(([field, prov]) => (
                  <span
                    key={field}
                    className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/40 px-2 py-0.5 text-[10px]"
                    title={sourceNames.text(`${field}: ${prov.source}${prov.verification ? ` (${prov.verification})` : ""}${prov.corroboratedBy?.length ? ` · corroborated by ${prov.corroboratedBy.join(", ")}` : ""} · confidence ${prov.confidence}`)}
                  >
                    <span className="text-foreground/90">{field}</span>
                    {/* A prospect source is "Source N" to members, whatever the ledger's own word for it (owner 2026-11-25). */}
                    <span className="text-muted-foreground">{sourceNames.text(prov.source.replace(/_/g, " "))}</span>
                    <span className="tabular-nums font-semibold" style={{ color: accentText(prov.confidence >= 85 ? "#059669" : prov.confidence >= 65 ? "#D97706" : "#DC2626") }}>
                      {prov.confidence}
                    </span>
                  </span>
                ))}
              </div>
            </Section>
          )}

          <FieldHistorySection prospectId={p.id} />
        </div>
      </div>

      <div className="shrink-0 border-t border-border p-3 space-y-2">
        <Button className="w-full gap-1.5" onClick={onOpenFull}><ExternalLink className="size-4" /> Open full record</Button>
        <Button
          variant="secondary"
          className="w-full gap-1.5"
          disabled={enrichFull.isPending}
          // What it can spend, said first (audit 2026-10-20, F8).
          onClick={() => confirmAction({ title: `Enrich ${fullName || "this person"} fully?`, cost: { kind: "enrichFully", people: 1, budgets: enrichBudgets.data }, confirmLabel: "Spend and enrich", destructive: false }, () => enrichFull.mutate({ prospectId: p.id }))}
        >
          {enrichFull.isPending ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
          {enrichFull.isPending ? "Enriching…" : "Enrich fully (all sources)"}
        </Button>
        <EnrichButton prospectIds={[p.id]} triggerType="open_profile_action" label="Enrich via LinkedIn" className="w-full" />
        {/* These two rendered as ordinary enabled buttons with NO onClick —
            clicking them did nothing at all. The real menus already existed
            and were already exported with a `trigger` prop for exactly this;
            they were simply never wired up here. */}
        <div className="grid grid-cols-2 gap-2">
          <AddToMenu
            prospectIds={[p.id]}
            trigger={<Button variant="outline" size="sm" className="gap-1.5 w-full"><Sparkles className="size-4" /> Add to…</Button>}
          />
          <AddToListMenu
            selectedIds={[p.id]}
            trigger={<Button variant="outline" size="sm" className="gap-1.5 w-full"><Bookmark className="size-4" /> Save</Button>}
          />
        </div>
      </div>
    </ResponsiveRail>
  );
}

/**
 * Old→new change timeline from prospect_field_history (migration 0156).
 * The section disappears entirely for rows with no recorded changes — the
 * table only starts filling once an enrichment REPLACES a value, so most
 * prospects legitimately have nothing to show.
 */
function FieldHistorySection({ prospectId }: { prospectId: number }) {
  const sourceNames = useSourceNames();
  const SHOWN = 12;
  const { data } = trpc.prospects.fieldHistory.useQuery({ prospectId });
  if (!data || data.length === 0) return null;
  return (
    <Section title="Field history">
      <div className="space-y-2">
        {data.slice(0, SHOWN).map((h) => (
          <div key={h.id} className="flex gap-2">
            <span aria-hidden className="mt-1.5 size-1.5 shrink-0 rounded-full bg-border" />
            <div className="min-w-0">
              <div
                className="truncate text-xs leading-snug"
                title={`${h.oldValue ?? "—"} → ${h.newValue ?? "—"}`}
              >
                <span className="font-medium">{cap(h.field)}</span>{" "}
                <span className="text-muted-foreground line-through">{h.oldValue || "—"}</span>
                {" → "}
                <span>{h.newValue || "—"}</span>
              </div>
              <div className="text-[11px] text-muted-foreground">
                {sourceNames.text(h.newSource.replace(/_/g, " "))} · {h.newConfidence} · {fmtShortDate(h.changedAt)}
              </div>
            </div>
          </div>
        ))}
        {data.length > SHOWN ? (
          <div className="text-[11px] text-muted-foreground">+{data.length - SHOWN} earlier changes</div>
        ) : null}
      </div>
    </Section>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-2">
      <div className="text-[11px] uppercase tracking-wide text-muted-foreground">{title}</div>
      {children}
    </div>
  );
}

function Field({ icon: Icon, label, value, extra }: { icon: any; label: string; value?: React.ReactNode; extra?: React.ReactNode }) {
  return (
    <div className="flex items-start gap-2">
      <Icon className="size-4 mt-0.5 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <div className="text-[11px] text-muted-foreground">{label}</div>
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="truncate">{value || <span className="text-muted-foreground">—</span>}</span>
          {value && extra}
        </div>
      </div>
    </div>
  );
}

/* ───────────────────────── AI empty state ─────────────────────────────── */

function AiEmptyState({
  prompt,
  setPrompt,
  quick,
  onImport,
  onDiscover,
}: {
  prompt: string;
  setPrompt: (s: string) => void;
  quick: { highFit: () => void; hasEmail: () => void; verified: () => void; cLevel: () => void };
  onImport: () => void;
  /** Optional query carries the typed AI prompt through to Discovery. */
  onDiscover: (q?: string) => void;
}) {
  return (
    <div className="max-w-2xl mx-auto px-4 py-14 text-center">
      <div
        className="mx-auto size-12 rounded-xl flex items-center justify-center mb-4 shadow-sm"
        style={accentVarFill}
      >
        <Sparkles className="size-6" />
      </div>
      <h2 className="text-lg font-semibold">Use Velocity AI to find the right prospects</h2>
      <p className="text-sm text-muted-foreground mt-1">Describe who you're looking for, or import data to get started.</p>

      <div className="mt-5 flex items-center gap-2 rounded-xl border bg-background p-2 shadow-sm">
        <Wand2 className="size-4 text-muted-foreground ml-1 shrink-0" />
        <input aria-label="Describe who to find"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="e.g. VPs of Sales at SaaS companies in the US with a verified email"
          className="flex-1 bg-transparent outline-none text-sm min-w-0"
        />
        {/* Had no onClick: you could type a query and clicking did nothing.
            Hands the prompt to Discovery, which now reads ?q= and seeds its
            search with it. */}
        <Button
          size="sm"
          className="gap-1.5"
          disabled={!prompt.trim()}
          onClick={() => onDiscover(prompt.trim())}
        >
          <Sparkles className="size-4" /> Find people
        </Button>
      </div>

      <div className="mt-6 rounded-xl border bg-card/50 p-4 text-left">
        <div className="text-[11px] uppercase tracking-wide text-muted-foreground mb-2">Quick filters</div>
        <div className="flex flex-wrap gap-2">
          <QuickChip icon={Target} label="High data confidence" onClick={quick.highFit} />
          <QuickChip icon={Mail} label="Has email" onClick={quick.hasEmail} />
          <QuickChip icon={CheckCircle2} label="Verified email" onClick={quick.verified} />
          <QuickChip icon={Layers} label="C-level & VP" onClick={quick.cLevel} />
        </div>
      </div>

      <div className="mt-6 flex items-center justify-center gap-2">
        <Button variant="outline" size="sm" className="gap-1.5" onClick={onImport}><Upload className="size-4" /> Import a CSV</Button>
        <Button variant="outline" size="sm" className="gap-1.5" onClick={() => onDiscover()}><Search className="size-4" /> Discover prospects</Button>
      </div>
    </div>
  );
}

function QuickChip({ icon: Icon, label, onClick }: { icon: any; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center gap-1.5 rounded-full border bg-background px-3 py-1.5 text-[13px] hover:bg-muted transition-colors"
    >
      <Icon className="size-3.5 text-muted-foreground" /> {label}
    </button>
  );
}

/* ──────────────────────── More Filters dialog ─────────────────────────── */

function MoreFiltersDialog({ open, onClose, count, onPick }: { open: boolean; onClose: () => void; count: number; onPick: (groupId: string) => void }) {
  // Every row maps to a REAL rail filter group — clicking "+" closes this
  // dialog, opens that group in the rail, and scrolls to it. This used to be
  // a static catalogue whose + icons did nothing (the owner clicked them and
  // rightly reported a bug); an option that appears clickable and does
  // nothing is the worst kind of dead wiring.
  const COLUMNS: { title: string; items: { label: string; group: string }[] }[] = [
    {
      title: "Person info",
      items: [
        { label: "Name", group: "quick" }, { label: "Job titles", group: "jobTitles" },
        { label: "Management level", group: "seniority" }, { label: "Seniority", group: "seniority" },
        { label: "Contact info", group: "contactInfo" }, { label: "Email status", group: "emailStatus" },
        { label: "Person location", group: "location" }, { label: "Education", group: "education" },
        { label: "Work URLs", group: "linkedinUrl" },
      ],
    },
    {
      title: "Company info",
      items: [
        { label: "Company", group: "company" }, { label: "Industry", group: "industry" },
      ],
    },
    {
      title: "Engagement",
      items: [
        { label: "Fit score", group: "fitScore" }, { label: "Data confidence", group: "fit" }, { label: "Lead or contact", group: "saved" },
        { label: "Stage", group: "verification" },
        { label: "Outreach", group: "outreach" }, { label: "Sequence", group: "sequence" },
      ],
    },
  ];
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>More filters</DialogTitle>
          <DialogDescription>
            Pick a filter to open it in the rail on the left — it narrows the
            whole view, not just this page.
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-5 py-1">
          {COLUMNS.map((col) => (
            <div key={col.title}>
              <div className="text-[11px] uppercase tracking-wide text-muted-foreground mb-2">{col.title}</div>
              <div className="space-y-1">
                {col.items.map((it) => (
                  <button
                    key={it.label}
                    type="button"
                    onClick={() => onPick(it.group)}
                    className="w-full flex items-center justify-between rounded-md px-2 py-1.5 text-[13px] text-left hover:bg-muted transition-colors"
                  >
                    <span>{it.label}</span>
                    <Plus className="size-3.5 text-muted-foreground" />
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
        <div className="flex items-center justify-between border-t pt-3">
          <span className="text-[13px] text-muted-foreground tabular-nums">{fmtNum(count)} records</span>
          <Button variant="outline" onClick={onClose}>Close</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
