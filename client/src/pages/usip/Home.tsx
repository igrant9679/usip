/**
 * Home — the redesigned home page with a layout editor (/v2/home).
 *
 * Mirrors Apollo's home: a "Welcome, {name} 👋" header with Edit layout, and a
 * stack of widget cards. Clicking "Edit layout" enters edit mode — each widget
 * gets a drag handle + delete, a "+" opens the Widget library (categorised:
 * Execution / Recommended / Summary / Reports), drag reorders, and Cancel /
 * Save changes persist the layout (localStorage for now).
 *
 * Several widgets are wired to live data (People → prospects, Companies →
 * accounts, Tasks → tasks, Sequence stats → sequences, Email stats →
 * dataHealth); the rest are compact scaffolds.
 *
 * THE one home page (audit 2026-10-20, U33 and X6.3; batch CONB,
 * 2026-11-08). The Dashboard (/dashboard) and this page were two homes that
 * disagreed (G56); they are views of this page now: Today (what needs
 * you, below), This week (ThisWeekView, 2027-01-01) and Pipeline (the
 * Dashboard's numbers, DashboardOverview). "/"
 * renders this page too. `?view=today|week|pipeline` picks a view; without it the
 * page opens on the person's "Set as home" choice, which is stored on the
 * server (users.home_view) instead of in one browser (hooks/useHomeView).
 * /dashboard redirects to the Pipeline view (lib/retiredRoutes.ts).
 */
import { accentText, accentFill, deeper } from "@/lib/accentFill";
import { Suspense, useMemo, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { DashboardOverview } from "./Dashboard";
import { useHomeView } from "@/hooks/useHomeView";
import { HOME_CHOICES, resolveHomeView } from "@/lib/homeChoice";
import { lazyChunk } from "@/lib/lazyChunk";
import { tablistProps, tabProps } from "@/lib/tabs";
import { Shell, useAccentColor } from "@/components/usip/Shell";
import { PageTitleRow } from "@/components/usip/PageTitleRow";
import { AttentionPanel } from "@/components/usip/AttentionPanel";
import { SetupChecklist } from "@/components/usip/SetupChecklist";
import { useAuth } from "@/_core/hooks/useAuth";
import { useWorkspaceRole } from "@/hooks/useWorkspaceRole";
import { trpc } from "@/lib/trpc";
import { ASK_ALONE } from "@/lib/askAlone";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Pencil, Plus, X, GripVertical, Trash2, Sparkles, Users, Building2,
  ListChecks, Mail, MessageSquare, Lightbulb, DollarSign, Activity, BarChart3,
  Phone, ArrowRight, Inbox, Home as HomeIcon,
} from "lucide-react";
import { FailedLoadsBanner } from "@/components/usip/QueryState";
import { ResponsiveRail } from "@/components/usip/ResponsiveRail";
import { TaskMenu } from "@/components/usip/TaskMenu";
import { useStageLabel } from "@/lib/stageLabels";
import { useWorkspaceTimezone } from "@/hooks/useWorkspaceTimezone";
import { taskRecordHref, taskRecordName, taskWithoutRecord } from "@/lib/taskRecord";
import { UNCONFIRMED_FITS_HREF, UNWRITTEN_FITS_HREF, cardState, dayOf, dueLabel, replyFrom, replySubject, tasksForHome, type CardState } from "@/lib/homeCards";

const ThisWeekView = lazyChunk(() => import("@/components/usip/home/ThisWeekView").then((m) => ({ default: m.ThisWeekView })));

const LS_KEY = "velocity_home_layout_v1";
const LS_HEIGHTS = "velocity_home_heights_v1";

type Ctx = {
  accent: string;
  isManager: boolean;
  suggested: { basis: keyof typeof SUGGESTED_BECAUSE; people: Array<{ id: number; name: string; title: string | null; company: string | null; fit: keyof typeof FIT_WORDS | null }>; unconfirmed?: number; unchecked?: number; unwritten?: number } | undefined;
  companies: any[];
  tasks: any[];
  sequences: any[];
  metrics: any;
  replies: any[];
  deals: any[];
  calls: any[];
  convStats: any;
  attention: any;
  /** A deal stage's admin-given label (not its key). */
  stageLabel: (key: string | null | undefined) => string;
  timeZone: string;
  now: number;
};

type WidgetDef = {
  title: string;
  category: "Execution" | "Recommended" | "Summary" | "Reports";
  icon: any;
  /** The page with all of them. */
  all?: { label: string; href: string };
  render: (c: Ctx) => React.ReactNode;
};

