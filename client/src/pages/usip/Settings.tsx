import { invalidAllowlistEntries, ipMatchesAllowlist, normalizeAllowlist } from "@shared/ipAllowlist";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Slider } from "@/components/ui/slider";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { DownloadEverythingButton } from "@/components/usip/DownloadEverythingButton";
import { Section, StatusPill, confirmAction, fmt$ } from "@/components/usip/Common";
import { PageHeader, Shell, StatCard, SubNav } from "@/components/usip/Shell";
import { SpendSection } from "@/components/usip/SpendReport";
import { Link, Redirect, useSearch } from "wouter";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { trpc } from "@/lib/trpc";
import { useUnsavedChangesGuard } from "@/lib/leaveGuard";
import { AI_KEY_KINDS, KeySharingCard } from "@/components/usip/settings/KeySharingCard";
import { ModelTiersCard } from "@/components/usip/settings/ModelTiersCard";
import { OpenRouterModelPicker } from "@/components/usip/settings/OpenRouterModelPicker";
import { PlatformAiDefaultCard } from "@/components/usip/settings/PlatformAiDefaultCard";
import { useAuth } from "@/_core/hooks/useAuth";
import { usePermissions } from "@/hooks/usePermissions";
import { SWEEP_DAILY_CAP_DEFAULT, SWEEP_DAILY_CAP_MAX, SWEEP_DAILY_CAP_MIN } from "@shared/enrichmentLimits";
import { NOTIFY_EVENTS, type NotifyPolicy } from "@shared/notifyPolicy";
import { AlertTriangle, Bell, Building2, CheckCircle2, CreditCard, ExternalLink, Loader2, Mail, Palette, Plug, ShieldCheck, TestTube2, Trash2, User, XCircle, Zap, Settings as SettingsIcon, Database } from "lucide-react";
import { useReduceMotion } from "@/components/PageTransition";
import { useTheme, PALETTES } from "@/contexts/ThemeContext";
import { SignaturePointer } from "@/components/usip/settings/SignatureSection";
import { cn } from "@/lib/utils";
import { useEffect, useMemo, useState } from "react";
import { useSettingsForm } from "@/hooks/useSettingsForm";
import { SaveButton } from "@/components/usip/settings/SaveButton";
import { toast } from "sonner";
import { CommunicationsCard } from "@/components/usip/CommunicationsSwitch";
import { confirmPaidLookup } from "@/components/usip/SpendPreview";
import { isAdminRole } from "@shared/roleRank";
import { CURRENCY_OPTIONS, MONTH_NAMES } from "@shared/revenueSettings";
import { OutsideHoursCard } from "@/components/usip/OutsideHours";
import { outsideHoursEnd } from "@shared/outsideHours";
import { DEFAULT_SEND_WINDOW, WEEKDAY_LABELS, describeSendWindow, isWithinSendWindow, normalizeSendWindow, parseSendDays } from "@shared/sendWindow";
import { invalidateDealReads, invalidatePeopleReads } from "@/lib/entityCache";
import { FollowsNote } from "@/components/usip/settings/FollowsNote";

/** settings.save: a few columns of this workspace's settings. `onSuccess` is how a form hears that what it sent is stored. */
type SaveSettings = (patch: any, opts?: { onSuccess?: () => void }) => void;

/**
 * The workspace send window (owner ask 2026-09-25: "give me the ability to
 * adjust the sending window (setting within each workspace)"). Everything
 * Velocity sends to prospects on its own waits for it; see @shared/sendWindow.
 */
/**
 * The fiscal calendar and the currency (audit 2026-10-20, F29/R41). The
 * Forecast, Quota and every "this quarter" figure count in the fiscal quarters
 * these make; every amount on screen shows in the currency. January and USD
 * until an admin changes them — calendar quarters and dollars, as before.
 */
