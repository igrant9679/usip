/**
 * MeetingsV2 — the Engage → "Meetings" surface (/v2/meetings).
 *
 * A first-class meetings object plus the AI **Meeting Autopilot**: the
 * autonomous scheduler that gets sales meetings booked. Three modes (per ws):
 *   • Off       — fully manual.
 *   • Approve   — AI proposes meetings (times + drafted invite) for review; a
 *                 human approves to send the invite.
 *   • Autonomous — AI proposes AND sends each new calendar invite itself.
 *
 * Backed by the `meetings.*` tRPC procedures. When the owner has a connected
 * calendar the invite is a real provider event; otherwise the meeting is
 * recorded locally and flagged "not sent" (never a false "booked").
 */
import { useMemo, useState, type ReactNode } from "react";
import { accentText } from "@/lib/accentFill";
import { clearYear } from "@shared/clearYear";
import { forbiddenMessage } from "@/lib/forbidden";
import { Link } from "wouter";
import { toast } from "sonner";
import { askBeforeLeaving, useUnsavedChangesGuard } from "@/lib/leaveGuard";
import { typedIn } from "@/hooks/useFormFrom";
import { Shell, useAccentColor } from "@/components/usip/Shell";
import { BulkBar, ListPage, ListPageHeader, ListViews, ListEmpty } from "@/components/usip/ListKit";
import { urlParam, useUrlState } from "@/lib/urlState";
import { SendingStatusBar } from "@/components/usip/SendingStatusBar";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import {
  Select, SelectTrigger, SelectValue, SelectContent, SelectItem,
} from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ConfirmButton, confirmAction } from "@/components/usip/Common";
import {
  CalendarClock, CalendarCheck, CalendarX, Sparkles, Bot, Zap, Check, X, Clock, Video, Send,
  MoreHorizontal, Plus, AlertTriangle, CircleDollarSign, Link2, Undo2, Building2, MailWarning, Copy, ExternalLink, UserRound,
} from "lucide-react";
import { CLOSED_MEETING_STATUSES, liveMeetingStatuses } from "@shared/meetingStatus";
import { bookingHolidayNote } from "@shared/publicHolidays";
import { approvalHoldLine } from "@shared/approvalQueue";
import { meetingRefusalShort, meetingRefusalText, type InviteOverride } from "@shared/meetingInviteRefusal";
import { invalidateMeetingReads } from "@/lib/entityCache";
import { ConvertLeadDialog } from "@/components/usip/ConvertLeadDialog";
import { MinutesDialog } from "@/components/usip/MinutesDialog";
import { StartDealDialog } from "@/components/usip/StartDealDialog";
import { MoveMeetingDialog } from "@/components/usip/MoveMeetingDialog";
import { toLocalInput } from "@/lib/meetingMove";
import { answerLabel, latestFirst, offeredAgain, toClose, unanswered, type PastMeeting } from "@shared/pastMeetings";

/** Past meetings fetched at first, and how many more each "Show more" adds. */
const PAST_STEP = 15;
const PAST_MAX = 1000;
/** The list's views (layout step 5, part 2); "" opens Proposals when there are any, else Upcoming. */
const MEETING_VIEWS = ["", "upcoming", "proposals", "past", "dismissed"] as const;
type MeetingView = Exclude<(typeof MEETING_VIEWS)[number], "">;

/** A member who can own a proposal, and the calendar its invite would send from. */
type ProposalOwner = { userId: number; name: string; calendar: "teams" | "no_teams" | "none" };

const CALENDAR_NOTE: Record<ProposalOwner["calendar"], string> = {
  teams: "Microsoft 365 calendar connected",
  no_teams: "calendar connected, no Teams links",
  none: "no calendar connected, so invites can't send yet",
};

type Meeting = {
  /** Minutes were saved for it (step 5). */
  hasMinutes?: boolean;
  /** The deal it is about, and whether its lead has to be converted to start one (services/meetingDeals). */
  deal?: { id: number; name: string; stage: string; closed: boolean } | null;
  convertFirst?: boolean;
  id: number;
  title: string;
  status: string;
  ownerUserId?: number | null;
  relatedType?: string | null;
  relatedId?: number | null;
  /** The reply that produced this meeting, when a positive reply booked it. */
  sourceReplyId?: number | null;
  contactName?: string | null;
  contactEmail?: string | null;
  company?: string | null;
  proposedTimes?: string[] | null;
  scheduledAt?: string | Date | null;
  durationMin?: number | null;
  meetingUrl?: string | null;
  location?: string | null;
  inviteMessage?: string | null;
  /** The text as it would go out now, where a time it names can't be offered any more. */
  inviteAsSent?: string | null;
  source?: string | null;
  aiReasoning?: string | null;
  aiConfidence?: number | null;
  inviteSent?: boolean | null;
  /** The attendee's answer, read back from the owner's calendar. */
  attendeeResponse?: string | null;
  /** What their calendar's email said, for an invite whose time has gone by. */
  answeredByEmail?: PastMeeting["answeredByEmail"];
  disposition?: string | null;
  /** When the proposal's times were emailed (2026-10-06); null scheduledAt until they pick one. */
  proposalSentAt?: string | Date | null;
  /** What stands against sending an open proposal (services/meetingStanding). */
  addressInvalid?: boolean;
  /** Not marked valid, so no invite goes to it: what the last check said, or "unchecked". */
  addressUnconfirmed?: string | null;
  /** The address it was written with; contactEmail is where it would go now. */
  writtenForEmail?: string | null;
  declinedAt?: string | Date | null;
  /** The offered times that fall on a public holiday, and which one. */
  holidayTimes?: { time: string; name: string }[];
  createdAt?: string | Date | null;
  updatedAt?: string | Date | null;
};

const isPastTime = (t: string) => { const ms = new Date(t).getTime(); return Number.isFinite(ms) && ms <= Date.now(); };
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

const RECORD_WORD: Record<string, string> = { account: "their company", contact: "their page", prospect: "their page", lead: "the lead", opportunity: "the deal" };
function recordHref(m: Meeting): string | null {
  if (!m.relatedType || !m.relatedId) return null;
  switch (m.relatedType) {
    case "account": return `/accounts/${m.relatedId}`;
    case "contact": return `/contacts/${m.relatedId}`;
    case "lead": return `/leads/${m.relatedId}`;
    case "opportunity": return `/opportunities/${m.relatedId}`;
    case "prospect": return `/prospects/${m.relatedId}`;
    default: return null;
  }
}

