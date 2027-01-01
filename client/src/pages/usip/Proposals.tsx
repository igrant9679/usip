import { PROPOSALS_STRIP } from "@/lib/pageStrips";
import { BriefReader, type BriefResult } from "@/components/usip/BriefReader";
import { DEFAULT_PROPOSAL_SECTIONS, PROJECT_TYPE_SUGGESTIONS } from "@shared/proposalSections";
import { Shell, PageHeader, QueryError, SubNav } from "@/components/usip/Shell";
import { OUTCOME_REASON_LABELS } from "@shared/proposalOutcome";
import { useState, useMemo, useEffect } from "react";
import { extendedExpiry } from "@/lib/localDay";
import { zonedDayKey } from "@shared/availability";
import { useClearOnChange } from "@/hooks/useClearOnChange";
import { useWorkspaceTimezone } from "@/hooks/useWorkspaceTimezone";
import { useLocation, useSearch, Link } from "wouter";
import { trpc } from "@/lib/trpc";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "sonner";
import {
  ClipboardList,
  Plus,
  Search,
  Building2,
  Calendar,
  DollarSign,
  ChevronRight,
  FileText,
  Clock,
  CheckCircle2,
  XCircle,
  RotateCcw,
  Eye,
  AlertTriangle,
  Timer,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  CalendarCheck,
  UserCheck,
  ThumbsUp,
  ThumbsDown,
  AlertCircle,
  Trash2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmButton } from "@/components/usip/Common";
import { invalidateProposalReads } from "@/lib/entityCache";
import { recordDeleted } from "@/lib/recordDeleted";
import { OPEN_TASKS_GO } from "@shared/recordDelete";
import { urlParam, useUrlState } from "@/lib/urlState";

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

// Project type is free text with suggestions (templates, proposals step 1):
// the old list was one marketing agency's services.

// ── New Proposal Wizard ───────────────────────────────────────────────────────
interface WizardProps {
  open: boolean;
  onClose: () => void;
  onCreated: (id: number) => void;
}

