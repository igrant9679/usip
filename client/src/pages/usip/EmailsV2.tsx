/**
 * EmailsV2 — the Engage → "Emails" surface (/v2/emails).
 *
 * Every email this workspace sends or receives, in one log, whichever part of
 * the product produced it: ARE Hub campaign steps, sequence steps, ad-hoc CRM
 * sends, AI drafts awaiting review, Inbox composes and replies, proposal mail,
 * system notifications, and inbound replies.
 *
 * It used to read `emailDrafts.list` alone. That table holds CRM ad-hoc sends
 * and AI drafts — so ARE campaign mail (which lives on are_execution_queue)
 * was missing entirely, and Inbox composes, proposal mail and transactional
 * mail were recorded nowhere at all. The page's own help text promised
 * "everything that went out, what it was part of, and what came back", and
 * showed a minority of it (owner ask 2026-08-14).
 *
 * The feed comes from `emailActivity.list`, which merges four sources with
 * every filter applied in SQL. Filters here are QUERY INPUT, never a
 * `.filter()` over the rows already fetched — filtering an already-limited
 * page is what emptied the ARE Active tab.
 */
import { useEffect, useMemo, useState } from "react";
import { accentText } from "@/lib/accentFill";
import { clearYear } from "@shared/clearYear";
import { forbiddenMessage } from "@/lib/forbidden";
import { toast } from "sonner";
import { Link, useSearch } from "wouter";
import { useHistoryState } from "@/lib/leaveGuard";
import { Shell, useAccentColor } from "@/components/usip/Shell";
import { SendingStatusBar } from "@/components/usip/SendingStatusBar";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import {
  Mail, Send, Check, X, Bot, Zap, MailOpen, MousePointerClick, AlertTriangle, Clock,
  Inbox, Megaphone, ListOrdered, User, FileText, Bell, CornerUpLeft, CalendarClock,
  ExternalLink, Ban, ArrowLeftRight, Activity, Layers,
} from "lucide-react";
import { EMAIL_SOURCES, dateWord, emailSourceLabel, mailboxToCome, statusWord, waitingNote, type EmailFeedRow } from "@shared/emailActivity";
import { ConfirmButton, confirmAction } from "@/components/usip/Common";
import { AiComposeDialog, DraftEditorTools } from "@/components/usip/emails/DraftEditorTools";
import { pressable } from "@/lib/pressable";
import { useWorkspaceRole } from "@/hooks/useWorkspaceRole";
import { useIsMobile } from "@/hooks/useMobile";
import {
  CheckRow, ChoiceRows, FilterGroup, FilterRail, LIST_BODY, LIST_SECTION,
  ListEmpty, ListError, ListLoading, ListPage, ListPageHeader, ListPagerMore, ListToolbar,
} from "@/components/usip/ListKit";

/* ─── vocabulary ───────────────────────────────────────────────────────────── */

const DIRECTIONS = [
  { value: "all", label: "All mail" },
  { value: "outbound", label: "Outbound" },
  { value: "inbound", label: "Inbound" },
];

const STATUSES = [
  { value: "all", label: "Any status" },
  { value: "sent", label: "Sent" },
  { value: "engaged", label: "Opened or clicked" },
  { value: "awaiting", label: "Needs review" },
  // The stuck-drafts card links here (F23).
  { value: "approved", label: "Approved, not sent" },
  { value: "held", label: "Held (paused or ended)" },
  { value: "scheduled", label: "Scheduled" },
  { value: "failed", label: "Failed" },
  { value: "bounced", label: "Bounced" },
  { value: "received", label: "Received" },
];

const SOURCE_ICON: Record<string, React.ElementType> = {
  campaign: Megaphone,
  sequence: ListOrdered,
  crm: User,
  ai_draft: Bot,
  mailbox: Mail,
  proposal: FileText,
  transactional: Bell,
  test: Zap,
  other: Mail,
  inbound: CornerUpLeft,
};

const STATUS_TONE: Record<string, string> = {
  sent: "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300",
  received: "bg-sky-100 text-sky-700 dark:bg-sky-900/30 dark:text-sky-300",
  pending_review: "bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300",
  ai_pending_review: "bg-violet-100 text-violet-700 dark:bg-violet-900/30 dark:text-violet-300",
  approved: "bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300",
  rejected: "bg-rose-100 text-rose-700 dark:bg-rose-900/30 dark:text-rose-300",
  failed: "bg-rose-100 text-rose-700 dark:bg-rose-900/30 dark:text-rose-300",
  bounced: "bg-rose-100 text-rose-700 dark:bg-rose-900/30 dark:text-rose-300",
  scheduled: "bg-slate-100 text-slate-600 dark:bg-slate-800/60 dark:text-slate-300",
  paused: "bg-slate-100 text-slate-600 dark:bg-slate-800/60 dark:text-slate-300",
  skipped: "bg-slate-100 text-slate-600 dark:bg-slate-800/60 dark:text-slate-300",
};