/* ── small building blocks ── */
/** One line of a card. The whole line opens what it names. */
const ROW = "-mx-2 border-b border-border/50 last:border-0";
function MiniRow({ primary, secondary, right, href, menu }: { primary: string; secondary?: string; right?: React.ReactNode; href: string; /** Beside the link, not in it. */ menu?: React.ReactNode }) {
  const row = (
    <Link href={href} className={cn("flex items-center gap-3 rounded-md px-2 py-1.5 hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-ring", menu ? "min-w-0 flex-1" : ROW)}>
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium truncate">{primary}</div>
        {secondary && <div className="text-[11px] text-muted-foreground truncate">{secondary}</div>}
      </div>
      {right}
    </Link>
  );
  return menu ? <div className={cn("flex items-center gap-1", ROW)}>{row}{menu}</div> : row;
}
function EmptyHint({ text }: { text: string }) {
  return <p className="text-xs text-muted-foreground py-4 text-center">{text}</p>;
}
function statRow(items: { l: string; v: string | number }[], accent: string) {
  return (
    <div className="grid grid-cols-3 sm:grid-cols-6 gap-3">
      {items.map((s) => (
        <div key={s.l} className="min-w-0">
          <div className="text-lg font-semibold tabular-nums truncate" style={{ color: accentText(accent) }}>{s.v}</div>
          <div className="text-[10px] uppercase tracking-wide text-muted-foreground truncate">{s.l}</div>
        </div>
      ))}
    </div>
  );
}

const SUGGESTED_BECAUSE = { fit: "Your best fits", newest: "Your newest people", both: "Your best fits, then your newest people," } as const;
const FIT_WORDS = { excellent: "Excellent fit", good: "Good fit", fair: "Fair fit" } as const;

