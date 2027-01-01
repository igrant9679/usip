/**
 * AttentionPanel — "what needs me?", answered once, acted on in place.
 *
 * Renders attention.summary (the one server-side aggregator over every
 * human-in-the-loop queue). The design promise: when this panel says all
 * clear, there is genuinely nothing waiting anywhere in the product — and
 * when something IS waiting, you can act from here (approve a meeting) or
 * land one click away on the exact queue.
 *
 * The number and the cards are what came in during the last 30 days. What has
 * waited longer is named on one line under them, and so are paused campaigns,
 * which somebody chose to pause (@shared/attentionQueues, 2026-12-31).
 *
 * Mounted on the Home page; `compact` gives the ARE hub a one-line strip.
 */
import { Link } from "wouter";
import { trpc } from "@/lib/trpc";
import { invalidateMeetingReads } from "@/lib/entityCache";
import { meetingRefusalText } from "@shared/meetingInviteRefusal";
import { ATTENTION_QUEUES, attentionLabel, type AttentionQueueKey } from "@shared/attentionQueues";
import { confirmAction, fmtDate } from "@/components/usip/Common";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  CheckCircle2, Sparkles, CalendarCheck, CalendarDays, CalendarClock, MessageSquare, Bot,
  ListChecks, PauseCircle, Loader2, ChevronRight,
} from "lucide-react";
import { Fragment } from "react";

function Digest({ d }: { d: { emailsSent: number; prospectsDiscovered: number; repliesReceived: number; meetingsBooked: number } }) {
  const parts = [
    `${d.emailsSent} email${d.emailsSent === 1 ? "" : "s"} sent`,
    `${d.prospectsDiscovered} prospect${d.prospectsDiscovered === 1 ? "" : "s"} discovered`,
    `${d.repliesReceived} repl${d.repliesReceived === 1 ? "y" : "ies"} received`,
    `${d.meetingsBooked} meeting${d.meetingsBooked === 1 ? "" : "s"} booked`,
  ];
  return (
    <p className="text-xs text-muted-foreground">
      <span className="font-medium text-foreground/80">Last 24h:</span> {parts.join(" · ")}
    </p>
  );
}

function QueueCard({
  icon, tint, title, count, cta, href, children,
}: {
  icon: React.ReactNode; tint: string; title: string;
  /** Left out for a card that is a state rather than a queue of items. */
  count?: number;
  cta: string; href: string; children?: React.ReactNode;
}) {
  return (
    <div className="rounded-xl border bg-card p-3.5 space-y-2.5 min-w-0">
      <div className="flex items-center gap-2">
        <span className="size-7 rounded-lg flex items-center justify-center shrink-0" style={{ backgroundColor: `${tint}1f`, color: tint }}>
          {icon}
        </span>
        <span className="text-sm font-semibold text-foreground">{title}</span>
        {count !== undefined && <span className="ml-auto text-lg font-bold tabular-nums" style={{ color: `color-mix(in srgb, ${tint} 55%, var(--foreground))` }}>{count}</span>}
      </div>
      {children}
      <Link href={href} className="inline-flex items-center gap-1 text-xs font-medium hover:underline" style={{ color: `color-mix(in srgb, ${tint} 55%, var(--foreground))` }}>
        {cta} <ChevronRight className="size-3" />
      </Link>
    </div>
  );
}

/** The three campaigns with the most new people waiting. */
const freshest = (byCampaign: { campaignId: number; name: string; fresh: number }[]) =>
  byCampaign.filter((c) => c.fresh > 0).sort((a, b) => b.fresh - a.fresh).slice(0, 3);

/** What has waited longer, and what is paused: one line each, so neither buries what is new. */
function Quieter({ older, paused }: {
  older: { days: number; count: number; queues: { key: AttentionQueueKey; count: number }[] };
  paused: { id: number; name: string }[];
}) {
  if (older.count === 0 && paused.length === 0) return null;
  const link = "text-foreground/90 underline decoration-foreground/30 underline-offset-2 hover:decoration-current";
  return (
    <div className="space-y-1 rounded-xl border bg-card px-3.5 py-2.5 text-xs leading-5 text-muted-foreground">
      {older.count > 0 && (
        <p>
          <span className="font-medium text-foreground/80">Waiting more than {older.days} days:</span>{" "}
          {older.queues.map((q, i) => (
            <Fragment key={q.key}>
              {i > 0 && " · "}
              <Link href={ATTENTION_QUEUES[q.key].href} className={`${link} whitespace-nowrap`}>{attentionLabel(q.key, q.count)}</Link>
            </Fragment>
          ))}
        </p>
      )}
      {paused.length > 0 && (
        <p>
          <span className="font-medium text-foreground/80">Paused campaigns:</span>{" "}
          {paused.slice(0, 3).map((c, i) => (
            <Fragment key={c.id}>
              {i > 0 && " · "}
              <Link href={`/are/campaigns/${c.id}`} className={link}>{c.name}</Link>
            </Fragment>
          ))}
          {paused.length > 3 && <>{" · "}<Link href="/are/campaigns" className={link}>{paused.length - 3} more</Link></>}
        </p>
      )}
    </div>
  );
}

