/**
 * ConversationsV2 — the Engage → "Conversations" surface (formerly /v2/conversations).
 *
 * A unified inbox of inbound email replies with autonomous AI handling. Each
 * reply is classified with the 8-class taxonomy; the per-class action can run
 * automatically. The key autonomous behavior: a positive ("willing to meet")
 * reply spawns a meeting proposal — closing the sequence → reply → meeting loop.
 *
 * Modes (per workspace): Off / Approve (AI classifies + suggests, human applies)
 * / Autonomous (AI classifies AND applies the action). Backed by conversations.*.
 *
 * Since 2026-11-07 (audit 2026-10-20, F25) the page itself is retired into the
 * one reply workspace at /v2/inbox, which renders ConversationsPanel and
 * VoiceCallsChannel from this file. The default export stays for a one-line
 * undo of the redirect.
 */
import { clearYear } from "@shared/clearYear";
import { accentText, accentFill } from "@/lib/accentFill";
import { useEffect, useMemo, useRef, useState } from "react";
import { forbiddenMessage } from "@/lib/forbidden";
import { Link } from "wouter";
import { toast } from "sonner";
import { Shell, useAccentColor, StatCard } from "@/components/usip/Shell";
import { ListPageHeader } from "@/components/usip/ListKit";
import { ColorAvatar } from "@/components/usip/ColorAvatar";
import { trpc } from "@/lib/trpc";
import { useAuth } from "@/_core/hooks/useAuth";
import { AnswerBox, BiggerAnswer, useAnswer, useAnswering } from "@/components/usip/AnswerBox";
import { ReplyDeal } from "@/components/usip/ReplyDeal";
import { CallDetail } from "@/components/usip/calls/CallDetail";
import { formatPhone } from "@shared/phoneFormat";
import { applyLabelFor, nextActionFor } from "@/lib/replyNextAction";
import { inviteStep, type InviteAnswer } from "@shared/inviteAnswer";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import {
  Select, SelectTrigger, SelectValue, SelectContent, SelectItem,
} from "@/components/ui/select";
import { useConfirm } from "@/components/usip/Common";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { invalidateDealReads, invalidateTaskReads } from "@/lib/entityCache";
import { useWorkspaceRole } from "@/hooks/useWorkspaceRole";
import {
  MessageSquare, Inbox, Sparkles, Bot, Zap, Check, CheckCheck, CalendarClock, Mail,
  Link2, CircleDot, Share2, Phone, PhoneIncoming, PhoneOutgoing, ChevronDown, Settings2, UserPlus,
} from "lucide-react";

type Reply = {
  id: number;
  fromEmail: string;
  fromName?: string | null;
  subject?: string | null;
  bodyText?: string | null;
  bodyHtml?: string | null;
  receivedAt?: string | Date | null;
  readAt?: string | Date | null;
  contactId?: number | null;
  leadId?: number | null;
  accountId?: number | null;
  /** Campaign linkage (migration 0174) — never rendered until phase 2. */
  prospectId?: number | null;
  campaignId?: number | null;
  replyClass?: string | null;
  sentiment?: string | null;
  classConfidence?: number | null;
  classReasoning?: string | null;
  suggestedReply?: string | null;
  classifiedAt?: string | Date | null;
  autoActionTaken?: string | null;
  meetingId?: number | null;
  handledAt?: string | Date | null;
  handledBy?: string | null;
  /** The sequence the reply answers, when its draft came from one (F25). */
  sequenceId?: number | null;
  /** Who here wrote the email it answers, when that was by hand and not a campaign's. */
  writtenBy?: { userId: number | null; name: string | null } | null;
  /** Who the reply says to write to instead (server/services/namedInReply). */
  named?: NamedInReply[];
  /** The address they give for themselves now, while their record has the old one. */
  newAddress?: string | null;
  /** Their calendar's answer to an invite of ours (server/services/inviteAnswers). */
  invite?: (InviteAnswer & { meeting: { title: string; scheduledAt: string | Date | null; status: string } | null }) | null;
};
type NamedInReply = { email: string; firstName: string; lastName: string; personId: number | null };

