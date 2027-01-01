/**
 * AnalyticsV2 — the Automation → "Analytics" surface (/v2/analytics).
 *
 * The observability layer for the autonomous pipeline: the five-band revenue
 * funnel, plus pipeline/revenue and outreach performance. Read-only; pure-CSS
 * bars, no chart dependency.
 *
 * 🔴 2026-09-20: the funnel is no longer assembled here. Its five bands used to
 * come from five unrelated procs — every email the workspace had ever
 * transmitted, reply ROWS, live-only meetings, a 90-day win count — stacked
 * with "% conversion" chevrons between them, so band 2 routinely exceeded band
 * 1 and the chevron printed over 100%. One proc
 * (are.metrics.revenueFunnel) now answers all five from one population, and
 * the page's job is to render it and SAY what that population is. The rule
 * that keeps it fixed: nothing on this page may draw a conversion chevron
 * between two numbers it did not get from the same query.
 */
import { accentText, accentFill } from "@/lib/accentFill";
import { Suspense, useMemo } from "react";
import { lazyChunk } from "@/lib/lazyChunk";
import { EmptyNote, Shell, StatCard, useAccentColor } from "@/components/usip/Shell";

/** The figures that have a colour of their own: wins and meetings, and AI work. */
const GOOD = "#059669";
const AI = "#7c3aed";
import { ListPageHeader } from "@/components/usip/ListKit";
import { trpc } from "@/lib/trpc";
import { formatAmount } from "@shared/money";
import { cn } from "@/lib/utils";
import {
  BarChart3, TrendingUp, Users, Mail, MessageSquare, CalendarCheck, Trophy, ArrowDown, Share2,
} from "lucide-react";
import { FailedLoadsBanner } from "@/components/usip/QueryState";
import { socialFunnelSteps, socialStepNote } from "@/lib/socialFunnel";
import { useStageLabel } from "@/lib/stageLabels";

/** The Email section (was the Email tab, 2026-12-07): its chart library loads with it, after the funnel. */
const EmailSection = lazyChunk(() => import("@/pages/usip/EmailAnalytics"));

/**
 * `email_log.source` values that are OUTREACH. The rest — proposal,
 * transactional, test, other (server/services/email/logSend.ts) — is mail the
 * workspace sends for other reasons, and counting it as outreach is why the
 * "Sent" card and the funnel's Contacted band disagreed by a factor of two
 * with nothing on screen to explain the gap.
 */
const OUTREACH_LOG_SOURCES = ["campaign", "sequence", "crm", "ai_draft", "mailbox"];

/**
 * Icon and colour per funnel band. Presentation only — the server owns the
 * labels, the order and the units, so a renamed stage cannot leave the page
 * and the help tour describing different funnels.
 */
const FUNNEL_LOOK: Record<string, { icon: typeof Mail; color: string }> = {
  sourced: { icon: Users, color: "#3B82F6" },
  contacted: { icon: Mail, color: "#8B5CF6" },
  replied: { icon: MessageSquare, color: "#6366F1" },
  meetings: { icon: CalendarCheck, color: "#059669" },
  closed: { icon: Trophy, color: "#d97706" },
};

// The shared compact format (R98).
function money(v: number | string | null | undefined): string {
  return formatAmount(v, { compact: true });
}