export function AttentionPanel() {
  const utils = trpc.useUtils();
  const q = trpc.attention.summary.useQuery(undefined, { refetchInterval: 60_000 });
  const approveMeeting = trpc.meetings.approveAndSend.useMutation({
    onSuccess: (r) => {
      // It said "invite sent" whatever came back, a refusal included.
      if (r.sent) toast.success("Meeting approved, and the times were emailed");
      else toast.error(meetingRefusalText(r.reason));
      invalidateMeetingReads(utils);
    },
    onError: (e) => toast.error(e.message),
  });

  const s = q.data;
  if (!s && q.error) {
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-xl border bg-card p-4 text-sm text-muted-foreground">
        Couldn’t check what needs you.
        <Button size="sm" variant="outline" className="h-7" onClick={() => q.refetch()}>Try again</Button>
      </div>
    );
  }
  if (!s) {
    return (
      <div className="rounded-xl border bg-card p-4 flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" /> Checking what needs you…
      </div>
    );
  }

  if (s.totalNeedingYou === 0) {
    return (
      <div className="space-y-3">
        <div className="rounded-xl border border-emerald-300/50 bg-emerald-50 dark:bg-emerald-950/20 p-4 space-y-1.5">
          <div className="flex items-center gap-2 text-sm font-semibold text-emerald-800 dark:text-emerald-300">
            <CheckCircle2 className="size-4.5" /> {s.older.count > 0 ? "Nothing new needs you right now." : "All clear — nothing needs you right now."}
          </div>
          <Digest d={s.digest24h} />
        </div>
        <Quieter older={s.older} paused={s.pausedCampaigns} />
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="text-sm font-semibold text-foreground">
          Needs your attention
          <span className="ml-2 inline-flex items-center justify-center min-w-5 h-5 px-1.5 rounded-full bg-amber-500/15 text-amber-800 dark:text-amber-300 text-xs font-bold tabular-nums">
            {s.totalNeedingYou}
          </span>
        </h2>
        <Digest d={s.digest24h} />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 @5xl/page:grid-cols-3 gap-3">
        {s.aiDrafts.fresh > 0 && (
          <QueueCard icon={<Sparkles className="size-4" />} tint="#9333EA" title="AI drafts to review"
            count={s.aiDrafts.fresh} cta="Review queue" href="/v2/emails?status=awaiting&source=ai_draft">
            <ul className="space-y-1">
              {s.aiDrafts.items.slice(0, 3).map((d) => (
                <li key={d.id} className="text-xs text-muted-foreground truncate">
                  <span className="text-foreground/90">{d.subject || "(no subject)"}</span>
                  {d.toEmail ? <span> → {d.toEmail}</span> : null}
                </li>
              ))}
            </ul>
          </QueueCard>
        )}

        {s.meetingsToClose.fresh > 0 && (
          <QueueCard icon={<CalendarCheck className="size-4" />} tint="#10B981" title={s.meetingsToClose.fresh === 1 ? "Did this meeting take place?" : "Did these meetings take place?"}
            count={s.meetingsToClose.fresh} cta="Say how it went" href="/v2/meetings?view=past">
            <ul className="space-y-1">
              {s.meetingsToClose.items.map((m) => (
                <li key={m.id} className="text-xs text-muted-foreground truncate">
                  <span className="text-foreground/90">{m.title}</span>{m.scheduledAt ? <span> · {fmtDate(m.scheduledAt)}</span> : null}
                </li>
              ))}
            </ul>
          </QueueCard>
        )}

        {s.proposedMeetings.fresh > 0 && (
          <QueueCard icon={<CalendarDays className="size-4" />} tint="#10B981" title="Meetings to approve"
            count={s.proposedMeetings.fresh} cta="All meetings" href="/v2/meetings">
            <ul className="space-y-1.5">
              {s.proposedMeetings.items.map((m) => (
                <li key={m.id} className="flex items-center gap-2 min-w-0">
                  <span className="text-xs text-foreground/90 truncate flex-1">
                    {m.title}{m.contactName ? ` — ${m.contactName}` : ""}
                  </span>
                  <Button
                    size="sm" variant="outline" className="h-6 px-2 text-[10px] shrink-0"
                    disabled={approveMeeting.isPending}
                    // A meeting proposal goes to a prospect: asked first (audit U5, X1.8).
                    onClick={() => confirmAction({
                      title: `Send this meeting proposal${m.contactName ? ` to ${m.contactName}` : ""}?`,
                      consequence: { kind: "sends", channel: "email", n: 1 },
                      confirmLabel: "Approve & send",
                      destructive: false,
                    }, () => approveMeeting.mutate({ id: m.id }))}
                  >
                    {approveMeeting.isPending ? <Loader2 className="size-3 animate-spin" /> : "Approve & send"}
                  </Button>
                </li>
              ))}
            </ul>
          </QueueCard>
        )}

        {s.unhandledReplies.fresh > 0 && (
          <QueueCard icon={<MessageSquare className="size-4" />} tint="#8B5CF6" title="Replies to answer"
            count={s.unhandledReplies.fresh} cta="Open replies" href="/v2/inbox">
            <ul className="space-y-1">
              {s.unhandledReplies.items.slice(0, 3).map((r, i) => (
                <li key={i} className="text-xs text-muted-foreground truncate">
                  <span className="text-foreground/90">{r.fromEmail}</span>
                  {r.subject ? <span> — {r.subject}</span> : null}
                </li>
              ))}
            </ul>
          </QueueCard>
        )}

        {s.awayNotes.fresh > 0 && (
          <QueueCard icon={<CalendarClock className="size-4" />} tint="#64748B" title="Away notes"
            count={s.awayNotes.fresh} cta="Open away notes" href="/v2/inbox?filter=out_of_office">
            <p className="text-xs text-muted-foreground">Automatic replies. One press in Inbox resumes these people when they're back.</p>
          </QueueCard>
        )}

        {s.areApprovals.fresh > 0 && (
          <QueueCard icon={<Bot className="size-4" />} tint="#7C3AED" title="Prospects to approve"
            count={s.areApprovals.fresh} cta="Approve" href="/are/approvals">
            <ul className="space-y-1">
              {freshest(s.areApprovals.byCampaign).map((c) => (
                <li key={c.campaignId} className="text-xs text-muted-foreground truncate">
                  <Link href={`/are/campaigns/${c.campaignId}`} className="hover:underline text-foreground/90">
                    {c.fresh} in {c.name}
                  </Link>
                </li>
              ))}
            </ul>
          </QueueCard>
        )}

        {s.draftTasks.fresh > 0 && (
          <QueueCard icon={<ListChecks className="size-4" />} tint="#F59E0B" title="AI-drafted tasks"
            count={s.draftTasks.fresh} cta="Review tasks" href="/v2/tasks" />
        )}

        {/* The four queues the aggregator used to omit (audit 2026-09-02). */}
        {s.sequenceDrafts.fresh > 0 && (
          <QueueCard icon={<ListChecks className="size-4" />} tint="#0EA5E9" title="Sequence drafts to review"
            count={s.sequenceDrafts.fresh} cta="Review drafts" href="/v2/emails?status=awaiting&source=sequence" />
        )}
        {s.crmDrafts.fresh > 0 && (
          <QueueCard icon={<ListChecks className="size-4" />} tint="#6366F1" title="CRM drafts to review"
            count={s.crmDrafts.fresh} cta="Review drafts" href="/v2/emails?status=awaiting&source=crm" />
        )}
        {s.socialReplies.fresh > 0 && (
          <QueueCard icon={<ListChecks className="size-4" />} tint="#0A66C2" title="LinkedIn & social replies"
            count={s.socialReplies.fresh} cta="Open social replies" href="/v2/inbox?tab=social" />
        )}
        {s.optimizationRecs.fresh > 0 && (
          <QueueCard icon={<ListChecks className="size-4" />} tint="#10B981" title="Optimisation recommendations"
            count={s.optimizationRecs.fresh} cta="Review" href="/v2/analytics/campaign-results" />
        )}
        {s.chatFollowUps.fresh > 0 && (
          <QueueCard icon={<ListChecks className="size-4" />} tint="#14B8A6" title="Chat follow-ups to approve"
            count={s.chatFollowUps.fresh} cta="Open tasks" href="/v2/tasks" />
        )}
        {s.campaignProposals.fresh > 0 && (
          <QueueCard icon={<ListChecks className="size-4" />} tint="#7C3AED" title="New campaigns the engine proposes"
            count={s.campaignProposals.fresh} cta="Review proposals" href="/are" />
        )}
        {s.routingSuggestions.fresh > 0 && (
          <QueueCard icon={<ListChecks className="size-4" />} tint="#7C3AED" title="People the engine wants to put in a campaign"
            count={s.routingSuggestions.fresh} cta="Review picks" href="/are">
            <ul className="space-y-1">
              {freshest(s.routingSuggestions.byCampaign).map((c) => (
                <li key={c.campaignId} className="text-xs text-muted-foreground truncate">
                  <Link href={`/are/campaigns/${c.campaignId}`} className="hover:underline text-foreground/90">{c.name}</Link>
                  <span> — {c.fresh} suggested</span>
                </li>
              ))}
            </ul>
          </QueueCard>
        )}

        {/* The plan's monthly prospect data is used up (owner 2026-11-25): shared databases are skipped until it resets. */}
        {s.prospectDataUsedUp && (
          <QueueCard icon={<PauseCircle className="size-4" />} tint="#D97706" title="Prospect data used up this month"
            cta="See data sources" href="/v2/settings/data-sources">
            <p className="text-xs text-muted-foreground">
              {s.prospectDataUsedUp.message} Campaigns keep working with the people already found.
            </p>
          </QueueCard>
        )}
      </div>
      <Quieter older={s.older} paused={s.pausedCampaigns} />
    </div>
  );
}
