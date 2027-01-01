/**
 * AREPerformance — "Campaign results" (/are/performance; "What's Working" until layout step 1)
 *
 * Phase 1 of the continuous-optimisation layer. The honest measurement surface:
 * it reports what the outbound machine actually produced, with NO AI and no
 * recommendations. Later phases propose (and, in Auto, apply) tweaks — those
 * proposals are only trustworthy if this screen's numbers are right, so this
 * ships and gets reviewed first.
 *
 * Three deliberate rules, because a dashboard that flatters is worse than none:
 *   1. Rank by OUTCOMES, not volume. A source that finds 500 prospects and books
 *      nothing ranks below one that finds 20 and books three.
 *   2. Never render a rate off a tiny denominator without saying so — a "0%
 *      reply rate" from 3 sends is noise, not a finding.
 *   3. Distinguish "measured zero" from "not measured". ARE campaign sends carry
 *      no tracking pixel, so opens are reported as unavailable, never as 0.
 */
import { Link } from "wouter";
import { accentText } from "@/lib/accentFill";
import { forbiddenMessage } from "@/lib/forbidden";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { Shell, PageHeader, StatCard, EmptyState, useAccentColor } from "@/components/usip/Shell";
import { AreSubNav } from "@/components/usip/are/AreSubNav";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "@/components/ui/select";
import { BarChart3, Check, History, Info, Lightbulb, Loader2, MailOpen, Radar, TrendingUp, Undo2, X } from "lucide-react";
import { ConfirmButton } from "@/components/usip/Common";
import { QueryError } from "@/components/usip/Shell";
import { useState } from "react";
import { Download } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useWorkspaceRole } from "@/hooks/useWorkspaceRole";
import { useWorkspaceTimezone } from "@/hooks/useWorkspaceTimezone";
import { RANGE_PRESETS, performanceCsv, presetRange, type RangePreset } from "./arePerformanceModel";
import { useSourceNames } from "@/lib/sourceNames";
import { isProspectDatabase } from "@shared/prospectSources";

/** Below this many sends a per-row rate is noise; we show the count, not a verdict. */
const MIN_ROW_SAMPLE = 20;

const SOURCE_LABEL: Record<string, string> = {
  internal_contact: "Internal — contacts",
  internal_lead: "Internal — leads",
  google_business: "Google Business",
  linkedin_company: "LinkedIn — companies",
  linkedin_people: "LinkedIn — people",
  web_scrape: "Web scrape",
  news_event: "News event",
  /* The source is disabled (fabricated attendees), but rows from before that
     still exist and still need a name. Saying so here is cheaper than a reader
     wondering why the number never grows (2026-11-01). */
  industry_event: "Industry event (source disabled)",
  zoominfo: "ZoomInfo",
  clay: "Clay",
  ai_research: "AI research",
};

const REPLY_LABEL: Record<string, string> = {
  willing_to_meet: "Willing to meet",
  follow_up_question: "Follow-up question",
  person_referral: "Referral to someone else",
  out_of_office: "Out of office",
  already_left_company_or_not_right_person: "Left company / wrong person",
  not_interested: "Not interested",
  unsubscribe: "Unsubscribe",
  none_of_the_above: "Other",
  unclassified: "Unclassified",
};

const label = (map: Record<string, string>, k: string) => map[k] ?? k.replace(/_/g, " ");

/** A rate cell that refuses to imply significance from a tiny sample. */
function RateCell({ value, sample }: { value: number; sample: number }) {
  if (sample <= 0) return <span className="text-muted-foreground">—</span>;
  const thin = sample < MIN_ROW_SAMPLE;
  return (
    <span
      className={thin ? "text-muted-foreground" : value > 0 ? "font-semibold text-emerald-700 dark:text-emerald-400" : ""}
      title={thin ? `Only ${sample} in the denominator — treat as indicative, not conclusive` : undefined}
    >
      {value.toFixed(1)}%{thin && <span className="ml-0.5 text-[10px] align-super">*</span>}
    </span>
  );
}

const th = "px-3 py-2 text-left text-[11px] font-medium text-muted-foreground whitespace-nowrap";
const td = "px-3 py-2 text-[13px] tabular-nums whitespace-nowrap border-t border-border/60";

