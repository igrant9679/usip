import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { AddToMenu } from "@/components/usip/AddToMenu";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Shell, useAccentColor } from "@/components/usip/Shell";
import { RecordDrawer } from "@/components/usip/RecordDrawer";
import { RichTextEditor } from "@/components/usip/RichTextEditor";
import { isEmptyEmailBody } from "@shared/emailBody";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { trpc } from "@/lib/trpc";
import { dropLetter, lettersToLeads, useKeptLetter } from "@/lib/keptDrafts";
import { usePermissions } from "@/hooks/usePermissions";
import {
  Loader2, Plus, Sparkles, Target, UserCheck,
  MoreHorizontal, Pencil, Trash2, Send, Wand2, Download, UserPlus,
  Phone, Mail, Linkedin, Clock, CircleDot, Gauge, Inbox, ListPlus, ChevronDown,
} from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { confirmAction } from "@/components/usip/Common";
import { leadTierLabel, tierForGrade, type LeadTier } from "@shared/leadTier";
import { useClearOnChange } from "@/hooks/useClearOnChange";
import { ConvertLeadDialog } from "@/components/usip/ConvertLeadDialog";
import { EditLeadDialog } from "@/components/usip/EditLeadDialog";
import { pressable } from "@/lib/pressable";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { csvCell } from "@shared/csvCell";
import { scoredAgo } from "@/lib/leadScoreText";
import { invalidateLeadReads } from "@/lib/entityCache";
import { recordDeleted } from "@/lib/recordDeleted";
import { PERSON_GOES } from "@shared/recordDelete";
import { HeaderActions } from "@/components/usip/HeaderActions";
import { RecordCards } from "@/components/usip/RecordCards";
import { useIsMobile } from "@/hooks/useMobile";
import { urlParam, useUrlState } from "@/lib/urlState";
import {
  BulkBar, CheckRow, FacetList, FilterGroup, FilterRail, LIST_ACTIONS_TD, LIST_ACTIONS_TH, LIST_BODY, LIST_ROW, LIST_SECTION, LIST_TD, LIST_TH,
  ListEmpty, ListError, ListHead, ListLoading, ListPage, ListPageHeader, ListPager, ListTable, ListTickCell, ListToolbar, SelectAllMatching,
} from "@/components/usip/ListKit";
import { cn } from "@/lib/utils";
import {
  LEAD_GRADES, LEAD_STATUSES, LEAD_STATUS_LABEL, leadFilterCount, leadFilterFrom, leadGradeLabel, leadSourceLabel, type LeadStatus,
} from "@shared/leadFilters";

const NEUTRAL_TONE = "bg-slate-200 text-slate-700";
/** leads.sendAdHocEmailBulk's cap (server/routers/crm.ts LEAD_BULK_SEND_MAX). */
const LEAD_BULK_SEND_MAX = 50;
const PAGE_SIZE = 50;
/** CSV export: fetched this many at a time, up to the most one file holds. */
const LEAD_EXPORT_PAGE = 5000;
const LEAD_EXPORT_MAX = 100_000;
const GRADE_TONE: Record<string, string> = { A: "bg-emerald-100 text-emerald-800", B: "bg-blue-100 text-blue-800", C: "bg-amber-100 text-amber-800", D: "bg-rose-100 text-rose-800" };
const TIER_TONE: Record<LeadTier, string> = {
  cold: NEUTRAL_TONE,
  warm: "bg-yellow-100 text-yellow-800",
  hot: "bg-orange-100 text-orange-800",
  sales_ready: "bg-emerald-100 text-emerald-800",
};

/**
 * The tier badge comes from the SERVER'S grade, not from re-deriving it here.
 *
 * This used to be `tierFromScore(l.score)` against hardcoded 81/61/31, while
 * the server picks the tier with per-workspace thresholds
 * (`lead_score_config.tierSalesReadyMin` and friends) and stores the resulting
 * letter on `leads.grade`. Any workspace that tuned those saw the two badges in
 * this very cell disagree — grade B beside the label "Sales Ready" — and the
 * "A lead becomes Sales-Ready" notification followed the server's answer, not
 * the one on screen. The mapping is a bijection, so the grade is all the client
 * needs; @shared/leadTier owns both directions.
 */
function tierBadge(grade: string | null | undefined): { label: string; cls: string } {
  const tier = tierForGrade(grade);
  return { label: leadTierLabel(tier), cls: tier ? TIER_TONE[tier] : NEUTRAL_TONE };
}

