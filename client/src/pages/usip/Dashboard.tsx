/**
 * Dashboard — Velocity Home Screen (Mockup B+)
 *
 * Layout:
 *   Row 1: 4 live stat cards with MoM delta badges + goal progress bars
 *   Row 2: Revenue area chart (period dropdown) | Win/Loss donut
 *   Row 3: Stage Funnel bar chart | Top Reps leaderboard (clickable → filtered Pipeline)
 *   Row 4: Recent Opportunities table | AI Drafts Awaiting Review
 *
 * One home (audit 2026-10-20, U33 and X6.3; batch CONB, 2026-11-08): this is
 * the Pipeline view of the home page now. DashboardOverview is the body, and
 * Home (/v2/home) renders it as its "Pipeline" view; /dashboard redirects
 * there (lib/retiredRoutes.ts). The page wrapper below is kept, unrouted, so
 * the redirect can be undone in one line.
 */
import { EmptyNote, PageHeader, Shell, StatCard, useAccentColor } from "@/components/usip/Shell";
import { accentText } from "@/lib/accentFill";
import { FailedLoadsBanner } from "@/components/usip/QueryState";
import { trpc } from "@/lib/trpc";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  ArrowRight,
  ArrowUp,
  ArrowDown,
  Minus,
  BarChart2,
  Briefcase,
  Users,
  UserCheck,
  Loader2,
  Trophy,
  Target,
  TrendingUp,
  Zap,
  RefreshCw,
  Pencil,
  Check,
  Link2,
  UserPlus,
  MessageSquare,
  AlertTriangle,
  Timer, LayoutDashboard, Send, CalendarCheck, CircleAlert
} from "lucide-react";
import { useState, useCallback, useEffect, useRef } from "react";
import { Link, useLocation } from "wouter";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { readGoals, writeGoals } from "@/lib/dashboardGoals";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { invalidateDealReads } from "@/lib/entityCache";

/* ─── constants ───────────────────────────────────────────────────────────── */
/**
 * No goal until somebody sets one (2026-12-31). Every card used to start on a
 * goal nobody chose ($5.0M of pipeline, 20 deals won), so a new workspace was
 * at "0% of goal" against numbers this page had made up.
 */
const NO_GOALS: Record<string, number> = {};

/* ─── helpers ─────────────────────────────────────────────────────────────── */
const fmt$ = (n: number) => {
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(0)}K`;
  return `$${n.toLocaleString()}`;
};

const fmtAxis = (n: number) => {
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(0)}K`;
  return `$${n}`;
};

const fmtRelative = (d: Date) => {
  const secs = Math.floor((Date.now() - d.getTime()) / 1000);
  if (secs < 5)  return "just now";
  if (secs < 60) return `${secs}s ago`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  return `${Math.floor(mins / 60)}h ago`;
};

/**
 * "Updated 5m ago", from when the numbers arrived, and kept current. It was the
 * page's mount time, re-read only when something else re-rendered, so it sat
 * on "just now" (audit 2026-10-20, G69). Its own component, so the tick
 * redraws a line of text and not the charts.
 */
function UpdatedAgo({ at }: { at: number }) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 15_000);
    return () => clearInterval(t);
  }, []);
  return <span>{at > 0 ? `Updated ${fmtRelative(new Date(at))}` : "Loading…"}</span>;
}

const PERIOD_OPTIONS = [
  { value: "1",  label: "Past 30 days",   months: 1 },
  { value: "3",  label: "Past 3 months",  months: 3 },
  { value: "6",  label: "Past 6 months",  months: 6 },
  { value: "12", label: "Past 12 months", months: 12 },
  { value: "24", label: "Past 24 months", months: 24 },
] as const;

const STAGE_COLORS: Record<string, string> = {
  Prospect:    "#60A5FA",
  Qualified:   "#FCD34D",
  Proposal:    "#C084FC",
  Negotiation: "#F87171",
  Closing:     "#2DD4BF",
};