function RevenueCalendarSection({ settings, save, canEdit }: { settings: any; save: SaveSettings; canEdit: boolean }) {
  const [fyStart, setFyStart] = useState<number>(1);
  const [currency, setCurrency] = useState<string>("USD");
  useEffect(() => {
    if (settings?.fiscalYearStartMonth) setFyStart(Number(settings.fiscalYearStartMonth));
    if (settings?.currency) setCurrency(String(settings.currency));
  }, [settings?.fiscalYearStartMonth, settings?.currency]);
  const changed = fyStart !== Number(settings?.fiscalYearStartMonth ?? 1) || currency !== String(settings?.currency ?? "USD");
  useUnsavedChangesGuard(canEdit && !!settings && changed);
  return (
    <Section
      title="Fiscal calendar & currency"
      description="When your fiscal year starts decides the quarters the Forecast and Quota count in; the currency is how every amount is shown."
      right={canEdit ? (
        <Button size="sm" disabled={!changed} onClick={() => save({ fiscalYearStartMonth: fyStart, currency })}>Save</Button>
      ) : null}
    >
      <div className="p-4 grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="space-y-1">
          <Label htmlFor="fiscal-start">Fiscal year starts in</Label>
          <select id="fiscal-start" aria-label="Fiscal year starts in" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={fyStart}
            disabled={!canEdit} onChange={(e) => setFyStart(Number(e.target.value))}>
            {MONTH_NAMES.map((m, i) => <option key={m} value={i + 1}>{m}{i === 0 ? " (calendar quarters)" : ""}</option>)}
          </select>
          <div className="text-xs text-muted-foreground">A fiscal year is named by the year it ends in. Changing this re-reads stored quarterly targets under the new quarters.</div>
        </div>
        <div className="space-y-1">
          <Label htmlFor="ws-currency">Currency</Label>
          <select id="ws-currency" aria-label="Currency" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={currency}
            disabled={!canEdit} onChange={(e) => setCurrency(e.target.value)}>
            {CURRENCY_OPTIONS.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          <div className="text-xs text-muted-foreground">How amounts are shown. Stored values are not converted.</div>
        </div>
      </div>
    </Section>
  );
}

function SendWindowSection({ settings, save, canEdit }: { settings: any; save: SaveSettings; canEdit: boolean }) {
  const [startHour, setStartHour] = useState(DEFAULT_SEND_WINDOW.startHour);
  const [endHour, setEndHour] = useState(DEFAULT_SEND_WINDOW.endHour);
  const [days, setDays] = useState<number[]>([...DEFAULT_SEND_WINDOW.days]);
  useEffect(() => {
    if (!settings) return;
    const w = normalizeSendWindow({ startHour: settings.sendWindowStartHour, endHour: settings.sendWindowEndHour, days: settings.sendWindowDays });
    setStartHour(w.startHour);
    setEndHour(w.endHour);
    setDays(w.days);
  }, [settings?.sendWindowStartHour, settings?.sendWindowEndHour, settings?.sendWindowDays]);
  const tz = settings?.timezone || "UTC";
  const valid = startHour < endHour && days.length > 0;
  const openNow = valid && isWithinSendWindow(Date.now(), tz, { startHour, endHour, days });
  const saved = normalizeSendWindow({ startHour: settings?.sendWindowStartHour, endHour: settings?.sendWindowEndHour, days: settings?.sendWindowDays });
  const dirty = startHour !== saved.startHour || endHour !== saved.endHour || days.join(",") !== parseSendDays(settings?.sendWindowDays).join(",");
  useUnsavedChangesGuard(!!settings && dirty);
  const hourLabel = (h: number) => (h === 24 ? "Midnight" : `${h % 12 === 0 ? 12 : h % 12}:00 ${h < 12 ? "AM" : "PM"}`);
  // Pause all outbound (owner ask 2026-09-28): the window stays shut while on.
  const pausedAt: string | null = settings?.outboundPausedAt ?? null;
  const paused = !!pausedAt;
  const toggleDay = (d: number) => setDays((cur) => (cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d].sort((a, b) => a - b)));
  return (
    <Section
      title="Send window"
      description={`When Velocity may send to prospects on its own, in this workspace's time zone (${tz}). Outside it, Revenue Engine emails, sequence auto-sends and LinkedIn DMs, Autonomous meeting invites, meeting reminders, booking-link replies and chat follow-ups wait, and go out once it opens. A Social Autopilot opener that comes due outside it becomes a task for you to send instead. Anything a person sends by hand is not held.`}
      right={
        canEdit ? (
          <Button size="sm" disabled={!valid || !dirty}
            onClick={() => save({ sendWindowStartHour: startHour, sendWindowEndHour: endHour, sendWindowDays: days })}>
            Save
          </Button>
        ) : null
      }
    >
      <div className="p-4 space-y-4">
        {/* Everything at once, AI calls included (2026-11-23). The switch
            below it is the email and LinkedIn half on its own. */}
        <CommunicationsCard />
        <div className={cn("rounded-md border p-3 flex items-start gap-3", paused ? "border-rose-300 bg-rose-50 dark:bg-rose-950/30" : "border-border")}>
          <Switch checked={paused} disabled={!canEdit} aria-label="Pause all outbound"
            onCheckedChange={(v) => save({ outboundPaused: v })} />
          <div className="min-w-0">
            <div className={cn("text-sm font-medium", paused && "text-rose-700 dark:text-rose-300")}>Pause all outbound</div>
            <div className="text-xs text-muted-foreground">
              {paused
                ? `Paused since ${new Date(pausedAt as string).toLocaleString()}. Nothing goes to prospects. Most of what Velocity sends on its own waits and goes once you switch this off (inside the window below); a Social Autopilot opener held now becomes a task for you to send instead, and a booking-link reply held more than a week is dropped. What a person sends is refused. Mail to your own team, and AI calls (their own switch), still go.`
                : "Stops everything that goes to prospects in this workspace until you switch it off. Most of what Velocity sends on its own waits and goes once it is off; a held Social Autopilot opener becomes a task for you to send instead, and a booking-link reply held more than a week is dropped. What a person sends is refused. Mail to your own team, and AI calls (their own switch), still go."}
            </div>
          </div>
        </div>
        <OutsideHoursCard />
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 max-w-md">
          <div className="space-y-1">
            <Label>From</Label>
            <Select value={String(startHour)} onValueChange={(v) => setStartHour(Number(v))} disabled={!canEdit}>
              <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
              <SelectContent className="max-h-64">
                {Array.from({ length: 24 }, (_, h) => <SelectItem key={h} value={String(h)}>{hourLabel(h)}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label>Until</Label>
            <Select value={String(endHour)} onValueChange={(v) => setEndHour(Number(v))} disabled={!canEdit}>
              <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
              <SelectContent className="max-h-64">
                {Array.from({ length: 24 }, (_, i) => i + 1).map((h) => <SelectItem key={h} value={String(h)}>{hourLabel(h)}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="space-y-1">
          <Label>Days</Label>
          <div className="flex flex-wrap gap-1.5">
            {WEEKDAY_LABELS.map((label, d) => (
              <Button key={d} type="button" size="sm" variant={days.includes(d) ? "default" : "outline"} className="h-7 w-12 text-xs"
                disabled={!canEdit} aria-pressed={days.includes(d)} onClick={() => toggleDay(d)}>
                {label}
              </Button>
            ))}
          </div>
        </div>
        <div className={cn("text-xs", valid ? "text-muted-foreground" : "text-rose-600 dark:text-rose-400")}>
          {valid
            ? `${describeSendWindow({ startHour, endHour, days })} (${tz}). Right now the window is ${paused ? "closed: outbound is paused" : openNow ? "open" : outsideHoursEnd(settings?.outsideHoursUntil, Date.now()) ? "closed, and being passed over" : "closed"}.`
            : startHour >= endHour ? "The window must start before it ends." : "Pick at least one day."}
        </div>
      </div>
    </Section>
  );
}


const TABS = [
  { id: "general", label: "General", icon: Building2 },
  { id: "my-profile", label: "My Profile", icon: User },
  { id: "branding", label: "Branding", icon: Palette },
  { id: "security", label: "Security", icon: ShieldCheck },
  { id: "notifications", label: "Notifications", icon: Bell },
  { id: "integrations", label: "Integrations", icon: Plug },
  { id: "smtp", label: "Email Delivery", icon: Mail },
  { id: "proposals", label: "Proposals", icon: Zap },
  { id: "enrichment", label: "Data enrichment", icon: Database },
  { id: "billing", label: "Billing", icon: CreditCard },
  { id: "danger", label: "Danger zone", icon: AlertTriangle },
] as const;

type TabId = (typeof TABS)[number]["id"];

// Events, labels AND defaults come from @shared/notifyPolicy — this file used
// to carry its own list plus a blanket `{ inApp: true, email: false }` default,
// which disagreed with the server's seed on two of the five keys.

/** Legacy tab id → Settings-hub section id (collapse of 2026-09-15). */
const TAB_TO_SECTION: Record<string, string> = {
  general: "workspace",
  "my-profile": "appearance",
  branding: "email-delivery",
  security: "security",
  notifications: "notification-policy",
  integrations: "integrations",
  smtp: "email-delivery",
  proposals: "proposals",
  enrichment: "enrichment-sweep",
  billing: "billing",
  danger: "danger",
};

/**
 * The standalone Settings page collapsed into the Settings hub (audit
 * follow-on, shipped 2026-09-15). The route survives as a deep-link shim so
 * every old link — ?tab=security from the sidebar panel, digest emails,
 * bookmarks — lands on the matching hub section instead of a 404.
 */
export default function Settings() {
  const t = new URLSearchParams(window.location.search).get("tab") ?? "general";
  return <Redirect to={`/v2/settings/${TAB_TO_SECTION[t] ?? "workspace"}`} replace />;
}

/**
 * One legacy tab, hosted as a Settings-hub section. Owns the queries and the
 * shared settings.save mutation the tabs were written against, and renders
 * with the hub's section chrome (header + grey scroll canvas). The workspace
 * identity strip only accompanies the Workspace overview ("general") tab.
 */
export function LegacySettingsSection({ tab, title }: { tab: TabId; title: string }) {
  const { current } = useWorkspace();
  const isAdmin = isAdminRole(current?.role);
  const { can } = usePermissions();
  // usage.currentMonth is the enforcement point for access_billing — asking for
  // it without the permission returns FORBIDDEN, so don't ask.
  const canBilling = can("access_billing");
  const summary = trpc.workspace.summary.useQuery(undefined, { enabled: tab === "general" });
  const settings = trpc.settings.get.useQuery();
  const usage = trpc.usage.currentMonth.useQuery(undefined, { enabled: tab === "billing" && canBilling });
  const utils = trpc.useUtils();
  const save = trpc.settings.save.useMutation({
    onSuccess: (_d, vars) => {
      utils.settings.get.invalidate();
      // Pause all outbound is half of the communications switch in the header.
      if (vars.outboundPaused !== undefined) { utils.communications.status.invalidate(); utils.sendingStatus.current.invalidate(); }
      // The fiscal calendar or currency changed (F29): every quarter and
      // amount re-reads them.
      if (vars.fiscalYearStartMonth !== undefined || vars.currency !== undefined) {
        utils.settings.revenue.invalidate();
        invalidateDealReads(utils);
        utils.quota.invalidate();
      }
      toast.success("Settings saved");
    },
    onError: (e) => toast.error(e.message),
  });

  return (
    <>
      <div className="shrink-0 px-4 sm:px-6 pt-4 flex flex-wrap items-start justify-between gap-3">
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto bg-muted/40 mt-3">
        <div className="mx-auto w-full max-w-[820px] px-4 sm:px-6 py-6 space-y-4">
          {tab === "general" && (
            <Section title="Workspace">
              <div className="p-4 grid grid-cols-2 md:grid-cols-4 gap-4 text-sm min-w-0">
                <div className="min-w-0">
                  <div className="text-xs text-muted-foreground">Name</div>
                  <div className="font-medium truncate" title={current?.name ?? "—"}>
                    {current?.name ?? "—"}
                  </div>
                </div>
                <div className="min-w-0">
                  <div className="text-xs text-muted-foreground">Slug</div>
                  <div className="font-mono truncate" title={current?.slug ?? "—"}>
                    {current?.slug ?? "—"}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-muted-foreground">Plan</div>
                  <StatusPill tone="info">{current?.plan ?? "—"}</StatusPill>
                </div>
                <div>
                  <div className="text-xs text-muted-foreground">Your role</div>
                  <StatusPill
                    tone={
                      current?.role === "super_admin"
                        ? "danger"
                        : current?.role === "admin"
                          ? "warning"
                          : current?.role === "manager"
                            ? "info"
                            : "muted"
                    }
                  >
                    {current?.role ?? "—"}
                  </StatusPill>
                </div>
              </div>
            </Section>
          )}

          {tab === "general" && <GeneralTab settings={settings.data} save={save.mutate} canEdit={isAdmin} summary={summary.data} />}
          {tab === "my-profile" && <MyProfileTab />}
          {tab === "security" && <SecurityTab settings={settings.data} save={save.mutate} canEdit={isAdmin} />}
          {tab === "notifications" && <NotificationsTab settings={settings.data} save={save.mutate} canEdit={isAdmin} />}
          {tab === "integrations" && <IntegrationsTab />}
          {/* Email identity (From-name + signature) rides with delivery; the
              hub's Branding section owns colours/logo/voice. */}
          {tab === "smtp" && (
            <>
              <SmtpTab canEdit={isAdmin} />
              <BrandingTab settings={settings.data} save={save.mutate} canEdit={isAdmin} />
            </>
          )}
          {tab === "proposals" && <ProposalsTab settings={settings.data} save={save.mutate} canEdit={isAdmin} />}
          {tab === "enrichment" && <EnrichmentTab canEdit={isAdmin} />}
          {tab === "billing" && (canBilling
            ? <BillingTab usage={usage.data} canEdit={isAdmin} />
            : (
              <Section title="Billing and credits">
                <p className="text-sm text-muted-foreground">
                  You do not have access to billing for this workspace. An admin can grant it
                  on the Team page under the member's Permissions tab.
                </p>
              </Section>
            ))}
          {tab === "danger" && <DangerTab canEdit={isAdmin} isSuperAdmin={current?.role === "super_admin"} />}
        </div>
      </div>
    </>
  );
}

/* ─── Tabs ─────────────────────────────────────────────────────────────── */

const NO_SMTP = { host: "", port: "587", secure: false, username: "", fromName: "", fromEmail: "", replyTo: "", enabled: true };

function SmtpTab({ canEdit }: { canEdit: boolean }) {
  const utils = trpc.useUtils();
  const cfg = trpc.smtpConfig.get.useQuery();
  const save = trpc.smtpConfig.save.useMutation({
    onSuccess: () => { utils.smtpConfig.get.invalidate(); toast.success("SMTP config saved"); },
    onError: (e) => toast.error(e.message),
  });
  const test = trpc.smtpConfig.test.useMutation({
    onSuccess: () => toast.success("Test email sent successfully!"),
    onError: (e) => toast.error(e.message),
  });

  const { form, set, dirty, saved } = useSettingsForm(NO_SMTP, cfg.data === undefined ? null : cfg.data === null ? NO_SMTP : {
    host: cfg.data.host ?? "", port: String(cfg.data.port ?? 587), secure: cfg.data.secure ?? false, username: cfg.data.username ?? "",
    fromName: cfg.data.fromName ?? "", fromEmail: cfg.data.fromEmail ?? "", replyTo: cfg.data.replyTo ?? "", enabled: cfg.data.enabled ?? true,
  }, canEdit);
  const { host, port, secure, username, fromName, fromEmail, replyTo, enabled } = form;
  const [password, setPassword] = useState("");
  const [testEmail, setTestEmail] = useState("");

  // Never filled from the server, so anything in it is a change.
  useUnsavedChangesGuard(canEdit && password !== "");

  return (
    <Section title="Email Delivery (SMTP)" description="Configure outbound SMTP so approved email drafts are sent via your own mail server.">
      <div className="grid gap-4 max-w-xl">
        {cfg.data?.lastTestStatus && (
          <div className={`flex items-center gap-2 text-sm px-3 py-2 rounded-md ${cfg.data.lastTestStatus === "ok" ? "bg-green-500/10 text-green-700 dark:text-green-400" : "bg-red-500/10 text-red-600"}`}>
            {cfg.data.lastTestStatus === "ok" ? <CheckCircle2 className="size-4" /> : <XCircle className="size-4" />}
            Last test: {cfg.data.lastTestStatus === "ok" ? "Connection verified" : cfg.data.lastTestError ?? "Error"}
            {cfg.data.lastTestedAt && <span className="ml-auto text-xs text-muted-foreground">{new Date(cfg.data.lastTestedAt).toLocaleString()}</span>}
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <div className="col-span-2">
            <Label>SMTP Host</Label>
            <Input aria-label="SMTP Host" placeholder="mail.yourdomain.com" value={host} onChange={(e) => set("host", e.target.value)} disabled={!canEdit} />
          </div>
          <div>
            <Label>Port</Label>
            <Input aria-label="Port" type="number" placeholder="587" value={port} onChange={(e) => set("port", e.target.value)} disabled={!canEdit} />
          </div>
          <div className="flex items-end gap-2">
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input type="checkbox" checked={secure} onChange={(e) => set("secure", e.target.checked)} disabled={!canEdit} className="rounded" />
              TLS/SSL (port 465)
            </label>
          </div>
          <div className="col-span-2">
            <Label>Username / Email</Label>
            <Input aria-label="Username / Email" placeholder="you@example.com" value={username} onChange={(e) => set("username", e.target.value)} disabled={!canEdit} />
          </div>
          <div className="col-span-2">
            <Label>Password {cfg.data ? "(leave blank to keep existing)" : ""}</Label>
            <Input aria-label="Password" type="password" placeholder={cfg.data ? "••••••••" : "App password"} value={password} onChange={(e) => setPassword(e.target.value)} disabled={!canEdit} />
          </div>
          <div>
            <Label>From Name</Label>
            <Input aria-label="From Name" placeholder="Acme Sales" value={fromName} onChange={(e) => set("fromName", e.target.value)} disabled={!canEdit} />
          </div>
          <div>
            <Label>From Email</Label>
            <Input aria-label="From Email" placeholder="sales@acme.com" value={fromEmail} onChange={(e) => set("fromEmail", e.target.value)} disabled={!canEdit} />
          </div>
          <div className="col-span-2">
            <Label>Reply-To (optional)</Label>
            <Input aria-label="Reply-To (optional)" placeholder="replies@acme.com" value={replyTo} onChange={(e) => set("replyTo", e.target.value)} disabled={!canEdit} />
          </div>
        </div>
        {canEdit && (
          <div className="flex gap-2 flex-wrap">
            <Button
              size="sm"
              onClick={() => save.mutate({ host, port: parseInt(port) || 587, secure, username, password: password || undefined, fromName: fromName || undefined, fromEmail, replyTo: replyTo || undefined, enabled }, { onSuccess: () => { saved(form); setPassword((now) => (now === password ? "" : now)); } })}
              disabled={save.isPending || !(dirty || password) || !host || !username || !fromEmail}
            >
              {save.isPending ? <Loader2 className="size-4 animate-spin mr-1" /> : null}
              Save config
            </Button>
            {cfg.data && (
              <div className="flex items-center gap-2">
                <Input aria-label="Test recipient email" placeholder="Test recipient email" value={testEmail} onChange={(e) => setTestEmail(e.target.value)} className="w-52" />
                <Button
                  size="sm" variant="outline"
                  onClick={() => test.mutate({ toEmail: testEmail })}
                  disabled={test.isPending || !testEmail}
                >
                  {test.isPending ? <Loader2 className="size-4 animate-spin mr-1" /> : <TestTube2 className="size-4 mr-1" />}
                  Send test
                </Button>
              </div>
            )}
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          Common settings: Outlook → smtp.office365.com:587 (STARTTLS). SendGrid → smtp.sendgrid.net:587 (username: apikey). Mailpool → your assigned SMTP host:587 (STARTTLS).
        </p>
      </div>
    </Section>
  );
}

function GeneralTab({
  settings,
  save,
  canEdit,
  summary,
}: {
  settings: any;
  save: SaveSettings;
  canEdit: boolean;
  summary: any;
}) {
  const [reduceMotion, setReduceMotionPref] = useReduceMotion();
  const general = useSettingsForm({ timezone: "UTC" }, settings ? { timezone: String(settings.timezone || "UTC") } : null, canEdit);
  const { timezone } = general.form;
  const nightly = useSettingsForm({ enabled: false, threshold: 60 }, settings ? { enabled: !!settings.nightlyPipelineEnabled, threshold: Number(settings.nightlyScoreThreshold ?? 60) } : null, canEdit);
  const { enabled: nightlyEnabled, threshold: nightlyThreshold } = nightly.form;

  // ── Workspace name (tenant-facing: brands emails, AI prompts, switcher) ──
  const { current } = useWorkspace();
  const utils = trpc.useUtils();
  const [wsName, setWsName] = useState(current?.name ?? "");
  useEffect(() => {
    if (current?.name) setWsName(current.name);
  }, [current?.name]);
  useUnsavedChangesGuard(canEdit && !!current?.name && wsName.trim() !== current.name);
  const rename = trpc.workspace.rename.useMutation({
    onSuccess: (d) => {
      toast.success(`Workspace renamed to "${d.name}"`);
      utils.workspace.list.invalidate();
      utils.workspace.current.invalidate();
    },
    onError: (e) => toast.error(e.message),
  });

  return (
    <>
      <FollowsNote groups={["region", "sending", "autopilots"]} />
      <Section
        title="Workspace"
        description="Your company's name in Velocity — it brands proposal emails, AI-written content, and the workspace switcher."
        right={
          canEdit ? (
            <Button
              size="sm"
              disabled={rename.isPending || wsName.trim().length < 2 || wsName.trim() === current?.name}
              onClick={() => rename.mutate({ name: wsName.trim() })}
            >
              {rename.isPending ? "Saving…" : "Save"}
            </Button>
          ) : null
        }
      >
        <div className="p-4 grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-1">
            <Label>Company / workspace name</Label>
            <Input aria-label="Company / workspace name" value={wsName} onChange={(e) => setWsName(e.target.value)} disabled={!canEdit} placeholder="Acme Inc." maxLength={120} />
            <div className="text-xs text-muted-foreground">Shown to your prospects and clients — keep it your real company name.</div>
          </div>
        </div>
      </Section>

      <Section
        title="General"
        description="Default locale & workspace-wide timezone used for scheduling, reporting, and activity timestamps."
        right={
          canEdit ? (
            <SaveButton dirty={general.dirty} disabled={!timezone.trim()} onClick={() => save({ timezone }, { onSuccess: () => general.saved(general.form) })} />
          ) : null
        }
      >
        <div className="p-4 grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-1">
            <Label>Timezone</Label>
            <Input aria-label="Timezone" value={timezone} onChange={(e) => general.set("timezone", e.target.value)} disabled={!canEdit} placeholder="UTC" />
            <div className="text-xs text-muted-foreground">Use an IANA zone (e.g. UTC, America/New_York, Europe/London).</div>
          </div>
        </div>
      </Section>

      <RevenueCalendarSection settings={settings} save={save} canEdit={canEdit} />

      <SendWindowSection settings={settings} save={save} canEdit={canEdit} />

      <Section
        title="AI Nightly Pipeline"
        description="Automatically run the AI Research-to-Email pipeline each night for leads above a score threshold."
        right={
          canEdit ? (
            <SaveButton dirty={nightly.dirty} onClick={() => save({ nightlyPipelineEnabled: nightlyEnabled, nightlyScoreThreshold: nightlyThreshold }, { onSuccess: () => nightly.saved(nightly.form) })} />
          ) : null
        }
      >
        <div className="p-4 space-y-5">
          <div className="flex items-center gap-3">
            <Switch
              id="nightly-enabled"
              checked={nightlyEnabled}
              onCheckedChange={(v) => { if (canEdit) nightly.set("enabled", v); }}
              disabled={!canEdit}
            />
            <Label htmlFor="nightly-enabled" className="cursor-pointer">
              {nightlyEnabled ? "Enabled — runs every night at midnight, server time (UTC)" : "Disabled"}
            </Label>
          </div>
          <div className="space-y-2 max-w-sm">
            <div className="flex items-center justify-between">
              <Label>Minimum lead score to include</Label>
              <span className="text-sm font-semibold tabular-nums">{nightlyThreshold}</span>
            </div>
            <Slider aria-label="Minimum lead score to include"
              min={0}
              max={100}
              step={5}
              value={[nightlyThreshold]}
              onValueChange={([v]) => nightly.set("threshold", v)}
              disabled={!canEdit || !nightlyEnabled}
            />
            <div className="text-xs text-muted-foreground">Only leads with a score ≥ {nightlyThreshold} will be included in the nightly batch.</div>
          </div>
        </div>
      </Section>

      <Section
        title="Appearance"
        description="Visual preferences stored locally in your browser — not synced across devices."
      >
        <div className="p-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="rounded-lg p-2 bg-violet-500/10">
                <Zap className="size-4 text-violet-500" />
              </div>
              <div>
                <Label htmlFor="reduce-motion" className="cursor-pointer font-medium">Reduce motion</Label>
                <div className="text-xs text-muted-foreground mt-0.5">Disables page transition animations for a snappier feel or accessibility needs.</div>
              </div>
            </div>
            <Switch
              id="reduce-motion"
              checked={reduceMotion}
              onCheckedChange={setReduceMotionPref}
            />
          </div>
        </div>
      </Section>
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
        <StatCard label="Accounts" value={summary?.accounts ?? 0} />
        <StatCard label="Contacts" value={summary?.contacts ?? 0} />
        <StatCard label="Leads" value={summary?.leads ?? 0} />
        <StatCard label="Opportunities" value={summary?.opportunities ?? 0} />
        <StatCard label="Open tasks" value={summary?.openTasks ?? 0} />
        <StatCard label="Pipeline value" value={fmt$(summary?.pipelineValue ?? 0)} />
        <StatCard label="Closed-won" value={fmt$(summary?.closedWon ?? 0)} tone="success" />
        <StatCard label="Customers" value={summary?.customers ?? 0} />
      </div>
      <RuntimeSection />
    </>
  );
}

/**
 * What this deploy is actually running.
 *
 * The Node version is deliberately NOT on GET /api/health — that endpoint is
 * public and capped at four non-secret keys (see server/health.ts) — so this
 * is the only place it surfaces.
 *
 * super_admin only, matching `system.deployRuntime`'s own gate, and the query
 * is DISABLED rather than fired-and-caught for everyone else: asking for
 * something you may not have returns FORBIDDEN and renders as a broken card.
 * Same reasoning as usage.currentMonth in LegacySettingsSection above.
 */
function RuntimeSection() {
  const { current } = useWorkspace();
  const isSuperAdmin = current?.role === "super_admin";
  const runtime = trpc.system.deployRuntime.useQuery(undefined, { enabled: isSuperAdmin });
  if (!isSuperAdmin) return null;

  const d = runtime.data;
  const value = (v: string | undefined) =>
    runtime.isLoading ? "…" : runtime.error ? "unavailable" : (v ?? "unknown");

  return (
    <Section
      title="Runtime"
      description="The build and the Node version this deploy is serving. Super admins only."
    >
      <div className="p-4 grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="space-y-1">
          <div className="text-xs text-muted-foreground">Node</div>
          <div className="text-sm font-mono">{value(d?.node)}</div>
        </div>
        <div className="space-y-1">
          <div className="text-xs text-muted-foreground">Commit</div>
          <div className="text-sm font-mono">{value(d?.commit ? d.commit.slice(0, 7) : undefined)}</div>
        </div>
        <div className="space-y-1">
          <div className="text-xs text-muted-foreground">Running since</div>
          <div className="text-sm">
            {value(d?.startedAt ? new Date(d.startedAt).toLocaleString() : undefined)}
          </div>
        </div>
      </div>
    </Section>
  );
}

/**
 * My Profile tab (the hub's Appearance section) — per-user display settings.
 * "My email signature" lived here; it moved to Settings → Email signature,
 * the one place signatures live, and this links there (audit 2026-10-20,
 * G51; batch CONB, 2026-11-08).
 */
function MyProfileTab() {
  return (
    <>
    <AppearanceSection />
    <SignaturePointer what="Your email signature" />
    </>
  );
}

/** Per-user appearance: light/dark mode + colour theme (synced to the account). */
function AppearanceSection() {
  const { theme, toggleTheme, palette, setPalette } = useTheme();
  // Best-effort account sync: the theme has already changed locally, so a
  // failed write costs this device's preference, not the interaction.
  const saveAppearance = trpc.profile.updateMyAppearance.useMutation({ meta: { silentError: true } });
  const pick = (id: typeof palette) => {
    setPalette(id);
    saveAppearance.mutate({ themePalette: id }); // best-effort account sync
  };
  return (
    <Section
      title="Appearance"
      description="Your personal display preferences. The colour theme is saved to your account and follows you across devices."
    >
      <div className="p-4 space-y-4">
        <div className="space-y-1.5">
          <Label>Mode</Label>
          <div className="flex items-center gap-2">
            {(["light", "dark"] as const).map((m) => (
              <Button
                key={m}
                type="button"
                size="sm"
                variant={theme === m ? "default" : "outline"}
                className="capitalize"
                onClick={() => { if (theme !== m) toggleTheme?.(); }}
              >
                {m}
              </Button>
            ))}
          </div>
        </div>
        <div className="space-y-1.5">
          <Label>Colour theme</Label>
          <div className="flex flex-wrap gap-2">
            {PALETTES.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => pick(p.id)}
                title={p.label}
                className={cn(
                  "flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-[13px] transition-colors hover:bg-muted",
                  palette === p.id && "border-foreground/50 bg-muted font-medium",
                )}
              >
                <span className="size-4 rounded-full border shadow-sm" style={{ backgroundColor: p.swatch }} />
                {p.label}
                {palette === p.id && <CheckCircle2 className="size-3.5 text-muted-foreground" />}
              </button>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            Changes the app's primary colour, sidebar tint, and chart palette. Section accents in the sidebar stay per-area.
          </p>
        </div>
      </div>
    </Section>
  );
}

function BrandingTab(_props: { settings: any; save: SaveSettings; canEdit: boolean }) {
  // Brand COLOURS moved to the hub's Branding section (BrandingSection.tsx,
  // the richer editor); this card says where the email identity is set.
  return (
    <Section
      title="Email identity"
      description="Who your email comes from, and the default signature. Brand colours live under Branding."
    >
      <div className="p-4 grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* The workspace From-name (emailFromName) was saved here but no sender
            ever read it: the From header comes from each mailbox. Wiring it in
            would change the sender name on live outbound mail, so the field
            is gone and this says where the name is set (rough-edges review,
            2026-12-09). The column stays, unread. */}
        <div className="space-y-1 md:col-span-2 text-xs text-muted-foreground" data-from-name-note="">
          The name people see in From is each mailbox's own From name: change it on{" "}
          <Link href="/v2/settings/sending-accounts" className="font-medium text-foreground underline underline-offset-2">Sending accounts</Link> (Edit on the mailbox).
        </div>
        <div className="space-y-1 md:col-span-2 text-xs text-muted-foreground">
          The default signature is edited on{" "}
          <Link href="/v2/settings/signature" className="font-medium text-foreground underline underline-offset-2">Email signature</Link>, beside your own and each mailbox's.
        </div>
      </div>
    </Section>
  );
}

function SecurityTab({ settings, save, canEdit }: { settings: any; save: SaveSettings; canEdit: boolean }) {
  const { current } = useWorkspace();
  const isSuperAdmin = current?.role === "super_admin";
  // 10080 min (7 days) is the seeded default since migration 0186 — the old
  // 480 here would have rendered a value the server does not hold.
  const security = useSettingsForm({ timeout: 10080, ip: "", enforce2fa: false }, settings ? {
    timeout: Number(settings.sessionTimeoutMin ?? 10080),
    ip: (Array.isArray(settings.ipAllowlist) ? settings.ipAllowlist : []).join("\n"),
    enforce2fa: Boolean(settings.enforce2fa),
  } : null, canEdit);
  const { timeout: timeout_, ip, enforce2fa } = security.form;
  // Who "Require 2FA" would block (U21), read before it is turned on.
  const coverage = trpc.team.mfaCoverage.useQuery(undefined, { enabled: canEdit });
  const withoutMfa = Number(coverage.data?.withoutAuthenticator ?? 0);

  const ipList = normalizeAllowlist(ip.split(/\r?\n/));
  const ipBad = invalidAllowlistEntries(ipList);
  const savedList: string[] = Array.isArray(settings?.ipAllowlist) ? settings.ipAllowlist : [];
  const myIp: string | null = settings?.currentClientIp ?? null;
  // A list saved before enforcement began is not checked until it is saved
  // again, so saving it is a change (and goes through the same guards).
  const savedEnforced = !!settings?.ipAllowlistEnforced;
  const ipChanged = ipList.join("\n") !== normalizeAllowlist(savedList).join("\n") || (ipList.length > 0 && !savedEnforced);
  const leavesMeOut = ipList.length > 0 && !isSuperAdmin && !!myIp && !ipMatchesAllowlist(myIp, ipList);

  const doSave = () =>
    save({
      sessionTimeoutMin: Number(timeout_),
      ipAllowlist: ipList,
      enforce2fa,
    }, { onSuccess: () => security.saved(security.form) });

  /**
   * The allowlist bites at once (2026-12-09), so a change to it is checked
   * here first: the server refuses the same cases, but saying so before the
   * click is kinder than a refusal after it. False means refused (a toast
   * says why), null means nothing to confirm, else what to confirm.
   */
  const allowlistNote = (): string | null | false => {
    if (!ipChanged) return null;
    if (ipBad.length > 0) {
      toast.error(`Not an address or range: ${ipBad.slice(0, 5).join(", ")}`, { description: "One per line, like 203.0.113.42 or 203.0.113.0/24." });
      return false;
    }
    if (leavesMeOut) {
      toast.error(`Your own address (${myIp}) isn't on the list`, { description: "Saving it would lock you out. Add it first." });
      return false;
    }
    if (ipList.length === 0) return null;
    return `Members connecting from any other address are blocked from this workspace as soon as you save, until they connect from an address on the list (${ipList.length === 1 ? "1 entry" : `${ipList.length} entries`}). Super admins are never blocked.`;
  };

  return (
    <Section
      title="Security"
      description="Session lifetime, IP allowlist, and MFA policy."
      right={
        canEdit ? (
          <SaveButton
            // A list stored before it was enforced is a change to save as it is.
            dirty={security.dirty || (!!settings && ipChanged)}
            onClick={() => {
              // A changed IP allowlist is confirmed in ONE dialog that also
              // names the 2FA block when both change: the shared confirm
              // dialog holds one pending action, not a queue.
              const ipNote = allowlistNote();
              if (ipNote === false) return;
              if (ipNote) {
                const mfaToo = enforce2fa && !settings?.enforce2fa && withoutMfa > 0;
                confirmAction({
                  title: savedList.length === 0 || !savedEnforced ? "Turn on the IP allowlist?" : "Change the IP allowlist?",
                  description: ipNote + (mfaToo ? ` Requiring 2FA also blocks ${withoutMfa === 1 ? "1 member" : `${withoutMfa} members`} with no authenticator app until they set one up.` : ""),
                  confirmLabel: "Save",
                  destructive: false,
                }, doSave);
                return;
              }
              // Turning the requirement ON while some members have no
              // authenticator blocks them at once (audit 2026-10-20, U21):
              // say who, and ask, before it lands.
              if (enforce2fa && !settings?.enforce2fa && withoutMfa > 0) {
                confirmAction({
                  title: `Block ${withoutMfa === 1 ? "1 member" : `${withoutMfa} members`} until they set up 2FA?`,
                  description: `${withoutMfa === 1 ? "1 member has" : `${withoutMfa} members have`} no authenticator app${coverage.data?.names?.length ? ` (${coverage.data.names.join(", ")}${withoutMfa > coverage.data.names.length ? ", …" : ""})` : ""}. They will be stopped at the door until they connect one. Super admins are never blocked.`,
                  confirmLabel: "Require 2FA",
                  destructive: false,
                }, doSave);
                return;
              }
              doSave();
            }}
          />
        ) : null
      }
    >
      <div className="p-4 grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* THE RECORD OF THIS TAB'S AUDIT — rewritten, not deleted.
            2026-09-20 found all three controls inert: nothing anywhere read
            sessionTimeoutMin, enforce2fa or ipAllowlist. Worse, the timeout
            rendered as an ordinary live control ("Users re-authenticate after
            this interval"), so an admin could set 15 minutes and reasonably
            believe sessions expired. A blanket "Not enforced yet" banner went
            up the same day, because a security control that lies is worse than
            one that's absent.

            ALL THREE NOW BITE, so the banner is gone:
              · sessionTimeoutMin — passwordAuth sets the JWT `exp` and the
                cookie `maxAge` from it at both mint sites. Migration 0186
                first reset every stored value to 10080, because the old
                numbers were never anybody's deliberate choice.
              · enforce2fa — one gate in workspaceProcedure (_core/workspace).

              · ipAllowlist (2026-12-09) — the same gate, on the address
                _core/clientIp reads under one trusted proxy hop. settings.save
                refuses a list that would lock out the admin saving it, or one
                saved while the app reads an internal address (a miscounted
                hop), and super admins are never blocked. */}
        <div className="space-y-1">
          <Label>Session timeout (minutes)</Label>
          <Input aria-label="Session timeout (minutes)"
            type="number"
            value={timeout_}
            onChange={(e) => security.set("timeout", Number(e.target.value))}
            disabled={!canEdit}
            min={15}
            max={60 * 24 * 7}
          />
          <div className="text-xs text-muted-foreground">
            Signs members out this long after they <em>sign in</em> — absolute age, not idle time.
            Takes effect at each member's next sign-in; anyone already signed in keeps their
            current session until it expires.
          </div>
        </div>
        <div className="space-y-1">
          <Label>Enforce 2FA</Label>
          <label className="flex items-center gap-2 text-sm pt-1">
            <input
              type="checkbox"
              checked={enforce2fa}
              onChange={(e) => security.set("enforce2fa", e.target.checked)}
              disabled={!canEdit}
            />
            Require 2FA for all members
          </label>
          <div className="text-xs text-muted-foreground">
            Members without an authenticator app are blocked from this workspace until they
            connect one; a super admin is never blocked. You must connect your own first
            (Profile → MFA) — saving this without it is refused.
          </div>
          {canEdit && coverage.data && (
            <div
              data-testid="mfa-coverage"
              className={
                withoutMfa > 0
                  ? "rounded-md border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-xs text-amber-700 dark:text-amber-400"
                  : "text-xs text-emerald-700 dark:text-emerald-400"
              }
            >
              {withoutMfa > 0
                ? `${withoutMfa === 1 ? "1 member has" : `${withoutMfa} members have`} no authenticator${settings?.enforce2fa ? " and cannot get in until they set one up" : ": turning this on blocks them until they set one up"}. The Team page's 2FA column shows who.`
                : "Every member who would be asked already has an authenticator."}
            </div>
          )}
        </div>
        <div className="space-y-1 md:col-span-2">
          <Label>IP allowlist (one per line, CIDR supported)</Label>
          <textarea aria-label="IP allowlist (one per line, CIDR supported)"
            className="w-full min-h-28 rounded-md border bg-transparent px-3 py-2 text-sm font-mono"
            value={ip}
            onChange={(e) => security.set("ip", e.target.value)}
            disabled={!canEdit}
            placeholder={"203.0.113.0/24\n198.51.100.42"}
          />
          <div className="text-xs text-muted-foreground" data-ip-allowlist-help="">
            Leave it empty to allow any address. With a list, members connecting from any other
            address are blocked from this workspace, in the app and through the Claude connector;
            a super admin is never blocked, so one can always change the list. Your own address
            must be on it before you can save.
          </div>
          {savedList.length > 0 && !savedEnforced && (
            <div className="text-xs text-amber-700 dark:text-amber-400" data-ip-allowlist-stale="">
              This list was saved before the allowlist was enforced, so nothing checks it yet.
              Saving this tab turns it on; clear it first if you don't want it.
            </div>
          )}
          {ipBad.length > 0 && (
            <div className="text-xs text-red-600 dark:text-red-400" data-ip-allowlist-bad="">
              Not an address or range: {ipBad.slice(0, 5).join(", ")}
            </div>
          )}
          {leavesMeOut && ipBad.length === 0 && (
            <div className="text-xs text-amber-700 dark:text-amber-400" data-ip-allowlist-self="">
              Your own address isn't on the list yet, so it can't be saved.
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>
              This request reached us from{" "}
              <code className="font-mono">{myIp ?? "unknown"}</code>: check that is your real address
              (search "what is my IP" to compare) before you turn this on. Team → a member → sign-in
              history lists the addresses members sign in from.
            </span>
            {canEdit && myIp && !ipList.includes(myIp) && (
              <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={() => security.set("ip", ip.trim() ? `${ip.trim()}\n${myIp}` : myIp)}>
                Add my address
              </Button>
            )}
          </div>
        </div>
      </div>
    </Section>
  );
}

function NotificationsTab({ settings, save, canEdit }: { settings: any; save: SaveSettings; canEdit: boolean }) {
  const initial: NotifyPolicy = useMemo(() => {
    const p = (settings?.notifyPolicy ?? {}) as NotifyPolicy;
    const merged: NotifyPolicy = {};
    for (const { key, defaults } of NOTIFY_EVENTS) {
      merged[key] = p[key] ?? { ...defaults };
    }
    return merged;
  }, [settings]);
  const { form: policy, setForm: setPolicy, dirty, saved } = useSettingsForm<NotifyPolicy>(initial, settings ? initial : null, canEdit);

  return (
    <Section
      title="Notifications"
      description="Defaults for in-app bell and email notifications. Individual members can override these in their profile."
      right={
        canEdit ? (
          <SaveButton dirty={dirty} onClick={() => save({ notifyPolicy: policy }, { onSuccess: () => saved(policy) })} />
        ) : null
      }
    >
      <div className="p-4">
        <div className="overflow-x-auto"><table className="w-full text-sm">
          <thead className="text-xs text-muted-foreground">
            <tr className="text-left">
              <th className="py-2">Event</th>
              <th className="py-2 w-24 text-center">In-app</th>
              <th className="py-2 w-24 text-center">Email</th>
            </tr>
          </thead>
          <tbody>
            {NOTIFY_EVENTS.map((ev) => (
              <tr key={ev.key} className="border-t">
                <td className="py-2">{ev.label}</td>
                <td className="py-2 text-center">
                  <input aria-label={`${ev.label} in app`}
                    type="checkbox"
                    checked={policy[ev.key]?.inApp ?? false}
                    onChange={(e) => setPolicy((p) => ({ ...p, [ev.key]: { ...p[ev.key], inApp: e.target.checked } }))}
                    disabled={!canEdit}
                  />
                </td>
                <td className="py-2 text-center">
                  {ev.noEmail ? <span className="text-xs text-muted-foreground" title="It is already in their mailbox">–</span> : <input aria-label={`${ev.label} by email`}
                    type="checkbox"
                    checked={policy[ev.key]?.email ?? false}
                    onChange={(e) => setPolicy((p) => ({ ...p, [ev.key]: { ...p[ev.key], email: e.target.checked } }))}
                    disabled={!canEdit}
                  />}
                </td>
              </tr>
            ))}
          </tbody>
        </table></div>
      </div>
    </Section>
  );
}

/* ─── Provider metadata ──────────────────────────────────────────────── */
/**
 * Only integrations something reads. Stripe, Custom Webhook and Google Maps
 * took keys and a URL that no code ever used (rough-edges review,
 * 2026-12-09); they are gone, and the server refuses to store them. SCIM is
 * set up on its own page, which issues the real token, so its tile links
 * there instead of offering a field whose value nothing read.
 */
const PROVIDER_META: Record<string, { name: string; hint: string; builtIn?: boolean; configFields?: { key: string; label: string; type?: string }[]; docsUrl?: string; href?: string }> = {
  scim: {
    name: "SCIM 2.0",
    hint: "Provision users + groups from Okta, Entra ID, or any SCIM-compatible IdP. Set up and issue its token on the SCIM page.",
    href: "/v2/settings/scim",
  },
  sendgrid: {
    name: "SendGrid",
    hint: "One API key for the whole workspace — sends campaigns and lists the senders you can link as mailboxes. Needs Mail Send permission.",
    docsUrl: "https://app.sendgrid.com/settings/api_keys",
    configFields: [{ key: "apiKey", label: "API Key", type: "password" }],
  },
  // F47: optional bot check on public forms and landing pages. Off until both
  // keys are saved here (or set on the server); the secret is stored encrypted.
  turnstile: {
    name: "Cloudflare Turnstile",
    hint: "Optional bot check on public forms and landing pages. Off until both keys are set; without them forms use the hidden-field and timing checks.",
    docsUrl: "https://dash.cloudflare.com/?to=/:account/turnstile",
    configFields: [
      { key: "siteKey", label: "Site key" },
      { key: "secretKey", label: "Secret key", type: "password" },
    ],
  },
};

const ALL_PROVIDERS = Object.keys(PROVIDER_META);

function IntegrationsTab() {
  const { current } = useWorkspace();
  const isAdmin = isAdminRole(current?.role);
  const utils = trpc.useUtils();

  const listQ = trpc.integrations.list.useQuery();
  // The form closes once the save lands, not before: it closed at the
  // click, so a failed save threw away what was typed (rough-edges review,
  // 2026-12-09).
  const saveMut = trpc.integrations.save.useMutation({
    onSuccess: () => { utils.integrations.list.invalidate(); toast.success("Integration saved"); setConfigOpen(null); },
    onError: (e) => toast.error(e.message),
  });
  const testMut = trpc.integrations.test.useMutation({
    onSuccess: (d) => { utils.integrations.list.invalidate(); toast[d.ok ? "success" : "error"](d.result); },
    onError: (e) => toast.error(e.message),
  });
  const removeMut = trpc.integrations.remove.useMutation({
    onSuccess: () => { utils.integrations.list.invalidate(); toast.success("Integration removed"); },
    onError: (e) => toast.error(e.message),
  });

  const [configOpen, setConfigOpen] = useState<string | null>(null);
  const [configDraft, setConfigDraft] = useState<Record<string, string>>({});

  // Build a map of provider → row
  const rowMap = useMemo(() => {
    const m: Record<string, any> = {};
    (listQ.data ?? []).forEach((r: any) => { m[r.provider] = r; });
    return m;
  }, [listQ.data]);

  const openStored = ((configOpen && rowMap[configOpen]?.config) ?? {}) as Record<string, string>;
  const configChanged = !!configOpen && (PROVIDER_META[configOpen]?.configFields ?? []).some((f) => (configDraft[f.key] ?? "") !== (openStored[f.key] ?? ""));
  useUnsavedChangesGuard(configChanged);

  // Merge server rows with static provider list
  const providers = ALL_PROVIDERS.map((p) => ({
    provider: p,
    meta: PROVIDER_META[p],
    row: rowMap[p] ?? null,
  }));

  const openConfig = (provider: string) => {
    const row = rowMap[provider];
    setConfigDraft((row?.config as Record<string, string>) ?? {});
    setConfigOpen(provider);
  };

  const saveConfig = (provider: string) => {
    saveMut.mutate({ provider, config: configDraft, status: "connected" });
  };

  const statusIcon = (status: string | null) => {
    if (status === "connected") return <CheckCircle2 className="size-4 text-green-600" />;
    if (status === "error") return <XCircle className="size-4 text-red-500" />;
    return <div className="size-4 rounded-full border-2 border-muted-foreground/30" />;
  };

  return (
    <>
      <Section title="Integrations" description="Connect and configure external services. Built-in integrations are always active with no setup required.">
        {listQ.isLoading ? (
          <div className="p-4 md:p-5 flex justify-center"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>
        ) : (
          <ul className="divide-y">
            {providers.map(({ provider, meta, row }) => (
              <li key={provider} className="px-4 py-3">
                <div className="flex flex-wrap items-center gap-3">
                  {statusIcon(row?.status ?? null)}
                  <div className="flex-1 min-w-48">
                    <div className="flex flex-wrap items-center gap-x-2">
                      <span className="text-sm font-medium">{meta.name}</span>
                      {meta.builtIn && <span className="text-[10px] bg-muted text-muted-foreground px-1.5 py-0.5 rounded-full">built-in</span>}
                      {row?.status === "connected" && !meta.builtIn && <span className="text-[10px] bg-green-100 text-green-700 px-1.5 py-0.5 rounded-full">connected</span>}
                      {row?.status === "error" && <span className="text-[10px] bg-red-100 text-red-700 px-1.5 py-0.5 rounded-full">error</span>}
                    </div>
                    <div className="text-xs text-muted-foreground">{meta.hint}</div>
                    {row?.lastTestResult && (
                      <div className={`text-xs mt-0.5 ${row.status === "error" ? "text-red-600 dark:text-red-400" : "text-muted-foreground"}`}>
                        Last test: {row.lastTestResult}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {meta.docsUrl && (
                      <Button size="sm" variant="ghost" asChild>
                        <a href={meta.docsUrl} target="_blank" rel="noreferrer"><ExternalLink className="size-3.5" /></a>
                      </Button>
                    )}
                    {/* integrations.test is admin-gated on the server — the
                        Configure/Remove buttons already hide for reps, but
                        Test stayed clickable and failed after the click. */}
                    {meta.href ? (
                      <Button size="sm" variant="outline" asChild>
                        <Link href={meta.href}>Open</Link>
                      </Button>
                    ) : (
                    <Button
                      size="sm" variant="ghost"
                      disabled={testMut.isPending || !isAdmin}
                      onClick={() => testMut.mutate({ provider })}
                    >
                      {testMut.isPending && testMut.variables?.provider === provider
                        ? <Loader2 className="size-3.5 animate-spin" />
                        : <TestTube2 className="size-3.5" />}
                      Test
                    </Button>
                    )}
                    {!meta.builtIn && !meta.href && isAdmin && (
                      <>
                        <Button size="sm" variant="outline" onClick={() => openConfig(provider)}>Configure</Button>
                        {row && (
                          <Button aria-label={`Remove ${provider}`} size="sm" variant="ghost" className="text-destructive" onClick={() => confirmAction({
                            title: `Remove ${meta.name}?`,
                            description: "Its saved settings and keys are deleted; anything that uses it stops until it is configured again.",
                            consequence: { kind: "permanent" },
                            confirmLabel: "Remove",
                          }, () => removeMut.mutate({ provider }))}>
                            <Trash2 className="size-3.5" />
                          </Button>
                        )}
                      </>
                    )}
                  </div>
                </div>

                {/* Inline config form */}
                {configOpen === provider && (
                  <div className="mt-3 ml-7 space-y-2 border rounded-md p-3 bg-muted/30">
                    {(meta.configFields ?? []).map((f) => (
                      <div key={f.key} className="space-y-1">
                        <Label className="text-xs">{f.label}</Label>
                        <Input aria-label={f.label}
                          type={f.type ?? "text"}
                          value={configDraft[f.key] ?? ""}
                          onChange={(e) => setConfigDraft((d) => ({ ...d, [f.key]: e.target.value }))}
                          placeholder={
                            f.type === "password"
                              ? (rowMap[provider]?.config?.[`has${f.key[0].toUpperCase()}${f.key.slice(1)}`]
                                  ? "••••••••  (saved — leave blank to keep it)"
                                  : "••••••••")
                              : ""
                          }
                          className="h-8 text-xs"
                        />
                      </div>
                    ))}
                    <div className="flex gap-2 pt-1">
                      <SaveButton dirty={configChanged} pending={saveMut.isPending} onClick={() => saveConfig(provider)} />
                      <Button size="sm" variant="ghost" onClick={() => setConfigOpen(null)}>Cancel</Button>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>
      {/* AI Providers (BYOK) */}
      <AIProvidersSection isAdmin={isAdmin} />
      {/* Email Verification Settings */}
      <EmailVerificationSettingsSection isAdmin={isAdmin} />
      {/* Places API budget */}
      <PlacesBudgetSection isAdmin={isAdmin} />
      {/* Slack / Teams / System Sender */}
      <WorkspaceMessagingSection isAdmin={isAdmin} />
    </>
  );
}

/* ─── Google Places Budget ────────────────────────────────────────────── */
function PlacesBudgetSection({ isAdmin }: { isAdmin: boolean }) {
  const utils = trpc.useUtils();
  const { data } = trpc.placesSearch.getBudget.useQuery();
  const save = trpc.placesSearch.saveBudget.useMutation({
    onSuccess: () => {
      utils.placesSearch.getBudget.invalidate();
      toast.success("Places budget updated");
    },
    onError: (e) => toast.error(e.message),
  });

  // Local form state seeded from server, expressed in dollars for display
  const { form, set, dirty, saved } = useSettingsForm({ budgetDollars: "", thresholdPct: "", enabled: true }, data ? {
    budgetDollars: (data.monthlyBudgetCents / 100).toFixed(2), thresholdPct: String(data.thresholdPct), enabled: data.enabled,
  } : null, isAdmin);
  const { budgetDollars, thresholdPct, enabled } = form;

  if (!data) {
    return (
      <Section title="Google Places Budget" description="Loading…">
        <div className="h-12" />
      </Section>
    );
  }

  const usedDollars = (data.usageCents / 100).toFixed(2);
  const pct = Math.min(100, Math.round(data.usagePct));
  const barColor = pct >= 100 ? "bg-red-500" : pct >= data.thresholdPct ? "bg-amber-500" : "bg-emerald-500";

  const handleSave = () => {
    const cents = Math.round((Number(budgetDollars) || 0) * 100);
    const threshold = Math.max(0, Math.min(100, Number(thresholdPct) || 80));
    save.mutate({
      monthlyBudgetCents: cents,
      thresholdPct: threshold,
      enabled,
    }, { onSuccess: () => saved(form, { budgetDollars: (cents / 100).toFixed(2), thresholdPct: String(threshold), enabled }) });
  };

  return (
    <Section
      title="Google Places Budget"
      description="Caps monthly Google Places API spend for web discovery on People → Net new. New searches are blocked when usage reaches 100%; admins are alerted in-app and by email at the threshold."
    >
      <div className="space-y-4">
        {/* Live meter */}
        <div className="rounded-xl border bg-card p-3">
          <div className="flex items-center justify-between text-sm mb-2">
            <span className="text-muted-foreground">This month</span>
            <span className="font-medium tabular-nums">
              ${usedDollars} of ${(data.monthlyBudgetCents / 100).toFixed(2)}{" "}
              <span className="text-xs text-muted-foreground">({pct}%)</span>
            </span>
          </div>
          <div className="w-full h-2 bg-muted rounded-full overflow-hidden">
            <div className={`h-full ${barColor} transition-all`} style={{ width: `${pct}%` }} />
          </div>
          <div className="flex items-center justify-between text-xs text-muted-foreground mt-2">
            <span>{data.callsCount} calls this period</span>
            <span>
              Period started {new Date(data.periodStart).toLocaleDateString()} · resets monthly (UTC)
            </span>
          </div>
          {data.capReached && (
            <div className="mt-2 text-xs text-red-600 dark:text-red-400">
              Cap reached on {data.capReachedAt ? new Date(data.capReachedAt).toLocaleString() : "—"} —
              new searches are blocked.
            </div>
          )}
          {data.thresholdAlertSentAt && !data.capReached && (
            <div className="mt-2 text-xs text-amber-700 dark:text-amber-400">
              Threshold alert sent {new Date(data.thresholdAlertSentAt).toLocaleString()}.
            </div>
          )}
        </div>

        {/* Controls (admin only) */}
        <div className="grid grid-cols-1 md:grid-cols-[1fr_180px_140px_auto] gap-3 items-end">
          <div className="space-y-1">
            <Label htmlFor="places-cap" className="text-xs">Monthly cap (USD)</Label>
            <Input
              id="places-cap"
              type="number"
              min={0}
              step="1"
              value={budgetDollars}
              onChange={(e) => set("budgetDollars", e.target.value)}
              disabled={!isAdmin}
              placeholder="200"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="places-thresh" className="text-xs">Alert at %</Label>
            <Input
              id="places-thresh"
              type="number"
              min={0}
              max={100}
              step="1"
              value={thresholdPct}
              onChange={(e) => set("thresholdPct", e.target.value)}
              disabled={!isAdmin}
              placeholder="80"
            />
          </div>
          <div className="flex items-center gap-2 self-center pt-5">
            <Switch
              id="places-enabled"
              checked={enabled}
              onCheckedChange={(v) => set("enabled", v)}
              disabled={!isAdmin}
            />
            <Label htmlFor="places-enabled" className="text-xs">
              {enabled ? "Enabled" : "Disabled"}
            </Label>
          </div>
          <SaveButton dirty={dirty} pending={save.isPending} onClick={handleSave} />
        </div>
        {!isAdmin && (
          <p className="text-xs text-muted-foreground">
            Only workspace admins can change the budget settings.
          </p>
        )}
        <p className="text-xs text-muted-foreground">
          Google charges ~1.7¢ per Text Search. Default $200 cap matches Google&apos;s monthly
          free credit (~11,700 searches). Disabling blocks all Places API calls in this workspace.
        </p>
      </div>
    </Section>
  );
}

/* ─── AI Providers (BYOK) ─────────────────────────────────────────────────── */
const AI_PROVIDERS = [
  {
    id: "anthropic" as const,
    name: "Anthropic (Claude)",
    hint: "Powers AI email compose, lead scoring, churn risk, proposal generation.",
    docsUrl: "https://console.anthropic.com/settings/keys",
    modelPlaceholder: "claude-haiku-4-5-20251001",
  },
  {
    id: "openai" as const,
    name: "OpenAI",
    hint: "Alternative provider for email compose, scoring, and research.",
    docsUrl: "https://platform.openai.com/api-keys",
    modelPlaceholder: "gpt-4o-mini",
  },
  {
    id: "gemini" as const,
    name: "Google Gemini",
    hint: "Alternative provider via Google AI Studio.",
    docsUrl: "https://aistudio.google.com/app/apikey",
    modelPlaceholder: "gemini-2.5-flash",
  },
  {
    id: "deepseek" as const,
    name: "DeepSeek",
    hint: "Lower-cost models, a fit for the Fast tier. Velocity calls them with DeepSeek's thinking mode off.",
    docsUrl: "https://platform.deepseek.com/api_keys",
    modelPlaceholder: "deepseek-flash",
  },
  {
    id: "openrouter" as const,
    name: "OpenRouter",
    hint: "One key for models from many vendors, picked from OpenRouter's own list with prices. With no key of your own, the platform's shared OpenRouter key is used when you pick OpenRouter.",
    docsUrl: "https://openrouter.ai/settings/keys",
    // No placeholder: the model is picked from OpenRouter's live list (OpenRouterModelPicker).
    modelPlaceholder: "",
  },
];

/** What OpenRouter said about a key it accepted, in words. */
function openrouterCredit(c: { limit: number | null; limitRemaining: number | null }): string {
  return c.limitRemaining !== null && c.limit !== null
    ? `$${c.limitRemaining.toFixed(2)} of $${c.limit.toFixed(2)} credit left`
    : "no credit limit set on the key";
}

function AIProvidersSection({ isAdmin }: { isAdmin: boolean }) {
  const utils = trpc.useUtils();
  const credsQ = trpc.aiCredentials.get.useQuery();
  const { user } = useAuth();
  const upsertMut = trpc.aiCredentials.upsert.useMutation({
    onSuccess: (d) => {
      utils.aiCredentials.get.invalidate();
      toast.success("keyCheck" in d && d.keyCheck ? `Saved. OpenRouter accepted the key: ${openrouterCredit(d.keyCheck)}.` : "Saved");
    },
    onError: (e) => toast.error(e.message),
  });
  const setDefaultMut = trpc.aiCredentials.setDefaultProvider.useMutation({
    onSuccess: () => { utils.aiCredentials.get.invalidate(); toast.success("Default updated"); },
    onError: (e) => toast.error(e.message),
  });
  const testMut = trpc.aiCredentials.test.useMutation({
    onSuccess: (d) => toast.success(`OK — ${d.model} (${d.latencyMs}ms)`),
    onError: (e) => toast.error(e.message),
  });

  // Only what was typed. A box nobody touched shows what is stored: typing a
  // new key used to blank the model beside it, and saving the key wiped it.
  const [drafts, setDrafts] = useState<Record<string, { apiKey?: string; model?: string }>>({});
  const setDraft = (id: string, patch: { apiKey?: string; model?: string }) => setDrafts((d) => ({ ...d, [id]: { ...d[id], ...patch } }));

  const data = credsQ.data;
  const storedModel = (id: (typeof AI_PROVIDERS)[number]["id"]) => data?.[id]?.model ?? "";
  const draftOf = (id: (typeof AI_PROVIDERS)[number]["id"]) => ({ apiKey: drafts[id]?.apiKey ?? "", model: drafts[id]?.model ?? storedModel(id) });
  const draftChanged = (id: (typeof AI_PROVIDERS)[number]["id"]) => !!draftOf(id).apiKey || draftOf(id).model !== storedModel(id);
  useUnsavedChangesGuard(isAdmin && !!data && AI_PROVIDERS.some((p) => draftChanged(p.id)));

  return (
    <Section title="AI Providers" description="Bring your own API keys for Anthropic, OpenAI, Gemini, DeepSeek or OpenRouter. Keys are encrypted at rest. Falls back to server-level keys if none set.">
      {credsQ.isLoading ? (
        <div className="p-4 md:p-5 flex justify-center"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>
      ) : (
        <div className="divide-y">
          <FollowsNote groups={["models"]} className="m-4 md:m-5" />
          {AI_PROVIDERS.map((p) => {
            const cur = data?.[p.id];
            const draft = draftOf(p.id);
            // OpenRouter with no key of its own runs on the platform's shared key, so it can still be tested and picked.
            const onPlatformKey = p.id === "openrouter" && !cur?.configured && !!data?.openrouter.platformKey;
            const usable = !!cur?.configured || onPlatformKey;
            return (
              <div key={p.id} className="px-4 py-3">
                <div className="flex flex-wrap items-center gap-3">
                  {usable
                    ? <CheckCircle2 className="size-4 text-green-600" />
                    : <div className="size-4 rounded-full border-2 border-muted-foreground/30" />}
                  <div className="flex-1 min-w-48">
                    <div className="flex flex-wrap items-center gap-x-2">
                      <span className="text-sm font-medium">{p.name}</span>
                      {cur?.configured && !cur.sharedFrom && (
                        <span className="text-[10px] font-mono bg-muted text-muted-foreground px-1.5 py-0.5 rounded">
                          {cur.masked}
                        </span>
                      )}
                      {cur?.sharedFrom && (
                        <span className="text-[10px] bg-muted text-muted-foreground px-1.5 py-0.5 rounded">
                          Shared from {cur.sharedFrom}
                        </span>
                      )}
                      {onPlatformKey && (
                        <span className="text-[10px] bg-muted text-muted-foreground px-1.5 py-0.5 rounded">
                          Using the platform&apos;s shared key
                        </span>
                      )}
                      {data?.defaultProvider === p.id && (
                        <span className="text-[10px] bg-green-100 text-green-700 px-1.5 py-0.5 rounded-full">default</span>
                      )}
                    </div>
                    <div className="text-xs text-muted-foreground">{p.hint}</div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <Button size="sm" variant="ghost" asChild>
                      <a href={p.docsUrl} target="_blank" rel="noreferrer"><ExternalLink className="size-3.5" /></a>
                    </Button>
                    {usable && (
                      <Button
                        size="sm" variant="ghost"
                        disabled={testMut.isPending}
                        onClick={() => testMut.mutate({ provider: p.id })}
                      >
                        {testMut.isPending && testMut.variables?.provider === p.id
                          ? <Loader2 className="size-3.5 animate-spin" />
                          : <TestTube2 className="size-3.5" />}
                        Test
                      </Button>
                    )}
                    {isAdmin && data?.defaultProvider !== p.id && usable && (
                      <Button
                        size="sm" variant="outline"
                        onClick={() => setDefaultMut.mutate({ provider: p.id })}
                      >Set default</Button>
                    )}
                  </div>
                </div>

                {isAdmin && (
                  <div className="mt-3 ml-7 grid grid-cols-1 md:grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <Label className="text-xs">API Key</Label>
                      <Input aria-label="API Key"
                        type="password"
                        value={draft.apiKey}
                        onChange={(e) => setDraft(p.id, { apiKey: e.target.value })}
                        placeholder={cur?.configured ? "Enter to replace" : "sk-..."}
                        className="h-8 text-xs"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Model (optional)</Label>
                      {p.id === "openrouter" ? (
                        <OpenRouterModelPicker
                          allowDefault
                          value={draft.model}
                          onChange={(id) => setDraft(p.id, { model: id })}
                          className="w-full"
                        />
                      ) : (
                        <Input aria-label="Model (optional)"
                          value={draft.model}
                          onChange={(e) => setDraft(p.id, { model: e.target.value })}
                          placeholder={p.modelPlaceholder}
                          className="h-8 text-xs"
                        />
                      )}
                    </div>
                    <div className="md:col-span-2 flex gap-2">
                      <Button
                        size="sm"
                        disabled={upsertMut.isPending || !draftChanged(p.id)}
                        onClick={() => {
                          upsertMut.mutate({
                            provider: p.id,
                            ...(draft.apiKey ? { apiKey: draft.apiKey } : {}),
                            model: draft.model,
                            // A key that was refused stays in the box, to be put right.
                          }, { onSuccess: () => setDrafts((d) => (d[p.id]?.apiKey === drafts[p.id]?.apiKey ? { ...d, [p.id]: { ...d[p.id], apiKey: undefined } } : d)) });
                        }}
                      >Save</Button>
                      {cur?.configured && !cur.sharedFrom && (
                        <Button
                          size="sm" variant="ghost" className="text-destructive"
                          onClick={() => upsertMut.mutate({ provider: p.id, apiKey: "" })}
                        >Clear key</Button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {/* The PLATFORM role, not the workspace one: only the platform owner sets the platform default (adminProcedure). */}
      {user?.role === "admin" && <div className="mt-4"><PlatformAiDefaultCard /></div>}
      <div className="mt-4"><ModelTiersCard isAdmin={isAdmin} /></div>
      <div className="mt-4"><KeySharingCard kinds={AI_KEY_KINDS} /></div>
    </Section>
  );
}

/* ─── Proposals Tab ────────────────────────────────────────────────────── */
function ProposalsTab({ settings, save, canEdit }: { settings: any; save: SaveSettings; canEdit: boolean }) {
  const [autoExtend, setAutoExtend] = useState(false);
  const { form, set, dirty, saved } = useSettingsForm({ autoExtendDays: 7 }, settings ? { autoExtendDays: Number(settings.autoExtendDays) || 7 } : null, canEdit);
  const { autoExtendDays } = form;

  useEffect(() => {
    if (settings?.autoExtendOnOpen !== undefined) setAutoExtend(!!settings.autoExtendOnOpen);
  }, [settings?.autoExtendOnOpen]);

  return (
    <Section
      title="Proposal Expiry"
      description="Configure how proposal expiry dates behave when clients interact with sent proposals."
    >
      <div className="p-4 space-y-6">
        {/* Auto-extend on open */}
        <div className="flex items-start gap-4">
          <div className="flex-1 space-y-1">
            <div className="text-sm font-medium">Auto-extend expiry when client opens email</div>
            <div className="text-xs text-muted-foreground">
              When enabled, if a client opens the proposal email and the expiry date is within 7 days (but not yet expired), the expiry date is automatically extended by the number of days below. This prevents active proposals from silently expiring on engaged clients.
            </div>
          </div>
          <Switch aria-label="Auto-extend expiry"
            checked={autoExtend}
            onCheckedChange={(v) => {
              if (!canEdit) return;
              setAutoExtend(v);
              save({ autoExtendOnOpen: v });
            }}
            disabled={!canEdit}
          />
        </div>

        {/* Extension days */}
        {autoExtend && (
          <div className="flex items-center gap-4 pl-0">
            <div className="flex-1 space-y-1">
              <div className="text-sm font-medium">Extension duration (days)</div>
              <div className="text-xs text-muted-foreground">
                Number of days to add to the expiry date when auto-extend fires.
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Input aria-label="Days to extend"
                type="number"
                min={1}
                max={365}
                value={autoExtendDays}
                onChange={(e) => set("autoExtendDays", Number(e.target.value))}
                className="w-20 text-center"
                disabled={!canEdit}
              />
              <span className="text-sm text-muted-foreground">days</span>
              <SaveButton dirty={dirty} onClick={() => save({ autoExtendDays }, { onSuccess: () => saved(form) })} />
            </div>
          </div>
        )}
      </div>
    </Section>
  );
}

const NO_MESSAGING = { slackUrl: "", teamsUrl: "", systemSenderId: "" };

function WorkspaceMessagingSection({ isAdmin }: { isAdmin: boolean }) {
  const utils = trpc.useUtils();
  const settingsQ = trpc.settings.get.useQuery();
  const sendingAccountsQ = trpc.sendingAccounts.list.useQuery();
  const saveMut = trpc.settings.save.useMutation({
    onSuccess: () => { utils.settings.get.invalidate(); toast.success("Messaging settings saved"); },
    onError: (e) => toast.error(e.message),
  });

  const s = settingsQ.data as any;
  const { form, set, dirty, saved } = useSettingsForm(NO_MESSAGING, s ? { slackUrl: s.slackWebhookUrl ?? "", teamsUrl: s.teamsWebhookUrl ?? "", systemSenderId: s.systemSenderAccountId ? String(s.systemSenderAccountId) : "" } : null, isAdmin);
  const { slackUrl, teamsUrl, systemSenderId } = form;

  const handleSave = () => {
    saveMut.mutate({
      slackWebhookUrl: slackUrl || null,
      teamsWebhookUrl: teamsUrl || null,
      systemSenderAccountId: systemSenderId ? Number(systemSenderId) : null,
    } as any, { onSuccess: () => saved(form) });
  };

  const accounts = (sendingAccountsQ.data ?? []) as any[];

  return (
    <Section
      title="Messaging & Notifications"
      description="Configure Slack and Microsoft Teams webhook URLs for workflow actions, and designate a system sending account for invitation emails."
      right={
        isAdmin ? (
          <SaveButton dirty={dirty} pending={saveMut.isPending} onClick={handleSave} />
        ) : null
      }
    >
      <div className="p-4 space-y-5">
        <div className="space-y-1">
          <Label>Slack Incoming Webhook URL</Label>
          <Input aria-label="Slack Incoming Webhook URL"
            value={slackUrl}
            onChange={(e) => set("slackUrl", e.target.value)}
            disabled={!isAdmin}
            placeholder={!isAdmin && (settingsQ.data as any)?.hasSlackWebhook ? "Configured — visible to admins only" : "https://hooks.slack.com/services/..."}
            type="url"
          />
          <p className="text-xs text-muted-foreground">Used by workflow &quot;Post to Slack&quot; actions. Create one in your Slack app&apos;s Incoming Webhooks settings.</p>
        </div>
        <div className="space-y-1">
          <Label>Microsoft Teams Incoming Webhook URL</Label>
          <Input aria-label="Microsoft Teams Incoming Webhook URL"
            value={teamsUrl}
            onChange={(e) => set("teamsUrl", e.target.value)}
            disabled={!isAdmin}
            placeholder={!isAdmin && (settingsQ.data as any)?.hasTeamsWebhook ? "Configured — visible to admins only" : "https://outlook.office.com/webhook/..."}
            type="url"
          />
          <p className="text-xs text-muted-foreground">Used by workflow &quot;Notify Teams&quot; actions. Create one via Connectors in your Teams channel settings.</p>
        </div>
        <div className="space-y-1">
          <Label>System Sender Account</Label>
          <select aria-label="System Sender Account"
            className="w-full rounded-md border bg-transparent px-3 py-2 text-sm"
            value={systemSenderId}
            onChange={(e) => set("systemSenderId", e.target.value)}
            disabled={!isAdmin}
          >
            <option value="">— None (invitation emails disabled) —</option>
            {accounts.map((a: any) => (
              <option key={a.id} value={String(a.id)}>
                {a.name} ({a.fromEmail})
              </option>
            ))}
          </select>
          <p className="text-xs text-muted-foreground">When set, team invitation emails are sent from this account using its SMTP credentials.</p>
        </div>
      </div>
    </Section>
  );
}

/** Whose verification key is in use, in words: it always said "environment variable" (sweep 2026-12-12). */
function reoonKeyLine(k: { source: "workspace" | "linked" | "env" | "none"; sharedFrom?: string | null; sharedKeyNote?: string | null; verificationEnabled: boolean } | undefined): string {
  if (!k) return "Checking the key…";
  const key = k.source === "workspace" ? "Using this workspace's own key."
    : k.source === "linked" ? `Using the key ${k.sharedFrom ?? "another workspace"} shares.`
    : k.source === "env" ? "Using the platform's shared key."
    : k.sharedKeyNote ?? "No key yet. Add one under Integrations.";
  return k.verificationEnabled ? key : `${key} Verification is switched off.`;
}

function EmailVerificationSettingsSection({ isAdmin }: { isAdmin: boolean }) {
  const utils = trpc.useUtils();
  const settingsQ = trpc.settings.get.useQuery();
  const saveMut = trpc.settings.save.useMutation({
    onSuccess: () => { utils.settings.get.invalidate(); toast.success("Email verification settings saved"); },
    onError: (e) => toast.error(e.message),
  });
  const balanceQ = trpc.emailVerification.getAccountBalance.useQuery(undefined, { retry: false });
  const reverifyQ = trpc.emailVerification.getReverifySettings.useQuery();
  const saveReverifyMut = trpc.emailVerification.saveReverifySettings.useMutation({
    onSuccess: () => { reverifyQ.refetch(); toast.success("Auto re-verify settings saved"); },
    onError: (e) => toast.error(e.message),
  });
  const triggerNowMut = trpc.emailVerification.triggerReverifyNow.useMutation({
    onSuccess: (r) => r.started
      ? toast.success(`Re-verify started for ${r.emails.toLocaleString()} addresses. Results land on each contact as Reoon finishes.`)
      : toast.info(`Nothing started: ${r.reason ?? "no contacts are due"}.`),
    onError: (e) => toast.error(e.message),
  });
  // Run Now says how many addresses and credits first (audit 2026-10-20, F8),
  // from the same plan the run sends.
  const askReverifyNow = async () => {
    try {
      const p = await utils.emailVerification.reverifyPreview.fetch();
      if (!p.ok) { toast.info(`Nothing to run: ${p.reason}.`); return; }
      confirmPaidLookup({
        title: `Re-verify ${p.emails.toLocaleString()} address${p.emails === 1 ? "" : "es"} now?`,
        vendor: "Reoon",
        count: p.emails,
        unit: "bulk credit",
        allowance: p.dailyCap != null && p.headroom != null ? { used: p.dailyCap - p.headroom, cap: p.dailyCap } : null,
        note: p.skippedAcceptAll ? `${p.skippedAcceptAll.toLocaleString()} more at accept-all domains are skipped: they would answer the same again.` : undefined,
        confirmLabel: "Re-verify",
      }, () => triggerNowMut.mutate());
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const keyQ = trpc.reoon.get.useQuery();
  const guard = useSettingsForm({ blockInvalid: false }, settingsQ.data ? { blockInvalid: Boolean((settingsQ.data as any).blockInvalidEmailsFromSequences) } : null, isAdmin);
  const { blockInvalid } = guard.form;
  const schedule = useSettingsForm({ interval: "disabled", risky: true, acceptAll: true }, reverifyQ.data ? {
    interval: reverifyQ.data.reverifyIntervalDays ? String(reverifyQ.data.reverifyIntervalDays) : "disabled",
    risky: reverifyQ.data.reverifyStatuses.includes("risky"),
    acceptAll: reverifyQ.data.reverifyStatuses.includes("accept_all"),
  } : null, isAdmin);
  const { interval: reverifyInterval, risky: reverifyRisky, acceptAll: reverifyAcceptAll } = schedule.form;

  const handleSaveReverify = () => {
    const statuses: string[] = [];
    if (reverifyRisky) statuses.push("risky");
    if (reverifyAcceptAll) statuses.push("accept_all");
    saveReverifyMut.mutate({
      reverifyIntervalDays: reverifyInterval === "disabled" ? null : Number(reverifyInterval),
      reverifyStatuses: statuses,
    }, { onSuccess: () => schedule.saved(schedule.form) });
  };

  // Compute "next run" estimate: oldest emailVerifiedAt + interval
  const nextRunLabel = reverifyInterval !== "disabled"
    ? `Runs daily — contacts verified more than ${reverifyInterval} days ago will be re-checked`
    : "Disabled";

  return (
    <Section
      title="Email Verification (Reoon)"
      description="Configure how email verification status affects sequence enrollment and automatic re-verification."
      right={
        isAdmin ? (
          <SaveButton label="Save Guard" dirty={guard.dirty} pending={saveMut.isPending} onClick={() => saveMut.mutate({ blockInvalidEmailsFromSequences: blockInvalid }, { onSuccess: () => guard.saved(guard.form) })} />
        ) : null
      }
    >
      <div className="p-4 space-y-4">
        <FollowsNote groups={["sending"]} />
        {/* API status card */}
        <div className="flex items-center gap-3 p-3 border rounded-lg bg-muted/30">
          <ShieldCheck className="size-5 text-primary shrink-0" />
          <div className="flex-1 min-w-0">
            <div className="text-sm font-medium">Reoon Email Verifier</div>
            <div className="text-xs text-muted-foreground">{reoonKeyLine(keyQ.data)}</div>
          </div>
          <div className="text-right shrink-0">
            {balanceQ.isLoading ? (
              <Loader2 className="size-4 animate-spin text-muted-foreground" />
            ) : balanceQ.error ? (
              <span className="text-xs text-destructive">Check API key</span>
            ) : (
              <div>
                <div className="text-sm font-mono tabular-nums font-semibold">{(balanceQ.data as any)?.remaining_daily_credits ?? "—"}</div>
                <div className="text-xs text-muted-foreground">daily credits left</div>
              </div>
            )}
          </div>
        </div>

        {/* Enrollment guard */}
        <div className="flex items-start gap-3 p-3 border rounded-lg">
          <div className="flex-1 min-w-0">
            <div className="text-sm font-medium">Block invalid emails from sequences</div>
            <div className="text-xs text-muted-foreground mt-0.5">
              When enabled, people and contacts whose email was checked and came back <span className="font-mono text-rose-600 dark:text-rose-400">invalid</span> cannot be enrolled in any sequence, by hand or by a rule. Those with <span className="font-mono text-yellow-700 dark:text-yellow-400">risky</span> or <span className="font-mono text-yellow-700 dark:text-yellow-400">accept_all</span> status are still allowed.
            </div>
          </div>
          <label className="flex items-center gap-2 shrink-0 pt-0.5 cursor-pointer">
            <input
              type="checkbox"
              checked={blockInvalid}
              onChange={(e) => guard.set("blockInvalid", e.target.checked)}
              disabled={!isAdmin}
              className="size-4"
            />
            <span className="text-sm">{blockInvalid ? "Enabled" : "Disabled"}</span>
          </label>
        </div>

        {/* Auto re-verify scheduler */}
        <div className="p-3 border rounded-lg space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <div className="text-sm font-medium">Auto Re-Verify Schedule</div>
              <div className="text-xs text-muted-foreground mt-0.5">
                Automatically re-verify contacts whose status may have changed over time.
              </div>
            </div>
            {isAdmin && (
              <div className="flex items-center gap-2 shrink-0">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={askReverifyNow}
                  disabled={triggerNowMut.isPending || reverifyInterval === "disabled"}
                  title="Run re-verify now for all qualifying contacts"
                >
                  {triggerNowMut.isPending ? <Loader2 className="size-3.5 animate-spin mr-1" /> : null}
                  Run Now
                </Button>
                <SaveButton dirty={schedule.dirty} pending={saveReverifyMut.isPending} onClick={handleSaveReverify} />
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">Re-verify interval</label>
              <select aria-label="Re-verify interval"
                value={reverifyInterval}
                onChange={(e) => schedule.set("interval", e.target.value)}
                disabled={!isAdmin}
                className="w-full h-8 px-2 text-sm border rounded-md bg-background"
              >
                <option value="disabled">Disabled</option>
                <option value="30">Every 30 days</option>
                <option value="60">Every 60 days</option>
                <option value="90">Every 90 days</option>
              </select>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">Re-verify these statuses</label>
              <div className="flex flex-col gap-1.5 pt-0.5">
                <label className="flex items-center gap-2 text-sm cursor-pointer">
                  <input type="checkbox" checked={reverifyRisky} onChange={(e) => schedule.set("risky", e.target.checked)} disabled={!isAdmin || reverifyInterval === "disabled"} className="size-3.5" />
                  <span className="text-orange-700 dark:text-orange-400 font-medium">Risky</span>
                </label>
                <label className="flex items-center gap-2 text-sm cursor-pointer">
                  <input type="checkbox" checked={reverifyAcceptAll} onChange={(e) => schedule.set("acceptAll", e.target.checked)} disabled={!isAdmin || reverifyInterval === "disabled"} className="size-3.5" />
                  <span className="text-yellow-700 dark:text-yellow-400 font-medium">Accept-All</span>
                </label>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span className="inline-block size-1.5 rounded-full bg-primary shrink-0" />
            {nextRunLabel}
          </div>
        </div>
      </div>
    </Section>
  );
}

/**
 * Enrichment sweep controls.
 *
 * The daily cap had NO UI at all: the setter existed on
 * prospects.setSweepSettings and the Autonomy Control Center only ever sent
 * `mode`, so the cap could not be changed from anywhere in the product. The
 * ceiling is imported rather than retyped — three copies of `500` is what let
 * the old bound drift from the engine's clamp.
 */
function EnrichmentTab({ canEdit }: { canEdit: boolean }) {
  const utils = trpc.useUtils();
  const statusQ = trpc.prospects.sweepStatus.useQuery();
  const saveMut = trpc.prospects.setSweepSettings.useMutation({
    onSuccess: () => { invalidatePeopleReads(utils); toast.success("Enrichment settings saved"); },
    onError: (e) => toast.error(e.message),
  });

  const sweep = statusQ.data as any;
  const { form, set, dirty, saved } = useSettingsForm({ mode: "off", cap: "" }, sweep ? { mode: String(sweep.mode ?? "off"), cap: String(sweep.dailyCap ?? SWEEP_DAILY_CAP_DEFAULT) } : null, canEdit);
  const { mode, cap } = form;

  const capNum = Number(cap);
  const capValid = Number.isFinite(capNum) && capNum >= SWEEP_DAILY_CAP_MIN && capNum <= SWEEP_DAILY_CAP_MAX;

  return (
    <Section
      title="Enrichment sweep"
      description="Finds and verifies an email address for prospects that don't have one, then promotes the verified ones into the CRM."
    >
      <div className="p-4 space-y-4">
        <FollowsNote groups={["autopilots"]} />
        <div className="space-y-1">
          <label className="text-xs text-muted-foreground">Mode</label>
          {/* setSweepSettings is admin-gated on the server; disabled controls
              beat a Save that fails after the fact (audit 2026-09-20). */}
          <Select value={mode} onValueChange={(v) => set("mode", v)} disabled={!canEdit}>
            <SelectTrigger className="w-full sm:w-80"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="off">Off — never sweeps</SelectItem>
              <SelectItem value="approval">Approve — only when you press Run sweep</SelectItem>
              <SelectItem value="auto">Auto — sweeps daily</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1">
          <label className="text-xs text-muted-foreground" htmlFor="sweep-cap">
            Prospects per day ({SWEEP_DAILY_CAP_MIN}–{SWEEP_DAILY_CAP_MAX})
          </label>
          <Input
            id="sweep-cap"
            type="number"
            min={SWEEP_DAILY_CAP_MIN}
            max={SWEEP_DAILY_CAP_MAX}
            className="w-48"
            value={cap}
            disabled={!canEdit}
            onChange={(e) => set("cap", e.target.value)}
          />
          {!capValid && cap !== "" && (
            <p className="text-xs text-red-600 dark:text-red-400">
              Must be between {SWEEP_DAILY_CAP_MIN} and {SWEEP_DAILY_CAP_MAX}.
            </p>
          )}
        </div>

        <p className="text-xs text-muted-foreground">
          Each prospect that reaches the email step spends a Reoon verification credit from your own key, so{" "}
          {SWEEP_DAILY_CAP_MAX}/day is roughly {(SWEEP_DAILY_CAP_MAX * 20).toLocaleString()} verifications a month. The
          sweep stops early when your daily Reoon balance runs out, so a high cap is a permission rather than a promise.
          Resolving a company's domain costs nothing.
        </p>
        <p className="text-xs text-muted-foreground">
          The LinkedIn company backfill is a separate control with its own, much lower limit — it spends your connected
          LinkedIn account's lookup allowance rather than credits you can top up.
        </p>

        {!canEdit && <p className="text-xs text-muted-foreground">Only admins can change enrichment settings.</p>}
        <SaveButton dirty={dirty} pending={saveMut.isPending} disabled={!capValid}
          onClick={() => saveMut.mutate({ mode: mode as any, dailyCap: Math.floor(capNum) }, { onSuccess: () => saved(form, { mode, cap: String(Math.floor(capNum)) }) })} />
      </div>
    </Section>
  );
}

function BillingTab({ usage, canEdit }: { usage: any; canEdit: boolean }) {
  const utils = trpc.useUtils();
  const settingsQ = trpc.settings.get.useQuery();
  const saveMut = trpc.settings.save.useMutation({
    onSuccess: () => { utils.settings.get.invalidate(); toast.success("AI budget saved"); },
    onError: (e) => toast.error(e.message),
  });
  const stored = settingsQ.data as any;
  const { form, set, dirty, saved } = useSettingsForm({ cap: "" }, stored ? { cap: stored.llmMonthlyTokenCap == null ? "" : String(stored.llmMonthlyTokenCap) } : null, canEdit);
  const { cap } = form;

  const used = Number(usage?.llmTokens ?? 0);
  const capNum = cap.trim() === "" ? null : Number(cap);
  const overBudget = capNum !== null && capNum > 0 && used >= capNum;

  return (
    <>
      <Section title="Billing" description="Plan tier, seat count, and this month's usage counters.">
        <div className="p-4 grid grid-cols-2 md:grid-cols-4 gap-3">
          <StatCard label="Seats used" value={usage?.seatsUsed ?? 0} />
          <StatCard label="Emails sent" value={Number(usage?.emailsSent ?? 0).toLocaleString()} />
          <StatCard label="LLM tokens" value={Number(usage?.llmTokens ?? 0).toLocaleString()} />
          <StatCard label="Month" value={usage?.month ?? "—"} />
        </div>
      </Section>
      <SpendSection />
      <Section
        title="Monthly AI budget"
        description="Caps this workspace's LLM token spend for the calendar month. Leave blank for no limit."
      >
        <div className="p-4 space-y-3">
          <div className="flex items-end gap-2 flex-wrap">
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground" htmlFor="llm-cap">Token cap per month</label>
              <Input
                id="llm-cap"
                type="number"
                min={0}
                placeholder="No limit"
                className="w-48"
                value={cap}
                disabled={!canEdit}
                onChange={(e) => set("cap", e.target.value)}
              />
            </div>
            {/* settings.save is admin-gated on the server — the budget field
                invited every rep to a Save that could only fail. */}
            <SaveButton dirty={dirty} pending={saveMut.isPending}
              onClick={() => {
                const next = cap.trim() === "" ? null : Math.max(0, Math.floor(Number(cap) || 0));
                saveMut.mutate({ llmMonthlyTokenCap: next }, { onSuccess: () => saved(form, { cap: next === null ? "" : String(next) }) });
              }} />
          </div>
          {!canEdit && <p className="text-xs text-muted-foreground">Only admins can change the AI budget.</p>}
          <p className="text-xs text-muted-foreground">
            {capNum === null || capNum <= 0
              ? "No limit set — AI features are never refused for budget reasons."
              : `${used.toLocaleString()} of ${capNum.toLocaleString()} tokens used this month.`}
          </p>
          {overBudget && (
            <p className="text-xs text-red-600 dark:text-red-400">
              This workspace is over budget. AI features are refused until the cap is raised or the month rolls over.
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            Applies to everything that calls a model, including the autonomous engines — a budget those were exempt
            from would not be a budget.
          </p>
        </div>
      </Section>
      {/* No Invoices card: nothing in the app issues or stores an invoice, so the
          card only ever shipped the words "Placeholder — invoice history appears
          here" to customers (audit L11). Add it back with a real source. */}
    </>
  );
}

function DangerTab({ canEdit, isSuperAdmin }: { canEdit: boolean; isSuperAdmin: boolean }) {
  const superOnly = canEdit && isSuperAdmin;
  const [transferUserId, setTransferUserId] = useState("");
  const [archiveConfirm, setArchiveConfirm] = useState("");
  const [showTransfer, setShowTransfer] = useState(false);
  const [showArchive, setShowArchive] = useState(false);

  const membersQ = trpc.team.list.useQuery();
  const activeMembers = (membersQ.data ?? []).filter((m) => !m.deactivatedAt);

  const utils = trpc.useUtils();
  const sampleQ = trpc.dangerZone.sampleDataStatus.useQuery();
  const sampleTotal = Object.values(sampleQ.data ?? {}).reduce((a, b) => a + Number(b || 0), 0);
  const removeSample = trpc.dangerZone.removeSampleData.useMutation({
    onSuccess: (r) => {
      const removed = Object.entries(r.counts).filter(([, v]) => Number(v) > 0);
      toast.success(
        removed.length
          ? `Sample data removed — ${removed.map(([k, v]) => `${v} ${k}`).join(" · ")}`
          : "No sample data found — nothing to remove",
      );
      // The demo rows lived on nearly every list surface.
      utils.invalidate();
    },
    onError: (e) => toast.error(e.message),
  });

  const transferMut = trpc.dangerZone.transferOwnership.useMutation({
    onSuccess: () => { toast.success("Ownership transferred"); setShowTransfer(false); setTransferUserId(""); },
    onError: (e) => toast.error(e.message),
  });

  const current = trpc.workspace.current.useQuery();
  const isArchived = !!(current.data as any)?.workspace?.archivedAt;
  const readOnly = current.data?.readOnly ?? null;
  // Only a renewal reopens an ended membership; the platform owner may do it by hand.
  const isPlatformOwner = useAuth().user?.role === "admin";
  const archiveMut = trpc.dangerZone.archiveWorkspace.useMutation({
    onSuccess: () => { toast.success("Workspace archived"); setShowArchive(false); current.refetch(); },
    onError: (e) => toast.error(e.message),
  });
  const unarchiveMut = trpc.dangerZone.unarchiveWorkspace.useMutation({
    onSuccess: () => { toast.success("Workspace restored"); current.refetch(); },
    onError: (e) => toast.error(e.message),
  });

  return (
    <Section title="Danger zone" description="Destructive actions. Only a super admin can run them.">
      <div className="p-4 space-y-4">
        {/* Every action on this card is super-admin-only on the server; the
            buttons were enabled for any admin and failed on click (audit
            2026-10-20, G48). `superOnly` is the one gate for them. */}
        {!isSuperAdmin && (
          <p className="text-xs text-muted-foreground">You can look at these, but only a super admin can run them.</p>
        )}
        {/* Everything, as one ZIP (services/workspaceExport). It was a file of
            counts, which is not an export (G48; owner 2026-12-29). */}
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-48 flex-1">
            <div className="text-sm font-medium">Download everything</div>
            <div className="text-xs text-muted-foreground">
              One ZIP file with every record in this workspace as spreadsheets (CSV), plus your attachments and the newest PDF
              of each quote and account brief. Keys, passwords and your colleagues' private assistant chats are left out.
            </div>
          </div>
          <DownloadEverythingButton disabled={!superOnly} />
        </div>

        {/* Remove sample data */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-start gap-3">
            <div className="min-w-48 flex-1">
              <div className="text-sm font-medium">Remove sample data</div>
              <div className="text-xs text-muted-foreground">
                Deletes the demo records seeded into new workspaces — fictional accounts, contacts,
                leads, deals, sequences, the "[Demo]" outbound campaign, and their activity. Your own
                data is untouched, and the samples never come back.
              </div>
              {sampleQ.data && sampleTotal > 0 && (
                <div className="mt-1 text-xs text-muted-foreground">
                  Found: {Object.entries(sampleQ.data).filter(([, v]) => Number(v) > 0).map(([k, v]) => `${v} ${k}`).join(" · ")}
                </div>
              )}
              {sampleQ.data && sampleTotal === 0 && (
                <div className="mt-1 text-xs text-emerald-700 dark:text-emerald-400">No sample data in this workspace.</div>
              )}
            </div>
            <Button
              variant="outline"
              size="sm"
              className="text-rose-700 dark:text-rose-400"
              disabled={!superOnly || sampleTotal === 0 || removeSample.isPending}
              // Asked in the dialog every other deletion uses. A strip under the card
              // held the button that does it, and was taken for done (2026-12-31).
              onClick={() => confirmAction({
                title: `Delete ${sampleTotal.toLocaleString()} sample record${sampleTotal === 1 ? "" : "s"}?`,
                description: "They are deleted for good and can't be brought back. Your own data is untouched.",
                confirmLabel: "Delete sample data",
              }, () => removeSample.mutate())}
            >
              {removeSample.isPending ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
              Remove
            </Button>
          </div>
        </div>

        {/* Transfer ownership */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-start gap-3">
            <div className="min-w-48 flex-1">
              <div className="text-sm font-medium">Transfer ownership</div>
              <div className="text-xs text-muted-foreground">
                Move super_admin to another active workspace member.
                {!isSuperAdmin && " Only the current super admin can do this."}
              </div>
            </div>
            {/* The server refuses this for plain admins (FORBIDDEN) — the
                button used to invite the click and fail after (audit
                2026-09-20). */}
            <Button variant="outline" size="sm" disabled={!superOnly} onClick={() => setShowTransfer((v) => !v)}>
              Transfer
            </Button>
          </div>
          {showTransfer && (
            <div className="flex gap-2 pl-0">
              <select aria-label="Transfer ownership to"
                className="flex-1 border rounded-md px-2 py-1 text-sm bg-background"
                value={transferUserId}
                onChange={(e) => setTransferUserId(e.target.value)}
              >
                <option value="">Select new owner…</option>
                {activeMembers.map((m) => (
                  <option key={m.userId} value={String(m.userId)}>{m.name} ({m.role})</option>
                ))}
              </select>
              <Button
                size="sm"
                disabled={!transferUserId || transferMut.isPending}
                // Asked first, naming who (audit U5, X1.8).
                onClick={() => {
                  const to = activeMembers.find((m) => String(m.userId) === transferUserId);
                  confirmAction({
                    title: `Make ${to?.name ?? "this member"} the workspace owner?`,
                    description: "They become the owner and a super admin straight away. You keep your own role.",
                    confirmLabel: "Transfer ownership",
                  }, () => transferMut.mutate({ newOwnerUserId: Number(transferUserId) }));
                }}
              >
                {transferMut.isPending ? <Loader2 className="size-4 animate-spin" /> : "Confirm"}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setShowTransfer(false)}>Cancel</Button>
            </div>
          )}
        </div>

        {/* Archive workspace — ENFORCED since 2026-08-12: members are locked
            out and every autopilot/engine skips the workspace. Restore is the
            way back, super_admin only, same card. */}
        <div className="space-y-2">
          {isArchived ? (
            <div className="flex flex-wrap items-start gap-3">
              <div className="min-w-48 flex-1">
                <div className="text-sm font-medium text-amber-700 dark:text-amber-400">{readOnly ? "This workspace is read-only" : "This workspace is archived"}</div>
                <div className="text-xs text-muted-foreground">
                  {readOnly ? readOnly.message : <>
                  Members are locked out and all autonomous activity (campaigns, sequences,
                  autopilots, enrichment) is frozen. No data has been deleted. Restoring
                  re-opens access and lets the engines resume on their next run.
                  </>}
                </div>
              </div>
              {(!readOnly || isPlatformOwner) && <Button variant="outline" size="sm" disabled={!superOnly || unarchiveMut.isPending} onClick={() => unarchiveMut.mutate()}>
                {unarchiveMut.isPending ? <Loader2 className="size-4 animate-spin" /> : null}
                Restore workspace
              </Button>}
            </div>
          ) : (
          <div className="flex flex-wrap items-start gap-3">
            <div className="min-w-48 flex-1">
              <div className="text-sm font-medium text-rose-700 dark:text-rose-400">Archive workspace</div>
              <div className="text-xs text-muted-foreground">
                Locks members out and freezes all autonomous activity — campaigns, sequences,
                autopilots and enrichment stop sending and spending. No data is deleted, and a
                super admin can restore the workspace from this card at any time.
              </div>
            </div>
            <Button variant="outline" size="sm" disabled={!superOnly} className="text-rose-700 dark:text-rose-400" onClick={() => setShowArchive((v) => !v)}>
              Archive
            </Button>
          </div>
          )}
          {!isArchived && showArchive && (
            <div className="space-y-2 border border-rose-200 rounded-md p-3 bg-rose-50 dark:bg-rose-950/20">
              <p className="text-xs text-rose-700 dark:text-rose-400">Type <strong>ARCHIVE</strong> to confirm:</p>
              <div className="flex gap-2">
                <Input aria-label="Type ARCHIVE to confirm"
                  className="flex-1 text-sm"
                  placeholder="ARCHIVE"
                  value={archiveConfirm}
                  onChange={(e) => setArchiveConfirm(e.target.value)}
                />
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={archiveConfirm !== "ARCHIVE" || archiveMut.isPending}
                  onClick={() => archiveMut.mutate()}
                >
                  {archiveMut.isPending ? <Loader2 className="size-4 animate-spin" /> : "Confirm archive"}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => { setShowArchive(false); setArchiveConfirm(""); }}>Cancel</Button>
              </div>
            </div>
          )}
        </div>
      </div>
    </Section>
  );
}