const WIDGETS: Record<string, WidgetDef> = {
  recommendations: {
    title: "Recommendations", category: "Recommended", icon: Lightbulb,
    render: (c) => {
      // Only what the data says. "Some domains aren't fully verified" was shown
      // to everyone, and nothing in the app checks a domain (audit 2026-10-20, G57).
      const noEmailPct = c.metrics?.total ? 100 - (c.metrics?.pctWithEmail ?? 0) : 0;
      const recs = noEmailPct > 0
        ? [{ t: "Enrich contacts missing an email", d: `${noEmailPct}% of contacts have no email on file.`, tag: "Data", to: "/v2/data-enrichment" }]
        : [];
      return recs.length === 0 ? <EmptyHint text="Nothing to recommend right now." /> : (
        <div>
          {recs.map((r) => (
            <MiniRow key={r.t} primary={r.t} secondary={r.d} href={r.to} right={<span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium">{r.tag} <ArrowRight className="size-3" /></span>} />
          ))}
        </div>
      );
    },
  },
  people: {
    // Called "Suggested leads" until 2026-12-31, and listed the five newest
    // rows of People, whoever they were (services/suggestedPeople.ts).
    title: "People to reach out to", category: "Execution", icon: Users, all: { label: "All people", href: "/v2/people?sort=fit" },
    render: (c) => {
      const { basis, people, unconfirmed = 0, unchecked = unconfirmed, unwritten = 0 } = c.suggested ?? { basis: "newest" as const, people: [] };
      // Checking one again seldom says more: how many of them that is, before somebody pays for it.
      const noAnswer = unconfirmed - unchecked;
      // Said here because nothing else does: they are in no list of problems,
      // they just never come up.
      // No good fit is new: the ones already known are a way on, where the card ended.
      const known = unwritten > 0 && (
        <p className="pt-2 text-xs text-muted-foreground">
          {unwritten.toLocaleString()} good {unwritten === 1 ? "fit has" : "fits have"} a confirmed address and no email yet.{" "}
          They aren't new: a campaign left them out, for instance, or they have a task already.{" "}
          <Link href={UNWRITTEN_FITS_HREF} className="font-medium text-foreground underline underline-offset-2">Show them</Link>
        </p>
      );
      const more = unconfirmed > 0 && (
        <p className="pt-2 text-xs text-muted-foreground">
          {unconfirmed.toLocaleString()} good {unconfirmed === 1 ? "fit has" : "fits have"} an email address that isn't confirmed, so campaigns leave them out.{" "}
          {noAnswer > 0 && (unchecked > 0
            ? `${unchecked.toLocaleString()} ${unchecked === 1 ? "was" : "were"} never checked; the other ${noAnswer.toLocaleString()} gave no clear answer. `
            : unconfirmed === 1 ? "It was checked and gave no clear answer. " : "All were checked and gave no clear answer. ")}
          <Link href={UNCONFIRMED_FITS_HREF} className="font-medium text-foreground underline underline-offset-2">Show them</Link>
          {/* Only a manager's toolbar has it (SelectionToolbar.tsx). */}
          {c.isManager ? ", select them, and choose Enrich, then Verify emails." : ". A manager can verify the addresses."}
        </p>
      );
      return people.length === 0
        ? <><EmptyHint text="Nobody new to suggest. People with a checked address show up here until somebody starts on them." />{known}{more}</>
        : (
          <div>
            <p className="pb-1 text-[11px] text-muted-foreground">
              {SUGGESTED_BECAUSE[basis]} with a checked address that nobody is working on yet: no email, call, meeting, task, campaign or sequence.
            </p>
            {people.map((p) => (
              <MiniRow key={p.id} href={`/prospects/${p.id}`} primary={p.name} secondary={[p.title, p.company].filter(Boolean).join(" · ") || undefined}
                right={<span className="shrink-0 text-[11px] text-muted-foreground">{p.fit ? FIT_WORDS[p.fit] : "Not scored yet"}</span>} />
            ))}
            {known}
            {more}
          </div>
        );
    },
  },
  companies: {
    title: "Recently updated companies", category: "Execution", icon: Building2, all: { label: "All companies", href: "/v2/companies" },
    render: (c) => c.companies.length === 0 ? <EmptyHint text="No accounts yet." /> : (
      <div>{c.companies.slice(0, 5).map((a) => <MiniRow key={a.id} href={`/v2/companies/${a.id}`} primary={a.name} secondary={[a.industry, a.region].filter(Boolean).join(" · ") || a.domain} />)}</div>
    ),
  },
  tasks: {
    title: "Your tasks", category: "Execution", icon: ListChecks, all: { label: "All tasks", href: "/v2/tasks" },
    render: (c) => {
      // The viewer's own open tasks: the server reads ownerOnly and status (G57).
      const open = tasksForHome(c.tasks, c.timeZone, c.now);
      return open.length === 0 ? <EmptyHint text="No open tasks. Nice." /> : (
        <div>{open.slice(0, 5).map((t) => {
          const due = dueLabel(t, c.timeZone, c.now);
          return (
            <MiniRow key={t.id} href={taskRecordHref(t) ?? "/v2/tasks"} primary={t.title}
              secondary={[t.recordGone ? taskWithoutRecord(t) : t.recordName ? taskRecordName(t) : null, t.type && t.type !== "todo" ? String(t.type).replace(/_/g, " ") : null, t.priority && t.priority !== "normal" ? `${t.priority} priority` : null].filter(Boolean).join(" · ") || undefined}
              right={<span className={cn("shrink-0 text-[11px]", due.late ? "font-medium text-rose-700 dark:text-rose-400" : "text-muted-foreground")}>{due.text}</span>}
              menu={<TaskMenu task={t} />} />
          );
        })}</div>
      );
    },
  },
  // These four used to be DEAD — recent-replies was a hardcoded empty hint,
  // email/call stats rendered literal zeros, pending-deals never queried
  // deals. A widget that always shows nothing teaches the user the page is
  // broken ("I don't see any in there"), which is worse than no widget.
  "recent-replies": {
    // It has always listed the ones to answer, not every recent one.
    title: "Replies to answer", category: "Execution", icon: MessageSquare, all: { label: "All to answer", href: "/v2/inbox?filter=unhandled" },
    render: (c) => c.replies.length === 0
      ? <EmptyHint text="No replies to answer. They show up here when people respond." />
      : (
        <div>{c.replies.slice(0, 5).map((r: any) => (
          <MiniRow key={r.id} href={`/v2/inbox?reply=${r.id}`} primary={replyFrom(r)} secondary={replySubject(r.subject)}
            right={<span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{dayOf(r.receivedAt, c.timeZone, c.now)}</span>} />
        ))}</div>
      ),
  },
  "email-stats": {
    title: "Email stats", category: "Summary", icon: Mail,
    render: (c) => statRow([
      { l: "Sent (24h)", v: c.attention?.digest24h.emailsSent ?? 0 },
      { l: "Replies (24h)", v: c.attention?.digest24h.repliesReceived ?? 0 },
      { l: "To answer", v: c.convStats?.unhandled ?? 0 },
      { l: "With email", v: c.metrics?.withEmail ?? 0 }, { l: "Verified", v: `${c.metrics?.pctVerified ?? 0}%` },
    ], c.accent),
  },
  "call-stats": {
    title: "Call stats", category: "Summary", icon: Phone,
    render: (c) => {
      const calls = c.calls ?? [];
      const inbound = calls.filter((x: any) => x.direction === "inbound").length;
      return statRow([
        { l: "Recent calls", v: calls.length },
        { l: "Inbound", v: inbound },
        { l: "Outbound", v: calls.length - inbound },
      ], c.accent);
    },
  },
  "pending-deals": {
    title: "Pending deals", category: "Recommended", icon: DollarSign, all: { label: "All deals", href: "/pipeline" },
    render: (c) => {
      // Open deals, newest first, classified on the server by each deal's own
      // pipeline: the same reading as the Dashboard's open count (G56). This
      // read every deal and the default pipeline's stages only.
      const open = c.deals ?? [];
      return open.length === 0
        ? <EmptyHint text="No open deals right now." />
        : (
          <div>{open.slice(0, 5).map((d: any) => (
            <MiniRow key={d.id} href={`/opportunities/${d.id}`} primary={d.name}
              secondary={[c.stageLabel(d.stage), d.value ? `$${Number(d.value).toLocaleString()}` : null].filter(Boolean).join(" · ")} />
          ))}</div>
        );
    },
  },
  "sequence-stats": {
    title: "Sequence stats", category: "Reports", icon: Activity,
    render: (c) => {
      const active = c.sequences.filter((s) => s.status === "active").length;
      const enrolled = c.sequences.reduce((n, s) => n + (s.enrolledCount ?? 0), 0);
      return statRow([{ l: "Sequences", v: c.sequences.length }, { l: "Active", v: active }, { l: "Enrolled", v: enrolled }], c.accent);
    },
  },
  "data-health": {
    title: "Data health", category: "Reports", icon: BarChart3,
    render: (c) => statRow([
      { l: "Contacts", v: c.metrics?.total ?? 0 }, { l: "% Email", v: `${c.metrics?.pctWithEmail ?? 0}%` }, { l: "% Phone", v: `${c.metrics?.pctWithPhone ?? 0}%` },
    ], c.accent),
  },
};

const DEFAULT_LAYOUT = ["recommendations", "people", "email-stats", "tasks", "recent-replies"];
const CATEGORIES = ["Execution", "Recommended", "Summary", "Reports"] as const;

function loadLayout(): string[] {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) { const arr = JSON.parse(raw); if (Array.isArray(arr)) return arr.filter((k) => WIDGETS[k]); }
  } catch { /* ignore */ }
  return DEFAULT_LAYOUT;
}
function loadHeights(): Record<string, number> {
  try {
    const raw = localStorage.getItem(LS_HEIGHTS);
    if (raw) { const obj = JSON.parse(raw); if (obj && typeof obj === "object") return obj; }
  } catch { /* ignore */ }
  return {};
}

