/**
 * Home's This week (owner, 2027-01-01: "I also like the This Week view"):
 * what needs you by day, the meetings, what they left to write down, who is
 * waiting for an answer or has gone quiet, and what moved in the pipeline.
 * A task is done, snoozed, handed on, deleted or added here, without leaving the page.
 * The week and whose it is are in the address, so a link opens the same one.
 */
import { useState } from "react";
import { Link } from "wouter";
import { toast } from "sonner";
import { AlertTriangle, ArrowRight, CalendarDays, Check, CheckCircle2, ChevronLeft, ChevronRight, Clock, FileSignature, Handshake, ListChecks, Mail, MoreHorizontal, Phone, Plus, User, Users, Video } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { CheckInMenu } from "@/components/usip/CheckIn";
import { QueryError, StatCard } from "@/components/usip/Shell";
import { TaskDeleteItem, TaskSnoozeDay, TaskSnoozeItem } from "@/components/usip/TaskMenu";
import { useAuth } from "@/_core/hooks/useAuth";
import { useWorkspaceRole } from "@/hooks/useWorkspaceRole";
import { trpc, type RouterOutputs } from "@/lib/trpc";
import { ASK_ALONE } from "@/lib/askAlone";
import { invalidateTaskReads } from "@/lib/entityCache";
import { useStageLabel } from "@/lib/stageLabels";
import { taskRecordHref, taskRecordName, taskReply } from "@/lib/taskRecord";
import { urlParam, useUrlState, type UrlParam } from "@/lib/urlState";
import { cn } from "@/lib/utils";
import { formatInZone } from "@shared/availability";
import { addDays, MAX_WEEKS, readQuickTask, weekdayOf, weekLabel, weekTitle } from "@shared/week";

type WeekData = RouterOutputs["week"]["get"];
type Item = WeekData["items"][number];

/** ?week=-1 is last week; this week says nothing in the address. */
const WEEK_PARAM: UrlParam<number> = {
  parse: (raw) => { const n = Number(raw); return raw && Number.isInteger(n) && Math.abs(n) <= MAX_WEEKS ? n : 0; },
  format: (v) => (v === 0 ? null : String(v)),
};
/** ?who=0 is everybody, ?who=12 that person, and nothing is you. */
const WHO_PARAM: UrlParam<number | null> = {
  parse: (raw) => (raw && /^\d{1,9}$/.test(raw) ? Number(raw) : null),
  format: (v) => (v == null ? null : String(v)),
};