function fmt(d?: string | Date | null): string {
  if (!d) return "—";
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString(undefined, { ...clearYear(date), month: "short", day: "numeric" }) + " " +
    date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

/** Full date, time and zone — the tooltip half of "when". */
function fmtExact(d?: string | Date | null): string {
  if (!d) return "";
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(undefined, {
    weekday: "short", year: "numeric", month: "short", day: "numeric",
    hour: "numeric", minute: "2-digit", second: "2-digit", timeZoneName: "short",
  });
}

/** Under "Scheduled": how many of them wait for a start, when any do. */
export function scheduledSub(st: { scheduled?: number; scheduledWaiting?: number; waitingFor?: string } | null | undefined): string | undefined {
  const n = st?.scheduledWaiting ?? 0;
  if (!n) return undefined;
  const all = n >= (st?.scheduled ?? 0);
  return `${all ? (n === 1 ? "It waits" : "All wait") : `${n.toLocaleString()} wait${n === 1 ? "s" : ""}`} for ${st?.waitingFor === "workspace" ? "outbound to be switched on" : "a campaign to start"}`;
}

/* ─── detail drawer ────────────────────────────────────────────────────────── */

function EmailDetail({ row, onClose }: { row: EmailFeedRow | null; onClose: () => void }) {
  const utils = trpc.useUtils();
  const detail = trpc.emailActivity.get.useQuery(
    { kind: (row?.kind ?? "log") as "log" | "draft" | "queued" | "inbound", id: row?.id ?? 0 },
    { enabled: !!row, retry: false },
  );
  const d = (detail.data ?? null) as Record<string, any> | null;
  const onDraftChanged = () => {
    detail.refetch();
    utils.emailActivity.list.invalidate();
    utils.emailActivity.stats.invalidate();
  };

  const Fact = ({ label, children }: { label: string; children: React.ReactNode }) => (
    <div className="grid grid-cols-[110px_1fr] gap-2 text-xs py-1 border-b border-border/40 last:border-0">
      <span className="text-muted-foreground">{label}</span>
      <span className="min-w-0 break-words">{children}</span>
    </div>
  );

  return (
    <Sheet open={!!row} onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent side="right" className="w-full sm:max-w-xl overflow-y-auto">
        <SheetHeader>
          <SheetTitle className="text-base pr-6 break-words">{row?.subject || "(no subject)"}</SheetTitle>
        </SheetHeader>
        {!row ? null : (
          <div className="px-4 pb-4 space-y-4">
            <div className="rounded-xl border bg-card p-3">
              <Fact label={row.direction === "inbound" ? "From" : "To"}>
                {row.direction === "inbound" ? (row.fromEmail ?? "—") : (row.toEmail ?? "—")}
              </Fact>
              {row.direction === "inbound" ? null : (
                <Fact label="Sent from">
                  {d?.accountEmail || row.fromEmail ? (
                    <>
                      {d?.accountEmail || row.fromEmail}
                      {d?.accountName ? <span className="text-muted-foreground"> · {d.accountName}</span> : null}
                    </>
                  ) : mailboxToCome(row) ? (
                    <span className="text-muted-foreground">{mailboxToCome(row)}</span>
                  ) : (
                    /* The sender pool picks a mailbox per send and nothing
                       stored the choice until migration 0166, so past campaign
                       sends genuinely cannot say which of several inboxes went
                       out. A dash reads as "no sender"; this says why. */
                    <span
                      className="text-muted-foreground italic"
                      title="The sending mailbox wasn't recorded for messages sent before Velocity started storing it."
                    >
                      Not recorded for this send
                    </span>
                  )}
                </Fact>
              )}
              <Fact label="Source">
                {emailSourceLabel(row.source)}
                {row.sourceLabel ? <span className="text-muted-foreground"> · {row.sourceLabel}</span> : null}
                {row.stepIndex != null ? <span className="text-muted-foreground"> · Step {row.stepIndex + 1}</span> : null}
              </Fact>
              <Fact label="Status">
                <span className={cn("rounded px-1.5 py-0.5 text-[10px] font-medium capitalize", STATUS_TONE[row.status] ?? "bg-secondary")}>
                  {statusWord(row)}
                </span>
                {row.waitsFor && <span className="mt-1 block text-muted-foreground">{waitingNote(row)}</span>}
              </Fact>
              <Fact label={dateWord(row)}>
                <span title={fmtExact(row.at)}>{fmt(row.at)}</span>
              </Fact>
              {d?.userName ? <Fact label="Triggered by">{d.userName}</Fact> : null}
              {row.direction === "outbound" && !d?.userName && row.kind !== "draft" ? (
                <Fact label="Triggered by"><span className="text-muted-foreground">Velocity (autonomous)</span></Fact>
              ) : null}
              {row.failureReason ? (
                <Fact label="Failure">
                  <span className="text-rose-600 dark:text-rose-400">{row.failureReason}</span>
                </Fact>
              ) : null}
              {row.direction === "outbound" && row.status === "sent" ? (
                <Fact label="Engagement">
                  {row.openCount > 0 || row.openedAt ? `${row.openCount || 1} open${row.openCount === 1 ? "" : "s"}` : "No opens"}
                  {row.clickCount > 0 ? ` · ${row.clickCount} click${row.clickCount === 1 ? "" : "s"}` : ""}
                  {row.repliedAt ? ` · replied ${fmt(row.repliedAt)}` : ""}
                  {row.bouncedAt ? ` · bounced ${fmt(row.bouncedAt)}` : ""}
                </Fact>
              ) : null}
            </div>

            {/* Every record this email belongs to. */}
            {(row.campaignId || row.contactId || row.leadId || row.draftId || row.executionQueueId) && (
              <div className="rounded-xl border bg-card p-3 space-y-1.5">
                <div className="text-[11px] uppercase tracking-wide text-muted-foreground">Records</div>
                <div className="flex flex-wrap gap-1.5">
                  {row.campaignId ? (
                    <Link href={`/are/campaigns/${row.campaignId}`}>
                      <span className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] hover:bg-muted cursor-pointer">
                        <Megaphone className="size-3" /> {d?.campaignName || `Campaign #${row.campaignId}`}
                        <ExternalLink className="size-2.5 opacity-60" />
                      </span>
                    </Link>
                  ) : null}
                  {row.contactId ? (
                    <Link href={`/contacts/${row.contactId}`}>
                      <span className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] hover:bg-muted cursor-pointer">
                        <User className="size-3" /> Contact #{row.contactId}
                        <ExternalLink className="size-2.5 opacity-60" />
                      </span>
                    </Link>
                  ) : null}
                  {row.leadId ? (
                    <Link href={`/leads/${row.leadId}`}>
                      <span className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] hover:bg-muted cursor-pointer">
                        <User className="size-3" /> Lead #{row.leadId}
                        <ExternalLink className="size-2.5 opacity-60" />
                      </span>
                    </Link>
                  ) : null}
                  {/* A link to the sequence, by name when known, like the
                      chips beside it (audit 2026-10-20, U29). */}
                  {row.sequenceId ? (
                    <Link href={`/v2/sequences/${row.sequenceId}`}>
                      <span className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] hover:bg-muted cursor-pointer">
                        <ListOrdered className="size-3" /> {d?.sequenceName || (row.source === "sequence" ? row.sourceLabel : null) || `Sequence #${row.sequenceId}`}
                        <ExternalLink className="size-2.5 opacity-60" />
                      </span>
                    </Link>
                  ) : null}
                </div>
              </div>
            )}

            {/* Per-draft editor tools — subject A/B, research context,
                regenerate, edit — live here since the phase-4 port. */}
            {row.kind === "draft" && row.draftId ? (
              <DraftEditorTools row={{ draftId: row.draftId, status: row.status, kind: row.kind }} detail={d} onChanged={onDraftChanged} />
            ) : null}

            <div className="rounded-xl border bg-card p-3">
              <div className="text-[11px] uppercase tracking-wide text-muted-foreground mb-2">Message</div>
              {detail.isLoading ? (
                <div className="h-24 rounded bg-muted/50 animate-pulse" />
              ) : (
                <pre className="whitespace-pre-wrap break-words text-xs leading-relaxed font-sans">
                  {d?.body || row.preview || "No body was recorded for this message."}
                </pre>
              )}
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

/* ─── page ─────────────────────────────────────────────────────────────────── */

export default function EmailsV2() {
  const accent = useAccentColor();
  const utils = trpc.useUtils();
  // "Send approved" is admin-only on the server (adminWsProcedure); a rep saw
  // the button and got a refusal (audit 2026-10-20, O47).
  const { isAdmin } = useWorkspaceRole();

  // The three filters initialise from the URL (phase 4): Email Drafts and
  // AI Pipeline became saved filters of this page — /v2/emails?status=…
  const initial = new URLSearchParams(useSearch());
  const [direction, setDirection] = useState(initial.get("direction") || "all");
  const [source, setSource] = useState(initial.get("source") || "all");
  const [status, setStatus] = useState(initial.get("status") || "all");
  // One sequence's mail, from the banner on its page (audit 2026-10-20, U15).
  const [sequenceFilter, setSequenceFilter] = useState<number | null>(() => {
    const n = Number(initial.get("sequence"));
    return Number.isInteger(n) && n > 0 ? n : null;
  });
  // One person's mail, from their record. Handed over beside the address, not in it: it is somebody's email address.
  const asked = (useHistoryState() as { search?: unknown } | null)?.search;
  const [search, setSearch] = useState(typeof asked === "string" ? asked : "");
  const [searchDebounced, setSearchDebounced] = useState(search);
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<EmailFeedRow | null>(null);
  const [composeOpen, setComposeOpen] = useState(false);
  const PAGE = 50;

  useEffect(() => {
    const t = setTimeout(() => { setSearchDebounced(search.trim()); setPage(0); }, 250);
    return () => clearTimeout(t);
  }, [search]);

  const feed = trpc.emailActivity.list.useQuery(
    { direction: direction as "all" | "outbound" | "inbound", source, status, search: searchDebounced, limit: PAGE, offset: page * PAGE, ...(sequenceFilter ? { sequenceId: sequenceFilter } : {}) },
    { retry: false },
  );
  // The filtered sequence's name, for its chip.
  const filteredSeq = trpc.sequences.get.useQuery({ id: sequenceFilter ?? 0 }, { enabled: !!sequenceFilter, retry: false });
  // Status-aware: the chips must count what the ACTIVE filter would show,
  // not all-time transmitted totals (owner report 2026-09-20).
  const stats = trpc.emailActivity.stats.useQuery({ status }, { retry: false });
  const settings = trpc.emailAutoSend.getAutoSendSettings.useQuery(undefined as any, { retry: false });

  const invalidate = () => { utils.emailActivity.list.invalidate(); utils.emailActivity.stats.invalidate(); };
  const approve = trpc.emailDrafts.approve.useMutation({ onSuccess: invalidate, onError: (e) => toast.error(e.message) });
  const reject = trpc.emailDrafts.reject.useMutation({ onSuccess: invalidate, onError: (e) => toast.error(e.message) });
  const approveAll = trpc.emailDrafts.approveAll.useMutation({
    onSuccess: (r) => { invalidate(); toast.success(`${r.approved} draft${r.approved === 1 ? "" : "s"} approved`); },
    onError: (e) => toast.error(e.message),
  });
  // The "Approve all" scope follows the source chip: AI Pipeline drafts,
  // sequence drafts, or both. Any other chip (crm, inbound…) has no drafts.
  const approveAllSource = source === "ai_draft" ? "ai_draft" : source === "sequence" ? "sequence" : "all";
  const send = trpc.emailDrafts.send.useMutation({ onSuccess: () => { invalidate(); toast.success("Email sent"); }, onError: (e) => toast.error(e.message) });
  // A row's Send emails a prospect: asked first, naming who (audit U5, X1.8).
  const askSend = (row: { draftId?: number | null; toEmail?: string | null; subject?: string | null }) => {
    if (!row.draftId) return;
    const id = row.draftId;
    confirmAction({
      title: `Send this email${row.toEmail ? ` to ${row.toEmail}` : ""}?`,
      description: row.subject ? `"${row.subject}"` : undefined,
      consequence: { kind: "sends", channel: "email", n: 1 },
      confirmLabel: "Send",
      destructive: false,
    }, () => send.mutate({ id }));
  };
  // "Send All Approved" from the retired drafts pages — workspace-wide. Each
  // draft goes the way its own Send would (deliverEmailDraft, O47), at most 25
  // a run, oldest first (O16): say what is left rather than imply it all went.
  const sendBulkApproved = trpc.smtpConfig.sendBulkApproved.useMutation({
    onSuccess: (r) => {
      invalidate();
      toast.success(`Sent ${r.sent} email${r.sent === 1 ? "" : "s"}${r.failed ? `, ${r.failed} failed` : ""}${r.skipped ? `, ${r.skipped} not sent (held, suppressed, taken or over a limit)` : ""}`, {
        description: [
          r.remaining ? `${r.remaining} still approved — press Send approved again to send the next ones.` : "",
          r.inProgress ? `${r.inProgress} already being sent.` : "",
        ].filter(Boolean).join(" ") || undefined,
      });
    },
    onError: (e) => toast.error(e.message),
  });
  const updateSettings = trpc.emailAutoSend.updateAutoSendSettings.useMutation({
    onSuccess: () => { utils.emailAutoSend.getAutoSendSettings.invalidate(); toast.success("Auto-send updated"); },
    onError: (e) => toast.error(forbiddenMessage(e, "Only admins can change auto-send")),
  });

  const s = settings.data as any;
  const rows = (feed.data?.rows ?? []) as EmailFeedRow[];
  const st = stats.data;
  const sourceCounts = useMemo(() => {
    const m = new Map<string, number>();
    // The server's bySource is already status-scoped and already includes
    // drafts, queued campaign steps and inbound — no client-side additions.
    for (const b of st?.bySource ?? []) m.set(b.source, b.count);
    return m;
  }, [st]);
  // The banner count follows the active source chip; under Needs review the
  // per-source counts are exact, so a chip can never show an empty list
  // under a banner still claiming the workspace-wide number.
  const awaitingScoped = source === "all" ? (st?.awaiting ?? 0) : (sourceCounts.get(source) ?? 0);

  const setFilter = (fn: () => void) => { fn(); setPage(0); };
  // The list template's filter column (layout step 5, 2026-12-06): what the
  // header's two dropdowns and the source chips above the log were.
  const phone = useIsMobile();
  const [hideFilters, setHideFilters] = useState(false);
  const [filtersSheet, setFiltersSheet] = useState(false);
  const [openGroups, setOpenGroups] = useState<Set<string>>(new Set(["direction", "status", "source"]));
  const toggleGroup = (g: string) => setOpenGroups((p) => { const n = new Set(p); n.has(g) ? n.delete(g) : n.add(g); return n; });
  const activeCount = (direction !== "all" ? 1 : 0) + (status !== "all" ? 1 : 0) + (source !== "all" ? 1 : 0) + (sequenceFilter ? 1 : 0) + (search.trim() ? 1 : 0);
  const clearAll = () => setFilter(() => { setDirection("all"); setStatus("all"); setSource("all"); setSequenceFilter(null); setSearch(""); });

  const toggleAutoSend = (enabled: boolean) => {
    updateSettings.mutate({
      aiAutoSendEnabled: enabled,
      aiAutoSendScoreMin: s?.aiAutoSendScoreMin ?? 70,
      aiAutoSendConfidenceMin: s?.aiAutoSendConfidenceMin ?? 75,
      aiAutoSendAllowUnscored: s?.aiAutoSendAllowUnscored ?? false,
    } as any);
  };

  const StatCard = ({ label, value, tone, onClick, sub }: {
    label: string; value: string | number; tone?: "good" | "warn" | "danger"; onClick?: () => void;
    /** What the number counts, when the label alone would mislead (O42). */
    sub?: string;
  }) => {
    const color = tone === "good" ? "#059669" : tone === "warn" ? "#d97706" : tone === "danger" ? "#e11d48" : accent;
    return (
      <button
        type="button"
        onClick={onClick}
        disabled={!onClick}
        className={cn(
          "rounded-lg border bg-card p-3 shadow-sm text-left",
          onClick && "hover:border-primary/40 transition-colors",
        )}
        style={{ borderLeft: `3px solid ${color}` }}
      >
        <div className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</div>
        <div className="text-xl font-semibold tabular-nums mt-0.5" style={{ color: accentText(color) }}>{value}</div>
        {sub ? <div className="text-[10px] text-muted-foreground mt-0.5 leading-tight">{sub}</div> : null}
      </button>
    );
  };

  return (
    <Shell title="Emails">
      <ListPage accent={accent} tourId="emails-list">
        {/* What is holding sends right now, if anything (audit 2026-10-20, U1). */}
        <SendingStatusBar surface="emails" className="shrink-0" />
        <ListPageHeader icon={Mail} title="Emails" accent={accent}>
          <Button size="sm" variant="outline" className="h-7 gap-1.5 text-xs" onClick={() => setComposeOpen(true)}>
            <Bot className="size-3.5" /> AI compose
          </Button>
          {isAdmin && (
            <ConfirmButton size="sm" variant="outline" destructive={false} className="h-7 gap-1.5 text-xs"
              disabled={sendBulkApproved.isPending}
              title="Send approved drafts now?"
              description="Up to 25 approved drafts in this workspace, oldest first, are sent now, one a second — not only the rows on this page. Each goes exactly as its own Send button would send it: the same mailbox, footer and daily limits. Press it again for the rest. Drafts still awaiting review are not sent."
              confirmLabel="Send approved"
              onConfirm={() => sendBulkApproved.mutate({})}>
              <Send className="size-3.5" /> Send approved
            </ConfirmButton>
          )}
        </ListPageHeader>

        <div className="flex flex-1 min-h-0">
          {/* The filters are query input on the server, never a filter over the rows already read. */}
          {(phone || !hideFilters) && (
            <FilterRail open={filtersSheet} onOpenChange={setFiltersSheet} activeCount={activeCount} onClearAll={clearAll}>
              <FilterGroup id="direction" label="Direction" icon={ArrowLeftRight} count={direction !== "all" ? 1 : 0} open={openGroups.has("direction")} onToggle={toggleGroup}>
                <ChoiceRows value={direction} options={DIRECTIONS.map((t) => [t.value, t.label] as const)} onChange={(v) => setFilter(() => setDirection(v))} />
              </FilterGroup>
              <FilterGroup id="status" label="Status" icon={Activity} count={status !== "all" ? 1 : 0} open={openGroups.has("status")} onToggle={toggleGroup}>
                <ChoiceRows value={status} options={STATUSES.map((t) => [t.value, t.label] as const)} onChange={(v) => setFilter(() => setStatus(v))} />
              </FilterGroup>
              <FilterGroup id="source" label="Source" icon={Layers} count={source !== "all" ? 1 : 0} open={openGroups.has("source")} onToggle={toggleGroup}>
                <CheckRow checked={source === "all"} onChange={() => setFilter(() => setSource("all"))} label="Everything" />
                {EMAIL_SOURCES.filter((src) => (sourceCounts.get(src.id) ?? 0) > 0 || source === src.id).map((src) => (
                  <CheckRow key={src.id} checked={source === src.id} onChange={() => setFilter(() => setSource(source === src.id ? "all" : src.id))} label={src.label} hint={(sourceCounts.get(src.id) ?? 0).toLocaleString()} />
                ))}
              </FilterGroup>
              {sequenceFilter ? (
                <FilterGroup id="sequence" label="Sequence" icon={ListOrdered} count={1} open onToggle={() => setFilter(() => setSequenceFilter(null))}>
                  {/* One sequence's mail, from the banner on its page (audit 2026-10-20, U15). */}
                  <CheckRow checked onChange={() => setFilter(() => setSequenceFilter(null))} label={(filteredSeq.data as { name?: string } | undefined)?.name ?? `Sequence #${sequenceFilter}`} />
                </FilterGroup>
              ) : null}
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
              searchLabel="Search emails"
            />

            <div className={LIST_BODY}>
              <div className="p-4 space-y-4 border-b border-border">
              {/* AI auto-send control */}
              <div className="rounded-lg border bg-card px-4 py-3 flex items-center gap-3 shadow-sm">
                <span className="shrink-0 size-8 rounded-full flex items-center justify-center" style={{ backgroundColor: s?.aiAutoSendEnabled ? "#7c3aed1f" : "var(--muted)", color: s?.aiAutoSendEnabled ? "#7c3aed" : undefined }}>
                  {s?.aiAutoSendEnabled ? <Zap className="size-4" /> : <Bot className="size-4" />}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium">Autonomous AI auto-send</div>
                  <div className="text-xs text-muted-foreground">
                    {/* What autoSendForAllWorkspaces does (audit 2026-10-20, O25): sequence
                        drafts still awaiting review, scored by lead score or contact
                        relationship strength; prospects have no score. */}
                    {s?.aiAutoSendEnabled
                      ? `On — sequence drafts still awaiting review send on their own, inside the send window, when the recipient's score is at least ${s?.aiAutoSendScoreMin ?? 70} (a lead's score, or a contact's relationship strength). ${s?.aiAutoSendAllowUnscored ? "Recipients with no score, prospects among them, send too." : "Drafts to prospects have no score, so they wait for you."} Approving a draft takes it out of auto-send: it then goes when someone presses Send.`
                      : "Off — no draft sends until someone presses Send."}
                  </div>
                </div>
                <Switch aria-label="AI auto-send" checked={!!s?.aiAutoSendEnabled} onCheckedChange={toggleAutoSend} disabled={updateSettings.isPending || !settings.data} />
              </div>

              {/* Stats — every one of them clickable into the matching filter. */}
              {/* Sent, open, click and reply are the metrics module's numbers
                  (audit 2026-10-20, F44/O42): Email Analytics shows the same. */}
              {/* As many to a row as fit: seven in a row left 54 px each beside the filters. */}
              <div className="grid grid-cols-[repeat(auto-fit,minmax(7.5rem,1fr))] gap-3">
                <StatCard label="Sent" value={(st?.sent ?? 0).toLocaleString()} tone="good" sub="Every send path" onClick={() => setFilter(() => { setStatus("sent"); setDirection("outbound"); })} />
                <StatCard label="Open rate" value={`${st?.openRate ?? 0}%`} sub="Of tracked sends" onClick={() => setFilter(() => { setStatus("engaged"); setDirection("outbound"); })} />
                <StatCard label="Click rate" value={`${st?.clickRate ?? 0}%`} sub="Sequence & CRM email" />
                <StatCard label="Reply rate" value={`${st?.draftReplyRate ?? 0}%`} sub={`Sequence & CRM · Revenue Engine ${st?.campaignReplyRate ?? 0}% of people`} />
                <StatCard label="Needs review" value={st?.awaiting ?? 0} tone={st?.awaiting ? "warn" : undefined} onClick={() => setFilter(() => setStatus("awaiting"))} />
                <StatCard label="Scheduled" value={(st?.scheduled ?? 0).toLocaleString()} sub={scheduledSub(st)} onClick={() => setFilter(() => setStatus("scheduled"))} />
                <StatCard label="Failed / bounced" value={(st?.failed ?? 0) + (st?.bounced ?? 0)} tone={(st?.failed ?? 0) + (st?.bounced ?? 0) ? "danger" : undefined} sub={st?.bounced ? `${(st.failed ?? 0).toLocaleString()} failed · ${st.bounced.toLocaleString()} bounced` : undefined} onClick={() => setFilter(() => setStatus(st?.bounced && !st.failed ? "bounced" : "failed"))} />
              </div>

              {/* Approve all — the Emails page is where the rail's AI Pipeline and
                  Email Drafts links land, so the queue-wide approval lives here too.
                  Server-scoped: the feed is paged with no total, so the button
                  cannot honestly count from the rows on screen. */}
              {status === "awaiting" && awaitingScoped > 0 && (
                <div className="flex items-center justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2">
                  <span className="text-xs text-muted-foreground">
                    {awaitingScoped} email{awaitingScoped === 1 ? "" : "s"} awaiting review{approveAllSource !== "all" ? ` — showing ${approveAllSource === "ai_draft" ? "AI Pipeline" : "sequence"} drafts` : ""}.
                  </span>
                  <ConfirmButton size="sm" variant="outline" destructive={false} className="h-7 gap-1.5" disabled={approveAll.isPending}
                    title={`Approve all ${approveAllSource === "ai_draft" ? "AI Pipeline" : approveAllSource === "sequence" ? "sequence" : "awaiting"} drafts?`}
                    count={{ n: awaitingScoped, one: "draft" }}
                    description={`Every draft still waiting for review in this workspace is marked approved — not only the rows on this page. This step emails nobody, and auto-send does not pick up approved drafts: each goes when someone presses its Send${isAdmin ? " or Send approved" : " (or an admin presses Send approved)"}.`}
                    confirmLabel="Approve all" onConfirm={() => approveAll.mutate({ source: approveAllSource })}>
                    <Check className="size-3.5 text-emerald-500" /> Approve all
                  </ConfirmButton>
                </div>
              )}
              </div>
              {feed.isLoading ? (
                <ListLoading />
              ) : feed.error ? (
                <ListError noun="emails" message={feed.error.message} onRetry={() => feed.refetch()} />
              ) : rows.length === 0 ? (
                <ListEmpty
                  icon={Mail}
                  title={activeCount > 0 ? "No emails match these filters" : "No emails yet"}
                  body={activeCount > 0 ? "Try clearing the filters." : "Every email sent or received through Velocity shows here: campaigns, sequences, the Inbox, proposals, system notifications and replies."}
                >
                  {activeCount > 0 && <Button variant="outline" size="sm" className="mt-3" onClick={clearAll}>Clear filters</Button>}
                </ListEmpty>
              ) : (
              rows.map((row) => {
                const Icon = SOURCE_ICON[row.source] ?? Mail;
                const pending = row.status === "pending_review" || row.status === "ai_pending_review";
                const failed = row.status === "failed" || row.status === "bounced";
                const who = row.direction === "inbound" ? (row.fromName || row.fromEmail) : row.toEmail;
                return (
                  <div
                    key={row.key}
                    // On a phone the status and Send/Approve wrap under the subject
                    // instead of squeezing it to a few letters (audit U8).
                    className="flex flex-wrap sm:flex-nowrap items-center gap-x-3 gap-y-1.5 px-3 py-2.5 border-b border-border/60 last:border-0 hover:bg-muted/40 cursor-pointer"
                    {...pressable(() => setSelected(row))}
                  >
                    <span
                      className="shrink-0 size-7 rounded-full flex items-center justify-center"
                      style={{ backgroundColor: `${accent}1f`, color: accent }}
                      title={emailSourceLabel(row.source)}
                    >
                      {failed ? <AlertTriangle className="size-3.5 text-rose-500" />
                        : row.status === "scheduled" ? <CalendarClock className="size-3.5" />
                        : row.status === "skipped" ? <Ban className="size-3.5" />
                        : row.direction === "inbound" ? <Inbox className="size-3.5" />
                        : pending ? <Clock className="size-3.5" />
                        : <Icon className="size-3.5" />}
                    </span>
                    <div className="min-w-0 flex-1 basis-[calc(100%-2.75rem)] sm:basis-0">
                      <div className="text-sm font-medium truncate">{row.subject || "(no subject)"}</div>
                      <div className="text-[11px] text-muted-foreground truncate">
                        {row.direction === "inbound" ? "from " : "to "}{who || "unknown recipient"}
                        {" · "}
                        <span>{emailSourceLabel(row.source)}</span>
                        {row.sourceLabel ? ` · ${row.sourceLabel}` : ""}
                        {row.stepIndex != null ? ` · Step ${row.stepIndex + 1}` : ""}
                        {" · "}
                        {/* A waiting step's own date is when it was planned, often weeks ago: it is in the box that opens. */}
                        {row.waitsFor
                          ? <span title={`Planned for ${fmtExact(row.at)}`}>{row.waitsFor === "workspace" ? "outbound paused" : "campaign not running"}</span>
                          : <span title={fmtExact(row.at)}>{fmt(row.at)}</span>}
                      </div>
                    </div>
                    {row.direction === "outbound" && row.status === "sent" && (
                      <div className="hidden sm:flex items-center gap-2 text-[11px] text-muted-foreground shrink-0">
                        <span className="inline-flex items-center gap-0.5" title="Opens"><MailOpen className="size-3" /> {row.openCount || (row.openedAt ? 1 : 0)}</span>
                        <span className="inline-flex items-center gap-0.5" title="Clicks"><MousePointerClick className="size-3" /> {row.clickCount}</span>
                      </div>
                    )}
                    <span
                      className={cn("shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium capitalize", STATUS_TONE[row.status] ?? "bg-secondary text-muted-foreground")}
                      title={row.failureReason ?? waitingNote(row) ?? undefined}
                    >
                      {statusWord(row)}
                    </span>
                    {pending && row.draftId && (
                      <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                        <Button size="sm" variant="outline" className="h-7 gap-1" disabled={send.isPending} onClick={() => askSend(row)}><Send className="size-3.5" /> Send</Button>
                        <Button size="icon" variant="ghost" className="size-7" title="Approve (sends nothing; it then waits for Send, and auto-send skips it)" aria-label="Approve" onClick={() => approve.mutate({ id: row.draftId! })}><Check className="size-4 text-emerald-500" /></Button>
                        <Button size="icon" variant="ghost" className="size-7" title="Reject" onClick={() => reject.mutate({ id: row.draftId! })}><X className="size-4 text-muted-foreground" /></Button>
                        {/* The full editor (subject A/B, research context, regenerate)
                            renders inline in the drawer — click the row to open it. */}
                      </div>
                    )}
                    {row.status === "approved" && row.draftId && (
                      <div onClick={(e) => e.stopPropagation()}>
                        <Button size="sm" variant="outline" className="h-7 gap-1 shrink-0" disabled={send.isPending} onClick={() => askSend(row)}><Send className="size-3.5" /> Send</Button>
                      </div>
                    )}
                  </div>
                );
              })
              )}
            </div>
            <ListPagerMore page={page + 1} hasMore={!!feed.data?.hasMore} shown={rows.length} onPage={(p) => setPage(p - 1)} />
          </section>
        </div>
      </ListPage>

      <EmailDetail row={selected} onClose={() => setSelected(null)} />
      <AiComposeDialog open={composeOpen} onClose={() => setComposeOpen(false)} />
    </Shell>
  );
}
