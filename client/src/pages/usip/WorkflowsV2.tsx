/**
 * WorkflowsV2 — the Automation → "Workflows" surface (/v2/workflows).
 *
 * An Autonomy Control Center: one screen to see and control every autonomous
 * engine in Velocity. It doesn't add new automation — it surfaces and toggles
 * what already exists:
 *   1. Autopilots      — Tasks / Meetings / Conversations / Deals (Off/Approve/Auto)
 *   2. Revenue Engine  — ARE campaigns (start/pause + funnel)
 *   3. Workflow rules  — trigger→action rules + AI-suggested rules
 *   4. Auto-enroll     — segment→sequence rules
 * The full editors stay at /workflows and /are.
 */
import { useState } from "react";
import { clearYear } from "@shared/clearYear";
import { forbiddenMessage } from "@/lib/forbidden";
import { Link } from "wouter";
import { toast } from "sonner";
import { AUTOPILOTS_STRIP } from "@/lib/pageStrips";
import { Shell, useAccentColor, SubNav } from "@/components/usip/Shell";
import { ListPageHeader } from "@/components/usip/ListKit";
import { ConfirmButton, confirmAction } from "@/components/usip/Common";
import { bulkAutopilotChanges, bulkNeedsConfirm, bulkOutcome, settleAll, MODE_NAME, type AutopilotMode } from "@/lib/autopilotBulk";
import { trpc } from "@/lib/trpc";
import { useConfirmAutoEnrol } from "@/hooks/useConfirmAutoEnrol";
import { ruleState, runSummary } from "@/lib/segmentAutoEnrol";
import { isDeadTrigger } from "@shared/workflowTriggers";
import { approvalHoldLine } from "@shared/approvalQueue";
import { cn } from "@/lib/utils";
import { groupByEffect } from "@/lib/autopilotEffects";
import { CommunicationsCard } from "@/components/usip/CommunicationsSwitch";
import { useCampaignSwitch } from "@/components/usip/are/activateConfirm";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  Select, SelectTrigger, SelectValue, SelectContent, SelectItem,
} from "@/components/ui/select";
import {
  Workflow, ListTodo, CalendarClock, MessageSquare, KanbanSquare, Bot, Zap, Sparkles, Rocket,
  ExternalLink, Play, Pause, Check, X, Activity, GitBranch, Users, Mail, Share2, UserRoundCog, Database, Loader2,
} from "lucide-react";
import { FailedLoadsBanner } from "@/components/usip/QueryState";
import { invalidateCampaignReads, invalidateListReads, invalidateMeetingReads, invalidatePeopleReads, invalidateTaskReads } from "@/lib/entityCache";
import { FollowsNote } from "@/components/usip/settings/FollowsNote";

function fmtWhen(d?: string | Date | null): string {
  if (!d) return "never";
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString(undefined, { ...clearYear(date), month: "short", day: "numeric" }) + " " + date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}


/**
 * Engines with no Autonomous mode: they only ever propose, and a person
 * approves. Meeting proposals since 2026-09-24 (owner: "should not have an
 * Autonomous mode. Should require approval and/or edits").
 */
const NO_AUTO = new Set<string>([]);

/**
 * One sentence for a sweep result, used by BOTH the toast and the persistent
 * "Last sweep" line on the card — one definition so the two surfaces cannot
 * describe the same run differently. `domainsResolved` no longer exists on
 * NEW results (the Apollo domain pre-pass was removed 2026-08-12), but the
 * persisted last-result of an older run can still carry it — keep reading it
 * so history stays described accurately.
 */
function describeSweepResult(r: any): string {
  const why = r?.stoppedBecause === "no_key" ? "no Reoon key — email lookups skipped"
    : r?.stoppedBecause === "no_credits" ? "Reoon credits ran low"
    : r?.stoppedBecause === "no_candidates" ? "nothing was waiting"
    : r?.stoppedBecause === "cap" ? "hit the batch cap" : "finished the batch";
  const emails = r?.emailsFound ?? 0;
  const domains = r?.domainsResolved ?? 0;
  const qe = r?.quickenrichFound ?? 0;
  return `found ${emails} email${emails === 1 ? "" : "s"}`
    + (qe > 0 ? ` (${qe} from a prospect database)` : "")
    + (domains > 0 ? `, resolved ${domains} company domain${domains === 1 ? "" : "s"} free` : "")
    + ` (${why})`
    // The monthly prospect-data allowance stopped the QuickEnrich pass early.
    + (r?.quickenrichStopped ? ` Prospect-database lookups stopped: ${r.quickenrichStopped}` : "");
}