function fmtDateTime(d?: string | Date | null): string {
  if (!d) return "—";
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString(undefined, { ...clearYear(date), weekday: "short", month: "short", day: "numeric" }) + " · " +
    date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

const MODE_META: Record<string, { label: string; blurb: string }> = {
  off: { label: "Autopilot off", blurb: "AI won't schedule meetings. Everything is manual." },
  approval: { label: "Autopilot: Approve", blurb: "AI proposes meetings with times + a drafted invite. Edit any of it; nothing sends until you approve." },
  auto: { label: "Autopilot: Autonomous", blurb: "AI proposes meetings and sends each new invite straight away from the owner's calendar, at a free time between 9 and 4. It counts as booked when the prospect accepts. Proposals already in the queue still need approval." },
};

export default function MeetingsV2() {
  const accent = useAccentColor();
  const utils = trpc.useUtils();

  // The live meetings in full and only the closed ones the page shows (audit
  // 2026-10-20, O41): this read every meeting the workspace ever had.
  const live = trpc.meetings.list.useQuery({ statuses: liveMeetingStatuses() });
  // Past stopped at the latest 15 with no way further back (rough-edges
  // review, 2026-12-09). One extra row says whether there are more.
  const [pastLimit, setPastLimit] = useState(PAST_STEP);
  const closed = trpc.meetings.list.useQuery({ statuses: [...CLOSED_MEETING_STATUSES], limit: Math.min(pastLimit + 1, PAST_MAX) });
  const all = { isLoading: live.isLoading || closed.isLoading, error: live.error ?? closed.error, refetch: () => { live.refetch(); closed.refetch(); } };
  const stats = trpc.meetings.stats.useQuery();
  const autopilot = trpc.meetings.getAutopilotSettings.useQuery();
  // A new link starts in the rep's own time zone, not UTC.
  const bookingLink = trpc.bookingLinks.mine.useQuery({ timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }, { retry: false });
  const bookingUrl = bookingLink.data?.slug ? `${window.location.origin}/b/${bookingLink.data.slug}` : "";
  const [copied, setCopied] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const [minutesFor, setMinutesFor] = useState<{ id: number; title: string } | null>(null);
  // What came of a meeting that took place (2027-01-01): a deal, or its lead converted into one.
  const [dealFor, setDealFor] = useState<Meeting | null>(null);
  const [moveFor, setMoveFor] = useState<Meeting | null>(null);
  const [convertLead, setConvertLead] = useState<number | null>(null);

  const invalidateAll = () => {
    invalidateMeetingReads(utils);
  };

  const setMode = trpc.meetings.setAutopilotSettings.useMutation({
    onSuccess: () => { invalidateMeetingReads(utils); toast.success("Autopilot updated"); },
    onError: (e) => toast.error(forbiddenMessage(e, "Only admins can change Autopilot")),
  });
  const generate = trpc.meetings.generateProposals.useMutation({
    onSuccess: (r) => {
      invalidateAll();
      if (r.proposed === 0) toast.info(r.skipped > 0 ? "No one new to propose: your best-fit people already have a meeting, said no, or can't be emailed" : "No one to propose to yet. Meeting invites go only to people whose email address is marked valid");
      // Autonomous sends what it finds; Approve leaves it for review.
      else if (r.send) toast.success(`AI proposed ${r.proposed} meeting${r.proposed === 1 ? "" : "s"} and sent ${r.sent} invite${r.sent === 1 ? "" : "s"}${r.sent < r.proposed ? ` (${r.proposed - r.sent} kept for review: see each card)` : ""}`);
      // Paused (2026-10-06): Autonomous drafts instead of sending.
      else toast.success(`AI proposed ${r.proposed} meeting${r.proposed === 1 ? "" : "s"} to review${r.paused ? ". Nothing was sent: outbound is paused" : ""}`);
    },
    onError: (e) => toast.error(e.message),
  });
  /**
   * In Autonomous, Find meetings SENDS what it finds: up to 8 invites on one
   * click, with only a toast afterwards (audit 2026-10-20, O29). It now asks
   * first, naming how many and to whom, and sends to no one else. Otherwise
   * (Approve, Off, or paused) it only drafts proposals, as before.
   */
  const [finding, setFinding] = useState(false);
  const findMeetings = async () => {
    setFinding(true);
    try {
      const p = await utils.client.meetings.previewFindMeetings.query({ limit: 8 });
      if (!p.send || p.candidates.length === 0) {
        generate.mutate({ limit: 8, allowSend: false });
        return;
      }
      const n = p.candidates.length;
      confirmAction({
        title: `Send ${n} meeting invite${n === 1 ? "" : "s"} now?`,
        description: (
          <span className="block space-y-2">
            <span className="block">Autopilot is Autonomous, so each of these people is emailed a proposal with the owner's free times straight away. Nothing goes on the calendar until they pick one.</span>
            <span className="block max-h-48 overflow-auto rounded border p-2 text-xs">
              {p.candidates.map((c) => (
                <span key={c.id} className="block truncate">{c.name}{c.company ? ` · ${c.company}` : ""} · {c.email}</span>
              ))}
            </span>
          </span>
        ),
        confirmLabel: `Send ${n} invite${n === 1 ? "" : "s"}`,
        destructive: false,
      }, () => generate.mutate({ limit: 8, prospectIds: p.candidates.map((c) => c.id), allowSend: true }));
    } catch (e) {
      toast.error((e as Error).message || "Couldn't look for meetings");
    } finally {
      setFinding(false);
    }
  };
  const approveSend = trpc.meetings.approveAndSend.useMutation({
    onSuccess: (r) => {
      invalidateAll();
      // An invite that was not delivered is not a booking — the proposal is
      // kept and the user is told exactly why nothing was sent. (The old
      // message claimed "Meeting booked" with no invite sent — the phantom-
      // booking fiction removed in migration 0175.)
      // No event until accepted (2026-10-06): the times are emailed; the
      // calendar event is made when the prospect confirms one.
      if (r.sent && r.offered) toast.success(`${r.offered.length} time${r.offered.length === 1 ? "" : "s"} emailed. Nothing goes on the calendar until they pick one.`);
      else if (r.sent) toast.success(`Invite sent for ${fmtDateTime(r.scheduledAt)}`);
      // Why nothing was sent, in the same words as Home's panel and the assistant.
      else toast.error(meetingRefusalText(r.reason));
    },
    onError: (e) => toast.error(e.message),
  });
  const approveAllProposed = trpc.meetings.approveAllProposed.useMutation({
    onSuccess: (r) => {
      invalidateAll();
      const skippedTotal = Object.values(r.skipped).reduce((a, b) => a + b, 0);
      const why = Object.entries(r.skipped).map(([k, n]) => `${n} ${meetingRefusalShort(k)}`).join(", ");
      if (r.sent > 0 && skippedTotal === 0) toast.success(`${r.sent} proposal${r.sent === 1 ? "" : "s"} emailed with their times`);
      else if (r.sent > 0) toast.warning(`${r.sent} sent, ${skippedTotal} not sent (${why}) — those proposals were kept`);
      else toast.error(`Nothing sent (${why || "no proposals"}) — the proposals were kept`);
    },
    onError: (e) => toast.error(e.message),
  });
  // Dismissed proposals are kept, not deleted (2026-12-26): the autopilot
  // leaves those people alone, and Undo or the Dismissed view puts them back.
  const restore = trpc.meetings.restoreProposals.useMutation({
    onSuccess: (r) => {
      invalidateAll();
      if (r.ids.length) toast.success(`${plural(r.ids.length, "proposal")} back in the queue`);
      else toast.info("Already back in the queue");
    },
    onError: (e) => toast.error(e.message),
  });
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const dismiss = trpc.meetings.dismissProposals.useMutation({
    onSuccess: (r) => {
      invalidateAll();
      setPicked((prev) => new Set([...prev].filter((id) => !r.ids.includes(id))));
      if (r.ids.length) toast.success(`${plural(r.ids.length, "proposal")} dismissed`, { duration: 10_000, action: { label: "Undo", onClick: () => restore.mutate({ ids: r.ids }) } });
      else toast.info("Nothing to dismiss: already sent or dismissed");
    },
    onError: (e) => toast.error(e.message),
  });
  const pick = (id: number) => setPicked((prev) => { const next = new Set(prev); if (!next.delete(id)) next.add(id); return next; });
  const regenerate = trpc.meetings.regenerateProposal.useMutation({
    onSuccess: () => { invalidateAll(); toast.success("Proposal regenerated — fresh times offered"); },
    onError: (e) => toast.error(e.message),
  });
  const regenerateAllOutdated = trpc.meetings.regenerateAllOutdated.useMutation({
    onSuccess: (r) => {
      invalidateAll();
      toast.success(
        `${r.regenerated} proposal${r.regenerated === 1 ? "" : "s"} regenerated with fresh times` +
        (r.remaining > 0 ? ` · ${r.remaining} still outdated — click again` : " · none left outdated"),
      );
    },
    onError: (e) => toast.error(e.message),
  });
  // Says what was recorded, and what follows from it (2026-12-31): it used to say nothing.
  const complete = trpc.meetings.complete.useMutation({
    onSuccess: (r, v) => {
      invalidateAll();
      const m = meetings.find((x) => x.id === v.id);
      if (v.disposition === "no_show") {
        toast.success(r.reboundTaskId ? "Marked as a no-show. A task to book them again is due tomorrow" : "Marked as a no-show");
      } else if (m?.status === "no_show") {
        toast.success("Marked as held. If a task to book them again was made, it is still in Tasks");
      } else {
        toast.success("Marked as held", m ? { description: m.deal ? undefined : "It is in the list below, where you can start a deal.", action: { label: "Add minutes", onClick: () => setMinutesFor({ id: m.id, title: m.title }) } } : undefined);
      }
    },
    onError: (e) => toast.error(e.message),
  });
  /** Drafts a new proposal with fresh times. Sends nothing, whatever the autopilot is set to. */
  const offerAgain = trpc.meetings.propose.useMutation({
    onSuccess: () => {
      invalidateAll();
      toast.success("New times are waiting for you under Proposals", { action: { label: "Open", onClick: () => setView("proposals") } });
    },
    onError: (e) => toast.error(e.message),
  });
  // Says what happened to the invite (audit O28): cancelling now deletes the
  // calendar event, which is what tells the attendee.
  const cancel = trpc.meetings.cancel.useMutation({
    onSuccess: (r) => {
      invalidateAll();
      toast.success(
        r.calendar === "done" ? "Meeting cancelled — the invite was removed from the calendar and the attendee was sent a cancellation"
        : r.calendar === "gone" ? "Meeting cancelled — the invite had already been removed from the calendar"
        : "Meeting cancelled — it was not on a calendar, so nothing was sent to the attendee",
      );
    },
    onError: (e) => toast.error(e.message),
  });
  const create = trpc.meetings.create.useMutation({
    onSuccess: () => { invalidateAll(); toast.success("Meeting created"); setNewOpen(false); },
    onError: (e) => toast.error(e.message),
  });

  const mode = autopilot.data?.mode ?? "off";
  const updateProposal = trpc.meetings.updateProposal.useMutation({
    onSuccess: () => { invalidateAll(); toast.success("Proposal updated"); },
    onError: (e) => toast.error(e.message),
  });
  // A "Regenerate all" pass: the server anchors it and hands the anchor back
  // until nothing older than it is left (see meetings.regenerateAllProposals).
  const [regenPass, setRegenPass] = useState<{ since: string; remaining: number } | null>(null);
  const regenerateAll = trpc.meetings.regenerateAllProposals.useMutation({
    onSuccess: (r) => {
      invalidateAll();
      setRegenPass(r.remaining > 0 ? { since: r.since, remaining: r.remaining } : null);
      toast.success(
        `${r.regenerated} proposal${r.regenerated === 1 ? "" : "s"} rewritten` +
        (r.remaining > 0 ? ` · ${r.remaining} to go — click Continue` : " · every proposal is current"),
      );
    },
    onError: (e) => toast.error(e.message),
  });
  // Who a proposal belongs to decides whose calendar its invite sends from
  // (owner ask 2026-09-24: move CommunityForce's proposals to Khaja Syed).
  const ownersQ = trpc.meetings.proposalOwners.useQuery();
  const owners = (ownersQ.data ?? []) as ProposalOwner[];
  // Who owns every NEW proposal ("rep" = the default routing).
  const setProposalOwner = trpc.meetings.setProposalOwner.useMutation({
    onSuccess: (_r, v) => {
      invalidateMeetingReads(utils);
      const who = owners.find((o) => o.userId === v.userId)?.name;
      toast.success(who ? `New proposals will belong to ${who} and send from ${who}'s calendar` : "New proposals go to each prospect's rep again");
    },
    onError: (e) => toast.error(forbiddenMessage(e, "Only admins can choose who owns new proposals")),
  });
  const proposalOwnerId = autopilot.data?.proposalOwnerUserId ?? null;
  const proposalOwner = owners.find((o) => o.userId === proposalOwnerId);
  const [reassignOpen, setReassignOpen] = useState(false);
  const [reassignTo, setReassignTo] = useState<string>("");
  const reassign = trpc.meetings.reassignProposals.useMutation({
    onSuccess: (r, v) => {
      invalidateAll();
      setReassignOpen(false);
      const who = owners.find((o) => o.userId === v.toUserId)?.name ?? "them";
      if (r.reassigned === 0) toast.info(`Nothing to move: those proposals already belong to ${who}`);
      else toast.success(`${r.reassigned} proposal${r.reassigned === 1 ? "" : "s"} moved to ${who}. Invites will send from ${who}'s calendar.`);
    },
    onError: (e) => toast.error(e.message),
  });
  // Newest first across both reads, as the one read returned them.
  const meetings = useMemo(() => ([...(live.data ?? []), ...(closed.data ?? [])] as Meeting[])
    .sort((a, b) => new Date(b.createdAt ?? 0).getTime() - new Date(a.createdAt ?? 0).getTime()), [live.data, closed.data]);
  const s = stats.data ?? { proposed: 0, upcoming: 0, completed: 0, noShow: 0, booked: 0 };
  const now = Date.now();

  const proposals = useMemo(() => meetings.filter((m) => m.status === "proposed"), [meetings]);
  const upcoming = useMemo(() =>
    meetings
      .filter((m) => (m.status === "scheduled" || m.status === "invited" || m.status === "rescheduled") && (!m.scheduledAt || new Date(m.scheduledAt).getTime() >= now - 3600_000))
      .sort((a, b) => (a.scheduledAt ? new Date(a.scheduledAt).getTime() : Infinity) - (b.scheduledAt ? new Date(b.scheduledAt).getTime() : Infinity)),
    [meetings, now]);
  const pastAll = useMemo(() =>
    meetings
      .filter((m) => m.status === "completed" || m.status === "no_show" || m.status === "cancelled").sort(latestFirst),
    [meetings]);
  // Whose time has gone by with something still to say about them (shared/pastMeetings).
  const closeOut = useMemo(() => toClose(meetings, now), [meetings, now]);
  const noAnswer = useMemo(() => unanswered(meetings, now), [meetings, now]);
  const [allUnanswered, setAllUnanswered] = useState(false);
  const past = pastAll.slice(0, pastLimit);
  const morePast = pastAll.length > pastLimit && pastLimit < PAST_MAX;
  const [viewPick, setView] = useUrlState("view", urlParam.oneOf(MEETING_VIEWS, ""));
  const view: MeetingView = viewPick || (proposals.length > 0 ? "proposals" : "upcoming");
  const dismissedQ = trpc.meetings.list.useQuery({ statuses: ["cancelled"], dismissed: true, limit: 500 }, { enabled: view === "dismissed" });
  const dismissed = (dismissedQ.data ?? []) as Meeting[];
  // Ticks for proposals that have since left the queue count for nothing.
  const chosen = proposals.filter((m) => picked.has(m.id));
  // What Approve & send all sends, not what the queue holds.
  const held = proposals.filter((m) => !m.contactEmail?.trim() || m.addressInvalid || m.addressUnconfirmed || m.declinedAt).length;
  const ready = proposals.length - held;
  const heldNote = held === 0 ? "" : ` ${plural(held, "proposal")} here ${held === 1 ? "is" : "are"} not in this count and won't be sent: the email address is not marked valid, or they declined a meeting before.`;

  const StatCard = ({ label, value, tone }: { label: string; value: number; tone?: "danger" | "ai" | "good" }) => {
    const color = tone === "danger" ? "#e11d48" : tone === "ai" ? "#7c3aed" : tone === "good" ? "#059669" : accent;
    return (
      <div className="rounded-xl border bg-card p-3 shadow-sm" style={{ borderLeft: `3px solid ${color}` }}>
        <div className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</div>
        <div className="text-xl font-semibold tabular-nums mt-0.5" style={{ color: accentText(color) }}>{value}</div>
      </div>
    );
  };

  const ContactLine = ({ m }: { m: Meeting }) => {
    const href = recordHref(m);
    return (
      <div className="flex flex-wrap items-center gap-x-2 text-[11px] text-muted-foreground">
        {m.contactName && <span>{m.contactName}</span>}
        {m.company && <span className="inline-flex items-center gap-1"><Building2 className="size-3" /> {m.company}</span>}
        {href && !(m.deal && m.relatedType === "opportunity") && <Link href={href} className="inline-flex items-center gap-1 hover:underline"><Link2 className="size-3" /> {RECORD_WORD[m.relatedType ?? ""] ?? "the record"}</Link>}
        {m.sourceReplyId && <Link href={`/v2/inbox?reply=${m.sourceReplyId}`} className="inline-flex items-center gap-1 hover:underline"><Link2 className="size-3" /> the reply that booked this</Link>}
        {m.deal && <Link href={`/opportunities/${m.deal.id}`} className="inline-flex items-center gap-1 hover:underline"><CircleDollarSign className="size-3" /> Deal: {m.deal.name}</Link>}
      </div>
    );
  };

  return (
    <Shell title="Meetings">
      <ListPage accent={accent} tourId="meetings-list">
        {/* What is holding sends right now, if anything (audit 2026-10-20, U1). */}
        <SendingStatusBar surface="meetings" className="shrink-0" />
        <ListPageHeader icon={CalendarClock} title="Meetings" accent={accent} purpose="Meetings booked, proposed by the AI for your review, and held.">
          <div className="flex items-center gap-1.5">
            <Bot className="size-3.5 text-muted-foreground" />
            {/* Off, Approve or Autonomous (Autonomous restored 2026-09-24). */}
            <Select value={mode} onValueChange={(v) => setMode.mutate({ mode: v as "off" | "approval" | "auto" })}>
              <SelectTrigger className="h-7 w-[168px] text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="off">Autopilot: Off</SelectItem>
                <SelectItem value="approval">Autopilot: Approve</SelectItem>
                <SelectItem value="auto">Autopilot: Autonomous</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <Button variant="outline" size="sm" className="h-7 gap-1.5" disabled={generate.isPending || finding} onClick={findMeetings}>
            <Sparkles className="size-3.5" /> {generate.isPending || finding ? "Finding…" : "Find meetings with AI"}
          </Button>
          <Button size="sm" className="h-7 gap-1.5" onClick={() => setNewOpen(true)}><Plus className="size-3.5" /> New meeting</Button>
        </ListPageHeader>
        <ListViews<MeetingView>
          label="Which meetings"
          accent={accent}
          value={view}
          onChange={(v) => askBeforeLeaving(() => setView(v))}
          views={[
            { id: "upcoming", label: "Upcoming", count: upcoming.length, hint: "Booked, and invites waiting for an answer" },
            { id: "proposals", label: "Proposals", badge: proposals.length, hint: "Meetings the AI proposed, for you to review and send" },
            { id: "past", label: "Past", badge: closeOut.length, hint: closeOut.length ? `${plural(closeOut.length, "meeting")} to say how it went, then held, missed, cancelled and unanswered ones` : "Held, missed, cancelled or never answered, newest first" },
            { id: "dismissed", label: "Dismissed", hint: "Proposals you dismissed. The autopilot leaves these people out" },
          ]}
        />
        {view === "proposals" && chosen.length > 0 && (
          <BulkBar count={chosen.length} onClear={() => setPicked(new Set())}>
            <ConfirmButton size="sm" variant="ghost" className="gap-1.5" disabled={dismiss.isPending}
              title={`Dismiss ${plural(chosen.length, "proposal")}?`}
              count={{ n: chosen.length, one: "proposal" }}
              description="Nothing is sent. The autopilot won't propose these people again. You can put any of them back from the Dismissed tab."
              confirmLabel="Dismiss" onConfirm={() => dismiss.mutate({ ids: chosen.map((m) => m.id) })}>
              <X className="size-3.5" /> {dismiss.isPending ? "Dismissing…" : "Dismiss"}
            </ConfirmButton>
          </BulkBar>
        )}

        <div className="flex-1 min-h-0 overflow-auto p-4 md:p-6 space-y-5">
          {/* Autopilot status strip */}
          <div className="rounded-lg border bg-card px-4 py-2.5 flex flex-wrap items-center gap-3 shadow-sm">
            <span className="shrink-0 size-8 rounded-full flex items-center justify-center" style={{ backgroundColor: mode === "off" ? "var(--muted)" : "#7c3aed1f", color: mode === "off" ? undefined : "#7c3aed" }}>
              <Bot className="size-4" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium">{MODE_META[mode]?.label}</div>
              <div className="text-xs text-muted-foreground">{MODE_META[mode]?.blurb}</div>
              {autopilot.data?.hold && <div className="mt-0.5 text-xs font-medium text-amber-800 dark:text-amber-300">{approvalHoldLine("proposals", autopilot.data.hold)}</div>}
            </div>
            {owners.length > 0 && (
              <div className="shrink-0 flex items-center gap-1.5 text-[11px] text-muted-foreground"
                title="Default: the rep who owns the prospect's contact or lead, otherwise whoever asked (a workspace admin for the autopilot). Choosing a member makes them the owner of every new proposal, so its invite sends from their calendar. Existing proposals stay put; use Reassign all… for those.">
                <UserRound className="size-3.5" />
                <span>New proposals go to</span>
                <Select value={proposalOwnerId ? String(proposalOwnerId) : "rep"}
                  onValueChange={(v) => setProposalOwner.mutate({ userId: v === "rep" ? null : Number(v) })}>
                  <SelectTrigger className="h-7 w-auto min-w-[140px] gap-1 text-xs">
                    <SelectValue>{proposalOwnerId ? (proposalOwner?.name ?? "A former member (so each prospect's rep)") : "Each prospect's rep"}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="rep">Each prospect's rep (default)</SelectItem>
                    {owners.map((o) => (
                      <SelectItem key={o.userId} value={String(o.userId)}>{o.name} · {CALENDAR_NOTE[o.calendar]}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            {autopilot.data?.lastRunAt && (
              <div className="shrink-0 text-[11px] text-muted-foreground hidden sm:block">Last run {fmtDateTime(autopilot.data.lastRunAt)}</div>
            )}
          </div>

          {/* Self-serve booking link — prospects book straight onto your calendar */}
          {bookingUrl && (
            <div className="rounded-lg border bg-card px-4 py-2.5 flex flex-wrap items-center gap-x-3 gap-y-2 shadow-sm">
              <span className="shrink-0 size-8 rounded-full flex items-center justify-center" style={{ backgroundColor: `${accent}1f`, color: accent }}>
                <Link2 className="size-4" />
              </span>
              <div className="min-w-[180px] flex-1">
                <div className="text-sm font-medium">Your booking link</div>
                <div className="text-xs text-muted-foreground truncate">Share it — prospects self-book an open slot straight onto your calendar.</div>
              </div>
              <code className="shrink-0 hidden md:block text-[11px] bg-muted rounded px-2 py-1 max-w-[280px] truncate">{bookingUrl}</code>
              {/* Together, so a narrow screen puts them under the text instead of over it. */}
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="outline" size="sm" className="h-7 gap-1.5 shrink-0"
                  onClick={() => { navigator.clipboard?.writeText(bookingUrl); setCopied(true); setTimeout(() => setCopied(false), 1500); }}
                >
                  {copied ? <><Check className="size-3.5" /> Copied</> : <><Copy className="size-3.5" /> Copy</>}
                </Button>
                <Button variant="ghost" size="sm" className="h-7 gap-1.5 shrink-0" onClick={() => window.open(bookingUrl, "_blank")}>
                  <ExternalLink className="size-3.5" /> Preview
                </Button>
                <AvailabilityDialog link={bookingLink.data} />
              </div>
            </div>
          )}

          {/* Stats */}
          <div className="grid grid-cols-2 @3xl/page:grid-cols-5 gap-3">
            <StatCard label="Proposed" value={s.proposed} tone={s.proposed ? "ai" : undefined} />
            <StatCard label="Upcoming" value={s.upcoming} />
            <StatCard label="Booked" value={s.booked} tone={s.booked ? "good" : undefined} />
            <StatCard label="Completed" value={s.completed} />
            <StatCard label="No-shows" value={s.noShow} tone={s.noShow ? "danger" : undefined} />
          </div>

          {/* AI proposals to review */}
          {view === "proposals" && proposals.length === 0 && (
            <ListEmpty icon={Sparkles} title="No proposals to review" body="When the autopilot or Find meetings with AI proposes a meeting, it waits here for you to approve and send.">
              <Button size="sm" variant="outline" className="mt-3 gap-1.5" disabled={generate.isPending || finding} onClick={findMeetings}><Sparkles className="size-3.5" /> Find meetings with AI</Button>
            </ListEmpty>
          )}
          {view === "proposals" && proposals.length > 0 && (
            <section data-meeting-view="proposals">
              <div className="flex flex-wrap items-center justify-between mb-2 gap-2">
                <h2 className="text-sm font-semibold flex items-center gap-2">
                  <Checkbox aria-label="Select all proposals" className="size-4"
                    checked={chosen.length === proposals.length ? true : chosen.length > 0 ? "indeterminate" : false}
                    onCheckedChange={(v) => setPicked(v === true ? new Set(proposals.map((m) => m.id)) : new Set())} />
                  <Sparkles className="size-4" style={{ color: "#7c3aed" }} /> AI meeting proposals ({proposals.length})
                </h2>
                <ConfirmButton size="sm" variant="outline" destructive={false} className="h-7 gap-1.5" disabled={approveAllProposed.isPending || approveSend.isPending || ready === 0}
                  title={`Approve and send ${ready === proposals.length ? "all " : ""}${plural(ready, "proposal")}?`}
                  count={{ n: ready, one: "proposal" }}
                  consequence={{ kind: "sends", channel: "email", n: ready }}
                  description={"Each prospect is emailed their proposal now, with every offered time that is still free on the owner's calendar as a link. Nothing goes on the calendar until they confirm a time. Proposals whose times have all passed, are all booked or are all on a public holiday are skipped and kept for you to regenerate." + heldNote}
                  confirmLabel="Approve & send all" onConfirm={() => approveAllProposed.mutate()}>
                  <Send className="size-3.5" /> Approve & send all ({ready})
                </ConfirmButton>
                {/* At most one AI call each: the cost is said first (audit U5). */}
                <ConfirmButton size="sm" variant="outline" destructive={false} className="h-7 gap-1.5"
                  disabled={regenerateAllOutdated.isPending}
                  ariaLabel="Regenerate outdated proposals"
                  title="Regenerate outdated proposals?"
                  description="Fresh times for every proposal whose offered times have all passed, or that offers a time outside 9:00–16:00 in the workspace time zone or on a public holiday. The invite keeps its wording where the new times fit it, and is written again where they don't. Nothing is sent."
                  count={{ n: 10, one: "proposal", upTo: true }}
                  cost={{ kind: "ai", calls: 10, what: "at most, one per proposal" }}
                  confirmLabel="Regenerate" onConfirm={() => regenerateAllOutdated.mutate()}>
                  <Sparkles className="size-3.5" /> {regenerateAllOutdated.isPending ? "Regenerating…" : "Regenerate outdated"}
                </ConfirmButton>
                {regenPass ? (
                  <Button size="sm" variant="outline" className="h-7 gap-1.5" disabled={regenerateAll.isPending}
                    title="Carry on rewriting the proposals this pass has not reached yet. Sends nothing."
                    onClick={() => regenerateAll.mutate({ since: regenPass.since })}>
                    <Sparkles className="size-3.5" /> {regenerateAll.isPending ? "Rewriting…" : `Continue (${regenPass.remaining} to go)`}
                  </Button>
                ) : (
                  <ConfirmButton size="sm" variant="outline" destructive={false} className="h-7 gap-1.5" disabled={regenerateAll.isPending}
                    title={`Rewrite all ${proposals.length} proposal${proposals.length === 1 ? "" : "s"}?`}
                    count={{ n: proposals.length, one: "proposal" }}
                    cost={{ kind: "ai", calls: proposals.length, what: "over the whole pass, one per proposal, 10 a click" }}
                    description="Fresh times and a freshly written invite for every open proposal, using the current brand profile, including proposals you have edited. Nothing is sent. Runs 10 at a time; click Continue until none are left."
                    confirmLabel="Rewrite all" onConfirm={() => regenerateAll.mutate({})}>
                    <Sparkles className="size-3.5" /> {regenerateAll.isPending ? "Rewriting…" : "Regenerate all"}
                  </ConfirmButton>
                )}
                {owners.length > 1 && (
                  <Button size="sm" variant="outline" className="h-7 gap-1.5"
                    title="Move every open proposal to another member, so the invites send from that member's calendar. Sends nothing."
                    onClick={() => { setReassignTo(""); setReassignOpen(true); }}>
                    <UserRound className="size-3.5" /> Reassign all…
                  </Button>
                )}
              </div>
              <Dialog open={reassignOpen} onOpenChange={setReassignOpen}>
                <DialogContent className="sm:max-w-md">
                  <DialogHeader>
                    <DialogTitle>Reassign all open proposals</DialogTitle>
                    <DialogDescription>
                      Each invite sends from its owner's calendar, so the new owner needs a Microsoft 365 calendar connected in this workspace for Teams links. Nothing is sent now. Offered times stay as they are; regenerate to fit them around the new owner's calendar.
                    </DialogDescription>
                  </DialogHeader>
                  <div className="space-y-1.5">
                    <Label className="text-xs">Move to</Label>
                    <Select value={reassignTo} onValueChange={setReassignTo}>
                      <SelectTrigger className="h-9"><SelectValue placeholder="Choose a member" /></SelectTrigger>
                      <SelectContent>
                        {owners.map((o) => (
                          <SelectItem key={o.userId} value={String(o.userId)}>{o.name} · {CALENDAR_NOTE[o.calendar]}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <DialogFooter>
                    <Button variant="ghost" onClick={() => setReassignOpen(false)}>Cancel</Button>
                    {(() => {
                      const to = Number(reassignTo);
                      const moving = reassignTo ? proposals.filter((m) => m.ownerUserId !== to).length : 0;
                      return (
                        <Button disabled={!reassignTo || moving === 0 || reassign.isPending}
                          onClick={() => reassign.mutate({ toUserId: to })}>
                          {reassign.isPending ? "Moving…" : `Move ${moving} proposal${moving === 1 ? "" : "s"}`}
                        </Button>
                      );
                    })()}
                  </DialogFooter>
                </DialogContent>
              </Dialog>
              <div className="space-y-2">
                {proposals.map((m) => (
                  <ProposalCard key={m.id} m={m}
                    picked={picked.has(m.id)}
                    onPick={() => pick(m.id)}
                    onApprove={(anyway, note) => confirmAction({
                      title: `Send this proposal${m.contactName ? ` to ${m.contactName}` : ""}?`,
                      description: note,
                      consequence: { kind: "sends", channel: "email", n: 1 },
                      confirmLabel: anyway.length ? "Send anyway" : "Approve & send",
                      destructive: false,
                    }, () => approveSend.mutate({ id: m.id, ...(anyway.length ? { anyway } : {}) }))}
                    onDismiss={() => dismiss.mutate({ ids: [m.id] })}
                    onRegenerate={() => regenerate.mutate({ id: m.id })}
                    onEdit={(patch, saved) => updateProposal.mutate({ id: m.id, ...patch }, { onSuccess: saved })}
                    owners={owners}
                    onReassign={(toUserId) => reassign.mutate({ toUserId, ids: [m.id] })}
                    editPending={updateProposal.isPending}
                    pending={approveSend.isPending || regenerate.isPending || dismiss.isPending}
                    ContactLine={<ContactLine m={m} />}
                  />
                ))}
              </div>
            </section>
          )}

          {/* Upcoming */}
          {view === "upcoming" && (
          <section data-meeting-view="upcoming">
            <h2 className="text-sm font-semibold mb-2 flex items-center gap-2"><CalendarCheck className="size-4" style={{ color: accent }} /> Upcoming</h2>
            <div className="rounded-xl border bg-card overflow-hidden shadow-sm">
              {all.isLoading ? (
                <div className="p-3 space-y-2">{Array.from({ length: 3 }).map((_, i) => <div key={i} className="h-10 rounded bg-muted/50 animate-pulse" />)}</div>
              ) : all.error ? (
                <div className="text-center py-12 px-4">
                  <p className="text-sm text-muted-foreground">Couldn’t load meetings. {all.error.message}</p>
                  <Button variant="outline" size="sm" className="mt-3" onClick={() => all.refetch()}>Retry</Button>
                </div>
              ) : upcoming.length === 0 ? (
                <div className="text-center py-14 px-4">
                  <CalendarClock className="size-8 mx-auto text-muted-foreground opacity-50 mb-2" />
                  <div className="text-sm font-medium">No upcoming meetings</div>
                  <p className="text-xs text-muted-foreground mt-1 max-w-sm mx-auto">Let AI propose meetings with your best-fit prospects, or add one manually.</p>
                  <div className="flex items-center justify-center gap-2 mt-3">
                    <Button size="sm" variant="outline" className="gap-1.5" disabled={generate.isPending || finding} onClick={findMeetings}><Sparkles className="size-3.5" /> Find meetings with AI</Button>
                    <Button size="sm" className="gap-1.5" onClick={() => setNewOpen(true)}><Plus className="size-3.5" /> New meeting</Button>
                  </div>
                </div>
              ) : (
                upcoming.map((m) => (
                  <div key={m.id} className="flex flex-wrap sm:flex-nowrap items-center gap-x-3 gap-y-2 px-3 py-2.5 border-b border-border/60 last:border-0 hover:bg-muted/40">
                    <span className="shrink-0 size-8 rounded-full flex items-center justify-center" style={{ backgroundColor: `${accent}1f`, color: accent }}>
                      <CalendarCheck className="size-4" />
                    </span>
                    <div className="min-w-[12rem] flex-1">
                      <div className="text-sm font-medium flex flex-wrap sm:flex-nowrap items-center gap-x-1.5">
                        <span className="min-w-0 max-w-full truncate">{m.title}</span>
                        {m.inviteSent === false && <span title="No calendar connected — invite not sent" className="inline-flex items-center"><MailWarning className="size-3 text-amber-500" /></span>}
                        {m.status === "invited" && !m.scheduledAt && (
                          <span className="shrink-0 rounded px-1.5 py-0.5 text-[10px] bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300"
                            title="Their times were emailed. Nothing is on the calendar until they pick one; it then books itself and counts.">
                            Times sent: waiting for their pick
                          </span>
                        )}
                        {m.status === "invited" && !!m.scheduledAt && (
                          <span className="shrink-0 rounded px-1.5 py-0.5 text-[10px] bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300"
                            title="Not a booking yet: it counts once the prospect accepts the invite. Checked every 15 minutes, on the owner's calendar and in the emails that come in.">
                            {m.attendeeResponse === "tentative" ? "Tentative" : "Awaiting response"}
                          </span>
                        )}
                        {m.status === "scheduled" && m.attendeeResponse === "accepted" && (
                          <span className="shrink-0 rounded px-1.5 py-0.5 text-[10px] bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300">Accepted</span>
                        )}
                      </div>
                      <ContactLine m={m} />
                    </div>
                    {m.meetingUrl && <a href={m.meetingUrl} target="_blank" rel="noreferrer"><Button variant="outline" size="sm" className="h-7 gap-1"><Video className="size-3.5" /> Join</Button></a>}
                    <div className="shrink-0 text-[11px] sm:w-40 sm:text-right tabular-nums text-muted-foreground"
                      title={!m.scheduledAt && m.proposedTimes?.length ? `Offered: ${(m.proposedTimes ?? []).map((t) => fmtDateTime(t)).join(", ")}` : undefined}>
                      {m.scheduledAt ? fmtDateTime(m.scheduledAt) : m.proposedTimes?.length ? `${m.proposedTimes.length} time${m.proposedTimes.length === 1 ? "" : "s"} offered` : fmtDateTime(m.scheduledAt)}
                    </div>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild><Button aria-label="Meeting actions" variant="ghost" size="icon" className="size-7 shrink-0"><MoreHorizontal className="size-4" /></Button></DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-52">
                        {m.scheduledAt && <DropdownMenuItem onClick={() => complete.mutate({ id: m.id })}><Check className="size-3.5 mr-2" /> Mark completed</DropdownMenuItem>}
                        {m.scheduledAt && <DropdownMenuItem onClick={() => complete.mutate({ id: m.id, disposition: "no_show" })}>Mark no-show</DropdownMenuItem>}
                        {m.scheduledAt && <DropdownMenuItem onClick={() => setMoveFor(m)}><Clock className="size-3.5 mr-2" /> Move to another time</DropdownMenuItem>}
                        {m.scheduledAt && <DropdownMenuSeparator />}
                        <DropdownMenuItem
                          // Asks first (audit O28): one stray click used to cancel a real meeting.
                          onClick={() => confirmAction({
                            title: "Cancel this meeting?",
                            description: m.inviteSent
                              ? `The invite is removed from the calendar, which sends ${m.contactName || m.contactEmail || "the attendee"} a cancellation.`
                              : "It was never sent to a calendar, so only Velocity's record changes.",
                            confirmLabel: "Cancel meeting",
                            cancelLabel: "Keep it",
                          }, () => cancel.mutate({ id: m.id }))}
                          className="text-rose-600 dark:text-rose-400"
                        ><X className="size-3.5 mr-2" /> Cancel</DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                ))
              )}
            </div>
          </section>
          )}

          {/* Past */}
          {view === "past" && past.length === 0 && closeOut.length === 0 && noAnswer.length === 0 && (
            <ListEmpty icon={CalendarX} title="No past meetings yet" body="Meetings that were held, missed or cancelled are listed here, and invites nobody answered in time." />
          )}
          {/* They had agreed: until somebody says how it went, it counts as booked and never as held. */}
          {view === "past" && closeOut.length > 0 && (
            <section data-past-group="to-close">
              <h2 className="text-sm font-semibold mb-1 flex items-center gap-2"><CalendarCheck className="size-4" style={{ color: accent }} /> Did {closeOut.length === 1 ? "this meeting" : "these meetings"} take place? ({closeOut.length})</h2>
              <p className="text-xs text-muted-foreground mb-2">The agreed time has gone by. For someone who didn't come, Velocity adds a task to book them again.</p>
              <div className="rounded-xl border bg-card overflow-hidden shadow-sm">
                {closeOut.map((m) => (
                  <div key={m.id} className="flex flex-wrap sm:flex-nowrap items-center gap-x-3 gap-y-2 px-3 py-2 border-b border-border/60 last:border-0">
                    <div className="min-w-[12rem] flex-1"><div className="text-sm font-medium truncate">{m.title}</div><ContactLine m={m} /></div>
                    <div className="shrink-0 text-[11px] sm:w-32 sm:text-right tabular-nums text-muted-foreground">{fmtDateTime(m.scheduledAt)}</div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button size="sm" variant="outline" className="h-7 gap-1" disabled={complete.isPending} onClick={() => complete.mutate({ id: m.id })}><Check className="size-3.5" /> It took place</Button>
                      <Button size="sm" variant="outline" className="h-7" disabled={complete.isPending} onClick={() => complete.mutate({ id: m.id, disposition: "no_show" })}>They didn't come</Button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
          {view === "past" && past.length > 0 && (
            <section data-meeting-view="past">
              <h2 className="text-sm font-semibold mb-2 flex items-center gap-2 text-muted-foreground"><CalendarX className="size-4" /> Held, missed or cancelled</h2>
              <div className="rounded-xl border bg-card overflow-hidden shadow-sm opacity-80">
                {past.map((m) => (
                  <div key={m.id} className="flex flex-wrap sm:flex-nowrap items-center gap-x-3 gap-y-2 px-3 py-2 border-b border-border/60 last:border-0">
                    <div className="min-w-[12rem] flex-1"><div className="text-sm truncate">{m.title}</div><ContactLine m={m} /></div>
                    <span className={cn("shrink-0 rounded px-1.5 py-0.5 text-[10px] capitalize", m.status === "completed" ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300" : m.status === "no_show" ? "bg-rose-100 text-rose-700 dark:bg-rose-900/30 dark:text-rose-300" : "bg-secondary text-muted-foreground")}>{(m.disposition || (m.attendeeResponse === "declined" ? "declined" : m.status)).replace(/_/g, " ")}</span>
                    <div className="shrink-0 text-[11px] sm:w-32 sm:text-right tabular-nums text-muted-foreground">{fmtDateTime(m.scheduledAt)}</div>
                    {m.status !== "cancelled" && (
                      <Button variant="outline" size="sm" className="h-7 shrink-0" onClick={() => setMinutesFor({ id: m.id, title: m.title })}>
                        {m.hasMinutes ? "Minutes ✓" : "Minutes"}
                      </Button>
                    )}
                    {m.status === "completed" && !m.deal && (
                      <Button variant="outline" size="sm" className="h-7 shrink-0 gap-1" onClick={() => (m.convertFirst ? setConvertLead(m.relatedId!) : setDealFor(m))}>
                        <Plus className="size-3.5" /> Start a deal
                      </Button>
                    )}
                    {/* A wrong press can be put right. */}
                    {m.status !== "cancelled" && (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild><Button aria-label={`Change how ${m.title} went`} variant="ghost" size="icon" className="size-7 shrink-0"><MoreHorizontal className="size-4" /></Button></DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          {m.status === "no_show"
                            ? <DropdownMenuItem onClick={() => complete.mutate({ id: m.id })}>It took place after all</DropdownMenuItem>
                            : <DropdownMenuItem onClick={() => complete.mutate({ id: m.id, disposition: "no_show" })}>They didn't come</DropdownMenuItem>}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </div>
                ))}
              </div>
              {morePast && (
                <div className="pt-2 text-center">
                  <Button variant="outline" size="sm" className="h-7" data-past-more="" disabled={closed.isFetching} onClick={() => setPastLimit((n) => Math.min(n + PAST_STEP, PAST_MAX))}>
                    {closed.isFetching ? "Loading…" : `Show ${PAST_STEP} more`}
                  </Button>
                </div>
              )}
            </section>
          )}

          {/* Listed nowhere before 2026-12-31: neither upcoming, nor held, missed or cancelled. */}
          {view === "past" && noAnswer.length > 0 && (
            <section data-past-group="no-answer">
              <h2 className="text-sm font-semibold mb-1 flex items-center gap-2 text-muted-foreground"><MailWarning className="size-4" /> Invites without a yes ({noAnswer.length})</h2>
              <p className="text-xs text-muted-foreground mb-2">The time on the invite has gone by. Offering new times writes a proposal for you to review: nothing is sent until you approve it.</p>
              <div className="rounded-xl border bg-card overflow-hidden shadow-sm">
                {(allUnanswered ? noAnswer : noAnswer.slice(0, PAST_STEP)).map((m) => {
                  const answer = answerLabel(m);
                  const again = offeredAgain(m, meetings, now);
                  return (
                    <div key={m.id} className="flex flex-wrap sm:flex-nowrap items-center gap-x-3 gap-y-2 px-3 py-2 border-b border-border/60 last:border-0">
                      <div className="min-w-[12rem] flex-1"><div className="text-sm truncate">{m.title}</div><ContactLine m={m} /></div>
                      <span className={cn("shrink-0 rounded px-1.5 py-0.5 text-[10px]", answer === "Declined" ? "bg-rose-100 text-rose-700 dark:bg-rose-900/30 dark:text-rose-300" : answer === "Maybe" ? "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300" : "bg-secondary text-muted-foreground")}
                        title={m.answeredByEmail ? "What their calendar emailed back." : undefined}>{answer}</span>
                      <div className="shrink-0 text-[11px] sm:w-32 sm:text-right tabular-nums text-muted-foreground">{fmtDateTime(m.scheduledAt)}</div>
                      {again ? (
                        <Button variant="link" size="sm" className="h-7 shrink-0 px-0" onClick={() => setView(again.status === "proposed" ? "proposals" : "upcoming")}>
                          {again.status === "proposed" ? "New proposal waiting" : "New meeting under Upcoming"}
                        </Button>
                      ) : answer !== "Declined" && m.relatedType === "prospect" && m.relatedId ? (
                        <Button variant="outline" size="sm" className="h-7 shrink-0 gap-1" disabled={offerAgain.isPending}
                          onClick={() => offerAgain.mutate({ relatedId: m.relatedId!, relatedType: "prospect" })}>
                          <CalendarClock className="size-3.5" /> {offerAgain.isPending && offerAgain.variables?.relatedId === m.relatedId ? "Writing…" : "Offer new times"}
                        </Button>
                      ) : null}
                    </div>
                  );
                })}
              </div>
              {!allUnanswered && noAnswer.length > PAST_STEP && (
                <div className="pt-2 text-center"><Button variant="outline" size="sm" className="h-7" onClick={() => setAllUnanswered(true)}>Show all {noAnswer.length}</Button></div>
              )}
            </section>
          )}

          {/* Dismissed: who the autopilot leaves out because someone here said so. */}
          {view === "dismissed" && dismissedQ.isLoading && (
            <div className="rounded-xl border bg-card p-3 space-y-2">{Array.from({ length: 3 }).map((_, i) => <div key={i} className="h-10 rounded bg-muted/50 animate-pulse" />)}</div>
          )}
          {view === "dismissed" && dismissedQ.error && (
            <div className="rounded-xl border bg-card text-center py-12 px-4">
              <p className="text-sm text-muted-foreground">Couldn’t load dismissed proposals. {dismissedQ.error.message}</p>
              <Button variant="outline" size="sm" className="mt-3" onClick={() => dismissedQ.refetch()}>Retry</Button>
            </div>
          )}
          {view === "dismissed" && dismissedQ.data && dismissed.length === 0 && (
            <ListEmpty icon={X} title="No dismissed proposals" body="When you dismiss a proposal it is listed here, and the autopilot doesn't propose that person again. You can put it back at any time." />
          )}
          {view === "dismissed" && dismissed.length > 0 && (
            <section data-meeting-view="dismissed">
              <h2 className="text-sm font-semibold mb-1 flex items-center gap-2 text-muted-foreground"><X className="size-4" /> Dismissed ({dismissed.length})</h2>
              <p className="text-xs text-muted-foreground mb-2">The autopilot won't propose these people again. Nothing was sent to them.</p>
              <div className="rounded-xl border bg-card overflow-hidden shadow-sm">
                {dismissed.map((m) => (
                  <div key={m.id} className="flex items-center gap-3 px-3 py-2 border-b border-border/60 last:border-0">
                    <div className="min-w-0 flex-1"><div className="text-sm truncate">{m.title}</div><ContactLine m={m} /></div>
                    <Button variant="outline" size="sm" className="h-7 shrink-0 gap-1" disabled={restore.isPending}
                      title="Back to the proposals waiting for review. Sends nothing."
                      onClick={() => restore.mutate({ ids: [m.id] })}><Undo2 className="size-3.5" /> Put back</Button>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      </ListPage>

      <MinutesDialog meeting={minutesFor} onClose={() => setMinutesFor(null)} onSaved={() => invalidateMeetingReads(utils)} />
      <StartDealDialog meeting={dealFor} onClose={() => setDealFor(null)} />
      <MoveMeetingDialog meeting={moveFor} onClose={() => setMoveFor(null)} />
      <ConvertLeadDialog leadId={convertLead} dealToo onOpenChange={(o) => { if (!o) setConvertLead(null); }} onConverted={() => invalidateMeetingReads(utils)} />
      <NewMeetingDialog open={newOpen} onOpenChange={setNewOpen} onCreate={(v) => create.mutate(v)} pending={create.isPending} />
    </Shell>
  );
}

function ProposalCard({
  m, picked, onPick, onApprove, onDismiss, onRegenerate, onEdit, owners, onReassign, editPending, pending, ContactLine,
}: {
  m: Meeting;
  picked: boolean;
  onPick: () => void;
  /** `anyway`: what the person was told and set aside. The server refuses without it. */
  onApprove: (anyway: InviteOverride[], note?: string) => void;
  onDismiss: () => void;
  onRegenerate: () => void;
  onEdit: (patch: { title?: string; inviteMessage?: string; proposedTimes?: string[]; meetingUrl?: string }, saved: () => void) => void;
  owners: ProposalOwner[];
  onReassign: (toUserId: number) => void;
  editPending: boolean;
  pending: boolean;
  ContactLine: ReactNode;
}) {
  // Edit before approving (owner ask 2026-09-24). Times are edited in the
  // browser's own zone and saved as instants.
  const [editing, setEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState(m.title);
  const [draftMessage, setDraftMessage] = useState(m.inviteMessage ?? "");
  const [draftTimes, setDraftTimes] = useState<string[]>([]);
  const [draftLink, setDraftLink] = useState(m.meetingUrl ?? "");
  const held = { title: draftTitle, message: draftMessage, link: draftLink, times: draftTimes };
  const [opened, setOpened] = useState(held);
  useUnsavedChangesGuard(editing && typedIn(held, opened).length > 0, "The changes to this meeting aren't saved yet. Leave without saving them?");
  const startEdit = () => {
    // A time that has passed can't be saved again, so it isn't put in the box.
    const start = { title: m.title, message: m.inviteAsSent ?? m.inviteMessage ?? "", link: m.meetingUrl ?? "", times: ((m.proposedTimes ?? []) as string[]).filter((t) => !isPastTime(t)).map(toLocalInput) };
    setDraftTitle(start.title);
    setDraftMessage(start.message);
    setDraftLink(start.link);
    setDraftTimes(start.times);
    setOpened(start);
    setEditing(true);
  };
  const saveEdit = () => {
    const times = draftTimes.filter(Boolean).map((v) => new Date(v).toISOString());
    onEdit({
      title: draftTitle.trim() || undefined,
      inviteMessage: draftMessage.trim() || undefined,
      proposedTimes: times.length ? times : undefined,
      // "" clears an alternate link, so the invite goes back to a Teams link.
      meetingUrl: draftLink.trim(),
    }, () => setEditing(false)); // only once it is saved: a refusal used to close the box and lose the words
  };
  const owner = owners.find((o) => o.userId === m.ownerUserId);
  const noEmail = !m.contactEmail?.trim();
  const times = (m.proposedTimes ?? []) as string[];
  // A proposal has no expiry, so its times go stale in place. The server
  // refuses a past booking (sendMeetingInvite is the one path both this and
  // the autonomous scheduler use); this stops the UI OFFERING one, and stops
  // the default selection being a slot that cannot be sent.
  const future = times.filter((t) => !isPastTime(t));
  const expired = times.length > 0 && future.length === 0;
  // Found 2026-12-26: the card offered New Year's Day, a dead address and
  // someone who had already declined, and said nothing about any of them.
  const holidayOf = (t: string) => (m.holidayTimes ?? []).find((h) => h.time === t)?.name;
  const holidays = Array.from(new Set(future.map(holidayOf).filter((n): n is string => !!n)));
  const holidayOnly = future.length > 0 && future.every((t) => !!holidayOf(t));
  // Marked invalid, or not marked valid (owner, 2026-12-27): no invite goes to it.
  const unconfirmed = noEmail ? null : m.addressUnconfirmed ?? null;
  const badAddress = !noEmail && (!!m.addressInvalid || !!unconfirmed);
  const newAddress = !noEmail && m.writtenForEmail !== undefined && m.writtenForEmail?.trim().toLowerCase() !== m.contactEmail!.trim().toLowerCase();
  const declinedOn = m.declinedAt ? new Date(m.declinedAt).toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" }) : null;
  const approve = () => onApprove(
    [...(declinedOn ? ["declined_before" as const] : []), ...(holidayOnly ? ["public_holiday" as const] : [])],
    [
      declinedOn && `They declined a meeting on ${declinedOn}.`,
      holidayOnly ? `Every time it offers is on a public holiday (${holidays.join(", ")}).`
        : holidays.length ? `Times on ${holidays.join(" and ")} are left out.` : null,
    ].filter(Boolean).join(" ") || undefined,
  );
  // No event until accepted (2026-10-06): Approve emails every offered time
  // that is still free, and the prospect picks; there is no time to choose here.
  return (
    <div className="rounded-xl border bg-card p-3 shadow-sm" style={{ borderColor: "#7c3aed40" }}>
      {/* On a phone the buttons go under the text; beside it they covered it. */}
      <div className="flex flex-wrap md:flex-nowrap items-start gap-3">
        <Checkbox checked={picked} onCheckedChange={onPick} aria-label={`Select the proposal for ${m.contactName || m.title}`} className="size-4 mt-2 shrink-0" />
        <span className="shrink-0 size-8 rounded-full flex items-center justify-center mt-0.5" style={{ backgroundColor: "#7c3aed1f", color: "#7c3aed" }}>
          <CalendarClock className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium flex items-center gap-1.5">
            {m.title}
            {typeof m.aiConfidence === "number" && <span className="shrink-0 rounded px-1.5 py-0.5 text-[10px] bg-violet-100 text-violet-700 dark:bg-violet-900/30 dark:text-violet-300">{m.aiConfidence}% conf.</span>}
          </div>
          {ContactLine}
          {m.inviteMessage && <div className="text-xs text-muted-foreground mt-1.5 rounded-md bg-muted/50 px-2.5 py-1.5 italic">“{m.inviteAsSent ?? m.inviteMessage}”</div>}
          {m.inviteAsSent && <div className="text-[11px] text-muted-foreground mt-1">The text as it will be sent: it names only the times that can still be offered.</div>}
          {m.aiReasoning && <div className="text-[11px] text-muted-foreground mt-1">{m.aiReasoning}</div>}
          {times.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 mt-2">
              <span className="text-[11px] text-muted-foreground mr-0.5">Offers:</span>
              {times.map((t) => {
                const past = isPastTime(t);
                const holiday = past ? undefined : holidayOf(t);
                return (
                  <span key={t} title={past ? "This time has already passed" : holiday ? `${holiday}, a public holiday` : "Emailed as a link; they pick one"}
                    className={cn("rounded-full border px-2 py-0.5 text-[11px]", past && "opacity-40 line-through", holiday && "text-amber-700 dark:text-amber-500")}>
                    {fmtDateTime(t)}{holiday ? ` · ${holiday}` : ""}
                  </span>
                );
              })}
            </div>
          )}
          {expired && (
            // A disabled button with only a tooltip leaves the user guessing —
            // and on a proposal whose every time has passed, the needed action
            // is regeneration, not a different click.
            <div className="text-[11px] text-amber-700 dark:text-amber-500 mt-1.5">
              Every proposed time has passed. Regenerate this proposal to offer new times.
            </div>
          )}
          {holidayOnly && (
            <div className="text-[11px] text-amber-700 dark:text-amber-500 mt-1.5">
              Every offered time is on a public holiday. Regenerate this proposal for other days.
            </div>
          )}
          {declinedOn && (
            <div className="text-[11px] text-amber-700 dark:text-amber-500 mt-1.5">
              They declined a meeting on {declinedOn}. Approve &amp; send all leaves them out.
            </div>
          )}
          {badAddress && (
            <div className="text-[11px] text-amber-700 dark:text-amber-500 mt-1.5">
              {unconfirmed === "accept_all"
                ? <>{m.contactEmail} can't be confirmed: their mail server accepts every address, right or wrong. Invites go only to addresses marked valid, so find another one, or dismiss this proposal.</>
                : unconfirmed
                  ? <>{m.contactEmail} is not marked valid, and invites go only to valid addresses. A manager can check it with Verify on their page.</>
                  : <>{m.contactEmail} is marked as an address that doesn't work, so an invite can't be sent. Find a new one, or dismiss this proposal.</>}
            </div>
          )}
          {newAddress && (
            <div className="text-[11px] text-muted-foreground mt-1.5">
              Goes to {m.contactEmail}, the valid address now on their record.
            </div>
          )}
          {noEmail && (
            <div className="text-[11px] text-amber-700 dark:text-amber-500 mt-1.5">
              No email address for this prospect, so an invite can't be sent. Add one to the prospect, or dismiss this proposal.
            </div>
          )}
          <div className="text-[11px] text-muted-foreground mt-1.5 flex items-center gap-1 min-w-0">
            <Video className="size-3 shrink-0" />
            {m.meetingUrl
              ? <span className="truncate">Meeting link: <a href={m.meetingUrl} target="_blank" rel="noreferrer" className="underline">{m.meetingUrl}</a></span>
              : owner?.calendar === "no_teams"
                ? <span className="text-amber-700 dark:text-amber-500">No meeting link: {owner.name}'s calendar can't create Teams meetings. Add a link with Edit.</span>
                : <span>Microsoft Teams link added to the invite when it is sent</span>}
          </div>
          {owners.length > 0 && (
            <div className="text-[11px] text-muted-foreground mt-1 flex items-center gap-1.5 min-w-0 flex-wrap">
              <UserRound className="size-3 shrink-0" />
              <span>Sends from</span>
              <Select value={m.ownerUserId ? String(m.ownerUserId) : ""} onValueChange={(v) => onReassign(Number(v))}>
                <SelectTrigger className="h-6 w-auto gap-1 px-2 text-[11px]">
                  {/* The name only; the calendar note follows the picker. */}
                  <SelectValue placeholder="No owner">{owner?.name ?? (m.ownerUserId ? "A former member" : undefined)}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {owners.map((o) => (
                    <SelectItem key={o.userId} value={String(o.userId)}>{o.name} · {CALENDAR_NOTE[o.calendar]}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <span className={cn(owner?.calendar !== "teams" && "text-amber-700 dark:text-amber-500")}>
                {owner ? CALENDAR_NOTE[owner.calendar] : "no owner, so the invite can't send"}
              </span>
            </div>
          )}
          {editing && (
            <div className="mt-2 space-y-2 rounded-md border bg-muted/30 p-2.5">
              <div className="space-y-1">
                <Label className="text-[11px]">Title</Label>
                <Input aria-label="Title" value={draftTitle} onChange={(e) => setDraftTitle(e.target.value)} className="h-8 text-xs" />
              </div>
              <div className="space-y-1">
                <Label className="text-[11px]">Invite text</Label>
                <Textarea aria-label="Invite text" value={draftMessage} onChange={(e) => setDraftMessage(e.target.value)} rows={4} className="text-xs" />
                <div className="text-[11px] text-muted-foreground">Change or remove a time below and the times named here follow. Each offered time is also a button under the text.</div>
              </div>
              <div className="space-y-1">
                <Label className="text-[11px]">Meeting link (optional)</Label>
                <Input aria-label="Meeting link (optional)" value={draftLink} onChange={(e) => setDraftLink(e.target.value)} placeholder="https://zoom.us/j/… or any meeting link" className="h-8 text-xs" />
                <div className="text-[11px] text-muted-foreground">Leave blank to include a Microsoft Teams link automatically. A link here is used instead, and added to the invite text.</div>
              </div>
              <div className="space-y-1">
                <Label className="text-[11px]">Offered times (your local time)</Label>
                {draftTimes.map((v, i) => (
                  <div key={i} className="flex items-center gap-1.5">
                    <Input aria-label={`Offered time ${i + 1}`} type="datetime-local" value={v} className="h-8 w-[220px] text-xs"
                      onChange={(e) => setDraftTimes((prev) => prev.map((x, j) => (j === i ? e.target.value : x)))} />
                    <Button size="icon" variant="ghost" className="size-7 text-muted-foreground" title="Remove this time"
                      disabled={draftTimes.length <= 1}
                      onClick={() => setDraftTimes((prev) => prev.filter((_, j) => j !== i))}><X className="size-3.5" /></Button>
                  </div>
                ))}
                {draftTimes.length < 5 && (
                  <Button size="sm" variant="ghost" className="h-7 gap-1 text-[11px]"
                    onClick={() => setDraftTimes((prev) => [...prev, prev[prev.length - 1] ?? ""])}><Plus className="size-3.5" /> Add a time</Button>
                )}
              </div>
              <div className="flex items-center gap-1.5 pt-1">
                <Button size="sm" className="h-7" disabled={editPending || !draftTitle.trim() || !draftMessage.trim()} onClick={saveEdit}>Save changes</Button>
                <Button size="sm" variant="ghost" className="h-7" onClick={() => setEditing(false)}>Cancel</Button>
              </div>
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-1 shrink-0 w-full md:w-auto">
          <Button size="sm" variant="outline" className="h-7 gap-1" disabled={pending}
            title="Fresh times and a freshly written invite for this proposal"
            onClick={onRegenerate}><Sparkles className="size-3.5" /> Regenerate</Button>
          <Button size="sm" variant="outline" className="h-7" disabled={pending || editPending}
            title="Edit the title, invite text or offered times before approving"
            onClick={() => (editing ? setEditing(false) : startEdit())}>{editing ? "Close" : "Edit"}</Button>
          <Button size="sm" className="h-7 gap-1" disabled={pending || expired || noEmail || badAddress}
            title={noEmail ? "This prospect has no email address, so there is no one to send the invite to" : badAddress ? (unconfirmed ? "This address is not marked valid, and invites go only to valid ones" : "This address is marked as one that doesn't work") : expired ? "Every proposed time has passed — regenerate this proposal" : "Email them the offered times. Nothing goes on the calendar until they pick one."}
            onClick={approve}><Send className="size-3.5" /> Approve &amp; send</Button>
          <Button size="icon" variant="ghost" className="size-7 text-muted-foreground" title="Dismiss. The autopilot won't propose them again" aria-label="Dismiss" disabled={pending} onClick={onDismiss}><X className="size-4" /></Button>
        </div>
      </div>
    </div>
  );
}

function NewMeetingDialog({
  open, onOpenChange, onCreate, pending,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onCreate: (v: { title: string; contactName?: string; contactEmail?: string; company?: string; scheduledAt?: string; durationMin: number; inviteMessage?: string }) => void;
  pending: boolean;
}) {
  const [title, setTitle] = useState("");
  const [contactName, setContactName] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [company, setCompany] = useState("");
  const [when, setWhen] = useState("");
  const [duration, setDuration] = useState("30");

  const submit = () => {
    if (!title.trim()) return;
    onCreate({
      title: title.trim(),
      contactName: contactName.trim() || undefined,
      contactEmail: contactEmail.trim() || undefined,
      company: company.trim() || undefined,
      scheduledAt: when ? new Date(when).toISOString() : undefined,
      durationMin: Number(duration) || 30,
    });
    setTitle(""); setContactName(""); setContactEmail(""); setCompany(""); setWhen(""); setDuration("30");
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>New meeting</DialogTitle>
          <DialogDescription>Schedule a meeting. Leave the time blank to keep it as a proposal.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="m-title">Title</Label>
            <Input id="m-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Velocity intro call" autoFocus />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5"><Label htmlFor="m-name">Contact</Label><Input id="m-name" value={contactName} onChange={(e) => setContactName(e.target.value)} /></div>
            <div className="space-y-1.5"><Label htmlFor="m-company">Company</Label><Input id="m-company" value={company} onChange={(e) => setCompany(e.target.value)} /></div>
          </div>
          <div className="space-y-1.5"><Label htmlFor="m-email">Contact email</Label><Input id="m-email" type="email" value={contactEmail} onChange={(e) => setContactEmail(e.target.value)} placeholder="name@company.com" /></div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5"><Label htmlFor="m-when">When</Label><Input id="m-when" type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} /></div>
            <div className="space-y-1.5">
              <Label>Duration</Label>
              <Select value={duration} onValueChange={setDuration}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="15">15 min</SelectItem>
                  <SelectItem value="30">30 min</SelectItem>
                  <SelectItem value="45">45 min</SelectItem>
                  <SelectItem value="60">60 min</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={pending || !title.trim()} onClick={submit}>{pending ? "Creating…" : "Create meeting"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ─────────────────── booking-link availability editor ─────────────────── */

const COMMON_TIMEZONES = [
  "UTC",
  "America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles",
  "America/Phoenix", "America/Toronto", "America/Sao_Paulo",
  "Europe/London", "Europe/Paris", "Europe/Berlin", "Europe/Madrid", "Europe/Amsterdam",
  "Africa/Lagos", "Africa/Johannesburg",
  "Asia/Dubai", "Asia/Kolkata", "Asia/Singapore", "Asia/Tokyo", "Asia/Shanghai",
  "Australia/Sydney", "Pacific/Auckland",
];

const WEEKDAYS = [
  { n: 1, label: "Mon" }, { n: 2, label: "Tue" }, { n: 3, label: "Wed" },
  { n: 4, label: "Thu" }, { n: 5, label: "Fri" }, { n: 6, label: "Sat" }, { n: 0, label: "Sun" },
];

const fmtHour = (h: number) => `${((h + 11) % 12) + 1}:00 ${h < 12 ? "AM" : "PM"}`;

/**
 * Working-hours / timezone editor for the rep's booking link. The public page
 * only ever offers slots inside this window (server-enforced on book too).
 */
function AvailabilityDialog({ link }: { link: any }) {
  const utils = trpc.useUtils();
  const [open, setOpen] = useState(false);
  const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  // No zone saved means the link offers UTC hours; suggest the rep's own instead of UTC.
  const [tz, setTz] = useState<string>(link?.timezone ?? browserTz ?? "UTC");
  const noZoneSaved = !link?.timezone;
  const [startHour, setStartHour] = useState<number>(link?.startHour ?? 9);
  const [endHour, setEndHour] = useState<number>(link?.endHour ?? 17);
  const [days, setDays] = useState<number[]>(
    String(link?.workDays ?? "1,2,3,4,5").split(",").map(Number).filter((n) => Number.isInteger(n)),
  );
  const [skipHolidays, setSkipHolidays] = useState<boolean>(link?.skipHolidays ?? true);
  const save = trpc.bookingLinks.update.useMutation({
    onSuccess: () => { toast.success("Availability updated"); utils.bookingLinks.mine.invalidate(); setOpen(false); },
    onError: (e) => toast.error(e.message),
  });
  const tzOptions = [...new Set([tz, browserTz, ...COMMON_TIMEZONES])];
  const toggleDay = (n: number) =>
    setDays((prev) => (prev.includes(n) ? prev.filter((d) => d !== n) : [...prev, n]));

  // Opens on what is saved: a change left by Cancel is not shown as if it were kept.
  const show = () => {
    setTz(link?.timezone ?? browserTz ?? "UTC");
    setStartHour(link?.startHour ?? 9);
    setEndHour(link?.endHour ?? 17);
    setDays(String(link?.workDays ?? "1,2,3,4,5").split(",").map(Number).filter((n) => Number.isInteger(n)));
    setSkipHolidays(link?.skipHolidays ?? true);
    setOpen(true);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button variant="outline" size="sm" className="h-7 gap-1.5 shrink-0" onClick={show}>
        <Clock className="size-3.5" /> Availability
      </Button>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Booking availability</DialogTitle>
          <DialogDescription>
            Visitors only see open slots inside this window (shown to them in their own local time).
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label>Timezone</Label>
            <Select value={tz} onValueChange={setTz}>
              <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
              <SelectContent className="max-h-64">
                {tzOptions.map((t) => (
                  <SelectItem key={t} value={t}>{t.replace(/_/g, " ")}{t === browserTz ? " (your timezone)" : ""}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {noZoneSaved && <p className="text-xs text-amber-700 dark:text-amber-400" data-booking-no-zone="">No time zone is saved yet, so your link offers times in UTC. Check the zone above and save.</p>}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>From</Label>
              <Select value={String(startHour)} onValueChange={(v) => setStartHour(Number(v))}>
                <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                <SelectContent className="max-h-64">
                  {Array.from({ length: 24 }, (_, h) => (
                    <SelectItem key={h} value={String(h)}>{fmtHour(h)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>To</Label>
              <Select value={String(endHour)} onValueChange={(v) => setEndHour(Number(v))}>
                <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                <SelectContent className="max-h-64">
                  {Array.from({ length: 24 }, (_, i) => i + 1).map((h) => (
                    <SelectItem key={h} value={String(h)}>{h === 24 ? "12:00 AM (midnight)" : fmtHour(h)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label>Bookable days</Label>
            <div className="flex flex-wrap gap-1.5">
              {WEEKDAYS.map((d) => (
                <button
                  key={d.n}
                  type="button"
                  onClick={() => toggleDay(d.n)}
                  className={cn(
                    "rounded-md border px-2.5 py-1 text-xs transition-colors",
                    days.includes(d.n) ? "bg-primary text-primary-foreground border-primary" : "hover:bg-muted text-muted-foreground",
                  )}
                >
                  {d.label}
                </button>
              ))}
            </div>
          </div>
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <Label htmlFor="booking-skip-holidays">Block public holidays</Label>
              <p id="booking-skip-holidays-note" className="text-xs text-muted-foreground">{bookingHolidayNote(skipHolidays, tz)}</p>
            </div>
            <Switch id="booking-skip-holidays" aria-describedby="booking-skip-holidays-note" checked={skipHolidays} onCheckedChange={setSkipHolidays} />
          </div>
          {startHour >= endHour && <p className="text-xs text-rose-600 dark:text-rose-400">Working hours must end after they start.</p>}
          {days.length === 0 && <p className="text-xs text-rose-600 dark:text-rose-400">Pick at least one bookable day.</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
          <Button
            disabled={save.isPending || startHour >= endHour || days.length === 0}
            onClick={() => save.mutate({ timezone: tz, startHour, endHour, workDays: days, skipHolidays })}
          >
            {save.isPending ? "Saving…" : "Save availability"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
