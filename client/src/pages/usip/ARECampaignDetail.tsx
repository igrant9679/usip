/**
 * ARE Campaign Detail — Enhanced
 *
 * Tabs: Overview · Prospects · Scraper · Step performance · Signal Feed
 *
 * "Step performance" was labelled "A/B Variants" and described a two-variant
 * experiment that has never existed — see the tab body and
 * server/areAbVariantWiring.test.ts.
 *
 * Key improvements:
 *   - PageHeader with breadcrumb, status badge, and pause/activate CTA
 *   - StatCard row using Shell design system tokens
 *   - Prospect queue with ICP score ring, enrichment progress, and slide-over dossier
 *   - Intelligence dossier in a Sheet slide-over (not inline panel)
 *   - Sequence viewer with quality score bar
 *   - Scraper panel with source icons and live result count
 *   - A/B variant cards with reply-rate comparison bars
 *   - Signal feed with sentiment colour coding and action badges
 */
import { clearYear } from "@shared/clearYear";
import { chipStyle, chipText } from "@/lib/chipText";
import { Shell, PageHeader, StatCard, EmptyState } from "@/components/usip/Shell";
import { ConfirmButton, confirmAction } from "@/components/usip/Common";
import { ProspectAvatar } from "@/components/usip/ProspectAvatar";
import { emailStatusBadge, genericInboxBadge } from "@/components/usip/people/peopleShared";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Checkbox } from "@/components/ui/checkbox";
import { AreBulkActionBar, type BulkActionDef } from "@/components/usip/AreBulkActionBar";
import { useRowSelection } from "@/hooks/useRowSelection";
import { describeEnrichmentError, type EnrichmentErrorTone } from "@shared/enrichmentErrorLabel";
import { plainText } from "@shared/htmlText";
import { QueryError } from "@/components/usip/Shell";
import { NotFoundState, isNotFoundError } from "@/components/usip/QueryState";

/** Tone → colour for an enrichment reason line: brown for information
 *  ("Not in QuickEnrich"), amber for transient, red for a real failure.
 *  Defined HERE (not in shared/) because Tailwind's content scan is rooted at
 *  client/ — a class string it cannot see is never generated. */
const ENRICHMENT_TONE_CLASS: Record<EnrichmentErrorTone, string> = {
  info: "text-[#8B5A2B] dark:text-[#C08457]",
  warn: "text-amber-700 dark:text-amber-500",
  error: "text-destructive/90",
};
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel,
  AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Separator } from "@/components/ui/separator";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useClearOnChange } from "@/hooks/useClearOnChange";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { usePageVisible } from "@/hooks/usePageVisible";
import { tablistProps, tabProps } from "@/lib/tabs";
import { RejectProspectDialog, type RejectTarget } from "@/components/usip/are/RejectProspectDialog";
import { DossierActionBar, type DossierProspect } from "@/components/usip/are/DossierActionBar";
import { ENRICHMENT_STATES, PROSPECT_VIEW_KEYS, PROSPECT_VIEW_LABEL, type EnrichmentState, type ProspectView } from "@shared/areProspectViews";
import { trpc } from "@/lib/trpc";
import { usePermissions } from "@/hooks/usePermissions";
import { ActiveSequenceTimeline } from "@/components/usip/are/ActiveSequenceTimeline";
import { AreMessageDialog } from "@/components/usip/are/AreMessageDialog";
import { IntelligenceDossier } from "@/components/usip/are/IntelligenceDossier";
import { CampaignResearchCard } from "@/components/usip/are/CampaignResearchCard";
import { CampaignProductCard } from "@/components/usip/are/CampaignProductCard";
import { useProductChoices } from "@/components/usip/ProductSelect";
import { CampaignStallPanel, STALL_JUMPS, type StallJump } from "@/components/usip/are/CampaignStallPanel";
import { useCampaignSwitch } from "@/components/usip/are/activateConfirm";
import { CampaignSourceHealth } from "@/components/usip/are/CampaignSourceHealth";
import { PlaceVerdictBadge } from "@/components/usip/are/PlaceVerdictBadge";
import { CampaignTargetingCard } from "@/components/usip/are/CampaignTargetingCard";
import { targetingFromOverrides } from "@shared/campaignTargeting";
import { campaignLaunchSearches } from "@shared/discoveryQueries";
import { launcherBudgetLine } from "@shared/spendPreview";
import { useSourceBudgets } from "@/components/usip/SpendPreview";
import { PERSON_REJECT_PRESETS, isRejectionKind, rejectionKindLabel, type RejectionKind } from "@shared/rejectionKind";
import { ARE_COMPLETED_HINT, areAutonomyLabel, areCampaignIsCompleted, areStatusLabel } from "@shared/areCampaignLabels";
import type { FunnelSelection } from "@/components/usip/are/StepFunnelSankey";
import { OutreachExplainer } from "@/components/usip/OutreachExplainer";
import {
  DEFAULT_DISPATCH_TABLE_STATE, OUTCOME_LABEL, OUTCOME_ORDER, filterDispatches, groupDispatchesByStep, isFiltered,
  nextSort, outcomeCounts, outcomeOf, sortDispatches, type DispatchSortKey, type DispatchTableState,
} from "@/components/usip/are/dispatchTableModel";
import { RichTextEditor } from "@/components/usip/RichTextEditor";
import { sanitizeEmailHtml } from "@/lib/sanitizeHtml";
import { chatText, isHtmlBody } from "@shared/emailBody";
import { CampaignSourcesCard } from "@/components/usip/are/CampaignSourcesCard";
import { CampaignBasicsCard } from "@/components/usip/are/CampaignBasicsCard";
import { UNSAVED_LEAVE_MESSAGE, useRegisterDraft, useSettingsDrafts } from "@/components/usip/are/settingsDrafts";
import { dropUnsaved, useUnsavedChangesGuard } from "@/lib/leaveGuard";
import { draftSent, keepDraft, useKeptDraft } from "@/lib/keptDrafts";
import { basicsChanges, basicsProblem, type BasicsDraft } from "@shared/areCampaignBasics";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useWorkspaceRole } from "@/hooks/useWorkspaceRole";
import { rankOf } from "@shared/roleRank";
import { dayOffsetForPosition, sanitizeDayOffsets } from "@shared/areStepCadence";
import { UNSENDABLE_CHANNEL_REASON, isSendableChannel } from "@shared/areSequenceSteps";
import { APPROVE_THRESHOLD_EXPLAINER, APPROVE_THRESHOLD_START, approveThresholdSummary } from "@shared/areApproveThreshold";
import { EMPTY_FIXED_COPY, fixedStepDay, usableFixedSteps } from "@shared/areFixedCopy";
import { IMPORT_CHUNK, addImportTotals, emptyImportTotals, importSummary } from "./areImportModel";
import {
  signalMeta, describeSignal, actionLabel, signalSourceLabel, stepLabelFromPayload,
  type AreSignalChannel,
} from "@shared/areSignals";
import {
  Activity,
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ArrowUpDown,
  AtSign,
  BarChart2,
  Bot,
  Brain,
  CalendarClock,
  CheckCircle2,
  ChevronRight,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FlaskConical,
  Globe,
  History,
  Linkedin,
  ListOrdered,
  Loader2,
  Megaphone,
  MessageSquare,
  Newspaper,
  Pause,
  Pencil,
  Pin,
  Play,
  Plus,
  Radar,
  RefreshCcw,
  RefreshCw,
  ScrollText,
  Search,
  Settings,
  Sparkles,
  Star,
  StickyNote,
  Target,
  Trash2,
  TrendingDown,
  TrendingUp,
  Upload,
  UserPlus,
  Users,
  X,
  XCircle,
  Zap,
} from "lucide-react";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { lazyChunk } from "@/lib/lazyChunk";
import { Link, useParams, useLocation } from "wouter";
import { toast } from "sonner";
import { pressable } from "@/lib/pressable";
import { runSummary, useFollowRun } from "@/lib/discoveryRun";
import { SourceBudgetLine } from "@/components/usip/SpendPreview";
import { invalidateCampaignReads } from "@/lib/entityCache";
import { urlParam, useUrlState, type UrlParam } from "@/lib/urlState";
import { HeaderActions } from "@/components/usip/HeaderActions";

/* ─── CSV import helper ────────────────────────────────────────────────────── */
export type ImportRow = {
  firstName?: string; lastName?: string; email?: string; title?: string;
  companyName?: string; companyDomain?: string; phone?: string;
  linkedinUrl?: string; industry?: string; geography?: string;
};

/** Split one CSV line, honouring double-quoted fields (commas + "" escapes). */
function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "", inQ = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inQ) {
      if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else inQ = false; }
      else cur += c;
    } else if (c === '"') inQ = true;
    else if (c === ",") { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

/** Parse a CSV string into ImportRows, mapping common header aliases. */
function parseImportCsv(text: string): ImportRow[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "");
  if (lines.length < 2) return [];
  const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, "");
  const headers = splitCsvLine(lines[0]).map(norm);
  const idx = (aliases: string[]) => headers.findIndex((h) => aliases.includes(h));
  const col = {
    first: idx(["firstname", "first", "givenname", "fname"]),
    last: idx(["lastname", "last", "surname", "familyname", "lname"]),
    name: idx(["name", "fullname", "contactname"]),
    email: idx(["email", "emailaddress", "workemail", "email1"]),
    title: idx(["title", "jobtitle", "position", "role"]),
    company: idx(["company", "companyname", "organization", "organisation", "account", "employer"]),
    domain: idx(["domain", "companydomain", "website", "companywebsite", "url", "site"]),
    phone: idx(["phone", "phonenumber", "mobile", "tel", "telephone"]),
    linkedin: idx(["linkedin", "linkedinurl", "linkedinprofile", "liurl"]),
    industry: idx(["industry", "sector", "vertical"]),
    geography: idx(["geography", "location", "city", "region", "state", "country", "geo"]),
  };
  const rows: ImportRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const c = splitCsvLine(lines[i]);
    const get = (n: number) => (n >= 0 && n < c.length ? c[n].trim() : "");
    let first = get(col.first), last = get(col.last);
    if (!first && !last && col.name >= 0) {
      const full = get(col.name);
      const sp = full.lastIndexOf(" ");
      first = sp === -1 ? full : full.slice(0, sp);
      last = sp === -1 ? "" : full.slice(sp + 1);
    }
    const row: ImportRow = {
      firstName: first || undefined, lastName: last || undefined,
      email: get(col.email) || undefined, title: get(col.title) || undefined,
      companyName: get(col.company) || undefined, companyDomain: get(col.domain) || undefined,
      phone: get(col.phone) || undefined, linkedinUrl: get(col.linkedin) || undefined,
      industry: get(col.industry) || undefined, geography: get(col.geography) || undefined,
    };
    if (row.firstName || row.lastName || row.email) rows.push(row);
  }
  return rows;
}

/* ─── constants ────────────────────────────────────────────────────────────── */
const SOURCE_ICON: Record<string, React.ElementType> = {
  internal: Users,
  google_business: Globe,
  linkedin: Linkedin,
  web: Globe,
  news: Newspaper,
  ai_research: Brain,
};

const SOURCE_LABEL: Record<string, string> = {
  google_business: "Google Business",
  linkedin: "LinkedIn",
  web: "Web",
  news: "News",
};

const ENRICH_COLOR: Record<string, string> = {
  pending: "#94A3B8",
  enriching: "#F59E0B",
  complete: "#34D399",
  failed: "#F87171",
};

const SEQ_COLOR: Record<string, string> = {
  pending: "#94A3B8",
  approved: "#34D399",
  enrolled: "#60A5FA",
  skipped: "#F87171",
  completed: "#A78BFA",
  replied: "#FB923C",
  // Staged outside the queue while the email-finder works (no-email door).
  sourcing: "#38BDF8",
};

const SIGNAL_COLORS: Record<string, string> = {
  positive: "#34D399",
  negative: "#F87171",
  objection: "#F59E0B",
  neutral: "#94A3B8",
};

/** Rejected prospects per page on the Rejections tab (A44). */
const REJECTION_PAGE = 100;
/** Prospects per page on the Prospects tab (A45). */
const PROSPECT_PAGE = 100;
/** Sequences per page on the Sequences tab (A44): each row carries its whole sequence. */
const SEQUENCE_PAGE = 50;
/** How often "Approve all (N)" re-counts while the Prospects tab is in view (U24). */
const APPROVAL_POLL_MS = 15_000;

/** The reasons a person picks from (shared with the approval queue, F16). */
const REJECT_TEMPLATES: string[] = [...PERSON_REJECT_PRESETS];

/* ── Mass-action catalogues per tab (what each tab offers; the server owns what each does) ── */
/** One ICP score per prospect (scoreIcpMatch: one AI call). */
const RE_EVALUATE_CONFIRM: BulkActionDef["confirm"] = {
  title: "Re-evaluate",
  body: "{n} prospects are scored against the campaign's ICP again, and can move into or out of review.",
  cta: "Re-evaluate",
  facts: (n) => ({ cost: { kind: "ai", calls: n, what: "(one ICP score each)" } }),
};
/** Lets an address that is not marked valid be emailed (server: are/emailGate). */
const RELEASE_ADDRESS_CONFIRM: BulkActionDef["confirm"] = {
  title: "Email these addresses anyway",
  body: "{n} prospects are emailed at the address on file, although it is not marked valid. More of these bounce, and bounces hurt your sending reputation. An address marked invalid stays on hold.",
  cta: "Email anyway",
};
/** The badge on a person whose email waits for a confirmed address. */
const AddressHoldBadge = () => (
  <span className="shrink-0 rounded px-1.5 py-0.5 text-[10px] bg-amber-500/15 text-amber-800 dark:text-amber-300"
    title="Their email waits: campaigns email only addresses marked valid. A manager can select them and choose Email anyway.">
    Address on hold
  </span>
);
const PROSPECT_TAB_ACTIONS: BulkActionDef[] = [
  // Approve, Enrich and Re-evaluate ask first (audit U5, X1.8): approval moves
  // people toward outreach, and the other two spend.
  { key: "approve", label: "Approve", icon: <CheckCircle2 className="size-3 text-emerald-600" />, confirm: { title: "Approve", body: "{n} prospects are approved for this campaign's outreach. If the campaign is active, the engine enrols them on a later cycle, within its daily send cap; nothing sends while it is paused.", cta: "Approve" } },
  { key: "reject", label: "Reject", icon: <XCircle className="size-3 text-destructive" />, params: "reason", presets: REJECT_TEMPLATES, confirm: { title: "Reject", body: "{n} prospects are marked rejected and leave the review queue.", cta: "Reject" } },
  { key: "skip", label: "Skip", title: "Skip without a reason (kept, not sequenced)" },
  { key: "enrich", label: "Enrich", icon: <Sparkles className="size-3" />, title: "Run the enrich agent on each (may spend credits)", confirm: { title: "Enrich", body: "The enrich agent runs on {n} prospects.", cta: "Spend and enrich", facts: (n) => ({ cost: { kind: "areEnrich", people: n } }) } },
  { key: "reEvaluate", label: "Re-evaluate", icon: <RefreshCcw className="size-3" />, title: "Re-score ICP fit", confirm: RE_EVALUATE_CONFIRM },
  { key: "generateSequence", label: "Generate sequences", icon: <Sparkles className="size-3" />, params: "regenerate" },
  { key: "releaseAddress", label: "Email anyway", title: "For an address on hold because it is not marked valid", confirm: RELEASE_ADDRESS_CONFIRM },
  { key: "addToList", label: "Add to list", params: "list" },
  { key: "createTasks", label: "Create tasks", params: "task" },
  { key: "linkToPeople", label: "Link to People", title: "Make sure each has a People record (site-wide)" },
  { key: "suppress", label: "Suppress", variant: "destructive", params: "suppress", confirm: { title: "Suppress", body: "{n} prospects will never be emailed again, by any sender in Velocity.", cta: "Suppress" } },
];
const SEQUENCE_TAB_ACTIONS: BulkActionDef[] = [
  { key: "pauseSequence", label: "Pause", icon: <Pause className="size-3 text-amber-600" /> },
  { key: "resumeSequence", label: "Resume", icon: <Play className="size-3 text-emerald-600" />, confirm: { title: "Resume sequences", body: "{n} sequences resume: their next steps go out on the campaign's cadence, within its daily send cap and send window.", cta: "Resume" } },
  { key: "cancelSequence", label: "Cancel sequence", variant: "destructive", icon: <X className="size-3" />, params: "reason", confirm: { title: "Cancel sequences", body: "{n} sequences stop; pending steps are dropped, sent steps stay in history.", cta: "Cancel sequences" } },
  { key: "generateSequence", label: "Regenerate", icon: <Sparkles className="size-3" />, params: "regenerate" },
  { key: "releaseAddress", label: "Email anyway", title: "For an address on hold because it is not marked valid", confirm: RELEASE_ADDRESS_CONFIRM },
  { key: "addToList", label: "Add to list", params: "list" },
  { key: "createTasks", label: "Create tasks", params: "task" },
  { key: "suppress", label: "Suppress", variant: "destructive", params: "suppress", confirm: { title: "Suppress", body: "{n} prospects will never be emailed again, by any sender in Velocity, and their sequences are canceled.", cta: "Suppress" } },
];
/**
 * Under Pending / Approved the rows have no sequence yet, so the mass action
 * is the same thing as the per-row "Generate sequence" button — generate,
 * immediately, no prompt (owner ask 2026-08-19: "mass generate sequences for
 * those in Pending"). Elsewhere it is a Regenerate that asks before it
 * replaces an existing sequence.
 */
function sequenceTabActions(filter: FilterKey): BulkActionDef[] {
  if (filter !== "pending" && filter !== "approved") return SEQUENCE_TAB_ACTIONS;
  return [
    /**
     * Activate = approve + enroll NOW (owner ask 2026-08-20: "mass activate
     * the generated sequence"). This is the outward-facing one — on an
     * active campaign, enrolled step 1s dispatch on the next engine cycle —
     * so the confirm body states the number and the consequence in plain
     * words (the 2026-08-16 bulk-approval incident is why it never runs
     * without its own explicit confirmation).
     */
    {
      key: "activateSequence", label: "Activate", variant: "default",
      icon: <Play className="size-3" />,
      title: "Approve the selected prospects and enroll their generated sequences now",
      confirm: {
        title: "Activate sequences",
        body: "{n} selected prospects are approved for live outreach and their generated sequences enroll immediately. If this campaign is active, step 1 emails start going out on the next engine cycle (within minutes) under the daily send cap; if it is paused, nothing sends until it is activated. Prospects without a generated sequence are skipped and reported, and email-less prospects wait at enrolment until an address is found.",
        cta: "Activate",
      },
    },
    { key: "generateSequence", label: "Generate", icon: <Sparkles className="size-3" />, title: "Generate a sequence for each selected prospect (same as the row button)" },
    // Timeline editing lives where sequences are still DRAFTS (owner ask
    // 2026-08-20): under Pending/Approved nothing has dispatched, so mass
    // re-timing is review-stage planning, not moving live sends. In-flight
    // prospects are re-timed by the campaign-wide cadence on Settings.
    { key: "editTimeline", label: "Edit timeline", icon: <CalendarClock className="size-3" />, params: "timeline", title: "Set when each step goes out for the selected prospects" },
    ...SEQUENCE_TAB_ACTIONS.filter((a) => a.key !== "generateSequence" && a.key !== "pauseSequence" && a.key !== "resumeSequence"),
  ];
}
const REJECTION_TAB_ACTIONS: BulkActionDef[] = [
  { key: "restore", label: "Restore to pending", icon: <RefreshCcw className="size-3" />, params: "reason", confirm: { title: "Restore", body: "{n} rejected prospects go back to pending and are screened again by the engine.", cta: "Restore" } },
  { key: "reEvaluate", label: "Re-evaluate", icon: <RefreshCcw className="size-3" />, confirm: RE_EVALUATE_CONFIRM },
  { key: "addToList", label: "Add to list", params: "list" },
  { key: "createTasks", label: "Create tasks", params: "task" },
  { key: "suppress", label: "Suppress", variant: "destructive", params: "suppress", confirm: { title: "Suppress", body: "{n} prospects will never be emailed again, by any sender in Velocity.", cta: "Suppress" } },
];
const SIGNAL_TAB_ACTIONS: BulkActionDef[] = [
  { key: "createTasks", label: "Create tasks", params: "task" },
  { key: "addToList", label: "Add to list", params: "list" },
  { key: "pauseSequence", label: "Pause", icon: <Pause className="size-3 text-amber-600" /> },
  { key: "cancelSequence", label: "Cancel sequence", variant: "destructive", icon: <X className="size-3" />, params: "reason", confirm: { title: "Cancel sequences", body: "{n} sequences stop; pending steps are dropped.", cta: "Cancel sequences" } },
  { key: "linkToPeople", label: "Link to People" },
  { key: "suppress", label: "Suppress", variant: "destructive", params: "suppress", confirm: { title: "Suppress", body: "{n} prospects will never be emailed again, by any sender in Velocity.", cta: "Suppress" } },
];

/* ─── ICP score ring ───────────────────────────────────────────────────────── */
function IcpRing({ score }: { score: number }) {
  const color = score >= 70 ? "#34D399" : score >= 40 ? "#F59E0B" : "#F87171";
  const r = 14;
  const circ = 2 * Math.PI * r;
  const dash = (score / 100) * circ;
  return (
    <div className="relative size-9 shrink-0">
      <svg viewBox="0 0 36 36" className="size-9 -rotate-90">
        <circle cx="18" cy="18" r={r} fill="none" stroke="currentColor" strokeWidth="3" className="text-muted/30" />
        <circle
          cx="18" cy="18" r={r} fill="none"
          stroke={color} strokeWidth="3"
          strokeDasharray={`${dash} ${circ}`}
          strokeLinecap="round"
        />
      </svg>
      <div className="absolute inset-0 flex items-center justify-center">
        <span className="text-[10px] font-bold tabular-nums" style={{ color: chipText(color) }}>{score}</span>
      </div>
    </div>
  );
}

/* ─── Single source of truth for cross-tab invalidation ───────────────
 *
 * Every campaign tab (Prospects, Sequences, Step performance, Logs, Scraper)
 * reads from the same underlying prospect_queue + prospect_intelligence
 * + are_ab_variants + are_engine_logs rows. Any state-change mutation
 * (approve, enrich, skip, generate, edit, cancel, pause, resume) must
 * invalidate ALL of these or one tab will show stale data while the
 * other reflects the new state — the exact bug the user filed.
 *
 * This hook centralises the invalidation set so every mutation site can
 * call invalidateAll() and trust that every tab refreshes in lockstep.
 * Using React Query cache invalidation (already in use via @trpc/react-
 * query) instead of a separate Zustand/Redux store — the cache IS the
 * global store, and adding a second one would create the disconnected-
 * data problem we're trying to fix.
 *
 * 2026-11-08 (audit X1.7): the set is now the campaign family's helper,
 * which invalidates every `are` read and the attention panel, so the hub,
 * the approvals queue and the campaign list refresh too, not only this
 * page's tabs. `campaignId` stays in the signature for the callers. */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
function useCampaignSync(_campaignId: number) {
  const utils = trpc.useUtils();
  return {
    invalidateAll: () => invalidateCampaignReads(utils),
  };
}

/* ─── Prospect row ─────────────────────────────────────────────────────────── */
function ProspectRow({
  p, campaignId, onSelect, selected, onReject,
}: {
  p: any; campaignId: number; onSelect: (id: number) => void; selected: boolean;
  /** Opens the tab's Reject dialog for this row (A51). */
  onReject: (t: RejectTarget) => void;
}) {
  const { invalidateAll } = useCampaignSync(campaignId);
  const [genStartedAt, setGenStartedAt] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);

  // Tick a 1s timer while a generate is in flight so the user sees
  // forward progress instead of an infinite spinner.
  useEffect(() => {
    if (genStartedAt == null) { setElapsed(0); return; }
    const id = setInterval(() => setElapsed(Math.round((Date.now() - genStartedAt) / 1000)), 500);
    return () => clearInterval(id);
  }, [genStartedAt]);

  const enrich = trpc.are.prospects.enrich.useMutation({
    onSuccess: () => { toast.success("Enrichment started"); setTimeout(invalidateAll, 3000); },
    onError: (e) => toast.error(e.message),
  });
  // Approved rows leave the review queue (tracker 12), so the toast says where they went.
  const approve = trpc.are.prospects.approve.useMutation({
    onSuccess: () => { toast.success("Approved for sequencing — now under Approved"); invalidateAll(); },
    onError: (e) => toast.error(e.message),
  });
  // Awaited generate — server now blocks until the LLM pipeline finishes
  // and returns concrete counts, so we can show a precise success toast
  // and only refetch when there's actually new data to read.
  const genSeq = trpc.are.prospects.generateSequence.useMutation({
    onMutate: () => { setGenStartedAt(Date.now()); },
    onSuccess: (r) => {
      setGenStartedAt(null);
      toast.success(
        r.reused
          ? `Sequence already existed (${r.steps} steps) — reused`
          : `Sequence created — ${r.steps} step${r.steps === 1 ? "" : "s"}, quality ${r.qualityScore}/40, ${(r.durationMs / 1000).toFixed(1)}s`,
        { duration: 6000 },
      );
      invalidateAll();
    },
    onError: (e) => {
      setGenStartedAt(null);
      // Persistent toast — gen failures need to stay visible long enough
      // for the user to read the underlying LLM error.
      toast.error(`Sequence generation failed: ${e.message}`, { duration: 10000 });
    },
  });

  const SrcIcon = SOURCE_ICON[p.sourceType] ?? Globe;
  const enrichColor = ENRICH_COLOR[p.enrichmentStatus] ?? "#94A3B8";
  const seqColor = SEQ_COLOR[p.sequenceStatus] ?? "#94A3B8";

  // People-as-master: when the row is linked to a canonical People record,
  // render THAT — same avatar treatment, contact hierarchy and badges as the
  // People tab. Queue mirror columns remain the fallback for unlinked rows.
  const person = (p as { person?: any }).person ?? null;
  const displayFirst = person?.firstName ?? p.firstName;
  const displayLast = person?.lastName ?? p.lastName;
  const displayTitle = person?.title ?? p.title;
  const displayCompany = person?.company ?? p.companyName;
  const displayEmail = person?.email ?? p.email;
  const displayPhone = person?.phone ?? p.phone;
  const displayLinkedin = person?.linkedinUrl ?? p.linkedinUrl;
  const fullName = `${displayFirst ?? ""} ${displayLast ?? ""}`.trim() || "—";

  return (
    <div
      className={`group flex flex-wrap sm:flex-nowrap items-center gap-x-3 gap-y-1 rounded-xl border px-3 py-2.5 cursor-pointer transition-all ${
        selected
          ? "border-primary/50 bg-primary/5 shadow-sm"
          : "border-border bg-card hover:border-primary/20 hover:shadow-sm"
      }`}
      {...pressable(() => onSelect(p.id))}
    >
      {/* ICP ring or source icon */}
      {p.icpMatchScore != null ? (
        <IcpRing score={p.icpMatchScore} />
      ) : (
        <div className="size-9 rounded-full bg-muted flex items-center justify-center shrink-0">
          <SrcIcon className="size-4 text-muted-foreground" />
        </div>
      )}

      {/* Identity — People's avatar + name + title · company hierarchy */}
      <ProspectAvatar image={person?.profile_image ?? null} name={fullName} size="sm" className="!size-7 !text-[10px] shrink-0" />
      <div className="flex-1 min-w-44">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="text-sm font-medium truncate">{fullName}</span>
          {displayLinkedin ? (
            <a
              href={displayLinkedin}
              target="_blank" rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              title="Open LinkedIn profile"
              className="tap inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[3px] bg-[#0A66C2] text-[10px] font-bold leading-none text-white hover:opacity-80"
            >
              in
            </a>
          ) : null}
          {/* The queue row is not a page — the person record is (owner ask
              2026-09-20). Same ternary as the Signals tab's SignalRow. */}
          {p.personProspectId ? (
            <Link
              href={`/prospects/${p.personProspectId}`}
              onClick={(e: any) => e.stopPropagation()}
              title="Open the full person record"
              className="tap inline-flex size-4 shrink-0 items-center justify-center rounded hover:bg-muted text-muted-foreground"
            >
              <ExternalLink className="size-3" />
            </Link>
          ) : null}
        </div>
        <div className="text-xs text-muted-foreground truncate">
          {[displayTitle, displayCompany].filter(Boolean).join(" · ") || "—"}
        </div>
        {(displayEmail || displayPhone) && (
          <div className="mt-0.5 flex min-w-0 flex-wrap sm:flex-nowrap items-center gap-x-2 text-[11px] text-muted-foreground">
            {displayEmail ? (
              <span className="flex min-w-0 max-w-full flex-wrap sm:flex-nowrap items-center gap-x-1">
                <span className="min-w-0 max-w-full truncate" title={displayEmail}>{displayEmail}</span>
                {person ? emailStatusBadge(person.emailStatus) : null}
                {genericInboxBadge(displayEmail)}
                {p.addressOnHold ? <AddressHoldBadge /> : null}
              </span>
            ) : null}
            {displayPhone ? <span className="shrink-0 tabular-nums">{displayPhone}</span> : null}
            {/* F17: the territory verdict, beside the contact details rather
                than near the ICP ring — it is a fact about the person, not a
                component of their fit score. */}
            <PlaceVerdictBadge verdict={p.placeVerdict} place={p.placeJudged} className="shrink-0" />
          </div>
        )}
        {p.enrichmentStatus === "failed" && p.enrichmentError && (() => {
          // "quickenrich: no_match" is a fact (not in that database), not a
          // fault: shown as "Not in QuickEnrich" in brown; real failures stay
          // red. The raw reason stays in the tooltip.
          const e = describeEnrichmentError(p.enrichmentError)!;
          return (
            <div
              className={`text-[11px] mt-0.5 line-clamp-2 ${ENRICHMENT_TONE_CLASS[e.tone]}`}
              title={e.detail}
            >
              {e.tone === "error" ? "⚠ " : "ⓘ "}{e.label}
            </div>
          );
        })()}
        {p.enrichmentStatus === "failed" && !p.enrichmentError && (
          <div className="text-[11px] text-destructive mt-0.5 italic">
            ⚠ Enrichment failed (no reason recorded — try again to capture it)
          </div>
        )}
      </div>

      {/* Status badges */}
      <div className="hidden sm:flex items-center gap-1.5 shrink-0">
        {/*
          Intent signals — the tiebreak the queue is now ordered by, shown so
          the order is explainable rather than mysterious. Two prospects with
          the same ICP ring are no longer interchangeable, and this is why.
        */}
        {Number(p.intentSignals ?? 0) > 0 && (
          <Badge
            variant="outline"
            className="text-[10px] px-1.5 py-0 h-5 border-0 bg-amber-500/15 text-amber-800 dark:text-amber-300 cursor-help"
            title={`${p.intentSignals} intent signal${Number(p.intentSignals) === 1 ? "" : "s"} found by enrichment (trigger events + pain signals). Ranks ahead of an equally-matched prospect with none.`}
          >
            ⚡ {p.intentSignals}
          </Badge>
        )}
        <Badge
          variant="outline"
          className={`text-[10px] px-1.5 py-0 h-5 border-0 ${p.enrichmentStatus === "failed" ? "cursor-help" : ""}`}
          style={{ backgroundColor: enrichColor + "22", color: chipText(enrichColor) }}
          title={p.enrichmentStatus === "failed" ? (describeEnrichmentError(p.enrichmentError)?.detail ?? "No reason recorded") : undefined}
        >
          {p.enrichmentStatus}
        </Badge>
        <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-5 border-0"
          style={{ backgroundColor: seqColor + "22", color: chipText(seqColor) }}>
          {p.sequenceStatus}
        </Badge>
      </div>

      {/* Actions: under the person on a phone, beside them from 640 px. */}
      <div className="flex w-full items-center justify-end gap-1 shrink-0 sm:w-auto" onClick={(e) => e.stopPropagation()}>
        {p.enrichmentStatus === "pending" && (
          <Button size="sm" variant="ghost" className="h-7 px-2 text-xs text-blue-600 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-300"
            title="Enrich"
            onClick={() => confirmAction({ title: "Enrich this prospect?", cost: { kind: "areEnrich", people: 1 }, confirmLabel: "Spend and enrich", destructive: false }, () => enrich.mutate({ prospectId: p.id }))} disabled={enrich.isPending}>
            {enrich.isPending ? <Loader2 className="size-3 animate-spin" /> : <FlaskConical className="size-3" />}
          </Button>
        )}
        {p.enrichmentStatus === "failed" && (
          <Button size="sm" variant="ghost" className="h-7 px-2 text-xs text-amber-700 dark:text-amber-400 hover:text-amber-800 dark:hover:text-amber-300"
            title="Retry enrichment"
            onClick={() => confirmAction({ title: "Enrich this prospect?", cost: { kind: "areEnrich", people: 1 }, confirmLabel: "Spend and enrich", destructive: false }, () => enrich.mutate({ prospectId: p.id }))} disabled={enrich.isPending}>
            {enrich.isPending ? <Loader2 className="size-3 animate-spin" /> : <RefreshCw className="size-3" />}
          </Button>
        )}
        {p.enrichmentStatus === "complete" && (p.sequenceStatus === "pending" || p.sequenceStatus === "canceled") && (
          <Button
            size="sm" variant="ghost"
            className="h-7 px-2 text-xs text-violet-600 dark:text-violet-400 hover:text-violet-800 dark:hover:text-violet-300 gap-1"
            onClick={() => genSeq.mutate({ prospectId: p.id, campaignId })}
            disabled={genSeq.isPending}
            title={genSeq.isPending ? `Generating… ${elapsed}s` : "Generate sequence"}
          >
            {genSeq.isPending ? (
              <>
                <Loader2 className="size-3 animate-spin" />
                <span className="tabular-nums text-[10px]">{elapsed}s</span>
              </>
            ) : <Sparkles className="size-3" />}
          </Button>
        )}
        {p.enrichmentStatus === "complete" && (p.sequenceStatus === "pending" || p.sequenceStatus === "canceled") && (
          <Button size="sm" variant="ghost" className="h-7 px-2 text-[11px] gap-1 text-emerald-700 dark:text-emerald-400 hover:text-emerald-800 dark:hover:text-emerald-300"
            title="Approve for sequencing"
            onClick={() => approve.mutate({ prospectId: p.id })} disabled={approve.isPending}>
            {approve.isPending ? <Loader2 className="size-3 animate-spin" /> : <CheckCircle2 className="size-3" />} Approve
          </Button>
        )}
        {/* Reject… with a reason, a confirm and an Undo (A51). The unlabelled ✕
            here ran `skip`: no reason, no confirm, and it overwrote a reply.
            A replied or finished prospect is not rejectable. */}
        {p.sequenceStatus !== "replied" && p.sequenceStatus !== "completed" && (
          <Button size="sm" variant="ghost" className="h-7 px-2 text-[11px] gap-1 text-muted-foreground hover:text-destructive"
            title="Reject this prospect"
            onClick={() => onReject({ id: p.id, name: fullName, sequenceStatus: p.sequenceStatus })}>
            <X className="size-3" /> Reject…
          </Button>
        )}
      </div>

      <ChevronRight className="hidden sm:block size-4 text-muted-foreground opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity shrink-0" />
    </div>
  );
}

