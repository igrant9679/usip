/**
 * Calls — the Engage → "Calls" surface (/v2/calls).
 *
 * AI calls (2026-10-04) are queued from People and approved here before they
 * dial (AiCallQueue). Human calls are modelled as tasks: tasks can be
 * type `call`, and call outcomes are logged as activities on a record. This
 * page is the rep's call queue — the call-type tasks across the workspace —
 * tied to the existing `tasks.list` / `tasks.setStatus` endpoints. Calls are
 * scheduled/logged from a contact, lead or account record.
 */
import { clearYear } from "@shared/clearYear";
import { accentFill } from "@/lib/accentFill";
import { useMemo, useState } from "react";
import { Link, useLocation } from "wouter";
import { Shell, useAccentColor } from "@/components/usip/Shell";
import {
  ListPage, ListPageHeader, ListViews, FilterRail, FilterGroup, CheckRow, ChoiceRows, ListToolbar,
  ListLoading, ListError, ListEmpty, LIST_SECTION, LIST_BODY,
} from "@/components/usip/ListKit";
import { useIsMobile } from "@/hooks/useMobile";
import { urlParam, useUrlState } from "@/lib/urlState";
import { AiCallQueue } from "@/components/usip/calls/AiCallQueue";
import { CallDetail } from "@/components/usip/calls/CallDetail";
import { TaskMenu } from "@/components/usip/TaskMenu";
import { formatPhone } from "@shared/phoneFormat";
import { agentNumbers } from "@shared/voiceCapacity";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import {
  Phone, Check, Link as LinkIcon, CalendarClock, AlertTriangle, PhoneOff,
  AudioLines, PhoneIncoming, PhoneOutgoing, ChevronDown, Settings2,
} from "lucide-react";
import { invalidateTaskReads } from "@/lib/entityCache";
import { taskRecordHref, taskRecordName, taskWithoutRecord } from "@/lib/taskRecord";
import { callsRefreshMs } from "@shared/callInsights";

type Task = {
  id: number;
  title: string;
  type?: string | null;
  status: string;
  priority?: string | null;
  dueAt?: string | Date | null;
  relatedType?: string | null;
  recordName?: string | null;
  recordGone?: boolean;
  relatedId?: number | null;
};

/** The open call queue shows this many, soonest due first; the counts above are whole. */
const CALL_QUEUE_LIMIT = 200;
/** Completed calls shown at first, and how many more each "Show more" adds. */
const DONE_STEP = 10;
const DONE_MAX = 500;
/** The AI call log, the same way (the server's ceiling is 500). */
const AI_CALLS_STEP = 50;
const AI_CALLS_MAX = 500;

