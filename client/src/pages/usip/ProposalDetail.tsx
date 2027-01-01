import { useState, useMemo, useRef, useEffect } from "react";
import { useLocation, useParams, Link } from "wouter";
import { clearYear } from "@shared/clearYear";
import { deadlineDayOf } from "@/lib/localDay";
import { useWorkspaceTimezone } from "@/hooks/useWorkspaceTimezone";
import { zonedDayKey } from "@shared/availability";
import { formatCalendarDate, storedToCalendarDate } from "@shared/calendarDate";
import { trpc } from "@/lib/trpc";
import { askBeforeLeaving, dropUnsaved, useUnsavedChangesGuard } from "@/lib/leaveGuard";
import { urlParam, useUrlState } from "@/lib/urlState";
import { typedIn } from "@/hooks/useFormFrom";
import { invalidateDealReads } from "@/lib/crmCache";
import { useStageLabel } from "@/lib/stageLabels";
import { dealAmount, formatAmount } from "@shared/money";
import { escapeHtml } from "@shared/escapeHtml";
import { messageHtml } from "@shared/messageHtml";
import { extensionAnswered } from "@/lib/extensionAnswered";
import { clientAbbr, clientLabel } from "@shared/proposalClient";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useWorkspaceRole } from "@/hooks/useWorkspaceRole";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { RichTextEditor } from "@/components/usip/RichTextEditor";
import { ProposalReviewTab, ReadinessList } from "@/components/usip/ProposalReviewTab";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import {
  ArrowLeft,
  CalendarCheck,
  ClipboardList,
  Building2,
  Calendar,
  DollarSign,
  FileText,
  Clock,
  CheckCircle2,
  XCircle,
  RotateCcw,
  Eye,
  Sparkles,
  Save,
  Plus,
  Trash2,
  Link2,
  Copy,
  Check,
  MessageSquare,
  Edit2,
  Files,
  Send,
  Globe,
  Mail,
  History,
  TrendingUp,
  User,
  ChevronDown,
  ChevronRight,
  AlertTriangle,
  Unlink,
  ExternalLink,
  RefreshCw,
  MousePointerClick,
  AlertCircle,
  Timer,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  LineChart,
  Line,
  ResponsiveContainer,
  Tooltip as RechartsTooltip,
} from "recharts";
import { QueryError, Shell } from "@/components/usip/Shell";
import { isNotFoundError } from "@/components/usip/QueryState";
import { sanitizeEmailHtml } from "@/lib/sanitizeHtml";
import { buildPrintHTML, openPrintWindow } from "./proposalExports/buildPrintHTML";
import { downloadProposalDocx } from "./proposalExports/buildDocx";
import { ProposalTimeline } from "./proposalExports/ProposalTimeline";
import { FileDown, FileType2, PenLine } from "lucide-react";
import { ProposalPricing } from "@/components/usip/ProposalPricing";
import { ConfirmButton, confirmAction } from "@/components/usip/Common";
import { readAiStream } from "@/lib/aiStream";
import { invalidateProposalReads } from "@/lib/entityCache";
import { recordDeleted } from "@/lib/recordDeleted";
import { OPEN_TASKS_GO } from "@shared/recordDelete";
import { cleanDraftHtml, confirmPlaceholders, proposalSectionLabel, replaceConfirm, sectionPlanOf, type ProposalSectionDef } from "@shared/proposalSections";
import { SectionPlanEditor } from "@/components/usip/SectionPlanEditor";
import { BriefReader, type BriefResult } from "@/components/usip/BriefReader";
import { EmailAddress } from "@/components/usip/WriteEmail";

// ── Status config ─────────────────────────────────────────────────────────────
const STATUS_CONFIG = {
  draft: { label: "Draft", color: "bg-slate-500/15 text-slate-600 dark:text-slate-400 border-slate-500/30", icon: FileText },
  sent: { label: "Sent", color: "bg-blue-500/15 text-blue-700 dark:text-blue-400 border-blue-500/30", icon: Eye },
  under_review: { label: "Under Review", color: "bg-amber-500/15 text-amber-800 dark:text-amber-400 border-amber-500/30", icon: Clock },
  accepted: { label: "Accepted", color: "bg-emerald-500/15 text-emerald-800 dark:text-emerald-400 border-emerald-500/30", icon: CheckCircle2 },
  not_accepted: { label: "Not Accepted", color: "bg-red-500/15 text-red-700 dark:text-red-400 border-red-500/30", icon: XCircle },
  revision_requested: { label: "Revision Requested", color: "bg-orange-500/15 text-orange-800 dark:text-orange-400 border-orange-500/30", icon: RotateCcw },
} as const;

type ProposalStatus = keyof typeof STATUS_CONFIG;

// A proposal's sections are its own plan (a template's, or the default
// eight): shared/proposalSections.ts sectionPlanOf.

// ── Status badge ──────────────────────────────────────────────────────────────
function StatusBadge({ status }: { status: ProposalStatus }) {
  const cfg = STATUS_CONFIG[status] ?? STATUS_CONFIG.draft;
  const Icon = cfg.icon;
  return (
    <span className={cn("inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium border", cfg.color)}>
      <Icon className="size-3" />
      {cfg.label}
    </span>
  );
}