export default function WorkflowsV2() {
  const accent = useAccentColor();
  const utils = trpc.useUtils();

  // ── Autopilots (my four features) ──
  const taskAp = trpc.tasks.getAutopilotSettings.useQuery();
  const meetAp = trpc.meetings.getAutopilotSettings.useQuery();
  const convAp = trpc.conversations.getAutopilotSettings.useQuery();
  const dealAp = trpc.deals.getAutopilotSettings.useQuery();
  const socialAp = trpc.unipile.getSocialAutopilotSettings.useQuery(undefined as any, { retry: false });
  const jobChangeAp = trpc.linkedinEnrichment.getJobChangeSettings.useQuery(undefined as any, { retry: false });
  // Chat autonomy lives per-agent; this row reports the most permissive agent
  // and writes to all of them. Per-agent control is on /v2/chat.
  const chatAp = trpc.chatAgents.getAutopilotSettings.useQuery(undefined as any, { retry: false });
  // Backlog enrichment sweep. "Approve" here means an attended run, not a
  // queued draft — enrichment writes data and sends nothing, so the only thing
  // worth gating is unattended Reoon credit spend.
  const sweepAp = trpc.prospects.sweepStatus.useQuery(undefined as any, { retry: false });
  // Separate switch from the sweep: this one spends LinkedIn lookups (~100/day
  // on the connected account), not Reoon credits. One control over two budgets
  // is how someone gets surprised by a bill they did not choose.
  const backfillAp = trpc.prospects.backfillStatus.useQuery(undefined as any, { retry: false });

  // All nine setters are adminWsProcedure. These four used to declare no
  // onError, so a rep flipping them got a silent FORBIDDEN: the dropdown
  // snapped back with no explanation while the other five said plainly that
  // only admins may change them. Same failure, two different experiences, on
  // the one screen new users are told to start from.
  const setTaskAp = trpc.tasks.setAutopilotSettings.useMutation({ onSuccess: () => invalidateTaskReads(utils), onError: (e) => toast.error(forbiddenMessage(e, "Only admins can change Task Autopilot")) });
  const setMeetAp = trpc.meetings.setAutopilotSettings.useMutation({ onSuccess: () => invalidateMeetingReads(utils), onError: (e) => toast.error(forbiddenMessage(e, "Only admins can change Meeting Autopilot")) });
  const setConvAp = trpc.conversations.setAutopilotSettings.useMutation({ onSuccess: () => utils.conversations.getAutopilotSettings.invalidate(), onError: (e) => toast.error(forbiddenMessage(e, "Only admins can change Conversation Autopilot")) });
  const setDealAp = trpc.deals.setAutopilotSettings.useMutation({ onSuccess: () => utils.deals.getAutopilotSettings.invalidate(), onError: (e) => toast.error(forbiddenMessage(e, "Only admins can change Deal Autopilot")) });
  const setSocialAp = trpc.unipile.setSocialAutopilotSettings.useMutation({ onSuccess: () => utils.unipile.getSocialAutopilotSettings.invalidate(), onError: (e) => toast.error(forbiddenMessage(e, "Only admins can change Social Autopilot")) });
  const setJobChangeAp = trpc.linkedinEnrichment.setJobChangeSettings.useMutation({ onSuccess: () => utils.linkedinEnrichment.getJobChangeSettings.invalidate(), onError: (e) => toast.error(forbiddenMessage(e, "Only admins can change Job Change Autopilot")) });
  const runSweep = trpc.prospects.runSweep.useMutation({
    onSuccess: (r: any) => {
      invalidatePeopleReads(utils);
      // The toast is immediate feedback; the durable copy of the same numbers
      // is the "Last sweep" line on the card (persisted by the engine, 0147),
      // which the invalidate above refreshes. ONE summariser feeds both, or
      // the two surfaces drift into describing the same run differently.
      toast.success(`Swept ${r?.attempted ?? 0} — ${describeSweepResult(r)}`);
    },
    onError: (e) => toast.error(e.message),
  });
  const setBackfillAp = trpc.prospects.setBackfillSettings.useMutation({ onSuccess: () => invalidatePeopleReads(utils), onError: (e) => toast.error(e.message) });
  // Two engines were missing from this screen entirely, so "All: Off" left them
  // running. Optimisation defaults to `approval` (i.e. ON) and in `auto` edits
  // your sequences; chat follow-up in `auto` SENDS EMAIL. A global off switch
  // that misses either is worse than no global switch, because it is believed.
  const routingAp = trpc.are.campaigns.getRoutingSettings.useQuery(undefined as any, { retry: false });
  const setRoutingAp = trpc.are.campaigns.setRoutingSettings.useMutation({ onSuccess: () => invalidateCampaignReads(utils), onError: (e) => toast.error(forbiddenMessage(e, "Only admins can change Campaign Routing")) });
  const optAp = trpc.optimization.getSettings.useQuery(undefined as any, { retry: false });
  const setOptAp = trpc.optimization.setSettings.useMutation({ onSuccess: () => utils.optimization.getSettings.invalidate(), onError: (e) => toast.error(e.message) });
  const chatFollowAp = trpc.chatAgents.getFollowUpSettings.useQuery(undefined as any, { retry: false });
  const setChatFollowAp = trpc.chatAgents.setFollowUpSettings.useMutation({ onSuccess: () => utils.chatAgents.getFollowUpSettings.invalidate(), onError: (e) => toast.error(e.message) });
  const followUpAp = trpc.relationshipHealth.getFollowUpSettings.useQuery();
  const stageMoveAp = trpc.debrief.getStageMoveSettings.useQuery();
  const setStageMoveAp = trpc.debrief.setStageMoveSettings.useMutation({ onSuccess: () => utils.debrief.getStageMoveSettings.invalidate(), onError: (e) => toast.error(forbiddenMessage(e, "Only admins can change Stage Moves")) });
  const setFollowUpAp = trpc.relationshipHealth.setFollowUpSettings.useMutation({ onSuccess: () => utils.relationshipHealth.getFollowUpSettings.invalidate(), onError: (e) => toast.error(forbiddenMessage(e, "Only admins can change Follow-up Autopilot")) });
  const setSweepAp = trpc.prospects.setSweepSettings.useMutation({ onSuccess: () => invalidatePeopleReads(utils), onError: (e) => toast.error(e.message) });
  const setChatAp = trpc.chatAgents.setAutopilotSettings.useMutation({ onSuccess: () => utils.chatAgents.getAutopilotSettings.invalidate(), onError: (e) => toast.error(forbiddenMessage(e, "Only admins can change the Chat Agent")) });

  // Email AI auto-send — a boolean autonomy control, surfaced here too.
  const emailAuto = trpc.emailAutoSend.getAutoSendSettings.useQuery(undefined as any, { retry: false });
  const setEmailAuto = trpc.emailAutoSend.updateAutoSendSettings.useMutation({
    onSuccess: () => utils.emailAutoSend.getAutoSendSettings.invalidate(),
    onError: (e) => toast.error(forbiddenMessage(e, "Only admins can change auto-send")),
  });
  const setEmailAutoEnabled = (enabled: boolean) => {
    const cur = emailAuto.data as any;
    setEmailAuto.mutate({
      aiAutoSendEnabled: enabled,
      aiAutoSendScoreMin: cur?.aiAutoSendScoreMin ?? 70,
      aiAutoSendConfidenceMin: cur?.aiAutoSendConfidenceMin ?? 75,
      aiAutoSendAllowUnscored: cur?.aiAutoSendAllowUnscored ?? false,
    } as any);
  };

  const autopilots = [
    { key: "tasks", label: "Task Autopilot", icon: ListTodo, blurb: "Next-best-action per prospect", href: "/v2/tasks", hold: taskAp.data?.hold ? approvalHoldLine("drafts", taskAp.data.hold) : null, mode: taskAp.data?.mode ?? "off", lastRunAt: taskAp.data?.lastRunAt, set: (m: string) => setTaskAp.mutate({ mode: m as any }), setAsync: (m: string) => setTaskAp.mutateAsync({ mode: m as any }) },
    { key: "meetings", label: "Meeting Autopilot", icon: CalendarClock, blurb: "Propose times + a drafted invite; Approve waits for you, Autonomous sends each new invite", href: "/v2/meetings", hold: meetAp.data?.hold ? approvalHoldLine("proposals", meetAp.data.hold) : null, mode: meetAp.data?.mode ?? "off", lastRunAt: meetAp.data?.lastRunAt, set: (m: string) => setMeetAp.mutate({ mode: m as any }), setAsync: (m: string) => setMeetAp.mutateAsync({ mode: m as any }) },
    { key: "conversations", label: "Conversation Autopilot", icon: MessageSquare, blurb: "Classify replies + act", href: "/v2/inbox", mode: convAp.data?.mode ?? "off", lastRunAt: convAp.data?.lastRunAt, set: (m: string) => setConvAp.mutate({ mode: m as any }), setAsync: (m: string) => setConvAp.mutateAsync({ mode: m as any }) },
    { key: "deals", label: "Deal Autopilot", icon: KanbanSquare, blurb: "Advance deals toward close", href: "/pipeline", mode: dealAp.data?.mode ?? "off", lastRunAt: dealAp.data?.lastRunAt, set: (m: string) => setDealAp.mutate({ mode: m as any }), setAsync: (m: string) => setDealAp.mutateAsync({ mode: m as any }) },
    // MissionForge review E4: a client email that agrees to a meeting, asks for
    // a proposal or accepts terms. Approve suggests the move on the deal;
    // Autonomous makes it. Forward to an open stage only, never won or lost.
    { key: "stageMoves", label: "Stage Moves", icon: KanbanSquare, blurb: "Move a deal forward when the client's email agrees to a meeting, asks for a proposal or accepts terms (never to won or lost)", href: "/pipeline", mode: stageMoveAp.data?.mode ?? "off", lastRunAt: undefined, set: (m: string) => setStageMoveAp.mutate({ mode: m as any }), setAsync: (m: string) => setStageMoveAp.mutateAsync({ mode: m as any }) },
    { key: "social", label: "Social Autopilot", icon: Share2, blurb: "Auto-invite leads → opener on accept", href: "/v2/inbox?tab=social", mode: socialAp.data?.mode ?? "off", lastRunAt: socialAp.data?.lastRunAt, set: (m: string) => setSocialAp.mutate({ mode: m as any }), setAsync: (m: string) => setSocialAp.mutateAsync({ mode: m as any }) },
    // No schedule of its own: it fires when a LinkedIn enrichment detects a
    // company change, so the Enrichment Sweep is what supplies its triggers.
    { key: "jobChange", label: "Job Change Autopilot", icon: UserRoundCog, blurb: "Re-engage when an enrichment detects a job change (runs off the Enrichment Sweep — no schedule of its own)", href: "/v2/data-enrichment", mode: jobChangeAp.data?.mode ?? "off", lastRunAt: jobChangeAp.data?.lastRunAt, set: (m: string) => setJobChangeAp.mutate({ mode: m as any }), setAsync: (m: string) => setJobChangeAp.mutateAsync({ mode: m as any }) },
    { key: "enrichSweep", label: "Enrichment Sweep", icon: Database, blurb: "Backfill missing emails from company sites", href: "/prospects", mode: sweepAp.data?.mode ?? "off", lastRunAt: sweepAp.data?.lastRunAt, set: (m: string) => setSweepAp.mutate({ mode: m as any }), setAsync: (m: string) => setSweepAp.mutateAsync({ mode: m as any }) },
    { key: "companyBackfill", label: "Company Backfill", icon: Users, blurb: "Read missing employers off LinkedIn profiles", href: "/v2/data-enrichment", mode: backfillAp.data?.mode ?? "off", lastRunAt: backfillAp.data?.lastRunAt, set: (m: string) => setBackfillAp.mutate({ mode: m as any }), setAsync: (m: string) => setBackfillAp.mutateAsync({ mode: m as any }) },
    { key: "chat", label: "Inbound Chat Agent", icon: MessageSquare, blurb: "Qualify website visitors → book the meeting", href: "/v2/inbound/chat-agents", mode: chatAp.data?.mode ?? "off", lastRunAt: undefined, set: (m: string) => setChatAp.mutate({ mode: m as any }), setAsync: (m: string) => setChatAp.mutateAsync({ mode: m as any }) },
    // MissionForge review E3: Approve leaves each draft in Email review;
    // Autonomous sends it from the deal owner's own mailbox.
    { key: "followUps", label: "Follow-up Autopilot", icon: Mail, blurb: "Draft a follow-up after a meeting, a proposal left unanswered for 5 days, or a deal gone quiet for 21; each written once", href: "/v2/inbox?tab=waiting", mode: followUpAp.data?.mode ?? "off", lastRunAt: followUpAp.data?.lastRunAt, set: (m: string) => setFollowUpAp.mutate({ mode: m as any }), setAsync: (m: string) => setFollowUpAp.mutateAsync({ mode: m as any }) },
    { key: "chatFollowUp", label: "Chat Follow-up", icon: Mail, blurb: "Email visitors who left the chat without booking", href: "/v2/inbound/chat-agents", mode: chatFollowAp.data?.mode ?? "off", lastRunAt: undefined, set: (m: string) => setChatFollowAp.mutate({ mode: m as any }), setAsync: (m: string) => setChatFollowAp.mutateAsync({ mode: m as any }) },
    { key: "optimization", label: "Continuous Optimisation", icon: Zap, blurb: "Measure what works and tune sequences", href: "/v2/analytics/campaign-results", mode: optAp.data?.mode ?? "off", lastRunAt: (optAp.data as any)?.lastRunAt, set: (m: string) => setOptAp.mutate({ mode: m as any }), setAsync: (m: string) => setOptAp.mutateAsync({ mode: m as any }) },
    // Phase 3: the best-fit campaign router. Approve = suggests picks for
    // review on the Revenue Engine hub; Auto = enrolls them.
    { key: "routing", label: "Campaign Routing", icon: Bot, blurb: "Put people who are in nothing yet into the campaign that fits them best, and propose new campaigns for the ones nothing fits", href: "/are", mode: routingAp.data?.mode ?? "off", lastRunAt: (routingAp.data as any)?.lastRunAt, set: (m: string) => setRoutingAp.mutate({ mode: m as any }), setAsync: (m: string) => setRoutingAp.mutateAsync({ mode: m as any }) },
  ];
  const onCount = autopilots.filter((a) => a.mode !== "off").length;

  // Every autopilot to one mode (G62). Each change is awaited and the toast says
  // which failed; success is reported only when all of them went through.
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkPickKey, setBulkPickKey] = useState(0);
  const runBulk = async (mode: AutopilotMode, successMessage?: string) => {
    setBulkBusy(true);
    try {
      const tasks: { label: string; run: () => Promise<unknown> }[] = autopilots.map((a) => ({ label: a.label, run: () => a.setAsync(mode) }));
      // Email AI auto-send is a boolean dial, not a mode — "All: Off" left it
      // sending high-scoring drafts by itself while this page said everything
      // was off (audit 2026-09-20). Off means off; other modes leave it alone
      // (its own switch below controls it, and is deliberately never switched
      // ON from here: it is the one dial that sends without review).
      if (mode === "off" && (emailAuto.data as any)?.aiAutoSendEnabled) {
        const cur = emailAuto.data as any;
        tasks.push({ label: "Email AI auto-send", run: () => setEmailAuto.mutateAsync({
          aiAutoSendEnabled: false,
          aiAutoSendScoreMin: cur?.aiAutoSendScoreMin ?? 70,
          aiAutoSendConfidenceMin: cur?.aiAutoSendConfidenceMin ?? 75,
          aiAutoSendAllowUnscored: cur?.aiAutoSendAllowUnscored ?? false,
        } as any) });
      }
      // The engine has no "off": batch approval is its safest mode (nothing is
      // approved without a human). "All: Off" used to skip it entirely, so the
      // one system sending cold outbound kept its setting while the page said
      // everything was off (audit 2026-09-02).
      tasks.push({ label: "Revenue Engine autonomy", run: () => setAllEngineAutonomy.mutateAsync({ mode: "batch_approval" }) });
      const { failed } = await settleAll(tasks);
      const out = bulkOutcome(mode, tasks.length, failed);
      if (out.ok) toast.success(successMessage ?? out.message);
      else toast.error(out.message);
    } finally {
      setBulkBusy(false);
    }
  };

  /** Ask first, naming each autopilot that changes; Off runs straight away. */
  const setAll = (value: string, successMessage?: string) => {
    const mode = value as AutopilotMode;
    setBulkPickKey((k) => k + 1); // the picker goes back to its placeholder either way
    if (!bulkNeedsConfirm(mode)) { void runBulk(mode, successMessage); return; }
    const changes = bulkAutopilotChanges(autopilots, mode);
    confirmAction(
      {
        title: mode === "auto" ? "Set every autopilot to Autonomous?" : "Set every autopilot to Approve?",
        description: (
          <div className="space-y-2 text-sm">
            <p>
              {mode === "auto"
                ? "Autonomous means each of these acts on its own, without asking: drafts it writes are sent, invites go out, records change."
                : "Approve means each of these does the work and stops before anything leaves: it waits as a task for you to review."}
            </p>
            {changes.length === 0 ? (
              <p>Every autopilot is already on {MODE_NAME[mode]}.</p>
            ) : (
              <ul className="list-disc pl-5 space-y-0.5 max-h-56 overflow-auto">
                {changes.map((c) => (
                  <li key={c.key}><b>{c.label}</b>: {MODE_NAME[c.from] ?? c.from} → {MODE_NAME[c.to]}</li>
                ))}
              </ul>
            )}
            <p>The Revenue Engine is set to batch approval, so nothing it finds is approved without you.</p>
          </div>
        ),
        confirmLabel: mode === "auto" ? `Turn on Autonomous (${changes.length})` : `Set to Approve (${changes.length})`,
        destructive: mode === "auto",
      },
      () => void runBulk(mode, successMessage),
    );
  };

  // One click to enable the whole autonomous stack in the safe Approve mode,
  // through the same confirm as "All: Approve" (G62).
  const turnOnFullAutonomy = () => setAll("approval", "Full autonomy on (Approve mode) — AI actions will queue for your review");

  // ── ARE campaigns ──
  const campaigns = trpc.are.campaigns.list.useQuery({ limit: 20 } as any, { retry: false });
  const areSettings = trpc.settings.getAreSettings.useQuery();
  // One call sets every campaign AND the default (see are.campaigns.setAllAutonomy).
  const setAllEngineAutonomy = trpc.are.campaigns.setAllAutonomy.useMutation({
    onSuccess: (r) => {
      utils.settings.getAreSettings.invalidate();
      invalidateCampaignReads(utils);
      toast.success(`Engine autonomy applied to ${r.campaignsUpdated} campaign${r.campaignsUpdated === 1 ? "" : "s"}`);
    },
    onError: (e) => toast.error(forbiddenMessage(e, "Only admins can change engine autonomy")),
  });
  const setAreAutonomy = trpc.settings.updateAreSettings.useMutation({
    onSuccess: () => { utils.settings.getAreSettings.invalidate(); toast.success("Engine autonomy saved"); },
    onError: (e: any) => toast.error(forbiddenMessage(e, "Only admins can change engine autonomy")),
  });
  // Start asks what the campaign page asks: until 2026-12-31 it said one vague line and skipped the check.
  const campaignSwitch = useCampaignSwitch();

  // ── Workflow rules + AI suggestions ──
  const rules = trpc.workflows.list.useQuery(undefined as any, { retry: false });
  const toggleRule = trpc.workflows.toggle.useMutation({ onSuccess: () => utils.workflows.list.invalidate(), onError: (e) => toast.error(e.message) });
  const suggestions = trpc.workflowsAi.listSuggestions.useQuery(undefined as any, { retry: false });
  const genSuggestions = trpc.workflowsAi.generateSuggestions.useMutation({ onSuccess: () => { utils.workflowsAi.listSuggestions.invalidate(); toast.success("AI generated new workflow ideas"); }, onError: (e) => toast.error(e.message) });
  const applySuggestion = trpc.workflowsAi.applySuggestion.useMutation({ onSuccess: () => { utils.workflowsAi.listSuggestions.invalidate(); utils.workflows.list.invalidate(); toast.success("Workflow created, switched off — turn it on below when it's ready"); }, onError: (e) => toast.error(e.message) });
  const dismissSuggestion = trpc.workflowsAi.dismissSuggestion.useMutation({ onSuccess: () => utils.workflowsAi.listSuggestions.invalidate(), onError: (e) => toast.error(e.message) });
  const applyAllSuggestions = trpc.workflowsAi.applyAllSuggestions.useMutation({
    onSuccess: (r) => { utils.workflowsAi.listSuggestions.invalidate(); utils.workflows.list.invalidate(); toast[r.failed.length ? "warning" : "success"](`${r.applied} workflow${r.applied === 1 ? "" : "s"} created, switched off${r.failed.length ? `, ${r.failed.length} failed` : ""}`); },
    onError: (e) => toast.error(forbiddenMessage(e, "Only admins can add workflow rules")),
  });

  // ── Segment auto-enroll rules ──
  const segRules = trpc.segmentRules.list.useQuery(undefined as any, { retry: false });
  const saveSegRule = trpc.segmentRules.save.useMutation({ onSuccess: () => invalidateListReads(utils), onError: (e) => toast.error(e.message) });
  const runSegRules = trpc.segmentRules.runEnrollment.useMutation({ onSuccess: (r) => { invalidateListReads(utils); toast.success(runSummary(r)); }, onError: (e) => toast.error(e.message) });
  // Turning a rule on shows how many it would enrol and asks first (audit 2026-10-20, P57).
  const confirmTurnOn = useConfirmAutoEnrol();

  const campaignList = (campaigns.data as any[]) ?? [];
  const ruleList = (rules.data as any[]) ?? [];
  const sugList = (suggestions.data as any[]) ?? [];
  const segList = (segRules.data as any[]) ?? [];

  const Section = ({ icon: Icon, title, action, children }: any) => (
    <section>
      <div className="flex items-center justify-between mb-2">
        <h2 className="text-sm font-semibold flex items-center gap-2"><Icon className="size-4" style={{ color: accent }} /> {title}</h2>
        {action}
      </div>
      {children}
    </section>
  );

  return (
    <Shell title="Autopilots">
      {/* A failed load says so instead of showing an empty page (audit X1.6). */}
      <div className="px-4 md:px-6 pt-2 empty:hidden"><FailedLoadsBanner /></div>
      <div className="flex flex-col h-full min-h-0">
        <ListPageHeader icon={Workflow} title="Autopilots" accent={accent} purpose="Every Off / Approve / Auto dial">
          <span className="text-[11px] text-muted-foreground mr-1">{onCount}/{autopilots.length} autopilots on</span>
          <Select key={bulkPickKey} onValueChange={(v) => setAll(v)} disabled={bulkBusy}>
            <SelectTrigger className="h-7 w-[150px] text-xs"><SelectValue placeholder="Set all autopilots" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="off">All: Off</SelectItem>
              <SelectItem value="approval">All: Approve</SelectItem>
              <SelectItem value="auto">All: Autonomous</SelectItem>
            </SelectContent>
          </Select>
        </ListPageHeader>

        <SubNav items={AUTOPILOTS_STRIP} />
        <div className="flex-1 min-h-0 overflow-auto p-4 md:p-6 space-y-6">
          {/* Hero */}
          <div className="rounded-xl border px-4 py-3 flex flex-wrap items-center gap-3 shadow-sm" style={{ background: `linear-gradient(135deg, ${accent}0d, transparent)` }}>
            <span className="shrink-0 size-9 rounded-full flex items-center justify-center" style={{ backgroundColor: `${accent}1f`, color: accent }}><Rocket className="size-5" /></span>
            <div className="min-w-48 flex-1">
              <div className="text-sm font-medium">Autonomous operation</div>
              <div className="text-xs text-muted-foreground">Turn on the autopilots to run the pipeline — prospect → task → reply → meeting → deal — with limited or no manual work. Set each to <b>Approve</b> to review first, or <b>Autonomous</b> to run hands-off.</div>
            </div>
            <Button data-tour-id="autonomy-turn-on-all" size="sm" className="shrink-0 gap-1.5" onClick={turnOnFullAutonomy} disabled={bulkBusy}><Rocket className="size-3.5" /> Turn on full autonomy</Button>
          </div>

          {/* What Off / Approve / Autonomous actually mean. This is the concept
              the entire product rests on and the one nobody guesses right the
              first time, so it is spelled out once, here, next to the controls
              that use it — not left to a help article nobody opens mid-task. */}
          <div className="rounded-xl border bg-muted/30 px-4 py-3">
            <div className="text-xs font-medium mb-1.5">What the three settings mean</div>
            <ul className="text-xs text-muted-foreground space-y-1">
              <li><b className="text-foreground">Off</b> — nothing happens. Safe while you're still looking around.</li>
              <li><b className="text-foreground">Approve</b> — the AI does the work but stops before anything leaves the building. It arrives as a task for you to review. <b>Start here:</b> it shows you exactly what it would have done, at no risk.</li>
              <li><b className="text-foreground">Autonomous</b> — it acts on its own and tells you afterwards. Turn this on once Approve has been producing work you'd have sent anyway.</li>
            </ul>
          </div>

          <FollowsNote groups={["autopilots"]} />

          {/* Above the dials: the one switch that holds what all of them
              send, whatever each is set to (2026-11-23). */}
          <CommunicationsCard />

          {/* Autopilots, grouped by what each does when it acts (audit
              2026-10-20, U20): sends to people, spends credits, changes
              records. Each dial still shows its last run inline. */}
          <Section icon={Bot} title="Autopilots">
            <div data-tour-id="autonomy-autopilots" className="space-y-5">
              {groupByEffect(autopilots).map((g) => (
                <div key={g.effect} role="group" aria-labelledby={`autopilot-group-${g.effect}`} className="space-y-2">
                  <div>
                    <h3 id={`autopilot-group-${g.effect}`} className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{g.title}</h3>
                    <p className="text-[11px] text-muted-foreground">{g.blurb}</p>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {g.rows.map((a) => (
                      <div key={a.key} className="rounded-xl border bg-card p-3 shadow-sm flex flex-wrap items-center gap-3">
                        <span className="shrink-0 size-9 rounded-full flex items-center justify-center" style={{ backgroundColor: a.mode === "off" ? "var(--muted)" : "#7c3aed1f", color: a.mode === "off" ? undefined : "#7c3aed" }}>
                          {a.mode === "auto" ? <Zap className="size-4" /> : <a.icon className="size-4" />}
                        </span>
                        <div className="min-w-44 flex-1">
                          <Link href={a.href} className="text-sm font-medium hover:underline">{a.label}</Link>
                          <div className="text-[11px] text-muted-foreground">{a.blurb} · last run {fmtWhen(a.lastRunAt)}</div>
                          {"hold" in a && a.hold && <div className="text-[11px] font-medium text-amber-800 dark:text-amber-300">{a.hold}</div>}
                        </div>
                        <Select value={a.mode} onValueChange={a.set}>
                          <SelectTrigger className="h-7 w-[128px] text-xs shrink-0"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="off">Off</SelectItem>
                            <SelectItem value="approval">Approve</SelectItem>
                            {!NO_AUTO.has(a.key) && <SelectItem value="auto">Autonomous</SelectItem>}
                          </SelectContent>
                        </Select>
                      </div>
                    ))}
                    {/* Email auto-send is a switch, not a mode, and it sends: it belongs here. */}
                    {g.effect === "sends" && (
                  <div className="rounded-xl border bg-card p-3 shadow-sm flex items-center gap-3">
                    <span className="shrink-0 size-9 rounded-full flex items-center justify-center" style={{ backgroundColor: (emailAuto.data as any)?.aiAutoSendEnabled ? "#7c3aed1f" : "var(--muted)", color: (emailAuto.data as any)?.aiAutoSendEnabled ? "#7c3aed" : undefined }}>
                      {(emailAuto.data as any)?.aiAutoSendEnabled ? <Zap className="size-4" /> : <Mail className="size-4" />}
                    </span>
                    <div className="min-w-0 flex-1">
                      <Link href="/v2/emails" className="text-sm font-medium hover:underline">Email auto-send</Link>
                      <div className="text-[11px] text-muted-foreground">AI drafts send themselves when the recipient's lead score clears the threshold</div>
                    </div>
                    <Switch aria-label="Email auto-send" checked={!!(emailAuto.data as any)?.aiAutoSendEnabled} onCheckedChange={setEmailAutoEnabled} disabled={setEmailAuto.isPending || !emailAuto.data} />
                  </div>
                    )}
                  </div>
                  {/* The sweep's attended run spends credits: it sits with them. */}
                  {g.effect === "spends" && (
                    <>
                    {/* Enrichment Sweep needs an attended-run button: its "Approve" mode
                        means "runs when you press this", so without a button that mode
                        could never do anything at all. */}
                    {(sweepAp.data as any) && (sweepAp.data as any).mode !== "off" && (
                      <div className="rounded-xl border bg-card p-3 shadow-sm flex flex-wrap items-center gap-3 mt-3">
                        <Database className="size-4 shrink-0 text-muted-foreground" />
                        <div className="min-w-0 flex-1">
                          <div className="text-sm font-medium">Run an enrichment sweep now</div>
                          <div className="text-[11px] text-muted-foreground">
                            {(sweepAp.data as any).candidates} ready to verify
                            {(sweepAp.data as any).quickenrichReady ? ` · ${(sweepAp.data as any).quickenrichReady} reachable through a prospect database (LinkedIn lookup, 1 credit per hit)` : ""}
                            {(sweepAp.data as any).queue?.needsDomain ? ` · ${(sweepAp.data as any).queue.needsDomain} waiting on a company domain (found through LinkedIn or prospect-database enrichment)` : ""}
                            {/* Key-gated again since 2026-08-12: the free Apollo domain
                                pre-pass is gone (owner removed Apollo from the
                                waterfall), so a keyless sweep now genuinely does
                                nothing — the gate is honest, not overclaiming. */}
                            {!(sweepAp.data as any).reoonConfigured ? " · add a Reoon key to run the sweep — every found address is verified before it is stored" : ""}
                          </div>
                          {(sweepAp.data as any).lastResult && (
                            <div className="text-[11px] text-muted-foreground mt-0.5">
                              Last sweep {fmtWhen((sweepAp.data as any).lastResult.at)}: swept{" "}
                              {(sweepAp.data as any).lastResult.attempted ?? 0} —{" "}
                              {describeSweepResult((sweepAp.data as any).lastResult)}
                            </div>
                          )}
                        </div>
                        <Button
                          size="sm"
                          variant="outline"
                          className="shrink-0 gap-1.5"
                          disabled={runSweep.isPending || !(sweepAp.data as any).reoonConfigured}
                          onClick={() => runSweep.mutate({ limit: 25 })}
                        >
                          {runSweep.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <Play className="size-3.5" />}
                          {runSweep.isPending ? "Sweeping…" : "Sweep 25"}
                        </Button>
                      </div>
                    )}
                    </>
                  )}
                </div>
              ))}
            </div>
          </Section>

          {/* ARE campaigns */}
          <Section icon={Activity} title="Autonomous Revenue Engine"
            action={<Link href="/are" className="text-[11px] text-muted-foreground hover:text-foreground inline-flex items-center gap-1"><ExternalLink className="size-3" /> Open the Revenue Engine</Link>}>
            {/* The engine's autonomy dial uses ITS OWN vocabulary (full /
                batch_approval), older than the Off/Approve/Auto convention
                above. This control applies to EVERY campaign — running ones
                too — and sets the default for new ones; "All: Off" and "Turn
                on full autonomy" above include it (the engine has no off: its
                safest mode is batch approval, where nothing is approved
                without a human; pause a campaign to stop its sends). */}
            <div className="rounded-xl border bg-card p-3 shadow-sm flex flex-wrap items-center gap-3 mb-3">
              <span className="shrink-0 size-9 rounded-full flex items-center justify-center" style={{ backgroundColor: areSettings.data?.areDefaultAutonomyMode === "full" ? "#7c3aed1f" : "var(--muted)", color: areSettings.data?.areDefaultAutonomyMode === "full" ? "#7c3aed" : undefined }}>
                <Bot className="size-4" />
              </span>
              <div className="min-w-48 flex-1">
                <span className="text-sm font-medium">Engine autonomy (all campaigns)</span>
                <div className="text-[11px] text-muted-foreground">
                  <b>Full</b> approves and sends on its own above each campaign's threshold · <b>Batch approval</b> screens out junk and waits for your OK. Applies to every campaign now and sets the default for new ones; a campaign can still be changed individually afterwards.
                </div>
              </div>
              <Select
                value={areSettings.data?.areDefaultAutonomyMode === "full" ? "full" : "batch_approval"}
                // Full autonomy approves and sends without a person, on every
                // campaign: asked first (audit U5). Batch approval is the safe way.
                onValueChange={(v) => (v === "full"
                  ? confirmAction({
                      title: "Give every campaign full autonomy?",
                      description: "Each campaign approves and sends on its own above its threshold, and new campaigns start this way. The outbound pause and every send cap still apply.",
                      confirmLabel: "Full autonomy",
                    }, () => setAllEngineAutonomy.mutate({ mode: "full" }))
                  : setAllEngineAutonomy.mutate({ mode: "batch_approval" }))}
              >
                <SelectTrigger className="h-7 w-[150px] text-xs shrink-0"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="full">Full autonomy</SelectItem>
                  <SelectItem value="batch_approval">Batch approval</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="rounded-xl border bg-card overflow-hidden shadow-sm">
              {campaigns.isLoading ? (
                <div className="p-3 space-y-2">{Array.from({ length: 2 }).map((_, i) => <div key={i} className="h-10 rounded bg-muted/50 animate-pulse" />)}</div>
              ) : campaignList.length === 0 ? (
                <div className="text-center py-8 px-4">
                  <div className="text-sm font-medium">No campaigns yet</div>
                  <p className="text-xs text-muted-foreground mt-1">Create an autonomous outbound campaign in the Revenue Engine.</p>
                  <Link href="/are/campaigns"><Button size="sm" variant="outline" className="mt-3 gap-1.5"><Rocket className="size-3.5" /> New campaign</Button></Link>
                </div>
              ) : (
                campaignList.map((c: any) => (
                  <div key={c.id} className="flex items-center gap-3 px-3 py-2.5 border-b border-border/60 last:border-0">
                    <span className={cn("shrink-0 size-2 rounded-full", c.status === "active" ? "bg-emerald-500" : c.status === "paused" ? "bg-amber-400" : "bg-muted-foreground/40")} />
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium truncate">{c.name}</div>
                      <div className="text-[11px] text-muted-foreground">
                        {(c.prospectsDiscovered ?? 0)} found · {(c.prospectsContacted ?? 0)} contacted · {(c.prospectsReplied ?? 0)} replied · <b className="text-emerald-700 dark:text-emerald-400">{(c.meetingsBooked ?? 0)} meetings</b>
                      </div>
                    </div>
                    <span className="shrink-0 text-[10px] rounded px-1.5 py-0.5 bg-secondary text-muted-foreground capitalize">{c.status}</span>
                    {c.status === "active" ? (
                      <Button size="icon" variant="ghost" className="size-7" title="Pause" aria-label={`Pause ${c.name}`} disabled={campaignSwitch.isPending} onClick={() => campaignSwitch.pause(c.id)}><Pause className="size-3.5" /></Button>
                    ) : c.status === "paused" || c.status === "draft" ? (
                      <Button size="icon" variant="ghost" className="size-7" title="Start" aria-label={`Start ${c.name}`} disabled={campaignSwitch.isPending} onClick={() => campaignSwitch.start(c)}><Play className="size-3.5" /></Button>
                    ) : null}
                  </div>
                ))
              )}
            </div>
          </Section>

          {/* AI workflow suggestions */}
          {sugList.length > 0 && (
            <Section icon={Sparkles} title="AI workflow ideas"
              action={
                <ConfirmButton size="sm" variant="outline" destructive={false} className="h-7 gap-1.5" disabled={applyAllSuggestions.isPending || applySuggestion.isPending}
                  title={`Add all ${sugList.length} suggested workflow${sugList.length === 1 ? "" : "s"}?`}
                  count={{ n: sugList.length, one: "suggested workflow" }}
                  description="Each suggestion becomes a workflow rule, switched off. Nothing fires until you turn a rule on in the list below."
                  confirmLabel="Add all" onConfirm={() => applyAllSuggestions.mutate()}>
                  <Check className="size-3.5" /> Add all ({sugList.length})
                </ConfirmButton>
              }>
              <div className="space-y-2">
                {sugList.map((sug: any) => (
                  <div key={sug.id} className="rounded-xl border bg-card p-3 shadow-sm flex items-start gap-3" style={{ borderColor: "#7c3aed40" }}>
                    <Sparkles className="size-4 mt-0.5 shrink-0" style={{ color: "#7c3aed" }} />
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium">{sug.title}</div>
                      <div className="text-xs text-muted-foreground">{sug.description}</div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <Button size="sm" variant="outline" className="h-7 gap-1" disabled={applySuggestion.isPending} onClick={() => applySuggestion.mutate({ id: sug.id })}><Check className="size-3.5" /> Add</Button>
                      <Button aria-label="Dismiss suggestion" size="icon" variant="ghost" className="size-7 text-muted-foreground" onClick={() => dismissSuggestion.mutate({ id: sug.id })}><X className="size-4" /></Button>
                    </div>
                  </div>
                ))}
              </div>
            </Section>
          )}

          {/* Workflow rules */}
          <Section icon={GitBranch} title="Workflow rules"
            action={
              <div className="flex items-center gap-2">
                <Button size="sm" variant="outline" className="h-7 gap-1.5" disabled={genSuggestions.isPending} onClick={() => genSuggestions.mutate()}><Sparkles className="size-3.5" /> {genSuggestions.isPending ? "Thinking…" : "Suggest with AI"}</Button>
                <Link href="/workflows" className="text-[11px] text-muted-foreground hover:text-foreground inline-flex items-center gap-1"><ExternalLink className="size-3" /> Editor</Link>
              </div>
            }>
            <div className="rounded-xl border bg-card overflow-hidden shadow-sm">
              {rules.isLoading ? (
                <div className="p-3 space-y-2">{Array.from({ length: 2 }).map((_, i) => <div key={i} className="h-10 rounded bg-muted/50 animate-pulse" />)}</div>
              ) : ruleList.length === 0 ? (
                <div className="text-center py-8 px-4">
                  <div className="text-sm font-medium">No workflow rules</div>
                  {/* "reply" was never a trigger — see @shared/workflowTriggers
                      for the six that exist. Naming one that does not is how a
                      user ends up looking for a rule they cannot build. */}
                  <p className="text-xs text-muted-foreground mt-1">Rules fire on triggers (record created, record updated, stage change, task overdue, buying signal, deal stuck) and run actions automatically. Ask AI for ideas, or build one in the editor.</p>
                </div>
              ) : (
                ruleList.map((r: any) => (
                  <div key={r.id} className="flex items-center gap-3 px-3 py-2.5 border-b border-border/60 last:border-0">
                    <Switch aria-label={`${r.name} enabled`} checked={!!r.enabled} onCheckedChange={(v) => toggleRule.mutate({ id: r.id, enabled: v })} />
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium truncate">{r.name}</div>
                      {/* Same "never fires" flag the editor shows: this surface
                          listed a retired trigger as if it were healthy. */}
                      <div className="text-[11px] text-muted-foreground">Trigger: {String(r.triggerType ?? "").replace(/_/g, " ")}{isDeadTrigger(String(r.triggerType ?? "")) ? " (never fires)" : ""} · fired {r.fireCount ?? 0}× · last {fmtWhen(r.lastFiredAt)}</div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </Section>

          {/* Segment auto-enroll */}
          <Section icon={Users} title="Auto-enroll rules"
            action={segList.length > 0 ? <Button size="sm" variant="outline" className="h-7 gap-1.5" disabled={runSegRules.isPending} onClick={() => confirmAction(
              { title: "Enrol everyone these rules match, now?", description: "Each match is added to its rule's sequence, which then sends on its own schedule.", confirmLabel: "Run now" },
              () => runSegRules.mutate(),
            )}><Play className="size-3.5" /> Run now</Button> : undefined}>
            <div className="rounded-xl border bg-card overflow-hidden shadow-sm">
              {segRules.isLoading ? (
                <div className="p-3 space-y-2">{Array.from({ length: 2 }).map((_, i) => <div key={i} className="h-10 rounded bg-muted/50 animate-pulse" />)}</div>
              ) : segList.length === 0 ? (
                <div className="text-center py-8 px-4">
                  <div className="text-sm font-medium">No auto-enroll rules</div>
                  <p className="text-xs text-muted-foreground mt-1">Map an audience segment to a sequence and matching contacts enroll automatically every hour.</p>
                </div>
              ) : (
                segList.map((r: any) => (
                  <div key={r.id} className="flex items-center gap-3 px-3 py-2.5 border-b border-border/60 last:border-0">
                    <Switch aria-label={`${r.segmentName ?? `Segment #${r.segmentId}`} → ${r.sequenceName ?? `Sequence #${r.sequenceId}`} enabled`} checked={!!r.enabled}
                      onCheckedChange={(v) => v
                        ? confirmTurnOn(r, (confirmedWouldEnrol) => saveSegRule.mutate({ id: r.id, segmentId: r.segmentId, sequenceId: r.sequenceId, enabled: true, confirmedWouldEnrol }))
                        : saveSegRule.mutate({ id: r.id, segmentId: r.segmentId, sequenceId: r.sequenceId, enabled: false })} />
                    <div className="min-w-0 flex-1">
                      {/* The list carries the names now; every card read "Segment #id" (P137). */}
                      <div className="text-sm font-medium truncate">{r.segmentName ?? `Segment #${r.segmentId}`} → {r.sequenceName ?? `Sequence #${r.sequenceId}`}</div>
                      <div className="text-[11px] text-muted-foreground">{r.enrolledCount ?? 0} enrolled · last run {fmtWhen(r.lastRunAt)}{ruleState(r).why ? ` · ${ruleState(r).why}` : ""}</div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </Section>
        </div>
      </div>
    </Shell>
  );
}