/* ─── Goal progress bar ───────────────────────────────────────────────────── */
function GoalBar({
  goalKey,
  current,
  goals,
  onGoalChange,
  isMoney,
  lowerIsBetter,
}: {
  goalKey: string;
  current: number;
  goals: Record<string, number>;
  onGoalChange: (key: string, val: number) => void;
  isMoney?: boolean;
  /** A limit to stay under, not a goal to reach (G53): more stale proposals read as progress. */
  lowerIsBetter?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const chosen: number | undefined = goals[goalKey];
  const goal = chosen ?? 0;
  const pct = chosen ? Math.min(Math.round((current / chosen) * 100), 100) : 0;
  const met = lowerIsBetter ? current <= goal : current >= goal;
  const word = lowerIsBetter ? "limit" : "goal";
  const barColor = lowerIsBetter
    ? (current > goal ? "#F87171" : pct >= 70 ? "#FCD34D" : "#34D399")
    : (met ? "#34D399" : pct >= 70 ? "#FCD34D" : "#60A5FA");

  const startEdit = () => {
    setDraft(chosen ? String(chosen) : "");
    setEditing(true);
    setTimeout(() => inputRef.current?.select(), 0);
  };

  const commitEdit = () => {
    const v = Number(draft.replace(/[^0-9.]/g, ""));
    if (v > 0) onGoalChange(goalKey, v);
    setEditing(false);
  };

  return (
    <div className="mt-2 space-y-1">
      <div className="flex items-center justify-between text-[10px] text-muted-foreground">
        {!chosen ? (
          <span>No {word} set</span>
        ) : lowerIsBetter ? (
          <span className={met ? "" : "text-red-600 dark:text-red-400 font-semibold"}>
            {met ? `${goal - current} under the limit` : `${current - goal} over the limit`}
          </span>
        ) : (
          <span className={met ? "text-emerald-700 dark:text-emerald-400 font-semibold" : ""}>
            {pct}% of goal
          </span>
        )}
        {editing ? (
          <div className="flex items-center gap-1">
            <input aria-label={lowerIsBetter ? "Limit" : "Goal"}
              ref={inputRef}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onClick={(e) => { e.preventDefault(); e.stopPropagation(); }}
              onKeyDown={(e) => { if (e.key === "Enter") commitEdit(); if (e.key === "Escape") setEditing(false); }}
              className="w-20 border rounded px-1 py-0 text-[10px] bg-background text-foreground"
            />
            <button aria-label="Save"
              onClick={(e) => { e.preventDefault(); e.stopPropagation(); commitEdit(); }}
              className="text-emerald-700 dark:text-emerald-400 hover:text-emerald-800 dark:hover:text-emerald-300"
            >
              <Check className="size-3" />
            </button>
          </div>
        ) : (
          <button
            onClick={(e) => { e.preventDefault(); e.stopPropagation(); startEdit(); }}
            className="flex items-center gap-0.5 hover:text-foreground transition-colors"
          >
            {chosen ? <>{lowerIsBetter ? "Limit" : "Goal"}: {isMoney ? fmt$(chosen) : chosen.toLocaleString()}</> : `Set a ${word}`}
            <Pencil className="size-2.5 ml-0.5" />
          </button>
        )}
      </div>
      {chosen ? (
        <div className="h-1.5 rounded-full bg-secondary overflow-hidden">
          <div
            className="h-full rounded-full transition-all duration-700"
            style={{ width: `${pct}%`, background: barColor }}
          />
        </div>
      ) : null}
    </div>
  );
}

/* ─── Stat card ───────────────────────────────────────────────────────────── */
interface StatProps {
  label: string;
  value: string | number;
  rawValue: number;
  hint?: string;
  /** Percent change; null when the comparison had nothing to compare with. */
  delta?: number | null;
  /** What the delta compares with, e.g. "vs start of month". */
  deltaLabel?: string;
  lowerIsBetter?: boolean;
  icon: React.ElementType;
  iconColor: string;
  loading?: boolean;
  goalKey: string;
  goals: Record<string, number>;
  onGoalChange: (key: string, val: number) => void;
  isMoney?: boolean;
}

function MBStatCard({
  label, value, rawValue, hint, delta, deltaLabel = "vs last month", icon: Icon, iconColor, loading,
  goalKey, goals, onGoalChange, isMoney, lowerIsBetter,
}: StatProps) {
  // null: something now where there was nothing to compare with, which is up.
  const trend = delta === null ? "up" : delta === undefined ? "flat" : delta > 0 ? "up" : delta < 0 ? "down" : "flat";
  // The one number card (2026-12-08). The line under the figure is the hint;
  // the change and the goal are its footer, so neither wraps into the other.
  return (
    <StatCard
      label={label}
      value={value}
      hint={hint}
      icon={Icon as any}
      color={iconColor}
      loading={loading}
      className="h-full hover:shadow-md transition-shadow"
      footer={<>
        {delta !== undefined && (
          <div className="flex items-center gap-1 text-[11px] min-w-0">
            {trend === "up"   && <ArrowUp   className="size-3 shrink-0 text-emerald-500" />}
            {trend === "down" && <ArrowDown className="size-3 shrink-0 text-red-500" />}
            {trend === "flat" && <Minus     className="size-3 shrink-0 text-muted-foreground" />}
            <span className={"truncate " + (trend === "up" ? "text-emerald-700 dark:text-emerald-400 font-semibold" : trend === "down" ? "text-red-600 dark:text-red-400 font-semibold" : "text-muted-foreground")}>
              {delta === null ? `up from none ${deltaLabel}` : `${delta > 0 ? "+" : ""}${delta}% ${deltaLabel}`}
            </span>
          </div>
        )}
        {!loading && (
          <GoalBar
            goalKey={goalKey}
            current={rawValue}
            goals={goals}
            onGoalChange={onGoalChange}
            isMoney={isMoney}
            lowerIsBetter={lowerIsBetter}
          />
        )}
      </>}
    />
  );
}

/* ─── Custom tooltips ─────────────────────────────────────────────────────── */
function RevenueTooltip({ active, payload, label }: any) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border bg-popover text-popover-foreground shadow-lg px-3 py-2 text-xs space-y-1">
      <div className="font-semibold mb-1">{label}</div>
      {payload.map((p: any) => (
        <div key={p.name} className="flex items-center gap-2">
          <span className="size-2 rounded-full inline-block" style={{ background: p.color }} />
          <span className="text-muted-foreground">{p.name}:</span>
          <span className="font-mono font-semibold">{fmt$(p.value)}</span>
        </div>
      ))}
    </div>
  );
}