const dayName = (day: string, style: "short" | "long" = "short") => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: style }).format(new Date(`${day}T12:00:00Z`));
/** "Jan 4", and the year of one that isn't this year's (`today` is the workspace's). */
const dayDate = (day: string, today?: string) => new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC", month: "short", day: "numeric", ...(today && day.slice(0, 4) !== today.slice(0, 4) && Math.abs(Date.parse(today) - Date.parse(day)) > 90 * 86_400_000 ? { year: "numeric" } : {}),
}).format(new Date(`${day}T12:00:00Z`));
const n = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString()} ${count === 1 ? one : many}`;
const clock = (at: Date | string, timeZone: string) => new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).format(new Date(at));

/** The groups of the list, in order. An empty one is not drawn. */
export function groupsOf(items: Item[], w: Pick<WeekData, "today" | "current">): Array<{ key: string; label: string; items: Item[] }> {
  const tomorrow = addDays(w.today, 1);
  const groups = w.current
    ? [
      // The latest slip first: one from a year ago buried yesterday's.
      { key: "late", label: "Overdue", items: items.filter((i) => i.late).reverse() },
      { key: "today", label: "Today", items: items.filter((i) => !i.late && i.day <= w.today) },
      { key: "tomorrow", label: "Tomorrow", items: items.filter((i) => !i.late && i.day === tomorrow) },
      { key: "later", label: "Later this week", items: items.filter((i) => !i.late && i.day > tomorrow) },
    ]
    : Array.from(new Set(items.map((i) => i.day)), (day) => ({ key: day, label: `${dayName(day, "long")}, ${dayDate(day)}`, items: items.filter((i) => i.day === day) }));
  return groups.filter((g) => g.items.length > 0);
}

const KIND = { deal: "Deal should close", agreement: "Agreement ends", review: "Customer review" } as const;
const MEETING_SAYS: Partial<Record<WeekData["meetings"][number]["status"], string>> = { invited: "No answer yet", completed: "Took place", no_show: "They didn't come" };

function ItemIcon({ item }: { item: Item }) {
  const Icon = item.kind === "deal" ? Handshake : item.kind === "agreement" ? FileSignature : item.kind === "review" ? Users
    : item.task?.type === "call" ? Phone : item.task?.type === "email" || item.task?.type === "manual_email" ? Mail : item.task?.type === "meeting" || item.task?.type === "meeting_prep" ? CalendarDays : ListChecks;
  return <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />;
}

/** Whose week, for who may look at somebody else's. */
function WhoseWeek({ who, onPick, me, members }: { who: number | null; onPick: (v: number | null) => void; me: number | undefined; members: Array<{ userId: number; name: string | null }> }) {
  return (
    <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
      <span className="sr-only sm:not-sr-only">Whose week</span>
      <select className="h-8 max-w-44 rounded-md border bg-card px-2 text-xs text-foreground" value={who == null || who === me ? "" : String(who)}
        onChange={(e) => onPick(e.target.value === "" ? null : Number(e.target.value))} aria-label="Whose week">
        <option value="">Mine</option>
        <option value="0">Everybody's</option>
        {members.filter((m) => m.userId !== me).map((m) => <option key={m.userId} value={String(m.userId)}>{m.name ?? `User ${m.userId}`}</option>)}
      </select>
    </label>
  );
}

function Panel({ title, count, aside, children }: { title: string; count?: number; aside?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border bg-card p-4">
      <div className="mb-2 flex items-center gap-2">
        <h2 className="text-sm font-semibold text-foreground">{title}</h2>
        {count !== undefined && count > 0 && <span className="rounded-full bg-muted px-1.5 text-[11px] font-medium tabular-nums text-foreground">{count.toLocaleString()}</span>}
        {aside && <div className="ml-auto text-xs">{aside}</div>}
      </div>
      {children}
    </section>
  );
}

const SEE_ALL = "inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground";
const QUIET = "text-xs text-muted-foreground";

export function ThisWeekView() {
  const utils = trpc.useUtils();
  const { user } = useAuth();
  const { isManager } = useWorkspaceRole();
  const stageLabel = useStageLabel();
  const [offset, setOffset] = useUrlState("week", WEEK_PARAM);
  const [asked, setWho] = useUrlState("who", WHO_PARAM);
  // A link to somebody else's week is this person's own where they may not look.
  const who = isManager ? asked : null;
  const [day, setDay] = useState<string | null>(null);
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  const week = trpc.week.get.useQuery({ offset, who });
  const members = trpc.team.list.useQuery(undefined, { enabled: isManager });
  const w = week.data;
  const mine = who == null || who === user?.id;

  const refresh = () => { void invalidateTaskReads(utils); };
  const reopen = trpc.tasks.setStatus.useMutation({ onSuccess: () => { refresh(); toast.success("Open again"); }, onError: (e) => toast.error(e.message) });
  const complete = trpc.tasks.complete.useMutation({
    onSuccess: (_r, v) => { refresh(); toast.success("Done", { action: { label: "Undo", onClick: () => reopen.mutate({ id: v.id, status: "open" }) } }); },
    onError: (e) => toast.error(e.message),
  });
  const putOff = trpc.tasks.update.useMutation({
    onSuccess: (_r, v) => {
      refresh();
      toast.success(v.patch.ownerUserId ? `Given to ${nameOf(v.patch.ownerUserId) ?? "them"}` : `Moved to ${dayName(String(v.patch.dueAt), "long")}, ${dayDate(String(v.patch.dueAt))}`);
    },
    onError: (e) => toast.error(e.message),
  });
  // The task whose own day is being chosen.
  const [ownDay, setOwnDay] = useState<Item | null>(null);
  const [typed, setTyped] = useState("");
  const add = trpc.tasks.create.useMutation({
    onSuccess: (_r, v) => { setTyped(""); refresh(); toast.success(v.dueAt ? `Added for ${dayName(v.dueAt, "long")}, ${dayDate(v.dueAt)}` : "Added, with no date"); },
    onError: (e) => toast.error(e.message),
  });

  const team = (members.data ?? []) as Array<{ userId: number; name: string | null; deactivatedAt?: unknown }>;
  const active = team.filter((m) => !m.deactivatedAt);
  const nameOf = (id: number | null) => (id == null ? null : id === user?.id ? "you" : team.find((m) => m.userId === id)?.name ?? null);
  const go = (by: number) => { setDay(null); setOpenGroups({}); setOffset(by === 0 ? 0 : Math.max(-MAX_WEEKS, Math.min(MAX_WEEKS, offset + by))); };

  const bar = (
    <div className="flex flex-wrap items-center gap-2">
      <h2 className="text-base font-semibold text-foreground">{weekTitle(offset)}</h2>
      {w && <span className="text-xs text-muted-foreground">{weekLabel(w.week, w.today)}</span>}
      <div className="flex items-center rounded-md border bg-card">
        <Button type="button" variant="ghost" size="icon" className="size-8" aria-label="The week before" disabled={offset <= -MAX_WEEKS} onClick={() => go(-1)}><ChevronLeft className="size-4" /></Button>
        <Button type="button" variant="ghost" size="sm" className="h-8 px-2 text-xs" disabled={offset === 0} onClick={() => go(0)}>This week</Button>
        <Button type="button" variant="ghost" size="icon" className="size-8" aria-label="The week after" disabled={offset >= MAX_WEEKS} onClick={() => go(1)}><ChevronRight className="size-4" /></Button>
      </div>
      {isManager && <div className="ml-auto"><WhoseWeek who={who} onPick={(v) => { setDay(null); setWho(v); }} me={user?.id} members={active} /></div>}
    </div>
  );
  if (week.isError && !w) return <div className="space-y-4 p-4 md:p-5">{bar}<QueryError message={week.error.message} onRetry={() => week.refetch()} what="the week" /></div>;
  if (!w) return <div className="space-y-4 p-4 md:p-5" aria-busy="true">{bar}<p className={QUIET}>Reading the week…</p></div>;

  const shownItems = day ? w.items.filter((i) => i.day === day) : w.items;
  const shownMeetings = day ? w.meetings.filter((m) => m.day === day) : w.meetings;
  const groups = groupsOf(shownItems, w);
  const ahead = w.items.filter((i) => !i.late).length;
  const lateAll = w.lateTasks + w.items.filter((i) => i.late && i.kind !== "task").length;
  const moreLate = w.lateTasks - w.items.filter((i) => i.late && i.kind === "task").length;
  const quick = readQuickTask(typed, w.today);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!quick || add.isPending) return;
    add.mutate({ title: quick.title.slice(0, 240), type: quick.type, dueAt: quick.day ?? undefined, ownerUserId: who ? who : undefined });
  };

  const row = (i: Item) => {
    const t = i.task;
    const href = t ? taskRecordHref(t) : i.href;
    const reply = t ? taskReply(t) : null;
    const record = t ? taskRecordName(t) : KIND[i.kind as keyof typeof KIND];
    const owner = w.userId == null ? nameOf(i.ownerUserId) ?? (i.ownerUserId == null ? "no one yet" : null) : null;
    return (
      <li key={`${i.kind}-${i.id}`} className="flex items-start gap-2 py-2" data-week-item={`${i.kind}-${i.id}`}>
        {t ? (
          <button type="button" aria-label={`Mark “${i.title}” done`} disabled={complete.isPending} onClick={() => complete.mutate({ id: i.id })}
            className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border text-transparent transition-colors hover:bg-muted hover:text-foreground"><Check className="size-3" /></button>
        ) : <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center"><ItemIcon item={i} /></span>}
        <div className="min-w-0 flex-1">
          <p className="break-words text-sm font-medium text-foreground">{!t && href ? <Link href={href} className="hover:underline">{i.title}</Link> : i.title}</p>
          <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
            {t && <ItemIcon item={i} />}
            {t && href ? <Link href={href} className="hover:underline">{record}</Link> : record ? <span>{record}</span> : null}
            {reply && <Link href={reply.href} className="font-medium text-primary hover:underline">{reply.label}</Link>}
            <span className={cn(i.late && "font-medium text-rose-600 dark:text-rose-400")}>{i.late ? i.day === w.today && t ? `Was for ${clock(t.dueAt, w.timeZone)} today` : `Was for ${dayDate(i.day, w.today)}` : t && !/^(?:23:59|24:00)/.test(hour24(t.dueAt, w.timeZone)) ? clock(t.dueAt, w.timeZone) : i.day === w.today ? "Today" : dayName(i.day, "long")}</span>
            {t?.snoozed && <span className="inline-flex items-center gap-1"><Clock className="size-3" aria-hidden /> snoozed until then</span>}
            {t && (t.priority === "urgent" || t.priority === "high") && <span className="font-medium text-foreground">{t.priority === "urgent" ? "Urgent" : "High priority"}</span>}
            {owner && <span className="inline-flex items-center gap-1"><User className="size-3" aria-hidden /> {owner}</span>}
          </p>
        </div>
        {t && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" aria-label={`Snooze, hand on or delete “${i.title}”`} variant="ghost" size="icon" className="tap size-7 shrink-0"><MoreHorizontal className="size-4" /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              {i.late && <DropdownMenuItem onClick={() => putOff.mutate({ id: i.id, patch: { dueAt: w.today } })}><CalendarDays className="mr-2 size-3.5" /> Do it today</DropdownMenuItem>}
              <TaskSnoozeItem task={i} onOwnDay={() => setOwnDay(i)} />
              {active.length > 1 && <>
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger><User className="mr-2 size-3.5" /> Give to</DropdownMenuSubTrigger>
                  <DropdownMenuSubContent className="max-h-72 w-36 overflow-y-auto sm:w-48">
                    {active.filter((m) => m.userId !== i.ownerUserId).map((m) => (
                      <DropdownMenuItem key={m.userId} onClick={() => putOff.mutate({ id: i.id, patch: { ownerUserId: m.userId } })}><span className="truncate">{m.name ?? `User ${m.userId}`}{m.userId === user?.id ? " (you)" : ""}</span></DropdownMenuItem>
                    ))}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              </>}
              <DropdownMenuSeparator />
              <TaskDeleteItem task={{ ...i, source: t.source }} />
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </li>
    );
  };

  return (
    <div className="space-y-4 p-4 md:p-5" data-this-week="">
      {bar}
      {ownDay && <TaskSnoozeDay task={ownDay} onClose={() => setOwnDay(null)} />}
      <div className="grid grid-cols-2 gap-3 @3xl/page:grid-cols-4">
        {w.current
          ? <StatCard size="sm" label="Overdue" value={lateAll.toLocaleString()} tone={lateAll > 0 ? "danger" : "default"} icon={AlertTriangle} hint={lateAll ? "past their day" : "nothing has slipped"} />
          : <StatCard size="sm" label="Still open" value={w.items.length.toLocaleString()} icon={AlertTriangle} hint={offset < 0 ? "from that week" : "planned so far"} />}
        <StatCard size="sm" label={w.current ? "To do this week" : "For that week"} value={(w.current ? ahead : w.items.length).toLocaleString()} icon={ListChecks} hint={w.current ? "from today on" : "tasks, deals and dates"} />
        <StatCard size="sm" label="Meetings" value={w.meetings.length.toLocaleString()} icon={CalendarDays} hint={w.after.length ? `${n(w.after.length, "past one", "past ones")} to write up` : "in the calendar"} />
        <StatCard size="sm" label="Done" value={w.done.tasks.toLocaleString()} icon={CheckCircle2} hint={[w.done.calls && n(w.done.calls, "call"), w.done.meetings && n(w.done.meetings, "meeting"), w.done.notes && n(w.done.notes, "note")].filter(Boolean).join(" · ") || "tasks finished"} />
      </div>

      {/* Each day opens by itself: its tasks and its meetings. */}
      <div role="group" aria-label="The days of the week" className="grid grid-cols-7 gap-1 sm:gap-2">
        {w.week.days.map((d) => {
          const due = w.items.filter((i) => i.day === d).length, met = w.meetings.filter((m) => m.day === d).length;
          const on = day === d;
          return (
            <button key={d} type="button" aria-pressed={on} onClick={() => setDay(on ? null : d)}
              aria-label={`${dayName(d, "long")}, ${dayDate(d)}: ${n(met, "meeting")}, ${n(due, "thing")} to do`}
              className={cn("min-w-0 rounded-lg border bg-card px-1 py-1.5 text-center transition-colors hover:bg-muted/60 sm:px-2 sm:text-left", on && "ring-2 ring-primary", d === w.today && "border-primary", d < w.today && w.current && "text-muted-foreground")}>
              <span className="block text-[11px] font-medium">{dayName(d)}</span>
              <span className="block text-sm font-semibold tabular-nums">{Number(d.slice(8))}</span>
              <span className="block min-h-4 text-[11px] text-muted-foreground">
                {met > 0 && <span className="block"><span className="sm:hidden">{met} <CalendarDays className="inline size-3" aria-hidden /></span><span className="hidden sm:inline">{n(met, "meeting")}</span></span>}
                {due > 0 && <span className="block"><span className="sm:hidden">{due} <ListChecks className="inline size-3" aria-hidden /></span><span className="hidden sm:inline">{due} to do</span></span>}
              </span>
            </button>
          );
        })}
      </div>

      <div className="grid gap-4 @4xl/page:grid-cols-5">
        <div className="min-w-0 space-y-4 @4xl/page:col-span-3">
          <Panel title={mine ? "Needs you" : w.userId == null ? "Needs somebody" : `Needs ${nameOf(w.userId) ?? "them"}`} count={day ? shownItems.length : w.items.length + Math.max(0, moreLate)}
            aside={day ? <button type="button" className={SEE_ALL} onClick={() => setDay(null)}>Only {dayName(day, "long")}. Show the whole week</button> : <Link href="/v2/tasks" className={SEE_ALL}>All tasks <ArrowRight className="size-3" /></Link>}>
            <form onSubmit={submit} className="flex items-center gap-2">
              <Input value={typed} onChange={(e) => setTyped(e.target.value)} maxLength={260} aria-label="Add a task" placeholder="Add a task: call the bank friday" className="h-9" />
              <Button type="submit" size="sm" className="h-9 gap-1" disabled={!quick || add.isPending}><Plus className="size-3.5" /> Add</Button>
            </form>
            <p className="mt-1 min-h-4 text-[11px] text-muted-foreground" aria-live="polite">
              {quick ? `${quick.day ? `For ${dayName(quick.day, "long")}, ${dayDate(quick.day)}` : "No date. End it with a day to give it one"}${who ? `, for ${nameOf(who) ?? "them"}` : ""}.` : ""}
            </p>
            {groups.length === 0 ? <p className={QUIET}>{day ? `Nothing to do on ${dayName(day, "long")}.` : w.current ? "Nothing waiting this week. A good time to write to somebody who has gone quiet." : offset < 0 ? "Nothing was left open from that week." : "Nothing planned for that week yet."}</p> : groups.map((g) => {
              const all = openGroups[g.key] ?? false;
              const shown = all ? g.items : g.items.slice(0, 8);
              return (
                <div key={g.key} className="mt-2" data-week-group={g.key}>
                  <h3 className={cn("text-xs font-semibold", g.key === "late" ? "text-rose-600 dark:text-rose-400" : "text-foreground")}>{g.label} <span className="font-normal text-muted-foreground">{(g.key === "late" && !day ? g.items.length + Math.max(0, moreLate) : g.items.length).toLocaleString()}</span></h3>
                  <ul className="divide-y">{shown.map(row)}</ul>
                  {g.items.length > 8 && <button type="button" className={SEE_ALL} onClick={() => setOpenGroups((o) => ({ ...o, [g.key]: !all }))}>{all ? "Show fewer" : `Show all ${g.items.length}`}</button>}
                  {g.key === "late" && all && moreLate > 0 && !day && <p className={cn(QUIET, "mt-1")}><Link href="/v2/tasks?view=overdue" className="underline">{n(moreLate, "older one")}</Link> {moreLate === 1 ? "is" : "are"} under Tasks, Overdue.</p>}
                </div>
              );
            })}
            {!day && w.undated.count > 0 && (
              <div className="mt-3" data-week-group="undated">
                <h3 className="text-xs font-semibold text-foreground">No date <span className="font-normal text-muted-foreground">{w.undated.count.toLocaleString()}</span></h3>
                <ul className="divide-y">
                  {w.undated.tasks.slice(0, 5).map((t) => (
                    <li key={t.id} className="flex items-center gap-2 py-1.5 text-sm">
                      <span className="min-w-0 flex-1 truncate" title={t.title}>{t.title}</span>
                      <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" disabled={putOff.isPending} onClick={() => putOff.mutate({ id: t.id, patch: { dueAt: w.today } })}>Do it today</Button>
                      <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" disabled={complete.isPending} onClick={() => complete.mutate({ id: t.id })}>Done</Button>
                    </li>
                  ))}
                </ul>
                {w.undated.count > 5 && <Link href="/v2/tasks?view=upcoming" className={SEE_ALL}>{n(w.undated.count - 5, "more")} under Tasks <ArrowRight className="size-3" /></Link>}
              </div>
            )}
          </Panel>
        </div>

        <div className="min-w-0 space-y-4 @4xl/page:col-span-2">
          <Panel title={day ? `Meetings on ${dayName(day, "long")}` : "Meetings"} count={shownMeetings.length} aside={<Link href="/v2/meetings" className={SEE_ALL}>All <ArrowRight className="size-3" /></Link>}>
            {shownMeetings.length === 0 ? <p className={QUIET}>None{day ? " that day" : w.current ? " this week" : " that week"}.</p> : (
              <ul className="divide-y">
                {shownMeetings.map((m) => (
                  <li key={m.id} className="flex items-start gap-3 py-2">
                    <span className="w-16 shrink-0 text-[11px] text-muted-foreground"><span className="block font-medium text-foreground">{dayName(m.day)} {Number(m.day.slice(8))}</span>{clock(m.at, w.timeZone)}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block break-words text-sm font-medium text-foreground">{m.title}</span>
                      <span className="block text-[11px] text-muted-foreground">{[m.who, m.company, MEETING_SAYS[m.status], w.userId == null ? nameOf(m.ownerUserId) : null].filter(Boolean).join(" · ")}</span>
                    </span>
                    {m.url && /^https?:\/\//i.test(m.url) && m.status !== "completed" && m.status !== "no_show" && <a href={m.url} target="_blank" rel="noreferrer" className={SEE_ALL}><Video className="size-3.5" /> Join</a>}
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          {w.after.length > 0 && !day && (
            <Panel title="After your meetings" count={w.after.length} aside={<Link href="/v2/meetings?view=past" className={SEE_ALL}>Open <ArrowRight className="size-3" /></Link>}>
              <ul className="space-y-1.5 text-xs">
                {w.after.slice(0, 6).map((m) => (
                  <li key={m.id}><Link href="/v2/meetings?view=past" className="font-medium text-foreground hover:underline">{m.who ?? m.title}</Link>
                    <span className="text-muted-foreground"> · {formatInZone(m.at, w.timeZone)} · {m.ask === "went" ? "Did it take place?" : "No notes yet"}</span></li>
                ))}
              </ul>
            </Panel>
          )}

          {w.current && !day && <WaitingForAnswer everyone={w.userId == null} shown={mine || w.userId == null} />}
          {w.current && !day && <GoneQuiet userId={w.userId} nameOf={nameOf} />}

          <Panel title="Pipeline" aside={<Link href="/v2/home?view=pipeline" className={SEE_ALL}>The numbers <ArrowRight className="size-3" /></Link>}>
            <p className={QUIET}>{[w.pipeline.opened && n(w.pipeline.opened, "new deal"), w.pipeline.won && `${w.pipeline.won} won`, w.pipeline.lost && `${w.pipeline.lost} lost`].filter(Boolean).join(" · ") || (w.pipeline.moves.length ? "What moved:" : `Nothing moved${w.current ? " yet this week" : " that week"}.`)}</p>
            {w.pipeline.moves.length > 0 && (
              <ul className="mt-1.5 space-y-1.5 text-xs">
                {w.pipeline.moves.map((m) => (
                  <li key={m.id}><Link href={`/opportunities/${m.id}`} className="font-medium text-foreground hover:underline">{m.name}</Link>
                    <span className="text-muted-foreground"> · {m.from ? `${stageLabel(m.from)} → ${stageLabel(m.to)}` : `into ${stageLabel(m.to)}`}</span></li>
                ))}
              </ul>
            )}
            {w.pipeline.more > 0 && <p className={cn(QUIET, "mt-1")}>and {w.pipeline.more} more</p>}
          </Panel>
        </div>
      </div>
    </div>
  );
}

/** The hour on a 24-hour clock: a picked day is stored as its last minute, which is no hour to show. */
const hour24 = (at: Date | string, timeZone: string) => new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit" }).format(new Date(at));

/** People who wrote last. Asked by themselves: the page doesn't wait for the mailbox. */
function WaitingForAnswer({ everyone, shown }: { everyone: boolean; shown: boolean }) {
  const q = trpc.conversations.waitingOnYou.useQuery({ all: everyone }, { ...ASK_ALONE, enabled: shown });
  const rows = q.data ?? [];
  if (!shown || rows.length === 0) return null;
  return (
    <Panel title="Waiting for an answer" count={rows.length} aside={<Link href="/v2/inbox?tab=waiting" className={SEE_ALL}>Answer <ArrowRight className="size-3" /></Link>}>
      <ul className="space-y-1.5 text-xs">
        {rows.slice(0, 5).map((r) => (
          <li key={r.id} className="min-w-0"><span className="font-medium text-foreground">{r.contactName || r.fromName || r.fromEmail}</span>
            <span className="text-muted-foreground">{r.accountName ? ` · ${r.accountName}` : ""} · {r.subject || "(no subject)"}</span></li>
        ))}
      </ul>
    </Panel>
  );
}

/** Companies with an open deal nobody has been in touch with for three weeks. */
function GoneQuiet({ userId, nameOf }: { userId: number | null; nameOf: (id: number | null) => string | null }) {
  const q = trpc.relationshipHealth.goingQuiet.useQuery({ all: true }, ASK_ALONE);
  const rows = (q.data ?? []).filter((r) => userId == null || r.deal?.ownerUserId === userId);
  if (rows.length === 0) return null;
  return (
    <Panel title="Going quiet" count={rows.length} aside={<Link href="/v2/inbox?tab=waiting" className={SEE_ALL}>Draft a check-in <ArrowRight className="size-3" /></Link>}>
      <ul className="space-y-1.5 text-xs">
        {rows.slice(0, 5).map((r) => (
          <li key={r.accountId} className="flex items-center justify-between gap-2"><span className="min-w-0"><Link href={`/accounts/${r.accountId}`} className="font-medium text-foreground hover:underline">{r.accountName}</Link>
            <span className="text-muted-foreground"> · {r.daysSinceTouch == null ? "no contact on record" : `${r.daysSinceTouch} days since the last contact`}{userId == null && r.deal?.ownerUserId ? ` · ${nameOf(r.deal.ownerUserId) ?? ""}` : ""}</span></span>
            <CheckInMenu accountId={r.accountId} name={r.accountName} /></li>
        ))}
      </ul>
    </Panel>
  );
}