function NewProposalWizard({ open, onClose, onCreated }: WizardProps) {
  const { current } = useWorkspace();
  const [step, setStep] = useState(1);
  const [form, setForm] = useState({
    title: "",
    clientName: "",
    clientEmail: "",
    clientWebsite: "",
    orgAbbr: "",
    projectType: "",
    rfpDeadline: "",
    completionDate: "",
    expiresAt: "",
    budget: "",
    description: "",
  });

  // Contacts search for pre-fill
  const [contactSearch, setContactSearch] = useState("");
  // Track which account id to fetch when a contact with accountId is selected
  const [selectedContactAccountId, setSelectedContactAccountId] = useState<number | null>(null);
  // What the proposal is FOR (audit 2026-10-20, R25): the contact picked, their
  // company, and the deal accepting it closes. The wizard sent none of these,
  // so accepting a proposal made here never closed a deal.
  const [linkedContact, setLinkedContact] = useState<{ id: number; name: string } | null>(null);
  const [dealId, setDealId] = useState<number | null>(null);
  const { data: dealOptions } = trpc.proposals.dealOptions.useQuery(
    { accountId: selectedContactAccountId! },
    { enabled: selectedContactAccountId !== null },
  );

  // Use trpc.contacts.list with search param (NOT trpc.contacts.search which doesn't exist)
  const { data: contactResults } = trpc.contacts.list.useQuery(
    { search: contactSearch },
    { enabled: !!current && contactSearch.length >= 2 },
  );

  // Fetch the linked account when a contact with accountId is selected
  const { data: linkedAccount } = trpc.accounts.get.useQuery(
    { id: selectedContactAccountId! },
    { enabled: selectedContactAccountId !== null },
  );

  // When linked account data arrives, fill org name and website into the form
  useEffect(() => {
    if (!linkedAccount) return;
    setForm((f) => ({
      ...f,
      clientName: linkedAccount.name || f.clientName,
      clientWebsite: linkedAccount.domain
        ? `https://${linkedAccount.domain}`
        : f.clientWebsite,
      orgAbbr: f.orgAbbr || linkedAccount.name?.slice(0, 32) || "",
    }));
  }, [linkedAccount]);

  const utils = trpc.useUtils();
  const createMutation = trpc.proposals.create.useMutation({
    onSuccess: (data) => {
      toast.success("Proposal created");
      invalidateProposalReads(utils);
      onCreated(data.id);
      handleClose();
    },
    onError: (e) => toast.error(e.message),
  });

  // Started from the client's brief (proposals step 2): what it found, until created.
  const [brief, setBrief] = useState<BriefResult | null>(null);
  const [briefOpen, setBriefOpen] = useState(false);
  const [useBriefSections, setUseBriefSections] = useState(true);
  function applyBrief(r: BriefResult) {
    setBrief(r);
    setBriefOpen(false);
    setUseBriefSections(!!r.sections?.length);
    // Fills only what is blank: nothing typed is replaced.
    setForm((f) => ({
      ...f,
      title: f.title || r.facts.title || "",
      clientName: f.clientName || r.facts.clientName || "",
      description: f.description || r.facts.summary || "",
      rfpDeadline: f.rfpDeadline || r.facts.deadline || "",
      budget: f.budget || (r.facts.budget != null ? String(r.facts.budget) : ""),
    }));
  }

  function handleClose() {
    setStep(1);
    setBrief(null);
    setBriefOpen(false);
    setForm({ title: "", clientName: "", clientEmail: "", clientWebsite: "", orgAbbr: "", projectType: "", rfpDeadline: "", completionDate: "", expiresAt: "", budget: "", description: "" });
    setContactSearch("");
    setSelectedContactAccountId(null);
    setLinkedContact(null);
    setDealId(null);
    onClose();
  }

  function applyContact(c: any) {
    // Pre-fill contact name and email immediately (contacts have firstName, lastName, email, accountId)
    setForm((f) => ({
      ...f,
      clientName: `${c.firstName ?? ""} ${c.lastName ?? ""}`.trim() || f.clientName,
      clientEmail: c.email || f.clientEmail,
    }));
    setContactSearch("");
    setLinkedContact({ id: c.id, name: `${c.firstName ?? ""} ${c.lastName ?? ""}`.trim() || c.email || `Contact #${c.id}` });
    setDealId(null);
    // If the contact has a linked account, trigger account lookup for org name + website
    setSelectedContactAccountId(c.accountId ?? null);
  }

  function clearContact() {
    setLinkedContact(null);
    setSelectedContactAccountId(null);
    setDealId(null);
  }

  const step1Valid = form.title.trim() && form.clientName.trim();
  // The template whose sections it starts with ("" = the standard eight).
  const templates = trpc.proposalLibrary.templates.useQuery(undefined, { enabled: open });
  const [templateId, setTemplateId] = useState("");

  function handleSubmit() {
    createMutation.mutate({
      title: form.title,
      clientName: form.clientName,
      clientEmail: form.clientEmail || undefined,
      clientWebsite: form.clientWebsite || undefined,
      orgAbbr: form.orgAbbr || undefined,
      projectType: form.projectType || undefined,
      rfpDeadline: form.rfpDeadline || undefined,
      completionDate: form.completionDate || undefined,
      expiresAt: form.expiresAt || undefined,
      budget: form.budget ? parseFloat(form.budget) : undefined,
      description: form.description || undefined,
      contactId: linkedContact?.id,
      accountId: selectedContactAccountId ?? undefined,
      linkedOpportunityId: dealId ?? undefined,
      templateId: templateId ? Number(templateId) : undefined,
      requirements: brief?.requirements.length ? brief.requirements : undefined,
      sectionPlan: brief?.sections?.length && useBriefSections ? brief.sections : undefined,
      briefText: brief?.briefText || undefined,
    });
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && handleClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ClipboardList className="size-5 text-primary" />
            New Proposal — Step {step} of 2
          </DialogTitle>
        </DialogHeader>

        {/* Step indicator */}
        <div className="flex gap-2 mb-1">
          {[1, 2].map((s) => (
            <div
              key={s}
              className={cn(
                "h-1 flex-1 rounded-full transition-colors",
                s <= step ? "bg-primary" : "bg-muted",
              )}
            />
          ))}
        </div>

        {step === 1 && (
          <div className="space-y-4">
            {/* Start from the client's brief (proposals step 2). */}
            <div className="rounded-lg border border-dashed p-3" data-wizard-brief="">
              {brief ? (
                <div className="space-y-1 text-xs">
                  <p className="font-medium text-foreground">
                    From the brief: {brief.requirements.length} {brief.requirements.length === 1 ? "requirement" : "requirements"}
                    {brief.sections?.length ? `, ${brief.sections.length} suggested sections` : ""}. Blank fields below were filled in from it.
                  </p>
                  {!!brief.sections?.length && (
                    <label className="flex items-center gap-2 text-muted-foreground">
                      <input type="checkbox" checked={useBriefSections} onChange={(e) => setUseBriefSections(e.target.checked)} />
                      Use its sections: {brief.sections.map((s) => s.label).join(" · ")}
                    </label>
                  )}
                  <button type="button" className="text-primary hover:underline" onClick={() => setBrief(null)}>Remove the brief</button>
                </div>
              ) : briefOpen ? (
                <BriefReader onResult={applyBrief} />
              ) : (
                <button type="button" className="w-full text-left text-sm" onClick={() => setBriefOpen(true)}>
                  <span className="font-medium text-foreground">Start from the client&apos;s brief</span>
                  <span className="block text-xs text-muted-foreground">Upload their RFP or paste their email: the AI fills in the details, lists their requirements and suggests the sections.</span>
                </button>
              )}
            </div>
            <div>
              <Label>Proposal Title *</Label>
              <Input aria-label="Proposal Title"
                placeholder="e.g. Q3 Digital Marketing Campaign"
                value={form.title}
                onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
                className="mt-1"
              />
            </div>

            {/* Contact search pre-fill */}
            <div>
              <Label>Search Existing Contact (optional)</Label>
              <Input aria-label="Search Existing Contact (optional)"
                placeholder="Type name or email to search contacts..."
                value={contactSearch}
                onChange={(e) => setContactSearch(e.target.value)}
                className="mt-1"
              />
              {contactResults && contactResults.length > 0 && contactSearch.length >= 2 && (
                <div className="border rounded-md mt-1 max-h-36 overflow-y-auto bg-card">
                  {contactResults.slice(0, 5).map((c: any) => (
                    <button
                      key={c.id}
                      className="w-full text-left px-3 py-2 text-sm hover:bg-muted flex items-center gap-2"
                      onClick={() => applyContact(c)}
                    >
                      <Building2 className="size-3.5 text-muted-foreground shrink-0" />
                      <span className="font-medium">{c.firstName} {c.lastName}</span>
                      <span className="text-muted-foreground text-xs truncate">{c.email}</span>
                    </button>
                  ))}
                </div>
              )}
              {linkedContact && (
                <div className="mt-1.5 flex items-center gap-2 text-xs text-muted-foreground">
                  <UserCheck className="size-3.5 shrink-0" />
                  <span className="truncate">
                    For <span className="font-medium text-foreground">{linkedContact.name}</span>
                    {linkedAccount?.name ? <> at <span className="font-medium text-foreground">{linkedAccount.name}</span></> : null}
                  </span>
                  <button type="button" className="ml-auto underline hover:text-foreground" onClick={clearContact}>Clear</button>
                </div>
              )}
            </div>

            {/* The deal accepting this proposal closes won (R25). Only the
                company's open deals: a closed one is never moved. */}
            {selectedContactAccountId !== null && (
              <div>
                <Label htmlFor="proposal-deal">Deal (optional)</Label>
                <select
                  id="proposal-deal"
                  className="mt-1 h-9 w-full rounded-md border bg-background px-2 text-sm"
                  value={dealId ?? ""}
                  onChange={(e) => setDealId(e.target.value ? Number(e.target.value) : null)}
                >
                  <option value="">No deal — accepting creates a won deal for the company</option>
                  {(dealOptions ?? []).map((d) => (
                    <option key={d.id} value={d.id}>{d.name} · {d.stage}</option>
                  ))}
                </select>
                <p className="text-xs text-muted-foreground mt-1">
                  {dealId ? "Accepting the proposal closes this deal as won." : "Pick an open deal and accepting the proposal closes it as won."}
                </p>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Client / Org Name *</Label>
                <Input aria-label="Client / Org Name"
                  placeholder="Acme Corp"
                  value={form.clientName}
                  onChange={(e) => setForm((f) => ({ ...f, clientName: e.target.value }))}
                  className="mt-1"
                />
              </div>
              <div>
                <Label>Org Abbreviation</Label>
                <Input aria-label="Org Abbreviation"
                  placeholder="ACME"
                  maxLength={32}
                  value={form.orgAbbr}
                  onChange={(e) => setForm((f) => ({ ...f, orgAbbr: e.target.value }))}
                  className="mt-1"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Client Email</Label>
                <Input aria-label="Client Email"
                  type="email"
                  placeholder="client@example.com"
                  value={form.clientEmail}
                  onChange={(e) => setForm((f) => ({ ...f, clientEmail: e.target.value }))}
                  className="mt-1"
                />
              </div>
              <div>
                <Label>Client Website</Label>
                <Input aria-label="Client Website"
                  placeholder="https://example.com"
                  value={form.clientWebsite}
                  onChange={(e) => setForm((f) => ({ ...f, clientWebsite: e.target.value }))}
                  className="mt-1"
                />
              </div>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-4">
            <div>
              <Label htmlFor="proposal-template">Sections</Label>
              <Select value={templateId || "standard"} onValueChange={(v) => setTemplateId(v === "standard" ? "" : v)}>
                <SelectTrigger id="proposal-template" className="mt-1">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="standard">Standard: {DEFAULT_PROPOSAL_SECTIONS.length} sections</SelectItem>
                  {(templates.data ?? []).map((t) => (
                    <SelectItem key={t.id} value={String(t.id)}>{t.name}: {t.sections.length} {t.sections.length === 1 ? "section" : "sections"}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="mt-1 text-xs text-muted-foreground">
                Templates live in the <Link href="/proposals/library" className="text-primary hover:underline">proposal library</Link>. You can change a proposal&apos;s sections after.
              </p>
            </div>
            <div>
              <Label htmlFor="proposal-project-type">Project type</Label>
              <Input id="proposal-project-type" list="proposal-project-types" value={form.projectType} maxLength={120}
                onChange={(e) => setForm((f) => ({ ...f, projectType: e.target.value }))}
                placeholder="e.g. Implementation" className="mt-1" />
              <datalist id="proposal-project-types">
                {PROJECT_TYPE_SUGGESTIONS.map((t) => <option key={t} value={t} />)}
              </datalist>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>RFP Deadline</Label>
                <Input aria-label="RFP Deadline"
                  type="date"
                  value={form.rfpDeadline}
                  onChange={(e) => setForm((f) => ({ ...f, rfpDeadline: e.target.value }))}
                  className="mt-1"
                />
              </div>
              <div>
                <Label>Completion Date</Label>
                <Input aria-label="Completion Date"
                  type="date"
                  value={form.completionDate}
                  onChange={(e) => setForm((f) => ({ ...f, completionDate: e.target.value }))}
                  className="mt-1"
                />
              </div>
            </div>
            <div>
              <Label>Proposal Expiry Date <span className="text-muted-foreground font-normal">(optional)</span></Label>
              <Input aria-label="Proposal Expiry Date"
                type="date"
                value={form.expiresAt}
                onChange={(e) => setForm((f) => ({ ...f, expiresAt: e.target.value }))}
                className="mt-1"
              />
              <p className="text-xs text-muted-foreground mt-1">If set, the proposal will be automatically marked as Not Accepted after this date.</p>
            </div>

            <div>
              <Label>Estimated Budget ($)</Label>
              <Input aria-label="Estimated Budget ($)"
                type="number"
                placeholder="50000"
                value={form.budget}
                onChange={(e) => setForm((f) => ({ ...f, budget: e.target.value }))}
                className="mt-1"
              />
            </div>

            <div>
              <Label>Project Description</Label>
              <Textarea aria-label="Project Description"
                placeholder="Brief overview of the project scope and goals..."
                value={form.description}
                onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
                className="mt-1 min-h-[80px]"
              />
            </div>
          </div>
        )}

        <DialogFooter className="gap-2">
          {step === 1 ? (
            <>
              <Button variant="ghost" onClick={handleClose}>Cancel</Button>
              <Button
                onClick={() => setStep(2)}
                disabled={!step1Valid}
                className="bg-primary hover:bg-primary/90 text-primary-foreground"
              >
                Next
              </Button>
            </>
          ) : (
            <>
              <Button variant="ghost" onClick={() => setStep(1)}>Back</Button>
              <Button
                onClick={handleSubmit}
                disabled={createMutation.isPending}
                className="bg-primary hover:bg-primary/90 text-primary-foreground"
              >
                {createMutation.isPending ? "Creating..." : "Create Proposal"}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── Status badge ──────────────────────────────────────────────────────────────────────────────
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

function EngagementBadge({ score }: { score: number }) {
  if (score === 0) return null;
  const { label, className } = score >= 80
    ? { label: "Hot", className: "bg-red-500/20 text-red-700 dark:text-red-400 border-red-500/30" }
    : score >= 40
    ? { label: "Warm", className: "bg-amber-500/20 text-amber-800 dark:text-amber-400 border-amber-500/30" }
    : { label: "Cold", className: "bg-blue-500/20 text-blue-700 dark:text-blue-400 border-blue-500/30" };
  return (
    <span
      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold border ${className}`}
      title={`Engagement score: ${score}/100`}
    >
      <span className="size-1.5 rounded-full bg-current opacity-80" />
      {label} {score}
    </span>
  );
}

// ── Main list page ────────────────────────────────────────────────────────────
/** The dashboard's ?expiryFilter= cohorts, as this page's status filter. */
const LEGACY_EXPIRY_STATUS: Record<string, string> = { expired: "expired_cohort", accepted: "accepted_cohort", active: "active_cohort" };
export default function Proposals() {
  const [, navigate] = useLocation();
  const searchStr = useSearch();
  const { current } = useWorkspace();
  // An expiry picked as a day lasts to the end of that day in the workspace's
  // zone, so today there is the earliest day that has not gone yet.
  const { timezone, isLoading: zoneLoading } = useWorkspaceTimezone();
  const today = zonedDayKey(timezone, Date.now());
  const [wizardOpen, setWizardOpen] = useState(false);
  // Search, status, expiry window and sort live in the address (audit
  // 2026-10-20, U6), so a refresh keeps the view and a link shares it. The
  // dashboard's ?expiryFilter= and ?window= links keep working: expiryFilter
  // picks the status until one is chosen here, which takes its place.
  void searchStr;
  const [search, setSearch] = useUrlState("q", urlParam.string());
  const [statusParam, setStatusParam] = useUrlState("status", urlParam.string());
  const [legacyExpiry, setLegacyExpiry] = useUrlState("expiryFilter", urlParam.string());
  const statusFilter = statusParam || LEGACY_EXPIRY_STATUS[legacyExpiry] || "all";
  const setStatusFilter = (s: string) => { setLegacyExpiry(""); setStatusParam(s === "all" ? "" : s); };
  const [expiryWindow, setExpiryWindow] = useUrlState("window", urlParam.id());
  const [extMgmtOpen, setExtMgmtOpen] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [bulkExpiryOpen, setBulkExpiryOpen] = useState(false);
  const [bulkExpiryDate, setBulkExpiryDate] = useState("");
  const [sortBy, setSortBy] = useUrlState("sort", urlParam.oneOf(["none", "expires_asc", "expires_desc"] as const, "none"));

  const utils = trpc.useUtils();
  const removeProposal = trpc.proposals.delete.useMutation({
    onSuccess: (r) => {
      invalidateProposalReads(utils);
      recordDeleted(utils, "Proposal deleted", r);
    },
    onError: (e) => toast.error("Failed to delete proposal", { description: e.message }),
  });
  const { data: list, isLoading, error: listError, refetch } = trpc.proposals.list.useQuery(undefined, {
    enabled: !!current,
  });
  const bulkSetExpiryMutation = trpc.proposals.bulkSetExpiry.useMutation({
    onSuccess: (data) => {
      toast.success(`Expiry date updated for ${data.updated} proposal${data.updated === 1 ? "" : "s"}`);
      setSelectedIds(new Set());
      setBulkExpiryOpen(false);
      setBulkExpiryDate("");
      refetch();
    },
    onError: (e) => toast.error(e.message),
  });
  const { data: extensionPending, refetch: refetchPending } = trpc.proposals.listExtensionPending.useQuery(
    undefined,
    { enabled: !!current },
  );
  const approveExtMutation = trpc.proposals.approveExtension.useMutation({
    onSuccess: () => { toast.success("Extension approved"); refetch(); refetchPending(); },
    onError: (e) => toast.error(e.message),
  });
  const approveAllExtMutation = trpc.proposals.approveExtensionsBulk.useMutation({
    onSuccess: (r) => { toast[r.failed.length ? "warning" : "success"](`${r.approved} extension${r.approved === 1 ? "" : "s"} approved${r.failed.length ? `, ${r.failed.length} failed` : ""}`); refetch(); refetchPending(); },
    onError: (e) => toast.error(e.message),
  });
  const denyExtMutation = trpc.proposals.denyExtension.useMutation({
    onSuccess: () => { toast.success("Extension declined"); refetch(); refetchPending(); },
    onError: (e) => toast.error(e.message),
  });
  const [approveDialogState, setApproveDialogState] = useState<{ proposalId: number; newDate: string; note: string } | null>(null);
  const [denyDialogState, setDenyDialogState] = useState<{ proposalId: number; reason: string } | null>(null);
  function formatPendingSince(requestedAt: Date): { label: string; isOverdue: boolean } {
    const diffMs = Date.now() - new Date(requestedAt).getTime();
    const diffH = Math.floor(diffMs / (1000 * 60 * 60));
    const diffD = Math.floor(diffH / 24);
    const isOverdue = diffH >= 48;
    const label = diffD >= 1 ? `${diffD}d ago` : `${diffH}h ago`;
    return { label, isOverdue };
  }
  function toggleSelect(id: number) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function toggleSelectAll() {
    if (selectedIds.size === filtered.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filtered.map((p) => p.id)));
    }
  }

  const filtered = useMemo(() => {
    if (!list) return [];
    const result = list.filter((p) => {
      const matchSearch =
        !search ||
        p.title.toLowerCase().includes(search.toLowerCase()) ||
        p.clientName.toLowerCase().includes(search.toLowerCase());
      const now = Date.now();
      const windowMs = expiryWindow ? expiryWindow * 24 * 60 * 60 * 1000 : null;
      const windowStart = windowMs ? now - windowMs : null;
      const matchStatus =
        statusFilter === "all"
          ? true
          : statusFilter === "stale"
          ? !!(p as any).isStale
          : statusFilter === "expiring_soon"
          ? !!(p as any).isExpiringSoon
          : statusFilter === "expired_cohort"
          ? (p as any).expiresAt &&
            new Date((p as any).expiresAt).getTime() < now &&
            p.status !== "accepted" &&
            (!windowStart || (p.createdAt && new Date(p.createdAt).getTime() >= windowStart))
          : statusFilter === "accepted_cohort"
          ? p.status === "accepted" &&
            (!windowStart || (p.createdAt && new Date(p.createdAt).getTime() >= windowStart))
          : statusFilter === "active_cohort"
          ? (p as any).expiresAt &&
            new Date((p as any).expiresAt).getTime() >= now &&
            p.status !== "accepted" &&
            (!windowStart || (p.createdAt && new Date(p.createdAt).getTime() >= windowStart))
          : p.status === statusFilter;
      return matchSearch && matchStatus;
    });
    if (sortBy === "expires_asc") {
      result.sort((a, b) => {
        const aT = (a as any).expiresAt ? new Date((a as any).expiresAt).getTime() : Infinity;
        const bT = (b as any).expiresAt ? new Date((b as any).expiresAt).getTime() : Infinity;
        return aT - bT;
      });
    } else if (sortBy === "expires_desc") {
      result.sort((a, b) => {
        const aT = (a as any).expiresAt ? new Date((a as any).expiresAt).getTime() : -Infinity;
        const bT = (b as any).expiresAt ? new Date((b as any).expiresAt).getTime() : -Infinity;
        return bT - aT;
      });
    }
    return result;
  }, [list, search, statusFilter, sortBy, expiryWindow]);
  // Selection belongs to the rows it was made on (R4).
  useClearOnChange({ search, statusFilter, sortBy, expiryWindow }, () => setSelectedIds(new Set()));

  // Summary counts
  const counts = useMemo(() => {
    if (!list) return { total: 0, accepted: 0, pending: 0, drafts: 0 };
    return {
      total: list.length,
      accepted: list.filter((p) => p.status === "accepted").length,
      pending: list.filter((p) => ["sent", "under_review"].includes(p.status)).length,
      drafts: list.filter((p) => p.status === "draft").length,
    };
  }, [list]);

  function handleCreated(id: number) {
    refetch();
    navigate(`/proposals/${id}`);
  }

  return (
    <Shell title="Proposals">
    <div data-tour-id="proposals-list" className="flex flex-col h-full">
      <PageHeader title="Proposals" description="Create, send, and track client proposals with full version history. See when the client opens your email and clicks through to the proposal; they accept it from their link, or you record it here." pageKey="proposals"
        icon={<ClipboardList className="size-5" />}
      >
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={toggleSelectAll}
            className="gap-1.5 text-xs"
          >
            <Checkbox aria-label="Select all"
              checked={filtered.length > 0 && selectedIds.size === filtered.length}
              className="size-3.5 pointer-events-none"
            />
            {selectedIds.size === filtered.length && filtered.length > 0 ? "Deselect All" : "Select All"}
          </Button>
          <Button
            onClick={() => setWizardOpen(true)}
            className="bg-primary hover:bg-primary/90 text-primary-foreground gap-1.5"
          >
            <Plus className="size-4" />
            New Proposal
          </Button>
        </div>
      </PageHeader>
      <SubNav items={PROPOSALS_STRIP} />
      {/* Bulk action bar */}
      {selectedIds.size > 0 && (
        <div className="flex flex-wrap items-center gap-3 px-4 sm:px-6 py-2.5 bg-primary/10 border-b border-primary/30 shrink-0">
          <span className="text-sm font-medium text-primary">{selectedIds.size} selected</span>
          <Button
            size="sm"
            variant="outline"
            className="gap-1.5 text-xs border-primary/40 text-primary hover:bg-primary/10"
            onClick={() => setBulkExpiryOpen(true)}
          >
            <Timer className="size-3.5" />
            Set Expiry Date
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="text-xs text-muted-foreground"
            onClick={() => setSelectedIds(new Set())}
          >
            Clear
          </Button>
        </div>
      )}
      {/* Extension Requests alert bar */}
      {extensionPending && extensionPending.length > 0 && (
        <div className="flex items-center gap-3 px-6 py-2 bg-orange-500/10 border-b border-orange-500/30 shrink-0">
          <CalendarCheck className="size-4 text-orange-400 shrink-0" />
          <span className="text-sm text-orange-800 dark:text-orange-300 flex-1">
            <strong>{extensionPending.length}</strong> pending extension request{extensionPending.length === 1 ? "" : "s"}
          </span>
          <Button
            size="sm"
            variant="outline"
            className="gap-1.5 text-xs border-orange-500/40 text-orange-800 dark:text-orange-300 hover:bg-orange-500/10"
            onClick={() => setExtMgmtOpen(true)}
          >
            <UserCheck className="size-3.5" />
            Review Requests
          </Button>
        </div>
      )}

      {/* Stats bar */}
      {/* Two across on a phone, four from sm up (audit U8). */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-4 px-4 sm:px-6 py-4 border-b border-border shrink-0">
        {[
          { label: "Total", value: counts.total, color: "text-foreground" },
          { label: "Accepted", value: counts.accepted, color: "text-emerald-700 dark:text-emerald-400" },
          { label: "Pending Review", value: counts.pending, color: "text-amber-700 dark:text-amber-400" },
          { label: "Drafts", value: counts.drafts, color: "text-slate-600 dark:text-slate-300" },
        ].map((s) => (
          <div key={s.label} className="bg-card rounded-xl border border-border p-3 text-center">
            <div className={cn("text-2xl font-bold", s.color)}>{s.value}</div>
            <div className="text-xs text-muted-foreground mt-0.5">{s.label}</div>
          </div>
        ))}
      </div>

      <WinLossStrip />

      {/* Filters */}
      <div className="flex flex-col gap-2 px-4 sm:px-6 py-3 border-b border-border shrink-0">
        <div className="relative max-w-sm">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
          <Input aria-label="Search proposals"
            placeholder="Search by title or client..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9 h-9"
          />
        </div>
        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            onClick={() => setStatusFilter("all")}
            className={cn(
              "px-3 py-1 rounded-full text-xs font-medium border transition-all",
              statusFilter === "all"
                ? "bg-primary/20 text-primary border-primary/40"
                : "border-border text-muted-foreground hover:border-primary/30 hover:text-foreground",
            )}
          >
            All{list ? ` (${list.length})` : ""}
          </button>
          {Object.entries(STATUS_CONFIG).map(([k, v]) => {
            const Icon = v.icon;
            const count = list?.filter((p) => p.status === k).length ?? 0;
            if (count === 0 && statusFilter !== k) return null;
            return (
              <button
                key={k}
                onClick={() => setStatusFilter(statusFilter === k ? "all" : k)}
                className={cn(
                  "inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-medium border transition-all",
                  statusFilter === k
                    ? cn(v.color, "ring-1 ring-current")
                    : "border-border text-muted-foreground hover:border-primary/30 hover:text-foreground",
                )}
              >
                <Icon className="size-3" />
                {v.label} ({count})
              </button>
            );
          })}
          {/* Stale chip */}
          {(() => {
            const staleCount = list?.filter((p) => !!(p as any).isStale).length ?? 0;
            if (staleCount === 0 && statusFilter !== "stale") return null;
            return (
              <button
                onClick={() => setStatusFilter(statusFilter === "stale" ? "all" : "stale")}
                className={cn(
                  "inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-medium border transition-all",
                  statusFilter === "stale"
                    ? "bg-amber-500/15 text-amber-800 dark:text-amber-400 border-amber-500/40 ring-1 ring-amber-400"
                    : "border-border text-muted-foreground hover:border-amber-500/30 hover:text-foreground",
                )}
              >
                <AlertTriangle className="size-3" />
                Stale ({staleCount})
              </button>
            );
          })()}
          {/* Expiring Soon chip */}
          {(() => {
            const expiringCount = list?.filter((p) => !!(p as any).isExpiringSoon).length ?? 0;
            if (expiringCount === 0 && statusFilter !== "expiring_soon") return null;
            return (
              <button
                onClick={() => setStatusFilter(statusFilter === "expiring_soon" ? "all" : "expiring_soon")}
                className={cn(
                  "inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-medium border transition-all",
                  statusFilter === "expiring_soon"
                    ? "bg-orange-500/15 text-orange-800 dark:text-orange-400 border-orange-500/40 ring-1 ring-orange-400"
                    : "border-border text-muted-foreground hover:border-orange-500/30 hover:text-foreground",
                )}
              >
                <Timer className="size-3" />
                Expiring Soon ({expiringCount})
              </button>
            );
          })()}
          {/* Expires sort button */}
          <button
            onClick={() => setSortBy(s => s === "expires_asc" ? "expires_desc" : s === "expires_desc" ? "none" : "expires_asc")}
            className={cn(
              "inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-medium border transition-all ml-auto",
              sortBy !== "none"
                ? "bg-primary/15 text-primary border-primary/40 ring-1 ring-primary"
                : "border-border text-muted-foreground hover:border-primary/30 hover:text-foreground",
            )}
          >
            {sortBy === "expires_asc" ? <ArrowUp className="size-3" /> : sortBy === "expires_desc" ? <ArrowDown className="size-3" /> : <ArrowUpDown className="size-3" />}
            Expires
          </button>
        </div>
      </div>

      {/* List */}
      <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4">
        {isLoading ? (
          <div className="space-y-3">
            {[1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-20 w-full rounded-lg" />
            ))}
          </div>
        ) : listError && !list ? (
          <QueryError what="proposals" message={listError.message} onRetry={() => refetch()} />
        ) : filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-64 text-center">
            <ClipboardList className="size-12 text-muted-foreground/30 mb-3" />
            <p className="text-muted-foreground font-medium">
              {list?.length === 0 ? "No proposals yet" : "No proposals match your filters"}
            </p>
            {list?.length === 0 && (
              <Button
                onClick={() => setWizardOpen(true)}
                variant="outline"
                className="mt-3 gap-1.5"
              >
                <Plus className="size-4" />
                Create your first proposal
              </Button>
            )}
          </div>
        ) : (
          <div className="space-y-2">
            {filtered.map((p) => (
              <div
                key={p.id}
                className={cn(
                  "w-full text-left bg-card border rounded-lg px-4 py-3 hover:border-primary/50 hover:bg-card/80 transition-all group flex items-start gap-2",
                  selectedIds.has(p.id) ? "border-primary/60 bg-primary/5" : "border-border",
                )}
              >
                <div
                  className="mt-1 shrink-0"
                  onClick={(e) => e.stopPropagation()}
                >
                  <Checkbox
                    aria-label={`Select ${p.title}`}
                    checked={selectedIds.has(p.id)}
                    onCheckedChange={() => toggleSelect(p.id)}
                    className="size-4"
                  />
                </div>
                <button
                  className="flex-1 min-w-0 text-left"
                  onClick={() => navigate(`/proposals/${p.id}`)}
                >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mb-1">
                      <span className="font-medium text-foreground truncate max-w-full">{p.title}</span>
                      <StatusBadge status={p.status as ProposalStatus} />
                      {(p as any).engagementScore > 0 && (
                        <EngagementBadge score={(p as any).engagementScore} />
                      )}
                      {(p as any).isStale && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-amber-500/15 text-amber-800 dark:text-amber-400 border border-amber-500/30">
                          <AlertTriangle className="size-3" />
                          Stale
                        </span>
                      )}
                      {(p as any).isExpired && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-red-500/15 text-red-700 dark:text-red-400 border border-red-500/30">
                          <Timer className="size-3" />
                          Expired
                        </span>
                      )}
                      {!(p as any).isExpired && (p as any).isExpiringSoon && (p as any).expiresAt && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-orange-500/15 text-orange-800 dark:text-orange-400 border border-orange-500/30">
                          <Timer className="size-3" />
                          {(() => {
                            const daysLeft = Math.ceil((new Date((p as any).expiresAt).getTime() - Date.now()) / (1000 * 60 * 60 * 24));
                            return daysLeft <= 1 ? "Expires today" : `Expires in ${daysLeft}d`;
                          })()}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                      <span className="flex items-start gap-1">
                        <Building2 className="mt-0.5 size-3 shrink-0" />
                        <span>{p.clientName}{p.orgAbbr && ` (${p.orgAbbr})`}</span>
                      </span>
                      {p.projectType && (
                        <span className="flex items-center gap-1">
                          <FileText className="size-3" />
                          {p.projectType}
                        </span>
                      )}
                      {p.budget && (
                        <span className="flex items-center gap-1">
                          <DollarSign className="size-3" />
                          ${Number(p.budget).toLocaleString()}
                        </span>
                      )}
                      {p.rfpDeadline && (
                        <span className="flex items-center gap-1">
                          <Calendar className="size-3" />
                          Due {new Date(p.rfpDeadline).toLocaleDateString(undefined, { timeZone: timezone })}
                        </span>
                      )}
                      {(p as any).expiresAt && (
                        <span className={cn("flex items-center gap-1", (p as any).isExpired ? "text-red-700 dark:text-red-400" : (p as any).isExpiringSoon ? "text-orange-700 dark:text-orange-400" : "")}>
                          <Timer className="size-3" />
                          Expires {new Date((p as any).expiresAt).toLocaleDateString(undefined, { timeZone: timezone })}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-xs text-muted-foreground">
                      {new Date(p.updatedAt).toLocaleDateString()}
                    </span>
                    <ChevronRight className="size-4 text-muted-foreground group-hover:text-primary/80 transition-colors" />
                  </div>
                </div>
                </button>
                {/* span stops the click reaching the row behind it. */}
                <span onClick={(e) => e.stopPropagation()} className="contents">
                  <ConfirmButton
                    className="ml-1 text-muted-foreground hover:text-destructive p-1.5 h-auto rounded opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity self-center"
                    ariaLabel="Delete proposal"
                    title="Delete this proposal?"
                    description={`"${p.title}" will be permanently deleted, with its sections, milestones and every pricing version. ${OPEN_TASKS_GO} This cannot be undone.`}
                    confirmLabel="Delete"
                    onConfirm={() => removeProposal.mutate({ id: p.id })}
                  >
                    <Trash2 className="size-4" />
                  </ConfirmButton>
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Bulk Expiry Date Dialog */}
      <Dialog open={bulkExpiryOpen} onOpenChange={setBulkExpiryOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Timer className="size-4 text-primary" />
              Set Expiry Date
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <p className="text-sm text-muted-foreground">
              Setting an expiry date on <strong>{selectedIds.size}</strong> proposal{selectedIds.size === 1 ? "" : "s"}.
              Proposals will be automatically marked as <em>Not Accepted</em> once this date passes.
            </p>
            <div>
              <Label>Expiry Date</Label>
              <Input aria-label="Expiry Date"
                type="date"
                value={bulkExpiryDate}
                onChange={(e) => setBulkExpiryDate(e.target.value)}
                className="mt-1"
                min={today}
              />
            </div>
            <p className="text-xs text-muted-foreground">
              Leave blank and click "Clear Expiry" to remove the expiry date from all selected proposals.
            </p>
          </div>
          <DialogFooter className="gap-2">
            <Button variant="ghost" onClick={() => setBulkExpiryOpen(false)}>Cancel</Button>
            <Button
              variant="outline"
              onClick={() => bulkSetExpiryMutation.mutate({ ids: Array.from(selectedIds), expiresAt: null })}
              disabled={bulkSetExpiryMutation.isPending}
              className="text-muted-foreground"
            >
              Clear Expiry
            </Button>
            <Button
              onClick={() => bulkSetExpiryMutation.mutate({ ids: Array.from(selectedIds), expiresAt: bulkExpiryDate || null })}
              disabled={!bulkExpiryDate || bulkSetExpiryMutation.isPending}
              className="bg-primary hover:bg-primary/90 text-primary-foreground"
            >
              {bulkSetExpiryMutation.isPending ? "Saving..." : "Set Date"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {/* Extension Management Dialog */}
      <Dialog open={extMgmtOpen} onOpenChange={setExtMgmtOpen}>
        <DialogContent className="max-w-[calc(100%-2rem)] sm:max-w-2xl max-h-[80dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <CalendarCheck className="size-5 text-orange-600" />
              Pending Extension Requests
            </DialogTitle>
          </DialogHeader>
          {!extensionPending || extensionPending.length === 0 ? (
            <p className="text-sm text-muted-foreground py-4 text-center">No pending extension requests.</p>
          ) : (
            <div className="space-y-3 py-2">
              <div className="flex justify-end">
                <ConfirmButton size="sm" variant="outline" destructive={false} className="gap-1 text-xs border-emerald-500/40 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/10" disabled={approveAllExtMutation.isPending || zoneLoading}
                  title={`Approve all ${extensionPending.length} extension request${extensionPending.length === 1 ? "" : "s"}?`}
                  count={{ n: extensionPending.length, one: "extension request" }}
                  consequence={{ kind: "sends", channel: "email", n: extensionPending.length }}
                  description="Each proposal's expiry moves 7 days past its current date and the client is emailed the new date, exactly as a single approval would."
                  confirmLabel="Approve all"
                  onConfirm={() => approveAllExtMutation.mutate({ items: extensionPending.map((req) => ({ proposalId: req.id, newExpiresAt: extendedExpiry(req.expiresAt, timezone) })) })}>
                  <ThumbsUp className="size-3" /> Approve all ({extensionPending.length}, +7 days)
                </ConfirmButton>
              </div>
              {extensionPending.map((req) => (
                <div key={req.id} className="border border-border rounded-lg p-4 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-sm font-medium">{req.title}</p>
                      <p className="text-xs text-muted-foreground">{req.clientName} · {req.clientEmail}</p>
                    </div>
                    <div className="flex gap-2 shrink-0">
                      <Button
                        size="sm"
                        variant="outline"
                        className="gap-1 text-xs border-emerald-500/40 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/10"
                        onClick={() => setApproveDialogState({ proposalId: req.id, newDate: extendedExpiry(req.expiresAt, timezone), note: "" })}
                      >
                        <ThumbsUp className="size-3" />
                        Approve
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="gap-1 text-xs border-red-500/40 text-red-700 dark:text-red-400 hover:bg-red-500/10"
                        onClick={() => setDenyDialogState({ proposalId: req.id, reason: "" })}
                      >
                        <ThumbsDown className="size-3" />
                        Decline
                      </Button>
                    </div>
                  </div>
                  {req.reason && (
                    <p className="text-xs text-muted-foreground bg-muted/30 rounded p-2 leading-relaxed">{req.reason}</p>
                  )}
                  <div className="flex flex-wrap items-center gap-3 text-[10px] text-muted-foreground">
                    {req.expiresAt && <span>Current expiry: {new Date(req.expiresAt).toLocaleDateString()}</span>}
                    {(() => {
                      const { label, isOverdue } = formatPendingSince(req.requestedAt);
                      return isOverdue ? (
                        <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400 font-medium">
                          <AlertCircle className="size-3" />
                          Overdue — pending {label}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1">
                          <Clock className="size-3" />
                          Pending {label}
                        </span>
                      );
                    })()}
                  </div>
                </div>
              ))}
            </div>
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setExtMgmtOpen(false)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {/* Approve Extension Dialog */}
      <Dialog open={!!approveDialogState} onOpenChange={(o) => !o && setApproveDialogState(null)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ThumbsUp className="size-4 text-emerald-600" />
              Approve Extension
            </DialogTitle>
          </DialogHeader>
          {approveDialogState && (
            <div className="space-y-3 py-2">
              <div>
                <Label>New Expiry Date</Label>
                <Input aria-label="New Expiry Date"
                  type="date"
                  value={approveDialogState.newDate}
                  onChange={(e) => setApproveDialogState({ ...approveDialogState, newDate: e.target.value })}
                  className="mt-1"
                  min={today}
                />
              </div>
              <div>
                <Label>Note to client (optional)</Label>
                <Textarea aria-label="Note to client (optional)"
                  value={approveDialogState.note}
                  onChange={(e) => setApproveDialogState({ ...approveDialogState, note: e.target.value })}
                  placeholder="We've extended your proposal deadline..."
                  className="mt-1 text-sm"
                  rows={3}
                />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setApproveDialogState(null)}>Cancel</Button>
            <Button
              className="bg-emerald-600 hover:bg-emerald-700 text-white"
              disabled={!approveDialogState?.newDate || approveExtMutation.isPending}
              onClick={() => {
                if (!approveDialogState) return;
                approveExtMutation.mutate(
                  { proposalId: approveDialogState.proposalId, newExpiresAt: approveDialogState.newDate, note: approveDialogState.note || undefined },
                  { onSuccess: () => { setApproveDialogState(null); setExtMgmtOpen(false); } },
                );
              }}
            >
              {approveExtMutation.isPending ? "Approving..." : "Approve"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {/* Decline Extension Dialog */}
      <Dialog open={!!denyDialogState} onOpenChange={(o) => !o && setDenyDialogState(null)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ThumbsDown className="size-4 text-red-600" />
              Decline Extension
            </DialogTitle>
          </DialogHeader>
          {denyDialogState && (
            <div className="space-y-3 py-2">
              <div>
                <Label>Reason (optional)</Label>
                <Textarea aria-label="Reason (optional)"
                  value={denyDialogState.reason}
                  onChange={(e) => setDenyDialogState({ ...denyDialogState, reason: e.target.value })}
                  placeholder="Unfortunately, we cannot extend this proposal..."
                  className="mt-1 text-sm"
                  rows={3}
                />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDenyDialogState(null)}>Cancel</Button>
            <Button
              variant="destructive"
              disabled={denyExtMutation.isPending}
              onClick={() => {
                if (!denyDialogState) return;
                denyExtMutation.mutate(
                  { proposalId: denyDialogState.proposalId, reason: denyDialogState.reason || undefined },
                  { onSuccess: () => { setDenyDialogState(null); setExtMgmtOpen(false); } },
                );
              }}
            >
              {denyExtMutation.isPending ? "Declining..." : "Decline"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <NewProposalWizard
        open={wizardOpen}
        onClose={() => setWizardOpen(false)}
        onCreated={handleCreated}
      />
    </div>
    </Shell>
  );
}

/**
 * Won and lost over the last year, and the reasons recorded on each
 * proposal's Review tab (MissionForge review P6). Hidden until something
 * has been won or lost.
 */
function WinLossStrip() {
  const { data } = trpc.proposalReview.winLoss.useQuery();
  if (!data || data.won + data.lost === 0) return null;
  const line = (rows: Array<{ reason: string; count: number }>) =>
    rows.slice(0, 3).map((r) => `${OUTCOME_REASON_LABELS[r.reason] ?? r.reason} (${r.count})`).join(", ");
  return (
    <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1 px-4 sm:px-6 py-2 border-b border-border text-xs" data-win-loss="">
      <span className="font-medium text-foreground">Last 12 months: {data.won} won, {data.lost} lost{data.winRate != null ? ` · ${data.winRate}% win rate` : ""}</span>
      {data.winReasons.length > 0 && <span className="text-muted-foreground">Won on: {line(data.winReasons)}</span>}
      {data.lossReasons.length > 0 && <span className="text-muted-foreground">Lost on: {line(data.lossReasons)}</span>}
      {data.unexplained > 0 && <span className="text-muted-foreground">{data.unexplained} without a reason (add it on the proposal's Review tab)</span>}
    </div>
  );
}