function FunnelTooltip({ active, payload }: any) {
  if (!active || !payload?.length) return null;
  const d = payload[0].payload;
  return (
    <div className="rounded-lg border bg-popover text-popover-foreground shadow-lg px-3 py-2 text-xs space-y-1">
      <div className="font-semibold">{d.stage}</div>
      <div className="text-muted-foreground">{d.count} deals · {fmt$(d.value)}</div>
    </div>
  );
}

function WinLossTooltip({ active, payload }: any) {
  if (!active || !payload?.length) return null;
  const d = payload[0];
  return (
    <div className="rounded-lg border bg-popover text-popover-foreground shadow-lg px-3 py-2 text-xs">
      <span className="font-semibold" style={{ color: accentText(d.payload.fill) }}>{d.name}</span>
      <span className="ml-2 text-muted-foreground">{d.value} deals</span>
    </div>
  );
}

/* ─── The overview: the body Home's Pipeline view renders ────────────────── */
export function DashboardOverview() {
  const [, navigate] = useLocation();
  const [period, setPeriod] = useState<string>("6");
  const months = PERIOD_OPTIONS.find((o) => o.value === period)?.months ?? 6;

  // Goals are this browser's, and this workspace's alone (G69).
  const { current: workspace } = useWorkspace();
  const wsId = workspace?.id ?? null;
  const [goals, setGoals] = useState<Record<string, number>>(NO_GOALS);
  useEffect(() => {
    if (wsId != null) setGoals(readGoals(localStorage, wsId, NO_GOALS));
  }, [wsId]);

  const handleGoalChange = useCallback((key: string, val: number) => {
    setGoals((prev) => {
      const next = { ...prev, [key]: val };
      if (wsId != null) writeGoals(localStorage, wsId, next);
      return next;
    });
  }, [wsId]);

  const utils = trpc.useUtils();
  const handleRefresh = useCallback(() => {
    invalidateDealReads(utils);
    utils.unipile.metrics.invalidate();
  }, [utils]);

  const { data: stats, isLoading: statsLoading, dataUpdatedAt } = trpc.opportunities.dashboardStats.useQuery();
  const { data: chartData, isLoading: chartLoading } = trpc.opportunities.revenueChart.useQuery({ months });
  // Nothing won and nothing forecast: a flat line at $0 says nothing (2026-12-08).
  const chartEmpty = (chartData ?? []).every((d: any) => !Number(d.revenue) && !Number(d.forecast));
  const { data: funnel } = trpc.opportunities.stageFunnel.useQuery();
  const { data: topReps } = trpc.opportunities.topReps.useQuery();
  const { data: winLoss } = trpc.opportunities.winLoss.useQuery();
  // The same count Home's attention panel shows, from the same query (G56):
  // counted in SQL, five subjects and no bodies (G58).
  const { data: attention } = trpc.attention.summary.useQuery();
  const awaiting = attention?.awaitingDrafts;
  // Newest first, six of them, not the whole board in no order (G53, G58).
  const { data: recentOpps = [] } = trpc.opportunities.recent.useQuery({ limit: 6 });
  const { data: unipileMetrics } = trpc.unipile.metrics.useQuery();
  // Someone with LinkedIn connected was told to connect a channel (2026-12-31).
  const { data: channels } = trpc.unipile.listConnectedAccounts.useQuery();
  const noChannel = channels !== undefined && !channels.some((a) => a.status === "OK");
  // Funnel-strip top-of-funnel count (Prospects). perPage minimal — we only read .total.
  const { data: prospectsData } = trpc.prospects.list.useQuery({ page: 1, perPage: 10 });
  const prospectsTotal = prospectsData?.total ?? 0;

  const accent = useAccentColor();

  const winLossData = winLoss
    ? [
        { name: "Won",  value: winLoss.won,  fill: "#34D399" },
        { name: "Lost", value: winLoss.lost, fill: "#F87171" },
      ]
    : [];

  const maxRepValue = Math.max(...(topReps ?? []).map((r) => r.value), 1);

  return (
      <div className="p-4 md:p-5 space-y-6">
        {/* The last 24 hours at a glance, and what needs you, on the left of
            the Refresh row (owner, 2026-12-08: "add some items across the top
            ... there a lot of blank space there"). The same digest the Today
            view's attention panel shows, from the query already loaded here;
            each count opens the page that holds it. */}
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1" data-home-glance="">
            <span className="font-medium text-foreground/80 mr-0.5">Last 24 hours</span>
            {[
              { label: "emails sent", href: "/v2/emails", Icon: Send, n: attention?.digest24h.emailsSent },
              { label: "replies", href: "/v2/inbox", Icon: MessageSquare, n: attention?.digest24h.repliesReceived },
              { label: "meetings booked", href: "/v2/meetings", Icon: CalendarCheck, n: attention?.digest24h.meetingsBooked },
              { label: "new prospects", href: "/v2/people", Icon: UserPlus, n: attention?.digest24h.prospectsDiscovered },
            ].map(({ label, href, Icon, n }) => (
              <Link key={label} href={href} className="inline-flex items-center gap-1.5 rounded-lg border bg-card px-3 py-1.5 shadow-xs hover:border-primary/50 hover:bg-primary/5 transition-colors">
                <Icon className="size-3.5 shrink-0" style={{ color: accent }} />
                <span className="font-semibold tabular-nums text-foreground">{attention ? (n ?? 0).toLocaleString() : "–"}</span>
                {label}
              </Link>
            ))}
            {(attention?.totalNeedingYou ?? 0) > 0 && (
              <Link href="/v2/home?view=today" className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 font-medium text-amber-800 dark:text-amber-300 hover:bg-amber-500/15 transition-colors">
                <CircleAlert className="size-3.5 shrink-0" />
                <span className="tabular-nums">{attention!.totalNeedingYou.toLocaleString()}</span> {attention!.totalNeedingYou === 1 ? "needs" : "need"} you
              </Link>
            )}
          </div>
          <UpdatedAgo at={dataUpdatedAt} />
          <button
            onClick={handleRefresh}
            className="flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs hover:bg-secondary transition-colors"
          >
            <RefreshCw className="size-3" /> Refresh
          </button>
        </div>

        {/* ── Funnel overview: the workflow at a glance ── */}
        <div className="rounded-xl border bg-card p-4">
          <div className="text-xs font-medium text-muted-foreground mb-3">
            Sales funnel — Prospect → Lead → Opportunity → Customer
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {[
              { label: "Prospects", href: "/v2/people", count: prospectsTotal },
              { label: "Active leads", href: "/v2/inbound/leads", count: stats?.activeLeads ?? 0 },
              { label: "Open opportunities", href: "/pipeline", count: stats?.openOppsCount ?? 0 },
              { label: "Customers", href: "/customers", count: stats?.customerCount ?? 0 },
            ].map((s, i, arr) => (
              <div key={s.label} className="flex items-center gap-2 flex-1 min-w-[130px]">
                <Link href={s.href} className="flex-1 min-w-0 rounded-lg hover:opacity-90 transition-opacity">
                  <StatCard size="sm" label={s.label} value={(s.count ?? 0).toLocaleString()} />
                </Link>
                {i < arr.length - 1 && (
                  <span aria-hidden className="text-muted-foreground shrink-0">→</span>
                )}
              </div>
            ))}
          </div>
        </div>

        {/* ── Row 1: Live stat cards with goal progress ── */}
        <div className="grid grid-cols-1 sm:grid-cols-2 @2xl/page:grid-cols-3 @5xl/page:grid-cols-5 gap-4" data-tour-id="dashboard-kpi-grid">
          <Link href="/pipeline">
            <MBStatCard
              label="Pipeline Value"
              value={fmt$(stats?.pipelineValue ?? 0)}
              rawValue={stats?.pipelineValue ?? 0}
              hint={`${stats?.openOppsCount ?? 0} open opps`}
              delta={stats?.pipelineDelta}
              deltaLabel="vs start of month"
              icon={BarChart2}
              iconColor="#60A5FA"
              loading={statsLoading}
              goalKey="pipelineValue"
              goals={goals}
              onGoalChange={handleGoalChange}
              isMoney
            />
          </Link>
          <Link href="/pipeline">
            <MBStatCard
              label="Won this month"
              value={`${stats?.closedWonCount ?? 0} deals`}
              rawValue={stats?.closedWonCount ?? 0}
              hint={fmt$(stats?.closedWonValue ?? 0)}
              delta={stats?.closedWonDelta}
              deltaLabel="vs same days last month"
              icon={Briefcase}
              iconColor="#34D399"
              loading={statsLoading}
              goalKey="closedWon"
              goals={goals}
              onGoalChange={handleGoalChange}
            />
          </Link>
          <Link href="/v2/inbound/leads">
            <MBStatCard
              label="Active Leads"
              value={(stats?.activeLeads ?? 0).toLocaleString()}
              rawValue={stats?.activeLeads ?? 0}
              hint={`${stats?.leadsThisMonth ?? 0} new this month`}
              delta={stats?.leadsDelta}
              deltaLabel="new, vs same days last month"
              icon={Users}
              iconColor="#C084FC"
              loading={statsLoading}
              goalKey="activeLeads"
              goals={goals}
              onGoalChange={handleGoalChange}
            />
          </Link>
          <Link href="/customers">
            <MBStatCard
              label="Customers"
              value={stats?.customerCount ?? 0}
              rawValue={stats?.customerCount ?? 0}
              delta={stats?.customerDelta}
              deltaLabel="vs start of month"
              icon={UserCheck}
              iconColor="#F87171"
              loading={statsLoading}
              goalKey="customers"
              goals={goals}
              onGoalChange={handleGoalChange}
            />
          </Link>
          <Link href="/proposals">
            <MBStatCard
              label="Stale Proposals"
              value={(stats?.staleProposals ?? 0).toLocaleString()}
              rawValue={stats?.staleProposals ?? 0}
              hint={
                (stats?.expiringProposals ?? 0) > 0
                  ? `${stats?.expiringProposals} expiring soon`
                  : "no expiring soon"
              }
              icon={AlertTriangle}
              iconColor="#F59E0B"
              loading={statsLoading}
              goalKey="staleProposals"
              goals={goals}
              onGoalChange={handleGoalChange}
              lowerIsBetter
            />
          </Link>
        </div>

        {/* ── Row 2: Revenue chart + Win/Loss donut ── */}
        <div className="grid grid-cols-1 @3xl/page:grid-cols-3 gap-4">
          {/* Revenue chart — 2/3 width */}
          <div className="@3xl/page:col-span-2 rounded-xl border bg-card" data-tour-id="dashboard-revenue-chart">
            <div className="px-5 py-4 border-b flex items-center justify-between">
              <div className="flex items-center gap-2">
                <TrendingUp className="size-4" style={{ color: accent }} />
                <span className="text-base font-semibold">Revenue</span>
              </div>
              <Select value={period} onValueChange={setPeriod}>
                <SelectTrigger className="w-40 h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PERIOD_OPTIONS.map((o) => (
                    <SelectItem key={o.value} value={o.value} className="text-xs">
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="p-5">
              {chartLoading ? (
                <div className="h-64 flex items-center justify-center text-muted-foreground text-sm">
                  <Loader2 className="size-4 animate-spin mr-2" /> Loading chart…
                </div>
              ) : chartEmpty ? (
                <EmptyNote icon={TrendingUp} title="No revenue yet" description="Won deals appear here month by month, with the forecast beside them." actionLabel="Open the pipeline" actionHref="/pipeline" />
              ) : (
                <ResponsiveContainer width="100%" height={260}>
                  <AreaChart data={chartData ?? []} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                    <defs>
                      <linearGradient id="gradRevenue" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%"  stopColor={accent}    stopOpacity={0.3} />
                        <stop offset="95%" stopColor={accent}    stopOpacity={0.02} />
                      </linearGradient>
                      <linearGradient id="gradForecast" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%"  stopColor="#C084FC" stopOpacity={0.3} />
                        <stop offset="95%" stopColor="#C084FC" stopOpacity={0.02} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                    <XAxis dataKey="label" tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} axisLine={false} tickLine={false} />
                    <YAxis tickFormatter={fmtAxis} tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} axisLine={false} tickLine={false} width={56} />
                    <Tooltip content={<RevenueTooltip />} />
                    <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 12, paddingTop: 12 }} formatter={(name: string, e: any) => <span style={{ color: accentText(e?.color ?? "") }}>{name}</span>} />
                    <Area type="monotone" dataKey="revenue"  name="Total Revenue"      stroke={accent}    strokeWidth={2.5} fill="url(#gradRevenue)"  dot={false} activeDot={{ r: 4 }} />
                    <Area type="monotone" dataKey="forecast" name="Forecasted Revenue" stroke="#C084FC" strokeWidth={2} strokeDasharray="5 3" fill="url(#gradForecast)" dot={false} activeDot={{ r: 4 }} />
                  </AreaChart>
                </ResponsiveContainer>
              )}
            </div>
          </div>

          {/* Win/Loss donut — 1/3 width */}
          <div className="rounded-xl border bg-card">
            <div className="px-5 py-4 border-b flex items-center gap-2">
              <Target className="size-4 text-amber-500" />
              <span className="text-base font-semibold">Win / Loss</span>
              <span className="ml-auto text-xs text-muted-foreground">Last 90 days</span>
            </div>
            <div className="p-5 flex flex-col items-center gap-4">
              {winLossData.every((d) => d.value === 0) ? (
                <EmptyNote icon={Target} title="No closed deals yet" description="Mark a deal won or lost on the pipeline and the split shows here." actionLabel="Open the pipeline" actionHref="/pipeline" className="py-2" />
              ) : (
                <>
                  <ResponsiveContainer width="100%" height={180}>
                    <PieChart>
                      <Pie
                        data={winLossData}
                        cx="50%"
                        cy="50%"
                        innerRadius={52}
                        outerRadius={78}
                        paddingAngle={3}
                        dataKey="value"
                        strokeWidth={0}
                      >
                        {winLossData.map((entry, i) => (
                          <Cell key={i} fill={entry.fill} />
                        ))}
                      </Pie>
                      <Tooltip content={<WinLossTooltip />} />
                    </PieChart>
                  </ResponsiveContainer>
                  <div className="grid grid-cols-2 gap-3 w-full text-center">
                    <Link
                      href="/pipeline"
                      className="rounded-lg bg-emerald-500/10 border border-emerald-500/20 py-2 hover:bg-emerald-500/20 transition-colors cursor-pointer"
                      title="View the Won column on the pipeline board"
                    >
                      <div className="text-xl font-bold text-emerald-700 dark:text-emerald-400">{winLoss?.won ?? 0}</div>
                      <div className="text-xs text-muted-foreground">Won</div>
                      <div className="text-xs font-mono text-emerald-700 dark:text-emerald-400">{fmt$(winLoss?.wonValue ?? 0)}</div>
                    </Link>
                    <Link
                      href="/pipeline"
                      className="rounded-lg bg-red-500/10 border border-red-500/20 py-2 hover:bg-red-500/20 transition-colors cursor-pointer"
                      title="View the Lost column on the pipeline board"
                    >
                      <div className="text-xl font-bold text-red-600 dark:text-red-400">{winLoss?.lost ?? 0}</div>
                      <div className="text-xs text-muted-foreground">Lost</div>
                      <div className="text-xs font-mono text-red-600 dark:text-red-400">{fmt$(winLoss?.lostValue ?? 0)}</div>
                    </Link>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>

        {/* ── Row 3: Stage Funnel + Top Reps ── */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Stage Funnel */}
          <div className="rounded-xl border bg-card">
            <div className="px-5 py-4 border-b flex items-center gap-2">
              <Zap className="size-4 text-yellow-500" />
              <span className="text-base font-semibold">Pipeline Funnel</span>
            </div>
            <div className="p-5">
              {(funnel ?? []).length === 0 ? (
                <EmptyNote icon={Zap} title="No open deals" description="Each open deal is counted under its stage." actionLabel="Add a deal" actionHref="/pipeline?new=1" />
              ) : (
                <ResponsiveContainer width="100%" height={200}>
                  <BarChart data={funnel ?? []} layout="vertical" margin={{ top: 0, right: 16, left: 0, bottom: 0 }}>
                    <XAxis type="number" tickFormatter={fmtAxis} tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} axisLine={false} tickLine={false} />
                    <YAxis type="category" dataKey="stage" tick={{ fontSize: 12, fill: "var(--muted-foreground)" }} axisLine={false} tickLine={false} width={80} />
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" horizontal={false} />
                    <Tooltip content={<FunnelTooltip />} cursor={{ fill: "var(--muted)", opacity: 0.3 }} />
                    <Bar dataKey="value" radius={[0, 4, 4, 0]} maxBarSize={22}>
                      {(funnel ?? []).map((entry, i) => (
                        <Cell key={i} fill={STAGE_COLORS[entry.stage] ?? accent} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              )}
            </div>
          </div>

          {/* Top Reps leaderboard — rows are clickable → /pipeline?owner=<userId> */}
          <div className="rounded-xl border bg-card">
            <div className="px-5 py-4 border-b flex items-center gap-2">
              <Trophy className="size-4 text-amber-500" />
              <span className="text-base font-semibold">Top Reps</span>
              <span className="ml-auto text-xs text-muted-foreground">Won this month · click to drill down</span>
            </div>
            <div className="p-4 space-y-3">
              {(topReps ?? []).length === 0 ? (
                <EmptyNote icon={Trophy} title="No deals won this month yet" description="Reps are ranked by what they win." />
              ) : (
                (topReps ?? []).map((rep, i) => {
                  const pct = Math.round((rep.value / maxRepValue) * 100);
                  const medalColors = ["#FCD34D", "#94A3B8", "#CD7F32"];
                  const barColor = i < 3 ? medalColors[i] : accent;
                  return (
                    <button
                      key={rep.userId}
                      className="w-full space-y-1 text-left group rounded-lg px-2 py-1 hover:bg-secondary/60 transition-colors cursor-pointer"
                      onClick={() => navigate(`/pipeline?owner=${rep.userId}`)}
                      title={`View ${rep.name}'s open deals`}
                    >
                      <div className="flex items-center justify-between text-sm">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold w-4 text-center" style={{ color: accentText(barColor) }}>
                            {i === 0 ? "🥇" : i === 1 ? "🥈" : i === 2 ? "🥉" : `#${i + 1}`}
                          </span>
                          <span className="font-medium truncate max-w-[120px] group-hover:underline">{rep.name}</span>
                        </div>
                        <div className="text-right flex items-center gap-1">
                          <span className="font-mono font-semibold text-xs">{fmt$(rep.value)}</span>
                          <span className="text-muted-foreground text-xs">· {rep.count} deals</span>
                          <ArrowRight className="size-3 text-muted-foreground opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity" />
                        </div>
                      </div>
                      <div className="h-1.5 rounded-full bg-secondary overflow-hidden">
                        <div
                          className="h-full rounded-full transition-all duration-700"
                          style={{ width: `${pct}%`, background: barColor }}
                        />
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>

        {/* ── Row 4½: Unipile Multichannel Metrics ── */}
        <div className="rounded-xl border bg-card">
          <div className="px-5 py-4 border-b flex items-center gap-2">
            <Link2 className="size-4" style={{ color: "#0A66C2" }} />
            <span className="text-base font-semibold">Multichannel Outreach</span>
            <Link href="/v2/settings/connected-accounts" className="ml-2 text-xs flex items-center gap-1" style={{ color: accentText(accent) }}>
              Manage <ArrowRight className="size-3" />
            </Link>
          </div>
          <div className="p-5">
            {/* Stat row */}
            <div className="grid grid-cols-3 gap-4 mb-5">
              <Link
                href="/v2/inbox?tab=social&view=chats"
                className="rounded-lg border bg-secondary/30 p-3 text-center block hover:bg-secondary/60 transition-colors cursor-pointer"
                style={{ borderLeftWidth: 3, borderLeftColor: "#0A66C2" }}
                title="View multichannel messages in the Inbox"
              >
                <div className="flex items-center justify-center gap-1 mb-1">
                  <MessageSquare className="size-3.5" style={{ color: "#0A66C2" }} />
                  <span className="text-[11px] text-muted-foreground uppercase tracking-wide">Messages · 30 days</span>
                </div>
                <div className="text-2xl font-bold font-mono tabular-nums" style={{ color: accentText("#0A66C2") }}>
                  {unipileMetrics?.messagesSent ?? 0}
                </div>
              </Link>
              <Link
                href="/v2/inbox?tab=social&view=chats"
                className="rounded-lg border bg-secondary/30 p-3 text-center block hover:bg-secondary/60 transition-colors cursor-pointer"
                style={{ borderLeftWidth: 3, borderLeftColor: "#34D399" }}
                title="View accepted connections in the Inbox"
              >
                <div className="flex items-center justify-center gap-1 mb-1">
                  <UserPlus className="size-3.5 text-emerald-500" />
                  <span className="text-[11px] text-muted-foreground uppercase tracking-wide">Connections · all time</span>
                </div>
                <div className="text-2xl font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                  {unipileMetrics?.connectionsAccepted ?? 0}
                </div>
              </Link>
              <Link
                href="/v2/inbox?tab=social&view=chats"
                className="rounded-lg border bg-secondary/30 p-3 text-center block hover:bg-secondary/60 transition-colors cursor-pointer"
                style={{ borderLeftWidth: 3, borderLeftColor: "#FCD34D" }}
                title="View outreach activity in the Inbox"
              >
                <div className="flex items-center justify-center gap-1 mb-1">
                  <Target className="size-3.5 text-amber-500" />
                  <span className="text-[11px] text-muted-foreground uppercase tracking-wide">Acceptance · all time</span>
                </div>
                <div className="text-2xl font-bold font-mono tabular-nums text-amber-700 dark:text-amber-400">
                  {unipileMetrics?.acceptanceRate ?? 0}%
                </div>
              </Link>
            </div>
            {/* Provider breakdown bar chart */}
            {(unipileMetrics?.byProvider ?? []).length === 0 ? (
              <div className="text-sm text-muted-foreground text-center py-2">
                {unipileMetrics ? "No messages sent in the last 30 days." : "Loading…"}
                {noChannel && <>{" "}<Link href="/v2/settings/connected-accounts" className="underline" style={{ color: accentText(accent) }}>Connect a channel</Link> to start.</>}
              </div>
            ) : (
              <div className="space-y-2">
                {(unipileMetrics?.byProvider ?? []).map((p) => {
                  const maxCount = Math.max(...(unipileMetrics?.byProvider ?? []).map((x) => x.count), 1);
                  const pct = Math.round((p.count / maxCount) * 100);
                  const PROVIDER_COLORS: Record<string, string> = {
                    LINKEDIN: "#0A66C2",
                    WHATSAPP: "#25D366",
                    INSTAGRAM: "#E1306C",
                    MESSENGER: "#0084FF",
                    TELEGRAM: "#2AABEE",
                    TWITTER: "#000000",
                    MICROSOFT: "#0078D4",
                    IMAP: "#6B7280",
                  };
                  const color = PROVIDER_COLORS[p.provider.toUpperCase()] ?? accent;
                  return (
                    <div key={p.provider} className="flex items-center gap-3">
                      <span className="text-xs text-muted-foreground w-20 shrink-0 capitalize">{p.provider.toLowerCase()}</span>
                      <div className="flex-1 h-2 rounded-full bg-secondary overflow-hidden">
                        <div
                          className="h-full rounded-full transition-all duration-700"
                          style={{ width: `${pct}%`, background: color }}
                        />
                      </div>
                      <span className="text-xs font-mono font-semibold w-8 text-right tabular-nums" style={{ color: accentText(color) }}>{p.count}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* ── Row 4: Recent Opps + AI Drafts ── */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Recent Opportunities */}
          <div className="rounded-xl border bg-card" data-tour-id="dashboard-recent-opps">
            <div className="px-5 py-3.5 border-b flex items-center">
              <div className="text-sm font-semibold">Recent Opportunities</div>
              <span className="ml-2 text-xs text-muted-foreground">newest first</span>
              <Link href="/pipeline" className="ml-auto text-xs flex items-center gap-1" style={{ color: accentText(accent) }}>
                View pipeline <ArrowRight className="size-3" />
              </Link>
            </div>
            <div className="divide-y">
              {recentOpps.length === 0 && (
                <EmptyNote icon={Briefcase} title="No deals yet" actionLabel="Add a deal" actionHref="/pipeline?new=1" />
              )}
              {recentOpps.map((o) => {
                const stageColor = STAGE_COLORS[o.stage ? o.stage.charAt(0).toUpperCase() + o.stage.slice(1) : ""] ?? accent;
                return (
                  <Link
                    key={o.id}
                    href={`/opportunities/${o.id}`}
                    className="flex items-center gap-3 px-5 py-3 hover:bg-secondary/50 transition-colors"
                  >
                    <div
                      className="size-2 rounded-full shrink-0"
                      style={{ background: stageColor }}
                    />
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium truncate">{o.name}</div>
                      <div className="text-xs text-muted-foreground truncate">{o.accountName} ·{" "}
                        <span style={{ color: accentText(stageColor) }}>{o.stage}</span>
                      </div>
                    </div>
                    <div className="font-mono text-sm tabular-nums shrink-0 font-semibold" style={{ color: accentText(stageColor) }}>
                      {fmt$(Number(o.value ?? 0))}
                    </div>
                  </Link>
                );
              })}
            </div>
          </div>

          {/* AI Drafts */}
          <div className="rounded-xl border bg-card">
            <div className="px-5 py-3.5 border-b flex items-center">
              <div className="flex items-center gap-2">
                <Zap className="size-3.5 text-violet-500" />
                <div className="text-sm font-semibold">Drafts Awaiting Review</div>
                {(awaiting?.count ?? 0) > 0 && (
                  <span className="ml-1 rounded-full bg-violet-500/20 text-violet-700 dark:text-violet-300 text-xs font-bold px-2 py-0.5">
                    {awaiting?.count}
                  </span>
                )}
              </div>
              {/* No source filter: this card counts EVERY draft awaiting review
                  (CRM, AI and sequence alike), so the link lands on all of them.
                  That page's "awaiting" also lists approved drafts not yet sent. */}
              <Link href="/v2/emails?status=awaiting" className="ml-auto text-xs flex items-center gap-1" style={{ color: accentText(accent) }}>
                Review queue <ArrowRight className="size-3" />
              </Link>
            </div>
            <div className="p-4">
              {(awaiting?.count ?? 0) === 0 ? (
                <div className="text-sm text-muted-foreground py-2 flex items-center gap-2">
                  <span className="text-emerald-700 dark:text-emerald-400">✓</span> No drafts in the queue — you're all caught up!
                </div>
              ) : (
                <div className="space-y-2">
                  {(awaiting?.items ?? []).map((d) => (
                    <Link
                      key={d.id}
                      href="/v2/emails?status=awaiting"
                      className="block rounded-lg border bg-secondary/30 px-3 py-2.5 hover:bg-secondary/60 transition-colors"
                      style={{ borderLeftWidth: 3, borderLeftColor: "#C084FC" }}
                    >
                      <div className="text-sm font-medium truncate">{d.subject || "(no subject)"}</div>
                      {d.toEmail && <div className="text-xs text-muted-foreground truncate mt-0.5">to {d.toEmail}</div>}
                    </Link>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

      </div>
  );
}

/* ─── The old page: kept, unrouted (U33) ──────────────────────────────────── */
export default function Dashboard() {
  return (
    <Shell title="Dashboard">
      <PageHeader title="Dashboard" description="Your unified revenue intelligence overview — pipeline health, activity metrics, and team performance at a glance. Set goals, track progress, and drill into any metric instantly." pageKey="dashboard"
        icon={<LayoutDashboard className="size-5" />}
      />
      {/* A failed load says so instead of showing an empty page (audit X1.6). */}
      <div className="px-4 md:px-6 pt-2 empty:hidden"><FailedLoadsBanner /></div>
      <DashboardOverview />
    </Shell>
  );
}