const CLASS_META: Record<string, { label: string; tone: string }> = {
  willing_to_meet: { label: "Willing to meet", tone: "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300" },
  follow_up_question: { label: "Question", tone: "bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300" },
  person_referral: { label: "Referral", tone: "bg-violet-100 text-violet-700 dark:bg-violet-900/30 dark:text-violet-300" },
  out_of_office: { label: "Out of office", tone: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300" },
  already_left_company_or_not_right_person: { label: "Wrong person", tone: "bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300" },
  not_interested: { label: "Not interested", tone: "bg-rose-100 text-rose-700 dark:bg-rose-900/30 dark:text-rose-300" },
  unsubscribe: { label: "Unsubscribe", tone: "bg-rose-200 text-rose-800 dark:bg-rose-900/50 dark:text-rose-200" },
  none_of_the_above: { label: "Other", tone: "bg-secondary text-muted-foreground" },
};

const FILTERS = [
  { value: "all", label: "All replies" },
  { value: "unhandled", label: "Need an answer" },
  { value: "willing_to_meet", label: "Willing to meet" },
  { value: "follow_up_question", label: "Questions" },
  { value: "not_interested", label: "Not interested" },
  { value: "unsubscribe", label: "Unsubscribe" },
  { value: "out_of_office", label: "Out of office" },
];

// Social only. `conversations.list`'s enum has no "not_our_outreach", so
// offering it on the Email tab would send an input tRPC rejects and the email
// list would error out instead of filtering (2026-09-20).
const SOCIAL_FILTERS = FILTERS.concat([{ value: "not_our_outreach", label: "Not our outreach" }]);

const MODE_META: Record<string, { label: string; blurb: string }> = {
  off: { label: "Autopilot off", blurb: "Replies aren't classified automatically." },
  approval: { label: "Autopilot: Approve", blurb: "AI classifies each reply and suggests an action for you to apply." },
  auto: { label: "Autopilot: Autonomous", blurb: "AI classifies replies and applies the action automatically — a positive reply books a meeting. A question waits here for your answer, with a draft and a task." },
};

function fmtDate(d?: string | Date | null): string {
  if (!d) return "";
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(undefined, { ...clearYear(date), month: "short", day: "numeric" }) + " " + date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

function recordHref(r: Reply): string | null {
  if (r.contactId) return `/contacts/${r.contactId}`;
  if (r.leadId) return `/leads/${r.leadId}`;
  if (r.accountId) return `/accounts/${r.accountId}`;
  // A campaign reply's sender is a People row — it had no link at all before.
  if (r.prospectId) return `/prospects/${r.prospectId}`;
  return null;
}

function ClassChip({ cls }: { cls?: string | null }) {
  if (!cls) return <span className="rounded px-1.5 py-0.5 text-[10px] bg-secondary text-muted-foreground">Unclassified</span>;
  const meta = CLASS_META[cls] ?? CLASS_META.none_of_the_above;
  return <span className={cn("rounded px-1.5 py-0.5 text-[10px] font-medium", meta.tone)}>{meta.label}</span>;
}

const INVITE_META: Record<InviteAnswer["kind"], { chip: string; title: string; tone: string }> = {
  accepted: { chip: "Accepted the invite", title: "They accepted the invite", tone: "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300" },
  declined: { chip: "Declined the invite", title: "They declined the invite", tone: "bg-rose-100 text-rose-700 dark:bg-rose-900/30 dark:text-rose-300" },
  tentative: { chip: "Maybe to the invite", title: "They answered maybe to the invite", tone: "bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300" },
};

/** What the reply is: the calendar answer it carries, and the label unless that only repeats the answer. */
function ReplyChips({ r }: { r: Reply }) {
  const meta = r.invite ? INVITE_META[r.invite.kind] : null;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1">
      {meta && <span className={cn("rounded px-1.5 py-0.5 text-[10px] font-medium", meta.tone)}>{meta.chip}</span>}
      {!inviteStep(r.invite, r.replyClass) && <ClassChip cls={r.replyClass} />}
    </span>
  );
}

/** Which meeting they answered, what they wrote with it, and what becomes of it. */
function InviteCard({ invite }: { invite: NonNullable<Reply["invite"]> }) {
  const m = invite.meeting;
  const next = invite.kind === "declined"
    ? `${m?.status === "cancelled" ? "The meeting is cancelled in Velocity. " : ""}Meeting Autopilot won't propose another one to them. You still can.`
    : m?.status === "invited" ? "It counts as booked once the calendar it was sent from shows their yes." : null;
  return (
    <div className="rounded-md border bg-muted/30 p-3 text-sm">
      <div className="flex items-center gap-1.5 font-medium"><CalendarClock className="size-3.5 shrink-0" aria-hidden /> {INVITE_META[invite.kind].title}</div>
      {m && <div className="mt-0.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">{m.title}{m.scheduledAt ? `, ${fmtDate(m.scheduledAt)}` : ""}</div>}
      {invite.note && <p className="mt-2 text-[13px] [overflow-wrap:anywhere]">They wrote: “{invite.note}”</p>}
      {next && <p className="mt-2 text-xs text-muted-foreground">{next}</p>}
    </div>
  );
}

function normSocial(m: any): Reply {
  return {
    id: m.id,
    fromEmail: m.senderProviderId || "",
    fromName: m.senderName,
    subject: (m.provider ? String(m.provider) : "linkedin").replace(/^\w/, (c: string) => c.toUpperCase()),
    bodyText: m.text,
    receivedAt: m.createdAt,
    readAt: m.readAt,
    contactId: m.linkedContactId,
    leadId: m.linkedLeadId,
    replyClass: m.replyClass,
    sentiment: m.sentiment,
    classConfidence: m.classConfidence,
    classReasoning: m.classReasoning,
    suggestedReply: null,
    classifiedAt: m.classifiedAt,
    autoActionTaken: m.autoActionTaken,
    meetingId: m.meetingId,
    handledAt: m.handledAt,
  };
}

/**
 * Retired page (audit 2026-10-20, F25, 2026-11-07): /v2/conversations
 * redirects to the one reply workspace (/v2/inbox), whose Replies, Social and
 * Calls tabs render ConversationsPanel below. Kept so the redirect can be
 * undone in one line.
 */
export default function ConversationsV2() {
  const accent = useAccentColor();
  // ?channel=social so Home's "LinkedIn & social replies" card lands on the
  // list that can actually mark them handled — the old CTA pointed at Unified
  // Inbox, which reads live Unipile and has no handledAt (2026-09-20).
  const [channel, setChannel] = useState<"email" | "social" | "calls">(() => {
    const c = new URLSearchParams(typeof window !== "undefined" ? window.location.search : "").get("channel");
    return c === "social" || c === "calls" ? c : "email";
  });

  return (
    <Shell title="Conversations">
      <div data-tour-id="conversations-list" className="flex flex-col h-full min-h-0">
        {/* Header */}
        <ListPageHeader icon={MessageSquare} title="Conversations" accent={accent}>
          <div className="ml-2 inline-flex rounded-md border bg-card p-0.5">
            {(["email", "social", "calls"] as const).map((c) => (
              <button key={c} onClick={() => setChannel(c)}
                className={cn("h-6 px-2.5 rounded text-xs font-medium capitalize flex items-center gap-1", channel === c ? "" : "text-muted-foreground hover:text-foreground")}
                style={channel === c ? accentFill(accent) : undefined}>
                {c === "email" ? <Mail className="size-3" /> : c === "social" ? <Share2 className="size-3" /> : <Phone className="size-3" />} {c}
              </button>
            ))}
          </div>
        </ListPageHeader>
        <ConversationsPanel key={channel} channel={channel} />
      </div>
    </Shell>
  );
}

/**
 * Inbound replies with their classification and next action, one channel at a
 * time: email (genuine replies to sequences and Revenue Engine campaigns),
 * social (LinkedIn and other DMs to our outreach) or the voice agents' calls.
 *
 * The reply workspace (F25) adds read state and an owner filter on top of what
 * the Conversations page had: opening a reply marks it read and it can be
 * marked unread again, "Unread" and "Mine" narrow the list on the server, each
 * row names its sequence or campaign and says what to do next, and an email
 * reply is answered where it is read (components/usip/AnswerBox), or in the
 * Mailbox tab where its whole conversation is in the person's own mailbox.
 */
export function ConversationsPanel({ channel, openReplyId, startFilter = "all" }: {
  channel: "email" | "social" | "calls";
  /** Open this email reply when it loads (?reply=<id>). */
  openReplyId?: number | null;
  /** The list's filter when it opens (?filter=). */
  startFilter?: string;
}) {
  const accent = useAccentColor();
  const { user } = useAuth();
  const utils = trpc.useUtils();
  const [filter, setFilter] = useState(startFilter);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [mine, setMine] = useState(false);
  const [selected, setSelected] = useState<Reply | null>(null);
  const isEmail = channel === "email";
  const isCalls = channel === "calls";

  const listInput = { filter: filter as any, ...(unreadOnly ? { unreadOnly: true } : {}), ...(mine ? { mine: true } : {}) };
  const emailListQ = trpc.conversations.list.useQuery(listInput, { enabled: isEmail });
  const socialListQ = trpc.conversations.socialList.useQuery(listInput, { enabled: channel === "social" });
  const emailStatsQ = trpc.conversations.stats.useQuery(undefined, { enabled: isEmail });
  const socialStatsQ = trpc.conversations.socialStats.useQuery(undefined, { enabled: channel === "social" });
  const list = isEmail ? emailListQ : socialListQ;
  const stats = isEmail ? emailStatsQ : socialStatsQ;
  const autopilot = trpc.conversations.getAutopilotSettings.useQuery();
  const { isAdmin } = useWorkspaceRole();
  // Sequence names for the row chips, from the list every sequence screen shares.
  const sequencesQ = trpc.sequences.list.useQuery(undefined, { enabled: isEmail });
  const sequenceName = useMemo(() => new Map(((sequencesQ.data ?? []) as Array<{ id: number; name: string }>).map((s) => [s.id, s.name])), [sequencesQ.data]);

  const invalidateAll = () => {
    utils.conversations.list.invalidate();
    utils.conversations.stats.invalidate();
    utils.conversations.socialList.invalidate();
    utils.conversations.socialStats.invalidate();
  };

  const setMode = trpc.conversations.setAutopilotSettings.useMutation({
    onSuccess: () => { utils.conversations.getAutopilotSettings.invalidate(); toast.success("Autopilot updated"); },
    onError: (e) => toast.error(forbiddenMessage(e, "Only admins can change Autopilot")),
  });
  const classifyRecent = trpc.conversations.classifyRecent.useMutation({
    onSuccess: (r) => { invalidateAll(); if (r.classified && startsDeals) void invalidateDealReads(utils); toast.success(r.classified === 0 ? "Nothing new to classify" : `Classified ${r.classified} repl${r.classified === 1 ? "y" : "ies"}`); },
    onError: (e) => toast.error(e.message),
  });
  const confirm = useConfirm();
  const resumeAway = trpc.conversations.resumeAway.useMutation({
    onSuccess: (r) => {
      invalidateAll();
      const said = [r.resumed && `${r.resumed} carr${r.resumed === 1 ? "ies" : "y"} on when they're back`, r.left && `${r.left} had left`, r.moved && `${r.moved} gave a new address (a task asks you to change it)`, r.noted && `${r.noted} had nothing to resume`].filter(Boolean).join(", ");
      if (r.failed) toast.error(`${r.failed} could not be resumed. Try again.${said ? ` ${said}.` : ""}`);
      else toast.success(said ? `${said}.` : "No away notes were waiting.");
    },
    onError: (e) => toast.error(e.message),
  });
  // Read state only: the invalidate corrects the dot, so a failure heals on the next load.
  const markRead = trpc.conversations.markRead.useMutation({ onSuccess: invalidateAll, meta: { silentError: true } });
  const markSocialRead = trpc.conversations.markSocialRead.useMutation({ onSuccess: invalidateAll, meta: { silentError: true } });
  const setRead = (r: Reply, read: boolean) => (isEmail ? markRead : markSocialRead).mutate({ id: r.id, read });
  /** Opening a reply reads it, as in any mail client. */
  const open = (r: Reply) => {
    setSelected(r);
    if (!r.readAt) setRead(r, true);
  };

  // A link to one reply (Meetings: "the reply that booked this") opens it, once.
  const linkedQ = trpc.conversations.get.useQuery({ id: openReplyId ?? 0 }, { enabled: isEmail && !!openReplyId });
  const openedLink = useRef(false);
  useEffect(() => {
    if (openedLink.current || !linkedQ.data) return;
    openedLink.current = true;
    open(linkedQ.data as Reply);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkedQ.data]);

  const mode = autopilot.data?.mode ?? "off";
  const startsDeals = autopilot.data?.startsDeals ?? false;
  const replies = isEmail ? ((list.data ?? []) as Reply[]) : ((list.data ?? []) as any[]).map(normSocial);
  const awayNotes = isEmail ? emailStatsQ.data?.awayNotes ?? 0 : 0;
  const s = stats.data ?? { total: 0, unhandled: 0, needsClassify: 0, willingToMeet: 0, meetingsProposed: 0 };

  const StatCard = ({ label, value, tone }: { label: string; value: number; tone?: "good" | "ai" | "warn" }) => {
    const color = tone === "good" ? "#059669" : tone === "ai" ? "#7c3aed" : tone === "warn" ? "#d97706" : accent;
    return (
      <div className="rounded-xl border bg-card p-3 shadow-sm" style={{ borderLeft: `3px solid ${color}` }}>
        <div className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</div>
        <div className="text-xl font-semibold tabular-nums mt-0.5" style={{ color: accentText(color) }}>{value}</div>
      </div>
    );
  };
  const toggle = (on: boolean) => cn("h-7 rounded-md border px-2.5 text-xs font-medium", on ? "" : "bg-card text-muted-foreground hover:text-foreground");

  return (
    <div className="flex-1 min-h-0 overflow-auto p-4 md:p-6 space-y-5">
      {isCalls && <VoiceCallsChannel accent={accent} />}
      {!isCalls && (<>
      {/* Autopilot status strip, with its switch */}
      <div className="rounded-lg border bg-card px-4 py-2.5 flex flex-wrap items-center gap-3 shadow-sm">
        <span className="shrink-0 size-8 rounded-full flex items-center justify-center" style={{ backgroundColor: mode === "off" ? "var(--muted)" : "#7c3aed1f", color: mode === "off" ? undefined : "#7c3aed" }}>
          {mode === "auto" ? <Zap className="size-4" /> : <Bot className="size-4" />}
        </span>
        <div className="min-w-48 flex-1">
          <div className="text-sm font-medium">{MODE_META[mode]?.label}</div>
          <div className="text-xs text-muted-foreground">{MODE_META[mode]?.blurb}{autopilot.data?.lastRunAt ? ` Last run ${fmtDate(autopilot.data.lastRunAt)}.` : ""}</div>
        </div>
        <Select value={mode} onValueChange={(v) => setMode.mutate({ mode: v as "off" | "approval" | "auto" })}>
          <SelectTrigger aria-label="Conversation Autopilot" className="h-7 w-[168px] text-xs"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="off">Autopilot: Off</SelectItem>
            <SelectItem value="approval">Autopilot: Approve</SelectItem>
            <SelectItem value="auto">Autopilot: Autonomous</SelectItem>
          </SelectContent>
        </Select>
        {isEmail && (
          <Button variant="outline" size="sm" className="h-7 gap-1.5" disabled={classifyRecent.isPending} onClick={() => classifyRecent.mutate({ limit: 20 })}>
            <Sparkles className="size-3.5" /> {classifyRecent.isPending ? "Classifying…" : "Classify with AI"}
          </Button>
        )}
        {isEmail && (
          <div className="flex basis-full items-start gap-3 border-t pt-2.5">
            <Switch id="starts-deals" className="mt-0.5" checked={startsDeals} disabled={!isAdmin || !autopilot.data || setMode.isPending} onCheckedChange={(on) => setMode.mutate({ startsDeals: on })} aria-describedby="starts-deals-is" />
            <div className="min-w-0 flex-1">
              <label htmlFor="starts-deals" className="text-sm font-medium">An answer with interest starts a deal</label>
              <p id="starts-deals-is" className="text-xs text-muted-foreground">
                When an answer to your outreach is classified as Willing to meet, its writer gets a deal in the first stage of your pipeline. Nobody who has an open deal, or whose company has one, gets a second.{mode === "off" && " While the Autopilot is off, that is when somebody presses Classify with AI."}{!isAdmin && " An admin can change this."}
              </p>
            </div>
          </div>
        )}
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 @3xl/page:grid-cols-5 gap-3">
        <StatCard label="Replies" value={s.total} />
        <StatCard label="Need an answer" value={s.unhandled} tone={s.unhandled ? "warn" : undefined} />
        <StatCard label="Needs classify" value={s.needsClassify} tone={s.needsClassify ? "ai" : undefined} />
        <StatCard label="Willing to meet" value={s.willingToMeet} tone={s.willingToMeet ? "good" : undefined} />
        <StatCard label="Meetings from replies" value={s.meetingsProposed} tone={s.meetingsProposed ? "good" : undefined} />
      </div>

      {awayNotes > 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border bg-card px-4 py-2.5 shadow-sm">
          <CalendarClock className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <div className="min-w-48 flex-1">
            <div className="text-sm font-medium">{awayNotes} away note{awayNotes === 1 ? "" : "s"}</div>
            <div className="text-xs text-muted-foreground">Automatic replies, so there is nobody to answer. Their outreach waits until you resume it.</div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {filter !== "out_of_office" && <Button variant="ghost" size="sm" className="h-7" onClick={() => setFilter("out_of_office")}>Show them</Button>}
            <Button variant="outline" size="sm" className="h-7" disabled={resumeAway.isPending} onClick={() => confirm({
              title: `Resume ${awayNotes === 1 ? "this person" : "these people"} when they're back?`,
              count: { n: awayNotes, one: "away note", many: "away notes" },
              description: "Each person's sequence or campaign carries on from the day they return, or from tomorrow if that has passed. A paused campaign stays paused, and nobody who has written to you since is started again. Whoever gives a new email address waits until you have changed it.",
              confirmLabel: "Resume when they're back",
              destructive: false,
            }, () => resumeAway.mutate())}>
              {resumeAway.isPending ? "Resuming…" : "Resume when they're back"}
            </Button>
          </div>
        </div>
      )}

      {/* Filter + list */}
      <section>
        <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
          <h2 className="text-sm font-semibold flex items-center gap-2"><Inbox className="size-4" style={{ color: accent }} /> {isEmail ? "Email replies" : "Social replies"}</h2>
          <div className="flex flex-wrap items-center gap-1.5">
            <button type="button" aria-pressed={unreadOnly} className={toggle(unreadOnly)} style={unreadOnly ? accentFill(accent, true) : undefined} onClick={() => setUnreadOnly((v) => !v)}>
              <CircleDot className="size-3 inline mr-1" />Unread
            </button>
            <button type="button" aria-pressed={mine} className={toggle(mine)} style={mine ? accentFill(accent, true) : undefined} onClick={() => setMine((v) => !v)}
              title={isEmail ? "Replies that came into your own mailbox" : "Messages to your own connected accounts"}>
              Mine
            </button>
            <Select value={filter} onValueChange={setFilter}>
              <SelectTrigger aria-label="Filter replies" className="h-7 w-[168px] text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>{(isEmail || isCalls ? FILTERS : SOCIAL_FILTERS).map((f) => <SelectItem key={f.value} value={f.value}>{f.label}</SelectItem>)}</SelectContent>
            </Select>
          </div>
        </div>
        <div className="rounded-xl border bg-card overflow-hidden shadow-sm">
          {list.isLoading ? (
            <div className="p-3 space-y-2">{Array.from({ length: 5 }).map((_, i) => <div key={i} className="h-12 rounded bg-muted/50 animate-pulse" />)}</div>
          ) : list.error ? (
            <div className="text-center py-12 px-4">
              <p className="text-sm text-muted-foreground">Couldn’t load replies. {list.error.message}</p>
              <Button variant="outline" size="sm" className="mt-3" onClick={() => list.refetch()}>Retry</Button>
            </div>
          ) : replies.length === 0 ? (
            <div className="text-center py-14 px-4">
              <Mail className="size-8 mx-auto text-muted-foreground opacity-50 mb-2" />
              <div className="text-sm font-medium">No replies here</div>
              <p className="text-xs text-muted-foreground mt-1 max-w-sm mx-auto">
                {unreadOnly || mine || filter !== "all" ? "Nothing matches these filters." : "Inbound replies to your sequences land here. Turn on Autopilot to classify and act on them automatically."}
              </p>
            </div>
          ) : (
            replies.map((r) => {
              const href = recordHref(r);
              const unread = !r.readAt;
              const seqName = r.sequenceId ? sequenceName.get(r.sequenceId) : null;
              return (
                <button key={r.id} onClick={() => open(r)}
                  className="w-full text-left flex flex-wrap sm:flex-nowrap items-center gap-x-3 gap-y-1 px-3 py-2.5 border-b border-border/60 last:border-0 hover:bg-muted/40">
                  <span className="relative shrink-0">
                    <ColorAvatar name={r.fromName || r.fromEmail} size="size-8" />
                    {unread && <span className="absolute -top-0.5 -right-0.5 size-2.5 rounded-full border-2 border-background" style={{ backgroundColor: accent }} title="Unread" />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className={cn("text-sm truncate flex items-center gap-1.5", unread ? "font-semibold" : "font-medium")}>
                      {r.fromName || r.fromEmail}
                      {r.handledAt && <Check className="size-3 shrink-0 text-emerald-500" />}
                    </div>
                    <div className="text-xs text-muted-foreground truncate">{r.subject || "(no subject)"} — {(r.bodyText || "").slice(0, 80)}</div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                      {r.campaignId ? <span className="rounded bg-violet-100 px-1 text-violet-800 dark:bg-violet-950/50 dark:text-violet-300">Revenue Engine</span>
                        : r.sequenceId ? <span className="rounded bg-sky-100 px-1 text-sky-800 dark:bg-sky-950/50 dark:text-sky-300">Sequence{seqName ? `: ${seqName}` : ""}</span> : null}
                      {r.writtenBy && <span className="rounded bg-muted px-1 text-foreground">{r.writtenBy.userId === user?.id ? "To your email" : r.writtenBy.name ? `To ${r.writtenBy.name}'s email` : "To an email from here"}</span>}
                      <span>Next: {nextActionFor(r)}</span>
                      {(r.named ?? []).filter((n) => !n.personId).slice(0, 1).map((n) => (
                        <span key={n.email} className="inline-flex min-w-0 items-center gap-1 rounded bg-emerald-100 px-1 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300">
                          <UserPlus className="size-3 shrink-0" aria-hidden /> <span className="truncate">Names {[n.firstName, n.lastName].filter(Boolean).join(" ") || n.email}</span>
                        </span>
                      ))}
                    </div>
                  </div>
                  {/* On a phone these take a line of their own: beside the text they left it 55 px. */}
                  <span className="flex w-full shrink-0 items-center gap-3 pl-11 sm:w-auto sm:pl-0">
                  {href && <Link href={href} onClick={(e) => e.stopPropagation()} className="shrink-0 text-muted-foreground hover:text-foreground" title="Open record"><Link2 className="size-3.5" /></Link>}
                  <ReplyChips r={r} />
                  {r.meetingId && <span title="Meeting proposed"><CalendarClock className="size-3.5 text-emerald-500 shrink-0" /></span>}
                  <span className="ml-auto shrink-0 text-[11px] sm:w-24 text-right tabular-nums text-muted-foreground">{fmtDate(r.receivedAt)}</span>
                  </span>
                </button>
              );
            })
          )}
        </div>
      </section>
      </>)}

      {!isCalls && (isEmail
        ? <ReplyDialog key={selected?.id} reply={selected} onClose={() => setSelected(null)} onChanged={invalidateAll} onSorted={(r) => setSelected((s) => (s?.id === r.id ? r : s))} onMarkUnread={(r) => { setRead(r, false); setSelected(null); }} />
        : <SocialDialog key={selected?.id} reply={selected} onClose={() => setSelected(null)} onChanged={invalidateAll} onMarkUnread={(r) => { setRead(r, false); setSelected(null); }} />)}
    </div>
  );
}

/**
 * "Calls" channel — Grok voice-agent phone conversations (voice_calls).
 * Inbound call-backs are answered autonomously by the member's agent; the
 * transcript digest recorded by the answer bridge expands inline. Configure
 * agents in Settings → Voice agents; the operational view lives on /v2/calls.
 */
export function VoiceCallsChannel({ accent }: { accent: string }) {
  const calls = trpc.voiceAgents.listCalls.useQuery({ limit: 100 });
  const agents = trpc.voiceAgents.list.useQuery();
  const [expandedId, setExpandedId] = useState<number | null>(null);

  const rows = (calls.data ?? []) as Record<string, any>[];
  const inbound = rows.filter((r) => r.direction === "inbound").length;
  const completed = rows.filter((r) => r.status === "completed").length;
  const activeAgents = ((agents.data ?? []) as Record<string, any>[]).filter((a) => a.status === "active").length;

  const tone: Record<string, string> = {
    completed: "text-emerald-700 dark:text-emerald-400",
    in_progress: "text-sky-700 dark:text-sky-400",
    ringing: "text-sky-700 dark:text-sky-400",
    failed: "text-rose-600 dark:text-rose-400",
    no_answer: "text-amber-700 dark:text-amber-400",
    queued: "text-muted-foreground",
  };
  return (
    <>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <StatCard size="sm" label="Agent calls" value={rows.length} />
        <StatCard size="sm" label="Inbound call-backs" value={inbound} />
        <StatCard size="sm" label="Completed" value={completed} />
        <StatCard size="sm" label="Active agents" value={activeAgents} />
      </div>

      <section>
        <div className="flex items-center justify-between mb-2">
          <h2 className="text-sm font-semibold flex items-center gap-2"><Phone className="size-4" style={{ color: accent }} /> Agent calls</h2>
          <Link href="/v2/settings/voice-agents" className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground">
            <Settings2 className="size-3.5" /> Manage voice agents
          </Link>
        </div>
        <div className="rounded-xl border bg-card overflow-hidden shadow-sm">
          {calls.isLoading ? (
            <div className="p-3 space-y-2">{Array.from({ length: 4 }).map((_, i) => <div key={i} className="h-11 rounded bg-muted/50 animate-pulse" />)}</div>
          ) : rows.length === 0 ? (
            <div className="text-center py-14 px-4">
              <Phone className="size-8 mx-auto text-muted-foreground opacity-50 mb-2" />
              <div className="text-sm font-medium">No voice-agent calls yet</div>
              <p className="text-xs text-muted-foreground mt-1 max-w-sm mx-auto">
                When a prospect calls back a registered agent number, the conversation and its transcript
                land here automatically.
              </p>
            </div>
          ) : (
            rows.map((c) => (
              <div key={c.id} className="border-b border-border/60 last:border-0">
                <button
                  type="button"
                  onClick={() => setExpandedId((cur) => (cur === c.id ? null : c.id))}
                  className="flex w-full flex-wrap sm:flex-nowrap items-center gap-x-3 gap-y-1 px-3 py-2.5 text-left hover:bg-muted/40"
                >
                  <span className="shrink-0 size-8 rounded-full flex items-center justify-center" style={{ backgroundColor: `${accent}1f`, color: accent }}>
                    {c.direction === "inbound" ? <PhoneIncoming className="size-4" /> : <PhoneOutgoing className="size-4" />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium truncate">{formatPhone(c.fromNumber) || "Unknown caller"}</div>
                    <div className="text-xs text-muted-foreground truncate">
                      {c.agentName} · {c.direction === "inbound" ? "inbound call-back" : "outbound"}
                      {c.durationSec != null ? ` · ${Math.floor(c.durationSec / 60)}:${String(c.durationSec % 60).padStart(2, "0")}` : ""}
                    </div>
                  </div>
                  <span className="flex w-full shrink-0 items-center gap-3 pl-11 sm:w-auto sm:pl-0">
                    <span className={cn("shrink-0 text-xs font-medium capitalize", tone[c.status] ?? "text-muted-foreground")}>
                      {String(c.status).replace("_", " ")}
                    </span>
                    <span className="ml-auto shrink-0 text-[11px] sm:w-24 text-right tabular-nums text-muted-foreground">{fmtDate(c.createdAt)}</span>
                    <ChevronDown className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", expandedId === c.id && "rotate-180")} />
                  </span>
                </button>
                {expandedId === c.id && (
                  <div className="border-t border-border/40 bg-muted/30 px-4 py-3">
                    <CallDetail call={c} />
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </section>
    </>
  );
}

/**
 * Read-only-ish dialog for an inbound SOCIAL message. Classification + any
 * auto-action already happened server-side (webhook → Conversation Autopilot),
 * so this shows the AI verdict and lets the rep mark it read/handled. When a
 * meeting was auto-proposed, a shortcut to the Meetings tab is offered.
 */
function SocialDialog({ reply, onClose, onChanged, onMarkUnread }: { reply: Reply | null; onClose: () => void; onChanged: () => void; onMarkUnread?: (r: Reply) => void }) {
  const utils = trpc.useUtils();
  const markHandled = trpc.conversations.markSocialHandled.useMutation({
    onSuccess: () => { onChanged(); void invalidateTaskReads(utils); toast.success("Marked handled"); onClose(); },
    onError: (e) => toast.error(e.message),
  });
  if (!reply) return null;
  return (
    <Dialog open={!!reply} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="truncate leading-snug flex items-center gap-2"><Share2 className="size-4" style={{ color: "#0A66C2" }} /> {reply.fromName || "Social message"}</DialogTitle>
          <DialogDescription>{reply.subject} · {fmtDate(reply.receivedAt)}</DialogDescription>
        </DialogHeader>

        <div className="space-y-3 max-h-[52vh] overflow-auto">
          <div className="flex items-center gap-2 flex-wrap">
            <ClassChip cls={reply.replyClass} />
            {typeof reply.classConfidence === "number" && reply.classifiedAt && (
              <span className="text-[11px] text-muted-foreground">{reply.classConfidence}% confidence</span>
            )}
            {reply.autoActionTaken && reply.autoActionTaken !== "none" && (
              <span className="text-[11px] rounded px-1.5 py-0.5 bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300">✓ {reply.autoActionTaken.replace(/_/g, " ")}</span>
            )}
          </div>
          {reply.classReasoning && <p className="text-xs text-muted-foreground italic">{reply.classReasoning}</p>}
          <div className="rounded-md border bg-muted/30 p-3 text-[13px] whitespace-pre-wrap max-h-52 overflow-auto">
            {reply.bodyText || "(no message text)"}
          </div>
          {reply.meetingId && (
            <Link href="/v2/meetings" className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:underline">
              <CalendarClock className="size-3.5" /> Meeting auto-proposed — open Meetings
            </Link>
          )}
        </div>

        <DialogFooter className="flex-wrap gap-2">
          {recordHref(reply) && (
            <Link href={recordHref(reply)!}><Button variant="outline"><Link2 className="size-3.5 mr-1.5" /> Open record</Button></Link>
          )}
          {reply.campaignId && (
            <Link href={`/are/campaigns/${reply.campaignId}`}><Button variant="outline"><Link2 className="size-3.5 mr-1.5" /> Open campaign</Button></Link>
          )}
          <div className="flex-1" />
          {onMarkUnread && <Button variant="ghost" onClick={() => onMarkUnread(reply)}>Mark unread</Button>}
          <Button disabled={markHandled.isPending} onClick={() => markHandled.mutate({ id: reply.id })}>
            <CheckCheck className="size-3.5 mr-1.5" /> Mark handled
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Somebody the reply names: put them into People, name checked first, or open them when they are there. */
function NamedPerson({ replyId, named, onAdded }: { replyId: number; named: NamedInReply; onAdded: () => void }) {
  const [first, setFirst] = useState(named.firstName);
  const [last, setLast] = useState(named.lastName);
  const [personId, setPersonId] = useState(named.personId);
  const add = trpc.conversations.addNamed.useMutation({
    onSuccess: (r) => { setPersonId(r.personId); onAdded(); toast.success(r.created ? `${r.name} added to People` : `${r.name} was in People already`); },
    onError: (e) => toast.error(e.message),
  });
  const name = [first, last].map((s) => s.trim()).filter(Boolean).join(" ");
  return (
    <div className="rounded-md border border-emerald-300 bg-emerald-50 p-3 dark:border-emerald-900 dark:bg-emerald-950/30">
      <div className="flex items-center gap-1.5 text-xs font-medium text-emerald-800 dark:text-emerald-300">
        <UserPlus className="size-3.5 shrink-0" aria-hidden /> {personId ? "They named someone who is in People" : "They named someone to write to"}
      </div>
      <div className="mt-0.5 break-all text-xs text-muted-foreground">{named.email}</div>
      {personId ? (
        <Link href={`/prospects/${personId}`} className="mt-1.5 inline-flex items-center gap-1.5 text-sm font-medium hover:underline">
          <Link2 className="size-3.5 shrink-0" aria-hidden /> Open {name || "their profile"}
        </Link>
      ) : (
        <form className="mt-2 flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); add.mutate({ id: replyId, email: named.email, firstName: first, lastName: last }); }}>
          <Input aria-label="First name" placeholder="First name" value={first} onChange={(e) => setFirst(e.target.value)} className="h-8 min-w-28 flex-1" />
          <Input aria-label="Last name" placeholder="Last name" value={last} onChange={(e) => setLast(e.target.value)} className="h-8 min-w-28 flex-1" />
          <Button type="submit" size="sm" disabled={!first.trim() || add.isPending}>{add.isPending ? "Adding…" : "Add to People"}</Button>
        </form>
      )}
    </div>
  );
}

function ReplyDialog({ reply, onClose, onChanged, onSorted, onMarkUnread }: { reply: Reply | null; onClose: () => void; onChanged: () => void; /** It was classified: the open answer as it is now. */ onSorted: (r: Reply) => void; onMarkUnread?: (r: Reply) => void }) {
  const utils = trpc.useUtils();
  const classify = trpc.conversations.classify.useMutation({
    onSuccess: async (c, { id }) => {
      // It may have started a deal, where that is switched on.
      void invalidateDealReads(utils);
      onChanged();
      // The open answer says so too, with the draft that came with it, unless somebody is writing their own.
      if (c.suggestedReply && !answer.own && !reply?.handledAt) answer.setDraft(c.suggestedReply);
      const now = await utils.conversations.get.fetch({ id }, { staleTime: 0 }).catch(() => null);
      if (now) onSorted(now as Reply);
    },
    onError: (e) => toast.error(e.message),
  });
  const applyAction = trpc.conversations.applyAction.useMutation({
    onSuccess: (r) => {
      onChanged();
      void invalidateTaskReads(utils);
      const msg: Record<string, string> = {
        meeting_proposed: "Meeting proposed — see the Meetings tab",
        booking_link_sent: "Booking link sent — see the Meetings tab",
        referral_drafted: "Referred person created — intro draft is in the review queue",
        referral_person_created: "Referred person created in People",
        contact_flagged_departed: "Marked as left. No campaign or sequence writes to that address",
        task_created: reply?.replyClass === "follow_up_question" ? "Task created. The question stays here until it is answered" : "Task created",
        suppressed: "Contact suppressed",
        marked: "Marked",
        invite_accepted: "Marked handled",
        invite_declined: "Marked handled",
        invite_tentative: "Marked handled",
        // Static, not interpolated: applyAction returns { action } only. The
        // actual date lives on the enrollment row in Sequences.
        ooo_snoozed: "Out of office — the sequence will resume automatically",
        ooo_noted: "Noted as out-of-office",
        address_task: "Task created to change their address. Nothing more goes to the old one",
        none: "No action for this reply",
      };
      toast.success(msg[r.action] ?? "Action applied");
      onClose();
    },
    onError: (e) => toast.error(e.message),
  });
  const markHandled = trpc.conversations.markHandled.useMutation({
    // A question's task is done with it.
    onSuccess: () => { onChanged(); void invalidateTaskReads(utils); toast.success("Marked handled"); onClose(); },
    onError: (e) => toast.error(e.message),
  });
  const answer = useAnswer(reply);
  const answering = useAnswering(reply?.id ?? 0);
  const [bigger, setBigger] = useState(false);

  if (!reply) return null;
  const sent = () => { onChanged(); onClose(); };
  if (bigger) return <BiggerAnswer answer={answer} answering={answering} onClose={() => setBigger(false)} onSent={sent} />;
  const meta = reply.replyClass ? (CLASS_META[reply.replyClass] ?? CLASS_META.none_of_the_above) : null;

  return (
    <Dialog open={!!reply} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="truncate leading-snug">{reply.subject || "(no subject)"}</DialogTitle>
          <DialogDescription className="[overflow-wrap:anywhere]">
            From {reply.fromName ? `${reply.fromName} <${reply.fromEmail}>` : reply.fromEmail} · {fmtDate(reply.receivedAt)}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 max-h-[52dvh] overflow-auto">
          {/* Classification */}
          <div className="flex items-center gap-2 flex-wrap">
            <ReplyChips r={reply} />
            {typeof reply.classConfidence === "number" && reply.classifiedAt && !inviteStep(reply.invite, reply.replyClass) && (
              <span className="text-[11px] text-muted-foreground">{reply.classConfidence}% confidence</span>
            )}
            {reply.autoActionTaken && !/^(none$|invite_)/.test(reply.autoActionTaken) && (
              <span className="text-[11px] rounded px-1.5 py-0.5 bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300">✓ {reply.autoActionTaken.replace(/_/g, " ")}</span>
            )}
          </div>
          {reply.invite ? <InviteCard invite={reply.invite} />
            : reply.classReasoning && <p className="text-xs text-muted-foreground italic">{reply.classReasoning}</p>}

          {/* Body */}
          <div className="rounded-md border bg-muted/30 p-3 text-[13px] whitespace-pre-wrap [overflow-wrap:anywhere] max-h-52 overflow-auto">
            {reply.bodyText || "(no plain-text body)"}
          </div>

          {reply.newAddress && (
            <div className="rounded-md border border-emerald-300 bg-emerald-50 p-3 dark:border-emerald-900 dark:bg-emerald-950/30">
              <div className="flex items-center gap-1.5 text-xs font-medium text-emerald-800 dark:text-emerald-300">
                <Mail className="size-3.5 shrink-0" aria-hidden /> They have a new email address
              </div>
              <div className="mt-0.5 break-all text-xs text-muted-foreground">{reply.newAddress}</div>
              {recordHref(reply) && (
                <Link href={recordHref(reply)!} className="mt-1.5 inline-flex items-center gap-1.5 text-sm font-medium hover:underline">
                  <Link2 className="size-3.5 shrink-0" aria-hidden /> Open their page to change it
                </Link>
              )}
            </div>
          )}
          {(reply.named ?? []).map((n) => <NamedPerson key={n.email} replyId={reply.id} named={n} onAdded={onChanged} />)}
          <ReplyDeal key={reply.id} replyId={reply.id} replyClass={reply.replyClass} />

          <AnswerBox replyId={reply.id} answer={answer} answering={answering} onBigger={() => setBigger(true)} onSent={sent} />
          {/* Only where the conversation is: the Mailbox tab lists a person's own mailboxes. */}
          {answering.d?.inOwnMailbox && (
            <Link href={`/v2/inbox?tab=mailbox&reply=${reply.id}`} className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:underline">
              <Mail className="size-3.5" /> Read the whole conversation in your Mailbox
            </Link>
          )}
        </div>

        <DialogFooter className="flex-wrap gap-2">
          {!reply.classifiedAt ? (
            <Button variant="outline" disabled={classify.isPending} onClick={() => classify.mutate({ id: reply.id })}>
              <Sparkles className="size-3.5 mr-1.5" /> {classify.isPending ? "Classifying…" : "Classify with AI"}
            </Button>
          ) : (
            <Button variant="outline" disabled={classify.isPending} onClick={() => classify.mutate({ id: reply.id })}>Re-classify</Button>
          )}
          <div className="flex-1" />
          {onMarkUnread && <Button variant="ghost" onClick={() => onMarkUnread(reply)}>Mark unread</Button>}
          <Button variant="ghost" disabled={markHandled.isPending} onClick={() => markHandled.mutate({ id: reply.id })}>
            <CheckCheck className="size-3.5 mr-1.5" /> Mark handled
          </Button>
          {applyLabelFor(reply) && (
            <Button variant={answer.own || reply.handledAt ? "outline" : "default"} disabled={applyAction.isPending} onClick={() => applyAction.mutate({ id: reply.id })}>
              {reply.replyClass === "willing_to_meet" ? <CalendarClock className="size-3.5 mr-1.5" /> : <Check className="size-3.5 mr-1.5" />}
              {applyAction.isPending ? "Applying…" : applyLabelFor(reply)}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