/** The Today view: the old Home, attention panel first, then the widgets. */
function TodayView({ viewBar }: { viewBar: React.ReactNode }) {
  const [, setLocation] = useLocation();
  const accent = useAccentColor();
  const { user } = useAuth();
  const { isManager } = useWorkspaceRole();

  const [editing, setEditing] = useState(false);
  const [layout, setLayout] = useState<string[]>(loadLayout);
  const [draft, setDraft] = useState<string[]>([]);
  const [heights, setHeights] = useState<Record<string, number>>(loadHeights);
  const [draftHeights, setDraftHeights] = useState<Record<string, number>>({});
  const [libOpen, setLibOpen] = useState(false);
  const [dragIdx, setDragIdx] = useState<number | null>(null);

  // live data for widgets
  // perPage MUST be >= 10 — prospects.list's zod floor. This was 8, which
  // failed validation and the `?? []` swallowed the error, so "Suggested
  // leads" rendered "No prospects yet." against 1,190 real People (owner
  // screenshot 2026-08-26). A filter either narrows the view or it lies —
  // and so does a silently-defaulted error.
  // Goes through everybody in People: the rest of the page does not wait for it.
  const suggestedQ = trpc.prospects.suggested.useQuery(undefined, ASK_ALONE);
  // The companies card shows five, the last changed first.
  const companiesQ = trpc.accounts.list.useQuery({ limit: 5 });
  const companies = (companiesQ.data ?? []) as any[];
  // "Your tasks" listed everyone's (audit 2026-10-20, G57).
  const tasksQ = trpc.tasks.list.useQuery({ ownerOnly: true, status: "open" });
  const tasks = (tasksQ.data ?? []) as any[];
  // The one definition of open/dueToday/overdue, in the workspace's timezone,
  // over the Tasks page's scope (audit 2026-10-20, R72): a rep's own tasks, a
  // manager's everyone's. It counted every task in the workspace for everyone.
  const taskStats = trpc.tasks.stats.useQuery({ mine: true }).data as any;
  const sequencesQ = trpc.sequences.list.useQuery();
  const sequences = (sequencesQ.data ?? []) as any[];
  const metricsQ = trpc.dataHealth.getMetrics.useQuery();
  const metrics = metricsQ.data as any;
  const trend = trpc.workspace.trend7d.useQuery().data;
  const convStatsQ = trpc.conversations.stats.useQuery();
  const convStats = convStatsQ.data as any;
  const notifs = (trpc.notifications.list.useQuery().data ?? []) as any[];
  // Feed the four widgets that used to render hardcoded emptiness/zeros.
  const repliesQ = trpc.conversations.list.useQuery({ filter: "unhandled" });
  const replies = (repliesQ.data ?? []) as any[];
  const dealsQ = trpc.opportunities.recent.useQuery({ openOnly: true, limit: 5 });
  const deals = (dealsQ.data ?? []) as any[];
  const callsQ = trpc.voiceAgents.listCalls.useQuery({ limit: 50 });
  const calls = (callsQ.data ?? []) as any[];
  const attentionQ = trpc.attention.summary.useQuery();
  const attention = attentionQ.data as any;
  const stageLabel = useStageLabel();
  const { timezone: timeZone } = useWorkspaceTimezone();
  const ctx: Ctx = { accent, isManager, suggested: suggestedQ.data, companies, tasks, sequences, metrics, replies, deals, calls, convStats, attention, stageLabel, timeZone, now: Date.now() };
  // Until a card's figures are here it says so: "No open tasks. Nice." flashed
  // by on every load, and stayed when the load had failed.
  const cardStates: Record<string, CardState> = {
    recommendations: cardState(metricsQ), people: cardState(suggestedQ), companies: cardState(companiesQ), tasks: cardState(tasksQ),
    "recent-replies": cardState(repliesQ), "email-stats": cardState(attentionQ, convStatsQ, metricsQ), "call-stats": cardState(callsQ),
    "pending-deals": cardState(dealsQ), "sequence-stats": cardState(sequencesQ), "data-health": cardState(metricsQ),
  };

  const current = editing ? draft : layout;

  const startEdit = () => { setDraft([...layout]); setDraftHeights({ ...heights }); setEditing(true); };
  const cancelEdit = () => { setEditing(false); setLibOpen(false); setDraft([]); setDraftHeights({}); };
  const saveEdit = () => {
    setLayout(draft); setHeights(draftHeights);
    try { localStorage.setItem(LS_KEY, JSON.stringify(draft)); localStorage.setItem(LS_HEIGHTS, JSON.stringify(draftHeights)); } catch { /* ignore */ }
    setEditing(false); setLibOpen(false);
  };

  const removeWidget = (key: string) => setDraft((d) => d.filter((k) => k !== key));
  const addWidget = (key: string) => setDraft((d) => (d.includes(key) ? d : [...d, key]));
  const reorder = (from: number, to: number) => setDraft((d) => { const n = [...d]; const [m] = n.splice(from, 1); n.splice(to, 0, m); return n; });

  const firstName = (user?.name ?? "there").split(" ")[0];
  const available = useMemo(() => Object.keys(WIDGETS), []);

  return (
      <div className="flex flex-col h-full min-h-0">
        {/* header */}
        {/* The one page header (2026-12-08): title and actions, then the views
            as tabs. It wraps on a phone instead of running off (audit U8). */}
        <PageTitleRow title={editing ? "Editing home layout" : `Welcome, ${firstName} 👋`} accent={accent} tabs={editing ? undefined : viewBar}>
          {editing ? (
            <>
              <Button variant="ghost" size="sm" className="h-8" onClick={cancelEdit}>Cancel</Button>
              <Button size="sm" className="h-8" style={accentFill(accent)} onClick={saveEdit}>Save changes</Button>
            </>
          ) : (
            <>
              <Button variant="outline" size="sm" className="h-8 gap-1.5" onClick={startEdit}><Pencil className="size-3.5" /> Edit layout</Button>
              <Button size="sm" className="h-8 gap-1.5" style={accentFill(deeper(accent))} onClick={() => setLocation("/are")}><Sparkles className="size-3.5" /> Generate Pipeline</Button>
            </>
          )}
        </PageTitleRow>

        {/* hero strip — today at a glance + honest 7-day sparklines + autopilot ticker */}
        {!editing && (
          <div className="shrink-0 grid grid-cols-3 gap-2 px-4 py-2.5 border-b border-border/70 sm:flex sm:flex-wrap sm:items-center sm:gap-2.5 md:px-6"
            style={{ background: `linear-gradient(90deg, ${accent}14, transparent 65%)` }}>
            <HeroChip label="Meetings today" value={trend ? trend.meetings?.[6] ?? 0 : null} series={trend?.meetings} color="#10B981" onClick={() => setLocation("/v2/meetings")} />
            {/* Server-computed, not recounted here. This filtered on
                `dueAt <= endOfToday` with NO lower bound, so all 144 overdue
                tasks were counted as due today (186 shown against a true 0),
                and it used new Date().setHours(...) — the BROWSER's day, the
                same UTC-day bug activities.ts records having fixed server-side
                using the workspace timezone. Two copies, one fixed. */}
            <HeroChip label="Tasks due today" value={taskStats ? taskStats.dueToday ?? 0 : null} series={trend?.activities} color="#F59E0B" onClick={() => setLocation("/v2/tasks?view=today")} />
            <HeroChip label="Replies to answer" value={convStats ? convStats.unhandled ?? 0 : null} series={trend?.replies} color="#8B5CF6" onClick={() => setLocation("/v2/inbox?filter=unhandled")} />
            <div className="hidden flex-1 sm:block" />
            <button type="button" onClick={() => setLocation("/v2/inbox?tab=notifications")} className="hidden lg:flex min-w-0 max-w-md items-center gap-2 text-left">
              <span className="shrink-0 size-1.5 rounded-full animate-pulse" style={{ backgroundColor: accent }} />
              <span className="truncate text-xs text-muted-foreground hover:text-foreground">
                {(() => { const n = notifs.find((x: any) => ["are_event", "workflow_fired", "system"].includes(x.kind)); return n ? `${n.title}${n.body ? ` — ${String(n.body).slice(0, 80)}` : ""}` : "Autopilots are quiet right now"; })()}
              </span>
            </button>
          </div>
        )}

        <div className="shrink-0 px-4 md:px-6 empty:hidden"><FailedLoadsBanner /></div>

        <div className="flex flex-1 min-h-0">
          {/* canvas */}
          <div className="flex-1 min-w-0 relative">
            {editing && (
              <button
                onClick={() => setLibOpen((v) => !v)}
                title="Add widget"
                aria-label="Add widget"
                className="absolute top-3 right-4 z-20 size-9 rounded-lg border bg-card shadow-sm flex items-center justify-center hover:bg-muted"
              >
                <Plus className="size-4" style={{ color: accent }} />
              </button>
            )}
            <div className="h-full overflow-auto p-4 md:p-6">
            <div className="max-w-4xl mx-auto space-y-4">
              {/* The daily question, answered first: what needs me, and what
                  did the autopilots do while I was away. Widgets come after. */}
              {/* A new account's four setup steps, above everything until
                  they are done (layout step 6). Admins only; renders nothing
                  once all four are done or an admin hides it. */}
              {!editing && <SetupChecklist />}
              {!editing && <AttentionPanel />}
              {current.length === 0 && (
                <div className="text-center py-16 border border-dashed rounded-xl">
                  <p className="text-sm text-muted-foreground">No widgets on your home.</p>
                  {editing && <Button size="sm" className="mt-3" style={accentFill(accent)} onClick={() => setLibOpen(true)}><Plus className="size-4 mr-1" /> Add a widget</Button>}
                </div>
              )}
              {current.map((key, i) => {
                const w = WIDGETS[key];
                if (!w) return null;
                const Icon = w.icon;
                const h = (editing ? draftHeights : heights)[key];
                return (
                  <div
                    key={key}
                    draggable={editing}
                    onDragStart={() => setDragIdx(i)}
                    onDragOver={(e) => { if (editing) e.preventDefault(); }}
                    onDrop={() => { if (editing && dragIdx !== null && dragIdx !== i) reorder(dragIdx, i); setDragIdx(null); }}
                    className={cn("rounded-xl border bg-card shadow-sm", editing && "ring-1 ring-border cursor-move")}
                  >
                    <div className="flex items-center gap-2 px-4 py-2.5 border-b border-border/60">
                      {editing && <GripVertical className="size-4 text-muted-foreground/60 shrink-0" />}
                      <Icon className="size-4 shrink-0" style={{ color: accent }} />
                      <h2 className="text-sm font-semibold flex-1">{w.title}</h2>
                      {!editing && w.all && <Link href={w.all.href} className="shrink-0 text-xs font-medium text-muted-foreground hover:text-foreground hover:underline">{w.all.label}</Link>}
                      {editing && <button onClick={() => removeWidget(key)} className="p-1 rounded text-muted-foreground hover:text-destructive" title="Remove widget"><Trash2 className="size-4" /></button>}
                    </div>
                    <div
                      className="p-4 overflow-auto"
                      style={{ height: h ? `${h}px` : undefined, resize: editing ? "vertical" : "none" }}
                      onMouseUp={(e) => { if (!editing) return; const ht = (e.currentTarget as HTMLElement).clientHeight; setDraftHeights((d) => ({ ...d, [key]: ht })); }}
                    >
                      {cardStates[key] === "loading" ? <EmptyHint text="Loading…" />
                        : cardStates[key] === "failed" ? <EmptyHint text="This couldn't be loaded. Reload the page to try again." />
                        : w.render(ctx)}
                    </div>
                  </div>
                );
              })}

            </div>
            </div>
          </div>

          {/* widget library */}
          {editing && libOpen && (
            <ResponsiveRail
              title="Widget library"
              side="right"
              open
              onOpenChange={setLibOpen}
              ownHeader
              className="w-80 shrink-0 border-l border-border bg-card flex-col min-h-0"
            >
              <div className="flex items-center justify-between px-4 h-11 border-b border-border">
                <h2 className="text-sm font-semibold">Widget library</h2>
                <button aria-label="Close" onClick={() => setLibOpen(false)} className="p-1 text-muted-foreground hover:text-foreground"><X className="size-4" /></button>
              </div>
              <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-5">
                {CATEGORIES.map((cat) => {
                  const items = available.filter((k) => WIDGETS[k].category === cat && !draft.includes(k));
                  if (items.length === 0) return null;
                  return (
                    <div key={cat}>
                      <div className="text-xs font-semibold mb-2">{cat}</div>
                      <div className="grid grid-cols-2 gap-2">
                        {items.map((k) => {
                          const w = WIDGETS[k];
                          const Icon = w.icon;
                          return (
                            <button key={k} onClick={() => addWidget(k)} className="rounded-lg border p-3 text-left hover:bg-muted/40 hover:shadow-sm transition-all">
                              <div className="size-8 rounded-md flex items-center justify-center mb-2" style={{ backgroundColor: `${accent}1f`, color: accent }}><Icon className="size-4" /></div>
                              <div className="text-xs font-medium leading-tight">{w.title}</div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
                {/* already added */}
                {draft.length > 0 && (
                  <div>
                    <div className="text-xs font-semibold mb-2 text-muted-foreground">Already added</div>
                    <div className="flex flex-wrap gap-1.5">
                      {draft.map((k) => (
                        <span key={k} className="inline-flex items-center gap-1 text-[11px] px-2 py-1 rounded-full bg-secondary text-muted-foreground">
                          {WIDGETS[k]?.title}
                          <button aria-label="Remove widget" onClick={() => removeWidget(k)} className="hover:text-destructive"><X className="size-3" /></button>
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </ResponsiveRail>
          )}
        </div>
      </div>
  );
}

/**
 * The home page: Today, This week or Pipeline, with "Set as home" beside the switch.
 * The view in the URL wins; otherwise the person's saved choice; otherwise
 * Pipeline, which is what "/" showed anyone who never chose (G56).
 */
export default function Home() {
  const search = useSearch();
  const [, setLocation] = useLocation();
  const accent = useAccentColor();
  const { homeView, chosen, setHomeView, saving } = useHomeView();
  const view = resolveHomeView(search, chosen ? homeView : null);
  const isHome = chosen ? homeView === view : view === "pipeline";
  const label = HOME_CHOICES.find((c) => c.view === view)?.label ?? "Home";

  // Home's views, as the tab row under its header.
  const viewBar = (
    <div className="flex items-center gap-2 px-4 pt-0.5 pb-2" data-home-views>
      <div {...tablistProps("Home views")} className="flex items-center rounded-md border p-0.5">
        {HOME_CHOICES.map((c) => (
          <button {...tabProps(view === c.view)} key={c.view} type="button"
            onClick={() => setLocation(`/v2/home?view=${c.view}`, { replace: true })}
            className={cn("rounded px-2.5 py-1 text-xs transition-colors", view === c.view ? "bg-secondary font-medium text-foreground" : "text-muted-foreground hover:text-foreground")}>
            {c.tab}
          </button>
        ))}
      </div>
      {/* "Set as home", per person (U33): which view "/" and Home open on. */}
      {isHome ? (
        <span className="hidden sm:inline-flex items-center gap-1 text-[11px] text-muted-foreground" title="Velocity opens on this view">
          <HomeIcon className="size-3" style={{ color: accent }} /> Your home
        </span>
      ) : (
        <Button variant="ghost" size="sm" className="h-7 gap-1 text-xs" disabled={saving}
          title={`Open Velocity on ${label} on every device you sign in on`}
          onClick={() => setHomeView(view)}>
          <HomeIcon className="size-3" /> Set as home
        </Button>
      )}
    </div>
  );

  return (
    <Shell title="Home">
      {view === "pipeline" ? (
        <div className="flex flex-col h-full min-h-0">
          <PageTitleRow title="Home" accent={accent} tabs={viewBar} />
          <div className="shrink-0 px-4 md:px-6 empty:hidden"><FailedLoadsBanner /></div>
          <div className="flex-1 min-h-0 overflow-auto" data-tour-id="home-pipeline">
            {/* Here as well as on Today (2026-12-31): a new account opens on
                this view, a page of zeros that said nothing about what to do. */}
            <div className="px-4 md:px-5 pt-4 md:pt-5 empty:hidden"><SetupChecklist /></div>
            <DashboardOverview />
          </div>
        </div>
      ) : view === "week" ? (
        <div className="flex flex-col h-full min-h-0">
          <PageTitleRow title="Home" accent={accent} tabs={viewBar} />
          <div className="shrink-0 px-4 md:px-6 empty:hidden"><FailedLoadsBanner /></div>
          <div className="flex-1 min-h-0 overflow-auto">
            <Suspense fallback={<p className="p-4 text-xs text-muted-foreground md:p-5">Reading the week…</p>}><ThisWeekView /></Suspense>
          </div>
        </div>
      ) : (
        <TodayView viewBar={viewBar} />
      )}
    </Shell>
  );
}

/* ── Home hero strip pieces (vibrance batch) ─────────────────────────────── */

function Sparkline({ series, color }: { series?: number[]; color: string }) {
  const data = series && series.length >= 2 ? series : [0, 0, 0, 0, 0, 0, 0];
  const max = Math.max(...data, 1);
  const pts = data.map((v, i) => `${(i / (data.length - 1)) * 56},${16 - (v / max) * 14}`).join(" ");
  return (
    <svg viewBox="0 0 56 18" className="h-[18px] w-[56px] shrink-0" aria-hidden>
      <polyline points={pts} fill="none" stroke={color} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" opacity="0.9" />
    </svg>
  );
}

/** On a phone the three share one row, number over label: stacked, with the sparklines, they took a fifth of the screen. */
function HeroChip({ label, value, series, color, onClick }: { label: string; /** null until it has arrived: a 0 would be a guess. */ value: number | null; series?: number[]; color: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex min-w-0 flex-col items-start rounded-lg border bg-card px-2.5 py-1.5 shadow-sm transition-colors hover:bg-muted/60 sm:flex-row sm:items-center sm:gap-2.5 sm:px-3"
      style={{ borderColor: `${color}55` }}
    >
      <span className="text-lg font-semibold tabular-nums" style={{ color: `color-mix(in srgb, ${color} 60%, var(--foreground))` }}>{value ?? "–"}</span>
      <span className="text-[11px] leading-tight text-muted-foreground text-left">{label}<span className="hidden sm:inline"><br />7-day trend</span></span>
      <span className="hidden sm:block"><Sparkline series={series} color={color} /></span>
    </button>
  );
}