function fmtDue(d?: string | Date | null): string {
  if (!d) return "No due date";
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString(undefined, { ...clearYear(date), month: "short", day: "numeric" }) + " " + date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

// Matches the tasks.priority enum: low | normal | high | urgent.
const PRIORITY_TONE: Record<string, string> = {
  urgent: "bg-rose-100 text-rose-800 dark:bg-rose-900/30 dark:text-rose-300",
  high: "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300",
  normal: "bg-secondary text-muted-foreground",
  low: "bg-secondary text-muted-foreground",
};

const VOICE_STATUS_TONE: Record<string, string> = {
  completed: "text-emerald-700 dark:text-emerald-400",
  in_progress: "text-sky-700 dark:text-sky-400",
  ringing: "text-sky-700 dark:text-sky-400",
  failed: "text-rose-600 dark:text-rose-400",
  no_answer: "text-amber-700 dark:text-amber-400",
  queued: "text-muted-foreground",
};

function fmtDuration(sec?: number | null): string {
  if (sec == null) return "—";
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
}

/** Grok voice agents strip + inbound/outbound agent call log (voice_calls). */
function VoiceAgentsPanel({ accent }: { accent: string }) {
  const [, setLocation] = useLocation();
  const agents = trpc.voiceAgents.list.useQuery();
  // The log stopped at the latest 50 (rough-edges review, 2026-12-09).
  const [callLimit, setCallLimit] = useState(AI_CALLS_STEP);
  const calls = trpc.voiceAgents.listCalls.useQuery({ limit: callLimit }, { placeholderData: (prev) => prev, refetchInterval: (q) => callsRefreshMs(q.state.data as any) });
  const [expandedId, setExpandedId] = useState<number | null>(null);

  const agentRows = (agents.data ?? []) as Record<string, any>[];
  const callRows = (calls.data ?? []) as Record<string, any>[];

  return (
    <section>
      <div className="mb-2 flex items-center gap-2">
        <h2 className="text-sm font-semibold flex items-center gap-2">
          <AudioLines className="size-4" style={{ color: accent }} /> AI voice agents
        </h2>
        <div className="flex-1" />
        <Button variant="outline" size="sm" className="h-7 gap-1.5" onClick={() => setLocation("/v2/settings/voice-agents")}>
          <Settings2 className="size-3.5" /> Manage agents
        </Button>
      </div>

      {agents.isLoading ? (
        <div className="h-16 rounded-xl bg-muted/50 animate-pulse" />
      ) : agentRows.length === 0 ? (
        <div className="rounded-xl border bg-card px-4 py-6 text-center shadow-sm">
          <div className="text-sm font-medium">No voice agents configured</div>
          <p className="mx-auto mt-1 max-w-md text-xs text-muted-foreground">
            Grok voice agents make the AI calls you approve, answer calls to their numbers, and book meetings
            on the call. Connect xAI and Plivo and create your first agent in Settings.
          </p>
          <Button size="sm" className="mt-3" onClick={() => setLocation("/v2/settings/voice-agents")}>
            Set up voice agents
          </Button>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            {agentRows.map((a) => (
              <div key={a.id} className="flex items-center gap-2 rounded-lg border bg-card px-3 py-2 shadow-sm">
                <span className={cn(
                  "flex size-6 items-center justify-center rounded-md",
                  a.purpose === "callback_receptionist"
                    ? "bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300"
                    : "bg-secondary text-muted-foreground",
                )}>
                  {a.purpose === "callback_receptionist" ? <PhoneIncoming className="size-3.5" /> : <PhoneOutgoing className="size-3.5" />}
                </span>
                <div className="leading-tight">
                  <div className="flex items-center gap-1.5 text-[13px] font-medium">
                    {a.name}
                    <span className={cn("size-1.5 rounded-full", a.status === "active" ? "bg-emerald-500" : "bg-muted-foreground/40")} />
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {a.purpose === "callback_receptionist"
                      ? `Answers for ${a.owner?.name ?? "member"}`
                      : "Outreach"}
                    {a.plivoNumber ? ` · ${formatPhone(a.plivoNumber)}${agentNumbers(a).length > 1 ? ` + ${agentNumbers(a).length - 1} more` : ""}` : a.phoneNumber ? ` · ${formatPhone(a.phoneNumber)}` : ""}
                    {a.sharedBy ? ` · shared by ${a.sharedBy}` : ""}
                  </div>
                </div>
              </div>
            ))}
          </div>

          <div className="mt-3 rounded-xl border bg-card overflow-hidden shadow-sm">
            <div className="border-b border-border/60 px-3 py-2 text-xs font-medium text-muted-foreground">
              Agent call log
            </div>
            {calls.isLoading ? (
              <div className="p-3 space-y-2">{Array.from({ length: 3 }).map((_, i) => <div key={i} className="h-9 rounded bg-muted/50 animate-pulse" />)}</div>
            ) : callRows.length === 0 ? (
              <div className="px-4 py-8 text-center text-xs text-muted-foreground">
                No agent calls yet. When a prospect calls back a registered number, the call and its
                transcript summary appear here.
              </div>
            ) : (
              callRows.map((c) => (
                <div key={c.id} className="border-b border-border/60 last:border-0">
                  <button
                    type="button"
                    onClick={() => setExpandedId((cur) => (cur === c.id ? null : c.id))}
                    className="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-muted/40"
                  >
                    {c.direction === "inbound"
                      ? <PhoneIncoming className="size-4 shrink-0 text-sky-600" />
                      : <PhoneOutgoing className="size-4 shrink-0 text-muted-foreground" />}
                    <span className="min-w-0 flex-1 truncate text-sm">
                      <span className="font-medium">{c.agentName}</span>
                      <span className="text-muted-foreground"> · {formatPhone(c.fromNumber) || "unknown"} → {formatPhone(c.toNumber) || "—"}</span>
                      {c.testedByUserId ? <span className="ml-1.5 rounded bg-secondary px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">Test</span> : null}
                    </span>
                    <span className={cn("shrink-0 text-xs font-medium capitalize", VOICE_STATUS_TONE[c.status] ?? "text-muted-foreground")}>
                      {String(c.status).replace("_", " ")}
                    </span>
                    <span className="shrink-0 w-12 text-right text-xs tabular-nums text-muted-foreground">{fmtDuration(c.durationSec)}</span>
                    <span className="shrink-0 w-28 text-right text-[11px] text-muted-foreground">
                      {c.createdAt ? new Date(c.createdAt).toLocaleString(undefined, { ...clearYear(c.createdAt), month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : ""}
                    </span>
                    <ChevronDown className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", expandedId === c.id && "rotate-180")} />
                  </button>
                  {expandedId === c.id && (
                    <div className="border-t border-border/40 bg-muted/30 px-4 py-3">
                      <CallDetail call={c} />
                    </div>
                  )}
                </div>
              ))
            )}
            {callRows.length >= callLimit && (
              callLimit < AI_CALLS_MAX ? (
                <div className="px-3 py-2 text-center">
                  <Button variant="outline" size="sm" className="h-7" data-ai-calls-more="" disabled={calls.isFetching} onClick={() => setCallLimit((n) => Math.min(n + AI_CALLS_STEP, AI_CALLS_MAX))}>
                    {calls.isFetching ? "Loading…" : `Show ${AI_CALLS_STEP} more`}
                  </Button>
                </div>
              ) : (
                <p className="px-3 py-2 text-[11px] text-muted-foreground">The latest {AI_CALLS_MAX} agent calls.</p>
              )
            )}
          </div>
        </>
      )}
    </section>
  );
}

/** The call queue's views (layout step 5, part 2): the human queue, what's done, and the AI's calls. */
const CALL_VIEWS = ["queue", "completed", "ai"] as const;
type CallView = (typeof CALL_VIEWS)[number];

/** Due-date filter on the loaded queue. Overdue is "before now", which needs no day boundary. */
const DUE_CHOICES = [["", "Any"], ["overdue", "Overdue"], ["scheduled", "Has a due date"], ["none", "No due date"]] as const;
type DueFilter = (typeof DUE_CHOICES)[number][0];
const PRIORITIES = ["urgent", "high", "normal", "low"] as const;

export default function Calls() {
  const [, setLocation] = useLocation();
  const accent = useAccentColor();
  const utils = trpc.useUtils();
  const phone = useIsMobile();

  // Call tasks only, filtered, ordered and bounded on the server (audit
  // 2026-10-20, O41): this read every task in the workspace to keep the call
  // tasks, and counted them in the browser, on the browser's day. The counts
  // are tasks.stats for call tasks: the workspace's day, the Tasks page's rule.
  // The Tasks page's scope too (audit 2026-10-20, R72): a rep's own calls, a
  // manager's everyone's. This queue listed every rep's call tasks to everyone.
  const { data, isLoading, error, refetch } = trpc.tasks.list.useQuery({ type: "call", status: "open", limit: CALL_QUEUE_LIMIT, order: "soonest", mine: true });
  // Completed calls stopped at the latest 10 (rough-edges review, 2026-12-09).
  const [doneLimit, setDoneLimit] = useState(DONE_STEP);
  const { data: doneData, isFetching: doneFetching } = trpc.tasks.list.useQuery({ type: "call", status: "done", limit: doneLimit, order: "recent", mine: true }, { placeholderData: (prev) => prev });
  const { data: counts } = trpc.tasks.stats.useQuery({ type: "call", mine: true });
  const setStatus = trpc.tasks.setStatus.useMutation({
    onSuccess: () => { invalidateTaskReads(utils); },
    onError: (e) => toast.error(e.message),
  });

  const [view, setView] = useUrlState("view", urlParam.oneOf(CALL_VIEWS, "queue"));
  const [due, setDue] = useUrlState("due", urlParam.oneOf(DUE_CHOICES.map(([v]) => v), "" as DueFilter));
  const [priorities, setPriorities] = useUrlState("priority", urlParam.set());
  const [hideFilters, setHideFilters] = useState(false);
  const [filtersSheet, setFiltersSheet] = useState(false);
  const [openGroups, setOpenGroups] = useState<Set<string>>(() => new Set(["due", "priority"]));
  const toggleGroup = (id: string) => setOpenGroups((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });

  const open = useMemo(() => (data ?? []) as Task[], [data]);
  const done = useMemo(() => (doneData ?? []) as Task[], [doneData]);
  // Open or in progress, as the Tasks page counts it.
  const openCount = counts?.open ?? open.length;
  const completedCount = counts?.completed ?? done.length;
  const now = new Date().getTime();

  // open queue sorted by due date (nulls last), then the rail's filters
  const queue = [...open].sort((a, b) => {
    const ta = a.dueAt ? new Date(a.dueAt).getTime() : Infinity;
    const tb = b.dueAt ? new Date(b.dueAt).getTime() : Infinity;
    return ta - tb;
  }).filter((t) => {
    const at = t.dueAt ? new Date(t.dueAt).getTime() : null;
    if (due === "overdue" && !(at != null && at < now)) return false;
    if (due === "scheduled" && at == null) return false;
    if (due === "none" && at != null) return false;
    if (priorities.size && !priorities.has(t.priority ?? "normal")) return false;
    return true;
  });
  const activeCount = (due ? 1 : 0) + priorities.size;
  const clearAll = () => { setDue(""); setPriorities(new Set()); };
  const togglePriority = (p: string) => setPriorities((s) => { const n = new Set(s); n.has(p) ? n.delete(p) : n.add(p); return n; });
  const priorityCount = (p: string) => open.filter((t) => (t.priority ?? "normal") === p).length;

  const Row = ({ c }: { c: Task }) => {
    const href = taskRecordHref(c);
    const isOverdue = c.status === "open" && c.dueAt && new Date(c.dueAt).getTime() < now;
    return (
      <div data-call-row={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 border-b border-border/60 last:border-0 hover:bg-muted/40 sm:flex-nowrap">
        <button
          onClick={() => setStatus.mutate({ id: c.id, status: c.status === "done" ? "open" : "done" })}
          title={c.status === "done" ? "Mark as open" : "Mark as done"}
          aria-label={c.status === "done" ? `Mark ${c.title} as open` : `Mark ${c.title} as done`}
          className={cn("tap shrink-0 size-5 rounded-full border flex items-center justify-center transition-colors", c.status === "done" ? "" : "hover:bg-muted")}
          style={c.status === "done" ? accentFill(accent, true) : undefined}
        >
          {c.status === "done" && <Check className="size-3" />}
        </button>
        <span className="shrink-0 size-7 rounded-full flex items-center justify-center" style={{ backgroundColor: `${accent}1f`, color: accent }}>
          <Phone className="size-3.5" />
        </span>
        <div className="min-w-48 flex-1 sm:min-w-0">
          <div className={cn("text-sm break-words sm:truncate", c.status === "done" ? "line-through text-muted-foreground" : "font-medium")}>{c.title}</div>
          <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
            {href ? <Link href={href} className="inline-flex min-w-0 items-center gap-1 hover:underline"><LinkIcon className="size-3 shrink-0" /> <span className="truncate">{taskRecordName(c)}</span></Link> : <span>{taskWithoutRecord(c)}</span>}
          </div>
        </div>
        {/* On a phone these take a line under the title, as on Tasks: beside it they left it 98 px. */}
        <div className="flex w-full shrink-0 items-center gap-3 pl-[4.5rem] sm:w-auto sm:pl-0">
          {c.priority && <span className={cn("shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium capitalize", PRIORITY_TONE[c.priority] ?? PRIORITY_TONE.low)}>{c.priority}</span>}
          <div className={cn("shrink-0 whitespace-nowrap text-[11px] tabular-nums sm:w-28 sm:text-right", isOverdue ? "text-rose-600 dark:text-rose-400 font-medium" : "text-muted-foreground")}>
            {isOverdue && <AlertTriangle className="size-3 inline mr-0.5" />}{fmtDue(c.dueAt)}
          </div>
          <TaskMenu task={c} closed={c.status === "done"} className="ml-auto" />
        </div>
      </div>
    );
  };

  return (
    <Shell title="Calls">
      <ListPage accent={accent} tourId="calls-list">
        <ListPageHeader icon={Phone} title="Calls" accent={accent} purpose="Your call queue: call tasks from your records, soonest due first, and the AI calls waiting for approval.">
          <Button variant="outline" size="sm" className="h-7 gap-1.5" onClick={() => setLocation("/v2/people")}>Find someone to call</Button>
        </ListPageHeader>
        <ListViews<CallView>
          label="Which calls"
          accent={accent}
          value={view}
          onChange={setView}
          views={[
            { id: "queue", label: "Queue", count: openCount, hint: "Open call tasks, soonest due first" },
            { id: "completed", label: "Completed", count: completedCount, hint: "Call tasks marked done" },
            { id: "ai", label: "AI calls", hint: "AI calls to approve, and the voice agents' call log" },
          ]}
        />

        {view === "ai" ? (
          <div className="flex-1 min-h-0 overflow-auto p-4 md:p-6 space-y-5" data-call-view="ai">
            <AiCallQueue accent={accent} />
            <VoiceAgentsPanel accent={accent} />
          </div>
        ) : view === "completed" ? (
          <div className={LIST_BODY} data-call-view="completed">
            {done.length === 0 ? (
              <ListEmpty icon={Check} title="No completed calls yet" body="Calls you mark done in the queue are listed here." />
            ) : (
              <>
                {done.map((c) => <Row key={c.id} c={c} />)}
                {completedCount > done.length ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                    <p className="text-[11px] text-muted-foreground">The latest {done.length} of {completedCount.toLocaleString()} completed calls.</p>
                    {doneLimit < DONE_MAX && done.length >= doneLimit && (
                      <Button variant="outline" size="sm" className="h-7" data-done-calls-more="" disabled={doneFetching} onClick={() => setDoneLimit((n) => Math.min(n + DONE_STEP, DONE_MAX))}>
                        {doneFetching ? "Loading…" : `Show ${DONE_STEP} more`}
                      </Button>
                    )}
                  </div>
                ) : null}
              </>
            )}
          </div>
        ) : (
          <div className="flex flex-1 min-h-0" data-call-view="queue">
            {(phone || !hideFilters) && (
              <FilterRail
                open={filtersSheet}
                onOpenChange={setFiltersSheet}
                accent={accent}
                activeCount={activeCount}
                onClearAll={clearAll}
                stats={[
                  { label: "Open", value: openCount },
                  { label: "Due today", value: counts?.dueToday ?? 0 },
                  { label: "Overdue", value: counts?.overdue ?? 0 },
                  { label: "Completed", value: completedCount },
                ]}
              >
                <FilterGroup id="due" label="Due" icon={CalendarClock} count={due ? 1 : 0} open={openGroups.has("due")} onToggle={toggleGroup}>
                  <ChoiceRows value={due} options={DUE_CHOICES} onChange={setDue} />
                </FilterGroup>
                <FilterGroup id="priority" label="Priority" icon={AlertTriangle} count={priorities.size} open={openGroups.has("priority")} onToggle={toggleGroup}>
                  {PRIORITIES.map((p) => (
                    <CheckRow key={p} checked={priorities.has(p)} onChange={() => togglePriority(p)} label={p[0].toUpperCase() + p.slice(1)} hint={String(priorityCount(p))} />
                  ))}
                </FilterGroup>
              </FilterRail>
            )}
            <section className={LIST_SECTION}>
              <ListToolbar
                phone={phone}
                filtersHidden={hideFilters}
                onFilters={() => (phone ? setFiltersSheet(true) : setHideFilters((v) => !v))}
                activeCount={activeCount}
              />
              <div className={LIST_BODY}>
                {isLoading ? (
                  <ListLoading />
                ) : error ? (
                  <ListError noun="calls" message={error.message} onRetry={() => refetch()} />
                ) : open.length === 0 ? (
                  <ListEmpty icon={PhoneOff} title="No calls scheduled" body="Schedule a call task on a contact, lead or account and it'll show up here. Outcomes you log are saved to that record's timeline.">
                    <Button size="sm" className="mt-3" onClick={() => setLocation("/v2/people")}>Go to People</Button>
                  </ListEmpty>
                ) : queue.length === 0 ? (
                  <ListEmpty icon={PhoneOff} title="No calls match these filters">
                    <Button variant="outline" size="sm" className="mt-3" onClick={clearAll}>Clear filters</Button>
                  </ListEmpty>
                ) : (
                  queue.map((c) => <Row key={c.id} c={c} />)
                )}
                {open.length >= CALL_QUEUE_LIMIT ? (
                  <p className="px-3 py-2 text-[11px] text-muted-foreground">Showing the first {CALL_QUEUE_LIMIT} open calls, soonest due first.</p>
                ) : null}
              </div>
            </section>
          </div>
        )}
      </ListPage>
    </Shell>
  );
}