/* ─── Send Email Modal ──────────────────────────────────────────────────── */
function SendEmailModal({ open, onOpenChange, leadIds, onComplete }: { open: boolean; onOpenChange: (v: boolean) => void; leadIds: number[]; onComplete: () => void }) {
  const utils = trpc.useUtils();
  // Kept under the leads ticked: one letter for the list was still there, ready to go, for the next ones.
  const { subject, setSubject, body, setBody, byAi, setByAi } = useKeptLetter(lettersToLeads(leadIds));
  const [aiPrompt, setAiPrompt] = useState("");
  const [useAi, setUseAi] = useState(false);
  const [sent, setSent] = useState(false);
  // Copy only: "Use AI" fills this form and saves no draft (R50).
  const compose = trpc.emailDrafts.compose.useMutation({
    onSuccess: (d) => { setSubject(d.subject ?? ""); setBody(d.body ?? ""); setByAi(); setUseAi(false); },
    onError: (e: any) => toast.error(e.message),
  });
  // One request for every selected lead, capped on the server, one result
  // per lead (R5). It looped the single send from here, one call a lead.
  const tooMany = leadIds.length > LEAD_BULK_SEND_MAX;
  const send = trpc.leads.sendAdHocEmailBulk.useMutation({
    onSuccess: (r, sent) => {
      const failed = r.results.filter((x) => !x.ok);
      if (r.sent === 0) { toast.error(failed[0]?.error ?? "Nothing was sent"); return; }
      if (failed.length) toast.warning(`Sent to ${r.sent} of ${r.results.length}. ${failed.length} not sent: ${failed[0]?.error ?? "failed"}`);
      dropLetter(lettersToLeads(sent.leadIds));
      setSent(true);
      invalidateLeadReads(utils);
      onComplete();
    },
    onError: (e: any) => toast.error(e.message),
  });
  const sending = send.isPending;
  function sendAll() {
    const go = () => send.mutate({ leadIds, subject, body, aiGenerated: byAi });
    // One lead is the composer's own Send; several are a bulk send, said
    // first with the number (audit U5, X1.8).
    if (leadIds.length <= 1) { go(); return; }
    confirmAction({
      title: `Email ${leadIds.length} leads?`,
      description: `"${subject}" goes to each of them separately.`,
      count: { n: leadIds.length, one: "lead" },
      consequence: { kind: "sends", channel: "email", n: leadIds.length },
      confirmLabel: `Send ${leadIds.length}`,
      destructive: false,
    }, go);
  }
  function reset() { setAiPrompt(""); setUseAi(false); setSent(false); }
  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) { reset(); } onOpenChange(v); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader><DialogTitle className="flex items-center gap-2"><Send className="size-4 text-blue-500" />Send Email to {leadIds.length} lead{leadIds.length !== 1 ? "s" : ""}</DialogTitle></DialogHeader>
        {sent ? (
          <div className="py-8 text-center space-y-3">
            <div className="text-4xl">✅</div>
            <p className="text-sm text-muted-foreground">Email sent successfully.</p>
            <Button variant="outline" onClick={reset}>Send another</Button>
          </div>
        ) : (
          <div className="space-y-3 py-2">
            <div className="flex items-center gap-2">
              <Button variant={useAi ? "default" : "outline"} size="sm" onClick={() => setUseAi(!useAi)} className="gap-1.5">
                <Wand2 className="size-3.5" />Use AI
              </Button>
              {useAi && (
                <>
                  <Input aria-label="Describe the email" placeholder="Describe the email…" value={aiPrompt} onChange={(e) => setAiPrompt(e.target.value)} className="flex-1 h-8 text-sm" />
                  <Button size="sm" onClick={() => compose.mutate({ prompt: aiPrompt, toLeadId: leadIds.length === 1 ? leadIds[0] : undefined, previewOnly: true })} disabled={!aiPrompt || compose.isPending}>
                    {compose.isPending ? <Loader2 className="size-3.5 animate-spin" /> : "Generate"}
                  </Button>
                </>
              )}
            </div>
            <div data-kept className="space-y-3">
            <Input aria-label="Subject" placeholder="Subject" value={subject} onChange={(e) => setSubject(e.target.value)} />
            <RichTextEditor placeholder="Body…" value={body} onChange={setBody} minHeight="160px" compact aiContext={{ subject, leadId: leadIds.length === 1 ? leadIds[0] : undefined }} />
            </div>
            {tooMany && (
              <p className="text-xs text-amber-700 dark:text-amber-400">Send to at most {LEAD_BULK_SEND_MAX} leads at a time — {leadIds.length} are selected. For more, add them to a sequence.</p>
            )}
            <div className="flex gap-2 justify-end">
              <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button onClick={sendAll} disabled={!subject || isEmptyEmailBody(body) || sending || tooMany}>
                {sending ? <Loader2 className="size-4 animate-spin mr-1" /> : <Send className="size-4 mr-1" />}
                Send
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/* ─── Main Leads page ───────────────────────────────────────────────────── */
/**
 * Leads on the list template People uses (layout step 5, 2026-12-06): the
 * title row, filters on the left (status, grade, source, from leads.facets),
 * one toolbar with the search, the bar of actions that appears when rows are
 * ticked (it was buttons that appeared in the header), the table, and the
 * pager under it. The filters live in the address (?status=new&grade=A), so
 * a filtered list can be linked to.
 */
export default function Leads() {
  const accent = useAccentColor();
  const [search, setSearch] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [drawer, setDrawer] = useState<{ id: number; name: string; subtitle: string } | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [sendEmailOpen, setSendEmailOpen] = useState(false);
  const [editLead, setEditLead] = useState<any | null>(null);
  // Hiding the Export button is UX, not a boundary — the CSV is built here in
  // the browser from rows leads.list returns, so there is no server call to
  // refuse. See the comment on reports.exportCsv.
  const { can } = usePermissions();
  const utils = trpc.useUtils();
  const phone = useIsMobile();
  const [hideFilters, setHideFilters] = useState(false);
  const [filtersSheet, setFiltersSheet] = useState(false);
  const [openGroups, setOpenGroups] = useState<Set<string>>(new Set(["status", "grade", "source"]));
  const toggleGroup = (g: string) => setOpenGroups((p) => { const n = new Set(p); n.has(g) ? n.delete(g) : n.add(g); return n; });
  const [statuses, setStatuses] = useUrlState("status", urlParam.set());
  const [grades, setGrades] = useUrlState("grade", urlParam.set());
  const [sources, setSources] = useUrlState("source", urlParam.set());
  const toggleIn = (setter: (fn: (p: Set<string>) => Set<string>) => void, v: string) => setter((p) => { const n = new Set(p); n.has(v) ? n.delete(v) : n.add(v); return n; });
  const facets = trpc.leads.facets.useQuery().data;
  // One page at a time, searched in SQL once typing pauses (R49).
  const [page, setPage] = useState(1);
  const query = useDebouncedValue(search.trim());
  const filter = leadFilterFrom(query, statuses, grades, sources);
  const activeCount = leadFilterCount(filter);
  useClearOnChange({ filter }, () => setPage(1));
  const pageQ = trpc.leads.page.useQuery({ ...filter, page, perPage: PAGE_SIZE }, { placeholderData: (prev) => prev });
  const { isLoading, isPlaceholderData, error, refetch } = pageQ;
  const data = pageQ.data?.rows;
  const rows = data ?? [];
  const total = pageQ.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const clearAll = () => { setSearch(""); setStatuses(new Set()); setGrades(new Set()); setSources(new Set()); };
  const [exporting, setExporting] = useState(false);
  // "Select all N matching" (audit 2026-10-20, F30): the filter, acted on by
  // the server. Add to… gets the matching ids; Delete runs as a job.
  const [matchingAll, setMatchingAll] = useState(false);
  // Selection belongs to the rows it was made on (R4).
  useClearOnChange({ filter, page }, () => { setSelectedIds(new Set()); setMatchingAll(false); });
  const matchQ = trpc.leads.matchingIds.useQuery(filter, { enabled: matchingAll });
  const matchIds = (matchQ.data?.ids ?? []) as number[];
  const matchReady = !!matchQ.data && !matchQ.data.capped && matchQ.data.total === total;
  const [deleteJob, setDeleteJob] = useState<number | null>(null);
  const deleteMatching = trpc.leads.bulkByFilter.useMutation({
    onSuccess: (r) => { setDeleteJob(r.jobId); setMatchingAll(false); setSelectedIds(new Set()); toast.info(`Deleting ${r.total.toLocaleString()} ${r.total === 1 ? "lead" : "leads"} in the background.`); },
    onError: (e) => toast.error(e.message),
  });
  const deleteJobQ = trpc.prospects.bulkJob.useQuery({ jobId: deleteJob ?? 0 }, {
    enabled: deleteJob != null,
    refetchInterval: (q) => { const s = (q.state.data as { status?: string } | undefined)?.status; return s === "queued" || s === "running" ? 2500 : false; },
  });
  useEffect(() => {
    const j = deleteJobQ.data;
    if (!j || deleteJob == null || j.id !== deleteJob || j.status === "queued" || j.status === "running") return;
    if (j.status === "done") toast.success(`${j.message ?? "Done"}.`); else toast.error(`Delete ${j.status}${j.message ? `: ${j.message}` : ""}.`);
    invalidateLeadReads(utils);
    setDeleteJob(null);
  }, [deleteJobQ.data, deleteJob]); // eslint-disable-line react-hooks/exhaustive-deps

  const suggestNextAction = trpc.leadsAi.suggestNextAction.useMutation({
    onSuccess: () => invalidateLeadReads(utils),
    onError: (e: any) => toast.error(e.message),
  });
  const rescore = trpc.leadScoring.recompute.useMutation({
    onSuccess: () => { invalidateLeadReads(utils); toast.success("Re-scored"); },
    onError: (e: any) => toast.error("Re-score failed", { description: e.message }),
  });
  // Converting asks what the lead becomes first (R8) — see ConvertLeadDialog.
  const [convertingId, setConvertingId] = useState<number | null>(null);
  const deleteMut = trpc.leads.delete.useMutation({
    onSuccess: (r) => { invalidateLeadReads(utils); recordDeleted(utils, "Lead deleted", r); },
    onError: (e: any) => toast.error(e.message),
  });
  const bulkDeleteMut = trpc.leads.bulkDelete.useMutation({
    onSuccess: (res) => {
      invalidateLeadReads(utils);
      setSelectedIds(new Set());
      recordDeleted(utils, `${res.deleted} lead${res.deleted === 1 ? "" : "s"} deleted`, res);
    },
    onError: (e: any) => toast.error(e.message),
  });

  const allIds = rows.map((l) => l.id);
  const allSelected = allIds.length > 0 && allIds.every((id) => selectedIds.has(id));
  const someSelected = selectedIds.size > 0 || matchingAll;
  const selCount = matchingAll ? total : selectedIds.size;
  const clearSelection = () => { setSelectedIds(new Set()); setMatchingAll(false); };

  function toggleAll() {
    setMatchingAll(false);
    if (allSelected) setSelectedIds(new Set());
    else setSelectedIds(new Set(allIds));
  }
  function toggleOne(id: number) {
    setMatchingAll(false);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  // What to do next with a lead, in the table and on a phone's card.
  const renderNextAction = (l: NonNullable<typeof data>[number]) =>
    (l as any).aiNextAction ? (
      <span
        title={(l as any).aiNextActionNote ?? ""}
        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium cursor-default ${
          (l as any).aiNextAction === "call" ? "bg-violet-100 text-violet-800" :
          (l as any).aiNextAction === "email" ? "bg-blue-100 text-blue-800" :
          (l as any).aiNextAction === "linkedin" ? "bg-sky-100 text-sky-800" :
          "bg-slate-100 text-slate-700"
        }`}
      >
        {(l as any).aiNextAction === "call" && <Phone className="size-3" />}
        {(l as any).aiNextAction === "email" && <Mail className="size-3" />}
        {(l as any).aiNextAction === "linkedin" && <Linkedin className="size-3" />}
        {(l as any).aiNextAction === "wait" && <Clock className="size-3" />}
        {(l as any).aiNextAction}
      </span>
    ) : (
      <Button size="sm" variant="ghost" className="h-6 text-xs px-2" onClick={() => suggestNextAction.mutate({ leadId: l.id })} disabled={suggestNextAction.isPending}>
        <Sparkles className="size-3" /> Suggest
      </Button>
    );

  // A lead's row actions: the table's last column and a phone card's footer (U8).
  const renderLeadActions = (l: NonNullable<typeof data>[number]) => (
    <>
      {l.status !== "converted" && (
        <Button size="sm" variant="outline" className="bg-card" onClick={() => setConvertingId(l.id)}><UserCheck className="size-3.5" /> Convert</Button>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button aria-label="Lead actions" variant="ghost" size="icon" className="size-7">
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem disabled={rescore.isPending} onClick={() => rescore.mutate({ leadId: l.id })}>
            <Sparkles className="size-4 mr-2" />AI score
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => setEditLead(l)}>
            <Pencil className="size-4 mr-2" />Edit
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => setDrawer({ id: l.id, name: `${l.firstName} ${l.lastName}`, subtitle: `${l.title ?? ""} · ${l.company ?? ""}` })}>
            <Target className="size-4 mr-2" />View details
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => { setSelectedIds(new Set([l.id])); setSendEmailOpen(true); }}>
            <Send className="size-4 mr-2" />Send Email
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem className="text-destructive" onClick={() => { confirmAction({ title: `Delete ${l.firstName} ${l.lastName}?`, description: `This lead will be permanently deleted. ${PERSON_GOES} This cannot be undone.`, confirmLabel: "Delete" }, () => { deleteMut.mutate({ id: l.id }); }); }}>
            <Trash2 className="size-4 mr-2" />Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
  const openLead = (l: NonNullable<typeof data>[number]) => setDrawer({ id: l.id, name: `${l.firstName} ${l.lastName}`, subtitle: `${l.title ?? ""} · ${l.company ?? ""}` });

  return (
    <Shell title="Leads">
      <ListPage accent={accent} tourId="leads-table">
        <ListPageHeader
          icon={UserPlus}
          title="Leads"
          accent={accent}
          pageKey="leads"
          purpose="Inbound enquiries (chat, booking pages, forms) waiting to be qualified; converting one creates the company, contact and deal. Every person you have imported or sourced is in People, the person database."
        >
          {/* On a phone New lead stays and Export folds into More (audit U8). */}
          <HeaderActions keep={0} label="More lead actions"
            pinned={<Button size="sm" className="h-7 gap-1.5" onClick={() => setCreateOpen(true)} data-tour-id="leads-new-button"><Plus className="size-3.5" /> New lead</Button>}>
          {can("export_data") && (
          <Button variant="outline" size="sm" className="h-7 gap-1.5" onClick={async () => {
            // Every lead the filters match, not only this page. It stopped at
            // 5,000 without a word, and a failed fetch said nothing at all
            // (rough-edges review, 2026-12-09): it now pages, and says.
            setExporting(true);
            const rows: any[] = [];
            try {
              for (let offset = 0; offset < LEAD_EXPORT_MAX; offset += LEAD_EXPORT_PAGE) {
                const page = await utils.leads.list.fetch({ ...filter, limit: LEAD_EXPORT_PAGE, offset });
                rows.push(...page);
                if (page.length < LEAD_EXPORT_PAGE) break;
              }
            } catch (e) {
              toast.error("Couldn't export the leads", { description: e instanceof Error ? e.message : undefined });
              return;
            } finally {
              setExporting(false);
            }
            if (!rows.length) { toast.info("No leads match these filters."); return; }
            if (rows.length >= LEAD_EXPORT_MAX) toast.info(`Exported the first ${LEAD_EXPORT_MAX.toLocaleString()} leads, highest score first. Narrow the filters for the rest.`);
            const cols = ["id", "firstName", "lastName", "email", "phone", "company", "title", "source", "score", "status", "createdAt"];
            // One CSV cell rule (R63): quotes doubled, formulas neutralised.
            const lines = [cols.join(","), ...rows.map((r: any) => cols.map((c) => csvCell(r[c])).join(","))];
            const blob = new Blob([lines.join("\n")], { type: "text/csv" });
            const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `leads-${Date.now()}.csv`; a.click();
          }} disabled={!total || exporting}>
            {exporting ? <Loader2 className="size-3.5 animate-spin" /> : <Download className="size-3.5" />} Export CSV
          </Button>
          )}
          </HeaderActions>
        </ListPageHeader>

        <div className="flex flex-1 min-h-0">
          {(phone || !hideFilters) && (
            <FilterRail open={filtersSheet} onOpenChange={setFiltersSheet} activeCount={activeCount} onClearAll={clearAll}>
              <FilterGroup id="status" label="Status" icon={CircleDot} count={statuses.size} open={openGroups.has("status")} onToggle={toggleGroup}>
                {LEAD_STATUSES.map((s) => {
                  const n = facets?.statuses.find(([v]) => v === s)?.[1];
                  return <CheckRow key={s} checked={statuses.has(s)} onChange={() => toggleIn(setStatuses, s)} label={LEAD_STATUS_LABEL[s]} hint={n ? String(n) : undefined} />;
                })}
              </FilterGroup>
              <FilterGroup id="grade" label="Score grade" icon={Gauge} count={grades.size} open={openGroups.has("grade")} onToggle={toggleGroup}>
                {LEAD_GRADES.map((g) => {
                  const n = facets?.grades.find(([v]) => v === g)?.[1];
                  return <CheckRow key={g} checked={grades.has(g)} onChange={() => toggleIn(setGrades, g)} label={leadGradeLabel(g)} hint={n ? String(n) : undefined} />;
                })}
              </FilterGroup>
              <FilterGroup id="source" label="Source" icon={Inbox} count={sources.size} open={openGroups.has("source")} onToggle={toggleGroup}>
                <FacetList options={facets?.sources ?? []} selected={sources} onToggle={(v) => toggleIn(setSources, v)} empty="No sources recorded yet." labelOf={leadSourceLabel} />
              </FilterGroup>
            </FilterRail>
          )}

          <section className={LIST_SECTION}>
            <ListToolbar
              phone={phone}
              filtersHidden={hideFilters}
              onFilters={() => (phone ? setFiltersSheet(true) : setHideFilters((v) => !v))}
              activeCount={activeCount}
              search={search}
              onSearch={setSearch}
              searchLabel="Search leads"
            />

            {someSelected && (
              <BulkBar count={selCount} onClear={clearSelection}>
                {/* At most LEAD_BULK_SEND_MAX per send (R5): not offered on all matching. */}
                <Button variant="ghost" size="sm" className="gap-1.5" onClick={() => setSendEmailOpen(true)} disabled={matchingAll} title={matchingAll ? "Send to at most 50 leads at a time — add more to a sequence instead." : undefined}>
                  <Send className="size-4" /> Send email
                </Button>
                {/* The ONE route from a lead into outreach: AddToMenu → ARE
                    campaign or sequence, which resolves leads to their People row
                    (services/crossEngineEnrollment.ts resolveToPeopleIds →
                    leadBridge). The old "Add to Campaign" / "Add to Segment"
                    buttons pushed LEAD ids through the contact-keyed
                    campaigns.addAudience / segments.addContacts inputs — both are
                    int[] so it typechecked, and a lead id silently resolved to
                    whatever CONTACT shared that integer. Removed 2026-09-20;
                    Broadcasts and Segments are contact-keyed products. */}
                {matchingAll && !matchReady ? (
                  <Button variant="ghost" size="sm" className="gap-1.5" disabled title={matchQ.data?.capped ? "Add to… takes at most 5,000 leads; narrow the filters." : "Reading who matches…"}><ListPlus className="size-4" /> Add to…</Button>
                ) : (
                  <AddToMenu leadIds={matchingAll ? matchIds : Array.from(selectedIds)} label="Add to…" onDone={clearSelection}
                    trigger={<Button variant="ghost" size="sm" className="gap-1.5"><ListPlus className="size-4" /> Add to… <ChevronDown className="size-3 opacity-60" /></Button>} />
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  className="gap-1.5 text-destructive hover:text-destructive hover:bg-destructive/10"
                  onClick={() => {
                    if (matchingAll) {
                      confirmAction({ title: `Delete all ${total.toLocaleString()} matching leads?`, count: { n: total, one: "lead" }, description: `Every lead the filters match: ${total.toLocaleString()}. ${PERSON_GOES} This cannot be undone.`, confirmLabel: `Delete ${total.toLocaleString()}` }, () => {
                        deleteMatching.mutate({ action: "delete", filter, expectedTotal: total });
                      });
                      return;
                    }
                    const ids = Array.from(selectedIds);
                    confirmAction({ title: `Delete ${ids.length} lead${ids.length === 1 ? "" : "s"}?`, count: { n: ids.length, one: "lead" }, description: `${PERSON_GOES} This cannot be undone.`, confirmLabel: "Delete" }, () => {
                      bulkDeleteMut.mutate({ ids });
                    });
                  }}
                  disabled={bulkDeleteMut.isPending || deleteMatching.isPending || deleteJob != null}
                >
                  <Trash2 className="size-4" /> Delete
                </Button>
              </BulkBar>
            )}
            {/* Select all N matching (audit 2026-10-20, F30). */}
            <SelectAllMatching
              matchingAll={matchingAll}
              pageAllTicked={allSelected}
              pageCount={allIds.length}
              total={total}
              noun="leads"
              scope={activeCount ? "these filters" : "the list"}
              onSelectAll={() => setMatchingAll(true)}
              onClear={clearSelection}
            />

            <div className={LIST_BODY}>
              {error ? (
                <ListError noun="leads" message={error.message} onRetry={() => refetch()} />
              ) : isLoading ? (
                <ListLoading />
              ) : rows.length === 0 ? (
                <ListEmpty
                  icon={Target}
                  title={activeCount ? "No leads match these filters" : "No leads yet"}
                  body={activeCount ? "Try loosening the filters." : "People who fill in your form, book a time or chat with your agent land here. You can also add one by hand."}
                >
                  {activeCount ? <Button variant="outline" size="sm" className="mt-3" onClick={clearAll}>Clear filters</Button>
                    : <Button asChild size="sm" className="mt-3"><Link href="/v2/inbound/forms">Make a form</Link></Button>}
                </ListEmpty>
              ) : phone ? (
              // One card per lead on a phone, with the row's own actions (audit U8).
              <RecordCards
                label="Leads"
                rows={rows}
                rowKey={(l) => l.id}
                busy={isPlaceholderData}
                primary={(l) => <Link href={`/leads/${l.id}`} onClick={(e) => e.stopPropagation()} className="underline-offset-2 hover:underline">{l.firstName} {l.lastName}</Link>}
                fields={[
                  { key: "title", label: "Title", render: (l) => [l.title, l.company].filter(Boolean).join(" · ") || "—" },
                  { key: "email", label: "Email", render: (l) => l.email || "—" },
                  { key: "source", label: "Source", render: (l) => l.source || "—" },
                  { key: "score", label: "Score", render: (l) => <><span className="font-mono tabular-nums">{l.score}</span> <span className={`ml-1 inline-block px-1.5 rounded text-xs ${l.grade ? GRADE_TONE[l.grade] ?? NEUTRAL_TONE : NEUTRAL_TONE}`}>{l.grade ?? "—"}</span> <span className="text-[10px] text-muted-foreground">{scoredAgo(l.scoredAt)}</span></> },
                  { key: "next", label: "Next action", render: (l) => <span onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>{renderNextAction(l)}</span> },
                  { key: "status", label: "Status", render: (l) => LEAD_STATUS_LABEL[l.status as LeadStatus] ?? l.status },
                ]}
                footer={renderLeadActions}
                onOpen={openLead}
                checked={(l) => matchingAll || selectedIds.has(l.id)}
                onCheck={(l) => toggleOne(l.id)}
                checkLabel="Select lead"
                allChecked={allSelected}
                onCheckAll={toggleAll}
              />
              ) : (
              <ListTable busy={isPlaceholderData}>
                <ListHead allTicked={allSelected} onTickAll={toggleAll}>
                  <th className={LIST_TH}>Name</th>
                  <th className={LIST_TH}>Title / Company</th>
                  <th className={LIST_TH}>Email</th>
                  <th className={LIST_TH}>Source</th>
                  <th className={LIST_TH}>Score</th>
                  <th className={LIST_TH}>Next action</th>
                  <th className={LIST_TH}>Status</th>
                  <th className={LIST_ACTIONS_TH}>Actions</th>
                </ListHead>
                <tbody>
                  {rows.map((l) => (
                    <tr key={l.id} className={`${LIST_ROW} ${selectedIds.has(l.id) ? "bg-primary/5" : ""}`} {...pressable(() => openLead(l), { row: true })}>
                      <ListTickCell label={`Select ${l.firstName} ${l.lastName}`} checked={matchingAll || selectedIds.has(l.id)} onChange={() => toggleOne(l.id)} />
                      <td className={`${LIST_TD} font-medium whitespace-nowrap`} onClick={(e) => e.stopPropagation()}>
                        <Link href={`/leads/${l.id}`} className="underline-offset-2 hover:underline">{l.firstName} {l.lastName}</Link>
                      </td>
                      <td className={`${LIST_TD} text-muted-foreground`}><div className="max-w-[220px] truncate">{[l.title, l.company].filter(Boolean).join(" · ") || "—"}</div></td>
                      <td className={`${LIST_TD} text-muted-foreground`}><div className="max-w-[200px] truncate">{l.email || "—"}</div></td>
                      <td className={`${LIST_TD} text-muted-foreground`}>{l.source || "—"}</td>
                      <td className={`${LIST_TD} whitespace-nowrap`}>
                        <span className="font-mono tabular-nums">{l.score}</span>
                        {/* An unscored lead reads neutral in BOTH badges. It used
                            to show "—" tinted as if it were a C, next to "Cold" —
                            two different fabrications of a score nobody took. */}
                        <span className={`ml-2 inline-block px-1.5 rounded text-xs ${l.grade ? GRADE_TONE[l.grade] ?? NEUTRAL_TONE : NEUTRAL_TONE}`}>{l.grade ?? "—"}</span>
                        {(() => { const t = tierBadge(l.grade); return <span className={`ml-1 inline-block px-1.5 rounded text-xs ${t.cls}`}>{t.label}</span>; })()}
                        {/* When this score was worked out (F41). */}
                        <div className="text-[10px] text-muted-foreground" title={l.scoredAt ? new Date(l.scoredAt).toLocaleString() : undefined}>{scoredAgo(l.scoredAt)}</div>
                      </td>
                      <td className={LIST_TD} onClick={(e) => e.stopPropagation()}>
                        {renderNextAction(l)}
                      </td>
                      <td className={`${LIST_TD} text-muted-foreground`}>{LEAD_STATUS_LABEL[l.status as LeadStatus] ?? l.status}</td>
                      <td className={cn(LIST_ACTIONS_TD, "space-x-1", selectedIds.has(l.id) && "bg-[color-mix(in_srgb,var(--primary)_5%,var(--background))]")} onClick={(e) => e.stopPropagation()}>
                        {renderLeadActions(l)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </ListTable>
              )}
            </div>

            <ListPager page={page} totalPages={pages} perPage={PAGE_SIZE} shown={rows.length} total={total} onPage={setPage} />
          </section>
        </div>
      </ListPage>

      <CreateLeadDialog open={createOpen} onOpenChange={setCreateOpen} />
      <RecordDrawer open={!!drawer} onOpenChange={(v) => !v && setDrawer(null)} relatedType="lead" relatedId={drawer?.id ?? null} title={drawer?.name ?? ""} subtitle={drawer?.subtitle} />
      <SendEmailModal open={sendEmailOpen} onOpenChange={setSendEmailOpen} leadIds={Array.from(selectedIds)} onComplete={() => setSelectedIds(new Set())} />
      {editLead && (
        <EditLeadDialog lead={editLead} open={!!editLead} onOpenChange={(v) => !v && setEditLead(null)} onSaved={() => setEditLead(null)} />
      )}
      <ConvertLeadDialog leadId={convertingId} onOpenChange={(o) => { if (!o) setConvertingId(null); }} />
    </Shell>
  );
}

function CreateLeadDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const utils = trpc.useUtils();
  // A lead or contact that already has this address (or this name at this
  // company) is shown before anything is saved (audit 2026-10-20, F36); the
  // server refuses the duplicate too unless "Create anyway" is pressed.
  const [dupes, setDupes] = useState<Array<{ kind: string; id: number; name: string; email: string | null; company: string | null; matchedBy: string }> | null>(null);
  const [pending, setPending] = useState<null | { firstName: string; lastName: string; email?: string; company?: string; title?: string; source: string }>(null);
  const [checking, setChecking] = useState(false);
  const create = trpc.leads.create.useMutation({
    onSuccess: () => { invalidateLeadReads(utils); onOpenChange(false); setDupes(null); setPending(null); toast.success("Lead created"); },
    onError: (e) => toast.error("Failed to create lead", { description: e.message }),
  });
  const submitLead = async (v: NonNullable<typeof pending>) => {
    setChecking(true);
    try {
      const found = await utils.leads.duplicateCheck.fetch({ email: v.email, firstName: v.firstName, lastName: v.lastName, company: v.company });
      if (found.length > 0) { setPending(v); setDupes(found); return; }
    } catch {
      /* the server checks again on create */
    } finally {
      setChecking(false);
    }
    create.mutate(v);
  };
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) { setDupes(null); setPending(null); } onOpenChange(o); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>New lead</DialogTitle></DialogHeader>
        {dupes && pending && (
          <div role="alert" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-900 dark:bg-amber-950/30">
            <p className="font-medium text-amber-900 dark:text-amber-200">This person may already be here</p>
            <ul className="mt-1 space-y-0.5 text-xs text-amber-900/90 dark:text-amber-200/90">
              {dupes.map((d) => (
                <li key={`${d.kind}-${d.id}`}>
                  {d.kind === "lead" ? "Lead" : "Contact"} <strong>{d.name || d.email}</strong>{d.company ? ` at ${d.company}` : ""}, same {d.matchedBy}
                </li>
              ))}
            </ul>
            <div className="mt-2 flex justify-end gap-2">
              <Button type="button" size="sm" variant="ghost" onClick={() => { setDupes(null); setPending(null); }}>Back</Button>
              <Button type="button" size="sm" variant="outline" disabled={create.isPending} onClick={() => create.mutate({ ...pending, allowDuplicate: true })}>Create anyway</Button>
            </div>
          </div>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            void submitLead({
              firstName: String(f.get("firstName")),
              lastName: String(f.get("lastName")),
              email: String(f.get("email") ?? "") || undefined,
              company: String(f.get("company") ?? "") || undefined,
              title: String(f.get("title") ?? "") || undefined,
              source: String(f.get("source") ?? "manual") || "manual",
            });
          }}
          className="space-y-3"
        >
          <div className="grid grid-cols-2 gap-3">
            <Field name="firstName" label="First name" required />
            <Field name="lastName" label="Last name" required />
          </div>
          <Field name="email" label="Email" type="email" />
          <div className="grid grid-cols-2 gap-3">
            <Field name="title" label="Title" />
            <Field name="company" label="Company" />
          </div>
          <Field name="source" label="Source" placeholder="manual / webform / event…" />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={create.isPending || checking}>Create</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Field(props: { name: string; label: string; type?: string; required?: boolean; placeholder?: string; defaultValue?: string }) {
  return (
    <div className="space-y-1">
      <Label htmlFor={props.name}>{props.label}</Label>
      <Input id={props.name} name={props.name} type={props.type ?? "text"} required={props.required} placeholder={props.placeholder} defaultValue={props.defaultValue} />
    </div>
  );
}