/* ─── Intelligence dossier: extracted to components/usip/are/ (2026-09-20)
   so the person record (/prospects/:id) shows the same dossier. ─────────── */

/* ─── Prospect notes ──────────────────────────────────────────────────────── */
function ProspectNotes({ prospectId, campaignId }: { prospectId: number; campaignId: number }) {
  const utils = trpc.useUtils();
  const { data: notes, isLoading } = trpc.are.prospects.listNotes.useQuery({ prospectId });
  // Kept under the person it is about: a look at Intelligence, or closing the
  // panel, used to throw a half-written note away.
  const noteKey = `dossier-note:${prospectId}`;
  const [draft, setDraft] = useKeptDraft(noteKey);
  const [draftCategory, setDraftCategory] = useState<"general" | "qualification" | "objection" | "follow_up" | "intel">("general");
  const [search, setSearch] = useState("");
  const [filterCategory, setFilterCategory] = useState<string>("all");
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editBody, setEditBody] = useState("");
  // The note being edited, as it stands.
  const [editFrom, setEditFrom] = useState("");
  useUnsavedChangesGuard(editingId !== null && editBody !== editFrom, "The note you were changing isn't saved yet. Leave without saving it?");
  const { data: workspaceMembers } = trpc.are.prospects.getWorkspaceMembers.useQuery();
  const [mentionQuery, setMentionQuery] = useState("");
  const [showMentionPicker, setShowMentionPicker] = useState(false);
  const [mentionAnchor, setMentionAnchor] = useState<number>(-1);
  // Teammates picked from the @ list, by id (A49): only these are notified,
  // and only while their @name is still in the note. Kept with the note.
  const [picked, setPicked] = useKeptDraft(`${noteKey}:who`);
  const notified = (workspaceMembers ?? []).filter((m) => m.name && picked.split(",").includes(String(m.userId)) && draft.includes(`@${m.name}`)).map((m) => m.userId);
  const write = (text: string) => { setDraft(text); if (!text.trim()) setPicked(""); };

  const invalidate = () => invalidateCampaignReads(utils);

  const addNote = trpc.are.prospects.addNote.useMutation({
    onSuccess: (_r, sent) => { draftSent(`dossier-note:${sent.prospectId}`, sent.body); keepDraft(`dossier-note:${sent.prospectId}:who`, ""); invalidate(); },
    onError: (e) => toast.error(e.message),
  });
  // campaignId is passed through to addNote for deep-link generation in mention notifications
  const editNote = trpc.are.prospects.editNote.useMutation({
    onSuccess: () => { setEditingId(null); invalidate(); },
    onError: (e) => toast.error(e.message),
  });
  const deleteNote = trpc.are.prospects.deleteNote.useMutation({
    onSuccess: invalidate,
    onError: (e) => toast.error(e.message),
  });
  const pinNote = trpc.are.prospects.pinNote.useMutation({
    onSuccess: invalidate,
    onError: (e) => toast.error(e.message),
  });

  const CATEGORIES = [
    { value: "general", label: "General", color: "bg-muted text-muted-foreground" },
    { value: "qualification", label: "Qualification", color: "bg-blue-500/10 text-blue-700 dark:text-blue-400" },
    { value: "objection", label: "Objection", color: "bg-red-500/10 text-red-600 dark:text-red-400" },
    { value: "follow_up", label: "Follow-up", color: "bg-amber-500/10 text-amber-800 dark:text-amber-400" },
    { value: "intel", label: "Intel", color: "bg-violet-500/10 text-violet-600 dark:text-violet-400" },
  ];
  const catColor = (cat: string) => CATEGORIES.find(c => c.value === cat)?.color ?? "bg-muted text-muted-foreground";
  const catLabel = (cat: string) => CATEGORIES.find(c => c.value === cat)?.label ?? cat;

  const filtered = (notes ?? []).filter(n => {
    const matchCat = filterCategory === "all" || n.category === filterCategory;
    const matchSearch = !search || n.body?.toLowerCase().includes(search.toLowerCase());
    return matchCat && matchSearch;
  }).sort((a, b) => (b.isPinned ? 1 : 0) - (a.isPinned ? 1 : 0));

  return (
    <div className="space-y-3 pb-8">
      {/* Search + filter bar */}
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground pointer-events-none" />
          <input aria-label="Search notes"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search notes..."
            className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg border bg-background focus:outline-none focus:ring-1 focus:ring-primary/50"
          />
        </div>
        <select aria-label="Category"
          value={filterCategory}
          onChange={(e) => setFilterCategory(e.target.value)}
          className="text-xs rounded-lg border bg-background px-2 py-1.5 focus:outline-none focus:ring-1 focus:ring-primary/50"
        >
          <option value="all">All categories</option>
          {CATEGORIES.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
        </select>
      </div>

      {/* Compose */}
      <div className="space-y-2 rounded-xl border border-dashed border-border p-3 bg-muted/20">
        <div className="flex items-center gap-1.5 flex-wrap">
          {CATEGORIES.map(c => (
            <button
              key={c.value}
              onClick={() => setDraftCategory(c.value as typeof draftCategory)}
              className={`text-[10px] px-2 py-0.5 rounded-full border transition-all ${
                draftCategory === c.value
                  ? c.color + " border-transparent font-medium"
                  : "border-border text-muted-foreground hover:border-primary/30"
              }`}
            >
              {c.label}
            </button>
          ))}
        </div>
        <div className="relative">
          <Textarea data-kept aria-label="New note"
            value={draft}
            onChange={(e) => {
              const val = e.target.value;
              write(val);
              // Detect @mention trigger
              const cursor = e.target.selectionStart ?? val.length;
              const textBefore = val.slice(0, cursor);
              const atIdx = textBefore.lastIndexOf("@");
              if (atIdx !== -1 && !textBefore.slice(atIdx).includes(" ")) {
                setMentionAnchor(atIdx);
                setMentionQuery(textBefore.slice(atIdx + 1));
                setShowMentionPicker(true);
              } else {
                setShowMentionPicker(false);
                setMentionAnchor(-1);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") setShowMentionPicker(false);
            }}
            placeholder="Add a note… type @ to mention a teammate"
            className="text-sm min-h-[72px] resize-none"
            maxLength={4000}
          />
          {showMentionPicker && (workspaceMembers ?? []).filter(m =>
            !mentionQuery || m.name?.toLowerCase().includes(mentionQuery.toLowerCase())
          ).length > 0 && (
            <div className="absolute z-50 bottom-full mb-1 left-0 w-56 rounded-xl border bg-popover shadow-lg overflow-hidden">
              <div className="px-2 py-1 text-[10px] text-muted-foreground border-b flex items-center gap-1">
                <AtSign className="size-3" /> Mention a teammate
              </div>
              {(workspaceMembers ?? [])
                .filter(m => !mentionQuery || m.name?.toLowerCase().includes(mentionQuery.toLowerCase()))
                .slice(0, 6)
                .map((m) => (
                  <button
                    key={m.userId}
                    type="button"
                    className="w-full flex items-center gap-2 px-3 py-1.5 text-xs hover:bg-accent transition-colors text-left"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      // Replace the @query with @name
                      const before = draft.slice(0, mentionAnchor);
                      const after = draft.slice(mentionAnchor + mentionQuery.length + 1);
                      setDraft(before + "@" + m.name + " " + after);
                      setPicked((was) => [...was.split(",").filter(Boolean), m.userId].join(","));
                      setShowMentionPicker(false);
                      setMentionQuery("");
                    }}
                  >
                    <div className="size-5 rounded-full bg-primary/10 flex items-center justify-center text-[10px] font-medium text-primary shrink-0">
                      {(m.name ?? "?")[0].toUpperCase()}
                    </div>
                    <span className="truncate">{m.name}</span>
                    {m.title && <span className="text-muted-foreground truncate text-[10px]">{m.title}</span>}
                  </button>
                ))}
            </div>
          )}
        </div>
        <div className="flex items-center justify-between">
          <span className="text-[10px] text-muted-foreground">{draft.length}/4000</span>
          <Button
            size="sm" className="gap-1.5 text-xs"
            onClick={() => addNote.mutate({
              prospectId, campaignId, body: draft, category: draftCategory,
              mentionUserIds: notified,
            })}
            disabled={!draft.trim() || addNote.isPending}
          >
            {addNote.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <StickyNote className="size-3.5" />}
            Save Note
          </Button>
        </div>
      </div>

      {/* Notes list */}
      {isLoading ? (
        <div className="flex items-center gap-2 text-muted-foreground py-8 justify-center">
          <Loader2 className="size-4 animate-spin" /> Loading notes...
        </div>
      ) : filtered.length === 0 ? (
        <div className="flex flex-col items-center gap-2 py-10 text-muted-foreground">
          <StickyNote className="size-8 opacity-30" />
          <div className="text-sm">{search || filterCategory !== "all" ? "No matching notes" : "No notes yet"}</div>
          <div className="text-xs opacity-60">Notes are private to your workspace.</div>
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.map((note) => (
            <div key={note.id} className={`rounded-xl border px-3 py-2.5 space-y-1.5 transition-all ${
              note.isPinned ? "border-amber-500/30 bg-amber-500/5" : "border-border bg-card"
            }`}>
              {editingId === note.id ? (
                <div className="space-y-2">
                  <Textarea aria-label="Edit note"
                    value={editBody}
                    onChange={(e) => setEditBody(e.target.value)}
                    className="text-xs min-h-[72px] resize-none"
                    maxLength={4000}
                    autoFocus
                  />
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] text-muted-foreground">{editBody.length}/4000</span>
                    <div className="flex gap-1.5">
                      <Button size="sm" variant="ghost" className="text-xs h-7" onClick={() => setEditingId(null)}>Cancel</Button>
                      <Button size="sm" className="text-xs h-7 gap-1" onClick={() => editNote.mutate({ noteId: note.id, body: editBody })} disabled={!editBody.trim() || editNote.isPending}>
                        {editNote.isPending ? <Loader2 className="size-3 animate-spin" /> : null}
                        Save
                      </Button>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="flex items-start gap-2">
                  {note.isPinned && <Pin className="size-3 text-amber-500 mt-0.5 shrink-0" />}
                  <p className="text-xs leading-relaxed flex-1 whitespace-pre-wrap">
                    {note.body.split(/(@[\w.\- ]+)/).map((part, i) =>
                      part.startsWith("@") ? (
                        <span key={i} className="inline-flex items-center gap-0.5 px-1 py-0.5 rounded bg-violet-500/10 text-violet-600 dark:text-violet-400 font-medium text-[10px]">
                          <AtSign className="size-2.5" />{part.slice(1)}
                        </span>
                      ) : part
                    )}
                  </p>
                  <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                    <button
                      className="p-1 rounded-md hover:bg-muted transition-colors"
                      onClick={() => { setEditingId(note.id); setEditBody(note.body); setEditFrom(note.body); }}
                      title="Edit"
                    >
                      <Pencil className="size-3 text-muted-foreground" />
                    </button>
                    <button
                      className="p-1 rounded-md hover:bg-muted transition-colors"
                      onClick={() => pinNote.mutate({ noteId: note.id, isPinned: !note.isPinned })}
                      title={note.isPinned ? "Unpin" : "Pin"}
                    >
                      <Pin className={`size-3 ${note.isPinned ? "text-amber-500" : "text-muted-foreground"}`} />
                    </button>
                    <button
                      className="p-1 rounded-md hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition-colors"
                      onClick={() => confirmAction(
                        { title: "Delete this note?", description: "The note is removed for everyone in the workspace. This cannot be undone.", confirmLabel: "Delete" },
                        () => deleteNote.mutate({ noteId: note.id }),
                      )}
                      title="Delete"
                    >
                      <Trash2 className="size-3" />
                    </button>
                  </div>
                </div>
              )}
              <div className="flex items-center gap-2">
                <span className={`text-[10px] px-1.5 py-0.5 rounded-full ${catColor(note.category ?? "general")}`}>
                  {catLabel(note.category ?? "general")}
                </span>
                <span className="text-[10px] text-muted-foreground">
                  {new Date(note.createdAt).toLocaleString([], { ...clearYear(note.createdAt), month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                  {note.editedAt && <span className="ml-1 opacity-60">(edited)</span>}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}


/* ─── Email prompt editor — top of the Sequences tab ───────────────────── */
/**
 * Structured prompting editor. Five fields drive how the Sequence Agent writes
 * each prospect's email:
 *   - What this campaign offers is the subject of every message.
 *   - General / Subject / Body are AI GUIDANCE woven into the LLM prompts.
 *   - Signature is a LITERAL block appended verbatim to every email step (the
 *     agent is told not to write its own sign-off).
 * All five persist on the campaign; editing any but the signature makes the
 * server write a new template, so it takes effect on the next generation.
 */
const PROMPT_FIELDS = [
  {
    // Typed in a rich-text box when the campaign is made, so it is read and
    // saved here as the words in it.
    key: "description" as const,
    label: "What this campaign offers",
    kind: "The subject of every email",
    max: 2000,
    rows: 3,
    help: "Say what you'd do for the reader, in a sentence or two. Every email stays on this. Name real clients or results here if you want them used: the AI is told not to make any up.",
    placeholder: "e.g. Accessibility audits of bank websites. We test against WCAG 2.1 AA and hand over a ranked list of fixes.",
  },
  {
    key: "sequencePrompt" as const,
    label: "General instructions",
    kind: "AI guidance",
    max: 4000,
    rows: 5,
    help: "Overall voice, tone, and guardrails for every message.",
    placeholder: `e.g.\n- Voice: peer-to-peer technical, no fluff.\n- Never use "synergy", "leverage", or "circle back".\n- Always reference the prospect's stack or a recent change.`,
  },
  {
    key: "promptSubject" as const,
    label: "Subject line",
    kind: "AI guidance",
    max: 2000,
    rows: 3,
    help: "How the agent should write each step's subject line.",
    placeholder: `e.g.\n- Under 6 words, lowercase, no emojis.\n- Reference the company or a specific trigger event.\n- Never use "Quick question" or "Touching base".`,
  },
  {
    key: "promptBody" as const,
    label: "Body",
    kind: "AI guidance",
    max: 4000,
    rows: 5,
    help: "How the agent should structure the email body and CTA.",
    placeholder: `e.g.\n- Max 90 words. Three short paragraphs.\n- Open on their context, not us. One clear ask.\n- CTA is always a 15-min Tue/Thu slot.`,
  },
  {
    key: "promptSignature" as const,
    label: "Signature",
    kind: "Literal — appended to every email",
    max: 2000,
    rows: 4,
    help: "Stamped verbatim onto each email; the agent won't write its own sign-off. Merge tags like {{firstName}} still resolve at send.",
    placeholder: `Best,\nJane Doe\nFounder, Acme Inc.\njane@acme.com · book a call: acme.com/meet`,
  },
];

function SequencePromptCard({ campaignId, campaign }: { campaignId: number; campaign: any }) {
  const utils = trpc.useUtils();
  // Per-field draft overrides; null = "use the saved value".
  const [drafts, setDrafts] = useState<Record<string, string | null>>({});
  const update = trpc.are.campaigns.update.useMutation();

  const saved = (key: string): string => (key === "description" ? plainText(campaign?.description) : (campaign?.[key] ?? "") as string);
  const valueOf = (key: string): string => {
    const d = drafts[key];
    return d !== undefined && d !== null ? d : saved(key);
  };
  const dirtyFields = PROMPT_FIELDS.filter((f) => {
    const d = drafts[f.key];
    return d !== undefined && d !== null && d !== saved(f.key);
  });
  const dirty = dirtyFields.length > 0;

  const persist = async () => {
    const payload: Record<string, any> = { id: campaignId };
    for (const f of dirtyFields) payload[f.key] = valueOf(f.key);
    await update.mutateAsync(payload as Parameters<typeof update.mutateAsync>[0]);
    toast.success("Saved — applies to the next generation (existing sequences are untouched until regenerated)");
    setDrafts({});
    await invalidateCampaignReads(utils);
  };
  const save = async () => {
    try {
      await persist();
    } catch (e: any) {
      toast.error(e?.message ?? "Save failed");
    }
  };
  // The Settings tab's one Save writes these too (U11).
  useRegisterDraft("prompts", {
    label: "Email prompts",
    count: dirtyFields.length,
    save: async () => {
      try { await persist(); } catch (e: any) { toast.error(e?.message ?? "Save failed"); throw e; }
    },
    discard: () => setDrafts({}),
  });

  return (
    <Card className="bg-card border">
      <CardHeader className="pb-2 pt-4 px-4">
        <CardTitle className="text-sm flex items-center gap-2">
          <Sparkles className="size-4 text-violet-500" />
          Email Prompt Editor
        </CardTitle>
        <CardDescription className="text-[11px] leading-relaxed">
          Controls what the Sequence Agent writes to each prospect, and how. Subject and Body are instructions
          that steer the AI; the Signature is added to every email exactly as you type it. Changes apply to
          the next generation — existing sequences are untouched until regenerated.
        </CardDescription>
      </CardHeader>
      <CardContent className="px-4 pb-4 space-y-4">
        {PROMPT_FIELDS.map((f) => {
          const v = valueOf(f.key);
          return (
            <div key={f.key} className="space-y-1">
              <div className="flex items-center gap-2">
                <label className="text-xs font-medium">{f.label}</label>
                <Badge variant="outline" className="text-[10px] px-1 py-0 h-4 text-muted-foreground border-muted-foreground/30">
                  {f.kind}
                </Badge>
                <span className="text-[10px] text-muted-foreground ml-auto tabular-nums">{v.length}/{f.max}</span>
              </div>
              <p className="text-[10px] text-muted-foreground leading-snug">{f.help}</p>
              <Textarea aria-label={f.label}
                rows={f.rows}
                maxLength={f.max}
                placeholder={f.placeholder}
                value={v}
                onChange={(e) => setDrafts((d) => ({ ...d, [f.key]: e.target.value }))}
                className={`text-xs ${f.key === "promptSignature" ? "" : "font-mono"}`}
              />
            </div>
          );
        })}
        <div className="flex items-center justify-end gap-2 pt-1 border-t">
          {dirty && (
            <Button size="sm" variant="ghost" onClick={() => setDrafts({})}>Discard</Button>
          )}
          <Button size="sm" onClick={save} disabled={!dirty || update.isPending}>
            {update.isPending ? <Loader2 className="size-3 mr-1 animate-spin" /> : null}
            {dirty ? `Save ${dirtyFields.length} change${dirtyFields.length === 1 ? "" : "s"}` : "Saved"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

/* ─── Sequences tab v2 — compact list + filters + side drawer ────────── */

const STATUS_STYLE: Record<string, { label: string; cls: string }> = {
  pending:   { label: "Pending",   cls: "bg-muted text-muted-foreground" },
  approved:  { label: "Approved",  cls: "bg-blue-500/15 text-blue-700 dark:text-blue-400" },
  enrolled:  { label: "Active",    cls: "bg-emerald-500/15 text-emerald-800 dark:text-emerald-400" },
  paused:    { label: "Paused",    cls: "bg-amber-500/15 text-amber-800 dark:text-amber-400" },
  canceled:  { label: "Canceled",  cls: "bg-zinc-500/15 text-zinc-700 dark:text-zinc-300" },
  completed: { label: "Completed", cls: "bg-teal-500/15 text-teal-700 dark:text-teal-400" },
  replied:   { label: "Replied",   cls: "bg-violet-500/15 text-violet-700 dark:text-violet-400" },
  skipped:   { label: "Skipped",   cls: "bg-zinc-500/10 text-zinc-600 dark:text-zinc-400" },
};
const FILTERS = ["all", "enrolled", "paused", "approved", "pending", "canceled", "completed", "replied", "gaps"] as const;
type FilterKey = typeof FILTERS[number];

/** The campaign page's tabs, as ?tab= takes them (audit U6). */
const CAMPAIGN_TABS = ["prospects", "scraper", "sequences", "ab", "signals", "settings", "rejections", "logs"] as const;
type CampaignTab = typeof CAMPAIGN_TABS[number];
const isCampaignTab = (t: string): t is CampaignTab => (CAMPAIGN_TABS as readonly string[]).includes(t);
/** ?enrich= is one enrichment state, or absent for any. */
const ENRICH_PARAM: UrlParam<EnrichmentState | null> = {
  parse: (r) => ((ENRICHMENT_STATES as readonly string[]).includes(r ?? "") ? (r as EnrichmentState) : null),
  format: (v) => v,
};

function StatusBadgeMini({ status }: { status: string }) {
  const s = STATUS_STYLE[status] ?? STATUS_STYLE.pending;
  return <Badge className={`text-[10px] ${s.cls}`}>{s.label}</Badge>;
}

/** Which messages of a person's sequence still have a gap to fill in, and what stands there. */
function gapLine(gaps: { stepIndex: number; gaps: string[] }[]): string {
  return gaps.map((g) => `Step ${g.stepIndex + 1} still says ${g.gaps.join(" and ")}.`).join(" ");
}

/** A prospect to show on the Sequences tab, from the dossier's "Open in Sequences" (U23). */
type SequenceFocus = { prospectId: number; search: string; nonce: number };

function SequencesTab({ campaignId, campaign, focus, onOpenSettings }: { campaignId: number; campaign: any; focus?: SequenceFocus | null; onOpenSettings?: () => void }) {
  // The Sequences tab's filter, search and page in the address too (U6).
  const [filter, setFilter] = useUrlState<FilterKey>("seq", urlParam.oneOf(FILTERS, "enrolled"));
  const [search, setSearch] = useUrlState("seqq", urlParam.string());
  const searchQ = useDebouncedValue(search.trim());
  const [seqPage, setSeqPage] = useUrlState("seqpage", urlParam.int(1));
  useClearOnChange({ filter, searchQ }, () => setSeqPage(1));
  // A page of the filter, and the counts for every filter, from the server
  // (A44). This asked for 500 rows with every full sequence, then counted
  // and filtered whatever had arrived; an explicit page size still stands
  // in for the default, which once truncated a 101-row campaign.
  const { data: seqData, refetch, isLoading } = trpc.are.prospects.listSequences.useQuery(
    { campaignId, status: filter, ...(searchQ ? { search: searchQ } : {}), limit: SEQUENCE_PAGE, offset: (seqPage - 1) * SEQUENCE_PAGE },
    { placeholderData: (prev) => prev },
  );
  const rows = seqData?.rows ?? [];
  const seqPages = Math.max(1, Math.ceil((seqData?.total ?? 0) / SEQUENCE_PAGE));
  // ONE representative execution row per (prospect, step), for the whole
  // campaign — server-reduced (are.execution.getStepStates), never truncated.
  // This used to read raw getQueue with limit 200 ("an active campaign has a
  // handful of enrolled prospects…") — campaign 21 holds 1,000+ rows, the
  // page was the 200 future-most by scheduledAt, and every SENT row fell off
  // it: a prospect two emails into her sequence rendered as "0/7 sent · next
  // step 4" (owner report 2026-08-20).
  const { data: execRows = [] } = trpc.are.execution.getStepStates.useQuery({ campaignId });
  const execByProspect = useMemo(() => {
    const m = new Map<number, any[]>();
    for (const e of execRows as any[]) {
      const list = m.get(e.prospectQueueId) ?? [];
      // The timeline dates a sent step by sentAt ?? scheduledAt — executedAt
      // is when it actually went, so surface it under that name.
      list.push({ ...e, sentAt: e.executedAt ?? null });
      m.set(e.prospectQueueId, list);
    }
    return m;
  }, [execRows]);
  // Centralised sync — hits every tab's query so the user never sees
  // stale data after a mutation (was the root cause of "A/B tab out of
  // sync" + "Prospects tab still shows enrolled after cancel").
  const sync = useCampaignSync(campaignId);
  const invalidateAll = sync.invalidateAll;

  // Awaited generate — server actually waits for the LLM pipeline and
  // returns concrete counts on success or throws with the underlying
  // error on failure. Replaces the previous fire-and-forget that just
  // returned {started: true} 1 ms after the click.
  const generate = trpc.are.prospects.generateSequence.useMutation({
    onSuccess: (r) => {
      toast.success(
        r.reused
          ? `Sequence already existed (${r.steps} steps) — reused`
          : `Sequence created — ${r.steps} step${r.steps === 1 ? "" : "s"}, quality ${r.qualityScore}/40, ${(r.durationMs / 1000).toFixed(1)}s`,
        { duration: 6000 },
      );
      invalidateAll();
    },
    onError: (e) => toast.error(`Generation failed: ${e.message}`, { duration: 10000 }),
  });
  const cancel = trpc.are.prospects.cancelSequence.useMutation({
    onSuccess: (r) => { toast.success(r.alreadyCanceled ? "Already canceled" : `Canceled — ${r.skippedSteps} scheduled step${r.skippedSteps === 1 ? "" : "s"} stopped`); invalidateAll(); },
    onError: (e) => toast.error(e.message),
  });
  const pause = trpc.are.prospects.pauseSequence.useMutation({
    onSuccess: () => { toast.success("Paused"); invalidateAll(); },
    onError: (e) => toast.error(e.message),
  });
  const resume = trpc.are.prospects.resumeSequence.useMutation({
    onSuccess: () => { toast.success("Resumed"); invalidateAll(); },
    onError: (e) => toast.error(e.message),
  });

  const [drawerProspectId, setDrawerProspectId] = useState<number | null>(null);
  // "Open in Sequences" from the dossier (U23): every status, searched to the
  // person, with their sequence open once their row arrives.
  useEffect(() => {
    if (!focus) return;
    setFilter("all");
    setSearch(focus.search);
    setDrawerProspectId(focus.prospectId);
  }, [focus?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps
  const [confirmCancel, setConfirmCancel] = useState<{ prospectId: number; name: string } | null>(null);
  const [generatingId, setGeneratingId] = useState<number | null>(null);
  const [generatingStartedAt, setGeneratingStartedAt] = useState<number | null>(null);
  const [genElapsed, setGenElapsed] = useState(0);
  useEffect(() => {
    if (generatingId == null) { setGeneratingStartedAt(null); setGenElapsed(0); return; }
    // Seconds since THIS start (audit 2026-10-20, A74): the interval read a
    // stale generatingStartedAt (null) and added 1 every 500 ms, so the timer
    // ran at double speed.
    const started = Date.now();
    setGeneratingStartedAt(started);
    setGenElapsed(0);
    const id = setInterval(() => setGenElapsed(Math.round((Date.now() - started) / 1000)), 500);
    return () => clearInterval(id);
  }, [generatingId]);

  // Counts per status for the summary strip — the server's, for every row
  // that matches the search, not the ones on this page (A44).
  const countsByStatus: Record<string, number> = seqData?.countsByStatus ?? {};
  const allCount = Object.values(countsByStatus).reduce((s, n) => s + n, 0);
  // The server already applied the filter and the search.
  const filteredRows = rows;
  const seqSel = useRowSelection(filteredRows.map((r: any) => r.prospectId as number));

  // What the mass timeline editor needs to know about the selection: how many
  // step rows to offer, the campaign grid it falls back to, and — when every
  // selected prospect already stores the SAME override — that override, so
  // the dialog opens showing the timeline they actually have.
  const selectedRows = filteredRows.filter((r: any) => seqSel.isSelected(r.prospectId));
  const selectedWithSeq = selectedRows.filter((r: any) => Array.isArray(r.generatedSequence) && r.generatedSequence.length > 0);
  const commonOffsetKeys = new Set(selectedRows.map((r: any) => JSON.stringify(sanitizeDayOffsets(r.cadenceDayOffsets))));
  const commonOffsets = commonOffsetKeys.size === 1 ? sanitizeDayOffsets(selectedRows[0]?.cadenceDayOffsets) : null;
  const timelineInfo = {
    stepCount: selectedWithSeq.length > 0 ? Math.max(...selectedWithSeq.map((r: any) => (r.generatedSequence as unknown[]).length)) : 7,
    campaignGapDays: (campaign?.stepGapDays as number | undefined) ?? 7,
    withoutSequence: selectedRows.length - selectedWithSeq.length,
    commonOffsets,
  };

  // generate's onSuccess/onError already toast + invalidate; we only
  // need to track which row is generating so its button shows a spinner.
  const generateFor = async (prospectId: number) => {
    setGeneratingId(prospectId);
    try {
      await generate.mutateAsync({ prospectId, campaignId });
    } catch {
      // toast already raised by onError
    } finally {
      setGeneratingId(null);
    }
  };

  if (isLoading) return <div className="text-sm text-muted-foreground p-6 text-center">Loading…</div>;

  const drawerRow = drawerProspectId != null ? rows.find((r: any) => r.prospectId === drawerProspectId) : null;

  return (
    <div className="space-y-3">
      {/* Which is which: this tab vs the Sequences page vs campaigns (owner ask 2026-09-04). */}
      <OutreachExplainer current="campaign-sequences-tab" />
      {/* Research and the prompt editor are on Settings now, with every other
          setting and the one Save (U11). Said here, where they used to be. */}
      <div className="rounded-lg border bg-card px-3 py-2 text-xs flex flex-wrap items-center gap-2">
        <Sparkles className="size-3.5 text-violet-500" />
        <span className="text-muted-foreground">
          Research ({campaign?.researchSectorId != null || campaign?.personaId != null ? "set" : "match by job title"}) and the email prompt editor
          ({(() => {
            const set = [campaign?.sequencePrompt, campaign?.promptSubject, campaign?.promptBody, campaign?.promptSignature]
              .filter((v) => (v ?? "").trim().length > 0).length;
            return set === 0 ? "defaults" : `${set}/4 set`;
          })()}) are on the Settings tab.
        </span>
        {onOpenSettings && <Button size="sm" variant="outline" className="h-7 text-[11px] ml-auto" onClick={onOpenSettings}>Open Settings</Button>}
      </div>

      {/* Summary + filters + search — single dense strip */}
      <div className="flex flex-wrap items-center gap-2">
        <Input aria-label="Search prospects"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search name, company, title…"
          className="h-8 text-xs flex-1 min-w-[180px] max-w-sm"
        />
        <div className="flex flex-wrap gap-1">
          {FILTERS.map((f) => {
            const n = f === "all" ? allCount : f === "gaps" ? (seqData?.gapCount ?? 0) : (countsByStatus[f] ?? 0);
            // Offered only while somebody has one, or while it is what's shown.
            if (f === "gaps" && n === 0 && filter !== "gaps") return null;
            const label = f === "all" ? "All" : f === "gaps" ? "Has a gap" : (STATUS_STYLE[f]?.label ?? f);
            return (
              <Button
                key={f}
                size="sm"
                variant={filter === f ? "default" : "outline"}
                onClick={() => setFilter(f)}
                className="h-7 px-2 text-[11px]"
              >
                {label} <span className="ml-1 font-normal">{n}</span>
              </Button>
            );
          })}
        </div>
      </div>

      {filteredRows.length === 0 ? (
        <EmptyState
          icon={ListOrdered}
          title={search ? "No matches" : filter === "gaps" ? "No message has a gap to fill in" : filter === "all" ? "No approved prospects yet" : `No prospects in '${STATUS_STYLE[filter]?.label ?? filter}'`}
          description={search ? "Try a different search term." : filter === "all" ? "Add prospects to this campaign to populate this list." : "Switch filter above to see other statuses."}
        />
      ) : (
        <>
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-[11px] text-muted-foreground cursor-pointer select-none">
            <Checkbox checked={seqSel.allSelected} onCheckedChange={seqSel.toggleAll} aria-label="Select all shown" />
            Select all {filteredRows.length}{seqPages > 1 ? " on this page" : ""}
          </label>
          {seqPages > 1 && (
            <div className="ml-auto flex items-center gap-1 text-xs text-muted-foreground">
              <span className="mr-1">{(seqPage - 1) * SEQUENCE_PAGE + 1}–{(seqPage - 1) * SEQUENCE_PAGE + rows.length} of {(seqData?.total ?? 0).toLocaleString()}</span>
              <Button size="sm" variant="outline" className="h-7" disabled={seqPage <= 1} onClick={() => setSeqPage((p) => p - 1)}>Previous</Button>
              <span className="px-2">Page {seqPage} of {seqPages}</span>
              <Button size="sm" variant="outline" className="h-7" disabled={seqPage >= seqPages} onClick={() => setSeqPage((p) => p + 1)}>Next</Button>
            </div>
          )}
        </div>
        <div className="mb-2"><AreBulkActionBar campaignId={campaignId} selection={seqSel} actions={sequenceTabActions(filter)} timeline={timelineInfo} onDone={() => refetch()} /></div>
        <div className="border rounded-xl bg-card divide-y overflow-hidden">
          {filteredRows.map((r: any) => {
            const steps = (r.generatedSequence ?? []) as any[];
            const hasSeq = steps.length > 0;
            const nm = `${r.firstName ?? ""} ${r.lastName ?? ""}`.trim() || "(no name)";
            // An ACTIVE prospect's progress belongs on the row itself — the
            // question this tab is asked is "where is it up to", and that was
            // only answerable by opening the drawer, which shows the stored
            // copy and not the schedule.
            const isActive = r.sequenceStatus === "enrolled" || r.sequenceStatus === "paused";
            return (
              <div key={r.prospectId} className="group">
              <div
                data-sequence-row={r.prospectId}
                className="px-3 py-2 hover:bg-muted/40 transition-colors cursor-pointer flex flex-wrap items-center gap-x-2 gap-y-1 text-xs sm:flex-nowrap"
                {...pressable(() => setDrawerProspectId(r.prospectId))}
              >
                <span onClick={(e) => e.stopPropagation()} className="shrink-0">
                  <Checkbox checked={seqSel.isSelected(r.prospectId)} onCheckedChange={() => seqSel.toggle(r.prospectId)} aria-label="Select" />
                </span>
                {/* Identity. A least width, so on a phone the marks go under it: beside them it had 31 px. */}
                <div className="min-w-60 flex-1 sm:min-w-0">
                  <div className="font-medium break-words sm:truncate">{nm} <span className="text-muted-foreground font-normal">· {r.title ?? "—"}</span></div>
                  <div className="text-[10px] text-muted-foreground truncate">{r.companyName ?? "—"}{r.email ? ` · ${r.email}` : ""}</div>
                </div>
                {r.copyHoldReason && (
                  <span className="text-[10px] shrink-0 rounded px-1.5 py-0.5 bg-amber-500/15 text-amber-800 dark:text-amber-300" title={r.copyHoldReason}>
                    Held for review
                  </span>
                )}
                {r.gaps?.length > 0 && (
                  <span className="text-[10px] shrink-0 rounded px-1.5 py-0.5 bg-amber-500/15 text-amber-800 dark:text-amber-300" title={gapLine(r.gaps)}>
                    Has a gap
                  </span>
                )}
                {r.addressOnHold && <AddressHoldBadge />}
                {/* Step counter (only if there's a sequence) */}
                {hasSeq ? (
                  <span className="text-[10px] text-muted-foreground tabular-nums shrink-0">{steps.length} step{steps.length === 1 ? "" : "s"}</span>
                ) : (
                  <span className="text-[10px] text-muted-foreground italic shrink-0">no sequence</span>
                )}
                {/* Custom timeline marker (0170) — the row must say its rhythm
                    differs from the campaign grid, or the override is invisible
                    until a send surprises someone. */}
                {(() => {
                  const off = sanitizeDayOffsets(r.cadenceDayOffsets);
                  return off ? (
                    <span
                      className="text-[10px] px-1.5 py-0.5 rounded-full border border-sky-400/40 bg-sky-400/10 text-sky-700 dark:text-sky-400 shrink-0"
                      title={`Custom timeline — steps on day ${off.join(", ")}`}
                    >
                      custom timing
                    </span>
                  ) : null;
                })()}
                {/* Status */}
                <StatusBadgeMini status={r.sequenceStatus} />
                {/* Quick actions */}
                <div className="ml-auto flex items-center gap-0.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                  {!hasSeq && (
                    <Button size="sm" variant="ghost" className="h-7 px-2 text-[11px] gap-1"
                      onClick={() => generateFor(r.prospectId)}
                      disabled={generatingId === r.prospectId || generate.isPending}
                      title={generatingId === r.prospectId ? `Generating… ${genElapsed}s` : "Generate sequence"}
                    >
                      {generatingId === r.prospectId ? (
                        <>
                          <Loader2 className="size-3 animate-spin" />
                          <span className="tabular-nums text-[10px]">{genElapsed}s</span>
                        </>
                      ) : <Sparkles className="size-3" />}
                    </Button>
                  )}
                  {r.sequenceStatus === "enrolled" && (
                    <Button size="sm" variant="ghost" className="h-7 w-7 p-0" title="Pause"
                      onClick={() => pause.mutate({ prospectId: r.prospectId })}>
                      <Pause className="size-3 text-amber-600" />
                    </Button>
                  )}
                  {r.sequenceStatus === "paused" && (
                    <Button size="sm" variant="ghost" className="h-7 w-7 p-0" title="Resume"
                      onClick={() => resume.mutate({ prospectId: r.prospectId })}>
                      <Play className="size-3 text-emerald-600" />
                    </Button>
                  )}
                  {(r.sequenceStatus === "enrolled" || r.sequenceStatus === "paused" || r.sequenceStatus === "approved") && (
                    <Button size="sm" variant="ghost" className="h-7 w-7 p-0" title="Cancel sequence"
                      onClick={() => setConfirmCancel({ prospectId: r.prospectId, name: nm })}>
                      <X className="size-3 text-destructive" />
                    </Button>
                  )}
                </div>
              </div>
              {isActive && hasSeq && (
                <div className="px-3 pb-2">
                  <ActiveSequenceTimeline steps={steps} exec={execByProspect.get(r.prospectId) ?? []} />
                </div>
              )}
              </div>
            );
          })}
        </div>
        </>
      )}

      {/* Side drawer — full sequence details, edit, evidence */}
      <Sheet open={drawerRow != null} onOpenChange={(o) => !o && setDrawerProspectId(null)}>
        <SheetContent side="right" className="w-full sm:max-w-xl overflow-y-auto">
          {drawerRow && <SequenceDrawer row={drawerRow} campaignGapDays={(campaign?.stepGapDays as number | undefined) ?? 7} onClose={() => setDrawerProspectId(null)} refetch={async () => { invalidateAll(); await refetch(); }} />}
        </SheetContent>
      </Sheet>

      {/* Cancel confirmation */}
      <AlertDialog open={confirmCancel != null} onOpenChange={(o) => !o && setConfirmCancel(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancel sequence?</AlertDialogTitle>
            <AlertDialogDescription>
              Cancel this sequence for <span className="font-medium text-foreground">{confirmCancel?.name}</span>? This stops all future sequence actions, but the prospect stays saved with their full history intact.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep running</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (confirmCancel) cancel.mutate({ prospectId: confirmCancel.prospectId });
                setConfirmCancel(null);
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Cancel sequence
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** Right-side drawer: full sequence detail + inline step edit. */
function SequenceDrawer({ row, campaignGapDays, onClose, refetch }: { row: any; campaignGapDays: number; onClose: () => void; refetch: () => void }) {
  const editStep = trpc.are.prospects.editSequenceStep.useMutation();
  const releaseHold = trpc.are.prospects.releaseCopyHold.useMutation({
    onError: (e) => toast.error(e.message),
    onSuccess: async () => { toast.success("Released — it enrolls on the next engine run"); await refetch(); },
  });
  // Releasing overrides a research avoid rule, or vouches for a claim nothing backs up: a manager's (A36).
  const canRelease = useWorkspaceRole().isManager;
  const [editing, setEditing] = useState<{ arrayIndex: number; linkedin: boolean; subject: string; body: string } | null>(null);
  const steps = (row.generatedSequence ?? []) as any[];
  // The timing that will actually be USED: the prospect's override (0170) or
  // the campaign grid. The steps' own `day` fields stopped driving anything
  // at 0169 — showing them here was showing a schedule that no longer exists.
  const dayOffsets = sanitizeDayOffsets(row.cadenceDayOffsets);

  const save = async () => {
    if (!editing) return;
    try {
      const res = await editStep.mutateAsync({
        prospectId: row.prospectId, arrayIndex: editing.arrayIndex,
        subject: editing.subject, body: editing.body,
      });
      if (res.gapsLeft.length > 0) toast.warning(`Saved, but ${res.gapsLeft.join(" and ")} still stands in it.`);
      else toast.success(res.scheduledRowsUpdated > 0
        ? `Saved — ${res.scheduledRowsUpdated} scheduled email${res.scheduledRowsUpdated === 1 ? "" : "s"} updated`
        : "Saved");
      setEditing(null);
      await refetch();
    } catch (e: any) { toast.error(e?.message ?? "Save failed"); }
  };

  return (
    <>
      <SheetHeader className="pb-3 border-b">
        <SheetTitle className="flex items-center gap-2 flex-wrap pr-10">
          {row.firstName} {row.lastName}
          <StatusBadgeMini status={row.sequenceStatus} />
          {(row as any).personProspectId ? (
            <Link
              href={`/prospects/${(row as any).personProspectId}`}
              title="Open the full person record"
              className="inline-flex items-center gap-0.5 text-[11px] font-normal text-muted-foreground hover:text-foreground"
            >
              <ExternalLink className="size-3" /> Full record
            </Link>
          ) : null}
        </SheetTitle>
        <SheetDescription className="text-xs">
          {[row.title, row.companyName].filter(Boolean).join(" · ")}
          {row.email && <span className="ml-1">· {row.email}</span>}
        </SheetDescription>
      </SheetHeader>
      <div className="px-4 pb-4 space-y-3">
        {row.addressOnHold && (
          <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs space-y-1">
            <div className="font-medium">Address on hold</div>
            <div className="text-muted-foreground">
              The emails below wait because {row.email} is not marked valid. They go once it is confirmed, or once a manager selects this person and chooses Email anyway. LinkedIn steps go on.
            </div>
          </div>
        )}
        {row.gaps?.length > 0 && (
          <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs space-y-1">
            <div className="font-medium">A gap to fill in</div>
            <div className="break-words">{gapLine(row.gaps)}</div>
            <div className="text-muted-foreground">
              Nothing more goes to this person while it is there. Press Edit on that step, and write what belongs there or take the sentence out.
            </div>
          </div>
        )}
        {row.copyHoldReason && (
          <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs space-y-2">
            <div className="font-medium">Held for review</div>
            <div className="break-words">{row.copyHoldReason}</div>
            <div className="text-muted-foreground">
              {canRelease
                ? "This sequence will not be enrolled until someone releases it. Edit the step below and release it, or regenerate the sequence (the new copy is checked again)."
                : "This sequence will not be enrolled until a manager releases it. You can edit the step below or regenerate the sequence (the new copy is checked again)."}
            </div>
            {canRelease && (
              <Button size="sm" variant="outline" disabled={releaseHold.isPending} onClick={() => releaseHold.mutate({ prospectId: row.prospectId })}>
                Release as it is now
              </Button>
            )}
          </div>
        )}
        {steps.length === 0 ? (
          <div className="text-sm text-muted-foreground italic text-center py-6">No sequence generated yet.</div>
        ) : (
          steps.map((s: any, idx: number) => {
            // +1 for display: step indices are 0-based everywhere in the data,
            // and the rest of the app labels them 1-based (AREPerformance,
            // Campaigns). This page showed the opener as "Step 0" while the
            // step-performance tab beside it showed the same step as "Step 1"
            // — one page, two numbering schemes for one step.
            const labelIdx = (s.stepIndex ?? s.step ?? idx) + 1;
            const day = dayOffsetForPosition(dayOffsets, idx, campaignGapDays);
            const body = String(s.body ?? "");
            return (
              <div key={idx} className="border rounded-lg p-3 text-xs space-y-1.5">
                <div className="flex items-center gap-2 text-muted-foreground">
                  <Badge variant="secondary" className="text-[10px]">Step {labelIdx}</Badge>
                  <span>{s.channel ?? "email"}</span>
                  {/* A step on a channel with no provider is queued and then
                      skipped forever; the viewer showed it exactly like a step
                      that sends. 2026-09-20. */}
                  {!isSendableChannel(s.channel ?? "email") && (
                    <span className="text-amber-700 dark:text-amber-400" title={UNSENDABLE_CHANNEL_REASON[String(s.channel ?? "").toLowerCase()]}>
                      · will not send
                    </span>
                  )}
                  <span title={dayOffsets ? "Custom timeline set for this prospect" : `Campaign cadence — every ${campaignGapDays} days`}>
                    · day {day}{dayOffsets ? " (custom)" : ""}
                  </span>
                  {row.gaps?.some((g: { stepIndex: number }) => g.stepIndex + 1 === labelIdx) && (
                    <span className="text-amber-700 dark:text-amber-400">· has a gap</span>
                  )}
                  <Button size="sm" variant="ghost" className="ml-auto h-6 px-2 text-[11px]"
                    onClick={() => { const linkedin = String(s.channel ?? "").toLowerCase() === "linkedin"; setEditing({ arrayIndex: idx, linkedin, subject: String(s.subject ?? ""), body: linkedin ? chatText(body) : body }); }}>
                    <Pencil className="size-3 mr-1" /> Edit
                  </Button>
                </div>
                {s.subject && <div className="font-medium text-foreground">Subject: {s.subject}</div>}
                {body
                  ? isHtmlBody(body)
                    ? <div className="prose text-foreground/90"
                        dangerouslySetInnerHTML={{ __html: sanitizeEmailHtml(body) }} />
                    : <div className="whitespace-pre-wrap text-foreground/90">{body}</div>
                  : <div className="italic text-muted-foreground">No body yet — click Edit.</div>}
              </div>
            );
          })
        )}
      </div>

      <Dialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent className="max-w-[calc(100%-2rem)] sm:max-w-2xl">
          <DialogHeader><DialogTitle>Edit sequence step</DialogTitle></DialogHeader>
          {editing && (
            <div className="space-y-3">
              {/* LinkedIn shows a message as typed and has no subject line. */}
              {!editing.linkedin && <div className="space-y-1.5">
                <Label className="text-xs">Subject</Label>
                <Input aria-label="Subject" value={editing.subject} onChange={(e) => setEditing({ ...editing, subject: e.target.value })} />
              </div>}
              <div className="space-y-1.5">
                <Label className="text-xs">{editing.linkedin ? "LinkedIn message" : "Body"}</Label>
                {editing.linkedin ? (
                  <Textarea aria-label="LinkedIn message" value={editing.body} rows={9} onChange={(e) => setEditing({ ...editing, body: e.target.value })} />
                ) : (
                  <RichTextEditor
                    value={editing.body}
                    onChange={(html) => setEditing((prev) => (prev ? { ...prev, body: html } : prev))}
                    minHeight="220px"
                    compact
                    aiContext={{ subject: editing.subject, prospectQueueId: row.prospectId }}
                  />
                )}
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(null)}>Cancel</Button>
            <Button onClick={save} disabled={editStep.isPending}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/* ─── Logs tab: backend engine activity for this campaign ─────────────── */
/** One-click multi-source discovery launcher embedded in the Scraper tab.
 *  Pre-fills from the campaign's icpOverrides so the user doesn't retype
 *  targeting that already lives on the campaign.
 *
 *  It calls `discovery.search` in PERSON mode, whose candidates are
 *  linkedin / news / apollo / quickenrich (services/discovery/index.ts),
 *  narrowed by the workspace source mask. That is NOT the ARE engine's own
 *  per-campaign waterfall, and it is not the account-mode list.
 *
 *  Every title, industry and place on the campaign is searched (audit
 *  2026-10-20, A56): Apollo and QuickEnrich take the lists in one search each,
 *  LinkedIn takes them paired in step, one search per pair up to
 *  CAMPAIGN_RUN_MAX_QUERIES (@shared/discoveryQueries), each against today's
 *  allowance, and news reads once with all of them. The button says how many
 *  searches before it runs.
 *
 *  New people are inserted into `prospects` — the People table — each carrying
 *  `verificationStatus` by confidence tier: high becomes `verified`, medium and
 *  low become `needs_review` (services/discovery/consolidate.ts). That is a
 *  DIFFERENT thing from the "need review" count in the run summary, which
 *  counts ACCOUNTS from company association. Two nouns, one phrase; naming
 *  which one is meant is the whole of the difference between telling a reader
 *  where their people went and sending them to the wrong queue. The per-step
 *  trace appears in the campaign's unified Logs tab.
 *
 *  The copy below was wrong in four ways until 2026-11-01, on the control that
 *  spends vendor credits. It advertised "LinkedIn + Web + News + Google
 *  Business": Web was removed as a source on 2026-10-27 (it reads a page at a
 *  URL and discovery hands it search text), Google Business runs in ACCOUNT
 *  mode only and never on this button, and Apollo and QuickEnrich — half of
 *  what it actually runs — were not mentioned at all. It then pointed at
 *  /prospects, retired in Phase 5 item 2, which redirects to /v2/people. A
 *  guard test reads the candidate list out of the service and fails if this
 *  sentence and that list disagree again. */
function CampaignDiscoveryLauncher({ campaignId, campaign }: { campaignId: number; campaign: any }) {
  const utils = trpc.useUtils();
  // The run is a background job now (audit 2026-10-20, P72): the launch
  // answers with the run id at once and the card follows the run. A run whose
  // finds could not be saved still ends "failed" with the reason (P143), and
  // is read here as Find Prospects reads it.
  const [runId, setRunId] = useState<number | null>(null);
  const follow = useFollowRun(runId, (run) => {
    const s = runSummary(run);
    if (s.ok) toast.success(s.text, { duration: 6000 }); else toast.error(s.text, { duration: 8000 });
    invalidateCampaignReads(utils);
    utils.discovery.getLogsForCampaign.invalidate({ campaignId });
  });
  const followed = follow.query.data as { id: number; status: string } | undefined;
  const running = runId != null && followed?.id === runId && followed.status === "running";
  const launch = trpc.discovery.search.useMutation({
    onSuccess: (r) => {
      setRunId(r.runId);
      follow.arm(r.runId);
      toast.info(r.joinedRunning
        ? `That search was already running (run #${r.runId}), so it was not started again.`
        : `Discovery started (run #${r.runId}); it runs in the background and this card says when it ends.`);
      utils.discovery.getLogsForCampaign.invalidate({ campaignId });
    },
    onError: (e) => toast.error(e.message),
  });

  // The shared targeting reader (audit 2026-10-20, A56): the lists can hold
  // weighted objects copied from an ICP or persona, which this read raw and
  // rendered as React children (a crash) or sent as "[object Object]".
  const t = targetingFromOverrides(campaign?.icpOverrides);
  const titles = t.titles;
  const industries = t.industries;
  const geos = t.places;
  const keywords = t.keywords;
  const ready = titles.length > 0 || industries.length > 0 || geos.length > 0 || keywords.length > 0;
  // Every title, industry and place (A56), so the card names them all and says
  // how many LinkedIn searches that is, with the same count the server makes.
  const searched = [...titles, ...industries, ...geos];
  const { searches, total } = campaignLaunchSearches({ titles, industries, places: geos });
  const budgets = useSourceBudgets();
  const run = () => confirmAction({
    title: "Run discovery for this campaign?",
    description:
      `It makes up to ${searches} LinkedIn search${searches === 1 ? "" : "es"} (one per title and place pair${total > searches ? `; ${total - searches} more pairs wait for the next run` : ""}), `
      + "one search with every value in each prospect source this workspace uses, and one news read, each only while today's allowance lasts. "
      + (launcherBudgetLine(["linkedin", "news", "apollo", "quickenrich"], budgets.data) ? `Today: ${launcherBudgetLine(["linkedin", "news", "apollo", "quickenrich"], budgets.data)}. ` : "")
      + "New people are saved to People and added to this campaign; nothing is sent.",
    confirmLabel: "Run discovery", destructive: false,
  }, () => launch.mutate({
    mode: "person",
    campaignId,
    addToCampaign: true,
    input: {
      jobTitles: titles,
      industries,
      locations: geos,
      keywords: keywords.length ? keywords : undefined,
    },
  }));

  return (
    <Card className="border-violet-500/30 bg-violet-500/5">
      <CardContent className="pt-4 pb-4 space-y-3">
        <div className="flex items-start gap-3">
          <div className="size-8 rounded-lg flex items-center justify-center shrink-0 bg-violet-500/15">
            <Sparkles className="size-4 text-violet-500" />
          </div>
          <div className="flex-1 min-w-0">
            <div className="text-sm font-semibold">Multi-source discovery (recommended)</div>
            <div className="text-[11px] text-muted-foreground mt-0.5">
              One-click search across LinkedIn, this workspace's prospect sources and news for this campaign's targeting — whichever
              of those four your workspace has enabled in Settings. New people are consolidated, scored and saved to{" "}
              <Link href="/v2/people"><span className="underline">People</span></Link> and added to this campaign; the
              per-step trace appears in this campaign's Logs tab.
            </div>
            {ready ? (
              <div className="mt-2 space-y-1">
                <div className="flex flex-wrap items-center gap-1">
                  <span className="text-[10px] text-muted-foreground">This run searches:</span>
                  {searched.map((v) => <Badge key={v} variant="outline" className="text-[10px]">{v}</Badge>)}
                  {keywords.length > 0 && <span className="text-[10px] text-muted-foreground">+ {keywords.length} keyword{keywords.length === 1 ? "" : "s"}</span>}
                </div>
                <div className="text-[10px] text-muted-foreground">
                  Every value above is searched: up to {searches} LinkedIn search{searches === 1 ? "" : "es"}
                  {total > searches ? ` (${total - searches} more pairs wait for the next run)` : ""}, and one search in each prospect source this workspace uses.
                </div>
              </div>
            ) : (
              <div className="text-[11px] text-amber-700 dark:text-amber-400 mt-1">
                ⚠ This campaign has no targeting yet — add titles / industries / geos on the Settings tab first, or apply a Persona.
              </div>
            )}
          </div>
        </div>
        {/* What each paid source has left today, before running (U16). */}
        {ready && <SourceBudgetLine sources={["linkedin", "news", "apollo", "quickenrich"]} />}
        <Button
          size="sm"
          className="w-full gap-1.5"
          disabled={launch.isPending || running || !ready}
          onClick={run}
        >
          {launch.isPending || running ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
          {launch.isPending ? "Starting discovery…" : running ? `Run #${runId} running in the background…` : "Run discovery now"}
        </Button>
      </CardContent>
    </Card>
  );
}

/** Lines per page of each feed on the Logs tab; "Load older" reads the next page (U22). */
const LOG_PAGE = 300;
/** An active campaign the engine has not worked for this long gets an amber badge (U22). */
const TICK_STALE_MS = 30 * 60_000;

function LogsTab({ campaignId, campaignStatus }: { campaignId: number; campaignStatus?: string }) {
  // Level and phase filters (audit A24): the server filters the engine feed,
  // so a rare error is found among weeks of routine lines.
  const [levelFilter, setLevelFilter] = useState<"all" | "warn" | "error">("all");
  const [phaseFilter, setPhaseFilter] = useState<string>("all");
  // Search, server-side on both feeds (audit 2026-10-20, U22).
  const [logSearch, setLogSearch] = useState("");
  const logSearchQ = useDebouncedValue(logSearch.trim());
  const engineFilter: { campaignId: number; limit: number; level?: "info" | "warn" | "error"; phase?: string; search?: string } = {
    campaignId, limit: LOG_PAGE,
    ...(levelFilter === "error" ? { level: "error" } : {}),
    ...(phaseFilter !== "all" ? { phase: phaseFilter } : {}),
    ...(logSearchQ ? { search: logSearchQ } : {}),
  };
  const discoveryFilter = { campaignId, limit: LOG_PAGE, ...(logSearchQ ? { search: logSearchQ } : {}) };
  const { data: engineLogs = [], refetch: refetchEngine, isLoading: loadingEngine } =
    trpc.are.engine.getLogs.useQuery(engineFilter);
  const { data: discoveryLogsForCampaign = [], refetch: refetchDiscovery, isLoading: loadingDiscovery } =
    trpc.discovery.getLogsForCampaign.useQuery(discoveryFilter);
  // When the engine last worked this campaign: the badge beside the count (U22).
  const lastTick = trpc.are.engine.lastTick.useQuery({ campaignId }, { refetchInterval: 60_000, refetchIntervalInBackground: false });
  const { current } = useWorkspace();
  const sync = useCampaignSync(campaignId);
  const utils = trpc.useUtils();
  const runOnce = trpc.are.engine.runOnce.useMutation({ onError: (e) => toast.error(e.message) });

  /**
   * "Load older" (U22): the feed stopped at 300 lines, though 30 days are
   * kept. Each feed pages on its own, from the oldest line it has shown,
   * and a filter change starts again from the newest page.
   */
  type Older = { engine: any[]; discovery: any[]; engineMore: boolean; discoveryMore: boolean };
  const [older, setOlder] = useState<Older>({ engine: [], discovery: [], engineMore: true, discoveryMore: true });
  const [loadingOlder, setLoadingOlder] = useState(false);
  useClearOnChange({ levelFilter, phaseFilter, logSearchQ }, () => setOlder({ engine: [], discovery: [], engineMore: true, discoveryMore: true }));
  const allEngine = [...engineLogs, ...older.engine];
  const allDiscovery = [...discoveryLogsForCampaign, ...older.discovery];
  const cursorOf = (rows: any[]) => {
    const last = rows[rows.length - 1];
    return last ? { createdAt: new Date(last.createdAt), id: Number(last.id) } : null;
  };
  const engineMore = older.engine.length > 0 ? older.engineMore : engineLogs.length >= LOG_PAGE;
  const discoveryMore = older.discovery.length > 0 ? older.discoveryMore : discoveryLogsForCampaign.length >= LOG_PAGE;
  const loadOlder = async () => {
    if (loadingOlder) return;
    setLoadingOlder(true);
    try {
      const eCur = engineMore ? cursorOf(allEngine) : null;
      const dCur = discoveryMore ? cursorOf(allDiscovery) : null;
      const [e, d] = await Promise.all([
        eCur ? utils.are.engine.getLogs.fetch({ ...engineFilter, before: eCur }) : Promise.resolve(null),
        dCur ? utils.discovery.getLogsForCampaign.fetch({ ...discoveryFilter, before: dCur }) : Promise.resolve(null),
      ]);
      setOlder((o) => ({
        engine: e ? [...o.engine, ...e] : o.engine,
        discovery: d ? [...o.discovery, ...d] : o.discovery,
        engineMore: e ? e.length >= LOG_PAGE : (o.engine.length > 0 ? o.engineMore : false),
        discoveryMore: d ? d.length >= LOG_PAGE : (o.discovery.length > 0 ? o.discoveryMore : false),
      }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't load older lines");
    } finally {
      setLoadingOlder(false);
    }
  };

  // Merge the two feeds into one chronological timeline. Source tag is
  // kept on each row so the row component can colour-prefix the phase
  // (engine.* vs discovery.*) without the user needing two scroll boxes.
  type UnifiedLog = { id: string | number; source: "engine" | "discovery"; phase: string; level: string; message: string; details: unknown; createdAt: Date | string; repeatCount?: number; lastSeenAt?: Date | string | null };
  const merged: UnifiedLog[] = [
    ...allEngine.map((l: any) => ({ id: `e-${l.id}`, source: "engine" as const, phase: l.phase, level: l.level, message: l.message, details: l.details, createdAt: l.createdAt, repeatCount: l.repeatCount, lastSeenAt: l.lastSeenAt })),
    ...allDiscovery.map((l: any) => ({ id: `d-${l.id}`, source: "discovery" as const, phase: l.phase, level: l.level, message: l.message, details: l.details, createdAt: l.createdAt })),
  ];
  const unified = merged
    .filter((l) => levelFilter === "all" || l.level === "error" || (levelFilter === "warn" && l.level === "warn"))
    .filter((l) => phaseFilter === "all" || l.phase === phaseFilter)
    .sort((a, b) => new Date(b.lastSeenAt ?? b.createdAt).getTime() - new Date(a.lastSeenAt ?? a.createdAt).getTime());
  const phases = Array.from(new Set([...allEngine, ...allDiscovery].map((l: any) => String(l.phase)))).sort();

  const tickAt = lastTick.data?.at ? new Date(lastTick.data.at) : null;
  const tickStale = campaignStatus === "active" && (!tickAt || Date.now() - tickAt.getTime() > TICK_STALE_MS);

  const isLoading = loadingEngine || loadingDiscovery;
  if (isLoading) return <div className="text-sm text-muted-foreground p-6 text-center">Loading logs…</div>;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2 flex-wrap text-xs text-muted-foreground">
          <span>{unified.length} {unified.length === 1 ? "entry" : "entries"} · engine + discovery merged, newest first · kept 30 days</span>
          {/* The last tick (U22): is the engine still working this campaign? */}
          {lastTick.isLoading ? null : (
            <span
              className={`rounded-full border px-2 py-0.5 text-[10px] ${tickStale ? "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300" : "border-border"}`}
              title={tickAt ? `${tickAt.toLocaleString()}${lastTick.data?.phase ? ` · ${lastTick.data.phase}` : ""}${lastTick.data?.message ? ` — ${lastTick.data.message}` : ""}` : undefined}
            >
              {tickAt
                ? `Last engine tick ${relativeWhen(tickAt)}${tickStale ? " — nothing since; the engine works active campaigns every few minutes" : ""}`
                : campaignStatus === "active" ? "No engine tick recorded for this campaign yet" : "No engine tick recorded — the engine works active campaigns only"}
            </span>
          )}
        </div>
        <div className="flex gap-2 flex-wrap">
          <Input aria-label="Search the logs" value={logSearch} onChange={(e) => setLogSearch(e.target.value)}
            placeholder="Search messages…" className="h-8 w-44 text-xs" />
          <select
            aria-label="Level"
            className="h-8 rounded-md border bg-background px-2 text-xs"
            value={levelFilter}
            onChange={(e) => setLevelFilter(e.target.value as "all" | "warn" | "error")}
          >
            <option value="all">All levels</option>
            <option value="warn">Warnings and errors</option>
            <option value="error">Errors only</option>
          </select>
          <select
            aria-label="Phase"
            className="h-8 rounded-md border bg-background px-2 text-xs"
            value={phaseFilter}
            onChange={(e) => setPhaseFilter(e.target.value)}
          >
            <option value="all">All phases</option>
            {phases.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
          <Button size="sm" variant="outline" onClick={() => { refetchEngine(); refetchDiscovery(); void lastTick.refetch(); }}>
            <RefreshCw className="size-3 mr-1" /> Refresh
          </Button>
          {rankOf(current?.role) >= rankOf("manager") && (
            <Button
              size="sm"
              onClick={async () => {
                try {
                  const r = await runOnce.mutateAsync();
                  if (r.skipped) toast.info("A run is already going. Try again in a minute.");
                  else toast.success(`Ran ${r.campaignsProcessed} campaign${r.campaignsProcessed === 1 ? "" : "s"} in this workspace`);
                  // A tick can change every tab, not only this feed (A74).
                  sync.invalidateAll();
                  await refetchEngine();
                } catch {
                  // runOnce's onError already said why.
                }
              }}
              disabled={runOnce.isPending}
            >
              <Zap className="size-3 mr-1" /> Run engine now
            </Button>
          )}
        </div>
      </div>
      {unified.length === 0 ? (
        <EmptyState
          icon={ScrollText}
          title={logSearchQ || levelFilter !== "all" || phaseFilter !== "all" ? "No lines match" : "No activity logged yet"}
          description={logSearchQ || levelFilter !== "all" || phaseFilter !== "all"
            ? "Try a different search, or clear the level and phase filters."
            : "Engine ticks fire every 3 minutes. Trigger a discovery run from the Scraper tab to populate this feed faster."}
        />
      ) : (
        <div className="border rounded-xl bg-card divide-y max-h-[640px] overflow-y-auto">
          {unified.map((l) => <LogRow key={l.id} log={l} />)}
        </div>
      )}
      {(engineMore || discoveryMore) && unified.length > 0 && (
        <div className="flex justify-center">
          <Button size="sm" variant="outline" className="h-7 text-xs gap-1.5" disabled={loadingOlder} onClick={() => void loadOlder()}>
            {loadingOlder ? <Loader2 className="size-3 animate-spin" /> : <History className="size-3" />} Load older
          </Button>
        </div>
      )}
    </div>
  );
}

/** Collapsible log row — click to expand and see full message + details JSON. */
function LogRow({ log }: { log: any }) {
  const [open, setOpen] = useState(false);
  const hasDetails = log.details && (typeof log.details === "object" || typeof log.details === "string");
  const isLong = (log.message ?? "").length > 120;
  const expandable = hasDetails || isLong;
  return (
    <div className={`text-xs ${log.level === "error" ? "bg-destructive/5" : log.level === "warn" ? "bg-amber-500/5" : ""}`}>
      <button
        type="button"
        onClick={() => expandable && setOpen((o) => !o)}
        className={`w-full px-3 py-2 flex flex-wrap sm:flex-nowrap items-start gap-x-3 gap-y-1 text-left ${expandable ? "hover:bg-muted/60 cursor-pointer" : "cursor-default"}`}
      >
        <span className="text-[10px] text-muted-foreground w-4 shrink-0 pt-0.5">
          {expandable ? (open ? "▼" : "▶") : ""}
        </span>
        <span className="text-[10px] text-muted-foreground tabular-nums w-32 shrink-0">
          {new Date(log.createdAt).toLocaleString()}
        </span>
        <Badge variant="outline" className="text-[10px] w-20 shrink-0 justify-center">{log.phase}</Badge>
        {log.repeatCount > 1 && (
          <span className="text-[10px] text-muted-foreground tabular-nums shrink-0" title={log.lastSeenAt ? `Last ${new Date(log.lastSeenAt).toLocaleString()}` : undefined}>
            ×{log.repeatCount}
          </span>
        )}
        <Badge
          variant={log.level === "error" ? "destructive" : log.level === "warn" ? "secondary" : "outline"}
          className="text-[10px] w-14 shrink-0 justify-center"
        >
          {log.level}
        </Badge>
        {/* Under the time, phase and level on a phone; beside them from sm up. */}
        <span className={`basis-full sm:basis-auto min-w-0 sm:flex-1 text-foreground/90 break-words ${open ? "" : "line-clamp-2"}`}>{log.message}</span>
      </button>
      {open && (
        <div className="pl-3 sm:pl-[180px] pr-3 pb-3 space-y-2">
          {isLong && (
            <div>
              <div className="text-[10px] uppercase tracking-wide text-muted-foreground mb-1">Full message</div>
              <pre className="text-[11px] whitespace-pre-wrap break-words bg-muted/50 rounded p-2 font-mono">{log.message}</pre>
            </div>
          )}
          {hasDetails && (
            <div>
              <div className="text-[10px] uppercase tracking-wide text-muted-foreground mb-1">Details</div>
              <pre className="text-[11px] whitespace-pre-wrap break-words bg-muted/50 rounded p-2 font-mono max-h-80 overflow-auto">
                {typeof log.details === "string" ? log.details : JSON.stringify(log.details, null, 2)}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/* ─── Signal feed ──────────────────────────────────────────────────────────── */

/** One row as getSignalLog returns it — the log row plus its two joins. */
type SignalFeedRow = {
  id: number;
  signalType: string;
  sentiment: string | null;
  sentimentReason: string | null;
  actionTaken: string | null;
  processedAt: string | Date;
  rawPayload: unknown;
  prospectQueueId: number;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  title: string | null;
  companyName: string | null;
  linkedinUrl: string | null;
  linkedContactId: number | null;
  personProspectId: number | null;
  executionQueueId: number | null;
  stepIndex: number | null;
  channel: string | null;
  messageContent: { subject: string | null } | null;
  messageSentAt: string | Date | null;
  messageStatus: string | null;
};

const SIGNAL_CHANNEL_ICON: Record<AreSignalChannel, React.ElementType> = {
  email: AtSign,
  linkedin: Linkedin,
  sms: MessageSquare,
  voice: Radar,
  meeting: CalendarClock,
  crm: Target,
};

/** "3 minutes ago" / "2 days ago" — the coarse half of the WHEN. */
function relativeWhen(value: string | Date): string {
  const then = new Date(value).getTime();
  if (!Number.isFinite(then)) return "";
  const secs = Math.round((Date.now() - then) / 1000);
  if (secs < 45) return "just now";
  const units: Array<[number, Intl.RelativeTimeFormatUnit]> = [
    [60, "second"], [3600, "minute"], [86400, "hour"], [604800, "day"], [2629800, "week"],
    [31557600, "month"], [Infinity, "year"],
  ];
  const divisors = [1, 60, 3600, 86400, 604800, 2629800, 31557600];
  const fmt = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  for (let i = 0; i < units.length; i++) {
    if (secs < units[i][0]) return fmt.format(-Math.round(secs / divisors[i]), units[i][1]);
  }
  return fmt.format(-Math.round(secs / 31557600), "year");
}

/** The exact half of the WHEN — full date, time and zone, for the tooltip. */
function exactWhen(value: string | Date): string {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString(undefined, {
    weekday: "short", year: "numeric", month: "short", day: "numeric",
    hour: "numeric", minute: "2-digit", second: "2-digit", timeZoneName: "short",
  });
}

function SignalTypeChip({ label, count, active, onClick }: {
  label: string; count: number; active: boolean; onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 h-7 text-[11px] font-medium transition-colors ${
        active
          ? "border-primary/50 bg-primary/10 text-primary"
          : "border-border bg-card text-muted-foreground hover:text-foreground hover:border-primary/30"
      }`}
    >
      {label}
      <span className={`tabular-nums ${active ? "text-primary" : "text-muted-foreground"}`}>{count.toLocaleString()}</span>
    </button>
  );
}

/**
 * One signal, as a sentence: WHO did WHAT, WHEN — then the evidence.
 *
 * The feed used to render the stored slugs ("email open · neutral") with a
 * short timestamp, so the person who produced the signal appeared nowhere and
 * the message they acted on appeared nowhere. Everything below the heading is
 * derived from data the row already carried: the two joins, and rawPayload,
 * which held the clicked URL and the reply text and was never read.
 */
function SignalRow({ s, onOpen, selected, onToggleSelect }: { s: SignalFeedRow; onOpen?: (execId: number) => void; selected?: boolean; onToggleSelect?: () => void }) {
  const meta = signalMeta(s.signalType);
  const Icon = SIGNAL_CHANNEL_ICON[meta.channel] ?? Activity;
  const sentiment = typeof s.sentiment === "string" ? s.sentiment : "";
  // Sentiment when the AI classified one (replies), else the type's own tone —
  // an open is a positive signal whether or not anything ran an LLM over it.
  const color = SIGNAL_COLORS[sentiment] ?? SIGNAL_COLORS[meta.tone] ?? SIGNAL_COLORS.neutral;

  const fullName = `${s.firstName ?? ""} ${s.lastName ?? ""}`.trim();
  const who = fullName || s.email || "An unknown prospect";
  const subtitle = [s.title, s.companyName].filter(Boolean).join(" · ");
  // Their record: the CRM contact once promoted, else their People row. A
  // prospect that is neither is not linkable — the queue row is not a page.
  const href = s.linkedContactId
    ? `/contacts/${s.linkedContactId}`
    : s.personProspectId
      ? `/prospects/${s.personProspectId}`
      : null;

  const mc = s.messageContent;
  const step = s.stepIndex != null ? `Step ${s.stepIndex + 1}` : stepLabelFromPayload(s.rawPayload);
  const messageRef = [step, mc?.subject ? `“${mc.subject}”` : null].filter(Boolean).join(" · ");

  const details = describeSignal(s.signalType, s.rawPayload);
  const action = actionLabel(s.actionTaken);
  const via = signalSourceLabel(s.rawPayload);

  // Reply and meeting signals carry no executionQueueId — the inbound poller
  // matches on the person, not on a specific send — so those rows have no
  // message to open and must not pretend to be clickable.
  const openable = !!s.executionQueueId && !!onOpen;

  return (
    <div
      className={`rounded-xl border bg-card px-4 py-3 ${openable ? "cursor-pointer transition-colors hover:border-primary/40" : ""} ${selected ? "border-primary/50 bg-primary/5" : ""} ${onToggleSelect ? "flex items-start gap-3" : ""}`}
      {...(openable
        ? {
            role: "button" as const,
            tabIndex: 0,
            title: "Open the email this signal came from",
            onClick: () => onOpen!(s.executionQueueId!),
            onKeyDown: (e: React.KeyboardEvent) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onOpen!(s.executionQueueId!);
              }
            },
          }
        : {})}
    >
      {onToggleSelect && (
        <span onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} className="mt-0.5 shrink-0">
          <Checkbox checked={!!selected} onCheckedChange={() => onToggleSelect()} aria-label="Select" />
        </span>
      )}
      <div className="min-w-0 flex-1">
      <div className="flex items-start gap-3">
        <span
          className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full"
          style={{ backgroundColor: `${color}22`, color }}
          title={meta.label}
        >
          <Icon className="size-4" />
        </span>

        <div className="min-w-0 flex-1">
          {/* WHO — with a way through to their record. */}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <ProspectAvatar image={null} name={who} size="sm" className="!size-5 !text-[10px] shrink-0" />
            {href ? (
              <Link href={href}>
                <span className="text-sm font-medium hover:underline cursor-pointer">{who}</span>
              </Link>
            ) : (
              <span className="text-sm font-medium">{who}</span>
            )}
            {s.linkedinUrl ? (
              <a
                href={s.linkedinUrl}
                target="_blank" rel="noopener noreferrer"
                title="Open LinkedIn profile"
                className="tap inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[3px] bg-[#0A66C2] text-[10px] font-bold leading-none text-white hover:opacity-80"
              >
                in
              </a>
            ) : null}
            {subtitle ? <span className="text-xs text-muted-foreground truncate">{subtitle}</span> : null}
          </div>

          {/* WHAT — the plain-English act, and what it answers. */}
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-sm">{meta.verb}</span>
            <Badge
              variant="outline"
              className="text-[10px] px-1.5 py-0 h-4 border-0"
              style={chipStyle(color)}
            >
              {sentiment || meta.label}
            </Badge>
            {messageRef ? (
              <span className="text-xs text-muted-foreground truncate" title={mc?.subject ?? undefined}>
                {messageRef}
              </span>
            ) : null}
          </div>

          {s.email ? (
            <div className="mt-0.5 text-[11px] text-muted-foreground truncate">{s.email}</div>
          ) : null}

          {/* The evidence behind it — clicked link, reply text, bounce reason. */}
          {details.length > 0 && (
            <div className="mt-2 space-y-1">
              {details.map((d, i) => (
                <div key={`${d.label}-${i}`} className="flex gap-2 text-[11px]">
                  <span className="shrink-0 text-muted-foreground w-[86px]">{d.label}</span>
                  {d.href ? (
                    <a
                      href={d.href}
                      target="_blank" rel="noopener noreferrer"
                      className="min-w-0 break-all text-primary hover:underline"
                    >
                      {d.value}
                    </a>
                  ) : (
                    <span className="min-w-0 break-words text-foreground/90">{d.value}</span>
                  )}
                </div>
              ))}
            </div>
          )}

          {s.sentimentReason ? (
            <div className="mt-1.5 text-xs text-muted-foreground">
              <span className="font-medium text-foreground/70">AI read:</span> {s.sentimentReason}
            </div>
          ) : null}

          {/* What VELOCITY did about it — attributed to the engine, not the
              person, so "added to the suppression list" can't read as theirs. */}
          {action ? (
            <div className="mt-1.5 inline-flex items-center gap-1.5 rounded-md bg-emerald-500/10 px-2 py-1 text-[11px] text-emerald-700 dark:text-emerald-400">
              <Bot className="size-3 shrink-0" />
              Velocity {action.charAt(0).toLowerCase() + action.slice(1)}
            </div>
          ) : null}
        </div>

        {/* WHEN — relative for scanning, exact on hover. */}
        <div className="shrink-0 text-right">
          <div className="text-[11px] text-muted-foreground" title={exactWhen(s.processedAt)}>
            {relativeWhen(s.processedAt)}
          </div>
          <div className="text-[10px] text-muted-foreground tabular-nums">
            {new Date(s.processedAt).toLocaleString(undefined, {
              ...clearYear(s.processedAt), month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
            })}
          </div>
          {via ? <div className="mt-0.5 text-[10px] text-muted-foreground max-w-[150px]">{via}</div> : null}
        </div>
      </div>
      </div>
    </div>
  );
}

/* ─── Main page ────────────────────────────────────────────────────────────── */
/** The tabs with its people in them: what a link ending in #lists opens on. */
const CAMPAIGN_LISTS = "lists";
const bringListsIntoView = () => setTimeout(() => document.getElementById(CAMPAIGN_LISTS)?.scrollIntoView({ block: "start" }), 0);

/** It brings the charting library along, and is on one tab: fetched when that tab opens. */
const StepFunnelSankey = lazyChunk(() => import("@/components/usip/are/StepFunnelSankey").then((m) => ({ default: m.StepFunnelSankey })));

const AddExistingProspectsDialog = lazyChunk(() => import("@/components/usip/are/AddExistingProspectsDialog").then((m) => ({ default: m.AddExistingProspectsDialog })));

/**
 * Keyed by the campaign id (audit 2026-10-20, A48). The route does not remount
 * the page when the id changes, so moving from one campaign to another kept
 * the first one's unsaved drafts, and Save wrote A's settings onto B. A new id
 * is now a new page, with nothing carried over.
 */
export default function ARECampaignDetail() {
  const { id } = useParams<{ id: string }>();
  return <ARECampaignDetailPage key={id ?? ""} />;
}

function ARECampaignDetailPage() {
  const { id } = useParams<{ id: string }>();
  const campaignId = parseInt(id ?? "0");
  const utils = trpc.useUtils();

  const validId = Number.isInteger(campaignId) && campaignId > 0;
  const campaignQ = trpc.are.campaigns.get.useQuery({ id: campaignId }, { enabled: validId });
  const { data: campaign, isLoading: loadingCampaign } = campaignQ;
  // Controlled tab state so empty-state CTAs (e.g. "Go to Scraper") can switch tabs.
  // In the address (?tab=, audit U6): a refresh or a link opens the same tab.
  const [tab, setTabState] = useUrlState("tab", urlParam.oneOf(CAMPAIGN_TABS, "prospects"));
  const setTab = (t: string) => setTabState(isCampaignTab(t) ? t : "prospects");
  /**
   * Each tab's queries start the first time it is opened (audit 2026-10-20,
   * U24). The page used to read the signal feed, the step table, every
   * dispatch, the scrape jobs, the rejections and their history on load,
   * whichever tab was showing. A tab once opened keeps its data (and keeps
   * refreshing after changes); the badges on the tab strip come from counts
   * the page already reads.
   */
  const [openedTabs, setOpenedTabs] = useState<ReadonlySet<string>>(() => new Set(["prospects"]));
  useEffect(() => {
    setOpenedTabs((s) => {
      if (s.has(tab)) return s;
      const next = new Set(s);
      next.add(tab);
      return next;
    });
  }, [tab]);
  const opened = (t: string) => validId && (tab === t || openedTabs.has(t));
  // A link that ends in #lists is about the people in it, and those are below
  // the figures and the panel: bring them up once the page is there.
  const campaignRead = !!campaign;
  useEffect(() => {
    if (campaignRead && window.location.hash === `#${CAMPAIGN_LISTS}`) bringListsIntoView();
  }, [campaignRead]);
  const pageVisible = usePageVisible();
  // A page of the review queue, and the counts for all of it (A45). The tab
  // opens on the rows that still need a decision, so an approved prospect
  // leaves the list instead of riding along with the next batch (tracker
  // 12). View, enrichment state and search are the server's (tracker 13,
  // A45): statusCounts counts what list returns for the same filter.
  // View, enrichment state, search and page in the address (audit U6).
  const [prospectView, setProspectView] = useUrlState<ProspectView>("view", urlParam.oneOf(PROSPECT_VIEW_KEYS, "review"));
  const [enrichFilter, setEnrichFilter] = useUrlState<EnrichmentState | null>("enrich", ENRICH_PARAM);
  // People whose email waits for a confirmed address: beside the views, not one of them.
  const [holdFilter, setHoldFilter] = useUrlState("hold", urlParam.bool());
  const [prospectSearch, setProspectSearch] = useUrlState("q", urlParam.string());
  const prospectSearchQ = useDebouncedValue(prospectSearch.trim());
  const prospectFilter = {
    view: prospectView,
    ...(enrichFilter ? { enrichmentStatus: enrichFilter } : {}),
    ...(holdFilter ? { addressOnHold: true } : {}),
    ...(prospectSearchQ ? { search: prospectSearchQ } : {}),
  };
  const [prospectPage, setProspectPage] = useUrlState("page", urlParam.int(1));
  useClearOnChange(prospectFilter, () => setProspectPage(1));
  const { data: prospects, isLoading: loadingProspects } = trpc.are.prospects.list.useQuery(
    { campaignId, ...prospectFilter, limit: PROSPECT_PAGE, offset: (prospectPage - 1) * PROSPECT_PAGE },
    { placeholderData: (prev) => prev, enabled: opened("prospects") },
  );
  // Read on load whatever tab is open: the strip's Prospects and Rejections
  // badges and the staged count come from it (U24, A26).
  const { data: queueCounts } = trpc.are.prospects.statusCounts.useQuery({ campaignId, ...prospectFilter }, { enabled: validId });
  const prospectPages = Math.max(1, Math.ceil((queueCounts?.matching ?? 0) / PROSPECT_PAGE));
  const [rejectTarget, setRejectTarget] = useState<RejectTarget | null>(null);
  const { invalidateAll: invalidateCampaign } = useCampaignSync(campaignId);
  // The no-email door (2026-09-16): staged candidates the email-finder is
  // still working. Hidden from the list above by the server; surfaced only
  // as a count so the funnel stays legible. The count is statusCounts' own
  // tally of every staged row (audit 2026-10-20, A26): it was the length of a
  // 100-row list, so a campaign with 400 staged said "100 finding email" and
  // "queue full" read as a lie.
  const stagedCount = queueCounts?.byStatus?.sourcing ?? 0;
  // "Approve all" is server-scoped: this tab loads 100 rows and the bulk bar
  // caps at 200 ids, so neither could honestly say "all" on a big campaign.
  // It polls only while someone can see the button (U24): on the Prospects
  // tab, in a browser tab that is showing. Hidden, it stops — by design here,
  // not by the library's default — and refreshes on return.
  const approvable = trpc.are.campaigns.pendingApprovalCount.useQuery({ campaignId }, {
    enabled: opened("prospects"),
    refetchInterval: tab === "prospects" && pageVisible ? APPROVAL_POLL_MS : false,
    refetchIntervalInBackground: false,
  });
  const approveAllPending = trpc.are.campaigns.approveAllPending.useMutation({
    onSuccess: (r) => {
      toast.success(`${r.approved} ${r.approved === 1 ? "person" : "people"} approved — the engine writes their sequences on its next tick`);
      // Everything an approval moves: the list, its counts, "Approve all",
      // the header, the stall panel and the attention badge (A74).
      invalidateCampaign();
    },
    onError: (e) => toast.error(e.message),
  });
  /**
   * Signal feed. Type + person filters are sent to the SERVER, not applied to
   * the rows already on screen: filtering after a LIMIT shows "the matches that
   * happened to fit on page one", which is how the Active tab came up empty.
   */
  const [signalType, setSignalType] = useState<string>("all");
  const [signalSearch, setSignalSearch] = useState("");
  const [signalSearchDebounced, setSignalSearchDebounced] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setSignalSearchDebounced(signalSearch.trim()), 250);
    return () => clearTimeout(t);
  }, [signalSearch]);
  const { data: signals, isLoading: loadingSignals } = trpc.are.execution.getSignalLog.useQuery({
    campaignId,
    limit: 200,
    ...(signalType !== "all" ? { signalType } : {}),
    ...(signalSearchDebounced ? { search: signalSearchDebounced } : {}),
  }, { enabled: opened("signals") });
  // Signals are events; the selection is of the PEOPLE behind them (one person may have several signals).
  const signalPersonIds = useMemo(() => Array.from(new Set(((signals ?? []) as Array<{ prospectQueueId: number }>).map((x) => x.prospectQueueId))), [signals]);
  const sigSel = useRowSelection(signalPersonIds);
  // The Signals tab's badge: one grouped count, read on load like the other badges.
  const { data: signalCounts } = trpc.are.execution.getSignalCounts.useQuery({ campaignId }, { enabled: validId });
  const { data: stepFunnel } = trpc.are.metrics.stepFunnel.useQuery({ campaignId }, { enabled: opened("ab") });
  /**
   * The message preview modal, opened from the Signals feed and from the
   * Step performance cards and Sankey. Both used to be dead ends: they
   * described a message and gave no way to read it.
   */
  const [previewExecId, setPreviewExecId] = useState<number | null>(null);
  // Filter + sort state for the dispatch table on Step performance (owner ask
  // 2026-09-03). The logic is in dispatchTableModel.ts; this is only the state.
  const [perf, setPerf] = useState<DispatchTableState>(DEFAULT_DISPATCH_TABLE_STATE);
  // A click on any Sankey node/band → the people it counted (owner ask 2026-08-19).
  const [funnelList, setFunnelList] = useState<FunnelSelection | null>(null);
  const funnelRows = trpc.are.prospects.byIds.useQuery(
    { campaignId, prospectIds: funnelList?.prospectIds.slice(0, 500) ?? [1] },
    { enabled: !!funnelList && funnelList.prospectIds.length > 0 },
  );
  const funnelSel = useRowSelection((funnelRows.data ?? []).map((r) => r.id));
  const utilsForPreview = trpc.useUtils();
  /** A step is not a message — resolve its most recent send, then open it. */
  const openStepPreview = async (stepIndex: number | null, variantKey = "A") => {
    if (stepIndex === null) return;
    try {
      const res = await utilsForPreview.are.execution.findStepMessage.fetch({ campaignId, stepIndex, variantKey });
      if (res.executionQueueId) setPreviewExecId(res.executionQueueId);
      else toast.info("That step hasn't dispatched a message yet.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't open that step's message");
    }
  };
  const signalTotal = useMemo(
    () => (signalCounts ?? []).reduce((n, c) => n + c.count, 0),
    [signalCounts],
  );
  const { data: abVariants, isLoading: loadingAb } = trpc.are.prospects.getAbVariants.useQuery({ campaignId }, { enabled: opened("ab") });
  // One row per SENT message. The per-step aggregate above still feeds the
  // Sankey; the cards below are the individual dispatches it rolls up.
  const { data: dispatches } = trpc.are.prospects.getDispatches.useQuery({ campaignId }, { enabled: opened("ab") });
  const { data: scrapeJobs, isLoading: loadingScrapeJobs } = trpc.are.scraper.listJobs.useQuery({ campaignId, limit: 25 }, { enabled: opened("scraper") });
  const { data: reevalHistory, isLoading: loadingReevalHistory } = trpc.are.prospects.getReevalHistory.useQuery({ campaignId }, { enabled: opened("rejections") });
  const { data: csvData, refetch: fetchCsv } = trpc.are.prospects.exportRejections.useQuery(
    { campaignId },
    { enabled: false }
  );
  const reEvaluate = trpc.are.prospects.reEvaluate.useMutation({
    onSuccess: (d) => {
      toast.success(
        d.newStatus === "pending"
          ? `Re-qualified! New ICP score: ${d.newScore}`
          : `Still below threshold. New score: ${d.newScore}`
      );
      // A re-qualified prospect moves from Rejections to review, which moves
      // the counts, "Approve all" and the header too (A74).
      invalidateCampaign();
    },
    onError: (e) => toast.error(e.message),
  });
  const [reEvalProgress, setReEvalProgress] = useState<{ done: number; total: number } | null>(null);
  const reEvalToastId = useRef<string | number | undefined>(undefined);
  /**
   * Re-evaluate All runs as a background job (audit A11): the request returns
   * with the job and its size, and the bar follows the job's own count. It ran
   * inside the request, and the bar sat at 0 / N until the end.
   */
  const [reEvalJob, setReEvalJob] = useState<{ jobId: number; threshold: number } | null>(null);
  const reEvaluateAll = trpc.are.prospects.reEvaluateAll.useMutation({
    onSuccess: (d) => {
      if (!d.jobId) {
        toast.info("Nothing to re-evaluate: only rejections the engine made on the ICP score are re-scored, and this campaign has none.");
        return;
      }
      setReEvalProgress({ done: 0, total: d.total });
      setReEvalJob({ jobId: d.jobId, threshold: d.threshold });
      reEvalToastId.current = toast.loading(
        d.alreadyRunning ? `Re-evaluation already running — ${d.total} prospects…` : `Re-evaluating 0 / ${d.total} prospects…`,
        { duration: Infinity },
      );
    },
    onError: (e) => {
      setReEvalProgress(null);
      setReEvalJob(null);
      if (reEvalToastId.current !== undefined) toast.dismiss(reEvalToastId.current);
      toast.error(e.message);
    },
  });
  const { data: reEvalJobState } = trpc.are.prospects.getReevalJob.useQuery(
    { jobId: reEvalJob?.jobId ?? 0 },
    { enabled: !!reEvalJob, refetchInterval: reEvalJob ? 2000 : false },
  );
  useEffect(() => {
    if (!reEvalJob || reEvalJobState === undefined) return;
    if (reEvalJobState === null) {
      // The job is gone (or not this workspace's): stop polling rather than spin.
      setReEvalProgress(null);
      setReEvalJob(null);
      if (reEvalToastId.current !== undefined) toast.dismiss(reEvalToastId.current);
      return;
    }
    const j = reEvalJobState;
    const done = j.done + j.failed;
    if (j.status === "queued" || j.status === "running") {
      setReEvalProgress({ done, total: j.total });
      reEvalToastId.current = toast.loading(`Re-evaluating ${done} / ${j.total} prospects…`, { id: reEvalToastId.current, duration: Infinity });
      return;
    }
    setReEvalProgress(null);
    setReEvalJob(null);
    if (reEvalToastId.current !== undefined) toast.dismiss(reEvalToastId.current);
    if (j.status !== "done") toast.error(`Re-evaluation ${j.status} after ${done} of ${j.total}${j.message ? ` (${j.message})` : ""}`);
    else toast.success(
      j.requalified > 0
        ? `Re-evaluated ${done} prospects — ${j.requalified} re-qualified (threshold: ${reEvalJob.threshold})!`
        : `Re-evaluated ${done} prospects — none met the threshold (${reEvalJob.threshold}).`,
    );
    if (j.status === "done" && done > 0 && j.requalified === 0) setShowIcpSuggestion(true);
    invalidateCampaignReads(utils);
    invalidateCampaign();
  }, [reEvalJobState]); // eslint-disable-line react-hooks/exhaustive-deps
  // Hiding the button is UX; the boundary is the gate on the query itself.
  // This CSV is rendered SERVER-side (are.prospects.exportRejections), so
  // unlike the Leads/Contacts/Pipeline exports it can be — and since
  // 2026-09-20 is — refused rather than merely hidden.
  const { can: canPerm } = usePermissions();
  // Re-evaluate and scrape are a manager's on the server (A36); a rep isn't offered them.
  const isManager = useWorkspaceRole().isManager;
  const handleExportCsv = async () => {
    const result = await fetchCsv();
    if (!result.data?.csv) { toast.error("No data to export"); return; }
    const blob = new Blob([result.data.csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `rejections-campaign-${campaignId}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success(`Exported ${result.data.count} rejections`);
  };

  // ?prospect=<id> opens that prospect's dossier (audit 2026-10-20, A49):
  // mention notices and /are/prospects/:id link here, and nothing read it.
  // Since U6 the open dossier IS the parameter: opening one writes it, closing
  // removes it, so a refresh or a copied link opens the same dossier.
  const [linkedProspectId, setLinkedProspectId] = useUrlState("prospect", urlParam.id());
  const [selectedProspectId, setSelectedProspectId] = useState<number | null>(linkedProspectId);
  useEffect(() => { if (linkedProspectId !== null) setSelectedProspectId(linkedProspectId); }, [linkedProspectId]);
  const dossierOpen = linkedProspectId !== null;
  const setDossierOpen = (open: boolean) => setLinkedProspectId(open ? selectedProspectId : null);
  const openDossier = (id: number) => { setSelectedProspectId(id); setLinkedProspectId(id); };
  // A prospect who is not on the loaded page (a link, the funnel, Rejections)
  // is read by id, so the dossier opens on them instead of "No prospect selected".
  const selectedOnPage = (prospects ?? []).some((p) => p.id === selectedProspectId);
  const selectedById = trpc.are.prospects.byIds.useQuery(
    { campaignId, prospectIds: [selectedProspectId ?? 1] },
    { enabled: validId && selectedProspectId !== null && !selectedOnPage },
  );
  const [scrapeQuery, setScrapeQuery] = useState("");
  const [scrapeSource, setScrapeSource] = useState<"google_business" | "linkedin" | "web" | "news">("google_business");
  // undefined is "not edited": null is a real value, Off (A16). With null as
  // both, Disable on a campaign that had a threshold changed nothing.
  const [thresholdDraft, setThresholdDraft] = useState<number | null | undefined>(undefined);
  const [minConfDraft, setMinConfDraft] = useState<number | null>(null);
  const [s2oEnabled, setS2oEnabled] = useState<boolean | null>(null);
  const [sourcesDraft, setSourcesDraft] = useState<string[] | null>(null);
  /** Autonomy + cadence drafts (0169). `fullAck` is the explicit acknowledgement
   *  that switching to Full autonomy means sends with no one in the loop. */
  const [autonomyDraft, setAutonomyDraft] = useState<"full" | "batch_approval" | "review_release" | null>(null);
  const [fullAck, setFullAck] = useState(false);
  const [gapDraft, setGapDraft] = useState<number | null>(null);
  const [respacePlan, setRespacePlan] = useState<{ gapDays: number; prospectsInFlight: number; prospectsTouched: number; rowsMoved: number; before: { earliest: string; latest: string } | null; after: { earliest: string; latest: string } | null; applied: boolean } | null>(null);
  // Bulk selection — cleared when the filter changes, so a mass action only
  // touches rows the user can see (R4).
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  useClearOnChange(prospectFilter, () => setSelectedIds(new Set()));
  const [reEvaluateAllConfirmOpen, setReEvaluateAllConfirmOpen] = useState(false);
  const [thresholdOverride, setThresholdOverride] = useState<number | null>(null);
  const [showIcpSuggestion, setShowIcpSuggestion] = useState(false);
  // URL-persisted reason and kind filters, through the shared hook since U6.
  const [location, setLocation] = useLocation();
  const [reasonParam, setReasonParam] = useUrlState("reason", urlParam.string());
  const reasonFilter = reasonParam || null;
  // One page of the rejected, for the reason picked (A44): the server
  // filters and pages; this tab used to render every rejection at once.
  const [rejPage, setRejPage] = useUrlState("rpage", urlParam.int(1));
  // Who or what rejected them (F19), URL-persisted like the reason.
  const [kindFilter, setKindFilter] = useUrlState<RejectionKind | null>("kind", {
    parse: (k) => (isRejectionKind(k) ? k : null),
    format: (k) => k,
  });
  useClearOnChange({ reasonFilter, kindFilter }, () => setRejPage(1));
  const rejectionQ = trpc.are.prospects.getRejectionStats.useQuery(
    { campaignId, reason: reasonFilter, kind: kindFilter, page: rejPage, perPage: REJECTION_PAGE },
    { placeholderData: (prev) => prev, enabled: opened("rejections") },
  );
  const rejectionStats = rejectionQ.data;
  const rejPages = Math.max(1, Math.ceil((rejectionStats?.itemsTotal ?? 0) / REJECTION_PAGE));
  // Mass-action selection over the rejections on this page.
  const rejectionIds = useMemo(() => ((rejectionStats?.items ?? []) as Array<{ id: number }>).map((item) => item.id), [rejectionStats]);
  const rejSel = useRowSelection(rejectionIds);
  const setReasonFilter = (r: string | null) => setReasonParam(r ?? "");
  const [dossierTab, setDossierTab] = useState<"intel" | "notes">("intel");
  // The dossier's "Open in Sequences" (U23).
  const [seqFocus, setSeqFocus] = useState<SequenceFocus | null>(null);
  // "Why is nothing sending" leads to the people each of its counts is about.
  const [, setSeqFilter] = useUrlState<FilterKey>("seq", urlParam.oneOf(FILTERS, "enrolled"));
  const [, setSeqSearch] = useUrlState("seqq", urlParam.string());
  const jumpTo = (to: StallJump) => {
    const j = STALL_JUMPS[to];
    setTab(j.tab);
    if (j.gaps) { setSeqSearch(""); setSeqFilter("gaps"); }
    if (j.people) { setProspectSearch(""); setProspectView(j.people.view); setHoldFilter(j.people.hold); setEnrichFilter(j.people.enrich); }
    bringListsIntoView();
  };
  const openInSequences = (p: DossierProspect) => {
    const nm = `${p.firstName ?? ""} ${p.lastName ?? ""}`.trim();
    setDossierOpen(false);
    setTab("sequences");
    setSeqFocus({ prospectId: p.id, search: p.email || nm, nonce: Date.now() });
  };
  const toggleSelect = (id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };
  const toggleSelectAll = () => {
    if (!prospects) return;
    if (selectedIds.size === prospects.length) setSelectedIds(new Set());
    else setSelectedIds(new Set(prospects.map((p) => p.id)));
  };

  // ── One Save for the Settings tab (U11) ──
  // The basics' draft (name, cap, target, channels, goal, template) is the
  // page's, so the main save writes it with the rest; cards with their own
  // draft (targeting, research, prompts) register it with settingsDrafts.
  const [basicsDraft, setBasicsDraft] = useState<BasicsDraft>({});
  const settingsDrafts = useSettingsDrafts();
  const productNames = useProductChoices();
  const capCtx = trpc.are.campaigns.capContext.useQuery(undefined, { enabled: opened("settings"), staleTime: 30_000 });
  // The header's "sent today / cap" and send window: the stall panel's own
  // read (the same query key), so this costs no second request.
  const capAndWindow = trpc.are.campaigns.stallReasons.useQuery({ campaignId }, { enabled: validId, refetchInterval: 60_000 });

  // Copy mode (phase 6): per-person AI copy, or one fixed template per step
  // (the Sequences product's model, now a mode of this one engine).
  const [copyDraft, setCopyDraft] = useState<"per_person" | "fixed" | null>(null);
  const [fixedDraft, setFixedDraft] = useState<Array<{ stepIndex: number; day: number; channel: "email" | "linkedin"; subject: string; body: string }> | null>(null);
  const copyActive = copyDraft ?? ((campaign as any)?.copyMode === "fixed" ? "fixed" : "per_person");
  const fixedSteps = fixedDraft ?? ((Array.isArray((campaign as any)?.fixedSteps) ? (campaign as any).fixedSteps : []) as Array<{ stepIndex: number; day: number; channel: "email" | "linkedin"; subject: string; body: string }>);
  const setFixedStep = (i: number, patch: Partial<{ subject: string; body: string }>) =>
    setFixedDraft(fixedSteps.map((s, idx) => (idx === i ? { ...s, ...patch } : s)));
  const addFixedStep = () => setFixedDraft([...fixedSteps, { stepIndex: fixedSteps.length, day: 0, channel: "email", subject: "", body: "" }]);
  const removeFixedStep = (i: number) => setFixedDraft(fixedSteps.filter((_, idx) => idx !== i).map((s, idx) => ({ ...s, stepIndex: idx })));
  /**
   * The Copy card saves on its own (audit 2026-10-20, A46). It went through
   * the tab's shared save, whose success cleared every other card's unsaved
   * draft and never its own, so saving copy threw away a threshold being
   * edited and left "Save copy settings" lit.
   */
  const saveCopy = trpc.are.campaigns.update.useMutation({
    onSuccess: () => {
      toast.success("Copy settings saved");
      invalidateCampaignReads(utils);
      setCopyDraft(null);
      setFixedDraft(null);
    },
    onError: (e) => toast.error(e.message),
  });
  // What the minimum-score slider would reject if saved (A14): the engine
  // rejects these on its next tick, so the count is shown and confirmed.
  const fitGatePreview = trpc.are.campaigns.fitGatePreview.useQuery(
    { id: campaignId, minConfidence: minConfDraft ?? 0 },
    { enabled: validId && minConfDraft !== null, placeholderData: (prev) => prev },
  );
  const updateCampaign = trpc.are.campaigns.update.useMutation({
    onSuccess: () => {
      toast.success("Campaign settings saved");
      invalidateCampaignReads(utils);
      setThresholdDraft(undefined);
      setMinConfDraft(null);
      setS2oEnabled(null);
      setSourcesDraft(null);
      setAutonomyDraft(null);
      setFullAck(false);
      setGapDraft(null);
      // The one Save (U11) writes the basics and the copy too.
      setBasicsDraft({});
      setCopyDraft(null);
      setFixedDraft(null);
    },
    onError: (e) => toast.error(e.message),
  });
  const respace = trpc.are.campaigns.respaceSteps.useMutation({
    onSuccess: (plan) => {
      setRespacePlan(plan);
      if (plan.applied) {
        toast.success(`Moved ${plan.rowsMoved} pending step${plan.rowsMoved === 1 ? "" : "s"} across ${plan.prospectsTouched} prospect${plan.prospectsTouched === 1 ? "" : "s"} onto the ${plan.gapDays}-day cadence`);
        invalidateCampaignReads(utils);
      }
    },
    onError: (e) => toast.error(e.message),
  });

  /**
   * Everything unsaved on the Settings tab, card by card (U11), so the one
   * Save bar can say what it will write and the page can ask before anyone
   * leaves with it.
   */
  const basics = campaign ? basicsChanges(campaign, basicsDraft) : { payload: {}, changed: [] as string[] };
  const automationEdits = [thresholdDraft !== undefined, minConfDraft !== null, s2oEnabled !== null, sourcesDraft !== null, autonomyDraft !== null, gapDraft !== null].filter(Boolean).length;
  const copyDirty = copyDraft !== null || fixedDraft !== null;
  const unsaved: Array<{ label: string; count: number }> = [
    ...(basics.changed.length > 0 ? [{ label: "Basics", count: basics.changed.length }] : []),
    ...(automationEdits > 0 ? [{ label: "Automation", count: automationEdits }] : []),
    ...(copyDirty ? [{ label: "Copy", count: 1 }] : []),
    ...Object.values(settingsDrafts.entries).map((e) => ({ label: e.label, count: e.count })),
  ];
  const unsavedCount = unsaved.reduce((n, u) => n + u.count, 0);
  useUnsavedChangesGuard(unsavedCount > 0, UNSAVED_LEAVE_MESSAGE);
  const [savingAll, setSavingAll] = useState(false);
  const discardAllSettings = () => {
    setThresholdDraft(undefined); setMinConfDraft(null); setS2oEnabled(null); setSourcesDraft(null); setAutonomyDraft(null); setFullAck(false); setGapDraft(null);
    setBasicsDraft({}); setCopyDraft(null); setFixedDraft(null);
    for (const e of Object.values(settingsDrafts.entries)) e.discard();
  };
  /** The one Save: the page's drafts in one update, then each card's own. */
  const saveAllSettings = async () => {
    const problem = basicsProblem(basicsDraft);
    if (problem) { toast.error(problem); return; }
    setSavingAll(true);
    try {
      const main = {
        id: campaignId,
        ...basics.payload,
        // Only what was edited is written (A46), so this save
        // cannot put back a value someone else changed meanwhile.
        ...(thresholdDraft !== undefined ? { autoApproveThreshold: thresholdDraft } : {}),
        ...(minConfDraft !== null ? { minConfidence: minConfDraft } : {}),
        ...(s2oEnabled !== null ? { signalToOpportunityEnabled: s2oEnabled } : {}),
        ...(sourcesDraft !== null ? { prospectSources: sourcesDraft } : {}),
        ...(autonomyDraft !== null ? { autonomyMode: autonomyDraft } : {}),
        ...(gapDraft !== null ? { stepGapDays: gapDraft } : {}),
        ...(copyDirty ? { copyMode: copyActive, fixedSteps: copyActive === "fixed" ? fixedSteps.map((st, i) => ({ ...st, stepIndex: i, day: fixedStepDay(i, gapActive) })) : undefined } : {}),
      };
      if (Object.keys(main).length > 1) await updateCampaign.mutateAsync(main);
      for (const e of Object.values(settingsDrafts.entries)) await e.save();
    } catch {
      // Each save said why; what saved stays saved, what failed stays a draft.
    } finally {
      setSavingAll(false);
    }
  };

  // Activate starts real sending, so it asks first (A52), as the list does.
  const campaignSwitch = useCampaignSwitch();

  // Archive instead of delete, clone as a draft, delete for admins (F15).
  const isAdmin = rankOf(useWorkspace().current?.role ?? "rep") >= rankOf("admin");
  const archiveCampaign = trpc.are.campaigns.archive.useMutation({
    onSuccess: (r) => {
      toast.success(r.paused ? "Campaign paused and archived. Nothing more is sent from it." : "Campaign archived.");
      invalidateCampaignReads(utils);
    },
    onError: (e) => toast.error(e.message),
  });
  const unarchiveCampaign = trpc.are.campaigns.unarchive.useMutation({
    onSuccess: () => {
      toast.success("Campaign unarchived. Activate it when you are ready.");
      invalidateCampaignReads(utils);
    },
    onError: (e) => toast.error(e.message),
  });
  const cloneCampaign = trpc.are.campaigns.clone.useMutation({
    onSuccess: (r) => {
      toast.success(`"${r.name}" created as a draft. Nothing runs until you activate it.`);
      invalidateCampaignReads(utils);
      setLocation(`/are/campaigns/${r.id}`);
    },
    onError: (e) => toast.error(e.message),
  });
  const deleteCampaign = trpc.are.campaigns.delete.useMutation({
    onSuccess: (r) => {
      toast.success(`Campaign deleted. ${r.stepsStopped} unsent step${r.stepsStopped === 1 ? "" : "s"} stopped; ${r.peopleReleased} ${r.peopleReleased === 1 ? "person is" : "people are"} free to join another campaign.`);
      invalidateCampaignReads(utils);
      dropUnsaved();
      setLocation("/are/campaigns");
    },
    onError: (e) => toast.error(e.message),
  });

  const enrichBatch = trpc.are.prospects.enrichBatch.useMutation({
    onSuccess: (d) => {
      toast.success(`Enrichment started for ${d.started} prospects`);
      // Enriched rows move into "Approve all" and the stall panel too (A74).
      setTimeout(invalidateCampaign, 3000);
    },
    onError: (e) => toast.error(e.message),
  });

  // ── Push people who already exist in the CRM into this campaign ──────────
  const [addExistingOpen, setAddExistingOpen] = useState(false);
  const addExistingUsed = useRef(false);
  if (addExistingOpen) addExistingUsed.current = true;

  // ── CSV import (bring-your-own-list) ─────────────────────────────────────
  const [importOpen, setImportOpen] = useState(false);
  const [importParsed, setImportParsed] = useState<ImportRow[]>([]);
  const [importFileName, setImportFileName] = useState("");
  // The whole multi-chunk import, so a second click between chunks does nothing (A54, A74).
  const [importing, setImporting] = useState(false);
  /**
   * The whole file, in chunks of the server's 2,000-row limit, one after
   * another, with every count in the result (audit 2026-10-20, A54). Rows past
   * 2,000 were dropped without a word, and the toast named duplicates only,
   * not the rows skipped as empty or as already in another campaign.
   */
  const importRowsMut = trpc.are.prospects.importRows.useMutation({
    // runImport reports a failure, with how far the import got before it.
    onError: () => {},
  });
  const runImport = async () => {
    if (importing) return;
    setImporting(true);
    const totals = emptyImportTotals();
    try {
      for (let i = 0; i < importParsed.length; i += IMPORT_CHUNK) {
        addImportTotals(totals, await importRowsMut.mutateAsync({ campaignId, rows: importParsed.slice(i, i + IMPORT_CHUNK) }));
      }
      toast.success(importSummary(totals), { duration: 8000 });
      setImportOpen(false);
      setImportParsed([]);
      setImportFileName("");
    } catch (e) {
      toast.error(`${(e as Error).message}${totals.imported > 0 || totals.skippedDuplicates > 0 ? `. Before it stopped: ${importSummary(totals)}` : ""}`, { duration: 10000 });
    } finally {
      setImporting(false);
      invalidateCampaign();
    }
  };

  const scrape = trpc.are.scraper.run.useMutation({
    onSuccess: (d) => {
      toast.success(`Scraped ${d.prospectsAdded} prospects from ${d.source.replace(/_/g, " ")}`);
      invalidateCampaign();
      // The job it ran is the first row of "Recent scrape jobs" (A74).
      invalidateCampaignReads(utils);
    },
    onError: (e) => toast.error(e.message),
  });

  if (loadingCampaign) {
    return (
      <Shell title="Campaign">
        <div className="flex items-center gap-2 text-muted-foreground py-24 justify-center">
          <Loader2 className="size-5 animate-spin" /> Loading campaign…
        </div>
      </Shell>
    );
  }

  // Not found, or a load that failed: two different answers (audit
  // 2026-10-20, L4). A link to another workspace's campaign spun for 15 s.
  if (!campaign) {
    return (
      <Shell title="Campaign">
        {validId && campaignQ.error && !isNotFoundError(campaignQ.error)
          ? <QueryError what="this campaign" message={campaignQ.error.message} onRetry={() => campaignQ.refetch()} />
          : <NotFoundState what="campaign" backHref="/are/campaigns" backLabel="All campaigns" />}
      </Shell>
    );
  }

  const selectedProspect: any = prospects?.find((p) => p.id === selectedProspectId)
    ?? (selectedById.data ?? []).find((p) => p.id === selectedProspectId);
  const pendingEnrich = queueCounts?.pendingEnrich ?? 0;
  const awaitingApproval = queueCounts?.awaitingApproval ?? 0;
  const autoThreshold = thresholdDraft !== undefined ? thresholdDraft : (campaign?.autoApproveThreshold ?? null);
  const minConfidence = minConfDraft !== null ? minConfDraft : ((campaign as any)?.minConfidence ?? 40);
  const s2oActive = s2oEnabled !== null ? s2oEnabled : (campaign?.signalToOpportunityEnabled ?? false);
  const autonomyActive = autonomyDraft ?? (campaign?.autonomyMode ?? "batch_approval");
  const gapActive = gapDraft ?? ((campaign as { stepGapDays?: number } | undefined)?.stepGapDays ?? 7);
  // Going TO full autonomy from anything else needs the explicit acknowledgement.
  const needsFullAck = autonomyDraft === "full" && campaign?.autonomyMode !== "full" && !fullAck;
  // Mirrors the engine exactly (areEngine.runDiscovery): a stored list that
  // normalizes to empty means "run every default source", so that is what the
  // checkboxes must show — anything else would be a lying surface.

  const statusColor = campaign.status === "active" ? "#34D399" : campaign.status === "paused" ? "#F59E0B" : "#94A3B8";
  const autonomyColor =
    campaign.autonomyMode === "full" ? "border-emerald-500/30 text-emerald-700 dark:text-emerald-400 bg-emerald-500/10"
    : campaign.autonomyMode === "batch_approval" ? "border-blue-500/30 text-blue-700 dark:text-blue-400 bg-blue-500/10"
    : "border-amber-500/30 text-amber-700 dark:text-amber-400 bg-amber-500/10";

  return (
    <Shell title={campaign.name}>
      {/* ── Header ── */}
      <PageHeader
        title={campaign.name}
        pageKey="are-campaign-detail"
        description={
          campaign.description
            // Strip HTML tags + decode common entities so a description
            // saved from the rich-text wizard (e.g. "<p>Target COOs…</p>")
            // doesn't render as raw markup in the page header.
            ? campaign.description
                .replace(/<[^>]+>/g, " ")
                .replace(/&nbsp;/g, " ")
                .replace(/&amp;/g, "&")
                .replace(/&quot;/g, '"')
                .replace(/&#39;/g, "'")
                .replace(/\s+/g, " ")
                .trim() || undefined
            : undefined
        }
      
        icon={<Megaphone className="size-5" />}
      >
        <Link href="/are/campaigns">
          <Button variant="ghost" size="sm" className="gap-1.5 text-xs text-muted-foreground">
            <ArrowLeft className="size-3.5" /> All Campaigns
          </Button>
        </Link>
        {productNames.nameOf(campaign.productId) && (
          <Link href={`/products/${campaign.productId}`}>
            <Badge variant="outline" data-campaign-product className="text-[10px] px-2 py-0.5" title="What this campaign sells">{productNames.nameOf(campaign.productId)}</Badge>
          </Link>
        )}
        <Badge variant="outline" className={`text-[10px] px-2 py-0.5 border ${autonomyColor}`}>
          {areAutonomyLabel(campaign.autonomyMode)}
        </Badge>
        <Badge variant="outline" className="text-[10px] px-2 py-0.5 border-0"
          style={chipStyle(statusColor)}>
          {areStatusLabel(campaign.status)}
        </Badge>
        {/* Every prospect finished, nothing waiting: listed under Completed (@shared/areCampaignLabels). */}
        {campaign.status !== "completed" && areCampaignIsCompleted(campaign) && (
          <Badge variant="outline" data-campaign-completed className="text-[10px] px-2 py-0.5 border-0" style={chipStyle("#60A5FA")} title={ARE_COMPLETED_HINT}>
            Completed
          </Badge>
        )}
        {/* Sent today against the cap, and the send window (U11). */}
        {capAndWindow.data && (
          <span className="text-[11px] text-muted-foreground tabular-nums" title={`Steps sent today in ${capAndWindow.data.timezone}, against this campaign's daily cap`}>
            Sent today {capAndWindow.data.gates.cap.sentToday} / {capAndWindow.data.gates.cap.cap}
          </span>
        )}
        {capAndWindow.data && (
          <span className="text-[11px] text-muted-foreground" title={capAndWindow.data.timezone}>
            {/* On a phone this line starts a row of its own, where a dot divides nothing. */}
            <span aria-hidden className="hidden sm:inline">· </span>{capAndWindow.data.gates.paused.workspaceOutbound
              ? "Outbound paused"
              : `Window ${capAndWindow.data.sending.windowDescription} (${capAndWindow.data.sending.windowOpen ? "open now" : "closed now"})`}
          </span>
        )}
        {/* On a phone Clone, Archive and Delete fold into More; the status button stays (audit U8). */}
        <HeaderActions keep={0} label="More campaign actions" pinnedAt="start" pinned={campaign.status === "active" ? (
          <Button size="sm" variant="outline" className="gap-1.5 text-xs"
            onClick={() => campaignSwitch.pause(campaignId)}
            disabled={campaignSwitch.isPending}>
            {campaignSwitch.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <Pause className="size-3.5" />}
            Pause
          </Button>
        ) : campaign.archivedAt ? (
          <Button size="sm" variant="outline" className="gap-1.5 text-xs" disabled={unarchiveCampaign.isPending}
            onClick={() => unarchiveCampaign.mutate({ id: campaignId })}>
            <ArchiveRestore className="size-3.5" /> Unarchive
          </Button>
        ) : (
          <Button size="sm" className="gap-1.5 text-xs"
            onClick={() => campaignSwitch.start(campaign)}
            disabled={campaignSwitch.isPending}>
            {campaignSwitch.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <Play className="size-3.5" />}
            Activate
          </Button>
        )}>
        {/* Lifecycle (F15): clone as a draft, archive instead of delete, delete for admins. */}
        <Button size="sm" variant="ghost" className="gap-1.5 text-xs" disabled={cloneCampaign.isPending}
          title="Copy this campaign's setup into a new draft"
          onClick={() => cloneCampaign.mutate({ id: campaignId })}>
          <Copy className="size-3.5" /> Clone
        </Button>
        {!campaign.archivedAt && (
          <Button size="sm" variant="ghost" className="gap-1.5 text-xs text-muted-foreground" disabled={archiveCampaign.isPending}
            onClick={() => confirmAction({
              title: `Archive "${campaign.name}"?`,
              description: campaign.status === "active"
                ? "It is paused and leaves the campaign list: nothing more is sent from it. Its people, steps and replies are kept, and Unarchive brings it back."
                : "It leaves the campaign list. Its people, steps and replies are kept, and Unarchive brings it back.",
              confirmLabel: "Archive",
              destructive: false,
            }, () => archiveCampaign.mutate({ id: campaignId }))}>
            <Archive className="size-3.5" /> Archive
          </Button>
        )}
        {isAdmin && (
          <Button size="sm" variant="ghost" aria-label="Delete campaign" className="gap-1.5 text-xs text-destructive/70 hover:text-destructive" disabled={deleteCampaign.isPending}
            onClick={() => confirmAction({
              title: `Delete "${campaign.name}"?`,
              description: "The campaign is deleted and its unsent steps are stopped. The people still in it are taken out, so they can be added to another campaign; what was already sent to them stays in their history. This cannot be undone — Archive keeps everything instead.",
              confirmLabel: "Delete",
            }, () => deleteCampaign.mutate({ id: campaignId }))}>
            <Trash2 className="size-3.5" />
          </Button>
        )}
        </HeaderActions>
      </PageHeader>

      <div className="p-4 md:p-6 space-y-6 max-w-7xl mx-auto">
        {campaign.archivedAt && (
          <div role="status" className="rounded-lg border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-xs text-amber-800 dark:text-amber-300 flex flex-wrap items-center gap-2">
            <Archive className="size-3.5" />
            Archived {new Date(campaign.archivedAt).toLocaleDateString()}: it is out of the campaign list and cannot be activated. Its people, steps and replies are kept.
          </div>
        )}

        {/* ── Metrics row ── */}
        <div className="grid grid-cols-3 @2xl/page:grid-cols-4 @5xl/page:grid-cols-7 gap-3">
          <StatCard label="Discovered" value={campaign.prospectsDiscovered ?? 0} />
          <StatCard label="Enriched" value={campaign.prospectsEnriched ?? 0} />
          <StatCard label="Approved" value={campaign.prospectsApproved ?? 0} />
          <StatCard label="Enrolled" value={campaign.prospectsEnrolled ?? 0} />
          <StatCard label="Contacted" value={campaign.prospectsContacted ?? 0} />
          <StatCard label="Replied" value={campaign.prospectsReplied ?? 0} tone={(campaign.prospectsReplied ?? 0) > 0 ? "success" : undefined} />
          <StatCard label="Meetings" value={campaign.meetingsBooked ?? 0} tone={(campaign.meetingsBooked ?? 0) > 0 ? "success" : undefined} />
        </div>

        {/* ── Why isn't this campaign sending? (F11) ──
            Above the tabs, not inside one: "why is nothing happening" is the
            first question a stalled campaign raises, and the answer used to
            live in the Logs tab as prose an operator had to reconstruct. */}
        <CampaignStallPanel campaignId={campaignId} onJump={jumpTo} />

        {/* ── Tabs ── */}
        <Tabs value={tab} onValueChange={setTab}>
          {/* Eight tabs are wider than a phone: the strip scrolls, the page does not (A65). */}
          <TabsList id={CAMPAIGN_LISTS} className="bg-muted/50 border max-w-full overflow-x-auto justify-start scroll-mt-4">
            <TabsTrigger value="prospects" className="text-xs gap-1.5">
              <Users className="size-3.5" />
              Prospects
              {(queueCounts?.inQueue ?? 0) > 0 && (
                <span className="ml-1 text-[10px] bg-primary/20 text-foreground rounded-full px-1.5 py-0.5 font-medium">
                  {queueCounts?.inQueue.toLocaleString()}
                </span>
              )}
            </TabsTrigger>
            <TabsTrigger value="scraper" className="text-xs gap-1.5">
              <Search className="size-3.5" /> Scraper
            </TabsTrigger>
            <TabsTrigger value="sequences" className="text-xs gap-1.5">
              <ListOrdered className="size-3.5" /> Sequences
            </TabsTrigger>
            {/* Not "A/B Variants": nothing produces a variant B. Every prospect
                gets uniquely personalised copy, so there is no shared message to
                test — what this tab measures is per-step send performance. */}
            <TabsTrigger value="ab" className="text-xs gap-1.5">
              <Sparkles className="size-3.5" /> Step performance
              {(abVariants?.length ?? 0) > 0 && (
                <span className="ml-1 text-[10px] bg-primary/20 text-primary rounded-full px-1.5 py-0.5 font-medium">
                  {abVariants?.length}
                </span>
              )}
            </TabsTrigger>
            <TabsTrigger value="signals" className="text-xs gap-1.5">
              <Activity className="size-3.5" /> Signals
              {signalTotal > 0 && (
                <span className="ml-1 text-[10px] bg-primary/20 text-primary rounded-full px-1.5 py-0.5 font-medium">
                  {signalTotal}
                </span>
              )}
            </TabsTrigger>
            <TabsTrigger value="settings" className="text-xs gap-1.5">
              <Settings className="size-3.5" /> Settings
            </TabsTrigger>
            <TabsTrigger value="rejections" className="text-xs gap-1.5">
              <XCircle className="size-3.5" /> Rejections
              {/* Every rejected row, from the counts the page reads anyway (U24):
                  the tab's own query waits for the tab to open. */}
              {(queueCounts?.byStatus?.skipped ?? 0) > 0 && (
                <span className="ml-1 text-[10px] bg-destructive/15 text-red-800 dark:text-red-300 rounded-full px-1.5 py-0.5 font-medium">
                  {queueCounts!.byStatus.skipped.toLocaleString()}
                </span>
              )}
            </TabsTrigger>
            <TabsTrigger value="logs" className="text-xs gap-1.5">
              <ScrollText className="size-3.5" /> Logs
            </TabsTrigger>
          </TabsList>

          {/* ── Prospects tab ── */}
          <TabsContent value="prospects" className="mt-4">
            {/* Action bar */}
            <div className="flex items-center justify-between mb-3 flex-wrap gap-2">
              <div className="flex items-center gap-3 text-xs text-muted-foreground">
                {pendingEnrich > 0 && (
                  <span className="flex items-center gap-1">
                    <div className="size-1.5 rounded-full bg-amber-400" />
                    {pendingEnrich} pending enrichment
                  </span>
                )}
                {awaitingApproval > 0 && (
                  <span className="flex items-center gap-1">
                    <div className="size-1.5 rounded-full bg-emerald-400" />
                    {awaitingApproval} awaiting approval
                  </span>
                )}
                {stagedCount > 0 && (
                  <span
                    className="flex items-center gap-1"
                    title="Discovered without an email address. They stay out of the queue while the AI hunts one — admitted the moment an address is found, rejected if every source is exhausted. They count toward the campaign's target, which is why the queue can be full while this list is short."
                  >
                    <div className="size-1.5 rounded-full bg-sky-400" />
                    {stagedCount.toLocaleString()} staged, finding email
                  </span>
                )}
              </div>
              {/* Wraps on a phone: in one row Approve all sat 164px off it (2026-12-08). */}
              <div className="flex flex-wrap items-center gap-2" data-prospects-actions="">
                <Button
                  size="sm" variant="outline" className="gap-1.5 text-xs"
                  onClick={() => setAddExistingOpen(true)}
                >
                  <UserPlus className="size-3.5" />
                  Add existing
                </Button>
                <Button
                  size="sm" variant="outline" className="gap-1.5 text-xs"
                  onClick={() => { setImportParsed([]); setImportFileName(""); setImportOpen(true); }}
                >
                  <Upload className="size-3.5" />
                  Import CSV
                </Button>
                <Button
                  size="sm" variant="outline" className="gap-1.5 text-xs"
                  onClick={() => confirmAction({
                    title: `Enrich the next ${Math.min(20, pendingEnrich)} pending ${Math.min(20, pendingEnrich) === 1 ? "prospect" : "prospects"}?`,
                    count: { n: Math.min(20, pendingEnrich), one: "prospect" },
                    cost: { kind: "areEnrich", people: Math.min(20, pendingEnrich) },
                    confirmLabel: "Spend and enrich",
                    destructive: false,
                  }, () => enrichBatch.mutate({ campaignId, limit: Math.min(20, pendingEnrich) }))}
                  disabled={enrichBatch.isPending || pendingEnrich === 0}
                >
                  {enrichBatch.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <FlaskConical className="size-3.5" />}
                  Enrich Batch (20)
                </Button>
                {(approvable.data?.count ?? 0) > 0 && (
                  <ConfirmButton size="sm" variant="default" destructive={false} className="gap-1.5 text-xs" disabled={approveAllPending.isPending}
                    title={`Approve all ${approvable.data?.count} enriched ${approvable.data?.count === 1 ? "person" : "people"} in this campaign?`}
                    count={{ n: approvable.data?.count ?? 0, one: "person", many: "people" }}
                    description={campaign?.status === "active"
                      ? "Every enriched person still pending is approved — including the ones beyond the 100 rows shown. The engine writes their sequences and starts sending on the campaign's cadence within its daily cap."
                      : "Every enriched person still pending is approved — including the ones beyond the 100 rows shown. Nothing sends while the campaign is not active."}
                    confirmLabel="Approve all" onConfirm={() => approveAllPending.mutate({ campaignId })}>
                    {approveAllPending.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <CheckCircle2 className="size-3.5" />}
                    Approve all ({approvable.data?.count})
                  </ConfirmButton>
                )}
              </div>
            </div>

            {/* Which rows: a view, an enrichment state, a search — each
                counted by the server (tracker 12, 13; A45). The enrichment
                chips were a legend you could not click. */}
            <div className="flex flex-wrap items-center gap-2 mb-2">
              <div {...tablistProps("Show prospects")} className="flex flex-wrap gap-1">
                {PROSPECT_VIEW_KEYS.map((v) => (
                  <Button key={v} {...tabProps(!holdFilter && prospectView === v)} size="sm" variant={!holdFilter && prospectView === v ? "default" : "outline"} className="h-7 px-2 text-[11px]"
                    onClick={() => { setHoldFilter(false); setProspectView(v); }}>
                    {PROSPECT_VIEW_LABEL[v]} <span className="ml-1 font-normal tabular-nums">{(queueCounts?.byView?.[v] ?? 0).toLocaleString()}</span>
                  </Button>
                ))}
                {(holdFilter || (queueCounts?.addressOnHold ?? 0) > 0) && (
                  <Button {...tabProps(holdFilter)} size="sm" variant={holdFilter ? "default" : "outline"} className="h-7 px-2 text-[11px]"
                    title="Approved or in a sequence, and their address is not marked valid, so their email waits" onClick={() => setHoldFilter(true)}>
                    Address on hold <span className="ml-1 font-normal tabular-nums">{(queueCounts?.addressOnHold ?? 0).toLocaleString()}</span>
                  </Button>
                )}
              </div>
              <Input aria-label="Search prospects" value={prospectSearch} onChange={(e) => setProspectSearch(e.target.value)}
                placeholder="Search name, email, company, title…" className="h-8 text-xs flex-1 min-w-[180px] max-w-xs" />
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 mb-3 text-[11px] text-muted-foreground">
              {prospects && prospects.length > 0 && (
                <label className="flex items-center gap-1.5 cursor-pointer select-none">
                  <Checkbox
                    checked={selectedIds.size === prospects.length && prospects.length > 0}
                    onCheckedChange={toggleSelectAll}
                    className="size-3.5"
                  />
                  <span>All on this page</span>
                </label>
              )}
              <div role="group" aria-label="Enrichment" className="flex flex-wrap items-center gap-1">
                <span>Enrichment:</span>
                {ENRICHMENT_STATES.map((e) => (
                  <button key={e} type="button" aria-pressed={enrichFilter === e}
                    onClick={() => setEnrichFilter(enrichFilter === e ? null : e)}
                    className={`flex items-center gap-1 rounded-full border px-2 py-0.5 transition-colors ${enrichFilter === e ? "border-primary/50 bg-primary/10 text-foreground font-medium" : "border-border hover:border-primary/30"}`}>
                    <span className="size-2 rounded-full" style={{ backgroundColor: ENRICH_COLOR[e] }} />
                    {e} <span className="tabular-nums">{(queueCounts?.byEnrichment?.[e] ?? 0).toLocaleString()}</span>
                  </button>
                ))}
                {enrichFilter && (
                  <button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={() => setEnrichFilter(null)}>any</button>
                )}
              </div>
              <span className="ml-auto flex items-center gap-1"><Eye className="size-3" /> Click row to view dossier</span>
            </div>
            {prospectPages > 1 && (
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3 text-xs text-muted-foreground">
                <span>{(prospectPage - 1) * PROSPECT_PAGE + 1}–{(prospectPage - 1) * PROSPECT_PAGE + (prospects?.length ?? 0)} of {(queueCounts?.matching ?? 0).toLocaleString()}</span>
                <div className="flex items-center gap-1">
                  <Button size="sm" variant="outline" className="h-7" disabled={prospectPage <= 1} onClick={() => { setSelectedIds(new Set()); setProspectPage((p) => p - 1); }}>Previous</Button>
                  <span className="px-2">Page {prospectPage} of {prospectPages}</span>
                  <Button size="sm" variant="outline" className="h-7" disabled={prospectPage >= prospectPages} onClick={() => { setSelectedIds(new Set()); setProspectPage((p) => p + 1); }}>Next</Button>
                </div>
              </div>
            )}
            {/* Mass actions (shared bar; every action runs through are.prospects.bulk and is logged on the campaign + audit) */}
            <div className="mb-3">
              <AreBulkActionBar
                campaignId={campaignId}
                selection={{ selected: selectedIds, count: selectedIds.size, clear: () => setSelectedIds(new Set()) }}
                actions={PROSPECT_TAB_ACTIONS}
              />
            </div>

            {loadingProspects ? (
              <div className="flex items-center gap-2 text-muted-foreground py-12 justify-center">
                <Loader2 className="size-4 animate-spin" /> Loading prospects…
              </div>
            ) : !prospects || prospects.length === 0 ? (
              (queueCounts?.inQueue ?? 0) === 0 ? (
                <EmptyState
                  icon={Radar}
                  title="No prospects yet"
                  description="Use the Scraper tab to discover prospects from Google Business, LinkedIn, news, or the web."
                  action={<Button size="sm" variant="outline" onClick={() => setTab("scraper")}>Go to Scraper</Button>}
                />
              ) : (
                // The campaign has prospects; this filter has none of them.
                <EmptyState
                  icon={Search}
                  title={prospectSearchQ || enrichFilter ? "No prospects match" : holdFilter ? "No addresses on hold" : prospectView === "review" ? "Nothing waiting for review" : `No prospects under ${PROSPECT_VIEW_LABEL[prospectView]}`}
                  description={prospectSearchQ || enrichFilter
                    ? "Try a different search, or clear the enrichment filter."
                    : holdFilter ? "Everyone approved or in a sequence here has an address marked valid, or was let through by hand." : prospectView === "review" ? "Everyone here has been decided. Approved prospects are under Approved; rejected ones are on the Rejections tab." : "Pick another view above."}
                  action={<Button size="sm" variant="outline" onClick={() => { setProspectView("all"); setHoldFilter(false); setEnrichFilter(null); setProspectSearch(""); }}>Show all</Button>}
                />
              )
            ) : (
              <div className="space-y-2">
                {prospects.map((p) => (
                  <div key={p.id} className="flex items-center gap-2">
                    <Checkbox aria-label="Select prospect"
                      checked={selectedIds.has(p.id)}
                      onCheckedChange={() => toggleSelect(p.id)}
                      className="size-3.5 shrink-0"
                      onClick={(e) => e.stopPropagation()}
                    />
                    <div className="flex-1 min-w-0">
                      <ProspectRow
                        p={p}
                        campaignId={campaignId}
                        onSelect={(id) => { openDossier(id); setDossierTab("intel"); }}
                        selected={selectedProspectId === p.id}
                        onReject={setRejectTarget}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
            <RejectProspectDialog target={rejectTarget} presets={REJECT_TEMPLATES} onClose={() => setRejectTarget(null)} onChanged={invalidateCampaign} />
          </TabsContent>

          {/* ── Scraper tab ── */}
          <TabsContent value="scraper" className="mt-4">
            {/* F12: before offering to spend money on a source, say what each
                one is costing and returning. Above the launcher on purpose. */}
            <div className="mb-6"><CampaignSourceHealth campaignId={campaignId} /></div>
            <div className="max-w-2xl space-y-5">
              <p className="text-sm text-muted-foreground leading-relaxed">
                Discover new prospects from external sources. The AI extraction engine normalises all results into structured prospect records and scores them against the active ICP.
              </p>

              {/* Multi-source Discovery (one-click using campaign targeting) */}
              <CampaignDiscoveryLauncher campaignId={campaignId} campaign={campaign} />
            </div>
            {/* A scrape spends source credits and fills the review queue: a manager's (A36). */}
            {isManager ? (
            <div className="max-w-2xl space-y-5 mt-6">
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Single-source scrape</div>

              {/* Source selector */}
              <div>
                <div className="text-xs font-medium text-muted-foreground mb-2">Source</div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {(["google_business", "linkedin", "web", "news"] as const).map((s) => {
                    const Icon = SOURCE_ICON[s] ?? Globe;
                    const active = scrapeSource === s;
                    return (
                      <button
                        key={s}
                        onClick={() => setScrapeSource(s)}
                        className={`flex flex-col items-center gap-1.5 rounded-xl border p-3 text-xs transition-all ${
                          active
                            ? "border-primary/50 bg-primary/5 text-primary shadow-sm"
                            : "border-border bg-card text-muted-foreground hover:border-primary/20 hover:bg-muted/50"
                        }`}
                      >
                        <Icon className="size-5" />
                        <span className="font-medium">{SOURCE_LABEL[s]}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Query input */}
              <div>
                <div className="text-xs font-medium text-muted-foreground mb-2">Search Query</div>
                <div className="flex gap-2">
                  <input aria-label="Search query"
                    value={scrapeQuery}
                    onChange={(e) => setScrapeQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && scrapeQuery.trim()) {
                        scrape.mutate({ campaignId, source: scrapeSource, query: scrapeQuery, limit: 20 });
                      }
                    }}
                    placeholder={
                      scrapeSource === "google_business" ? "e.g. SaaS companies London"
                      : scrapeSource === "linkedin" ? "e.g. VP Sales fintech"
                      : scrapeSource === "news" ? "e.g. Series B funding 2024"
                      : "e.g. B2B software companies hiring"
                    }
                    className="flex-1 rounded-lg border bg-background text-sm px-3 py-2 placeholder:text-muted-foreground/50 focus:outline-none focus:ring-2 focus:ring-primary/30"
                  />
                  <Button
                    onClick={() => scrape.mutate({ campaignId, source: scrapeSource, query: scrapeQuery, limit: 20 })}
                    disabled={scrape.isPending || !scrapeQuery.trim()}
                    className="gap-1.5"
                  >
                    {scrape.isPending ? <Loader2 className="size-4 animate-spin" /> : <Search className="size-4" />}
                    {scrape.isPending ? "Scraping…" : "Scrape"}
                  </Button>
                </div>
              </div>

              {/* Source descriptions */}
              <Card className="bg-muted/30 border-dashed">
                <CardContent className="pt-4 pb-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs text-muted-foreground">
                    <div className="flex items-start gap-2">
                      <Globe className="size-3.5 mt-0.5 text-blue-500 shrink-0" />
                      <div><strong className="text-foreground">Google Business</strong> — Company listings with contact info, reviews, and location data.</div>
                    </div>
                    <div className="flex items-start gap-2">
                      <Linkedin className="size-3.5 mt-0.5 text-blue-600 shrink-0" />
                      <div><strong className="text-foreground">LinkedIn</strong> — People and company profiles via Unipile integration.</div>
                    </div>
                    <div className="flex items-start gap-2">
                      <Newspaper className="size-3.5 mt-0.5 text-amber-500 shrink-0" />
                      <div><strong className="text-foreground">News</strong> — Companies making relevant announcements (funding, hiring, launches).</div>
                    </div>
                    <div className="flex items-start gap-2">
                      <Globe className="size-3.5 mt-0.5 text-emerald-500 shrink-0" />
                      <div><strong className="text-foreground">Web</strong> — General directory and company listing pages.</div>
                    </div>
                  </div>
                </CardContent>
              </Card>
            </div>
            ) : (
              <p className="max-w-2xl mt-6 text-xs text-muted-foreground">A single-source scrape is run by a manager or admin.</p>
            )}

            {/* Recent scrape jobs */}
            <div className="mt-6">
              <div className="flex items-center gap-2 mb-3">
                <Clock className="size-4 text-muted-foreground" />
                <h3 className="text-sm font-semibold">Recent scrape jobs</h3>
                {scrapeJobs && scrapeJobs.length > 0 && (
                  <span className="text-xs text-muted-foreground">({scrapeJobs.length})</span>
                )}
              </div>
              {loadingScrapeJobs ? (
                <div className="flex items-center gap-2 text-muted-foreground py-8 justify-center text-sm">
                  <Loader2 className="size-4 animate-spin" /> Loading scrape jobs…
                </div>
              ) : !scrapeJobs || scrapeJobs.length === 0 ? (
                <EmptyState
                  icon={Search}
                  title="No scrape jobs yet"
                  description="Run a scrape above to discover prospects. Completed jobs and their result counts will appear here."
                />
              ) : (
                <div className="rounded-xl border divide-y">
                  {scrapeJobs.map((job) => {
                    const statusColor =
                      job.status === "complete" ? "text-emerald-700 dark:text-emerald-400"
                      : job.status === "failed" ? "text-destructive"
                      : job.status === "running" ? "text-blue-600 dark:text-blue-400"
                      : "text-muted-foreground";
                    const StatusIcon =
                      job.status === "complete" ? CheckCircle2
                      : job.status === "failed" ? XCircle
                      : job.status === "running" ? Loader2
                      : Clock;
                    return (
                      <div key={job.id} className="flex items-center gap-3 px-4 py-3">
                        <StatusIcon
                          className={`size-4 shrink-0 ${statusColor} ${job.status === "running" ? "animate-spin" : ""}`}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="text-sm font-medium truncate">{job.query}</div>
                          <div className="text-xs text-muted-foreground flex items-center gap-2 mt-0.5">
                            <span className="capitalize">{job.sourceType.replace(/_/g, " ")}</span>
                            <span>·</span>
                            <span className={statusColor}>{job.status}</span>
                            {job.errorMessage && (
                              <>
                                <span>·</span>
                                <span className="text-destructive truncate">{job.errorMessage}</span>
                              </>
                            )}
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <div className="text-sm font-semibold tabular-nums">{job.resultCount}</div>
                          <div className="text-[11px] text-muted-foreground">
                            {new Date(job.scrapedAt ?? job.createdAt).toLocaleDateString([], { ...clearYear(job.scrapedAt ?? job.createdAt), month: "short", day: "numeric" })}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </TabsContent>

          {/* ── Step performance tab (tab id stays "ab") ── */}
          <TabsContent value="ab" className="mt-4">
            {/* Loading is not "no step performance yet" (A74). */}
            {loadingAb ? (
              <div className="flex items-center gap-2 text-muted-foreground py-12 justify-center text-sm">
                <Loader2 className="size-4 animate-spin" /> Loading step performance…
              </div>
            ) : !abVariants || abVariants.length === 0 ? (
              <EmptyState
                icon={Sparkles}
                title="No step performance yet"
                description="Generate sequences for prospects, then dispatch them — each step's sends, opens, replies and meetings appear here."
              />
            ) : (
              <div className="space-y-4">
                {/* This used to claim "two variants per step: Variant A uses a
                    personalisation hook, Variant B uses a trigger event hook".
                    Nothing has ever produced a variant B, so the page described
                    an experiment that was not running — and a reader compares
                    the two labels it was promised. */}
                {stepFunnel && stepFunnel.nodes.length > 0 && (
                  <div className="space-y-1.5">
                    <Suspense fallback={<div className="h-72" />}>
                      <StepFunnelSankey funnel={stepFunnel} onSelectStep={(i) => void openStepPreview(i)} onSelectMembers={(sel) => { funnelSel.clear(); setFunnelList(sel); }} />
                    </Suspense>
                    {/* The chart follows per-prospect JOURNEYS; the table below
                        filters individual dispatch rows. The two cannot be
                        narrowed by the same control, so the one that ignores
                        the filter says so instead of looking like a roll-up of
                        whatever the table currently shows (2026-09-20). */}
                    {isFiltered(perf) && (
                      <div className="text-[11px] text-muted-foreground">
                        <span className="rounded-full border px-2 py-0.5">Whole campaign</span>{" "}
                        — the filters below narrow the dispatch rows, not these bands.
                      </div>
                    )}
                  </div>
                )}
                <p className="text-sm text-muted-foreground">
                  The engine writes uniquely personalised copy for every prospect, so every dispatch is its own message. Each row below is <strong>one message that was actually sent</strong> — who it went to, what it said, and whether that person opened or replied — grouped by step. The bands above cover <strong>every prospect in this campaign</strong>, filtered or not. Click a row to read the message and its stats.
                </p>
                {/* One table, a header row per step (2026-09-03: was a grid of
                    cards, three to a row — 80 dispatches meant 27 rows of
                    scrolling to compare two steps). The step header carries
                    the roll-up the cards' section title carried. */}
                {(() => {
                  const list = dispatches ?? [];
                  // Filter → sort → group. All three are pure functions in
                  // dispatchTableModel.ts (tested as functions); the sort applies
                  // within each step, so the step headers keep their meaning.
                  const shown = sortDispatches(filterDispatches(list, perf), perf.sort);
                  const bySteps = groupDispatchesByStep(shown);
                  const stepTotals = new Map<number, number>();
                  for (const d of list) stepTotals.set(d.stepIndex, (stepTotals.get(d.stepIndex) ?? 0) + 1);
                  const stepsPresent = Array.from(stepTotals.keys()).sort((a, b) => a - b);
                  const counts = outcomeCounts(list);
                  const filtered = isFiltered(perf);
                  const stepAgg = new Map((abVariants ?? []).map((v) => [v.stepIndex, v]));
                  const when = (d: Date | string | null | undefined) =>
                    d ? new Date(d).toLocaleString([], { ...clearYear(d), month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "—";
                  const outcome = (d: (typeof list)[number]) => {
                    const o = outcomeOf(d);
                    return o === "meeting" ? <Badge className="text-[10px] px-1.5 py-0 h-4 bg-emerald-600 text-white border-0">Meeting</Badge>
                      : o === "replied" ? <Badge className="text-[10px] px-1.5 py-0 h-4 bg-emerald-500/15 text-emerald-800 dark:text-emerald-400 border-emerald-500/30">Replied</Badge>
                        : o === "opened" ? <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-4 border-blue-500/30 text-blue-600 dark:text-blue-400">Opened</Badge>
                          : <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-4 text-muted-foreground">{OUTCOME_LABEL[o]}</Badge>;
                  };
                  // A column header is the sort button: click to sort by it,
                  // click again to flip. The active one shows its direction.
                  const SortHead = ({ k, label, className }: { k: DispatchSortKey; label: string; className?: string }) => {
                    const active = perf.sort.key === k;
                    return (
                      <TableHead className={className}>
                        <button
                          type="button"
                          onClick={() => setPerf((p) => ({ ...p, sort: nextSort(p.sort, k) }))}
                          className={`inline-flex items-center gap-1 -ml-1 rounded px-1 py-0.5 hover:bg-muted hover:text-foreground ${active ? "text-foreground font-semibold" : ""}`}
                          title={active ? `Sorted by ${label.toLowerCase()} — click to flip` : `Sort by ${label.toLowerCase()}`}
                          aria-sort={active ? (perf.sort.dir === "asc" ? "ascending" : "descending") : "none"}
                        >
                          {label}
                          {active ? (perf.sort.dir === "asc" ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />) : <ArrowUpDown className="size-3 opacity-40" />}
                        </button>
                      </TableHead>
                    );
                  };
                  const chip = (on: boolean) =>
                    `h-7 rounded-full border px-2.5 text-[11px] font-medium transition-colors ${on ? "border-primary bg-primary/10 text-primary" : "border-border text-muted-foreground hover:bg-muted hover:text-foreground"}`;
                  return (
                    <div className="space-y-2">
                      {/* Filter row: search, step, outcome chips, and a reset when anything is active. */}
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="flex h-8 min-w-[220px] items-center gap-2 rounded-md border border-border bg-background px-2.5">
                          <Search className="size-3.5 shrink-0 text-muted-foreground" />
                          <input
                            value={perf.query}
                            onChange={(e) => setPerf((p) => ({ ...p, query: e.target.value }))}
                            placeholder="Filter by prospect, company or subject"
                            aria-label="Filter dispatches"
                            className="min-w-0 flex-1 bg-transparent text-xs outline-none"
                          />
                          {perf.query && (
                            <button type="button" onClick={() => setPerf((p) => ({ ...p, query: "" }))} className="text-muted-foreground hover:text-foreground" aria-label="Clear search">
                              <X className="size-3.5" />
                            </button>
                          )}
                        </div>
                        <select
                          value={perf.step === null ? "all" : String(perf.step)}
                          onChange={(e) => setPerf((p) => ({ ...p, step: e.target.value === "all" ? null : Number(e.target.value) }))}
                          aria-label="Filter by step"
                          className="h-8 rounded-md border border-border bg-background px-2 text-xs"
                        >
                          <option value="all">All steps</option>
                          {stepsPresent.map((s) => (
                            <option key={s} value={String(s)}>Step {s + 1} ({stepTotals.get(s)})</option>
                          ))}
                        </select>
                        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Filter by outcome">
                          <button type="button" className={chip(perf.outcome === "all")} onClick={() => setPerf((p) => ({ ...p, outcome: "all" }))}>
                            All <span className="font-normal tabular-nums">{list.length}</span>
                          </button>
                          {OUTCOME_ORDER.filter((o) => counts[o] > 0).map((o) => (
                            <button key={o} type="button" className={chip(perf.outcome === o)} onClick={() => setPerf((p) => ({ ...p, outcome: p.outcome === o ? "all" : o }))}>
                              {OUTCOME_LABEL[o]} <span className="font-normal tabular-nums">{counts[o]}</span>
                            </button>
                          ))}
                        </div>
                        <div className="ml-auto flex items-center gap-2 text-[11px] text-muted-foreground tabular-nums">
                          {filtered ? <span>Showing {shown.length} of {list.length}</span> : <span>{list.length} dispatch{list.length === 1 ? "" : "es"}</span>}
                          {(filtered || perf.sort.key !== DEFAULT_DISPATCH_TABLE_STATE.sort.key || perf.sort.dir !== DEFAULT_DISPATCH_TABLE_STATE.sort.dir) && (
                            <Button size="sm" variant="ghost" className="h-7 px-2 text-[11px]" onClick={() => setPerf(DEFAULT_DISPATCH_TABLE_STATE)}>
                              <X className="size-3 mr-1" /> Reset
                            </Button>
                          )}
                        </div>
                      </div>
                    <div className="rounded-lg border border-border overflow-x-auto">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <SortHead k="prospect" label="Prospect" className="min-w-[180px]" />
                            <SortHead k="subject" label="Subject" className="min-w-[220px]" />
                            <SortHead k="sent" label="Sent" className="whitespace-nowrap" />
                            <SortHead k="opened" label="Opened" className="whitespace-nowrap" />
                            <SortHead k="outcome" label="Outcome" className="whitespace-nowrap" />
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {bySteps.length === 0 && (
                            <TableRow>
                              <TableCell colSpan={5} className="py-8 text-center text-[13px] text-muted-foreground">
                                No dispatches match these filters.{" "}
                                <button type="button" className="underline hover:text-foreground" onClick={() => setPerf(DEFAULT_DISPATCH_TABLE_STATE)}>Reset</button>
                              </TableCell>
                            </TableRow>
                          )}
                          {bySteps.map(([stepIndex, items]) => {
                            const agg = stepAgg.get(stepIndex);
                            const stepTotal = stepTotals.get(stepIndex) ?? items.length;
                            return [
                              <TableRow key={`h${stepIndex}`} className="bg-muted/40 hover:bg-muted/40">
                                <TableCell colSpan={5} className="py-1.5">
                                  <div className="flex items-baseline gap-3 flex-wrap">
                                    <span className="text-[13px] font-semibold">Step {stepIndex + 1}</span>
                                    <span className="text-xs text-muted-foreground tabular-nums">
                                      {items.length} dispatched{filtered && items.length !== stepTotal ? ` (of ${stepTotal})` : ""}
                                      {agg && agg.opensTracked ? <> · {agg.opens} opened ({agg.openRate.toFixed(0)}%)</> : null}
                                      {agg ? <> · {agg.replies} replied · {agg.meetings} meeting{agg.meetings === 1 ? "" : "s"}</> : null}
                                    </span>
                                    {agg && agg.sent > 0 && !agg.sampleSufficient && (
                                      <span className="text-[10px] text-amber-700 dark:text-amber-500">too few sends to judge the step yet</span>
                                    )}
                                  </div>
                                </TableCell>
                              </TableRow>,
                              ...items.map((d) => (
                                <TableRow
                                  key={d.executionId}
                                  className="cursor-pointer hover:bg-muted/50"
                                  role="button"
                                  tabIndex={0}
                                  title="Open this message and its stats"
                                  onClick={() => setPreviewExecId(d.executionId)}
                                  onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setPreviewExecId(d.executionId); } }}
                                >
                                  <TableCell className="py-2">
                                    <div className="text-xs font-semibold truncate max-w-[220px]">{d.prospectName}</div>
                                    <div className="text-[11px] text-muted-foreground truncate max-w-[220px]" title={[d.prospectTitle, d.companyName].filter(Boolean).join(" · ") || undefined}>
                                      {[d.prospectTitle, d.companyName].filter(Boolean).join(" · ") || "—"}
                                    </div>
                                  </TableCell>
                                  <TableCell className="py-2">
                                    <div className="text-xs font-medium truncate max-w-[360px]" title={d.subject ?? undefined}>{d.subject || "—"}</div>
                                    {d.bodyPreview && <div className="text-[11px] text-muted-foreground truncate max-w-[360px]" title={d.bodyPreview}>{d.bodyPreview}</div>}
                                  </TableCell>
                                  <TableCell className="py-2 text-[11px] text-muted-foreground whitespace-nowrap tabular-nums">{when(d.sentAt)}</TableCell>
                                  <TableCell className="py-2 text-[11px] text-muted-foreground whitespace-nowrap tabular-nums">
                                    {d.opened && d.openedAt ? when(d.openedAt) : d.opensTracked ? "—" : <span title="This send carries no tracking pixel">not tracked</span>}
                                  </TableCell>
                                  <TableCell className="py-2">{outcome(d)}</TableCell>
                                </TableRow>
                              )),
                            ];
                          })}
                        </TableBody>
                      </Table>
                    </div>
                    </div>
                  );
                })()}
              </div>
            )}
          </TabsContent>

          {/* ── Signal Feed tab ── */}
          <TabsContent value="signals" className="mt-4 space-y-3">
            {/* Who / what filters. Both are server-side (see the query). */}
            <div className="flex flex-wrap items-center gap-2">
              <SignalTypeChip
                label="All signals"
                count={signalTotal}
                active={signalType === "all"}
                onClick={() => setSignalType("all")}
              />
              {(signalCounts ?? [])
                .slice()
                .sort((a, b) => b.count - a.count)
                .map((c) => (
                  <SignalTypeChip
                    key={c.signalType}
                    label={signalMeta(c.signalType).label}
                    count={c.count}
                    active={signalType === c.signalType}
                    onClick={() => setSignalType(signalType === c.signalType ? "all" : c.signalType)}
                  />
                ))}
              <div className="flex-1 min-w-[160px]" />
              <div className="relative w-full sm:w-64">
                <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
                <Input aria-label="Find a person, company or email"
                  value={signalSearch}
                  onChange={(e) => setSignalSearch(e.target.value)}
                  placeholder="Find a person, company or email…"
                  className="h-8 pl-8 text-xs"
                />
              </div>
            </div>

            {loadingSignals ? (
              <div className="space-y-2">
                {Array.from({ length: 4 }).map((_, i) => (
                  <div key={i} className="h-20 rounded-xl bg-muted/50 animate-pulse" />
                ))}
              </div>
            ) : !signals || signals.length === 0 ? (
              <EmptyState
                icon={Activity}
                title={signalType === "all" && !signalSearchDebounced ? "No signals yet" : "No signals match that filter"}
                description={
                  signalType === "all" && !signalSearchDebounced
                    ? "Signals appear here as prospects open, click, reply, or book a meeting — each one showing who it was, what they did, and when."
                    : "Clear the filter or search for a different person to see the rest of the feed."
                }
              />
            ) : (
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <label className="flex items-center gap-2 text-[11px] text-muted-foreground cursor-pointer select-none">
                    <Checkbox checked={sigSel.allSelected} onCheckedChange={sigSel.toggleAll} aria-label="Select all people shown" />
                    Select all {signalPersonIds.length} {signalPersonIds.length === 1 ? "person" : "people"}
                  </label>
                </div>
                <AreBulkActionBar campaignId={campaignId} selection={sigSel} actions={SIGNAL_TAB_ACTIONS} />
                {signals.map((s) => (
                  <SignalRow key={s.id} s={s} onOpen={(id) => setPreviewExecId(id)} selected={sigSel.isSelected(s.prospectQueueId)} onToggleSelect={() => sigSel.toggle(s.prospectQueueId)} />
                ))}
                {signals.length >= 200 && (
                  <p className="text-[11px] text-muted-foreground px-1">
                    Showing the 200 most recent of {signalTotal.toLocaleString()} signals. Filter by type or search for a
                    person to reach older ones.
                  </p>
                )}
              </div>
            )}
           </TabsContent>

          {/* ── Settings tab ── */}
          {/* Kept mounted once opened (U11), so a card's unsaved draft survives a
              look at another tab; hidden while another tab is showing. */}
          <TabsContent value="settings" className="mt-4 data-[state=inactive]:hidden" forceMount={opened("settings") ? true : undefined}>
            <settingsDrafts.Provider>
            <div className="max-w-xl space-y-6">
              <p className="text-sm text-muted-foreground leading-relaxed">
                Everything about this campaign, in one place. Edit any card and save them all with the one Save at the bottom; changes take effect on the engine's next run.
              </p>

              {/* Basics (U11): name, daily cap, target, channels, goal, template. */}
              <CampaignBasicsCard campaign={campaign} draft={basicsDraft} onChange={setBasicsDraft} cap={capCtx.data} />

              {/* What it sells (2027-01-01): whose customers it looks for and what its emails are about. */}
              <CampaignProductCard campaign={campaign} />

              {/* Autonomy (0169 settings) */}
              <Card className="bg-card border">
                <CardHeader className="pb-2 pt-4 px-4">
                  <CardTitle className="text-sm flex items-center gap-2">
                    <Bot className="size-4 text-emerald-500" />
                    Autonomy
                  </CardTitle>
                </CardHeader>
                <CardContent className="px-4 pb-4 space-y-3">
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    Who is in the loop between "prospect found" and "email sent". Takes effect on the next engine tick; prospects already enrolled keep sending either way.
                  </p>
                  <div className="space-y-2">
                    {([
                      { v: "full", title: "Fully autonomous", body: "With an auto-approve threshold set, prospects at or above it are approved, sequenced, enrolled and sent with nobody reviewing, and prospects below it are rejected. With no threshold, nothing is approved automatically." },
                      { v: "batch_approval", title: "Batch approval", body: "The engine screens out obvious misses; you approve the rest in batches before anything is sequenced or sent." },
                    ] as const).map((o) => (
                      <button
                        key={o.v} type="button"
                        onClick={() => { setAutonomyDraft(o.v); if (o.v !== "full") setFullAck(false); }}
                        className={`w-full text-left rounded-md border px-3 py-2 transition-colors ${autonomyActive === o.v ? "border-emerald-500/50 bg-emerald-500/5" : "border-border hover:bg-muted/40"}`}
                      >
                        <div className="flex items-center gap-2">
                          <span className={`size-2 rounded-full ${autonomyActive === o.v ? "bg-emerald-500" : "bg-muted-foreground/30"}`} />
                          <span className="text-xs font-medium">{o.title}</span>
                          {campaign?.autonomyMode === o.v && <span className="text-[10px] text-muted-foreground">· current</span>}
                        </div>
                        <p className="text-[11px] text-muted-foreground mt-1 leading-relaxed">{o.body}</p>
                      </button>
                    ))}
                  </div>
                  {autonomyDraft === "full" && campaign?.autonomyMode !== "full" && (
                    <label className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-[11px] leading-relaxed cursor-pointer">
                      <input type="checkbox" className="mt-0.5" checked={fullAck} onChange={(e) => setFullAck(e.target.checked)} />
                      <span>I understand that with <strong>Fully autonomous</strong> this campaign will approve and email prospects on its own, up to {campaign?.dailySendCap ?? 50}/day, with no human review between discovery and send. The auto-approve threshold is the only gate: {approveThresholdSummary(autoThreshold)}.</span>
                    </label>
                  )}
                </CardContent>
              </Card>

              {/* Copy mode (phase 6): the difference between the two old engines,
                  now a setting on the one that survived. */}
              <Card className="bg-card border">
                <CardHeader className="pb-2 pt-4 px-4">
                  <CardTitle className="text-sm flex items-center gap-2">
                    <Bot className="size-4 text-emerald-500" />
                    Copy
                  </CardTitle>
                </CardHeader>
                <CardContent className="px-4 pb-4 space-y-3">
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    Who writes the emails. Takes effect for prospects sequenced after you save; prospects already sequenced keep their steps.
                  </p>
                  <div className="space-y-2">
                    {([
                      { v: "per_person", title: "Per-person AI copy", body: "The engine researches each prospect and writes every email for them — different words for every person." },
                      { v: "fixed", title: "Fixed template", body: "You write one message per step and everyone gets the same steps, with merge tags ({{firstName}}, {{company}}) filled in at send time — the old Sequences model." },
                    ] as const).map((o) => (
                      <button key={o.v} type="button" onClick={() => setCopyDraft(o.v)}
                        className={`w-full text-left rounded-md border px-3 py-2 transition-colors ${copyActive === o.v ? "border-emerald-500/50 bg-emerald-500/5" : "border-border hover:bg-muted/40"}`}>
                        <div className="flex items-center gap-2">
                          <span className={`size-2 rounded-full ${copyActive === o.v ? "bg-emerald-500" : "bg-muted-foreground/30"}`} />
                          <span className="text-xs font-medium">{o.title}</span>
                          {((campaign as any)?.copyMode ?? "per_person") === o.v && <span className="text-[10px] text-muted-foreground">· current</span>}
                        </div>
                        <p className="text-[11px] text-muted-foreground mt-1 leading-relaxed">{o.body}</p>
                      </button>
                    ))}
                  </div>
                  {copyActive === "fixed" && (
                    <div className="space-y-2">
                      {/* The engine spaces steps by the cadence below, so the
                          day is shown, not typed (A47). */}
                      <p className="text-[11px] text-muted-foreground">
                        Steps go out {gapActive} day{gapActive === 1 ? "" : "s"} apart, counted from each prospect's first send — set the gap under Step cadence.
                      </p>
                      {usableFixedSteps(fixedSteps) === 0 && (
                        <p className="text-[11px] text-amber-700 dark:text-amber-300">{EMPTY_FIXED_COPY} Add one before saving.</p>
                      )}
                      {fixedSteps.map((s, i) => (
                        <div key={i} className="rounded-md border border-border p-3 space-y-2">
                          <div className="flex items-center gap-2">
                            <span className="text-[11px] font-medium">Step {i + 1}</span>
                            <span className="text-[11px] text-muted-foreground">· day {fixedStepDay(i, gapActive)}</span>
                            <div className="flex-1" />
                            <Button size="sm" variant="ghost" className="h-7 text-[11px] text-destructive" onClick={() => removeFixedStep(i)}>Remove</Button>
                          </div>
                          <Input aria-label={`Step ${i + 1} subject`} value={s.subject} placeholder="Subject — merge tags like {{firstName}} work here" onChange={(e) => setFixedStep(i, { subject: e.target.value })} className="h-8 text-xs" />
                          <Textarea aria-label={`Step ${i + 1} body`} value={s.body} placeholder="Body" rows={4} onChange={(e) => setFixedStep(i, { body: e.target.value })} className="text-xs" />
                        </div>
                      ))}
                      <Button size="sm" variant="outline" className="h-7 text-[11px]" onClick={addFixedStep}>+ Add step</Button>
                    </div>
                  )}
                  <Button size="sm" className="h-7 text-[11px]"
                    disabled={saveCopy.isPending || (copyDraft === null && fixedDraft === null) || (copyActive === "fixed" && usableFixedSteps(fixedSteps) === 0)}
                    onClick={() => saveCopy.mutate({
                      id: campaign!.id,
                      copyMode: copyActive,
                      fixedSteps: copyActive === "fixed" ? fixedSteps.map((s, i) => ({ ...s, stepIndex: i, day: fixedStepDay(i, gapActive) })) : undefined,
                    })}>
                    {saveCopy.isPending ? "Saving…" : "Save copy settings"}
                  </Button>
                </CardContent>
              </Card>

              {/* Step cadence (0169) */}
              <Card className="bg-card border">
                <CardHeader className="pb-2 pt-4 px-4">
                  <CardTitle className="text-sm flex items-center gap-2">
                    <CalendarClock className="size-4 text-emerald-500" />
                    Step cadence
                  </CardTitle>
                </CardHeader>
                <CardContent className="px-4 pb-4 space-y-3">
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    Days between consecutive steps of a prospect's sequence. New enrolments use it automatically (step k is due first-send + k × gap). Prospects already mid-sequence keep their current dates until you re-space them below.
                  </p>
                  <div className="flex items-center gap-3">
                    <span className="text-xs font-medium">Days between steps</span>
                    <input aria-label="Days between steps"
                      type="number" min={1} max={30} step={1}
                      value={gapActive}
                      onChange={(e) => setGapDraft(Math.max(1, Math.min(30, Number(e.target.value) || 1)))}
                      className="h-7 w-20 rounded-md border border-border bg-background px-2 text-xs tabular-nums"
                    />
                    <span className="text-[11px] text-muted-foreground">default 7 · a 7-step sequence spans {6 * gapActive} days</span>
                  </div>
                  <div className="rounded-md border border-border/70 px-3 py-2 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] text-muted-foreground">Move prospects already mid-sequence onto the {gapActive}-day grid (anchored on each one's first send; sent steps never move).</span>
                      <Button size="sm" variant="outline" className="h-7 text-[11px] shrink-0" disabled={respace.isPending}
                        onClick={() => respace.mutate({ id: campaignId, gapDays: gapActive })}>
                        {respace.isPending && !respacePlan?.applied ? <Loader2 className="size-3.5 animate-spin" /> : null} Preview re-space
                      </Button>
                    </div>
                    {respacePlan && !respacePlan.applied && (
                      <div className="text-[11px] leading-relaxed">
                        {respacePlan.rowsMoved === 0 ? (
                          <span className="text-muted-foreground">Everything pending is already on the {respacePlan.gapDays}-day grid ({respacePlan.prospectsInFlight} prospect{respacePlan.prospectsInFlight === 1 ? "" : "s"} in flight).</span>
                        ) : (
                          <>
                            <p><strong>{respacePlan.rowsMoved}</strong> pending step{respacePlan.rowsMoved === 1 ? "" : "s"} across <strong>{respacePlan.prospectsTouched}</strong> of {respacePlan.prospectsInFlight} in-flight prospect{respacePlan.prospectsInFlight === 1 ? "" : "s"} would move — currently {respacePlan.before ? `${new Date(respacePlan.before.earliest).toLocaleDateString()} → ${new Date(respacePlan.before.latest).toLocaleDateString()}` : ""}, after {respacePlan.after ? `${new Date(respacePlan.after.earliest).toLocaleDateString()} → ${new Date(respacePlan.after.latest).toLocaleDateString()}` : ""}.</p>
                            <Button size="sm" className="h-7 text-[11px] mt-2" disabled={respace.isPending}
                              onClick={() => respace.mutate({ id: campaignId, gapDays: respacePlan.gapDays, apply: true })}>
                              {respace.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <CheckCircle2 className="size-3.5" />} Apply re-space
                            </Button>
                          </>
                        )}
                      </div>
                    )}
                    {respacePlan?.applied && (
                      <p className="text-[11px] text-emerald-700 dark:text-emerald-400">Re-spaced {respacePlan.rowsMoved} step{respacePlan.rowsMoved === 1 ? "" : "s"} across {respacePlan.prospectsTouched} prospect{respacePlan.prospectsTouched === 1 ? "" : "s"} onto the {respacePlan.gapDays}-day cadence.</p>
                    )}
                  </div>
                </CardContent>
              </Card>

              {/* Auto-approve threshold. Only Full Auto has one (A16): the
                  engine ignores it in Batch approval, so it is not offered. */}
              {autonomyActive === "full" && (
              <Card className="bg-card border">
                <CardHeader className="pb-2 pt-4 px-4">
                  <CardTitle className="text-sm flex items-center gap-2">
                    <CheckCircle2 className="size-4 text-emerald-500" />
                    Auto-Approve Threshold
                  </CardTitle>
                </CardHeader>
                <CardContent className="px-4 pb-4 space-y-4">
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    {APPROVE_THRESHOLD_EXPLAINER}
                  </p>
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium">Threshold</span>
                      <div className="flex items-center gap-2">
                        {autoThreshold !== null ? (
                          <span className="text-sm font-bold tabular-nums" style={{ color: chipText(autoThreshold >= 70 ? "#34D399" : autoThreshold >= 40 ? "#F59E0B" : "#F87171") }}>
                            {autoThreshold}
                          </span>
                        ) : (
                          <span className="text-xs text-muted-foreground">Off</span>
                        )}
                        <Button
                          size="sm" variant="outline" className="h-6 px-2 text-[10px]"
                          onClick={() => setThresholdDraft(autoThreshold === null ? APPROVE_THRESHOLD_START : null)}
                        >
                          {autoThreshold === null ? "Enable" : "Disable"}
                        </Button>
                      </div>
                    </div>
                    {autoThreshold !== null && (
                      <div className="space-y-2">
                        <input aria-label="Auto-approve threshold"
                          type="range" min={0} max={100} step={5}
                          value={autoThreshold}
                          onChange={(e) => setThresholdDraft(parseInt(e.target.value))}
                          className="w-full accent-emerald-500"
                        />
                        <div className="flex justify-between text-[10px] text-muted-foreground">
                          <span>0 — approve all</span>
                          <span>50 — moderate</span>
                          <span>100 — perfect match only</span>
                        </div>
                        <div className="flex items-center gap-2 p-2 rounded-lg bg-muted/50 text-xs">
                          <div className="size-2 rounded-full shrink-0" style={{ backgroundColor: autoThreshold >= 70 ? "#34D399" : autoThreshold >= 40 ? "#F59E0B" : "#F87171" }} />
                          <span>{approveThresholdSummary(autoThreshold)}.</span>
                        </div>
                      </div>
                    )}
                  </div>
                </CardContent>
              </Card>
              )}

              {/* Enrichment score gate (minConfidence) */}
              <Card className="bg-card border">
                <CardHeader className="pb-2 pt-4 px-4">
                  <CardTitle className="text-sm flex items-center gap-2">
                    <Bot className="size-4 text-sky-500" />
                    Enrichment fit gate
                  </CardTitle>
                </CardHeader>
                <CardContent className="px-4 pb-4 space-y-3">
                  {/* What the engine does with a lower score (A14): it rejects
                      them on its next run, it does not keep them waiting. */}
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    Only prospects whose ICP-match score reaches this are enriched. Discovered prospects scoring below it are
                    rejected on the engine's next run (within a few minutes) and listed on the Rejections tab with the reason;
                    a prospect not scored yet is kept. Raising it rejects everyone already waiting below the new number.
                  </p>
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium">Minimum ICP score to enrich</span>
                    <span className="text-sm font-bold tabular-nums" style={{ color: chipText(minConfidence >= 70 ? "#34D399" : minConfidence >= 40 ? "#F59E0B" : "#F87171") }}>
                      {minConfidence}
                    </span>
                  </div>
                  <input aria-label="Minimum confidence"
                    type="range" min={0} max={100} step={5}
                    value={minConfidence}
                    onChange={(e) => setMinConfDraft(parseInt(e.target.value))}
                    className="w-full accent-sky-500"
                  />
                  <div className="flex justify-between text-[10px] text-muted-foreground">
                    <span>0 — enrich everything</span>
                    <span>40 — default</span>
                    <span>100 — only perfect fit</span>
                  </div>
                  {minConfDraft !== null && fitGatePreview.data && (
                    <p className={`text-[11px] ${fitGatePreview.data.wouldReject > 0 ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground"}`}>
                      {fitGatePreview.data.wouldReject > 0
                        ? `Saving ${minConfDraft} rejects ${fitGatePreview.data.wouldReject} prospect${fitGatePreview.data.wouldReject === 1 ? "" : "s"} now waiting below it.`
                        : `Saving ${minConfDraft} rejects nobody waiting now.`}
                    </p>
                  )}
                </CardContent>
              </Card>

              {/* Signal → Opportunity */}
              <Card className="bg-card border">
                <CardHeader className="pb-2 pt-4 px-4">
                  <CardTitle className="text-sm flex items-center gap-2">
                    <Bot className="size-4 text-violet-500" />
                    Signal → Opportunity Automation
                  </CardTitle>
                </CardHeader>
                <CardContent className="px-4 pb-4 space-y-4">
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    A booked meeting always adds the person to your CRM as a contact, with their company. With this on, a discovery-stage opportunity is opened too, pre-filled from their intelligence dossier. The campaign's owner is notified in the Inbox either way.
                  </p>
                  <div className="flex items-center justify-between p-3 rounded-xl border bg-muted/30">
                    <div className="space-y-0.5">
                      <div className="text-xs font-medium">Auto-create opportunity on meeting booked</div>
                      <div className="text-[11px] text-muted-foreground">Opens an opportunity in the pipeline as well as adding the contact and company</div>
                    </div>
                    <button aria-label="Auto-create opportunity on meeting booked"
                      onClick={() => setS2oEnabled(!s2oActive)}
                      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
                        s2oActive ? "bg-violet-500" : "bg-muted"
                      }`}
                      role="switch"
                      aria-checked={s2oActive}
                    >
                      <span className={`pointer-events-none inline-block h-4 w-4 rounded-full bg-white shadow-sm transition-transform ${
                        s2oActive ? "translate-x-4" : "translate-x-0"
                      }`} />
                    </button>
                  </div>
                  {s2oActive && (
                    <div className="flex items-start gap-2 p-2.5 rounded-lg border border-violet-500/20 bg-violet-500/5 text-xs">
                      <Zap className="size-3.5 text-violet-500 mt-0.5 shrink-0" />
                      <span className="text-violet-700 dark:text-violet-300">
                        Active: the next meeting a prospect books will create a discovery-stage deal in the pipeline.
                      </span>
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* Targeting: who discovery looks for */}
              {campaign && <CampaignTargetingCard campaign={campaign} />}

              {/* Prospect sources */}
              <CampaignSourcesCard stored={(campaign as any)?.prospectSources} draft={sourcesDraft} onChange={setSourcesDraft} />

              {/* Research and the email prompts (U11): from the Sequences tab, so every setting is here. */}
              <Card className="bg-card border">
                <CardHeader className="pb-2 pt-4 px-4">
                  <CardTitle className="text-sm flex items-center gap-2">
                    <Sparkles className="size-4 text-sky-500" />
                    Research for this campaign
                  </CardTitle>
                </CardHeader>
                <CardContent className="px-4 pb-4">
                  <CampaignResearchCard campaignId={campaignId} campaign={campaign} />
                </CardContent>
              </Card>
              <SequencePromptCard campaignId={campaignId} campaign={campaign} />

              {/* The one Save (U11): every card's changes, counted and named, saved together. */}
              {unsavedCount > 0 && (
                <div role="region" aria-label="Unsaved settings" className="sticky bottom-3 z-10 rounded-xl border bg-background/95 backdrop-blur px-3 py-2.5 shadow-md flex flex-wrap items-center gap-3">
                  <span className="text-xs">
                    <strong className="tabular-nums">{unsavedCount}</strong> unsaved change{unsavedCount === 1 ? "" : "s"}
                    <span className="text-muted-foreground"> · {unsaved.map((u) => u.label).join(", ")}</span>
                  </span>
                  <div className="flex-1" />
                  <Button
                    variant="ghost" size="sm" className="text-xs text-muted-foreground"
                    disabled={savingAll}
                    onClick={discardAllSettings}
                  >
                    Discard
                  </Button>
                  <Button
                    onClick={() => {
                      const save = () => void saveAllSettings();
                      // A higher fit gate rejects on the next tick (A14): say how many first.
                      const n = minConfDraft !== null ? fitGatePreview.data?.wouldReject ?? 0 : 0;
                      if (n > 0) {
                        confirmAction({
                          title: `Reject ${n} prospect${n === 1 ? "" : "s"}?`,
                          description: `A minimum ICP score of ${minConfDraft} rejects the ${n} prospect${n === 1 ? "" : "s"} now waiting below it on the engine's next run, within a few minutes. They are listed on the Rejections tab and can be restored there.`,
                          confirmLabel: "Save and reject",
                        }, save);
                      } else save();
                    }}
                    disabled={savingAll || updateCampaign.isPending || needsFullAck || !!basicsProblem(basicsDraft) || (copyDirty && copyActive === "fixed" && usableFixedSteps(fixedSteps) === 0)}
                    title={needsFullAck ? "Tick the acknowledgement above to switch to fully autonomous" : undefined}
                    className="gap-1.5"
                    size="sm"
                  >
                    {savingAll ? <Loader2 className="size-3.5 animate-spin" /> : <CheckCircle2 className="size-3.5" />}
                    Save all changes
                  </Button>
                </div>
              )}
            </div>
            </settingsDrafts.Provider>
          </TabsContent>
          {/* -- Rejections audit trail tab -- */}
          <TabsContent value="rejections" className="mt-4">
            {/* Loading and a failed read are not "no rejections" (A74). */}
            {rejectionQ.isLoading ? (
              <div className="flex items-center gap-2 text-muted-foreground py-12 justify-center text-sm">
                <Loader2 className="size-4 animate-spin" /> Loading rejections…
              </div>
            ) : rejectionQ.error && !rejectionStats ? (
              <QueryError compact what="the rejections" message={rejectionQ.error.message} onRetry={() => rejectionQ.refetch()} />
            ) : (rejectionStats?.total ?? 0) === 0 ? (
              <EmptyState
                icon={XCircle}
                title="No rejections yet"
                description="Prospects you reject will appear here with their reasons and timestamps."
              />
            ) : (
              <div className="space-y-2">
                {/* ── Who or what rejected them (F19): one chip per kind, each a filter ── */}
                {(rejectionStats?.byKind?.length ?? 0) > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 mb-2" role="group" aria-label="Filter by who or what rejected them">
                    <span className="text-[11px] text-muted-foreground mr-1">Rejected by:</span>
                    {(rejectionStats?.byKind ?? []).map((k: { kind: RejectionKind; label: string; count: number }) => {
                      const isActive = kindFilter === k.kind;
                      return (
                        <button
                          key={k.kind}
                          type="button"
                          aria-pressed={isActive}
                          className={`rounded-full border px-2 py-0.5 text-[11px] transition-colors ${isActive ? "border-destructive/50 bg-destructive/10 text-destructive" : "hover:bg-muted/60 text-muted-foreground"}`}
                          onClick={() => setKindFilter(isActive ? null : k.kind)}
                        >
                          {k.label} <span className="tabular-nums">{k.count}</span>
                        </button>
                      );
                    })}
                    {kindFilter && (
                      <button type="button" className="text-[10px] text-destructive hover:underline flex items-center gap-0.5" onClick={() => setKindFilter(null)}>
                        <X className="size-2.5" /> All kinds
                      </button>
                    )}
                  </div>
                )}
                {/* ── Rejection reason bar chart ── */}
                {(rejectionStats?.byReason?.length ?? 0) > 0 && (
                  <div className="rounded-xl border bg-card px-4 py-3 mb-3">
                    <div className="flex items-center gap-2 mb-3">
                      <BarChart2 className="size-3.5 text-muted-foreground" />
                      <span className="text-xs font-medium text-muted-foreground">Top Rejection Reasons</span>
                      <span className="text-[10px] text-muted-foreground ml-auto">Click a bar to filter</span>
                      {reasonFilter && (
                        <button
                          type="button"
                          className="text-[10px] text-destructive hover:underline flex items-center gap-0.5"
                          onClick={() => setReasonFilter(null)}
                        >
                          <X className="size-2.5" /> Clear filter
                        </button>
                      )}
                    </div>
                    <div className="space-y-2">
                      {(rejectionStats?.byReason ?? []).slice(0, 5).map((r: { reason: string; count: number }) => {
                        const maxCount = rejectionStats!.byReason[0].count;
                        const pct = Math.round((r.count / maxCount) * 100);
                        const isActive = reasonFilter === r.reason;
                        return (
                          <button
                            key={r.reason}
                            type="button"
                            className={`flex items-center gap-2 w-full rounded-lg px-1 py-0.5 transition-colors ${
                              isActive
                                ? "bg-destructive/10 ring-1 ring-destructive/30"
                                : "hover:bg-muted/60"
                            }`}
                            onClick={() => setReasonFilter(isActive ? null : r.reason)}
                            title={isActive ? "Click to clear filter" : `Filter by: ${r.reason}`}
                          >
                            <span className="text-[11px] text-muted-foreground truncate w-40 shrink-0 text-left" title={r.reason}>{r.reason}</span>
                            <div className="flex-1 h-2 rounded-full bg-muted overflow-hidden">
                              <div
                                className={`h-full rounded-full transition-all duration-500 ${
                                  isActive ? "bg-destructive" : "bg-destructive/60"
                                }`}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                            <span className="text-[11px] tabular-nums text-muted-foreground w-6 text-right shrink-0">{r.count}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
                {/* ── Progress bar during re-evaluation ── */}
                {reEvalProgress && (
                  <div className="rounded-xl border bg-violet-500/5 border-violet-500/20 px-4 py-3 mb-3">
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-xs text-violet-600 dark:text-violet-400 font-medium flex items-center gap-1.5">
                        <Loader2 className="size-3 animate-spin" />
                        Re-evaluating prospects…
                      </span>
                      <span className="text-[11px] text-muted-foreground tabular-nums">
                        {reEvalProgress.done} / {reEvalProgress.total}
                      </span>
                    </div>
                    <Progress
                      value={reEvalProgress.total > 0 ? Math.round((reEvalProgress.done / reEvalProgress.total) * 100) : 0}
                      className="h-1.5"
                    />
                  </div>
                )}
                <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                  <p className="text-xs text-muted-foreground">
                    {rejectionStats?.total} prospect{(rejectionStats?.total ?? 0) !== 1 ? "s" : ""} rejected.
                    Use this log to refine your ICP or adjust scraper sources.
                  </p>
                  <div className="flex items-center gap-2">
                    {/* ── Run history popover ── */}
                    <Popover>
                      <PopoverTrigger asChild>
                        <Button size="sm" variant="ghost" className="text-xs h-7 gap-1.5 text-muted-foreground">
                          <History className="size-3" />
                          History
                          {(reevalHistory?.length ?? 0) > 0 && (
                            <span className="ml-0.5 rounded-full bg-violet-500/20 text-violet-600 dark:text-violet-400 text-[10px] px-1.5 py-0 tabular-nums">
                              {reevalHistory!.length}
                            </span>
                          )}
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent align="end" className="w-80 p-0">
                        <div className="px-3 py-2 border-b">
                          <p className="text-xs font-medium">Re-evaluation Run History</p>
                          <p className="text-[10px] text-muted-foreground">Last {reevalHistory?.length ?? 0} runs for this campaign</p>
                        </div>
                        <div className="max-h-64 overflow-y-auto divide-y">
                          {loadingReevalHistory ? (
                            <p className="text-[11px] text-muted-foreground text-center py-4">Loading runs…</p>
                          ) : (reevalHistory?.length ?? 0) === 0 ? (
                            <p className="text-[11px] text-muted-foreground text-center py-4">No runs yet</p>
                          ) : reevalHistory!.map((run) => (
                            <div key={run.id} className="px-3 py-2 text-[11px] flex items-start justify-between gap-2">
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span className="font-medium tabular-nums">
                                    {run.requalified > 0 ? (
                                      <span className="text-emerald-700 dark:text-emerald-400">{run.requalified} re-qualified</span>
                                    ) : (
                                      <span className="text-muted-foreground">0 re-qualified</span>
                                    )}
                                  </span>
                                  <span className="text-muted-foreground">/ {run.processed} scored</span>
                                </div>
                                <div className="text-[10px] text-muted-foreground mt-0.5">
                                  Threshold: <span className="text-violet-600 dark:text-violet-400 font-medium">{run.thresholdUsed}</span>
                                  {run.runnerName && <> · {run.runnerName}</>}
                                </div>
                              </div>
                              <span className="text-[10px] text-muted-foreground shrink-0">
                                {new Date(run.runAt).toLocaleDateString([], { ...clearYear(run.runAt), month: "short", day: "numeric" })}
                                {" "}{new Date(run.runAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                              </span>
                            </div>
                          ))}
                        </div>
                      </PopoverContent>
                    </Popover>
                    {isManager && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="text-xs h-7 gap-1.5"
                      onClick={() => {
                        setReEvaluateAllConfirmOpen(true);
                        setShowIcpSuggestion(false);
                      }}
                      disabled={reEvaluateAll.isPending || !!reEvalJob}
                    >
                      {reEvaluateAll.isPending || reEvalJob ? (
                        <Loader2 className="size-3 animate-spin" />
                      ) : (
                        <RefreshCcw className="size-3" />
                      )}
                      Re-evaluate All
                    </Button>
                    )}
                    {canPerm("export_data") && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="text-xs h-7 gap-1.5"
                      onClick={handleExportCsv}
                    >
                      <Download className="size-3" />
                      Export CSV
                    </Button>
                    )}
                  </div>
                </div>
                {/* ── ICP suggestion banner after zero-requalified run ── */}
                {showIcpSuggestion && (
                  <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 px-4 py-3 mb-2 flex items-start gap-3">
                    <Sparkles className="size-4 text-amber-500 mt-0.5 shrink-0" />
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-medium text-amber-700 dark:text-amber-400">
                        No prospects were re-qualified
                      </p>
                      <p className="text-[11px] text-muted-foreground mt-0.5">
                        Consider updating your ICP profile to better match your target market, or lower the auto-approve threshold for a more permissive sweep.
                      </p>
                      <div className="flex items-center gap-3 mt-2">
                        <Link href="/are/icp" className="text-[11px] text-amber-700 dark:text-amber-400 hover:underline font-medium flex items-center gap-1">
                          <Brain className="size-3" /> Update ICP Profile
                        </Link>
                        <button
                          type="button"
                          className="text-[11px] text-muted-foreground hover:underline"
                          onClick={() => setShowIcpSuggestion(false)}
                        >
                          Dismiss
                        </button>
                      </div>
                    </div>
                  </div>
                )}
                {/* ── Active reason filter indicator ── */}
                {reasonFilter && (
                  <div className="flex items-center gap-2 rounded-lg bg-destructive/5 border border-destructive/20 px-3 py-1.5 mb-1">
                    <span className="text-[11px] text-destructive font-medium">Filtering by:</span>
                    <span className="text-[11px] text-foreground truncate flex-1">{reasonFilter}</span>
                    <button
                      type="button"
                      className="text-[11px] text-muted-foreground hover:text-foreground flex items-center gap-0.5"
                      onClick={() => setReasonFilter(null)}
                    >
                      <X className="size-3" /> Clear
                    </button>
                  </div>
                )}
                <div className="flex items-center gap-2 mb-1">
                  <label className="flex items-center gap-2 text-[11px] text-muted-foreground cursor-pointer select-none">
                    <Checkbox checked={rejSel.allSelected} onCheckedChange={rejSel.toggleAll} aria-label="Select all shown" />
                    Select all {rejectionIds.length}
                  </label>
                </div>
                <AreBulkActionBar campaignId={campaignId} selection={rejSel} actions={REJECTION_TAB_ACTIONS} />
                {(rejectionStats?.items ?? []).map((item: any) => (
                  <div key={item.id} className={`flex flex-wrap sm:flex-nowrap items-start gap-x-3 gap-y-1 rounded-xl border px-3 py-2.5 bg-card ${rejSel.isSelected(item.id) ? "border-primary/50 bg-primary/5" : ""}`}>
                    <span className="mt-0.5 shrink-0"><Checkbox checked={rejSel.isSelected(item.id)} onCheckedChange={() => rejSel.toggle(item.id)} aria-label="Select" /></span>
                    <XCircle className="size-4 text-destructive/60 mt-0.5 shrink-0" />
                    <div className="flex-1 min-w-44">
                      <div className="text-sm font-medium truncate">
                        {item.contactName || [item.firstName, item.lastName].filter(Boolean).join(" ") || "Unknown"}
                      </div>
                      <div className="text-xs text-muted-foreground truncate">{item.companyName ?? "—"}</div>
                      {/* The column is title (A74); contactTitle is not one. */}
                      {item.title && (
                        <div className="text-[10px] text-muted-foreground">{item.title}</div>
                      )}
                    </div>
                    <div className="flex w-full flex-wrap items-center gap-x-2 gap-y-0.5 pl-14 sm:block sm:w-auto sm:shrink-0 sm:space-y-0.5 sm:pl-0 sm:text-right">
                      <div className="text-[10px] text-muted-foreground">{rejectionKindLabel(item.rejectionKind)}</div>
                      {item.rejectionReason ? (
                        <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-5 border-destructive/20 text-destructive max-w-full sm:max-w-[160px] truncate block">
                          {item.rejectionReason}
                        </Badge>
                      ) : (
                        <span className="text-[10px] text-muted-foreground italic">No reason given</span>
                      )}
                      {item.rejectedAt && (
                        <div className="text-[10px] text-muted-foreground">
                          {new Date(item.rejectedAt).toLocaleDateString([], { ...clearYear(item.rejectedAt), month: "short", day: "numeric" })}
                        </div>
                      )}
                      {isManager && (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-[10px] h-6 px-2 gap-1 text-violet-600 dark:text-violet-400 hover:text-violet-800 dark:hover:text-violet-300 hover:bg-violet-500/10 mt-0.5"
                        onClick={() => reEvaluate.mutate({ prospectId: item.id })}
                        disabled={reEvaluate.isPending}
                      >
                        {reEvaluate.isPending ? (
                          <Loader2 className="size-3 animate-spin" />
                        ) : (
                          <RefreshCcw className="size-3" />
                        )}
                        Re-evaluate
                      </Button>
                      )}
                    </div>
                  </div>
                ))}
                {rejPages > 1 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-muted-foreground">
                    <span>{(rejPage - 1) * REJECTION_PAGE + 1}–{(rejPage - 1) * REJECTION_PAGE + (rejectionStats?.items?.length ?? 0)} of {(rejectionStats?.itemsTotal ?? 0).toLocaleString()}</span>
                    <div className="flex items-center gap-1">
                      <Button size="sm" variant="outline" className="h-7" disabled={rejPage <= 1} onClick={() => setRejPage((p) => p - 1)}>Previous</Button>
                      <span className="px-2">Page {rejPage} of {rejPages}</span>
                      <Button size="sm" variant="outline" className="h-7" disabled={rejPage >= rejPages} onClick={() => setRejPage((p) => p + 1)}>Next</Button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </TabsContent>

          {/* ── Sequences tab ── */}
          <TabsContent value="sequences" className="mt-4">
            <SequencesTab campaignId={campaignId} campaign={campaign} focus={seqFocus} onOpenSettings={() => setTab("settings")} />
          </TabsContent>

          {/* ── Logs tab ── */}
          <TabsContent value="logs" className="mt-4">
            <LogsTab campaignId={campaignId} campaignStatus={campaign.status} />
          </TabsContent>
        </Tabs>
      </div>
      {/* ── Intelligence Dossier Sheet ── */}
      <Sheet open={dossierOpen} onOpenChange={setDossierOpen}>
        <SheetContent side="right" className="w-full sm:max-w-xl overflow-y-auto">
          <SheetHeader className="pb-4 border-b">
            <SheetTitle className="flex items-center gap-2 pr-10">
              <Brain className="size-4 text-violet-500" />
              Intelligence Dossier
            </SheetTitle>
            {selectedProspect && (
              <div>
                <div className="flex items-center gap-1.5 text-sm font-medium">
                  {selectedProspect.firstName} {selectedProspect.lastName}
                  {selectedProspect.personProspectId ? (
                    <Link
                      href={`/prospects/${selectedProspect.personProspectId}`}
                      title="Open the full person record"
                      className="inline-flex items-center gap-0.5 text-[11px] font-normal text-muted-foreground hover:text-foreground"
                    >
                      <ExternalLink className="size-3" /> Full record
                    </Link>
                  ) : null}
                </div>
                <div className="text-xs text-muted-foreground">
                  {[selectedProspect.title, selectedProspect.companyName].filter(Boolean).join(" · ")}
                </div>
                {/* Review without switching tabs (U23): the row's own actions, here. */}
                <DossierActionBar
                  prospect={selectedProspect}
                  campaignId={campaignId}
                  onReject={setRejectTarget}
                  onOpenInSequences={openInSequences}
                  onChanged={invalidateCampaign}
                />
              </div>
            )}
          </SheetHeader>
          {/* Dossier tabs: Intel | Notes */}
          <div className="mt-3 border-b">
            <div className="flex gap-0">
              <button
                onClick={() => setDossierTab("intel")}
                className={`px-4 py-2 text-xs font-medium border-b-2 transition-colors ${
                  dossierTab === "intel"
                    ? "border-primary text-primary"
                    : "border-transparent text-muted-foreground hover:text-foreground"
                }`}
              >
                <span className="flex items-center gap-1.5"><Brain className="size-3" /> Intelligence</span>
              </button>
              <button
                onClick={() => setDossierTab("notes")}
                className={`px-4 py-2 text-xs font-medium border-b-2 transition-colors ${
                  dossierTab === "notes"
                    ? "border-primary text-primary"
                    : "border-transparent text-muted-foreground hover:text-foreground"
                }`}
              >
                <span className="flex items-center gap-1.5"><StickyNote className="size-3" /> Notes</span>
              </button>
            </div>
          </div>
          <div className="px-4 pb-4">
            {!selectedProspect ? (
              <EmptyState icon={Eye} title="No prospect selected" description="Select a prospect from the queue to view their dossier." />
            ) : dossierTab === "intel" ? (
              <IntelligenceDossier prospect={selectedProspect} />
            ) : (
              <ProspectNotes prospectId={selectedProspect.id} campaignId={campaignId} />
            )}
          </div>
        </SheetContent>
      </Sheet>

      {/* Fetched when it is first opened; most visits to a campaign never open it. */}
      {addExistingUsed.current && (
        <Suspense fallback={null}>
          <AddExistingProspectsDialog
            open={addExistingOpen}
            onOpenChange={setAddExistingOpen}
            campaignId={campaignId}
            campaignName={campaign.name}
            onPushed={invalidateCampaign}
          />
        </Suspense>
      )}

      {/* ── Import CSV Dialog ── */}
      <Dialog open={importOpen} onOpenChange={setImportOpen}>
        <DialogContent className="max-w-[calc(100%-2rem)] sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Upload className="size-4" /> Import prospects from CSV
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <p className="text-sm text-muted-foreground">
              Upload a CSV of prospects to add to this campaign. Recognised columns:
              {" "}<span className="font-medium text-foreground">first name, last name (or name), email, title, company, domain/website, phone, linkedin, industry, location</span>.
              Rows with an email flow straight into the sequence; rows with a company domain but no email get one during enrichment.
            </p>
            <label className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border py-6 cursor-pointer hover:bg-muted/40 transition-colors">
              <Upload className="size-5 text-muted-foreground" />
              <span className="text-sm text-muted-foreground">
                {importFileName ? importFileName : "Choose a .csv file"}
              </span>
              <input
                type="file" accept=".csv,text/csv" className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  setImportFileName(file.name);
                  const reader = new FileReader();
                  reader.onload = () => {
                    try {
                      const parsed = parseImportCsv(String(reader.result ?? ""));
                      setImportParsed(parsed);
                      if (parsed.length === 0) toast.error("No usable rows found — check the CSV has a header row and a name or email column.");
                    } catch {
                      toast.error("Could not parse that CSV file.");
                    }
                  };
                  reader.readAsText(file);
                }}
              />
            </label>
            {importParsed.length > 0 && (
              <div className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs">
                <div className="font-medium text-foreground mb-1">
                  {importParsed.length} row{importParsed.length === 1 ? "" : "s"} parsed
                  {" · "}{importParsed.filter((r) => r.email).length} with email
                  {importParsed.length > IMPORT_CHUNK ? ` · sent in ${Math.ceil(importParsed.length / IMPORT_CHUNK)} parts of up to ${IMPORT_CHUNK.toLocaleString()}` : ""}
                </div>
                <div className="text-muted-foreground">
                  Preview: {importParsed.slice(0, 3).map((r) => `${r.firstName ?? ""} ${r.lastName ?? ""}`.trim() || r.email || "—").join(", ")}
                  {importParsed.length > 3 ? "…" : ""}
                </div>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setImportOpen(false)}>Cancel</Button>
            <Button
              size="sm" className="gap-1.5"
              disabled={importParsed.length === 0 || importing}
              onClick={() => void runImport()}
            >
              {importing ? <Loader2 className="size-3.5 animate-spin" /> : <Upload className="size-3.5" />}
              Import {importParsed.length > 0 ? importParsed.length : ""}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Funnel section → its people ── */}
      <Sheet open={funnelList != null} onOpenChange={(o) => { if (!o) { setFunnelList(null); funnelSel.clear(); } }}>
        <SheetContent side="right" className="w-full sm:max-w-xl overflow-y-auto">
          <SheetHeader>
            <SheetTitle className="text-base">{funnelList?.title}</SheetTitle>
            <SheetDescription>
              {funnelList ? `${funnelList.prospectIds.length} prospect${funnelList.prospectIds.length === 1 ? "" : "s"} counted in this part of the funnel` : ""}
              {funnelList && funnelList.prospectIds.length > 500 ? " — showing the first 500" : ""}
            </SheetDescription>
          </SheetHeader>
          {funnelList?.stepIndex !== null && funnelList?.stepIndex !== undefined && (
            <Button size="sm" variant="outline" className="mx-4 h-7 self-start text-xs gap-1.5" onClick={() => void openStepPreview(funnelList.stepIndex)}>
              <Eye className="size-3.5" /> Read the message step {funnelList.stepIndex + 1} sent
            </Button>
          )}
          <div className="px-4 pb-4 space-y-2">
            {(funnelRows.data?.length ?? 0) > 0 && (
              <label className="flex items-center gap-2 text-[11px] text-muted-foreground cursor-pointer select-none">
                <Checkbox checked={funnelSel.allSelected} onCheckedChange={funnelSel.toggleAll} aria-label="Select all listed" />
                Select all {funnelRows.data!.length}
              </label>
            )}
            <AreBulkActionBar campaignId={campaignId} selection={funnelSel} actions={PROSPECT_TAB_ACTIONS} onDone={() => funnelRows.refetch()} />
            {funnelRows.isLoading ? (
              <div className="text-xs text-muted-foreground py-6 text-center">Loading…</div>
            ) : (funnelRows.data ?? []).length === 0 ? (
              <div className="text-xs text-muted-foreground py-6 text-center">No prospects to show.</div>
            ) : (
              <div className="rounded-xl border bg-card divide-y overflow-hidden">
                {(funnelRows.data ?? []).map((r) => {
                  const nm = `${r.firstName ?? ""} ${r.lastName ?? ""}`.trim() || "(no name)";
                  return (
                    <div key={r.id}
                      className={`px-3 py-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs hover:bg-muted/40 cursor-pointer sm:flex-nowrap ${funnelSel.isSelected(r.id) ? "bg-primary/5" : ""}`}
                      {...pressable(() => { openDossier(r.id); setDossierTab("intel"); })}
                    >
                      <span onClick={(e) => e.stopPropagation()} className="shrink-0">
                        <Checkbox checked={funnelSel.isSelected(r.id)} onCheckedChange={() => funnelSel.toggle(r.id)} aria-label="Select" />
                      </span>
                      <div className="min-w-60 flex-1 sm:min-w-0">
                        <div className="font-medium break-words sm:truncate">{nm} <span className="text-muted-foreground font-normal">· {r.title ?? "—"}</span></div>
                        <div className="text-[10px] text-muted-foreground truncate">{r.companyName ?? "—"}{r.email ? ` · ${r.email}` : ""}</div>
                      </div>
                      {typeof r.icpMatchScore === "number" && <span className="text-[10px] tabular-nums text-muted-foreground shrink-0">{r.icpMatchScore}</span>}
                      <StatusBadgeMini status={r.sequenceStatus} />
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </SheetContent>
      </Sheet>

      {/* ── Re-evaluate All confirmation ── */}
      <AlertDialog open={reEvaluateAllConfirmOpen} onOpenChange={setReEvaluateAllConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <RefreshCcw className="size-4 text-violet-500" />
              Re-evaluate All Rejected Prospects?
            </AlertDialogTitle>
            <AlertDialogDescription className="space-y-2">
              <span className="block">
                This re-scores the prospects the engine rejected for their ICP score against the current active
                ICP profile, using the LLM scoring agent, up to 500 at a time, in the background. Rejections a
                person made, and rejections for any other reason, are left as they are.
              </span>
              <span className="block">
                Re-qualify line for this run:{" "}
                <strong className="text-violet-600 dark:text-violet-400">
                  {autoThreshold !== null ? `${autoThreshold} / 100 (the auto-approve threshold)` : "70 / 100 (no auto-approve threshold is set)"}
                </strong>.
                Prospects scoring at or above it go back to the pending queue, where this campaign's usual screening applies.
              </span>
              <span className="block">
                <span className="text-xs text-muted-foreground">Override threshold for this run only (0–100):</span>
                <span className="flex items-center gap-2 mt-1">
                  <Input aria-label="Override threshold for this run"
                    type="number"
                    min={0}
                    max={100}
                    placeholder={String(autoThreshold ?? 70)}
                    value={thresholdOverride !== null ? thresholdOverride : ""}
                    onChange={(e) => {
                      const v = e.target.value === "" ? null : Math.min(100, Math.max(0, Number(e.target.value)));
                      setThresholdOverride(v);
                    }}
                    className="h-7 w-20 text-xs"
                  />
                  {thresholdOverride !== null && (
                    <button
                      type="button"
                      className="text-[11px] text-muted-foreground hover:text-foreground underline"
                      onClick={() => setThresholdOverride(null)}
                    >
                      Reset
                    </button>
                  )}
                  {thresholdOverride !== null && (
                    <span className="text-[11px] text-violet-600 dark:text-violet-400">
                      Using {thresholdOverride} for this run
                    </span>
                  )}
                </span>
              </span>
              <span className="block text-amber-700 dark:text-amber-400">
                This action cannot be undone.
              </span>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-violet-600 hover:bg-violet-700 text-white"
              onClick={() => {
                setReEvaluateAllConfirmOpen(false);
                reEvaluateAll.mutate({
                  campaignId,
                  overrideThreshold: thresholdOverride !== null ? thresholdOverride : undefined,
                });
                setThresholdOverride(null);
              }}
            >
              <RefreshCcw className="size-3.5 mr-1.5" />
              Yes, Re-evaluate All
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* The message preview, shared by the Signals feed, the Step performance
          cards and the funnel. One dialog, one source of truth for its stats. */}
      <AreMessageDialog executionQueueId={previewExecId} onClose={() => setPreviewExecId(null)} />
    </Shell>
  );
}