const CONF_TONE: Record<string, string> = {
  high: "border-emerald-500/30 text-emerald-700 bg-emerald-500/10 dark:text-emerald-300",
  medium: "border-amber-500/30 text-amber-700 bg-amber-500/10 dark:text-amber-300",
  low: "border-muted-foreground/30 text-muted-foreground bg-muted",
};

export default function AREPerformance() {
  // A prospect database is "Source N" to members (owner 2026-11-25).
  const sourceNames = useSourceNames();
  const srcLabel = (x: string) => (isProspectDatabase(x) ? sourceNames.label(x) : label(SOURCE_LABEL, x));
  const accent = useAccentColor();
  const utils = trpc.useUtils();
  const recs = trpc.optimization.list.useQuery({ status: "pending", limit: 50 } as any, { retry: false });
  const history = trpc.optimization.list.useQuery({ status: "applied", limit: 20 } as any, { retry: false });
  const optSettings = trpc.optimization.getSettings.useQuery(undefined as any, { retry: false });
  const setOptSettings = trpc.optimization.setSettings.useMutation({
    onSuccess: () => { utils.optimization.getSettings.invalidate(); toast.success("Autonomy updated"); },
    onError: (e) => toast.error(forbiddenMessage(e, "Only admins can change autonomy")),
  });
  const revert = trpc.optimization.revert.useMutation({
    onSuccess: (r: any) => {
      utils.optimization.list.invalidate();
      toast.success(r?.detail ?? "Reverted");
    },
    onError: (e) => toast.error(e.message),
  });
  const approve = trpc.optimization.approve.useMutation({
    onSuccess: (r: any) => {
      utils.optimization.list.invalidate();
      // Distinguish a real change from a recorded-only decision.
      toast.success(r?.detail ?? (r?.applied ? "Applied" : "Recorded"));
    },
    onError: (e) => toast.error(forbiddenMessage(e, "Only admins can act on recommendations")),
  });
  const approveAll = trpc.optimization.approveAll.useMutation({
    onSuccess: (r: any) => {
      utils.optimization.list.invalidate();
      const parts = [`${r.applied} applied`, `${r.recorded} recorded`];
      if (r.skipped) parts.push(`${r.skipped} skipped`);
      if (r.failed?.length) parts.push(`${r.failed.length} failed`);
      toast[r.failed?.length ? "warning" : "success"](parts.join(", "));
    },
    onError: (e) => toast.error(forbiddenMessage(e, "Only admins can act on recommendations")),
  });
  const reopen = trpc.optimization.reopen.useMutation({
    onSuccess: () => { utils.optimization.list.invalidate(); toast.success("Back on the list"); },
    onError: (e) => toast.error(forbiddenMessage(e, "Only admins can act on recommendations")),
  });
  const dismiss = trpc.optimization.dismiss.useMutation({
    // It is never suggested again, so one pressed by mistake can be taken back here.
    onSuccess: (_r, v) => { utils.optimization.list.invalidate(); toast.success("Dismissed: it won't be suggested again", { duration: 10_000, action: { label: "Undo", onClick: () => reopen.mutate({ id: v.id }) } }); },
    onError: (e) => toast.error(forbiddenMessage(e, "Only admins can act on recommendations")),
  });
  const analyze = trpc.optimization.analyzeNow.useMutation({
    onSuccess: (r: any) => {
      utils.optimization.list.invalidate();
      toast.success(
        r?.proposed > 0
          ? `${r.proposed} new recommendation${r.proposed === 1 ? "" : "s"}`
          : "No new recommendations — not enough measured data yet to say anything useful",
      );
    },
    onError: (e) => toast.error(forbiddenMessage(e, "Only admins can run the analyzers")),
  });
  const recRows = (recs.data as any[]) ?? [];
  const appliedRows = (history.data as any[]) ?? [];
  const mode = (optSettings.data as any)?.mode ?? "approval";
  // Everybody may read them; deciding, and the dial, are an admin's (routers/optimization).
  const mayDecide = useWorkspaceRole().isAdmin;

  /**
   * Date and campaign filters (audit 2026-10-20, F20): the server reads them,
   * in the workspace's own days. The CRM Sequence table takes the dates only —
   * a sequence is not a campaign — and says so.
   */
  const { timezone } = useWorkspaceTimezone();
  const [preset, setPreset] = useState<RangePreset>("all");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  const [campaignId, setCampaignId] = useState<number | null>(null);
  const range = preset === "custom"
    ? { ...(customFrom ? { from: customFrom } : {}), ...(customTo ? { to: customTo } : {}) }
    : presetRange(preset, timezone);
  const scope = { ...range, ...(campaignId ? { campaignId } : {}) };
  const filtered = Object.keys(scope).length > 0;
  // Every campaign, archived ones too: a finished campaign's results still count.
  const liveCampaigns = trpc.are.campaigns.list.useQuery({ limit: 200 }, { retry: false });
  const archivedCampaigns = trpc.are.campaigns.list.useQuery({ limit: 200, archived: true }, { retry: false });
  const campaignOptions = [...(liveCampaigns.data ?? []), ...(archivedCampaigns.data ?? [])];

  // The Revenue Engine's own steps (audit 2026-10-20, A22). The CRM Sequence
  // table below is a different product and is labelled as one.
  const areSteps = trpc.are.metrics.areSteps.useQuery(scope, { retry: false, placeholderData: (prev) => prev });
  const steps = trpc.are.metrics.sequenceSteps.useQuery(range, { retry: false, placeholderData: (prev) => prev });
  const sources = trpc.are.metrics.sourceYield.useQuery(scope, { retry: false, placeholderData: (prev) => prev });
  const replies = trpc.are.metrics.replyMix.useQuery(scope, { retry: false, placeholderData: (prev) => prev });

  const areStepRows = areSteps.data ?? [];
  const stepRows = steps.data ?? [];
  const sourceRows = sources.data ?? [];
  // Scoped to replies answering something we sent. The unattributed remainder
  // is the workspace's wider synced mailbox — surfaced as a footnote, never
  // folded into the mix (it would swamp it and mean nothing).
  const replyRows = replies.data?.classes ?? [];
  const attributedReplies = replies.data?.attributed ?? 0;
  const unattributedInbound = replies.data?.unattributedInbound ?? 0;

  // One population (A63): the engine's contacted people who replied, each once.
  const totalSent = areStepRows.reduce((n, r) => n + r.sent, 0);
  const totalReplies = areStepRows.reduce((n, r) => n + r.replies, 0);
  const totalMeetings = areStepRows.reduce((n, r) => n + r.meetings, 0);
  const totalContacted = sourceRows.reduce((n, r) => n + r.contacted, 0);
  const sourceMeetings = sourceRows.reduce((n, r) => n + r.meetings, 0);
  const positive = replyRows.find((r) => r.replyClass === "willing_to_meet")?.count ?? 0;

  // The best-performing step by meetings, only once there's enough to mean it.
  const bestStep = [...areStepRows]
    .filter((r) => r.sent >= MIN_ROW_SAMPLE)
    .sort((a, b) => b.meetingRate - a.meetingRate)[0];

  const loading = areSteps.isLoading || steps.isLoading || sources.isLoading || replies.isLoading;
  // "An empty page means nothing has happened yet" is only true when the
  // metrics loaded (audit 2026-10-20, A63).
  const metricsError = areSteps.error ?? steps.error ?? sources.error ?? replies.error;
  // Recommendations count as content: with metrics empty but a proposal pending,
  // the full-page empty state would hide the only actionable thing here.
  const nothingYet =
    !filtered && !loading && !metricsError && areStepRows.length === 0 && stepRows.length === 0 && sourceRows.length === 0 && replyRows.length === 0
    && recRows.length === 0 && appliedRows.length === 0;

  /** The filters in words, for the CSV and the empty state. */
  const scopeLabel = [
    campaignId ? (campaignOptions.find((c) => c.id === campaignId)?.name ?? `Campaign ${campaignId}`) : "All campaigns",
    range.from || range.to ? `${range.from ?? "the start"} to ${range.to ?? "today"} (${timezone})` : "all time",
  ].join(" · ");
  /** CSV of the four tables as they stand (F20), every cell made spreadsheet-safe. */
  const exportCsv = () => {
    const csv = performanceCsv({
      scopeLabel,
      areSteps: areStepRows, sources: sourceRows, replies: replyRows, sequenceSteps: stepRows,
      sourceLabel: srcLabel, replyLabel: (x) => label(REPLY_LABEL, x),
    });
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `whats-working${campaignId ? `-campaign-${campaignId}` : ""}${range.from ? `-${range.from}` : ""}${range.to ? `-to-${range.to}` : ""}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success("Campaign results exported");
  };

  return (
    <Shell title="Campaign results">
      <PageHeader
        title="Campaign results"
        pageKey="are-performance"
        description="Measured outcomes of the Revenue Engine — which campaign steps, sources and replies actually produce meetings. Reported as-is: no estimates, no projections. CRM Sequences are shown separately."
        icon={<TrendingUp className="size-5" />}
      />
      <AreSubNav />

      <div className="p-4 md:p-6 space-y-6 max-w-7xl mx-auto">
        {/* Filters and export (F20). */}
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <Label htmlFor="perf-campaign" className="text-xs">Campaign</Label>
            <select id="perf-campaign" className="h-8 rounded-md border border-input bg-background px-2 text-xs max-w-[240px]"
              value={campaignId ?? ""} onChange={(e) => setCampaignId(e.target.value ? Number(e.target.value) : null)}>
              <option value="">All campaigns</option>
              {campaignOptions.map((c) => <option key={c.id} value={c.id}>{c.name}{c.archivedAt ? " (archived)" : ""}</option>)}
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="perf-range" className="text-xs">Dates</Label>
            <select id="perf-range" className="h-8 rounded-md border border-input bg-background px-2 text-xs"
              value={preset} onChange={(e) => setPreset(e.target.value as RangePreset)}>
              {RANGE_PRESETS.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
            </select>
          </div>
          {preset === "custom" && (
            <>
              <div className="space-y-1">
                <Label htmlFor="perf-from" className="text-xs">From</Label>
                <Input id="perf-from" type="date" className="h-8 text-xs w-36" value={customFrom} max={customTo || undefined} onChange={(e) => setCustomFrom(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="perf-to" className="text-xs">To</Label>
                <Input id="perf-to" type="date" className="h-8 text-xs w-36" value={customTo} min={customFrom || undefined} onChange={(e) => setCustomTo(e.target.value)} />
              </div>
            </>
          )}
          <span className="text-[11px] text-muted-foreground pb-2">Days are {timezone}'s.</span>
          <Button size="sm" variant="outline" className="h-8 gap-1.5 text-xs ml-auto" disabled={loading || !!metricsError} onClick={exportCsv}>
            <Download className="size-3.5" /> Export CSV
          </Button>
        </div>
        {metricsError && !loading && (
          <QueryError
            compact
            what="the engine's measurements"
            message={metricsError.message}
            onRetry={() => { void areSteps.refetch(); void steps.refetch(); void sources.refetch(); void replies.refetch(); }}
          />
        )}
        {loading ? (
          <div className="flex justify-center py-16"><Loader2 className="size-6 animate-spin text-muted-foreground" /></div>
        ) : nothingYet ? (
          <EmptyState
            icon={BarChart3}
            title="No measured activity yet"
            description="Once sequences send and prospects reply, this page reports exactly what produced meetings. Nothing here is estimated — an empty page means nothing has happened yet, not that measurement is broken."
            action={<Link href="/are/campaigns" className="text-sm font-medium hover:underline" style={{ color: accentText(accent) }}>Go to campaigns</Link>}
          />
        ) : (
          <>
            {/* ── Recommendations ──────────────────────────────────────────
                  Above the metrics because this is the actionable part; the
                  tables below are the evidence behind it. */}
            <Card style={{ borderColor: recRows.length > 0 ? `${accent}55` : undefined }}>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm flex flex-wrap items-center gap-2">
                  <Lightbulb className="size-4" style={{ color: accent }} /> Recommendations
                  {recRows.length > 0 && (
                    <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-4">{recRows.length}</Badge>
                  )}
                  {mayDecide && <div className="ml-auto flex flex-wrap items-center gap-2">
                    {/* Off / Approve / Auto — the same autonomy convention the
                        other autopilots use. Auto only applies proposals that
                        clear the confidence gate, within a daily change budget,
                        and reverts itself if outbound gets worse. */}
                    <Select
                      value={mode}
                      onValueChange={(m) => setOptSettings.mutate({ mode: m as any })}
                      disabled={setOptSettings.isPending || !optSettings.data}
                    >
                      <SelectTrigger className="h-7 w-[132px] text-xs"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="off">Off</SelectItem>
                        <SelectItem value="approval">Approve</SelectItem>
                        <SelectItem value="auto">Autonomous</SelectItem>
                      </SelectContent>
                    </Select>
                    <Button
                      size="sm" variant="outline" className="h-7 gap-1.5 text-xs"
                      disabled={analyze.isPending}
                      onClick={() => analyze.mutate()}
                    >
                      {analyze.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <TrendingUp className="size-3.5" />}
                      Analyse now
                    </Button>
                    {recRows.length > 0 && (
                      <ConfirmButton size="sm" variant="outline" destructive={false} className="h-7 gap-1.5 text-xs" disabled={approveAll.isPending || approve.isPending}
                        title={`Apply all ${recRows.length} recommendation${recRows.length === 1 ? "" : "s"}?`}
                        count={{ n: recRows.length, one: "recommendation" }}
                        description="Applicable changes are made to your live sequences now (each is reversible from History); advisory ones are recorded as accepted. Nothing is sent by this step."
                        confirmLabel="Apply all" onConfirm={() => approveAll.mutate({ ids: recRows.map((r) => r.id) })}>
                        <Check className="size-3.5" /> Apply all ({recRows.length})
                      </ConfirmButton>
                    )}
                  </div>}
                </CardTitle>
              </CardHeader>
              <CardContent className="px-0 pb-0">
                {recRows.length === 0 ? (
                  <p className="px-4 pb-4 text-[13px] text-muted-foreground">
                    Nothing to recommend yet. The analyzers stay silent until there is enough measured
                    activity to say something honest — a suggestion drawn from a handful of sends would
                    be noise. They re-run daily as volume builds.
                  </p>
                ) : (
                  <ul className="divide-y divide-border/60">
                    {recRows.map((r) => (
                      <li key={r.id} className="px-4 py-3">
                        <div className="flex items-start gap-3">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-[13px] font-medium">{r.title}</span>
                              <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-4 capitalize">{r.module}</Badge>
                              <Badge variant="outline" className={`text-[10px] px-1.5 py-0 h-4 ${CONF_TONE[r.confidence] ?? ""}`}>
                                {r.confidence} confidence · n={r.sampleSize}
                              </Badge>
                              {/* An advisory proposal carries no applicable patch — say so
                                  rather than implying a one-click fix exists. */}
                              {!r.proposedValue && (
                                <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-4">advisory</Badge>
                              )}
                            </div>
                            {r.scopeLabel && (
                              <div className="text-[11px] text-muted-foreground mt-0.5">{r.scopeLabel}</div>
                            )}
                            <p className="text-xs text-muted-foreground mt-1.5 leading-relaxed">{r.rationale}</p>
                          </div>
                          {mayDecide && <div className="flex items-center gap-1 shrink-0">
                            <Button
                              size="sm" variant="outline" className="h-7 gap-1 text-xs"
                              disabled={approve.isPending}
                              onClick={() => approve.mutate({ id: r.id })}
                              title={r.proposedValue ? "Apply this change now (reversible)" : "Record that you accept this advice"}
                            >
                              <Check className="size-3.5" /> {r.proposedValue ? "Apply" : "Accept"}
                            </Button>
                            <Button
                              size="icon" variant="ghost" className="size-7 text-muted-foreground"
                              disabled={dismiss.isPending}
                              onClick={() => dismiss.mutate({ id: r.id })}
                              title="Dismiss — never suggest this again"
                            >
                              <X className="size-4" />
                            </Button>
                          </div>}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="px-4 py-2.5 border-t border-border/60 text-[11px] text-muted-foreground">
                  {!mayDecide
                    ? "An admin decides which of these to apply."
                    : mode === "auto"
                    ? "Autonomous: proposals with enough evidence apply themselves (capped per day), and revert automatically if outbound gets worse."
                    : mode === "off"
                      ? "Off: the analyzers don't run on their own. Use Analyse now for a one-off look."
                      : "Approve: nothing changes until you click Apply. Applied changes are tracked and can be reverted."}
                </p>
              </CardContent>
            </Card>

            {/* ── Applied changes ─────────────────────────────────────────
                  The audit trail. Without this, a system that edits your
                  outbound is unaccountable. */}
            {appliedRows.length > 0 && (
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm flex items-center gap-2">
                    <History className="size-4" style={{ color: accent }} /> Applied changes
                    <span className="ml-auto text-[11px] font-normal text-muted-foreground">
                      Judged after 3 days and 30 sends; reverted automatically if worse
                    </span>
                  </CardTitle>
                </CardHeader>
                <CardContent className="px-0 pb-0">
                  <ul className="divide-y divide-border/60">
                    {appliedRows.map((r) => {
                      const ev = r.resultDelta?.evaluation;
                      const tone = ev?.verdict === "improved" ? "text-emerald-700 dark:text-emerald-400"
                        : ev?.verdict === "degraded" ? "text-rose-600 dark:text-rose-400"
                          : "text-muted-foreground";
                      return (
                        <li key={r.id} className="px-4 py-2.5 flex items-start gap-3">
                          <div className="min-w-0 flex-1">
                            <div className="text-[13px] font-medium">{r.title}</div>
                            <div className="text-[11px] text-muted-foreground mt-0.5">
                              {r.resultDelta?.appliedDetail ?? r.scopeLabel}
                              {r.appliedByUserId === null && " · applied autonomously"}
                            </div>
                            <div className={`text-[11px] mt-0.5 ${tone}`}>
                              {ev ? `${ev.verdict.replace(/_/g, " ")} — ${ev.note}` : "Awaiting enough data to judge the result"}
                            </div>
                          </div>
                          {mayDecide && <Button
                            size="sm" variant="ghost" className="h-7 gap-1 text-xs shrink-0 text-muted-foreground"
                            disabled={revert.isPending}
                            onClick={() => revert.mutate({ id: r.id })}
                            title="Undo this change"
                          >
                            <Undo2 className="size-3.5" /> Revert
                          </Button>}
                        </li>
                      );
                    })}
                  </ul>
                </CardContent>
              </Card>
            )}

            {/* Headline counters — raw counts only, no derived claims. */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <StatCard label="Revenue Engine steps sent" value={areSteps.error ? "—" : totalSent} hint="Steps the Revenue Engine sent, email and LinkedIn" />
              <StatCard label="People who replied" value={areSteps.error ? "—" : totalReplies} hint="People the engine contacted who replied by email, each counted once, on their last step" />
              <StatCard label="Willing to meet" value={replies.error ? "—" : positive} tone={positive > 0 ? "success" : undefined} hint="Of those people, the ones whose latest reply asks for a meeting" />
              <StatCard label="Meetings" value={areSteps.error ? "—" : totalMeetings} tone={totalMeetings > 0 ? "success" : undefined} hint="People the engine contacted who booked a meeting, each counted once" />
            </div>

            {/* What is and isn't measured — stated up front, not buried. */}
            <Card className="border-dashed">
              <CardContent className="p-3.5 flex gap-2.5 text-xs text-muted-foreground">
                <Info className="size-4 shrink-0 mt-0.5" style={{ color: accent }} />
                <div className="space-y-1">
                  <p>
                    <span className="font-medium text-foreground">Rates marked <span className="align-super text-[10px]">*</span> come from fewer than {MIN_ROW_SAMPLE} sends</span> — directional only, not a verdict. Rows are ranked by outcome, never by volume.
                  </p>
                  <p>
                    <MailOpen className="mr-1.5 inline size-3.5 align-text-bottom" />
                    Opens count <span className="font-medium text-foreground">distinct messages opened</span>, not pixel hits — mail privacy proxies prefetch images, so treat opens as a soft signal and replies as the real one. Sends made before open tracking shipped show as "not tracked" rather than 0%.
                  </p>
                </div>
              </CardContent>
            </Card>

            {/* ── Revenue Engine step performance (A22) ── */}
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm flex items-center gap-2">
                  <BarChart3 className="size-4" style={{ color: accent }} /> Revenue Engine steps
                  {bestStep && (
                    <span className="ml-auto text-[11px] font-normal text-muted-foreground">
                      Best: {bestStep.campaignName ?? `campaign ${bestStep.campaignId}`} · step {bestStep.stepIndex + 1} ({bestStep.meetingRate.toFixed(1)}% → meeting)
                    </span>
                  )}
                </CardTitle>
              </CardHeader>
              <CardContent className="px-0 pb-0">
                {areSteps.error ? (
                  <div className="px-4 pb-4"><QueryError compact what="the Revenue Engine's steps" message={areSteps.error.message} onRetry={() => areSteps.refetch()} /></div>
                ) : areStepRows.length === 0 ? (
                  <p className="px-4 pb-4 text-[13px] text-muted-foreground">The Revenue Engine has not sent a step yet, so there is no per-step performance to report.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[760px]">
                      <thead>
                        <tr>
                          <th className={th}>Campaign</th>
                          <th className={th}>Step</th>
                          <th className={th}>Sent</th>
                          <th className={th}>Opened</th>
                          <th className={th}>Open rate</th>
                          <th className={th}>Replied</th>
                          <th className={th}>Reply rate</th>
                          <th className={th}>Meetings</th>
                          <th className={th}>Meeting rate</th>
                        </tr>
                      </thead>
                      <tbody>
                        {areStepRows.map((r) => (
                          <tr key={`${r.campaignId}-${r.stepIndex}`} className="hover:bg-muted/50">
                            <td className={`${td} font-medium`}>
                              <Link href={`/are/campaigns/${r.campaignId}`} className="hover:underline">{r.campaignName ?? `Campaign ${r.campaignId}`}</Link>
                            </td>
                            <td className={td}>{r.stepIndex + 1}</td>
                            <td className={td}>{r.sent}</td>
                            <td className={td}>{r.opensTracked ? r.opens : <span className="text-muted-foreground">—</span>}</td>
                            <td className={td}>{r.opensTracked ? <RateCell value={r.openRate} sample={r.trackable} /> : <span className="text-muted-foreground">not tracked</span>}</td>
                            <td className={td}>{r.replies}</td>
                            <td className={td}><RateCell value={r.replyRate} sample={r.sent} /></td>
                            <td className={td}>{r.meetings}</td>
                            <td className={td}><RateCell value={r.meetingRate} sample={r.sent} /></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </CardContent>
            </Card>

            {/* ── CRM Sequences: a different product, counted on its own ── */}
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm flex flex-wrap items-center gap-x-2 gap-y-1">
                  <BarChart3 className="size-4 shrink-0 text-muted-foreground" /> <span>CRM Sequences (not the Revenue Engine)</span>
                  <span className="ml-auto text-[11px] font-normal text-muted-foreground">
                    Emails sent from the Sequences page; not included in the numbers above{campaignId ? " — the campaign filter does not apply here, the dates do" : ""}
                  </span>
                </CardTitle>
              </CardHeader>
              <CardContent className="px-0 pb-0">
                {steps.error ? (
                  <div className="px-4 pb-4"><QueryError compact what="the CRM Sequence steps" message={steps.error.message} onRetry={() => steps.refetch()} /></div>
                ) : stepRows.length === 0 ? (
                  <p className="px-4 pb-4 text-[13px] text-muted-foreground">No CRM Sequence email has been sent yet.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[760px]">
                      <thead>
                        <tr>
                          <th className={th}>Sequence</th>
                          <th className={th}>Step</th>
                          <th className={th}>Sent</th>
                          <th className={th}>Opens</th>
                          <th className={th}>Open rate</th>
                          <th className={th}>Replies</th>
                          <th className={th}>Reply rate</th>
                          <th className={th}>Willing to meet</th>
                          <th className={th}>Meetings</th>
                          <th className={th}>Meeting rate</th>
                        </tr>
                      </thead>
                      <tbody>
                        {stepRows.map((r) => (
                          <tr key={`${r.sequenceId}-${r.stepIndex}`} className="hover:bg-muted/50">
                            <td className={td}>{r.sequenceId}</td>
                            <td className={td}>{r.stepIndex + 1}</td>
                            <td className={td}>{r.sent}</td>
                            <td className={td}>{r.opens}</td>
                            <td className={td}><RateCell value={r.openRate} sample={r.sent} /></td>
                            <td className={td}>{r.replies}</td>
                            <td className={td}><RateCell value={r.replyRate} sample={r.sent} /></td>
                            <td className={td}>{r.positiveReplies}</td>
                            <td className={td}>{r.meetings}</td>
                            <td className={td}><RateCell value={r.meetingRate} sample={r.sent} /></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </CardContent>
            </Card>

            {/* ── Source yield ── */}
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm flex flex-wrap items-center gap-x-2 gap-y-1">
                  <Radar className="size-4 shrink-0" style={{ color: accent }} /> <span>Prospect sources</span>
                  <span className="ml-auto text-[11px] font-normal text-muted-foreground">
                    Ranked by meetings per contacted — {sourceMeetings} meeting{sourceMeetings === 1 ? "" : "s"} from {totalContacted} contacted
                  </span>
                </CardTitle>
              </CardHeader>
              <CardContent className="px-0 pb-0">
                {sources.error ? (
                  <div className="px-4 pb-4"><QueryError compact what="the prospect sources" message={sources.error.message} onRetry={() => sources.refetch()} /></div>
                ) : sourceRows.length === 0 ? (
                  <p className="px-4 pb-4 text-[13px] text-muted-foreground">No prospects have been sourced yet.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[760px]">
                      <thead>
                        <tr>
                          <th className={th}>Source</th>
                          <th className={th}>Found</th>
                          <th className={th}>Avg ICP</th>
                          <th className={th}>Contacted</th>
                          <th className={th}>Replied</th>
                          <th className={th}>Reply rate</th>
                          <th className={th}>Meetings</th>
                          <th className={th}>Meeting rate</th>
                        </tr>
                      </thead>
                      <tbody>
                        {sourceRows.map((r) => (
                          <tr key={r.sourceType} className="hover:bg-muted/50">
                            <td className={`${td} font-medium`}>{srcLabel(r.sourceType)}</td>
                            <td className={td}>{r.discovered}</td>
                            <td className={td}>{r.avgIcpScore || <span className="text-muted-foreground">—</span>}</td>
                            <td className={td}>{r.contacted}</td>
                            <td className={td}>{r.replied}</td>
                            <td className={td}><RateCell value={r.replyRate} sample={r.contacted} /></td>
                            <td className={td}>{r.meetings}</td>
                            <td className={td}><RateCell value={r.meetingRate} sample={r.contacted} /></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </CardContent>
            </Card>

            {/* ── Reply mix ── */}
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm flex items-center gap-2">
                  <MailOpen className="size-4" style={{ color: accent }} /> Reply mix
                  <span className="ml-auto text-[11px] font-normal text-muted-foreground">
                    {attributedReplies} {attributedReplies === 1 ? "person" : "people"} the engine contacted replied, by their latest reply
                  </span>
                </CardTitle>
              </CardHeader>
              <CardContent className="px-0 pb-0">
                {replies.error ? (
                  <div className="px-4 pb-4"><QueryError compact what="the reply mix" message={replies.error.message} onRetry={() => replies.refetch()} /></div>
                ) : replyRows.length === 0 ? (
                  <p className="px-4 pb-4 text-[13px] text-muted-foreground">No replies to the Revenue Engine yet. A raw reply count would hide whether replies progress deals — this breaks them out by intent once they arrive.</p>
                ) : (
                  <ul className="divide-y divide-border/60">
                    {replyRows.map((r) => {
                      const good = r.replyClass === "willing_to_meet";
                      return (
                        <li key={r.replyClass} className="flex items-center gap-3 px-4 py-2.5">
                          <span className={`text-[13px] flex-1 ${good ? "font-medium" : ""}`}>{label(REPLY_LABEL, r.replyClass)}</span>
                          <span className="text-[13px] tabular-nums">{r.count}</span>
                          <span className="w-28 h-1.5 rounded-full bg-muted overflow-hidden">
                            <span
                              className="block h-full rounded-full"
                              style={{ width: `${Math.min(100, r.share)}%`, backgroundColor: good ? "#10b981" : accent }}
                            />
                          </span>
                          <span className="w-12 text-right text-xs tabular-nums text-muted-foreground">{r.share.toFixed(1)}%</span>
                        </li>
                      );
                    })}
                  </ul>
                )}
                {unattributedInbound > 0 && (
                  <p className="px-4 py-3 border-t border-border/60 text-[11px] text-muted-foreground">
                    Excluded: {unattributedInbound.toLocaleString()} inbound message{unattributedInbound === 1 ? "" : "s"} that
                    {" "}matched no outbound send of ours. Mailbox sync records all inbound mail, so counting it here would
                    {" "}measure the whole mailbox rather than campaign performance.
                  </p>
                )}
              </CardContent>
            </Card>
          </>
        )}
      </div>
    </Shell>
  );
}