// ── Overview Tab ─────────────────────────────────────────────────────────────
function OverviewTab({ proposal, onRefetch }: { proposal: any; onRefetch: () => void }) {
  const { timezone, isLoading: zoneLoading } = useWorkspaceTimezone();
  const [editing, setEditing] = useState(false);
  const fromProposal = () => ({
    title: proposal.title,
    clientName: proposal.clientName,
    clientEmail: proposal.clientEmail ?? "",
    clientWebsite: proposal.clientWebsite ?? "",
    orgAbbr: proposal.orgAbbr ?? "",
    projectType: proposal.projectType ?? "",
    // Read again when Edit is pressed, once the workspace's zone is known,
    // because saving a changed one writes it back; a completion date is a calendar
    // day (R29). Any other zone moved an expiry forward a day per edit.
    rfpDeadline: deadlineDayOf(proposal.rfpDeadline, timezone),
    completionDate: storedToCalendarDate(proposal.completionDate) ?? "",
    expiresAt: deadlineDayOf(proposal.expiresAt, timezone),
    skipAutoExtend: proposal.skipAutoExtend ?? false,
    budget: proposal.budget ? String(proposal.budget) : "",
    description: proposal.description ?? "",
  });
  const [form, setForm] = useState(fromProposal);

  // What the form held when Edit was pressed: only what changed is saved, so a
  // new description no longer rewrites the budget, the deal or the dates, and
  // the activity names the fields that did change (sweep 2026-12-12).
  const [opened, setOpened] = useState(form);
  useUnsavedChangesGuard(editing && typedIn(form, opened).length > 0, "The changes to this proposal's details aren't saved yet. Leave without saving them?");

  const utils = trpc.useUtils();
  // A changed budget is copied onto the linked deal while it is open, so deal reads go stale too (R31).
  const updateMutation = trpc.proposals.update.useMutation({
    onSuccess: () => { toast.success("Proposal updated"); setEditing(false); onRefetch(); invalidateDealReads(utils); },
    onError: (e) => toast.error(e.message),
  });

  const updateStatusMutation = trpc.proposals.updateStatus.useMutation({
    onSuccess: () => { toast.success("Status updated"); onRefetch(); },
    onError: (e) => toast.error(e.message),
  });
  // "Accepted" is acceptance, not a label (audit 2026-10-20, R26): it closes
  // the linked deal and raises the follow-up, so it goes through acceptProposal.
  const acceptMutation = trpc.proposals.acceptProposal.useMutation({
    // Accepting closes the linked deal (R25), so every deal read refreshes (R31).
    onSuccess: (r) => { toast.success(r.alreadyAccepted ? "Already accepted" : "Proposal accepted"); onRefetch(); invalidateDealReads(utils); },
    onError: (e) => toast.error(e.message),
  });

  if (editing) {
    return (
      <div className="space-y-4 max-w-2xl">
        <div className="flex items-center justify-between mb-2">
          <h3 className="text-sm font-semibold text-foreground">Edit Proposal Details</h3>
          <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>Cancel</Button>
        </div>
        <div>
          <Label>Title</Label>
          <Input aria-label="Title" value={form.title} onChange={(e) => setForm(f => ({ ...f, title: e.target.value }))} className="mt-1" />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label>Client Name</Label>
            <Input aria-label="Client Name" value={form.clientName} onChange={(e) => setForm(f => ({ ...f, clientName: e.target.value }))} className="mt-1" />
          </div>
          <div>
            <Label>Org Abbreviation</Label>
            <Input aria-label="Org Abbreviation" value={form.orgAbbr} maxLength={32} onChange={(e) => setForm(f => ({ ...f, orgAbbr: e.target.value }))} className="mt-1" />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label>Client Email</Label>
            <Input aria-label="Client Email" type="email" value={form.clientEmail} onChange={(e) => setForm(f => ({ ...f, clientEmail: e.target.value }))} className="mt-1" />
          </div>
          <div>
            <Label>Client Website</Label>
            <Input aria-label="Client Website" value={form.clientWebsite} onChange={(e) => setForm(f => ({ ...f, clientWebsite: e.target.value }))} className="mt-1" />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label>RFP Deadline</Label>
            <Input aria-label="RFP Deadline" type="date" value={form.rfpDeadline} onChange={(e) => setForm(f => ({ ...f, rfpDeadline: e.target.value }))} className="mt-1" />
          </div>
          <div>
            <Label>Completion Date</Label>
            <Input aria-label="Completion Date" type="date" value={form.completionDate} onChange={(e) => setForm(f => ({ ...f, completionDate: e.target.value }))} className="mt-1" />
          </div>
        </div>
        <div>
          <Label>Proposal Expiry Date <span className="text-muted-foreground font-normal text-xs">(optional)</span></Label>
          <Input aria-label="Proposal Expiry Date" type="date" value={form.expiresAt} onChange={(e) => setForm(f => ({ ...f, expiresAt: e.target.value }))} className="mt-1" />
          <p className="text-xs text-muted-foreground mt-1">Auto-marks as Not Accepted when this date passes.</p>
        </div>
        <div className="flex items-center gap-2 mt-1">
          <input
            type="checkbox"
            id="skipAutoExtend"
            checked={form.skipAutoExtend}
            onChange={(e) => setForm(f => ({ ...f, skipAutoExtend: e.target.checked }))}
            className="size-4 rounded border-border accent-teal-500 cursor-pointer"
          />
          <label htmlFor="skipAutoExtend" className="text-sm text-foreground cursor-pointer select-none">
            Skip auto-extend for this proposal
          </label>
          <span className="text-xs text-muted-foreground">(overrides workspace setting)</span>
        </div>
        <div>
          <Label>Budget ($)</Label>
          <Input aria-label="Budget ($)" aria-describedby="proposal-budget-seen" type="number" value={form.budget} onChange={(e) => setForm(f => ({ ...f, budget: e.target.value }))} className="mt-1" />
          <p id="proposal-budget-seen" className="text-xs text-muted-foreground mt-1">The client sees this amount on the proposal.</p>
        </div>
        <div>
          <Label>Description</Label>
          <Textarea aria-label="Description" value={form.description} onChange={(e) => setForm(f => ({ ...f, description: e.target.value }))} className="mt-1 min-h-[80px]" />
        </div>
        <Button
          onClick={() => {
            const all = { ...form, budget: form.budget ? parseFloat(form.budget) : null, rfpDeadline: form.rfpDeadline || null, completionDate: form.completionDate || null, expiresAt: form.expiresAt || null };
            const changed = Object.fromEntries(Object.entries(all).filter(([k]) => form[k as keyof typeof form] !== opened[k as keyof typeof form])) as Partial<typeof all>;
            if (Object.keys(changed).length === 0) { setEditing(false); return; }
            updateMutation.mutate({ id: proposal.id, ...changed });
          }}
          disabled={updateMutation.isPending}
          className="bg-primary hover:bg-primary/90 text-primary-foreground"
        >
          <Save className="size-4 mr-1.5" />
          {updateMutation.isPending ? "Saving..." : "Save Changes"}
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-2xl">
      <div className="flex items-start justify-between">
        <div>
          <h2 className="text-lg font-semibold">{proposal.title}</h2>
          <p className="text-sm text-muted-foreground mt-0.5">
            Created {new Date(proposal.createdAt).toLocaleDateString()}
            {" · "}Updated {new Date(proposal.updatedAt).toLocaleDateString()}
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={zoneLoading}
          onClick={() => {
            const start = fromProposal();
            setForm(start);
            setOpened(start);
            setEditing(true);
          }}
          className="gap-1.5"
        >
          <Edit2 className="size-3.5" />
          Edit
        </Button>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <InfoCard label="Client" value={clientLabel(proposal)} icon={Building2} />
        {proposal.clientEmail && (
          <InfoCard label="Client Email" value={<EmailAddress email={proposal.clientEmail} className="block truncate text-primary hover:text-primary/80 hover:underline" />} icon={Mail} />
        )}
        {proposal.clientWebsite && (
          <InfoCard
            label="Client Website"
            value={proposal.clientWebsite.replace(/^https?:\/\//, "")}
            icon={Globe}
            href={proposal.clientWebsite.startsWith("http") ? proposal.clientWebsite : `https://${proposal.clientWebsite}`}
          />
        )}
        {proposal.projectType && <InfoCard label="Project Type" value={proposal.projectType} icon={FileText} />}
        {proposal.budget && (
          <InfoCard
            label={proposal.linkedOpportunityId ? "Budget (synced to pipeline)" : "Budget"}
            value={`$${Number(proposal.budget).toLocaleString()}`}
            icon={DollarSign}
          />
        )}
        {proposal.rfpDeadline && <InfoCard label="RFP Deadline" value={new Date(proposal.rfpDeadline).toLocaleDateString(undefined, { timeZone: timezone })} icon={Calendar} />}
        {proposal.completionDate && <InfoCard label="Completion Date" value={formatCalendarDate(proposal.completionDate)} icon={Calendar} />}
        {proposal.sentAt && (
          <InfoCard label="Sent to Client" value={new Date(proposal.sentAt).toLocaleString()} icon={Send} />
        )}
        {proposal.emailOpenedAt && (
          <InfoCard label="Email First Opened" value={new Date(proposal.emailOpenedAt).toLocaleString()} icon={Mail} />
        )}
        {proposal.emailClickedAt && (
          <InfoCard label="Link First Clicked" value={new Date(proposal.emailClickedAt).toLocaleString()} icon={MousePointerClick} />
        )}
        {proposal.expiresAt && (() => {
          const expDate = new Date(proposal.expiresAt);
          const now = Date.now();
          const msLeft = expDate.getTime() - now;
          // Accepted is done with its expiry (R91): it read "Expired" once the
          // date passed, on a proposal the client had already accepted.
          const accepted = proposal.status === "accepted";
          const isExpired = !accepted && msLeft < 0;
          const daysLeft = accepted ? Infinity : Math.ceil(msLeft / (1000 * 60 * 60 * 24));
          const label = accepted
            ? "Accepted"
            : isExpired
            ? "Expired"
            : daysLeft <= 1
            ? "Expires today"
            : `Expires in ${daysLeft}d`;
          return (
            <div className={`bg-muted/40 rounded-lg p-3 border ${isExpired ? "border-red-500/40" : daysLeft <= 7 ? "border-orange-500/40" : "border-border"}`}>
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground mb-1">
                <Timer className="size-3" />
                Proposal Expiry
              </div>
              <div className={`text-sm font-medium ${isExpired ? "text-red-600 dark:text-red-400" : daysLeft <= 7 ? "text-orange-700 dark:text-orange-400" : "text-foreground"}`}>
                {expDate.toLocaleDateString(undefined, { timeZone: timezone })}
                <span className="ml-2 text-xs font-normal opacity-80">({label})</span>
              </div>
            </div>
          );
        })()}
      </div>
      {proposal.skipAutoExtend && (
        <div className="flex items-center gap-2 text-xs text-muted-foreground bg-muted/40 border border-border rounded-lg px-3 py-2">
          <AlertTriangle className="size-3.5 text-amber-400 shrink-0" />
          Auto-extend is <span className="font-medium text-amber-700 dark:text-amber-400">disabled</span> for this proposal (workspace rule overridden).
        </div>
      )}
      <PortalRecord proposal={proposal} />
      {/* ── Pipeline Integration Panel ── */}
      <PipelinePanel proposal={proposal} onRefetch={onRefetch} />
      {proposal.description && (
        <div>
          <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-1.5">Description</p>
          <p className="text-sm text-foreground leading-relaxed">{proposal.description}</p>
        </div>
      )}

      <div>
        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-2">Update Status</p>
        <div className="flex flex-wrap gap-2">
          {Object.entries(STATUS_CONFIG).map(([k, v]) => {
            const Icon = v.icon;
            const isActive = proposal.status === k;
            return (
              <button
                key={k}
                onClick={() => {
                  if (isActive) return;
                  if (k === "accepted") {
                    confirmAction({
                      title: "Mark this proposal accepted?",
                      description: proposal.linkedOpportunityId
                        ? "Its linked deal is closed won, a follow-up task is created and the owner is told."
                        : "A follow-up task is created and the owner is told.",
                      confirmLabel: "Accept", destructive: false,
                    }, () => acceptMutation.mutate({ id: proposal.id }));
                    return;
                  }
                  updateStatusMutation.mutate({ id: proposal.id, status: k as ProposalStatus });
                }}
                disabled={isActive || updateStatusMutation.isPending || acceptMutation.isPending}
                className={cn(
                  "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition-all",
                  isActive ? cn(v.color, "ring-2 ring-offset-1 ring-current") : "border-border text-muted-foreground hover:border-primary/50 hover:text-foreground",
                )}
              >
                <Icon className="size-3" />
                {v.label}
              </button>
            );
          })}
        </div>
      </div>
      {/* ── Extensions Sub-section ── */}
      {(proposal.extensionCount ?? 0) > 0 && (
        <ExtensionHistorySection proposalId={proposal.id} />
      )}
      {/* ── Activity Feed ── */}
      <div>
        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-3">Activity</p>
        <ActivityFeed proposalId={proposal.id} dealId={proposal.linkedOpportunityId ?? null} />
      </div>
    </div>
  );
}

// ── E-signature and portal views (audit 2026-10-20, F48) ──────────────────────
/**
 * What the client portal recorded: the e-signature on an acceptance (who
 * typed their name, the email they gave, when, and from which address) and
 * when the proposal was opened. A proposal a team member marked accepted has
 * no signature, and says so.
 */
export function PortalRecord({ proposal }: { proposal: any }) {
  const views = Number(proposal.portalViewCount ?? 0);
  const accepted = proposal.status === "accepted";
  const signed = accepted && !!proposal.acceptedSignerName;
  if (!accepted && views === 0) return null;
  const when = (v: unknown) => (v ? new Date(v as string).toLocaleString() : "—");
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
      {accepted && (
        <div className="bg-muted/40 rounded-lg p-3 border border-emerald-500/30" data-testid="esignature">
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground mb-1"><PenLine className="size-3" /> E-signature</div>
          {signed ? (
            <dl className="text-sm grid grid-cols-[6rem_1fr] gap-x-2 gap-y-0.5">
              <dt className="text-muted-foreground">Signed by</dt><dd className="font-medium">{proposal.acceptedSignerName}</dd>
              <dt className="text-muted-foreground">Email</dt><dd>{proposal.acceptedSignerEmail || "Not given"}</dd>
              <dt className="text-muted-foreground">Time</dt><dd>{when(proposal.acceptedAt)}</dd>
              <dt className="text-muted-foreground">From address</dt><dd className="font-mono text-xs">{proposal.acceptedIp || "Unknown"}</dd>
            </dl>
          ) : (
            <p className="text-sm text-muted-foreground">Marked accepted {proposal.acceptedAt ? `on ${when(proposal.acceptedAt)} ` : ""}without a portal signature.</p>
          )}
        </div>
      )}
      <div className="bg-muted/40 rounded-lg p-3 border border-border" data-testid="portal-views">
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground mb-1"><Eye className="size-3" /> Portal views</div>
        {views === 0 ? (
          <p className="text-sm text-muted-foreground">Not opened on the portal yet.</p>
        ) : (
          <dl className="text-sm grid grid-cols-[6rem_1fr] gap-x-2 gap-y-0.5">
            <dt className="text-muted-foreground">Visits</dt><dd className="font-medium">{views}</dd>
            <dt className="text-muted-foreground">First viewed</dt><dd>{when(proposal.portalFirstViewedAt)}</dd>
            <dt className="text-muted-foreground">Last viewed</dt><dd>{when(proposal.portalLastViewedAt)}</dd>
          </dl>
        )}
      </div>
    </div>
  );
}

// ── Extension History Sub-section ─────────────────────────────────────────────
function ExtensionHistorySection({ proposalId }: { proposalId: number }) {
  const { data: events, isLoading } = trpc.proposals.listExtensionDetails.useQuery({ proposalId });

  const getEventStyle = (subject: string) => {
    const s = (subject ?? "").toLowerCase();
    if (s.includes("approved")) return { dot: "bg-emerald-400", label: "Approved", color: "text-emerald-700 dark:text-emerald-400" };
    if (s.includes("declined")) return { dot: "bg-red-400", label: "Declined", color: "text-red-700 dark:text-red-400" };
    return { dot: "bg-amber-400", label: "Requested", color: "text-amber-800 dark:text-amber-400" };
  };

  return (
    <div>
      <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-3 flex items-center gap-1.5">
        <CalendarCheck className="size-3" />
        Extension History
      </p>
      {isLoading ? (
        <div className="space-y-2">
          {[0, 1].map((i) => (
            <div key={i} className="h-14 rounded-lg bg-muted/40 animate-pulse" />
          ))}
        </div>
      ) : !events || events.length === 0 ? (
        <p className="text-sm text-muted-foreground italic">No extension events yet.</p>
      ) : (
        <div className="space-y-2">
          {events.map((ev) => {
            const style = getEventStyle(ev.subject ?? "");
            const newDeadlineMatch = (ev.subject ?? "").match(/new expiry:\s*(.+)/i);
            const newDeadline = newDeadlineMatch ? newDeadlineMatch[1].trim() : null;
            return (
              <div key={ev.id} className="flex gap-3 items-start bg-muted/30 rounded-lg p-3 border border-border">
                <div className={`mt-1.5 size-2 rounded-full shrink-0 ${style.dot}`} />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className={`text-xs font-semibold ${style.color}`}>{style.label}</span>
                    <span className="text-xs text-muted-foreground">
                      {new Date(ev.occurredAt).toLocaleDateString()}
                    </span>
                  </div>
                  {newDeadline && (
                    <p className="text-xs text-foreground mt-0.5">
                      New deadline: <span className="font-medium">{newDeadline}</span>
                    </p>
                  )}
                  {ev.body && (
                    <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2">{ev.body}</p>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function InfoCard({
  label,
  value,
  icon: Icon,
  href,
}: {
  label: string;
  value: React.ReactNode;
  icon: any;
  href?: string;
}) {
  return (
    <div className="bg-muted/40 rounded-lg p-3 border border-border">
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground mb-1">
        <Icon className="size-3" />
        {label}
      </div>
      {href ? (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="text-sm font-medium text-primary hover:text-primary/80 hover:underline truncate block"
        >
          {value}
        </a>
      ) : (
        <div className="text-sm font-medium text-foreground">{value}</div>
      )}
    </div>
  );
}

// ── Content Tab ───────────────────────────────────────────────────────────────
function ContentTab({ proposal, sections, onRefetch }: { proposal: any; sections: any[]; onRefetch: () => void }) {
  // This proposal's sections (templates, proposals step 1).
  const plan = useMemo(() => sectionPlanOf(proposal.sectionPlan), [proposal.sectionPlan]);
  const [activeSection, setActiveSection] = useState(plan[0].key);
  // A section removed under Sections cannot stay open.
  useEffect(() => { if (!plan.some((s) => s.key === activeSection)) setActiveSection(plan[0].key); }, [plan, activeSection]);
  const [planOpen, setPlanOpen] = useState(false);
  const [editContent, setEditContent] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  // An AI draft waits here until the writer chooses Replace, Append or
  // Discard; it no longer overwrites the editor (proposals step 1, 2026-12-08).
  const [preview, setPreview] = useState<string | null>(null);
  const [used, setUsed] = useState<DraftUsed | null>(null);
  // It broke off or was stopped: what is there is not the whole of it.
  const [cut, setCut] = useState(false);
  const [refineText, setRefineText] = useState("");
  const abortRef = useRef<AbortController | null>(null);

  const sectionMap = useMemo(() => {
    const m: Record<string, string> = {};
    for (const s of sections) m[s.sectionKey] = s.content;
    return m;
  }, [sections]);

  const currentContent = editContent ?? sectionMap[activeSection] ?? "";
  // An accepted proposal is what the client agreed to: read-only here, and
  // refused by the server too (audit 2026-10-20, R69).
  const locked = proposal.status === "accepted";
  const dirty = editContent !== null && editContent !== (sectionMap[activeSection] ?? "");
  useUnsavedChangesGuard(dirty || generating || preview !== null, dirty
    ? "You have unsaved changes in this section. Leave without saving them?"
    : "The AI draft for this section has not been used yet. Leave without it?");
  // The section a running AI stream belongs to. Its text goes into that
  // section only; the URL named it, but the deltas wrote into whichever
  // section was open when they arrived (R69).
  const streamSectionRef = useRef<string | null>(null);

  const saveRevision = trpc.proposals.saveRevision.useMutation({ onError: (e) => toast.error(e.message) });
  const updateSection = trpc.proposals.updateSection.useMutation({
    // The section and text that were SAVED, from the call itself: read from
    // state here, a switch during the save recorded the wrong section.
    onSuccess: (_d, vars) => {
      toast.success("Section saved");
      onRefetch();
      // Snapshot revision after save
      saveRevision.mutate({ proposalId: proposal.id, sectionKey: vars.sectionKey, content: vars.content });
      setEditContent((cur) => (cur === vars.content ? null : cur));
    },
    onError: (e) => toast.error(e.message),
  });

  // Switching sections drops what is in the editor, so it asks first when
  // that is unsaved work or a draft still being written (R69). It used to
  // drop it silently.
  function switchSection(key: string) {
    if (key === activeSection) return;
    const go = () => {
      abortRef.current?.abort();
      streamSectionRef.current = null;
      setGenerating(false);
      setActiveSection(key);
      setEditContent(null);
      setPreview(null);
      setUsed(null);
    };
    if (!dirty && !generating && preview === null) { go(); return; }
    const label = plan.find((s) => s.key === activeSection)?.label ?? "this section";
    confirmAction({
      title: `Discard your changes to ${label}?`,
      description: generating
        ? "The AI draft is still being written. Switching stops it and drops what it has written so far."
        : dirty
          ? "You have unsaved changes in this section. Switching drops them — save first to keep them."
          : "The AI draft has not been used yet. Switching drops it — choose Replace or Append first to keep it.",
      confirmLabel: "Discard and switch",
    }, go);
  }

  // Streaming generation via /api/proposals/:id/section/:key/stream. The
  // server builds the brief from the proposal, the library and the sections
  // already written; the text streams into the preview, and the writer
  // chooses what to do with it. mode "refine" revises the editor's text
  // following the instruction typed beside the preview.
  async function handleGenerate(mode: "draft" | "refine" = "draft") {
    if (locked) return;
    const instruction = refineText.trim();
    if (mode === "refine" && !instruction) return;
    // Cancel any in-flight stream
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const sectionKey = activeSection;
    streamSectionRef.current = sectionKey;

    // A draft already waiting stays until the new one has words.
    const before = { preview, used, cut };
    const here = () => streamSectionRef.current === sectionKey && abortRef.current === controller;
    let began = false;
    setGenerating(true);
    setPreview("");
    setUsed(null);
    setCut(false);
    try {
      const { text, end } = await readAiStream(`/api/proposals/${proposal.id}/section/${sectionKey}/stream`, {
        // What is in the editor now, saved or not, for a refine or a rewrite.
        body: { mode, instruction: mode === "refine" ? instruction : undefined, currentDraft: currentContent || undefined },
        signal: controller.signal,
        // Only into the section this stream was started for.
        onText: (soFar) => { if (here()) { began = true; setPreview(soFar); } },
      });
      if (here()) {
        setPreview(cleanDraftHtml(text));
        setUsed((end.used as DraftUsed | undefined) ?? null);
        if (mode === "refine") setRefineText("");
      }
    } catch (err) {
      if (!controller.signal.aborted) toast.error(err instanceof Error ? err.message : "Generation failed");
      // An empty draft had a Replace button, and that emptied the section.
      if (here()) { if (began) setCut(true); else { setPreview(before.preview); setUsed(before.used); setCut(before.cut); } }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setGenerating(false);
      }
    }
  }

  function handleStop() {
    abortRef.current?.abort();
    setGenerating(false);
  }

  // Replace puts the draft in the editor; Append adds it after what is
  // there. Neither saves: the writer reviews and presses Save.
  function usePreview(how: "replace" | "append") {
    if (preview === null || locked) return;
    const draft = cleanDraftHtml(preview);
    setEditContent(how === "append" && currentContent.trim() ? `${currentContent}\n${draft}` : draft);
    setPreview(null);
  }

  const openConfirms = useMemo(() => confirmPlaceholders(currentContent), [currentContent]);

  function handleSave() {
    if (editContent === null || locked) return;
    updateSection.mutate({ proposalId: proposal.id, sectionKey: activeSection, content: editContent });
  }

  return (
    <div className="space-y-4">
    <ProposalBrief proposal={proposal} locked={locked} onRefetch={onRefetch} />
    <BuildPanel proposal={proposal} plan={plan} sectionMap={sectionMap} locked={locked} onRefetch={onRefetch} />
    <ConfirmAnswers proposalId={proposal.id} plan={plan} sectionMap={sectionMap} locked={locked} onRefetch={onRefetch} />
    <div className="flex gap-4 h-full">
      {/* Section nav */}
      <div className="w-44 shrink-0 space-y-0.5">
        {plan.map((s) => {
          const hasContent = !!sectionMap[s.key];
          return (
            <button
              key={s.key}
              onClick={() => switchSection(s.key)}
              className={cn(
                "w-full text-left px-3 py-2 rounded-lg text-sm transition-all flex items-center justify-between gap-1",
                activeSection === s.key
                  ? "bg-primary/15 text-primary font-medium"
                  : "text-muted-foreground hover:text-foreground hover:bg-muted/50",
              )}
            >
              <span className="truncate">{s.label}</span>
              {hasContent && <div className="size-1.5 rounded-full bg-primary shrink-0" />}
            </button>
          );
        })}
        {!locked && (
          <button type="button" onClick={() => setPlanOpen(true)} data-edit-sections=""
            className="mt-2 w-full rounded-lg border border-dashed px-3 py-2 text-left text-xs text-muted-foreground hover:border-primary/50 hover:text-foreground">
            Edit sections
          </button>
        )}
      </div>
      <SectionPlanDialog open={planOpen} onOpenChange={setPlanOpen} proposalId={proposal.id} plan={plan}
        withText={new Set(Object.entries(sectionMap).filter(([, v]) => String(v ?? "").replace(/<[^>]+>/g, "").trim()).map(([k]) => k))}
        onSaved={onRefetch} />

      {/* Editor */}
      <div className="flex-1 flex flex-col gap-3 min-w-0">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-foreground">
            {plan.find((s) => s.key === activeSection)?.label}
          </h3>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => handleGenerate("draft")}
              disabled={generating || locked}
              className="gap-1.5 text-purple-700 dark:text-purple-400 border-purple-500/30 hover:bg-purple-500/10"
            >
              <Sparkles className="size-3.5" />
              {generating ? "Writing..." : currentContent.trim() ? "AI Rewrite" : "AI Draft"}
            </Button>
            {generating && (
              <Button
                variant="ghost"
                size="sm"
                onClick={handleStop}
                className="gap-1.5"
              >
                Stop
              </Button>
            )}
            {editContent !== null && !locked && (
              <Button
                size="sm"
                onClick={handleSave}
                disabled={updateSection.isPending}
                className="bg-primary hover:bg-primary/90 text-primary-foreground gap-1.5"
              >
                <Save className="size-3.5" />
                {updateSection.isPending ? "Saving..." : "Save"}
              </Button>
            )}
          </div>
        </div>
        {locked && (
          <p className="text-xs text-muted-foreground">
            Accepted proposals are locked — this is the content the client accepted, and History keeps a copy of it. Duplicate the proposal to work on a new version.
          </p>
        )}
        {preview !== null && (
          <div className="rounded-lg border border-purple-500/30 bg-purple-500/5 p-3 space-y-2" data-draft-preview="">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-medium text-foreground">
                {generating ? "Writing the draft…" : cut ? "This draft stopped before its end. Nothing changes until you choose." : "AI draft. Nothing changes until you choose."}
              </p>
              {!generating && (
                <div className="flex flex-wrap items-center gap-2">
                  <Button size="sm" onClick={() => usePreview("replace")} className="bg-primary hover:bg-primary/90 text-primary-foreground">Replace</Button>
                  <Button size="sm" variant="outline" onClick={() => usePreview("append")} disabled={!currentContent.trim()}>Append</Button>
                  <Button size="sm" variant="ghost" onClick={() => { setPreview(null); setUsed(null); }}>Discard</Button>
                </div>
              )}
            </div>
            <div
              className="prose max-h-[420px] overflow-y-auto rounded-md bg-background p-3 text-sm"
              dangerouslySetInnerHTML={{ __html: sanitizeEmailHtml(cleanDraftHtml(preview)) }}
            />
            {used && !generating && (
              <p className="text-xs text-muted-foreground">
                Drew on {[
                  used.caseStudies.length > 0 && `case ${used.caseStudies.length === 1 ? "study" : "studies"} ${used.caseStudies.join(", ")}`,
                  used.services > 0 && `${used.services} ${used.services === 1 ? "service" : "services"}`,
                  used.team > 0 && `${used.team} team ${used.team === 1 ? "bio" : "bios"}`,
                  used.winningExamples ? `${used.winningExamples} winning ${used.winningExamples === 1 ? "example" : "examples"}` : null,
                  used.otherSections > 0 && `${used.otherSections} ${used.otherSections === 1 ? "section" : "sections"} already written`,
                  used.instructions && "your instructions",
                ].filter(Boolean).join(" · ") || "the proposal's details only. Add case studies and services in the library for richer drafts"}.
              </p>
            )}
          </div>
        )}
        {!locked && currentContent.trim() && (
          <div className="flex flex-wrap items-center gap-2" data-draft-refine="">
            <Input
              aria-label="How should the AI change this section?"
              placeholder="Ask for a change, e.g. shorter, more about the rollout, warmer tone"
              value={refineText}
              onChange={(e) => setRefineText(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && refineText.trim() && !generating) handleGenerate("refine"); }}
              className="h-9 flex-1 min-w-[12rem] text-sm"
              maxLength={2000}
            />
            <Button size="sm" variant="outline" onClick={() => handleGenerate("refine")} disabled={generating || !refineText.trim()}>
              Refine
            </Button>
          </div>
        )}
        <RichTextEditor
          value={currentContent}
          onChange={(html) => { if (!locked) setEditContent(html); }}
          disabled={locked}
          placeholder={`Write the ${plan.find((s) => s.key === activeSection)?.label} section here, or use AI Draft to write one...`}
          minHeight="400px"
          maxHeight="700px"
          showCount
          className="flex-1"
        />
        {dirty && (
          <p className="text-xs text-amber-700 dark:text-amber-400">Unsaved changes</p>
        )}
        {openConfirms.length > 0 && (
          <div className="rounded-md border border-amber-500/40 bg-amber-500/5 p-3" data-open-confirms="">
            <p className="text-xs font-medium text-foreground">
              {openConfirms.length === 1 ? "1 fact to confirm" : `${openConfirms.length} facts to confirm`} before this goes to the client
            </p>
            <ul className="mt-1 list-disc pl-5 text-xs text-muted-foreground space-y-0.5">
              {openConfirms.map((c) => <li key={c}>{c}</li>)}
            </ul>
            <p className="mt-1 text-xs text-muted-foreground">The AI leaves [CONFIRM: …] where it had no fact to use. Replace each one with the real detail.</p>
          </div>
        )}
      </div>
    </div>
    </div>
  );
}

/**
 * The brief the AI drafts from, beside the sections it drafts (proposals
 * step 1, 2026-12-08): the client's requirements, the win themes (why we
 * win) and this proposal's own instructions. The proposal's details, its
 * milestones and pricing, and the library are read too.
 */
function ProposalBrief({ proposal, locked, onRefetch }: { proposal: any; locked: boolean; onRefetch: () => void }) {
  const initial = () => ({
    requirements: (Array.isArray(proposal.requirements) ? proposal.requirements : []).join("\n"),
    winThemes: proposal.winThemes ?? "",
    aiInstructions: proposal.aiInstructions ?? "",
  });
  const [form, setForm] = useState(initial);
  const [open, setOpen] = useState(() => !proposal.winThemes && !(proposal.requirements ?? []).length);
  useEffect(() => { setForm(initial()); }, [proposal.id, proposal.winThemes, proposal.aiInstructions, JSON.stringify(proposal.requirements ?? [])]);
  const saved = initial();
  const dirty = form.requirements !== saved.requirements || form.winThemes !== saved.winThemes || form.aiInstructions !== saved.aiInstructions;
  useUnsavedChangesGuard(dirty, "The changes to this proposal's brief aren't saved yet. Leave without saving them?");
  const utils = trpc.useUtils();
  // proposals.update is a deal writer (a budget is copied to the deal), so deal reads refresh (R31).
  const update = trpc.proposals.update.useMutation({
    onSuccess: () => { toast.success("Brief saved"); onRefetch(); invalidateDealReads(utils); },
    onError: (e) => toast.error(e.message),
  });
  const filled = [saved.requirements && "requirements", saved.winThemes && "win themes", saved.aiInstructions && "instructions"].filter(Boolean);
  // Read a client brief into this proposal (step 2): its requirements join
  // the list (saved with Save brief); its outline can replace the sections.
  const [readerOpen, setReaderOpen] = useState(false);
  const [suggested, setSuggested] = useState<BriefResult["sections"]>(null);
  function applyReading(r: BriefResult) {
    setReaderOpen(false);
    const have = form.requirements.split(/\r?\n/).map((s: string) => s.trim()).filter(Boolean);
    const seen = new Set(have.map((s: string) => s.toLowerCase()));
    const added = r.requirements.filter((q) => !seen.has(q.toLowerCase()));
    setForm((f) => ({ ...f, requirements: [...have, ...added].join("\n") }));
    setSuggested(r.sections?.length ? r.sections : null);
    toast.success(added.length ? `Added ${added.length} ${added.length === 1 ? "requirement" : "requirements"}. Save the brief to keep them.` : "No new requirements in that brief.");
    onRefetch();
  }
  const useSections = trpc.proposals.setSectionPlan.useMutation({
    onSuccess: () => { toast.success("Sections replaced with the brief's"); setSuggested(null); onRefetch(); },
    onError: (e) => toast.error(e.message),
  });
  const check = trpc.proposals.checkRequirements.useMutation({
    onSuccess: () => { toast.success("Checked the draft against the requirements"); onRefetch(); },
    onError: (e) => toast.error(e.message),
  });
  const result = proposal.requirementCheck as { checkedAt: string; items: Array<{ requirement: string; status: "addressed" | "partial" | "missing"; sectionKey: string | null; evidence: string }> } | null;
  const counts = result ? {
    addressed: result.items.filter((i) => i.status === "addressed").length,
    partial: result.items.filter((i) => i.status === "partial").length,
    missing: result.items.filter((i) => i.status === "missing").length,
  } : null;

  return (
    <div className="rounded-lg border bg-card" data-proposal-brief="">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open}
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left">
        <span>
          <span className="block text-sm font-semibold text-foreground">Brief for the AI</span>
          <span className="block text-xs text-muted-foreground">
            {filled.length ? `Has ${filled.join(", ")}.` : "Add the client's requirements and why you win, and every draft gets sharper."} The AI also reads the details, milestones, pricing and your <Link href="/proposals/library" className="text-primary underline-offset-2 hover:underline" onClick={(e) => e.stopPropagation()}>proposal library</Link>.
          </span>
        </span>
        <span className="text-xs text-muted-foreground shrink-0">{open ? "Hide" : "Edit"}</span>
      </button>
      {open && (
        <div className="space-y-3 border-t px-4 py-3">
          {!locked && (
            <div className="rounded-md border border-dashed p-3" data-brief-read="">
              {readerOpen ? <BriefReader proposalId={proposal.id} onResult={applyReading} /> : (
                <button type="button" className="text-left text-sm" onClick={() => setReaderOpen(true)}>
                  <span className="font-medium text-foreground">Read the client&apos;s brief</span>
                  <span className="block text-xs text-muted-foreground">Upload their RFP or paste their email: the AI lists their requirements and suggests sections, and keeps the brief for drafting.</span>
                </button>
              )}
              {suggested && (
                <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                  <span className="text-muted-foreground">It suggests {suggested.length} sections: {suggested.map((s) => s.label).join(" · ")}</span>
                  <Button size="sm" variant="outline" disabled={useSections.isPending} onClick={() => useSections.mutate({ proposalId: proposal.id, sections: suggested })}>Use these sections</Button>
                  <Button size="sm" variant="ghost" onClick={() => setSuggested(null)}>Keep mine</Button>
                </div>
              )}
            </div>
          )}
          <div>
            <Label htmlFor="brief-requirements">The client's requirements, one per line</Label>
            <Textarea id="brief-requirements" rows={4} value={form.requirements} disabled={locked} maxLength={20000}
              onChange={(e) => setForm((f) => ({ ...f, requirements: e.target.value }))}
              placeholder={"e.g. Go live before the spring term\nIntegrates with our student records system"} className="mt-1" />
          </div>
          <div>
            <Label htmlFor="brief-themes">Win themes: why you win, one per line</Label>
            <Textarea id="brief-themes" rows={3} value={form.winThemes} disabled={locked} maxLength={4000}
              onChange={(e) => setForm((f) => ({ ...f, winThemes: e.target.value }))}
              placeholder={"e.g. Live in 30 days, not a semester\nWe have done this for three peer institutions"} className="mt-1" />
          </div>
          <div>
            <Label htmlFor="brief-instructions">Instructions for this proposal</Label>
            <Textarea id="brief-instructions" rows={2} value={form.aiInstructions} disabled={locked} maxLength={4000}
              onChange={(e) => setForm((f) => ({ ...f, aiInstructions: e.target.value }))}
              placeholder="e.g. The board reads this; keep it non-technical. Don't mention the pilot." className="mt-1" />
          </div>
          {(saved.requirements || result) && (
            <div className="rounded-md border p-3 space-y-2" data-requirement-check="">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-medium text-foreground">
                  {counts ? `Against the draft: ${counts.addressed} addressed, ${counts.partial} partly, ${counts.missing} missing` : "Check whether the draft answers each requirement"}
                  {result && <span className="font-normal text-muted-foreground"> · checked {new Date(result.checkedAt).toLocaleString()}</span>}
                </p>
                <Button size="sm" variant="outline" disabled={check.isPending || dirty} title={dirty ? "Save the brief first" : undefined}
                  onClick={() => check.mutate({ proposalId: proposal.id })}>
                  {check.isPending ? "Checking..." : result ? "Check again" : "Check the draft"}
                </Button>
              </div>
              {result && (
                <ul className="space-y-1 max-h-72 overflow-y-auto text-xs">
                  {result.items.map((it, i) => (
                    <li key={i} className="flex items-start gap-2">
                      <span className={cn("shrink-0 rounded px-1.5 py-0.5 font-medium",
                        it.status === "addressed" ? "bg-emerald-500/15 text-emerald-800 dark:text-emerald-300"
                          : it.status === "partial" ? "bg-amber-500/15 text-amber-800 dark:text-amber-300"
                            : "bg-red-500/15 text-red-700 dark:text-red-300")}>
                        {it.status === "addressed" ? "Addressed" : it.status === "partial" ? "Partly" : "Missing"}
                      </span>
                      <span className="min-w-0">
                        <span className="text-foreground">{it.requirement}</span>
                        {(it.sectionKey || it.evidence) && (
                          <span className="block text-muted-foreground">
                            {it.sectionKey && <>{proposalSectionLabel(it.sectionKey, sectionPlanOf(proposal.sectionPlan))}{it.evidence ? ": " : ""}</>}{it.evidence}
                          </span>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {!locked && (
            <div className="flex justify-end">
              <Button size="sm" disabled={!dirty || update.isPending}
                onClick={() => update.mutate({
                  id: proposal.id,
                  requirements: form.requirements.split(/\r?\n/).map((s: string) => s.trim()).filter(Boolean).slice(0, 100),
                  winThemes: form.winThemes.trim() || null,
                  aiInstructions: form.aiInstructions.trim() || null,
                })}>
                {update.isPending ? "Saving..." : "Save brief"}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

type DraftUsed = { caseStudies: string[]; services: number; team: number; winningExamples?: number; otherSections: number; instructions: boolean };

type BuildStateView = { state: "running" | "done" | "failed"; startedAt: string; finishedAt?: string; total: number; drafted: string[]; skipped: string[]; failed: string[]; error?: string };

/**
 * "Build it for me" (proposals step 2, P4): drafts every section with no
 * text in one run, checks the requirements, and says what is left to
 * confirm. A section with text is never touched; nothing is sent.
 */
function BuildPanel({ proposal, plan, sectionMap, locked, onRefetch }: {
  proposal: any; plan: ProposalSectionDef[]; sectionMap: Record<string, string>; locked: boolean; onRefetch: () => void;
}) {
  const s = proposal.buildState as BuildStateView | null;
  const running = !!s && s.state === "running" && Date.now() - new Date(s.startedAt).getTime() < 30 * 60_000;
  // While it runs, re-read the proposal so drafted sections appear as they land.
  useEffect(() => {
    if (!running) return;
    const t = setInterval(onRefetch, 4000);
    return () => clearInterval(t);
  }, [running, onRefetch]);
  const empty = plan.filter((x) => !String(sectionMap[x.key] ?? "").replace(/<[^>]+>/g, "").trim());
  const build = trpc.proposals.buildAll.useMutation({
    onSuccess: () => { toast.success("Drafting the empty sections. They appear here as they're written."); onRefetch(); },
    onError: (e) => toast.error(e.message),
  });
  const label = (k: string) => plan.find((x) => x.key === k)?.label ?? k;
  if (locked) return null;
  return (
    <div className="rounded-lg border bg-card px-4 py-3" data-build-panel="">
      {running ? (
        <p className="text-sm text-foreground">
          Drafting… {s!.drafted.length + s!.skipped.length + s!.failed.length} of {s!.total} sections done. You can keep working; sections with text are left alone.
        </p>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs text-muted-foreground min-w-0">
            {s && s.state === "done" ? (
              <>Last build: drafted {s.drafted.length ? s.drafted.map(label).join(", ") : "nothing"}{s.skipped.length ? `; left ${s.skipped.length} with text alone` : ""}{s.failed.length ? `; could not draft ${s.failed.map(label).join(", ")}` : ""}.</>
            ) : s && s.state === "failed" ? (
              <>The last build stopped: {s.error ?? "unknown error"}.</>
            ) : (
              <>Draft every empty section in one go, from the brief, the library and what is already written.</>
            )}
          </div>
          <ConfirmButton size="sm" variant="outline" destructive={false} disabled={!empty.length || build.isPending}
            ariaLabel="Build it for me" title={`Draft ${empty.length} empty ${empty.length === 1 ? "section" : "sections"}?`}
            description={`The AI writes ${empty.map((x) => x.label).join(", ")}. Sections that already have text are not touched, each draft is kept in History, and nothing is sent to the client.`}
            confirmLabel="Draft them" count={{ n: empty.length, one: "empty section" }} onConfirm={() => build.mutate({ proposalId: proposal.id })}>
            <Sparkles className="size-3.5" /> {empty.length ? `Build it for me (${empty.length} empty)` : "Every section has text"}
          </ConfirmButton>
        </div>
      )}
    </div>
  );
}

/**
 * Every [CONFIRM: ...] the AI left, across the sections, each with a box
 * for the answer (MissionForge's questions): the answer replaces the
 * placeholder in that section and is saved, with a History copy.
 */
function ConfirmAnswers({ proposalId, plan, sectionMap, locked, onRefetch }: {
  proposalId: number; plan: ProposalSectionDef[]; sectionMap: Record<string, string>; locked: boolean; onRefetch: () => void;
}) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const saveRevision = trpc.proposals.saveRevision.useMutation({ onError: (e) => toast.error(`Filled in, but the History copy was not saved: ${e.message}`) });
  const update = trpc.proposals.updateSection.useMutation({
    onSuccess: (_d, vars) => { toast.success("Filled in"); saveRevision.mutate({ proposalId, sectionKey: vars.sectionKey, content: vars.content }); onRefetch(); },
    onError: (e) => toast.error(e.message),
  });
  const open = plan.flatMap((s) => confirmPlaceholders(sectionMap[s.key]).map((what) => ({ key: s.key, label: s.label, what })));
  if (locked || !open.length) return null;
  function fill(key: string, what: string) {
    const answer = (answers[`${key}::${what}`] ?? "").trim();
    if (!answer) return;
    const content = replaceConfirm(sectionMap[key] ?? "", what, answer);
    update.mutate({ proposalId, sectionKey: key, content });
  }
  return (
    <div className="rounded-lg border border-amber-500/40 bg-amber-500/5 px-4 py-3" data-confirm-answers="">
      <p className="text-sm font-medium text-foreground">{open.length === 1 ? "1 fact to confirm" : `${open.length} facts to confirm`} before this goes to the client</p>
      <ul className="mt-2 space-y-2">
        {open.map(({ key, label, what }) => {
          const id = `${key}::${what}`;
          return (
            <li key={id} className="flex flex-wrap items-center gap-2 text-xs">
              <span className="min-w-[12rem] flex-1"><span className="text-muted-foreground">{label}:</span> <span className="text-foreground">{what}</span></span>
              <Input aria-label={`Answer for ${what} in ${label}`} value={answers[id] ?? ""} maxLength={500}
                onChange={(e) => setAnswers((a) => ({ ...a, [id]: e.target.value }))}
                onKeyDown={(e) => { if (e.key === "Enter") fill(key, what); }}
                placeholder="The real detail" className="h-8 w-56 text-xs" />
              <Button size="sm" variant="outline" disabled={!(answers[id] ?? "").trim() || update.isPending} onClick={() => fill(key, what)}>Fill in</Button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}


/**
 * A proposal's own sections (templates, proposals step 1): rename, reorder,
 * add or remove them, and say what the AI writes in each. A section with
 * text can't be removed until its text is cleared; a manager can save the
 * list as a template for new proposals.
 */
function SectionPlanDialog({ open, onOpenChange, proposalId, plan, withText, onSaved }: {
  open: boolean; onOpenChange: (v: boolean) => void; proposalId: number; plan: ProposalSectionDef[]; withText: Set<string>; onSaved: () => void;
}) {
  const canTemplate = useWorkspaceRole().isManager;
  const [draft, setDraft] = useState<ProposalSectionDef[]>(plan);
  const [templateName, setTemplateName] = useState("");
  useEffect(() => { if (open) setDraft(plan); }, [open, plan]);
  const utils = trpc.useUtils();
  const save = trpc.proposals.setSectionPlan.useMutation({
    onSuccess: () => { toast.success("Sections saved"); onSaved(); onOpenChange(false); },
    onError: (e) => toast.error(e.message),
  });
  const asTemplate = trpc.proposalLibrary.templateFromProposal.useMutation({
    onSuccess: () => { toast.success("Saved as a template"); setTemplateName(""); utils.proposalLibrary.templates.invalidate(); },
    onError: (e) => toast.error(e.message),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl max-h-[85dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Sections of this proposal</DialogTitle>
        </DialogHeader>
        <p className="text-xs text-muted-foreground">
          Name each section, say what the AI should write in it and about how long. Text already written stays with its section when you rename or move it.
        </p>
        <SectionPlanEditor value={draft} onChange={setDraft} lockedKeys={withText} />
        {canTemplate && (
          <div className="flex flex-wrap items-center gap-2 border-t pt-3">
            <Input aria-label="Template name" placeholder="Template name (uses the sections as last saved)" value={templateName}
              onChange={(e) => setTemplateName(e.target.value)} maxLength={160} className="h-9 flex-1 min-w-[12rem]" />
            <Button size="sm" variant="outline" disabled={!templateName.trim() || asTemplate.isPending}
              onClick={() => asTemplate.mutate({ proposalId, name: templateName.trim() })}>Save as template</Button>
          </div>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={save.isPending} onClick={() => save.mutate({ proposalId, sections: draft })}>
            {save.isPending ? "Saving..." : "Save sections"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── Timeline Tab ──────────────────────────────────────────────────────────────
function TimelineTab({ proposal, milestones, onRefetch }: { proposal: any; milestones: any[]; onRefetch: () => void }) {
  const [addOpen, setAddOpen] = useState(false);
  const [editMilestone, setEditMilestone] = useState<any | null>(null);
  const [form, setForm] = useState({ name: "", milestoneDate: "", description: "", owner: "our_team" as "our_team" | "client" | "both" });

  const upsert = trpc.proposals.upsertMilestone.useMutation({
    onSuccess: () => { toast.success("Milestone saved"); onRefetch(); setAddOpen(false); setEditMilestone(null); resetForm(); },
    onError: (e) => toast.error(e.message),
  });

  const deleteMilestone = trpc.proposals.deleteMilestone.useMutation({
    onSuccess: () => { toast.success("Milestone deleted"); onRefetch(); },
    onError: (e) => toast.error(e.message),
  });

  function resetForm() {
    setForm({ name: "", milestoneDate: "", description: "", owner: "our_team" });
  }

  function openEdit(m: any) {
    setEditMilestone(m);
    setForm({
      name: m.name,
      milestoneDate: storedToCalendarDate(m.milestoneDate) ?? "",
      description: m.description ?? "",
      owner: m.owner,
    });
    setAddOpen(true);
  }

  function handleSubmit() {
    upsert.mutate({
      proposalId: proposal.id,
      id: editMilestone?.id,
      name: form.name,
      milestoneDate: form.milestoneDate || undefined,
      description: form.description || undefined,
      owner: form.owner,
      sortOrder: editMilestone?.sortOrder ?? milestones.length,
    });
  }

  const ownerColors = { our_team: "bg-teal-500/15 text-teal-700 dark:text-teal-400", client: "bg-blue-500/15 text-blue-700 dark:text-blue-400", both: "bg-purple-500/15 text-purple-700 dark:text-purple-400" };
  // "our_team" is the proposing company (it was "lsi_media" before migration 0450);
  // display it tenant-neutrally (multi-company requirement).
  const ownerLabels = { our_team: "Our Team", client: "Client", both: "Both" };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="font-semibold">Project Milestones</h3>
        <Button
          size="sm"
          onClick={() => { resetForm(); setEditMilestone(null); setAddOpen(true); }}
          className="bg-primary hover:bg-primary/90 text-primary-foreground gap-1.5"
        >
          <Plus className="size-3.5" />
          Add Milestone
        </Button>
      </div>

      {milestones.length === 0 ? (
        <div className="text-center py-12 text-muted-foreground">
          <Calendar className="size-10 mx-auto mb-3 opacity-30" />
          <p>No milestones yet. Add your first milestone to build the project timeline.</p>
        </div>
      ) : (
        <>
          {/* Visual timeline (read-only) — provides the at-a-glance view. */}
          <div className="rounded-xl border border-border bg-card/40 p-5 mb-2">
            <ProposalTimeline milestones={milestones as never} />
          </div>
          {/* Editable milestone list below */}
          <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wider px-1 mb-1">
            Edit milestones
          </div>
        <div className="space-y-2">
          {milestones.map((m, idx) => (
            <div key={m.id} className="flex items-start gap-3 bg-card border border-border rounded-lg px-4 py-3">
              <div className="flex flex-col items-center gap-1 shrink-0">
                <div className="size-7 rounded-full bg-primary/20 text-primary flex items-center justify-center text-xs font-bold">
                  {idx + 1}
                </div>
                {idx < milestones.length - 1 && <div className="w-px h-4 bg-border" />}
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 mb-0.5">
                  <span className="font-medium text-sm">{m.name}</span>
                  <span className={cn("text-xs px-1.5 py-0.5 rounded-full", ownerColors[m.owner as keyof typeof ownerColors])}>
                    {ownerLabels[m.owner as keyof typeof ownerLabels]}
                  </span>
                </div>
                {m.milestoneDate && (
                  <p className="text-xs text-muted-foreground flex items-center gap-1">
                    <Calendar className="size-3" />
                    {new Date(m.milestoneDate).toLocaleDateString()}
                  </p>
                )}
                {m.description && <p className="text-xs text-muted-foreground mt-0.5">{m.description}</p>}
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <Button aria-label="Edit milestone" variant="ghost" size="icon" className="size-7" onClick={() => openEdit(m)}>
                  <Edit2 className="size-3.5" />
                </Button>
                {/* Asks first (R76): one click removed a milestone the
                    client's portal shows, with no undo. */}
                <ConfirmButton ariaLabel="Delete milestone"
                  variant="ghost"
                  size="icon"
                  className="size-7 text-red-400 hover:text-red-300"
                  title={`Delete the milestone "${m.name}"?`}
                  description="It is removed from this proposal's timeline and from the client's portal. This can't be undone."
                  confirmLabel="Delete"
                  onConfirm={() => deleteMilestone.mutate({ proposalId: proposal.id, milestoneId: m.id })}
                >
                  <Trash2 className="size-3.5" />
                </ConfirmButton>
              </div>
            </div>
          ))}
        </div>
        </>
      )}

      <Dialog open={addOpen} onOpenChange={(o) => { if (!o) { setAddOpen(false); setEditMilestone(null); resetForm(); } }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{editMilestone ? "Edit Milestone" : "Add Milestone"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Milestone Name *</Label>
              <Input aria-label="Milestone Name" value={form.name} onChange={(e) => setForm(f => ({ ...f, name: e.target.value }))} className="mt-1" placeholder="e.g. Kickoff Meeting" />
            </div>
            <div>
              <Label>Date</Label>
              <Input aria-label="Date" type="date" value={form.milestoneDate} onChange={(e) => setForm(f => ({ ...f, milestoneDate: e.target.value }))} className="mt-1" />
            </div>
            <div>
              <Label>Owner</Label>
              <Select value={form.owner} onValueChange={(v: any) => setForm(f => ({ ...f, owner: v }))}>
                <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="our_team">Our Team</SelectItem>
                  <SelectItem value="client">Client</SelectItem>
                  <SelectItem value="both">Both</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Description</Label>
              <Textarea aria-label="Description" value={form.description} onChange={(e) => setForm(f => ({ ...f, description: e.target.value }))} className="mt-1" placeholder="Optional notes..." />
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => { setAddOpen(false); setEditMilestone(null); resetForm(); }}>Cancel</Button>
            <Button
              onClick={handleSubmit}
              disabled={!form.name.trim() || upsert.isPending}
              className="bg-primary hover:bg-primary/90 text-primary-foreground"
            >
              {upsert.isPending ? "Saving..." : editMilestone ? "Update" : "Add"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

const PROPOSAL_TABS = ["overview", "content", "pricing", "timeline", "feedback", "history", "review", "share"] as const;

// ── Feedback Tab ──────────────────────────────────────────────────────────────
function FeedbackTab({ feedback }: { feedback: any[] }) {
  return (
    <div className="space-y-4">
      {/* The portal's "Request changes" tab writes these (F48). */}
      <h3 className="font-semibold">Change requests from the client</h3>
      {feedback.length === 0 ? (
        <div className="text-center py-12 text-muted-foreground">
          <MessageSquare className="size-10 mx-auto mb-3 opacity-30" />
          <p>No change requests yet. The client asks for changes from the Request changes tab on the proposal link.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {feedback.map((f) => (
            <div key={f.id} className="bg-card border border-border rounded-lg px-4 py-3">
              <div className="flex items-center justify-between mb-1.5">
                <div className="flex items-center gap-2">
                  <div className="size-7 rounded-full bg-primary/20 text-primary flex items-center justify-center text-xs font-bold">
                    {f.authorName.slice(0, 1).toUpperCase()}
                  </div>
                  <div>
                    <span className="text-sm font-medium">{f.authorName}</span>
                    {f.authorEmail && <span className="text-xs text-muted-foreground ml-1.5">{f.authorEmail}</span>}
                  </div>
                </div>
                <span className="text-xs text-muted-foreground">
                  {new Date(f.createdAt).toLocaleDateString()}
                </span>
              </div>
              <p className="text-sm text-foreground leading-relaxed">{f.message}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Share Tab ─────────────────────────────────────────────────────────────────
function ShareTab({ proposal, onRefetch }: { proposal: any; onRefetch: () => void }) {
  const { current } = useWorkspace();
  const [copied, setCopied] = useState(false);
  const [sendDialogOpen, setSendDialogOpen] = useState(false);
  const [personalMessage, setPersonalMessage] = useState("");
  // Send-from picker: "auto" lets the server pick the workspace default,
  // otherwise it's the sendingAccount.id we want to send through.
  const [selectedAccountId, setSelectedAccountId] = useState<"auto" | number>("auto");
  const [showPreview, setShowPreview] = useState(false);

  // The list the send itself picks from, in its order (audit 2026-10-20, R70):
  // sendingAccounts.list held disabled mailboxes and left out connected ones,
  // so "Auto (x)" could name a mailbox the send would never use.
  const { data: sendingAccounts } = trpc.proposals.listSendingAccounts.useQuery();

  const generateLink = trpc.proposals.generateShareLink.useMutation({
    onSuccess: () => { toast.success("Share link generated"); onRefetch(); },
    onError: (e) => toast.error(e.message),
  });

  const sendToClient = trpc.proposals.sendToClient.useMutation({
    onSuccess: (data) => {
      if (data.emailSent) {
        toast.success(data.deliveryNote ?? `Email sent to ${proposal.clientEmail}`);
      } else {
        toast.error(data.deliveryNote ?? "The email did not go, so the proposal is not marked as sent.", { duration: 12000 });
      }
      setSendDialogOpen(false);
      setPersonalMessage("");
      onRefetch();
    },
    onError: (e) => toast.error(e.message),
  });

  const shareUrl = proposal.shareToken
    ? `${window.location.origin}/p/${proposal.shareToken}`
    : null;

  function handleCopy() {
    if (!shareUrl) return;
    navigator.clipboard.writeText(shareUrl).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }

  function handleSendToClient() {
    sendToClient.mutate({
      id: proposal.id,
      origin: window.location.origin,
      message: personalMessage || undefined,
      sendingAccountId: selectedAccountId !== "auto" ? (selectedAccountId as number) : undefined,
    });
  }

  const hasClientEmail = !!proposal.clientEmail;
  const previewHtml = [
    '<div style="font-family:sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#111827;background:#fff">',
    `<div style="margin-bottom:16px"><span style="font-size:12px;font-weight:600;color:#14b8a6;text-transform:uppercase">${current?.name ?? ""}</span></div>`,
    '<h2 style="margin:0 0 8px;font-size:18px;font-weight:700">You have a new proposal to review</h2>',
    `<p style="margin:0 0 12px;color:#6b7280">Hi ${escapeHtml(proposal.greeting)},</p>`,
    `<p style="margin:0 0 12px;color:#374151">A proposal has been shared: <strong>${escapeHtml(proposal.title)}</strong>.</p>`,
    messageHtml(personalMessage) ? `<div style="padding:10px 14px;background:#f9fafb;border-left:3px solid #14b8a6;border-radius:4px;font-style:italic;color:#374151">${messageHtml(personalMessage)}</div>` : "",
    `<p style="margin:16px 0"><a href="${shareUrl ?? "#"}" style="display:inline-block;background:#0f766e;color:#fff;padding:10px 20px;border-radius:6px;text-decoration:none;font-weight:600">View Proposal</a></p>`,
    '<hr style="border:none;border-top:1px solid #e5e7eb;margin:16px 0">',
    '<p style="color:#9ca3af;font-size:11px">You can view the proposal without creating an account.</p>',
    '</div>',
  ].join("");

  return (
    <div className="space-y-6 max-w-lg">
      <div>
        <h3 className="font-semibold mb-1">Client Portal Link</h3>
        <p className="text-sm text-muted-foreground">
          Share this link with your client. They can view the proposal and submit feedback without needing an account.
        </p>
      </div>

      {shareUrl ? (
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <Input aria-label="Share link" value={shareUrl} readOnly className="font-mono text-xs" />
            <Button aria-label={copied ? "Copied" : "Copy link"}
              variant="outline"
              size="icon"
              onClick={handleCopy}
              className={cn(copied && "text-emerald-700 dark:text-emerald-400 border-emerald-500/30")}
            >
              {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
            </Button>
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              onClick={() => setSendDialogOpen(true)}
              disabled={!hasClientEmail}
              className="bg-primary hover:bg-primary/90 text-primary-foreground gap-1.5"
              title={hasClientEmail ? undefined : "Add a client email in the Overview tab first"}
            >
              <Send className="size-3.5" />
              Send to Client
            </Button>
            {/* Asks first (audit 2026-10-20, R76): a new link retires the old
                one, so every email already sent to the client stops working. */}
            <ConfirmButton
              variant="outline"
              size="sm"
              onConfirm={() => generateLink.mutate({ id: proposal.id })}
              disabled={generateLink.isPending}
              className="gap-1.5 text-amber-800 dark:text-amber-400 border-amber-500/30 hover:bg-amber-500/10"
              title="Replace the client link?"
              description={proposal.sentAt
                ? "The link already emailed to the client stops working. They will need the new link, so you will have to send it again."
                : "The current link stops working. Anyone you shared it with will need the new one."}
              confirmLabel="Replace link"
            >
              <RotateCcw className="size-3.5" />
              Regenerate Link
            </ConfirmButton>
          </div>
          {!hasClientEmail && (
            <p className="text-xs text-amber-700 dark:text-amber-400">
              Add a client email address in the Overview tab to enable "Send to Client".
            </p>
          )}
          {proposal.sentAt && (
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <CheckCircle2 className="size-3 text-emerald-600 shrink-0" />
              Last sent {new Date(proposal.sentAt).toLocaleString()}
              {proposal.clientEmail && (
                <span className="text-muted-foreground">to {proposal.clientEmail}</span>
              )}
              <button
                type="button"
                onClick={() => setSendDialogOpen(true)}
                disabled={!hasClientEmail}
                className="ml-1 text-primary hover:text-primary/80 underline underline-offset-2 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                Resend
              </button>
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            Regenerating the link will invalidate the old one.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          <Button
            onClick={() => generateLink.mutate({ id: proposal.id })}
            disabled={generateLink.isPending}
            className="bg-primary hover:bg-primary/90 text-primary-foreground gap-1.5"
          >
            <Link2 className="size-4" />
            {generateLink.isPending ? "Generating..." : "Generate Share Link"}
          </Button>
          <p className="text-xs text-muted-foreground">
            Generate a link first, then you can send it directly to the client.
          </p>
        </div>
      )}

      <div className="bg-muted/40 rounded-lg border border-border p-4 text-sm space-y-2">
        <p className="font-medium text-foreground">What the client sees:</p>
        <ul className="text-muted-foreground space-y-1 text-xs">
          <li>• Proposal title, client info, and project details</li>
          <li>• All content sections (Executive Summary, Approach, Pricing, etc.)</li>
          <li>• Project timeline milestones</li>
          <li>• A feedback form to submit questions or comments</li>
        </ul>
      </div>

      {/* Send to Client dialog */}
      <Dialog open={sendDialogOpen} onOpenChange={(open) => { setSendDialogOpen(open); if (!open) { setPersonalMessage(""); setSelectedAccountId("auto"); setShowPreview(false); } }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Send Proposal to Client</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            {/* Recipient */}
            <div className="bg-muted/40 rounded-lg p-3 border border-border text-sm">
              <p className="text-muted-foreground text-xs mb-1">Sending to</p>
              <p className="font-medium">{proposal.clientName}</p>
              <p className="text-primary text-xs">{proposal.clientEmail}</p>
            </div>
            {/* What isn't ready yet (MissionForge review P5); only the problems. */}
            {sendDialogOpen && <ReadinessList proposalId={proposal.id} compact />}
            {/* Sending account picker */}
            <div>
              <Label className="text-xs text-muted-foreground mb-1.5 block">Send from</Label>
              <Select
                value={String(selectedAccountId)}
                onValueChange={(v) => setSelectedAccountId(v === "auto" ? "auto" : Number(v))}
              >
                <SelectTrigger className="text-sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="auto">
                    {sendingAccounts && sendingAccounts.length > 0
                      ? `Auto (${sendingAccounts[0].fromEmail})`
                      : "Auto (workspace default)"}
                  </SelectItem>
                  {sendingAccounts?.map((acc) => (
                    <SelectItem key={acc.id} value={String(acc.id)}>
                      {acc.name} — {acc.fromEmail}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {(!sendingAccounts || sendingAccounts.length === 0) && (
                <p className="text-xs text-amber-800 dark:text-amber-400 mt-1">
                  No connected accounts found. Connect one in My Mailbox or configure SMTP in Settings.
                </p>
              )}
            </div>
            {/* Personal message */}
            <div>
              <Label>Personal message (optional)</Label>
              <RichTextEditor
                value={personalMessage}
                onChange={(html) => setPersonalMessage(html)}
                placeholder="Add a personal note to include in the email..."
                minHeight="80px"
                maxHeight="200px"
                compact
                className="mt-1"
              />
            </div>
            {/* Email preview toggle */}
            <div>
              <button
                type="button"
                className="flex items-center gap-1.5 text-xs text-primary hover:text-primary/80 transition-colors"
                onClick={() => setShowPreview(!showPreview)}
              >
                <Eye className="size-3.5" />
                {showPreview ? "Hide preview" : "Preview email"}
              </button>
              {showPreview && (
                <div className="mt-2 border border-border rounded-lg overflow-hidden max-h-64 overflow-y-auto">
                  <iframe
                    srcDoc={previewHtml}
                    sandbox=""
                    className="w-full"
                    style={{ height: "240px", border: "none" }}
                    title="Email preview"
                  />
                </div>
              )}
            </div>
            {/* Info */}
            <div className="bg-blue-500/10 border border-blue-500/20 rounded-lg p-3 text-xs text-blue-800 dark:text-blue-300">
              <p className="font-medium mb-1">This will also:</p>
              <ul className="space-y-0.5 text-blue-800 dark:text-blue-300/80">
                <li>• Send an email with the portal link to the client</li>
                <li>• Mark the proposal status as <strong>Sent</strong> once the email has gone</li>
              </ul>
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => { setSendDialogOpen(false); setPersonalMessage(""); setSelectedAccountId("auto"); setShowPreview(false); }}>
              Cancel
            </Button>
            <Button
              onClick={handleSendToClient}
              disabled={sendToClient.isPending}
              className="bg-primary hover:bg-primary/90 text-primary-foreground gap-1.5"
            >
              <Send className="size-3.5" />
              {sendToClient.isPending ? "Sending..." : "Send Proposal"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ── Main detail page ──────────────────────────────────────────────────────────
function EngagementScoreBadge({ score }: { score: number }) {
  const { label, className } = score >= 80
    ? { label: "Hot", className: "bg-red-500/20 text-red-700 dark:text-red-400 border-red-500/30" }
    : score >= 40
    ? { label: "Warm", className: "bg-amber-500/20 text-amber-800 dark:text-amber-400 border-amber-500/30" }
    : { label: "Cold", className: "bg-blue-500/20 text-blue-700 dark:text-blue-400 border-blue-500/30" };
  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold border ${className}`}
      title={`Engagement score: ${score}/100`}
    >
      <span className="size-2 rounded-full bg-current opacity-80" />
      {label} · {score}/100
    </span>
  );
}


// ── Score Sparkline ───────────────────────────────────────────────────────────
function ScoreSparkline({ proposalId }: { proposalId: number }) {
  const { current } = useWorkspace();
  const { data: history } = trpc.proposals.getScoreHistory.useQuery(
    { proposalId },
    { enabled: !!current && proposalId > 0 },
  );
  // Background bookkeeping, attempted once a day (below): a missed snapshot is a
  // gap in a trend line, not something to interrupt the reader with.
  const snapshotMutation = trpc.proposals.snapshotScore.useMutation({ meta: { silentError: true } });

  /**
   * The day's score snapshot — at most ONE attempt per proposal per day per
   * browser, from an effect (audit 2026-10-20, L1).
   *
   * This fired the write from inside render, and on a failure it fired again on
   * every render: dozens of requests and error toasts per visit, on every tab of
   * the page, for anyone who merely opened it (a viewer included). A failed
   * attempt is not retried until tomorrow, and a missed snapshot is a gap in a
   * trend line, so it fails quietly.
   */
  const attempted = useRef(false);
  const lastEntryAt = history?.[0]?.createdAt;
  useEffect(() => {
    if (history === undefined || attempted.current) return;
    const today = new Date().toDateString();
    if (lastEntryAt && new Date(lastEntryAt).toDateString() === today) return;
    const key = `usip:proposalScoreSnapshot:${proposalId}`;
    try {
      if (window.localStorage.getItem(key) === today) return;
      window.localStorage.setItem(key, today);
    } catch { /* no storage: the ref alone limits it to once per visit */ }
    attempted.current = true;
    snapshotMutation.mutate({ proposalId });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [history === undefined, lastEntryAt, proposalId]);

  if (!history || history.length < 2) return null;

  // Reverse to chronological order for the chart
  const chartData = [...history].reverse().map((h, i) => ({
    day: i + 1,
    score: h.score,
    date: new Date(h.createdAt).toLocaleDateString(undefined, { ...clearYear(h.createdAt), month: "short", day: "numeric" }),
  }));

  return (
    <div className="flex items-center gap-1.5" title="Engagement score trend (last 30 days)">
      <span className="text-xs text-muted-foreground hidden sm:block">Trend</span>
      <div className="w-20 h-6">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={chartData} margin={{ top: 2, right: 2, bottom: 2, left: 2 }}>
            <Line
              type="monotone"
              dataKey="score"
              stroke="#14b8a6"
              strokeWidth={1.5}
              dot={false}
              isAnimationActive={false}
            />
            <RechartsTooltip
              content={({ active, payload }) => {
                if (!active || !payload?.length) return null;
                const d = payload[0].payload as { date: string; score: number };
                return (
                  <div className="bg-popover border border-border rounded px-2 py-1 text-xs shadow-md">
                    <span className="text-muted-foreground">{d.date}</span>
                    <span className="ml-2 font-semibold text-primary">{d.score}/100</span>
                  </div>
                );
              }}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
export default function ProposalDetail() {
  const params = useParams<{ id: string }>();
  const [, navigate] = useLocation();
  // In the address, so a notice can open the tab it is about.
  const [tab, pickTab] = useUrlState("tab", urlParam.oneOf(PROPOSAL_TABS, "overview"));
  const setTab = (v: string) => pickTab(v as (typeof PROPOSAL_TABS)[number]);
  const { current } = useWorkspace();
  const proposalId = parseInt(params.id ?? "0", 10);

  const { data, isLoading, error, refetch } = trpc.proposals.get.useQuery(
    { id: proposalId },
    { enabled: !!current && proposalId > 0 },
  );
  // For the exports, which print the price the client sees.
  const pricingQ = trpc.proposals.pricing.useQuery({ proposalId }, { enabled: !!current && proposalId > 0 });
  const { timezone } = useWorkspaceTimezone();
  // A change on any tab refreshes every screen showing the proposal (the
  // list, the deal that links it), not only this one (audit X1.7).
  const utils = trpc.useUtils();
  const refreshProposal = () => invalidateProposalReads(utils);

  const deleteProposal = trpc.proposals.delete.useMutation({
    onSuccess: (r) => {
      recordDeleted(utils, "Proposal deleted", r);
      dropUnsaved();
      navigate("/proposals");
    },
    onError: (e) => toast.error("Failed to delete proposal", { description: e.message }),
  });
  const duplicateMutation = trpc.proposals.duplicate.useMutation({
    onSuccess: (result) => {
      toast.success("Proposal duplicated");
      navigate(`/proposals/${result.id}`);
    },
    onError: (e) => toast.error(e.message),
  });

  if (isLoading) {
    return (
      <div className="p-4 md:p-5 space-y-4">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-4 w-48" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  // A load that FAILED is not a proposal that doesn't exist (audit
  // 2026-10-20, R70): a timeout or a 500 read "Proposal not found", and the
  // only way out was Back. It says it couldn't load, and offers a retry.
  if (error && !isNotFoundError(error)) {
    return (
      <div className="p-4 md:p-5">
        <QueryError what="this proposal" message={error.message} onRetry={() => refetch()} />
      </div>
    );
  }

  if (!data) {
    return (
      <div className="flex flex-col items-center justify-center h-64 text-center p-6">
        <ClipboardList className="size-12 text-muted-foreground/30 mb-3" />
        <p className="text-muted-foreground">Proposal not found</p>
        <Button variant="outline" className="mt-3" onClick={() => navigate("/proposals")}>
          Back to Proposals
        </Button>
      </div>
    );
  }

  const { proposal, sections, milestones, feedback } = data;

  // ── Export handlers ────────────────────────────────────────────────────
  // Convert the server's sections array → keyed map (executive_summary, etc.)
  // so the PDF/DOCX builders can index by section name.
  const sectionMap: Record<string, string> = Object.fromEntries(
    (sections ?? []).map((s) => [s.sectionKey, s.content ?? ""]),
  );

  // Shared printable-proposal shape consumed by both exporters. The
  // "Submitted By" block is branded with the WORKSPACE's company name —
  // never a hardcoded tenant (multi-company requirement).
  const printable = {
    title: proposal.title,
    clientName: proposal.clientName,
    clientEmail: proposal.clientEmail,
    clientWebsite: proposal.clientWebsite,
    projectType: proposal.projectType,
    // Days, not instants: the workspace's deadline day whoever exports it.
    rfpDeadline: deadlineDayOf(proposal.rfpDeadline, timezone) || null,
    completionDate: storedToCalendarDate(proposal.completionDate),
    senderOrg: current?.name,
  };

  // The proposal's sections in order, under its names (templates).
  const exportPlan = sectionPlanOf(proposal.sectionPlan).map((s) => ({ key: s.key, label: s.label }));

  // Map ProposalMilestone (server) → shape both exporters expect.
  const exportMilestones = (milestones ?? []).map((m) => ({
    id: m.id,
    name: m.name,
    milestoneDate: m.milestoneDate,
    description: m.description,
    owner: m.owner,
    sortOrder: m.sortOrder,
  }));

  // The exports left the pricing out and didn't say so (sweep 2026-12-12). A
  // document without its price is not exported as if it were whole.
  const pricingReady = () => {
    if (pricingQ.data) return true;
    toast.error(pricingQ.isLoading ? "The pricing is still loading. Try again in a moment." : "The pricing couldn't be loaded, so nothing was exported. Refresh and try again.");
    return false;
  };

  function handleExportPdf() {
    if (!pricingReady()) return;
    const html = buildPrintHTML({
      proposal: printable,
      sections: sectionMap,
      outline: exportPlan,
      milestones: exportMilestones,
      pricing: pricingQ.data?.current ?? null,
    });
    openPrintWindow(html);
    toast.success("Opening print preview… use Save as PDF to download.");
  }

  async function handleExportDocx() {
    if (!pricingReady()) return;
    try {
      toast.loading("Building Word document…", { id: "docx-export" });
      const filename = await downloadProposalDocx({
        proposal: printable,
        sections: sectionMap,
        outline: exportPlan,
        milestones: exportMilestones,
        pricing: pricingQ.data?.current ?? null,
      });
      toast.success(`Downloaded ${filename}`, { id: "docx-export" });
    } catch (e) {
      console.error("DOCX export failed:", e);
      toast.error(`Word export failed: ${(e as Error).message}`, { id: "docx-export" });
    }
  }

  return (
    <Shell title="Proposal">
    <div className="flex flex-col h-full">
      {/* Header */}
      {/* The buttons wrap under the title on a phone (record phone sweep,
          2026-12-08): in one row Delete sat 78px off the screen. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 md:px-6 py-4 border-b border-border shrink-0">
        <Button aria-label="Back to proposals"
          variant="ghost"
          size="icon"
          onClick={() => navigate("/proposals")}
          className="size-8"
        >
          <ArrowLeft className="size-4" />
        </Button>
        <div className="flex-1 min-w-0 basis-[calc(100%-3.5rem)] md:basis-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h1 className="text-lg font-semibold line-clamp-1" title={proposal.title}>{proposal.title}</h1>
            <StatusBadge status={proposal.status as ProposalStatus} />
            {(proposal as any).engagementScore > 0 && (
              <EngagementScoreBadge score={(proposal as any).engagementScore} />
            )}
            {(proposal as any).extensionCount > 0 && (
              <span
                className="inline-flex items-center gap-1 text-[10px] font-medium text-amber-700 dark:text-amber-400 bg-amber-500/10 border border-amber-500/30 rounded-full px-2 py-0.5"
                title={`${(proposal as any).extensionCount} approved extension${(proposal as any).extensionCount === 1 ? "" : "s"}`}
              >
                <CalendarCheck className="size-3" />
                {(proposal as any).extensionCount === 1 ? "1 Extension" : `${(proposal as any).extensionCount} Extensions`}
              </span>
            )}
          </div>
          <ScoreSparkline proposalId={proposal.id} />
          <p className="text-xs text-muted-foreground mt-0.5">
            {proposal.clientName}
            {clientAbbr(proposal) && ` · ${clientAbbr(proposal)}`}
            {proposal.projectType && ` · ${proposal.projectType}`}
          </p>
        </div>
        {/* Header actions */}
        <Button
          variant="outline"
          size="sm"
          onClick={handleExportPdf}
          className="gap-1.5 shrink-0"
          title="Open print preview — save as PDF from the browser dialog"
        >
          <FileDown className="size-3.5" />
          PDF
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={handleExportDocx}
          className="gap-1.5 shrink-0"
          title="Download as a Microsoft Word document"
        >
          <FileType2 className="size-3.5" />
          Word
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() => duplicateMutation.mutate({ id: proposal.id })}
          disabled={duplicateMutation.isPending}
          className="gap-1.5 shrink-0"
          title="Duplicate this proposal as a new draft"
        >
          <Files className="size-3.5" />
          {duplicateMutation.isPending ? "Duplicating..." : "Duplicate"}
        </Button>
        <ConfirmButton
          variant="outline"
          size="sm"
          onConfirm={() => deleteProposal.mutate({ id: proposal.id })}
          disabled={deleteProposal.isPending}
          className="gap-1.5 shrink-0 text-muted-foreground hover:text-destructive"
          ariaLabel="Permanently delete this proposal"
          title="Delete this proposal?"
          description={`"${proposal.title}" will be permanently deleted, with its sections, milestones and every pricing version. ${OPEN_TASKS_GO} This cannot be undone.`}
          confirmLabel="Delete"
        >
          <Trash2 className="size-3.5" />
          {deleteProposal.isPending ? "Deleting..." : "Delete"}
        </ConfirmButton>
      </div>

      {/* Tabs */}
      {/* Another tab puts the open one away with what was typed in it. */}
      <Tabs value={tab} onValueChange={(v) => askBeforeLeaving(() => setTab(v))} className="flex-1 flex flex-col min-h-0">
        <TabsList className="max-w-full overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden px-4 md:px-6 border-b border-border rounded-none bg-transparent justify-start h-auto pb-0 gap-0 shrink-0">
          {[
            { value: "overview", label: "Overview" },
            { value: "content", label: "Content" },
            // The quote is the proposal's pricing section, versioned (F34).
            { value: "pricing", label: "Pricing" },
            { value: "timeline", label: "Timeline" },
            { value: "feedback", label: `Change requests${feedback.length > 0 ? ` (${feedback.length})` : ""}` },
            { value: "history", label: "History" },
            // MissionForge review P5/P6: ready to send?, the buyer reviews, win/loss.
            { value: "review", label: "Review" },
            { value: "share", label: "Share" },
          ].map((t) => (
            <TabsTrigger
              key={t.value}
              value={t.value}
              className="rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:text-primary data-[state=active]:bg-transparent px-4 py-2.5 text-sm"
            >
              {t.label}
            </TabsTrigger>
          ))}
        </TabsList>

        <div className="flex-1 overflow-y-auto p-6">
          <TabsContent value="overview" className="mt-0">
            <OverviewTab proposal={proposal} onRefetch={refreshProposal} />
          </TabsContent>
          <TabsContent value="content" className="mt-0 h-full">
            <ContentTab proposal={proposal} sections={sections} onRefetch={refreshProposal} />
          </TabsContent>
          <TabsContent value="pricing" className="mt-0">
            <ProposalPricing proposalId={proposal.id} />
          </TabsContent>
          <TabsContent value="timeline" className="mt-0">
            <TimelineTab proposal={proposal} milestones={milestones} onRefetch={refreshProposal} />
          </TabsContent>
          <TabsContent value="feedback" className="mt-0">
            <FeedbackTab feedback={feedback} />
          </TabsContent>
          <TabsContent value="history" className="mt-0">
            <HistoryTab proposalId={proposal.id} plan={sectionPlanOf(proposal.sectionPlan)} />
          </TabsContent>
          <TabsContent value="review" className="mt-0">
            <ProposalReviewTab proposal={proposal} onRefetch={refreshProposal} />
          </TabsContent>
          <TabsContent value="share" className="mt-0">
            <ShareTab proposal={proposal} onRefetch={refreshProposal} />
          </TabsContent>
        </div>
      </Tabs>
    </div>
    </Shell>
  );
}

// ── Pipeline Panel (in OverviewTab) ──────────────────────────────────────────
function PipelinePanel({ proposal, onRefetch }: { proposal: any; onRefetch: () => void }) {
  const [linkDialogOpen, setLinkDialogOpen] = useState(false);
  const [search, setSearch] = useState("");
  const utils = trpc.useUtils();
  // The search runs on the server (audit 2026-10-20, X4.1): the dialog loaded every deal.
  const { data: opportunities } = trpc.opportunities.list.useQuery({ search: search.trim() || undefined, limit: 50 }, { enabled: linkDialogOpen });
  const linkOpp = trpc.proposals.linkOpportunity.useMutation({
    onSuccess: () => {
      toast.success("Deal linked");
      invalidateProposalReads(utils);
      onRefetch();
      setLinkDialogOpen(false);
    },
    onError: (e) => toast.error(e.message),
  });
  const unlinkOpp = trpc.proposals.linkOpportunity.useMutation({
    onSuccess: () => {
      toast.success("Deal unlinked");
      invalidateProposalReads(utils);
      onRefetch();
    },
    onError: (e) => toast.error(e.message),
  });
  // An OPEN deal for the proposal (R26): this called acceptProposal, so
  // creating a deal marked the proposal accepted and the deal won.
  const createAndLink = trpc.proposals.createOpportunity.useMutation({
    onSuccess: () => {
      toast.success("Deal created and linked");
      // A new deal: the board, Deals and the numbers have it too (R31).
      invalidateDealReads(utils);
      onRefetch();
    },
    onError: (e) => toast.error(e.message),
  });
  const filtered = (opportunities ?? []).filter((o: any) =>
    !search || o.name.toLowerCase().includes(search.toLowerCase())
  );
  const hasLinked = !!proposal.linkedOpportunityId;
  // The deal by its name (2027-01-01): this read "Opportunity #5", and View opened the whole board.
  const { data: linked, isLoading: linkedLoading } = trpc.opportunities.getWithRelated.useQuery({ id: proposal.linkedOpportunityId ?? 0 }, { enabled: hasLinked });
  const stageLabel = useStageLabel();
  return (
    <div className="border border-border rounded-lg p-4 space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <TrendingUp className="size-4 text-primary" />
          <span className="text-sm font-medium">Deal</span>
        </div>
        {hasLinked && (
          <Button
            variant="ghost"
            size="sm"
            className="text-xs text-muted-foreground gap-1 h-6 px-2"
            onClick={() => unlinkOpp.mutate({ proposalId: proposal.id, opportunityId: null })}
            disabled={unlinkOpp.isPending}
          >
            <Unlink className="size-3" />
            Unlink
          </Button>
        )}
      </div>
      {hasLinked ? (
        <div className="flex items-center gap-3 bg-primary/10 border border-primary/20 rounded-lg p-3">
          <div className="size-8 rounded-full bg-primary/20 flex items-center justify-center shrink-0">
            <TrendingUp className="size-4 text-primary" />
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium truncate">{linked ? linked.opportunity.name : linkedLoading ? "Loading…" : "This deal can't be found"}</p>
            <p className="text-xs text-muted-foreground">{linked ? `${stageLabel(linked.opportunity.stage)} · ${dealAmount(linked.opportunity.value)}` : linkedLoading ? "" : "It may have been deleted. Unlink it to link another."}</p>
          </div>
          {linked && (
            <Link href={`/opportunities/${linked.opportunity.id}`} className="inline-flex items-center gap-1 text-xs text-primary hover:text-primary/80 transition-colors">
              <ExternalLink className="size-3" />
              Open deal
            </Link>
          )}
        </div>
      ) : (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            No deal linked. Link an existing one or create a new one.
          </p>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5 text-xs"
              onClick={() => setLinkDialogOpen(true)}
            >
              <Link2 className="size-3.5" />
              Link Existing
            </Button>
            {proposal.accountId && (
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5 text-xs text-primary border-primary/30 hover:bg-primary/10"
                onClick={() => createAndLink.mutate({ proposalId: proposal.id })}
                disabled={createAndLink.isPending}
              >
                <Plus className="size-3.5" />
                {createAndLink.isPending ? "Creating..." : "Create & Link"}
              </Button>
            )}
          </div>
        </div>
      )}
      {/* Link Opportunity Dialog */}
      <Dialog open={linkDialogOpen} onOpenChange={setLinkDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Link a deal</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <Input aria-label="Search deals"
              placeholder="Search deals..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="text-sm"
            />
            <div className="space-y-1 max-h-60 overflow-y-auto">
              {filtered.length === 0 ? (
                <p className="text-xs text-muted-foreground text-center py-4">No deals found</p>
              ) : (
                filtered.map((opp: any) => (
                  <button
                    key={opp.id}
                    className="w-full flex items-center gap-3 p-2.5 rounded-lg hover:bg-muted/40 text-left transition-colors"
                    onClick={() => linkOpp.mutate({ proposalId: proposal.id, opportunityId: opp.id })}
                    disabled={linkOpp.isPending}
                  >
                    <div className="size-7 rounded-full bg-primary/15 flex items-center justify-center shrink-0">
                      <TrendingUp className="size-3.5 text-primary" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium truncate">{opp.name}</p>
                      <p className="text-xs text-muted-foreground">{stageLabel(opp.stage)} · {dealAmount(opp.value)}</p>
                    </div>
                  </button>
                ))
              )}
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" size="sm" onClick={() => setLinkDialogOpen(false)}>Cancel</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ── Activity Feed ────────────────────────────────────────────────────────────
function ActivityFeed({ proposalId, dealId }: { proposalId: number; dealId: number | null }) {
  // The context has `current`, not `workspaceId`: gated on the missing field,
  // the feed never loaded (audit 2026-10-20, X3.5).
  const { current } = useWorkspace();
  const [activeFilter, setActiveFilter] = useState<string>("all");
  const { timezone } = useWorkspaceTimezone();
  const [approveOpen, setApproveOpen] = useState(false);
  const [denyOpen, setDenyOpen] = useState(false);
  const [approveDate, setApproveDate] = useState("");
  const [approveNote, setApproveNote] = useState("");
  const [denyReason, setDenyReason] = useState("");
  const utils = trpc.useUtils();
  const approveMutation = trpc.proposals.approveExtension.useMutation({
    onSuccess: (r) => {
      const said = extensionAnswered(true, r);
      toast[said.ok ? "success" : "warning"](said.text);
      setApproveOpen(false);
      setApproveDate("");
      setApproveNote("");
      invalidateProposalReads(utils);
    },
    onError: (e) => toast.error(e.message),
  });
  const denyMutation = trpc.proposals.denyExtension.useMutation({
    onSuccess: (r) => {
      const said = extensionAnswered(false, r);
      toast[said.ok ? "success" : "warning"](said.text);
      setDenyOpen(false);
      setDenyReason("");
      invalidateProposalReads(utils);
    },
    onError: (e) => toast.error(e.message),
  });
  const { data: events, isLoading } = trpc.proposals.listActivity.useQuery(
    { proposalId },
    { enabled: !!current },
  );
  const ACTIVITY_ICONS: Record<string, any> = {
    system: Clock,
    email: Send,
    note: MessageSquare,
    call: User,
    meeting: Calendar,
    stage_change: TrendingUp,
  };
  function getIcon(type: string, subject: string) {
    const s = subject.toLowerCase();
    if (s.includes("opened the proposal email")) return Mail;
    if (s.includes("clicked the proposal link")) return MousePointerClick;
    if (s.includes("sent")) return Send;
    if (s.includes("accepted")) return CheckCircle2;
    if (s.includes("created")) return Plus;
    if (s.includes("updated")) return Edit2;
    if (s.includes("status")) return RotateCcw;
    if (s.includes("restored")) return History;
    if (s.includes("revision")) return AlertCircle;
    if (s.includes("opportunity") || s.includes("pipeline") || s.includes("deal")) return TrendingUp;
    if (type === "note") return MessageSquare;
    if (type === "email") return Send;
    return ACTIVITY_ICONS[type] ?? Clock;
  }
  function getIconColor(type: string, subject: string) {
    const s = subject.toLowerCase();
    if (s.includes("accepted")) return "text-emerald-700 dark:text-emerald-400";
    if (s.includes("opened") || s.includes("clicked")) return "text-blue-700 dark:text-blue-400";
    if (s.includes("revision") || s.includes("not_accepted")) return "text-amber-800 dark:text-amber-400";
    if (s.includes("opportunity") || s.includes("pipeline")) return "text-purple-700 dark:text-purple-400";
    if (type === "note") return "text-sky-700 dark:text-sky-400";
    return "text-teal-700 dark:text-teal-400";
  }
  function isPipelineEvent(subject: string) {
    const s = subject.toLowerCase();
    return s.includes("opportunity") || s.includes("pipeline") || s.includes("deal");
  }
  const FILTER_CHIPS = [
    { key: "all", label: "All" },
    { key: "views", label: "Views" },
    { key: "email", label: "Email" },
    { key: "note", label: "Notes" },
    { key: "system", label: "System" },
    { key: "stage_change", label: "Stage" },
  ];
  const isViewEvent = (ev: any) => {
    const s = (ev.subject ?? "").toLowerCase();
    return s.includes("opened the proposal email") || s.includes("clicked the proposal link");
  };
  const filtered = events
    ? activeFilter === "all"
      ? events
      : activeFilter === "views"
      ? events.filter(isViewEvent)
      : events.filter((ev: any) => ev.type === activeFilter)
    : [];
  if (isLoading) return (
    <div className="space-y-2">
      {[1,2,3].map(i => <Skeleton key={i} className="h-12 rounded-lg" />)}
    </div>
  );
  if (!events || events.length === 0) return (
    <div className="text-center py-6 text-muted-foreground text-sm">
      <Clock className="size-8 mx-auto mb-2 opacity-30" />
      <p>No activity recorded yet.</p>
      <p className="text-xs mt-1">Events like sends, status changes, and edits will appear here.</p>
    </div>
  );
  return (
    <div className="space-y-3">
      {/* Filter chips */}
      <div className="flex flex-wrap gap-1.5">
        {FILTER_CHIPS.map(chip => {
          const count = chip.key === "all"
            ? events.length
            : chip.key === "views"
            ? events.filter(isViewEvent).length
            : events.filter((ev: any) => ev.type === chip.key).length;
          if (chip.key !== "all" && count === 0) return null;
          return (
            <button
              key={chip.key}
              onClick={() => setActiveFilter(chip.key)}
              className={cn(
                "inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium border transition-all",
                activeFilter === chip.key
                  ? "bg-primary/20 border-primary/50 text-primary"
                  : "border-border text-muted-foreground hover:border-primary/30 hover:text-foreground",
              )}
            >
              {chip.label}
              <span className="opacity-60">{count}</span>
            </button>
          );
        })}
      </div>
      {filtered.length === 0 ? (
        <div className="text-center py-4 text-muted-foreground text-xs">
          No {activeFilter} events recorded.
        </div>
      ) : (
        <div className="space-y-1">
          {filtered.map((ev: any, idx: number) => {
            const Icon = getIcon(ev.type, ev.subject ?? "");
            const iconColor = getIconColor(ev.type, ev.subject ?? "");
            return (
              <div key={ev.id} className="flex gap-3 group">
                {/* Timeline spine */}
                <div className="flex flex-col items-center">
                  <div className="size-7 rounded-full bg-muted/60 border border-border flex items-center justify-center shrink-0 mt-0.5">
                    <Icon className={cn("size-3.5", iconColor)} />
                  </div>
                  {idx < filtered.length - 1 && (
                    <div className="w-px flex-1 bg-border mt-1 mb-1 min-h-[12px]" />
                  )}
                </div>
                {/* Content */}
                <div className="pb-3 min-w-0 flex-1">
                  {isPipelineEvent(ev.subject ?? "") ? (
                    <Link href={dealId ? `/opportunities/${dealId}` : "/pipeline"} className="text-sm text-primary hover:text-primary/80 hover:underline underline-offset-2 leading-snug inline-flex items-center gap-1">
                      {ev.subject}
                      <ExternalLink className="size-3 shrink-0" />
                    </Link>
                  ) : (
                    <p className="text-sm text-foreground leading-snug">{ev.subject}</p>
                  )}
                  {ev.body && (
                    <p className="text-xs text-muted-foreground mt-0.5 leading-relaxed">{ev.body}</p>
                  )}
                  {(ev.subject ?? "").toLowerCase().includes("extension requested") && (
                    <div className="flex gap-2 mt-2">
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs gap-1.5 border-emerald-500/40 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/10"
                        onClick={() => setApproveOpen(true)}
                      >
                        <CheckCircle2 className="size-3" />
                        Approve
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs gap-1.5 border-red-500/40 text-red-700 dark:text-red-400 hover:bg-red-500/10"
                        onClick={() => setDenyOpen(true)}
                      >
                        <XCircle className="size-3" />
                        Decline
                      </Button>
                    </div>
                  )}
                  <div className="flex items-center gap-2 mt-1">
                    <span className="text-xs text-muted-foreground">
                      {new Date(ev.occurredAt).toLocaleString()}
                    </span>
                    {ev.actorName && ev.actorName !== "System" && (
                      <>
                        <span className="text-muted-foreground/40 text-xs">·</span>
                        <span className="text-xs text-muted-foreground">{ev.actorName}</span>
                      </>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    {/* Approve Extension Dialog */}
    <Dialog open={approveOpen} onOpenChange={setApproveOpen}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Approve Extension Request</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 py-2">
          <div>
            <Label>New Expiry Date</Label>
            <Input aria-label="New Expiry Date" type="date" value={approveDate} min={zonedDayKey(timezone, Date.now())} onChange={(e) => setApproveDate(e.target.value)} className="mt-1" />
          </div>
          <div>
            <Label>Note to Client <span className="text-muted-foreground font-normal text-xs">(optional)</span></Label>
            <Textarea aria-label="Note to Client"
              value={approveNote}
              onChange={(e) => setApproveNote(e.target.value)}
              placeholder="e.g. We have extended the deadline to accommodate your review timeline."
              className="mt-1 min-h-[70px]"
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setApproveOpen(false)}>Cancel</Button>
          <Button
            className="bg-emerald-600 hover:bg-emerald-700 text-white"
            disabled={!approveDate || approveMutation.isPending}
            onClick={() => approveMutation.mutate({ proposalId, newExpiresAt: approveDate, note: approveNote || undefined })}
          >
            {approveMutation.isPending ? "Approving..." : "Approve & Notify Client"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    {/* Deny Extension Dialog */}
    <Dialog open={denyOpen} onOpenChange={setDenyOpen}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Decline Extension Request</DialogTitle>
        </DialogHeader>
        <div className="py-2">
          <Label>Reason <span className="text-muted-foreground font-normal text-xs">(optional)</span></Label>
          <Textarea aria-label="Reason"
            value={denyReason}
            onChange={(e) => setDenyReason(e.target.value)}
            placeholder="e.g. The proposal terms are time-sensitive and cannot be extended."
            className="mt-1 min-h-[70px]"
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setDenyOpen(false)}>Cancel</Button>
          <Button
            variant="destructive"
            disabled={denyMutation.isPending}
            onClick={() => denyMutation.mutate({ proposalId, reason: denyReason || undefined })}
          >
            {denyMutation.isPending ? "Declining..." : "Decline & Notify Client"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    </div>
  );
}
// ── History Tab ───────────────────────────────────────────────────────────────

function ExpandedRevision({ rev, proposalId, onRestored }: { rev: any; proposalId: number; onRestored: () => void }) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const utils = trpc.useUtils();
  const restore = trpc.proposals.restoreRevision.useMutation({
    onSuccess: (data) => {
      toast.success(`Section "${data.sectionKey.replace(/_/g, " ")}" restored`);
      invalidateProposalReads(utils);
      setConfirmOpen(false);
      onRestored();
    },
    onError: (e) => toast.error(e.message),
  });
  return (
    <>
      <div className="border-t border-border bg-muted/20 p-3 space-y-2">
        {/* The section as it reads, not its HTML source (audit 2026-10-20,
            R91): sections are rich text, and a <pre> printed every tag. */}
        {rev.content
          ? <div className="prose text-xs text-foreground max-h-48 overflow-y-auto"
              dangerouslySetInnerHTML={{ __html: sanitizeEmailHtml(rev.content) }} />
          : <p className="text-xs text-muted-foreground italic">(empty)</p>}
        <div className="flex justify-end">
          <Button
            size="sm"
            variant="outline"
            className="gap-1.5 text-amber-800 dark:text-amber-400 border-amber-500/30 hover:bg-amber-500/10 text-xs h-7"
            onClick={() => setConfirmOpen(true)}
          >
            <RotateCcw className="size-3" />
            Restore this version
          </Button>
        </div>
      </div>
      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="size-4 text-amber-400" />
              Restore Revision?
            </DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            This will overwrite the current content of the <strong>{rev.sectionKey.replace(/_/g, " ")}</strong> section
            with this version from <strong>{new Date(rev.createdAt).toLocaleString()}</strong>.
            A new revision will be saved to preserve the restore point.
          </p>
          <DialogFooter>
            <Button variant="ghost" size="sm" onClick={() => setConfirmOpen(false)}>Cancel</Button>
            <Button
              size="sm"
              onClick={() => restore.mutate({ revisionId: rev.id })}
              disabled={restore.isPending}
              className="bg-amber-600 hover:bg-amber-700 text-white gap-1.5"
            >
              <RotateCcw className="size-3.5" />
              {restore.isPending ? "Restoring..." : "Restore"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function HistoryTab({ proposalId, plan }: { proposalId: number; plan: ProposalSectionDef[] }) {
  const { data: revisions, isLoading, refetch } = trpc.proposals.listRevisions.useQuery({ proposalId });
  const [expanded, setExpanded] = useState<number | null>(null);
  function onRestored() { refetch(); }

  if (isLoading) {
    return (
      <div className="space-y-3">
        {[1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-16 w-full" />
        ))}
      </div>
    );
  }

  if (!revisions || revisions.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-16 text-center">
        <div className="size-12 rounded-full bg-muted/40 flex items-center justify-center mb-3">
          <History className="size-5 text-muted-foreground" />
        </div>
        <p className="text-sm font-medium text-foreground">No revision history yet</p>
        <p className="text-xs text-muted-foreground mt-1">
          Revisions are saved automatically each time you save a content section.
        </p>
      </div>
    );
  }

  // Group by sectionKey for display
  const grouped: Record<string, typeof revisions> = {};
  for (const r of revisions) {
    if (!grouped[r.sectionKey]) grouped[r.sectionKey] = [];
    grouped[r.sectionKey].push(r);
  }

  return (
    <div className="space-y-4 max-w-2xl">
      <div>
        <h3 className="font-semibold mb-0.5">Revision History</h3>
        <p className="text-sm text-muted-foreground">
          Every time a content section is saved, a snapshot is recorded here. Click any entry to view its content.
        </p>
      </div>
      <div className="space-y-2">
        {revisions.map((rev) => (
          <div
            key={rev.id}
            className="border border-border rounded-lg overflow-hidden"
          >
            <button
              className="w-full flex items-center gap-3 p-3 text-left hover:bg-muted/30 transition-colors"
              onClick={() => setExpanded(expanded === rev.id ? null : rev.id)}
            >
              <div className="size-7 rounded-full bg-primary/15 flex items-center justify-center shrink-0">
                <FileText className="size-3.5 text-primary" />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium truncate">
                    {proposalSectionLabel(rev.sectionKey, plan)}
                  </span>
                  <span className="text-xs text-muted-foreground shrink-0">
                    {new Date(rev.createdAt).toLocaleString()}
                  </span>
                </div>
                {rev.savedByName && (
                  <div className="flex items-center gap-1 mt-0.5">
                    <User className="size-3 text-muted-foreground" />
                    <span className="text-xs text-muted-foreground">{rev.savedByName}</span>
                  </div>
                )}
              </div>
              {expanded === rev.id ? (
                <ChevronDown className="size-4 text-muted-foreground shrink-0" />
              ) : (
                <ChevronRight className="size-4 text-muted-foreground shrink-0" />
              )}
            </button>
            {expanded === rev.id && (
              <ExpandedRevision rev={rev} proposalId={proposalId} onRestored={onRestored} />
            )}
          </div>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        Showing {revisions.length} revision{revisions.length !== 1 ? "s" : ""} across {Object.keys(grouped).length} section{Object.keys(grouped).length !== 1 ? "s" : ""}.
      </p>
    </div>
  );
}