export default function AnalyticsV2() {
  const stageLabel = useStageLabel();
  const accent = useAccentColor();

  const dash = trpc.opportunities.dashboardStats.useQuery(undefined as any, { retry: false });
  const stageFunnel = trpc.opportunities.stageFunnel.useQuery(undefined as any, { retry: false });
  const winLoss = trpc.opportunities.winLoss.useQuery(undefined as any, { retry: false });
  const topReps = trpc.opportunities.topReps.useQuery(undefined as any, { retry: false });
  const seqPerf = trpc.sequences.getPerformanceAnalytics.useQuery({} as any, { retry: false });
  // The Tasks page's scope (audit 2026-10-20, R72): a rep's own, a manager's everyone's.
  const taskStats = trpc.tasks.stats.useQuery({ mine: true });
  const meetStats = trpc.meetings.stats.useQuery();
  const convStats = trpc.conversations.stats.useQuery();
  const socialFunnel = trpc.unipile.socialFunnelStats.useQuery(undefined as any, { retry: false });

  // The whole funnel, from one query over one population. campaignId null =
  // every campaign, which is what the band labels say out loud below.
  const revFunnel = trpc.are.metrics.revenueFunnel.useQuery({ campaignId: null }, { retry: false });

  // Outreach performance reads the SITEWIDE send log (emailActivity.stats,
  // email_log 0163) — ARE campaign dispatch, sequences and mailbox sends in
  // one number, which is why it is a CARD and not a funnel band: it counts
  // messages the workspace transmitted, not people the engine reached.
  // It used to sum sequences.getPerformanceAnalytics only, a
  // product this workspace doesn't use, so the flagship analytics page said
  // "Outreach sent: 0" while the ARE campaigns had delivered hundreds
  // (owner report 2026-08-26). `enrolled` stays sequences-scoped — it is a
  // sequences concept and is labeled as such.
  // status:"sent" so bySource counts the SAME rows the `sent` total does —
  // "all" folds in unsent drafts, queued steps and inbound, and a subset that
  // is not a subset is how you get a sub-line bigger than its own headline.
  const emailStats = trpc.emailActivity.stats.useQuery({ status: "sent" }, { retry: false });
  const outreach = useMemo(() => {
    const es = (emailStats.data as any) ?? {};
    const rows = (seqPerf.data as any[]) ?? [];
    const enrolled = rows.reduce((s, r) => s + Number(r.totalEnrolled ?? 0), 0);
    const bySource = (es.bySource as Array<{ source: string; count: number }> | undefined) ?? [];
    return {
      sent: Number(es.sent ?? 0),
      openRate: Number(es.openRate ?? 0),
      clickRate: Number(es.clickRate ?? 0),
      enrolled,
      outreachSent: bySource
        .filter((r) => OUTREACH_LOG_SOURCES.indexOf(String(r.source)) >= 0)
        .reduce((s, r) => s + Number(r.count ?? 0), 0),
    };
  }, [emailStats.data, seqPerf.data]);

  const conv = convStats.data ?? { total: 0, willingToMeet: 0, meetingsProposed: 0 } as any;
  const meet = meetStats.data ?? { booked: 0, completed: 0, upcoming: 0 } as any;
  const wl = (winLoss.data as any) ?? { won: 0, lost: 0, wonValue: 0, lostValue: 0 };
  const d = (dash.data as any) ?? {};

  const funnelStages = revFunnel.data?.stages ?? [];
  const funnelMax = Math.max(1, ...funnelStages.map((f) => f.value));
  // Every meeting the workspace holds, from any source — the funnel band beside
  // it counts only engine-sourced people, so the two are labelled apart rather
  // than reconciled into one misleading number.
  const wsMeetings = revFunnel.data?.reconciliation.workspaceMeetingsBooked ?? (meet.booked ?? 0);

  // LinkedIn / Social channel funnel: invite → accept → opener → reply → interested → meeting.
  // The bands and which of them may carry a rate are in lib/socialFunnel: a
  // rate between bands that count different things ran past 100% (G57).
  const SOCIAL_LOOK: Record<string, { icon: typeof Mail; color: string }> = {
    invited: { icon: Share2, color: "#0A66C2" },
    accepted: { icon: Users, color: "#3B82F6" },
    openers: { icon: MessageSquare, color: "#8B5CF6" },
    replies: { icon: MessageSquare, color: "#6366F1" },
    interested: { icon: Users, color: "#a855f7" },
    meetings: { icon: CalendarCheck, color: "#059669" },
  };
  const socialSteps = socialFunnelSteps(socialFunnel.data ?? {}).map((st) => ({ ...st, ...SOCIAL_LOOK[st.key] }));
  const socialMax = Math.max(1, ...socialSteps.map((f) => f.value));
  const socialActive = socialSteps.some((s) => s.value > 0);

  const stages = (stageFunnel.data as any[]) ?? [];
  const stageMax = Math.max(1, ...stages.map((s) => Number(s.value ?? 0)));
  const reps = (topReps.data as any[]) ?? [];


  return (
    <Shell title="Analytics">
      <div data-tour-id="analytics-overview" className="flex flex-col h-full min-h-0">
        <ListPageHeader icon={BarChart3} title="Analytics" accent={accent} purpose="How the autonomous pipeline is performing" />

        <div className="flex-1 min-h-0 overflow-auto p-4 md:p-6 space-y-6" tabIndex={0} role="region" aria-label="Analytics">
          <FailedLoadsBanner />
          {/* Headline stats */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <StatCard size="sm" label="Pipeline value" value={money(d.pipelineValue)} hint={`${d.openOppsCount ?? 0} open deals`} />
            <StatCard size="sm" label="Closed-won (mo)" value={d.closedWonCount ?? 0} hint={money(d.totalWonValue) + " total"} color={GOOD} />
            <StatCard size="sm" label="Meetings booked" value={wsMeetings} hint={`${meet.upcoming ?? 0} upcoming · every source`} color={GOOD} />
            <StatCard size="sm" label="AI-interested replies" value={conv.willingToMeet ?? 0} hint={`of ${conv.total ?? 0} replies`} color={AI} />
          </div>

          {/* Autonomous funnel */}
          <section>
            <h2 className="text-sm font-semibold mb-1 flex items-center gap-2"><TrendingUp className="size-4" style={{ color: accent }} /> Autonomous booking funnel</h2>
            {/* The scope, on the page, always. Five bands with no stated
                population is how four of them ended up measuring different
                people in different windows without anyone noticing. */}
            <div className="text-[11px] text-muted-foreground mb-2">All time · every campaign · people the engine sourced</div>
            <div className="rounded-xl border bg-card p-4 shadow-sm space-y-3">
              {funnelStages.length === 0 ? (
                revFunnel.isLoading
                  ? <div className="text-xs text-muted-foreground text-center py-4">Loading…</div>
                  : <EmptyNote icon={TrendingUp} title="No campaign prospects yet" description="The funnel counts the people your campaigns source." actionLabel="Start a campaign" actionHref="/are/campaigns?new=1" className="py-3" />
              ) : funnelStages.map((f, i) => {
                const look = FUNNEL_LOOK[f.key] ?? { icon: Mail, color: accent };
                const Icon = look.icon;
                const pct = Math.round((f.value / funnelMax) * 100);
                const prev = i > 0 ? funnelStages[i - 1] : null;
                // Only between bands measured in the SAME unit. Meetings are
                // people and Closed won is deals, so a percentage across that
                // boundary would be deals-per-person wearing a conversion
                // rate's label.
                const sameUnit = prev !== null && prev.unit === f.unit;
                const stepConv = prev && sameUnit && prev.value > 0 ? Math.round((f.value / prev.value) * 100) : null;
                return (
                  <div key={f.key}>
                    {i > 0 && (
                      <div className="flex items-center gap-1 text-[10px] text-muted-foreground pl-1 mb-1">
                        <ArrowDown className="size-3" /> {stepConv !== null ? `${stepConv}% conversion` : sameUnit ? "" : "deals, not people — no rate"}
                      </div>
                    )}
                    <div className="flex items-center gap-3">
                      <div className="w-40 shrink-0 flex items-center gap-2 text-xs">
                        <Icon className="size-3.5 shrink-0" style={{ color: look.color }} />
                        <span className="truncate">{f.label}</span>
                      </div>
                      <div className="flex-1 h-6 rounded bg-muted/40 overflow-hidden">
                        <div className="h-full rounded flex items-center justify-end px-2 transition-all" style={{ width: `${Math.max(pct, 6)}%`, ...accentFill(look.color) }}>
                          <span className="text-[11px] font-semibold tabular-nums">{f.value}</span>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* LinkedIn / Social funnel — only shown once there's social activity */}
          {socialActive && (
            <section>
              <h2 className="text-sm font-semibold mb-2 flex items-center gap-2"><Share2 className="size-4" style={{ color: "#0A66C2" }} /> LinkedIn / Social funnel</h2>
              <div className="rounded-xl border bg-card p-4 shadow-sm space-y-3">
                {socialSteps.map((f, i) => {
                  const pct = Math.round((f.value / socialMax) * 100);
                  return (
                    <div key={f.key}>
                      {i > 0 && (
                        <div className="flex items-center gap-1 text-[10px] text-muted-foreground pl-1 mb-1">
                          <ArrowDown className="size-3" /> {socialStepNote(socialSteps, i)}
                        </div>
                      )}
                      <div className="flex items-center gap-3">
                        <div className="w-40 shrink-0 flex items-center gap-2 text-xs">
                          <f.icon className="size-3.5 shrink-0" style={{ color: f.color }} />
                          <span className="truncate">{f.label}</span>
                        </div>
                        <div className="flex-1 h-6 rounded bg-muted/40 overflow-hidden">
                          <div className="h-full rounded flex items-center justify-end px-2 transition-all" style={{ width: `${Math.max(pct, 6)}%`, ...accentFill(f.color) }}>
                            <span className="text-[11px] font-semibold tabular-nums">{f.value}</span>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Pipeline by stage + Win/loss */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <section>
              <h2 className="text-sm font-semibold mb-2">Pipeline by stage</h2>
              <div className="rounded-xl border bg-card p-4 shadow-sm space-y-2.5">
                {stages.length === 0 ? (
                  <EmptyNote icon={Trophy} title="No open deals" description="Each open deal is counted under its stage." actionLabel="Add a deal" actionHref="/pipeline?new=1" className="py-3" />
                ) : stages.map((s: any) => (
                  <div key={s.stage} className="flex items-center gap-3">
                    <div className="w-24 shrink-0 text-xs truncate" title={stageLabel(s.stage)}>{stageLabel(s.stage)}</div>
                    <div className="flex-1 h-5 rounded bg-muted/40 overflow-hidden">
                      <div className="h-full rounded" style={{ width: `${Math.max(Math.round((Number(s.value ?? 0) / stageMax) * 100), 4)}%`, backgroundColor: accent }} />
                    </div>
                    <div className="w-24 shrink-0 text-right text-[11px] tabular-nums text-muted-foreground">{money(s.value)} · {s.count}</div>
                  </div>
                ))}
              </div>
            </section>

            <section>
              <h2 className="text-sm font-semibold mb-2">Win / loss (90 days)</h2>
              <div className="rounded-xl border bg-card p-4 shadow-sm">
                <div className="flex items-end gap-4">
                  <div className="flex-1">
                    <div className="text-[11px] text-muted-foreground">Won</div>
                    <div className="text-2xl font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">{wl.won ?? 0}</div>
                    <div className="text-[11px] text-muted-foreground">{money(wl.wonValue)}</div>
                  </div>
                  <div className="flex-1">
                    <div className="text-[11px] text-muted-foreground">Lost</div>
                    <div className="text-2xl font-semibold text-rose-600 dark:text-rose-400 tabular-nums">{wl.lost ?? 0}</div>
                    <div className="text-[11px] text-muted-foreground">{money(wl.lostValue)}</div>
                  </div>
                  <div className="flex-1">
                    <div className="text-[11px] text-muted-foreground">Win rate</div>
                    <div className="text-2xl font-semibold tabular-nums" style={{ color: accentText(accent) }}>
                      {(wl.won + wl.lost) > 0 ? Math.round((wl.won / (wl.won + wl.lost)) * 100) : 0}%
                    </div>
                  </div>
                </div>
                <div className="mt-3 h-2.5 rounded-full overflow-hidden bg-rose-200/60 dark:bg-rose-900/30 flex">
                  <div className="h-full bg-emerald-500" style={{ width: `${(wl.won + wl.lost) > 0 ? (wl.won / (wl.won + wl.lost)) * 100 : 0}%` }} />
                </div>
              </div>
            </section>
          </div>

          {/* Outreach performance + Top reps */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <section>
              <h2 className="text-sm font-semibold mb-2 flex items-center gap-2"><Mail className="size-4" style={{ color: accent }} /> Outreach performance</h2>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {/* "Sent" sat six inches under the funnel's Contacted band and
                    was two to three times larger, because it counts every
                    email the workspace transmits. Named and split, so the gap
                    reads as two different questions instead of a contradiction. */}
                <StatCard size="sm" className="col-span-2 sm:col-span-1" label="Emails transmitted" value={outreach.sent} hint={`${outreach.outreachSent.toLocaleString()} outreach · rest notifications, proposals, tests`} />
                <StatCard size="sm" label="Open rate" value={`${outreach.openRate}%`} />
                <StatCard size="sm" label="Click rate" value={`${outreach.clickRate}%`} />
              </div>
              <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
                <StatCard size="sm" className="col-span-2 sm:col-span-1" label="Enrolled (sequences)" value={outreach.enrolled} />
                <StatCard size="sm" label="AI tasks open" value={(taskStats.data as any)?.aiOpen ?? 0} color={AI} />
                <StatCard size="sm" label="Replies to answer" value={(convStats.data as any)?.unhandled ?? 0} color={AI} />
              </div>
            </section>

            <section>
              <h2 className="text-sm font-semibold mb-2 flex items-center gap-2"><Trophy className="size-4" style={{ color: accent }} /> Top reps <span className="text-[11px] font-normal text-muted-foreground">· won this month</span></h2>
              <div className="rounded-xl border bg-card overflow-hidden shadow-sm">
                {reps.length === 0 ? (
                  <EmptyNote icon={Trophy} title="No deals won this month yet" description="Reps are ranked by what they win." className="py-4" />
                ) : reps.map((r: any, i: number) => (
                  <div key={r.userId ?? i} className="flex items-center gap-3 px-3 py-2 border-b border-border/60 last:border-0">
                    <span className={cn("shrink-0 size-6 rounded-full flex items-center justify-center text-[11px] font-semibold", i === 0 ? "" : "bg-secondary text-muted-foreground")} style={i === 0 ? accentFill(accent) : undefined}>{i + 1}</span>
                    <div className="min-w-0 flex-1 text-sm truncate">{r.name ?? `User ${r.userId}`}</div>
                    <div className="shrink-0 text-xs font-semibold tabular-nums" style={{ color: accentText(accent) }}>{money(r.value)}</div>
                    <div className="shrink-0 w-10 text-right text-[11px] text-muted-foreground tabular-nums">{r.count}</div>
                  </div>
                ))}
              </div>
            </section>
          </div>

          {/* Email: was the Email tab of Analytics (2026-12-07, "do the three
              redundant tools"). /email-analytics opens here at #email. */}
          <Suspense fallback={<div id="email" className="text-xs text-muted-foreground">Loading email…</div>}>
            <EmailSection />
          </Suspense>
        </div>
      </div>
    </Shell>
  );
}
