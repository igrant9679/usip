/**
 * The Net new search — People → Net new (layout step 2, owner 2026-12-06:
 * "go ahead with step 2").
 *
 * ONE SEARCH, ONE TABLE. Until step 2 there were three: Source search (a Data
 * Enrichment tab), the name panel (a card on Find prospects, a dialog on
 * People) and Find prospects' discovery wizard. The first two are this panel
 * now: a rail on the left with two ways to ask, and one results table for
 * whichever was asked last. Web discovery and LinkedIn search stay below it
 * on the Net new tab (NetNewPanel): a discovery run is a different kind of job.
 *
 * By name (was NameLookupCard; owner 2026-11-24: "search for a company
 * (retrieving employees) and search for a name of a person", and "if the
 * person or company isn't found I should be prompted to allow the app to get
 * it from a prospecting source"). Two steps, and the second is asked for,
 * never taken:
 *   1. Search looks in this workspace's own records (search.records).
 *   2. The table then ASKS: "Look it up in your prospect sources?" Only that
 *      press sends search.lookup, which asks LinkedIn (a person's name) and the
 *      connected databases' free previews.
 * Each row that comes back can be saved, one at a time or several ticked at
 * once. A row from a source that sells its rows says what it spends, and a
 * save that spends anything is confirmed first with the total.
 *
 * By role, company and place (was Source search, the capability-aware vendor
 * search):
 *   1. Filters: the UNION of every registered source's filters.
 *   2. Source strip: as filters change, each connected source shows full match
 *      / approximate / cannot honour, with the reason on hover.
 *   3. Batch target beside the combined remaining allowance; a warning when
 *      the target exceeds it.
 *      A ticked source that can count for free says how many people match before
 *      any is paid for (owner, 2026-12-28).
 *   4. Run → the waterfall previews for free (masked), the page polls, results
 *      land in the table with source, net-new flag and masked-email indicator.
 *   5. Select and promote to People. The units the selection will spend are
 *      shown before confirming; acquisition happens only then.
 * No database connected → the rail says where to add one, never an error; the
 * search by name still asks LinkedIn.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { trpc } from "@/lib/trpc";
import { useSourceNames } from "@/lib/sourceNames";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { confirmAction } from "@/components/usip/Common";
import { invalidatePeopleReads } from "@/lib/entityCache";
import { FILTER_LABELS, TICKED_BY_DEFAULT, activeFilters, emptyCriteria, filterUnion, isProspectDatabase, narrowingFilters, type FilterType, type ProspectSourceSlug, type SearchCriteria } from "@shared/prospectSources";
import { hitDetail, parseRecordSearch, type RecordHit } from "@shared/recordSearch";
import {
  LOOKUP_MAX, LOOKUP_RESUMES, lookupKindsFor, lookupSaveCost, mergeLookup, orderByMiddleName, outsideCompanyDetail, outsidePersonDetail, personQuery, planLookup, saveLabel,
  type LookupKind, type LookupSave, type OutsideLookupResult, type OutsidePerson,
} from "@shared/recordLookup";

/** The server's MAX_BATCH_TARGET (services/prospectSources/searchRuns.ts). */
const MAX_TARGET = 200;
import { Building2, Loader2, Search, ShieldCheck, AlertTriangle, EyeOff, Sparkles, User, UserSearch } from "lucide-react";
import { QueryError } from "@/components/usip/Shell";

function Chips({ value, onChange, placeholder }: { value: string[]; onChange: (v: string[]) => void; placeholder?: string }) {
  const [text, setText] = useState("");
  const add = () => { const t = text.trim(); if (t && !value.includes(t)) onChange([...value, t]); setText(""); };
  return (
    <div className="space-y-1">
      {value.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {value.map((v) => <Badge key={v} variant="secondary" className="text-[11px] gap-1">{v}<button aria-label={`Remove ${v}`} type="button" onClick={() => onChange(value.filter((x) => x !== v))} className="hover:opacity-70">×</button></Badge>)}
        </div>
      )}
      <Input aria-label={placeholder} value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === ",") { e.preventDefault(); add(); } }} onBlur={add} className="h-8 text-xs" />
    </div>
  );
}

const LIST_FIELDS: Array<{ f: FilterType; key: keyof SearchCriteria; placeholder: string }> = [
  { f: "jobTitle", key: "jobTitles", placeholder: "Executive Director, CFO…" },
  { f: "seniority", key: "seniorities", placeholder: "C-level, VP, Director…" },
  { f: "department", key: "departments", placeholder: "Finance, Operations…" },
  { f: "industry", key: "industries", placeholder: "Nonprofit, Higher education…" },
  { f: "country", key: "countries", placeholder: "US, CA (ISO codes)" },
  { f: "stateProvince", key: "stateProvinces", placeholder: "Texas, Ontario…" },
  { f: "city", key: "cities", placeholder: "Austin…" },
  { f: "postalCode", key: "postalCodes", placeholder: "78701…" },
  { f: "companyName", key: "companyNames", placeholder: "Acme…" },
  { f: "companyDomain", key: "companyDomains", placeholder: "acme.org…" },
  { f: "keyword", key: "keywords", placeholder: "grants, scholarship…" },
  { f: "technology", key: "technologies", placeholder: "Salesforce…" },
];

/**
 * The open search lives in the address (?searchRun=), so a reload comes back
 * to it instead of an empty page whose Run button starts the search — and,
 * for a billed preview, the spend — again (audit 2026-10-20, P77).
 */
export const SEARCH_RUN_PARAM = "searchRun";
function runIdFromUrl(): number | null {
  if (typeof window === "undefined") return null;
  const n = Number(new URLSearchParams(window.location.search).get(SEARCH_RUN_PARAM));
  return Number.isInteger(n) && n > 0 ? n : null;
}
function writeRunIdToUrl(id: number | null): void {
  if (typeof window === "undefined") return;
  const sp = new URLSearchParams(window.location.search);
  if (id == null) sp.delete(SEARCH_RUN_PARAM); else sp.set(SEARCH_RUN_PARAM, String(id));
  const qs = sp.toString();
  window.history.replaceState(window.history.state, "", `${window.location.pathname}${qs ? `?${qs}` : ""}${window.location.hash}`);
}

type Outside = { q: string; kind: LookupKind; status: "looking" | "done" | "failed"; data?: OutsideLookupResult; error?: string };

/** A heading in the rail. */
function RailHeading({ children }: { children: React.ReactNode }) {
  return <h2 className="text-[13px] font-semibold">{children}</h2>;
}

export function SourceSearchPanel() {
  const utils = trpc.useUtils();
  // Each result's source as this viewer may read it ("Source N" for members).
  const sourceNames = useSourceNames();
  const [, navigate] = useLocation();
  /** Which search the table shows: the last one asked. A search reopened from the address is the role search. */
  const [shown, setShown] = useState<"name" | "role">("role");

  /* ── By role, company and place ─────────────────────────────────────── */
  // Starts with "Has email" unticked (owner ask 2026-12-18): several sources cannot filter on it, so a
  // ticked default skipped them; a saved person's email is found afterwards either way.
  const [criteria, setCriteria] = useState<SearchCriteria>(() => emptyCriteria());
  const [target, setTarget] = useState("25");
  const [runId, setRunIdState] = useState<number | null>(runIdFromUrl);
  const setRunId = (id: number | null) => { setRunIdState(id); writeRunIdToUrl(id); };
  const [selected, setSelected] = useState<Set<number>>(new Set());
  // Per-run source picker (owner ask 2026-09-22). null = every usable source
  // whose preview is free, which is what the page ran before it had a picker,
  // plus the owner's AppSumo sources (TICKED_BY_DEFAULT, owner ask 2026-12-18).
  // Any other source that bills its previews starts unticked, and one that is
  // not usable (no key, disabled, circuit open, invalid key) cannot be chosen.
  const [chosen, setChosen] = useState<Set<ProspectSourceSlug> | null>(null);

  const describe = trpc.prospectSources.describe.useQuery({ criteria }, { placeholderData: (prev) => prev });
  const sources = describe.data ?? [];
  const connected = sources.filter((s) => s.credential.configured && s.implemented);
  const union = useMemo(() => filterUnion(sources.map((s) => s.capabilities)), [sources]);
  const active = activeFilters(criteria);
  // "Has email" / "Has phone" alone are not a filtered search (P68).
  const narrowing = narrowingFilters(criteria);
  const usableSlugs = useMemo(
    () => sources.filter((s) => s.implemented && s.credential.configured && s.enabled && !s.circuit.open && s.credential.status !== "invalid").map((s) => s.slug),
    [sources],
  );
  const freeSlugs = useMemo(
    () => usableSlugs.filter((slug) => sources.find((s) => s.slug === slug)?.capabilities.supportsFreePreview),
    [usableSlugs, sources],
  );
  const defaultSlugs = useMemo(
    () => usableSlugs.filter((slug) => freeSlugs.includes(slug) || TICKED_BY_DEFAULT.includes(slug)),
    [usableSlugs, freeSlugs],
  );
  const chosenSet = useMemo(() => chosen ?? new Set<ProspectSourceSlug>(defaultSlugs), [chosen, defaultSlugs]);
  const runSources = usableSlugs.filter((slug) => chosenSet.has(slug));
  const billedPreviews = runSources.filter((slug) => !freeSlugs.includes(slug));
  // Asked only by its button. Another filter is another question, so the old answer goes.
  const countable = runSources.filter((slug) => sources.find((s) => s.slug === slug)?.capabilities.countsFree);
  const count = trpc.prospectSources.countMatches.useQuery({ criteria, sources: countable }, { enabled: false, retry: false });
  const toggleSource = (slug: ProspectSourceSlug) => setChosen((prev) => {
    const next = new Set<ProspectSourceSlug>(prev ?? defaultSlugs);
    if (next.has(slug)) next.delete(slug); else next.add(slug);
    return next;
  });
  const combinedRemaining = useMemo(() => {
    let sum = 0; let uncapped = false;
    for (const s of connected) { if (!s.enabled || !chosenSet.has(s.slug)) continue; if (s.leadsRemaining == null) uncapped = true; else sum += s.leadsRemaining; }
    return { sum, uncapped };
  }, [connected, chosenSet]);
  const typedTarget = Math.floor(Number(target) || 25);
  const targetNum = Math.max(1, Math.min(MAX_TARGET, typedTarget));

  const start = trpc.prospectSources.startSearch.useMutation({
    onSuccess: (r) => {
      setRunId(r.runId); setSelected(new Set()); setShown("role");
      // What was counted before it is no longer what's left.
      void utils.prospectSources.countMatches.reset();
      if (r.alreadyRunning) toast.info(`Search #${r.runId} is already running with these filters — showing it instead of starting it again.`);
      else toast.success(`Search #${r.runId} started`);
      utils.prospectSources.listRuns.invalidate();
    },
    onError: (e: any) => toast.error(e?.message ?? "Could not start the search"),
  });
  // A staged search outlives this page. Rows from a billed preview will not come
  // back in a later search, so an earlier run has to stay reachable to promote from.
  const earlierRuns = trpc.prospectSources.listRuns.useQuery({ limit: 15 });
  const run = trpc.prospectSources.getRun.useQuery({ runId: runId ?? 0 }, {
    enabled: runId != null,
    refetchInterval: (q) => { const st = (q.state.data as any)?.run?.status; return st === "queued" || st === "running" ? 1500 : false; },
  });
  const results = run.data?.results ?? [];
  const status = run.data?.run.status;
  const selIds = Array.from(selected);
  const estimate = trpc.prospectSources.estimatePromotion.useQuery({ runId: runId ?? 0, resultIds: selIds }, { enabled: runId != null && selIds.length > 0 });
  const promote = trpc.prospectSources.promote.useMutation({
    onSuccess: (r) => {
      utils.prospectSources.getRun.invalidate(); utils.prospectSources.describe.invalidate(); utils.prospectSources.listRuns.invalidate();
      setSelected(new Set());
      toast.success(`Promoted ${r.promoted} to People${r.acquired ? ` · acquired ${r.acquired} (${r.unitsSpent} units)` : ""}${r.failed ? ` · ${r.failed} could not be acquired` : ""}`);
      if (r.errors?.length) toast.warning(r.errors.join(" · "));
    },
    onError: (e: any) => toast.error(e?.message ?? "Promotion failed"),
  });

  useEffect(() => { setSelected(new Set()); }, [runId]);

  /* ── By name ── (no effect in this part: nothing here can ask a source on its own) */
  const [kind, setKind] = useState<LookupKind>("person");
  /** A company's name or domain. */
  const [text, setText] = useState("");
  /** A person, field by field (owner: "first name, last name, middle name search option", "and/or company"). */
  const [first, setFirst] = useState("");
  const [middle, setMiddle] = useState("");
  const [last, setLast] = useState("");
  const [company, setCompany] = useState("");
  /** The middle name Search was pressed with. It orders the rows; it is never searched for. */
  const [askedMiddle, setAskedMiddle] = useState("");
  /** What Search was last pressed for. Typing alone searches nothing. */
  const [asked, setAsked] = useState("");
  const [outside, setOutside] = useState<Outside | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  /** Rows saved in this sitting: ref → where the record now is. */
  const [saved, setSaved] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const seq = useRef(0);

  const q = parseRecordSearch(asked);
  // An email address or a domain is only ever a company (no source finds a person from an address).
  const kinds = q ? lookupKindsFor(q) : (["person", "company"] as LookupKind[]);
  const effective: LookupKind = kinds.indexOf(kind) === -1 ? kinds[0] : kind;
  const plan = q ? planLookup(q, effective) : null;

  const records = trpc.search.records.useQuery(
    { q: q?.text ?? "" },
    { enabled: !!q, staleTime: 30_000, retry: false },
  );
  const createFromLookup = trpc.search.createFromLookup.useMutation({
    onError: (e) => toast.error(e.message || "The record could not be saved."),
  });

  // What is on file for the kind asked: a person's own matches, or a company and the people there.
  const local: RecordHit[] = !records.data ? []
    : effective === "person" ? orderByMiddleName([...records.data.people, ...records.data.leads], askedMiddle)
    : [...records.data.companies, ...records.data.people];
  const found = outside && q && outside.q === q.text && outside.kind === effective ? outside : null;

  const search = () => {
    seq.current += 1;
    setOutside(null); setPicked(new Set()); setSaved({});
    setShown("name");
    // A person is searched for by first and last name and, when given, company: every word must match.
    // The middle name is kept aside: no record carries one, so it only orders what comes back.
    setAsked(kind === "person" ? personQuery({ first, last, company }) : text);
    setAskedMiddle(kind === "person" ? middle : "");
  };

  /** Ask the prospect sources. Only ever from the button that asks permission to. */
  const lookUp = async () => {
    if (!q) return;
    const mine = ++seq.current;
    const current = () => mine === seq.current;
    const args = { q: q.text, kind: effective, limit: LOOKUP_MAX };
    setPicked(new Set());
    setOutside({ q: q.text, kind: effective, status: "looking" });
    try {
      // Asked again within a minute, the same lookup is answered from memory: not a second LinkedIn search.
      let r = await utils.search.lookup.fetch(args, { staleTime: 60_000 });
      let all = r;
      for (let i = 0; r.pending && i < LOOKUP_RESUMES && current(); i++) {
        setOutside({ q: q.text, kind: effective, status: "looking", data: all });
        r = await utils.search.lookup.fetch({ ...args, runId: r.pending.runId }, { staleTime: 0 });
        all = mergeLookup(all, r);
      }
      if (current()) setOutside({ q: q.text, kind: effective, status: "done", data: all });
    } catch (e) {
      if (current()) setOutside({ q: q.text, kind: effective, status: "failed", error: (e as Error)?.message || "The lookup could not be run." });
    }
  };

  const people = orderByMiddleName(found?.data?.people ?? [], askedMiddle);
  const hrefOf = (p: { ref: string; already: { href: string } | null }) => saved[p.ref] ?? p.already?.href ?? null;
  const fresh = people.filter((p) => !hrefOf(p));
  const chosenPeople = fresh.filter((p) => picked.has(p.ref));

  /** Save rows one after another, so one refusal does not lose the rest. */
  const saveRows = async (rows: Array<{ ref: string; save: LookupSave }>, openAfter: boolean) => {
    if (saving || rows.length === 0) return;
    setSaving(true);
    let made = 0, failed = 0, spent = 0;
    let lastHref: string | null = null;
    for (const row of rows) {
      try {
        const r = await createFromLookup.mutateAsync({ save: row.save });
        made += 1; spent += r.unitsSpent; lastHref = r.href;
        setSaved((s) => ({ ...s, [row.ref]: r.href }));
        setPicked((s) => { const n = new Set(s); n.delete(row.ref); return n; });
      } catch {
        failed += 1; // said by the mutation's own onError
      }
    }
    setSaving(false);
    void utils.search.records.invalidate();
    void invalidatePeopleReads(utils);
    if (made > 0) toast.success(`Saved ${made} ${made === 1 ? "record" : "records"}${spent ? `, using ${spent} ${spent === 1 ? "credit" : "credits"}` : ""}${failed ? `. ${failed} could not be saved.` : "."}`);
    if (openAfter && made === 1 && lastHref) navigate(lastHref);
  };

  /** A save that spends anything is confirmed first, with the total. */
  const askThenSave = (rows: OutsidePerson[], openAfter: boolean) => {
    const cost = lookupSaveCost(rows);
    const go = () => void saveRows(rows, openAfter);
    if (cost.total === 0) return go();
    confirmAction({
      title: `Create ${rows.length} ${rows.length === 1 ? "record" : "records"}?`,
      description: `This spends ${cost.text}. Rows from LinkedIn and from prospect sources that search for free cost nothing.`,
      confirmLabel: `Create and spend ${cost.total}`, destructive: false,
    }, go);
  };

  const nameForm = (
    <div className="space-y-2" data-name-lookup>
      <RailHeading>Find a person or a company by name</RailHeading>
      <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); search(); }}>
        <div role="radiogroup" aria-label="What to look for" className="inline-flex rounded-lg border border-border/70 bg-muted/40 p-0.5">
          {(["person", "company"] as LookupKind[]).map((k) => (
            <button key={k} type="button" role="radio" aria-checked={kind === k} onClick={() => { setKind(k); setOutside(null); setPicked(new Set()); }}
              className={cn("inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs", kind === k ? "bg-background font-medium shadow-sm" : "text-muted-foreground")}>
              {k === "person" ? <User className="size-3.5" /> : <Building2 className="size-3.5" />} {k === "person" ? "Person" : "Company"}
            </button>
          ))}
        </div>
        {kind === "person" ? (
          <div className="grid w-full grid-cols-1 gap-2" data-name-lookup-person-fields>
            <Input aria-label="First name" placeholder="First name" className="h-8 text-xs" value={first} onChange={(e) => setFirst(e.target.value)} data-name-lookup-first />
            <Input aria-label="Middle name (optional)" placeholder="Middle name (optional)" className="h-8 text-xs" value={middle} onChange={(e) => setMiddle(e.target.value)} data-name-lookup-middle />
            <Input aria-label="Last name" placeholder="Last name" className="h-8 text-xs" value={last} onChange={(e) => setLast(e.target.value)} data-name-lookup-last />
            <Input aria-label="Company (optional)" placeholder="Company (optional)" className="h-8 text-xs" value={company} onChange={(e) => setCompany(e.target.value)} data-name-lookup-company />
          </div>
        ) : (
          <Input
            aria-label="Company name or domain" className="h-8 w-full text-xs"
            value={text} onChange={(e) => setText(e.target.value)} data-name-lookup-input
            placeholder="Company name, or its domain (acme.org)"
          />
        )}
        <Button type="submit" size="sm" className="gap-1.5" disabled={(kind === "person" ? personQuery({ first, last }) : text.trim()).length < 2}>
          <Search className="size-3.5" /> Search
        </Button>
      </form>
      {kind === "person" && middle.trim() ? (
        <p className="text-[11px] text-muted-foreground" data-name-lookup-middle-note>
          Records hold a first and a last name only, so the middle name rules nobody out: a match that carries it is listed first.
        </p>
      ) : null}
      <p className="text-[11px] text-muted-foreground">Your own records are searched first; you are asked before your prospect sources are. A company comes back with the people who work there.</p>
    </div>
  );
  /* ── end of the search by name ── */

  const set = (key: keyof SearchCriteria, v: string[]) => setCriteria((c) => ({ ...c, [key]: v }));
  const netNewCount = results.filter((r) => r.isNetNew).length;
  const toAcquire = estimate.data?.units ?? 0;
  /** Looked up and billed already, with nothing to take: selecting it again would buy nothing new. */
  const lookedUpEmpty = (r: { normalized: unknown }) => (r.normalized as any)?.rawSourcePayload?.noAddressFound === true;
  const selectableRows = results.filter((r) => r.isNetNew && !r.promotedProspectId && !lookedUpEmpty(r));

  /** The rail's search by role, company and place: filters, batch target, Run. */
  const roleFilters = () => {
    if (describe.isLoading) return <div className="text-xs text-muted-foreground flex items-center gap-2"><Loader2 className="size-3.5 animate-spin" /> Loading sources…</div>;
    // A failed load is not "no vendor connected" (audit 2026-10-20, P148).
    if (describe.error && !describe.data) return <QueryError what="your data sources" message={describe.error.message} onRetry={() => describe.refetch()} />;
    if (connected.length === 0) {
      return (
        <div className="rounded-lg border border-dashed border-border p-3 space-y-2 text-center" data-net-new-no-source>
          <ShieldCheck className="size-5 mx-auto text-muted-foreground" />
          <div className="text-[13px] font-medium">No prospect-data vendor connected yet</div>
          <p className="text-xs text-muted-foreground">This search runs down your prospect sources in order and stops at your batch target. On a membership plan it searches the one source chosen on Settings → Data sources; with no source available yet, add a key of your own there. The search by name still asks LinkedIn.</p>
          <Button asChild size="sm"><Link href="/v2/settings/data-sources">Open Settings → Data sources</Link></Button>
        </div>
      );
    }
    return (
      <div className="space-y-3">
        <div className="text-[11px] text-muted-foreground">Union of every source's filters · ≈ marks a filter some source only approximates</div>
        {LIST_FIELDS.filter((x) => union.includes(x.f)).map((x) => {
          const approxOnly = sources.every((s) => !s.capabilities.supportedFilters.includes(x.f));
          return (
            <div key={x.f} className="space-y-1">
              <Label className="text-[11px]">{FILTER_LABELS[x.f]}{approxOnly ? " ≈" : ""}</Label>
              <Chips value={criteria[x.key] as string[]} onChange={(v) => set(x.key, v)} placeholder={x.placeholder} />
            </div>
          );
        })}
        {union.includes("headcountRange") && (
          <div className="space-y-1">
            <Label className="text-[11px]">{FILTER_LABELS.headcountRange}</Label>
            <div className="flex gap-2">
              <Input aria-label={FILTER_LABELS.headcountRange} type="number" placeholder="min" className="h-8 text-xs" value={criteria.headcountRange?.min ?? ""} onChange={(e) => setCriteria((c) => ({ ...c, headcountRange: { ...(c.headcountRange ?? {}), min: e.target.value === "" ? undefined : Number(e.target.value) } }))} />
              <Input aria-label={FILTER_LABELS.headcountRange} type="number" placeholder="max" className="h-8 text-xs" value={criteria.headcountRange?.max ?? ""} onChange={(e) => setCriteria((c) => ({ ...c, headcountRange: { ...(c.headcountRange ?? {}), max: e.target.value === "" ? undefined : Number(e.target.value) } }))} />
            </div>
          </div>
        )}
        <div className="space-y-1">
          <Label className="text-[11px]">Presence</Label>
          <div className="flex items-center gap-4 h-8 text-xs">
            <label className="flex items-center gap-1.5"><Checkbox checked={criteria.hasEmail === true} onCheckedChange={(v) => setCriteria((c) => ({ ...c, hasEmail: v ? true : undefined }))} /> Has email</label>
            <label className="flex items-center gap-1.5"><Checkbox checked={criteria.hasPhone === true} onCheckedChange={(v) => setCriteria((c) => ({ ...c, hasPhone: v ? true : undefined }))} /> Has phone</label>
          </div>
        </div>

        {/* Batch target + combined remaining, then Run */}
        <div className="space-y-2 border-t border-border/60 pt-3">
          <div className="space-y-1">
            <Label className="text-[11px]">Batch target</Label>
            <Input aria-label="Batch target" type="number" min={1} max={MAX_TARGET} value={target} onChange={(e) => setTarget(e.target.value)} className="h-8 w-28 text-xs" />
            {/* Said, not silently cut (P150). */}
            {typedTarget > MAX_TARGET && <div className="text-[11px] text-amber-700 dark:text-amber-400">A search takes at most {MAX_TARGET}; this one will stop at {MAX_TARGET}.</div>}
          </div>
          <div className="text-[11px] text-muted-foreground">
            Combined remaining allowance: <span className="font-medium text-foreground tabular-nums">{combinedRemaining.sum.toLocaleString()}{combinedRemaining.uncapped ? "+" : ""}</span>
            {!combinedRemaining.uncapped && targetNum > combinedRemaining.sum && <span className="mt-0.5 flex items-center gap-1 text-amber-700 dark:text-amber-400"><AlertTriangle className="size-3.5" /> target exceeds what your sources can acquire today</span>}
          </div>
          {countable.length > 0 && narrowing.length > 0 && (
            <div className="space-y-1" data-count-first>
              <Button variant="outline" size="sm" className="gap-1.5" disabled={count.isFetching} onClick={() => void count.refetch()}>
                {count.isFetching ? <Loader2 className="size-3.5 animate-spin" /> : <Search className="size-3.5" />} Count first (free)
              </Button>
              <div role="status" className="text-[11px] text-muted-foreground">
                {!count.isFetching && (count.error ? <p>The count couldn't be made: {count.error.message}</p>
                  : count.data?.length === 0 ? <p>No source could count these just now.</p>
                  : count.data?.map((c) => <p key={c.slug}>{sourceNames.label(c.slug)}: {c.error ?? (c.total == null ? "it couldn't say how many match." : `${c.total.toLocaleString()} ${c.total === 1 ? "person matches" : "people match"} that you haven't had from it yet.`)}</p>))}
              </div>
            </div>
          )}
          <Button size="sm" className="gap-1.5" disabled={start.isPending || narrowing.length === 0 || runSources.length === 0 || status === "running" || status === "queued"}
            onClick={() => start.mutate({ criteria, batchTarget: targetNum, sources: runSources })}>
            {start.isPending || status === "running" || status === "queued" ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />} {billedPreviews.length > 0 ? "Run search (billed preview)" : "Run search (free preview)"}
          </Button>
          {narrowing.length === 0 && <p className="text-[11px] text-muted-foreground">{active.length > 0 ? "Set at least one filter besides Has email / Has phone." : "Set at least one filter."}</p>}
          {narrowing.length > 0 && runSources.length === 0 && <p className="text-[11px] text-muted-foreground">Pick at least one source.</p>}
          {billedPreviews.length > 0 && <p className="text-[11px] text-amber-700 dark:text-amber-400">A source that bills its previews counts one record per preview row, up to {Math.min(targetNum, 100)} this run.</p>}
        </div>
      </div>
    );
  };

  /* The source strip: which databases a search by role walks, and how well each fits the filters. */
  const sourceStrip = connected.length > 0 && (
    <div className="flex flex-wrap gap-2" data-net-new-sources>
      {sources.filter((s) => s.implemented).map((s) => {
        const m = s.match;
        const usable = s.credential.configured && s.enabled && !s.circuit.open && s.credential.status !== "invalid";
        const tone = !usable ? "border-border text-muted-foreground" : !m || narrowing.length === 0 ? "border-border text-muted-foreground"
          : m.verdict === "full" ? "border-emerald-500/50 bg-emerald-500/5 text-emerald-800 dark:text-emerald-300"
          : m.verdict === "approximate" ? "border-amber-500/50 bg-amber-500/5 text-amber-800 dark:text-amber-300"
          : "border-rose-500/40 bg-rose-500/5 text-rose-800 dark:text-rose-300";
        const reason = !s.credential.configured ? "not connected" : !s.enabled ? "disabled in Settings" : s.circuit.open ? `paused after ${s.circuit.failures} failures` : s.credential.status === "invalid" ? `key rejected: ${s.credential.validationError ?? ""}`
          : narrowing.length === 0 ? "set a filter" : !m ? "" : m.verdict === "full" ? "every filter honoured natively"
          : m.verdict === "approximate" ? `approximates ${m.approximated.map((f) => FILTER_LABELS[f]).join(", ")}` : `cannot filter on ${m.missing.map((f) => FILTER_LABELS[f]).join(", ")}`;
        return (
          <div key={s.slug} title={reason} className={cn("rounded-lg border px-2.5 py-1.5 text-[11px] flex items-center gap-1.5", tone)}>
            {usable && (
              <Checkbox className="size-3.5" aria-label={`Use ${s.displayName} in this run`} checked={chosenSet.has(s.slug)} onCheckedChange={() => toggleSource(s.slug)} />
            )}
            <span className="font-medium">{s.displayName}</span>
            <span className="opacity-80">· {!usable ? reason : narrowing.length === 0 ? "—" : m?.verdict === "full" ? "full match" : m?.verdict === "approximate" ? "approximate" : "cannot honour"}</span>
            {usable && s.leadsRemaining != null && <span className="opacity-70 tabular-nums">· {s.leadsRemaining} left</span>}
          </div>
        );
      })}
    </div>
  );

  /** One header for both searches: the same six columns. */
  const tableHead = (selectAll: React.ReactNode) => (
    <thead className="text-[11px] uppercase tracking-wide text-muted-foreground">
      <tr className="text-left">
        <th className="px-3 py-2 w-8">{selectAll}</th>
        <th className="px-3 py-2 font-medium">Person</th>
        <th className="px-3 py-2 font-medium">Company</th>
        <th className="px-3 py-2 font-medium">Email</th>
        <th className="px-3 py-2 font-medium">Source</th>
        <th className="px-3 py-2 font-medium">Status</th>
      </tr>
    </thead>
  );

  /* The table, for a search by name: what is on file, the question, then what the sources found. */
  const nameResults = () => q && (
    <div className="rounded-xl border border-border/70 bg-card" data-net-new-results="name">
      <div className="flex flex-wrap items-center gap-3 px-4 py-3 border-b border-border/60 text-xs">
        <span className="font-medium">“{plan?.subject ?? q.text}”</span>
        {found?.data ? <span className="text-muted-foreground">From your prospect sources{found.data.searched.length ? ` · ${found.data.searched.join(", ")}` : ""}</span> : null}
        <div className="ml-auto flex items-center gap-2">
          {people.length > 0 ? (
            <span className="text-muted-foreground">
              {people.length} {people.length === 1 ? "person" : "people"}{effective === "company" ? " who work there" : ""}{fresh.length < people.length ? `, ${people.length - fresh.length} already in People` : ""}
            </span>
          ) : null}
          {fresh.length > 1 ? (
            <Button variant="ghost" size="sm" className="h-7" disabled={saving}
              onClick={() => setPicked(chosenPeople.length === fresh.length ? new Set() : new Set(fresh.map((p) => p.ref)))}>
              {chosenPeople.length === fresh.length ? "Clear selection" : "Select all new"}
            </Button>
          ) : null}
          {chosenPeople.length > 0 ? (
            <Button size="sm" className="h-7 gap-1.5" disabled={saving} onClick={() => askThenSave(chosenPeople, false)} data-name-lookup-save-selected>
              {saving ? <Loader2 className="size-3.5 animate-spin" /> : null}
              Create {chosenPeople.length} {chosenPeople.length === 1 ? "record" : "records"}{lookupSaveCost(chosenPeople).total ? ` · ${lookupSaveCost(chosenPeople).text}` : ""}
            </Button>
          ) : null}
        </div>
      </div>

      {kind === "person" && effective === "company" ? (
        <p className="px-4 pt-3 text-xs text-muted-foreground">No source finds a person from an email address or a domain, so this looks for the company at {plan?.subject}.</p>
      ) : null}
      {records.isFetching ? (
        <div className="px-4 py-3 flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="size-3.5 animate-spin" /> Searching your records…</div>
      ) : null}
      {records.isError ? <p className="px-4 py-3 text-xs text-rose-700 dark:text-rose-300">Your records could not be searched. Try again.</p> : null}

      {/* 2. Not found (or not enough): ASK before going outside. */}
      {q && records.data && !records.isFetching && plan && found?.status !== "looking" && !found?.data ? (
        <div className={cn("m-3 rounded-lg border p-3", local.length === 0 ? "border-primary/40 bg-primary/5" : "border-border/70 bg-muted/30")} data-name-lookup-ask>
          <p className="text-[13px]">
            {local.length === 0
              ? <>No {effective === "person" ? "person" : "company"} in this workspace matches <span className="font-medium">“{plan.subject}”</span>. Look {effective === "person" ? "them" : "it"} up in your prospect sources?</>
              : effective === "person" ? "Not the one? Look in your prospect sources." : "Want more of the people who work there? Look in your prospect sources."}
          </p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {effective === "person" ? "Asks LinkedIn and your prospect databases." : "Asks your prospect databases for the company and the people there."} Looking is free. Nothing is saved until you choose a row, and a row that spends credits says so first.
          </p>
          <Button size="sm" className="mt-2 gap-1.5" onClick={() => void lookUp()} data-name-lookup-go>
            <UserSearch className="size-3.5" /> Look up in prospect sources
          </Button>
        </div>
      ) : null}
      {found?.status === "looking" ? (
        <div className="px-4 py-3 flex items-center gap-2 text-xs text-muted-foreground" data-name-lookup-state="looking"><Loader2 className="size-3.5 animate-spin" /> Asking your prospect sources…</div>
      ) : null}
      {found?.status === "failed" ? <p className="px-4 py-3 text-xs text-rose-700 dark:text-rose-300" data-name-lookup-state="failed">{found.error}</p> : null}

      {local.length > 0 || (found?.data && (found.data.companies.length > 0 || people.length > 0)) ? (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            {tableHead(null)}
            <tbody>
              {/* 1. What is already in the workspace. */}
              {local.map((h) => (
                <tr key={`${h.kind}-${h.id}`} className="border-t border-border/50" data-name-lookup-local>
                  <td className="px-3 py-1.5">{h.kind === "company" ? <Building2 className="size-3.5 text-muted-foreground" /> : <User className="size-3.5 text-muted-foreground" />}</td>
                  <td className="px-3 py-1.5" colSpan={2}><div className="font-medium">{h.name}</div><div className="text-[11px] text-muted-foreground">{hitDetail(h)}</div></td>
                  <td className="px-3 py-1.5 text-muted-foreground">—</td>
                  <td className="px-3 py-1.5"><Badge variant="outline" className="text-[10px]">your records</Badge></td>
                  <td className="px-3 py-1.5"><Button variant="outline" size="sm" className="h-7" onClick={() => navigate(h.href)}>Open</Button></td>
                </tr>
              ))}
              {/* 3. What the sources found: the company first, then its people. */}
              {(found?.data?.companies ?? []).map((c) => {
                const href = hrefOf(c);
                return (
                  <tr key={c.ref} className="border-t border-border/50" data-outside-row="company">
                    <td className="px-3 py-1.5"><Building2 className="size-3.5 text-muted-foreground" /></td>
                    <td className="px-3 py-1.5 text-muted-foreground">—</td>
                    <td className="px-3 py-1.5"><div className="font-medium">{c.name}</div><div className="text-[11px] text-muted-foreground">{c.typed ? "As typed, with no details yet" : outsideCompanyDetail(c)}</div></td>
                    <td className="px-3 py-1.5 text-muted-foreground">—</td>
                    <td className="px-3 py-1.5 text-muted-foreground">{found?.data?.searched.join(", ") || "—"}</td>
                    <td className="px-3 py-1.5">
                      {href
                        ? <Button variant="outline" size="sm" className="h-7 shrink-0" onClick={() => navigate(href)}>In Companies · open</Button>
                        : <Button size="sm" className="h-7 shrink-0" disabled={saving} onClick={() => void saveRows([c], true)}>Create company</Button>}
                    </td>
                  </tr>
                );
              })}
              {people.map((p) => {
                const href = hrefOf(p);
                return (
                  <tr key={p.ref} className={cn("border-t border-border/50", href && "opacity-60")} data-outside-row="person">
                    <td className="px-3 py-1.5">
                      <Checkbox aria-label={`Select ${p.name}`} checked={picked.has(p.ref)} disabled={!!href || saving}
                        onCheckedChange={(v) => setPicked((s) => { const n = new Set(s); if (v) n.add(p.ref); else n.delete(p.ref); return n; })} />
                    </td>
                    <td className="px-3 py-1.5"><div className="font-medium">{p.name}</div><div className="text-[11px] text-muted-foreground">{p.title ?? outsidePersonDetail(p)}</div></td>
                    <td className="px-3 py-1.5"><div>{p.company ?? "—"}</div><div className="text-[11px] text-muted-foreground">{p.domain ?? p.location ?? ""}</div></td>
                    <td className="px-3 py-1.5">{p.email ? <span>{p.email}</span> : p.emailHidden ? <span className="inline-flex items-center gap-1 text-muted-foreground"><EyeOff className="size-3" /> held back until saved</span> : <span className="text-muted-foreground">—</span>}</td>
                    <td className="px-3 py-1.5"><Badge variant="outline" className="text-[10px]">{p.via}</Badge></td>
                    <td className="px-3 py-1.5">
                      {href
                        ? <Button variant="outline" size="sm" className="h-7 shrink-0" onClick={() => navigate(href)}>In People · open</Button>
                        : <Button variant="outline" size="sm" className="h-7 shrink-0" disabled={saving} onClick={() => askThenSave([p], true)}>{saveLabel(p)}</Button>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}

      {found?.status === "done" && found.data && people.length === 0 && found.data.companies.length === 0 ? (
        <p className="px-4 py-3 text-xs text-muted-foreground" data-name-lookup-state="none">
          Nothing came back for “{found.data.subject}”{found.data.searched.length ? ` from ${found.data.searched.join(", ")}` : ""}.
        </p>
      ) : null}
      {found?.data && found.data.notes.length > 0 ? (
        <div className="px-4 pb-3 text-xs text-muted-foreground">{found.data.notes.map((n) => <p key={n} className="py-0.5">{n}</p>)}</div>
      ) : null}
    </div>
  );

  /* The table, for a search by role, company and place. */
  const roleResults = () => runId != null && (
    <div className="rounded-xl border border-border/70 bg-card" data-net-new-results="role">
      <div className="flex flex-wrap items-center gap-3 px-4 py-3 border-b border-border/60 text-xs">
        <span className="font-medium">Search #{runId}</span>
        <Badge variant="outline" className="text-[10px]">{status}</Badge>
        {run.data && <span className="text-muted-foreground">{netNewCount} net-new of {results.length} previewed · target {run.data.run.batchTarget}</span>}
        {run.data?.run.error && <span className="text-rose-700 dark:text-rose-400">{run.data.run.error}</span>}
        {!!run.data?.run.perSource && (
          <span className="text-muted-foreground">
            {/* Each source as this viewer may read it; vendors registered but not built are left out. */}
            {Object.entries(run.data.run.perSource as Record<string, any>).filter(([slug]) => isProspectDatabase(slug)).map(([slug, p]) => (
              <span key={slug} className="mr-2">{sourceNames.label(slug)}: {p.skipped ? `skipped (${p.detail ?? p.skipped})` : p.error ? `error — ${p.error}` : `${p.netNew} net-new / ${p.searched}${p.note ? ` — ${p.note}` : ""}`}</span>
            ))}
          </span>
        )}
        <div className="ml-auto flex items-center gap-2">
          {selIds.length > 0 && (
            <span className="text-muted-foreground">
              {selIds.length} selected · will spend <span className="font-medium text-foreground">{estimate.isFetching ? "…" : toAcquire}</span> unit{toAcquire === 1 ? "" : "s"}
              {estimate.data?.perSource.some((p) => p.remaining != null && p.toAcquire > p.remaining) && <span className="ml-1 text-amber-700 dark:text-amber-400">(exceeds remaining allowance)</span>}
            </span>
          )}
          <Button size="sm" disabled={selIds.length === 0 || promote.isPending || estimate.isFetching}
            onClick={() => confirmAction({
              title: `Promote ${selIds.length} to People?`,
              description: toAcquire > 0
                ? `${toAcquire} record${toAcquire === 1 ? "" : "s"} will be acquired now (${toAcquire} lead unit${toAcquire === 1 ? "" : "s"} spent — only net-new people are charged). Previews already held are free. Every address still goes through verification before it can be mailed.`
                : "Nothing will be spent — these records are already held or come from free sources.",
              confirmLabel: toAcquire > 0 ? `Spend ${toAcquire} and promote` : "Promote", destructive: false,
            }, () => promote.mutate({ runId, resultIds: selIds }))}>
            {promote.isPending ? <Loader2 className="size-3.5 animate-spin" /> : null} Promote selected
          </Button>
        </div>
      </div>
      {(status === "queued" || status === "running") && <div className="px-4 py-6 text-xs text-muted-foreground flex items-center gap-2"><Loader2 className="size-3.5 animate-spin" /> {billedPreviews.length > 0 ? "Walking your sources in order. No address is bought until you promote." : "Walking your sources in order — free previews only, nothing is spent yet."}</div>}
      {status === "complete" && results.length === 0 && <div className="px-4 py-6 text-xs text-muted-foreground">No results. Check the source strip above — a source that "cannot honour" a filter never runs; try removing the narrowest filter.</div>}
      {results.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            {tableHead(<Checkbox aria-label="Select all" checked={selIds.length > 0 && selIds.length === selectableRows.length} onCheckedChange={(v) => setSelected(v ? new Set(selectableRows.map((r) => r.id)) : new Set())} />)}
            <tbody>
              {results.map((r) => {
                const n = r.normalized as any;
                const checked = selected.has(r.id);
                const selectable = r.isNetNew && !r.promotedProspectId && !lookedUpEmpty(r);
                return (
                  <tr key={r.id} className={cn("border-t border-border/50", !r.isNetNew && "opacity-60")}>
                    <td className="px-3 py-1.5"><Checkbox aria-label="Select result" disabled={!selectable} checked={checked} onCheckedChange={(v) => setSelected((s) => { const n2 = new Set(s); if (v) n2.add(r.id); else n2.delete(r.id); return n2; })} /></td>
                    <td className="px-3 py-1.5"><div className="font-medium">{[n?.firstName, n?.lastName].filter(Boolean).join(" ") || "Name comes with the lookup"}</div><div className="text-[11px] text-muted-foreground">{n?.jobTitle ?? "—"}</div></td>
                    <td className="px-3 py-1.5"><div>{n?.companyName ?? "—"}</div><div className="text-[11px] text-muted-foreground">{n?.companyDomain ?? [n?.city, n?.stateProvince].filter(Boolean).join(", ")}</div>{n?.rawSourcePayload?.placeCheck === "outside" && <div className="text-[11px] text-amber-700 dark:text-amber-400">Outside the states searched: {[n?.city, n?.stateProvince].filter(Boolean).join(", ")}</div>}</td>
                    <td className="px-3 py-1.5">{r.emailIsMasked ? <span className="inline-flex items-center gap-1 text-muted-foreground"><EyeOff className="size-3" /> masked until acquired</span> : n?.email ? <span>{n.email}</span> : <span className="text-muted-foreground">— (found in enrichment)</span>}</td>
                    <td className="px-3 py-1.5"><Badge variant="outline" className="text-[10px]">{sourceNames.label(r.sourceSlug)}</Badge></td>
                    <td className="px-3 py-1.5 text-[11px]">{r.promotedProspectId ? <span className="text-emerald-700 dark:text-emerald-400">promoted</span> : lookedUpEmpty(r) ? <span className="text-muted-foreground">looked up: no address you accept</span> : r.isNetNew ? <span className="text-emerald-700 dark:text-emerald-400">net-new</span> : <span className="text-muted-foreground" title={r.dedupeKey ?? ""}>already in People / a campaign</span>}{r.wasCharged ? <span className="text-muted-foreground"> · charged</span> : null}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );

  const nothingYet = shown === "name" ? !q : runId == null;

  return (
    <div className="grid gap-5 lg:grid-cols-[18rem_minmax(0,1fr)]" data-net-new-search>
      {/* The rail: two ways to ask, one above the other. */}
      <aside className="space-y-5 rounded-xl border border-border/70 bg-card p-4 lg:self-start" aria-label="Search for people not here yet">
        {nameForm}
        <div className="space-y-3 border-t border-border/60 pt-4" data-net-new-by-role>
          <RailHeading>Or by role, company and place</RailHeading>
          {roleFilters()}
        </div>
      </aside>

      {/* One table, for whichever was asked last. */}
      <div className="min-w-0 space-y-3">
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-1">{sourceStrip}</div>
          {(earlierRuns.data ?? []).length > 0 && (
            <div className="space-y-1">
              <Label className="text-[11px]">Earlier searches</Label>
              <select aria-label="Open an earlier search" className="h-8 rounded-md border border-input bg-background px-2 text-xs" value={runId ?? ""}
                onChange={(e) => { setRunId(e.target.value ? Number(e.target.value) : null); setShown("role"); }}>
                <option value="">Choose a search</option>
                {(earlierRuns.data ?? []).map((r) => <option key={r.id} value={r.id}>#{r.id} · {new Date(r.createdAt).toLocaleString()} · {r.recordsReturned} previewed</option>)}
              </select>
            </div>
          )}
        </div>
        {shown === "name" ? nameResults() : roleResults()}
        {nothingYet && (
          <div className="rounded-xl border border-dashed border-border p-8 text-center text-xs text-muted-foreground" data-net-new-empty>
            Search by name for one person, or a company and the people there; or set filters and run a search by role, company and place. The results come here, in one table.
          </div>
        )}
      </div>
    </div>
  );
}

export default SourceSearchPanel;
